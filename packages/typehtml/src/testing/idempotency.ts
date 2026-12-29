import type { IdempotencyClaim, IdempotencyStore } from '../form/idempotency-core.ts';
import { digestIdempotencyValue } from '../form/idempotency-codec.ts';
import { createIdempotencyKey, sha256Utf8 } from '../runtime/fetch-crypto.ts';

// Stop waiting even if a host callback ignores cancellation. Already-started writes may still settle.
async function runOperation<T>(signal: AbortSignal | undefined, operation: () => T | Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  const pending = operation();
  if (!signal) return pending;
  let abort: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const value = await Promise.race([stopped, pending]);
    signal.throwIfAborted();
    return value;
  } finally { if (abort) signal.removeEventListener('abort', abort); }
}

/** Writes synthetic records. Use a disposable store that honors claim.now and never recycles keys. */
export async function verifyIdempotencyStore(store: IdempotencyStore, options: {
  readonly digest?: (input: unknown) => string | Promise<string>;
  readonly signal?: AbortSignal;
} = {}): Promise<Readonly<{ status: 'passed'; checks: readonly string[] }>> {
  const { signal } = options;
  const checks: string[] = [];
  const check = (name: string, passed: boolean) => {
    signal?.throwIfAborted();
    if (!passed) throw new Error('Idempotency store check failed: ' + name);
    checks.push(name);
  };
  const digest = options.digest ?? (input => digestIdempotencyValue(input, sha256Utf8));
  const inputDigest = await runOperation(signal, () => digest({ z: ['한😀', null, false, 1e-7], a: { b: '\n', a: '\ud800' } }));
  check('canonical SHA-256', inputDigest === '7a175fb5e396146e0638242c2806882fb809970099e1681f932a05740daf05f6');
  const now = Date.now();
  const first: IdempotencyClaim = {
    scope: 'typehtml-store-check/' + createIdempotencyKey(), key: createIdempotencyKey(),
    inputDigest, token: createIdempotencyKey(), now, expiresAt: now + 60_000,
  };
  const second = { ...first, token: createIdempotencyKey() };
  const claim = (value: IdempotencyClaim) => runOperation(signal, () => store.claim(value, signal));
  const complete = (value: IdempotencyClaim, token: string, json: string) =>
    runOperation(signal, () => store.complete(value, token, json, signal));
  const markUnknown = (value: IdempotencyClaim, token: string) =>
    runOperation(signal, () => store.markUnknown(value, token, signal));
  const [a, b] = await Promise.all([claim(first), claim(second)]);
  check('one concurrent winner', (a.status === 'claimed' && b.status === 'busy') ||
    (b.status === 'claimed' && a.status === 'busy'));
  const [winner, loser] = a.status === 'claimed' ? [first, second] : [second, first];
  const conflict = { ...loser, inputDigest: '0'.repeat(64) };
  const json = '{"receipt":"한😀"}';
  check('pending conflict', (await claim(conflict)).status === 'conflict');
  check('stale completion', await complete(loser, loser.token, json) === false);
  check('stale uncertainty', await markUnknown(loser, loser.token) === false);
  check('digest fencing', await complete(conflict, winner.token, json) === false &&
    await markUnknown(conflict, winner.token) === false);
  check('complete', await complete(winner, winner.token, json) === true);
  check('terminal receipt', await complete(winner, winner.token, 'null') === false &&
    await markUnknown(winner, winner.token) === false);
  const replay = await claim({ ...loser, now: winner.expiresAt - 1, expiresAt: winner.expiresAt + 60_000 });
  check('replay original result and expiry', replay.status === 'replay' && replay.json === json && replay.expiresAt === winner.expiresAt);
  const expired = { ...loser, now: winner.expiresAt, expiresAt: winner.expiresAt + 60_000 };
  check('expiry tombstone', (await claim(expired)).status === 'expired' && (await claim(expired)).status === 'expired');
  check('expired conflict', (await claim({ ...expired, inputDigest: conflict.inputDigest })).status === 'conflict');
  check('key isolation', (await claim({ ...first, key: createIdempotencyKey(), token: createIdempotencyKey() })).status === 'claimed');
  const uncertain = { ...first, scope: first.scope + '/other', token: createIdempotencyKey() };
  check('scope isolation', (await claim(uncertain)).status === 'claimed');
  check('mark unknown', await markUnknown(uncertain, uncertain.token) === true);
  check('unknown blocks execution', (await claim({ ...uncertain, token: second.token })).status === 'unknown' &&
    await complete(uncertain, uncertain.token, json) === false);
  return Object.freeze({ status: 'passed', checks: Object.freeze(checks) });
}
