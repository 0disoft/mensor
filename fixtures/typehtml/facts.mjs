import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { indexHtml, ownerOf } from "../../packages/html-analysis/index.ts";
import { parseHtmlDocument } from "../../packages/typehtml/src/doctor/html.ts";
import { collectElementIndex, associatedForm } from "../../packages/compiler/dist/src/html-forms.js";

for (const product of ["compiler","typehtml"]) {
  const require = createRequire(new URL("../../packages/"+product+"/package.json",import.meta.url));
  const {parse} = await import(pathToFileURL(require.resolve("parse5")).href);
  // Independent expectations survive a shared implementation error in both adapters.
  const expected = [
    [[0,false,false],[0,true,false],[0,false,false]],
    [[-1,false,false],[0,false,false]],
    [[0,false,true],[0,false,false]],
    [[0,false,false]],
    [[0,true,false]],
  ];
  for (const [i,html] of [
    '<form id="a"><fieldset disabled><legend><input name="on"></legend><input name="off"></fieldset></form><input form="a">',
    '<div id="a"></div><form id="a"><input form="a"><button></button></form>',
    '<form><datalist><input name="suggest"></datalist><select multiple></select></form>',
    '<template><form><input></form></template>\r\n<form id="한"><textarea></textarea></form>',
    '<form id="x"><fieldset disabled><legend><fieldset disabled><input></fieldset></legend></fieldset></form>'
  ].entries()) {
    const doc = parse(html,{sourceCodeLocationInfo:true});
    const facts = indexHtml(doc.childNodes);
    assert.deepEqual(facts.controls.map(node=>[
      facts.forms.indexOf(ownerOf(node,facts)),facts.disabledByAncestor.get(node),facts.inDatalist.has(node)
    ]),expected[i]);
    const old = collectElementIndex(doc.childNodes);
    assert.deepEqual(facts.controls,old.controls);
    for (const node of facts.controls) {
      assert.equal(ownerOf(node,facts),associatedForm(node,old));
      assert.equal(facts.disabledByAncestor.get(node),old.disabledByAncestor.get(node));
    }
    const parsed = parseHtmlDocument(html,"https://example.test/");
    assert.deepEqual(parsed.duplicateIds,facts.duplicateIds);
    assert.deepEqual(parsed.forms.map(f=>f.controls.map(c=>c.location.offset)),
      facts.forms.map(f=>facts.controls.filter(c=>!facts.inDatalist.has(c)&&ownerOf(c,facts)===f)
        .map(c=>c.sourceCodeLocation.startOffset)));
  }
}
