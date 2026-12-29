import { checkPersistentConsumer } from "./lib/persistent-consumer.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isPackageManagerExecutable } from "./lib/package-manager-entrypoint.mjs";
import { prepareHonoJsxConsumerFixture } from "./lib/hono-jsx-consumer-fixture.mjs";

const registry = "https://registry.npmjs.org/";
const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const workspace = JSON.parse(
  await readFile(path.join(repositoryRoot, "package.json"), "utf8"),
);
const version = workspace.version;
const packageNames = [
  "@0disoft/mensor-contract",
  "@0disoft/mensor-compiler",
  "@0disoft/mensor-cli",
  "@0disoft/mensor-reference-runtime",
];
const packageManagerEntrypoint = process.env.npm_execpath;

if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
  throw new Error("The workspace version must be strict semver.");
}
if (
  packageManagerEntrypoint === undefined ||
  packageManagerEntrypoint.length === 0
) {
  throw new Error("Registry smoke must be run through the configured pnpm script.");
}

const packageManagerIsExecutable = isPackageManagerExecutable(packageManagerEntrypoint);
const temporaryRoot = await mkdtemp(
  path.join(tmpdir(), "mensor-registry-smoke-"),
);
const consumerRoot = path.join(temporaryRoot, "consumer");
const storeRoot = path.join(temporaryRoot, "pnpm-store");
const npmUserConfig = path.join(temporaryRoot, "empty.npmrc");

try {
  await mkdir(consumerRoot, { recursive: true });
  await writeFile(npmUserConfig, "", "utf8");
  await writeFile(
    path.join(consumerRoot, "package.json"),
    `${JSON.stringify(
      {
        name: "mensor-registry-smoke-consumer",
        private: true,
        type: "module",
        packageManager: workspace.packageManager,
        dependencies: Object.fromEntries(
          packageNames.map((packageName) => [packageName, version]),
        ),
        pnpm: {
          overrides: Object.fromEntries(
            packageNames.map((packageName) => [packageName, version]),
          ),
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  await writeFile(
    path.join(consumerRoot, "pnpm-workspace.yaml"),
    'packages:\n  - "."\n',
    "utf8",
  );
  await writeFile(
    path.join(consumerRoot, "contract-smoke.mjs"),
    `import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseCheckOutputV2, parseRouteIndex, serializeRouteIndex } from "@0disoft/mensor-contract";
import { formatDiagnosticReportSarif } from "@0disoft/mensor-cli/migration-v1";
import { createReferenceRuntime } from "@0disoft/mensor-reference-runtime/migration-v1";
import { extractHonoJsxFormDocument } from "@0disoft/mensor-compiler/hono-jsx";

const jsx = extractHonoJsxFormDocument("view.tsx", 'const view = <><h1>Smoke</h1><form id="smoke" /></>;');
assert.equal(jsx.inspection.state, "complete");
assert.equal(jsx.forms[0].identity.value, "smoke");

const text = serializeRouteIndex({
  schemaVersion: 1,
  producer: { name: "registry-smoke", version: "1.0.0" },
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
assert.equal(parseCheckOutputV2(JSON.stringify({
  schemaVersion: 2,
  producer: { name: "mensor", version: "${version}" },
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
assert.equal(JSON.parse(formatDiagnosticReportSarif({
  schemaVersion: 1,
  producer: { name: "mensor", version: "${version}" },
  status: "passed",
  diagnostics: [],
  summary: { errorCount: 0, warningCount: 0 }
})).version, "2.1.0");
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
const checkOutputSchemaUrl = import.meta.resolve(
  "@0disoft/mensor-contract/schemas/check-output-v2.schema.json"
);
const checkOutputSchema = JSON.parse(
  await readFile(new URL(checkOutputSchemaUrl), "utf8")
);
assert.equal(checkOutputSchema.$id, "check-output-v2.schema.json");
const runtime = createReferenceRuntime({
  manifest: {
    manifestVersion: 2,
    analysisId: "sha256:" + "0".repeat(64),
    producer: { name: "registry-smoke", version: "${version}" },
    pages: [{ id: JSON.stringify(["page","/smoke"]), method: "GET", path: "/smoke", html: "ok\\n" }],
    actions: []
  },
  handlers: {}
});
const response = await runtime.handle(new Request("https://example.test/smoke"));
assert.equal(response.status, 200);
assert.equal(await response.text(), "ok\\n");
`,
    "utf8",
  );

  await cp(
    path.join(repositoryRoot, "fixtures", "valid", "tiny-tasks"),
    path.join(consumerRoot, "valid"),
    { recursive: true },
  );
  await cp(
    path.join(repositoryRoot, "fixtures", "valid", "tiny-tasks"),
    path.join(consumerRoot, "valid-ts"),
    { recursive: true },
  );
  await prepareTypeScriptFormFixture(path.join(consumerRoot, "valid-ts"));
  await prepareHonoJsxConsumerFixture(repositoryRoot, path.join(consumerRoot, "valid-jsx"));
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

  await runPackageManager(
    [
      "install",
      "--ignore-scripts",
      "--lockfile=false",
      `--registry=${registry}`,
      `--store-dir=${storeRoot}`,
    ],
    consumerRoot,
  );

  const rootLicense = await readFile(path.join(repositoryRoot, "LICENSE"), "utf8");
  const packages = [];
  for (const packageName of packageNames) {
    const installedPackageRoot = path.join(
      consumerRoot,
      "node_modules",
      ...packageName.split("/"),
    );
    const packageLink = await lstat(installedPackageRoot);
    assert.equal(
      packageLink.isSymbolicLink() || packageLink.isDirectory(),
      true,
      `${packageName} must be installed in the isolated consumer`,
    );
    const installedRealPath = await realpath(installedPackageRoot);
    assert.equal(
      isWithin(temporaryRoot, installedRealPath),
      true,
      `${packageName} must not resolve into the source repository`,
    );
    const packageMetadata = JSON.parse(
      await readFile(path.join(installedPackageRoot, "package.json"), "utf8"),
    );
    assert.equal(packageMetadata.name, packageName);
    assert.equal(packageMetadata.version, version);
    assert.notEqual(packageMetadata.private, true);
    assert.equal(
      await readFile(path.join(installedPackageRoot, "LICENSE"), "utf8"),
      rootLicense,
    );
    packages.push({ name: packageName, version: packageMetadata.version });
  }

  await run(process.execPath, ["contract-smoke.mjs"], consumerRoot);
  await checkPersistentConsumer(repositoryRoot, consumerRoot, run, capture);
  const cliEntrypoint = path.join(
    consumerRoot,
    "node_modules",
    "@0disoft",
    "mensor-cli",
    "dist",
    "src",
    "migration-bin.js",
  );
  const valid = await capture(
    process.execPath,
    [cliEntrypoint, "check", "valid", "--json"],
    consumerRoot,
  );
  assert.equal(valid.code, 0, valid.stderr);
  assert.equal(JSON.parse(valid.stdout).status, "passed");

  const validV3 = await capture(
    process.execPath,
    [cliEntrypoint, "check", "valid", "--json", "--report-version", "3"],
    consumerRoot,
  );
  assert.equal(validV3.code, 0, validV3.stderr);
  const validV3Report = JSON.parse(validV3.stdout);
  assert.equal(validV3Report.schemaVersion, 3);
  assert.deepEqual(JSON.parse(valid.stdout), validV3Report);
  assert.equal(validV3Report.inspection.routes.state, "not-configured");

  const compiled = await capture(
    process.execPath,
    [cliEntrypoint, "compile", "valid", "--out", ".mensor/manifest.json", "--json"],
    consumerRoot,
  );
  assert.equal(compiled.code, 0, compiled.stderr);
  const compiledManifestText = await readFile(
    path.join(consumerRoot, "valid", ".mensor", "manifest.json"),
    "utf8",
  );
  assert.equal(compiledManifestText, compiled.stdout);
  assert.equal(JSON.parse(compiledManifestText).manifestVersion, 2);

  const honoIndex = await capture(
    process.execPath,
    [
      cliEntrypoint,
      "index-hono-routes",
      "valid-hono",
      "--source",
      "src/features/tasks/routes/tasks.mjs",
      "--receiver",
      "app",
      "--json",
    ],
    consumerRoot,
  );
  assert.equal(honoIndex.code, 0, honoIndex.stderr);
  assert.equal(JSON.parse(honoIndex.stdout).producer.name, "mensor-hono-route-indexer");

  const formIndex = await capture(
    process.execPath,
    [
      cliEntrypoint,
      "index-ts-forms",
      "valid-ts",
      "--source",
      "src/features/tasks/views/index.ts",
      "--tag",
      "html",
      "--json",
    ],
    consumerRoot,
  );
  assert.equal(formIndex.code, 0, formIndex.stderr);
  assert.equal(JSON.parse(formIndex.stdout).producer.name, "mensor-typescript-template-form-indexer");
  const typedProject = await capture(
    process.execPath,
    [cliEntrypoint, "check", "valid-ts", "--json", "--report-version", "3"],
    consumerRoot,
  );
  assert.equal(typedProject.code, 0, typedProject.stderr);
  assert.equal(JSON.parse(typedProject.stdout).inspection.forms.basis, "form-index");

  const indexJsx = (fixture, source) => capture(process.execPath, [
    cliEntrypoint, "index-hono-jsx-forms", fixture, "--source", source,
    "--renderer", "app/routes/_renderer.tsx", "--jsx-config", "tsconfig.json",
    "--build-config", "vite.config.ts", "--json",
  ], consumerRoot);
  const checkJsx = (fixture) => capture(process.execPath, [
    cliEntrypoint, "check", fixture, "--json", "--report-version", "3",
  ], consumerRoot);
  for (const [fixture, source, field] of [
    ["valid-jsx", "app/routes/index.tsx", "title"],
    ["guarded-rsvp", "app/routes/rsvp.tsx", "email"],
  ]) {
    const indexed = await indexJsx(fixture, source);
    assert.equal(indexed.code, 0, indexed.stdout || indexed.stderr);
    assert.equal(JSON.parse(indexed.stdout).producer.name, "mensor/hono-jsx");
    assert.equal(await readFile(path.join(consumerRoot, fixture, "mensor.form-index.json"), "utf8"), indexed.stdout);
    const checked = await checkJsx(fixture);
    assert.equal(checked.code, 0, checked.stdout || checked.stderr);
    assert.deepEqual(JSON.parse(checked.stdout).inspection.forms, { state: "checked", basis: "form-index" });
    const config = path.join(consumerRoot, fixture, "tsconfig.json");
    await writeFile(config, await readFile(config, "utf8") + "\n");
    const staleConfig = await checkJsx(fixture);
    assert.equal(staleConfig.code, 2, staleConfig.stdout || staleConfig.stderr);
    assert.equal(JSON.parse(staleConfig.stdout).failure.code, "form_index.digest_mismatch");
    const refreshed = await indexJsx(fixture, source);
    assert.equal(refreshed.code, 0, refreshed.stdout || refreshed.stderr);
    const sourcePath = path.join(consumerRoot, fixture, source);
    const original = await readFile(sourcePath, "utf8");
    const mutated = original.replace(`name="${field}"`, 'name="other"');
    assert.notEqual(mutated, original, `${fixture} field mutation must apply`);
    await writeFile(sourcePath, mutated);
    const staleSource = await checkJsx(fixture);
    assert.equal(staleSource.code, 2, staleSource.stdout || staleSource.stderr);
    assert.equal(JSON.parse(staleSource.stdout).failure.code, "form_index.digest_mismatch");
    const regenerated = await indexJsx(fixture, source);
    assert.equal(regenerated.code, 0, regenerated.stdout || regenerated.stderr);
    const drifted = await checkJsx(fixture);
    assert.equal(drifted.code, 1, drifted.stdout || drifted.stderr);
    assert.ok(JSON.parse(drifted.stdout).diagnostics.some(
      (entry) => entry.code === "form.field_missing" && entry.facts.fieldName === field,
    ));
  }

  const invalid = await capture(
    process.execPath,
    [cliEntrypoint, "check", "invalid", "--json"],
    consumerRoot,
  );
  assert.equal(invalid.code, 1, invalid.stderr);
  const invalidReport = JSON.parse(invalid.stdout);
  assert.equal(invalidReport.status, "failed");
  assert.deepEqual(
    invalidReport.diagnostics.map((diagnostic) => diagnostic.code),
    ["form.field_missing"],
  );
  const invalidSarif = await capture(
    process.execPath,
    [cliEntrypoint, "check", "invalid", "--sarif"],
    consumerRoot,
  );
  assert.equal(invalidSarif.code, 1, invalidSarif.stderr);
  assert.deepEqual(
    JSON.parse(invalidSarif.stdout).runs[0].results.map((result) => result.ruleId),
    ["form.field_missing"],
  );

  const invalidV3 = await capture(
    process.execPath,
    [cliEntrypoint, "check", "invalid", "--json", "--report-version=3"],
    consumerRoot,
  );
  assert.equal(invalidV3.code, 1, invalidV3.stderr);
  const invalidV3Report = JSON.parse(invalidV3.stdout);
  assert.equal(invalidV3Report.schemaVersion, 3);
  assert.equal(invalidV3Report.inspection.forms.state, "checked");

  process.stdout.write(
    `${JSON.stringify(
      {
        schemaVersion: 1,
        kind: "public-registry-consumer-smoke",
        registry,
        packages,
        contractImport: "passed",
        compileArtifactStatus: "passed",
        honoRouteIndexStatus: "passed",
        typescriptFormIndexStatus: "passed",
        jsxPublicImportStatus: "passed",
        jsxFormIndexStatus: "passed",
        guardedRsvpFormIndexStatus: "passed",
        jsxStaleEvidenceStatus: "passed",
        jsxRegeneratedFieldDriftStatus: "passed",
        sarifStatus: "passed",
        validProjectStatus: "passed",
        invalidProjectStatus: "failed",
        invalidDiagnosticCodes: ["form.field_missing"],
      },
      null,
      2,
    )}\n`,
  );
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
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

function isWithin(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

async function runPackageManager(args, cwd) {
  return run(
    packageManagerIsExecutable ? packageManagerEntrypoint : process.execPath,
    [
      ...(packageManagerIsExecutable ? [] : [packageManagerEntrypoint]),
      ...args,
    ],
    cwd,
  );
}

async function run(command, args, cwd) {
  const result = await capture(command, args, cwd);
  if (result.code !== 0) {
    throw new Error(
      `${path.basename(command)} failed with exit code ${result.code}.\n` +
        `${result.stdout}${result.stderr}`,
    );
  }
}

async function capture(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: {
        ...process.env,
        CI: "1",
        NPM_CONFIG_USERCONFIG: npmUserConfig,
      },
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
