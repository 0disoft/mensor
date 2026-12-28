import assert from "node:assert/strict";
import { extractRouteFacts } from "@0disoft/mensor-compiler/migration-v1";
import test from "node:test";

import {
  contentDigest,
  verifyRouteIndex,
} from "../dist/src/route-index.js";

test("reads, hashes, and splits each RouteIndex source only once", async () => {
  const source = Array.from({ length: 1000 }, (_, i) =>
    'app.' + (i % 2 ? "post" : "get") + '("/route-' + i + '", () => {});').join("\n");
  const digest = contentDigest(source);
  let sourceReads = 0;
  const scope = { file: "src/routes.ts", receiver: "app", kind: "hono" };
  const routeIndex = {
    schemaVersion: 2, files: [{ ...scope, contentDigest: digest }],
    producer: { name: "test", version: "1.0.0" },
    routes: extractRouteFacts(scope.file, source, digest, scope),
  };
  const verified = await verifyRouteIndex({
    routeIndex, scopes: [scope],
    discovered: new Set(["src/routes.ts"]),
    sourceFacts: {
      async source(file) {
        sourceReads += 1;
        assert.equal(file, "src/routes.ts");
        return source;
      },
      async get() {
        throw new Error("Module parsing is not required for RouteIndex verification.");
      },
    },
  });

  assert.equal(sourceReads, 1);
  assert.equal(verified.routeKeys.size, 1_000);
  assert.equal(verified.postPaths.length, 500);
  assert.equal(verified.value, routeIndex);
});
