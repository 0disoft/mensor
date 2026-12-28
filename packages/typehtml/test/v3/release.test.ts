import { test, expect } from 'bun:test';
import { base } from './graph.test.ts';
import { defineForm } from '../../src/v3/graph.ts';
import { MEDIA, RESULT } from '../../src/v3/protocol.ts';
import { buildManifest, compareManifest, collectEvidence, release, verify } from '../../src/v3/release.ts';
test('v3 deployment requires ID features and verifies all four client/server pairs', async () => {
  const g = await defineForm(base);
  const manifest = buildManifest(g, 'a');
  expect(compareManifest(manifest, manifest).matches).toBe(true);
  for (const change of [{ features: [] }, { format: 'typehtml-manifest/1' }, { actions: [] }]) {
    expect(compareManifest(manifest, { ...manifest, ...change }).matches).toBe(false);
  }
  const deployment = { environment: 'test', baseline: manifest, candidate: manifest, scenarios: { save: ['ok'] } };
  const policy = { fixtureDigest: 'a'.repeat(64), ttlMs: 100, now: () => 20 };
  const records = await collectEvidence(
    g,
    g,
    deployment,
    () => ({
      origin: 'https://a.test',
      send: async (t) =>
        Response.json(
          {
            format: RESULT,
            formId: t.formId,
            actionId: t.actionId,
            contractDigest: t.digest,
            status: 'success',
            revision: 'r',
            location: '/ok',
          },
          { headers: { 'Content-Type': MEDIA } },
        ),
      check: () => true,
    }),
    policy,
  );
  expect(records.length).toBeGreaterThan(0);
  expect(records.every((r) => r.format === 'typehtml-evidence/2')).toBe(true);
  expect(release(g, g, records, policy, deployment).decision).toBe('ready');
  expect(() =>
    Reflect.apply(release, null, [g, g, [{ ...records[0], format: 'typehtml-evidence/1' }], policy, deployment]),
  ).toThrow('expected v3 evidence');
});

test('local verification cannot import prior generation passes or changed validation policies', async () => {
  const g = await defineForm(base);
  const checks = [
    { id: 'local', kind: 'evidence', action: 'save', source: 'test', local: true, nodes: ['f17'] },
  ] as const;
  let ran = 0;
  const run = async () => {
    ran++;
    return true;
  };
  const { checkpoint } = await verify(g, checks, 'stage', run);
  await verify(g, checks, 'stage', run, checkpoint);
  expect(ran).toBe(1);
  await Reflect.apply(verify, null, [
    g,
    checks,
    'stage',
    run,
    { ...checkpoint, format: 'typehtml-verify-checkpoint/2' },
  ]);
  const changed = await defineForm({ ...base, actions: { save: { ...base.actions.save, validationVersion: '2' } } });
  await verify(changed, checks, 'stage', run, checkpoint);
  expect(ran).toBe(3);
});
