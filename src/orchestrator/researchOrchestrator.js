import { getSupabaseAdmin } from '../config/supabase.js';
import { runPlanningAgent } from '../agents/planningAgent.js';
import { runResearchAgent } from '../agents/researchAgent.js';
import { runVerificationAgent } from '../agents/verificationAgent.js';
import { runReportGenerationAgent } from '../agents/reportAgent.js';
import { sendResearchCompletedEmail } from '../tools/emailService.js';
import { researchEventBus } from '../utils/sse.js';
import { CancelledError, isCancelledError } from '../utils/errors.js';

class ResearchOrchestrator {
  constructor() {
    this.activeRuns = new Map(); // sessionId -> AbortController
  }

  isRunning(sessionId) {
    return this.activeRuns.has(sessionId);
  }

  cancel(sessionId) {
    const controller = this.activeRuns.get(sessionId);
    if (controller) {
      controller.abort(new CancelledError());
      return true;
    }
    return false;
  }

  async logActivity(sessionId, entry) {
    const supabase = getSupabaseAdmin();
    const record = {
      session_id: sessionId,
      agent_name: entry.agentName,
      action: entry.action,
      tool_name: entry.toolName || null,
      observation: entry.observation || null,
      status: entry.status,
      error_message: entry.errorMessage || null,
      metadata: entry.metadata || {},
    };

    const { data, error } = await supabase
      .from('agent_logs')
      .insert(record)
      .select('*')
      .single();

    const emitted = data || { ...record, created_at: new Date().toISOString() };
    researchEventBus.emit(sessionId, 'agent_log', emitted);
    if (error) {
      console.warn('[Agent Log Insert Warning]', error.message);
    }
    return emitted;
  }

  async updateSessionStatus(sessionId, status, extra = {}) {
    const supabase = getSupabaseAdmin();
    const { data } = await supabase
      .from('research_sessions')
      .update({ status, ...extra })
      .eq('id', sessionId)
      .select('*')
      .single();

    researchEventBus.emit(sessionId, 'session_status', {
      sessionId,
      status,
      ...extra,
      session: data || null,
    });
    return data;
  }

  /**
   * Executes the full 4-stage autonomous research pipeline in the background.
   */
  startSessionPipeline({ session, user }) {
    const controller = new AbortController();
    this.activeRuns.set(session.id, controller);

    // Run asynchronously without blocking the HTTP response
    this.executePipeline({ session, user, signal: controller.signal })
      .catch((err) => {
        console.error(`[Orchestrator Fatal] Session ${session.id}:`, err);
      })
      .finally(() => {
        this.activeRuns.delete(session.id);
      });
  }

  async executePipeline({ session, user, signal }) {
    const supabase = getSupabaseAdmin();
    const sessionId = session.id;
    let activeAgentName = 'Agent Orchestrator';

    const makeModelCallbacks = (agentName, toolName) => ({
      onRetry: ({ attempt, delayMs, model }) => {
        this.logActivity(sessionId, {
          agentName,
          toolName,
          action: `Retrying ${model} (attempt ${attempt}) after ${delayMs}ms backoff`,
          status: 'processing',
        });
      },
      onFallback: ({ fromModel, toModel, reason }) =>
        this.logActivity(sessionId, {
          agentName,
          toolName,
          action: `Switched model from ${fromModel} to ${toModel}`,
          observation: `${fromModel} unavailable (${String(reason).slice(0, 140)}). Falling back to fast model ${toModel}.`,
          status: 'processing',
        }),
    });

    try {
      // Load user's selected PDF chunks (or all ready documents if sourceMode includes documents and none explicitly picked)
      let documentChunks = [];
      let availableDocumentNames = [];

      if (session.source_mode === 'documents' || session.source_mode === 'both') {
        let docQuery = supabase
          .from('uploaded_documents')
          .select('id, file_name, processing_status')
          .eq('user_id', user.id)
          .eq('processing_status', 'ready');

        if (Array.isArray(session.selected_document_ids) && session.selected_document_ids.length > 0) {
          docQuery = docQuery.in('id', session.selected_document_ids);
        }

        const { data: docs } = await docQuery;
        if (docs && docs.length > 0) {
          availableDocumentNames = docs.map((d) => d.file_name);
          const docNameMap = new Map(docs.map((d) => [d.id, d.file_name]));
          const { data: chunks } = await supabase
            .from('document_chunks')
            .select('document_id, chunk_index, page_number, content')
            .in(
              'document_id',
              docs.map((d) => d.id)
            )
            .order('chunk_index', { ascending: true });

          documentChunks = (chunks || []).map((c) => ({
            documentId: c.document_id,
            fileName: docNameMap.get(c.document_id) || 'Uploaded PDF',
            chunkIndex: c.chunk_index,
            pageNumber: c.page_number,
            content: c.content,
          }));
        }
      }

      if (session.source_mode === 'documents' && documentChunks.length === 0) {
        throw new Error(
          'Source mode is set to "Uploaded Documents", but no processed PDF documents were found in your library.'
        );
      }

      // =====================================================================
      // STAGE 1: PLANNING AGENT
      // =====================================================================
      if (signal.aborted) throw new CancelledError();
      activeAgentName = 'Planning Agent';
      await this.updateSessionStatus(sessionId, 'planning');
      await this.logActivity(sessionId, {
        agentName: 'Planning Agent',
        toolName: 'Gemini Reasoning',
        action: 'Decomposing research question and generating execution plan',
        status: 'processing',
      });

      const plan = await runPlanningAgent({
        question: session.original_question,
        researchDepth: session.research_depth,
        sourceMode: session.source_mode,
        availableDocumentNames,
        signal,
        ...makeModelCallbacks('Planning Agent', 'Gemini Reasoning'),
      });

      // Update session title with refined research title
      await supabase.from('research_sessions').update({ title: plan.title }).eq('id', sessionId);

      // Persist sub-questions
      const questionRows = plan.subQuestions.map((sq, idx) => ({
        session_id: sessionId,
        question: sq.question,
        rationale: sq.rationale,
        recommended_sources: sq.recommendedSources,
        status: 'pending',
        execution_order: idx + 1,
      }));

      const { data: insertedQuestions, error: qErr } = await supabase
        .from('research_questions')
        .insert(questionRows)
        .select('*')
        .order('execution_order', { ascending: true });

      if (qErr) throw new Error(`Failed to store sub-questions: ${qErr.message}`);

      const subQuestionsWithMeta = insertedQuestions.map((row, idx) => ({
        ...row,
        executionOrder: row.execution_order,
        searchQuery: plan.subQuestions[idx]?.searchQuery || row.question,
        recommendedSources: row.recommended_sources,
      }));

      researchEventBus.emit(sessionId, 'plan_ready', {
        title: plan.title,
        topic: plan.topic,
        objectiveSummary: plan.objectiveSummary,
        executionStrategy: plan.executionStrategy,
        subQuestions: insertedQuestions,
      });

      await this.logActivity(sessionId, {
        agentName: 'Planning Agent',
        toolName: 'Gemini Reasoning',
        action: 'Generated structured research plan',
        observation: `Created ${insertedQuestions.length} research sub-questions for "${plan.title}".`,
        status: 'completed',
      });

      // =====================================================================
      // STAGE 2: RESEARCH AGENT
      // =====================================================================
      if (signal.aborted) throw new CancelledError();
      activeAgentName = 'Research Agent';
      await this.updateSessionStatus(sessionId, 'researching');
      await this.logActivity(sessionId, {
        agentName: 'Research Agent',
        toolName:
          session.source_mode === 'documents'
            ? 'PDF Document Reader'
            : session.source_mode === 'web'
            ? 'Web Search Tool (Tavily)'
            : 'Web Search + PDF Reader',
        action: `Gathering evidence across ${subQuestionsWithMeta.length} sub-questions`,
        status: 'processing',
      });

      const persistedSources = [];

      const researchResult = await runResearchAgent({
        subQuestions: subQuestionsWithMeta,
        sourceMode: session.source_mode,
        researchDepth: session.research_depth,
        documentChunks,
        signal,
        onActivity: (entry) => this.logActivity(sessionId, entry),
        onQuestionStatus: async (questionId, qStatus) => {
          await supabase.from('research_questions').update({ status: qStatus }).eq('id', questionId);
          researchEventBus.emit(sessionId, 'question_status', { questionId, status: qStatus });
        },
        onSourcesBatch: async (batch) => {
          const rows = batch.map((s) => ({
            session_id: sessionId,
            question_id: s.questionId,
            citation_key: s.citationKey,
            source_type: s.sourceType,
            title: s.title,
            source_url: s.sourceUrl,
            extracted_content: s.extractedContent,
            page_number: s.pageNumber,
            relevance_score: s.relevanceScore,
            published_date: s.publishedDate,
            document_id: s.documentId,
          }));
          const { data: inserted, error: srcErr } = await supabase
            .from('research_sources')
            .insert(rows)
            .select('*');

          if (!srcErr && inserted) {
            for (const row of inserted) {
              persistedSources.push({
                ...row,
                citationKey: row.citation_key,
                sourceType: row.source_type,
                sourceUrl: row.source_url,
                extractedContent: row.extracted_content,
                pageNumber: row.page_number,
                publishedDate: row.published_date,
                documentId: row.document_id,
              });
            }
            researchEventBus.emit(sessionId, 'sources_updated', {
              added: inserted,
              totalCount: persistedSources.length,
            });
          }
        },
      });

      if (persistedSources.length === 0) {
        throw new Error(
          researchResult.warnings[0] ||
            'No verifiable web or document sources could be retrieved for this research question.'
        );
      }

      await this.logActivity(sessionId, {
        agentName: 'Research Agent',
        toolName: 'Source Collector',
        action: 'Completed evidence collection and deduplication',
        observation: `Collected ${researchResult.webCount} web sources and ${researchResult.documentPassageCount} PDF document passages.`,
        status: 'completed',
      });

      // =====================================================================
      // STAGE 3: VERIFICATION AGENT
      // =====================================================================
      if (signal.aborted) throw new CancelledError();
      activeAgentName = 'Verification Agent';
      await this.updateSessionStatus(sessionId, 'verifying');
      await this.logActivity(sessionId, {
        agentName: 'Verification Agent',
        toolName: 'Gemini Claim Verifier',
        action: `Cross-checking claims across ${persistedSources.length} retrieved sources`,
        status: 'processing',
      });

      const verificationResult = await runVerificationAgent({
        question: session.original_question,
        sources: persistedSources,
        researchDepth: session.research_depth,
        signal,
        ...makeModelCallbacks('Verification Agent', 'Gemini Claim Verifier'),
      });

      const sourceByKey = new Map(persistedSources.map((s) => [s.citationKey, s]));
      const insertedClaimsWithEvidence = [];

      for (const claim of verificationResult.claims) {
        const { data: claimRow, error: claimErr } = await supabase
          .from('research_claims')
          .insert({
            session_id: sessionId,
            claim_text: claim.claimText,
            verification_status: claim.verificationStatus,
            confidence_assessment: claim.confidenceAssessment,
            explanation: claim.explanation,
          })
          .select('*')
          .single();

        if (claimErr || !claimRow) continue;

        const evidenceRows = [];
        for (const key of claim.supportingCitations) {
          const src = sourceByKey.get(key);
          if (!src) continue;
          evidenceRows.push({
            claim_id: claimRow.id,
            source_id: src.id,
            evidence_type: 'supporting',
            supporting_text: String(src.extractedContent || '').slice(0, 500),
            page_number: src.pageNumber || null,
          });
        }
        for (const key of claim.contradictingCitations) {
          const src = sourceByKey.get(key);
          if (!src) continue;
          evidenceRows.push({
            claim_id: claimRow.id,
            source_id: src.id,
            evidence_type: 'contradicting',
            supporting_text: String(src.extractedContent || '').slice(0, 500),
            page_number: src.pageNumber || null,
          });
        }

        let insertedEvidence = [];
        if (evidenceRows.length > 0) {
          const { data: evData } = await supabase.from('claim_evidence').insert(evidenceRows).select('*');
          insertedEvidence = evData || [];
        }

        insertedClaimsWithEvidence.push({
          ...claimRow,
          supportingCitations: claim.supportingCitations,
          contradictingCitations: claim.contradictingCitations,
          evidence: insertedEvidence,
        });
      }

      researchEventBus.emit(sessionId, 'claims_verified', {
        claims: insertedClaimsWithEvidence,
        overallConflictsSummary: verificationResult.overallConflictsSummary,
      });

      const conflictCount = insertedClaimsWithEvidence.filter(
        (c) => c.verification_status === 'Conflicting Evidence'
      ).length;

      await this.logActivity(sessionId, {
        agentName: 'Verification Agent',
        toolName: 'Gemini Claim Verifier',
        action: 'Completed cross-source claim verification',
        observation: `Verified ${insertedClaimsWithEvidence.length} claims (${conflictCount} with conflicting evidence).`,
        status: 'completed',
      });

      // =====================================================================
      // STAGE 4: REPORT GENERATION AGENT
      // =====================================================================
      if (signal.aborted) throw new CancelledError();
      activeAgentName = 'Report Generation Agent';
      await this.updateSessionStatus(sessionId, 'generating_report');
      await this.logActivity(sessionId, {
        agentName: 'Report Generation Agent',
        toolName: 'Gemini Report Synthesizer',
        action: 'Synthesizing 14-section citation-backed research report',
        status: 'processing',
      });

      const reportResult = await runReportGenerationAgent({
        title: plan.title,
        question: session.original_question,
        plan,
        subQuestions: subQuestionsWithMeta,
        sources: persistedSources,
        claims: verificationResult.claims,
        conflictsSummary: verificationResult.overallConflictsSummary,
        researchDepth: session.research_depth,
        signal,
        ...makeModelCallbacks('Report Generation Agent', 'Gemini Report Synthesizer'),
      });

      const { data: savedReport, error: repErr } = await supabase
        .from('research_reports')
        .insert({
          session_id: sessionId,
          user_id: user.id,
          title: reportResult.title,
          report_content: reportResult.reportContent,
          structured_sections: reportResult.structuredSections,
          is_saved: false,
        })
        .select('*')
        .single();

      if (repErr) throw new Error(`Failed to persist report: ${repErr.message}`);

      await this.logActivity(sessionId, {
        agentName: 'Report Generation Agent',
        toolName: 'Gemini Report Synthesizer',
        action: 'Compiled and grounded final research report',
        observation: `Report "${savedReport.title}" generated with ${persistedSources.length} verified references.`,
        status: 'completed',
      });

      await this.logActivity(sessionId, {
        agentName: 'Follow-up Agent',
        toolName: 'Session Context Memory',
        action: 'Ready for contextual follow-up questions',
        observation: 'Indexed report, claims, and source citations for follow-up queries.',
        status: 'completed',
      });

      await this.updateSessionStatus(sessionId, 'completed', { title: savedReport.title });

      researchEventBus.emit(sessionId, 'report_ready', {
        reportId: savedReport.id,
        sessionId,
        title: savedReport.title,
      });

      // Optional notification via Brevo (respects user's emailNotifications preference)
      if (user?.email) {
        const { data: profilePref } = await supabase
          .from('profiles')
          .select('research_preferences')
          .eq('id', user.id)
          .maybeSingle();
        const emailEnabled = profilePref?.research_preferences?.emailNotifications !== false;
        if (emailEnabled) {
          sendResearchCompletedEmail({
            email: user.email,
            fullName: user.full_name || user.email,
            reportTitle: savedReport.title,
            sessionId: savedReport.id,
          }).catch(() => {});
        }
      }
    } catch (err) {
      if (isCancelledError(err) || signal.aborted) {
        await this.logActivity(sessionId, {
          agentName: 'Agent Orchestrator',
          action: 'Research pipeline cancelled by user',
          status: 'cancelled',
        });
        await this.updateSessionStatus(sessionId, 'cancelled', {
          error_message: 'Cancelled by user.',
        });
        return;
      }

      const errorMessage = err?.message || 'Unexpected pipeline failure.';
      if (activeAgentName !== 'Agent Orchestrator') {
        await this.logActivity(sessionId, {
          agentName: activeAgentName,
          action: `${activeAgentName} failed`,
          observation: errorMessage,
          errorMessage,
          status: 'failed',
        });
      }
      await this.logActivity(sessionId, {
        agentName: 'Agent Orchestrator',
        action: 'Research pipeline encountered an error',
        observation: errorMessage,
        errorMessage,
        status: 'failed',
      });
      await this.updateSessionStatus(sessionId, 'failed', {
        error_message: errorMessage,
      });
    }
  }
}

export const researchOrchestrator = new ResearchOrchestrator();

