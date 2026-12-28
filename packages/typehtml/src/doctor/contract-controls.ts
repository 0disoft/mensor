import { ACTION_FIELD } from '../form/action-selector.ts';
import { decodeKeyedEntries } from '../form/keyed-transport.ts';
import { rowOrderCollection, splitRowAddress } from '../form/row-address.ts';
import { getRichFormTransport, type RichFormCheck } from '../form/wire-manifest.ts';
import type { FormEntry } from '../runtime/wire.ts';
import { attribute, type ControlFact, type FormFact } from './html.ts';

/** Adapt the observed v2 names to the declared member codecs for the existing interval analysis. */
export function contractControlFacts(form: FormFact, submitter: ControlFact | null, check: RichFormCheck): { form: FormFact; submitter: ControlFact | null } {
  const transport = getRichFormTransport(check);
  const protocol: FormEntry[] = [];
  const rows = new Map<string, FormEntry>();
  const selected = form.controls.filter(control => !control.disabled && (control === submitter || control.type !== 'submit' && control.tagName !== 'button'));
  for (const control of selected) {
    const name = control.name;
    if (name === null || name === ACTION_FIELD) continue;
    if (rowOrderCollection(name) !== undefined) {
      if (control.tagName !== 'input' || control.type !== 'hidden') throw new TypeError('row order must use successful hidden inputs');
      protocol.push({ key: name, value: attribute(control.element, 'value') ?? '' });
      continue;
    }
    const address = splitRowAddress(name);
    if (address === undefined) {
      if (transport.byName[name]?.row !== undefined) throw new TypeError('indexed row addresses belong to v0');
      continue;
    }
    const isKey = transport.collections[address.collection]?.rowKey === address.member;
    if (isKey && (control.tagName !== 'input' || control.type !== 'hidden' || rows.has(name))) throw new TypeError('each row needs one successful hidden row key');
    rows.set(name, { key: name, value: isKey ? attribute(control.element, 'value') ?? '' : '' });
  }
  const { names: indexedToStable } = decodeKeyedEntries(transport, [...protocol, ...rows.values()]);
  const stableToIndexed = new Map([...indexedToStable].map(([indexed, stable]) => [stable, indexed]));
  const renamed = new Map<ControlFact, ControlFact>();
  const controls = form.controls.map(control => {
    const name = control.name;
    if (name === null) return control;
    const wireName = name === ACTION_FIELD || rowOrderCollection(name) !== undefined ? null : stableToIndexed.get(name) ?? name;
    if (wireName === name) return control;
    const normalized = { ...control, name: wireName };
    renamed.set(control, normalized);
    return normalized;
  });
  return { form: { ...form, controls }, submitter: submitter === null ? null : renamed.get(submitter) ?? submitter };
}
