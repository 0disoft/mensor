import type { RecoveryControl } from './browser-recovery.ts';
import type { FormRawValue, FormState } from './state.ts';

export type FormFeedbackChoice = boolean | readonly string[];

export interface FormChoicePatch {
  readonly choices: Readonly<Record<string, FormFeedbackChoice>>;
  readonly repeated: Readonly<Record<string, readonly string[]>>;
  readonly reselectFiles: readonly string[];
}

type Groups = ReadonlyMap<string, readonly RecoveryControl[]>;

// Native submission follows control/option order. Never reorder or silently drop values.
function representable(available: readonly string[], requested: readonly string[]) {
  const selected = new Set(requested);
  let index = 0;
  for (const value of available) {
    if (selected.has(value) && requested[index++] !== value) return false;
  }
  return index === requested.length;
}

function choice(group: readonly RecoveryControl[], value: FormRawValue): FormFeedbackChoice | undefined {
  const first = group[0];
  const requested = typeof value === 'string' ? Object.freeze([value]) : value;
  if (first instanceof HTMLSelectElement && first.multiple && group.length === 1) {
    const options = Array.from(first.options);
    if (options.some(option => option.matches(':disabled') && option.selected)) return;
    return representable(options.filter(option => !option.matches(':disabled')).map(option => option.value), requested)
      ? requested : undefined;
  }
  if (!(first instanceof HTMLInputElement) || !['checkbox', 'radio'].includes(first.type) ||
      !group.every(control => control instanceof HTMLInputElement && control.type === first.type)) return;
  if (first.type === 'radio' && requested.length > 1) return;
  if (!representable(group.map(control => control.value), requested)) return;
  return first.type === 'checkbox' && group.length === 1 ? requested.length === 1 : requested;
}

export function choicePatch(state: FormState, controls: Groups): FormChoicePatch {
  const choices: Record<string, FormFeedbackChoice> = Object.create(null);
  const repeated: Record<string, readonly string[]> = Object.create(null);
  for (const [name, value] of Object.entries(state.rawValues)) {
    const group = controls.get(name);
    if (!group?.length) continue;
    const selected = choice(group, value);
    if (selected !== undefined) choices[name] = selected;
    else if (typeof value !== 'string' && group.length === value.length &&
      group.every((control, index) => {
        if (control instanceof HTMLTextAreaElement) return true;
        if (!(control instanceof HTMLInputElement) || !['text', 'search', 'tel', 'url', 'email', 'number'].includes(control.type)) return false;
        const probe = control.cloneNode(false);
        if (!(probe instanceof HTMLInputElement)) return false;
        probe.value = value[index]!;
        return probe.value === value[index];
      })) {
      repeated[name] = value;
    }
  }
  const reselectFiles = Object.keys(state.fieldErrors).filter(name =>
    controls.get(name)?.some(control => control instanceof HTMLInputElement && control.type === 'file'));
  return { choices: Object.freeze(choices), repeated: Object.freeze(repeated), reselectFiles: Object.freeze(reselectFiles) };
}

export function applyChoicePatch(controls: Groups, patch: Partial<FormChoicePatch>) {
  for (const [name, value] of Object.entries(patch.choices ?? {})) {
    const group = controls.get(name) ?? [];
    if (typeof value === 'boolean') {
      if (group[0] instanceof HTMLInputElement) group[0].checked = value;
      continue;
    }
    const selected = new Set(value);
    for (const control of group) {
      if (control instanceof HTMLInputElement) control.checked = selected.has(control.value);
      if (control instanceof HTMLSelectElement) {
        for (const option of control.options) if (!option.matches(':disabled')) option.selected = selected.has(option.value);
      }
    }
  }
  for (const [name, values] of Object.entries(patch.repeated ?? {})) {
    controls.get(name)?.forEach((control, index) => { control.value = values[index]!; });
  }
}
