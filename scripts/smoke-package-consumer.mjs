import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isPackageManagerExecutable } from "./lib/package-manager-entrypoint.mjs";
import { copyHonoJsxTrial, prepareHonoJsxConsumerFixture } from "./lib/hono-jsx-consumer-fixture.mjs";

const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const temporaryRoot = await mkdtemp(path.join(tmpdir(), "mensor-package-smoke-"));
const tarballRoot = path.join(temporaryRoot, "tarballs");
const consumerRoot = path.join(temporaryRoot, "consumer");
const pnpmEntrypoint = process.env.npm_execpath;
if (pnpmEntrypoint === undefined || pnpmEntrypoint.length === 0) {
  throw new Error("Package smoke must be run through the configured pnpm script.");
}
const pnpmExecutable = isPackageManagerExecutable(pnpmEntrypoint);

try {
  await mkdir(consumerRoot, { recursive: true });
  const packageNames = ["contract", "compiler", "cli", "reference-runtime"];
  for (const packageName of packageNames) {
    await assertBuildOutputMatchesSource(packageName);
    await run(
      pnpmExecutable ? pnpmEntrypoint : process.execPath,
      [
        ...(pnpmExecutable ? [] : [pnpmEntrypoint]),
        "--filter",
        `@0disoft/mensor-${packageName}`,
        "pack",
        "--pack-destination",
        tarballRoot,
      ],
      repositoryRoot,
    );
  }

  const tarballs = Object.fromEntries(
    await Promise.all(
      packageNames.map(async (packageName) => {
        const packageJson = JSON.parse(
          await readFile(
            path.join(repositoryRoot, "packages", packageName, "package.json"),
            "utf8",
          ),
        );
        const tarballName = `0disoft-mensor-${packageName}-${packageJson.version}.tgz`;
        return [packageName, path.join(tarballRoot, tarballName)];
      }),
    ),
  );

  await writeFile(
    path.join(consumerRoot, "package.json"),
    `${JSON.stringify(
      {
        name: "mensor-package-smoke-consumer",
        private: true,
        type: "module",
        dependencies: {
          "@0disoft/mensor-contract": tarballDependency(tarballs.contract),
          "@0disoft/mensor-compiler": tarballDependency(tarballs.compiler),
          "@0disoft/mensor-cli": tarballDependency(tarballs.cli),
          "@0disoft/mensor-reference-runtime": tarballDependency(tarballs["reference-runtime"]),
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(
    path.join(consumerRoot, "pnpm-workspace.yaml"),
    [
      "packages:",
      '  - "."',
      "overrides:",
      `  "@0disoft/mensor-contract": "${tarballDependency(tarballs.contract)}"`,
      `  "@0disoft/mensor-compiler": "${tarballDependency(tarballs.compiler)}"`,
      `  "@0disoft/mensor-cli": "${tarballDependency(tarballs.cli)}"`,
      `  "@0disoft/mensor-reference-runtime": "${tarballDependency(tarballs["reference-runtime"])}"`,
      "",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    path.join(consumerRoot, "contract-smoke.mjs"),
    `import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseCheckOutputV2, parseFormIndex, parseRouteIndex, parseRuntimeManifest, serializeFormIndex, serializeRouteIndex, serializeRuntimeManifest } from "@0disoft/mensor-contract";
import { formatDiagnosticReportSarif } from "@0disoft/mensor-cli/migration-v1";
import { checkProject, checkProjectSplit, compileProject, compilePartialProject } from "@0disoft/mensor-compiler/migration-v1";
import { extractHonoJsxFormDocument } from "@0disoft/mensor-compiler/hono-jsx";
import { createReferenceRuntime } from "@0disoft/mensor-reference-runtime/migration-v1";

const jsx = extractHonoJsxFormDocument("view.tsx", 'const view = <><h1>Smoke</h1><form id="smoke" /></>;');
assert.equal(jsx.inspection.state, "complete");
assert.equal(jsx.forms[0].identity.value, "smoke");

const text = serializeRouteIndex({
  schemaVersion: 1,
  producer: { name: "package-smoke", version: "1.0.0" },
  routes: [{
    method: "POST",
    path: "/smoke",
    source: {
      file: "src/routes.mjs",
      contentDigest: "sha256:${"0".repeat(64)}",
      range: {
        start: { line: 0, character: 0 },
        end: { line: 0, character: 1 }
      }
    }
  }]
});
assert.equal(parseRouteIndex(text).ok, true);
const formIndexText = serializeFormIndex({
  schemaVersion: 1,
  producer: { name: "package-smoke", version: "1.0.0" },
  documents: []
});
assert.equal(parseFormIndex(formIndexText).ok, true);
const manifestText = serializeRuntimeManifest({
  manifestVersion: 1,
  producer: { name: "package-smoke", version: "1.0.0" },
  pages: [],
  actions: []
});
assert.equal(parseRuntimeManifest(manifestText).ok, true);
assert.equal(parseCheckOutputV2(JSON.stringify({
  schemaVersion: 2,
  producer: { name: "mensor", version: "0.0.0-smoke" },
  status: "passed",
  inspection: {
    filePlacement: { state: "checked", basis: "file-roles" },
    forms: { state: "checked", basis: "static-html-form-index" },
    handlers: { state: "checked", basis: "static-module-facts" },
    moduleBoundaries: { state: "not-configured", basis: "module-graph" },
    ownership: { state: "not-configured", basis: "ownership-rules" },
    routes: { state: "not-configured", basis: "route-index" },
    runtimeSemantics: { state: "out-of-scope", basis: "none" }
  },
  diagnostics: [],
  summary: { errorCount: 0, warningCount: 0 }
})).ok, true);
const sarif = JSON.parse(formatDiagnosticReportSarif({
  schemaVersion: 1,
  producer: { name: "mensor", version: "0.0.0-smoke" },
  status: "passed",
  diagnostics: [],
  summary: { errorCount: 0, warningCount: 0 }
}));
assert.equal(sarif.version, "2.1.0");
assert.deepEqual(sarif.runs[0].results, []);
for (const id of ["project-contract-v2", "route-index-v2", "runtime-manifest-v2", "check-output-v3"]) {
  const name = id + ".schema.json";
  const url = import.meta.resolve("@0disoft/mensor-contract/schemas/" + name);
  assert.equal(JSON.parse(await readFile(new URL(url), "utf8")).$id, name);
}
const schemaUrl = import.meta.resolve(
  "@0disoft/mensor-contract/schemas/route-index-v1.schema.json"
);
const schema = JSON.parse(await readFile(new URL(schemaUrl), "utf8"));
assert.equal(schema.$id, "route-index-v1.schema.json");
const formIndexSchemaUrl = import.meta.resolve(
  "@0disoft/mensor-contract/schemas/form-index-v1.schema.json"
);
const formIndexSchema = JSON.parse(
  await readFile(new URL(formIndexSchemaUrl), "utf8")
);
assert.equal(formIndexSchema.$id, "form-index-v1.schema.json");
const checkOutputSchemaUrl = import.meta.resolve(
  "@0disoft/mensor-contract/schemas/check-output-v2.schema.json"
);
const checkOutputSchema = JSON.parse(
  await readFile(new URL(checkOutputSchemaUrl), "utf8")
);
assert.equal(checkOutputSchema.$id, "check-output-v2.schema.json");
const runtimeManifestSchemaUrl = import.meta.resolve(
  "@0disoft/mensor-contract/schemas/runtime-manifest-v1.schema.json"
);
const runtimeManifestSchema = JSON.parse(
  await readFile(new URL(runtimeManifestSchemaUrl), "utf8")
);
assert.equal(runtimeManifestSchema.$id, "runtime-manifest-v1.schema.json");
const input = { root: path.resolve("valid") };
const serial = await checkProject(input);
for (const count of [2, 4]) {
  assert.deepEqual(await checkProjectSplit(input, count), { result: serial, merged: true });
}
const compiled = await compileProject({ root: path.resolve("valid") });
const partial = await compilePartialProject(input, ["tasks"]);
assert.equal(partial.ok, true);
assert.deepEqual(partial.manifest, compiled.manifest);
assert.equal(partial.inclusion.actions[0].reason, "selected");
assert.equal(compiled.ok, true);
if (compiled.ok) assert.equal(compiled.manifest.actions.length, 1);
if (compiled.ok) {
  assert.ok(compiled.inputFiles.includes("mensor.project.jsonc"));
  assert.ok(compiled.inputFiles.includes("src/features/tasks/server/create-task.ts"));
  const runtime = createReferenceRuntime({
    manifest: compiled.manifest,
    actionGuard: () => ({ allowed: true }),
    handlers: {
      [compiled.manifest.actions[0].handlerId]: ({ input }) => ({ kind: "html", body: String(input.title) })
    }
  });
  const page = await runtime.handle(new Request("https://example.test/tasks"));
  assert.equal(page.status, 200);
  const action = await runtime.handle(new Request("https://example.test/tasks", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "title=Package+smoke"
  }));
  assert.equal(action.status, 200);
  assert.equal(await action.text(), "Package smoke");
  for (const failCancellation of [false, true]) {
    let finishCancellation;
    let cancellationCalls = 0;
    let dispatchCalls = 0;
    const limited = createReferenceRuntime({
      manifest: compiled.manifest,
      actionGuard: () => { dispatchCalls += 1; return { allowed: true }; },
      handlers: {
        [compiled.manifest.actions[0].handlerId]: () => { dispatchCalls += 1; return { kind: "html", body: "ok" }; }
      },
      limits: { maxBodyBytes: 16 }
    });
    const body = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(32)); },
      cancel() {
        cancellationCalls += 1;
        if (failCancellation) throw new Error("private cancellation failure");
        return new Promise((resolve) => { finishCancellation = resolve; });
      }
    });
    const operation = limited.handle(new Request("https://example.test/tasks", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      duplex: "half"
    }));
    let timer;
    try {
      const response = await Promise.race([
        operation,
        new Promise((resolve) => { timer = setTimeout(() => resolve(undefined), 1000); })
      ]);
      assert.ok(response, "oversized body waited for cancellation");
      assert.equal(response.status, 413);
      assert.equal((await response.text()).trim(), "Request body too large.");
      assert.equal(cancellationCalls, 1);
      assert.equal(body.locked, false);
      assert.equal(dispatchCalls, 0);
    } finally {
      clearTimeout(timer);
      finishCancellation?.();
      await operation;
    }
  }
}
`,
    "utf8",
  );

  await cp(path.join(repositoryRoot, "fixtures", "valid", "tiny-tasks"), path.join(consumerRoot, "valid"), {
    recursive: true,
  });
  await cp(path.join(repositoryRoot, "fixtures", "valid", "tiny-tasks"), path.join(consumerRoot, "valid-ts"), {
    recursive: true,
  });
  await prepareTypeScriptFormFixture(path.join(consumerRoot, "valid-ts"));
  await prepareHonoJsxConsumerFixture(repositoryRoot, path.join(consumerRoot, "valid-jsx"));
  await copyHonoJsxTrial(repositoryRoot, path.join(consumerRoot, "real-rsvp"));
  const guardedRoot = path.join(consumerRoot, "guarded-rsvp");
  await mkdir(guardedRoot);
  for (const file of ["app", "mensor.project.jsonc", "tsconfig.json", "vite.config.ts"]) {
    await cp(path.join(repositoryRoot, "examples/honox-guarded-rsvp", file), path.join(guardedRoot, file), { recursive: true });
  }
  await cp(
    path.join(repositoryRoot, "fixtures", "valid", "hono-static-tasks"),
    path.join(consumerRoot, "valid-hono"),
    { recursive: true },
  );
  await cp(
    path.join(repositoryRoot, "fixtures", "invalid", "form-field-missing"),
    path.join(consumerRoot, "invalid"),
    { recursive: true },
  );

  await runPnpm(["install", "--prefer-offline", "--ignore-scripts"], consumerRoot);
  const rootLicense = await readFile(path.join(repositoryRoot, "LICENSE"), "utf8");
  const readmeMarkers = {
    contract: [
      "# @0disoft/mensor-contract",
      "parseProjectContract",
      "schemas/check-output-v2.schema.json",
      "schemas/check-output-v3.schema.json",
      "parseRuntimeManifest",
    ],
    compiler: [
      "# @0disoft/mensor-compiler",
      "checkProject",
      "compileProject",
      "does not\nexecute project source or configuration",
    ],
    cli: [
      "# @0disoft/mensor-cli",
      "pnpm exec mensor check . --json",
      "pnpm exec mensor check . --sarif",
      "pnpm exec mensor compile . --out .mensor/manifest.json",
      "pnpm exec mensor index-hono-routes . --source src/routes.ts --receiver app",
      "pnpm exec mensor index-ts-forms . --source src/views.ts --tag html",
      "--report-version 3",
    ],
    "reference-runtime": [
      "# @0disoft/mensor-reference-runtime",
      "createReferenceRuntime",
      "actionGuard",
    ],
  };
  for (const packageName of packageNames) {
    const installedPackageRoot = path.join(
      consumerRoot,
      "node_modules",
      "@0disoft",
      `mensor-${packageName}`,
    );
    const packageLicense = await readFile(path.join(installedPackageRoot, "LICENSE"), "utf8");
    assert.equal(packageLicense, rootLicense);
    const packageMetadata = JSON.parse(
      await readFile(path.join(installedPackageRoot, "package.json"), "utf8"),
    );
    assert.notEqual(packageMetadata.private, true);
    assert.deepEqual(packageMetadata.publishConfig, {
      access: "public",
      registry: "https://registry.npmjs.org",
      provenance: true,
    });
    const packageReadme = await readFile(
      path.join(installedPackageRoot, "README.md"),
      "utf8",
    );
    for (const marker of readmeMarkers[packageName]) {
      assert.ok(
        packageReadme.includes(marker),
        `${packageName} package README must contain ${JSON.stringify(marker)}`,
      );
    }
  }
  await run(process.execPath, ["contract-smoke.mjs"], consumerRoot);
  await cp(path.join(repositoryRoot, "fixtures/valid/tiny-tasks"), path.join(consumerRoot, "persistent"), { recursive: true });
  const featurePath = path.join(consumerRoot, "persistent/src/features/tasks/feature.mensor.jsonc");
  const persistent = JSON.parse(await readFile(featurePath, "utf8"));
  persistent.version = 2;
  persistent.actions[0].persistentId = "act_consumer1";
  await writeFile(featurePath, JSON.stringify(persistent));
  const official = path.join(consumerRoot, "node_modules/@0disoft/mensor-cli/dist/src/bin.js");
  const published = await capture(process.execPath, [official, "bundle", "persistent", "--genesis", "--out", "first", "--json"], consumerRoot);
  assert.equal(published.code, 0, published.stdout || published.stderr);
  assert.equal(JSON.parse(published.stdout).scope, "full");
  await writeFile(path.join(consumerRoot, "persistent-smoke.mjs"), `
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { checkRecovery, analyzeHistory, buildRevision, checkProject, composeRevisions, packReview, prepareReview, preparePackedReview } from "@0disoft/mensor-compiler";
import { parseRuntimeManifestV3 } from "@0disoft/mensor-contract";
import { createReferenceRuntime } from "@0disoft/mensor-reference-runtime";
assert.equal((await checkProject({root:"persistent"})).schemaVersion, 4);
const manifest = parseRuntimeManifestV3(await readFile("persistent/first/manifest.json","utf8")).value;
const runtime = createReferenceRuntime({manifest, handlers:{act_consumer1: () => ({kind:"html",body:"ok"})},
  guards:{act_consumer1: () => ({allowed:true})}});
assert.equal(runtime.manifest.actions[0].id,"act_consumer1");
const { writeFile } = await import("node:fs/promises");
const first = {directory:"first",id:"${JSON.parse(published.stdout).id}"};
const second = await buildRevision({root:"persistent",output:"next",parent:first});
await writeFile("persistent/lineage.json",JSON.stringify({schemaVersion:1,chain:[first,{directory:"next",id:second.id}],merges:[]}));
const report = await analyzeHistory("persistent","lineage.json");
assert.equal(report.kind,"action-history");
assert.deepEqual(report.findings,[]);
const part = await buildRevision({root:"persistent",output:"part",parent:first,features:["tasks"]});
await writeFile("persistent/parts.json",JSON.stringify({schemaVersion:1,inventoryId:part.inventoryId,parts:[{directory:"part",id:part.id}]}));
const composition = await composeRevisions("persistent","parts.json","composed");
assert.equal(composition.status,"complete");
assert.equal(composition.releaseId,second.id);
await writeFile("persistent/review.json",JSON.stringify({schemaVersion:1,baseline:first,
  current:{directory:"composed",id:composition.releaseId},policy:part.rules,scope:"tasks",
  atomic:[],history:{known:true,reason:"test",active:[]}}));
const original = await prepareReview("persistent","review.json");
await packReview("persistent","review.json","review.pack");
const packed = await preparePackedReview("persistent","review.pack");
const order = JSON.stringify(original.summary.template);
assert.deepEqual(packed.verify(order),original.verify(order));
const { start, target } = original.summary;
await writeFile("persistent/recovery.json",JSON.stringify({schemaVersion:1,scope:"tasks",policy:part.rules,
  revisions:[first,{directory:"composed",id:second.id}],start:target,target:start,
  absent:{start:[],target:[]},atomic:[],steps:[start.map(row=>row.route)],history:{known:true,reason:"checked",active:[]}}));
const recovery = await checkRecovery("persistent","recovery.json");
assert.equal(recovery.kind,"recovery-check");
assert.equal(recovery.status,"manual");
assert.equal(recovery.checked.length,2);
`);
  await run(process.execPath, ["persistent-smoke.mjs"], consumerRoot);
  await assertInstalledEnumHints(consumerRoot);
  await assertInstalledMissingConfigHints(consumerRoot);

  const valid = await runMensor(consumerRoot, "valid");
  assert.equal(valid.code, 0, valid.stderr);
  assert.equal(JSON.parse(valid.stdout).status, "passed");

  const validV3 = await runMensor(consumerRoot, "valid", [
    "--report-version",
    "3",
  ]);
  assert.equal(validV3.code, 0, validV3.stderr);
  const validV3Report = JSON.parse(validV3.stdout);
  assert.equal(validV3Report.schemaVersion, 3);
  assert.deepEqual(JSON.parse(valid.stdout), validV3Report);
  assert.equal(validV3Report.status, "passed");
  assert.equal(validV3Report.inspection.routes.state, "not-configured");

  const evidence = await capture(process.execPath, [
    path.join(consumerRoot, "node_modules/@0disoft/mensor-cli/dist/src/migration-bin.js"), "snapshot", "valid", "--json",
  ], consumerRoot);
  assert.equal(evidence.code, 0, evidence.stdout || evidence.stderr);
  assert.deepEqual(JSON.parse(evidence.stdout).report, validV3Report);
  await writeFile(path.join(consumerRoot, "baseline.json"), evidence.stdout);
  const comparison = await capture(process.execPath, [
    path.join(consumerRoot, "node_modules/@0disoft/mensor-cli/dist/src/migration-bin.js"),
    "compare", "--baseline", "baseline.json", "--current", "baseline.json", "--json",
  ], consumerRoot);
  assert.equal(comparison.code, 0, comparison.stdout || comparison.stderr);
  assert.deepEqual(JSON.parse(comparison.stdout).changes, []);
  await writeFile(path.join(consumerRoot, "comparison.json"), comparison.stdout);
  const cli = path.join(consumerRoot, "node_modules/@0disoft/mensor-cli/dist/src/migration-bin.js");
  for (let attempt = 0; attempt < 2; attempt++) {
    const cached = await capture(process.execPath, [
      cli, "check", "valid", "--cache-dir", path.join(temporaryRoot, "incremental"), "--verify-cache", "--json",
    ], consumerRoot);
    assert.equal(cached.code, 0, cached.stderr);
    assert.equal(cached.stdout, valid.stdout);
    assert.equal(cached.stderr, "");
  }
  const bundle = await capture(process.execPath, [
    cli, "compile", "valid", "--feature", "tasks", "--out", ".mensor/partial", "--json",
  ], consumerRoot);
  assert.equal(bundle.code, 0, bundle.stdout || bundle.stderr);
  const destination = path.join(consumerRoot, "valid/.mensor/partial");
  assert.equal(await readFile(path.join(destination, "manifest.json"), "utf8"), bundle.stdout);
  assert.equal(JSON.parse(await readFile(path.join(destination, "inclusion.json"), "utf8")).actions.length, 1);
  const deployment = "valid/.mensor/partial/manifest.json";
  const matrix = await capture(process.execPath, [
    cli, "compatibility", "--baseline", deployment, "--current", deployment, "--json",
  ], consumerRoot);
  assert.equal(matrix.code, 2, matrix.stdout || matrix.stderr);
  assert.equal(JSON.parse(matrix.stdout).status, "unknown");
  assert.equal(JSON.parse(matrix.stdout).pairs.length, 4);
  const index = await capture(process.execPath, [cli, "impact-index", "valid", "--json"], consumerRoot);
  assert.equal(index.code, 0, index.stdout || index.stderr);
  await writeFile(path.join(consumerRoot, "impact.json"), index.stdout);
  const rollout = await capture(process.execPath, [
    cli, "rollout", "--baseline", deployment, "--current", deployment,
    "--baseline-index", "impact.json", "--current-index", "impact.json", "--json",
  ], consumerRoot);
  assert.equal(rollout.code, 2, rollout.stdout || rollout.stderr);
  assert.equal(JSON.parse(rollout.stdout).status, "manual");
  assert.deepEqual(JSON.parse(rollout.stdout).forward, []);
  const impact = await capture(process.execPath, [
    cli, "impact", "--baseline", "impact.json", "--current", "impact.json",
    "--file", "src/features/tasks/server/create-task.ts", "--export", "createTask", "--json",
  ], consumerRoot);
  assert.equal(impact.code, 0, impact.stdout || impact.stderr);
  assert.equal(JSON.parse(impact.stdout).summary.affected, 1);
  await writeFile(path.join(consumerRoot, "impact-report.json"), impact.stdout);
  await writeFile(path.join(consumerRoot, "comparison-smoke.mjs"), `
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseImpactIndex, parseImpactReport, parseEvidenceComparison, parseEvidenceSnapshot } from "@0disoft/mensor-contract";
assert.equal(parseEvidenceSnapshot(await readFile("baseline.json", "utf8")).ok, true);
assert.equal(parseEvidenceComparison(await readFile("comparison.json", "utf8")).ok, true);
assert.equal(parseImpactIndex(await readFile("impact.json", "utf8")).ok, true);
assert.equal(parseImpactReport(await readFile("impact-report.json", "utf8")).ok, true);
for (const id of ["impact-index", "impact-report", "evidence-comparison", "evidence-snapshot", "action-renames"]) {
  const schema = id + "-v1.schema.json";
  const url = import.meta.resolve("@0disoft/mensor-contract/schemas/" + schema);
  assert.equal(JSON.parse(await readFile(new URL(url), "utf8")).$id, schema);
}
`);
  await run(process.execPath, ["comparison-smoke.mjs"], consumerRoot);

  const compiledByCli = await runMensorCompile(consumerRoot, "valid");
  assert.equal(compiledByCli.code, 0, compiledByCli.stderr);
  const compiledManifestText = await readFile(
    path.join(consumerRoot, "valid", ".mensor", "manifest.json"),
    "utf8",
  );
  assert.equal(compiledManifestText, compiledByCli.stdout);
  assert.equal(JSON.parse(compiledManifestText).manifestVersion, 2);

  const honoIndex = await runMensorHonoIndex(consumerRoot);
  assert.equal(honoIndex.code, 0, honoIndex.stderr);
  const honoIndexValue = JSON.parse(honoIndex.stdout);
  assert.equal(honoIndexValue.producer.name, "mensor-hono-route-indexer");
  assert.deepEqual(
    honoIndexValue.routes.map(({ method, path: routePath }) => [method, routePath]),
    [["GET", "/tasks"], ["POST", "/tasks"]],
  );

  const formIndex = await runMensorTypeScriptFormIndex(consumerRoot);
  assert.equal(formIndex.code, 0, formIndex.stderr);
  assert.equal(JSON.parse(formIndex.stdout).producer.name, "mensor-typescript-template-form-indexer");
  const typedProject = await runMensor(consumerRoot, "valid-ts", [
    "--report-version",
    "3",
  ]);
  assert.equal(typedProject.code, 0, typedProject.stderr);
  assert.equal(JSON.parse(typedProject.stdout).inspection.forms.basis, "form-index");

  for (const file of ["mensor.project.jsonc", "src/features/tasks/feature.mensor.jsonc", "src/features/tasks/server/create-task.ts", "src/features/tasks/views/index.html"]) {
    const target = path.join(consumerRoot, "valid", file);
    const original = await readFile(target);
    const refused = await runMensorCompile(consumerRoot, "valid", file);
    assert.equal(refused.code, 2, refused.stdout || refused.stderr);
    assert.equal(JSON.parse(refused.stdout).failure.code, "cli.usage_invalid");
    assert.deepEqual(await readFile(target), original);
  }
  for (const [fixture, source, invoke] of [
    ["valid-hono", "src/features/tasks/routes/tasks.mjs", runMensorHonoIndex],
    ["valid-ts", "src/features/tasks/views/index.ts", runMensorTypeScriptFormIndex],
  ]) {
    const target = path.join(consumerRoot, fixture, source);
    const original = await readFile(target);
    const refused = await invoke(consumerRoot, ["--out", source]);
    assert.equal(refused.code, 2, refused.stdout || refused.stderr);
    assert.deepEqual(await readFile(target), original);
  }

  const jsxIndex = await runMensorJsxIndex(consumerRoot, "valid-jsx");
  assert.equal(jsxIndex.code, 0, jsxIndex.stdout || jsxIndex.stderr);
  assert.equal(JSON.parse(jsxIndex.stdout).producer.name, "mensor/hono-jsx");
  assert.equal(await readFile(path.join(consumerRoot, "valid-jsx/mensor.form-index.json"), "utf8"), jsxIndex.stdout);
  const jsxChecked = await runMensor(consumerRoot, "valid-jsx", ["--report-version", "3"]);
  assert.equal(jsxChecked.code, 0, jsxChecked.stdout || jsxChecked.stderr);
  assert.equal(JSON.parse(jsxChecked.stdout).inspection.forms.basis, "form-index");
  const jsxConfig = path.join(consumerRoot, "valid-jsx/tsconfig.json");
  await writeFile(jsxConfig, await readFile(jsxConfig, "utf8") + "\n");
  const staleJsx = await runMensor(consumerRoot, "valid-jsx");
  assert.equal(staleJsx.code, 2, staleJsx.stdout);
  assert.equal(JSON.parse(staleJsx.stdout).failure.code, "form_index.digest_mismatch");
  const jsxSource = path.join(consumerRoot, "valid-jsx/app/routes/index.tsx");
  await writeFile(jsxSource, (await readFile(jsxSource, "utf8")).replace('name="title"', 'name="other"'));
  assert.equal((await runMensorJsxIndex(consumerRoot, "valid-jsx")).code, 0);
  const driftedJsx = await runMensor(consumerRoot, "valid-jsx");
  assert.equal(driftedJsx.code, 1, driftedJsx.stdout);
  assert.ok(JSON.parse(driftedJsx.stdout).diagnostics.some((item) => item.code === "form.field_missing"));
  const guardedIndex = await runMensorJsxIndex(consumerRoot, "guarded-rsvp", "app/routes/rsvp.tsx");
  assert.equal(guardedIndex.code, 0, guardedIndex.stdout);
  const guardedCheck = await runMensor(consumerRoot, "guarded-rsvp", ["--report-version", "3"]);
  assert.equal(guardedCheck.code, 0, guardedCheck.stdout);
  assert.deepEqual(JSON.parse(guardedCheck.stdout).inspection.forms, { state: "checked", basis: "form-index" });
  const guardedSource = path.join(guardedRoot, "app/routes/rsvp.tsx");
  await writeFile(guardedSource, (await readFile(guardedSource, "utf8")).replace('name="email"', 'name="contact"'));
  const guardedStale = await runMensor(consumerRoot, "guarded-rsvp");
  assert.equal(guardedStale.code, 2, guardedStale.stdout);
  assert.equal(JSON.parse(guardedStale.stdout).failure.code, "form_index.digest_mismatch");
  assert.equal((await runMensorJsxIndex(consumerRoot, "guarded-rsvp", "app/routes/rsvp.tsx")).code, 0);
  const guardedDrift = await runMensor(consumerRoot, "guarded-rsvp");
  assert.equal(guardedDrift.code, 1, guardedDrift.stdout);
  assert.ok(JSON.parse(guardedDrift.stdout).diagnostics.some((entry) => entry.code === "form.field_missing" && entry.facts.fieldName === "email"));
  const rsvp = await runMensorJsxIndex(consumerRoot, "real-rsvp", "app/routes/rsvp.tsx");
  assert.equal(rsvp.code, 0, rsvp.stdout);
  const rsvpDocument = JSON.parse(rsvp.stdout).documents.find((entry) => entry.path === "app/routes/rsvp.tsx");
  assert.equal(rsvpDocument.inspection.state, "incomplete");
  assert.equal(rsvpDocument.inspection.reason, "repeated-generation");
  assert.deepEqual(rsvpDocument.forms, []);

  const invalid = await runMensor(consumerRoot, "invalid");
  assert.equal(invalid.code, 1, invalid.stderr);
  const invalidReport = JSON.parse(invalid.stdout);
  assert.equal(invalidReport.status, "failed");
  assert.deepEqual(
    invalidReport.diagnostics.map((diagnostic) => diagnostic.code),
    ["form.field_missing"],
  );
  const invalidSarif = await runMensorSarif(consumerRoot, "invalid");
  assert.equal(invalidSarif.code, 1, invalidSarif.stderr);
  const invalidSarifValue = JSON.parse(invalidSarif.stdout);
  assert.equal(invalidSarifValue.version, "2.1.0");
  assert.deepEqual(
    invalidSarifValue.runs[0].results.map((result) => result.ruleId),
    ["form.field_missing"],
  );

  const invalidV3 = await runMensor(consumerRoot, "invalid", [
    "--report-version=3",
  ]);
  assert.equal(invalidV3.code, 1, invalidV3.stderr);
  const invalidV3Report = JSON.parse(invalidV3.stdout);
  assert.equal(invalidV3Report.schemaVersion, 3);
  assert.equal(invalidV3Report.status, "failed");
  assert.equal(invalidV3Report.inspection.forms.state, "checked");
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}

async function assertBuildOutputMatchesSource(packageName) {
  const packageRoot = path.join(repositoryRoot, "packages", packageName);
  const sourceFiles = (await listFiles(path.join(packageRoot, "src")))
    .filter((file) => file.endsWith(".ts"));
  const expected = new Set(sourceFiles.flatMap((file) => {
    const stem = file.slice(0, -3);
    return [
      `${stem}.d.ts`,
      `${stem}.d.ts.map`,
      `${stem}.js`,
      `${stem}.js.map`,
    ];
  }));
  const actual = new Set(await listFiles(path.join(packageRoot, "dist", "src")));
  assert.deepEqual(
    [...actual].sort(),
    [...expected].sort(),
    `${packageName} build output must exactly match its source graph`,
  );
  if (packageName === "contract") {
    const expectedSpecs = (await listFiles(path.join(packageRoot, "spec")))
      .filter((file) => file.endsWith(".json"))
      .sort();
    const actualSpecs = (await listFiles(path.join(packageRoot, "dist", "spec")))
      .filter((file) => file.endsWith(".json"))
      .sort();
    assert.deepEqual(actualSpecs, expectedSpecs, "contract schema output must match source specs");
  }
}

async function listFiles(root, relativeDirectory = "") {
  const directory = path.join(root, ...relativeDirectory.split("/").filter(Boolean));
  const entries = (await readdir(directory, { withFileTypes: true }))
    .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  const files = [];
  for (const entry of entries) {
    const relativePath = relativeDirectory.length === 0
      ? entry.name
      : `${relativeDirectory}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...await listFiles(root, relativePath));
    } else if (entry.isFile()) {
      files.push(relativePath);
    }
  }
  return files;
}

async function assertInstalledEnumHints(cwd) {
  const root = path.join(cwd, "invalid-enum");
  await cp(path.join(cwd, "valid"), root, { recursive: true });
  const file = path.join(root, "src/features/tasks/feature.mensor.jsonc");
  const contract = JSON.parse(await readFile(file, "utf8"));
  contract.actions[0].input.formCodec.bindings[0].decode = {
    kind: "enum", values: ["yes", "no"], trim: true, empty: "reject",
  };
  await writeFile(file, `${JSON.stringify(contract)}\n`, "utf8");
  const human = await capture(pnpmExecutable ? pnpmEntrypoint : process.execPath,
    [...(pnpmExecutable ? [] : [pnpmEntrypoint]), "exec", "mensor", "migration-v1", "check", "invalid-enum"], cwd);
  assert.equal(human.code, 2, human.stdout || human.stderr);
  assert.equal(human.stdout, "");
  const expectedHint = '  hint: /actions/0/input/formCodec/bindings/0/decode: ' +
    'enum decoders accept only "kind" and "values"; "trim" and "empty" are text-decoder options.\n';
  const metadata = JSON.parse(await readFile(
    path.join(cwd, "node_modules/@0disoft/mensor-cli/package.json"), "utf8"));
  let originalFailure;
  for (const schemaVersion of [3]) {
    const result = await runMensor(cwd, "invalid-enum", ["--report-version", String(schemaVersion)]);
    assert.equal(result.code, 2, result.stdout || result.stderr);
    assert.equal(result.stderr, "");
    const envelope = JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(envelope), ["schemaVersion", "producer", "status", "failure"]);
    assert.equal(envelope.schemaVersion, schemaVersion);
    assert.deepEqual(envelope.producer, { name: "mensor", version: metadata.version });
    assert.equal(envelope.status, "error");
    assert.equal(envelope.failure.code, "contract.invalid");
    assert.ok(envelope.failure.issues.length > 0);
    assert.equal(human.stderr, `mensor: contract.invalid: ${envelope.failure.message}\n${expectedHint}`);
    if (originalFailure) assert.deepEqual(envelope.failure, originalFailure);
    originalFailure = envelope.failure;
    assert.equal(result.stdout, `${JSON.stringify(envelope, null, 2)}\n`);
    assert.equal(result.stdout.includes("hint:"), false);
  }
  process.stdout.write(`Installed CLI ${metadata.version}: enum human hint and JSON v3 passed.\n`);
}

async function assertInstalledMissingConfigHints(cwd) {
  const fixture = "missing-config";
  const root = path.join(cwd, fixture);
  await mkdir(root);
  const metadata = JSON.parse(await readFile(
    path.join(cwd, "node_modules/@0disoft/mensor-cli/package.json"), "utf8"));
  for (const config of [undefined, "custom.jsonc", "settings/custom.jsonc"]) {
    const flags = config === undefined ? [] : ["--config", config];
    let originalFailure;
    for (const schemaVersion of [3]) {
      const result = await runMensor(cwd, fixture, [...flags, "--report-version", String(schemaVersion)]);
      assert.equal(result.code, 3, result.stdout || result.stderr);
      assert.equal(result.stderr, "");
      const envelope = JSON.parse(result.stdout);
      assert.deepEqual(Object.keys(envelope), ["schemaVersion", "producer", "status", "failure"]);
      assert.equal(envelope.schemaVersion, schemaVersion);
      assert.deepEqual(envelope.producer, { name: "mensor", version: metadata.version });
      assert.equal(envelope.status, "error");
      assert.equal(envelope.failure.kind, "filesystem");
      assert.equal(envelope.failure.code, "path.missing");
      assert.equal(envelope.failure.file, config === "settings/custom.jsonc" ? "settings" : config ?? "mensor.project.jsonc");
      if (originalFailure) assert.deepEqual(envelope.failure, originalFailure);
      originalFailure = envelope.failure;
      assert.equal(result.stdout, `${JSON.stringify(envelope, null, 2)}\n`);
      assert.equal(result.stdout.includes("hint:"), false);
    }
    for (const command of ["check", "compile"]) {
      const human = await capture(pnpmExecutable ? pnpmEntrypoint : process.execPath,
        [...(pnpmExecutable ? [] : [pnpmEntrypoint]), "exec", "mensor", "migration-v1", command, fixture, ...flags], cwd);
      assert.equal(human.code, 3, human.stdout || human.stderr);
      assert.equal(human.stdout, "");
      assert.ok(human.stderr.startsWith(`mensor: path.missing: ${originalFailure.message}\n`));
      assert.ok(human.stderr.includes(`  hint: Project contract ${JSON.stringify(config ?? "mensor.project.jsonc")}`));
      assert.match(human.stderr, /select the correct root or --config path/u);
      assert.match(human.stderr, /Installing Mensor does not create contract files/u);
      assert.deepEqual(await readdir(root), []);
    }
  }
  process.stdout.write(`Installed CLI ${metadata.version}: missing config hints, JSON v3 and no writes passed.\n`);
}

async function runMensor(cwd, fixture, extraArgs = []) {
  return capture(
    pnpmExecutable ? pnpmEntrypoint : process.execPath,
    [
      ...(pnpmExecutable ? [] : [pnpmEntrypoint]),
      "exec",
      "mensor", "migration-v1",
      "check",
      fixture,
      "--json",
      ...extraArgs,
    ],
    cwd,
  );
}

async function runMensorSarif(cwd, fixture) {
  return capture(
    pnpmExecutable ? pnpmEntrypoint : process.execPath,
    [
      ...(pnpmExecutable ? [] : [pnpmEntrypoint]),
      "exec",
      "mensor", "migration-v1",
      "check",
      fixture,
      "--sarif",
    ],
    cwd,
  );
}

async function runMensorCompile(cwd, fixture, output = ".mensor/manifest.json") {
  return capture(
    pnpmExecutable ? pnpmEntrypoint : process.execPath,
    [
      ...(pnpmExecutable ? [] : [pnpmEntrypoint]),
      "exec",
      "mensor", "migration-v1",
      "compile",
      fixture,
      "--out",
      output,
      "--json",
    ],
    cwd,
  );
}

async function runMensorHonoIndex(cwd, extraArgs = []) {
  return capture(
    pnpmExecutable ? pnpmEntrypoint : process.execPath,
    [
      ...(pnpmExecutable ? [] : [pnpmEntrypoint]),
      "exec",
      "mensor", "migration-v1",
      "index-hono-routes",
      "valid-hono",
      "--source",
      "src/features/tasks/routes/tasks.mjs",
      "--receiver",
      "app",
      "--json",
      ...extraArgs,
    ],
    cwd,
  );
}

async function runMensorTypeScriptFormIndex(cwd, extraArgs = []) {
  return capture(
    pnpmExecutable ? pnpmEntrypoint : process.execPath,
    [
      ...(pnpmExecutable ? [] : [pnpmEntrypoint]),
      "exec",
      "mensor", "migration-v1",
      "index-ts-forms",
      "valid-ts",
      "--source",
      "src/features/tasks/views/index.ts",
      "--tag",
      "html",
      "--json",
      ...extraArgs,
    ],
    cwd,
  );
}

async function prepareTypeScriptFormFixture(root) {
  const projectPath = path.join(root, "mensor.project.jsonc");
  const featurePath = path.join(root, "src", "features", "tasks", "feature.mensor.jsonc");
  const htmlPath = path.join(root, "src", "features", "tasks", "views", "index.html");
  const sourcePath = path.join(root, "src", "features", "tasks", "views", "index.ts");
  const html = (await readFile(htmlPath, "utf8")).replace('<form ', '<form action="/tasks" ');
  await rename(htmlPath, sourcePath);
  await writeFile(sourcePath, `export const view = html\`${html}\`;\n`, "utf8");
  const project = JSON.parse(await readFile(projectPath, "utf8"));
  project.formIndex = "mensor.form-index.json";
  await writeFile(projectPath, `${JSON.stringify(project, null, 2)}\n`, "utf8");
  const feature = JSON.parse(await readFile(featurePath, "utf8"));
  feature.actions[0].form.template = "views/index.ts";
  delete feature.actions[0].form.documentPath;
  await writeFile(featurePath, `${JSON.stringify(feature, null, 2)}\n`, "utf8");
}

async function runMensorJsxIndex(cwd, fixture, source = "app/routes/index.tsx") {
  return capture(pnpmExecutable ? pnpmEntrypoint : process.execPath, [
    ...(pnpmExecutable ? [] : [pnpmEntrypoint]), "exec", "mensor", "migration-v1", "index-hono-jsx-forms", fixture,
    "--source", source, "--renderer", "app/routes/_renderer.tsx", "--jsx-config", "tsconfig.json",
    "--build-config", "vite.config.ts", "--json",
  ], cwd);
}

function tarballDependency(tarball) {
  return `file:${path.relative(consumerRoot, tarball).split(path.sep).join("/")}`;
}

async function runPnpm(args, cwd) {
  return run(
    pnpmExecutable ? pnpmEntrypoint : process.execPath,
    [...(pnpmExecutable ? [] : [pnpmEntrypoint]), ...args],
    cwd,
  );
}

async function run(command, args, cwd) {
  const result = await capture(command, args, cwd);
  if (result.code !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with ${result.code}\n${result.stdout}${result.stderr}`,
    );
  }
}

async function capture(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, CI: "1" },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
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
    child.once("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}
