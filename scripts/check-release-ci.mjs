import { appendFile, writeFile } from "node:fs/promises";
import { assertReleaseCi } from "./lib/release-ci-gate.mjs";
import { verifyReleaseArtifacts } from "./pack-release-artifacts.mjs";

const { GITHUB_SHA: sha, GITHUB_REF: ref, GITHUB_REPOSITORY: repository, GH_TOKEN: token } = process.env;
if (repository !== "0disoft/mensor" || !/^[a-f0-9]{40}$/u.test(sha ?? "")) {
  throw new Error("Expected the Mensor GitHub Actions release context.");
}
const base = "https://api.github.com/repos/0disoft/mensor";
async function get(resource) {
  const response = await fetch(`${base}/${resource}`, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "mensor-release-ci-gate",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Release CI query failed: HTTP ${response.status}.`);
  return response.json();
}
const result = await get(`actions/runs?head_sha=${sha}&event=push&per_page=100`);
const record = process.argv.includes("--record");
if (record) {
  const { RELEASE_VERSION: version } = process.env;
  if (!version) throw new Error("RELEASE_VERSION is required to record package evidence.");
  await verifyReleaseArtifacts("dist/release", version);
}
const main = await get("git/ref/heads/main");
const evidence = assertReleaseCi({ sha, ref, repository, mainSha: main.object.sha, runs: result.workflow_runs });
if (process.env.GITHUB_ENV && process.env.GITHUB_WORKFLOW === "Unified npm release") {
  for (const [file, key] of [["typehtml.yml", "TYPEHTML_RUN"], ["typehtml-integration.yml", "MENSOR_RUN"]]) {
    const { runId } = evidence.checks.find(check => check.workflow === file);
    await appendFile(process.env.GITHUB_ENV, key + "=" + runId + "\n");
  }
}
if (record) {
  const recordData = { ...evidence, version: process.env.RELEASE_VERSION };
  await writeFile("dist/release/ci.json", JSON.stringify(recordData, null, 2) + "\n", { flag: "wx" });
}
console.log(`RELEASE_CI_VERIFIED ${sha}`);
