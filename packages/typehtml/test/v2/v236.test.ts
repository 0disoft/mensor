import { test, expect } from 'bun:test';
import { HtmlIndex, renameField } from '../../src/v2/html-index.ts';
import { defineForm } from '../../src/v2/index.ts';
import { inspectHtml } from '../../src/v2/doctor.ts';
import { base } from './core.test.ts';
test('rename previews contract, rule, input projection, name and digest edits', async () => {
  const data = {
    ...base,
    actions: { save: { ...base.actions.save, input: ['qty'], rules: { count: ['qty'] } } },
  } as const;
  const graph = await defineForm(data),
    index = new HtmlIndex(graph);
  index.set('a', '<form method=post action="' + graph.plans.save!.url + '"><input name=qty></form>');
  index.set(
    'other',
    '<form method=post action="https://example.org' + graph.plans.save!.url + '"><input name=qty></form>',
  );
  const result = await renameField(graph, JSON.stringify(data), 'contract', index, index.controls('a')[0]!, 'amount');
  expect(result?.changes.other).toBeUndefined();
  expect(result?.changes.contract?.map((e) => e.newText)).toEqual(['"amount"', '"amount"', '"amount"']);
  expect(result?.changes.a?.[0]?.newText).toBe('amount');
  expect(result?.changes.a?.[1]?.newText).not.toBe(graph.plans.save!.url);
});

test('rename updates relative action and formaction digests with the document base', async () => {
  const graph = await defineForm(base);
  const next = await defineForm({ ...base, fields: { amount: base.fields.qty } });
  const index = new HtmlIndex(graph);
  const form = (url: string, key: string) =>
    '<base href="/save/"><form method=post action=".' + url.slice(5) + '"><input name=' + key +
    '><button formaction="' + url.slice(6) + '">Save</button></form>';
  let html = form(graph.plans.save!.url, 'qty');
  index.set('a', html);
  const result = await renameField(graph, JSON.stringify(base), 'contract', index, index.controls('a')[0]!, 'amount');
  for (const edit of result!.changes.a!.sort((a, b) => b.range.start.character - a.range.start.character)) {
    html = html.slice(0, edit.range.start.character) + edit.newText + html.slice(edit.range.end.character);
  }
  expect(html).toBe(form(next.plans.save!.url, 'amount'));
});

test('rename replaces the entire encoded name in another document', async () => {
  const graph = await defineForm(base);
  const next = await defineForm({ ...base, fields: { amount: base.fields.qty } });
  const index = new HtmlIndex(graph);
  const form = (url: string, key: string) =>
    '<form method=post action="' + url + '"><input name="' + key + '" required></form>';
  index.set('plain', form(graph.plans.save!.url, 'qty'));
  let html = form(graph.plans.save!.url, 'q&#116;y');
  index.set('encoded', html);
  const result = await renameField(graph, JSON.stringify(base), 'contract', index, index.controls('plain')[0]!, 'amount');
  for (const edit of result!.changes.encoded!.sort((a, b) => b.range.start.character - a.range.start.character)) {
    html = html.slice(0, edit.range.start.character) + edit.newText + html.slice(edit.range.end.character);
  }
  expect(html).toBe(form(next.plans.save!.url, 'amount'));
});

test('rename updates submitted dirname fields across documents', async () => {
  const memo = { type: 'string' } as const;
  const dir = { type: 'string', required: true } as const;
  const data = { ...base, fields: { memo, dir } };
  const graph = await defineForm(data);
  const next = await defineForm({ ...base, fields: { memo, direction: dir } });
  const index = new HtmlIndex(graph);
  const form = (control: string) =>
    '<form method=post action="' + graph.plans.save!.url + '">' + control + '<input name=_bc_csrf></form>';
  index.set('plain', form('<input name=dir>'));
  let html = form('<textarea name=memo dirname=dir></textarea><input type=number name=memo dirname=dir disabled>');
  index.set('other', html);
  const result = await renameField(graph, JSON.stringify(data), 'contract', index, index.controls('plain')[0]!, 'direction');
  for (const edit of result!.changes.other!.sort((a, b) => b.range.start.character - a.range.start.character)) {
    html = html.slice(0, edit.range.start.character) + edit.newText + html.slice(edit.range.end.character);
  }
  expect(html).toContain('dirname=direction></textarea>');
  expect(html).toContain('type=number name=memo dirname=dir disabled');
  expect((await inspectHtml(next, html)).problems).toEqual([]);
});

test('rename locates a field on the line after its attribute assignment', async () => {
  const graph = await defineForm(base);
  const index = new HtmlIndex(graph);
  const start = '<form method=post action="' + graph.plans.save!.url + '"><input name=';
  index.set('plain', start + 'qty></form>');
  for (const newline of ['\n', '\r\n']) {
    index.set('split', start + newline + '  "qty" required></form>');
    const result = await renameField(graph, JSON.stringify(base), 'contract', index, index.controls('plain')[0]!, 'amount');
    expect(result?.changes.split).toContainEqual({
      range: { start: { line: 1, character: 3 }, end: { line: 1, character: 6 } },
      newText: 'amount',
    });
  }
});
