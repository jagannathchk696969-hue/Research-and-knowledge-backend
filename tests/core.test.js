import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app.js';
import { getModelChain } from '../src/config/gemini.js';
import { registerSchema } from '../src/validators/authValidators.js';
import { startResearchSchema, followUpSchema } from '../src/validators/researchValidators.js';
import { withRetry } from '../src/utils/retry.js';
import { chunkPdfPages, retrieveRelevantChunks } from '../src/tools/pdfReaderTool.js';
import { normalizeSourceUrl } from '../src/tools/webSearchTool.js';
import { signAuthToken, verifyAuthToken } from '../src/middleware/auth.js';
import { assertPdfMagicBytes } from '../src/middleware/upload.js';
import { buildReportPdfBuffer } from '../src/services/pdfExportService.js';

test('auth & research Zod validators enforce constraints', () => {
  const badPass = registerSchema.safeParse({
    fullName: 'Ada Lovelace',
    email: 'ada@example.com',
    password: 'weak',
  });
  assert.equal(badPass.success, false);

  const goodUser = registerSchema.safeParse({
    fullName: 'Ada Lovelace',
    email: 'ADA@EXAMPLE.COM',
    password: 'StrongPassword1',
  });
  assert.equal(goodUser.success, true);
  assert.equal(goodUser.data.email, 'ada@example.com');

  const research = startResearchSchema.safeParse({
    question: 'What is the impact of artificial intelligence on education?',
    researchDepth: 'deep',
    sourceMode: 'both',
  });
  assert.equal(research.success, true);

  const followUp = followUpSchema.safeParse({
    question: 'What are the biggest challenges in India?',
  });
  assert.equal(followUp.success, true);
  assert.equal(followUp.data.allowAdditionalSearch, true);
});

test('withRetry retries transient errors and respects AbortSignal', async () => {
  let attempts = 0;
  const result = await withRetry(
    async () => {
      attempts += 1;
      if (attempts < 2) {
        const err = new Error('Rate limited');
        err.statusCode = 429;
        throw err;
      }
      return 'ok';
    },
    { maxRetries: 2, baseDelayMs: 20 }
  );
  assert.equal(result, 'ok');
  assert.equal(attempts, 2);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => withRetry(async () => 'never', { signal: controller.signal }),
    (err) => err.code === 'TASK_CANCELLED'
  );
});

test('PDF chunking preserves page numbers and ranks relevant passages', () => {
  const pages = [
    { pageNumber: 1, text: 'Executive overview of global battery supply chains and lithium mining.' },
    { pageNumber: 2, text: 'Electric vehicles in India face charging infrastructure bottlenecks and grid constraints.' },
    { pageNumber: 3, text: 'Solar microgrids can alleviate rural peak demand for EV fast charging.' },
  ];
  const chunks = chunkPdfPages(pages, 100, 20);
  assert.ok(chunks.length >= 3);
  assert.equal(chunks[0].pageNumber, 1);

  const ranked = retrieveRelevantChunks(chunks, 'electric vehicles charging challenges India', 2);
  assert.ok(ranked.length >= 1);
  assert.equal(ranked[0].pageNumber, 2);
});

test('normalizeSourceUrl strips tracking parameters and trailing slashes', () => {
  const a = normalizeSourceUrl('https://example.com/article/?utm_source=x&id=42#top');
  const b = normalizeSourceUrl('https://example.com/article?id=42');
  assert.equal(a, b);
});

test('JWT signing and verification round-trip', () => {
  const token = signAuthToken({
    id: '11111111-1111-4111-8111-111111111111',
    email: 'researcher@researchx.ai',
    full_name: 'Dr. Researcher',
  });
  const decoded = verifyAuthToken(token);
  assert.equal(decoded.sub, '11111111-1111-4111-8111-111111111111');
  assert.equal(decoded.email, 'researcher@researchx.ai');
});

test('PDF magic bytes validation and PDF report export buffer generation', async () => {
  assert.throws(() => assertPdfMagicBytes(Buffer.from('not a pdf')), /valid PDF/);
  assert.doesNotThrow(() => assertPdfMagicBytes(Buffer.from('%PDF-1.7 test')));

  const pdfBuffer = await buildReportPdfBuffer({
    report: {
      title: 'Sample Research Report',
      report_content: '# Sample\n\n## Executive Summary\nGrounded insight [S1].\n\n- Bullet item',
      created_at: new Date().toISOString(),
    },
    session: { session_code: 'RX-1001-ABC', research_depth: 'standard' },
    claims: [
      {
        claim_text: 'AI improves personalized tutoring outcomes.',
        verification_status: 'Supported',
        confidence_assessment: 'Qualitative consensus across 2 sources',
        explanation: 'Both studies report measurable gains.',
      },
    ],
    sources: [
      {
        citation_key: 'S1',
        source_type: 'web',
        title: 'AI in Education Study',
        source_url: 'https://example.org/ai-edu',
      },
    ],
  });

  assert.ok(Buffer.isBuffer(pdfBuffer));
  assert.equal(pdfBuffer.subarray(0, 5).toString('ascii'), '%PDF-');
});

test('Express API health, auth protection, and Zod validation work end-to-end', async () => {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.success, true);
    assert.equal(healthJson.service, 'ResearchX AI Backend');

    const unauthRes = await fetch(`${baseUrl}/api/dashboard/stats`);
    assert.equal(unauthRes.status, 401);

    const invalidRegRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'A', email: 'bad', password: '123' }),
    });
    assert.equal(invalidRegRes.status, 400);
    const invalidRegJson = await invalidRegRes.json();
    assert.equal(invalidRegJson.error.code, 'VALIDATION_ERROR');

    const notFoundRes = await fetch(`${baseUrl}/api/nonexistent-route`);
    assert.equal(notFoundRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('getModelChain configures primary Gemini model with fast Gemini 3 fallback', () => {
  const chain = getModelChain();
  assert.ok(chain.length >= 2);
  assert.ok(chain.includes('gemini-3.5-flash-lite'));
});
