import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {approvedInstall,packageInputs,verifyVersions} from "./versions.mjs";

test("reject drift in any candidate package or pinned integration dependency",()=>{
  for(const {dir,pkg} of packageInputs()){
    assert.throws(()=>verifyVersions(dir,{...pkg,version:"0.0.0"}),/must be/);
    assert.throws(()=>verifyVersions(dir,{...pkg,dependencies:{...pkg.dependencies,"@0disoft/mensor-obsolete":"3.19.0"}}),
      /unexpected internal dependency/);
    assert.throws(()=>verifyVersions(dir,{...pkg,dependencies:undefined}),/must pin/);
    for(const dep of Object.keys(pkg.dependencies).filter(name=>name.startsWith("@0disoft/"))){
      const changed=structuredClone(pkg);
      changed.dependencies[dep]="0.0.0";
      assert.throws(()=>verifyVersions(dir,changed),/must pin/);
      delete changed.dependencies[dep];
      assert.throws(()=>verifyVersions(dir,changed),/must pin/);
    }
  }
});

test("published installation and historical markers are independent of the candidate",()=>{
  const read=file=>readFileSync(new URL(file,import.meta.url),"utf8");
  const plan=JSON.parse(read("release.json"));
  const readme=read("../README.md");
  assert.deepEqual(approvedInstall(plan,readme),packageInputs().map(({pkg})=>pkg.name));
  assert.throws(()=>approvedInstall(plan,readme.replace("npm install @0disoft/mensor-contract ","npm install ")));
  const mixed=structuredClone(plan);
  mixed[2].version="0.0.0";
  assert.throws(()=>approvedInstall(mixed,readme));
  const old=JSON.parse(read("release-3.9.fixture.json"));
  const published=JSON.parse(read("release-3.19.fixture.json"));
  assert.equal(published.releaseId,"6360c6ef61a62859b3f837cb7f6bf5f98b72bf39c16cc815b6d9ca363479d828");
  assert.deepEqual(published.marker,{...old.marker,compiler:"3.19.0"});
});
