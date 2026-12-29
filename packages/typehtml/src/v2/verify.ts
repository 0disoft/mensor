import { hash, type Graph } from './graph.ts';
import { nodes, type Consumer } from './impact.ts';
import { VERSION } from '../version.ts';

import type { Verdict } from './scenario.ts';
export interface Check extends Consumer {
  readonly source: string;
  /** Local checks receive only this projection. Templates and runtime replays always bind the full action. */
  readonly local?: boolean;
}
export interface Checkpoint {
  readonly format: 'typehtml-verify-checkpoint/2';
  readonly passed: Readonly<Record<string, string>>;
}

export type VerifyOptions = {
  concurrency?: number;
  /** Explicit attestation that these runtime bindings are deterministic at the indicated versions. */
  deterministic?: Readonly<Record<string, string>>;
};
export async function verify(
  graph: Graph,
  checks: readonly Check[],
  environment: string,
  run: (check: Check, projection: unknown) => Promise<boolean | Verdict>,
  prior?: Checkpoint,
  options: VerifyOptions = {},
) {
  const concurrency = options.concurrency ?? 1;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32)
    throw new TypeError('invalid verification concurrency');
  const seen = new Set<string>();
  const indexes = new Map<Graph['definition']['fields'], ReturnType<typeof nodes>>();
  const planHashes = new Map<Graph['plans'][string], Promise<string>>();
  const jobs = checks.map((check) => {
    const plan = graph.plans[check.action];
    if (!plan || !check.id || seen.has(check.id)) throw new TypeError('invalid consumer');
    seen.add(check.id);
    let projection: unknown = plan;
    if (check.local && check.kind === 'evidence' && check.nodes?.length) {
      const index = indexes.get(plan.fields) ?? nodes(plan.fields);
      indexes.set(plan.fields, index);
      projection = check.nodes.map((name) => {
        const node = index.get(name);
        if (!node) throw new TypeError('unknown evidence node');
        return [name, node];
      });
    }
    const names = [...(plan.action.binding ? [plan.action.binding] : []), ...Object.keys(plan.action.rules ?? {})];
    const versions = names.map((name) => options.deterministic?.[name]);
    const cacheable =
      !!environment &&
      !!check.source &&
      (!plan.action.rules || names.length > 0) &&
      versions.every((v) => typeof v === 'string' && v.trim().length > 0);
    return async () => {
      let key: string | undefined;
      if (cacheable) {
        let digest = projection === plan ? planHashes.get(plan) : undefined;
        if (!digest) {
          const order = projection === plan ? Object.keys(plan.fields) : [];
          digest = hash(order.length > 1 ? [order, projection] : projection);
          if (projection === plan) planHashes.set(plan, digest);
        }
        key = await hash([VERSION, environment, graph.definition.id, check, await digest, versions]);
        if (prior?.format === 'typehtml-verify-checkpoint/2' && prior.passed?.[check.id] === key)
          return { id: check.id, key, reused: true, status: 'passed' as const };
      }
      const value = await run(check, projection);
      const status: Verdict = typeof value === 'boolean' ? (value ? 'passed' : 'failed') : value;
      return { id: check.id, key, reused: false, status };
    };
  });
  const results: Awaited<ReturnType<(typeof jobs)[number]>>[] = [];
  let cursor = 0,
    stopped = false;
  const workers = await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (!stopped && cursor < jobs.length) {
        const i = cursor++;
        try {
          results[i] = await jobs[i]!();
        } catch (error) {
          stopped = true;
          throw error;
        }
      }
    }),
  );
  for (const worker of workers) if (worker.status === 'rejected') throw worker.reason;
  const passed: Record<string, string> = Object.create(null),
    statuses: Record<string, Verdict> = Object.create(null);
  const cache: Record<string, string> = Object.create(null);
  const executed: string[] = [],
    failed: string[] = [],
    reused: string[] = [];
  for (const result of results) {
    const { id, key, status } = result;
    statuses[id] = status;
    cache[id] = result.reused ? 'hit' : !key ? 'not cacheable' : prior?.passed?.[id] ? 'dependencies changed' : 'cold';
    (result.reused ? reused : executed).push(id);
    if (status !== 'passed') failed.push(id);
    else if (key) passed[id] = key;
  }
  return {
    executed,
    statuses,
    cache,
    reused,
    failed,
    checkpoint: { format: 'typehtml-verify-checkpoint/2', passed } satisfies Checkpoint,
  };
}
