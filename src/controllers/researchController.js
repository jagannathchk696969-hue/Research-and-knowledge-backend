import { getSupabaseAdmin } from '../config/supabase.js';
import { isGeminiConfigured, isTavilyConfigured } from '../config/env.js';
import { researchOrchestrator } from '../orchestrator/researchOrchestrator.js';
import { runFollowUpAgent } from '../agents/followupAgent.js';
import { researchEventBus } from '../utils/sse.js';
import { AppError } from '../utils/errors.js';

function generateSessionCode() {
  const num = Math.floor(1000 + Math.random() * 9000);
  const suffix = Math.random().toString(36).slice(2, 5).toUpperCase();
  return `RX-${num}-${suffix}`;
}

async function assertSessionOwnership(sessionId, userId) {
  const supabase = getSupabaseAdmin();
  const { data: session, error } = await supabase
    .from('research_sessions')
    .select('*')
    .eq('id', sessionId)
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new AppError(`Failed to load research session: ${error.message}`, 500, 'DB_ERROR');
  }
  if (!session) {
    throw new AppError('Research session not found.', 404, 'SESSION_NOT_FOUND');
  }
  return session;
}

export async function listSessions(req, res, next) {
  try {
    const supabase = getSupabaseAdmin();
    const search = String(req.query.q || '').trim();

    let query = supabase
      .from('research_sessions')
      .select('id, session_code, title, original_question, status, research_depth, source_mode, created_at, updated_at')
      .eq('user_id', req.user.id)
      .order('created_at', { ascending: false });

    if (search) {
      query = query.or(`title.ilike.%${search}%,original_question.ilike.%${search}%`);
    }

    const { data: sessions, error } = await query;
    if (error) throw new AppError(`Failed to list research sessions: ${error.message}`, 500, 'DB_ERROR');

    // Attach report IDs for quick navigation
    const sessionIds = (sessions || []).map((s) => s.id);
    let reportMap = new Map();
    if (sessionIds.length > 0) {
      const { data: reports } = await supabase
        .from('research_reports')
        .select('id, session_id, is_saved')
        .in('session_id', sessionIds)
        .eq('user_id', req.user.id);
      reportMap = new Map((reports || []).map((r) => [r.session_id, r]));
    }

    const enriched = (sessions || []).map((s) => ({
      ...s,
      report: reportMap.get(s.id) || null,
    }));

    res.status(200).json({ success: true, data: { sessions: enriched } });
  } catch (err) {
    next(err);
  }
}

export async function startResearch(req, res, next) {
  try {
    if (!isGeminiConfigured()) {
      throw new AppError(
        'Gemini API key is not configured on the server. Add GEMINI_API_KEY to backend/.env.',
        503,
        'GEMINI_NOT_CONFIGURED'
      );
    }

    const { question, researchDepth, sourceMode, documentIds } = req.body;
    if ((sourceMode === 'web' || sourceMode === 'both') && !isTavilyConfigured()) {
      throw new AppError(
        'Tavily Search API key is not configured. Set TAVILY_API_KEY in backend/.env or switch source mode to Uploaded Documents.',
        503,
        'TAVILY_NOT_CONFIGURED'
      );
    }

    const supabase = getSupabaseAdmin();

    // Verify ownership of any explicitly selected documentIds
    if (documentIds.length > 0) {
      const { data: ownedDocs, error: docErr } = await supabase
        .from('uploaded_documents')
        .select('id')
        .eq('user_id', req.user.id)
        .in('id', documentIds);

      if (docErr) throw new AppError(docErr.message, 500, 'DB_ERROR');
      if (!ownedDocs || ownedDocs.length !== documentIds.length) {
        throw new AppError('One or more selected documents could not be accessed.', 403, 'DOCUMENT_FORBIDDEN');
      }
    }

    const initialTitle = question.length > 85 ? `${question.slice(0, 82)}...` : question;
    const sessionCode = generateSessionCode();

    const { data: session, error } = await supabase
      .from('research_sessions')
      .insert({
        session_code: sessionCode,
        user_id: req.user.id,
        title: initialTitle,
        original_question: question,
        status: 'queued',
        research_depth: researchDepth,
        source_mode: sourceMode,
        selected_document_ids: documentIds,
      })
      .select('*')
      .single();

    if (error) {
      throw new AppError(`Failed to create research session: ${error.message}`, 500, 'DB_ERROR');
    }

    await researchOrchestrator.logActivity(session.id, {
      agentName: 'Agent Orchestrator',
      action: `Initialized research session ${session.session_code} (${researchDepth} depth)`,
      status: 'completed',
    });

    researchOrchestrator.startSessionPipeline({ session, user: req.user });

    res.status(201).json({ success: true, data: { session } });
  } catch (err) {
    next(err);
  }
}

export async function getSessionDetail(req, res, next) {
  try {
    const { sessionId } = req.params;
    const session = await assertSessionOwnership(sessionId, req.user.id);
    const supabase = getSupabaseAdmin();

    const [questionsRes, sourcesRes, claimsRes, reportRes, logsRes, convRes] = await Promise.all([
      supabase
        .from('research_questions')
        .select('*')
        .eq('session_id', sessionId)
        .order('execution_order', { ascending: true }),
      supabase
        .from('research_sources')
        .select('*')
        .eq('session_id', sessionId)
        .order('retrieved_at', { ascending: true }),
      supabase
        .from('research_claims')
        .select('*')
        .eq('session_id', sessionId)
        .order('created_at', { ascending: true }),
      supabase
        .from('research_reports')
        .select('*')
        .eq('session_id', sessionId)
        .eq('user_id', req.user.id)
        .maybeSingle(),
      supabase
        .from('agent_logs')
        .select('*')
        .eq('session_id', sessionId)
        .order('created_at', { ascending: true }),
      supabase
        .from('conversations')
        .select('*')
        .eq('session_id', sessionId)
        .eq('user_id', req.user.id)
        .order('created_at', { ascending: true }),
    ]);

    const claims = claimsRes.data || [];
    let claimEvidence = [];
    if (claims.length > 0) {
      const { data: ev } = await supabase
        .from('claim_evidence')
        .select('*')
        .in(
          'claim_id',
          claims.map((c) => c.id)
        );
      claimEvidence = ev || [];
    }

    const sourcesById = new Map((sourcesRes.data || []).map((s) => [s.id, s]));
    const claimsEnriched = claims.map((c) => {
      const ev = claimEvidence.filter((e) => e.claim_id === c.id);
      return {
        ...c,
        supportingCitations: ev
          .filter((e) => e.evidence_type === 'supporting')
          .map((e) => sourcesById.get(e.source_id)?.citation_key)
          .filter(Boolean),
        contradictingCitations: ev
          .filter((e) => e.evidence_type === 'contradicting')
          .map((e) => sourcesById.get(e.source_id)?.citation_key)
          .filter(Boolean),
        evidence: ev,
      };
    });

    res.status(200).json({
      success: true,
      data: {
        session,
        questions: questionsRes.data || [],
        sources: sourcesRes.data || [],
        claims: claimsEnriched,
        report: reportRes.data || null,
        agentLogs: logsRes.data || [],
        conversations: convRes.data || [],
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function getSessionStatus(req, res, next) {
  try {
    const { sessionId } = req.params;
    const session = await assertSessionOwnership(sessionId, req.user.id);
    const supabase = getSupabaseAdmin();

    const [{ count: sourcesCount }, { count: claimsCount }, { data: report }] = await Promise.all([
      supabase.from('research_sources').select('id', { count: 'exact', head: true }).eq('session_id', sessionId),
      supabase.from('research_claims').select('id', { count: 'exact', head: true }).eq('session_id', sessionId),
      supabase.from('research_reports').select('id').eq('session_id', sessionId).maybeSingle(),
    ]);

    res.status(200).json({
      success: true,
      data: {
        sessionId: session.id,
        sessionCode: session.session_code,
        status: session.status,
        isActiveInMemory: researchOrchestrator.isRunning(sessionId),
        sourcesCount: sourcesCount || 0,
        claimsCount: claimsCount || 0,
        reportId: report?.id || null,
        errorMessage: session.error_message,
        updatedAt: session.updated_at,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function streamSessionEvents(req, res, next) {
  try {
    const { sessionId } = req.params;
    await assertSessionOwnership(sessionId, req.user.id);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const unsubscribe = researchEventBus.subscribe(sessionId, res);

    req.on('close', () => {
      unsubscribe();
    });
  } catch (err) {
    next(err);
  }
}

export async function cancelSession(req, res, next) {
  try {
    const { sessionId } = req.params;
    const session = await assertSessionOwnership(sessionId, req.user.id);

    if (['completed', 'failed', 'cancelled'].includes(session.status)) {
      return res.status(200).json({
        success: true,
        data: { session, cancelled: false, message: `Session is already ${session.status}.` },
      });
    }

    const aborted = researchOrchestrator.cancel(sessionId);
    if (!aborted) {
      await researchOrchestrator.updateSessionStatus(sessionId, 'cancelled', {
        error_message: 'Cancelled by user.',
      });
    }

    res.status(200).json({
      success: true,
      data: { cancelled: true, message: 'Cancellation signal sent to active research agents.' },
    });
  } catch (err) {
    next(err);
  }
}

export async function askFollowUp(req, res, next) {
  try {
    const { sessionId } = req.params;
    const { question, allowAdditionalSearch, updateReportIfNeeded } = req.body;
    const session = await assertSessionOwnership(sessionId, req.user.id);
    const supabase = getSupabaseAdmin();

    // Persist user message immediately
    const { data: userMsg, error: msgErr } = await supabase
      .from('conversations')
      .insert({
        session_id: sessionId,
        user_id: req.user.id,
        role: 'user',
        message: question,
      })
      .select('*')
      .single();

    if (msgErr) throw new AppError(`Failed to save conversation message: ${msgErr.message}`, 500, 'DB_ERROR');

    const [reportRes, sourcesRes, claimsRes, convRes, docsRes] = await Promise.all([
      supabase.from('research_reports').select('*').eq('session_id', sessionId).maybeSingle(),
      supabase.from('research_sources').select('*').eq('session_id', sessionId).order('retrieved_at', { ascending: true }),
      supabase.from('research_claims').select('*').eq('session_id', sessionId),
      supabase
        .from('conversations')
        .select('*')
        .eq('session_id', sessionId)
        .eq('user_id', req.user.id)
        .order('created_at', { ascending: true }),
      supabase
        .from('uploaded_documents')
        .select('id, file_name')
        .eq('user_id', req.user.id)
        .eq('processing_status', 'ready'),
    ]);

    let documentChunks = [];
    if (docsRes.data && docsRes.data.length > 0) {
      const docNameMap = new Map(docsRes.data.map((d) => [d.id, d.file_name]));
      const { data: chunks } = await supabase
        .from('document_chunks')
        .select('document_id, chunk_index, page_number, content')
        .in(
          'document_id',
          docsRes.data.map((d) => d.id)
        );
      documentChunks = (chunks || []).map((c) => ({
        documentId: c.document_id,
        fileName: docNameMap.get(c.document_id) || 'Uploaded PDF',
        chunkIndex: c.chunk_index,
        pageNumber: c.page_number,
        content: c.content,
      }));
    }

    const existingSourcesNormalized = (sourcesRes.data || []).map((s) => ({
      ...s,
      citationKey: s.citation_key,
      sourceType: s.source_type,
      sourceUrl: s.source_url,
      extractedContent: s.extracted_content,
      pageNumber: s.page_number,
      documentId: s.document_id,
    }));

    const result = await runFollowUpAgent({
      session,
      report: reportRes.data,
      existingSources: existingSourcesNormalized,
      claims: claimsRes.data || [],
      conversationHistory: (convRes.data || []).filter((m) => m.id !== userMsg.id),
      documentChunks,
      followUpQuestion: question,
      allowAdditionalSearch,
      updateReportIfNeeded,
      onActivity: (entry) => researchOrchestrator.logActivity(sessionId, entry),
    });

    let insertedNewSources = [];
    if (result.newSources.length > 0) {
      const rows = result.newSources.map((s) => ({
        session_id: sessionId,
        question_id: null,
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
      const { data: added } = await supabase.from('research_sources').insert(rows).select('*');
      insertedNewSources = added || [];
    }

    let updatedReport = reportRes.data;
    if (result.shouldUpdateReport && reportRes.data) {
      let addendumRef = '';
      if (insertedNewSources.length > 0) {
        addendumRef =
          '\n\n### Follow-up Sources Added\n' +
          insertedNewSources
            .map((s) =>
              s.source_type === 'pdf'
                ? `- **[${s.citation_key}]** ${s.title} *(Page ${s.page_number || 1})*`
                : `- **[${s.citation_key}]** [${s.title}](${s.source_url})`
            )
            .join('\n');
      }

      const appendedMarkdown = `${reportRes.data.report_content}\n\n---\n\n## Follow-Up Investigation: ${question}\n${result.reportAddendumMarkdown}${addendumRef}`;

      const { data: repUpdated } = await supabase
        .from('research_reports')
        .update({ report_content: appendedMarkdown })
        .eq('id', reportRes.data.id)
        .eq('user_id', req.user.id)
        .select('*')
        .single();
      if (repUpdated) updatedReport = repUpdated;
    }

    const { data: assistantMsg } = await supabase
      .from('conversations')
      .insert({
        session_id: sessionId,
        user_id: req.user.id,
        role: 'assistant',
        message: result.answerMarkdown,
        citations: result.citedKeys,
        report_updated: Boolean(result.shouldUpdateReport && updatedReport),
      })
      .select('*')
      .single();

    res.status(200).json({
      success: true,
      data: {
        userMessage: userMsg,
        assistantMessage: assistantMsg,
        contextualizedIntent: result.contextualizedIntent,
        newSources: insertedNewSources,
        reportUpdated: Boolean(result.shouldUpdateReport && updatedReport),
        report: updatedReport,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function deleteSession(req, res, next) {
  try {
    const { sessionId } = req.params;
    await assertSessionOwnership(sessionId, req.user.id);
    researchOrchestrator.cancel(sessionId);

    const supabase = getSupabaseAdmin();
    const { error } = await supabase
      .from('research_sessions')
      .delete()
      .eq('id', sessionId)
      .eq('user_id', req.user.id);

    if (error) throw new AppError(`Failed to delete research session: ${error.message}`, 500, 'DB_ERROR');
    researchEventBus.clearBuffer(sessionId);

    res.status(200).json({
      success: true,
      data: { deleted: true, sessionId },
    });
  } catch (err) {
    next(err);
  }
}

