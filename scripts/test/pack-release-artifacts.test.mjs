import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { parseReleaseVersion, verifyReleaseArtifacts } from "../pack-release-artifacts.mjs";

test("release evidence requires all four matching archives and detects same-size changes", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "mensor-release-check-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const version = "2.14.0";
  const artifacts = [];
  for (const name of ["contract", "compiler", "cli", "reference-runtime"]) {
    const file = `0disoft-mensor-${name}-${version}.tgz`;
    await writeFile(path.join(dir, file), name);
    artifacts.push({ name: `@0disoft/mensor-${name}`, version, file,
      size: name.length, sha256: createHash("sha256").update(name).digest("hex") });
  }
  const save = rows => writeFile(path.join(dir, "manifest.json"),
    JSON.stringify({ schemaVersion: 1, version, artifacts: rows }));
  await save(artifacts);
  await verifyReleaseArtifacts(dir, version);
  await assert.rejects(verifyReleaseArtifacts(dir, "3.9.0"), /complete workspace release/);
  await save(artifacts.slice(1));
  await assert.rejects(verifyReleaseArtifacts(dir, version), /complete workspace release/);
  await save([artifacts[1], ...artifacts.slice(1)]);
  await assert.rejects(verifyReleaseArtifacts(dir, version), /inconsistent release manifest/);
  await save(artifacts);
  await writeFile(path.join(dir, artifacts[0].file), "CONTRACT");
  await assert.rejects(verifyReleaseArtifacts(dir, version), /differs from manifest/);
});

test("release pack version accepts direct script arguments", () => {
  assert.equal(parseReleaseVersion(["--version", "0.1.0"]), "0.1.0");
});

test("release pack version accepts the pnpm argument separator", () => {
  assert.equal(parseReleaseVersion(["--", "--version", "0.1.0"]), "0.1.0");
});

test("release pack version defaults only when no arguments are supplied", () => {
  assert.equal(parseReleaseVersion([]), undefined);
  assert.throws(
    () => parseReleaseVersion(["--"]),
    /Usage: pnpm run release:pack/u,
  );
});

test("release pack version rejects malformed argument lists", () => {
  for (const args of [
    ["--tag", "latest"],
    ["--version"],
    ["--version", "--next"],
    ["--", "--", "--version", "0.1.0"],
    ["--version", "0.1.0", "extra"],
  ]) {
    assert.throws(
      () => parseReleaseVersion(args),
      /Usage: pnpm run release:pack/u,
    );
  }
});
