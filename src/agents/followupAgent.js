import { z } from 'zod';
import { generateStructuredJson } from '../config/gemini.js';
import { searchWebWithTavily, normalizeSourceUrl } from '../tools/webSearchTool.js';
import { retrieveRelevantChunks } from '../tools/pdfReaderTool.js';

const decisionSchema = z.object({
  needsAdditionalSearch: z.boolean(),
  searchQueries: z.array(z.string()).max(3).default([]),
  contextualizedIntent: z.string().min(4),
});

const decisionJsonSchema = {
  type: 'object',
  properties: {
    needsAdditionalSearch: {
      type: 'boolean',
      description: 'True if existing session evidence lacks specifics needed to answer the follow-up accurately.',
    },
    searchQueries: {
      type: 'array',
      maxItems: 3,
      items: { type: 'string' },
      description: '1-3 targeted search queries combining the original research context with the follow-up question.',
    },
    contextualizedIntent: {
      type: 'string',
      description: 'Restatement of what the user is asking in the context of the original research session.',
    },
  },
  required: ['needsAdditionalSearch', 'searchQueries', 'contextualizedIntent'],
};

const followUpAnswerSchema = z.object({
  answerMarkdown: z.string().min(10),
  citedKeys: z.array(z.string()).default([]),
  shouldUpdateReport: z.boolean().default(false),
  reportAddendumMarkdown: z.string().optional().default(''),
});

const followUpAnswerJsonSchema = {
  type: 'object',
  properties: {
    answerMarkdown: {
      type: 'string',
      description: 'Clear, evidence-backed Markdown answer using inline [S#] and [D#] citations.',
    },
    citedKeys: {
      type: 'array',
      items: { type: 'string' },
      description: 'Citation keys referenced in the answer.',
    },
    shouldUpdateReport: {
      type: 'boolean',
      description: 'True if the follow-up uncovered substantive new findings worth appending to the saved research report.',
    },
    reportAddendumMarkdown: {
      type: 'string',
      description: 'Concise Markdown addendum section to append to the report when shouldUpdateReport is true.',
    },
  },
  required: ['answerMarkdown', 'citedKeys', 'shouldUpdateReport', 'reportAddendumMarkdown'],
};

export async function runFollowUpAgent({
  session,
  report,
  existingSources,
  claims,
  conversationHistory,
  documentChunks = [],
  followUpQuestion,
  allowAdditionalSearch = true,
  updateReportIfNeeded = true,
  signal,
  onActivity,
}) {
  // Step 1: Contextualize follow-up and determine if additional sources are required
  const historySummary = conversationHistory
    .slice(-8)
    .map((m) => `${m.role.toUpperCase()}: ${m.message}`)
    .join('\n');

  const sourceSummary = existingSources
    .slice(0, 20)
    .map((s) => `[${s.citationKey}] ${s.title}: ${String(s.extractedContent || '').slice(0, 220)}`)
    .join('\n');

  await onActivity?.({
    agentName: 'Follow-up Agent',
    action: 'Analyzing follow-up question against prior research context',
    toolName: 'Gemini Reasoning',
    status: 'processing',
  });

  const decision = await generateStructuredJson({
    prompt: `Original Research Question: "${session.original_question}"
Report Title: "${report?.title || session.title}"
Recent Follow-up Conversation:
${historySummary || '(None yet)'}

Existing Collected Sources Summary:
${sourceSummary || '(No sources yet)'}

New User Follow-up Question: "${followUpQuestion}"`,
    systemInstruction: `You are Agent 5 (Follow-up Agent) in ResearchX AI.
Interpret the user's follow-up question strictly in the context of the ongoing research topic.
For example, if the session is about "electric vehicles" and the user asks "What are the biggest challenges in India?", understand they mean "electric vehicle challenges in India".
Decide whether existing sources sufficiently answer it or if targeted additional search is needed.`,
    jsonSchema: decisionJsonSchema,
    zodSchema: decisionSchema,
    thinkingLevel: 'low',
    maxOutputTokens: 32768,
    signal,
  });

  const newSources = [];
  let maxWebIdx = existingSources.filter((s) => s.sourceType === 'web').length;
  let maxPdfIdx = existingSources.filter((s) => s.sourceType === 'pdf').length;
  const seenUrls = new Set(
    existingSources.filter((s) => s.sourceUrl).map((s) => normalizeSourceUrl(s.sourceUrl))
  );

  // Step 2: Retrieve additional sources if needed and permitted
  if (allowAdditionalSearch && decision.data.needsAdditionalSearch) {
    const queries = decision.data.searchQueries.length
      ? decision.data.searchQueries
      : [`${session.title} ${followUpQuestion}`];

    if (session.source_mode !== 'documents') {
      for (const q of queries.slice(0, 2)) {
        await onActivity?.({
          agentName: 'Follow-up Agent',
          toolName: 'Web Search Tool (Tavily)',
          action: `Retrieving additional web sources for: "${q}"`,
          status: 'processing',
        });

        try {
          const resp = await searchWebWithTavily(q, { maxResults: 4, searchDepth: 'basic', signal });
          for (const item of resp.results) {
            const norm = normalizeSourceUrl(item.url);
            if (!norm || seenUrls.has(norm)) continue;
            seenUrls.add(norm);
            maxWebIdx += 1;
            newSources.push({
              questionId: null,
              citationKey: `S${maxWebIdx}`,
              sourceType: 'web',
              title: item.title,
              sourceUrl: item.url,
              extractedContent: item.rawContent || item.snippet,
              pageNumber: null,
              relevanceScore: item.score,
              publishedDate: item.publishedDate,
              documentId: null,
            });
          }
        } catch (err) {
          await onActivity?.({
            agentName: 'Follow-up Agent',
            toolName: 'Web Search Tool (Tavily)',
            action: `Additional web search failed for "${q}"`,
            observation: err.message,
            errorMessage: err.message,
            status: 'failed',
          });
        }
      }
    }

    if (session.source_mode !== 'web' && documentChunks.length > 0) {
      const relevant = retrieveRelevantChunks(documentChunks, `${decision.data.contextualizedIntent} ${followUpQuestion}`, 3);
      for (const chunk of relevant) {
        const alreadyIncluded = existingSources.some(
          (s) => s.sourceType === 'pdf' && s.documentId === chunk.documentId && s.pageNumber === chunk.pageNumber && s.extractedContent === chunk.content
        );
        if (alreadyIncluded) continue;
        maxPdfIdx += 1;
        newSources.push({
          questionId: null,
          citationKey: `D${maxPdfIdx}`,
          sourceType: 'pdf',
          title: `${chunk.fileName} (Page ${chunk.pageNumber})`,
          sourceUrl: null,
          extractedContent: chunk.content,
          pageNumber: chunk.pageNumber,
          relevanceScore: chunk.relevanceScore ?? null,
          publishedDate: null,
          documentId: chunk.documentId,
        });
      }
    }
  }

  const allSources = [...existingSources, ...newSources];
  const validKeySet = new Set(allSources.map((s) => s.citationKey));

  const evidenceContext = allSources
    .map((s) => `[${s.citationKey}] ${s.title} (${s.sourceType === 'pdf' ? `Page ${s.pageNumber}` : s.sourceUrl})\n${String(s.extractedContent || '').slice(0, 900)}`)
    .join('\n\n');

  const claimsContext = (claims || [])
    .slice(0, 12)
    .map((c) => `- [${c.verification_status || c.verificationStatus}] ${c.claim_text || c.claimText}`)
    .join('\n');

  // Step 3: Generate grounded answer + optional report update
  const answerResult = await generateStructuredJson({
    prompt: `Original Question: "${session.original_question}"
Contextualized Follow-up Intent: "${decision.data.contextualizedIntent}"
Follow-up Question: "${followUpQuestion}"

Previous Conversation:
${historySummary || '(None)'}

Existing Report Summary / Excerpt:
${String(report?.report_content || '').slice(0, 3500)}

Verified Claims:
${claimsContext || '(None)'}

Available Grounded Sources:
${evidenceContext || '(None)'}

Update report allowed: ${updateReportIfNeeded}`,
    systemInstruction: `You are Agent 5 (Follow-up Agent) in ResearchX AI.
Answer the follow-up question thoroughly using ONLY the provided grounded sources and existing report context.
Cite sources inline with [S#] and [D#] keys from the Available Grounded Sources. Never fabricate citations or URLs.
If new sources were retrieved or the user asked to expand/update the report, set shouldUpdateReport=true and provide a clean Markdown addendum section in reportAddendumMarkdown.`,
    jsonSchema: followUpAnswerJsonSchema,
    zodSchema: followUpAnswerSchema,
    thinkingLevel: 'medium',
    maxOutputTokens: 32768,
    signal,
  });

  const groundedCitedKeys = answerResult.data.citedKeys.filter((k) => validKeySet.has(k));

  await onActivity?.({
    agentName: 'Follow-up Agent',
    toolName: newSources.length > 0 ? 'Web/Document Retrieval + Gemini' : 'Session Context + Gemini',
    action: `Answered follow-up: "${followUpQuestion.slice(0, 80)}"`,
    observation: `Used ${allSources.length} total sources (${newSources.length} newly retrieved).`,
    status: 'completed',
  });

  return {
    contextualizedIntent: decision.data.contextualizedIntent,
    answerMarkdown: answerResult.data.answerMarkdown,
    citedKeys: [...new Set(groundedCitedKeys)],
    newSources,
    shouldUpdateReport: Boolean(updateReportIfNeeded && answerResult.data.shouldUpdateReport && answerResult.data.reportAddendumMarkdown),
    reportAddendumMarkdown: answerResult.data.reportAddendumMarkdown || '',
  };
}

