import { z } from 'zod';
import { generateStructuredJson } from '../config/gemini.js';

export const reportOutputSchema = z.object({
  title: z.string().min(4),
  executiveSummary: z.string().min(20),
  researchObjective: z.string().min(10),
  researchMethodology: z.string().min(10),
  researchQuestions: z.array(z.string()).min(1),
  keyFindings: z.array(z.string()).min(1),
  detailedAnalysis: z.string().min(40),
  advantages: z.array(z.string()).default([]),
  disadvantages: z.array(z.string()).default([]),
  conflictingInformation: z.string().min(10),
  sourceCitationsSummary: z.string().min(10),
  limitations: z.array(z.string()).min(1),
  openQuestions: z.array(z.string()).min(1),
  finalConclusion: z.string().min(20),
});

const reportJsonSchema = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    executiveSummary: { type: 'string' },
    researchObjective: { type: 'string' },
    researchMethodology: { type: 'string' },
    researchQuestions: { type: 'array', items: { type: 'string' } },
    keyFindings: { type: 'array', items: { type: 'string' } },
    detailedAnalysis: { type: 'string', description: 'Rich multi-paragraph markdown analysis with inline [S1], [D1] citations.' },
    advantages: { type: 'array', items: { type: 'string' } },
    disadvantages: { type: 'array', items: { type: 'string' } },
    conflictingInformation: { type: 'string' },
    sourceCitationsSummary: { type: 'string' },
    limitations: { type: 'array', items: { type: 'string' } },
    openQuestions: { type: 'array', items: { type: 'string' } },
    finalConclusion: { type: 'string' },
  },
  required: [
    'title',
    'executiveSummary',
    'researchObjective',
    'researchMethodology',
    'researchQuestions',
    'keyFindings',
    'detailedAnalysis',
    'advantages',
    'disadvantages',
    'conflictingInformation',
    'sourceCitationsSummary',
    'limitations',
    'openQuestions',
    'finalConclusion',
  ],
};

function formatMarkdownReport(sections, sources) {
  const bullets = (items) => (items.length ? items.map((i) => `- ${i}`).join('\n') : '- None identified from retrieved sources.');
  const numbered = (items) => (items.length ? items.map((i, idx) => `${idx + 1}. ${i}`).join('\n') : '1. No sub-questions recorded.');

  const referencesList = sources
    .map((s) => {
      if (s.sourceType === 'pdf') {
        return `- **[${s.citationKey}]** ${s.title} *(Uploaded PDF Document, Page ${s.pageNumber || 1})*`;
      }
      return `- **[${s.citationKey}]** [${s.title}](${s.sourceUrl})${s.publishedDate ? ` *(Published: ${s.publishedDate})*` : ''}`;
    })
    .join('\n');

  return `# ${sections.title}

## 1. Research Title
**${sections.title}**

## 2. Executive Summary
${sections.executiveSummary}

## 3. Research Objective
${sections.researchObjective}

## 4. Research Methodology
${sections.researchMethodology}

## 5. Research Questions
${numbered(sections.researchQuestions)}

## 6. Key Findings
${bullets(sections.keyFindings)}

## 7. Detailed Analysis
${sections.detailedAnalysis}

## 8. Advantages and Disadvantages
### Advantages & Opportunities
${bullets(sections.advantages)}

### Disadvantages & Risks
${bullets(sections.disadvantages)}

## 9. Conflicting Information
${sections.conflictingInformation}

## 10. Source Citations Overview
${sections.sourceCitationsSummary}

## 11. Limitations
${bullets(sections.limitations)}

## 12. Open Questions
${bullets(sections.openQuestions)}

## 13. Final Conclusion
${sections.finalConclusion}

## 14. References
${referencesList || '- No external references retrieved.'}
`;
}

export async function runReportGenerationAgent({
  title,
  question,
  plan,
  subQuestions,
  sources,
  claims,
  conflictsSummary,
  researchDepth = 'standard',
  signal,
  onRetry,
  onFallback,
}) {
  const sourceCatalog = sources
    .map((s) => {
      const origin = s.sourceType === 'pdf' ? `PDF Page ${s.pageNumber || 1}` : s.sourceUrl;
      return `[${s.citationKey}] ${s.title} (${origin})\nExcerpt: ${String(s.extractedContent || '').slice(0, 1100)}`;
    })
    .join('\n\n');

  const claimCatalog = claims
    .map(
      (c, idx) =>
        `${idx + 1}. [${c.verificationStatus}] ${c.claimText} | Supporting: [${c.supportingCitations.join(', ')}] | Contradicting: [${c.contradictingCitations.join(', ')}] | Assessment: ${c.confidenceAssessment} — ${c.explanation}`
    )
    .join('\n');

  const systemInstruction = `You are Agent 4 (Report Generation Agent) in ResearchX AI.
Synthesize the verified research evidence into an authoritative, publication-grade research report.
CRITICAL CITATION RULES:
1. Every important factual claim in executiveSummary, keyFindings, detailedAnalysis, advantages, disadvantages, conflictingInformation, and finalConclusion MUST include inline bracketed citations matching the exact citation keys provided (e.g. [S1], [D2]).
2. NEVER invent URLs, statistics, or citation keys that are not in the Source Catalog.
3. Explicitly note where evidence is partial, conflicting, or unverified based on the Verification Agent's findings.
4. Never describe qualitative confidence as a statistically proven probability.
5. Return strict JSON matching all required sections.`;

  const prompt = `Suggested Title: "${title}"
Original Research Question: "${question}"
Objective Summary: "${plan?.objectiveSummary || question}"
Execution Strategy: "${plan?.executionStrategy || 'Multi-agent planning, tool-backed retrieval, and cross-source verification.'}"

Sub-Questions Investigated:
${subQuestions.map((sq, i) => `${i + 1}. ${sq.question}`).join('\n')}

Verified Claims Summary:
${claimCatalog || 'No structured claims were verified.'}

Overall Conflicts & Gaps Summary:
${conflictsSummary || 'None noted.'}

Source Catalog (${sources.length} grounded sources):
${sourceCatalog || 'No sources retrieved.'}

Generate the complete structured research report sections.`;

  const thinkingLevel = researchDepth === 'quick' ? 'low' : researchDepth === 'deep' ? 'high' : 'medium';

  const result = await generateStructuredJson({
    prompt,
    systemInstruction,
    jsonSchema: reportJsonSchema,
    zodSchema: reportOutputSchema,
    thinkingLevel,
    maxOutputTokens: 65536,
    signal,
    onRetry,
    onFallback,
  });

  const markdownContent = formatMarkdownReport(result.data, sources);

  return {
    title: result.data.title,
    structuredSections: result.data,
    reportContent: markdownContent,
    interactionId: result.interactionId,
  };
}

