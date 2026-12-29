import { impact } from './impact.ts';
import type { Graph } from './graph.ts';
import { checkDeployment, type Deployment } from './deployment.ts';
export interface Observation {
  readonly httpStatus?: number;
  readonly fieldError?: boolean;
  readonly clientBuild?: string;
  readonly serverBuild?: string;
  readonly environment?: string;
  readonly scenario?: string;
  readonly client: string;
  readonly server: string;
  readonly action: string;
  readonly digest: string;
  readonly status: 'pass' | 'fail';
  readonly source: string;
  readonly receipts?: 'verified' | 'conflict';
}
export function comparePair(
  client: Graph,
  server: Graph,
  from: 'baseline' | 'candidate',
  to: 'baseline' | 'candidate',
  evidence: readonly Observation[],
  deployment?: Deployment,
  routesKnown = true,
) {
  const actions = Object.values(client.plans).map((plan) => {
    const target = server.plans[plan.id];
    const observations = evidence.filter(
      (e) =>
        (!deployment ||
          (e.clientBuild === deployment[from].build &&
            e.serverBuild === deployment[to].build &&
            e.environment === deployment.environment)) &&
        e.client === client.digest &&
        e.server === server.digest &&
        e.action === plan.id &&
        e.digest === plan.digest &&
        typeof e.source === 'string' &&
        e.source.trim().length > 0,
    );
    const result = (status: 'block' | 'pass' | 'unknown', reason: string) => ({
      action: plan.id,
      status,
      reason,
      remediation:
        status === 'pass'
          ? ''
          : reason === 'route-not-served'
            ? 'retain ' + plan.url
            : reason === 'replay-failed'
              ? 'investigate failed fixture before rollout'
              : reason === 'missing-receipt-check'
                ? 'verify keyed replay'
                : 'collect required scenario evidence',
    });
    if (routesKnown && (deployment ? !deployment[to].routes.includes(plan.url) : !target || target.url !== plan.url))
      return result('block', 'route-not-served');
    if (observations.some((e) => e.status === 'fail' || e.receipts === 'conflict'))
      return result('block', 'replay-failed');
    if (!routesKnown) return result('unknown', 'missing build or route inventory');
    if (deployment && !deployment.scenarios?.[plan.id]?.length)
      return result('unknown', 'missing required scenarios');
    if (deployment)
      for (const name of deployment.scenarios[plan.id]!) {
        const matching = observations.filter((e) => e.scenario === name && e.status === 'pass');
        if (!matching.length) return result('unknown', 'missing-replay ' + name);
        if (plan.action.requestKey && !matching.some((e) => e.receipts === 'verified'))
          return result('unknown', 'missing-receipt-check');
      }
    if (!observations.some((e) => e.status === 'pass')) return result('unknown', 'missing-replay');
    if (plan.action.requestKey && !observations.some((e) => e.status === 'pass' && e.receipts === 'verified'))
      return result('unknown', 'missing-receipt-check');
    return result('pass', 'observed');
  });
  const status = actions.some((a) => a.status === 'block')
    ? 'block'
    : actions.every((a) => a.status === 'pass')
      ? 'pass'
      : 'unknown';
  return { client: client.digest, server: server.digest, status, actions };
}
export function release(
  baseline: Graph,
  candidate: Graph,
  evidence: readonly Observation[] = [],
  deployment?: Deployment,
) {
  if (deployment !== undefined) checkDeployment(deployment, [baseline, candidate]);
  if (
    !Array.isArray(evidence) ||
    evidence.some(
      (e) =>
        !e ||
        !['pass', 'fail'].includes(e.status) ||
        ![e.client, e.server, e.digest].every((d) => typeof d === 'string' && /^[a-f0-9]{64}$/.test(d)) ||
        typeof e.action !== 'string' ||
        !e.action ||
        typeof e.source !== 'string' ||
        !e.source.trim() ||
        (e.receipts !== undefined && !['verified', 'conflict'].includes(e.receipts)),
    )
  )
    throw new TypeError('invalid release evidence');
  const diff = impact(baseline, candidate);
  const compare = (client: Graph, server: Graph, from: 'baseline' | 'candidate', to: 'baseline' | 'candidate') =>
    comparePair(client, server, from, to, evidence, deployment);
  const matrix = {
    baseline: compare(baseline, baseline, 'baseline', 'baseline'),
    forward: compare(baseline, candidate, 'baseline', 'candidate'),
    rollback: compare(candidate, baseline, 'candidate', 'baseline'),
    candidate: compare(candidate, candidate, 'candidate', 'candidate'),
  };
  const decision =
    matrix.candidate.status === 'block'
      ? 'block'
      : matrix.candidate.status !== 'pass' || matrix.baseline.status !== 'pass'
        ? 'insufficient-evidence'
        : matrix.forward.status === 'block'
          ? 'staged-rollout-required'
          : matrix.rollback.status === 'block'
            ? 'rollback-limited'
            : matrix.forward.status !== 'pass' || matrix.rollback.status !== 'pass'
              ? 'insufficient-evidence'
              : 'ready';
  return {
    decision,
    ...(deployment && { deployment }),
    matrix,
    diff,
    rollback: matrix.rollback.status,
    scope: 'declared routes and supplied observations',
  };
}
export { observe } from './observation.ts';
