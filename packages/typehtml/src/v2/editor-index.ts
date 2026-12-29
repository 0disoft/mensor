import { attribute, parseHtmlDocument, findSubmitters, resolveEffectiveTarget } from '../doctor/html.ts';
import type { Graph, Plan } from './graph.ts';

export function indexControls(graph: Graph, html: string) {
  return parseHtmlDocument(html, 'https://form.invalid/').forms.flatMap((form) => {
    const plans = (button: ReturnType<typeof findSubmitters>[number] | null) => {
      const { target } = resolveEffectiveTarget(form, button);
      return Object.values(graph.plans).filter(
        (p) =>
          target?.url.origin === new URL(form.documentUrl).origin &&
          target.url.pathname === p.url &&
          target.method.toLowerCase() === 'post',
      );
    };
    const all = [...new Set([null, ...findSubmitters(form)].flatMap(plans))];
    return form.controls.flatMap((c) => {
      if (!c.name) return [];
      const attrs = ['name'];
      if (['textarea', 'hidden', 'text', 'search', 'email', 'url', 'tel', 'password'].includes(c.type))
        attrs.push('dirname');
      return attrs.flatMap((key) => {
        const loc = c.element.sourceCodeLocation?.attrs?.[key];
        const name = attribute(c.element, key);
        if (!loc || !name) return [];
        const attr = html.slice(loc.startOffset, loc.endOffset);
        const prefix = /^(?:dir)?name\s*=\s*["']?/i.exec(attr)?.[0];
        if (!prefix) return [];
        const literal = attr.slice(prefix.length).replace(/["']$/, '');
        if (/[\r\n]/.test(literal)) return [];
        const lines = prefix.split(/\r\n?|\n/);
        const line = loc.startLine - 1 + lines.length - 1;
        const character = (lines.length === 1 ? loc.startCol - 1 : 0) + lines.at(-1)!.length;
        return [
          {
            raw: name,
            key: name.replace(/\{[^}]+\}/g, '[]'),
            plans: c.type === 'submit' || c.type === 'image' ? plans(c) : all,
            range: { start: { line, character }, end: { line, character: character + literal.length } },
          },
        ];
      });
    });
  });
}
export function definitionPath(source: string, plan: Plan, key: string) {
  const doc = JSON.parse(source);
  const base = Array.isArray(doc.actions)
    ? ['actions', doc.actions.findIndex((a: { id: string }) => a.id === plan.id)]
    : plan.action.fields
      ? ['actions', plan.id]
      : [];
  return JSON.stringify([
    ...base,
    ...key
      .replaceAll('[]', '')
      .split('.')
      .flatMap((k) => ['fields', k]),
  ]);
}
// Input was validated by editorGraph. Walk tokens in source order, including escaped keys.
export function sourceIndex(text: string, values: boolean | 'aliases' = false) {
  const source = text.replace(/\r\n?/g, '\n');
  const tokens = [...source.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\]]|[^\s,:{}\[\]"]+/g)];
  let cursor = 0,
    line = 0,
    start = 0;
  const index = new Map<
    string,
    { start: { line: number; character: number }; end: { line: number; character: number } }
  >();
  function record(path: (string | number)[], offset: number, length: number) {
    while (true) {
      const next = source.indexOf('\n', start);
      if (next < 0 || next >= offset) break;
      start = next + 1;
      line++;
    }
    const character = offset - start;
    index.set(JSON.stringify(path), {
      start: { line, character },
      end: { line, character: character + length },
    });
  }
  function walk(path: (string | number)[]) {
    const open = tokens[cursor++]![0];
    if (open !== '{' && open !== '[') {
      if (
        open.startsWith('"') &&
        (values === 'aliases' ? path.at(-1) === 'name' : values && typeof path.at(-1) === 'number')
      ) {
        record(path, tokens[cursor - 1]!.index, open.length);
      }
      return;
    }
    let i = 0;
    while (!['}', ']'].includes(tokens[cursor]![0])) {
      if (open === '[') {
        walk([...path, i++]);
        continue;
      }
      const token = tokens[cursor++]!;
      const child = [...path, JSON.parse(token[0])];
      record(child, token.index, token[0].length);
      walk(child);
    }
    cursor++;
  }
  walk([]);
  return index;
}
