import { createClient } from '@supabase/supabase-js';
import { env, isSupabaseConfigured } from './env.js';
import { AppError } from '../utils/errors.js';

let adminClient = null;

function isTransientNetworkError(err) {
  const msg = `${err?.message || ''} ${err?.cause?.message || ''} ${err?.cause?.code || ''}`;
  return /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|network/i.test(
    msg
  );
}

/**
 * Custom fetch wrapper for Supabase JS client that prevents Node/undici
 * idle keep-alive socket drops and transient DNS/network errors from failing requests.
 */
async function resilientSupabaseFetch(input, init = {}) {
  const maxRetries = 2;
  let lastError;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const response = await fetch(input, init);
      if (attempt < maxRetries && [502, 503, 504].includes(response.status)) {
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (init?.signal?.aborted || attempt >= maxRetries || !isTransientNetworkError(err)) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    }
  }

  throw lastError;
}

export function getSupabaseAdmin() {
  if (!isSupabaseConfigured()) {
    throw new AppError(
      'Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in backend/.env.',
      503,
      'SUPABASE_NOT_CONFIGURED'
    );
  }
  if (!adminClient) {
    adminClient = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      global: {
        fetch: resilientSupabaseFetch,
      },
    });
  }
  return adminClient;
}
