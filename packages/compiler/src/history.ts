import { actionRegistryKey, validateActionLineageV1, type ActionKey, type HistoryExplanationV1, type RevisionRef } from "@0disoft/mensor-contract";
import { assertProjectRoot, readProjectFile } from "./filesystem.js";
import { activeOwners, fingerprint, projectGraph, readRevision, RetiredIdentity, strict, type Revision } from "./revision.js";
import { comparePair, prepareRevision, prepareServer } from "./compatibility.js";
import { InputFailure } from "./paths.js";

type Event =
  | { kind: "birth" | "retirement"; revision: string; id: string; key: ActionKey }
  | { kind: "move"; revision: string; id: string; from: ActionKey; to: ActionKey }
  | { kind: "name-reuse"; revision: string; key: ActionKey; previous: string; id: string };

type Finding =
  | { kind: "missing" | "gap" | "ledger-conflict" | "partial"; revision: string }
  | { kind: "retired-id" | "branch-identity"; revision: string; id: string }
  | { kind: "branch-owner"; revision: string; key: ActionKey };

function summarize(revision: Revision) {
  const { ledger, marker, id } = revision;
  const active = ledger.at(-1)!;
  const owners = activeOwners(active);
  const keys = new Map(active.active.map(a => [a.id, a.key]));
  const { runtime } = projectGraph(revision.manifest, revision.index);
  return { id, parent: marker.parent, partial: marker.scope === "partial", runtime,
    owners, keys, retired: new Set(active.retired), ledger: fingerprint(ledger),
    prefix: fingerprint(ledger.slice(0, -1)) };
}
type Point = ReturnType<typeof summarize>;

type Unavailable = Map<string, "missing" | "retired-id">;

function transitions(chain: readonly RevisionRef[], points: Map<string, Point>, unavailable: Unavailable, findings: Finding[]) {
  const segments: string[][] = [], partial: string[] = [];
  const breaks: HistoryExplanationV1["main"]["breaks"][number][] = [];
  let prior: Point | undefined;
  const events: Event[] = [];
  const owners = new Map<string, string>();
  for (const { id: revision } of chain) {
    const next = points.get(revision);
    if (!next) breaks.push({ revision, reason: unavailable.get(revision)!, required: [revision] });
    if (prior && next && (next.parent !== prior.id || next.prefix !== prior.ledger)) {
      const reason = next.parent === prior.id ? "ledger-conflict" : "gap";
      findings.push({ kind: reason, revision });
      breaks.push({ revision, reason, required: reason === "gap" && next.parent ? [next.parent] : [prior.id, revision] });
      prior = undefined;
    }
    if (!next || !prior) owners.clear();
    if (next) {
      if (!prior) segments.push([]);
      segments.at(-1)!.push(revision);
      if (next.partial) partial.push(revision);
    }
    if (next && prior) {
      for (const [id, key] of prior.keys) {
        if (!next.keys.has(id)) events.push({ kind: "retirement", revision, id, key });
      }
      for (const [id, key] of next.keys) {
        const from = prior.keys.get(id);
        if (!from) events.push({ kind: "birth", revision, id, key });
        else if (actionRegistryKey(from) !== actionRegistryKey(key)) {
          events.push({ kind: "move", revision, id, from, to: key });
        }
        const previous = owners.get(actionRegistryKey(key));
        if (previous && previous !== id) events.push({ kind: "name-reuse", revision, previous, id, key });
      }
    }
    if (next) for (const [key, id] of next.owners) owners.set(key, id);
    prior = next;
  }
  return { complete: breaks.length === 0, events, evidence: { segments, partial, breaks } };
}

// The v2 ledger has one parent. A declared merge must agree with both
// independently verified tips, including retirements on the side branch.
type MergeFinding = Extract<Finding, { id: string } | { key: ActionKey }>;
function checkMerge(base: Point, main: Point, side: Point, joined: Point, findings: MergeFinding[]) {
  const revision = joined.id;
  const label = (point: Point, id: string) => {
    const key = point.keys.get(id);
    return key ? actionRegistryKey(key) : point.retired.has(id) ? "retired" : "absent";
  };
  for (const id of new Set([...side.keys.keys(), ...side.retired])) {
    const start = label(base, id), a = label(main, id), b = label(side, id);
    if (side.retired.has(id) && joined.keys.has(id)) {
      findings.push({ kind: "retired-id", revision, id });
    } else if (b !== start && ((a !== start && (a !== b || start === "absent")) ||
        (b !== "retired" && label(joined, id) !== b))) {
      findings.push({ kind: "branch-identity", revision, id });
    }
  }
  for (const [key, owner] of side.owners) {
    const previous = base.owners.get(key), other = main.owners.get(key);
    if (owner !== previous && ((other !== previous && other !== owner) || joined.owners.get(key) !== owner)) {
      findings.push({ kind: "branch-owner", revision, key: side.keys.get(owner)! });
    }
  }
}

function historicalForms(source: Point, target: Point) {
  const pair = comparePair(prepareRevision(source.runtime, source.id), prepareServer(target.runtime, target.id),
    new Map(), "baseline", "current");
  return pair.forms.map(form => {
    const issues = form.issues.map(i => i.code);
    return { revision: source.id, page: form.page, formId: form.formId, path: form.path,
      source: form.source?.[1] ?? null, target: form.target?.[1] ?? null,
      status: target.partial && issues.includes("missing-post") ? "unknown" as const : form.status, issues };
  });
}

async function inspectHistory(rootPath: string, file: string, explain: boolean) {
  const unavailable: Unavailable = new Map();
  const root = await assertProjectRoot(rootPath);
  const data = strict(await readProjectFile(root, file, 1024 * 1024));
  if (!validateActionLineageV1(data)) throw new Error("Expected action lineage v1 with a chain and explicit merges.");
  const { chain, merges } = data;
  const refs = new Map<string, RevisionRef>();
  const main = chain.map(r => r.id);
  const tips = new Set<string>();
  for (const { at, branch } of merges) {
    const fork = main.indexOf(branch[0]!.id), join = main.indexOf(at);
    const tip = branch.at(-1)!.id;
    if (fork < 0 || join <= fork || tips.has(tip) || branch.slice(1).some(r => main.includes(r.id))) {
      throw new Error("Each merge needs an earlier main-chain fork and a distinct side branch.");
    }
    tips.add(tip);
  }
  for (const path of [chain, ...merges.map(m => m.branch)]) {
    const seen = new Set<string>();
    for (const ref of path) {
      const prior = refs.get(ref.id);
      if (seen.has(ref.id) || (prior && prior.directory !== ref.directory)) throw new Error("Repeated or ambiguous revision.");
      seen.add(ref.id);
      refs.set(ref.id, ref);
    }
  }
  if (refs.size > 64) throw new Error("History accepts at most 64 distinct releases.");
  const points = new Map<string, Point>();
  const findings: Finding[] = [];
  const budget = { remaining: 64 * 1024 * 1024, exceeded: "History exceeds 64 MiB of release components." };
  for (const { directory, id: revision } of refs.values()) {
    try {
      const item = await readRevision(root, directory, revision, budget);
      const point = summarize(item);
      points.set(revision, point);
      if (point.partial) findings.push({ kind: "partial", revision });
    } catch (error) {
      if (error instanceof RetiredIdentity) findings.push({ kind: "retired-id", revision, id: error.id });
      else if (error instanceof InputFailure && error.code === "path.missing") findings.push({ kind: "missing", revision });
      else throw error;
      unavailable.set(revision, error instanceof RetiredIdentity ? "retired-id" : "missing");
    }
  }
  const history = transitions(chain, points, unavailable, findings);
  const evidence: HistoryExplanationV1["branches"][number][] = [];
  const mainBlockers = history.evidence.breaks.map(b => b.revision);
  const branches = merges.map(({ at, branch }) => {
    const side = transitions(branch, points, unavailable, findings);
    const fork = branch[0]!.id, tip = branch.at(-1)!.id;
    const checked = side.complete && history.complete;
    // Only a break strictly after the join permits a separate prefix comparison.
    const join = main.indexOf(at);
    const advisory = explain && !checked && side.complete && history.evidence.segments[0]?.[join] === at;
    const conflicts: MergeFinding[] = [];
    if (checked || advisory) {
      checkMerge(points.get(fork)!, points.get(main[join - 1]!)!, points.get(tip)!, points.get(at)!, conflicts);
      if (checked) for (const conflict of conflicts) findings.push(conflict);
    }
    if (explain) evidence.push({ fork, tip, at, side: side.evidence, mainBlockers,
      check: checked ? "checked" : advisory ? "advisory" : "skipped",
      conflicts: [...new Set(conflicts.map(f => f.kind))] });
    return { fork, tip, at, events: side.events };
  });
  // A single-parent ledger cannot carry tombstones created only on a
  // merged side. Keep checking those retirements after the join.
  const mergedRetirements = new Set<string>();
  for (const revision of main) {
    const point = points.get(revision);
    if (point) for (const id of point.keys.keys()) {
      if (mergedRetirements.has(id)) findings.push({ kind: "retired-id", revision, id });
    }
    for (const { at, tip } of branches) {
      if (at === revision) for (const id of points.get(tip)?.retired ?? []) mergedRetirements.add(id);
    }
  }
  const candidate = main.at(-1)!;
  const target = points.get(candidate);
  const submissions = target ? [...points.values()].filter(p => p !== target).flatMap(p => historicalForms(p, target)) : [];
  const failed = findings.some(f => !["missing","gap","partial"].includes(f.kind)) ||
    submissions.some(s => s.status === "incompatible");
  const manual = findings.length > 0 || submissions.some(s => s.status === "unknown");
  const report = { schemaVersion: 1 as const, kind: "action-history" as const, lineageId: fingerprint(data),
    ancestor: main[0]!, candidate, status: failed ? "failed" as const : manual ? "manual" as const : "passed" as const,
    events: history.events, branches, findings, submissions };
  return { report, main: history.evidence, branches: evidence };
}

export async function analyzeHistory(rootPath: string, file: string) {
  return (await inspectHistory(rootPath, file, false)).report;
}

export async function explainHistory(rootPath: string, file: string): Promise<HistoryExplanationV1> {
  const { report, main, branches } = await inspectHistory(rootPath, file, true);
  return { schemaVersion: 1, kind: "history-explanation", lineageId: report.lineageId, status: report.status, main, branches };
}

export type HistoryReport = Awaited<ReturnType<typeof analyzeHistory>>;
