import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import * as path from "node:path";

import {
  assertRelativePosixPath,
  compareText,
  fromProjectPath,
  InputFailure,
  joinProjectPath,
} from "./paths.js";

export interface ProjectFileIdentity {
  readonly ctimeNs: bigint;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly size: bigint;
}

interface ProjectFileStat extends ProjectFileIdentity {
  readonly isDirectory: () => boolean;
  readonly isFile: () => boolean;
  readonly isSymbolicLink: () => boolean;
}

interface ProjectFileHandle {
  readonly close: () => Promise<void>;
  readonly read: (
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ) => Promise<{ readonly bytesRead: number }>;
  readonly stat: () => Promise<ProjectFileStat>;
}

export interface ProjectFileOperations {
  readonly lstat: (file: string) => Promise<ProjectFileStat>;
  readonly open: (file: string) => Promise<ProjectFileHandle>;
}

export interface ProjectSnapshot {
  readonly files: readonly string[];
  readonly evidenceFiles: readonly string[];
  readonly readFile: (relativePath: string, maxFileBytes: number) => Promise<string>;
}

const nodeProjectFileOperations: ProjectFileOperations = {
  lstat: (file) => lstat(file, { bigint: true }),
  async open(file) {
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const handle = await open(file, flags);
    return {
      close: () => handle.close(),
      read: (buffer, offset, length, position) =>
        handle.read(buffer, offset, length, position),
      stat: () => handle.stat({ bigint: true }),
    };
  },
};

export async function assertProjectRoot(root: string): Promise<string> {
  const absoluteRoot = path.resolve(root);
  try {
    const stats = await lstat(absoluteRoot);
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new InputFailure(
        "filesystem",
        "root.invalid",
        "The project root must be a real directory, not a symlink.",
      );
    }
  } catch (error) {
    if (error instanceof InputFailure) {
      throw error;
    }
    throw filesystemFailure(error, "root.unreadable", "The project root cannot be read.");
  }
  return absoluteRoot;
}

interface FileReadTracker {
  content?(file: string, text: string): void;
  directory?(file: string, entries: import("node:fs").Dirent[]): void;
  record(path: string, identity: ProjectFileIdentity): void;
}

// Scoped to one combined analysis. Recheck identities without opening or parsing inputs again.
export class AnalysisInputs {
  readonly #entries = new Map<string, ProjectFileIdentity>();

  record(path: string, identity: ProjectFileIdentity) {
    const previous = this.#entries.get(path);
    if (previous && !sameSnapshot(previous, identity)) throw changedInput();
    this.#entries.set(path, identity);
  }

  async verify(): Promise<void> {
    const entries = [...this.#entries];
    for (let start = 0; start < entries.length; start += 32) {
      const batch = entries.slice(start, start + 32);
      const stats = await Promise.allSettled(batch.map(([path]) => lstat(path, { bigint: true })));
      for (const [index, result] of stats.entries()) {
        if (result.status === "rejected" || !sameSnapshot(batch[index]![1], result.value)) {
          throw changedInput();
        }
      }
    }
  }
}

function listing(entries: import("node:fs").Dirent[]) {
  return JSON.stringify(entries.map(e => [e.name, e.isDirectory(), e.isFile(), e.isSymbolicLink()]));
}

// Keep one successful analysis in memory. Metadata alone cannot prove byte equality.
export class ReusableInputs extends AnalysisInputs {
  readonly #files = new Map<string, string>();
  readonly #directories = new Map<string, string>();

  content(file: string, text: string) {
    if (this.#files.has(file) && this.#files.get(file) !== text) throw changedInput();
    this.#files.set(file, text);
  }

  directory(file: string, entries: import("node:fs").Dirent[]) {
    this.#directories.set(file, listing(entries));
  }

  async matches(root: string) {
    const checks = [
      ...Array.from(this.#directories, ([file, expected]) => async () => {
        await assertPathHasNoSymlink(root, file, true);
        const entries = await readdir(fromProjectPath(root, file), { withFileTypes: true });
        return listing(entries.sort((a, b) => compareText(a.name, b.name))) === expected;
      }),
      ...Array.from(this.#files, ([file, text]) => async () =>
        await readProjectFile(root, file, Buffer.byteLength(text)) === text),
    ];
    for (let start = 0; start < checks.length; start += 8) {
      const results = await Promise.allSettled(checks.slice(start, start + 8).map(check => check()));
      if (results.some(result => result.status === "rejected" || !result.value)) return false;
    }
    await this.verify();
    return true;
  }
}

function changedInput() {
  return new InputFailure("filesystem", "analysis.changed",
    "Project inputs changed during analysis. Retry after edits finish.");
}

export async function readProjectFile(
  root: string,
  relativePath: string,
  maxFileBytes: number,
  operations: ProjectFileOperations = nodeProjectFileOperations,
  reserveBytes?: (size: number) => void,
  tracking?: FileReadTracker,
): Promise<string> {
  const safePath = assertRelativePosixPath(relativePath, "File path");
  await assertParentPathHasNoSymlink(root, safePath, operations);
  return readOpenedProjectFile(root, safePath, maxFileBytes, operations, undefined, reserveBytes, tracking);
}

export async function readOptionalProjectFile(root: string, relativePath: string, maxFileBytes: number) {
  const file = assertRelativePosixPath(relativePath, "File path");
  await assertParentPathHasNoSymlink(root, file, nodeProjectFileOperations);
  try {
    const entry = await nodeProjectFileOperations.lstat(fromProjectPath(root, file));
    assertRegularFile(entry, file);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
    if (error instanceof InputFailure) throw error;
    throw filesystemFailure(error, "file.unreadable", "Cannot inspect " + JSON.stringify(file) + ".", file);
  }
  return readOpenedProjectFile(root, file, maxFileBytes, nodeProjectFileOperations);
}

export async function readProjectSnapshotFile(
  root: string,
  relativePath: string,
  maxFileBytes: number,
  expected: ProjectFileIdentity,
  operations: ProjectFileOperations = nodeProjectFileOperations,
): Promise<string> {
  const safePath = assertRelativePosixPath(relativePath, "File path");
  return readOpenedProjectFile(root, safePath, maxFileBytes, operations, expected);
}

async function readOpenedProjectFile(
  root: string,
  safePath: string,
  maxFileBytes: number,
  operations: ProjectFileOperations,
  expected?: ProjectFileIdentity,
  reserveBytes?: (size: number) => void,
  tracking?: FileReadTracker,
): Promise<string> {
  let handle: ProjectFileHandle | undefined;
  let primaryError: unknown;
  try {
    const absolutePath = fromProjectPath(root, safePath);
    const entry = await operations.lstat(absolutePath);
    assertRegularFile(entry, safePath);
    handle = await operations.open(absolutePath);
    const before = await handle.stat();
    assertRegularFile(before, safePath);
    if (expected !== undefined && !sameSnapshot(expected, before)) {
      throw new InputFailure(
        "filesystem",
        "file.changed_since_discovery",
        `Project file ${JSON.stringify(safePath)} changed after source discovery.`,
        safePath,
      );
    }
    if (!sameIdentity(entry, before)) {
      throw new InputFailure(
        "filesystem",
        "file.changed_during_read",
        `Project file ${JSON.stringify(safePath)} changed while it was being opened.`,
        safePath,
      );
    }
    assertFileSize(before.size, safePath, maxFileBytes);
    reserveBytes?.(Number(before.size));
    const bytes = await readBounded(handle, Number(before.size));
    const after = await handle.stat();
    if (expected === undefined) {
      const pathAfter = await operations.lstat(absolutePath);
      assertStableFile(before, after, pathAfter, safePath);
      tracking?.record(absolutePath, fileIdentity(pathAfter));
    } else if (!sameSnapshot(before, after)) {
      throw new InputFailure(
        "filesystem",
        "file.changed_during_read",
        `Project file ${JSON.stringify(safePath)} changed while it was being read.`,
        safePath,
      );
    }
    assertFileSize(BigInt(bytes.length), safePath, maxFileBytes);
    if (BigInt(bytes.length) !== before.size) {
      throw new InputFailure(
        "filesystem",
        "file.changed_during_read",
        `Project file ${JSON.stringify(safePath)} changed while it was being read.`,
        safePath,
      );
    }
    try {
      const text = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes);
      tracking?.content?.(safePath, text);
      return text;
    } catch {
      throw new InputFailure(
        "filesystem",
        "file.encoding_invalid",
        `Project file ${JSON.stringify(safePath)} must be valid UTF-8.`,
        safePath,
      );
    }
  } catch (error) {
    primaryError = error;
    if (error instanceof InputFailure) {
      throw error;
    }
    throw filesystemFailure(
      error,
      "file.unreadable",
      `Cannot read project file ${JSON.stringify(safePath)}.`,
      safePath,
    );
  } finally {
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch (error) {
        if (primaryError === undefined) {
          throw filesystemFailure(
            error,
            "file.unreadable",
            `Cannot close project file ${JSON.stringify(safePath)}.`,
            safePath,
          );
        }
      }
    }
  }
}

async function readBounded(
  handle: ProjectFileHandle,
  expectedBytes: number,
): Promise<Buffer> {
  // One extra byte detects growth without reserving the configured maximum.
  const bytes = Buffer.alloc(expectedBytes + 1);
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesRead } = await handle.read(
      bytes,
      offset,
      bytes.length - offset,
      offset,
    );
    if (bytesRead === 0) {
      break;
    }
    offset += bytesRead;
  }
  return bytes.subarray(0, offset);
}

function assertFileSize(size: bigint, safePath: string, maxFileBytes: number): void {
  if (size > BigInt(maxFileBytes)) {
    throw new InputFailure(
      "filesystem",
      "file.size_limit_exceeded",
      `Project file ${JSON.stringify(safePath)} exceeds the configured limit of ${maxFileBytes} bytes.`,
      safePath,
    );
  }
}

function assertRegularFile(stats: ProjectFileStat, safePath: string): void {
  if (stats.isSymbolicLink()) {
    throw new InputFailure(
      "filesystem",
      "path.symlink_forbidden",
      `Project path ${JSON.stringify(safePath)} is a symlink.`,
      safePath,
    );
  }
  if (!stats.isFile()) {
    throw new InputFailure(
      "filesystem",
      "path.not_file",
      `Project path ${JSON.stringify(safePath)} has the wrong filesystem type.`,
      safePath,
    );
  }
}

function assertStableFile(
  before: ProjectFileStat,
  after: ProjectFileStat,
  pathAfter: ProjectFileStat,
  safePath: string,
): void {
  assertRegularFile(pathAfter, safePath);
  if (
    !sameSnapshot(before, after) ||
    !sameIdentity(after, pathAfter) ||
    after.size !== pathAfter.size ||
    after.mtimeNs !== pathAfter.mtimeNs ||
    after.ctimeNs !== pathAfter.ctimeNs
  ) {
    throw new InputFailure(
      "filesystem",
      "file.changed_during_read",
      `Project file ${JSON.stringify(safePath)} changed while it was being read.`,
      safePath,
    );
  }
}

function sameSnapshot(left: ProjectFileIdentity, right: ProjectFileIdentity): boolean {
  return sameIdentity(left, right) &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs;
}

// A changed identity is conclusive. Unavailable or coarse metadata requires a byte comparison.
export async function confirmFileIdentity(absolutePath: string, original: ProjectFileIdentity): Promise<boolean> {
  let current;
  try {
    current = await lstat(absolutePath, { bigint: true });
  } catch {
    return false;
  }
  if (!current.isFile() || !sameSnapshot(original, current)) {
    throw new InputFailure("filesystem", "file.changed_during_read", "Release file changed during verification.");
  }
  const second = 1_000_000_000n;
  return original.ino !== 0n && original.ctimeNs !== 0n && original.mtimeNs !== 0n &&
    (original.ctimeNs % second !== 0n || original.mtimeNs % second !== 0n);
}

function sameIdentity(left: ProjectFileIdentity, right: ProjectFileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

export async function assertParentPathHasNoSymlink(
  root: string,
  relativePath: string,
  operations: ProjectFileOperations = nodeProjectFileOperations,
): Promise<void> {
  const segments = relativePath.split("/");
  for (let index = 0; index < segments.length - 1; index += 1) {
    const current = segments.slice(0, index + 1).join("/");
    let stats;
    try {
      stats = await operations.lstat(fromProjectPath(root, current));
    } catch (error) {
      throw filesystemFailure(
        error,
        "path.unreadable",
        `Cannot inspect project path ${JSON.stringify(current)}.`,
        current,
      );
    }
    if (stats.isSymbolicLink()) {
      throw new InputFailure(
        "filesystem",
        "path.symlink_forbidden",
        `Project path ${JSON.stringify(current)} is a symlink.`,
        current,
      );
    }
    if (!stats.isDirectory()) {
      throw new InputFailure(
        "filesystem",
        "path.not_directory",
        `Project path ${JSON.stringify(current)} must be a directory.`,
        current,
      );
    }
  }
}

export async function discoverProjectSnapshot(
  root: string,
  sourceRoot: string,
  maxFiles: number,
  maxTotalBytes: number,
  maxDepth: number,
  explicitEvidence: readonly string[] = [],
  parallelStats = false,
  tracking?: FileReadTracker,
): Promise<ProjectSnapshot> {
  const safeSourceRoot = assertRelativePosixPath(sourceRoot, "sourceRoot");
  await assertPathHasNoSymlink(root, safeSourceRoot, true);
  const files: string[] = [];
  const identities = new Map<string, ProjectFileIdentity>();
  let totalBytes = 0n;

  async function visit(relativeDirectory: string, depth: number): Promise<void> {
    if (depth > maxDepth) {
      throw new InputFailure(
        "filesystem",
        "discovery.depth_limit_exceeded",
        `Source discovery exceeded the configured directory depth limit of ${maxDepth}.`,
        relativeDirectory,
      );
    }
    let entries;
    try {
      const directory = fromProjectPath(root, relativeDirectory);
      if (tracking) tracking.record(directory, fileIdentity(await lstat(directory, { bigint: true })));
      entries = await readdir(directory, {
        withFileTypes: true,
      });
    } catch (error) {
      throw filesystemFailure(
        error,
        "directory.unreadable",
        `Cannot read source directory ${JSON.stringify(relativeDirectory)}.`,
        relativeDirectory,
      );
    }

    entries.sort((left, right) => compareText(left.name, right.name));
    tracking?.directory?.(relativeDirectory, entries);
    // Speculate only within a bounded batch. Consume errors and count bytes
    // in the original traversal order, including at directory boundaries.
    let batch = new Map<string, PromiseSettledResult<ProjectFileStat>>();
    for (const [index, entry] of entries.entries()) {
      if (parallelStats && index % 32 === 0) {
        const names = entries.slice(index, index + 32).filter(e => e.isFile() && !e.isSymbolicLink()).map(e => e.name);
        const results = await Promise.allSettled(names.map(name =>
          lstat(fromProjectPath(root, joinProjectPath(relativeDirectory, name)), { bigint: true })));
        batch = new Map(names.map((name, i) => [name, results[i]!]));
      }
      const relativeEntry = joinProjectPath(relativeDirectory, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        await visit(relativeEntry, depth + 1);
      } else if (entry.isFile()) {
        files.push(relativeEntry);
        if (files.length > maxFiles) {
          throw new InputFailure(
            "filesystem",
            "discovery.file_limit_exceeded",
            `Source discovery exceeded the configured limit of ${maxFiles} files.`,
            safeSourceRoot,
          );
        }
        let stats;
        try {
          const prefetched = batch.get(entry.name);
          if (prefetched?.status === "rejected") throw prefetched.reason;
          stats = prefetched?.value ?? await lstat(fromProjectPath(root, relativeEntry), { bigint: true });
        } catch (error) {
          throw filesystemFailure(
            error,
            "file.unreadable",
            `Cannot inspect project file ${JSON.stringify(relativeEntry)}.`,
            relativeEntry,
          );
        }
        identities.set(relativeEntry, fileIdentity(stats));
        totalBytes += stats.size;
        if (totalBytes > BigInt(maxTotalBytes)) {
          throw new InputFailure(
            "filesystem",
            "discovery.total_bytes_limit_exceeded",
            `Source discovery exceeded the configured total byte limit of ${maxTotalBytes}.`,
            safeSourceRoot,
          );
        }
      }
    }
  }

  await visit(safeSourceRoot, 0);
  const evidenceFiles: string[] = [];
  for (const entry of [...new Set(explicitEvidence)].sort(compareText)) {
    const safePath = assertRelativePosixPath(entry, "FormIndex evidence path");
    if (identities.has(safePath)) continue;
    if (safePath.split("/").length - 1 > maxDepth) {
      throw new InputFailure("filesystem", "discovery.depth_limit_exceeded", "Explicit evidence exceeds the configured directory depth limit.", safePath);
    }
    await assertPathHasNoSymlink(root, safePath, false);
    const stats = await lstat(fromProjectPath(root, safePath), { bigint: true });
    if (!stats.isFile()) {
      throw new InputFailure("filesystem", "file.not_regular", "Explicit evidence must be a regular file.", safePath);
    }
    if (identities.size >= maxFiles) {
      throw new InputFailure("filesystem", "discovery.file_limit_exceeded", "Source and evidence files exceed the configured file count limit.", safePath);
    }
    totalBytes += stats.size;
    if (totalBytes > BigInt(maxTotalBytes)) {
      throw new InputFailure("filesystem", "discovery.total_bytes_limit_exceeded", "Source and evidence files exceed the configured total byte limit.", safePath);
    }
    identities.set(safePath, fileIdentity(stats));
    evidenceFiles.push(safePath);
  }
  if (tracking) {
    for (const [file, identity] of identities) tracking.record(fromProjectPath(root, file), identity);
  }
  return {
    files,
    evidenceFiles,
    readFile(relativePath, maxFileBytes) {
      const safePath = assertRelativePosixPath(relativePath, "File path");
      const identity = identities.get(safePath);
      if (identity === undefined) {
        throw new InputFailure(
          "filesystem",
          "file.not_in_snapshot",
          `Project file ${JSON.stringify(safePath)} was not present during source discovery.`,
          safePath,
        );
      }
      return readOpenedProjectFile(root, safePath, maxFileBytes, nodeProjectFileOperations, identity, undefined, tracking);
    },
  };
}

function fileIdentity(stats: ProjectFileStat): ProjectFileIdentity {
  return {
    ctimeNs: stats.ctimeNs,
    dev: stats.dev,
    ino: stats.ino,
    mtimeNs: stats.mtimeNs,
    size: stats.size,
  };
}

async function assertPathHasNoSymlink(
  root: string,
  relativePath: string,
  requireDirectory: boolean,
): Promise<void> {
  const segments = relativePath.split("/");
  for (let index = 0; index < segments.length; index += 1) {
    const current = segments.slice(0, index + 1).join("/");
    let stats;
    try {
      stats = await lstat(fromProjectPath(root, current));
    } catch (error) {
      throw filesystemFailure(
        error,
        "path.unreadable",
        `Cannot inspect project path ${JSON.stringify(current)}.`,
        current,
      );
    }
    if (stats.isSymbolicLink()) {
      throw new InputFailure(
        "filesystem",
        "path.symlink_forbidden",
        `Project path ${JSON.stringify(current)} is a symlink.`,
        current,
      );
    }
    if (index < segments.length - 1 && !stats.isDirectory()) {
      throw new InputFailure(
        "filesystem",
        "path.not_directory",
        `Project path ${JSON.stringify(current)} must be a directory.`,
        current,
      );
    }
    if (index === segments.length - 1) {
      const valid = requireDirectory ? stats.isDirectory() : stats.isFile();
      if (!valid) {
        throw new InputFailure(
          "filesystem",
          requireDirectory ? "path.not_directory" : "path.not_file",
          `Project path ${JSON.stringify(current)} has the wrong filesystem type.`,
          current,
        );
      }
    }
  }
}

function filesystemFailure(
  error: unknown,
  fallbackCode: string,
  message: string,
  file?: string,
): InputFailure {
  const code = isNodeError(error) && error.code === "ENOENT" ? "path.missing" : fallbackCode;
  return new InputFailure("filesystem", code, message, file);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
