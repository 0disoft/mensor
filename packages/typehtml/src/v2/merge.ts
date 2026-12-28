export type Side = 'local' | 'remote';
export function decision(a: unknown, b: unknown, c: unknown): Side | 'conflict' {
  const left = JSON.stringify(b),
    right = JSON.stringify(c),
    prior = JSON.stringify(a);
  return left === prior ? 'remote' : right === prior || left === right ? 'local' : 'conflict';
}
export function mergeOrder(
  base: string[],
  left: string[],
  right: string[],
  onConflict: () => Side,
  localFirst = false,
  combineDisjointMoves = false,
) {
  const l = new Set(left),
    r = new Set(right);
  const shared = base.filter((id) => l.has(id) && r.has(id));
  const x = left.filter((id) => r.has(id)),
    y = right.filter((id) => l.has(id));
  const d = decision(shared, x, y);
  // Only combine permutations of existing rows whose changed intervals do not overlap.
  const independent =
    combineDisjointMoves &&
    d === 'conflict' &&
    shared.length === x.length &&
    (lastChange(shared, x) < firstChange(shared, y) || lastChange(shared, y) < firstChange(shared, x));
  const side = d === 'conflict' ? (independent ? 'remote' : onConflict()) : d;
  const sharedOrder = independent ? shared.map((id, i) => (id === x[i] ? y[i]! : x[i]!)) : side === 'local' ? x : y;
  const groups = new Map<string, string[]>();
  for (const sequence of localFirst && side === 'local' ? [right, left] : [left, right]) {
    let anchor = '';
    for (const id of sequence) {
      if (l.has(id) && r.has(id)) anchor = id;
      else {
        if (!groups.has(anchor)) groups.set(anchor, []);
        groups.get(anchor)!.push(id);
      }
    }
  }
  const order = groups.get('') ?? [];
  for (const id of sharedOrder) {
    order.push(id);
    for (const extra of groups.get(id) ?? []) order.push(extra);
  }
  return order;
}

function firstChange(base: string[], next: string[]) {
  return base.findIndex((id, i) => id !== next[i]);
}
function lastChange(base: string[], next: string[]) {
  return base.findLastIndex((id, i) => id !== next[i]);
}
