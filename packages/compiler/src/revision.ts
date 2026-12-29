import { DiagnosticError, safeLocation } from "./input-diagnostic.js";
import { rules, requireProducer } from "./static-policy.js";
import { mkdir, writeFile, rename } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  validateReleaseV1, serializeRuntimeManifestV2, actionRegistryKey, parseJsonc, parseRuntimeManifestV3, serializeRuntimeManifestV3,
  parseImpactIndexV2, type ImpactIndexV2, type RuntimeManifestV3, type RuntimeManifestV2,
  type ActionKey, type ImpactIndex, type ContractResult,
} from "@0disoft/mensor-contract";
import { persistentAnalysis } from "./check-project.js";
import { assertParentPathHasNoSymlink, assertProjectRoot, confirmFileIdentity, readProjectFile, type ProjectFileIdentity } from "./filesystem.js";
import { createContentDigest as digest } from "./form-index.js";
import { InputFailure } from "./paths.js";
import { selectActions, type PageCause } from "./partial-manifest.js";
import { pageSubmissions } from "./submission-domain.js";
import { deployment, validateRevisions } from "./deployment-revisions.js";
import type { CompileProjectOptions } from "./types.js";

export const encode = (data: unknown) => JSON.stringify(data, null, 2) + "\n";
export const fingerprint = (data: unknown) => digest(encode(data));
export { rules };

export function requireValue<T>(result: ContractResult<T>, label: string): T {
  if (!result.ok) throw new Error(label + " failed validation.");
  return result.value;
}

export function strict(text: string): unknown {
  if (!parseJsonc(text).ok) throw new Error("Expected JSON with unique keys.");
  try { return JSON.parse(text); } catch { throw new Error("Expected strict JSON."); }
}

export function object(value: unknown, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).length !== fields.length || !fields.every(k => Object.hasOwn(value, k))) {
    throw new Error("Expected exactly " + fields.join(", ") + ".");
  }
  return Object.fromEntries(Object.entries(value));
}

export function name(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Expected a nonempty string.");
  return value;
}

export function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Expected an array.");
  return value;
}

type Identity = { id: string; key: ActionKey };
export interface LedgerEntry {
  parent: string | null;
  active: Identity[];
  retired: string[];
}

export class RetiredIdentity extends Error {
  constructor(readonly id: string) { super("Cannot reactivate a retired identity."); }
}

export function activeOwners(active: LedgerEntry) {
  return new Map(active.active.map(a => [actionRegistryKey(a.key), a.id]));
}

function ledgerFor(full: RuntimeManifestV3, previous: readonly LedgerEntry[], parent: string | null) {
  const retired = new Set<string>();
  let prior = new Set<string>();
  function step(active: Identity[]) {
    const ids = new Set(active.map(a => a.id));
    for (const id of prior) if (!ids.has(id)) retired.add(id);
    for (const id of ids) if (retired.has(id)) throw new RetiredIdentity(id);
    if (ids.size !== active.length ||
        new Set(active.map(a => actionRegistryKey(a.key))).size !== active.length) {
      throw new Error("Duplicate or retired identity.");
    }
    prior = ids;
    return [...retired].sort();
  }
  for (const entry of previous) {
    if (encode(step(entry.active)) !== encode(entry.retired)) throw new Error("Invalid identity history.");
  }
  const active = full.actions.map(({ id, key }) => ({ id, key }));
  return [...previous, { parent, active, retired: step(active) }];
}

// Only the private graph algorithm uses pairs. Its second coordinate is the
// persistent ID, so a label move never becomes a delete/add or a rename hint.
export function projectGraph(manifest: RuntimeManifestV3, index: ImpactIndexV2, labels = false) {
  const pair = (id: string, key: ActionKey): ActionKey => labels ? key : ["identity", id];
  const runtime: RuntimeManifestV2 = { ...manifest, manifestVersion: 2, actions: manifest.actions.map(a => {
    const key = pair(a.id, a.key);
    const id = actionRegistryKey(key);
    return { ...a, key, id, handlerId: id };
  }) };
  return { runtime, graph: projectIndex(index, pair) };
}

export function projectIndex(index: ImpactIndexV2, pair: (id: string, key: ActionKey) => ActionKey = id => ["identity", id]) {
  const { inventoryDigest, ...snapshot } = index.snapshot;
  const graph: ImpactIndex = { ...index, schemaVersion: 1, snapshot: {
    ...snapshot, schemaVersion: 1,
    report: { ...snapshot.report, schemaVersion: 3, actions: snapshot.report.actions.map(
      ({ persistentId, ...a }) => ({ ...a, key: pair(persistentId, a.key) })) },
    targets: snapshot.targets.map(({ persistentId, ...a }) => ({ ...a, key: pair(persistentId, a.key) })),
  } };
  return graph;
}

// Only normalize the private comparator input when static rules are shared.
export function comparisonIndex(index: ImpactIndex, version: string): ImpactIndex {
  const { snapshot } = index;
  const { report } = snapshot;
  requireProducer(report.producer.version);
  requireProducer(version);
  if (report.producer.version === version) return index;
  return { ...index, snapshot: { ...snapshot, report: { ...report, producer: { ...report.producer, version } } } };
}

function assemble(full: RuntimeManifestV3, index: ImpactIndexV2, features: string[] | null,
  previous: readonly LedgerEntry[], parent: string | null, inspect?: typeof pageSubmissions) {
  requireProducer(full.producer.version);
  const { runtime, graph } = projectGraph(full, index, true);
  if (inspect) {
    // Packed inputs already passed the object validators before projection.
    if (!deployment(runtime, graph.snapshot)) throw new Error("Invalid full deployment.");
  } else {
    const baseline = serializeRuntimeManifestV2(runtime), baselineIndex = encode(graph);
    if (!validateRevisions({ baseline, baselineIndex, current: baseline, currentIndex: baselineIndex }).ok) {
      throw new Error("Invalid full deployment.");
    }
  }
  const { report } = index.snapshot;
  const inventory = serializeRuntimeManifestV3(full);
  if (index.snapshot.inventoryDigest !== digest(inventory) ||
      full.actions.length !== report.actions.length ||
      full.analysisId !== report.analysisId || report.producer.version !== full.producer.version) {
    throw new Error("Incomplete or mixed release inventory.");
  }
  const ids = new Map(report.actions.map(a => [actionRegistryKey(a.key), a.persistentId]));
  if (full.actions.some(a => ids.get(actionRegistryKey(a.key)) !== a.id)) throw new Error("Identity mismatch.");
  const selection = features === null ? null : selectActions(runtime, graph.snapshot, features);
  if (selection && !selection.ok) throw new Error(selection.failure.message);
  const manifest = selection ? { ...full,
    actions: full.actions.filter(a => selection.included.has(actionRegistryKey(a.key))),
    pages: full.pages.filter(p => selection.emitted.has(p.path)),
  } : full;
  const submissions = full.pages.map(page => {
    const causes: PageCause[] = [];
    const forms = (inspect ?? pageSubmissions)(page, causes);
    return { path: page.path, html: digest(page.html), rules, causes,
      forms: forms?.map(({ fields, ...form }) => ({ ...form, fields: [...fields] })) ?? null };
  });
  const ledger = ledgerFor(full, previous, parent);
  const files = {
    "inventory.json": inventory, "manifest.json": selection ? serializeRuntimeManifestV3(manifest) : inventory,
    "impact.json": encode(index), "submissions.json": encode(submissions), "ledger.json": encode(ledger),
  };
  const inventoryId = fingerprint([files["inventory.json"], files["impact.json"], rules]);
  const marker = { schemaVersion: 1, rules, parent, inventoryId, analysisId: full.analysisId,
    scope: selection ? "partial" : "full", features, inclusion: selection?.reasons ?? null,
    files: Object.fromEntries(Object.entries(files).map(([file, text]) => [file, digest(text)])) };
  if (!validateReleaseV1(marker)) throw new Error("Invalid release marker.");
  return { marker, files, ledger, manifest, full, index, submissions, id: fingerprint(marker) };
}

export type Revision = ReturnType<typeof assemble>;

export function releaseMarker(value: unknown) {
  return object(value, ["schemaVersion","rules","parent","inventoryId","analysisId","scope","features","inclusion","files"]);
}

export function assembleStoredRevision(
  full: RuntimeManifestV3, index: ImpactIndexV2, marker: Record<string, unknown>,
  ledger: unknown, ancestryError: string, inspect?: typeof pageSubmissions,
): Revision {
  const history = ledgerEntries(ledger);
  const parent = marker["parent"] === null ? null : name(marker["parent"]);
  if ((parent === null) !== (history.length === 1) || history[0]?.parent !== null ||
      history.slice(1).some(row => !row.parent || !/^sha256:[a-f0-9]{64}$/u.test(row.parent))) {
    throw new Error(ancestryError);
  }
  const features = marker["features"] === null ? null : list(marker["features"]).map(name);
  return assemble(full, index, features, history.slice(0, -1), parent, inspect);
}

function ledgerEntries(value: unknown) {
  return list(value).map(item => {
    const row = object(item, ["parent", "active", "retired"]);
    const active = list(row["active"]).map(item => {
      const a = object(item, ["id", "key"]);
      const key = list(a["key"]);
      if (key.length !== 2 || !/^act_[a-z0-9]{8,64}$/u.test(name(a["id"]))) throw new Error("Invalid identity.");
      return { id: name(a["id"]), key: [name(key[0]), name(key[1])] as const };
    });
    return { parent: row["parent"] === null ? null : name(row["parent"]), active, retired: list(row["retired"]).map(name) };
  });
}

const componentLimit = 32 * 1024 * 1024;

export interface RevisionBudget {
  remaining: number;
  readonly exceeded: string;
}

export async function readRevision(root: string, directory: string, expected: string, budget?: RevisionBudget) {
  // Charge only a verified release. History can continue after a missing component.
  let remaining = budget?.remaining ?? Infinity;
  const observed = new Map<string, { absolute: string; identity: ProjectFileIdentity }>();
  const originals = new Map<string, string>();
  async function read(file: string) {
    const component = file !== "release.json";
    const limit = component ? Math.min(componentLimit, remaining) : componentLimit;
    const relative = directory + "/" + file;
    try {
      return await readProjectFile(root, relative, limit, undefined, size => {
        if (component) remaining -= size;
      }, { record: (absolute, identity) => observed.set(file, { absolute, identity }) });
    } catch (error) {
      if (budget && limit < componentLimit && error instanceof InputFailure && error.code === "file.size_limit_exceeded") {
        throw new Error(budget.exceeded);
      }
      throw error;
    }
  }
  const text = await read("release.json");
  if (digest(text) !== expected) throw new DiagnosticError("Release digest mismatch.",
    "[release.digest]" + safeLocation(directory + "/release.json") + " — Verify the pinned directory and ID together. For a parent, use the matching --parent and --parent-id.");
  const marker = releaseMarker(strict(text));
  async function retain(file: string) {
    const content = await read(file);
    originals.set(file, content);
    return content;
  }
  const full = requireValue(parseRuntimeManifestV3(await retain("inventory.json")), "Inventory");
  const index = requireValue(parseImpactIndexV2(await retain("impact.json")), "Impact index");
  const ledgerText = await retain("ledger.json");
  if (!validateReleaseV1(marker)) throw new Error("Invalid release marker.");
  requireProducer(full.producer.version, name(marker["rules"]));
  const files = object(marker["files"], ["inventory.json","manifest.json","impact.json","submissions.json","ledger.json"]);
  if (files["ledger.json"] !== digest(ledgerText)) throw new Error("Release component mismatch: ledger.json");
  const revision = assembleStoredRevision(full, index, marker, strict(ledgerText), "Invalid ledger parent.");
  if (encode(revision.marker) !== text) throw new Error("Release inventory, rules or selection mismatch.");
  for (const [file, content] of Object.entries(revision.files)) {
    if ((originals.get(file) ?? await read(file)) !== content) throw new Error("Release component mismatch: " + file);
    originals.delete(file);
  }
  await assertParentPathHasNoSymlink(root, directory + "/release.json");
  for (const [file, original] of Object.entries({ "release.json": text, ...revision.files })) {
    const seen = observed.get(file);
    if (seen && await confirmFileIdentity(seen.absolute, seen.identity)) continue;
    if (await readProjectFile(root, directory + "/" + file, Buffer.byteLength(original)) !== original) {
      throw new Error("Release component mismatch: " + file);
    }
  }
  if (budget) budget.remaining = remaining;
  return revision;
}

export interface BuildRevisionOptions extends Omit<CompileProjectOptions, "producerVersion"> {
  output: string;
  features?: readonly string[];
  parent: { directory: string; id: string } | null;
}

export async function buildRevision(options: BuildRevisionOptions) {
  const { root: project, output, parent, features, limits, ...optionsSnapshot } = options;
  const pin = parent === null ? null : { directory: parent.directory, id: parent.id };
  const selection = features ? [...features].sort() : null;
  const analysisOptions = { ...optionsSnapshot, ...(limits && { limits: { ...limits } }) };
  const root = await assertProjectRoot(project);
  const previous = pin === null ? null : await readRevision(root, pin.directory, pin.id);
  const analysis = await persistentAnalysis({ ...analysisOptions, root });
  const artifacts = await analysis.artifacts();
  const full = requireValue(parseRuntimeManifestV3(serializeRuntimeManifestV3(artifacts.manifest)), "Inventory");
  const index = requireValue(parseImpactIndexV2(encode(artifacts.index)), "Impact index");
  const revision = assemble(full, index, selection,
    previous?.ledger ?? [], previous?.id ?? null);
  return publishRevision(root, output, revision);
}

export function providers(revision: Revision) {
  return [
    ...revision.manifest.pages.map(p => ({ route: "GET " + p.path, provider: revision.id, action: null })),
    ...revision.manifest.actions.map(a => ({ route: "POST " + a.path, provider: revision.id, action: a.id })),
  ];
}

export function fullRevision(part: Revision) {
  return assemble(part.full, part.index, null, part.ledger.slice(0, -1), part.marker.parent);
}

export async function publishRevision(root: string, directory: string, revision: Revision) {
  const output = path.resolve(root, directory);
  if (!/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/u.test(directory) ||
      directory.split("/").some(s => s === "." || s === "..")) throw new Error("Use a fresh project-relative release directory.");
  await assertParentPathHasNoSymlink(root, directory);
  await mkdir(output, { mode: 0o700 });
  for (const [file, content] of Object.entries(revision.files)) {
    if (Buffer.byteLength(content) > 32 * 1024 * 1024) throw new Error("Release component exceeds 32 MiB.");
    await writeFile(path.join(output, file), content, { flag: "wx", mode: 0o600 });
  }
  for (const [file, content] of Object.entries(revision.files)) {
    if (await readProjectFile(root, directory + "/" + file, 32 * 1024 * 1024) !== content) {
      throw new Error("Revision changed during publication.");
    }
  }
  const pending = path.join(output, randomUUID() + ".tmp");
  await writeFile(pending, encode(revision.marker), { flag: "wx", mode: 0o600 });
  await rename(pending, path.join(output, "release.json"));
  return { id: revision.id, ...revision.marker };
}
