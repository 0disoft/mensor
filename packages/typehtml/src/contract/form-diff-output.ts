import type { FormContractAction } from '../form/contract.ts';
import type { FieldSchema } from './types.ts';
import { canonicalJson } from './canonical-json.ts';

type DetailValue = null | string | number | boolean | readonly string[] | readonly number[] | FieldSchema;
export interface OutputChangeDetail {
  readonly path: string;
  readonly before: DetailValue;
  readonly after: DetailValue;
  readonly constraint?: 'widened' | 'narrowed';
}

/** Describe declarations only. These changes make no claim about consumer behavior. */
export function describeOutputChanges(before: FormContractAction['output'], after: FormContractAction['output']): OutputChangeDetail[] {
  if (before === 'opaque' || after === 'opaque') {
    return before === after ? [] : [{ path: '/output', before: before === 'opaque' ? 'opaque' : 'declared', after: after === 'opaque' ? 'opaque' : 'declared' }];
  }
  const changes: OutputChangeDetail[] = [];
  const names = [...new Set([...Object.keys(before.properties), ...Object.keys(after.properties)])].sort();
  const requiredBefore = new Set(before.required);
  const requiredAfter = new Set(after.required);
  for (const name of names) {
    const path = `/output/properties/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`;
    const previous = before.properties[name];
    const next = after.properties[name];
    if (previous === undefined || next === undefined) {
      changes.push({ path, before: previous ?? null, after: next ?? null });
      continue;
    }
    const wasRequired = requiredBefore.has(name);
    const isRequired = requiredAfter.has(name);
    if (wasRequired !== isRequired) changes.push({ path, before: wasRequired ? 'required' : 'optional', after: isRequired ? 'required' : 'optional' });

    function detail(keyword: string, left: DetailValue, right: DetailValue) {
      if (left !== right && canonicalJson(left) !== canonicalJson(right)) changes.push({ path: `${path}/${keyword}`, before: left, after: right });
    }
    function bound(keyword: string, left: number | undefined, right: number | undefined, lower: boolean) {
      if (left === right) return;
      const widened = right === undefined || left !== undefined && (lower ? right < left : right > left);
      changes.push({ path: `${path}/${keyword}`, before: left ?? null, after: right ?? null,
        constraint: widened ? 'widened' : 'narrowed' });
    }
    if (previous.type === 'integer' && next.type === 'integer') {
      bound('minimum', previous.minimum, next.minimum, true);
      bound('maximum', previous.maximum, next.maximum, false);
    } else if (previous.type === 'string' && next.type === 'string') {
      bound('minLength', previous.minLength, next.minLength, true);
      bound('maxLength', previous.maxLength, next.maxLength, false);
      detail('pattern', previous.pattern ?? null, next.pattern ?? null);
    } else {
      detail('type', previous.type, next.type);
      continue;
    }
    detail('const', previous.const ?? null, next.const ?? null);
    detail('enum', previous.enum ?? null, next.enum ?? null);
  }
  return changes;
}
