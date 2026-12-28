import assert from "node:assert/strict";
import test from "node:test";
import { checkRecoveryBatch } from "@0disoft/mensor-compiler";
import { validateRecoveryBatchReportV1, validateRecoveryBatchV1 } from "@0disoft/mensor-contract";
import { runCli } from "../../cli/dist/src/public.js";
import { recoveryFixture } from "./recovery-fixture.mjs";

async function cli(root) {
  let output = "";
  const code = await runCli({ cwd: root, argv: ["recovery-batch","--recovery","batch.json","--json"],
    stdout: value => { output += value; }, stderr: assert.fail });
  return { code, data: JSON.parse(output) };
}

test("recovery batch isolates invalid schedules and split groups while preserving result order", async t => {
  const { root, routes, input, batch, run } = await recoveryFixture(t);
  const observation = { ...input, atomic: [routes] };
  const all = [routes];
  const candidates = [all, [], null, input.steps, [routes, routes], { steps: all, target: [] }, all];
  const data = await batch(observation,candidates);
  assert.ok(validateRecoveryBatchReportV1(data));
  assert.equal(validateRecoveryBatchReportV1({...data,results:[]}),false);
  const passed = await run({...observation,steps:all});
  const split = await run(observation);
  assert.equal(split.conflict.reason,"split-atomic-group");
  assert.deepEqual(data.results,[passed,{status:"invalid",reason:"missing-route"},
    {status:"invalid",reason:"invalid-steps"},split,{status:"invalid",reason:"unexpected-route"},
    {status:"invalid",reason:"invalid-steps"},passed]);
  assert.deepEqual(await cli(root),{code:1,data});
  data.results[0].groups[0].length = 0;
  assert.deepEqual(data.results.at(-1),passed);
  assert.equal(JSON.stringify(data).includes("private-value"),false);
  await batch(input,[input.steps,null]);
  assert.equal((await cli(root)).code,2);
  await batch(input,[input.steps,all]);
  assert.equal((await cli(root)).code,0);
});

test("recovery batch keeps unknown owners and previously open tabs local to each simulation", async t => {
  const { root, input, routes, run, batch } = await recoveryFixture(t);
  const unknown = {...input,start:input.start.filter(row=>row.route!==routes[1])};
  const previous = {...input,history:{...input.history,active:[input.target[0]]}};
  for (const observation of [unknown,previous]) {
    const expected = await run(observation);
    const data = await batch(observation,[input.steps,input.steps]);
    assert.deepEqual(data.results,[expected,expected]);
    assert.ok(validateRecoveryBatchReportV1(data));
    if (observation===unknown) {
      assert.equal(expected.status,"manual");
      assert.ok(expected.findings.some(f=>f.reason==="unknown-post"));
      assert.equal((await cli(root)).code,2);
      data.results[0].findings[0].reason = "changed";
    } else {
      assert.equal(expected.conflict.opened,"history");
      assert.equal(expected.conflict.step,0);
      data.results[0].conflict.page.provider = "changed";
    }
    assert.deepEqual(data.results[1],expected);
  }
});

test("removing a GET keeps its open tab exposed to a later unknown or removed POST", async t => {
  const { root, input, routes, run, batch, cli: singleCli } = await recoveryFixture(t);
  const [page, post, other] = routes;
  const steps = [[page], [post], [other]];
  for (const confirmed of [false, true]) {
    const observation = {
      ...input, steps, target: input.target.filter(row => row.route === other),
      absent: { start: [], target: confirmed ? [page, post] : [page] },
    };
    const report = await run(observation);
    assert.equal(report.status, confirmed ? "failed" : "manual");
    assert.deepEqual(report.checked, (confirmed ? [0, 1, 2] : [0, 1, 2, 3])
      .map(step => ({ step, activePages: 1 })));
    assert.deepEqual(report.unchecked, confirmed ? { from: 3, through: 3 } : null);
    if (confirmed) {
      assert.deepEqual(report.findings, []);
      assert.equal(report.conflict.reason, "missing-post");
    } else {
      assert.equal(report.conflict, null);
      assert.ok(report.findings.some(f => f.reason === "unknown-target" && f.route === post));
    }
    const issue = confirmed ? report.conflict : report.findings.find(f => f.reason === "unknown-post");
    assert.ok(issue);
    assert.equal(issue.step, 2);
    assert.equal(issue.opened, 0);
    assert.deepEqual(issue.page, input.start[0]);
    assert.equal(issue.route, post);
    assert.equal(issue.provider, null);
    const code = confirmed ? 1 : 2;
    assert.deepEqual(await singleCli(), { code, report });
    const data = await batch(observation, [steps]);
    assert.deepEqual(data.results, [report]);
    assert.deepEqual(await cli(root), { code, data });
  }
});

test("recovery batch rejects bad shared inputs, excess candidates and oversized files before simulation", async t => {
  const { root, input, batch, write } = await recoveryFixture(t);
  const { steps,...context } = input;
  assert.ok(validateRecoveryBatchV1({...context,candidates:[steps]}));
  assert.equal(validateRecoveryBatchV1({...input,candidates:[steps]}),false);
  for (const candidates of [[],Array(11).fill(steps)]) await assert.rejects(batch(input,candidates),/1–10/);
  await assert.rejects(batch({...input,policy:"other"},[steps]),/1–10/);
  await assert.rejects(batch({...input,revisions:[...input.revisions,input.revisions[0]]},[null]),/Duplicate/);
  await assert.rejects(batch({...input,start:[...input.start,input.start[0]]},[null]),/two providers/);
  await write("batch.json",JSON.stringify({...context,candidates:[steps]})+" ".repeat(4*1024*1024));
  await assert.rejects(checkRecoveryBatch(root,"batch.json"), {code:"file.size_limit_exceeded"});
});

test("single recovery preserves schedule error precedence while batches validate common evidence first", async t => {
  const { input, run, batch, routes } = await recoveryFixture(t);
  const bad = {...input,steps:[],atomic:[[routes[0],routes[0]]]};
  await assert.rejects(run(bad),/Every changed route/);
  await assert.rejects(batch(bad,[null]),/Atomic groups/);
  const post = {...input,steps:[],history:{...input.history,active:[input.start[1]]}};
  await assert.rejects(run(post),/Every changed route/);
  await assert.rejects(batch(post,[null]),/Retained history/);
});

test("an unscheduled unknown page cannot hide a confirmed split between two atomic POSTs", async t => {
  const { input, routes, run, batch, cli: singleCli, root } = await recoveryFixture(t);
  const [page, first, second] = routes;
  const observation = { ...input, start: input.start.slice(1), atomic: [[page,first],[page,second]] };
  const split = [[first],[second]];
  const together = [[first,second]];
  const failed = await run({...observation,steps:split});
  assert.equal(failed.status,"failed");
  assert.deepEqual(failed.conflict,{reason:"split-atomic-group",step:1,group:[...routes].sort()});
  assert.deepEqual(failed.unchecked,{from:1,through:2});
  assert.ok(failed.findings.some(f => f.reason === "unknown-start" && f.route === page));
  assert.deepEqual(await singleCli(),{code:1,report:failed});
  const manual = await run({...observation,steps:together});
  assert.equal(manual.status,"manual");
  assert.equal(manual.conflict,null);
  const data = await batch(observation,[together,split]);
  assert.deepEqual(data.results,[manual,failed]);
  assert.deepEqual(await cli(root),{code:1,data});
});
