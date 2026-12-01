import axios from 'axios';
import { env, isTavilyConfigured } from '../config/env.js';
import { AppError, CancelledError } from '../utils/errors.js';
import { withRetry } from '../utils/retry.js';

const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';

/**
 * Executes a real web search using the Tavily Search API.
 * Never fabricates results or URLs.
 */
export async function searchWebWithTavily(query, options = {}) {
  const {
    maxResults = 5,
    searchDepth = 'basic', // 'basic' | 'advanced'
    includeRawContent = false,
    signal,
    onRetry,
  } = options;

  if (!isTavilyConfigured()) {
    throw new AppError(
      'Tavily Search API is not configured. Set TAVILY_API_KEY in backend/.env to perform live web searches.',
      503,
      'TAVILY_NOT_CONFIGURED'
    );
  }

  const trimmedQuery = String(query || '').trim();
  if (!trimmedQuery) {
    return { query: trimmedQuery, results: [] };
  }

  return withRetry(
    async () => {
      if (signal?.aborted) throw new CancelledError();

      const response = await axios.post(
        TAVILY_SEARCH_URL,
        {
          api_key: env.TAVILY_API_KEY,
          query: trimmedQuery,
          search_depth: searchDepth,
          max_results: maxResults,
          include_answer: false,
          include_raw_content: includeRawContent,
        },
        {
          timeout: 20000,
          signal,
          headers: { 'Content-Type': 'application/json' },
        }
      );

      const rawResults = Array.isArray(response.data?.results) ? response.data.results : [];
      const normalized = rawResults
        .filter((item) => item && item.url && (item.content || item.raw_content))
        .map((item) => ({
          title: (item.title || item.url).trim(),
          url: item.url.trim(),
          snippet: (item.content || '').trim(),
          rawContent: (item.raw_content || item.content || '').trim().slice(0, 4000),
          score: typeof item.score === 'number' ? Number(item.score.toFixed(3)) : null,
          publishedDate: item.published_date || null,
        }));

      return {
        query: trimmedQuery,
        results: normalized,
      };
    },
    { maxRetries: 2, baseDelayMs: 900, signal, onRetry }
  );
}

/**
 * Normalizes a URL for deduplication (strips trailing slash, hash, and tracking params).
 */
export function normalizeSourceUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    const trackingParams = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref'];
    for (const p of trackingParams) {
      parsed.searchParams.delete(p);
    }
    if (parsed.pathname.length > 1) {
      parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    }
    return parsed.toString().toLowerCase();
  } catch {
    return String(url || '').trim().toLowerCase();
  }
}
