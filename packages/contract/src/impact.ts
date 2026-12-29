import { checkSnapshotValue, type EvidenceComparison, type EvidenceSnapshot } from "./evidence.js";
import type { ActionEvidence, ActionKey } from "./next.js";
import { validateImpactIndex, validateImpactReport } from "./schemas.js";
import type { ContentDigest, ContractResult, IndexedRoute, SourceRange } from "./types.js";
import { parseAndValidate } from "./validate.js";

export interface SymbolRef {
  readonly file: string;
  readonly name: string;
}

export interface ImpactEdge extends SymbolRef {
  readonly range: SourceRange;
  readonly indirect: boolean;
}

export interface ImpactSymbol extends SymbolRef {
  readonly range: SourceRange;
  readonly digest: ContentDigest;
  readonly unknown: boolean;
  readonly dependencies: readonly ImpactEdge[];
}

export interface ImpactIndex {
  readonly schemaVersion: 1;
  readonly snapshot: EvidenceSnapshot;
  readonly symbols: readonly ImpactSymbol[];
}

export interface ImpactStep extends SymbolRef {
  readonly range: SourceRange;
  readonly reference: SourceRange | null;
}

export interface ImpactSide {
  readonly key: ActionKey;
  readonly formId: string;
  readonly path: string;
  readonly form: IndexedRoute["source"];
  readonly handler: IndexedRoute["source"];
  readonly handlerExport: string;
  readonly registration: ActionEvidence["registration"];
  readonly call: ActionEvidence["call"];
  readonly chain: readonly ImpactStep[];
  readonly certainty: "direct" | "unknown" | "context";
}

export interface FormImpact {
  readonly before: ImpactSide | null;
  readonly after: ImpactSide | null;
  readonly reasons: readonly string[];
}

export interface ImpactReport {
  readonly schemaVersion: 1;
  readonly analyzerVersion: string;
  readonly baselineId: string;
  readonly currentId: string;
  readonly currentStatus: EvidenceComparison["currentStatus"];
  readonly comparisonStatus: EvidenceComparison["status"];
  readonly changes: readonly SymbolRef[];
  readonly affected: readonly FormImpact[];
  readonly summary: { readonly affected: number; readonly unknown: number };
}

function invalid(message: string): ContractResult<never> {
  return { ok: false, issues: [{ code: "schema.violation", message }] };
}

export function parseImpactIndex(text: string): ContractResult<ImpactIndex> {
  const result = parseAndValidate(text, validateImpactIndex);
  if (!result.ok) return result;
  return checkImpactIndex(result.value);
}

export function checkImpactIndex(value: ImpactIndex): ContractResult<ImpactIndex> {
  const snapshot = checkSnapshotValue(value.snapshot);
  if (!snapshot.ok) return snapshot;
  const symbols = new Set<string>();
  let edges = 0;
  const ordered = ({ start, end }: SourceRange) =>
    start.line < end.line || (start.line === end.line && start.character <= end.character);
  for (const entry of value.symbols) {
    edges += entry.dependencies.length;
    if (edges > 100000 || !ordered(entry.range) || entry.dependencies.some(edge => !ordered(edge.range))) {
      return invalid("Impact graph has too many references or a reversed range.");
    }
    const id = JSON.stringify([entry.file, entry.name]);
    if (symbols.has(id)) return invalid("Impact symbols must be unique within a file.");
    symbols.add(id);
  }
  const actions = new Map(snapshot.value.report.actions.map(a => [JSON.stringify(a.key), a]));
  for (const target of snapshot.value.targets) {
    const action = actions.get(JSON.stringify(target.key))!;
    if (!symbols.has(JSON.stringify([action.handler.file, target.handlerExport]))) {
      return invalid("Impact index is missing a declared handler.");
    }
  }
  return { ok: true, value };
}

export function parseImpactReport(text: string): ContractResult<ImpactReport> {
  const result = parseAndValidate(text, validateImpactReport);
  if (!result.ok) return result;
  const { affected, summary } = result.value;
  const unknown = affected.filter(a => a.before?.certainty === "unknown" || a.after?.certainty === "unknown");
  if (affected.length !== summary.affected || unknown.length !== summary.unknown ||
      affected.some(a => (!a.before && !a.after) || !a.reasons.length)) {
    return invalid("Impact summary and affected actions disagree.");
  }
  return result;
}
