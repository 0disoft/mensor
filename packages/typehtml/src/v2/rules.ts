import { affected } from './dependencies.ts';
import { controlName as fieldName, type Address, type Issue } from './address.ts';
import type { Fields, Plan } from './graph.ts';
import type { Change } from './patch.ts';

export type Rule = (input: unknown, signal: AbortSignal) => readonly Issue[] | Promise<readonly Issue[]>;
export type RuleDispatch = (name: string, rule: Rule) => ReturnType<Rule>;
export function knownRuleAddress(fields: Fields, address: Address): boolean {
  fieldName(address);
  for (let i = 0; i < address.length; i += 2) {
    const part = address[i]!;
    if (!('field' in part) || !Object.hasOwn(fields, part.field)) return false;
    const node = fields[part.field]!;
    if (i + 1 === address.length) return true;
    if (node.type !== 'collection' || !('row' in address[i + 1]!)) return false;
    fields = node.fields;
  }
  return true;
}

export function compileRules(plan: Plan, bindings: Readonly<Record<string, Rule>> = {}) {
  const all = Object.entries(plan.action.rules ?? {}).map(([name, dependencies]) => {
    const run = bindings[name];
    if (!Object.hasOwn(bindings, name) || typeof run !== 'function') throw new TypeError('missing rule ' + name);
    return { name, run, dependencies };
  });
  const index = new Map<string, Set<number>>();
  const always = new Set<number>();
  all.forEach(({ dependencies }, i) => {
    if (
      !dependencies.length ||
      (plan.action.binding && !dependencies.every((d) => plan.action.ruleReuse?.preserved.includes(d)))
    )
      always.add(i);
    for (const key of dependencies) {
      if (!index.has(key)) index.set(key, new Set());
      index.get(key)!.add(i);
    }
  });
  return async (input: unknown, signal: AbortSignal, changes?: readonly Change[], dispatch?: RuleDispatch) => {
    const selected = new Set(always);
    if (changes)
      for (const change of changes) {
        for (const [dep, rules] of index)
          if (affected(dep, change, plan.fields)) for (const i of rules) selected.add(i);
      }
    const issues: Issue[] = [];
    for (const [i, { name, run }] of all.entries()) {
      if (changes && !selected.has(i)) continue;
      signal.throwIfAborted();
      for (const issue of await (dispatch ? dispatch(name, run) : run(input, signal))) {
        if (!knownRuleAddress(plan.fields, issue.address)) throw new TypeError('unknown rule address');
        issues.push({ address: issue.address, code: issue.code });
      }
    }
    return issues;
  };
}
