import { comparisonVersion } from "./static-policy.js";
import { serializeRuntimeManifestV2, validateReviewContextV1, validateRolloutOrderV2 } from "@0disoft/mensor-contract";
import { pageSubmissions, compareFields } from "./submission-domain.js";
import { InputFailure } from "./paths.js";
import { assertProjectRoot, readProjectFile } from "./filesystem.js";
import { createContentDigest as digest } from "./form-index.js";
import { planRollout, planValidatedRollout } from "./rollout.js";
import { orderedComponents } from "./rollout-graph.js";
import { preparePlannedOrder } from "./verify-order.js";
import { prepareServer } from "./compatibility.js";
import { deployment } from "./deployment-revisions.js";
import { compareServers, compareRetained } from "./retention.js";
import { strict, object, name, list, encode, requireValue, fingerprint,
  providers, comparisonIndex, projectGraph, readRevision, rules, type Revision } from "./revision.js";

function reference(value: unknown) {
  const row = object(value, ["directory", "id"]);
  return { directory: name(row["directory"]), id: name(row["id"]) };
}

export function parseContext(text: string) {
  const data = object(strict(text), ["schemaVersion","baseline","current","scope","history","policy","atomic"]);
  if (data["schemaVersion"] !== 1 || data["policy"] !== rules) throw new Error("Unsupported review policy or context version.");
  if (!validateReviewContextV1(data)) throw new Error("Invalid review context. Pin both marker IDs and specify policy, scope, atomic groups and history.");
  const raw = data["history"];
  const history = object(raw, ["known","reason","active", ...(raw && typeof raw === "object" && "html" in raw ? ["html"] : [])]);
  const html = list(history["html"] ?? []).map(x => {
    const entry = object(x, ["file","path","digest"]);
    const path = name(entry["path"]);
    if (!path.startsWith("/") || path.startsWith("//") || new URL(path, "https://mensor.invalid").pathname !== path) {
      throw new Error("Expected a local document path.");
    }
    return { file: name(entry["file"]), path, digest: name(entry["digest"]) };
  });
  if (typeof history["known"] !== "boolean") throw new Error("Declare whether history is known.");
  const active = list(history["active"]).map(reference);
  if (active.length + html.length > 10) throw new Error("At most ten retained revisions.");
  const atomic = list(data["atomic"]).map(group => list(group).map(name).sort());
  return { schemaVersion: 1, policy: rules, scope: name(data["scope"]), atomic,
    baseline: reference(data["baseline"]), current: reference(data["current"]),
    history: { known: history["known"], reason: name(history["reason"]), active, html } };
}

function project(revision: Revision) {
  const { runtime, graph } = projectGraph(revision.manifest, revision.index);
  const index = comparisonIndex(graph, comparisonVersion);
  const producer = index.snapshot.report.producer;
  const manifest = { ...runtime, producer };
  return { text: serializeRuntimeManifestV2(manifest), index: encode(index), manifest, graph: index };
}

export interface RolloutOrderV2 {
  schemaVersion: 2;
  contextId: string;
  start: string;
  target: string;
  forward: readonly (readonly string[])[];
  rollback: readonly (readonly string[])[];
}

export async function prepareReview(rootPath: string, file: string) {
  const root = await assertProjectRoot(rootPath);
  const input = parseContext(await readProjectFile(root, file, 1024 * 1024));
  return reviewInputs(root, input, ref => readRevision(root, ref.directory, ref.id),
    (item, limit) => readProjectFile(root, item.file, limit));
}

export async function reviewInputs(root: string, input: ReturnType<typeof parseContext>,
  load: (ref: ReturnType<typeof reference>) => Promise<Revision>,
  raw: (item: typeof input.history.html[number], limit: number) => Promise<string>,
  inspect?: typeof pageSubmissions) {
  const left = await load(input.baseline);
  const right = await load(input.current);
  if (right.marker.parent !== left.id || encode(right.ledger.slice(0, -1)) !== encode(left.ledger)) {
    throw new Error("Target must extend the baseline identity ledger and revision.");
  }
  const before = project(left), after = project(right);
  const inputs = { baseline: before.text, baselineIndex: before.index, current: after.text, currentIndex: after.index };
  function planPacked() {
    const a = deployment(before.manifest, before.graph.snapshot);
    const b = deployment(after.manifest, after.graph.snapshot);
    if (!a || !b) throw new Error("Invalid deployment evidence.");
    return planValidatedRollout(inputs, { baseline: before.manifest, current: after.manifest,
      baselineIndex: before.graph, currentIndex: after.graph, before: a, after: b }, undefined, inspect);
  }
  const plan = requireValue(inspect ? planPacked() : planRollout(inputs), "Deployment graph");
  const routes = plan.units.map(u => u.route);
  const remaining = new Set(routes);
  const edges: [string,string][] = plan.constraints.map(c => [c.first, c.then]);
  for (const group of input.atomic) {
    if (group.length < 2 || group.some(route => !remaining.delete(route))) {
      throw new Error("Atomic groups must contain distinct changed routes.");
    }
    for (const route of group.slice(1)) edges.push([group[0]!, route], [route, group[0]!]);
  }
  const forward = plan.status === "planned" ? orderedComponents(routes, edges) : [];
  const rollback = [...forward].reverse();
  const retained = new Map<string, string>();
  const manifests = new Map<string, ReturnType<typeof project>["manifest"]>();
  let bytes = 0;
  for (const ref of input.history.active) {
    const item = await load(ref);
    if (item.id !== left.id && left.ledger[item.ledger.length]?.parent !== item.id ||
        encode(left.ledger.slice(0, item.ledger.length)) !== encode(item.ledger)) {
      throw new Error("Retained revision is outside the reviewed identity history.");
    }
    const { text, manifest } = project(item);
    if (inspect) manifests.set(ref.id, manifest);
    bytes += Buffer.byteLength(text);
    if (bytes > 32 * 1024 * 1024 || retained.has(ref.id)) throw new Error("Duplicate or oversized history.");
    retained.set(ref.id, text);
  }
  const fullServers: ("baseline" | "current")[] = [];
  if (left.marker.scope === "full") fullServers.push("baseline");
  if (right.marker.scope === "full") fullServers.push("current");
  const options = { root, fullServers, retained: [...retained.keys()].map(manifest => ({ manifest })) };
  const read = async (id: string, limit: number) => {
    const text = name(retained.get(id));
    if (Buffer.byteLength(text) > limit) throw new Error("Retained manifest exceeds size limit.");
    return text;
  };
  const checked = requireValue(inspect ? await compareServers(options,
    prepareServer(before.manifest, digest(before.text), true), prepareServer(after.manifest, digest(after.text), true),
    read, { manifests, inspect }) : await compareRetained(options, before.text, after.text, read), "Retention");
  const imported = [];
  for (const item of input.history.html) {
    const html = await raw(item, Math.min(16 * 1024 * 1024, 32 * 1024 * 1024 - bytes));
    bytes += Buffer.byteLength(html);
    if (digest(html) !== item.digest) throw new Error("Historical HTML digest mismatch.");
    const forms = (inspect ?? pageSubmissions)({ id: JSON.stringify(["page", item.path]), method: "GET", path: item.path, html });
    function assess(server: Revision) {
      const routes = new Map(server.manifest.actions.map(a => [a.path, a]));
      for (const form of forms ?? []) {
        const action = routes.get(form.path);
        if (!action && server.marker.scope === "full") return "failed";
        if (action && compareFields(form, action).some(issue => !issue.code.startsWith("unknown"))) return "failed";
      }
      // The bytes alone cannot prove which historical action owned a form.
      return "manual";
    }
    imported.push({ digest: item.digest, path: item.path, baseline: assess(left), current: assess(right) });
  }
  const historyStatus = checked.status === "incompatible" ||
    imported.some(row => row.baseline === "failed" || row.current === "failed") ? "failed" : imported.length ? "manual" :
    !input.history.known || (retained.size > 0 && checked.status === "unknown") || fullServers.length !== 2 ? "manual" : "passed";
  const start = providers(left), target = providers(right);
  const context = { ...input, start, target, ledger: fingerprint(right.ledger), groups: forward };
  const contextId = fingerprint(context);
  const bindings = { schemaVersion: 2 as const, contextId, start: fingerprint(start), target: fingerprint(target) };
  const template: RolloutOrderV2 = { ...bindings, forward, rollback };
  const prepared = preparePlannedOrder({ ...plan, forward, rollback });
  const retention = { contextId, status: historyStatus, imported, known: input.history.known,
    retained: checked.retained.map((row, i) => ({
      revision: input.history.active[i]!.id, baseline: row.baseline.status, current: row.current.status,
      baselineNotes: row.baseline.notes, currentNotes: row.current.notes,
    })) };
  const summary = { contextId, start, target, status: plan.status, constraints: plan.constraints,
    findings: plan.findings, manualChecks: plan.manualChecks, template };
  function verify(text: string) {
    const order = object(strict(text), [...Object.keys(bindings), "forward", "rollback"]);
    if (!validateRolloutOrderV2(order)) throw new Error("Invalid v2 order. Regenerate the template.");
    for (const [key, expected] of Object.entries(bindings)) {
      if (order[key] !== expected) throw new Error("Stale or invalid order binding: " + key);
    }
    const { baseline, current, baselineIndex, currentIndex } = plan;
    const verification = requireValue(prepared.verifier.verify(encode({ schemaVersion: 1,
      baseline, current, baselineIndex, currentIndex, forward: order["forward"], rollback: order["rollback"] })),
      "Order group permutation");
    const { status, conflict } = verification;
    const failed = status === "blocked" || status === "conflict" || historyStatus === "failed";
    const passed = status === "verified" && historyStatus === "passed";
    return { ...bindings, kind: "release-review", orderId: digest(text),
      status: failed ? "failed" : passed ? "passed" : "manual", retention: structuredClone(retention),
      order: { status, conflict, forward: conflict?.direction === "forward" ? "conflict" :
        status === "verified" || conflict ? "verified" : "unchecked",
        rollback: conflict?.direction === "rollback" ? "conflict" : status === "verified" ? "verified" : "unchecked" },
      findings: verification.findings, manualChecks: verification.manualChecks };
  }
  function rebindDraft(text: string): RolloutOrderV2 {
    const prior = object(strict(text), ["schemaVersion","baseline","current","baselineIndex","currentIndex","forward","rollback"]);
    if (prior["schemaVersion"] !== 1) throw new Error("Expected a v1 order draft.");
    const groups = (value: unknown) => list(value).map(g => list(g).map(name));
    const draft = { ...bindings, forward: groups(prior["forward"]), rollback: groups(prior["rollback"]) };
    verify(encode(draft));
    return draft;
  }
  async function verifyFiles(files: readonly string[]) {
    if (!files.length || files.length > 50) throw new Error("Select 1–50 orders.");
    const results = [];
    let budget = 32 * 1024 * 1024;
    for (const path of files) {
      let text;
      try {
        text = await readProjectFile(root, path, Math.min(budget, 16 * 1024 * 1024), undefined, n => { budget -= n; });
        results.push(verify(text));
      } catch (error) {
        if (files.length === 1) throw error;
        const io = error instanceof InputFailure && error.kind === "filesystem" && error.code !== "file.encoding_invalid";
        results.push({ contextId, orderId: text === undefined ? null : digest(text), status: io ? "io-error" : "invalid",
          number: results.length + 1 });
      }
    }
    return results;
  }
  return { summary: structuredClone(summary), retention: structuredClone(retention), verify, verifyFiles, rebindDraft };
}
