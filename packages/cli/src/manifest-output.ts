import type { BigIntStats } from "node:fs";
import { deploymentBundleFiles } from "@0disoft/mensor-compiler/migration-v1";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rmdir,
  unlink,
} from "node:fs/promises";
import * as path from "node:path";

let temporaryFileCounter = 0;

async function stillOwned(file: string, created: BigIntStats): Promise<boolean> {
  const current = await lstat(file, { bigint: true });
  return created.ino !== 0n && current.dev === created.dev && current.ino === created.ino &&
    current.birthtimeNs === created.birthtimeNs && !current.isSymbolicLink();
}

async function removeOwnedFile(file: string, created: BigIntStats): Promise<void> {
  if (await stillOwned(file, created)) await unlink(file);
}

export async function writeCanonicalArtifactAtomic(
  root: string,
  relativeOutput: string,
  text: string,
): Promise<void> {
  await publishArtifact(root, relativeOutput, text);
}

async function publishArtifact(root: string, relativeOutput: string, text: string): Promise<BigIntStats> {
  const rootPath = await realpath(root);
  const outputPath = path.resolve(rootPath, relativeOutput);
  const parentPath = path.dirname(outputPath);
  await ensureSafeParent(rootPath, parentPath);

  const resolvedParent = await realpath(parentPath);
  if (!isWithin(rootPath, resolvedParent)) {
    throw new Error("Manifest output parent resolves outside the project root.");
  }

  const existing = await lstatOrUndefined(outputPath);
  if (existing?.isSymbolicLink() === true || existing?.isDirectory() === true) {
    throw new Error("Manifest output must be a regular file or an unused path.");
  }

  const temporaryPath = path.join(
    resolvedParent,
    `.${path.basename(outputPath)}.${process.pid}.${temporaryFileCounter += 1}.tmp`,
  );
  // Only an exclusive create gives this writer ownership of the temp path.
  const handle = await open(temporaryPath, "wx", 0o600);
  let created: BigIntStats | undefined;
  try {
    try {
      created = await handle.stat({ bigint: true });
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporaryPath, outputPath);
    return created;
  } catch (error) {
    if (created) await removeOwnedFile(temporaryPath, created).catch(() => undefined);
    throw error;
  }
}

export async function writePartialBundle(root: string, directory: string, manifest: string, inclusion: string) {
  await writeBundle(root, directory, { manifest, inclusion });
}

// Reserve a fresh directory. Only the last rename publishes the completion marker.
export async function writeBundle(
  root: string,
  directory: string,
  files: { readonly manifest: string; readonly impact?: string; readonly inclusion?: string },
): Promise<void> {
  const base = await realpath(root);
  const target = path.resolve(base, directory);
  if (!isWithin(base, target) || target === base) throw new Error("Invalid bundle output directory.");
  await ensureSafeParent(base, path.dirname(target));
  await mkdir(target, { mode: 0o700 });
  const directoryIdentity = await lstat(target, { bigint: true });
  const recorded: { file: string; created: BigIntStats }[] = [];
  try {
    for (const key of ["impact", "inclusion"] as const) {
      const text = files[key];
      if (text === undefined) continue;
      const file = deploymentBundleFiles[key];
      const created = await publishArtifact(target, file, text);
      recorded.push({ file, created });
    }
    await writeCanonicalArtifactAtomic(target, deploymentBundleFiles.manifest, files.manifest);
  } catch (error) {
    for (const { file, created } of recorded.reverse()) {
      await removeOwnedFile(path.join(target, file), created).catch(() => undefined);
    }
    if (await stillOwned(target, directoryIdentity).catch(() => false)) {
      await rmdir(target).catch(() => undefined);
    }
    throw error;
  }
}

export async function writeManifestAtomic(
  root: string,
  relativeOutput: string,
  text: string,
): Promise<void> {
  await writeCanonicalArtifactAtomic(root, relativeOutput, text);
}

async function ensureSafeParent(root: string, parent: string): Promise<void> {
  const relative = path.relative(root, parent);
  let current = root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let entry = await lstatOrUndefined(current);
    if (entry === undefined) {
      try {
        await mkdir(current);
      } catch (error) {
        if (!isNodeError(error) || error.code !== "EEXIST") throw error;
        // Another writer may have created this segment. Validate it below.
      }
      entry = await lstat(current);
    }
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error("Manifest output parent must contain only directories.");
    }
  }
}

async function lstatOrUndefined(target: string) {
  try {
    return await lstat(target);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
