import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHtmlDocument, findSubmitters, resolveEffectiveTarget } from '../doctor/html.ts';
import { defineForm, type Graph } from './graph.ts';
import { directionalImpact, nodes } from './impact.ts';
import { indexControls, definitionPath, sourceIndex } from './editor-index.ts';

type Control = ReturnType<typeof indexControls>[number];
export class HtmlIndex {
  private files = new Map<string, { text: string; controls: Control[] }>();
  constructor(private graph: Graph) {}
  set(uri: string, text: string) {
    const old = this.files.get(uri);
    if (old?.text !== text) this.files.set(uri, { text, controls: indexControls(this.graph, text) });
  }
  controls(uri: string) {
    return this.files.get(uri)?.controls ?? [];
  }
  entries() {
    return this.files.entries();
  }
  async refresh(root: string | undefined, docs: Map<string, string>, graph: Graph) {
    const next = new HtmlIndex(graph);
    if (graph === this.graph) next.files = new Map(this.files);
    const keep = new Set(docs.keys());
    async function walk(dir: string) {
      for (const file of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, file.name);
        if (file.isDirectory() && !['node_modules', '.git', 'dist', '.typehtml'].includes(file.name)) await walk(path);
        if (!file.isFile() || !/[.]html?$/i.test(file.name)) continue;
        const uri = pathToFileURL(path).href;
        keep.add(uri);
        if (!docs.has(uri)) next.set(uri, await readFile(path, 'utf8'));
      }
    }
    if (root) await walk(root);
    for (const [uri, text] of docs) next.set(uri, text);
    for (const uri of next.files.keys()) if (!keep.has(uri)) next.files.delete(uri);
    this.files = next.files;
    this.graph = graph;
  }
}
export async function renameField(
  graph: Graph,
  source: string,
  contract: string,
  index: HtmlIndex,
  selected: Control,
  name: string,
) {
  if (!/^[A-Za-z]\w*$/.test(name) || JSON.parse(source).format !== 'typehtml-form/3') return null;
  const key = selected.key;
  const paths = new Set(
    selected.plans.filter((p) => nodes(p.fields).has(key)).map((p) => definitionPath(source, p, key)),
  );
  if (paths.size !== 1) return null;
  const path = [...paths][0]!;
  const parts: string[] = JSON.parse(path);
  const old = parts.at(-1)!;
  if (old === name) return null;
  const data = JSON.parse(source);
  let fields = data;
  for (const part of parts.slice(0, -1)) fields = fields[part];
  if (Object.hasOwn(fields, name) || fields[old]?.type === 'collection') return null;
  const tokens = sourceIndex(source, true);
  type Edit = { range: Control['range']; newText: string };
  const changes: Record<string, Edit[]> = {};
  const edits: Edit[] = [];
  changes[contract] = edits;
  function replace(k: string, value: string) {
    const range = tokens.get(k);
    if (!range) throw new Error('missing source range');
    edits.push({ range, newText: JSON.stringify(value) });
  }
  replace(path, name);
  fields[name] = fields[old];
  delete fields[old];
  const updated = key.slice(0, -old.length) + name;
  const matches = (p: Control['plans'][number]) => nodes(p.fields).has(key) && definitionPath(source, p, key) === path;
  for (const p of Object.values(graph.plans)) {
    if (!matches(p)) continue;
    const action = data.actions[p.id];
    function update(list: string[] | undefined, sub: string[]) {
      list?.forEach((value, i) => {
        if (value !== key) return;
        replace(JSON.stringify(['actions', p.id, ...sub, i]), updated);
        list![i] = updated;
      });
    }
    update(action.input, ['input']);
    for (const rule of Object.keys(action.rules ?? {})) update(action.rules[rule], ['rules', rule]);
    update(action.ruleReuse?.preserved, ['ruleReuse', 'preserved']);
  }
  const next = await defineForm(data);
  for (const [uri, { controls, text }] of index.entries()) {
    const file: Edit[] = [];
    for (const c of controls) {
      if (c.key !== key || !c.plans.some(matches)) continue;
      if (c.plans.some((p) => nodes(p.fields).has(key) && !matches(p))) return null;
      file.push({ range: c.range, newText: c.raw.slice(0, -old.length) + name });
    }
    for (const form of parseHtmlDocument(text, 'https://form.invalid/').forms) {
      for (const button of [null, ...findSubmitters(form)]) {
        const attr = button ? 'formaction' : 'action';
        const loc = (button ?? form).element.sourceCodeLocation?.attrs?.[attr];
        if (!loc) continue;
        const { target } = resolveEffectiveTarget(form, button);
        if (!target || target.url.origin !== new URL(form.documentUrl).origin) continue;
        const plan = Object.values(graph.plans).find((p) => p.url === target.url.pathname);
        if (!plan || plan.url === next.plans[plan.id]!.url) continue;
        const raw = text.slice(loc.startOffset, loc.endOffset);
        const prefix = /^[^=]+=\s*["']?/.exec(raw)?.[0];
        if (!prefix || loc.startLine !== loc.endLine) return null;
        const literal = raw.slice(prefix.length).replace(/["']$/, '');
        const offset = literal.split(/[?#]/, 1)[0]!.lastIndexOf(plan.digest);
        if (offset < 0) return null;
        const start = loc.startCol - 1 + prefix.length;
        const line = loc.startLine - 1;
        file.push({
          range: { start: { line, character: start }, end: { line, character: start + literal.length } },
          newText: literal.slice(0, offset) + next.plans[plan.id]!.digest + literal.slice(offset + plan.digest.length),
        });
      }
    }
    if (file.length) changes[uri] = file;
  }
  return { changes, impact: directionalImpact(graph, next) };
}
