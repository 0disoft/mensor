import { applyPatch, defineForm, rowProps, type Change } from '../src/v2/index.ts';
const p = (
  await defineForm({
    format: 'typehtml-form/3',
    id: 'items',
    fields: {
      items: {
        type: 'collection',
        key: 'id',
        maxItems: 5000,
        fields: { id: { type: 'string', required: true }, qty: { type: 'integer' } },
      },
    },
    actions: { save: { path: '/save', output: 'opaque', patch: true, limits: { maxEntries: 11000 } } },
  })
).plans.save!;
for (const n of [500, 2000, 4000]) {
  const entries = Array.from({ length: n }, (_, i) => {
    const f = rowProps(p.fields, [], 'items', String(i));
    return [
      { key: f.identity.name, value: String(i) },
      { key: f.name('qty'), value: '2' },
    ];
  }).flat();
  const changes: Change[] = Array.from({ length: 100 }, (_, i) => ({
    op: 'move',
    name: 'items',
    row: String(n - 100 + i),
    before: String(n - 101),
  }));
  const samples = [];
  for (let i = 0; i < 19; i++) {
    const start = performance.now();
    const output = applyPatch(p, { entries, revision: 'r' }, 'r', changes);
    const elapsed = performance.now() - start;
    if (output.at(-2)?.value !== String(n - 101)) throw Error('incorrect order');
    if (i >= 4) samples.push(elapsed);
  }
  console.log(n, samples.sort((a, b) => a - b)[7]);
}
