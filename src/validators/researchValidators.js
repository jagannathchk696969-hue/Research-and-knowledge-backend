import { z } from 'zod';

export const startResearchSchema = z.object({
  question: z
    .string()
    .trim()
    .min(6, 'Please enter a research question of at least 6 characters.')
    .max(2000),
  researchDepth: z.enum(['quick', 'standard', 'deep']).default('standard'),
  sourceMode: z.enum(['web', 'documents', 'both']).default('both'),
  documentIds: z.array(z.string().uuid()).max(10).default([]),
});

export const followUpSchema = z.object({
  question: z
    .string()
    .trim()
    .min(2, 'Please enter a follow-up question.')
    .max(2000),
  allowAdditionalSearch: z.boolean().default(true),
  updateReportIfNeeded: z.boolean().default(true),
});

export const sessionIdParamSchema = z.object({
  sessionId: z.string().uuid('Invalid session ID format.'),
});

export const uuidParamSchema = z.object({
  id: z.string().uuid('Invalid resource ID format.'),
});

