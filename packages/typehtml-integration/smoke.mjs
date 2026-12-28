import { strict as assert } from "node:assert";
import { join, resolve } from "node:path";
import { readFile, writeFile, realpath, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fixture } from "./test/fixture.mjs";

// Resolve only inside a separately installed, disposable consumer.
const root = await realpath(process.argv[2]);
const baseline = JSON.parse(await readFile(new URL("../../fixtures/typehtml/baseline.json",import.meta.url)));
const folder = name=>join(root,"node_modules",name);
for (const {name,version,bin,exports:surface,types,files} of baseline.surfaces) {
  const dir=folder(name);
  assert.equal(await realpath(dir),dir);
  const pkg=JSON.parse(await readFile(join(dir,"package.json")));
  for(const [key,expected] of Object.entries({version,bin,exports:surface,types,files})) assert.deepEqual(pkg[key],expected,name+" "+key);
  assert.ok(!JSON.stringify(pkg).includes("workspace:"));
  await stat(join(dir,"LICENSE"));
  for(const entry of Object.values(pkg.exports)) {
    for(const path of typeof entry==="string"?[entry]:Object.values(entry)) await stat(resolve(dir,path));
  }
}
const pkg=folder("@0disoft/mensor-typehtml");
assert.equal(await realpath(pkg),pkg);
await stat(join(pkg,"LICENSE"));
const cleanup=[];
try {
  const req=await fixture({after:fn=>cleanup.push(fn)});
  const cli=(...args)=>execFileSync(process.execPath,[join(pkg,"cli.mjs"),args[0],req.root,"input.json",...args.slice(1)],{cwd:root,encoding:"utf8"});
  const artifact=cli("link");
  assert.deepEqual(JSON.parse(artifact),JSON.parse(req.artifact));
  await req.write("artifact.json",artifact);
  const report=JSON.parse(cli("check","artifact.json"));
  assert.equal(report.status,"checked");
  const probe=join(root,"check-consumer.mjs");
  await writeFile(probe,`
    import assert from "node:assert/strict";
    import { createLink, changes, reviewRelease } from "@0disoft/mensor-typehtml";
    import { defineForm } from "@0disoft/typehtml/v4";
    import { readFile } from "node:fs/promises";
    const {exports:entries}=JSON.parse(await readFile("node_modules/@0disoft/typehtml/package.json","utf8"));
    assert.equal(Object.keys(entries).length,24);
    for (const key of Object.keys(entries)) {
      if (key==="./package.json") continue;
      const path="@0disoft/typehtml"+key.slice(1);
      if (!process.versions.bun && ["./reference/order","./sqlite/idempotency"].includes(key))
        await assert.rejects(import(path),/requires Bun/);
      else await import(path);
    }
    const input=JSON.parse(await readFile(process.argv[2],"utf8"));
    assert.equal(typeof changes,"function");
    assert.equal(typeof reviewRelease,"function");
    const result=createLink(await defineForm(input.definition),input.build,input.mapping);
    assert.equal(result.actions[0].persistentId,input.mapping[0].persistentId);
  `,{flag:"wx"});
  for (const exe of [process.execPath,"bun"]) execFileSync(exe,[probe,join(req.root,"input.json")],{cwd:root});
  console.log("Installed surfaces, CLI, Node and Bun link checks passed.");
} finally { for(const fn of cleanup) await fn(); }
