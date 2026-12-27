import type { Graph as LegacyGraph } from '../v3/graph.ts';
import { snapshot as legacySnapshot, type Snapshot as LegacySnapshot } from '../v3/protocol.ts';
import { validateDraftSnapshot } from '../v3/draft-source.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import { freeze, keys } from '../v2/graph.ts';
import { defineForm, source, type Graph, type Action } from './graph.ts';
import { snapshot, checkSnapshot, type Document } from './edit.ts';
import { current, initialize, seed, replace, type AtomicStore } from './store.ts';
import { FormHttpError } from '../form/boundary.ts';

export async function migrateV3(old: LegacyGraph, scopes: Readonly<Record<string, string>>) {
  if (old.format !== 'typehtml-compiled-form/2') throw new TypeError('expected v3 graph');
  const d = old.definition;
  keys(
    scopes,
    Object.keys(d.actions).filter((id) => d.actions[id]!.patch),
  );
  const actions: Record<string, Action> = Object.create(null);
  for (const [id, action] of Object.entries(d.actions)) {
    if (!action.patch) actions[id] = { ...action, patch: false };
    else {
      if (action.output !== 'opaque' || !Object.hasOwn(scopes, id))
        throw new TypeError('manual review required for output or missing scope: ' + id);
      actions[id] = { ...action, patch: true, requestKey: true, documentScope: scopes[id]!, output: 'opaque' };
    }
  }
  return defineForm({ ...d, format: 'typehtml-form/5', actions });
}
export async function migration(old: LegacyGraph, graph: Graph, action: string) {
  source(graph);
  const scopes = Object.fromEntries(
    Object.values(graph.plans).flatMap((p) => (p.documentScope ? [[p.id, p.documentScope]] : [])),
  );
  const plan = graph.plans[action],
    prior = old.plans[action];
  if (!plan?.documentScope || !prior?.action.patch || (await migrateV3(old, scopes)).digest !== graph.digest)
    throw new TypeError('not a lossless v3 projection');
  const target = plan,
    original = prior;
  return {
    async stageLegacy(store: AtomicStore, doc: Document, data: LegacySnapshot) {
      if (validateDraftSnapshot(original, data).length) throw new TypeError('invalid v3 document');
      await seed(store, target, snapshot(target, doc, data.entries), data);
    },
    async activate(store: AtomicStore, id: string, reviewedRevision: string) {
      const state = await current(store, target, id);
      if (
        state.writer !== 'v3' ||
        !state.staged ||
        !state.legacy ||
        state.legacy.revision !== reviewedRevision ||
        state.snapshot.commit !== 0
      )
        throw new FormHttpError(409, 'REVIEW_REQUIRED');
      const next =
        canonicalJson(state.legacy.entries) === canonicalJson(state.snapshot.entries)
          ? state.snapshot
          : snapshot(target, state.snapshot, state.legacy.entries);
      await replace(store, target, state, { ...state, snapshot: next, writer: 'v4', staged: false });
      return next;
    },
    async importDocument(store: AtomicStore, doc: Document, data: LegacySnapshot) {
      if (validateDraftSnapshot(original, data).length) throw new TypeError('invalid v3 document');
      const next = snapshot(target, doc, data.entries);
      await initialize(store, target, next);
      return next;
    },
    async releaseToV3(store: AtomicStore, id: string, reviewedVersion: string) {
      const state = await current(store, target, id);
      if (state.writer !== 'paused' || state.version !== reviewedVersion)
        throw new FormHttpError(409, 'REVIEW_REQUIRED');
      checkSnapshot(target, state.snapshot);
      const legacy = legacySnapshot(original, crypto.randomUUID(), state.snapshot.entries);
      if (
        validateDraftSnapshot(original, legacy).length ||
        canonicalJson(legacy.entries) !== canonicalJson(state.snapshot.entries)
      )
        throw new TypeError('lossy rollback');
      await replace(store, target, state, { ...state, writer: 'v3', legacy });
      return legacy;
    },
    async legacyWrite(store: AtomicStore, id: string, revision: string, entries: LegacySnapshot['entries']) {
      const state = await current(store, target, id);
      if (state.writer !== 'v3' || !state.legacy || state.legacy.revision !== revision)
        throw new FormHttpError(409, 'REOPEN_DOCUMENT');
      const legacy = legacySnapshot(original, crypto.randomUUID(), entries);
      if (validateDraftSnapshot(original, legacy).length) throw new TypeError('invalid rollback update');
      await replace(store, target, state, {
        ...state,
        legacy,
        ...(state.staged && { snapshot: snapshot(target, state.snapshot, entries) }),
      });
      return freeze(legacy);
    },
  };
}
