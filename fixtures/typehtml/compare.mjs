import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { extractStaticHtmlFormDocument } from "../../packages/compiler/dist/src/html-forms.js";

const root = process.argv[2] ?? "packages/typehtml";
const load = file => import(pathToFileURL(resolve(root, file)).href);
const { defineForm, formProps, bindFields, doctor, buildManifest } = await load("src/v4/index.ts");
const { parseHtmlDocument } = await load("src/doctor/html.ts");
const graph = await defineForm({
  format:"typehtml-form/5", id:"purchase", retired:[],
  fields:{ f17:{ name:"qty", type:"integer", required:true } },
  actions:{ save:{ path:"/save", executionVersion:"1", output:"opaque" } }
});
const url = formProps(graph.plans.save).action;
assert.equal(bindFields(graph,"save").qty.props().name,"f17");
const examples = [
  '<form id="order" method="post" action="'+url+'"><fieldset disabled><legend><input name="f17" type="number" required></legend><input name="off"></fieldset><datalist><input name="suggest"></datalist></form><input form="order" type="hidden" name="_bc_csrf" value="fixture">',
  '<div id="x"></div><form id="x"><input form="x" name="dup"></form>',
  '<base href="/한글/">\r\n<form id="x"><textarea name="가"></textarea><button formaction="next">🙂</button></form>',
  '<form id="x"><input name="a" type="FILE"><input name="a"><custom-field></custom-field>{{dynamic}}</form>',
  '<form><fieldset disabled><legend><select name="s"></select></legend><legend><input name="b"></legend></fieldset></form>',
  '<form><input name="implicit"><button type="ReSeT"></button>'
];
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const results = [];
for (const [i,html] of examples.entries()) {
  const t = parseHtmlDocument(html,"https://example.test/order");
  const m = extractStaticHtmlFormDocument("order.html", html);
  const report = await doctor(graph,html);
  if (!i) {
    assert.deepEqual(report.problems,[]);
    assert.deepEqual(t.forms[0].controls.map(c=>[c.name,c.disabled]),[["f17",false],["off",true],["_bc_csrf",false]]);
    assert.deepEqual(m.forms[0].controls.map(c=>[c.name.value,c.successful.value]),[["f17",true],["off",false],["suggest",true],["_bc_csrf",true]]);
  }
  results.push({doctor:hash(report),mensor:hash(m),typehtml:hash(JSON.stringify(t,(k,v)=>
    k==="element"?undefined:v instanceof Map||v instanceof Set?[...v]:v))});
}
const surfaces = [root,"packages/compiler","packages/cli","packages/contract","packages/reference-runtime"].map(dir=>{
  const {name,version,bin,exports,types,files}=JSON.parse(readFileSync(resolve(dir,"package.json"),"utf8"));
  return {name,version,bin,exports,types,files};
});
const data = JSON.stringify({surfaces,manifest:buildManifest(graph,"baseline"),results},null,2)+"\n";
if(process.argv.includes("--capture")) process.stdout.write(data);
else assert.equal(data,readFileSync(new URL("./baseline.json",import.meta.url),"utf8"));
