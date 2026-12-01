import { GoogleGenAI } from '@google/genai';
import { env, isGeminiConfigured } from './env.js';
import { AppError, CancelledError } from '../utils/errors.js';
import { withRetry } from '../utils/retry.js';

let geminiClient = null;

export function getGeminiClient() {
  if (!isGeminiConfigured()) {
    throw new AppError(
      'Google Gemini API is not configured. Set GEMINI_API_KEY in backend/.env.',
      503,
      'GEMINI_NOT_CONFIGURED'
    );
  }
  if (!geminiClient) {
    geminiClient = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  }
  return geminiClient;
}

function extractOutputText(interaction) {
  if (interaction?.output_text && typeof interaction.output_text === 'string') {
    return interaction.output_text;
  }
  const steps = interaction?.steps;
  if (Array.isArray(steps)) {
    const texts = [];
    for (const step of steps) {
      if (step?.type === 'model_output' && Array.isArray(step.content)) {
        for (const item of step.content) {
          if (item?.type === 'text' && typeof item.text === 'string') {
            texts.push(item.text);
          }
        }
      }
    }
    if (texts.length > 0) {
      return texts.join('');
    }
  }
  return '';
}

function stripJsonFences(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('```')) {
    return trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  return trimmed;
}

/**
 * Invokes Gemini Interactions API with structured JSON output and Zod validation.
 */
export async function generateStructuredJson({
  prompt,
  systemInstruction,
  jsonSchema,
  zodSchema,
  thinkingLevel = 'medium',
  maxOutputTokens = 32768,
  previousInteractionId,
  signal,
  onRetry,
}) {
  const client = getGeminiClient();

  return withRetry(
    async () => {
      if (signal?.aborted) throw new CancelledError();

      const params = {
        model: env.GEMINI_MODEL || 'gemini-4-hydrogen',
        input: prompt,
        system_instruction: systemInstruction,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: jsonSchema,
        },
        generation_config: {
          thinking_level: thinkingLevel,
          max_output_tokens: Math.max(32768, maxOutputTokens),
        },
      };

      if (previousInteractionId) {
        params.previous_interaction_id = previousInteractionId;
      }

      const interaction = await client.interactions.create(params, signal ? { signal } : undefined);
      const rawText = extractOutputText(interaction);
      if (!rawText) {
        throw new AppError('Gemini returned an empty response.', 502, 'GEMINI_EMPTY_RESPONSE');
      }

      let parsedJson;
      try {
        parsedJson = JSON.parse(stripJsonFences(rawText));
      } catch (parseErr) {
        throw new AppError(
          `Gemini returned malformed JSON output: ${parseErr.message}`,
          502,
          'GEMINI_INVALID_JSON'
        );
      }

      if (zodSchema) {
        const validated = zodSchema.safeParse(parsedJson);
        if (!validated.success) {
          throw new AppError(
            'Gemini structured output failed schema validation.',
            502,
            'GEMINI_SCHEMA_MISMATCH',
            validated.error.flatten()
          );
        }
        return {
          data: validated.data,
          interactionId: interaction.id,
          usage: interaction.usage || null,
        };
      }

      return {
        data: parsedJson,
        interactionId: interaction.id,
        usage: interaction.usage || null,
      };
    },
    { maxRetries: 2, baseDelayMs: 1000, signal, onRetry }
  );
}

/**
 * Invokes Gemini Interactions API for freeform or markdown text generation.
 */
export async function generateText({
  prompt,
  systemInstruction,
  thinkingLevel = 'medium',
  maxOutputTokens = 32768,
  previousInteractionId,
  signal,
  onRetry,
}) {
  const client = getGeminiClient();

  return withRetry(
    async () => {
      if (signal?.aborted) throw new CancelledError();

      const params = {
        model: env.GEMINI_MODEL || 'gemini-4-hydrogen',
        input: prompt,
        system_instruction: systemInstruction,
        generation_config: {
          thinking_level: thinkingLevel,
          max_output_tokens: Math.max(32768, maxOutputTokens),
        },
      };

      if (previousInteractionId) {
        params.previous_interaction_id = previousInteractionId;
      }

      const interaction = await client.interactions.create(params, signal ? { signal } : undefined);
      const text = extractOutputText(interaction);
      if (!text) {
        throw new AppError('Gemini returned an empty text response.', 502, 'GEMINI_EMPTY_RESPONSE');
      }

      return {
        text,
        interactionId: interaction.id,
        usage: interaction.usage || null,
      };
    },
    { maxRetries: 2, baseDelayMs: 1000, signal, onRetry }
  );
}

