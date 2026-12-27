import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Run once per process to keep peak RSS comparable across builds.
const [dist, size, mode] = process.argv.slice(2);
const n = Number(size);
assert.ok([10, 50, 100].includes(n) && ['sparse', 'full'].includes(mode));
const root = pathToFileURL(resolve(dist) + '/');
const { defineForm, reviewForward, releaseMatrix } = await import(new URL('v3/index.js', root));
const { VERSION } = await import(new URL('version.js', root));
const compile = path => defineForm({
  format: 'typehtml-form/4', id: 'order', retired: [],
  fields: { qty: { type: 'integer', name: 'quantity', required: true } },
  actions: { save: { path, output: 'opaque', executionVersion: '1', requestKey: true } },
});
const a = await compile('/old'), b = await compile('/new');
const ab = await reviewForward(a, b, 'save'), ba = await reviewForward(b, a, 'save');
const routes = [a.plans.save.url, b.plans.save.url];
const builds = Array.from({ length: n }, (_, i) => ({ build: 'b' + i, graph: i % 2 ? b : a, routes }));
const forwards = builds.map(server => ({ serverBuild: server.build, approval: server.graph === a ? ba : ab }));
const selected = mode === 'full' ? builds : builds.slice(0, 2);
const clients = selected.map(c => c.build);
const scenarios = { save: ['success', 'html', 'invalid', 'conflict'] };
const fleet = { environment: 'bench', complete: true, builds, clients, forwards, scenarios,
  servers: clients.filter((_, i) => i % 2), rollback: clients.filter((_, i) => !(i % 2)) };
const policy = { fixtureDigest: 'f'.repeat(64), ttlMs: 100, now: () => 50 };
const records = [];
for (const c of selected) for (const s of selected) {
  for (const [i, scenario] of scenarios.save.entries()) records.push({
    format: 'typehtml-evidence/2', version: VERSION, fixtureDigest: policy.fixtureDigest,
    clientBuild: c.build, serverBuild: s.build, client: c.graph.digest, server: s.graph.digest,
    action: 'save', digest: c.graph.plans.save.digest, environment: fleet.environment, scenario,
    at: 1, expires: 101, status: 'pass', receipts: 'verified', httpStatus: [200, 303, 422, 409][i],
    ...(i === 2 && { fieldError: true }),
    ...(c.graph !== s.graph && { forwardDigest: (s.graph === a ? ba : ab).digest }),
  });
}
const start = performance.now();
const result = await releaseMatrix(fleet, records, policy);
const ms = performance.now() - start;
const peakKiB = process.resourceUsage().maxRSS;
assert.equal(result.decision, 'READY');
assert.equal(result.paths.length, clients.length ** 2);
const digest = createHash('sha256').update(JSON.stringify(result)).digest('hex');
console.log(JSON.stringify({ dist, n, mode, ms, peakKiB, digest }));
