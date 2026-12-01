import { z } from 'zod';
import { generateStructuredJson } from '../config/gemini.js';

export const verificationOutputSchema = z.object({
  claims: z
    .array(
      z.object({
        claimText: z.string().min(8),
        supportingCitations: z.array(z.string()).default([]),
        contradictingCitations: z.array(z.string()).default([]),
        verificationStatus: z.enum([
          'Supported',
          'Partially Supported',
          'Conflicting Evidence',
          'Unverified',
        ]),
        confidenceAssessment: z.string().min(4),
        explanation: z.string().min(8),
      })
    )
    .min(1)
    .max(20),
  overallConflictsSummary: z.string(),
});

const verificationJsonSchema = {
  type: 'object',
  properties: {
    claims: {
      type: 'array',
      minItems: 1,
      maxItems: 20,
      items: {
        type: 'object',
        properties: {
          claimText: { type: 'string', description: 'Specific factual claim derived from the collected evidence.' },
          supportingCitations: {
            type: 'array',
            items: { type: 'string' },
            description: 'Citation keys (e.g., S1, D2) from the provided sources that support this claim.',
          },
          contradictingCitations: {
            type: 'array',
            items: { type: 'string' },
            description: 'Citation keys (e.g., S3, D1) that contradict or qualify this claim.',
          },
          verificationStatus: {
            type: 'string',
            enum: ['Supported', 'Partially Supported', 'Conflicting Evidence', 'Unverified'],
          },
          confidenceAssessment: {
            type: 'string',
            description:
              'Qualitative assessment (e.g., High source consensus, Moderate single-source support, Low/disputed). Never claim statistical probability.',
          },
          explanation: {
            type: 'string',
            description: 'Explanation of agreement, contradictions, recency limitations, or uncertainty.',
          },
        },
        required: [
          'claimText',
          'supportingCitations',
          'contradictingCitations',
          'verificationStatus',
          'confidenceAssessment',
          'explanation',
        ],
      },
    },
    overallConflictsSummary: {
      type: 'string',
      description: 'Concise synthesis of contradictions, weak sources, and evidence gaps across all sources.',
    },
  },
  required: ['claims', 'overallConflictsSummary'],
};

export async function runVerificationAgent({
  question,
  sources,
  researchDepth = 'standard',
  signal,
  onRetry,
  onFallback,
}) {
  if (!sources || sources.length === 0) {
    return {
      claims: [],
      overallConflictsSummary: 'No external or uploaded sources were retrieved to verify claims.',
    };
  }

  const validKeySet = new Set(sources.map((s) => s.citationKey));

  const formattedSources = sources
    .map((s) => {
      const meta =
        s.sourceType === 'pdf'
          ? `PDF Document (Page ${s.pageNumber || 1})`
          : `Web URL: ${s.sourceUrl}${s.publishedDate ? ` | Published: ${s.publishedDate}` : ''}`;
      return `[${s.citationKey}] ${s.title}\nSource Meta: ${meta}\nEvidence Excerpt:\n${String(
        s.extractedContent || ''
      ).slice(0, 1400)}`;
    })
    .join('\n\n---\n\n');

  const claimTarget = researchDepth === 'quick' ? '6-10' : researchDepth === 'deep' ? '12-18' : '8-14';

  const systemInstruction = `You are Agent 3 (Verification Agent) in ResearchX AI.
Your job is to rigorously cross-examine retrieved evidence, extract ${claimTarget} important factual claims relevant to the research question, and evaluate each claim objectively.
CRITICAL RULES:
1. Only cite citation keys that actually exist in the provided source list (${[...validKeySet].join(', ')}). Never invent keys or sources.
2. Separate verified facts from uncertain, outdated, single-source, or conflicting claims.
3. Explicitly detect conflicting statements across sources and mark them "Conflicting Evidence".
4. Qualitative confidenceAssessment ONLY (e.g., "Strong qualitative consensus across multiple sources", "Moderate — single recent source", "Low — conflicting or incomplete evidence"). NEVER express confidence as a percentage or statistically proven probability.
5. Return strict JSON matching the schema.`;

  const prompt = `Research Question: "${question}"

Collected Sources (${sources.length} total):
${formattedSources}

Analyze all evidence, identify ${claimTarget} key claims, map supporting and contradicting citation keys, assign verification statuses, and summarize any conflicts or evidence gaps.`;

  const thinkingLevel = researchDepth === 'quick' ? 'low' : researchDepth === 'deep' ? 'high' : 'medium';

  const result = await generateStructuredJson({
    prompt,
    systemInstruction,
    jsonSchema: verificationJsonSchema,
    zodSchema: verificationOutputSchema,
    thinkingLevel,
    maxOutputTokens: 32768,
    signal,
    onRetry,
    onFallback,
  });

  // Ground citation keys strictly against actual collected sources
  const groundedClaims = result.data.claims.map((claim) => {
    const supporting = claim.supportingCitations.filter((k) => validKeySet.has(k));
    const contradicting = claim.contradictingCitations.filter((k) => validKeySet.has(k));

    let status = claim.verificationStatus;
    if (supporting.length === 0 && contradicting.length === 0) {
      status = 'Unverified';
    } else if (supporting.length > 0 && contradicting.length > 0 && status === 'Supported') {
      status = 'Conflicting Evidence';
    }

    return {
      ...claim,
      supportingCitations: [...new Set(supporting)],
      contradictingCitations: [...new Set(contradicting)],
      verificationStatus: status,
    };
  });

  return {
    claims: groundedClaims,
    overallConflictsSummary: result.data.overallConflictsSummary,
    interactionId: result.interactionId,
  };
}

