import { randomUUID } from "node:crypto";
import { lstat, mkdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { checkProject, runIncrementalPass } from "./check-project.js";
import { readProjectFile } from "./filesystem.js";
import { createContentDigest } from "./form-index.js";
import { IncrementalPass, type IncrementalStats, type StoredEvidence } from "./incremental-state.js";
import type { CheckProjectOptions, CheckProjectResult } from "./types.js";

export type { IncrementalStats } from "./incremental-state.js";

export interface IncrementalOptions {
  readonly cacheDirectory?: string;
  readonly verify?: boolean;
}

export interface IncrementalResult {
  readonly result: CheckProjectResult;
  readonly stats: Readonly<IncrementalStats>;
}

export interface IncrementalChecker {
  readonly check: (options: CheckProjectOptions) => Promise<IncrementalResult>;
}

const maxBytes = 16 * 1024 * 1024;

// Persistence is explicitly opt-in. The caller owns this private directory.
// Never accept a cache from the project being inspected.
async function location(directory: string, options: CheckProjectOptions) {
  if (!path.isAbsolute(directory)) throw new Error("Cache path must be absolute.");
  const root = await realpath(options.root);
  const parent = await realpath(path.dirname(directory));
  const safe = path.join(parent, path.basename(directory));
  const relative = path.relative(root, safe);
  if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)) {
    throw new Error("Cache cannot be inside the project.");
  }
  try {
    await mkdir(safe, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const stat = await lstat(safe);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()))) {
    throw new Error("Cache directory must be private.");
  }
  const name = createContentDigest(JSON.stringify([root, options.configFile ?? "mensor.project.jsonc"])).slice(7);
  return { directory: safe, file: "mensor-" + name + ".json" };
}

type Location = Awaited<ReturnType<typeof location>>;

async function load(store: Location): Promise<StoredEvidence | undefined> {
  try {
    await lstat(path.join(store.directory, store.file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const text = await readProjectFile(store.directory, store.file, maxBytes);
  const record = JSON.parse(text);
  if (record.version !== 2 || record.digest !== createContentDigest(JSON.stringify(record.data))) {
    throw new Error("Damaged incremental cache.");
  }
  return record.data as StoredEvidence;
}

async function save(store: Location, data: StoredEvidence): Promise<void> {
  const text = JSON.stringify({ version: 2, digest: createContentDigest(JSON.stringify(data)), data });
  if (Buffer.byteLength(text) > maxBytes) throw new Error("Incremental cache too large.");
  const temporary = path.join(store.directory, randomUUID() + ".tmp");
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
    await rename(temporary, path.join(store.directory, store.file));
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export function createIncrementalChecker(settings: IncrementalOptions = {}): IncrementalChecker {
  let previous: StoredEvidence | undefined;
  return {
    async check(input) {
      const { cacheDirectory, verify } = settings;
      const options = {
        ...input,
        root: path.resolve(input.root),
        ...(input.limits && { limits: { ...input.limits } }),
      };
      let store: Location | undefined;
      let damaged = false;
      let prior = previous;
      if (cacheDirectory !== undefined) {
        try {
          store = await location(cacheDirectory, options);
          prior = await load(store);
        } catch {
          prior = undefined;
          damaged = true;
        }
      }
      const pass = new IncrementalPass(prior);
      pass.stats.storage = store ? "disk" : cacheDirectory === undefined ? "memory" : "unavailable";
      let result: CheckProjectResult;
      try {
        result = await runIncrementalPass(options, pass);
      } catch {
        previous = undefined;
        return { result: await checkProject(options), stats: { ...pass.stats, mode: "fallback" } };
      }
      if (damaged) pass.stats.mode = "fallback";
      if (prior && !result.ok) {
        previous = undefined;
        return { result: await checkProject(options), stats: { ...pass.stats, mode: "fallback" } };
      }
      if (verify) {
        const reference = await checkProject(options);
        if (JSON.stringify(result) !== JSON.stringify(reference)) {
          previous = undefined;
          // Do not let a later unverified run reuse a known divergent record.
          if (store) await unlink(path.join(store.directory, store.file)).catch(() => { pass.stats.storage = "unavailable"; });
          return { result: reference, stats: { ...pass.stats, mode: "fallback" } };
        }
        pass.stats.verified = true;
      }
      if (pass.next) {
        if (store) {
          try { await save(store, pass.next); }
          catch { pass.stats.storage = "unavailable"; }
        } else if (cacheDirectory === undefined) {
          previous = pass.next;
        }
      }
      // A failed report can still share verified actions with the last good run.
      if (previous) result = structuredClone(result);
      return { result, stats: pass.stats };
    },
  };
}
