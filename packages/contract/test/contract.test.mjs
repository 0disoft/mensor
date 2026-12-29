import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { compareText } from "../dist/src/compare.js";
import { schemaIssues } from "../dist/src/schemas.js";
import {
  isJsonValue,
  parseCheckOutputV2,
  parseDiagnosticReport,
  parseDiagnosticReportV2,
  parseFeatureContract,
  parseFormIndex,
  parseJsonc,
  parseProjectContract,
  parseProjectContractV2,
  parseRouteIndex,
  parseRuntimeManifest,
  serializeRouteIndex,
  serializeFormIndex,
  serializeRuntimeManifest,
} from "@0disoft/mensor-contract";

const fixtureRoot = new URL("../../../fixtures/", import.meta.url);
const contractFixtureRoot = new URL("./fixtures/", import.meta.url);
const authoringRoot = new URL("../../../docs/authoring/rsvp/", import.meta.url);

test("orders canonical text by code unit instead of process locale", () => {
  assert.deepEqual(["ä", "a", "z"].sort(compareText), ["a", "z", "ä"]);

  const validator = Object.assign(() => true, {
    errors: [schemaError("/ä"), schemaError("/a"), schemaError("/z")],
  });

  assert.deepEqual(
    schemaIssues(validator).map((issue) => issue.instancePath),
    ["/a", "/z", "/ä"],
  );
});

test("parses the valid project, feature, and report fixtures", async () => {
  const project = parseProjectContractV2(
    await fixtureText("valid/tiny-tasks/mensor.project.jsonc"),
  );
  const feature = parseFeatureContract(
    await fixtureText(
      "valid/tiny-tasks/src/features/tasks/feature.mensor.jsonc",
    ),
  );
  const report = parseDiagnosticReport(
    await fixtureText("valid/tiny-tasks/expected-report.json"),
  );

  assert.equal(project.ok, true);
  assert.equal(feature.ok, true);
  assert.equal(report.ok, true);
});

test("parses the maintained canonical RSVP authoring contracts", async () => {
  const archived = parseProjectContract(
    await readFile(new URL("mensor.project-v1.jsonc", authoringRoot), "utf8"),
  );
  assert.equal(archived.ok, true);
  const project = parseProjectContractV2(
    await readFile(new URL("mensor.project.jsonc", authoringRoot), "utf8"),
  );
  const feature = parseFeatureContract(
    await readFile(new URL("feature.mensor.jsonc", authoringRoot), "utf8"),
  );

  assert.equal(project.ok, true);
  assert.equal(project.value.deployment, "manifest");
  assert.equal(feature.ok, true);
});

test("rejects documented near-miss feature contract shapes", async () => {
  const source = parseJsonc(
    await readFile(new URL("feature.mensor.jsonc", authoringRoot), "utf8"),
  );
  assert.equal(source.ok, true);
  if (!source.ok) return;

  const wrongFeature = structuredClone(source.value);
  delete wrongFeature.feature;
  wrongFeature.id = "rsvp";

  const wrongRoute = structuredClone(source.value);
  const action = wrongRoute.actions[0];
  action.method = action.route.method;
  action.path = action.route.path;
  delete action.route;

  const wrongSchemaVocabulary = structuredClone(source.value);
  wrongSchemaVocabulary.actions[0].input.schema = {
    type: "object",
    properties: {},
    required: [],
  };

  const wrongBindings = structuredClone(source.value);
  wrongBindings.actions[0].input.formCodec.bindings = { name: "name" };

  for (const value of [
    wrongFeature,
    wrongRoute,
    wrongSchemaVocabulary,
    wrongBindings,
  ]) {
    const result = parseFeatureContract(JSON.stringify(value));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(result.issues.every((issue) => issue.code === "schema.violation"));
    }
  }
});

test("accepts comments but rejects trailing commas", () => {
  const withComment = parseJsonc('{\n  // owner\n  "value": 1\n}\n');
  const withTrailingComma = parseJsonc('{\n  "value": 1,\n}\n');

  assert.equal(withComment.ok, true);
  assert.equal(withTrailingComma.ok, false);
  if (!withTrailingComma.ok) {
    assert.equal(withTrailingComma.issues.length, 1);
    assert.deepEqual(
      withTrailingComma.issues.map((issue) => issue.code),
      ["jsonc.syntax"],
    );
  }
});

test("rejects duplicate keys at every object depth", () => {
  const result = parseJsonc(
    '{"version":1,"nested":{"id":"first","id":"second"}}',
  );

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(
      result.issues.map((issue) => issue.code),
      ["jsonc.duplicate_key"],
    );
    assert.match(result.issues[0].message, /"id"/u);
  }
});

test("walks deeply nested JSON values without exhausting the call stack", () => {
  const acceptedDepth = 1_000;
  const accepted = parseJsonc(
    `${"[".repeat(acceptedDepth)}null${"]".repeat(acceptedDepth)}`,
  );
  assert.equal(accepted.ok, true);

  const rejectedDepth = 3_000;
  const rejected = parseJsonc(
    `${"[".repeat(rejectedDepth)}null${"]".repeat(rejectedDepth)}`,
  );
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.deepEqual(rejected.issues.map((issue) => [issue.code, issue.message]), [
      ["jsonc.syntax", "JSONC structural depth exceeds the supported limit of 1024."],
    ]);
  }
});

test("rejects unknown project keys and root-escaping paths", () => {
  const text = JSON.stringify({
    version: 1,
    sourceRoot: "../src",
    featureContracts: ["src/features/tasks/feature.mensor.jsonc"],
    unexpected: true,
  });
  const first = parseProjectContract(text);
  const second = parseProjectContract(text);

  assert.equal(first.ok, false);
  assert.deepEqual(first, second);
  if (!first.ok) {
    assert.ok(first.issues.every((issue) => issue.code === "schema.violation"));
    assert.ok(first.issues.length >= 2);
  }
});

test("accepts one optional project RouteIndex path", async () => {
  const text = await fixtureText("valid/tiny-tasks/mensor.project.jsonc");
  const value = JSON.parse(text);
  value.deployment = "external";
  value.routeSources = [{ file: "src/server.ts", kind: "hono", receiver: "app" }];
  value.routeIndex = "mensor.route-index.json";

  assert.equal(parseProjectContractV2(JSON.stringify(value)).ok, true);
  value.routeIndex = "../route-index.json";
  assert.equal(parseProjectContractV2(JSON.stringify(value)).ok, false);
});

test("accepts one optional project FormIndex path", async () => {
  const text = await fixtureText("valid/tiny-tasks/mensor.project.jsonc");
  const value = JSON.parse(text);
  value.formIndex = "mensor.form-index.json";

  assert.equal(parseProjectContractV2(JSON.stringify(value)).ok, true);
  value.formIndex = "../form-index.json";
  assert.equal(parseProjectContractV2(JSON.stringify(value)).ok, false);
});

test("canonicalizes strict source-bound FormIndex JSON", () => {
  const range = {
    start: { line: 0, character: 0 },
    end: { line: 0, character: 6 },
  };
  const value = {
    schemaVersion: 1,
    producer: { name: "fixture/form-index", version: "1.0.0" },
    documents: [
      {
        path: "src/z.ts",
        contentDigest: `sha256:${"0".repeat(64)}`,
        sourceKind: "fixture/typescript-template",
        inspection: { state: "complete" },
        forms: [],
      },
      {
        path: "src/a.ts",
        contentDigest: `sha256:${"1".repeat(64)}`,
        sourceKind: "fixture/typescript-template",
        inspection: { state: "complete" },
        forms: [
          {
            identity: { state: "known", value: "task", range },
            method: { state: "known", value: "post", range },
            action: { state: "known", value: "/tasks", range },
            range,
            controls: [],
          },
        ],
      },
    ],
  };
  const text = serializeFormIndex(value);
  const result = parseFormIndex(text);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.value.documents.map((document) => document.path), [
      "src/a.ts",
      "src/z.ts",
    ]);
  }
  assert.equal(parseFormIndex(text.trim()).ok, false);
  assert.throws(
    () => serializeFormIndex({ ...value, hostname: "private-host" }),
    /cannot be serialized/u,
  );
});

test("canonicalizes strict source-bound RouteIndex JSON", () => {
  const routeIndex = {
    schemaVersion: 1,
    producer: { name: "fixture-route-index", version: "1.0.0" },
    routes: [
      {
        method: "POST",
        path: "/tasks",
        source: {
          file: "src/routes/tasks.mjs",
          contentDigest: `sha256:${"0".repeat(64)}`,
          range: {
            start: { line: 2, character: 11 },
            end: { line: 2, character: 19 },
          },
        },
      },
      {
        method: "GET",
        path: "/tasks",
        source: {
          file: "src/routes/tasks.mjs",
          contentDigest: `sha256:${"0".repeat(64)}`,
          range: {
            start: { line: 1, character: 10 },
            end: { line: 1, character: 18 },
          },
        },
      },
    ],
  };
  const text = serializeRouteIndex(routeIndex);
  const result = parseRouteIndex(text);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.value.routes.map((route) => route.method), [
      "GET",
      "POST",
    ]);
  }
  assert.equal(parseRouteIndex(text.trim()).ok, false);
  assert.equal(parseRouteIndex(`// generated\n${text}`).ok, false);
  assert.throws(
    () => serializeRouteIndex({ ...routeIndex, hostPath: "C:/private" }),
    /cannot be serialized/u,
  );
  assert.throws(
    () => serializeRouteIndex({
      ...routeIndex,
      routes: [{
        ...routeIndex.routes[0],
        source: { ...routeIndex.routes[0].source, file: "src//routes.mjs" },
      }],
    }),
    /portable project-relative POSIX path/u,
  );
});

test("rejects duplicate routes and invalid RouteIndex ranges", () => {
  const route = {
    method: "POST",
    path: "/tasks",
    source: {
      file: "src/routes/tasks.mjs",
      contentDigest: `sha256:${"0".repeat(64)}`,
      range: {
        start: { line: 2, character: 5 },
        end: { line: 1, character: 1 },
      },
    },
  };
  const duplicate = {
    schemaVersion: 1,
    producer: { name: "fixture-route-index", version: "1.0.0" },
    routes: [route, route],
  };
  const text = `${JSON.stringify(duplicate, null, 2)}\n`;
  const result = parseRouteIndex(text);

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.issues.map((issue) => issue.instancePath), [
      "/routes/0/source/range",
      "/routes/1/source/range",
      "/routes/1",
    ]);
  }
});

test("canonicalizes and parses a source-free runtime manifest", async () => {
  const featureResult = parseFeatureContract(
    await fixtureText("valid/tiny-tasks/src/features/tasks/feature.mensor.jsonc"),
  );
  assert.equal(featureResult.ok, true);
  if (!featureResult.ok) {
    return;
  }
  const input = featureResult.value.actions[0].input;
  const value = {
    manifestVersion: 1,
    producer: { name: "mensor", version: "0.3.0" },
    pages: [
      { id: "tasks.form.create-task", method: "GET", path: "/tasks", html: "<form></form>\n" },
    ],
    actions: [
      {
        id: "tasks.create",
        method: "POST",
        path: "/tasks",
        handlerId: "tasks.create",
        input,
      },
    ],
  };

  const text = serializeRuntimeManifest(value);
  const parsed = parseRuntimeManifest(text);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.deepEqual(parsed.value, JSON.parse(text));
    assert.equal(JSON.stringify(parsed.value).includes("feature.mensor"), false);
    assert.equal(JSON.stringify(parsed.value).includes("server/create-task"), false);
  }
});

test("rejects duplicate runtime routes and non-canonical encoding", async () => {
  const featureResult = parseFeatureContract(
    await fixtureText("valid/tiny-tasks/src/features/tasks/feature.mensor.jsonc"),
  );
  assert.equal(featureResult.ok, true);
  if (!featureResult.ok) {
    return;
  }
  const action = {
    id: "tasks.create",
    method: "POST",
    path: "/tasks",
    handlerId: "tasks.create",
    input: featureResult.value.actions[0].input,
  };
  const duplicate = {
    manifestVersion: 1,
    producer: { name: "mensor", version: "0.3.0" },
    pages: [],
    actions: [action, { ...action, id: "tasks.create-again", handlerId: "tasks.create-again" }],
  };
  assert.throws(() => serializeRuntimeManifest(duplicate), /routes must be unique/u);

  const canonical = serializeRuntimeManifest({ ...duplicate, actions: [action] });
  assert.equal(parseRuntimeManifest(canonical.trim()).ok, false);
});

test("accepts every serializable form codec family", async () => {
  const text = await fixtureText(
    "valid/tiny-tasks/src/features/tasks/feature.mensor.jsonc",
  );
  const cases = [
    [{ kind: "integer" }, { kind: "integer-base10" }],
    [{ kind: "number" }, { kind: "decimal" }],
    [{ kind: "boolean" }, { kind: "checkbox", trueValues: ["on"], missing: false }],
    [{ kind: "enum", values: ["low", "high"] }, { kind: "enum", values: ["low", "high"] }],
    [
      { kind: "array", items: { kind: "string" }, minItems: 1, maxItems: 3 },
      { kind: "repeat", items: { kind: "text", trim: true, empty: "reject" } },
    ],
  ];

  for (const [schema, decoder] of cases) {
    const value = JSON.parse(text);
    value.actions[0].input.schema.properties.title = schema;
    value.actions[0].input.formCodec.bindings[0].decode = decoder;
    const result = parseFeatureContract(JSON.stringify(value));
    assert.equal(result.ok, true, JSON.stringify(result));
  }
});

test("rejects decoder and schema semantic mismatches", async () => {
  const text = await fixtureText(
    "valid/tiny-tasks/src/features/tasks/feature.mensor.jsonc",
  );
  const value = JSON.parse(text);
  value.actions[0].input.schema.properties.title = {
    kind: "enum",
    values: ["low", "high"],
  };
  value.actions[0].input.formCodec.bindings[0].decode = {
    kind: "enum",
    values: ["high", "low"],
  };

  const result = parseFeatureContract(JSON.stringify(value));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.issues.map((issue) => issue.instancePath), [
      "/actions/0/input/formCodec/bindings/0/decode",
    ]);
  }
});

test("accepts a current-document form path and rejects non-route values", async () => {
  const text = await fixtureText(
    "valid/tiny-tasks/src/features/tasks/feature.mensor.jsonc",
  );
  const valid = parseFeatureContract(text);
  assert.equal(valid.ok, true);

  const value = JSON.parse(text);
  value.actions[0].form.documentPath = "/tasks?view=all";
  const invalid = parseFeatureContract(JSON.stringify(value));
  assert.equal(invalid.ok, false);
});

test("accepts portable non-HTML template paths for external FormIndex projects", async () => {
  const text = await fixtureText(
    "valid/tiny-tasks/src/features/tasks/feature.mensor.jsonc",
  );
  const value = JSON.parse(text);
  value.actions[0].form.template = "views/index.ts";

  assert.equal(parseFeatureContract(JSON.stringify(value)).ok, true);
  value.actions[0].form.template = "../views/index.ts";
  assert.equal(parseFeatureContract(JSON.stringify(value)).ok, false);
});

test("rejects form bindings that do not have one schema-owned identity", async () => {
  const text = await fixtureText(
    "valid/tiny-tasks/src/features/tasks/feature.mensor.jsonc",
  );
  const value = JSON.parse(text);
  value.actions[0].input.formCodec.bindings.push({
    name: "nickname",
    path: ["ghost"],
    decode: { kind: "text", trim: true, empty: "allow" },
  });
  value.actions[0].input.formCodec.ignoredFields = [{
    name: "title",
    consumer: "guard",
  }];

  const result = parseFeatureContract(JSON.stringify(value));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.issues.map((issue) => issue.instancePath), [
      "/actions/0/input/formCodec/bindings/1/path",
      "/actions/0/input/formCodec/ignoredFields/0/name",
    ]);
  }
});

test("rejects contradictory feature action and schema semantics", async () => {
  const text = await fixtureText(
    "valid/tiny-tasks/src/features/tasks/feature.mensor.jsonc",
  );
  const value = JSON.parse(text);
  value.actions.push(structuredClone(value.actions[0]));
  value.actions[0].input.schema.properties.title.minLength = 5;
  value.actions[0].input.schema.properties.title.maxLength = 4;
  value.actions[0].input.schema.properties.count = {
    kind: "integer",
    minimum: 2,
    maximum: 1,
  };
  value.actions[0].input.schema.properties.tags = {
    kind: "array",
    items: { kind: "string" },
    minItems: 2,
    maxItems: 1,
  };
  value.actions[0].input.schema.properties.optional = { kind: "string" };
  value.actions[0].input.schema.required.push("missing");
  value.actions[0].input.formCodec.bindings.push(
    { name: "count", path: ["count"], decode: { kind: "integer-base10" } },
    {
      name: "tags",
      path: ["tags"],
      decode: { kind: "repeat", items: { kind: "text", trim: true, empty: "reject" } },
    },
  );

  const result = parseFeatureContract(JSON.stringify(value));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.issues.map((issue) => issue.instancePath), [
      "/actions/0/input/schema/required/1",
      "/actions/0/input/schema/properties/count",
      "/actions/0/input/schema/properties/tags",
      "/actions/0/input/schema/properties/title",
      "/actions/0/input/schema/properties/optional",
      "/actions/1/id",
    ]);
  }
});

test("escapes schema property names in semantic issue paths", async () => {
  const text = await fixtureText(
    "valid/tiny-tasks/src/features/tasks/feature.mensor.jsonc",
  );
  const value = JSON.parse(text);
  value.actions[0].input.schema.properties["profile/name~raw"] = {
    kind: "string",
    minLength: 2,
    maxLength: 1,
  };

  const result = parseFeatureContract(JSON.stringify(value));
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.issues.map((issue) => issue.instancePath), [
      "/actions/0/input/schema/properties/profile~1name~0raw",
      "/actions/0/input/schema/properties/profile~1name~0raw",
    ]);
  }
});

test("rejects diagnostic reports with contradictory derived state", async () => {
  const passing = JSON.parse(
    await fixtureText("valid/tiny-tasks/expected-report.json"),
  );
  passing.summary.errorCount = 1;
  const inconsistent = parseDiagnosticReport(JSON.stringify(passing));
  assert.equal(inconsistent.ok, false);

  const failed = JSON.parse(
    await fixtureText("invalid/form-field-missing/expected-report.json"),
  );
  failed.status = "passed";
  failed.diagnostics[0].range = {
    start: { line: 2, character: 0 },
    end: { line: 1, character: 0 },
  };
  const invalidRange = parseDiagnosticReport(JSON.stringify(failed));
  assert.equal(invalidRange.ok, false);
  if (!invalidRange.ok) {
    assert.deepEqual(invalidRange.issues.map((issue) => issue.instancePath), [
      "/status",
      "/diagnostics/0/range",
    ]);
  }
});

test("parses canonical revision-2 report and failure fixtures", async () => {
  const reportText = await readFile(
    new URL("check-output-v2-passed.json", contractFixtureRoot),
    "utf8",
  );
  const failureText = await readFile(
    new URL("check-output-v2-error.json", contractFixtureRoot),
    "utf8",
  );

  const report = parseDiagnosticReportV2(reportText);
  const reportOutput = parseCheckOutputV2(reportText);
  const failureOutput = parseCheckOutputV2(failureText);

  assert.equal(report.ok, true);
  assert.equal(reportOutput.ok, true);
  assert.equal(failureOutput.ok, true);
  if (failureOutput.ok) {
    assert.equal(failureOutput.value.status, "error");
    assert.equal(failureOutput.value.failure.code, "contract.invalid");
  }
  assert.equal(parseDiagnosticReport(reportText).ok, false);
  assert.equal(parseDiagnosticReportV2(failureText).ok, false);
});

test("rejects forged revision-2 inspection and derived state", async () => {
  const value = JSON.parse(await readFile(
    new URL("check-output-v2-passed.json", contractFixtureRoot),
    "utf8",
  ));
  value.inspection.routes.state = "out-of-scope";
  assert.equal(parseDiagnosticReportV2(JSON.stringify(value)).ok, false);

  value.inspection.routes.state = "not-configured";
  value.summary.errorCount = 1;
  const inconsistent = parseDiagnosticReportV2(JSON.stringify(value));
  assert.equal(inconsistent.ok, false);
  if (!inconsistent.ok) {
    assert.deepEqual(inconsistent.issues.map((issue) => issue.instancePath), [
      "/summary/errorCount",
    ]);
  }
});

test("rejects non-canonical revision-2 failure paths", async () => {
  const value = JSON.parse(await readFile(
    new URL("check-output-v2-error.json", contractFixtureRoot),
    "utf8",
  ));
  for (const file of ["../outside.jsonc", "C:/outside.jsonc", "C:\\outside.jsonc"]) {
    value.failure.file = file;
    assert.equal(parseCheckOutputV2(JSON.stringify(value)).ok, false, file);
  }
});

test("requires code-specific diagnostic facts", async () => {
  const text = await fixtureText(
    "invalid/form-field-missing/expected-report.json",
  );
  const value = JSON.parse(text);
  delete value.diagnostics[0].facts.fieldName;

  const result = parseDiagnosticReport(JSON.stringify(value));
  assert.equal(result.ok, false);
});

test("validates unexpected-field diagnostic facts independently", async () => {
  const text = await fixtureText(
    "invalid/form-field-unexpected/expected-report.json",
  );
  const value = JSON.parse(text);
  delete value.diagnostics[0].facts.unknownFieldsPolicy;

  const result = parseDiagnosticReport(JSON.stringify(value));
  assert.equal(result.ok, false);
});

test("validates route mismatch diagnostic facts independently", async () => {
  for (const fixture of [
    "invalid/form-method-mismatch/expected-report.json",
    "invalid/form-action-mismatch/expected-report.json",
  ]) {
    const value = JSON.parse(await fixtureText(fixture));
    delete value.diagnostics[0].facts.actionId;

    const result = parseDiagnosticReport(JSON.stringify(value));
    assert.equal(result.ok, false, fixture);
  }

  const actionMismatch = JSON.parse(
    await fixtureText("invalid/form-action-mismatch/expected-report.json"),
  );
  delete actionMismatch.diagnostics[0].facts.actualActionSource;
  assert.equal(
    parseDiagnosticReport(JSON.stringify(actionMismatch)).ok,
    false,
  );
});

test("validates control-codec diagnostic facts independently", async () => {
  const value = JSON.parse(
    await fixtureText(
      "invalid/form-control-codec-mismatch/expected-report.json",
    ),
  );
  delete value.diagnostics[0].facts.decoderKind;

  const result = parseDiagnosticReport(JSON.stringify(value));
  assert.equal(result.ok, false);
});

test("validates unsupported-control and handler-export facts independently", async () => {
  for (const fixture of [
    "invalid/form-control-unsupported/expected-report.json",
    "invalid/handler-export-missing/expected-report.json",
  ]) {
    const value = JSON.parse(await fixtureText(fixture));
    delete value.diagnostics[0].facts.actionId;

    const result = parseDiagnosticReport(JSON.stringify(value));
    assert.equal(result.ok, false, fixture);
  }
});

test("validates module-boundary diagnostic facts independently", async () => {
  for (const fixture of [
    "invalid/module-boundary-transitive/expected-report.json",
    "invalid/module-dynamic-import-unsupported/expected-report.json",
  ]) {
    const value = JSON.parse(await fixtureText(fixture));
    delete value.diagnostics[0].facts.boundaryId;

    const result = parseDiagnosticReport(JSON.stringify(value));
    assert.equal(result.ok, false, fixture);
  }
});

test("validates ownership diagnostic facts independently", async () => {
  const value = JSON.parse(
    await fixtureText("invalid/ownership-test-slot/expected-report.json"),
  );
  delete value.diagnostics[0].facts.ruleId;

  const result = parseDiagnosticReport(JSON.stringify(value));
  assert.equal(result.ok, false);
});

test("recognizes only finite JSON values and plain objects", () => {
  assert.equal(isJsonValue({ nested: [null, true, 1, "value"] }), true);
  assert.equal(isJsonValue(Number.NaN), false);
  assert.equal(isJsonValue(Number.POSITIVE_INFINITY), false);
  assert.equal(isJsonValue(new Date(0)), false);
});

test("JSON validation handles wide containers without spreading their contents into a call", () => {
  const items = Array(160000).fill(1);
  const record = { ...items };
  assert.equal(isJsonValue(items), true);
  assert.equal(isJsonValue(record), true);
  items[0] = Number.NaN;
  record[0] = undefined;
  assert.equal(isJsonValue(items), false);
  assert.equal(isJsonValue(record), false);
});

async function fixtureText(relativePath) {
  return readFile(new URL(relativePath, fixtureRoot), "utf8");
}

function schemaError(instancePath) {
  return {
    instancePath,
    schemaPath: "#/properties/value/type",
    keyword: "type",
    params: { type: "string" },
    message: "must be string",
  };
}
