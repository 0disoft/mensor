import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { runCli, cliVersion } from "../dist/src/public.js";
import { parseCheckOutputV4 } from "@0disoft/mensor-contract";
import { producerFixture } from "../../../scripts/lib/producer-fixture.mjs";

const config = "mensor.project.jsonc";
const feature = "src/features/feature000/feature.mensor.jsonc";
async function setup(t) {
  const root = await mkdtemp(path.join(tmpdir(), "mensor-guidance-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await producerFixture(root);
  const read = async file => JSON.parse(await readFile(path.join(root, file), "utf8"));
  const write = (file, value) => writeFile(path.join(root, file), typeof value === "string" ? value : JSON.stringify(value));
  async function run(...argv) {
    let out = "", err = "";
    const code = await runCli({ argv, cwd: root, stdout: text => { out += text; }, stderr: text => { err += text; } });
    return { code, out, err };
  }
  async function diagnose(...args) {
    const command = args.length ? args : ["check"];
    const human = await run(...command, "--diagnose");
    assert.equal(human.code, 2);
    assert.equal(human.out, "");
    assert.ok(!human.err.includes(root));
    assert.doesNotMatch(human.err, /PRIVATE|<form|ENOENT|[A-Z]:\\/u);
    const json = await run(...command, "--diagnose", "--json");
    assert.equal(json.code, 2);
    assert.equal(json.err, "");
    assert.equal(parseCheckOutputV4(json.out).ok, true);
    assert.equal(JSON.parse(json.out).failure.message + "\n", human.err);
    return human.err;
  }
  return { root, read, write, run, diagnose };
}

test("diagnose preserves valid reports and the default configuration error envelope", async t => {
  const { read, write, run, diagnose } = await setup(t);
  assert.deepEqual(await run("check", "--diagnose"), await run("check"));
  const project = await read(config);
  delete project.deployment;
  await write(config, project);
  const message = 'contract.invalid: Contract file "mensor.project.jsonc" is invalid.';
  assert.deepEqual(await run("check"), { code: 2, out: "", err: message + "\n" });
  assert.deepEqual(await run("check", "--json"), { code: 2, err: "", out: JSON.stringify({
    schemaVersion: 4, status: "error", producer: { name: "mensor", version: cliVersion },
    failure: { kind: "configuration", code: "input.invalid", message },
  }, null, 2) + "\n" });
  assert.match(await diagnose(), /project.schema.*mensor.project.jsonc.*\/deployment.*manifest or external/u);
  project.version = 1;
  await write(config, project);
  assert.match(await diagnose(), /project.version.*migration-v1 migrate/u);
});

test("contract diagnostics distinguish JSONC, field locations and legacy features without raw content", async t => {
  const { read, write, diagnose } = await setup(t);
  const original = await read(feature);
  await write(feature, '{"PRIVATE": "<form>",');
  assert.match(await diagnose(), /feature.jsonc.syntax.*feature.mensor.jsonc.*offset/u);
  delete original.actions[0].persistentId;
  await write(feature, original);
  assert.match(await diagnose("snapshot"), /feature.schema.*\/actions\/0\/persistentId.*reviewed ID/u);
  original.version = 1;
  await write(feature, original);
  assert.match(await diagnose("impact-index"), /feature.version.*migrateFeature/u);
  await write(config, '{"PRIVATE": 1, "PRIVATE": 2}');
  assert.match(await diagnose(), /project.jsonc.duplicate_key.*Remove/u);
});

test("missing inputs distinguish discovery, template and handler paths and hide unsafe names", async t => {
  const { root, read, write, diagnose } = await setup(t);
  assert.match(await diagnose("check", "--config", "absent.jsonc"), /file.missing.*absent.jsonc/u);
  for (const file of [root + "/PRIVATE", "../PRIVATE", "C:\\PRIVATE", "<form>PRIVATE"]) {
    await diagnose("check", "--config", file);
  }
  const data = await read(feature);
  data.actions[0].handler.file = "server/missing.ts";
  await write(feature, data);
  assert.match(await diagnose(), /handler.missing.*server\/missing.ts/u);
  data.actions[0].form.template = "views/missing.html";
  await write(feature, data);
  assert.match(await diagnose(), /template.missing.*views\/missing.html/u);
  await rm(path.join(root, feature));
  assert.match(await diagnose(), /feature.missing.*feature.mensor.jsonc.*featureContracts/u);
});

test("diagnose identifies mismatched parent without echoing supplied IDs or publishing", async t => {
  const { root, run, diagnose } = await setup(t);
  assert.equal((await run("bundle", "--genesis", "--out", "first")).code, 0);
  const args = ["bundle", "--out", "next", "--parent", "first", "--parent-id", "PRIVATE"];
  assert.equal((await run(...args)).err, "Release digest mismatch.\n");
  assert.match(await diagnose(...args), /release.digest.*first\/release.json.*--parent-id/u);
  await assert.rejects(readFile(path.join(root, "next/release.json")), { code: "ENOENT" });
});

test("review diagnostics keep actionable usage, batch limits and exclusive pack errors", async t => {
  const { run, write, diagnose, root } = await setup(t);
  const args = ["rollout","--context","PRIVATE","--verify-order","a","--verify-order","b","--compare-to","3"];
  assert.match(await diagnose(...args), /options.*compare-to.*2–50/u);
  assert.match(await diagnose("recovery-batch"), /options.*--recovery/u);
  await write("batch.json",{ candidates:[], scope:"PRIVATE" });
  assert.match(await diagnose("recovery-batch","--recovery","batch.json"), /recovery.batch.*batch.json.*candidates/u);
  await write("batch.json"," ".repeat(4*1024*1024+1));
  assert.match(await diagnose("recovery-batch","--recovery","batch.json"), /file.size.*batch.json/u);
  const first = JSON.parse((await run("bundle","--genesis","--out","first")).out);
  const next = JSON.parse((await run("bundle","--parent","first","--parent-id",first.id,"--out","next")).out);
  await write("review.json",{schemaVersion:1,scope:"example",policy:first.rules,atomic:[],
    baseline:{directory:"first",id:first.id},current:{directory:"next",id:next.id},
    history:{known:true,reason:"checked",active:[]}});
  const pack = ["pack-review","--context","review.json","--out","PRIVATE.pack"];
  assert.equal((await run(...pack)).code,0);
  const before = await readFile(path.join(root,"PRIVATE.pack"));
  assert.equal((await run(...pack)).err,"Invalid options or unreadable artifact. Check paths and use --help.\n");
  assert.match(await diagnose(...pack), /pack.exists.*--out/u);
  assert.deepEqual(await readFile(path.join(root,"PRIVATE.pack")),before);
});

test("option-like roots after -- never select an error channel or diagnostic mode", async t => {
  const { run } = await setup(t);
  for (const prefix of [[],["--unknown-option"]]) {
    const plain = await run("check",...prefix,"--","missing");
    assert.equal(plain.code,2);
    assert.equal(plain.out,"");
    assert.ok(plain.err.length > 0);
    assert.deepEqual(await run("check",...prefix,"--","--json"),plain);
    assert.deepEqual(await run("check",...prefix,"--","--diagnose"),plain);
    const json = await run("check","--json",...prefix,"--","--sarif");
    assert.equal(json.code,2);
    assert.equal(json.err,"");
    assert.equal(parseCheckOutputV4(json.out).ok,true);
    assert.equal(JSON.parse(json.out).failure.message+"\n",plain.err);
  }
});
