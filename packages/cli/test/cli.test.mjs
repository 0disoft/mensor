import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cp,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  cliVersion,
  formatDiagnosticReportSarif,
} from "@0disoft/mensor-cli/migration-v1";
import {
  parseCheckOutputV3,
  parseFormIndex,
  parseRouteIndexV2 as parseRouteIndex,
} from "../../contract/dist/src/index.js";

const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
const fixtureRoot = path.join(repositoryRoot, "fixtures");
const executable = fileURLToPath(new URL("../dist/src/migration-bin.js", import.meta.url));

test("keeps the runtime version aligned with package metadata", async () => {
  const metadata = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.equal(cliVersion, metadata.version);
});

test("writes one canonical JSON report and exits zero for a valid project", async () => {
  const result = await runCli([
    "check",
    path.join(fixtureRoot, "valid/tiny-tasks"),
    "--json",
  ]);
  const expected = JSON.parse(
    await readFile(
      path.join(fixtureRoot, "valid/tiny-tasks/expected-report.json"),
      "utf8",
    ),
  );
  expected.producer.version = cliVersion;

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout);
  assert.equal(output.schemaVersion, 3);
  assert.deepEqual(output.actions[0].key, ["tasks", "tasks.create"]);
  assert.equal(output.actions[0].state, "verified");
  assert.equal(output.deployment, "manifest");
  assert.match(output.analysisId, /^sha256:[0-9a-f]{64}$/u);
  const { actions, analysisId, inspection, deployment, ...base } = output;
  assert.deepEqual({ ...base, schemaVersion: expected.schemaVersion, ...(expected.inspection ? { inspection } : {}) }, expected);
  assert.equal(result.stdout, JSON.stringify(output, null, 2) + "\n");
});

test("writes canonical revision-3 inspection for a valid project", async () => {
  const result = await runCli([
    "check",
    path.join(fixtureRoot, "valid/tiny-tasks"),
    "--json",
    "--report-version",
    "3",
  ]);
  const v1 = JSON.parse(
    await readFile(
      path.join(fixtureRoot, "valid/tiny-tasks/expected-report.json"),
      "utf8",
    ),
  );
  const expected = {
    schemaVersion: 3,
    producer: { name: "mensor", version: cliVersion },
    status: v1.status,
    inspection: {
      filePlacement: { state: "checked", basis: "file-roles" },
      forms: { state: "checked", basis: "static-html-form-index" },
      handlers: { state: "checked", basis: "static-module-facts" },
      moduleBoundaries: { state: "not-configured", basis: "module-graph" },
      ownership: { state: "not-configured", basis: "ownership-rules" },
      routes: { state: "not-configured", basis: "route-index" },
      runtimeSemantics: { state: "out-of-scope", basis: "none" },
    },
    diagnostics: v1.diagnostics,
    summary: v1.summary,
  };

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  const output = JSON.parse(result.stdout);
  assert.equal(output.schemaVersion, 3);
  assert.deepEqual(output.actions[0].key, ["tasks", "tasks.create"]);
  assert.equal(output.actions[0].state, "verified");
  assert.equal(output.deployment, "manifest");
  assert.match(output.analysisId, /^sha256:[0-9a-f]{64}$/u);
  const { actions, analysisId, inspection, deployment, ...base } = output;
  assert.deepEqual({ ...base, schemaVersion: expected.schemaVersion, ...(expected.inspection ? { inspection } : {}) }, expected);
  assert.equal(result.stdout, JSON.stringify(output, null, 2) + "\n");
  assert.equal(parseCheckOutputV3(result.stdout).ok, true);
});

test("writes deterministic SARIF with stable rules and one-based locations", async () => {
  const root = path.join(fixtureRoot, "invalid/form-field-missing");
  const first = await runCli(["check", root, "--sarif"]);
  const second = await runCli(["check", root, "--sarif"]);

  assert.equal(first.code, 1);
  assert.equal(first.stderr, "");
  assert.equal(second.stdout, first.stdout);
  assert.equal(first.stdout.includes(repositoryRoot), false);
  assert.equal(first.stdout.includes("timestamp"), false);
  const value = JSON.parse(first.stdout);
  assert.equal(value.version, "2.1.0");
  assert.equal(
    value.$schema,
    "https://docs.oasis-open.org/sarif/sarif/v2.1.0/errata01/os/schemas/sarif-schema-2.1.0.json",
  );
  assert.deepEqual(value.runs[0].tool.driver.rules.map((rule) => rule.id), [
    "form.field_missing",
  ]);
  const result = value.runs[0].results[0];
  assert.equal(result.ruleId, "form.field_missing");
  assert.equal(result.ruleIndex, 0);
  assert.equal(result.level, "error");
  assert.equal(result.locations[0].physicalLocation.artifactLocation.uri.startsWith("src/"), true);
  assert.equal(result.locations[0].physicalLocation.region.startLine >= 1, true);
  assert.equal(result.locations[0].physicalLocation.region.startColumn >= 1, true);
  assert.equal(result.relatedLocations[0].id, 1);
  assert.equal(result.properties.repair.mustNot.length > 0, true);
});

test("formats an empty passing report as one SARIF run", async () => {
  const report = JSON.parse(
    await readFile(
      path.join(fixtureRoot, "valid/tiny-tasks/expected-report.json"),
      "utf8",
    ),
  );
  report.producer.version = cliVersion;
  const value = JSON.parse(formatDiagnosticReportSarif(report));

  assert.deepEqual(value.runs[0].tool.driver.rules, []);
  assert.deepEqual(value.runs[0].results, []);
});

test("rejects incompatible SARIF output options", async () => {
  const root = path.join(fixtureRoot, "valid/tiny-tasks");
  const withJson = await runCli(["check", root, "--sarif", "--json"]);
  const withRevision = await runCli([
    "check",
    root,
    "--sarif",
    "--report-version",
    "3",
  ]);
  const withCompile = await runCli(["compile", root, "--sarif"]);

  assert.equal(withJson.code, 2);
  assert.match(withJson.stderr, /cannot be combined/u);
  assert.equal(withRevision.code, 2);
  assert.match(withRevision.stderr, /cannot be combined/u);
  assert.equal(withCompile.code, 2);
  assert.match(withCompile.stderr, /available only for check/u);
});

test("exits one and keeps JSON stdout clean for contract diagnostics", async () => {
  const result = await runCli([
    "check",
    path.join(fixtureRoot, "invalid/form-field-missing"),
    "--json",
  ]);
  const report = JSON.parse(result.stdout);

  assert.equal(result.code, 1);
  assert.equal(result.stderr, "");
  assert.equal(report.status, "failed");
  assert.deepEqual(report.diagnostics.map((diagnostic) => diagnostic.code), [
    "form.field_missing",
  ]);
});

test("keeps revision-3 inspection when diagnostics fail", async () => {
  const result = await runCli([
    "check",
    path.join(fixtureRoot, "invalid/form-field-missing"),
    "--json",
    "--report-version=3",
  ]);
  const report = JSON.parse(result.stdout);

  assert.equal(result.code, 1);
  assert.equal(result.stderr, "");
  assert.equal(report.schemaVersion, 3);
  assert.equal(report.status, "failed");
  assert.equal(report.inspection.forms.state, "checked");
  assert.equal(parseCheckOutputV3(result.stdout).ok, true);
  assert.deepEqual(report.diagnostics.map((diagnostic) => diagnostic.code), [
    "form.field_missing",
  ]);
});

test("returns a JSON usage failure without stderr contamination", async () => {
  const result = await runCli(["check", "--unknown", "--json"]);
  const envelope = JSON.parse(result.stdout);

  assert.equal(result.code, 2);
  assert.equal(result.stderr, "");
  assert.equal(envelope.status, "error");
  assert.equal(envelope.failure.code, "cli.usage_invalid");
});

test("returns a revision-3 error envelope for a selected revision", async () => {
  const result = await runCli([
    "check",
    "--unknown",
    "--json",
    "--report-version",
    "3",
  ]);
  const envelope = JSON.parse(result.stdout);

  assert.equal(result.code, 2);
  assert.equal(result.stderr, "");
  assert.equal(envelope.schemaVersion, 3);
  assert.equal(envelope.status, "error");
  assert.equal(envelope.failure.code, "cli.usage_invalid");
  assert.equal("inspection" in envelope, false);
  assert.equal(parseCheckOutputV3(result.stdout).ok, true);
});

test("rejects report revision selection outside JSON mode", async () => {
  const result = await runCli([
    "check",
    path.join(fixtureRoot, "valid/tiny-tasks"),
    "--report-version",
    "3",
  ]);

  assert.equal(result.code, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /--report-version requires --json/u);
});

test("rejects an unknown report revision without inventing its envelope", async () => {
  const result = await runCli([
    "check",
    "--json",
    "--report-version",
    "4",
  ]);
  const envelope = JSON.parse(result.stdout);

  assert.equal(result.code, 2);
  assert.equal(result.stderr, "");
  assert.equal(envelope.schemaVersion, 3);
  assert.equal(envelope.failure.code, "cli.usage_invalid");
  assert.match(envelope.failure.message, /must be 3/u);
});

test("rejects a config path that escapes the selected root", async () => {
  const result = await runCli([
    "check",
    path.join(fixtureRoot, "valid/tiny-tasks"),
    "--config",
    "../outside.jsonc",
    "--json",
  ]);
  const envelope = JSON.parse(result.stdout);

  assert.equal(result.code, 2);
  assert.equal(result.stderr, "");
  assert.equal(envelope.failure.kind, "configuration");
  assert.equal(envelope.failure.code, "path.invalid");
});

test("keeps revision-3 path failures schema-valid without leaking invalid paths", async () => {
  for (const config of [
    "../outside.jsonc",
    "C:\\outside\\mensor.project.jsonc",
  ]) {
    const result = await runCli([
      "check",
      path.join(fixtureRoot, "valid/tiny-tasks"),
      "--config",
      config,
      "--json",
      "--report-version",
      "3",
    ]);
    const envelope = JSON.parse(result.stdout);

    assert.equal(result.code, 2);
    assert.equal(result.stderr, "");
    assert.equal(envelope.schemaVersion, 3);
    assert.equal("file" in envelope.failure, false);
    assert.equal(parseCheckOutputV3(result.stdout).ok, true);
  }
});

test("rejects Windows absolute config paths before slash normalization", async () => {
  const result = await runCli([
    "check",
    path.join(fixtureRoot, "valid/tiny-tasks"),
    "--config",
    "C:\\outside\\mensor.project.jsonc",
    "--json",
  ]);
  const envelope = JSON.parse(result.stdout);

  assert.equal(result.code, 2);
  assert.equal(result.stderr, "");
  assert.equal(envelope.failure.code, "cli.config_not_relative");
});

test("separates filesystem failure from a clean project", async () => {
  const result = await runCli([
    "check",
    path.join(fixtureRoot, "does-not-exist"),
    "--json",
  ]);
  const envelope = JSON.parse(result.stdout);

  assert.equal(result.code, 3);
  assert.equal(result.stderr, "");
  assert.equal(envelope.failure.kind, "filesystem");
});

test("writes concise human output for a valid project", async () => {
  const result = await runCli([
    "check",
    path.join(fixtureRoot, "valid/tiny-tasks"),
  ]);

  assert.equal(result.code, 0);
  assert.equal(result.stdout, "No contract violations found.\n");
  assert.equal(result.stderr, "");
});

test("defaults root and config to the current working directory", async () => {
  const result = await runCli(
    ["check", "--json"],
    path.join(fixtureRoot, "valid/tiny-tasks"),
  );
  const report = JSON.parse(result.stdout);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(report.status, "passed");
});

test("compiles one canonical runtime manifest with an atomic output replacement", async (context) => {
  const root = await temporaryFixture(context, "valid/tiny-tasks");
  const output = path.join(root, ".mensor", "runtime.json");
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, "stale\n", "utf8");

  const result = await runCli(["compile", root, "--out", ".mensor/runtime.json", "--json"]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(await readFile(output, "utf8"), result.stdout);
  assert.equal(JSON.parse(result.stdout).manifestVersion, 2);
  assert.equal((await lstat(output)).isFile(), true);
});

test("uses the default compile path and reports it in human mode", async (context) => {
  const root = await temporaryFixture(context, "valid/tiny-tasks");
  const result = await runCli(["compile", root]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "Wrote runtime manifest to .mensor/manifest.json.\n");
  const manifest = JSON.parse(
    await readFile(path.join(root, ".mensor", "manifest.json"), "utf8"),
  );
  assert.equal(
    manifest.manifestVersion,
    2,
  );
});

test("lists check, compile, and explicit indexers without requiring a command", async () => {
  const result = await runCli(["--help"]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /check\|compile\|index-hono-routes\|index-node-routes\|index-ts-forms/u);
  assert.match(result.stdout, /--source/u);
  assert.match(result.stdout, /--receiver/u);
  assert.match(result.stdout, /--tag/u);
  assert.match(result.stdout, /--out/u);
  assert.equal(result.stderr, "");
});

test("keeps command-specific flags out of the other command", async () => {
  const root = path.join(fixtureRoot, "valid/tiny-tasks");
  const check = await runCli(["check", root, "--out", "manifest.json", "--json"]);
  const compile = await runCli([
    "compile",
    root,
    "--report-version",
    "3",
    "--json",
  ]);

  assert.equal(check.code, 2);
  assert.match(JSON.parse(check.stdout).failure.message, /only for compile/u);
  assert.equal(compile.code, 2);
  assert.match(JSON.parse(compile.stdout).failure.message, /only for check/u);

  const routeIndex = await runCli([
    "index-hono-routes",
    root,
    "--config",
    "mensor.project.jsonc",
    "--source",
    "src/routes.ts",
    "--receiver",
    "app",
    "--json",
  ]);
  assert.equal(routeIndex.code, 2);
  assert.match(JSON.parse(routeIndex.stdout).failure.message, /--config is unavailable/u);
});

test("produces a canonical source-bound RouteIndex from explicit Hono calls", async (context) => {
  const root = await temporaryFixture(context, "valid/hono-static-tasks");
  const result = await runCli([
    "index-hono-routes",
    root,
    "--source",
    "src/features/tasks/routes/tasks.mjs",
    "--receiver",
    "app",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(
    await readFile(path.join(root, "mensor.route-index.json"), "utf8"),
    result.stdout,
  );
  const parsed = parseRouteIndex(result.stdout);
  assert.equal(parsed.ok, true);
  assert.deepEqual(
    parsed.value.routes.map(({ method, path: routePath }) => [method, routePath]),
    [["GET", "/tasks"], ["POST", "/tasks"]],
  );
  assert.equal(parsed.value.producer.name, "mensor-hono-route-indexer");

  const check = await runCli(["check", root, "--json"]);
  assert.equal(check.code, 0);
  assert.equal(JSON.parse(check.stdout).status, "passed");
});

test("does not execute Hono source while producing its RouteIndex", async (context) => {
  const root = await mkdtemp(path.join(repositoryRoot, ".tmp-cli-route-index-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(root, "routes.ts"),
    `throw new Error("must not execute");\napp.post("/tasks", handler);\n`,
    "utf8",
  );

  const result = await runCli([
    "index-hono-routes",
    root,
    "--source",
    "routes.ts",
    "--receiver",
    "app",
    "--json",
  ]);

  assert.equal(result.code, 0);
  assert.equal(parseRouteIndex(result.stdout).ok, true);
});

test("fails closed on dynamic Hono paths and preserves prior output", async (context) => {
  const root = await mkdtemp(path.join(repositoryRoot, ".tmp-cli-route-index-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(root, "routes.ts"),
    `const routePath = "/tasks";\napp.post(routePath, handler);\n`,
    "utf8",
  );
  const output = path.join(root, "mensor.route-index.json");
  await writeFile(output, "preserve-me\n", "utf8");

  const result = await runCli([
    "index-hono-routes",
    root,
    "--source",
    "routes.ts",
    "--receiver",
    "app",
    "--json",
  ]);

  assert.equal(result.code, 2);
  assert.equal(result.stderr, "");
  assert.equal(
    JSON.parse(result.stdout).failure.code,
    "route_indexer.dynamic_path_unsupported",
  );
  assert.equal(await readFile(output, "utf8"), "preserve-me\n");
});

test("indexes static get and post chains but rejects composed Hono routers", async (context) => {
  const root = await mkdtemp(path.join(repositoryRoot, ".tmp-cli-route-index-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(root, "routes.ts"),
    `app.get("/tasks", getTasks).post("/tasks", createTask);\n`,
    "utf8",
  );
  const chained = await runCli([
    "index-hono-routes",
    root,
    "--source",
    "routes.ts",
    "--receiver",
    "app",
    "--json",
  ]);
  assert.equal(chained.code, 0);
  assert.deepEqual(
    JSON.parse(chained.stdout).routes.map(({ method, path: routePath }) => [method, routePath]),
    [["GET", "/tasks"], ["POST", "/tasks"]],
  );

  await writeFile(
    path.join(root, "routes.ts"),
    `app.route("/admin", adminRoutes);\napp.get("/tasks", getTasks);\n`,
    "utf8",
  );
  const composed = await runCli([
    "index-hono-routes",
    root,
    "--source",
    "routes.ts",
    "--receiver",
    "app",
    "--json",
  ]);
  assert.equal(composed.code, 2);
  assert.equal(
    JSON.parse(composed.stdout).failure.code,
    "route_indexer.composed_receiver_unsupported",
  );
});

test("requires explicit sources and receiver identifiers", async () => {
  const root = path.join(fixtureRoot, "valid/hono-static-tasks");
  const missingSource = await runCli([
    "index-hono-routes",
    root,
    "--receiver",
    "app",
    "--json",
  ]);
  const invalidReceiver = await runCli([
    "index-hono-routes",
    root,
    "--source",
    "src/features/tasks/routes/tasks.mjs",
    "--receiver",
    "app.routes",
    "--json",
  ]);

  assert.equal(missingSource.code, 2);
  assert.equal(
    JSON.parse(missingSource.stdout).failure.code,
    "route_indexer.source_required",
  );
  assert.equal(invalidReceiver.code, 2);
  assert.equal(
    JSON.parse(invalidReceiver.stdout).failure.code,
    "route_indexer.receiver_invalid",
  );
});

test("produces and consumes a source-bound FormIndex from tagged TypeScript", async (context) => {
  const root = await temporaryFixture(context, "valid/tiny-tasks");
  const projectFile = path.join(root, "mensor.project.jsonc");
  const featureFile = path.join(root, "src/features/tasks/feature.mensor.jsonc");
  const htmlFile = path.join(root, "src/features/tasks/views/index.html");
  const sourceFile = path.join(root, "src/features/tasks/views/index.ts");
  const html = (await readFile(htmlFile, "utf8")).replace('<form ', '<form action="/tasks" ');
  await rename(htmlFile, sourceFile);
  await writeFile(sourceFile, `export const view = html\`${html}\`;\n`, "utf8");

  const project = JSON.parse(await readFile(projectFile, "utf8"));
  project.formIndex = "mensor.form-index.json";
  await writeFile(projectFile, `${JSON.stringify(project, null, 2)}\n`, "utf8");
  const feature = JSON.parse(await readFile(featureFile, "utf8"));
  feature.actions[0].form.template = "views/index.ts";
  delete feature.actions[0].form.documentPath;
  await writeFile(featureFile, `${JSON.stringify(feature, null, 2)}\n`, "utf8");

  const produced = await runCli([
    "index-ts-forms",
    root,
    "--source",
    "src/features/tasks/views/index.ts",
    "--tag",
    "html",
    "--json",
  ]);
  assert.equal(produced.code, 0);
  assert.equal(produced.stderr, "");
  assert.equal(
    await readFile(path.join(root, "mensor.form-index.json"), "utf8"),
    produced.stdout,
  );
  const parsed = parseFormIndex(produced.stdout);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.value.documents[0]?.inspection.state, "complete");
    assert.equal(parsed.value.documents[0]?.forms[0]?.identity.state, "known");
    assert.equal(parsed.value.documents[0]?.forms[0]?.identity.value, "create-task");
  }

  const checked = await runCli(["check", root, "--json", "--report-version", "3"]);
  assert.equal(checked.code, 0);
  assert.deepEqual(JSON.parse(checked.stdout).inspection.forms, {
    state: "checked",
    basis: "form-index",
  });
});

test("preserves interpolation as incomplete evidence without executing source", async (context) => {
  const root = await mkdtemp(path.join(repositoryRoot, ".tmp-cli-form-index-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    path.join(root, "view.ts"),
    `throw new Error("must not execute");\nconst view = html\`<form id="${"${formId}"}"></form>\`;\n`,
    "utf8",
  );
  const result = await runCli([
    "index-ts-forms",
    root,
    "--source",
    "view.ts",
    "--tag",
    "html",
    "--json",
  ]);

  assert.equal(result.code, 0);
  const parsed = parseFormIndex(result.stdout);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.value.documents[0]?.inspection, {
      state: "incomplete",
      reason: "dynamic-interpolation",
      range: {
        start: { line: 1, character: 17 },
        end: { line: 1, character: 47 },
      },
    });
    assert.deepEqual(parsed.value.documents[0]?.forms, []);
  }
});

test("requires explicit TypeScript sources and tag identifiers", async () => {
  const root = path.join(fixtureRoot, "valid/tiny-tasks");
  const missingSource = await runCli([
    "index-ts-forms",
    root,
    "--tag",
    "html",
    "--json",
  ]);
  const invalidTag = await runCli([
    "index-ts-forms",
    root,
    "--source",
    "src/features/tasks/views/index.html",
    "--tag",
    "renderer.html",
    "--json",
  ]);

  assert.equal(missingSource.code, 2);
  assert.equal(JSON.parse(missingSource.stdout).failure.code, "form_indexer.source_required");
  assert.equal(invalidTag.code, 2);
  assert.equal(JSON.parse(invalidTag.stdout).failure.code, "form_indexer.tag_invalid");
});

test("rejects every explicit source that has no selected tagged template", async (context) => {
  const root = await mkdtemp(path.join(repositoryRoot, ".tmp-cli-form-index-empty-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "view.ts"), "export const view = '<form></form>';\n", "utf8");

  const result = await runCli([
    "index-ts-forms",
    root,
    "--source",
    "view.ts",
    "--tag",
    "html",
    "--json",
  ]);

  assert.equal(result.code, 2);
  assert.deepEqual(JSON.parse(result.stdout).failure, {
    kind: "configuration",
    code: "form_indexer.no_templates",
    message: "No selected tagged template was found in the explicit source file.",
    file: "view.ts",
  });
});

test("preserves an existing manifest when compile diagnostics fail", async (context) => {
  const root = await temporaryFixture(context, "invalid/form-field-missing");
  const output = path.join(root, ".mensor", "manifest.json");
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, "preserve-me\n", "utf8");

  const result = await runCli(["compile", root, "--json"]);

  assert.equal(result.code, 1);
  assert.equal(JSON.parse(result.stdout).status, "failed");
  assert.equal(await readFile(output, "utf8"), "preserve-me\n");
});

test("index commands cannot replace the source they just analyzed", async (context) => {
  const root = await temporaryFixture(context, "valid/hono-static-tasks");
  const route = "src/features/tasks/routes/tasks.mjs";
  const template = "template.ts";
  await writeFile(path.join(root, template), 'export const view = html`<form id="sample" method="post" action="/sample"></form>`;\n');
  for (const [command, source, selector] of [
    ["index-hono-routes", route, ["--receiver", "app"]],
    ["index-ts-forms", template, ["--tag", "html"]],
  ]) {
    const original = await readFile(path.join(root, source));
    const result = await runCli([command, root, "--source", source, ...selector, "--out", source, "--json"]);
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).failure.code, "cli.usage_invalid");
    assert.deepEqual(await readFile(path.join(root, source)), original);
  }
});

test("both index families report atomic output failures as filesystem errors", async context => {
  const root = await temporaryFixture(context, "valid/hono-static-tasks");
  await mkdir(path.join(root, "occupied.json"));
  await writeFile(path.join(root, "template.ts"), 'export const view = html`<form id="sample" method="post" action="/sample"></form>`;');
  for (const [command, source, selector, prefix, artifact] of [
    ["index-hono-routes", "src/features/tasks/routes/tasks.mjs", ["--receiver", "app"], "route_indexer", "RouteIndex"],
    ["index-ts-forms", "template.ts", ["--tag", "html"], "form_indexer", "FormIndex"],
  ]) {
    const result = await runCli([command, root, "--source", source, ...selector, "--out", "occupied.json", "--json"]);
    assert.equal(result.code, 3);
    assert.deepEqual(JSON.parse(result.stdout).failure, {
      kind: "filesystem",
      code: prefix + ".output_write_failed",
      message: "The " + artifact + " could not be written atomically.",
      file: "occupied.json",
    });
  }
});

test("compile cannot replace the project contract or discovered inputs", async (context) => {
  for (const output of [
    "mensor.project.jsonc",
    "src/features/tasks/feature.mensor.jsonc",
    "src/features/tasks/server/create-task.ts",
    "src/features/tasks/views/index.html",
  ]) {
    const root = await temporaryFixture(context, "valid/tiny-tasks");
    const original = await readFile(path.join(root, output));
    const result = await runCli(["compile", root, "--out", output, "--json"]);
    assert.equal(result.code, 2, output);
    assert.equal(JSON.parse(result.stdout).failure.code, "cli.usage_invalid");
    assert.deepEqual(await readFile(path.join(root, output)), original);
  }
});

test("compile refuses external deployments and permits repeated manifest output", async (context) => {
  const root = await temporaryFixture(context, "valid/hono-static-tasks");
  const index = "mensor.route-index.json";
  const original = await readFile(path.join(root, index));
  const refused = await runCli(["compile", root, "--out", index, "--json"]);
  assert.equal(refused.code, 2);
  assert.deepEqual(await readFile(path.join(root, index)), original);
  assert.equal(JSON.parse(refused.stdout).failure.code, "runtime_manifest.external");
  const local = await temporaryFixture(context, "valid/tiny-tasks");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await runCli(["compile", local, "--json"]);
    assert.equal(result.code, 0);
    assert.equal(JSON.parse(result.stdout).manifestVersion, 2);
  }
});

test("rejects non-canonical and escaping compile outputs without writing", async () => {
  for (const output of [
    "../manifest.json",
    "./manifest.json",
    "nested//manifest.json",
    "C:\\outside\\manifest.json",
  ]) {
    const result = await runCli([
      "compile",
      path.join(fixtureRoot, "valid/tiny-tasks"),
      "--out",
      output,
      "--json",
    ]);
    const envelope = JSON.parse(result.stdout);
    assert.equal(result.code, 2);
    assert.equal(envelope.failure.code, "cli.usage_invalid");
  }
});

test("rejects compile output through a symbolic-link parent when supported", async (context) => {
  const root = await temporaryFixture(context, "valid/tiny-tasks");
  const outside = await mkdtemp(path.join(path.dirname(root), "mensor-outside-"));
  context.after(() => rm(outside, { recursive: true, force: true }));
  try {
    await symlink(outside, path.join(root, "linked"), "junction");
  } catch {
    context.skip("The host does not permit symbolic-link creation.");
    return;
  }

  const result = await runCli([
    "compile",
    root,
    "--out",
    "linked/new/manifest.json",
    "--json",
  ]);
  assert.equal(result.code, 3);
  assert.equal(JSON.parse(result.stdout).failure.code, "cli.manifest_write_failed");
  await assert.rejects(lstat(path.join(outside, "new")), { code: "ENOENT" });
});

test("leaves no temporary output when the destination is not a file", async (context) => {
  const root = await temporaryFixture(context, "valid/tiny-tasks");
  const outputParent = path.join(root, ".mensor");
  await mkdir(path.join(outputParent, "manifest.json"), { recursive: true });

  const result = await runCli(["compile", root, "--json"]);

  assert.equal(result.code, 3);
  assert.equal(JSON.parse(result.stdout).failure.code, "cli.manifest_write_failed");
  assert.deepEqual(await readdir(outputParent), ["manifest.json"]);
});

async function temporaryFixture(context, relative) {
  const root = await mkdtemp(path.join(repositoryRoot, ".tmp-cli-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await cp(path.join(fixtureRoot, relative), root, { recursive: true });
  return root;
}

async function runCli(args, cwd = repositoryRoot) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [executable, ...args], {
      cwd,
      env: {},
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (signal !== null) {
        reject(new Error(`CLI terminated by signal ${signal}.`));
        return;
      }
      resolve({ code, stdout, stderr });
    });
  });
}
