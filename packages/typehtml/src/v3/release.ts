import { v3Protocol } from '../form/action-protocol.ts';
import { knownRuleAddress } from '../v2/rules.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import type { Graph } from './graph.ts';
import type { Target } from './browser.ts';
import * as journal from '../v2/evidence.ts';
import * as manifests from '../v2/manifest.ts';
import { releaseMatrix as evaluate, type Fleet as Inventory } from '../v2/matrix.ts';
import { release as decide } from '../v2/release.ts';
import { verify as run } from '../v2/verify.ts';
import { link, matches, qualify, unpack, verifyLinks, type ForwardInventory } from './routes.ts';
import type { Deployment as BaseDeployment, ProbeFactory as OldFactory, Probe } from '../v2/deployment.ts';
import { inspectReceipts as inspect } from '../v2/inspection.ts';
export type { EvidencePolicy };
export type Deployment = BaseDeployment & ForwardInventory;
type EvidencePolicy = journal.EvidencePolicy;
export type Fleet = Inventory<Graph> & ForwardInventory;
export type EvidenceRecord = Omit<journal.EvidenceRecord, 'format'> & {
  format: 'typehtml-evidence/2';
  forwardDigest?: string;
};
export type ProbeFactory = (
  ctx: Omit<Parameters<OldFactory>[0], 'client' | 'server'> & { client: Graph; server: Graph },
) => ReturnTypeOfProbe | Promise<ReturnTypeOfProbe>;
type ReturnTypeOfProbe = Omit<Probe, 'send'> & { send(target: Target): Promise<Response> };
export function buildManifest(graph: Graph, build: string) {
  const base = manifests.buildManifest(graph.wire, build);
  return {
    ...base,
    format: 'typehtml-manifest/2',
    features: ['field-id/1', 'scoped-patch/1', 'result/4'],
    actions: base.actions.map((a) => ({
      ...a,
      validationDigest: graph.plans[a.id]!.validationDigest,
      executionVersion: graph.plans[a.id]!.executionVersion,
    })),
  } as const;
}
export function compareManifest(expected: ReturnType<typeof buildManifest>, inventory: unknown) {
  const report = manifests.compareManifest({ ...expected, format: 'typehtml-manifest/1' }, inventory);
  if (
    !inventory ||
    typeof inventory !== 'object' ||
    !('format' in inventory) ||
    inventory.format !== expected.format ||
    !('digest' in inventory) ||
    inventory.digest !== expected.digest ||
    !('formId' in inventory) ||
    inventory.formId !== expected.formId ||
    !('actions' in inventory) ||
    canonicalJson(inventory.actions) !== canonicalJson(expected.actions) ||
    !('features' in inventory) ||
    !Array.isArray(inventory.features) ||
    !expected.features.every((feature) => Array.isArray(inventory.features) && inventory.features.includes(feature))
  )
    return { ...report, identity: false, matches: false };
  return report;
}
function pack(record: journal.EvidenceRecord): EvidenceRecord {
  return { ...record, format: 'typehtml-evidence/2' };
}
export async function collectEvidence(
  baseline: Graph,
  candidate: Graph,
  deployment: Deployment,
  fixture: ProbeFactory,
  options: Omit<Parameters<typeof journal.collectEvidence>[4], 'prior' | 'save'> & {
    prior?: readonly EvidenceRecord[];
    save?: (r: EvidenceRecord) => Promise<void>;
  },
) {
  const { prior, save, ...policy } = options;
  if (deployment.forwards?.length && policy.isolated !== true)
    throw new TypeError('forward probes require explicit isolation');
  await verifyLinks(
    [
      { ...deployment.baseline, graph: baseline },
      { ...deployment.candidate, graph: candidate },
    ],
    deployment,
  );
  const tag = (r: journal.EvidenceRecord) => {
    const digest = link(deployment, r)?.digest;
    return digest ? { ...pack(r), forwardDigest: digest } : pack(r);
  };
  const graph = (g: Graph['wire']) => (g === baseline.wire ? baseline : candidate);
  const records = await journal.collectEvidence(
    baseline.wire,
    candidate.wire,
    deployment,
    async (ctx) => {
      const expected = link(deployment, { ...ctx, client: ctx.client.digest });
      const probe = await fixture({ ...ctx, client: graph(ctx.client), server: graph(ctx.server) });
      return {
        origin: probe.origin,
        check: (r) => {
          if (
            r.status === 'invalid' &&
            !r.issues.every((issue) => knownRuleAddress(ctx.client.plans[ctx.action]!.fields, issue.address))
          )
            return false;
          return probe.check(r);
        },
        receipts: probe.receipts?.bind(probe),
        checkHttp: (response) => probe.checkHttp?.(response) ?? false,
        send: async (t) => {
          const response = await probe.send({ ...t, protocol: v3Protocol.transport });
          if (response.headers.get('TypeHTML-Forward') !== (expected?.digest ?? null))
            throw new TypeError('unexpected route');
          return response;
        },
      };
    },
    {
      ...policy,
      prior: prior?.filter((r) => matches(deployment, r)).map(({ forwardDigest, ...r }) => unpack(r)),
      save: save && ((r) => save(tag(r))),
    },
  );
  return records.map(tag);
}
export async function compactEvidence(
  records: AsyncIterable<EvidenceRecord> | Iterable<EvidenceRecord>,
  policy: EvidencePolicy,
) {
  async function* stream() {
    for await (const r of records) yield unpack(r);
  }
  return (await journal.compactEvidence(stream(), policy)).map(pack);
}
export function release(
  baseline: Graph,
  candidate: Graph,
  records: readonly EvidenceRecord[],
  policy: EvidencePolicy,
  deployment: Deployment,
) {
  const qualified = qualify(
    [
      { ...deployment.baseline, graph: baseline },
      { ...deployment.candidate, graph: candidate },
    ],
    deployment,
    records,
    policy,
    deployment.environment,
    deployment.scenarios,
  );
  return {
    ...decide(baseline.wire, candidate.wire, journal.freshObservations(qualified.records, policy), deployment),
    paths: qualified.paths,
  };
}
export async function releaseMatrix(
  fleet: Fleet,
  records: readonly EvidenceRecord[],
  policy: EvidencePolicy,
  consumers?: Parameters<typeof evaluate>[3],
) {
  await verifyLinks(fleet.builds, fleet);
  const qualified = qualify(fleet.builds, fleet, records, policy, fleet.environment, fleet.scenarios, {
    clients: new Set(fleet.clients),
    servers: new Set([...fleet.servers, ...fleet.rollback]),
  });
  const report = await evaluate(
    { ...fleet, builds: fleet.builds.map((b) => ({ ...b, graph: b.graph.wire })) },
    qualified.records,
    policy,
    consumers,
  );
  return { ...report, paths: qualified.paths };
}
export function inspectReceipts(
  graph: Graph,
  source: Parameters<typeof inspect>[1],
  options?: Parameters<typeof inspect>[2],
) {
  return inspect(graph.wire, source, options);
}
export type Checkpoint = { format: 'typehtml-verify-checkpoint/3'; passed: Readonly<Record<string, string>> };
export async function verify(
  graph: Graph,
  checks: Parameters<typeof run>[1],
  env: string,
  execute: Parameters<typeof run>[3],
  previous?: Checkpoint,
  options?: Parameters<typeof run>[5],
) {
  const prior =
    previous?.format === 'typehtml-verify-checkpoint/3'
      ? { ...previous, format: 'typehtml-verify-checkpoint/2' as const }
      : undefined;
  const result = await run(
    graph.wire,
    checks,
    env && canonicalJson(['typehtml-verify-checkpoint/3', graph.digest, env]),
    execute,
    prior,
    options,
  );
  return { ...result, checkpoint: { ...result.checkpoint, format: 'typehtml-verify-checkpoint/3' as const } };
}
