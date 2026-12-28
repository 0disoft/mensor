import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { compileProject, snapshotProject, compareDeployments, indexProjectImpact, traceImpact, planRollout } from "../../packages/compiler/dist/src/index.js";
import { serializeRuntimeManifestV2 } from "../../packages/contract/dist/src/index.js";
import { historyDigest, packHistory, recoverHistory } from "../lib/evidence-archive.mjs";

const pretty = value => JSON.stringify(value,null,2) + "\n";

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(),"mensor-history-test-"));
  t.after(() => rm(root,{recursive:true,force:true}));
  await cp(new URL("../../fixtures/valid/tiny-tasks/",import.meta.url),root,{recursive:true});
  const page = path.join(root,"src/features/tasks/views/index.html");
  const html = await readFile(page,"utf8");
  async function capture(version) {
    const options = version === undefined ? { root } : { root, producerVersion: version };
    const checked = await snapshotProject(options);
    const compiled = await compileProject(options);
    assert.ok(checked.ok && compiled.ok);
    return {
      snapshot:pretty(checked.snapshot), manifest:serializeRuntimeManifestV2(compiled.manifest),
      rules:"rules-v1",
    };
  }
  return {root,page,html,capture};
}

test("restores exact public bytes, shares identical evidence, isolates returned reports",async t => {
  const {page,html,capture} = await fixture(t);
  const a = await capture();
  await writeFile(page,"<!-- 문서 -->\n" + html);
  const b = await capture();
  const bytes = packHistory([a,b,a]);
  const raw = JSON.parse(bytes);
  assert.deepEqual(raw.revisions[0],raw.revisions[2]);
  assert.notDeepEqual(raw.revisions[0].snapshot.report.actions,raw.revisions[1].snapshot.report.actions);
  assert.deepEqual(raw.revisions[0].manifest.actions,raw.revisions[1].manifest.actions);
  const history = await recoverHistory(bytes,historyDigest(bytes));
  for (const [i,record] of [a,b,a].entries()) {
    assert.deepEqual(history.restore(i),{
      snapshot:record.snapshot,manifest:record.manifest,report:pretty(JSON.parse(record.snapshot).report),
    });
  }
  const original = compareDeployments(a.manifest,b.manifest);
  const first = history.compare(0,1);
  assert.deepEqual(first,original);
  first.value.pairs[0].forms[0].source[0] = "modified";
  assert.deepEqual(history.compare(0,1),original);
  assert.throws(()=>history.compare(0,3),/Missing revision/u);
});

test("scope, rule, version, mismatched page and analysis changes cannot silently merge",async t => {
  const {root,page,html,capture} = await fixture(t);
  const a = await capture();
  const reject = other => assert.throws(()=>packHistory([a,other]));
  reject({...a,rules:"rules-v2"});
  reject(await capture("1.9.0-test"));
  const config = path.join(root,"mensor.project.jsonc");
  const project = JSON.parse(await readFile(config,"utf8"));
  project.emitPages = false;
  await writeFile(config,pretty(project));
  reject(await capture());
  delete project.emitPages;
  await writeFile(config,pretty(project));
  await writeFile(page,html+"\n");
  reject({...a,manifest:(await capture()).manifest});
  const manifest = JSON.parse(a.manifest);
  manifest.pages[0].html += " ";
  reject({...a,manifest:serializeRuntimeManifestV2(manifest)});
  reject({...a,snapshot:a.snapshot.trim()});
});

test("missing or damaged references require a fresh original check with matching output",async t => {
  const {page,html,capture} = await fixture(t);
  const a = await capture();
  const bytes = packHistory([a,a]);
  const expected = historyDigest(bytes);
  const raw = JSON.parse(bytes);
  raw.pool.pop();
  const damaged = JSON.stringify(raw);
  await assert.rejects(recoverHistory(damaged,historyDigest(damaged)),/Missing reference/u);
  await assert.rejects(recoverHistory(undefined,expected),/Missing or damaged/u);
  const raw2 = JSON.parse(bytes);
  raw2.revisions.pop();
  const truncated = JSON.stringify(raw2);
  await assert.rejects(recoverHistory(truncated,historyDigest(truncated)),/Artifact mismatch/u);
  let attempts = 0;
  const recheck = async () => {
    attempts++;
    return [await capture(),await capture()];
  };
  const restored = await recoverHistory(damaged,expected,recheck);
  assert.equal(attempts,1);
  assert.equal(restored.restore(1).manifest,a.manifest);
  await writeFile(page,html+"\n");
  await assert.rejects(recoverHistory(damaged,expected,recheck),/differs/u);
});

test("replayed snapshots and manifests preserve impact and rollout decisions",async t => {
  const {root,page,capture} = await fixture(t);
  const records = [], indexes = [];
  for (const value of ["before","after"]) {
    await writeFile(page,'<form id="create-task" method="post"><input type="hidden" name="title" value="' + value + '"></form>');
    records.push(await capture());
    const result = await indexProjectImpact({root});
    assert.ok(result.ok);
    indexes.push(result.index);
  }
  const bytes = packHistory(records);
  const history = await recoverHistory(bytes,historyDigest(bytes));
  const restored = records.map((_,i) => history.restore(i));
  function analyze(pair,graphs) {
    const [baselineIndex,currentIndex] = graphs.map(g => JSON.stringify(g));
    const impact = traceImpact(baselineIndex,currentIndex);
    const plan = planRollout({ baseline:pair[0].manifest,current:pair[1].manifest,baselineIndex,currentIndex });
    assert.ok(impact.ok && plan.ok);
    assert.equal(plan.value.status,"planned");
    return JSON.stringify([impact,plan]);
  }
  const replay = indexes.map((g,i) => ({...g,snapshot:JSON.parse(restored[i].snapshot)}));
  assert.equal(analyze(restored,replay),analyze(records,indexes));
});
