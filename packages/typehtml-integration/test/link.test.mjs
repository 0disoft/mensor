import {changes} from "../dist/index.js";
import test from "node:test";
import assert from "node:assert/strict";
import {defineForm} from "@0disoft/typehtml/v4";
import {createLink,verifyLink} from "../dist/index.js";

const definition = {format:"typehtml-form/5",id:"purchase",retired:[],
  fields:{f17:{name:"qty",type:"integer",required:true}},
  actions:{save:{path:"/save",executionVersion:"1",output:"opaque"}}};
const graph = await defineForm(definition);
const mapping = [{actionId:"save",persistentId:"act_00000001"}];
const link = createLink(graph,"b1",mapping);
test("wire and logical names, explicit identity and exact build are independent",()=>{
  assert.deepEqual(link.actions[0].fields,[{wireName:"f17",logicalName:"qty",type:"integer",required:true}]);
  assert.equal(link.actions[0].path,graph.plans.save.url);
  assert.deepEqual(createLink(graph,"b1",[]).actions[0].reasons,["missing-identity"]);
  assert.throws(()=>createLink(graph,"b1",[...mapping,...mapping]));
  assert.deepEqual(verifyLink(JSON.stringify(link),graph,"b1",mapping),link);
  for(const field of ["path","actionDigest","persistentId","actionId"]) {
    const bad=structuredClone(link);
    bad.actions[0][field]+="x";
    assert.throws(()=>verifyLink(JSON.stringify(bad),graph,"b1",mapping));
  }
  for(const text of ['{"x":1,"x":2}'," ".repeat(1048577),JSON.stringify({...link,cookie:"unexpected"})])
    assert.throws(()=>verifyLink(text,graph,"b1",mapping));
  assert.throws(()=>verifyLink(JSON.stringify(link),graph,"b2",mapping));
});
test("alias changes preserve reviewed IDs but invalidate stale digests", async () => {
  const next = await defineForm({...definition, fields:{f17:{...definition.fields.f17,name:"amount"}}});
  const revised = createLink(next,"b1",mapping);
  const side=(graph,artifact)=>({graph,artifact:JSON.stringify(artifact),build:"b1",mapping});
  const delta=await changes(side(graph,link),side(next,revised));
  assert.deepEqual(delta.rows[0].fieldChanges.renamed,[{wireName:"f17",from:"qty",to:"amount"}]);
  assert.deepEqual(delta.rows[0].fieldChanges.removed,[]);
  assert.notEqual(revised.contractDigest,link.contractDigest);
  assert.equal(revised.actions[0].persistentId,link.actions[0].persistentId);
  assert.equal(revised.actions[0].fields[0].logicalName,"amount");
  assert.throws(()=>verifyLink(JSON.stringify(link),next,"b1",mapping));
});

test("edit patches require independent review and never generate a storage mapping",async()=>{
  const edit=await defineForm({...definition,actions:{save:{...definition.actions.save,
    patch:true,documentScope:"orders",requestKey:true,limits:{maxValueBytes:8192,maxBytes:32768}}}});
  const result=createLink(edit,"b1",mapping);
  assert.ok(result.actions[0].reasons.includes("edit-patch"));
  assert.ok(!JSON.stringify(result).includes("orders"));
});
