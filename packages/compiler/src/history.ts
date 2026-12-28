import { actionRegistryKey, validateActionLineageV1, type ActionKey, type RevisionRef } from "@0disoft/mensor-contract";
import { assertProjectRoot, readProjectFile } from "./filesystem.js";
import { fingerprint, projectGraph, readRevision, RetiredIdentity, strict, type Revision } from "./revision.js";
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
  const owners = new Map(active.active.map(a => [actionRegistryKey(a.key), a.id]));
  const keys = new Map(active.active.map(a => [a.id, a.key]));
  const { runtime } = projectGraph(revision.manifest, revision.index);
  return { id, parent: marker.parent, partial: marker.scope === "partial", runtime,
    owners, keys, retired: new Set(active.retired), ledger: fingerprint(ledger),
    prefix: fingerprint(ledger.slice(0, -1)) };
}
type Point = ReturnType<typeof summarize>;

function transitions(chain: readonly RevisionRef[], points: Map<string, Point>, findings: Finding[]) {
  let prior: Point | undefined;
  const events: Event[] = [];
  const owners = new Map<string, string>();
  let complete = true;
  for (const { id: revision } of chain) {
    const next = points.get(revision);
    if (!next) complete = false;
    if (prior && next && (next.parent !== prior.id || next.prefix !== prior.ledger)) {
      findings.push({ kind: next.parent === prior.id ? "ledger-conflict" : "gap", revision });
      complete = false;
      prior = undefined;
    }
    if (!next || !prior) owners.clear();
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
  return { complete, events };
}

// The v2 ledger has one parent. A declared merge must agree with both
// independently verified tips, including retirements on the side branch.
function checkMerge(base: Point, main: Point, side: Point, joined: Point, findings: Finding[]) {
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

export async function analyzeHistory(rootPath: string, file: string) {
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
  let budget = 64 * 1024 * 1024;
  for (const { directory, id: revision } of refs.values()) {
    try {
      const item = await readRevision(root, directory, revision);
      for (const text of Object.values(item.files)) budget -= Buffer.byteLength(text);
      if (budget < 0) throw new Error("History exceeds 64 MiB of release components.");
      const point = summarize(item);
      points.set(revision, point);
      if (point.partial) findings.push({ kind: "partial", revision });
    } catch (error) {
      if (error instanceof RetiredIdentity) findings.push({ kind: "retired-id", revision, id: error.id });
      else if (error instanceof InputFailure && error.code === "path.missing") findings.push({ kind: "missing", revision });
      else throw error;
    }
  }
  const history = transitions(chain, points, findings);
  const branches = merges.map(({ at, branch }) => {
    const side = transitions(branch, points, findings);
    const fork = branch[0]!.id, tip = branch.at(-1)!.id;
    if (side.complete && history.complete) {
      checkMerge(points.get(fork)!, points.get(main[main.indexOf(at) - 1]!)!, points.get(tip)!, points.get(at)!, findings);
    }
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
  return { schemaVersion: 1 as const, kind: "action-history" as const, lineageId: fingerprint(data),
    ancestor: main[0]!, candidate, status: failed ? "failed" as const : manual ? "manual" as const : "passed" as const,
    events: history.events, branches, findings, submissions };
}

export type HistoryReport = Awaited<ReturnType<typeof analyzeHistory>>;
