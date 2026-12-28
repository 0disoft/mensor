import { test, expect } from 'bun:test';
import { defineForm, releaseMatrix, collectEvidence } from '../../src/v2/index.ts';
import { base } from './core.test.ts';
import { probe } from './v28.test.ts';
test('merging simultaneous journals cannot hide a failed replay or conflicting receipt', async () => {
  const graph = await defineForm({
    ...base,
    actions: { save: { ...base.actions.save, requestKey: true } },
  });
  const build = { build: 'current', graph, routes: [graph.plans.save!.url] };
  const fleet = {
    environment: 'test', complete: true, builds: [build],
    clients: ['current'], servers: ['current'], rollback: ['current'],
    scenarios: { save: ['submit'] }, baseline: build, candidate: build,
  };
  const opts = { fixtureDigest: 'a'.repeat(64), ttlMs: 100, now: () => 50 };
  const run = (pass: boolean, verified: boolean, at = 50) =>
    collectEvidence(graph, graph, fleet, async (ctx) => ({
      ...(await probe(ctx)), check: () => pass, receipts: async () => verified,
    }), { ...opts, now: () => at });
  const good = await run(true, true);
  for (const bad of [await run(false, true), await run(true, false)]) {
    for (const records of [[...bad, ...good], [...good, ...bad]]) {
      expect((await releaseMatrix(fleet, records, opts)).decision).toBe('BLOCKED');
    }
    const newer = await run(true, true, 51);
    expect((await releaseMatrix(fleet, [...newer, ...bad], { ...opts, now: () => 51 })).decision).toBe('READY');
  }
});

test('three live builds, canary and rollback require fresh inventory', async () => {
  const graph = await defineForm(base);
  const builds = ['old', 'stable', 'new'].map((build) => ({ build, graph, routes: [graph.plans.save!.url] }));
  const fleet = {
    builds,
    environment: 'test',
    complete: true,
    clients: builds.map((x) => x.build),
    servers: ['stable', 'new'],
    rollback: ['old'],
    scenarios: { save: ['ok'] },
  };
  const opts = { fixtureDigest: 'b'.repeat(64), ttlMs: 100, now: () => 20 };
  const records = [];
  for (const baseline of builds)
    for (const candidate of builds)
      records.push(...(await collectEvidence(graph, graph, { ...fleet, baseline, candidate }, probe, opts)));
  const result = await releaseMatrix(fleet, records, opts);
  expect(result.decision).toBe('READY');
  expect(result.rollout.rows).toHaveLength(6);
  expect(result.rollback.rows).toHaveLength(3);
  expect((await releaseMatrix({ ...fleet, complete: false }, records, opts)).decision).toBe('INCOMPLETE');
  expect((await releaseMatrix(fleet, records, { ...opts, now: () => 120 })).decision).toBe('INCOMPLETE');
  builds[0]!.routes = [];
  const blocked = await releaseMatrix(fleet, records, opts);
  expect(blocked.decision).toBe('BLOCKED');
  expect(blocked.rollout.decision).toBe('READY');
  expect(blocked.rollback.decision).toBe('BLOCKED');
});

test('missing scenarios cannot mask known blockers for another action', async () => {
  const graph = await defineForm({
    ...base,
    actions: { ...base.actions, edit: { ...base.actions.save, path: '/edit' } },
  });
  const build = { build: 'current', graph, routes: [graph.plans.save!.url, graph.plans.edit!.url] };
  const fleet = {
    environment: 'test', complete: true, builds: [build],
    clients: ['current'], servers: ['current'], rollback: ['current'],
    scenarios: { save: ['submit'] },
  };
  const opts = { fixtureDigest: 'a'.repeat(64), ttlMs: 100, now: () => 50 };
  const records = await collectEvidence(graph, graph, {
    ...fleet, baseline: build, candidate: build, scenarios: { ...fleet.scenarios, edit: ['submit'] },
  }, async (ctx) => ({ ...(await probe(ctx)), check: () => ctx.action !== 'save' }), opts);
  expect((await releaseMatrix(fleet, [], opts)).decision).toBe('INCOMPLETE');
  const failed = await releaseMatrix(fleet, records, opts);
  expect(failed.decision).toBe('BLOCKED');
  expect(failed.rollout.rows[0]).toMatchObject({
    status: 'block', actions: expect.arrayContaining([expect.objectContaining({ action: 'save', reason: 'replay-failed' })]),
  });
  const missing = await releaseMatrix({ ...fleet, builds: [{ ...build, routes: [graph.plans.edit!.url] }] }, [], opts);
  expect(missing.rollback.decision).toBe('BLOCKED');
  expect(missing.rollback.rows[0]).toMatchObject({
    actions: expect.arrayContaining([expect.objectContaining({ action: 'save', reason: 'route-not-served' })]),
  });
});

test('unknown routes do not mask failed replays or receipt conflicts', async () => {
  const graph = await defineForm({
    ...base, actions: { save: { ...base.actions.save, requestKey: true } },
  });
  const build = { build: 'current', graph };
  const known = { ...build, routes: [graph.plans.save!.url] };
  const fleet = {
    environment: 'test', complete: true, builds: [build],
    clients: ['current'], servers: ['current'], rollback: ['current'],
    scenarios: { save: ['submit'] },
  };
  const opts = { fixtureDigest: 'a'.repeat(64), ttlMs: 100, now: () => 50 };
  const run = (ok: boolean) => collectEvidence(graph, graph, { ...fleet, baseline: known, candidate: known },
    async (ctx) => ({ ...(await probe(ctx)), check: () => ok, receipts: async () => true }), opts);
  const failed = await run(false);
  const blocked = await releaseMatrix(fleet, failed, opts);
  expect(blocked.decision).toBe('BLOCKED');
  expect(blocked.rollout.rows[0]).toMatchObject({ actions: [{ reason: 'replay-failed' }] });
  expect((await releaseMatrix(fleet, await run(true), opts)).decision).toBe('INCOMPLETE');
  expect((await releaseMatrix({ ...fleet, environment: 'other' }, failed, opts)).decision).toBe('INCOMPLETE');
  expect((await releaseMatrix({ ...fleet, builds: [{ ...build, routes: [] }] }, [], opts)).decision).toBe('BLOCKED');
  const receipts = [{ formId: base.id, action: 'save', state: 'complete', conflict: true, expiresAt: 90 }] as const;
  const reviewed = await releaseMatrix({ ...fleet, builds: [{ ...build, receipts }] }, [], opts);
  expect(reviewed.rollback.rows[0]).toMatchObject({ status: 'block', reason: 'review stored receipts' });
});
