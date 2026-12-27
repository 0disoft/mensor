import {
  actionRegistryKey, type ActionEvidence, type ContentDigest, type DiagnosticReportV3,
  type FeatureContract, type FormIndex, type ImpactSymbol, type ProjectContractV2,
} from "@0disoft/mensor-contract";
import { createContentDigest } from "./form-index.js";
import { symbolId } from "./impact-index.js";
import { reverseWalk } from "./impact.js";
import { resolveImport } from "./module-boundary-rule.js";
import { extractModuleFact, type ModuleFact } from "./typescript-source.js";
import type { ProjectSnapshot } from "./filesystem.js";

export interface IncrementalStats {
  mode: "cold" | "incremental" | "fallback";
  reusedActions: number;
  reusedModules: number;
  reusedDocuments: number;
  verified: boolean;
  storage: "memory" | "disk" | "unavailable";
}

export interface StoredEvidence {
  context: string;
  sources: [string, ContentDigest][];
  modules: [string, ModuleFact][];
  indexes: [string, ContentDigest][];
  documents: FormIndex["documents"];
  actions: readonly ActionEvidence[];
}

// Only previously consumed paths are speculatively read. They do not enter
// the new analysis identity until the current rules actually request them.
export class IncrementalPass {
  readonly stats: IncrementalStats = {
    mode: "cold", reusedActions: 0, reusedModules: 0, reusedDocuments: 0, verified: false, storage: "memory",
  };
  private readonly texts = new Map<string,string>();
  private readonly hashes = new Map<string,ContentDigest>();
  private readonly modules = new Map<string,ModuleFact>();
  private readonly priorModules = new Map<string,ModuleFact>();
  private readonly dirty = new Set<string>();
  private readonly actions = new Map<string,ActionEvidence>();
  private context = "";
  private indexes: [string, ContentDigest][] = [];
  private prior?: StoredEvidence;
  next?: StoredEvidence;

  constructor(private readonly previous?: StoredEvidence) {}

  async prepare(context: string, snapshot: ProjectSnapshot, maxBytes: number): Promise<void> {
    this.context = createContentDigest(context);
    const previous = this.previous;
    if (!previous) return;
    this.stats.mode = "fallback";
    if (previous.context !== this.context) return;
    const paths = new Set([...snapshot.files, ...snapshot.evidenceFiles]);
    const sources = previous.sources;
    if (sources.some(([file]) => !paths.has(file))) return;
    const read = async (file: string, digest: ContentDigest) => {
      const text = await snapshot.readFile(file, maxBytes);
      const hash = createContentDigest(text);
      this.texts.set(file, text);
      this.hashes.set(file, hash);
      if (hash !== digest) this.dirty.add(file);
    };
    let cursor = 0;
    const workers = Array.from({ length: Math.min(sources.length, 24) }, async () => {
      while (cursor < sources.length) {
        const [file, digest] = sources[cursor++]!;
        await read(file, digest);
      }
    });
    const results = await Promise.allSettled(workers);
    if (results.some(r => r.status === "rejected")) throw new Error("Retry ordered reads.");
    for (const [file, fact] of previous.modules) {
      if (!this.hashes.has(file) || fact.unsupportedDynamicImports.length || fact.hasExportStar) return;
    }

    // Widen the 1.2 reverse traversal to whole modules. An unresolved local
    // edge makes this cache entry unsuitable for a shortcut.
    type Node = Pick<ImpactSymbol, "file" | "name" | "unknown" | "dependencies">;
    const graph = new Map<string, Node>();
    const ref = (file: string) => ({ file, name: "@file" });
    const known = new Set(previous.modules.map(([file]) => file));
    for (const [file, fact] of previous.modules) {
      const dependencies = [];
      for (const edge of fact.imports) {
        if (!edge.specifier.startsWith(".")) continue;
        const target = resolveImport(file, edge.specifier, paths);
        if (!target || !known.has(target)) return;
        dependencies.push({ ...ref(target), range: edge.range, indirect: false });
      }
      const node = { ...ref(file), unknown: false, dependencies };
      graph.set(symbolId(node), node);
    }
    const roots = [...this.dirty].filter(file => known.has(file)).map(ref);
    if (roots.length) {
      for (const id of reverseWalk(graph, roots).keys()) this.dirty.add(graph.get(id)!.file);
    }
    for (const [file, fact] of previous.modules) {
      if (!this.dirty.has(file)) this.priorModules.set(file, fact);
    }
    this.prior = previous;
    this.stats.mode = "incremental";
  }

  prefetched(file: string): string | undefined { return this.texts.get(file); }

  digest(file: string, text: string): ContentDigest {
    return this.hashes.get(file) ?? createContentDigest(text);
  }

  readonly extract = (text: string, file: string): ModuleFact => {
    const cached = this.priorModules.get(file);
    const fact = cached ?? extractModuleFact(text, file);
    if (cached) this.stats.reusedModules++;
    this.modules.set(file, fact);
    return fact;
  };

  async staticForms(paths: readonly string[], load: (files: readonly string[]) => Promise<FormIndex>,
    read: (file: string) => Promise<string>): Promise<FormIndex> {
    if (!this.prior) return load(paths);
    const retained = new Map(this.prior.documents.filter(d =>
      this.hashes.get(d.path) === d.contentDigest && !this.dirty.has(d.path)).map(d => [d.path, d]));
    const fresh = await load(paths.filter(file => !retained.has(file)));
    for (const file of paths) {
      if (!retained.has(file)) continue;
      await read(file);
      this.stats.reusedDocuments++;
    }
    for (const document of fresh.documents) retained.set(document.path, document);
    return { ...fresh, documents: paths.map(file => retained.get(file)!) };
  }

  select(project: ProjectContractV2, indexes: Map<string,ContentDigest>): void {
    this.indexes = [...indexes];
    const prior = this.prior;
    if (!prior || prior.indexes.length !== indexes.size || prior.indexes.some(([file, digest]) => indexes.get(file) !== digest)) return;
    if (project.formIndexEvidence?.some(file => this.dirty.has(file)) ||
        project.routeSources?.some(scope => this.dirty.has(scope.file))) return;
    for (const action of prior.actions) {
      if (action.state !== "verified" ||
          this.hashes.get(action.form.file) !== action.form.contentDigest ||
          this.hashes.get(action.handler.file) !== action.handler.contentDigest ||
          this.dirty.has(action.handler.file) || this.dirty.has(action.form.file)) continue;
      this.actions.set(actionRegistryKey(action.key), action);
    }
  }

  reusable(path: string, feature: FeatureContract): Map<string,ActionEvidence> {
    const hits = new Map<string,ActionEvidence>();
    if (!this.prior || this.dirty.has(path) || !this.hashes.has(path)) return hits;
    for (const action of feature.actions) {
      const previous = this.actions.get(actionRegistryKey([feature.feature.id, action.id]));
      if (!previous) continue;
      hits.set(action.id, previous);
      this.stats.reusedActions++;
    }
    return hits;
  }

  async finish(report: DiagnosticReportV3, sources: readonly string[], inputs: Map<string,ContentDigest>,
    forms: FormIndex, external: boolean, snapshot: ProjectSnapshot, maxBytes: number): Promise<void> {
    if (report.status !== "passed") return;
    // Direct boundary checks may leave reachable local imports unparsed.
    // Record those edges privately without expanding the report's input set.
    const digests = new Map(sources.map(file => [file, inputs.get(file)!]));
    const paths = new Set(snapshot.files);
    try {
      // Map iteration also visits newly added modules, including their imports.
      for (const [file, fact] of this.modules) {
        for (const edge of fact.imports) {
          if (!edge.specifier.startsWith(".")) continue;
          const target = resolveImport(file, edge.specifier, paths);
          if (!target || this.modules.has(target)) continue;
          const text = this.prefetched(target) ?? await snapshot.readFile(target, maxBytes);
          this.extract(text, target);
          digests.set(target, this.digest(target, text));
        }
      }
    } catch {
      return;
    }
    this.next = {
      context: this.context,
      sources: [...digests],
      indexes: this.indexes,
      modules: [...this.modules],
      documents: external ? [] : forms.documents,
      actions: report.actions,
    };
  }
}
