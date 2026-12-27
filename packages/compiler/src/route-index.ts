import { createHash } from "node:crypto";

import { serializeRouteIndexV2 } from "@0disoft/mensor-contract";
import type {
  ContentDigest,
  RouteIndexV2 as RouteIndex,
  RouteScope,
  SourcePosition,
  SourceRange,
} from "@0disoft/mensor-contract";

import { extractRouteFacts, HonoRouteIndexError } from "./route-facts.js";
import { compareText, InputFailure } from "./paths.js";
import type { SourceFactIndex } from "./source-fact-index.js";

export interface VerifiedRouteIndex {
  readonly postPaths: readonly string[];
  readonly routeKeys: ReadonlySet<string>;
  readonly value: RouteIndex;
}

export async function verifyRouteIndex(options: {
  readonly routeIndex: RouteIndex;
  readonly scopes: readonly RouteScope[];
  readonly discovered: ReadonlySet<string>;
  readonly sourceFacts: SourceFactIndex;
}): Promise<VerifiedRouteIndex> {
  const sources = new Map<string, { text: string; digest: ContentDigest; lines: string[] }>();
  const files = [];
  const routes = [];
  for (const scope of options.scopes) {
    if (!options.discovered.has(scope.file)) {
      throw new InputFailure("configuration", "route_index.source_not_discovered", "Route source not discovered.", scope.file);
    }
    let source = sources.get(scope.file);
    if (!source) {
      const text = await options.sourceFacts.source(scope.file);
      source = { text, digest: contentDigest(text), lines: text.split(/\r\n|\n|\r/u) };
      sources.set(scope.file, source);
    }
    const { text, digest } = source;
    const entry = options.routeIndex.files.find(f => f.file === scope.file && f.kind === scope.kind && f.receiver === scope.receiver);
    if (!entry) throw new InputFailure("configuration", "route_index.coverage", "Missing route source or receiver.", scope.file);
    if (entry.contentDigest !== digest) {
      throw new InputFailure("configuration", "route_index.digest_mismatch", "RouteIndex source digest does not match " + JSON.stringify(scope.file) + ".", scope.file);
    }
    files.push({ ...scope, contentDigest: digest });
    try {
      routes.push(...extractRouteFacts(scope.file, text, digest, scope));
    } catch (error) {
      if (error instanceof HonoRouteIndexError) throw new InputFailure("configuration", error.code, error.message, scope.file);
      throw error;
    }
  }
  for (const route of options.routeIndex.routes) {
    const source = sources.get(route.source.file);
    if (!source) throw new InputFailure("configuration", "route_index.coverage", "Undeclared route source.");
    assertRangeWithinLines(route.source.range, source.lines, route.source.file);
  }
  if (serializeRouteIndexV2({ ...options.routeIndex, files, routes }) !== serializeRouteIndexV2(options.routeIndex)) {
    throw new InputFailure("configuration", "route_index.coverage", "RouteIndex does not match the declared sources and calls.");
  }
  return {
    postPaths: [...new Set(
      options.routeIndex.routes
        .filter((route) => route.method === "POST")
        .map((route) => route.path),
    )].sort(compareText),
    routeKeys: new Set(
      options.routeIndex.routes.map((route) => `${route.method}\u0000${route.path}`),
    ),
    value: options.routeIndex,
  };
}

export function contentDigest(source: string | Uint8Array): ContentDigest {
  return `sha256:${createHash("sha256").update(source).digest("hex")}`;
}

function assertRangeWithinLines(
  range: SourceRange,
  lines: readonly string[],
  file: string,
): void {
  assertPositionWithinSource(range.start, lines, file);
  assertPositionWithinSource(range.end, lines, file);
}

function assertPositionWithinSource(
  position: SourcePosition,
  lines: readonly string[],
  file: string,
): void {
  const line = lines[position.line];
  if (line === undefined || position.character > line.length) {
    throw new InputFailure(
      "configuration",
      "route_index.range_invalid",
      `RouteIndex source range falls outside ${JSON.stringify(file)}.`,
      file,
    );
  }
}
