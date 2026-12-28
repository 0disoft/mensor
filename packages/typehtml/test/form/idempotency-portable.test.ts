import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { prepareContractActionExecution, prepareContractActionIdentity } from '../../src/form/contract-idempotency.ts';
import { digestIdempotencyValue } from '../../src/form/idempotency-codec.ts';
import { encodeIdempotencyValue, executeIdempotent, idempotencyDigest, InMemoryIdempotencyStore } from '../../src/form/idempotency.ts';
import { sha256Utf8 } from '../../src/runtime/fetch-crypto.ts';

// Fixed using the 1.27.0 archive, including escaped UTF-16, exponent notation and raw UTF-8.
const input = { z: ['한😀', null, false, 1e-7], a: { b: '\n', a: '\ud800' } };
const canonical = '{"a":{"a":"\\ud800","b":"\\n"},"z":["한😀",null,false,1e-7]}';
const digest = '7a175fb5e396146e0638242c2806882fb809970099e1681f932a05740daf05f6';
const action = { formId: 'purchase', actionId: 'send', contractSha256: 'a'.repeat(64) };
const context = { request: new Request('https://example.test/send'), requestKey: 'request_1234567890', input, principal: { id: 'team/한' } };
const principalScope = (principal: { id: string }) => principal.id;
const webDigest = (value: unknown) => digestIdempotencyValue(value, sha256Utf8);

test('1.27 canonical bytes, SHA-256 and scope agree across sync and async runtimes', async () => {
  const utf8 = new TextEncoder();
  expect(utf8.encode(encodeIdempotencyValue(input))).toEqual(utf8.encode(canonical));
  const sync: string = idempotencyDigest(input);
  expect(sync).toBe(digest);
  const asyncHash: Promise<string> = webDigest(input);
  expect(await asyncHash).toBe(digest);
  const identity = { scope: '["typehtml-contract-action/1","purchase","send","team/한"]', key: context.requestKey, inputDigest: digest };
  expect(prepareContractActionIdentity(action, { principalScope }, idempotencyDigest)(context)).toEqual(identity);
  expect(await prepareContractActionIdentity(action, { principalScope }, webDigest)(context)).toEqual(identity);
  const exact = '😀'.repeat(16383) + 'é';
  expect(utf8.encode(encodeIdempotencyValue(exact)).length).toBe(65536);
  expect(() => webDigest(exact + 'a')).toThrow('64 KiB');
});

test('async contract execution and the Node facade share one claim and receipt', async () => {
  const store = new InMemoryIdempotencyStore();
  const policy = { store, principalScope };
  let effects = 0;
  const execute = () => ({ id: ++effects });
  const run = prepareContractActionExecution(action, policy, execute, {
    digest: webDigest, newToken: () => 'fence_12345678901',
  });
  expect(await run(context)).toEqual({ id: 1 });
  const identity = prepareContractActionIdentity(action, policy, idempotencyDigest)(context);
  expect(await executeIdempotent({ ...identity, store, authorize: () => true, execute }))
    .toEqual({ replayed: true, value: { id: 1 } });
  expect(effects).toBe(1);
  const broken = prepareContractActionExecution(action, policy, execute, {
    digest: async () => { throw new Error('hash unavailable'); },
    newToken: () => { throw new Error('must not claim'); },
  });
  const next = { ...context, requestKey: 'another_1234567890' };
  await expect(broken(next)).rejects.toThrow('hash unavailable');
  expect(await run(next)).toEqual({ id: 2 });
});

test('the portable idempotency graph bundles without Node or Bun globals', async () => {
  const entrypoints = ['idempotency-codec', 'idempotency-core', 'idempotency-memory', 'contract-idempotency']
    .map(name => resolve(import.meta.dir, '../../src/form/' + name + '.ts'));
  const build = await Bun.build({ entrypoints, target: 'browser', format: 'esm' });
  expect(build.success).toBe(true);
  expect(build.outputs).toHaveLength(entrypoints.length);
  for (const output of build.outputs) expect(await output.text()).not.toMatch(/\b(?:Buffer|Bun)\b|["'](?:node|bun):/);
});
