import { compareText } from "./paths.js";

// One vertex per replaceable route. An edge a -> b means b cannot be
// current while a is still baseline. Only mutual reachability forces a tie.
export function orderedComponents(vertices: readonly string[], edges: readonly (readonly [string, string])[]): string[][] {
  const keys = [...new Set(vertices)].sort(compareText);
  const forward = new Map(keys.map(k => [k, new Set<string>()]));
  const backward = new Map(keys.map(k => [k, new Set<string>()]));
  for (const [a, b] of edges) {
    forward.get(a)!.add(b);
    backward.get(b)!.add(a);
  }

  // Iterative Kosaraju keeps long chains off the JavaScript call stack.
  const seen = new Set<string>();
  const finished: string[] = [];
  for (const start of keys) {
    if (seen.has(start)) continue;
    const stack = [{ key: start, children: forward.get(start)!.values() }];
    seen.add(start);
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const next = top.children.next();
      if (next.done) {
        finished.push(top.key);
        stack.pop();
      } else if (!seen.has(next.value)) {
        seen.add(next.value);
        stack.push({ key: next.value, children: forward.get(next.value)!.values() });
      }
    }
  }

  seen.clear();
  const groups: string[][] = [];
  for (const start of finished.reverse()) {
    if (seen.has(start)) continue;
    const stack = [start];
    const group: string[] = [];
    seen.add(start);
    while (stack.length) {
      const key = stack.pop()!;
      group.push(key);
      for (const parent of backward.get(key)!) {
        if (!seen.has(parent)) {
          seen.add(parent);
          stack.push(parent);
        }
      }
    }
    groups.push(group.sort(compareText));
  }
  return groups;
}
