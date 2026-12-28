import {
  actionRegistryKey, compareEvidence, parseImpactIndex, type ActionEvidence,
  type ContractResult, type EvidenceTarget, type FormImpact, type ImpactIndex,
  type ImpactReport, type ImpactSide, type ImpactStep, type ImpactSymbol, type SourceRange, type SymbolRef,
} from "@0disoft/mensor-contract";
import { createContentDigest } from "./form-index.js";
import { symbolId } from "./impact-index.js";
import { compareText } from "./paths.js";

interface Link {
  caller: string;
  reference: SourceRange;
  indirect: boolean;
}

interface Visit {
  previous: string | null;
  reference: SourceRange | null;
  indirect: boolean;
}

function invalid(message: string): ContractResult<never> {
  return { ok: false, issues: [{ code: "schema.violation", message }] };
}

function signature(symbol: ImpactSymbol): string {
  return JSON.stringify([symbol.digest, symbol.unknown,
    symbol.dependencies.map(d => [d.file, d.name, d.indirect])]);
}

export function reverseWalk(symbols: ReadonlyMap<string, Pick<ImpactSymbol, "file" | "name" | "unknown" | "dependencies">>, roots: readonly SymbolRef[]) {
  const reverse = new Map<string, Link[]>();
  const uncertain: string[] = [];
  for (const [id, s] of symbols) {
    if (s.unknown && s.name !== "@module") uncertain.push(id);
    for (const edge of s.dependencies) {
      const key = symbolId(edge);
      if (edge.name !== "*" && !symbols.has(key)) uncertain.push(id);
      const list = reverse.get(key) ?? [];
      list.push({ caller: id, reference: edge.range, indirect: edge.indirect });
      reverse.set(key, list);
    }
  }
  // Process exact paths before indirect ones. A single predecessor per
  // symbol gives a stable shortest witness and bounds cyclic traversals.
  const visited = new Map<string, Visit>();
  const exact: string[] = [];
  const pending: [string, Visit][] = [];
  const add = (id: string, visit: Visit, queue: string[]) => {
    if (visited.has(id)) return;
    visited.set(id, visit);
    queue.push(id);
  };
  const dirtyModules = new Set<string>();
  for (const ref of roots) {
    const id = symbolId(ref);
    if (ref.name === "@module") dirtyModules.add(ref.file);
    if (symbols.has(id)) add(id, { previous: null, reference: null, indirect: false }, exact);
  }
  const expanded = new Set<string>();
  function walk(queue: string[]): void {
    for (const id of queue) {
      const symbol = symbols.get(id)!;
      const keys = [id];
      if (!expanded.has(symbol.file)) {
        expanded.add(symbol.file);
        keys.push(symbolId({ file: symbol.file, name: "*" }));
      }
      for (const key of keys) {
        for (const edge of reverse.get(key) ?? []) {
          const indirect = visited.get(id)!.indirect || edge.indirect || id !== key;
          const visit = { previous: id, reference: edge.reference, indirect };
          if (indirect && queue === exact) pending.push([edge.caller, visit]);
          else add(edge.caller, visit, queue);
        }
      }
    }
  }
  walk(exact);
  const possible: string[] = [];
  for (const [id, visit] of pending) add(id, visit, possible);
  if (roots.length) {
    for (const [id,s] of symbols) if (dirtyModules.has(s.file)) uncertain.push(id);
    for (const id of uncertain) add(id, { previous: null, reference: null, indirect: true }, possible);
  }
  walk(possible);
  return visited;
}

function buildSides(index: ImpactIndex, symbols: Map<string, ImpactSymbol>, roots: readonly SymbolRef[],
  budget: { remaining: number }): Map<string, ImpactSide> {
  const visits = reverseWalk(symbols, roots);
  const targets = new Map(index.snapshot.targets.map(t => [actionRegistryKey(t.key), t]));
  const registrations = new Map<string, ImpactSymbol[]>();
  const routeFiles = new Set(index.snapshot.scope.routeSources.map(scope => scope.file));
  for (const [id, symbol] of symbols) {
    if (!visits.has(id) || !routeFiles.has(symbol.file)) continue;
    const list = registrations.get(symbol.file) ?? [];
    list.push(symbol);
    registrations.set(symbol.file, list);
  }
  function side(action: ActionEvidence, target: EvidenceTarget): ImpactSide {
    const handlerId = symbolId({ file: action.handler.file, name: target.handlerExport });
    let id = handlerId;
    if (!visits.has(id) && action.registration) {
      const { file, range } = action.registration;
      const precedes = (a: SourceRange["start"], b: SourceRange["start"]) =>
        a.line < b.line || (a.line === b.line && a.character <= b.character);
      const list = registrations.get(file) ?? [];
      const owner = list.find(s => precedes(s.range.start, range.start) && precedes(range.end, s.range.end))
        ?? list.find(s => s.name === "@module");
      if (owner) id = symbolId(owner);
    }
    const visit = visits.get(id);
    const chain: ImpactStep[] = [];
    let cursor: string | null = visit ? id : null;
    while (cursor !== null) {
      if (--budget.remaining < 0) throw new RangeError("Impact paths exceed the output limit.");
      const { file, name, range } = symbols.get(cursor)!;
      const step: Visit = visits.get(cursor)!;
      chain.push({ file, name, range, reference: step.reference });
      cursor = step.previous;
    }
    const unknown = visit?.indirect || (id !== handlerId && visit?.previous !== null) ||
      (roots.length > 0 && action.state !== "verified") ||
      (visit && symbols.get(id)?.unknown);
    return {
      key: action.key, formId: target.formId, path: action.path, form: action.form,
      handler: action.handler, handlerExport: target.handlerExport,
      registration: action.registration, call: action.call, chain: chain.reverse(),
      certainty: unknown ? "unknown" : visit ? "direct" : "context",
    };
  }
  const sides = new Map<string, ImpactSide>();
  for (const a of index.snapshot.report.actions) {
    const key = actionRegistryKey(a.key);
    sides.set(key, side(a, targets.get(key)!));
  }
  return sides;
}

/** Both graphs are traversed independently. Never splice a deleted edge into the new graph. */
export function traceImpact(
  baselineText: string, currentText: string, options: { readonly symbol?: SymbolRef; readonly renames?: string } = {},
): ContractResult<ImpactReport> {
  const left = parseImpactIndex(baselineText);
  if (!left.ok) return left;
  const right = parseImpactIndex(currentText);
  if (!right.ok) return right;
  return traceParsedImpact(left.value, right.value, options);
}

export function traceParsedImpact(
  left: ImpactIndex, right: ImpactIndex,
  options: { readonly symbol?: SymbolRef; readonly renames?: string },
): ContractResult<ImpactReport> {
  const comparison = compareEvidence(JSON.stringify(left.snapshot), JSON.stringify(right.snapshot), options.renames);
  if (!comparison.ok) return comparison;
  const { analyzerVersion, currentStatus, status, changes } = comparison.value;
  const old = new Map(left.symbols.map(s => [symbolId(s), s]));
  const next = new Map(right.symbols.map(s => [symbolId(s), s]));
  // The ordinary analysis id need not include helper modules read only by
  // impact-index. Bind these ids to their symbol graph as well.
  function indexId(index: ImpactIndex) {
    return createContentDigest(JSON.stringify([index.snapshot.report.analysisId,
      index.symbols.map(s => [symbolId(s), signature(s)]).sort(([a],[b]) => compareText(a!, b!))]));
  }
  const baselineId = indexId(left);
  const currentId = indexId(right);
  const roots: SymbolRef[] = [];
  if (options.symbol) {
    const id = symbolId(options.symbol);
    if (!old.has(id) && !next.has(id)) return invalid("Symbol is absent from both impact indexes.");
    roots.push({ file: options.symbol.file, name: options.symbol.name });
  } else {
    for (const id of [...new Set([...old.keys(), ...next.keys()])].sort(compareText)) {
      const before = old.get(id);
      const after = next.get(id);
      if (before && after && signature(before) === signature(after)) continue;
      const { file, name } = (before ?? after)!;
      roots.push({ file, name });
    }
  }
  const moves = new Map<string,string>();
  const reasons = new Map<string,string[]>();
  for (const change of changes) {
    if (change.kind === "renamed" && change.before && change.after) moves.set(change.before, change.after);
    if (!change.key || options.symbol) continue;
    const key = actionRegistryKey(change.key);
    const list = reasons.get(key) ?? [];
    list.push(change.kind + ":" + change.field);
    reasons.set(key, list);
  }
  const affected: FormImpact[] = [];
  function include(key: string, before: ImpactSide | null, after: ImpactSide | null): void {
    const why = reasons.get(key) ?? [];
    if (before && before.certainty !== "context") why.push("baseline:" + before.certainty);
    if (after && after.certainty !== "context") why.push("current:" + after.certainty);
    if (why.length) affected.push({ before, after, reasons: why });
  }
  try {
    const budget = { remaining: 100000 };
    const before = buildSides(left, old, roots, budget);
    const after = buildSides(right, next, roots, budget);
    for (const id of [...before.keys()].sort(compareText)) {
      const paired = moves.get(id) ?? id;
      include(paired, before.get(id)!, after.get(paired) ?? null);
      after.delete(paired);
    }
    for (const id of [...after.keys()].sort(compareText)) include(id, null, after.get(id)!);
  } catch (error) {
    if (error instanceof RangeError) return invalid(error.message);
    throw error;
  }
  const unknown = affected.filter(a => a.before?.certainty === "unknown" || a.after?.certainty === "unknown").length;
  return { ok: true, value: {
    schemaVersion: 1, analyzerVersion, baselineId, currentId, currentStatus, comparisonStatus: status,
    changes: roots, affected, summary: { affected: affected.length, unknown },
  } };
}
