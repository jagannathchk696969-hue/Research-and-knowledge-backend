import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(5000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  FRONTEND_URL: z.string().default('http://localhost:5173'),
  JWT_SECRET: z.string().min(16).default('dev-only-insecure-secret-change-in-production'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  SUPABASE_URL: z.string().optional().default(''),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().default(''),
  SUPABASE_STORAGE_BUCKET: z.string().default('research-documents'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL: z.string().default('gemini-4-hydrogen'),
  GEMINI_FALLBACK_MODELS: z
    .string()
    .default('gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-4-argon'),
  TAVILY_API_KEY: z.string().optional().default(''),
  BREVO_API_KEY: z.string().optional().default(''),
  BREVO_SENDER_EMAIL: z.string().default('noreply@researchx.ai'),
  BREVO_SENDER_NAME: z.string().default('ResearchX AI'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

export function isSupabaseConfigured() {
  return Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
}

export function isGeminiConfigured() {
  return Boolean(env.GEMINI_API_KEY);
}

export function isTavilyConfigured() {
  return Boolean(env.TAVILY_API_KEY);
}

export function isBrevoConfigured() {
  return Boolean(env.BREVO_API_KEY);
}

