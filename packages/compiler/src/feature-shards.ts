import {
  actionRegistryKey,
  type ActionEvidence,
  type DiagnosticV3,
  type FeatureContract,
} from "@0disoft/mensor-contract";

export interface FeatureResult {
  readonly actions: readonly ActionEvidence[];
  readonly diagnostics: readonly DiagnosticV3[];
}

interface Assignment {
  readonly index: number;
  readonly keys: readonly string[];
}

interface Job {
  readonly assignments: readonly Assignment[];
}

interface Receipt {
  readonly job: Job;
  readonly results: readonly (FeatureResult & { readonly assignment: Assignment })[];
}

// Identity is deliberately process-local. Even an identical project checked
// twice has unrelated jobs. There is no deserializer or public worker input.
export function planFeatures(features: readonly FeatureContract[], count: 2 | 4): Job[] {
  if (count !== 2 && count !== 4) throw new RangeError("Expected two or four jobs.");
  const groups = Array.from({ length: count }, (): Assignment[] => []);
  features.forEach((feature, index) => {
    const keys = feature.actions.map(action => actionRegistryKey([feature.feature.id, action.id]));
    groups[index % count]!.push({ index, keys });
  });
  return groups.map(assignments => ({ assignments }));
}

export async function executeJob(job: Job, check: (index: number) => Promise<FeatureResult>): Promise<Receipt> {
  const results = [];
  for (const assignment of job.assignments) {
    results.push({ assignment, ...await check(assignment.index) });
  }
  return { job, results };
}

export function mergeFeatures(jobs: readonly Job[], receipts: readonly Receipt[]): FeatureResult[] | undefined {
  const pending = new Set(jobs);
  const ordered: FeatureResult[] = [];
  for (const { job, results } of receipts) {
    if (!pending.delete(job)) return undefined;
    const remaining = new Set(job.assignments);
    for (const { assignment, actions, diagnostics } of results) {
      if (!remaining.delete(assignment)) return undefined;
      const keys = new Set(assignment.keys);
      if (keys.size !== assignment.keys.length) return undefined;
      for (const action of actions) {
        if (!keys.delete(actionRegistryKey(action.key))) return undefined;
      }
      if (keys.size) return undefined;
      ordered[assignment.index] = { actions, diagnostics };
    }
    if (remaining.size) return undefined;
  }
  return pending.size ? undefined : ordered;
}

export async function runShards(
  jobs: readonly Job[], check: (index: number) => Promise<FeatureResult>,
): Promise<FeatureResult[] | undefined> {
  // Drain every job before falling back. Serial replay restores the original
  // error precedence if multiple features failed to load concurrently.
  const settled = await Promise.allSettled(jobs.map(job => executeJob(job, check)));
  const receipts = [];
  for (const outcome of settled) {
    if (outcome.status === "rejected") return undefined;
    receipts.push(outcome.value);
  }
  return mergeFeatures(jobs, receipts);
}
