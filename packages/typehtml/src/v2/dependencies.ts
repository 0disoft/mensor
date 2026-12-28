import type { Fields } from './graph.ts';
import type { Change } from './patch.ts';
export function acceptsDependency(fields: Fields, path: string) {
  if (typeof path !== 'string') return false;
  const parts = path.split('.');
  for (const [i, part] of parts.entries()) {
    const match = /^([A-Za-z]\w*)(\[\]|#order)?$/.exec(part);
    if (!match || !Object.hasOwn(fields, match[1]!)) return false;
    const node = fields[match[1]!]!;
    if (i === parts.length - 1) return !match[2] || (node.type === 'collection' && match[2] === '#order');
    if (node.type !== 'collection' || match[2] !== '[]') return false;
    fields = node.fields;
  }
  return false;
}
export function affected(dep: string, change: Change, fields: Fields) {
  const path = change.name.replace(/\{[^{}]+\}/g, '[]');
  if (dep === path || path.startsWith(dep + '[].')) return true;
  if (change.op === 'set' || change.op === 'unset') {
    // A low-level identity set/unset can create or remove a whole row.
    const parts = path.split('[].');
    let parent = '';
    for (const part of parts.slice(0, -1)) {
      const node = fields[part];
      if (node?.type !== 'collection') return true;
      parent += part;
      if (path === parent + '[].' + node.key) return dep.startsWith(parent + '[].') || dep === parent + '#order';
      parent += '[].';
      fields = node.fields;
    }
    return false;
  }
  return dep === path + '#order' || dep.startsWith(path + '[].');
}
