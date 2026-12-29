import assert from "node:assert/strict";
import { installed } from "./lib/installed-consumer.mjs";
import { recoveryFixture } from "../packages/compiler/test/recovery-fixture.mjs";

const apps = await Promise.all(process.argv.slice(2).map(installed));
assert.deepEqual(apps.map(app => app.cli.cliVersion), ["2.4.0", "2.13.0", "2.14.0"]);
let cleanup;
try {
  const { root, routes, input, write } = await recoveryFixture({ after(fn) { cleanup = fn; } }, apps[0].compiler.buildRevision);
  const { steps, ...observation } = input;
  const [p,a,b] = routes;
  const candidates = [steps, [[p],[a],[b]], [[a],[p],[b]], [[b],[a],[p]], [[p],[b],[a]],
    [[b],[p],[a]], [[a,b],[p]], [[p,a],[b]], [[p],[b,a]], [routes]];
  const files = candidates.map((_,i) => "recovery-" + i + ".json");
  for (const [i,file] of files.entries()) await write(file,{...observation,steps:candidates[i]});
  await write("batch.json",{...observation,candidates});
  const runs = apps.map(({compiler}) => async () => {
    const reports = [];
    for (const file of files) reports.push(await compiler.checkRecovery(root,file));
    return reports;
  });
  runs.push(async () => (await apps[2].compiler.checkRecoveryBatch(root,"batch.json")).results);
  const expected = await runs[0]();
  const samples = runs.map(() => []);
  for (let round=0; round<24; round++) {
    for (let slot=0; slot<runs.length; slot++) {
      const i = (slot+round)%runs.length;
      const start = performance.now();
      const result = await runs[i]();
      const elapsed = performance.now()-start;
      assert.deepEqual(result,expected);
      if (round>=4) samples[i].push(elapsed);
    }
  }
  const medians = samples.map(row => {
    row.sort((a,b) => a-b);
    return (row[9]+row[10])/2;
  });
  const reduction = 100*(1-medians[3]/medians[2]);
  console.log(JSON.stringify({ node:process.version, medians, reduction }));
  assert.ok(reduction>=40,"Batch median reduction below 40%");
} finally {
  await cleanup?.();
}
