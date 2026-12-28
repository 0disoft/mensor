import { stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { readStrictJson } from '../contract/strict-json.ts';
import { createDoctorAnalysis } from './analyze.ts';
import { loadDoctorConfig, resolveDoctorRoot } from './config.ts';
import { evidenceProfile } from './evidence.ts';
import { DOCTOR_RECONCILE_MS } from './incremental.ts';
import type { DoctorEvidenceReport, DoctorReport, LoadedDoctorConfig } from './types.ts';

async function selectedPaths(configPath: string, previous: readonly string[] = [], analyzed?: LoadedDoctorConfig): Promise<string[]> {
  const paths = new Set([resolve(configPath)]);
  try {
    const loaded = analyzed ?? await loadDoctorConfig(configPath);
    for (const input of loaded.config.inputs) paths.add(resolve(loaded.baseDir, input.path));
    for (const document of loaded.config.documents) {
      paths.add(resolve(loaded.baseDir, document.path));
      if (document.captureEvidence !== undefined) paths.add(resolve(loaded.baseDir, document.captureEvidence.metadata));
    }
    for (const projection of loaded.formChecks.values()) paths.add(resolve(loaded.baseDir, projection.source.path));
  } catch {
    // Keep known dependencies while a projection is broken, so fixing that file can recover the watch.
    for (const path of previous) paths.add(path);
    try {
      const config = await readStrictJson(configPath);
      if (config !== null && typeof config === 'object' && !Array.isArray(config)) {
        const root = config.rootRelativeTo === undefined ? resolve(typeof config.root === 'string' ? config.root : '.')
          : (await resolveDoctorRoot(config, configPath)).baseDir;
        for (const list of [config.inputs, config.documents]) {
          if (!Array.isArray(list)) continue;
          for (const item of list) {
            if (item === null || typeof item !== 'object' || Array.isArray(item) || typeof item.path !== 'string') continue;
            const absolute = resolve(root, item.path);
            const rel = relative(root, absolute);
            if (rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel)) paths.add(absolute);
          }
        }
      }
    } catch { /* runDoctor owns configuration error diagnostics. */ }
  }
  return [...paths];
}

async function fingerprint(paths: readonly string[]): Promise<string> {
  const stamps: string[][] = new Array(paths.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const index = next++;
      const path = paths[index];
      if (path === undefined) return;
      try {
        const info = await stat(path, { bigint: true });
        stamps[index] = [path, String(info.mtimeNs), String(info.ctimeNs), String(info.size), String(info.ino), String(info.dev)];
      }
      catch { stamps[index] = [path, 'unreadable']; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, paths.length) }, worker));
  return JSON.stringify(stamps);
}

type WatchOptions<Report> = Readonly<{
  signal: AbortSignal;
  onReport: (report: Report) => void | Promise<void>;
  intervalMs?: number;
  /** Useful for bounded integrations and tests. Omit for an explicitly managed watch lifetime. */
  maxRuns?: number;
}>;

/** Explicit, host-owned polling watch; one analysis at a time and no recursive directory watchers. */
export function watchDoctor(configPath: string, options: WatchOptions<DoctorReport>): Promise<void> {
  return watchReports(configPath, options, false, ({ report }) => report);
}

export function watchDoctorEvidence(configPath: string, options: WatchOptions<DoctorEvidenceReport>): Promise<void> {
  return watchReports(configPath, options, true, ({ report, evidenceReport }) => evidenceReport ?? evidenceProfile(report));
}

async function watchReports<Report>(
  configPath: string, options: WatchOptions<Report>, extended: boolean,
  select: (result: Awaited<ReturnType<ReturnType<typeof createDoctorAnalysis>>>) => Report,
): Promise<void> {
  const interval = options.intervalMs ?? 500;
  if (!Number.isSafeInteger(interval) || interval < 10 || interval > 2_147_483_647) throw new RangeError('invalid Doctor watch interval');
  if (options.maxRuns !== undefined && (!Number.isSafeInteger(options.maxRuns) || options.maxRuns < 1)) throw new RangeError('invalid Doctor watch run count');
  let paths = await selectedPaths(configPath);
  const analyze = createDoctorAnalysis(configPath, extended);
  let previous = '';
  let previousReport: Report | undefined;
  let reconcileAt = performance.now() + DOCTOR_RECONCILE_MS;
  let runs = 0;
  while (!options.signal.aborted) {
    const current = await fingerprint(paths);
    const reconcile = performance.now() >= reconcileAt;
    if (reconcile || current !== previous) {
      // Record before analysis so edits made during analysis trigger the next run.
      const changed = current !== previous;
      previous = current;
      if (reconcile) {
        analyze.reset();
        reconcileAt = performance.now() + DOCTOR_RECONCILE_MS;
      }
      const result = await analyze();
      const report = select(result);
      if (changed || !isDeepStrictEqual(report, previousReport)) {
        previousReport = report;
        await options.onReport(report);
        if (++runs === options.maxRuns) return;
      }
      const selected = await selectedPaths(configPath, paths, result.loaded);
      if (JSON.stringify(paths) !== JSON.stringify(selected)) { paths = selected; previous = ''; }
    }
    try { await delay(interval, undefined, { signal: options.signal }); }
    catch (error) { if (options.signal.aborted) return; throw error; }
  }
}
