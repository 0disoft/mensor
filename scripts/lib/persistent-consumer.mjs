import assert from "node:assert/strict";
import { cp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export async function checkPersistentConsumer(repositoryRoot, consumerRoot, run, capture) {
  await cp(path.join(repositoryRoot, "fixtures/valid/tiny-tasks"), path.join(consumerRoot, "persistent"), { recursive: true });
  const featurePath = path.join(consumerRoot, "persistent/src/features/tasks/feature.mensor.jsonc");
  const persistent = JSON.parse(await readFile(featurePath, "utf8"));
  persistent.version = 2;
  persistent.actions[0].persistentId = "act_consumer1";
  await writeFile(featurePath, JSON.stringify(persistent));
  const official = path.join(consumerRoot, "node_modules/@0disoft/mensor-cli/dist/src/bin.js");
  const version = await capture(process.execPath, [official, "--version"], consumerRoot);
  const help = await capture(process.execPath, [official, "--help"], consumerRoot);
  assert.equal(version.code, 0);
  assert.equal(help.code, 0);
  assert.equal(help.stdout.split("\n")[0], "Mensor " + version.stdout.trim());
  const legacy = await capture(process.execPath, [official, "check", "valid", "--json"], consumerRoot);
  assert.equal(legacy.code, 2);
  assert.match(JSON.parse(legacy.stdout).failure.message, /FeatureContract v2.*migration-v1/);
  const guided = await capture(process.execPath, [official, "check", "valid", "--diagnose", "--json"], consumerRoot);
  assert.equal(guided.code, 2);
  assert.equal(guided.stderr, "");
  assert.match(JSON.parse(guided.stdout).failure.message, /feature.version.*migrateFeature/);
  const unknown = await capture(process.execPath, [official, "unknown", "--json"], consumerRoot);
  assert.equal(unknown.code, 2);
  assert.match(JSON.parse(unknown.stdout).failure.message, /Unknown command/);
  const sarif = await capture(process.execPath, [official, "check", "persistent", "--sarif"], consumerRoot);
  assert.equal(sarif.code, 0, sarif.stderr);
  assert.equal(sarif.stderr, "");
  assert.deepEqual(JSON.parse(sarif.stdout).runs[0].results, []);
  const published = await capture(process.execPath, [official, "bundle", "persistent", "--genesis", "--out", "first", "--json"], consumerRoot);
  assert.equal(published.code, 0, published.stdout || published.stderr);
  assert.equal(JSON.parse(published.stdout).scope, "full");
  await writeFile(path.join(consumerRoot, "persistent-smoke.mjs"), `
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyzeProject, checkRecovery, checkRecoveryBatch, analyzeHistory, explainHistory, buildRevision, checkProject, composeRevisions, explainComposition, packReview, prepareReview, preparePackedReview } from "@0disoft/mensor-compiler";
import { formatDiagnosticReportSarif } from "@0disoft/mensor-cli";
import { parseRuntimeManifestV3, validateRecoveryBatchReportV1, validateOrderComparisonV1, validateHistoryExplanationV1, validateCompositionExplanationV1 } from "@0disoft/mensor-contract";
import { createReferenceRuntime } from "@0disoft/mensor-reference-runtime";
const checkReport = await checkProject({root:"persistent"});
assert.equal(checkReport.schemaVersion, 4);
const combined = await analyzeProject({ root: "persistent" });
assert.deepEqual(combined.report, checkReport);
assert.deepEqual(combined.snapshot.report, checkReport);
assert.deepEqual(combined.impact.snapshot, combined.snapshot);
assert.notEqual(combined.impact.snapshot, combined.snapshot);
assert.deepEqual(await analyzeProject({ root: "persistent", outputs: ["report"] }), { report: checkReport });
assert.equal(JSON.parse(formatDiagnosticReportSarif(checkReport)).version, "2.1.0");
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
const coverage = await explainHistory("persistent","lineage.json");
assert.equal(validateHistoryExplanationV1(coverage),true);
assert.equal(coverage.status,report.status);
assert.deepEqual(coverage.main.segments,[[first.id,second.id]]);
assert.equal((await import("@0disoft/mensor-contract/schemas/history-explanation-v1.schema.json",{with:{type:"json"}})).default.$id,"history-explanation-v1.schema.json");
assert.deepEqual(report.findings,[]);
const part = await buildRevision({root:"persistent",output:"part",parent:first,features:["tasks"]});
await writeFile("persistent/parts.json",JSON.stringify({schemaVersion:1,inventoryId:part.inventoryId,parts:[{directory:"part",id:part.id}]}));
const composition = await composeRevisions("persistent","parts.json","composed");
assert.equal(composition.status,"complete");
assert.equal(composition.releaseId,second.id);
const explanation = await explainComposition("persistent", "parts.json");
assert.equal(validateCompositionExplanationV1(explanation), true);
assert.equal(explanation.status, "complete");
assert.deepEqual(explanation.missing, []);
const schema = await readFile(new URL(import.meta.resolve("@0disoft/mensor-contract/schemas/composition-explanation-v1.schema.json")), "utf8");
assert.equal(JSON.parse(schema).$id, "composition-explanation-v1.schema.json");
await writeFile("persistent/review.json",JSON.stringify({schemaVersion:1,baseline:first,
  current:{directory:"composed",id:composition.releaseId},policy:part.rules,scope:"tasks",
  atomic:[],history:{known:true,reason:"test",active:[]}}));
const original = await prepareReview("persistent","review.json");
await packReview("persistent","review.json","review.pack");
const packed = await preparePackedReview("persistent","review.pack");
const order = JSON.stringify(original.summary.template);
assert.deepEqual(packed.verify(order),original.verify(order));
await writeFile("persistent/order.json",order);
const compared = await packed.compareFiles(["order.json","order.json"],2);
assert.equal(validateOrderComparisonV1(compared),true);
assert.deepEqual(compared,await original.compareFiles(["order.json","order.json"],2));
assert.equal((await import("@0disoft/mensor-contract/schemas/order-comparison-v1.schema.json",{with:{type:"json"}})).default.$id,"order-comparison-v1.schema.json");
const { start, target } = original.summary;
await writeFile("persistent/recovery.json",JSON.stringify({schemaVersion:1,scope:"tasks",policy:part.rules,
  revisions:[first,{directory:"composed",id:second.id}],start:target,target:start,
  absent:{start:[],target:[]},atomic:[],steps:[start.map(row=>row.route)],history:{known:true,reason:"checked",active:[]}}));
const recovery = await checkRecovery("persistent","recovery.json");
assert.equal(recovery.kind,"recovery-check");
assert.equal(recovery.status,"manual");
assert.equal(recovery.checked.length,2);
const {steps,...observation} = JSON.parse(await readFile("persistent/recovery.json","utf8"));
await writeFile("persistent/batch.json",JSON.stringify({...observation,candidates:[steps,steps]}));
const batch = await checkRecoveryBatch("persistent","batch.json");
assert.ok(validateRecoveryBatchReportV1(batch));
assert.deepEqual(batch.results,[recovery,recovery]);
for (const name of ["recovery-batch-v1.schema.json","recovery-batch-report-v1.schema.json"]) {
  assert.equal((await import("@0disoft/mensor-contract/schemas/"+name,{with:{type:"json"}})).default.$id,name);
}
`);
  await run(process.execPath, ["persistent-smoke.mjs"], consumerRoot);
}
