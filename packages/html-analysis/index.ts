// Shared parse5 facts. Product-specific inclusion, submission and location policies stay in adapters.
import type { DefaultTreeAdapterTypes as Tree } from "parse5";

type Element = Tree.Element;
export type Control = Element & { readonly tagName: "button" | "input" | "select" | "textarea" };

export function attribute(element: Element, name: string): string | null {
  return element.attrs.find(entry => entry.name === name)?.value ?? null;
}

export function indexHtml(nodes: readonly Tree.ChildNode[]): {
  elements: Element[];
  forms: Element[];
  controls: Control[];
  firstElementById: Map<string, Element>;
  duplicateIds: Set<string>;
  nearestForm: Map<Control, Element>;
  disabledByAncestor: Map<Element, boolean>;
  inDatalist: Set<Element>;
} {
  const elements: Element[] = [];
  const forms: Element[] = [];
  const controls: Control[] = [];
  const firstElementById = new Map<string, Element>();
  const repeated = new Set<string>();
  const nearestForm = new Map<Control, Element>();
  const disabledByAncestor = new Map<Element, boolean>();
  const inDatalist = new Set<Element>();
  type Frame = { node: Tree.ChildNode; form?: Element | undefined; disabled: boolean; list: boolean };
  const stack: Frame[] = [];
  for (const node of [...nodes].reverse()) stack.push({ node, disabled: false, list: false });
  while (stack.length) {
    const frame = stack.pop()!;
    const { node } = frame;
    if (!("tagName" in node)) continue;
    elements.push(node);
    const id = attribute(node, "id");
    if (id) {
      if (firstElementById.has(id)) repeated.add(id);
      else firstElementById.set(id, node);
    }
    if (node.tagName === "form") forms.push(node);
    disabledByAncestor.set(node, frame.disabled);
    if (frame.list) inDatalist.add(node);
    if (isControl(node)) {
      controls.push(node);
      if (frame.form) nearestForm.set(node, frame.form);
    }
    const fieldset = node.tagName === "fieldset" && attribute(node, "disabled") !== null;
    const legend = fieldset && node.childNodes.find(child => "tagName" in child && child.tagName === "legend");
    for (let i = node.childNodes.length - 1; i >= 0; i--) {
      const child = node.childNodes[i]!;
      stack.push({
        node: child, form: node.tagName === "form" ? node : frame.form,
        disabled: frame.disabled || (fieldset && child !== legend),
        list: frame.list || node.tagName === "datalist",
      });
    }
  }
  const duplicateIds = new Set([...firstElementById.keys()].filter(id => repeated.has(id)));
  return { elements, forms, controls, firstElementById, duplicateIds, nearestForm, disabledByAncestor, inDatalist };
}

function isControl(node: Element): node is Control {
  return node.tagName === "input" || node.tagName === "button" ||
    node.tagName === "textarea" || node.tagName === "select";
}

export function ownerOf<T extends Element>(node: T, index: {
  firstElementById: ReadonlyMap<string, Element>;
  nearestForm: ReadonlyMap<T, Element>;
}): Element | undefined {
  const explicit = attribute(node, "form");
  if (explicit === null) return index.nearestForm.get(node);
  const first = index.firstElementById.get(explicit);
  return first?.tagName === "form" ? first : undefined;
}
