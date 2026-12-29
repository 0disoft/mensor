import type { Graph } from './graph.ts';
import { checkDeployment } from './deployment.ts';
import { comparePair } from './release.ts';
import { freshObservations, type EvidenceRecord, type EvidencePolicy } from './evidence.ts';
import { directionalImpact, type Consumer } from './impact.ts';
import { inspectReceipts, type ReceiptMetadata } from './inspection.ts';

export interface Fleet<G = Graph> {
  environment: string;
  complete: boolean;
  builds: readonly { build: string; graph: G; routes?: readonly string[]; receipts?: readonly ReceiptMetadata[] }[];
  clients: readonly string[];
  servers: readonly string[];
  rollback: readonly string[];
  scenarios: Readonly<Record<string, readonly string[]>>;
}
export async function releaseMatrix(
  fleet: Fleet,
  records: readonly EvidenceRecord[],
  policy: EvidencePolicy,
  consumers: readonly Consumer[] = [],
) {
  const builds = new Map(fleet.builds.map((b) => [b.build, b]));
  if (
    builds.size !== fleet.builds.length ||
    !fleet.environment?.trim() ||
    [...builds.keys()].some((k) => !k.trim()) ||
    new Set(fleet.builds.map((b) => b.graph.definition.id)).size > 1
  )
    throw new TypeError('invalid build inventory');
  for (const list of [fleet.clients, fleet.servers, fleet.rollback])
    if (!Array.isArray(list) || list.some((id) => typeof id !== 'string' || !id.trim()))
      throw new TypeError('expected build list');
  const evidence = freshObservations(records, policy);
  const byPair = new Map<string, typeof evidence>();
  for (const observation of evidence) {
    const key = JSON.stringify([observation.clientBuild, observation.serverBuild]);
    if (!byPair.has(key)) byPair.set(key, []);
    byPair.get(key)!.push(observation);
  }
  const diffs = new Map<string, ReturnType<typeof directionalImpact>>();
  const inventory = new Map<string, Awaited<ReturnType<typeof inspectReceipts>>>();
  for (const server of fleet.builds)
    if (server.receipts)
      inventory.set(server.build, await inspectReceipts(server.graph, server.receipts, { now: policy.now?.() }));
  const evaluate = (targets: readonly string[]) => {
    const rows = [];
    for (const from of new Set(fleet.clients))
      for (const to of new Set(targets)) {
        const client = builds.get(from),
          server = builds.get(to);
        const pair = { clientBuild: from, serverBuild: to };
        const receipts = inventory.get(to);
        const unknown = { ...pair, status: 'unknown', reason: 'missing build or route inventory' };
        if (!client || !server) {
          rows.push(receipts?.review ? { ...pair, receipts, status: 'block', reason: 'review stored receipts' } : unknown);
          continue;
        }
        const key = client.graph.digest + '/' + server.graph.digest;
        if (!diffs.has(key)) diffs.set(key, directionalImpact(client.graph, server.graph, consumers));
        const impact = diffs.get(key)!;
        const missingScenarios = [...Object.keys(client.graph.plans), ...Object.keys(server.graph.plans)].some(
          (id) => !fleet.scenarios?.[id]?.length,
        );
        const routes = server.routes;
        const routesKnown = Array.isArray(routes);
        const deployment = {
          environment: fleet.environment,
          baseline: { build: from, routes: client.routes ?? [] },
          candidate: { build: to, routes: routesKnown ? routes : [] },
          scenarios: fleet.scenarios,
        };
        if (routesKnown && !missingScenarios) checkDeployment(deployment, [client.graph, server.graph]);
        const match = comparePair(
          client.graph,
          server.graph,
          'baseline',
          'candidate',
          byPair.get(JSON.stringify([from, to])) ?? [],
          deployment,
          routesKnown,
        );
        if ((!routesKnown || missingScenarios) && match.status !== 'block' && !receipts?.review) {
          rows.push(routesKnown ? { ...pair, status: 'unknown', reason: 'missing required scenarios', impact } : unknown);
          continue;
        }
        rows.push({
          ...pair,
          ...match,
          impact,
          receipts,
          ...(receipts?.review ? { status: 'block', reason: 'review stored receipts' } : {}),
        });
      }
    const decision = rows.some((r) => r.status === 'block')
      ? 'BLOCKED'
      : fleet.complete === true && rows.length > 0 && rows.every((r) => r.status === 'pass')
        ? 'READY'
        : 'INCOMPLETE';
    return { decision, rows } as const;
  };
  const rollout = evaluate(fleet.servers),
    rollback = evaluate(fleet.rollback);
  const decisions = [rollout.decision, rollback.decision];
  const decision = decisions.includes('BLOCKED')
    ? 'BLOCKED'
    : decisions.includes('INCOMPLETE')
      ? 'INCOMPLETE'
      : 'READY';
  return { decision, environment: fleet.environment, rollout, rollback } as const;
}
