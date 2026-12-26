import { expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runV2Editor } from '../../src/v2/editor.ts';
import { defineForm } from '../../src/v3/graph.ts';
import { explainHtml } from '../../src/v3/doctor.ts';
import { starter } from '../../src/v3/starter.ts';
import { run } from '../../src/v3/cli.ts';

test('v3 Doctor resolves wire names in action scope, retaining source and legacy codes', async () => {
  const graph = await defineForm({
    format: 'typehtml-form/4', id: 'order', retired: ['old'],
    fields: { product: { name: 'label', type: 'string' } },
    actions: {
      save: { path: '/save', output: 'opaque', executionVersion: '1', fields: {
        count: { name: 'qty', type: 'integer', required: true },
      } },
    },
  });
  const report = await explainHtml(graph, [
    '<form method="post" action="' + graph.plans.save!.url + '">',
    '<input name="_bc_csrf">',
    '<input name="product"><input name="old"><input name="stale:count">',
    '</form>',
  ].join('\n'));
  expect(report.problems).toEqual(['CONTROL:product', 'CONTROL:old', 'CONTROL:stale:count', 'MISSING:count']);
  for (const d of report.diagnostics.slice(0, 3)) {
    expect(d).toMatchObject({ scope: 'document', actionId: 'save', source: { line: 3 } });
    expect(d).not.toHaveProperty('fieldId');
    expect(d).not.toHaveProperty('alias');
  }
  expect(report.diagnostics[2]?.name).toBe('stale:count');
  expect(report.diagnostics[3]).toMatchObject({
    kind: 'MISSING', fieldId: 'count', owner: 'action:save', alias: 'qty', scope: 'document',
  });
  expect(report.diagnostics[3]).not.toHaveProperty('source');
  const empty = await explainHtml(graph, '<form action="/unknown"></form>');
  expect(empty.diagnostics.map(d => d.kind)).toEqual(['TARGET_MISMATCH', 'NO_ACTION']);
  expect(empty.diagnostics.every(d => !d.actionId && !d.fieldId && d.scope === 'document')).toBe(true);
});

test('starter CLI and watched LSP agree on nested aliases before and after a swap', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'typehtml-explain-'));
  try {
    const path = join(dir, 'purchase.v3.json');
    const file = join(dir, 'index.html');
    const form = JSON.parse(starter('node', 'npm', false)['form.v3.json']);
    form.fields.items.fields.cost = { type: 'integer', name: 'price' };
    form.fields.other = {
      name: 'returns', type: 'collection', key: 'otherKey', maxItems: 2,
      fields: { otherKey: { name: 'sku', type: 'string', required: true }, n: { name: 'qty', type: 'integer' } },
    };
    const graph = await defineForm(form);
    const html = [
      '<form method="post" action="' + graph.plans.save!.url + '">',
      '<input name="_bc_csrf">',
      '<input name="items{YQ}.id">',
      '  <input name="items{YQ}.q" type="number">',
      '<input name="other{YQ}.otherKey">',
      '<input name="other{YQ}.n">',
      '<input name="other{YQ}.n">',
      '<input name="items{YQ}.n">',
      '</form>',
    ].join('\r\n');
    await writeFile(file, html);
    await writeFile(path, JSON.stringify(form));
    const args = ['doctor', 'v3', '--contract', path, '--html', file];
    const cli = (...flags: string[]) => {
      const result = Bun.spawnSync([process.execPath, resolve(import.meta.dir, '../../src/cli.ts'), ...args, ...flags]);
      expect(result.exitCode).toBe(2);
      return JSON.parse(result.stdout.toString());
    };
    const plain = cli();
    const { diagnostics, ...legacy } = cli('--explain');
    expect(legacy).toEqual(plain);
    expect(plain.format).toBe('typehtml-html-check/4');
    expect(plain.problems).toEqual(['DUPLICATE_KEY:other{YQ}.n', 'CONTROL:items{YQ}.n']);
    expect(plain.findings).toEqual([{ code: 'INTEGER_MIN:items{YQ}.q', line: 4, column: 3 }]);
    expect(diagnostics[0]).toMatchObject({ fieldId: 'q', owner: 'shared/items', alias: 'qty' });
    expect(diagnostics[1]).toMatchObject({ fieldId: 'n', owner: 'shared/other', alias: 'qty' });
    expect(diagnostics[2]).not.toHaveProperty('fieldId');
    await expect(run([...args, '--explain', '--explain'])).rejects.toThrow('duplicate');
    const uri = pathToFileURL(file).href;
    function frame(method: string, params: object) {
      const body = JSON.stringify({ jsonrpc: '2.0', method, params });
      return 'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body;
    }
    async function* input() {
      yield frame('textDocument/didOpen', { textDocument: { uri, text: html } });
      form.fields.items.fields.q.name = 'price';
      form.fields.items.fields.cost.name = 'qty';
      await writeFile(path, JSON.stringify(form));
      yield frame('workspace/didChangeWatchedFiles', {});
      yield frame('exit', {});
    }
    type Point = { line: number; character: number };
    type Diagnostic = { data: unknown; message: string; range: { start: Point; end: Point } };
    const published: Diagnostic[][] = [];
    await runV2Editor(path, input(), {
      write(chunk, cb) {
        const message = JSON.parse(Buffer.from(chunk).toString().split('\r\n\r\n')[1]!);
        published.push(message.params.diagnostics);
        cb();
      },
    });
    expect(published).toHaveLength(2);
    expect(published[0]!.map(item => item.data)).toEqual(diagnostics);
    expect(published[0]![0]!.range.start).toEqual({ line: 3, character: 2 });
    expect(published[0]![1]!.range.start).toEqual({ line: 6, character: 0 });
    expect(published[0]![2]!.range).toEqual({ start: { line: 0, character: 0 }, end: { line: 0, character: 0 } });
    const after = cli('--explain').diagnostics;
    expect(after[0]).toMatchObject({ fieldId: 'q', alias: 'price' });
    expect(published[1]!.map(item => item.data)).toEqual(after);
    expect(published[1]![0]!.message).toBe(after[0].message);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
