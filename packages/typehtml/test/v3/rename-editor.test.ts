import { test, expect } from 'bun:test';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runV2Editor } from '../../src/v2/editor.ts';
import { run } from '../../src/v3/cli.ts';
import { base } from './graph.test.ts';

test('editor edits only alias values and CLI applies and reverses the same reviewed history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'typehtml-rename-'));
  try {
    const path = join(dir, 'order.v3.json');
    const mapping = join(dir, 'map.json');
    const history = join(dir, 'history.json');
    const next = join(dir, 'next.json');
    const restored = join(dir, 'restored.json');
    const definition = { ...base, fields: { ...base.fields, f2: { name: 'count', type: 'integer' } } };
    const source = JSON.stringify(definition, null, 2).replace('qty', 'q\\u0074y').replaceAll('\n', '\r\n');
    const changes = [
      { id: 'f17', from: 'qty', to: 'count' },
      { id: 'f2', from: 'count', to: 'qty' },
    ];
    await writeFile(path, source);
    await writeFile(mapping, JSON.stringify(changes));
    const manifest = ['manifest', 'v3', '--contract', path, '--build', 'demo'];
    await expect(run([...manifest, '--enforce'])).rejects.toThrow('--inventory');
    await expect(run([...manifest, '--enfroce'])).rejects.toThrow('unexpected option');
    await expect(run([...manifest, '--build', 'other'])).rejects.toThrow('duplicate');
    await expect(run([...manifest, '--to', next, '--inventory', path])).rejects.toThrow('choose');
    const command = ['rename', 'v3', '--contract', path];
    await run([...command, '--changes', mapping, '--to', history]);
    const reviewed = JSON.parse(await readFile(history, 'utf8'));
    await run([...command, '--apply', history, '--to', next]);
    await expect(run([...command, '--apply', history, '--to', next])).rejects.toThrow();
    await run(['rename', 'v3', '--contract', next, '--reverse', history, '--to', restored]);
    expect(JSON.parse(await readFile(restored, 'utf8'))).toEqual(definition);
    async function* input() {
      for (const message of [
        { id: 1, method: 'typehtml/previewRename', params: { changes } },
        { id: 2, method: 'typehtml/applyRename', params: { history: reviewed } },
        { id: 3, method: 'typehtml/applyRename', params: { history: { ...reviewed, before: 'stale' } } },
        { method: 'exit' },
      ]) {
        const body = JSON.stringify({ jsonrpc: '2.0', ...message });
        yield 'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body;
      }
    }
    type Point = { line: number; character: number };
    type Edit = { range: { start: Point; end: Point }; newText: string };
    const replies: { result?: { history?: unknown; changes: Record<string, Edit[]> }; error?: { code: number } }[] = [];
    await runV2Editor(path, input(), {
      write(chunk, cb) {
        replies.push(JSON.parse(Buffer.from(chunk).toString().split('\r\n\r\n')[1]!));
        cb();
      },
    });
    expect(replies[0]?.result?.history).toEqual(reviewed);
    expect(replies[2]?.error?.code).toBe(-32602);
    const edits = replies[1]!.result!.changes;
    expect(Object.keys(edits)).toEqual([pathToFileURL(path).href]);
    const lines = source.split('\r\n');
    for (const {
      range: { start, end },
      newText,
    } of edits[pathToFileURL(path).href]!) {
      const line = lines[start.line]!;
      lines[start.line] = line.slice(0, start.character) + newText + line.slice(end.character);
    }
    expect(JSON.parse(lines.join('\n'))).toEqual(JSON.parse(await readFile(next, 'utf8')));
    expect(await readFile(path, 'utf8')).toBe(source);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
