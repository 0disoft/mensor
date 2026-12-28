import assert from 'node:assert/strict';
import {
  createRouter,
  createRuleCache,
  defineForm,
  MEDIA,
  patchEnvelope,
  rowProps,
  rowRule,
  snapshot,
  type Graph,
} from '../src/v3/index.ts';

const origin = 'https://a.test';
const segments = new Intl.Segmenter('ko', { granularity: 'grapheme' });
const label = '기자재 구매 요청 📦 '.repeat(12);
const samples = 40;
const p95 = (ms: number[]) => Number(ms.sort((a, b) => a - b)[Math.ceil(ms.length * 0.95) - 1]!.toFixed(2));
for (const size of [100, 1000]) {
  const lines = {
    name: 'lines',
    type: 'collection',
    key: 'k',
    maxItems: size,
    fields: {
      k: { type: 'string', name: 'key', required: true },
      t: { type: 'string', name: 'label', required: true },
    },
  } as const;
  const initial = await defineForm({
    format: 'typehtml-form/4',
    id: 'batch',
    retired: [],
    fields: { f: lines },
    actions: {
      save: {
        path: '/save',
        executionVersion: '1',
        validationVersion: '1',
        rules: { length: ['f'] },
        patch: true,
        output: 'opaque',
        limits: { maxEntries: 3000, maxValueBytes: 32768, maxBytes: 65536 },
      },
    },
  });
  const current = await defineForm(
    { ...initial.definition, fields: { f: lines, note: { name: 'note', type: 'string' } } },
    initial,
  );
  const entries = Array.from({ length: size }, (_, i) => {
    const r = rowProps(initial.plans.save!.fields, [], 'f', String(i));
    return [
      { key: r.identity.name, value: String(i) },
      { key: r.name('t'), value: label + i },
    ];
  }).flat();
  const cache = createRuleCache();
  function fixture(graph: Graph, mode: 'full' | 'shadow' | 'reuse') {
    let calls = 0;
    const plan = graph.plans.save!;
    const saved = snapshot(plan, 'r', entries);
    const route = createRouter(graph, {
      allowedOrigins: [origin],
      authenticate: () => ({ id: 'user' }),
      authorize: () => true,
      csrfToken: () => 'token',
      snapshot: () => saved,
      execute: () => ({}),
      success: () => ({ location: '/ok' }),
      rules: {
        length: rowRule(plan, 'f', (row) => {
          calls++;
          let count = 0;
          for (const _ of segments.segment(String(row.label))) count++;
          return count > 170 ? [{ code: 'LONG', address: [{ field: 't' }] }] : [];
        }),
      },
      ...(mode !== 'full' && {
        validationReuse: {
          cache,
          deterministic: { length: { version: '1', mode } },
          context: () => ({ scope: 'user', source: 'direct' as const }),
        },
      }),
    });
    const times: number[] = [];
    async function send(round: number, measure = false) {
      const patch = patchEnvelope(
        plan,
        'r',
        Array.from({ length: size / 100 }, (_, i) => ({
          op: 'set',
          name: entries[2 * i + 1]!.key,
          values: [
            round === -1
              ? entries[2 * i + 1]!.value
              : label + ' ' + round + '-' + i + (round === -2 ? 'x'.repeat(50) : ''),
          ],
        })),
      );
      const req = new Request(origin + plan.url, {
        method: 'POST',
        headers: { origin, accept: MEDIA },
        body: new URLSearchParams({
          _bc_csrf: 'token',
          _bc_revision: 'r',
          _bc_patch: JSON.stringify(patch),
        }),
      });
      const start = performance.now();
      const res = await route(req);
      const output = await res.json();
      if (measure) times.push(performance.now() - start);
      assert.equal(res.status, round === -2 ? 422 : 200);
      return output;
    }
    return {
      send,
      times,
      get calls() {
        return calls;
      },
    };
  }
  const shadow = fixture(initial, 'shadow'),
    full = fixture(current, 'full'),
    reuse = fixture(current, 'reuse');
  await shadow.send(-1);
  await shadow.send(-1);
  for (let i = 0; i < 6; i++) {
    await full.send(i);
    await reuse.send(i);
  }
  const a = full.calls,
    b = reuse.calls;
  for (let i = 6; i < samples + 6; i++) {
    const [first, second] = i % 2 ? ([full, reuse] as const) : ([reuse, full] as const);
    assert.deepEqual(await first.send(i, true), await second.send(i, true));
  }
  const fullCalls = full.calls - a,
    reusedCalls = reuse.calls - b;
  assert.ok(reusedCalls <= fullCalls / 2);
  const invalid = await full.send(-2);
  assert.deepEqual(await reuse.send(-2), invalid);
  assert.equal(invalid.issues.length, size / 100);
  console.log({
    size,
    samples,
    fullCalls,
    reusedCalls,
    fullP95: p95(full.times),
    reuseP95: p95(reuse.times),
    errors: invalid.issues.length,
  });
}
