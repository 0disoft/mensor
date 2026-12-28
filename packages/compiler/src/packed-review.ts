import { DiagnosticError } from "./input-diagnostic.js";
import { requireProducer } from "./static-policy.js";
import { randomUUID } from "node:crypto";
import { link, lstat, open, unlink } from "node:fs/promises";
import {
  checkImpactIndexV2, isRuntimeManifestV3Shape, validateReleaseV1, type RevisionRef,
} from "@0disoft/mensor-contract";
import { assertProjectRoot, assertParentPathHasNoSymlink, readProjectFile } from "./filesystem.js";
import { assertRelativePosixPath, fromProjectPath } from "./paths.js";
import { createContentDigest as digest } from "./form-index.js";
import { parseContext, reviewInputs } from "./review-context.js";
import {
  assemble, encode, ledgerEntries, list, name, object, readRevision, requireValue, rules,
} from "./revision.js";
import { pageSubmissions } from "./submission-domain.js";
import type { PageCause } from "./partial-manifest.js";

const MiB = 1024 * 1024;
const componentLimit = 32 * MiB;
const transportLimit = 128 * MiB;
const kind = "mensor-review-pack";
const pageKey = (path: string, html: string) => JSON.stringify([rules, path, html]);

function bounded(text: string, limit = componentLimit) {
  if (Buffer.byteLength(text) > limit) throw new Error("Review pack exceeds the expanded byte limit.");
  return text;
}

// Canonical compact records forbid comments, duplicate keys and extra whitespace.
function record(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);
    if (JSON.stringify(value) === text) return value;
  } catch { /* Do not echo input bytes in parser errors. */ }
  throw new Error("Invalid review pack record.");
}

export async function packReview(rootPath: string, file: string, output: string) {
  const root = await assertProjectRoot(rootPath);
  const context = await readProjectFile(root, file, MiB);
  const input = parseContext(context);
  const bodies = new Map<string,string>();
  const evidence = new Map<string,unknown>();
  const releases = [];
  const budget = { remaining: transportLimit, exceeded: "Expanded review exceeds 128 MiB." };
  for (const ref of [input.baseline, input.current, ...input.history.active]) {
    const revision = await readRevision(root, ref.directory, ref.id, budget);
    const { full, marker, index, ledger } = revision;
    const pages = full.pages.map(page => {
      const html = digest(page.html);
      bodies.set(html, page.html);
      return { ...page, html };
    });
    for (const row of revision.submissions) evidence.set(pageKey(row.path,row.html), row);
    releases.push(JSON.stringify({ marker, inventory: { ...full, pages }, index, ledger }));
  }
  for (const item of input.history.html) {
    const html = await readProjectFile(root, item.file, 16 * MiB);
    if (digest(html) !== item.digest) throw new Error("Historical HTML digest mismatch.");
    bodies.set(item.digest, html);
  }
  const header = { schemaVersion: 1, kind, context, bodies: [...bodies.values()], evidence: [...evidence.values()] };
  const text = bounded([JSON.stringify(header), ...releases].join("\n"), transportLimit);
  const expected = digest(text);
  const path = assertRelativePosixPath(output, "Review pack");
  await assertParentPathHasNoSymlink(root, path);
  await publishPack(root, path, text, expected);
  return { schemaVersion: 1, kind, digest: expected, bytes: Buffer.byteLength(text),
    releases: releases.length, bodies: bodies.size, evidence: evidence.size };
}

async function publishPack(root: string, output: string, text: string, expected: string) {
  const temporary = output.slice(0, output.lastIndexOf("/") + 1) + ".mensor-" + randomUUID() + ".tmp";
  const file = fromProjectPath(root, temporary);
  const handle = await open(file, "wx", 0o600);
  let identity;
  let failure: unknown;
  try {
    try {
      identity = await handle.stat({ bigint: true });
      await handle.writeFile(text);
      await handle.sync();
    } catch (write) {
      const errors = [write];
      if (!identity) {
        // Retry only the handle lookup for cleanup. Never infer ownership from the path.
        try {
          identity = await handle.stat({ bigint: true });
        } catch (lookup) {
          errors.push(lookup);
        }
      }
      try {
        await handle.close();
      } catch (close) {
        errors.push(close);
      }
      if (errors.length === 1) throw write;
      const message = identity ? "Review pack staging and close failed." :
        "Review pack staging failed. Temporary file ownership could not be verified for cleanup.";
      throw new AggregateError(errors, message, { cause: write });
    }
    await handle.close();
    const snapshot = await lstat(file, { bigint: true });
    const stored = await readProjectFile(root, temporary, transportLimit);
    if (digest(stored) !== expected) throw new Error("Review pack changed during storage.");
    await unpack(root, stored);
    await assertParentPathHasNoSymlink(root, output);
    const current = await lstat(file, { bigint: true });
    if (!current.isFile() || current.dev !== identity.dev || current.ino !== identity.ino ||
        current.size !== BigInt(Buffer.byteLength(text)) || current.mtimeNs !== snapshot.mtimeNs ||
        current.ctimeNs !== snapshot.ctimeNs) {
      throw new Error("Review pack staging file changed.");
    }
    // A same-directory link publishes the entire file or fails if output already exists.
    await link(file, fromProjectPath(root, output));
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try {
      const entry = await lstat(file, { bigint: true }).catch(error => {
        if (error.code !== "ENOENT") throw error;
      });
      if (identity && entry?.isFile() && entry.dev === identity.dev && entry.ino === identity.ino) await unlink(file);
    } catch (cleanup) {
      if (failure) throw new AggregateError([failure, cleanup], "Review pack write and cleanup failed.");
      throw new DiagnosticError("Review pack published but temporary file cleanup failed.",
        "[pack.cleanup] The pack was published. Verify the destination before retrying and check for a leftover temporary file.",
        { cause: cleanup });
    }
  }
}

export async function preparePackedReview(rootPath: string, file: string) {
  const root = await assertProjectRoot(rootPath);
  return unpack(root, await readProjectFile(root, file, transportLimit));
}

async function unpack(root: string, text: string) {
  const lines = text.split("\n", 14);
  const header = object(record(lines.shift()!), ["schemaVersion","kind","context","bodies","evidence"]);
  if (header["schemaVersion"] !== 1 || header["kind"] !== kind) throw new Error("Unsupported review pack.");
  const input = parseContext(bounded(name(header["context"]), MiB));
  if (lines.length !== 2 + input.history.active.length) throw new Error("Missing or extra packed releases.");
  const bodies = new Map<string,string>();
  const evidence = new Map<string,string>();
  const used = new Set<string>();
  for (const value of list(header["bodies"])) {
    if (typeof value !== "string") throw new Error("Expected an HTML string.");
    const html = value, key = digest(html);
    if (bodies.has(key)) throw new Error("Duplicate packed HTML.");
    bodies.set(key, html);
  }
  for (const value of list(header["evidence"])) {
    const row = object(value, ["path","html","rules","causes","forms"]);
    const key = pageKey(name(row["path"]),name(row["html"]));
    if (evidence.has(key) || row["rules"] !== rules) throw new Error("Invalid packed evidence key.");
    evidence.set(key, JSON.stringify(value));
  }
  function body(key: string, limit: number) {
    const html = bodies.get(key);
    if (html === undefined) throw new Error("Missing packed HTML.");
    used.add(key);
    return bounded(html, limit);
  }
  const pages = new Map<string,{ forms: ReturnType<typeof pageSubmissions>; causes: PageCause[] }>();
  const inspect: typeof pageSubmissions = (page, causes) => {
    const key = pageKey(page.path,digest(page.html));
    let entry = pages.get(key);
    if (!entry) {
      const reasons: PageCause[] = [];
      entry = { forms: pageSubmissions(page,reasons), causes: reasons };
      pages.set(key,entry);
    }
    for (const cause of entry.causes) causes?.push(cause);
    return entry.forms;
  };
  const verified = new Set<string>();
  let remaining = transportLimit;
  async function load(ref: RevisionRef) {
    const row = object(record(lines.shift()!), ["marker","inventory","index","ledger"]);
    const marker = object(row["marker"], ["schemaVersion","rules","parent","inventoryId","analysisId","scope","features","inclusion","files"]);
    if (!validateReleaseV1(marker) || digest(bounded(encode(marker))) !== ref.id) throw new Error("Packed release pin mismatch.");
    const inventory = row["inventory"];
    if (!isRuntimeManifestV3Shape(inventory)) throw new Error("Invalid packed inventory.");
    requireProducer(inventory.producer.version, name(marker["rules"]));
    const index = requireValue(checkImpactIndexV2(row["index"]), "Packed impact index");
    let pageBytes = componentLimit;
    const full = { ...inventory, pages: inventory.pages.map(page => {
      const html = body(page.html, pageBytes);
      pageBytes -= Buffer.byteLength(html);
      return { ...page, html };
    }) };
    const ledger = ledgerEntries(row["ledger"]);
    const parent = marker["parent"] === null ? null : name(marker["parent"]);
    if ((parent === null) !== (ledger.length === 1) || ledger[0]?.parent !== null ||
        ledger.slice(1).some(entry => !entry.parent || !/^sha256:[a-f0-9]{64}$/u.test(entry.parent))) {
      throw new Error("Invalid packed ancestry.");
    }
    const features = marker["features"] === null ? null : list(marker["features"]).map(name);
    const revision = assemble(full,index,features,ledger.slice(0,-1),parent,inspect);
    if (revision.id !== ref.id || encode(row["ledger"]) !== revision.files["ledger.json"]) {
      throw new Error("Packed components do not match the release.");
    }
    for (const component of Object.values(revision.files)) {
      remaining -= Buffer.byteLength(bounded(component));
      if (remaining < 0) throw new Error("Expanded review exceeds 128 MiB.");
    }
    for (const row of revision.submissions) {
      const key = pageKey(row.path,row.html);
      if (verified.has(key)) continue;
      if (evidence.get(key) !== JSON.stringify(row)) throw new Error("Packed evidence does not match original HTML.");
      verified.add(key);
    }
    return revision;
  }
  const result = await reviewInputs(root, input, load, async (item, limit) => body(item.digest, limit), inspect);
  if (used.size !== bodies.size || verified.size !== evidence.size) throw new Error("Unreferenced packed content.");
  return result;
}
