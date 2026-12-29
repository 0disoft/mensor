import { AsyncLocalStorage } from 'node:async_hooks';
import { readBoundedJsonBytes } from './contract/strict-json.ts';

interface PhaseMetrics { calls: number; elapsedMs: number; reads: number; bytes: number; parses: number }
type Metrics = Record<string, PhaseMetrics>;
type Measurement = { phases: Metrics; phase: PhaseMetrics };
const measurements = new AsyncLocalStorage<Measurement>();
const phaseMetrics = (): PhaseMetrics => ({ calls: 0, elapsedMs: 0, reads: 0, bytes: 0, parses: 0 });

/** Measure verifier file content reads and JSON/HTML parses without changing its reports. */
export async function measureVerification<T>(run: () => Promise<T>) {
  const phases: Metrics = Object.create(null);
  const phase = phases.workspace = phaseMetrics();
  const started = performance.now();
  const result = await measurements.run({ phases, phase }, run);
  phase.calls = 1;
  phase.elapsedMs = performance.now() - started;
  return { result, elapsedMs: phase.elapsedMs, phases };
}

/** Phase elapsed times are inclusive sums across calls, including concurrent projects. */
export async function verificationPhase<T>(name: string, run: () => Promise<T>): Promise<T> {
  const active = measurements.getStore();
  if (active === undefined) return run();
  const phase = active.phases[name] ??= phaseMetrics();
  phase.calls++;
  const started = performance.now();
  try { return await measurements.run({ phases: active.phases, phase }, run); }
  finally { phase.elapsedMs += performance.now() - started; }
}

export function recordVerificationRead(bytes: number) {
  const phase = measurements.getStore()?.phase;
  if (phase !== undefined) {
    phase.reads++;
    phase.bytes += bytes;
  }
}

export function recordVerificationParse() {
  const phase = measurements.getStore()?.phase;
  if (phase !== undefined) phase.parses++;
}

export async function readVerificationBytes(path: string, limit?: number, sizeHint?: number) {
  const bytes = await readBoundedJsonBytes(path, limit, sizeHint);
  recordVerificationRead(bytes.byteLength);
  return bytes;
}
