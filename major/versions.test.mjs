import assert from "node:assert/strict";
import {test} from "node:test";
import {packageInputs,verifyVersions} from "./versions.mjs";

test("reject drift in any candidate package or pinned integration dependency",()=>{
  for(const {dir,pkg} of packageInputs()){
    assert.throws(()=>verifyVersions(dir,{...pkg,version:"0.0.0"}),/must be/);
    for(const dep of Object.keys(pkg.dependencies).filter(name=>name.startsWith("@0disoft/"))){
      const changed=structuredClone(pkg);
      changed.dependencies[dep]="0.0.0";
      assert.throws(()=>verifyVersions(dir,changed),/must pin/);
      delete changed.dependencies[dep];
      assert.throws(()=>verifyVersions(dir,changed),/must pin/);
    }
  }
});
