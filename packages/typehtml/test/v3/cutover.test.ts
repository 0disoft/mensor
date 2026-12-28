import { expect, test } from 'bun:test';
import { v2 } from '../../src/public.ts';
import {
  defineForm,
  snapshotConverter,
  migrateV2,
  snapshot,
  createEditSession,
  previewRename,
  renameDraft,
  captureDraft,
  reconcileVersions,
  resumeDraft,
  createRouter,
  InMemoryIdempotencyStore,
  MEDIA,
  decode,
  type Graph,
  type Snapshot,
  type Patch,
} from '../../src/v3/index.ts';

test('one purchase order survives migration, nested swaps, alias reuse, rebase and keyed replay', async () => {
  const id = { type: 'string', required: true } as const;
  const number = { type: 'integer', required: true } as const;
  const legacy = await v2.defineForm({
    format: 'typehtml-form/3',
    id: 'purchase',
    fields: {
      groups: {
        type: 'collection',
        key: 'id',
        maxItems: 3,
        fields: {
          id,
          lines: { type: 'collection', key: 'id', maxItems: 4, fields: { id, qty: number, amount: number } },
        },
      },
    },
    actions: { save: { path: '/orders', output: 'opaque', patch: true, requestKey: true } },
  });
  const migration = await migrateV2(legacy, '1', '1');
  const original = await defineForm(migration.definition);
  const converter = await snapshotConverter(legacy, original, 'save');
  const old = {
    revision: 'one',
    entries: [
      { key: 'groups{QQ}.id', value: 'A' },
      ...['X', 'Y'].flatMap((row) =>
        ['id', 'qty', 'amount'].map((name, i) => ({
          key: 'groups{QQ}.lines{' + (row === 'X' ? 'WA' : 'WQ') + '}.' + name,
          value: [row, '2', '90'][i]!,
        })),
      ),
    ],
  };
  const initial = converter.importSnapshot(old, migration.sourcePlans.save!);
  const field = (path: string) => migration.ids['shared/' + path]!;
  const group = field('groups'),
    lines = field('groups[].lines'),
    quantity = field('groups[].lines[].qty'),
    other = field('groups[].lines[].amount');
  const prefix = group + '{QQ}.' + lines;
  const session = createEditSession(original.plans.save!, initial);
  session.move(prefix, 'Y', 'X');
  session.set(prefix + '{WA}.' + quantity, '4');
  const draft = session.getSnapshot().draft;
  const prepared = session.prepare();
  if (prepared.kind !== 'patch') throw Error(prepared.kind);
  const { history } = await previewRename(original, [
    { id: quantity, from: 'qty', to: 'amount' },
    { id: other, from: 'amount', to: 'qty' },
  ]);
  const swapped = await renameDraft({ graph: original, draft: captureDraft(original, draft) }, history);
  expect(swapped.graph.plans.save!.url).toBe(original.plans.save!.url);
  const store = new InMemoryIdempotencyStore(),
    origin = 'https://test.example';
  const writes: unknown[] = [];
  async function send(graph: Graph, base: Snapshot, patch: Patch, requestKey: string) {
    const handle = createRouter(graph, {
      allowedOrigins: [origin],
      authenticate: () => ({ id: 'one' }),
      csrfToken: () => 'csrf',
      authorize: () => true,
      receipts: { store, principalScope: (p) => p.id },
      snapshot: () => base,
      execute: ({ input }) => {
        writes.push(input);
        return { ok: true };
      },
      success: () => ({ location: '/saved' }),
    });
    return handle(
      new Request(origin + graph.plans.save!.url, {
        method: 'POST',
        headers: { origin, accept: MEDIA },
        body: new URLSearchParams({
          _bc_csrf: 'csrf',
          _bc_request: requestKey,
          _bc_revision: patch.revision,
          _bc_patch: JSON.stringify(patch),
        }),
      }),
    );
  }
  const key = 'abcdefghijklmnop';
  expect((await send(original, initial, prepared.patch, key)).status).toBe(200);
  expect((await send(swapped.graph, initial, prepared.patch, key)).status).toBe(200);
  expect(writes).toHaveLength(1);
  const renamed = await renameDraft(
    swapped,
    (await previewRename(swapped.graph, [{ id: other, from: 'qty', to: 'price' }])).history,
  );
  const parent = renamed.graph.definition.fields[group]!;
  if (parent.type !== 'collection') throw Error('missing group');
  const row = parent.fields[lines]!;
  if (row.type !== 'collection') throw Error('missing lines');
  const current = await defineForm(
    {
      ...renamed.graph.definition,
      fields: {
        [group]: {
          ...parent,
          fields: {
            ...parent.fields,
            [lines]: { ...row, fields: { ...row.fields, fNew: { ...number, name: 'qty' } } },
          },
        },
      },
    },
    renamed.graph,
  );
  const remote = snapshot(current.plans.save!, 'two', [
    ...initial.entries,
    { key: prefix + '{WA}.fNew', value: '8' },
    { key: prefix + '{WQ}.fNew', value: '10' },
  ]);
  const merged = reconcileVersions({ graph: original, draft: captureDraft(original, initial) }, renamed, {
    graph: current,
    draft: captureDraft(current, remote),
  });
  if (merged.kind !== 'resolved') throw Error(merged.kind);
  const expected = {
    groups: [
      {
        id: 'A',
        lines: [
          { id: 'Y', amount: 2, price: 90, qty: 10 },
          { id: 'X', amount: 4, price: 90, qty: 8 },
        ],
      },
    ],
  };
  expect(decode(current.plans.save!, merged.preview.entries).value).toEqual(expected);
  const next = resumeDraft(current, merged).prepare();
  if (next.kind !== 'patch') throw Error(next.kind);
  expect((await send(current, remote, next.patch, key)).status).toBe(409);
  expect((await send(current, remote, next.patch, 'newoperation1234')).status).toBe(200);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(expected);
  expect(converter.exportSnapshot(initial)).toEqual(old);
});
