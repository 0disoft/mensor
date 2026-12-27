import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = pathToFileURL(resolve(process.argv[2] ?? 'dist') + '/');
const { defineForm, createEditSession, snapshot, rowProps } = await import(new URL('v3/index.js', root));
const { VERSION } = await import(new URL('version.js', root));
const allocations = process.argv.includes('--allocations');
const stats = allocations ? (await import('node:v8')).getHeapStatistics : undefined;
if (stats) assert.ok(Number.isFinite(stats().total_allocated_bytes), 'requires V8 total_allocated_bytes');


for (const n of [100, 1000]) {
  const graph = await defineForm({
    format: 'typehtml-form/4', id: 'purchase', retired: [],
    fields: {
      items: { name: 'lines', type: 'collection', key: 'id', maxItems: n, fields: {
        id: { type: 'string', required: true, name: 'id' },
        q: { type: 'integer', required: true, name: 'qty' },
      } },
    },
    actions: { save: { path: '/save', executionVersion: '1', output: 'opaque', patch: true,
      limits: { maxEntries: 3000, maxBytes: 65536, maxValueBytes: 32768 } } },
  });
  const plan = graph.plans.save;
  const entries = Array.from({ length: n }, (_, i) => {
    const row = rowProps(plan.fields, [], 'items', String(i));
    return [{ key: row.identity.name, value: String(i) }, { key: row.name('q'), value: '1' }];
  }).flat();
  const initial = snapshot(plan, '1', entries);
  const key = entries.at(-1).key;
  if (stats) {
    // Sample batches so the cost of reading heap statistics is amortized.
    const sessions = Array.from({ length: 100 }, () => createEditSession(plan, initial));
    for (const edit of sessions) {
      edit.set(key, '2');
      edit.getSnapshot();
    }
    const start = stats().total_allocated_bytes;
    for (const edit of sessions) edit.set(key, '3');
    const split = stats().total_allocated_bytes;
    const drafts = sessions.map(edit => edit.getSnapshot().draft);
    const end = stats().total_allocated_bytes;
    assert.ok(drafts.every(d => d.entries.at(-1).value === '3'));
    console.log(JSON.stringify({ version: VERSION, rows: n,
      setBytes: Math.round((split - start) / sessions.length),
      projectBytes: Math.round((end - split) / sessions.length) }));
    continue;
  }
  const session = createEditSession(plan, initial);
  const times = [];
  for (let i = 0; i < 120; i++) {
    const start = performance.now();
    session.set(entries.at(-1).key, String(i + 2));
    const state = session.getSnapshot();
    const end = performance.now();
    assert.equal(state.draft.entries.at(-1).value, String(i + 2));
    if (i < 20) continue;
    times.push(end - start);
  }
  assert.equal(session.prepare().kind, 'patch');
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({ version: VERSION, rows: n, p50ms: times[49], p95ms: times[94] }));
}
