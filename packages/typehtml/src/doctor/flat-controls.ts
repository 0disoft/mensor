import type { DefaultTreeAdapterTypes } from 'parse5';
import { attribute, groupRadios, hasAttribute, optionValue, readRadioChoice, readSelectChoices, type FormControlChoices } from './control-choices.ts';
import type { CollectionResult, ControlFact, FormFact, HtmlEntry } from './html.ts';

function textContent(node: DefaultTreeAdapterTypes.Node): string {
  if (node.nodeName === '#text') return (node as DefaultTreeAdapterTypes.TextNode).value;
  return 'childNodes' in node ? node.childNodes.map(textContent).join('') : '';
}

/** Possible successful controls, not an exhaustive enumeration of every user-selected state. */
export function collectFormEntries(form: FormFact, submitter: ControlFact | null, skipValidation = false): CollectionResult {
  return collectFormEntriesWithChoices(form, submitter, skipValidation);
}

export function collectFormEntriesWithChoices(form: FormFact, submitter: ControlFact | null, skipValidation: boolean,
  choices?: FormControlChoices,
): CollectionResult {
  const entries: HtmlEntry[] = [];
  const possibleCounts = new Map<string, number>();
  const unsupportedNames = new Set<string>();
  const conditionalNames = new Set<string>();
  const unsupportedControls: { control: ControlFact; reason: string }[] = [];
  const radioGroups = choices?.radios() ?? groupRadios(form.controls);
  const emittedRadioGroups = new Set<string>();
  const append = (control: ControlFact, value: string, count = 1) => {
    const name = control.name!;
    possibleCounts.set(name, (possibleCounts.get(name) ?? 0) + count);
    entries.push({ name, value, control, via: control === submitter ? 'submitter' : 'control' });
  };
  for (const control of form.controls) {
    if (control.disabled) continue;
    const unsupportedReason = control.tagName === 'input' && ['file', 'image'].includes(control.type)
        ? `${control.type}-input`
        : attribute(control.element, 'dirname') !== null ? 'dirname' : null;
    if (unsupportedReason !== null) {
      if (control.name) unsupportedNames.add(control.name);
      const directionName = attribute(control.element, 'dirname');
      if (directionName) unsupportedNames.add(directionName);
      unsupportedControls.push({ control, reason: unsupportedReason });
      continue;
    }
    if (control.tagName === 'input' && ['button', 'reset'].includes(control.type)) continue;
    if (control.tagName === 'button' || control.type === 'submit') {
      if (control !== submitter) continue;
    }
    if (control.name === null) continue;
    if (control.type === 'radio') {
      if (emittedRadioGroups.has(control.name)) continue;
      emittedRadioGroups.add(control.name);
      const group = radioGroups.get(control.name)!;
      const { checked, required } = readRadioChoice(group, skipValidation);
      const representative = checked !== undefined && !checked.disabled ? checked : control;
      if (!required) conditionalNames.add(control.name);
      append(representative, attribute(representative.element, 'value') ?? 'on');
      continue;
    }
    if (control.type === 'checkbox') {
      if (skipValidation || !control.required) conditionalNames.add(control.name);
      append(control, attribute(control.element, 'value') ?? 'on');
      continue;
    }
    if (control.tagName === 'select') {
      const { enabled: options, disabledSelected } = choices?.select(control.element) ?? readSelectChoices(control.element);
      if (options.length === 0) continue;
      const selected = options.findLast((option) => hasAttribute(option, 'selected')) ?? options[0]!;
      const size = Number(attribute(control.element, 'size') ?? 0);
      if (control.multiple || size > 1) {
        if (skipValidation || !control.required) conditionalNames.add(control.name);
      }
      // A disabled selected option can satisfy native required validation but supplies no entry.
      if (disabledSelected) conditionalNames.add(control.name);
      append(control, choices?.value(selected) ?? optionValue(selected), control.multiple ? options.length : 1);
      continue;
    }
    append(control, control.tagName === 'textarea' ? textContent(control.element).replace(/\r?\n/g, '\r\n') : attribute(control.element, 'value') ?? '');
  }
  return { entries, possibleCounts, unsupportedNames, unsupportedControls, conditionalNames, submitter };
}
