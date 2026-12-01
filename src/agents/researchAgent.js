import { searchWebWithTavily, normalizeSourceUrl } from '../tools/webSearchTool.js';
import { retrieveRelevantChunks } from '../tools/pdfReaderTool.js';
import { CancelledError, isCancelledError } from '../utils/errors.js';

const DEPTH_SEARCH_LIMITS = {
  quick: { maxWebResults: 3, searchDepth: 'basic', maxPdfChunksPerQ: 2 },
  standard: { maxWebResults: 5, searchDepth: 'basic', maxPdfChunksPerQ: 3 },
  deep: { maxWebResults: 7, searchDepth: 'advanced', maxPdfChunksPerQ: 4 },
};

/**
 * Agent 2: Research Agent
 * Executes real web searches (Tavily) and real PDF passage retrieval (chunk index),
 * deduplicates sources, and organizes evidence per sub-question.
 */
export async function runResearchAgent({
  subQuestions,
  sourceMode = 'both',
  researchDepth = 'standard',
  documentChunks = [], // [{ documentId, fileName, chunkIndex, pageNumber, content }]
  signal,
  onActivity,
  onQuestionStatus,
  onSourcesBatch,
}) {
  const limits = DEPTH_SEARCH_LIMITS[researchDepth] || DEPTH_SEARCH_LIMITS.standard;

  const seenUrls = new Set();
  const seenQueries = new Set();
  const seenDocChunks = new Set();

  const collectedSources = [];
  let webCounter = 0;
  let docCounter = 0;
  const warnings = [];

  for (const sq of subQuestions) {
    if (signal?.aborted) throw new CancelledError();

    if (onQuestionStatus) {
      await onQuestionStatus(sq.id, 'in_progress');
    }

    const sqSources = [];

    // 1. Web Search Tool execution
    const shouldSearchWeb =
      (sourceMode === 'web' || sourceMode === 'both') &&
      (sq.recommendedSources?.includes('web') ?? true);

    if (shouldSearchWeb) {
      const normalizedQuery = (sq.searchQuery || sq.question).trim().toLowerCase();
      if (!seenQueries.has(normalizedQuery)) {
        seenQueries.add(normalizedQuery);

        await onActivity?.({
          agentName: 'Research Agent',
          toolName: 'Web Search Tool (Tavily)',
          action: `Searching web for: "${sq.searchQuery || sq.question}"`,
          status: 'processing',
        });

        try {
          const searchResp = await searchWebWithTavily(sq.searchQuery || sq.question, {
            maxResults: limits.maxWebResults,
            searchDepth: limits.searchDepth,
            signal,
            onRetry: ({ attempt, delayMs }) => {
              onActivity?.({
                agentName: 'Research Agent',
                toolName: 'Web Search Tool (Tavily)',
                action: `Retrying web search (attempt ${attempt}) after ${delayMs}ms backoff`,
                status: 'processing',
              });
            },
          });

          let addedForQuery = 0;
          for (const item of searchResp.results) {
            const normUrl = normalizeSourceUrl(item.url);
            if (!normUrl || seenUrls.has(normUrl)) continue;
            seenUrls.add(normUrl);
            webCounter += 1;

            const srcRecord = {
              questionId: sq.id,
              citationKey: `S${webCounter}`,
              sourceType: 'web',
              title: item.title,
              sourceUrl: item.url,
              extractedContent: item.rawContent || item.snippet,
              pageNumber: null,
              relevanceScore: item.score,
              publishedDate: item.publishedDate,
              documentId: null,
            };
            collectedSources.push(srcRecord);
            sqSources.push(srcRecord);
            addedForQuery += 1;
          }

          await onActivity?.({
            agentName: 'Research Agent',
            toolName: 'Web Search Tool (Tavily)',
            action: `Completed web query for sub-question #${sq.executionOrder}`,
            observation: `Retrieved ${searchResp.results.length} results (${addedForQuery} unique new sources kept).`,
            status: 'completed',
          });
        } catch (err) {
          if (isCancelledError(err)) throw err;
          warnings.push(`Web search failed for "${sq.question}": ${err.message}`);
          await onActivity?.({
            agentName: 'Research Agent',
            toolName: 'Web Search Tool (Tavily)',
            action: `Web search error on sub-question #${sq.executionOrder}`,
            observation: err.message,
            errorMessage: err.message,
            status: 'failed',
          });
        }
      }
    }

    // 2. PDF Document Reader Tool execution
    const shouldSearchDocs =
      (sourceMode === 'documents' || sourceMode === 'both') && documentChunks.length > 0;

    if (shouldSearchDocs) {
      await onActivity?.({
        agentName: 'Research Agent',
        toolName: 'PDF Document Reader',
        action: `Retrieving relevant PDF passages for sub-question #${sq.executionOrder}`,
        status: 'processing',
      });

      const relevantChunks = retrieveRelevantChunks(
        documentChunks,
        `${sq.question} ${sq.searchQuery || ''}`,
        limits.maxPdfChunksPerQ
      );

      let addedChunks = 0;
      for (const chunk of relevantChunks) {
        const chunkKey = `${chunk.documentId}:${chunk.chunkIndex}`;
        if (seenDocChunks.has(chunkKey)) continue;
        seenDocChunks.add(chunkKey);
        docCounter += 1;

        const srcRecord = {
          questionId: sq.id,
          citationKey: `D${docCounter}`,
          sourceType: 'pdf',
          title: `${chunk.fileName} (Page ${chunk.pageNumber})`,
          sourceUrl: null,
          extractedContent: chunk.content,
          pageNumber: chunk.pageNumber,
          relevanceScore: chunk.relevanceScore ?? null,
          publishedDate: null,
          documentId: chunk.documentId,
        };
        collectedSources.push(srcRecord);
        sqSources.push(srcRecord);
        addedChunks += 1;
      }

      await onActivity?.({
        agentName: 'Research Agent',
        toolName: 'PDF Document Reader',
        action: `Extracted document evidence for sub-question #${sq.executionOrder}`,
        observation: `Matched ${addedChunks} unique document passage(s) with page citations.`,
        status: 'completed',
      });
    }

    if (sqSources.length > 0 && onSourcesBatch) {
      await onSourcesBatch(sqSources);
    }

    if (onQuestionStatus) {
      await onQuestionStatus(sq.id, sqSources.length > 0 ? 'completed' : 'failed');
    }
  }

  return {
    sources: collectedSources,
    webCount: webCounter,
    documentPassageCount: docCounter,
    warnings,
  };
}

