import { test, expect } from 'bun:test';
import { defineForm, collectEvidence, freshObservations, MEDIA, type ProbeFactory } from '../../src/v2/index.ts';
import { base } from './core.test.ts';
export const probe: ProbeFactory = ({ client, action }) => ({
  origin: 'https://a.test',
  send: async () =>
    new Response(
      JSON.stringify({
        format: 'typehtml-submission-result/3',
        formId: client.definition.id,
        actionId: action,
        contractDigest: client.plans[action]!.digest,
        status: 'success',
        revision: 'r',
        location: '/done',
      }),
      { headers: { 'content-type': MEDIA } },
    ),
  check: () => true,
});
test('explicit resume reruns only keyed passes missing receipt evidence', async () => {
  const graph = await defineForm({
    ...base,
    actions: { save: { ...base.actions.save, requestKey: true } },
  });
  const build = { build: 'a', routes: [graph.plans.save!.url] };
  const deployment = {
    environment: 'test', baseline: build, candidate: build,
    scenarios: { save: ['missing', 'verified', 'failed', 'conflict'] },
  };
  const policy = { fixtureDigest: 'a'.repeat(64), ttlMs: 100, now: () => 50 };
  const prior = await collectEvidence(graph, graph, deployment, async (ctx) => ({
    ...(await probe(ctx)),
    check: () => ctx.scenario !== 'failed',
    ...(['verified', 'conflict'].includes(ctx.scenario) && { receipts: async () => ctx.scenario === 'verified' }),
  }), policy);
  const ran: string[] = [];
  const resumed = await collectEvidence(graph, graph, deployment, async (ctx) => {
    ran.push(ctx.scenario);
    return { ...(await probe(ctx)), receipts: async () => true };
  }, { ...policy, prior });
  expect(ran).toEqual(['missing']);
  expect(resumed[0]?.receipts).toBe('verified');
  expect(resumed.slice(1)).toEqual(prior.slice(1));
  expect(resumed[2]?.status).toBe('fail');
  expect(resumed[3]?.receipts).toBe('conflict');
});

test('resume checks expiration at each scenario after preceding saves', async () => {
  const graph = await defineForm(base);
  const build = { build: 'a', routes: [graph.plans.save!.url] };
  const deployment = { environment: 'test', baseline: build, candidate: build };
  for (const [originalTtl, resumeTtl] of [[10, 20], [20, 10]] as const) {
    let now = 100;
    const policy = { fixtureDigest: 'a'.repeat(64), now: () => now };
    const prior = await collectEvidence(
      graph, graph, { ...deployment, scenarios: { save: ['first', 'second'] } },
      probe, { ...policy, ttlMs: originalTtl },
    );
    now = 109;
    const ran: string[] = [];
    const options = { ...policy, ttlMs: resumeTtl };
    const records = await collectEvidence(
      graph, graph, { ...deployment, scenarios: { save: ['first', 'second'] } },
      (context) => {
        ran.push(context.scenario);
        return probe(context);
      },
      { ...options, prior, save: async () => { now = 110; } },
    );
    expect(ran).toEqual(['second']);
    expect(records.map((record) => record.at)).toEqual([100, 110]);
    expect(freshObservations(records, options).map((item) => item.scenario)).toEqual(['second']);
  }
});

test('partial results survive faults, resume only missing and reject expired evidence', async () => {
  const g = await defineForm(base);
  const build = { build: 'a', routes: [g.plans.save!.url] };
  const dep = {
    environment: 'test',
    baseline: build,
    candidate: build,
    scenarios: { save: Array.from({ length: 10 }, (_, i) => String(i)) },
  };
  const opts = { fixtureDigest: 'a'.repeat(64), ttlMs: 20, now: () => 100 };
  let count = 0;
  const prior = await collectEvidence(
    g,
    g,
    dep,
    (c) => {
      if (c.scenario === '2') throw Error('secret');
      return probe(c);
    },
    {
      ...opts,
      save: async () => {
        count++;
      },
    },
  );
  expect(count).toBe(10);
  expect(JSON.stringify(prior)).not.toContain('secret');
  expect(freshObservations(prior, opts)).toHaveLength(9);
  const next = await collectEvidence(
    g,
    g,
    dep,
    (c) => {
      count++;
      return probe(c);
    },
    { ...opts, prior },
  );
  expect(count).toBe(11);
  expect(freshObservations(next, opts)).toHaveLength(10);
  expect(freshObservations(next, { ...opts, now: () => 120 })).toHaveLength(0);
});
