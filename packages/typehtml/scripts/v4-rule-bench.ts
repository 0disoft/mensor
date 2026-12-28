import assert from 'node:assert/strict';
import * as api from '../src/v4/index.ts';

const origin = 'https://a.test';
const segments = new Intl.Segmenter('ko', { granularity: 'grapheme' });
const label = '기자재 구매 요청 📦 '.repeat(12);
const samples = 80;
const p95 = (times: number[]) => times.slice().sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1]!;
for (const size of [5, 100, 1000]) {
  const graph = await api.defineForm({
    format: 'typehtml-form/5',
    id: 'batch',
    retired: [],
    fields: {
      f: {
        name: 'lines',
        type: 'collection',
        key: 'k',
        maxItems: size,
        fields: {
          k: { type: 'string', name: 'key', required: true },
          t: { type: 'string', name: 'label', required: true },
        },
      },
    },
    actions: {
      save: {
        path: '/save',
        executionVersion: '1',
        validationVersion: '1',
        rules: { length: ['f'] },
        patch: true,
        requestKey: true,
        documentScope: 'orders',
        output: 'opaque',
        limits: { maxEntries: 3000, maxValueBytes: 32768, maxBytes: 65536 },
      },
    },
  });
  const plan = graph.plans.save!;
  const entries = Array.from({ length: size }, (_, i) => {
    const path = api.rowAddress('f', String(i));
    return [
      { key: path + '.k', value: String(i) },
      { key: path + '.t', value: label + i },
    ];
  }).flat();
  const base = api.snapshot(plan, { documentId: 'sheet', epoch: 'first' }, entries);
  const count = Math.max(1, size / 100);
  async function fixture(mode: 'full' | 'shadow' | 'reuse') {
    const store = api.memoryStore();
    await api.initialize(store, plan, base);
    const cache = api.createRuleCache();
    let calls = 0;
    const route = api.createEditRouter(graph, {
      store,
      allowedOrigins: [origin],
      authenticate: () => ({ id: 'user' }),
      principalScope: (p) => p.id,
      access: () => true,
      authorize: () => true,
      csrfToken: () => 'token',
      location: () => '/ok',
      rules: {
        length: api.rowRule(plan, 'f', (row) => {
          calls++;
          let n = 0;
          for (const _ of segments.segment(String(row.label))) n++;
          return n > 170 ? [{ code: 'LONG', address: [{ field: 't' }] }] : [];
        }),
      },
      ...(mode !== 'full' && {
        validationReuse: { cache, scope: () => 'team', deterministic: { length: { version: '1', mode } } },
      }),
    });
    const times: number[] = [];
    return {
      times,
      cache,
      get calls() {
        return calls;
      },
      async send(body: string, measure: boolean, invalid: boolean) {
        const req = new Request(origin + plan.url, {
          method: 'POST',
          headers: { origin, accept: api.MEDIA, 'content-type': 'application/x-www-form-urlencoded' },
          body,
        });
        const start = performance.now();
        const res = await route(req);
        const output = await res.json();
        if (measure) times.push(performance.now() - start);
        assert.equal(res.status, invalid ? 422 : 200);
        return output;
      },
    };
  }
  const cases = await Promise.all([fixture('full'), fixture('shadow'), fixture('reuse')]);
  let head = base;
  async function run(round: number, measure = false, invalid = false) {
    const patch = api.patchEnvelope(
      plan,
      head,
      'b' + round,
      Array.from({ length: count }, (_, i) => ({
        opId: 'o' + round + '-' + i,
        dependsOn: [],
        reads: [],
        change: {
          op: 'set' as const,
          name: entries[2 * i + 1]!.key,
          values: [label + round + '-' + i + (invalid ? 'x'.repeat(50) : '')],
        },
      })),
    );
    const body = api.editBody(plan, patch, 'token', 'commit').toString();
    const results = [];
    for (let i = 0; i < 3; i++) results.push(await cases[(round + i) % 3]!.send(body, measure, invalid));
    assert.deepEqual(results[0], results[1]);
    assert.deepEqual(results[0], results[2]);
    if (invalid) assert.equal((results[0] as { issues: unknown[] }).issues.length, count);
    else head = { ...api.applyPatch(plan, head, patch), commit: head.commit + 1 };
  }
  for (let i = 0; i < 12; i++) await run(i);
  const start = cases.map((c) => c.calls);
  for (let i = 12; i < samples + 12; i++) await run(i, true);
  const calls = cases.map((c, i) => c.calls - start[i]!);
  assert.deepEqual(calls, [samples * size, samples * size, samples * count]);
  await run(samples + 12, false, true);
  const [full, shadow, reuse] = cases.map((c) => p95(c.times)) as [number, number, number];
  console.log(
    JSON.stringify({
      size,
      count,
      samples,
      calls,
      full,
      shadow,
      reuse,
      reduction: 100 * (1 - reuse / full),
      errors: count,
    }),
  );
}
