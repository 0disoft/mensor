import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installed } from "./lib/installed-consumer.mjs";
import { producerFixture } from "./lib/producer-fixture.mjs";

const dirs = process.argv.slice(2);
if (dirs.length !== 2) throw new Error("Supply trusted 2.5 and 2.6 installation directories.");
const [before, after] = await Promise.all(dirs.map(installed));
assert.equal(before.cli.cliVersion, "2.5.0");
assert.equal(after.cli.cliVersion, "2.6.0");
const root = await mkdtemp(path.join(tmpdir(), "mensor-diagnostic-consumer-"));
async function run(app, argv) {
  let stdout = "", stderr = "";
  const code = await app.cli.runCli({ argv, cwd: root, stdout: s => { stdout += s; }, stderr: s => { stderr += s; } });
  return { code, stdout, stderr };
}
async function check(args, pattern) {
  const oldHuman = await run(before, args);
  assert.equal(oldHuman.code, 2);
  assert.deepEqual(await run(after, args), oldHuman);
  const oldJson = await run(before, [...args, "--json"]);
  const current = await run(after, [...args, "--json"]);
  assert.equal(oldJson.code, 2);
  assert.deepEqual(current, { ...oldJson, stdout: oldJson.stdout.replace('"version": "2.5.0"', '"version": "2.6.0"') });
  const guided = await run(after, [...args, "--json", "--diagnose"]);
  assert.equal(guided.code, 2);
  assert.equal(guided.stderr, "");
  assert.ok(after.contract.parseCheckOutputV4(guided.stdout).ok);
  assert.match(JSON.parse(guided.stdout).failure.message, pattern);
  assert.ok(!guided.stdout.includes(root));
}
try {
  await producerFixture(root);
  const feature = path.join(root, "src/features/feature000/feature.mensor.jsonc");
  const source = JSON.parse(await readFile(feature, "utf8"));
  await before.compiler.buildRevision({ root, output: "prior", parent: null });
  await check(["bundle", "--parent", "prior", "--parent-id", "wrong", "--out", "next"], /release.digest.*--parent-id/u);
  await check(["check", "--config", "missing.jsonc"], /file.missing/u);
  delete source.actions[0].persistentId;
  await writeFile(feature, JSON.stringify(source));
  await check(["check"], /feature.schema.*persistentId/u);
  source.version = 1;
  await writeFile(feature, JSON.stringify(source));
  await check(["check"], /feature.version.*migrateFeature/u);
  await writeFile(path.join(root, "mensor.project.jsonc"), "{");
  await check(["check"], /project.jsonc.syntax/u);
  console.log(process.version, "2.5 default output parity and 2.6 opt-in diagnostics passed");
} finally {
  await rm(root, { recursive: true, force: true });
}
