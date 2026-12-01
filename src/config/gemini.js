import { GoogleGenAI } from '@google/genai';
import { env, isGeminiConfigured } from './env.js';
import { AppError, CancelledError, isCancelledError } from '../utils/errors.js';
import { withRetry } from '../utils/retry.js';

let geminiClient = null;
const COOLDOWN_MS = 5 * 60 * 1000;
const overloadedModels = new Map(); // model -> expiresAtMs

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

export function getModelChain() {
  const primary = (env.GEMINI_MODEL || 'gemini-4-hydrogen').trim();
  const fallbacks = String(env.GEMINI_FALLBACK_MODELS || 'gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-4-argon')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  return [...new Set([primary, ...fallbacks])];
}

function getOrderedActiveModels() {
  const now = Date.now();
  const chain = getModelChain();
  const healthy = [];
  const cooled = [];
  for (const model of chain) {
    const until = overloadedModels.get(model);
    if (until && until > now) {
      cooled.push(model);
    } else {
      overloadedModels.delete(model);
      healthy.push(model);
    }
  }
  return [...healthy, ...cooled];
}

function isModelFallbackEligible(err, timedOut = false) {
  if (timedOut) return true;
  if (isCancelledError(err)) return false;
  const status = err?.status ?? err?.statusCode ?? err?.response?.status;
  if (status && [404, 408, 429, 500, 502, 503, 504].includes(status)) {
    return true;
  }
  return /high demand|unavailable|overloaded|rate limit|quota|resource_exhausted|timeout|abort|503|429|not found/i.test(
    err?.message || ''
  );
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
 * Executes an interaction across the ordered model chain, switching immediately
 * to fast Gemini 3 fallback models on 503/429/overload or timeout.
 */
async function executeWithModelFallback({ runForModel, signal, onRetry, onFallback, timeoutMs = 15000 }) {
  const models = getOrderedActiveModels();
  let lastError;

  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    if (signal?.aborted) throw new CancelledError();

    const hasNextModel = i < models.length - 1;
    const perModelTimeout = i === 0 && hasNextModel ? timeoutMs : Math.max(timeoutMs, 45000);
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(new Error(`${model} timed out after ${perModelTimeout}ms`)), perModelTimeout);

    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutController.signal])
      : timeoutController.signal;

    try {
      const result = await withRetry(
        async () => {
          if (signal?.aborted) throw new CancelledError();
          return runForModel(model, combinedSignal);
        },
        {
          // Switch immediately to fallback when available; only retry on the last model
          maxRetries: hasNextModel ? 0 : 1,
          baseDelayMs: 700,
          maxDelayMs: 2500,
          signal: combinedSignal,
          onRetry: (info) => onRetry?.({ ...info, model }),
        }
      );
      clearTimeout(timer);
      return result;
    } catch (err) {
      clearTimeout(timer);
      if (signal?.aborted) {
        throw new CancelledError();
      }
      const timedOut = timeoutController.signal.aborted;
      lastError = timedOut ? new AppError(`${model} timed out under high load.`, 504, 'GEMINI_TIMEOUT') : err;

      if (hasNextModel && isModelFallbackEligible(err, timedOut)) {
        overloadedModels.set(model, Date.now() + COOLDOWN_MS);
        const nextModel = models[i + 1];
        await onFallback?.({
          fromModel: model,
          toModel: nextModel,
          reason: lastError.message || 'Model unavailable',
        });
        continue;
      }
      throw lastError;
    }
  }

  throw lastError;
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
  onFallback,
}) {
  const client = getGeminiClient();

  return executeWithModelFallback({
    signal,
    onRetry,
    onFallback,
    timeoutMs: maxOutputTokens > 32768 ? 35000 : 15000,
    runForModel: async (model, attemptSignal) => {
      const params = {
        model,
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

      const interaction = await client.interactions.create(params, { signal: attemptSignal });
      const rawText = extractOutputText(interaction);
      if (!rawText) {
        throw new AppError(`Gemini (${model}) returned an empty response.`, 502, 'GEMINI_EMPTY_RESPONSE');
      }

      let parsedJson;
      try {
        parsedJson = JSON.parse(stripJsonFences(rawText));
      } catch (parseErr) {
        throw new AppError(
          `Gemini (${model}) returned malformed JSON output: ${parseErr.message}`,
          502,
          'GEMINI_INVALID_JSON'
        );
      }

      if (zodSchema) {
        const validated = zodSchema.safeParse(parsedJson);
        if (!validated.success) {
          throw new AppError(
            `Gemini (${model}) structured output failed schema validation.`,
            502,
            'GEMINI_SCHEMA_MISMATCH',
            validated.error.flatten()
          );
        }
        return {
          data: validated.data,
          modelUsed: model,
          interactionId: interaction.id,
          usage: interaction.usage || null,
        };
      }

      return {
        data: parsedJson,
        modelUsed: model,
        interactionId: interaction.id,
        usage: interaction.usage || null,
      };
    },
  });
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
  onFallback,
}) {
  const client = getGeminiClient();

  return executeWithModelFallback({
    signal,
    onRetry,
    onFallback,
    timeoutMs: 15000,
    runForModel: async (model, attemptSignal) => {
      const params = {
        model,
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

      const interaction = await client.interactions.create(params, { signal: attemptSignal });
      const text = extractOutputText(interaction);
      if (!text) {
        throw new AppError(`Gemini (${model}) returned an empty text response.`, 502, 'GEMINI_EMPTY_RESPONSE');
      }

      return {
        text,
        modelUsed: model,
        interactionId: interaction.id,
        usage: interaction.usage || null,
      };
    },
  });
}
