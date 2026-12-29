import { test, expect } from 'bun:test';
import { defineForm, buildManifest, compareManifest, compactEvidence, collectEvidence } from '../../src/v2/index.ts';
import { base } from './core.test.ts';
import { probe } from './v28.test.ts';
test('manifest does not attest fleet completeness', async () => {
  const m = buildManifest(await defineForm(base), 'a');
  expect(compareManifest(m, m).matches).toBe(true);
  expect(compareManifest(m, { build: 'a', routes: [] })).toMatchObject({ matches: false, missing: m.routes });
  expect(m).not.toHaveProperty('complete');
});
test('isolated evidence concurrency is bounded and journals preserve order', async () => {
  const g = await defineForm(base),
    build = buildManifest(g, 'a');
  const d = { environment: 'dev', baseline: build, candidate: build, scenarios: { save: ['a', 'b', 'c'] } };
  const opts = { fixtureDigest: 'a'.repeat(64), ttlMs: 100, now: () => 10, concurrency: 2 };
  await expect(collectEvidence(g, g, d, probe, opts)).rejects.toThrow();
  let active = 0,
    peak = 0;
  const saved: string[] = [];
  const results = await collectEvidence(
    g,
    g,
    d,
    async (ctx) => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return probe(ctx);
    },
    {
      ...opts,
      isolated: true,
      save: async (r) => {
        saved.push(r.scenario);
      },
    },
  );
  expect(peak).toBe(2);
  expect(saved).toEqual(['a', 'b', 'c']);
  async function* stream() {
    yield* results;
    yield { ...results[0]!, status: 'fail' as const };
  }
  const compact = await compactEvidence(stream(), opts);
  expect(compact.length).toBe(3);
  expect(compact[0]?.status).toBe('fail');
});
