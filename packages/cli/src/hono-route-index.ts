import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import * as path from "node:path";

import { serializeRouteIndexV2, type LinkedRoute, type RouteIndexV2 } from "@0disoft/mensor-contract";
import { extractRouteFacts, HonoRouteIndexError } from "@0disoft/mensor-compiler/migration-v1";
export { HonoRouteIndexError };

const maxSourceBytes = 1_048_576;
const identifierPattern = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

export interface ProduceHonoRouteIndexOptions {
  readonly root: string;
  readonly kind?: "node" | "hono";
  readonly sources: readonly string[];
  readonly receivers: readonly string[];
  readonly producerVersion: string;
}

export interface ProducedHonoRouteIndex {
  readonly value: RouteIndexV2;
  readonly text: string;
}

export async function produceHonoRouteIndex(
  options: ProduceHonoRouteIndexOptions,
): Promise<ProducedHonoRouteIndex> {
  if (options.sources.length === 0) {
    throw new HonoRouteIndexError(
      "route_indexer.source_required",
      "At least one root-relative route source file is required.",
    );
  }
  if (options.receivers.length === 0) {
    throw new HonoRouteIndexError(
      "route_indexer.receiver_required",
      "At least one router receiver identifier is required.",
    );
  }
  const receivers = new Set<string>();
  for (const receiver of options.receivers) {
    if (!identifierPattern.test(receiver)) {
      throw new HonoRouteIndexError(
        "route_indexer.receiver_invalid",
        `Router receiver ${JSON.stringify(receiver)} must be a JavaScript identifier.`,
      );
    }
    receivers.add(receiver);
  }

  const root = await realpath(options.root).catch(() => {
    throw new HonoRouteIndexError(
      "route_indexer.root_invalid",
      "The selected project root could not be resolved.",
    );
  });
  const routes: LinkedRoute[] = [];
  const files = [];
  const sourcePaths = [...new Set(options.sources.map(normalizeSourcePath))].sort(compareText);
  for (const sourcePath of sourcePaths) {
    const source = await readSource(root, sourcePath);
    for (const receiver of receivers) {
      const scope = { file: sourcePath, receiver, kind: options.kind ?? "hono" };
      files.push({ ...scope, contentDigest: source.digest });
      routes.push(...extractRouteFacts(sourcePath, source.text, source.digest, scope));
    }
  }
  const value: RouteIndexV2 = {
    schemaVersion: 2,
    files,
    producer: {
      name: options.kind === "node" ? "mensor-node-route-indexer" : "mensor-hono-route-indexer",
      version: options.producerVersion,
    },
    routes,
  };
  let text: string;
  try {
    text = serializeRouteIndexV2(value);
  } catch (error) {
    throw new HonoRouteIndexError(
      "route_indexer.output_invalid",
      error instanceof Error ? error.message : "The produced RouteIndex is invalid.",
    );
  }
  return { value, text };
}

async function readSource(
  root: string,
  relativePath: string,
): Promise<{ readonly text: string; readonly digest: `sha256:${string}` }> {
  const absolutePath = path.resolve(root, ...relativePath.split("/"));
  if (!isWithin(root, absolutePath)) {
    throw new HonoRouteIndexError(
      "route_indexer.source_outside_root",
      "Route source must stay inside the selected project root.",
      relativePath,
    );
  }
  await assertSafeSourcePath(root, absolutePath, relativePath);
  let handle: FileHandle | undefined;
  try {
    handle = await open(absolutePath, "r");
    const before = await handle.stat();
    if (!before.isFile() || before.size > maxSourceBytes) {
      throw new HonoRouteIndexError(
        "route_indexer.source_size_invalid",
        `Route source must be a regular file no larger than ${maxSourceBytes} bytes.`,
        relativePath,
      );
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (bytes.length > maxSourceBytes || !sameIdentity(before, after)) {
      throw new HonoRouteIndexError(
        "route_indexer.source_changed",
        "Route source changed while it was being indexed.",
        relativePath,
      );
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new HonoRouteIndexError(
        "route_indexer.source_encoding_invalid",
        "Route source must contain valid UTF-8.",
        relativePath,
      );
    }
    return {
      text,
      digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    };
  } catch (error) {
    if (error instanceof HonoRouteIndexError) {
      throw error;
    }
    throw new HonoRouteIndexError(
      "route_indexer.source_read_failed",
      "Route source could not be read safely.",
      relativePath,
    );
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function assertSafeSourcePath(
  root: string,
  target: string,
  relativePath: string,
): Promise<void> {
  const relative = path.relative(root, target);
  let current = root;
  const segments = relative.split(path.sep).filter(Boolean);
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === undefined) {
      continue;
    }
    current = path.join(current, segment);
    let entry;
    try {
      entry = await lstat(current);
    } catch {
      throw new HonoRouteIndexError(
        "route_indexer.source_read_failed",
        "Route source path could not be inspected.",
        relativePath,
      );
    }
    if (entry.isSymbolicLink()) {
      throw new HonoRouteIndexError(
        "route_indexer.source_symlink_unsupported",
        "Route source paths must not contain symbolic links.",
        relativePath,
      );
    }
    const final = index === segments.length - 1;
    if ((final && !entry.isFile()) || (!final && !entry.isDirectory())) {
      throw new HonoRouteIndexError(
        "route_indexer.source_type_invalid",
        "Route source path must contain directories followed by one regular file.",
        relativePath,
      );
    }
  }
}

function normalizeSourcePath(value: string): string {
  if (
    value.length === 0 ||
    path.isAbsolute(value) ||
    path.win32.isAbsolute(value)
  ) {
    throw new HonoRouteIndexError(
      "route_indexer.source_not_relative",
      "Route source paths must be relative to the selected project root.",
      value,
    );
  }
  const normalized = value.replaceAll("\\", "/");
  const segments = normalized.split("/");
  if (
    segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
    !/\.(?:[cm]?[jt]s|[jt]sx)$/u.test(normalized)
  ) {
    throw new HonoRouteIndexError(
      "route_indexer.source_not_canonical",
      "Route source must be one canonical root-relative JavaScript or TypeScript path.",
      value,
    );
  }
  return normalized;
}

function sameIdentity(before: Stats, after: Stats): boolean {
  return before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs;
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
