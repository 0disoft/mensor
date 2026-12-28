import { mkdir, open, readFile, readdir, rename, rm, rmdir, writeFile, lstat, realpath } from 'node:fs/promises';
import { dirname, relative, resolve, basename, isAbsolute, sep } from 'node:path';
import { createArtifactBundle, FETCH_DEFINITION_FILE, FETCH_DEFINITION_MARKER } from './generate-artifacts.ts';
import { readBoundedJsonBytes } from './contract/strict-json.ts';
import { sourceSha256, type InputDigest, type InputDigestSink } from './contract/behavior.ts';
import { recordVerificationRead } from './verify-metrics.ts';
import type { ContractSnapshotCache } from './contract/json-snapshot.ts';

export type GenerateOptions = Readonly<{ contractPath: string; outDir: string; rootDir?: string; check?: boolean; withFetch?: boolean }>;
export type GenerationResult = Readonly<{
  format: 'boundary-generation/1';
  status: 'current' | 'stale' | 'written';
  files: readonly string[];
}>;
export type GenerationEvidence = Readonly<{ source: InputDigest; projections: readonly InputDigest[] }>;

const FILES = new Set(['order-contract.ts', 'form-types.ts', 'form-definition.ts', 'form-actions.ts', 'form-check.generated.json', 'start-form-check.generated.json', 'contract-digests.generated.json']);
const contractProjection = /^action-[A-Za-z][A-Za-z0-9_.]{0,79}\.form-check\.generated\.json$/;

/** Replace only a dedicated generated directory, preserving unrelated files by refusing mixed output. */
export async function generateFiles(
  options: GenerateOptions, onInput?: InputDigestSink, onCheck?: (evidence: GenerationEvidence) => void,
  snapshots?: ContractSnapshotCache, inputRoot?: string,
): Promise<GenerationResult> {
  function checkInputPath(path: string) {
    if (inputRoot !== undefined && !isContained(relative(inputRoot, path))) {
      throw new Error('generation input is outside the workspace project root');
    }
  }
  checkInputPath(options.contractPath);
  checkInputPath(options.outDir);
  const sourcePath = await realpath(resolve(options.contractPath));
  const outDir = resolve(options.outDir);
  const rootDir = await realpath(resolve(options.rootDir ?? process.cwd()));
  checkInputPath(sourcePath);
  checkInputPath(rootDir);
  const designDir = resolve(rootDir, 'docs/design');
  const designRelative = relative(designDir, outDir);
  if (isContained(designRelative)) {
    throw new Error('design snapshots are immutable; choose a generated output directory');
  }
  const sourceRelative = relative(outDir, sourcePath);
  if (isContained(sourceRelative)) {
    throw new Error('the authoritative source must be outside the generated output directory');
  }
  const sourceFromRoot = relative(rootDir, sourcePath);
  if (!isContained(sourceFromRoot)) throw new Error('authoritative source is outside --root');
  const artifacts = await createArtifactBundle(sourcePath, sourceFromRoot.replaceAll('\\', '/'), onInput, snapshots, options.withFetch);
  const stale: string[] = [];
  const projections: InputDigest[] = [];
  for (const [file, content] of artifacts.files) {
    try {
      const path = resolve(outDir, file);
      const selected = onInput === undefined && onCheck === undefined ? path : await realpath(path);
      checkInputPath(selected);
      const bytes = await readFile(selected);
      recordVerificationRead(bytes.byteLength);
      const current = bytes.equals(Buffer.from(content));
      const currentProjection = onCheck !== undefined && file.endsWith('form-check.generated.json') && current;
      if (currentProjection || onInput !== undefined) {
        const sha256 = sourceSha256(bytes);
        onInput?.(selected, sha256);
        if (currentProjection) projections.push({ path: selected, sha256 });
      }
      if (!current) stale.push(file);
    } catch (error) {
      if (!isMissing(error)) throw error;
      stale.push(file);
    }
  }
  if (options.check) {
    onCheck?.({ source: { path: sourcePath, sha256: artifacts.sourceSha256 }, projections });
    return { format: 'boundary-generation/1', status: stale.length === 0 ? 'current' : 'stale', files: stale };
  }
  if (stale.length === 0) return { format: 'boundary-generation/1', status: 'current', files: [] };

  await mkdir(dirname(outDir), { recursive: true });
  // Resolve the parent so an output symlink cannot redirect replacement into the design snapshot.
  const actualParent = await realpath(dirname(outDir));
  const actualOut = resolve(actualParent, basename(outDir));
  if (isContained(relative(actualOut, sourcePath))) {
    throw new Error('the authoritative source resolves inside the generated output directory');
  }
  let actualDesign = designDir;
  try { actualDesign = await realpath(designDir); } catch (error) { if (!isMissing(error)) throw error; }
  const actualRelative = relative(actualDesign, actualOut);
  if (isContained(actualRelative)) {
    throw new Error('generated output resolves into an immutable design snapshot');
  }
  let exists = true;
  let previousFiles: string[] = [];
  try {
    if (!(await lstat(outDir)).isDirectory() || (await lstat(outDir)).isSymbolicLink()) {
      throw new Error('generated output must be a dedicated real directory');
    }
    const entries = await readdir(outDir, { withFileTypes: true });
    const managed = await Promise.all(entries.map(async (entry) => {
      if (!entry.isFile()) return false;
      if (FILES.has(entry.name)) return true;
      if (entry.name === FETCH_DEFINITION_FILE) {
        const file = await open(resolve(outDir, entry.name), 'r');
        try {
          const marker = Buffer.alloc(FETCH_DEFINITION_MARKER.length);
          await file.read(marker, 0, marker.length, 0);
          return marker.toString() === FETCH_DEFINITION_MARKER;
        } finally { await file.close(); }
      }
      if (!contractProjection.test(entry.name)) return false;
      try {
        const { decodeContractSnapshot } = await import('./contract/json-snapshot.ts');
        return decodeContractSnapshot(await readBoundedJsonBytes(resolve(outDir, entry.name))).format === 'typehtml-form-check/2';
      } catch { return false; }
    }));
    if (managed.some(entry => !entry)) {
      throw new Error('generated output contains unrelated files; choose a dedicated directory');
    }
    previousFiles = entries.map(({ name }) => name);
  } catch (error) {
    if (!isMissing(error)) throw error;
    exists = false;
  }
  const stage = resolve(actualParent, `.typehtml-generate-${crypto.randomUUID()}`);
  const backup = resolve(actualParent, `.typehtml-backup-${crypto.randomUUID()}`);
  await mkdir(stage);
  try {
    for (const [file, content] of artifacts.files) await writeFile(resolve(stage, file), content);
    if (sourceSha256(await readBoundedJsonBytes(sourcePath)) !== artifacts.sourceSha256) {
      throw new Error('authoritative contract changed during generation; retry');
    }
    await replaceGeneratedDirectory(stage, outDir, exists ? backup : undefined);
    if (exists) await removeGeneratedDirectory(backup, previousFiles);
  } catch (error) {
    try { await removeGeneratedDirectory(stage, artifacts.files.keys()); }
    catch (cleanup) {
      throw new AggregateError([error, cleanup],
        `${errorMessage(error)}. Could not remove staging directory ${stage} (${errorMessage(cleanup)})`, { cause: error });
    }
    throw error;
  }
  return { format: 'boundary-generation/1', status: 'written', files: [...artifacts.files.keys()] };
}

export async function replaceGeneratedDirectory(stage: string, outDir: string, backup: string | undefined, move = rename): Promise<void> {
  if (backup !== undefined) await move(outDir, backup);
  try {
    await move(stage, outDir);
  } catch (error) {
    if (backup !== undefined) {
      try { await move(backup, outDir); }
      catch (restore) {
        throw new AggregateError([error, restore],
          `Could not install generated output (${errorMessage(error)}) or restore it (${errorMessage(restore)}). Backup retained at ${backup}`,
          { cause: error });
      }
    }
    throw error;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isContained(relativePath: string): boolean {
  return relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath);
}

async function removeGeneratedDirectory(path: string, files: Iterable<string>): Promise<void> {
  for (const file of files) await rm(resolve(path, file), { force: true });
  try { await rmdir(path); } catch (error) { if (!isMissing(error)) throw error; }
}
