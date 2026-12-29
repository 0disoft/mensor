import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const env = process.env;
const registry = "https://registry.npmjs.org/";
const json = file => JSON.parse(readFileSync(file, "utf8"));
const digest = bytes => "sha512-" + createHash("sha512").update(bytes).digest("base64");
const plan = json("major/release.json");
const dirs = ["packages/typehtml", "major/contract", "major/compiler", "major/reference-runtime", "major/cli"];
const file = p => "candidate/" + p.name.slice(1).replace("/", "-") + "-" + p.version + ".tgz";
const key = p => p.name.replace("/", "%2f");
const spec = p => p.name + "@" + p.version;
const request = (url, options) => fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(30000) });

async function exchange(p) {
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set("audience", "npm:registry.npmjs.org");
  const identity = await request(url, { headers: { authorization: "Bearer " + env.ACTIONS_ID_TOKEN_REQUEST_TOKEN } });
  assert(identity.ok, "GitHub OIDC identity unavailable");
  const { value } = await identity.json();
  assert(value, "GitHub OIDC identity missing");
  const result = await request(registry + "-/npm/v1/oidc/token/exchange/package/" + key(p), {
    method: "POST", headers: { authorization: "Bearer " + value }
  });
  assert(result.ok && (await result.json()).token, "npm OIDC exchange failed for " + p.name + " HTTP " + result.status);
  console.log("OIDC verified", p.name);
}

async function inspect(p) {
  const response = await request(registry + key(p) + "?check=" + Date.now());
  assert(response.ok, "Cannot query " + p.name);
  const data = await response.json();
  const entry = data.versions[p.version];
  if (!entry) return "missing";
  assert.equal(entry.dist.integrity, p.integrity, spec(p));
  assert.equal(new URL(entry.dist.tarball).origin, new URL(registry).origin);
  const archive = await request(entry.dist.tarball);
  if (archive.status === 404) return "pending";
  assert(archive.ok, "Download failed for " + p.name);
  assert.equal(digest(await archive.bytes()), p.integrity);
  return data["dist-tags"][env.TAG] === p.version ? "ready" : "published";
}

assert(["latest", "next"].includes(env.TAG));
assert(["verify", "promote", "publish", "local"].includes(env.MODE));
assert.deepEqual(plan.map(p => p.name), ["typehtml", "mensor-contract", "mensor-compiler",
  "mensor-reference-runtime", "mensor-cli"].map(name => "@0disoft/" + name));
for (const [i, p] of plan.entries()) {
  const pkg = json(dirs[i] + "/package.json");
  assert.equal(pkg.name, p.name);
  assert.equal(pkg.version, p.version);
  assert.match(p.version, /^\d+\.\d+\.\d+$/);
  for (const dep of plan) {
    if (Object.hasOwn(pkg.dependencies ?? {}, dep.name)) assert.equal(pkg.dependencies[dep.name], dep.version);
  }
}
const states = await Promise.all(plan.map(inspect));
for (const [i, p] of plan.entries()) {
  console.log(spec(p), env.TAG, states[i]);
  assert.notEqual(states[i], "pending", "Wait for registry propagation");
  if (states[i] === "missing") {
    assert.equal(env.MODE, "publish", "Version not published");
    assert.equal(digest(readFileSync(file(p))), p.integrity, file(p));
    const pkg = JSON.parse(execFileSync("tar", ["-xOf", file(p), "package/package.json"]));
    assert.equal(pkg.name, p.name);
    assert.equal(pkg.version, p.version);
  }
}
if (env.MODE !== "local") {
  const results = await Promise.allSettled(plan.map(exchange));
  const failures = results.filter(r => r.status === "rejected");
  for (const failure of failures) console.error(failure.reason.message);
  assert.equal(failures.length, 0, "Resolve trust settings before release");
}
for (const [i, p] of plan.entries()) {
  if (states[i] === "ready") continue;
  assert(["promote", "publish"].includes(env.MODE), "Tag mismatch");
  execFileSync(process.execPath, ["scripts/check-release-ci.mjs"], { stdio: "inherit" });
  const args = states[i] === "missing"
    ? ["publish", "./" + file(p), "--ignore-scripts", "--access", "public", "--provenance", "--tag", env.TAG]
    : ["dist-tag", "add", spec(p), env.TAG];
  execFileSync("npm", [...args, "--registry", registry], { stdio: "inherit" });
  for (let n = 0; await inspect(p) !== "ready"; n++) {
    assert(n < 60, "Registry delay for " + spec(p) + ". Check publication before retrying.");
    await delay(10000);
  }
  console.log("Verified", spec(p), env.TAG);
}
