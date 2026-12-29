import {verifyChoices} from './choice-feedback.mjs';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readdir, readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {chromium, firefox, webkit} from 'playwright';
import React from 'react';
import {renderToString} from 'react-dom/server';
import {render} from 'svelte/server';
import {
  createSchemaFormHandler, defineNativeFormActions, defineNativeFormView, defineSchemaForm, createFormState, getFormProps, schemaFormWireManifest, FormHttpError,
  getSchemaFieldProps, prepareNativeCollectionRows, renderNativeErrorSummary, renderNativeField, renderAttributes, renderFieldErrors, escapeHtml,
  bindContractAction, createContractFormRouter, defineContractFormView, defineFormContract, getKeyedRowProps, rowOrderName,
  CONTRACT_SUBMISSION_MEDIA_TYPE, STRUCTURED_SUBMISSION_MEDIA_TYPE,
} from '@0disoft/typehtml/v1';
import {toNodeListener} from '@0disoft/typehtml/adapters/node';
import {defineNativeFormVerification, writeBrowserSubmissionEvidence} from '@0disoft/typehtml/testing';
import {App} from './ReactApp.mjs';
import SvelteApp from './SvelteComponent-server.mjs';
const require=createRequire(import.meta.url);
const props=JSON.parse(await readFile('props.json','utf8'));
const pages={};
function registerPage(framework,state,appProps) {
  const content=framework==='react'?renderToString(React.createElement(React.StrictMode,null,React.createElement(App,appProps))):render(SvelteApp,{props:appProps}).body;
  pages[`/${framework}?state=${state}`]=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${framework} hydration fixture</title></head><body><div id="root">${content}</div><script type="application/json" id="props">${JSON.stringify(appProps).replaceAll('<','\\u003c')}</script><script type="module" src="/${framework}.js"></script></body></html>`;
}
for(const framework of ['react','svelte'])for(const state of ['initial','invalid','structured','structuredRows']) {
  registerPage(framework,state,{markup:props[state],structured:state.startsWith('structured')});
}
const bundles=Object.fromEntries(await Promise.all(['react','svelte'].map(async f=>[`/${f}.js`,await readFile(`${f}.js`)])));
let nativeViewListener;
let nativeRowsListener;
let structuredListener;
let rowValidationListener;
const server=createServer((req,res)=>{
  if(req.url?.startsWith('/native-view')){void nativeViewListener(req,res);return;}
  if(req.url?.startsWith('/native-rows')){void nativeRowsListener(req,res);return;}
  if(req.url?.startsWith('/structured/')){void structuredListener(req,res);return;}
  if(req.url?.startsWith('/row-validation')){void rowValidationListener(req,res);return;}
  if(req.url==='/submit'&&req.method==='POST') {
    const chunks=[];
    req.on('data',chunk=>chunks.push(chunk));
    req.on('end',()=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify([...new URLSearchParams(Buffer.concat(chunks).toString())]));});
    return;
  }
  if(req.url==='/favicon.ico'){res.writeHead(204);res.end();return;}
  if(bundles[req.url]){res.writeHead(200,{'content-type':'text/javascript'});res.end(bundles[req.url]);return;}
  if(pages[req.url]){res.writeHead(200,{'content-type':'text/html'});res.end(pages[req.url]);return;}
  res.writeHead(404);res.end();
});
let browser;
const checks=[];
const errors=[];
function observeErrors(page, label) {
  page.on('pageerror',e=>errors.push(`${label}: ${e.message}`));
  page.on('console',m=>{if(['error','warning'].includes(m.type()))errors.push(`${label}: ${m.text()}`);});
}
async function accessibility(page) {
  await page.addScriptTag({path:require.resolve('axe-core/axe.min.js')});
  const audit=await page.evaluate(()=>window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}}));
  assert.deepEqual(audit.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)})),[]);
  return {passes:audit.passes.length,manualReview:audit.incomplete.map(v=>v.id)};
}
async function verifyNativeView(browser, origin) {
  const input={'~standard':{version:1,vendor:'browser-fixture',validate(value){
    return value.name.trim() ? {value} : {issues:[{path:['name'],message:'Enter a name'}]};
  }}};
  const define=(id,path,nonempty=false)=>defineSchemaForm({id,path,
    fields:{name:{type:'string',required:true,...(nonempty?{minLength:1}:{})}},input,output:input});
  const save=define('native.save','/native-view/save',true);
  const preview=define('native.preview','/native-view/preview');
  const native=defineNativeFormActions(save,{additionalActions:[{form:preview,label:'Preview',formNoValidate:true}]});
  const view=defineNativeFormView(save,{summaryAutofocus:true,submitLabel:'Save',
    fields:{name:{id:'shared-name',label:'Display name'}},...native.viewOptions});
  const handler=(form)=>createSchemaFormHandler(form,{
    allowedOrigins:[origin],authenticate:()=>({id:'fixture'}),csrfToken:()=>'fixture-token',authorize:()=>true,
    execute:({input})=>{
      if(input.name==='Conflict fixture') throw new FormHttpError(409,'FIXTURE_CONFLICT');
      return input;
    },project:(value)=>value,
    success:()=>({location:`/native-view/done?action=${form.id}`}),errors:{view},
  });
  const actions=new Map([[save.path,handler(save)],[preview.path,handler(preview)]]);
  let primaryPosts=0;
  nativeViewListener=toNodeListener((request)=>{
    const {pathname,searchParams}=new URL(request.url);
    if(pathname==='/native-view')return new Response(view.render(searchParams.has('stale')?'stale-fixture-token':'fixture-token'),
      {headers:{'content-type':'text/html; charset=utf-8'}});
    if(pathname==='/native-view/done')return new Response('Done');
    if(pathname===save.path&&request.method==='POST')primaryPosts++;
    return actions.get(pathname)?.(request) ?? new Response(null,{status:404});
  },{origin});
  const page=await browser.newPage({javaScriptEnabled:false});
  async function observe(response, captureBody) {
    return { request: {method:response.request().method(),url:response.request().url()},
      response:new Response(captureBody ? await response.body() : null, {
        status:response.status(),headers:captureBody ? {'content-type':await response.headerValue('content-type')} : {},
      }) };
  }
  try {
    const initialEvidence=await observe(await page.goto(origin+'/native-view'),true);
    const field=page.getByRole('textbox',{name:'Display name'});
    const previewButton=page.getByRole('button',{name:'Preview'});
    const saveButton=page.getByRole('button',{name:'Save'});
    assert.equal(await saveButton.getAttribute('formnovalidate'),null);
    assert.equal(await previewButton.getAttribute('formnovalidate'),'');
    await saveButton.click();
    assert.equal(await field.evaluate(element=>element.validity.valueMissing),true);
    assert.equal(page.url(),origin+'/native-view');
    assert.equal(primaryPosts,0);
    // Firefox's native required-field popup can intercept the next pointer click.
    if (browser.browserType().name() === 'firefox') {
      await previewButton.focus();
      await page.locator('button:focus').waitFor();
    }
    const rejected=page.waitForResponse(response=>response.url()===origin+preview.path);
    await previewButton.click();
    const invalidEvidence=await observe(await rejected,true);
    assert.equal(invalidEvidence.response.status,422);
    assert.equal(await field.inputValue(),'');
    assert.equal(await page.locator('form').getAttribute('action'),save.path);
    assert.equal(await previewButton.getAttribute('formaction'),preview.path);
    await page.locator('[data-typehtml-error-summary]:focus').waitFor();
    const link=page.getByRole('link',{name:'Enter a name'});
    await link.focus();
    await page.keyboard.press('Enter');
    assert.equal(await field.evaluate(element=>element===document.activeElement),true);
    await field.fill('Ada');
    const corrected=page.waitForResponse(response=>response.url()===origin+preview.path);
    await previewButton.click();
    const correctedEvidence=await observe(await corrected,false);
    assert.equal(correctedEvidence.response.status,303);
    await page.waitForURL(origin+'/native-view/done?action=native.preview');
    assert.equal(await page.locator('body').textContent(),'Done');
    await page.goto(origin+'/native-view');
    await field.fill('Ada');
    const saved=page.waitForResponse(response=>response.url()===origin+save.path);
    await field.press('Enter');
    assert.equal((await saved).status(),303);
    assert.equal(primaryPosts,1);
    await page.waitForURL(origin+'/native-view/done?action=native.save');
    const plan=defineNativeFormVerification(save,native,{
      contracts:{
        [save.id]:{source:'save.json',baseline:'save.json',outDir:'generated-save'},
        [preview.id]:{source:'preview.json',baseline:'preview.json',outDir:'generated-preview'},
      },
      scenarios:[{id:'preview',actionId:preview.id,initial:{id:'initial',path:'/native-view'},
        invalid:{id:'invalid',entries:[['name','']]},corrected:{entries:[['name','Ada']],location:'/native-view/done?action=native.preview'}}],
    });
    const root=await mkdtemp(resolve('native-browser-evidence-'));
    const cli=join(dirname(require.resolve('@0disoft/typehtml/package.json')),'dist','cli.js');
    const callCli=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8'}));
    await Promise.all([writeFile(join(root,'save.json'),JSON.stringify(schemaFormWireManifest(save))),
      writeFile(join(root,'preview.json'),JSON.stringify(schemaFormWireManifest(preview)))]);
    const config=plan.config({doctorConfig:'capture/doctor.config.json',browserReport:'capture/browser-submissions.json'});
    for(const {source,outDir} of config.generation) callCli('generate','--contract',source,'--out-dir',outDir);
    await writeBrowserSubmissionEvidence({origin,javaScriptEnabled:false,redactFields:['name'],scenarios:[{
      id:'preview',binding:native.binding,action:preview,initial:{...initialEvidence,stateId:'initial'},
      invalid:{...invalidEvidence,stateId:'invalid'},corrected:correctedEvidence,
    }]},{root,directory:join(root,'capture'),inputs:plan.inputs});
    await writeFile(join(root,'verify.json'),JSON.stringify(config));
    const verified=callCli('verify','--config','verify.json');
    assert.equal(verified.status,'passed');
    const browserStep=verified.steps.find(({kind})=>kind==='browser-evidence');
    assert.equal(browserStep.result.status,'verified');
    assert.equal(browserStep.result.scenarios[0].action.id,preview.id);
    assert.deepEqual(browserStep.result.scenarios[0].steps.map(({method,httpStatus})=>[method,httpStatus]),[['GET',200],['POST',422],['POST',303]]);
    assert.ok(verified.links.length===4&&verified.links.every(({status})=>status==='verified'));
    const endings=[
      {status:303,name:'Ada'},
      {status:422,name:''},
      {status:403,name:'Ada',query:'?stale=1'},
      {status:409,name:'Conflict fixture'},
    ];
    const extendedScenarios=[];
    const required=[];
    for(const {status,name,query=''} of endings) {
      const id='preview-'+status;
      const initialStateId=id+'-initial';
      const invalidStateId=status===422?id+'-invalid':undefined;
      const initial=await observe(await page.goto(origin+'/native-view'+query),true);
      assert.equal(initial.response.status,200);
      await field.fill(name);
      const submitted=page.waitForResponse(response=>response.request().method()==='POST'&&response.url()===origin+preview.path);
      await previewButton.click();
      const post=await observe(await submitted,invalidStateId!==undefined);
      assert.equal(post.response.status,status);
      await page.waitForURL(status===303?`${origin}/native-view/done?action=native.preview`:origin+preview.path);
      extendedScenarios.push({id,binding:native.binding,action:preview,steps:[
        {...initial,stateId:initialStateId},invalidStateId===undefined?post:{...post,stateId:invalidStateId},
      ]});
      required.push({id,formId:save.id,actionId:preview.id,statuses:[200,status],initialStateId,
        ...(invalidStateId===undefined?{}:{invalidStateId})});
    }
    const states=required.flatMap(({initialStateId,invalidStateId})=>invalidStateId===undefined?[initialStateId]:[initialStateId,invalidStateId]);
    const extendedCapture=join(root,'capture-v2');
    await writeBrowserSubmissionEvidence({format:'typehtml-browser-submission/2',origin,javaScriptEnabled:false,
      redactFields:['name'],scenarios:extendedScenarios},{root,directory:extendedCapture,inputs:plan.inputs});
    assert.deepEqual((await readdir(extendedCapture)).filter(file=>file.endsWith('.html')).sort(),states.map(id=>id+'.html').sort());
    await writeFile(join(root,'verify-v2.json'),JSON.stringify({
      ...config,doctor:{config:'capture-v2/doctor.config.json',states},
      contracts:config.contracts.map(contract=>({...contract,actions:states.map(stateId=>({...contract.actions[0],stateId}))})),
      browserEvidence:{path:'capture-v2/browser-submissions.json',profile:'v2',required},
    }));
    const extendedReport=callCli('verify','--config','verify-v2.json');
    assert.equal(extendedReport.status,'passed');
    assert.ok(extendedReport.links.length===10&&extendedReport.links.every(({status})=>status==='verified'));
    const extendedStep=extendedReport.steps.find(({kind})=>kind==='browser-evidence');
    const verifiedStatuses=extendedStep.result.scenarios.map(({steps})=>steps.map(({httpStatus})=>httpStatus));
    assert.deepEqual(verifiedStatuses,endings.map(({status})=>[200,status]));
    return {nativeView:true,javaScript:false,primaryConstraintValidation:true,secondary422:true,errorFocus:true,corrected303:true,enterUsesPrimary:true,
      browserEvidenceVerified:true,browserAction:preview.id,browserEvidenceV2Verified:verifiedStatuses};
  } finally {await page.close();}
}

async function verifyNativeRows(browser, origin, layout) {
  const identity={'~standard':{version:1,vendor:'browser-fixture',validate:value=>({value})}};
  const input={'~standard':{version:1,vendor:'browser-fixture',validate(value){
    const index=value.items.findIndex(row=>row.quantity==='invalid');
    return index<0 ? {value} : {issues:[{path:['items',index,'quantity'],message:'Fix the row quantity'}]};
  }}};
  const define=(id,path)=>defineSchemaForm({
    id,path,fields:{},input,output:identity,multipart:{},uploads:{attachment:{required:true}},
    collections:{items:{maxItems:3,rowKey:'key',fields:{
      key:{type:'string',required:true,minLength:1,maxLength:16},quantity:{type:'string',required:true},
    }}},
  });
  const save=define('rows.save','/native-rows/save');
  const preview=define('rows.preview','/native-rows/preview');
  const first={key:'a',value:{quantity:'first'}};
  const second={key:'b',value:{quantity:'second'}};
  const view=(items)=>defineNativeFormView(save,{
    collectionRows:()=>({items}), additionalActions:[{form:preview,label:'Preview rows'}],
  });
  const normal=view([first,second]);
  const reordered=view([second,first]);
  const csrf='row-fixture-token';
  const customInvalid=({rawValues,issues,csrfToken})=>{
    const prepared=prepareNativeCollectionRows(save,createFormState(rawValues,issues),{items:[first,second]});
    const {state,fieldId,hiddenKeys}=prepared;
    const summary=renderNativeErrorSummary(state,{fieldId});
    const rows=prepared.rows('items').map(row=>{
      const key=hiddenKeys[row.keyName];
      const keyMarkup=key===undefined?renderNativeField(save,row.keyName,state):`<input${renderAttributes(key)}>`;
      const name=row.name('quantity');
      const props=getSchemaFieldProps(save,name,{state});
      const input=renderAttributes({...props,autofocus:state.issues[0]?.field===name});
      return `${keyMarkup}<label for="${fieldId(name)}">Quantity</label><input${input}>${renderFieldErrors(state,name,fieldId(name)+'-error')}`;
    }).join('');
    const file=renderNativeField(save,'attachment',state,{hint:'Select the file again before submitting.'});
    return '<!doctype html><html lang="en"><meta charset="utf-8"><title>Custom rows</title><main data-layout="custom">'+summary+
      `<form${renderAttributes(getFormProps(save))}><input${renderAttributes({type:'hidden',name:'_bc_csrf',value:csrfToken})}>${rows}${file}`+
      `<button type="submit">Save</button><button${renderAttributes({type:'submit',formaction:preview.path})}>Preview rows</button></form></main></html>`;
  };
  const handle=createSchemaFormHandler(preview,{
    allowedOrigins:[origin], authenticate:()=>({id:'fixture'}), csrfToken:()=>csrf, authorize:()=>true,
    execute:({input})=>{
      assert.deepEqual(input.items.map(({key,quantity})=>[key,quantity]),[['a','first'],['b','corrected']]);
      assert.equal(input.attachment.name,'reselected.txt');
      return 'Done';
    },
    project:value=>value, success:()=>({location:'/native-rows/done'}),
    ...(layout==='custom'?{invalid:customInvalid}:{errors:{view:normal}}),
  });
  const response=markup=>new Response(markup,{headers:{'content-type':'text/html; charset=utf-8'}});
  nativeRowsListener=toNodeListener((request)=>{
    const {pathname}=new URL(request.url);
    if(pathname==='/native-rows')return response(normal.render(csrf).replace('</main>',
      '<form method="post" action="/native-rows/reorder"><button>Reverse rows</button></form></main>'));
    if(pathname==='/native-rows/reorder'&&request.method==='POST')return response(reordered.render(csrf));
    if(pathname===preview.path)return handle(request);
    if(pathname==='/native-rows/done')return new Response('Rows saved');
    return new Response(null,{status:404});
  },{origin});
  const page=await browser.newPage({javaScriptEnabled:false});
  try {
    await page.goto(origin+'/native-rows');
    await page.getByRole('button',{name:'Reverse rows'}).click();
    await page.waitForURL(origin+'/native-rows/reorder');
    assert.equal(await page.locator('input[name="items[0].key"]').inputValue(),'b');
    const field=page.locator('input[name="items[0].quantity"]');
    const stableId=await field.getAttribute('id');
    assert.ok(stableId);
    await field.fill('invalid');
    const file=page.locator('input[name="attachment"]');
    await file.setInputFiles({name:'first.txt',mimeType:'text/plain',buffer:Buffer.from('synthetic')});
    const button=page.getByRole('button',{name:'Preview rows'});
    const rejected=page.waitForResponse(reply=>reply.url()===origin+preview.path);
    await button.click();
    assert.equal((await rejected).status(),422);
    const restored=page.locator(`[id="${stableId}"]`);
    await page.locator(`[id="${stableId}"]:focus`).waitFor();
    assert.equal(await page.locator('[data-layout="custom"]').count(),layout==='custom'?1:0);
    assert.equal(await restored.getAttribute('name'),'items[1].quantity');
    assert.equal(await restored.inputValue(),'invalid');
    assert.equal(await page.getByRole('link',{name:'Fix the row quantity'}).getAttribute('href'),`#${stableId}`);
    assert.equal(await file.inputValue(),'');
    await page.getByText('Select the file again before submitting.').waitFor();
    await restored.fill('corrected');
    await file.setInputFiles({name:'reselected.txt',mimeType:'text/plain',buffer:Buffer.from('synthetic')});
    const accepted=page.waitForResponse(reply=>reply.url()===origin+preview.path);
    await button.click();
    assert.equal((await accepted).status(),303);
    await page.waitForURL(origin+'/native-rows/done');
    return { nativeRows:true, layout, javaScript:false, reordered:true, secondary422:true, stableId:true, fieldFocus:true, fileReselected:true, corrected303:true };
  } finally {await page.close();}
}

async function observePairedResponse(response, html=false) {
  // The fixture bootstrap script duplicates initial values. Capture the application HTML.
  const body=html?(await response.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,''):null;
  const headers={};
  for(const name of ['content-type','location']) {
    const value=await response.headerValue(name);
    if(value!==null)headers[name]=value;
  }
  return {request:{method:response.request().method(),url:response.url()},response:new Response(body,{status:response.status(),headers})};
}

async function verifyPairedEvidence(origin, forms, pairs, engine) {
  const root=resolve(`paired-${process.env.NODE_ENV}-${engine}`);
  await mkdir(root);
  const primary=forms.get('save');
  const native=defineNativeFormActions(primary,{additionalActions:[
    {form:forms.get('preview'),label:'Preview',formNoValidate:true},{form:forms.get('fallback'),label:'Native fallback'},
  ]});
  const cli=join(dirname(require.resolve('@0disoft/typehtml/package.json')),'dist','cli.js');
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,...args],{cwd:root,encoding:'utf8'}));
  const generation=[];
  const comparisons=[];
  const contracts=[];
  const inputs=[];
  const states=[...pairs.keys()].flatMap(id=>[
    `${id}-native-initial`,`${id}-native-invalid`,`${id}-enhanced-initial`,`${id}-enhanced-dom`,
  ]);
  for(const [id,form] of forms) {
    const source=`${id}.json`;
    const outDir=`generated-${id}`;
    await writeFile(join(root,source),JSON.stringify(schemaFormWireManifest(form)));
    run('generate','--contract',source,'--out-dir',outDir);
    generation.push({id,source,outDir});
    comparisons.push({id,before:source,after:source,failOn:'breaking',profile:'v5'});
    inputs.push({kind:'form-projection',path:`${outDir}/form-check.generated.json`});
    contracts.push({generation:id,comparison:id,actions:states.map(stateId=>({stateId,formId:primary.id,actionId:form.id}))});
  }
  const scenarios=[...pairs].map(([id,pair])=>({id,binding:native.binding,action:forms.get(pair.action),native:pair.native,enhanced:pair.enhanced,
    hostObservations:{nativeInvalidPosts:pair.nativeInvalidPosts,nativeSuccessPosts:pair.nativeSuccessPosts,
      enhancedInvalidPosts:pair.enhancedInvalidPosts,enhancedSuccessPosts:pair.enhancedSuccessPosts,enhancedSummaryFocused:pair.enhancedSummaryFocused}}));
  const saved=await writeBrowserSubmissionEvidence({format:'typehtml-browser-submission/3',origin,scenarios,
    redactFields:['name','colors','notes']},
  {root,directory:join(root,'capture'),inputs});
  const required=scenarios.map(({id,action})=>({id,formId:primary.id,actionId:action.id,location:`/structured/done?action=${pairs.get(id).action}`,
    nativeInitialStateId:`${id}-native-initial`,nativeInvalidStateId:`${id}-native-invalid`,
    enhancedInitialStateId:`${id}-enhanced-initial`,enhancedDomStateId:`${id}-enhanced-dom`}));
  await writeFile(join(root,'verify.json'),JSON.stringify({format:'typehtml-verify/3',generation,comparisons,contracts,
    doctor:{config:'capture/doctor.config.json',states},
    browserEvidence:{path:'capture/browser-submissions.json',profile:'v3',required}},null,2));
  const result=spawnSync(process.execPath,[cli,'verify','--config','verify.json'],{cwd:root,encoding:'utf8',maxBuffer:4*1024*1024});
  if(result.error)throw result.error;
  if(!result.stdout)throw new Error(`paired verify produced no report (exit ${result.status}): ${result.stderr}`);
  const verified=JSON.parse(result.stdout);
  await writeFile(join(root,'verified.json'),JSON.stringify(verified,null,2));
  if(result.status!==0){
    const diagnostics=verified.steps.filter(step=>step.exitCode!==0).map(({kind,exitCode,error,result})=>({kind,exitCode,error,
      reason:result?.reason,stateId:result?.stateId,
      findings:result?.report?.findings?.filter(({severity,outcome})=>severity==='error'||outcome==='defect')
        .slice(0,6).map(({ruleId,note,evidenceRef})=>({ruleId,note,path:evidenceRef?.path})),
    }));
    const links=verified.links.filter(link=>link.status!=='verified').slice(0,4).map(({stateId,actionId,status,reason})=>({stateId,actionId,status,reason}));
    throw new Error(`paired verify exit ${result.status}: ${JSON.stringify({details:diagnostics,links})}`);
  }
  const browserStep=verified.steps.find(({kind})=>kind==='browser-evidence');
  assert.equal(browserStep.result.status,'verified');
  assert.equal(browserStep.result.scenarios.length,4);
  assert.equal(verified.links.length,states.length*forms.size);
  assert.ok(verified.links.every(({status})=>status==='verified'));
  return {profile:saved.report.format,pairedScenarios:scenarios.length,verifiedContractLinks:verified.links.length};
}

async function verifyStructuredSubmission(browser, origin, engine) {
  const fields={name:{type:'string',required:true},colors:{type:'array',items:{type:'string'}},notes:{type:'string'},intent:{type:'string',required:true}};
  const collections={items:{maxItems:2,rowKey:'rowId',fields:{rowId:{type:'string',required:true,minLength:1,maxLength:64},title:{type:'string',required:true}}}};
  const input={'~standard':{version:1,vendor:'browser-fixture',validate(value){
    const issues=[];
    if(value.name.trim().length<2)issues.push({path:['name'],message:'Internal validator diagnostic'});
    if(value.items?.[0]?.title==='X')issues.push({path:['items',0,'title'],message:'Internal row diagnostic'});
    if(value.items?.[1]?.title==='Y')issues.push({path:['items',1,'title'],message:'Internal removed row diagnostic'});
    return issues.length===0?{value}:{issues};
  }}};
  const output={'~standard':{version:1,vendor:'browser-fixture',validate:value=>({value})}};
  const attempts=[];
  const effects=[];
  const forms=new Map();
  const pairs=new Map();
  let gate;
  const actions=new Map(['save','preview','fallback','rows'].map(action=>{
    const path=`/structured/${action}`;
    const form=defineSchemaForm({id:`structured.${action}`,path,fields,input,output,...(action==='rows'?{collections}:{}),
      ...(action==='preview'?{multipart:{},uploads:{attachment:{}}}:{})});
    if(action!=='rows')forms.set(action,form);
    const handler=createSchemaFormHandler(form,{
      allowedOrigins:[origin],authenticate:()=>({id:'fixture'}),csrfToken:()=>'structured-token',authorize:()=>true,
      structuredSubmission:{fields:['name','items[0].title','items[1].title'],values:['name','colors','notes','items[0].title','items[1].title'],messages:{SCHEMA:'Enter two characters'}},
      invalid:({rawValues})=>`<!doctype html><meta charset="utf-8"><section data-typehtml-error-summary tabindex="-1" autofocus><a href="#structured-name">Enter two characters</a></section>${(action==='rows'?props.structuredRows:props.structured).replace('value="Ada"',()=>`value="${escapeHtml(rawValues.name)}"`)}`,
      async execute({input}){
        if(input.name==='Fail fixture')throw new FormHttpError(409,'FIXTURE_CONFLICT');
        effects.push({action,intent:input.intent,colors:input.colors,notes:input.notes,attachment:input.attachment?.name});
        return action;
      },project:value=>value,success:()=>({location:`/structured/done?action=${action}`}),
    });
    return [path,handler];
  }));
  structuredListener=toNodeListener(async request=>{
    const {pathname}=new URL(request.url);
    if(pathname==='/structured/done')return new Response('Done');
    const structured=request.headers.get('accept')===STRUCTURED_SUBMISSION_MEDIA_TYPE;
    attempts.push({pathname,structured,contentType:request.headers.get('content-type')});
    if(gate&&structured)await gate;
    return actions.get(pathname)?.(request)??new Response(null,{status:404});
  },{origin});

  for(const framework of ['react','svelte'])for(const javascript of [false,true]) {
    const page=await browser.newPage({javaScriptEnabled:javascript});
    page.on('pageerror',error=>errors.push(`${framework}/structured: ${error.message}`));
    const start=attempts.length;
    const open=async(state='structured')=>{
      const response=await page.goto(`${origin}/${framework}?state=${state}`);
      if(javascript){
        await page.waitForFunction(()=>window.ready);
        await page.evaluate(mediaType=>{
          const fetch=window.fetch.bind(window);
          window.fetch=async function (...args){
            const response=await fetch(...args);
            if(response.status===200&&response.headers.get('content-type')?.split(';',1)[0]===mediaType){
              const {format,status,location}=await response.clone().json();
              // The app navigates immediately on success, so keep the browser's
              // observation across the same-origin navigation.
              sessionStorage.setItem('paired-success:'+new URL(response.url).pathname,JSON.stringify({format,status,location}));
            }
            return response;
          };
        },STRUCTURED_SUBMISSION_MEDIA_TYPE);
      }
      return response;
    };
    const name=page.getByRole('textbox',{name:'Display name'});
    const reply=action=>page.waitForResponse(response=>response.url()===`${origin}/structured/${action}`);
    const summary=page.locator('[data-recovery-scope] [data-typehtml-error-summary]');
    const save=page.getByRole('button',{name:'Save',exact:true});
    const previewButton=page.getByRole('button',{name:'Preview',exact:true});
    const capturePair=async(action,initialObservation,invalidResponse,invalidPosts)=>{
      const id=`${framework}-${action}`;
      const mode=javascript?'enhanced':'native';
      const pair=pairs.get(id)??{action};
      const initial={...initialObservation,stateId:`${id}-${mode}-initial`};
      const invalid=await observePairedResponse(invalidResponse,!javascript);
      if(javascript) {
        pair.enhancedSummaryFocused=await summary.evaluate(element=>element===document.activeElement);
        invalid.dom={stateId:`${id}-enhanced-dom`,url:page.url(),html:await page.locator('[data-recovery-scope]').evaluate(root=>root.outerHTML)};
      } else invalid.stateId=`${id}-native-invalid`;
      pair[mode]={initial,invalid};
      pair[`${mode}InvalidPosts`]=invalidPosts;
      pairs.set(id,pair);
      return async (response,successPosts)=>{
        const success={...await observePairedResponse(response),destinationUrl:page.url()};
        if(javascript){
          const result=await page.evaluate(path=>{
            const key='paired-success:'+path;
            const observed=sessionStorage.getItem(key);
            sessionStorage.removeItem(key);
            return JSON.parse(observed);
          },`/structured/${action}`);
          assert.equal(result.format,'typehtml-submission-result/1');
          assert.equal(result.status,'success');
          success.location=result.location;
        }
        pair[mode].success=success;
        pair[`${mode}SuccessPosts`]=successPosts;
      };
    };
    try {
      const initial=await observePairedResponse(await open(),true);
      await name.fill('A');
      let release;
      const invalid=reply('save');
      if(javascript){
        const started=page.waitForRequest(request=>request.url()===`${origin}/structured/save`&&
          request.headers().accept===STRUCTURED_SUBMISSION_MEDIA_TYPE);
        gate=new Promise(resolve=>{release=resolve;});
        // Dispatch both submissions while the first request is in flight.
        try {
          await Promise.all([started,save.click()]);
          await save.click();
        } finally {release();gate=undefined;}
      } else {
        await save.click();
        assert.equal((await invalid).status(),422);
        await page.waitForURL(`${origin}/structured/save`);
      }
      assert.equal((await invalid).status(),422);
      assert.equal(await name.inputValue(),'A');
      if(javascript){
        await page.waitForFunction(()=>document.activeElement?.matches('[data-recovery-scope] [data-typehtml-error-summary]'));
        assert.equal(await summary.locator('[data-error-field]').getAttribute('href'),'#structured-name');
        assert.equal(await name.getAttribute('aria-invalid'),'true');
        assert.equal(await summary.getAttribute('data-colors'),'red,blue');
        assert.equal(await page.getByRole('checkbox',{name:'Red'}).isChecked(),true);
        assert.equal(await page.getByRole('checkbox',{name:'Blue'}).isChecked(),true);
        assert.deepEqual(new Set((await summary.getAttribute('data-restored-fields')).split(' ')),
          new Set(['name','notes']));
      } else {
        const nativeSummary=page.locator('[data-typehtml-error-summary]');
        assert.equal(await nativeSummary.getByRole('link',{name:'Enter two characters'}).getAttribute('href'),'#structured-name');
        await page.locator('[data-typehtml-error-summary]:focus').waitFor();
      }
      assert.equal(attempts.length,start+1);
      const saveSuccess=await capturePair('save',initial,await invalid,attempts.length-start);
      await name.fill('Ada');
      const accepted=reply('save');
      await page.getByRole('button',{name:'Save',exact:true}).click();
      assert.equal((await accepted).status(),javascript?200:303);
      await page.waitForURL(`${origin}/structured/done?action=save`);
      await saveSuccess(await accepted,attempts.length-start-1);
      assert.deepEqual(effects.at(-1),{action:'save',intent:'save',colors:['red','blue'],notes:'First\r\nSecond',attachment:undefined});

      const previewInitial=await observePairedResponse(await open(),true);
      const beforePreview=attempts.length;
      await name.fill('A');
      const previewInvalid=reply('preview');
      await previewButton.click();
      assert.equal((await previewInvalid).status(),422);
      if(javascript)await page.waitForFunction(()=>document.activeElement?.matches('[data-recovery-scope] [data-typehtml-error-summary]'));
      else await page.waitForURL(`${origin}/structured/preview`);
      const previewSuccess=await capturePair('preview',previewInitial,await previewInvalid,attempts.length-beforePreview);
      await name.fill('Ada');
      const file=page.getByLabel('Attachment');
      if(javascript)await file.evaluate(input=>{input.disabled=false;});
      if(javascript)await file.setInputFiles({name:'example.txt',mimeType:'text/plain',buffer:Buffer.from('fixture')});
      const preview=reply('preview');
      await previewButton.click();
      assert.equal((await preview).status(),javascript?200:303);
      await page.waitForURL(`${origin}/structured/done?action=preview`);
      await previewSuccess(await preview,attempts.length-beforePreview-1);
      assert.deepEqual(effects.at(-1),{action:'preview',intent:'preview',colors:['red','blue'],notes:'First\r\nSecond',attachment:javascript?'example.txt':undefined});

      if(javascript){
        await open('structuredRows');
        await name.fill('A');
        const firstItem=page.getByRole('textbox',{name:'First item'});
        const secondItem=page.getByRole('textbox',{name:'Second item'});
        await firstItem.fill('X');
        await secondItem.fill('Y');
        const invalid=reply('rows');
        const started=page.waitForRequest(request=>request.url()===`${origin}/structured/rows`&&
          request.headers().accept===STRUCTURED_SUBMISSION_MEDIA_TYPE);
        gate=new Promise(resolve=>{release=resolve;});
        try {
          await Promise.all([started,save.click()]);
          await name.fill('Newer edit');
          // Simulate an unkeyed UI reusing the same nodes for the reordered rows.
          // Give the row values their old text at each index to isolate the row-key check.
          await firstItem.evaluate(input=>{
            const form=input.form;
            form.elements.namedItem('items[0].rowId').value='milk';
            form.elements.namedItem('items[1].rowId').remove();
            form.elements.namedItem('items[1].title').closest('label').remove();
          });
        } finally {release();gate=undefined;}
        assert.equal((await invalid).status(),422);
        await page.waitForFunction(()=>document.activeElement?.matches('[data-recovery-scope] [data-typehtml-error-summary]'));
        assert.equal(await name.inputValue(),'Newer edit');
        assert.equal(await name.getAttribute('aria-invalid'),null);
        assert.equal(await firstItem.inputValue(),'X');
        assert.equal(await secondItem.count(),0);
        assert.equal(await summary.locator('[data-error-field]').count(),0);
        assert.equal(await summary.getByText('Enter two characters',{exact:true}).count(),3);
        assert.deepEqual(new Set((await summary.getAttribute('data-restored-fields')).split(' ')),new Set(['notes']));

        await open();
        await name.fill('A');
        await page.evaluate(() => {
          window.afterFeedbackCommit=()=>new Promise(resolve=>{window.releaseFeedback=resolve;});
        });
        const cancelled=reply('save');
        await save.click();
        assert.equal((await cancelled).status(),422);
        await page.waitForFunction(()=>typeof window.releaseFeedback==='function');
        assert.equal(await summary.count(),1);
        assert.equal(await summary.evaluate(element=>element===document.activeElement),false);
        await save.click();
        await page.getByRole('button',{name:'Cancel task',exact:true}).click();
        await page.waitForFunction(()=>document.getElementById('status').textContent==='cancelled');
        assert.equal(await page.evaluate(async()=>{
          window.releaseFeedback();
          await new Promise(resolve=>requestAnimationFrame(resolve));
          return document.activeElement?.matches('[data-recovery-scope] [data-typehtml-error-summary]');
        }),false);

        await open();
        await name.fill('Fail fixture');
        const rejected=reply('save');
        await page.getByRole('button',{name:'Save',exact:true}).click();
        assert.equal((await rejected).status(),409);
        await page.waitForFunction(()=>document.getElementById('status').textContent==='error');
        assert.equal(attempts.length,start+7);
        await name.fill('Ada');
        const fallback=reply('fallback');
        await page.getByRole('button',{name:'Native fallback',exact:true}).click();
        assert.equal((await fallback).status(),303);
        await page.waitForURL(`${origin}/structured/done?action=fallback`);

        await open();
        await page.evaluate(()=>{
          const NativeFormData=window.FormData;
          window.FormData=class extends NativeFormData {
            constructor(form) {
              if(form?.isConnected)sessionStorage.setItem('constructed-real-form','yes');
              super(form);
            }
          };
        });
        const unsupported=reply('preview');
        await page.getByRole('button',{name:'Preview',exact:true}).click();
        assert.equal((await unsupported).status(),303);
        await page.waitForURL(`${origin}/structured/done?action=preview`);
        assert.equal(await page.evaluate(()=>sessionStorage.getItem('constructed-real-form')),null);
        assert.deepEqual(effects.at(-1),{action:'preview',intent:'preview',colors:['red','blue'],notes:'First\r\nSecond',attachment:undefined});
      }
      assert.deepEqual(attempts.slice(start).map(({pathname,structured,contentType})=>[pathname,structured,contentType.split(';')[0]]),[
        ['/structured/save',javascript,'application/x-www-form-urlencoded'],['/structured/save',javascript,'application/x-www-form-urlencoded'],
        ['/structured/preview',javascript,'multipart/form-data'],['/structured/preview',javascript,'multipart/form-data'],...(javascript?[
          ['/structured/rows',true,'application/x-www-form-urlencoded'],['/structured/save',true,'application/x-www-form-urlencoded'],
          ['/structured/save',true,'application/x-www-form-urlencoded'],
          ['/structured/fallback',false,'application/x-www-form-urlencoded'],['/structured/preview',false,'multipart/form-data'],
        ]:[]),
      ]);
      checks.push({framework,structuredSubmission:true,javascript,primary:true,secondaryMultipart:true,restored422:true,summaryFocus:true,
        ...(javascript?{duplicateBlocked:true,unexpectedStatusNotReplayed:true,nativeFallback:true,silentSubmitterFallback:true,
          pendingEditsPreserved:true,reorderedRowErrorsUnlinked:true,removedRowUnlinked:true,cancelledCommitNotFocused:true,scopedSummaryFocus:true}:{})});
    } finally {await page.close();}
  }
  checks.push(await verifyPairedEvidence(origin,forms,pairs,engine));
}
async function verifyActionRowValidation(browser, origin, framework) {
  const path = '/row-validation';
  const token = 'row-validation-token';
  const output = {type:'object',additionalProperties:false,required:['receipt'],properties:{receipt:{type:'string'}}};
  const contract = defineFormContract({
    format:'typehtml-form/2',formId:'order',primaryActionId:'send',fields:{},
    actions:{
      send:{path,label:'Send order',output,validation:{requiredRowFields:{items:['description']}}},
      draft:{path,label:'Save draft',output,formNoValidate:true},
    },
    collections:{items:{maxItems:2,rowKey:'rowId',fields:{
      rowId:{type:'string',required:true,minLength:1,maxLength:64},description:{type:'string'},
    }}},
  });
  const send = bindContractAction(contract,'send',{validateDecoded:value=>({value})});
  const draft = bindContractAction(contract,'draft',{validateDecoded:value=>({value})});
  const {view} = defineContractFormView(contract,send,{
    document:markup=>markup,collectionRows:()=>({items:[
      {key:'pens',value:{description:'Pens'}},{key:'clips',value:{description:''}},
    ]}),
  });
  const actions = Object.fromEntries(Object.values(contract.actions).map(({formId,actionId,contractSha256,wire})=>[actionId,{
    formId,actionId,contractSha256,path:wire.path,
  }]));
  registerPage(framework,'rowValidation',{markup:view.render(token),structured:true,canonical:{actions,primaryActionId:'send'}});
  const results=[];
  const settings = id => ({
    authorize:()=>true,execute:({input})=>{
      results.push({id,items:input.items});
      return {receipt:'fixture'};
    },project:value=>value,success:()=>({location:path+'/done'}),errors:{view},
    structuredSubmission:{fields:['items[].description']},
  });
  const handle = createContractFormRouter(contract,{allowedOrigins:[origin],authenticate:()=>({}),csrfToken:()=>token},
    prepare=>({send:prepare(send,settings('send')),draft:prepare(draft,settings('draft'))}));
  rowValidationListener=toNodeListener(request=>new URL(request.url).pathname===path+'/done' ? new Response('Done') : handle(request),{origin});
  const page=await browser.newPage();
  const label=`${framework}/row-validation`;
  page.on('pageerror',error=>errors.push(`${label}: ${error.message}`));
  page.on('console',message=>{
    if (!['error','warning'].includes(message.type())) return;
    if (message.location().url===origin+path && /^Failed to load resource: the server responded with a status of 422\b/u.test(message.text())) return;
    errors.push(`${label}: ${message.text()}`);
  });
  try {
    const open=async()=>{
      await page.goto(`${origin}/${framework}?state=rowValidation`);
      await page.waitForFunction(()=>window.ready);
    };
    const bad=getKeyedRowProps('items','clips','rowId').field('description');
    const good=getKeyedRowProps('items','pens','rowId').field('description');
    const field=page.locator(`[id="${bad.id}"]`);
    const sendButton=page.getByRole('button',{name:'Send order'});
    const feedback=page.locator('[data-recovery-scope] [data-error-field]');
    const reply=()=>page.waitForResponse(response=>response.url()===origin+path);
    await open();
    await sendButton.click();
    assert.equal(await field.evaluate(element=>element.validity.valueMissing),true);
    const drafted=reply();
    await page.getByRole('button',{name:'Save draft'}).click();
    assert.equal((await drafted).status(),200);
    await page.waitForURL(origin+path+'/done');
    assert.deepEqual(results,[{id:'draft',items:[{rowId:'pens',description:'Pens'},{rowId:'clips',description:''}]}]);
    await open();
    // Bypass browser validation to verify that the server owns the rule.
    await sendButton.evaluate(element=>{element.formNoValidate=true;});
    const initial=reply();
    await sendButton.click();
    assert.equal((await initial).status(),422);
    await feedback.waitFor();
    await page.waitForFunction(()=>document.getElementById('status').textContent==='complete');
    assert.equal(await feedback.getAttribute('href'),'#'+bad.id);
    await page.evaluate(({orderName, goodId, badId})=>{
      const order=[...document.getElementsByName(orderName)];
      order[0].before(order[1]);
      document.getElementById(goodId).closest('p').before(document.getElementById(badId).closest('p'));
    },{orderName:rowOrderName('items'),goodId:good.id,badId:bad.id});
    const reordered=reply();
    await sendButton.click();
    const response=await reordered;
    assert.equal(response.status(),422);
    assert.equal((await response.headerValue('content-type'))?.split(';')[0],CONTRACT_SUBMISSION_MEDIA_TYPE);
    assert.deepEqual((await response.json()).issues.map(issue=>issue.field),[bad.name]);
    await page.waitForFunction(()=>document.getElementById('status').textContent==='complete');
    assert.equal(await feedback.getAttribute('href'),'#'+bad.id);
    assert.equal(results.length,1);
    await field.fill('Clips');
    const submitted=reply();
    await sendButton.click();
    assert.equal((await submitted).status(),200);
    await page.waitForURL(origin+path+'/done');
    assert.deepEqual(results[1],{id:'send',items:[{rowId:'clips',description:'Clips'},{rowId:'pens',description:'Pens'}]});
    return {framework,actionRequiredRows:true,keyedErrorsSurviveReorder:true};
  } finally {await page.close();}
}
try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const engine = process.argv[2] ?? 'chrome';
  if (!['chrome', 'firefox', 'webkit'].includes(engine)) throw new Error('unsupported browser engine');
  browser = engine === 'chrome' ? await chromium.launch({ channel: 'chrome', headless: true })
    : await (engine === 'firefox' ? firefox : webkit).launch({ headless: true });
  checks.push(await verifyNativeView(browser, origin));
  for(const layout of ['default','custom'])checks.push(await verifyNativeRows(browser, origin, layout));
  await verifyStructuredSubmission(browser, origin, engine);
  for(const framework of ['react','svelte']) {
    checks.push(await verifyActionRowValidation(browser, origin, framework));
    checks.push(await verifyChoices(browser,origin,framework));
    const native=await browser.newPage({javaScriptEnabled:false});
    await native.goto(`${origin}/${framework}?state=initial`);
    assert.equal(await native.getByRole('textbox',{name:'Display name'}).inputValue(),'Ada');
    assert.equal(await native.getByRole('textbox',{name:'Notes',exact:true}).inputValue(),'\nFirst\nSecond');
    assert.equal(await native.getByRole('combobox',{name:'Size'}).inputValue(),'M');
    assert.equal(await native.getByRole('radio',{name:'yes',exact:true}).isChecked(),true);
    assert.equal((await native.locator('form#edit').getAttribute('method')).toLowerCase(),'post');
    assert.equal(await native.locator('form#edit').getAttribute('action'),'/submit');
    await native.getByRole('textbox',{name:'Display name'}).fill('Native POST');
    const response= native.waitForResponse(r=>r.url()===`${origin}/submit`);
    await native.getByRole('button',{name:'Save',exact:true}).click();
    assert.deepEqual((await (await response).json()).filter(([key])=>key!=='_bc_csrf'),[['name','Native POST'],['colors','red'],['notes','\r\nFirst\r\nSecond'],['size','M'],['choice','yes']]);
    await native.close();
    const page=await browser.newPage();
    observeErrors(page,framework);
    let release;
    const gate=new Promise(resolve=>{release=resolve;});
    await page.route(`**/${framework}.js`,async route=>{await gate;await route.continue();});
    await page.goto(`${origin}/${framework}?state=initial`,{waitUntil:'commit'});
    await page.getByRole('textbox',{name:'Display name'}).fill('Before hydration');
    await page.getByRole('textbox',{name:'Notes',exact:true}).fill('\nEdited before hydration');
    if(framework==='react')await page.getByRole('textbox',{name:'React props field'}).fill('Edited props');
    await page.evaluate(()=>{window.originalInput=document.querySelector('input[name=name]');});
    await page.locator('#v2 input').fill('42');
    release();
    await page.waitForFunction(()=>window.ready===true);
    await page.evaluate(()=>{const form=document.querySelector('#v2');form.requestSubmit();form.requestSubmit();});
    await page.waitForSelector('#v2 input[aria-invalid=true]');
    assert.deepEqual(await page.evaluate(()=>[window.v2Calls,window.v2Value]),[1,'42']);
    assert.equal(await page.getByRole('textbox',{name:'Display name'}).inputValue(),'Before hydration');
    assert.equal(await page.evaluate(()=>window.originalInput===document.querySelector('input[name=name]')),true);
    assert.equal(await page.getByRole('textbox',{name:'Notes',exact:true}).inputValue(),'\nEdited before hydration');
    if(framework==='react')assert.equal(await page.getByRole('textbox',{name:'React props field'}).inputValue(),'Edited props');
    await page.getByRole('textbox',{name:'Display name'}).fill('After hydration');
    await page.keyboard.press('Tab');
    assert.equal(await page.getByRole('checkbox',{name:'Email updates'}).evaluate(e=>e===document.activeElement),true);
    await page.getByRole('checkbox',{name:'Email updates'}).check();
    await page.getByRole('checkbox',{name:'Blue',exact:true}).check();
    await page.getByRole('combobox',{name:'Size'}).selectOption('S');
    await page.getByRole('radio',{name:'no',exact:true}).check();
    const entries=await page.evaluate(()=>[...new FormData(document.querySelector('form'))]);
    assert.deepEqual(entries.filter(([key])=>key!=='_bc_csrf'),[['name','After hydration'],['enabled','on'],['colors','red'],['colors','blue'],['notes','\nEdited before hydration'],['size','S'],['choice','no']]);
    await page.getByRole('button',{name:'Save',exact:true}).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>document.getElementById('status').textContent==='submitting');
    assert.equal(await page.getByRole('button',{name:'Start task',exact:true}).isDisabled(),true);
    assert.equal(await page.evaluate(async()=>{try{await window.qa.run(()=>1);return 'unexpected';}catch(e){return e.name;}}),'SubmissionPendingError');
    await page.evaluate(()=>{window.oldResolve=window.resolveTask;});
    await page.getByRole('button',{name:'Cancel task',exact:true}).focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(()=>document.getElementById('status').textContent==='cancelled');
    assert.equal(await page.evaluate(()=>window.lastSignal.aborted),true);
    await page.getByRole('button',{name:'Start task',exact:true}).click();
    await page.waitForFunction(()=>document.getElementById('status').textContent==='submitting');
    await page.evaluate(()=>window.oldResolve('stale'));
    assert.equal(await page.locator('#status').textContent(),'submitting');
    await page.evaluate(()=>window.resolveTask('done'));
    await page.waitForFunction(()=>document.getElementById('status').textContent==='complete');
    assert.equal(await page.getByRole('textbox',{name:'Display name'}).inputValue(),'After hydration');
    if(framework==='react') {
      assert.equal(await page.getByRole('textbox',{name:'React props field'}).inputValue(),'Edited props');
      assert.deepEqual(await page.evaluate(()=>window.recovery),[]);
    }
    assert.equal(await page.evaluate(async()=>{const original=new Error('host failed');try{await window.qa.run(()=>Promise.reject(original));}catch(e){return e===original;}}),true);
    await page.waitForFunction(()=>document.getElementById('status').textContent==='error');
    assert.equal(await page.evaluate(async()=>{const controller=new AbortController();controller.abort(new Error('already cancelled'));let calls=0;try{await window.qa.run(()=>{calls++;},{signal:controller.signal});}catch(e){return calls===0&&e===controller.signal.reason;}}),true);
    await page.waitForFunction(()=>document.getElementById('status').textContent==='cancelled');
    const audit=await accessibility(page);
    await page.getByRole('button',{name:'Start task',exact:true}).click();
    await page.waitForFunction(()=>document.getElementById('status').textContent==='submitting');
    await page.getByRole('button',{name:'Unmount',exact:true}).click();
    await page.waitForFunction(()=>window.disposed&&window.lastSignal.aborted&&document.getElementById('root').childElementCount===0);
    await page.close();
    const invalid=await browser.newPage();
    observeErrors(invalid,`${framework}/invalid`);
    await invalid.goto(`${origin}/${framework}?state=invalid`);
    await invalid.waitForFunction(()=>window.ready===true);
    const links=await invalid.evaluate(()=>[...document.querySelectorAll('[aria-describedby],[aria-labelledby]')].every(e=>['aria-describedby','aria-labelledby'].every(attr=>(e.getAttribute(attr)??'').split(/\s+/).filter(Boolean).every(id=>document.getElementById(id)))));
    assert.equal(links,true);
    assert.equal(await invalid.getByRole('textbox',{name:'Display name'}).getAttribute('aria-invalid'),'true');
    assert.equal(await invalid.evaluate(()=>window.focusSummary()),true);
    assert.equal(await invalid.locator('[data-typehtml-error-summary]').evaluate(e=>e===document.activeElement),true);
    await invalid.getByRole('link',{name:'Enter at least two characters'}).focus();
    await invalid.keyboard.press('Enter');
    assert.equal(await invalid.getByRole('textbox',{name:'Display name'}).evaluate(e=>e===document.activeElement),true);
    const invalidAudit=await accessibility(invalid);
    if(framework==='react')assert.deepEqual(await invalid.evaluate(()=>window.recovery),[]);
    checks.push({framework,noJavaScriptNativeControls:true,ssrHydrated:true,preHydrationEditsPreserved:true,keyboard:true,cancellation:true,hostErrorPreserved:true,unmount:true,axe:audit,invalidAxe:invalidAudit,violations:0});
    await invalid.close();
  }
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({status:'passed',browser:await browser.version(),versions:Object.fromEntries(['@0disoft/typehtml','react','react-dom','svelte','axe-core','playwright'].map(p=>[p,require(`${p}/package.json`).version])),checks,consoleErrors:errors}));
} finally {
  if(browser)await browser.close();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
}
