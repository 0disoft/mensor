import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";

const [oldDir, previousDir, currentDir] = process.argv.slice(2);
if (!oldDir || !previousDir || !currentDir) throw new Error("Supply trusted installations of 2.0, 2.2 and 2.3.");
const current = await installed(currentDir);
assert.equal(current.cli.cliVersion, "2.3.0");
for (const [version, dir] of [["2.0.0",oldDir], ["2.2.0",previousDir], ["2.3.0",currentDir]]) {
  const source = await installed(dir);
  assert.equal(source.cli.cliVersion, version);
  const root = await mkdtemp(path.join(tmpdir(),"mensor-packed-"));
  try {
    await cp(new URL("../fixtures/valid/tiny-tasks/",import.meta.url),root,{recursive:true});
    const write = (file,value) => writeFile(path.join(root,file),JSON.stringify(value));
    const feature = "src/features/tasks/feature.mensor.jsonc";
    const data = JSON.parse(await readFile(path.join(root,feature),"utf8"));
    data.version = 2;
    const action = data.actions[0];
    action.persistentId = "act_consumer1";
    async function build(directory,parent) {
      action.id = directory;
      await write(feature,data);
      const {id} = await source.compiler.buildRevision({ root, output:directory, parent });
      return { directory, id };
    }
    const first = await build("first",null);
    const baseline = await build("baseline",first);
    const next = await build("next",baseline);
    const context = { schemaVersion:1, policy:source.compiler.rules, scope:"tasks", baseline, current:next,
      atomic:[], history:{ known:true, reason:"test", active:[first] } };
    await write("review.json",context);
    const original = await source.compiler.prepareReview(root,"review.json");
    const order = original.summary.template;
    const expected = original.verify(JSON.stringify(order));
    await write("order.json",order);
    function cli(args,code) {
      const result = spawnSync(process.execPath,[current.bin,...args,"--json"],{cwd:root,encoding:"utf8"});
      assert.equal(result.status,code,result.stderr || result.stdout);
      return JSON.parse(result.stdout);
    }
    const summary = cli(["pack-review",".","--context","review.json","--out","portable.pack"],0);
    assert.equal(summary.bodies,1);
    assert.equal(summary.evidence,1);
    const packed = await current.compiler.preparePackedReview(root,"portable.pack");
    assert.deepEqual(packed.summary,original.summary);
    assert.deepEqual(packed.verify(JSON.stringify(order)),expected);
    assert.deepEqual(cli(["release-review",".","--pack","portable.pack","--verify-order","order.json"],2),expected);
    assert.deepEqual(cli(["retention-check",".","--pack","portable.pack"],2),original.retention);
    const manifest = current.contract.parseRuntimeManifestV3(await readFile(path.join(root,"next/manifest.json"),"utf8")).value;
    const runtime = current.runtime.createReferenceRuntime({manifest,handlers:{act_consumer1:ctx=>({kind:"html",body:ctx.input.title})},
      guards:{act_consumer1:()=>({allowed:true})}});
    const post = await runtime.handle(new Request("https://app/tasks",{method:"POST",body:new URLSearchParams({title:"ok"})}));
    assert.equal(await post.text(),"ok");
    console.log(process.version,version,"packed review, order replay and runtime passed");
  } finally { await rm(root,{recursive:true,force:true}); }
}
