import { z } from 'zod';
import { generateStructuredJson } from '../config/gemini.js';

export const planningOutputSchema = z.object({
  title: z.string().min(4),
  topic: z.string().min(2),
  objectiveSummary: z.string().min(10),
  executionStrategy: z.string().min(10),
  subQuestions: z
    .array(
      z.object({
        question: z.string().min(5),
        rationale: z.string().min(5),
        searchQuery: z.string().min(3),
        recommendedSources: z.array(z.enum(['web', 'pdf'])).min(1),
      })
    )
    .min(4)
    .max(8),
});

const planningJsonSchema = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Concise professional title for the research report.' },
    topic: { type: 'string', description: 'Core research topic/domain.' },
    objectiveSummary: { type: 'string', description: 'Clear statement of the research objective.' },
    executionStrategy: { type: 'string', description: 'Summary of how sources will be gathered and cross-checked.' },
    subQuestions: {
      type: 'array',
      minItems: 4,
      maxItems: 8,
      items: {
        type: 'object',
        properties: {
          question: { type: 'string', description: 'Specific research sub-question.' },
          rationale: { type: 'string', description: 'Why this sub-question matters to the main objective.' },
          searchQuery: { type: 'string', description: 'Focused web/document search query for this sub-question.' },
          recommendedSources: {
            type: 'array',
            items: { type: 'string', enum: ['web', 'pdf'] },
            minItems: 1,
          },
        },
        required: ['question', 'rationale', 'searchQuery', 'recommendedSources'],
      },
    },
  },
  required: ['title', 'topic', 'objectiveSummary', 'executionStrategy', 'subQuestions'],
};

const DEPTH_TARGETS = {
  quick: { minQ: 4, maxQ: 5, thinking: 'low' },
  standard: { minQ: 5, maxQ: 6, thinking: 'medium' },
  deep: { minQ: 6, maxQ: 8, thinking: 'high' },
};

export async function runPlanningAgent({
  question,
  researchDepth = 'standard',
  sourceMode = 'both',
  availableDocumentNames = [],
  signal,
  onRetry,
  onFallback,
}) {
  const depthCfg = DEPTH_TARGETS[researchDepth] || DEPTH_TARGETS.standard;

  const systemInstruction = `You are Agent 1 (Planning Agent) in ResearchX AI, an autonomous multi-agent research platform.
Decompose the user's research question into ${depthCfg.minQ} to ${depthCfg.maxQ} non-overlapping, investigable sub-questions.
Determine the optimal source types ('web', 'pdf', or both) respecting the user's selected source mode: "${sourceMode}".
Craft crisp, high-signal search queries (4-10 words each) suitable for web search engines and document retrieval.
Return valid JSON strictly matching the schema.`;

  const docContext =
    availableDocumentNames.length > 0
      ? `Uploaded PDF documents available in workspace: ${availableDocumentNames.join(', ')}.`
      : 'No uploaded PDF documents are attached for this session.';

  const prompt = `Main Research Question: "${question}"
Research Depth: ${researchDepth} (target ${depthCfg.minQ}-${depthCfg.maxQ} sub-questions)
Source Mode: ${sourceMode}
${docContext}

Produce the research title, topic, objective summary, execution strategy, and structured sub-questions.`;

  const result = await generateStructuredJson({
    prompt,
    systemInstruction,
    jsonSchema: planningJsonSchema,
    zodSchema: planningOutputSchema,
    thinkingLevel: depthCfg.thinking,
    maxOutputTokens: 32768,
    signal,
    onRetry,
    onFallback,
  });

  // Enforce source mode constraint cleanly
  const normalizedSubQuestions = result.data.subQuestions.map((sq) => {
    let sources = sq.recommendedSources;
    if (sourceMode === 'web') sources = ['web'];
    else if (sourceMode === 'documents') sources = ['pdf'];
    return {
      ...sq,
      recommendedSources: sources,
    };
  });

  return {
    ...result.data,
    subQuestions: normalizedSubQuestions,
    interactionId: result.interactionId,
  };
}

