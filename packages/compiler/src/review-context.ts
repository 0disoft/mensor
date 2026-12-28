import { comparisonVersion } from "./static-policy.js";
import { type OrderComparisonV1, serializeRuntimeManifestV2, validateReviewContextV1, validateRolloutOrderV2 } from "@0disoft/mensor-contract";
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

class ContextMismatch extends Error {}

function validOrder(value: unknown): value is RolloutOrderV2 {
  return validateRolloutOrderV2(value);
}

function firstDifference(reference: RolloutOrderV2["forward"], candidate: RolloutOrderV2["forward"]) {
  // Both permutations have already been checked against the same atomic groups.
  for (const [index, group] of candidate.entries()) {
    const prior = reference[index]!;
    if (prior.length !== group.length || group.some((route, i) => route !== prior[i])) {
      return { step: index + 1, reference: prior, candidate: group };
    }
  }
  return null;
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
  function evaluate(text: string) {
    const order = object(strict(text), [...Object.keys(bindings), "forward", "rollback"]);
    if (!validOrder(order)) throw new Error("Invalid v2 order. Regenerate the template.");
    for (const [key, expected] of Object.entries(bindings)) {
      if (order[key] === expected) continue;
      const message = "Stale or invalid order binding: " + key;
      throw key === "contextId" ? new ContextMismatch(message) : new Error(message);
    }
    const { baseline, current, baselineIndex, currentIndex } = plan;
    const verification = requireValue(prepared.verifier.verify(encode({ schemaVersion: 1,
      baseline, current, baselineIndex, currentIndex, forward: order["forward"], rollback: order["rollback"] })),
      "Order group permutation");
    const { status, conflict } = verification;
    const failed = status === "blocked" || status === "conflict" || historyStatus === "failed";
    const passed = status === "verified" && historyStatus === "passed";
    const decision = { status, conflict, forward: conflict?.direction === "forward" ? "conflict" :
      status === "verified" || conflict ? "verified" : "unchecked",
      rollback: conflict?.direction === "rollback" ? "conflict" : status === "verified" ? "verified" : "unchecked" } as const;
    const outcome: OrderComparisonV1["retentionStatus"] = failed ? "failed" : passed ? "passed" : "manual";
    return { order, orderId: digest(text), status: outcome, decision, verification };
  }
  function report({ orderId, status, decision, verification }: ReturnType<typeof evaluate>) {
    return { ...bindings, kind: "release-review", orderId, status, retention: structuredClone(retention),
      order: { ...decision }, findings: verification.findings, manualChecks: verification.manualChecks };
  }
  function verify(text: string) {
    return report(evaluate(text));
  }
  function rebindDraft(text: string): RolloutOrderV2 {
    const prior = object(strict(text), ["schemaVersion","baseline","current","baselineIndex","currentIndex","forward","rollback"]);
    if (prior["schemaVersion"] !== 1) throw new Error("Expected a v1 order draft.");
    const groups = (value: unknown) => list(value).map(g => list(g).map(name));
    const draft = { ...bindings, forward: groups(prior["forward"]), rollback: groups(prior["rollback"]) };
    verify(encode(draft));
    return draft;
  }
  async function* readOrders(files: readonly string[]) {
    if (!files.length || files.length > 50) throw new Error("Select 1–50 orders.");
    const selected = files.slice();
    let budget = 32 * 1024 * 1024;
    for (const path of selected) {
      let text;
      try {
        text = await readProjectFile(root, path, Math.min(budget, 16 * 1024 * 1024), undefined, n => { budget -= n; });
        yield { value: evaluate(text) };
      } catch (error) {
        if (selected.length === 1) throw error;
        const io = error instanceof InputFailure && error.kind === "filesystem" && error.code !== "file.encoding_invalid";
        yield { error: { orderId: text === undefined ? null : digest(text),
          status: io ? "io-error" : error instanceof ContextMismatch ? "context-mismatch" : "invalid" } as const };
      }
    }
  }
  async function verifyFiles(files: readonly string[]) {
    const results = [];
    for await (const row of readOrders(files)) {
      results.push(row.value ? report(row.value) : { contextId, orderId: row.error.orderId,
        status: row.error.status === "io-error" ? "io-error" : "invalid", number: results.length + 1 });
    }
    return results;
  }
  async function compareFiles(files: readonly string[], reference: number): Promise<OrderComparisonV1> {
    if (files.length < 2 || files.length > 50 || !Number.isInteger(reference) || reference < 1 || reference > files.length) {
      throw new Error("Select 2–50 orders and a reference number from 1 to the number of orders.");
    }
    const entries = [];
    for await (const row of readOrders(files)) {
      if (row.value) {
        const { order, orderId, status, decision } = row.value;
        entries.push({ value: { order, orderId, status, decision } });
      } else entries.push(row);
    }
    const base = entries[reference - 1]!.value?.order;
    const results = entries.map((row, i) => {
      const number = i + 1;
      if (!row.value) return { number, ...row.error };
      const { order, orderId, status, decision } = row.value;
      function unchecked(direction: "forward" | "rollback") {
        const to = order[direction].length;
        const from = decision[direction] === "verified" ? to + 1 :
          decision.conflict?.direction === direction ? decision.conflict.step + 1 : 1;
        return from <= to ? { from, to } : null;
      }
      return { number, orderId, status, order: decision,
        unchecked: { forward: unchecked("forward"), rollback: unchecked("rollback") },
        difference: base ? { forward: firstDifference(base.forward, order.forward),
          rollback: firstDifference(base.rollback, order.rollback) } : null };
    });
    return { schemaVersion: 1, kind: "order-comparison", contextId, reference, retentionStatus: historyStatus, results };
  }
  return { summary: structuredClone(summary), retention: structuredClone(retention), verify, verifyFiles, compareFiles, rebindDraft };
}
