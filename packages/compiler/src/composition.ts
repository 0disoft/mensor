import path from "node:path";
import { actionRegistryKey, validateCompositionV1, type CompositionExplanationV1, type RuntimeManifestV3 } from "@0disoft/mensor-contract";
import { assertProjectRoot, readProjectFile } from "./filesystem.js";
import { prepareActionSelection } from "./partial-manifest.js";
import { compareText } from "./paths.js";
import { activeOwners, fingerprint, fullRevision, projectGraph, providers, publishRevision, readRevision, strict, type Revision } from "./revision.js";

interface Registration {
  route: string;
  action: string | null;
  contract: string;
}

function registrations(manifest: RuntimeManifestV3): Registration[] {
  return [
    ...manifest.pages.map(p => ({ route: "GET " + p.path, action: null, contract: fingerprint(p) })),
    ...manifest.actions.map(a => ({ route: "POST " + a.path, action: a.id, contract: fingerprint(a) })),
  ];
}

type Conflict =
  | { kind: "inventory" | "lineage"; provider: string }
  | { kind: "owner" | "registration" | "page"; route: string; provider: string };

export interface CompositionReport {
  schemaVersion: 1;
  kind: "release-composition";
  inventoryId: string;
  status: "complete" | "manual" | "failed";
  parts: string[];
  routes: (Registration & { providers: string[] })[];
  missing: string[];
  conflicts: Conflict[];
  releaseId: string | null;
  state: ReturnType<typeof providers> | null;
}

async function inspectComposition(rootPath: string, file: string, output?: string) {
  const root = await assertProjectRoot(rootPath);
  const data = strict(await readProjectFile(root, file, 1024 * 1024));
  if (!validateCompositionV1(data)) throw new Error("Supply a v1 composition with inventoryId and 1–64 pinned parts.");
  const { inventoryId } = data;
  const refs = [...data.parts].sort((a,b) => compareText(a.id,b.id) || compareText(a.directory,b.directory));
  const seen = new Set<string>();
  const routes = new Map<string, Registration & { providers: string[] }>();
  const conflicts: Conflict[] = [];
  const covered = new Set<string>();
  let reference: Revision | undefined;
  const budget = { remaining: 128 * 1024 * 1024, exceeded: "Composition exceeds 128 MiB of release components." };
  for (const { directory, id: provider } of refs) {
    if (output !== undefined) {
      const relative = path.relative(path.resolve(root, directory), path.resolve(root, output));
      if (!relative || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))) {
        throw new Error("Write the composed release outside all input directories.");
      }
    }
    const part = await readRevision(root, directory, provider, budget);
    if (part.marker.scope !== "partial") throw new Error("Composition requires partial releases only.");
    // Each supplied location must verify independently, even for duplicate IDs.
    if (seen.has(provider)) continue;
    seen.add(provider);
    // Inventory IDs exclude parentage. A single owner history is required
    // even when two builds have byte-identical source inventories.
    const matches = part.marker.inventoryId === inventoryId;
    if (matches) reference ??= part;
    const sameHistory = reference?.marker.parent === part.marker.parent &&
      reference.marker.files["ledger.json"] === part.marker.files["ledger.json"];
    if (!matches) conflicts.push({ kind: "inventory", provider });
    else if (!sameHistory) conflicts.push({ kind: "lineage", provider });
    const owners = activeOwners(part.ledger.at(-1)!);
    for (const action of part.manifest.actions) {
      if (owners.get(actionRegistryKey(action.key)) !== action.id) {
        conflicts.push({ kind: "owner", route: "POST " + action.path, provider });
      }
    }
    for (const row of registrations(part.manifest)) {
      if (matches && sameHistory) covered.add(row.route);
      const prior = routes.get(row.route);
      if (!prior) routes.set(row.route, { ...row, providers: [provider] });
      else if (prior.contract === row.contract) prior.providers.push(provider);
      else {
        const kind = row.action === null ? "page" : row.action !== prior.action ? "owner" : "registration";
        conflicts.push({ kind, route: row.route, provider });
      }
    }
  }

  const missing: string[] = [];
  if (reference) {
    for (const row of registrations(reference.full)) {
      if (!covered.has(row.route)) missing.push(row.route);
      else if (!conflicts.length && routes.get(row.route)?.contract !== row.contract) {
        throw new Error("Registration does not match the verified inventory.");
      }
    }
  }
  const report: CompositionReport = {
    schemaVersion: 1, kind: "release-composition", inventoryId,
    status: conflicts.length ? "failed" : missing.length ? "manual" : "complete",
    parts: [...seen], routes: [...routes.values()].sort((a,b) => compareText(a.route,b.route)),
    missing: missing.sort(compareText), conflicts, releaseId: null, state: null,
  };
  return { root, report, reference };
}

export async function composeRevisions(rootPath: string, file: string, output?: string): Promise<CompositionReport> {
  const { root, report, reference } = await inspectComposition(rootPath, file, output);
  if (!reference || report.status !== "complete") return report;

  // Only after proving coverage, emit the same canonical files as a full
  // build. Keep per-part provenance outside the v2.0 release digest.
  const full = fullRevision(reference);
  report.state = providers(full);
  report.releaseId = full.id;
  if (output !== undefined) await publishRevision(root, output, full);
  return report;
}

export async function explainComposition(rootPath: string, file: string): Promise<CompositionExplanationV1> {
  const { reference, report } = await inspectComposition(rootPath, file);
  const gaps = new Map<string, string[]>(report.missing.map(route => [route, []]));
  const features: { feature: string; routes: string[] }[] = [];
  if (reference && report.status === "manual") {
    const { runtime, graph } = projectGraph(reference.full, reference.index, true);
    const selection = prepareActionSelection(runtime, graph.snapshot);
    const posts = new Map(runtime.actions.map(action => [action.id, "POST " + action.path]));
    for (const feature of selection.features.sort(compareText)) {
      const part = selection.select([feature]);
      if (!part.ok) continue;
      const routes = Array.from(part.emitted, page => "GET " + page);
      for (const id of part.included) {
        const post = posts.get(id);
        if (!post) throw new Error("Selected action is missing from the verified inventory.");
        routes.push(post);
      }
      if (!routes.some(route => gaps.has(route))) continue;
      for (const route of routes) gaps.get(route)?.push(feature);
      features.push({ feature, routes: routes.sort(compareText) });
    }
  }
  return {
    schemaVersion: 1, kind: "composition-explanation", inventoryId: report.inventoryId,
    status: report.status, missing: Array.from(gaps, ([route, candidates]) => ({ route, candidates })), features,
  };
}
