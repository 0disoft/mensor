import { clock, positiveInteger } from './security-time.ts';

export type RequestRateLimitDecision = Readonly<{ allow: true }> | Readonly<{ allow: false; retryAfterSeconds: number }>;

/** Shared implementations must consume atomically. Keys should include the authenticated principal and action. */
export interface RequestRateLimiter {
  consume(key: string, signal?: AbortSignal): RequestRateLimitDecision | Promise<RequestRateLimitDecision>;
}

export class RateLimitError extends Error {
  readonly status = 429;
  readonly code = 'RATE_LIMITED';
  constructor(readonly retryAfterSeconds: number) {
    super('request rate limit exceeded'); positiveInteger(retryAfterSeconds, 'retry-after'); this.name = 'RateLimitError';
  }
}

export class RateLimitUnavailableError extends Error {
  readonly status = 503;
  readonly code = 'RATE_LIMIT_UNAVAILABLE';
  constructor(options?: ErrorOptions) { super('request rate limit service unavailable', options); this.name = 'RateLimitUnavailableError'; }
}

/** Bounds remote adapters even when they ignore their signal; failures are never treated as permission. */
export async function consumeRateLimit(
  limiter: RequestRateLimiter, key: string, options: Readonly<{ signal?: AbortSignal; timeoutMs?: number }> = {},
): Promise<RequestRateLimitDecision> {
  const { signal } = options;
  signal?.throwIfAborted();
  if (typeof key !== 'string' || key.length === 0 || key.length > 4096) throw new TypeError('invalid rate limit key');
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647) throw new RangeError('invalid rate limit timeout');
  const controller = new AbortController();
  const abort = () => controller.abort(signal!.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new RateLimitUnavailableError({
    cause: new DOMException('rate limit operation exceeded its deadline', 'TimeoutError'),
  })), timeoutMs);
  let stop: (() => void) | undefined;
  try {
    const pending = limiter.consume(key, controller.signal);
    const decision = await new Promise<RequestRateLimitDecision>((resolve, reject) => {
      stop = () => reject(controller.signal.reason);
      controller.signal.addEventListener('abort', stop, { once: true });
      Promise.resolve(pending).then(resolve, reject);
      if (controller.signal.aborted) stop();
    });
    signal?.throwIfAborted();
    if (decision === null || typeof decision !== 'object' || typeof decision.allow !== 'boolean') throw new TypeError('invalid rate limit decision');
    if (decision.allow) return Object.freeze({ allow: true });
    positiveInteger(decision.retryAfterSeconds, 'retry-after');
    return Object.freeze({ allow: false, retryAfterSeconds: decision.retryAfterSeconds });
  } catch (cause) {
    signal?.throwIfAborted();
    if (cause instanceof RateLimitUnavailableError) throw cause;
    throw new RateLimitUnavailableError({ cause });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    if (stop !== undefined) controller.signal.removeEventListener('abort', stop);
  }
}

/** Bounded fixed windows, local to this process. Use a shared atomic store across replicas. */
export class InMemoryRateLimiter implements RequestRateLimiter {
  private readonly buckets = new Map<string, { count: number; expires: number }>();
  private readonly now: () => number;
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private lastTime = 0;

  constructor(options: Readonly<{ limit?: number; windowMs?: number; maxKeys?: number; now?: () => number }> = {}) {
    this.limit = positiveInteger(options.limit ?? 30, 'rate limit');
    this.windowMs = positiveInteger(options.windowMs ?? 60_000, 'rate window');
    this.maxKeys = positiveInteger(options.maxKeys ?? 10_000, 'rate capacity');
    this.now = options.now ?? (() => Math.floor(performance.now()));
  }

  consume(key: string, signal?: AbortSignal): RequestRateLimitDecision {
    signal?.throwIfAborted();
    if (typeof key !== 'string' || key.length === 0 || key.length > 4096) throw new TypeError('invalid rate limit key');
    const measured = clock(this.now);
    const now = this.lastTime = Math.max(this.lastTime, measured);
    let bucket = this.buckets.get(key);
    if (bucket !== undefined && bucket.expires <= now) { this.buckets.delete(key); bucket = undefined; }
    if (bucket === undefined) {
      if (this.buckets.size >= this.maxKeys) {
        // Fixed windows are inserted in monotonic expiry order; active capacity costs one probe.
        for (const [candidate, value] of this.buckets) {
          if (value.expires > now) break;
          this.buckets.delete(candidate);
        }
      }
      if (this.buckets.size >= this.maxKeys) return { allow: false, retryAfterSeconds: 1 };
      const expires = now + this.windowMs;
      if (!Number.isSafeInteger(expires)) throw new RangeError('rate window overflow');
      bucket = { count: 0, expires };
      this.buckets.set(key, bucket);
    }
    if (bucket.count >= this.limit) return { allow: false, retryAfterSeconds: Math.max(1, Math.ceil((bucket.expires - now) / 1000)) };
    bucket.count++;
    return { allow: true };
  }
}

export async function assertRateLimit(
  limiter: RequestRateLimiter, key: string, signal?: AbortSignal, options: Readonly<{ timeoutMs?: number }> = {},
): Promise<void> {
  const decision = await consumeRateLimit(limiter, key, { ...options, signal });
  if (decision.allow) return;
  throw new RateLimitError(decision.retryAfterSeconds);
}
