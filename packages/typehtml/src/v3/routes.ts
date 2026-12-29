import { canonicalJson } from '../contract/canonical-json.ts';
import type { Graph } from './graph.ts';
import { reviewForward, type ForwardApproval } from './forward.ts';
import type { EvidenceRecord, EvidencePolicy } from './release.ts';
import * as journal from '../v2/evidence.ts';

export type ForwardInventory = { forwards?: readonly { serverBuild: string; approval: ForwardApproval }[] };
export type Build = { build: string; graph: Graph; routes?: readonly string[] };

export async function verifyLinks(builds: readonly Build[], inventory: ForwardInventory) {
  const seen = new Set<string>();
  // Cache the derived approval only for identical graph objects within this call.
  // Every submitted approval and every build/URL pair must still be checked.
  const reviewed = new Map<Graph, Map<string, string>>();
  const byBuild = new Map<string, Build>();
  const byDigest = new Map<string, Build>();
  for (const b of builds) {
    if (!byBuild.has(b.build)) byBuild.set(b.build, b);
    if (!byDigest.has(b.graph.digest)) byDigest.set(b.graph.digest, b);
  }
  for (const { serverBuild, approval } of inventory.forwards ?? []) {
    const key = JSON.stringify([serverBuild, approval.url]);
    const server = byBuild.get(serverBuild);
    const client = byDigest.get(approval.source);
    if (!server || !client || seen.has(key))
      throw new TypeError('ambiguous or unapproved forward inventory');
    const targets = reviewed.get(server.graph) ?? new Map<string, string>();
    const id = approval.source + '/' + approval.action;
    let expected = targets.get(id);
    if (expected === undefined) {
      expected = canonicalJson(await reviewForward(client.graph, server.graph, approval.action));
      targets.set(id, expected);
      reviewed.set(server.graph, targets);
    }
    if (expected !== canonicalJson(approval)) throw new TypeError('ambiguous or unapproved forward inventory');
    seen.add(key);
  }
}
type Pair = { client: string; serverBuild: string; action: string };
export function link(inventory: ForwardInventory, pair: Pair) {
  return inventory.forwards?.find(
    ({ serverBuild, approval }) =>
      serverBuild === pair.serverBuild && approval.source === pair.client && approval.action === pair.action,
  )?.approval;
}
export function matches(inventory: ForwardInventory, record: EvidenceRecord) {
  return matchesRoute(link(inventory, record), record);
}
function matchesRoute(route: ForwardApproval | undefined, record: EvidenceRecord) {
  return route?.digest === record.forwardDigest && (!route || route.current === record.server);
}
export function unpack(record: EvidenceRecord): journal.EvidenceRecord {
  if (record.format !== 'typehtml-evidence/2') throw new TypeError('expected v3 evidence');
  return { ...record, format: 'typehtml-evidence/1' };
}

export function qualify(
  builds: readonly Build[],
  inventory: ForwardInventory,
  records: readonly EvidenceRecord[],
  policy: EvidencePolicy,
  environment: string,
  scenarios: Readonly<Record<string, readonly string[]>>,
  selection?: { clients: ReadonlySet<string>; servers: ReadonlySet<string> },
) {
  const routes = new Map<string, Map<string, ForwardApproval>>();
  for (const { serverBuild, approval } of inventory.forwards ?? []) {
    const server = routes.get(serverBuild) ?? new Map<string, ForwardApproval>();
    const id = approval.source + '/' + approval.action;
    if (!server.has(id)) server.set(id, approval);
    routes.set(serverBuild, server);
  }
  const lookup = (pair: Pair, digest = pair.client) => routes.get(pair.serverBuild)?.get(digest + '/' + pair.action);
  const matching = records.filter(r => matchesRoute(lookup(r), r));
  const observations = journal.freshObservations(matching.map(unpack), policy);
  const paths = [];
  const key = (r: Pair & { clientBuild: string }) => JSON.stringify([r.clientBuild, r.serverBuild, r.action]);
  const statuses = new Map<string, Set<number>>();
  const plans = new Map(builds.map((b) => [b.build, b.graph]));
  for (const o of observations) {
    if (
      !o.clientBuild ||
      !o.serverBuild ||
      !o.scenario ||
      !o.httpStatus ||
      (o.httpStatus === 422 && o.fieldError !== true) ||
      o.environment !== environment ||
      o.status !== 'pass' ||
      !scenarios?.[o.action]?.includes(o.scenario)
    )
      continue;
    const client = plans.get(o.clientBuild);
    const plan = client?.plans[o.action];
    if (
      !plan ||
      o.client !== client?.digest ||
      o.server !== plans.get(o.serverBuild)?.digest ||
      o.digest !== plan.digest ||
      (plan.action.requestKey && o.receipts !== 'verified')
    )
      continue;
    const id = key({ ...o, clientBuild: o.clientBuild, serverBuild: o.serverBuild });
    const set = statuses.get(id) ?? new Set<number>();
    set.add(o.httpStatus);
    statuses.set(id, set);
  }
  const required = (plan: Graph['plans'][string]) =>
    plan.action.requestKey || plan.action.patch ? [200, 303, 422, 409] : [200, 303, 422];
  const clients = selection ? builds.filter(b => selection.clients.has(b.build)) : builds;
  const servers = selection ? builds.filter(b => selection.servers.has(b.build)) : builds;
  for (const client of clients)
    for (const server of servers)
      for (const plan of Object.values(client.graph.plans)) {
        const pair = {
          clientBuild: client.build,
          serverBuild: server.build,
          action: plan.id,
          client: client.graph.digest,
        };
        const route = lookup(pair);
        const observed = statuses.get(key(pair)) ?? new Set<number>();
        const missing = route ? required(plan).filter(code => !observed.has(code)) : [];
        paths.push({
          ...pair,
          via: route ? 'forward' : 'direct',
          forwardDigest: route?.digest,
          served: server.routes?.includes(plan.url) ?? false,
          observed: [...observed],
          missing,
        });
      }
  return {
    paths,
    // Evidence qualification covers all builds, including paths hidden by the selection.
    records: matching.map(r => {
      const record = unpack(r);
      if (r.status !== 'pass' || r.receipts === 'conflict' || !routes.has(r.serverBuild)) return record;
      const client = plans.get(r.clientBuild);
      const plan = client?.plans[r.action];
      if (!client || !plan || !plans.has(r.serverBuild) || !lookup(r, client.digest)) return record;
      const observed = statuses.get(key(r));
      if (!observed || required(plan).some(code => !observed.has(code))) record.status = 'incomplete';
      return record;
    }),
  };
}
