import { test, expect } from 'bun:test';
import {
  collectEvidence,
  compactEvidence,
  createTransitionRouter,
  defineForm,
  reviewForward,
  releaseMatrix,
  release,
  InMemoryIdempotencyStore,
  MEDIA,
  type Graph,
  type ProbeFactory,
} from '../../src/v3/index.ts';
import { base } from './graph.test.ts';

const origin = 'https://test.example';
const build = (path: string, name: string) =>
  defineForm({
    ...base,
    fields: { f17: { ...base.fields.f17, name } },
    actions: { save: { ...base.actions.save, path, requestKey: true } },
  });
const policy = { fixtureDigest: 'e'.repeat(64), ttlMs: 100, now: () => 50, isolated: true };
const post = (g: Graph, value: string, html = false) =>
  new Request(origin + g.plans.save!.url, {
    method: 'POST',
    headers: { origin, accept: html ? 'text/html' : MEDIA },
    body: new URLSearchParams({ _bc_request: 'abcdefgh12345678', _bc_csrf: 'token', f17: value }),
  });
test('isolated four-way rollout and rollback require distinct observed forwarding paths and keyed receipts', async () => {
  const a = await build('/old', 'qty'),
    b = await build('/new', 'amount');
  const routes = [a.plans.save!.url, b.plans.save!.url];
  const forwards = [
    { serverBuild: 'B', approval: await reviewForward(a, b, 'save') },
    { serverBuild: 'A', approval: await reviewForward(b, a, 'save') },
  ];
  const deployment = {
    environment: 'test',
    baseline: { build: 'A', routes },
    candidate: { build: 'B', routes },
    scenarios: { save: ['success', 'native', 'invalid', 'conflict'] },
    forwards,
  };
  const fleet = {
    ...deployment,
    complete: true,
    builds: [
      { ...deployment.baseline, graph: a },
      { ...deployment.candidate, graph: b },
    ],
    clients: ['A', 'B'],
    servers: ['B'],
    rollback: ['A'],
  };
  let probes = 0;
  const fixture: ProbeFactory = async ({ client, server, serverBuild, scenario }) => {
    probes++;
    let writes = 0;
    const handler = await createTransitionRouter(
      server,
      {
        allowedOrigins: [origin],
        authenticate: () => ({}),
        csrfToken: () => 'token',
        authorize: () => true,
        execute: () => ++writes,
        success: () => ({ location: '/ok' }),
        receipts: { store: new InMemoryIdempotencyStore(), principalScope: () => 'one' },
      },
      [{ source: server === b ? a : b, approval: forwards.find((f) => f.serverBuild === serverBuild)!.approval }],
    );
    // Seed each replay only in this disposable fixture.
    if (scenario !== 'invalid') expect((await handler(post(server, '3'))).status).toBe(200);
    return {
      origin,
      send: () =>
        handler(
          post(client, scenario === 'invalid' ? 'bad' : scenario === 'conflict' ? '4' : '3', scenario === 'native'),
        ),
      check: (r) =>
        scenario === 'invalid'
          ? r.status === 'invalid' && JSON.stringify(r.issues[0]?.address) === '[{"field":"f17"}]'
          : scenario === 'success' && r.status === 'success' && r.location === '/ok',
      checkHttp: (r) =>
        scenario === 'native'
          ? r.status === 303 && r.headers.get('location') === '/ok'
          : scenario === 'conflict' && r.status === 409,
      receipts: async () => writes === (scenario === 'invalid' ? 0 : 1),
    };
  };
  await expect(collectEvidence(a, b, deployment, fixture, { ...policy, isolated: false })).rejects.toThrow();
  const records = await collectEvidence(a, b, deployment, fixture, policy);
  expect(records.length).toBe(16);
  expect(records.every((r) => r.status === 'pass' && r.receipts === 'verified')).toBe(true);
  const unverified = records.map(r => r.forwardDigest && r.httpStatus === 200 ? { ...r, receipts: undefined } : r);
  expect((await releaseMatrix(fleet, unverified, policy)).decision).toBe('INCOMPLETE');
  const direct = records.filter((r) => !r.forwardDigest);
  expect(direct.length).toBe(8);
  const result = await releaseMatrix(fleet, records, policy);
  expect(result.decision).toBe('READY');
  expect(result.paths.filter((p) => p.via === 'forward')).toHaveLength(2);
  expect(release(a, b, records, policy, deployment).decision).toBe('ready');
  await collectEvidence(a, b, deployment, fixture, { ...policy, prior: records });
  expect(probes).toBe(16);
  expect((await releaseMatrix(fleet, direct, policy)).decision).toBe('INCOMPLETE');
  expect((await releaseMatrix({ ...fleet, forwards: [] }, records, policy)).decision).toBe('INCOMPLETE');
  const partial = records.filter((r) => r.httpStatus !== 409 || !r.forwardDigest);
  expect(
    (await releaseMatrix({ ...fleet, scenarios: { save: ['success', 'native', 'invalid'] } }, partial, policy))
      .decision,
  ).toBe('INCOMPLETE');
  const sample = records.find((r) => r.forwardDigest)!;
  expect(await compactEvidence([sample, { ...sample, forwardDigest: undefined }], policy)).toHaveLength(2);
  expect((await releaseMatrix(fleet, [...records, { ...sample, status: 'fail' }], policy)).decision).toBe('BLOCKED');
  expect(
    (
      await releaseMatrix(
        { ...fleet, builds: [fleet.builds[0]!, { ...fleet.builds[1]!, routes: [routes[1]!] }] },
        records,
        policy,
      )
    ).decision,
  ).toBe('BLOCKED');
  const formOnly = records.map((r) => (r.httpStatus === 422 ? { ...r, fieldError: false } : r));
  expect((await releaseMatrix(fleet, formOnly, policy)).decision).toBe('INCOMPLETE');
  const wrongField = await collectEvidence(
    a,
    b,
    deployment,
    async (ctx) => {
      const probe = await fixture(ctx);
      return {
        ...probe,
        check: () => true,
        send: async (t) => {
          const response = await probe.send(t);
          if (response.status !== 422) return response;
          const body = await response.json();
          body.issues[0].address = [{ field: 'notInSource' }];
          return Response.json(body, { status: 422, headers: response.headers });
        },
      };
    },
    policy,
  );
  expect((await releaseMatrix(fleet, wrongField, policy)).decision).toBe('BLOCKED');
  const mismatch = await collectEvidence(
    a,
    b,
    deployment,
    async (ctx) => {
      const p = await fixture(ctx);
      return {
        ...p,
        send: async (t) => {
          const res = await p.send(t);
          res.headers.delete('TypeHTML-Forward');
          return res;
        },
      };
    },
    policy,
  );
  expect((await releaseMatrix(fleet, mismatch, policy)).decision).toBe('INCOMPLETE');
});
