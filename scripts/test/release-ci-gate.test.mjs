import assert from "node:assert/strict";
import { test } from "node:test";
import { assertReleaseCi } from "../lib/release-ci-gate.mjs";

const sha = "a".repeat(40);
const valid = () => ({
  sha, ref: "refs/heads/main", repository: "0disoft/mensor", mainSha: sha,
  runs: ["ci.yml", "guarded-rsvp.yml", "typehtml.yml", "typehtml-integration.yml"].map((workflow, id) => ({
    id: id + 1, path: `.github/workflows/${workflow}`, event: "push", head_branch: "main",
    head_sha: sha, status: "completed", conclusion: "success",
  })),
});

test("release CI gate accepts only successful required workflows for current main", () => {
  assert.doesNotThrow(() => assertReleaseCi(valid()));
  for (const change of [{ ref: "refs/heads/other" }, { repository: "other/mensor" },
    { mainSha: "b".repeat(40) }, { sha: "invalid" }, { runs: [] }]) {
    assert.throws(() => assertReleaseCi({ ...valid(), ...change }));
  }
});

test("release evidence identifies every required push and rejects a missing or failed lane", () => {
  const input = valid();
  const evidence = assertReleaseCi(input);
  assert.equal(evidence.sha, sha);
  assert.equal(evidence.repository, input.repository);
  assert.deepEqual(evidence.checks, input.runs.map(run => ({
    workflow: run.path.split("/").at(-1), runId: run.id,
  })));
  for (const run of input.runs) {
    assert.throws(() => assertReleaseCi({ ...input, runs: input.runs.filter(item => item !== run) }));
    assert.throws(() => assertReleaseCi({
      ...input, runs: [...input.runs, { ...run, id: 101, conclusion: "failure" }],
    }));
  }
});

test("release CI gate rejects wrong source, incomplete, failed and newer failed runs", () => {
  for (const change of [{ event: "pull_request" }, { head_branch: "other" },
    { head_sha: "b".repeat(40) }, { path: ".github/workflows/impostor.yml" },
    { status: "in_progress" }, { conclusion: "failure" }, { conclusion: "cancelled" }]) {
    const input = valid();
    Object.assign(input.runs[0], change);
    assert.throws(() => assertReleaseCi(input));
  }
  const input = valid();
  input.runs.push({ ...input.runs[0], id: 100, conclusion: "failure" });
  assert.throws(() => assertReleaseCi(input));
});

test("release CI distinguishes stale main, missing checks and unusable run IDs", () => {
  const input = valid();
  assert.throws(() => assertReleaseCi({ ...input, mainSha: "b".repeat(40) }), /no longer current/);
  assert.throws(() => assertReleaseCi({ ...input, runs: [] }), /no main push run found/);
  assert.throws(() => assertReleaseCi({ ...input, runs: null }), /workflow runs/);
  for (const id of [undefined, 0, -1, 1.5]) {
    const runs = [...input.runs, { ...input.runs[0], id, conclusion: "failure" }];
    assert.throws(() => assertReleaseCi({ ...input, runs }), /Invalid run ID/);
  }
});
