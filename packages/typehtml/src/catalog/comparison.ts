import type { CatalogField, RichCatalogEntry } from './index.ts';
import { escapeHtml } from '../render/html-escape.ts';

export function fieldRule(field: CatalogField) {
  const { required, ...rule } = field.schema;
  const { type, ...bounds } = rule;
  const keys = Object.keys(bounds);
  if (type === 'integer' && keys.every(k => k === 'minimum' || k === 'maximum'))
    return range(type, rule.minimum, rule.maximum);
  if (type === 'string' && keys.every(k => k === 'minLength' || k === 'maxLength'))
    return range(type, rule.minLength, rule.maxLength, ' characters');
  return JSON.stringify(field.schema, null, 2);
}

function range(type: string, min?: number, max?: number, unit = '') {
  if (min === undefined && max === undefined) return type;
  const bound = min === undefined ? 'up to ' + max : max === undefined ? 'at least ' + min : min + ' – ' + max;
  return type + ' · ' + bound + unit;
}

export function limitText(name: string, value: number) {
  return String(value) + (name.endsWith('Bytes') ? ' B' : name.endsWith('Ms') ? ' ms' : '');
}

// Keep only distinct values. Selectors contain numeric positions, never wire names or user text.
export function comparison(forms: readonly RichCatalogEntry[], presence: (field: CatalogField) => string) {
  const rows = new Map<string, Map<string, number[]>>();
  function put(index: number, label: string, value: string) {
    let groups = rows.get(label);
    if (!groups) rows.set(label, groups = new Map());
    let members = groups.get(value);
    if (!members) groups.set(value, members = []);
    members.push(index);
  }
  forms.forEach((form, i) => {
    put(i, 'Route', form.method + ' ' + form.path);
    put(i, 'Encoding', form.encoding);
    put(i, 'Validation', form.validation);
    put(i, 'Protocol keys', form.protocolFields.join(', '));
  });
  forms.forEach((form, i) => {
    for (const field of form.fields) put(i, 'Field · ' + field.name, presence(field) + ' · ' + fieldRule(field));
  });
  forms.forEach((form, i) => {
    for (const [name, value] of Object.entries(form.limits)) put(i, name, limitText(name, value));
    for (const [name, value] of Object.entries(form.multipart ?? {})) put(i, 'Multipart · ' + name, limitText(name, value));
    for (const [name, value] of Object.entries(form.uploads ?? {})) put(i, 'File · ' + name, JSON.stringify(value));
    for (const [name, value] of Object.entries(form.collections ?? {})) put(i, 'Collection · ' + name, JSON.stringify(value, null, 2));
  });
  // Cap the optional projection, never truncate the searchable declarations.
  if (rows.size * forms.length > 32768) return;
  const classes = forms.map((): string[] => []);
  const styles = forms.map((_, i) => '#compare:has(#left .i' + i + ':checked):has(#right .i' + i + ':checked) p{display:block}');
  const body: string[] = [];
  let serial = 0;
  for (const [label, groups] of rows) {
    const present = new Set([...groups.values()].flat());
    const missing = forms.map((_, i) => i).filter(i => !present.has(i));
    if (missing.length) groups.set('', missing);
    const row = 'r' + body.length;
    const values: string[] = [];
    for (const [value, members] of groups) {
      const tag = 'v' + serial++;
      for (const i of members) classes[i]!.push(tag);
      const left = '#compare:has(#left option.' + tag + ':checked)';
      const right = ':has(#right option.' + tag + ':checked)';
      styles.push(left + ' .left .' + tag + ',#compare' + right + ' .right .' + tag + '{display:block}');
      styles.push(left + right + ' .' + row + (value ? '{background:none}' : '{display:none}'));
      if (value) styles.push(left + right + ' .' + row + ' small,' + left + right + ':has(#changes:checked) .' + row + '{display:none}');
      values.push('<code class="' + tag + '">' + (value ? escapeHtml(value) : 'Not declared') + '</code>');
    }
    const cell = values.join('');
    body.push('<tr class="' + row + '"><th scope="row">' + escapeHtml(label) + '<small>Different</small></th><td class="left">' + cell + '</td><td class="right">' + cell + '</td></tr>');
  }
  function picker(id: string, selected: number) {
    return '<th scope="col"><label>' + (selected ? 'Compare with' : 'Reference form') + '<select id="' + id + '">' +
      forms.map((form, i) => '<option class="i' + i + ' ' + classes[i]!.join(' ') + '"' + (i === selected ? ' selected' : '') + '>' +
        escapeHtml(form.id) + '</option>').join('') + '</select></label></th>';
  }
  const markup = '<div id="compare" tabindex="-1"><table id="compare-table"><caption>Compare declarations</caption><thead><tr><th scope="col"><label>Show<select aria-label="Show rows"><option>All rows</option><option id="changes">Differences only</option></select></label></th>' +
    picker('left', 0) + picker('right', 1) + '</tr></thead><tbody>' + body.join('') + '</tbody></table>' +
    '<p>Select two different forms to compare their declarations.</p></div>';
  const css = styles.join('');
  if (css.length + markup.length > 1024 * 1024) return;
  return { css, markup };
}
