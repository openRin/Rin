const DEFAULT_BASE_DELAYS_MS = [150, 350, 750, 1500] as const;

export interface R2RetryOptions {
  baseDelaysMs?: readonly number[];
  maxRetries?: number;
  jitterRatio?: number;
  sleepFn?: (ms: number) => Promise<void>;
  randomFn?: () => number;
}

const R2_RATE_LIMIT_RE =
  /\b10058\b|reduce your concurrent request rate for the same object|\bhttp\s*(?:429|503)\b|\bstatus(?:\s+code)?\s*[:=]?\s*(?:429|503)\b|\b(?:429|503)\b|too many requests|service unavailable/i;

export function isR2RateLimitError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === "object") {
    const rec = err as { status?: unknown; code?: unknown; message?: unknown; cause?: unknown };
    if (rec.status === 429 || rec.status === 503 || rec.code === 10058 || rec.code === "10058") {
      return true;
    }
    if (typeof rec.message === "string" && R2_RATE_LIMIT_RE.test(rec.message)) {
      return true;
    }
    if (rec.cause && rec.cause !== err) {
      return isR2RateLimitError(rec.cause);
    }
    return false;
  }
  return typeof err === "string" && R2_RATE_LIMIT_RE.test(err);
}

function defaultSleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitR2Backoff(
  baseMs: number,
  options?: Pick<R2RetryOptions, "jitterRatio" | "sleepFn" | "randomFn">,
): Promise<void> {
  const sleepFn = options?.sleepFn ?? defaultSleep;
  if (baseMs <= 0) {
    await sleepFn(0);
    return;
  }
  const jitterRatio = options?.jitterRatio ?? 0.35;
  const random = (options?.randomFn ?? Math.random)();
  const delay = Math.max(0, Math.round(baseMs * (1 + random * jitterRatio)));
  await sleepFn(delay);
}

export type R2PutValue = ReadableStream | ArrayBuffer | ArrayBufferView | string | null | Blob;

export async function putR2WithRetry(
  bucket: R2Bucket,
  key: string,
  value: R2PutValue,
  options?: R2PutOptions,
  retryOptions?: R2RetryOptions,
): Promise<R2Object | null> {
  const baseDelays = retryOptions?.baseDelaysMs ?? DEFAULT_BASE_DELAYS_MS;
  const maxRetries = retryOptions?.maxRetries ?? baseDelays.length;
  for (let attempt = 0; ; attempt++) {
    try {
      return await bucket.put(key, value, options);
    } catch (err) {
      if (!isR2RateLimitError(err) || attempt >= maxRetries) {
        throw err;
      }
      const baseMs = baseDelays[attempt] ?? baseDelays[baseDelays.length - 1] ?? 1500;
      await waitR2Backoff(baseMs, retryOptions);
    }
  }
}
