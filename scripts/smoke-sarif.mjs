import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";
import { producerFixture } from "./lib/producer-fixture.mjs";

const dirs = process.argv.slice(2);
if (dirs.length !== 2) throw new Error("Supply trusted 2.6 and 2.7 installation directories.");
const [prior, candidate] = await Promise.all(dirs.map(installed));
assert.equal(prior.cli.cliVersion, "2.6.0");
assert.equal(candidate.cli.cliVersion, "2.7.0");
const root = await mkdtemp(path.join(tmpdir(), "mensor-sarif-consumer-"));
function check(app, args, expected) {
  const result = spawnSync(process.execPath, [app.bin, "check", ".", ...args], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, expected, result.stderr || result.stdout);
  assert.equal(result.stderr, "");
  return result.stdout;
}

try {
  await producerFixture(root);
  for (const code of [0, 1]) {
    if (code === 1) {
      await writeFile(path.join(root, "src/features/feature000/views/create0.html"),
        '한글<form id="create0" method="get"><input name="other"></form>');
    }
    const before = JSON.parse(check(prior, ["--json"], code));
    const after = JSON.parse(check(candidate, [], code));
    assert.ok(prior.contract.parseCheckOutputV4(JSON.stringify(after)).ok);
    assert.deepEqual(after.diagnostics, before.diagnostics);
    assert.equal(after.status, before.status);
    const output = check(candidate, ["--sarif"], code);
    assert.equal(output, candidate.cli.formatDiagnosticReportSarif(after));
    const run = JSON.parse(output).runs[0];
    assert.deepEqual(run.results.map(row => row.ruleId), before.diagnostics.map(row => row.code));
    if (code === 1) assert.ok(run.results.some(row => row.relatedLocations?.length > 1));
  }
  console.log(process.version, "2.6 report compatibility and 2.7 installed SARIF CLI/SDK passed");
} finally {
  await rm(root, { recursive: true, force: true });
}
