import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import { AppError } from '../utils/errors.js';

const DEFAULT_CHUNK_SIZE = 1100;
const DEFAULT_CHUNK_OVERLAP = 180;

/**
 * Extracts text per page from a PDF buffer using pdf-parse's pagerender hook.
 */
export async function extractPdfPages(buffer) {
  const pages = [];
  let pageCounter = 0;

  const options = {
    pagerender: async (pageData) => {
      pageCounter += 1;
      const currentPage = pageCounter;
      const textContent = await pageData.getTextContent();
      let lastY;
      let text = '';
      for (const item of textContent.items) {
        if (lastY === item.transform[5] || lastY === undefined) {
          text += item.str;
        } else {
          text += `\n${item.str}`;
        }
        lastY = item.transform[5];
      }
      const cleaned = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
      pages.push({ pageNumber: currentPage, text: cleaned });
      return cleaned;
    },
  };

  try {
    const data = await pdfParse(buffer, options);
    const nonEmptyPages = pages.filter((p) => p.text.length > 0);
    if (nonEmptyPages.length === 0 && data?.text?.trim()) {
      nonEmptyPages.push({ pageNumber: 1, text: data.text.trim() });
    }
    return {
      pageCount: data?.numpages || pages.length || 1,
      pages: nonEmptyPages,
      fullText: nonEmptyPages.map((p) => `[Page ${p.pageNumber}]\n${p.text}`).join('\n\n'),
    };
  } catch (err) {
    throw new AppError(
      `Failed to parse PDF document: ${err.message || 'Unreadable or encrypted PDF.'}`,
      400,
      'PDF_PARSE_ERROR'
    );
  }
}

/**
 * Splits page-extracted text into overlapping chunks while preserving page numbers.
 */
export function chunkPdfPages(pages, chunkSize = DEFAULT_CHUNK_SIZE, overlap = DEFAULT_CHUNK_OVERLAP) {
  const chunks = [];
  let chunkIndex = 0;

  for (const page of pages) {
    const text = (page.text || '').trim();
    if (!text) continue;

    if (text.length <= chunkSize) {
      chunks.push({
        chunkIndex,
        pageNumber: page.pageNumber,
        content: text,
        tokenEstimate: Math.ceil(text.length / 4),
      });
      chunkIndex += 1;
      continue;
    }

    let start = 0;
    while (start < text.length) {
      let end = Math.min(text.length, start + chunkSize);
      if (end < text.length) {
        const lastSpace = text.lastIndexOf(' ', end);
        if (lastSpace > start + chunkSize * 0.5) {
          end = lastSpace;
        }
      }

      const slice = text.slice(start, end).trim();
      if (slice.length > 0) {
        chunks.push({
          chunkIndex,
          pageNumber: page.pageNumber,
          content: slice,
          tokenEstimate: Math.ceil(slice.length / 4),
        });
        chunkIndex += 1;
      }

      if (end >= text.length) break;
      start = Math.max(start + 1, end - overlap);
    }
  }

  return chunks;
}

const STOP_WORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'and', 'or', 'of', 'to', 'in', 'a', 'an',
  'for', 'with', 'as', 'by', 'from', 'that', 'this', 'it', 'are', 'was', 'were',
  'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'what',
  'how', 'why', 'when', 'where', 'who', 'can', 'could', 'would', 'should', 'into',
]);

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));
}

/**
 * Ranks document chunks against a query using term frequency + phrase bonus.
 */
export function retrieveRelevantChunks(chunks, query, limit = 5) {
  if (!Array.isArray(chunks) || chunks.length === 0) return [];
  const queryTokens = [...new Set(tokenize(query))];
  const lowerQuery = String(query || '').toLowerCase();

  const scored = chunks.map((chunk) => {
    const contentLower = (chunk.content || '').toLowerCase();
    let score = 0;
    let matchedTerms = 0;

    for (const token of queryTokens) {
      const regex = new RegExp(`\\b${token}\\b`, 'g');
      const matches = contentLower.match(regex);
      if (matches && matches.length > 0) {
        matchedTerms += 1;
        score += 1 + Math.log(1 + matches.length);
      }
    }

    if (lowerQuery.length > 8 && contentLower.includes(lowerQuery)) {
      score += 3;
    }

    // Coverage boost when multiple distinct query keywords appear
    const coverage = queryTokens.length > 0 ? matchedTerms / queryTokens.length : 0;
    const finalScore = Number((score * (1 + coverage)).toFixed(3));

    return {
      ...chunk,
      relevanceScore: finalScore,
    };
  });

  const sorted = scored.sort((a, b) => b.relevanceScore - a.relevanceScore);
  const matched = sorted.filter((c) => c.relevanceScore > 0);
  if (matched.length > 0) {
    return matched.slice(0, limit);
  }
  // Fallback: return first few introductory chunks if keywords didn't match directly
  return sorted.slice(0, Math.min(2, limit));
}

