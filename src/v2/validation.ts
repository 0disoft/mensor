import { hasNamedFields } from '../v4/named.ts';
import { applicationInput, validationAddress } from '../v3/fields.ts';
import { decode, issueAddress } from './decode.ts';
import { validateStandard, type StandardSchemaV1 } from '../form/standard-schema.ts';
import { cloneUploadInput, type UploadedFile } from '../form/upload-capability.ts';
import type { FormEntry } from '../runtime/wire.ts';
import type { Plan } from './graph.ts';
import type { Change } from './patch.ts';
import type { compileRules, RuleDispatch } from './rules.ts';
export async function validateRequest(
  plan: Plan,
  business: readonly FormEntry[],
  files: ReadonlyMap<string, readonly UploadedFile[]> | undefined,
  request: Request,
  validator: StandardSchemaV1 | undefined,
  evaluate: ReturnType<typeof compileRules>,
  changes?: readonly Change[],
  dispatch?: (input: unknown, value: Record<string, unknown>) => RuleDispatch | undefined,
) {
  const fields = plan.fields;
  const { value, issues } = decode(plan, business, files);
  let input: unknown = hasNamedFields(plan) ? applicationInput(plan.schema, value) : value;
  if (!issues.length && validator) {
    const result = await validateStandard(validator, input, {
      signal: request.signal,
      cloneInput: cloneUploadInput,
    });
    if (result.issues) {
      for (const issue of result.issues)
        issues.push({
          address: hasNamedFields(plan) ? validationAddress(plan, value, issue.path) : issueAddress(fields, value, issue.path),
          code: 'INVALID_INPUT',
        });
      if (!issues.length) issues.push({ address: [], code: 'INVALID_INPUT' });
    } else input = result.value;
  }
  if (!issues.length) {
    const selected = dispatch || (validator && !plan.action.ruleReuse) ? undefined : changes;
    issues.push(...(await evaluate(input, request.signal, selected, dispatch?.(input, value))));
  }

  return { input, issues, wireValue: value };
}
