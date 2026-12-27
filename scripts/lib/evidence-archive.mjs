// Internal trial for trusted, local, passing manifest deployments.
// No product reader imports this module or accepts an archive as check evidence.
import { createHash } from "node:crypto";
import { parseEvidenceSnapshot, parseRuntimeManifestV2 } from "../../packages/contract/dist/src/index.js";
import { comparePrepared, prepareRevision } from "../../packages/compiler/dist/src/compatibility.js";
import { pageSubmissions } from "../../packages/compiler/dist/src/submission-domain.js";

const pretty = value => JSON.stringify(value, null, 2) + "\n";
const hash = text => "sha256:" + createHash("sha256").update(text).digest("hex");
const limit = 16 * 1024 * 1024;

function requireEvidence(test, reason) {
  if (!test) throw new Error(reason);
}

function validate(record) {
  const { snapshot, manifest, rules } = record;
  requireEvidence(typeof rules === "string" && rules.length > 0, "Missing rule revision");
  for (const text of [snapshot, manifest]) {
    requireEvidence(typeof text === "string" && Buffer.byteLength(text) <= limit, "Invalid artifact size");
  }
  const parsed = parseEvidenceSnapshot(snapshot);
  const runtime = parseRuntimeManifestV2(manifest);
  requireEvidence(parsed.ok && runtime.ok && pretty(parsed.value) === snapshot, "Invalid or noncanonical artifacts");
  const { report, targets, scope } = parsed.value;
  const emitted = runtime.value;
  requireEvidence(report.status === "passed" && report.deployment === "manifest" &&
    report.analysisId === emitted.analysisId && report.producer.version === emitted.producer.version,
    "Mismatched analysis");
  const actions = new Map(report.actions.map(a => [JSON.stringify(a.key), a]));
  const links = new Map(targets.map(t => [JSON.stringify(t.key), t]));
  const pages = new Map(emitted.pages.map(p => [p.path, hash(p.html)]));
  const used = new Set();
  for (const action of emitted.actions) {
    const evidence = actions.get(action.id);
    const target = links.get(action.id);
    requireEvidence(evidence?.state === "verified" && evidence.path === action.path && target, "Missing action evidence");
    if (target.page) {
      requireEvidence(pages.get(target.documentPath) === evidence.form.contentDigest, "Missing page evidence");
      used.add(target.documentPath);
    }
  }
  requireEvidence(used.size === pages.size, "Unbound document");
  const context = hash(JSON.stringify([
    rules, parsed.value.schemaVersion, report.schemaVersion, emitted.manifestVersion,
    report.producer, emitted.producer, report.deployment, report.inspection, scope, targets,
    report.actions.map(a => [a.key, a.path, a.form.file, a.handler.file]),
    emitted.actions.map(a => [a.id, a.path, a.input]), emitted.pages.map(p => p.path),
  ]));
  return { snapshot: parsed.value, manifest: emitted, context };
}

function receipt({snapshot, manifest, rules}) {
  return hash(JSON.stringify([rules, snapshot, manifest]));
}

export function packHistory(records) {
  requireEvidence(records.length > 0, "Empty history");
  const pool = [];
  const ids = new Map();
  const intern = value => {
    const key = JSON.stringify(value);
    if (!ids.has(key)) {
      ids.set(key, pool.length);
      pool.push(value);
    }
    return ids.get(key);
  };
  let context;
  const revisions = records.map(record => {
    const checked = validate(record);
    context ??= checked.context;
    requireEvidence(context === checked.context, "Different versions, scopes or rules");
    const { snapshot, manifest } = checked;
    const report = snapshot.report;
    return {
      snapshot: { ...snapshot, report: { ...report, actions: report.actions.map(intern) },
        targets: snapshot.targets.map(intern) },
      manifest: { ...manifest, actions: manifest.actions.map(intern), pages: manifest.pages.map(intern) },
    };
  });
  const proof = hash(records.map(receipt).join(""));
  const bytes = JSON.stringify({ version: 1, rules: records[0].rules, context, proof, pool, revisions });
  const history = openHistory(bytes);
  records.forEach((record, i) => {
    const restored = history.restore(i);
    requireEvidence(restored.snapshot === record.snapshot && restored.manifest === record.manifest &&
      restored.report === pretty(JSON.parse(record.snapshot).report), "Round-trip mismatch");
  });
  return bytes;
}

function openHistory(bytes) {
  const { version, rules, context, proof, pool, revisions } = JSON.parse(bytes);
  requireEvidence(version === 1 && Array.isArray(pool) && Array.isArray(revisions) && revisions.length, "Invalid archive");
  const documents = new Map();
  const inspect = page => {
    if (!documents.has(page)) documents.set(page, pageSubmissions(page));
    return documents.get(page);
  };
  const resolve = id => {
    requireEvidence(Number.isSafeInteger(id) && id >= 0 && id < pool.length && pool[id], "Missing reference");
    return pool[id];
  };
  const receipts = [];
  const frames = revisions.map(frame => {
    const { report } = frame.snapshot;
    const restored = {
      ...frame.snapshot, report: { ...report, actions: report.actions.map(resolve) },
      targets: frame.snapshot.targets.map(resolve),
    };
    const manifest = { ...frame.manifest, pages: frame.manifest.pages.map(resolve), actions: frame.manifest.actions.map(resolve) };
    const record = { rules, snapshot: pretty(restored), manifest: pretty(manifest) };
    receipts.push(receipt(record));
    requireEvidence(validate(record).context === context, "Different versions, scopes or rules");
    return { restored, manifest, digest: hash(record.manifest) };
  });
  requireEvidence(hash(receipts.join("")) === proof, "Artifact mismatch");
  const prepared = new Map();
  const get = index => {
    requireEvidence(Number.isInteger(index) && frames[index], "Missing revision");
    return frames[index];
  };
  function prepare(index) {
    const { manifest, digest } = get(index);
    if (!prepared.has(index)) prepared.set(index, prepareRevision(manifest, digest, inspect));
    return prepared.get(index);
  }
  return {
    length: frames.length,
    restore(index) {
      const { restored, manifest } = get(index);
      return { snapshot: pretty(restored), report: pretty(restored.report), manifest: pretty(manifest) };
    },
    compare(i, j) {
      // The caller can mutate returned reports. Never expose cached form facts.
      return structuredClone(comparePrepared(prepare(i), prepare(j)));
    },
  };
}

// The expected checksum lives with the caller, separate from disposable data.
// Rebuild only from retained source revisions and verify the entire sequence.
export function historyDigest(bytes) { return hash(bytes); }

export async function recoverHistory(bytes, expected, recheck) {
  try {
    requireEvidence(typeof bytes === "string" && hash(bytes) === expected, "Missing or damaged archive");
    return openHistory(bytes);
  } catch (error) {
    if (!recheck) throw error;
    const rebuilt = packHistory(await recheck());
    requireEvidence(hash(rebuilt) === expected, "Rechecked source differs from retained revisions");
    return openHistory(rebuilt);
  }
}
