import assert from "node:assert/strict";
import { access, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { extractRouteFacts, checkProject, compileProject } from "@0disoft/mensor-compiler/migration-v1";
import {
  parseCheckOutputV3,
  serializeFormIndex,
  parseRouteIndexV2 as parseRouteIndex,
  serializeRouteIndexV2 as serializeRouteIndex,
} from "@0disoft/mensor-contract";
import { contentDigest } from "../dist/src/route-index.js";
import { extractStaticHtmlFormDocument } from "../dist/src/html-forms.js";

const fixtureRoot = fileURLToPath(new URL("../../../fixtures/", import.meta.url));

test("returns the canonical passing report for the valid fixture", async () => {
  const result = await checkFixture("valid/tiny-tasks");
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport("valid/tiny-tasks"));
  }
});

test("compiles a clean project into one canonical runtime manifest", async () => {
  const root = path.join(fixtureRoot, "valid/tiny-tasks");
  const result = await compileProject({ root, producerVersion: "0.3.0-test" });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.report.status, "passed");
    assert.deepEqual(result.manifest.pages.map((page) => [page.method, page.path]), [
      ["GET", "/tasks"],
    ]);
    assert.deepEqual(result.manifest.actions.map((action) => [action.method, action.path]), [
      ["POST", "/tasks"],
    ]);
    assert.equal(result.manifest.actions[0]?.handlerId, JSON.stringify(["tasks","tasks.create"]));
    assert.match(result.manifest.pages[0]?.html ?? "", /<form id="create-task"/u);
    assert.equal(JSON.stringify(result.manifest).includes("server/create-task.ts"), false);
    assert.ok(result.inputFiles.includes("mensor.project.jsonc"));
    assert.ok(result.inputFiles.includes("src/features/tasks/feature.mensor.jsonc"));
    assert.ok(result.inputFiles.includes("src/features/tasks/server/create-task.ts"));
    assert.ok(result.inputFiles.includes("src/features/tasks/views/index.html"));
    assert.deepEqual(result.inputFiles, [...new Set(result.inputFiles)].sort());
    assert.ok(result.inputFiles.every((file) => !path.isAbsolute(file) && !file.includes("\\")));
  }
});

test("refuses to emit a manifest when diagnostics remain", async () => {
  const root = path.join(fixtureRoot, "invalid/form-field-missing");
  const result = await compileProject({ root, producerVersion: "0.3.0-test" });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.kind, "diagnostics");
    if (result.kind === "diagnostics") {
      assert.deepEqual(result.report.diagnostics.map((item) => item.code), [
        "form.field_missing",
      ]);
    }
  }
});

test("returns the canonical passing report for the layered valid fixture", async () => {
  const result = await checkFixture("valid/layered-tasks");
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport("valid/layered-tasks"));
  }
});

test("returns explicit revision-3 inspection matching default output", async () => {
  const implicit = await checkFixture("valid/tiny-tasks");
  const explicit = await checkFixture("valid/tiny-tasks", { reportVersion: 3 });

  assert.equal(implicit.ok, true);
  assert.equal(explicit.ok, true);
  if (implicit.ok && explicit.ok) {
    assert.equal(implicit.report.schemaVersion, 3);
    assert.equal(explicit.report.schemaVersion, 3);
    assert.deepEqual(explicit.report.inspection, {
      filePlacement: { state: "checked", basis: "file-roles" },
      forms: { state: "checked", basis: "static-html-form-index" },
      handlers: { state: "checked", basis: "static-module-facts" },
      moduleBoundaries: { state: "not-configured", basis: "module-graph" },
      ownership: { state: "not-configured", basis: "ownership-rules" },
      routes: { state: "not-configured", basis: "route-index" },
      runtimeSemantics: { state: "out-of-scope", basis: "none" },
    });
    assert.equal(parseCheckOutputV3(JSON.stringify(explicit.report)).ok, true);
    assert.deepEqual(explicit.report.diagnostics, implicit.report.diagnostics);
    assert.deepEqual(explicit.report.summary, implicit.report.summary);
  }
});

test("derives checked states from configured rules and validated route evidence", async () => {
  const layered = await checkFixture("valid/layered-tasks", { reportVersion: 3 });
  const routed = await checkFixture("valid/hono-static-tasks", { reportVersion: 3 });

  assert.equal(layered.ok, true);
  assert.equal(routed.ok, true);
  if (layered.ok && routed.ok) {
    assert.equal(layered.report.inspection.moduleBoundaries.state, "checked");
    assert.equal(layered.report.inspection.ownership.state, "checked");
    assert.equal(layered.report.inspection.routes.state, "not-configured");
    assert.equal(routed.report.inspection.moduleBoundaries.state, "checked");
    assert.equal(routed.report.inspection.ownership.state, "not-configured");
    assert.equal(routed.report.inspection.routes.state, "checked");
  }
});

test("keeps checked inspection independent from a failed diagnostic verdict", async () => {
  const result = await checkFixture("invalid/form-field-missing", {
    reportVersion: 3,
  });

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.report.status, "failed");
    assert.equal(result.report.inspection.forms.state, "checked");
    assert.deepEqual(result.report.diagnostics.map((item) => item.code), [
      "form.field_missing",
    ]);
  }
});

test("rejects an unsupported library report revision", async () => {
  const result = await checkProject({
    root: path.join(fixtureRoot, "valid/tiny-tasks"),
    producerVersion: "0.0.0-fixture",
    reportVersion: 4,
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.failure.kind, "configuration");
    assert.equal(result.failure.code, "report.version_unsupported");
  }
});

test("fails closed when a source-bound RouteIndex is stale", async () => {
  const root = await copyFixture("valid/hono-static-tasks");
  try {
    const routeFile = path.join(root, "src/features/tasks/routes/tasks.mjs");
    const source = await readFile(routeFile, "utf8");
    await writeFile(
      routeFile,
      source.replace('app.post("/tasks"', 'app.post("/work-items"'),
      "utf8",
    );

    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, "configuration");
      assert.equal(result.failure.code, "route_index.digest_mismatch");
      assert.equal(
        result.failure.file,
        "src/features/tasks/routes/tasks.mjs",
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("uses one source-bound external FormIndex for a non-HTML template", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    const projectFile = path.join(root, "mensor.project.jsonc");
    const featureFile = path.join(root, "src/features/tasks/feature.mensor.jsonc");
    const htmlFile = path.join(root, "src/features/tasks/views/index.html");
    const templateFile = path.join(root, "src/features/tasks/views/index.ts");
    const source = (await readFile(htmlFile, "utf8")).replace('<form ', '<form action="/tasks" ');
    await writeFile(templateFile, source, "utf8");

    const project = JSON.parse(await readFile(projectFile, "utf8"));
    project.formIndex = "mensor.form-index.json";
    await writeFile(projectFile, `${JSON.stringify(project, null, 2)}\n`, "utf8");

    const feature = JSON.parse(await readFile(featureFile, "utf8"));
    feature.actions[0].form.template = "views/index.ts";
    delete feature.actions[0].form.documentPath;
    await writeFile(featureFile, `${JSON.stringify(feature, null, 2)}\n`, "utf8");

    const document = extractStaticHtmlFormDocument(
      "src/features/tasks/views/index.ts",
      source,
    );
    const formIndex = serializeFormIndex({
      schemaVersion: 1,
      producer: { name: "fixture/typescript-template", version: "1.0.0" },
      documents: [{ ...document, sourceKind: "fixture/typescript-template" }],
    });
    await writeFile(path.join(root, "mensor.form-index.json"), formIndex, "utf8");

    const result = await checkProject({
      root,
      producerVersion: "0.0.0-fixture",
      reportVersion: 3,
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.report.status, "passed");
      assert.deepEqual(result.report.inspection.forms, {
        state: "checked",
        basis: "form-index",
      });
    }

    await writeFile(templateFile, `${source}\n`, "utf8");
    const stale = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(stale.ok, false);
    if (!stale.ok) {
      assert.equal(stale.failure.code, "form_index.digest_mismatch");
      assert.equal(stale.failure.file, "src/features/tasks/views/index.ts");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports a missing contract route after RouteIndex regeneration", async () => {
  const root = await copyFixture("valid/hono-static-tasks");
  try {
    const routeFile = path.join(root, "src/features/tasks/routes/tasks.mjs");
    const routeIndexFile = path.join(root, "mensor.route-index.json");
    const source = (await readFile(routeFile, "utf8"))
      .replace('app.post("/tasks"', 'app.post("/work-items"');
    await writeFile(routeFile, source, "utf8");

    const parsed = parseRouteIndex(await readFile(routeIndexFile, "utf8"));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) {
      return;
    }
    const digest = contentDigest(source);
    const refreshed = {
      ...parsed.value,
      files: parsed.value.files.map(f => ({ ...f, contentDigest: digest })),
      routes: extractRouteFacts(parsed.value.files[0].file, source, digest, parsed.value.files[0]),
    };
    await writeFile(routeIndexFile, serializeRouteIndex(refreshed), "utf8");

    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.report.diagnostics.map((item) => item.code), [
        "route.missing",
      ]);
      assert.deepEqual(result.report.diagnostics[0]?.facts, {
        actionId: "tasks.create",
        expectedMethod: "POST",
        expectedPath: "/tasks",
        routeIndex: "mensor.route-index.json",
        sameMethodPaths: ["/work-items"],
      });
      assert.equal(
        parseCheckOutputV3(`${JSON.stringify(result.report)}\n`).ok,
        true,
      );
      const malformed = structuredClone(result.report);
      delete malformed.diagnostics[0].facts.sameMethodPaths;
      assert.equal(
        parseCheckOutputV3(`${JSON.stringify(malformed)}\n`).ok,
        false,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects a RouteIndex range outside its bound source", async () => {
  const root = await copyFixture("valid/hono-static-tasks");
  try {
    const routeIndexFile = path.join(root, "mensor.route-index.json");
    const parsed = parseRouteIndex(await readFile(routeIndexFile, "utf8"));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) {
      return;
    }
    const invalid = {
      ...parsed.value,
      routes: parsed.value.routes.map((route, index) => index === 0
        ? {
            ...route,
            source: {
              ...route.source,
              range: {
                start: { line: 999, character: 0 },
                end: { line: 999, character: 1 },
              },
            },
          }
        : route),
    };
    await writeFile(routeIndexFile, serializeRouteIndex(invalid), "utf8");

    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.code, "route_index.range_invalid");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects invalid UTF-8 before trusting a RouteIndex digest", async () => {
  const root = await copyFixture("valid/hono-static-tasks");
  try {
    const routeFile = path.join(root, "src/features/tasks/routes/tasks.mjs");
    await writeFile(routeFile, Uint8Array.from([0x65, 0x78, 0x70, 0x6f, 0x72, 0x74, 0x20, 0xc3, 0x28]));

    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, "filesystem");
      assert.equal(result.failure.code, "file.encoding_invalid");
      assert.equal(result.failure.file, "src/features/tasks/routes/tasks.mjs");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports a stable handler placement diagnostic without executing source", async () => {
  const fixture = "invalid/file-role-mismatch";
  const sentinel = path.join(
    fixtureRoot,
    fixture,
    "src/features/tasks/routes/compiler-executed.txt",
  );
  await assertMissing(sentinel);

  const result = await checkFixture(fixture);
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
  await assertMissing(sentinel);
});

test("reports the canonical missing form field diagnostic", async () => {
  const fixture = "invalid/form-field-missing";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("does not count a required control inside a disabled fieldset", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    const file = path.join(root, "src/features/tasks/views/index.html");
    const html = await readFile(file, "utf8");
    await writeFile(
      file,
      html.replace(
        '<input name="title" type="text" required="required" />',
        '<fieldset disabled><input name="title" type="text" required="required" /></fieldset>',
      ),
      "utf8",
    );
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.report.diagnostics.map((item) => item.code), [
        "form.field_missing",
      ]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects repeated successful controls for a scalar text binding", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    const file = path.join(root, "src/features/tasks/views/index.html");
    const html = await readFile(file, "utf8");
    await writeFile(
      file,
      html.replace(
        '<input name="title" type="text" required="required" />',
        '<input name="title" type="text" required="required" />\n        <input name="title" type="text" />',
      ),
      "utf8",
    );
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.report.diagnostics.map((item) => item.code), [
        "form.control_codec_mismatch",
      ]);
      assert.equal(result.report.diagnostics[0]?.facts.controlCount, 2);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("accepts a radio group as one scalar text field", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    const file = path.join(root, "src/features/tasks/views/index.html");
    const html = await readFile(file, "utf8");
    await writeFile(
      file,
      html.replace(
        '<input name="title" type="text" required="required" />',
        '<input name="title" type="radio" value="low" required="required" />\n        <input name="title" type="radio" value="high" />',
      ),
      "utf8",
    );
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.report.status, "passed");
      assert.deepEqual(result.report.diagnostics, []);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("accepts a checkbox with an explicit boolean decoder", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    await replaceFixtureFieldContract(root, {
      schema: { kind: "boolean" },
      decoder: { kind: "checkbox", trueValues: ["on"], missing: false },
      control: '<input name="title" type="checkbox" value="on" />',
    });
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.report.diagnostics, []);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("accepts repeated values with an explicit repeat decoder", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    await replaceFixtureFieldContract(root, {
      schema: { kind: "array", items: { kind: "enum", values: ["a", "b"] } },
      decoder: { kind: "repeat", items: { kind: "enum", values: ["a", "b"] } },
      control: '<select name="title" multiple><option value="a">A</option><option value="b">B</option></select>',
    });
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.report.diagnostics, []);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects a scalar control for a checkbox decoder", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    await replaceFixtureFieldContract(root, {
      schema: { kind: "boolean" },
      decoder: { kind: "checkbox", trueValues: ["on"], missing: false },
      control: '<input name="title" type="text" />',
    });
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.report.diagnostics.map((item) => item.code), [
        "form.control_codec_mismatch",
      ]);
      assert.equal(result.report.diagnostics[0]?.facts.decoderKind, "checkbox");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ignores duplicate form ids and fields inside inert template content", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    const file = path.join(root, "src/features/tasks/views/index.html");
    const html = await readFile(file, "utf8");
    await writeFile(
      file,
      `${html}<template><form id="create-task"><input name="prototype-only"></form></template>\n`,
      "utf8",
    );
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.report.status, "passed");
      assert.deepEqual(result.report.diagnostics, []);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports the canonical unexpected form field diagnostic", async () => {
  const fixture = "invalid/form-field-unexpected";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("reports the canonical form method mismatch diagnostic", async () => {
  const fixture = "invalid/form-method-mismatch";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("reports the canonical form action mismatch diagnostic", async () => {
  const fixture = "invalid/form-action-mismatch";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("requires documentPath when a form submits to the current document", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    const file = path.join(
      root,
      "src/features/tasks/feature.mensor.jsonc",
    );
    const contract = await readFile(file, "utf8");
    await writeFile(
      file,
      contract.replace(
        '        "id": "create-task",\n        "documentPath": "/tasks"',
        '        "id": "create-task"',
      ),
      "utf8",
    );

    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, "configuration");
      assert.equal(result.failure.code, "form.document_path_missing");
      assert.equal(
        result.failure.file,
        "src/features/tasks/feature.mensor.jsonc",
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports a current-document action against its declared page path", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    const file = path.join(
      root,
      "src/features/tasks/feature.mensor.jsonc",
    );
    const contract = await readFile(file, "utf8");
    await writeFile(
      file,
      contract.replace(
        '"documentPath": "/tasks"',
        '"documentPath": "/wrong-page"',
      ),
      "utf8",
    );

    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.deepEqual(result.report.diagnostics.map((item) => item.code), [
        "form.action_mismatch",
      ]);
      assert.deepEqual(result.report.diagnostics[0]?.facts, {
        actionId: "tasks.create",
        actualAction: "/wrong-page",
        actualActionSource: "current-document",
        expectedAction: "/tasks",
        formId: "create-task",
        template: "src/features/tasks/views/index.html",
      });
      assert.deepEqual(
        result.report.diagnostics[0]?.related.map((item) => item.role),
        ["form-document-path", "action-route-path"],
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("accepts an explicitly empty action with a declared documentPath", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    const file = path.join(root, "src/features/tasks/views/index.html");
    const html = await readFile(file, "utf8");
    await writeFile(
      file,
      html.replace(
        '<form id="create-task" method="post">',
        '<form id="create-task" method="post" action="">',
      ),
      "utf8",
    );

    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.report.status, "passed");
      assert.deepEqual(result.report.diagnostics, []);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports the canonical control and codec mismatch diagnostic", async () => {
  const fixture = "invalid/form-control-codec-mismatch";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("reports unsupported form controls instead of silently ignoring them", async () => {
  const fixture = "invalid/form-control-unsupported";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("reports a declared handler export that is missing from source", async () => {
  const fixture = "invalid/handler-export-missing";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("rejects a type-only declaration as a runtime handler export", async () => {
  const root = await copyFixture("valid/tiny-tasks");
  try {
    await writeFile(
      path.join(root, "src/features/tasks/server/create-task.ts"),
      "export type createTask = () => void;\n",
      "utf8",
    );
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.report.status, "failed");
      assert.deepEqual(result.report.diagnostics.map((item) => item.code), [
        "handler.export_missing",
      ]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports a transitive browser-to-server import boundary", async () => {
  const fixture = "invalid/module-boundary-transitive";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("treats literal CommonJS require as a runtime boundary edge", async () => {
  const root = await copyFixture("valid/layered-tasks");
  try {
    const browserFile = path.join(root, "src/features/tasks/browser/app.ts");
    const source = await readFile(browserFile, "utf8");
    await writeFile(
      browserFile,
      `${source}\nconst secret = require("../server/secret.js");\nvoid secret;\n`,
      "utf8",
    );
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.report.status, "failed");
      assert.deepEqual(result.report.diagnostics.map((item) => item.code), [
        "module.boundary_violation",
      ]);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("classifies nested feature files against the longest owning root", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-nested-feature-"));
  try {
    const files = nestedFeatureFiles();
    for (const [relativePath, contents] of Object.entries(files)) {
      const file = path.join(root, ...relativePath.split("/"));
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, contents, "utf8");
    }
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.report.status, "failed");
      assert.deepEqual(result.report.diagnostics.map((item) => item.code), [
        "module.boundary_violation",
      ]);
      assert.equal(result.report.diagnostics[0]?.file, "src/features/nested/browser/app.ts");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects duplicate feature ids across project roots", async () => {
  const root = await projectWithSecondFeature({
    featureId: "tasks",
    contractPath: "src/features/other/feature.mensor.jsonc",
  });
  try {
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, "configuration");
      assert.equal(result.failure.code, "feature_contract.duplicate_feature_id");
      assert.equal(result.failure.file, "src/features/tasks/feature.mensor.jsonc");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects multiple feature contracts in one project root", async () => {
  const root = await projectWithSecondFeature({
    featureId: "tasks-copy",
    contractPath: "src/features/tasks/second.feature.mensor.jsonc",
  });
  try {
    const result = await checkProject({ root, producerVersion: "0.0.0-fixture" });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, "configuration");
      assert.equal(result.failure.code, "feature_contract.duplicate_root");
      assert.equal(result.failure.file, "src/features/tasks/second.feature.mensor.jsonc");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("reports a direct route-to-database import boundary", async () => {
  const fixture = "invalid/module-boundary-direct";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("reports non-literal dynamic imports reached by a boundary", async () => {
  const fixture = "invalid/module-dynamic-import-unsupported";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("reports a feature test outside its declared ownership slot", async () => {
  const fixture = "invalid/ownership-test-slot";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("reports an i18n file outside every declared feature", async () => {
  const fixture = "invalid/ownership-i18n-unowned";
  const result = await checkFixture(fixture);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(legacyFields(result.report), await expectedReport(fixture));
  }
});

test("produces byte-identical reports from different absolute roots", async () => {
  for (const fixture of [
    "invalid/file-role-mismatch",
    "invalid/form-field-missing",
    "invalid/form-field-unexpected",
    "invalid/form-method-mismatch",
    "invalid/form-action-mismatch",
    "invalid/form-control-codec-mismatch",
    "invalid/form-control-unsupported",
    "invalid/handler-export-missing",
    "invalid/module-boundary-transitive",
    "invalid/module-boundary-direct",
    "invalid/module-dynamic-import-unsupported",
    "invalid/ownership-test-slot",
    "invalid/ownership-i18n-unowned",
  ]) {
    const temporaryRoots = await Promise.all([
      copyFixture(fixture),
      copyFixture(fixture),
    ]);
    try {
      const reports = await Promise.all(
        temporaryRoots.map((root) =>
          checkProject({ root, producerVersion: "0.0.0-fixture" }),
        ),
      );
      assert.ok(reports.every((result) => result.ok));
      const serialized = reports.map((result) =>
        result.ok ? `${JSON.stringify(result.report, null, 2)}\n` : "failed",
      );
      assert.equal(serialized[0], serialized[1], fixture);
    } finally {
      await Promise.all(
        temporaryRoots.map((root) => rm(root, { recursive: true, force: true })),
      );
    }
  }
});

test("fails closed when discovery exceeds the configured file limit", async () => {
  const result = await checkProject({
    root: path.join(fixtureRoot, "valid/tiny-tasks"),
    limits: { maxFiles: 1 },
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.failure.kind, "filesystem");
    assert.equal(result.failure.code, "discovery.file_limit_exceeded");
    assert.equal(result.failure.file, "src");
  }
});

test("fails closed when discovery exceeds the aggregate byte limit", async () => {
  const result = await checkProject({
    root: path.join(fixtureRoot, "valid/tiny-tasks"),
    limits: { maxTotalBytes: 1 },
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.failure.kind, "filesystem");
    assert.equal(result.failure.code, "discovery.total_bytes_limit_exceeded");
    assert.equal(result.failure.file, "src");
  }
});

test("fails closed when discovery exceeds the directory depth limit", async () => {
  const result = await checkProject({
    root: path.join(fixtureRoot, "valid/tiny-tasks"),
    limits: { maxDepth: 0 },
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.failure.kind, "filesystem");
    assert.equal(result.failure.code, "discovery.depth_limit_exceeded");
    assert.equal(result.failure.file, "src/features");
  }
});

test("rejects invalid aggregate discovery limits", async () => {
  for (const [limits, code] of [
    [{ maxTotalBytes: 0 }, "limits.max_total_bytes_invalid"],
    [{ maxDepth: -1 }, "limits.max_depth_invalid"],
  ]) {
    const result = await checkProject({
      root: path.join(fixtureRoot, "valid/tiny-tasks"),
      limits,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.failure.kind, "configuration");
      assert.equal(result.failure.code, code);
    }
  }
});

test("rejects an empty producer version before creating an invalid report", async () => {
  const result = await checkProject({
    root: path.join(fixtureRoot, "valid/tiny-tasks"),
    producerVersion: "",
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.failure.kind, "configuration");
    assert.equal(result.failure.code, "producer.version_invalid");
  }
});

test("fails closed before reading a source file above the byte limit", async () => {
  const result = await checkProject({
    root: path.join(fixtureRoot, "valid/tiny-tasks"),
    limits: { maxFileBytes: 1 },
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.failure.kind, "filesystem");
    assert.equal(result.failure.code, "file.size_limit_exceeded");
    assert.equal(result.failure.file, "mensor.project.jsonc");
  }
});

async function checkFixture(relativePath, options = {}) {
  return checkProject({
    root: path.join(fixtureRoot, relativePath),
    producerVersion: "0.0.0-fixture",
    ...options,
  });
}

async function expectedReport(relativePath) {
  return JSON.parse(
    await readFile(path.join(fixtureRoot, relativePath, "expected-report.json"), "utf8"),
  );
}

async function copyFixture(relativePath) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-fixture-"));
  await cp(path.join(fixtureRoot, relativePath), root, { recursive: true });
  return root;
}

async function projectWithSecondFeature({ featureId, contractPath }) {
  const root = await copyFixture("valid/tiny-tasks");
  const projectFile = path.join(root, "mensor.project.jsonc");
  const project = JSON.parse(await readFile(projectFile, "utf8"));
  project.featureContracts.push(contractPath);
  await writeFile(projectFile, `${JSON.stringify(project, null, 2)}\n`, "utf8");

  const sourceContract = JSON.parse(await readFile(
    path.join(root, "src/features/tasks/feature.mensor.jsonc"),
    "utf8",
  ));
  sourceContract.feature.id = featureId;
  sourceContract.actions[0].id = `${featureId}.create`;
  const target = path.join(root, ...contractPath.split("/"));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, `${JSON.stringify(sourceContract, null, 2)}\n`, "utf8");
  return root;
}

async function assertMissing(file) {
  await assert.rejects(access(file), { code: "ENOENT" });
}

function nestedFeatureFiles() {
  const project = {
    version: 2, deployment: "manifest",
    sourceRoot: "src",
    featureContracts: [
      "src/features/feature.mensor.jsonc",
      "src/features/nested/feature.mensor.jsonc",
    ],
    fileRoles: [
      { role: "server", withinFeature: "server" },
      { role: "browser", withinFeature: "browser" },
      { role: "view", withinFeature: "views" },
    ],
    boundaries: [
      { id: "browser-no-server", mode: "transitive", from: ["browser"], deny: ["server"] },
    ],
  };
  return {
    "mensor.project.jsonc": `${JSON.stringify(project, null, 2)}\n`,
    "src/features/feature.mensor.jsonc": featureContract("parent", "/parent"),
    "src/features/views/parent.html": formHtml("parent", "/parent"),
    "src/features/server/create-task.ts": "export function createTask(): void {}\n",
    "src/features/nested/feature.mensor.jsonc": featureContract("nested", "/nested"),
    "src/features/nested/views/nested.html": formHtml("nested", "/nested"),
    "src/features/nested/server/create-task.ts": "export function createTask(): void {}\nexport const secret = 1;\n",
    "src/features/nested/browser/app.ts": "import { secret } from \"../server/create-task.js\";\nvoid secret;\n",
  };
}

function featureContract(id, route) {
  return `${JSON.stringify({
    version: 1,
    feature: { id },
    actions: [{
      id: `${id}.create`,
      route: { method: "POST", path: route },
      form: { template: `views/${id}.html`, id },
      handler: { file: "server/create-task.ts", export: "createTask", role: "server" },
      input: {
        schema: {
          kind: "object",
          properties: { title: { kind: "string" } },
          required: ["title"],
        },
        formCodec: {
          encoding: "urlencoded",
          unknownFields: "reject",
          bindings: [{
            name: "title",
            path: ["title"],
            decode: { kind: "text", trim: true, empty: "reject" },
          }],
        },
      },
    }],
  }, null, 2)}\n`;
}

function formHtml(id, route) {
  return `<!doctype html>\n<form id="${id}" method="post" action="${route}">\n  <input name="title" type="text" />\n</form>\n`;
}

async function replaceFixtureFieldContract(root, options) {
  const contractFile = path.join(root, "src/features/tasks/feature.mensor.jsonc");
  const contract = JSON.parse(await readFile(contractFile, "utf8"));
  contract.actions[0].input.schema.properties.title = options.schema;
  contract.actions[0].input.formCodec.bindings[0].decode = options.decoder;
  await writeFile(contractFile, `${JSON.stringify(contract, null, 2)}\n`, "utf8");

  const templateFile = path.join(root, "src/features/tasks/views/index.html");
  const html = await readFile(templateFile, "utf8");
  await writeFile(
    templateFile,
    html.replace('<input name="title" type="text" required="required" />', options.control),
    "utf8",
  );
}

function legacyFields(report) {
  assert.equal(report.schemaVersion, 3);
  assert.ok(parseCheckOutputV3(JSON.stringify(report)).ok);
  assert.match(report.analysisId, /^sha256:[0-9a-f]{64}$/u);
  const { producer, status, diagnostics, summary } = report;
  return { schemaVersion: 1, producer, status, diagnostics, summary };
}

test("checks and compilation retain the selected config while resolving the root", async () => {
  const root = path.join(fixtureRoot, "valid/tiny-tasks");
  for (const operation of [checkProject, compileProject]) {
    const input = { root };
    const valid = operation(input);
    input.configFile = "missing.json";
    const missing = operation(input);
    input.configFile = "mensor.project.jsonc";
    const result = await valid;
    assert.equal(result.ok, true);
    assert.deepEqual(result, await operation({root}));
    const failure = await missing;
    assert.equal(failure.ok, false);
    assert.deepEqual(failure, await operation({root,configFile:"missing.json"}));
  }
});
