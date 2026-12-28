import type { DefaultTreeAdapterTypes } from 'parse5';
import type { ControlFact } from './html.ts';

type Node = DefaultTreeAdapterTypes.Node;
type Element = DefaultTreeAdapterTypes.Element;
type Parent = DefaultTreeAdapterTypes.ParentNode;

export function attribute(element: Element, name: string): string | null {
  const found = element.attrs.find((attr) => attr.name === name);
  return found ? found.value : null;
}

export function hasAttribute(element: Element, name: string): boolean {
  return element.attrs.some((attr) => attr.name === name);
}

export function isElement(node: Node): node is Element {
  return 'tagName' in node && typeof node.tagName === 'string';
}

export function walkElements(root: Parent, out: Element[]): void {
  for (const child of root.childNodes) {
    if (!isElement(child)) continue;
    out.push(child);
    if (child.tagName === 'template') continue;
    walkElements(child, out);
  }
}

function optionIsDisabled(option: Element): boolean {
  const parent = option.parentNode;
  return hasAttribute(option, 'disabled') || (parent !== null && parent !== undefined &&
    isElement(parent) && parent.tagName === 'optgroup' && hasAttribute(parent, 'disabled'));
}

function optionText(node: Node): string {
  if (isElement(node) && node.tagName === 'script') return '';
  if (node.nodeName === '#text') return (node as DefaultTreeAdapterTypes.TextNode).value;
  return 'childNodes' in node ? node.childNodes.map(optionText).join('') : '';
}

export function optionValue(option: Element): string {
  return attribute(option, 'value') ?? optionText(option).replace(/[\t\n\f\r ]+/g, ' ').replace(/^ | $/g, '');
}

export function readSelectChoices(element: Element): Readonly<{ all: readonly Element[]; enabled: readonly Element[]; disabledSelected: boolean }> {
  const elements: Element[] = [];
  walkElements(element, elements);
  const all = elements.filter((option) => option.tagName === 'option');
  return {
    all,
    enabled: all.filter((option) => !optionIsDisabled(option)),
    disabledSelected: all.some((option) => optionIsDisabled(option) && hasAttribute(option, 'selected')),
  };
}

export function groupRadios(controls: readonly ControlFact[]): ReadonlyMap<string, readonly ControlFact[]> {
  const groups = new Map<string, ControlFact[]>();
  for (const control of controls) {
    // Disabled members still contribute to the required and checked state of the group.
    if (control.type !== 'radio' || control.name === null) continue;
    const group = groups.get(control.name);
    if (group) group.push(control); else groups.set(control.name, [control]);
  }
  return groups;
}

export function readRadioChoice(group: readonly ControlFact[], skipValidation: boolean) {
  const checked = group.findLast((control) => hasAttribute(control.element, 'checked'));
  const required = !skipValidation && group.some((control) => control.required) && checked?.disabled !== true;
  return { checked, required };
}

/** Reuse DOM facts only while analyzing the activations of one parsed form. */
export class FormControlChoices {
  private radioGroups?: ReturnType<typeof groupRadios>;
  private readonly selects = new Map<Element, ReturnType<typeof readSelectChoices>>();
  private readonly values = new Map<Element, string>();

  constructor(private readonly controls: readonly ControlFact[]) {}

  radios(): ReturnType<typeof groupRadios> {
    return this.radioGroups ??= groupRadios(this.controls);
  }

  select(element: Element): ReturnType<typeof readSelectChoices> {
    let choices = this.selects.get(element);
    if (choices === undefined) {
      choices = readSelectChoices(element);
      this.selects.set(element, choices);
    }
    return choices;
  }

  value(option: Element): string {
    let value = this.values.get(option);
    if (value === undefined) {
      value = optionValue(option);
      this.values.set(option, value);
    }
    return value;
  }
}
