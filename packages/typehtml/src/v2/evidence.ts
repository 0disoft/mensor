import { VERSION } from '../version.ts';
import type { Graph } from './graph.ts';
import { observationJobs, type Deployment, type ProbeFactory } from './deployment.ts';
import type { Observation } from './release.ts';

type Identity = Required<Omit<Observation, 'status' | 'source' | 'receipts' | 'httpStatus' | 'fieldError'>>;
export type EvidenceRecord = Identity & {
  format: 'typehtml-evidence/1';
  version: string;
  fixtureDigest: string;
  at: number;
  expires: number;
  status: 'pass' | 'fail' | 'incomplete';
  httpStatus?: number;
  fieldError?: boolean;
  receipts?: Observation['receipts'];
};
export interface EvidencePolicy {
  fixtureDigest: string;
  ttlMs: number;
  now?: () => number;
}
function identity(r: Identity & { forwardDigest?: string }) {
  return JSON.stringify([
    r.environment,
    r.clientBuild,
    r.serverBuild,
    r.client,
    r.server,
    r.action,
    r.digest,
    r.scenario,
    r.forwardDigest ?? null,
  ]);
}
function time(opts: EvidencePolicy) {
  const now = (opts.now ?? Date.now)();
  if (
    !/^[a-f0-9]{64}$/.test(opts.fixtureDigest) ||
    !Number.isSafeInteger(opts.ttlMs) ||
    opts.ttlMs <= 0 ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(now + opts.ttlMs)
  )
    throw new TypeError('invalid evidence policy');
  return now;
}
function usable(r: EvidenceRecord, now: number, ttlMs: number) {
  return r.at <= now && now < r.expires && now - r.at < ttlMs && r.status !== 'incomplete';
}
// Journal order cannot establish which check ran later within the same millisecond.
function preferAtSameTime(candidate: EvidenceRecord, saved: EvidenceRecord, now: number, ttlMs: number) {
  const rank = (record: EvidenceRecord) => {
    if (!usable(record, now, ttlMs)) return 0;
    if (record.status === 'fail') return 4;
    if (record.receipts === 'conflict') return 3;
    return record.receipts === 'verified' ? 2 : 1;
  };
  const difference = rank(candidate) - rank(saved);
  return difference > 0 || (difference === 0 && candidate.expires > saved.expires);
}
function accumulator(opts: EvidencePolicy) {
  const now = time(opts);
  const latest = new Map<string, EvidenceRecord>();
  function add(r: EvidenceRecord) {
    if (
      r.format !== 'typehtml-evidence/1' ||
      !['pass', 'fail', 'incomplete'].includes(r.status) ||
      ![r.at, r.expires].every(Number.isSafeInteger) ||
      r.expires <= r.at ||
      ![r.environment, r.clientBuild, r.serverBuild, r.action, r.scenario].every(
        (s) => typeof s === 'string' && s.trim(),
      ) ||
      ![r.client, r.server, r.digest, r.fixtureDigest].every(
        (d) => typeof d === 'string' && /^[a-f0-9]{64}$/.test(d),
      ) ||
      (r.receipts !== undefined && !['verified', 'conflict'].includes(r.receipts))
    )
      throw new TypeError('invalid evidence record');
    if (r.version !== VERSION || r.fixtureDigest !== opts.fixtureDigest) return;
    const k = identity(r);
    const saved = latest.get(k);
    if (!saved || r.at > saved.at || (r.at === saved.at && preferAtSameTime(r, saved, now, opts.ttlMs)))
      latest.set(k, r);
  }
  function finish() {
    for (const [k, r] of latest) if (!usable(r, now, opts.ttlMs)) latest.delete(k);
    return latest;
  }
  return { add, finish };
}
function current(records: readonly EvidenceRecord[], opts: EvidencePolicy) {
  const acc = accumulator(opts);
  for (const r of records) acc.add(r);
  return acc.finish();
}
export async function compactEvidence(
  records: AsyncIterable<EvidenceRecord> | Iterable<EvidenceRecord>,
  opts: EvidencePolicy,
) {
  const acc = accumulator(opts);
  for await (const r of records) acc.add(r);
  return [...acc.finish().values()];
}
export function freshObservations(records: readonly EvidenceRecord[], opts: EvidencePolicy): Observation[] {
  return [...current(records, opts).values()].flatMap((r) =>
    r.status === 'incomplete' ? [] : [{ ...r, status: r.status, source: r.scenario }],
  );
}
/** Resume only by explicitly passing trusted prior records. Failed assertions are terminal. */
export async function collectEvidence(
  baseline: Graph,
  candidate: Graph,
  deployment: Deployment,
  fixture: ProbeFactory,
  options: EvidencePolicy & {
    concurrency?: number;
    isolated?: boolean;
    prior?: readonly EvidenceRecord[];
    save?: (record: EvidenceRecord) => Promise<void>;
  },
) {
  const previous = current(options.prior ?? [], options);
  const records: EvidenceRecord[] = [];
  const concurrency = options.concurrency ?? 1;
  if (
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 32 ||
    (concurrency > 1 && options.isolated !== true)
  )
    throw new TypeError('parallel probes require explicit isolation and 1..32 jobs');
  const jobs = observationJobs(baseline, candidate, deployment);
  async function execute(job: ReturnType<typeof jobs.next>['value'] & object) {
    const saved = previous.get(identity(job.identity));
    const at = time(options);
    let r: EvidenceRecord;
    const missingReceipt = job.requiresReceipt && saved?.status === 'pass' && saved.receipts === undefined;
    if (saved && !missingReceipt && usable(saved, at, options.ttlMs)) r = saved;
    else {
      r = {
        ...job.identity,
        format: 'typehtml-evidence/1',
        version: VERSION,
        fixtureDigest: options.fixtureDigest,
        at,
        expires: at + options.ttlMs,
        status: 'incomplete',
      };
      try {
        const result = await job.run(fixture);
        r.status = result.status;
        if (result.fieldError) r.fieldError = true;
        if (result.httpStatus !== undefined) r.httpStatus = result.httpStatus;
        if (result.receipts) r.receipts = result.receipts;
      } catch {
        /* An interrupted POST has unknown outcome. Do not retry or persist exception text. */
      }
    }
    return r;
  }
  for (;;) {
    const batch: Promise<EvidenceRecord>[] = [];
    for (let i = 0; i < concurrency; i++) {
      const next = jobs.next();
      if (next.done) break;
      batch.push(execute(next.value));
    }
    if (!batch.length) break;
    for (const record of await Promise.all(batch)) {
      await options.save?.(record);
      records.push(record);
    }
  }
  return records;
}
