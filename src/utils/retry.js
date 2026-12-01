import { CancelledError, isCancelledError } from './errors.js';

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new CancelledError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function defaultShouldRetry(err) {
  if (isCancelledError(err)) return false;
  const status = err?.status ?? err?.statusCode ?? err?.response?.status;
  if (status) {
    return status === 408 || status === 429 || (status >= 500 && status < 600);
  }
  const code = err?.code || '';
  return ['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code)
    || /rate limit|timeout|temporar|unavailable|network/i.test(err?.message || '');
}

/**
 * Executes an async operation with bounded retries and exponential backoff + jitter.
 */
export async function withRetry(fn, options = {}) {
  const {
    maxRetries = 2,
    baseDelayMs = 800,
    maxDelayMs = 8000,
    signal,
    shouldRetry = defaultShouldRetry,
    onRetry,
  } = options;

  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (signal?.aborted) {
      throw new CancelledError();
    }
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (attempt >= maxRetries || !shouldRetry(err)) {
        throw err;
      }
      const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt));
      const jitter = Math.floor(Math.random() * 250);
      const delayMs = exp + jitter;
      if (onRetry) {
        onRetry({ attempt: attempt + 1, maxRetries, delayMs, error: err });
      }
      await sleep(delayMs, signal);
    }
  }
  throw lastError;
}

