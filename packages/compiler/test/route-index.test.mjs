import assert from "node:assert/strict";
import { extractRouteFacts } from "@0disoft/mensor-compiler/migration-v1";
import test from "node:test";

import {
  contentDigest,
  verifyRouteIndex,
} from "../dist/src/route-index.js";

test("route parsing preserves the depth boundary, syntax errors and uppercase TSX support", () => {
  const file = "src/views.TSX";
  const scope = { file, receiver: "app", kind: "hono" };
  const extract = source => extractRouteFacts(file, source, contentDigest(source), scope);
  const blocks = depth => "{".repeat(depth) + "}".repeat(depth);
  assert.deepEqual(extract(blocks(1024)), []);
  assert.throws(() => extract(blocks(1025)), { code: "route_indexer.source_too_deep", file });
  assert.throws(() => extract("app.post("), { code: "route_indexer.source_syntax_invalid", file });
  assert.equal(extract("app.get('/view', () => <main />);")[0].path, "/view");
});

test("type-only wrappers cannot hide a second imported call", () => {
  const scope = { file: "src/routes.ts", receiver: "app", kind: "hono" };
  for (const callee of ["other!", "(other as typeof other)", "(<typeof other>other)", "(other satisfies typeof other)"]) {
    const source = 'import { save, other } from "./actions"; app.post("/save", c => { ' +
      callee + '(c); return save(c); });';
    const [route] = extractRouteFacts(scope.file, source, contentDigest(source), scope);
    assert.equal(route.target, null, callee);
    assert.equal(route.reason, "no-single-direct-import");
  }
});

test("shared route imports retain file-wide shadowing and callback-local ambiguity", () => {
  const scope = { file: "src/routes.ts", receiver: "app", kind: "hono" };
  const source = [
    'import { save as persist, remove } from "./handlers";',
    'app.post("/first", c => persist(c));',
    'app.post("/shadowed", c => remove(c));',
    'app.post("/both", c => { remove(c); return persist(c); });',
    'app.post("/last", c => persist(c));',
    'function unrelated({ remove }) { return remove; }',
  ].join("\n");
  const routes = extractRouteFacts(scope.file, source, contentDigest(source), scope);
  const targets = new Map(routes.map(route => [route.path, route.target]));
  assert.equal(targets.get("/shadowed"), null);
  assert.equal(targets.get("/both"), null);
  for (const [path, line] of [["/first", 1], ["/last", 4]]) {
    const target = targets.get(path);
    assert.equal(target.name, "save");
    assert.equal(target.specifier, "./handlers");
    assert.equal(target.range.start.line, line);
  }
  const clean = source.slice(0, source.lastIndexOf("\n"));
  const fresh = extractRouteFacts(scope.file, clean, contentDigest(clean), scope);
  assert.equal(fresh.find(route => route.path === "/shadowed").target.name, "remove");
});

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
