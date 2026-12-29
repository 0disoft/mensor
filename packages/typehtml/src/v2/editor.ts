import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { decodeStrictJson } from '../contract/strict-json.ts';
import { readLspFrames } from '../doctor/lsp-frames.ts';
import type { DoctorLspOutput } from '../doctor/lsp.ts';
import { defineForm, type Definition, hash } from './graph.ts';
import { inspectHtml, projectV2 } from './doctor.ts';
import { HtmlIndex, renameField } from './html-index.ts';
import { definitionPath, sourceIndex } from './editor-index.ts';
import { defineForm as compileV3, fieldIndex, type Definition as V3Definition } from '../v3/graph.ts';
import { applyRename, previewRename, type FieldRename, type RenameHistory } from '../v3/rename.ts';
import { explainHtml } from '../v3/doctor.ts';
import { nodes } from './impact.ts';

export async function editorGraph(text: string) {
  const source = decodeStrictJson(text, { integerOnly: true });
  if (!source || typeof source !== 'object' || Array.isArray(source))
    throw new TypeError('expected contract or projection');
  if (source.format === 'typehtml-form/3') return defineForm(source as unknown as Definition);
  if (source.format !== 'typehtml-form-check/3') throw new TypeError('expected v2 projection');
  const projection = source as unknown as ReturnType<typeof projectV2>;
  const shared = Object.assign(
    Object.create(null),
    ...projection.actions.filter((item) => !item.action.fields).map((item) => item.fields),
  );
  const graph = await defineForm({
    format: 'typehtml-form/3',
    id: projection.formId,
    fields: Object.keys(shared).length ? shared : projection.actions[0]!.fields,
    actions: Object.fromEntries(projection.actions.map((e) => [e.id, e.action])),
  });
  if ((await hash(projectV2(graph).actions)) !== (await hash(projection.actions)))
    throw new TypeError('inconsistent projected actions');
  return graph;
}
type Message = {
  id?: number | string;
  method: string;
  params?: {
    textDocument?: { uri: string; text?: string; version?: number };
    contentChanges?: { text: string }[];
    changes?: FieldRename[];
    history?: RenameHistory;
    newName?: string;
    position?: { line: number; character: number };
    context?: { diagnostics?: { code?: string | number }[] };
  };
};
export async function runV2Editor(
  path: string,
  input: AsyncIterable<string | Uint8Array>,
  output: DoctorLspOutput,
  root?: string,
) {
  const send = async (payload: object) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...payload }));
    await new Promise<void>((resolve, reject) =>
      output.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n'), body]), (e) =>
        e ? reject(e) : resolve(),
      ),
    );
  };
  const docs = new Map<string, string>();
  const modern = path.endsWith('.v3.json');
  const compile = (text: string) => compileV3(decodeStrictJson(text, { integerOnly: true }) as unknown as V3Definition);
  let source = await readFile(path, 'utf8');
  let current = modern ? await compile(source) : undefined;
  let graph = current?.wire ?? await editorGraph(source);
  const indexFiles = new HtmlIndex(graph);
  await indexFiles.refresh(root, docs, graph);
  let stopped = false;
  const publish = async (uri: string, text: string) => {
    if (current) {
      const { diagnostics } = await explainHtml(current, text);
      const items = diagnostics.map(data => ({
        range: data.scope === 'control' && data.source
          ? range(data.source.line - 1, data.source.column - 1)
          : range(0, 0, 0),
        severity: data.severity === 'error' ? 1 : 2,
        code: data.code,
        message: data.message,
        source: 'TypeHTML',
        data,
      }));
      return send({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: items } });
    }
    const report = await inspectHtml(graph, text);
    const diagnostics = report.findings.map((f) => ({
      range: range(f.line - 1, f.column - 1),
      severity: 2,
      code: f.code,
      message: f.code,
      source: 'TypeHTML',
    }));
    for (const problem of report.problems)
      diagnostics.push({ range: range(0, 0), severity: 1, code: problem, message: problem, source: 'TypeHTML' });
    await send({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics } });
  };
  function range(line: number, character: number, n = 1) {
    return { start: { line, character }, end: { line, character: character + n } };
  }
  for await (const frame of readLspFrames(input)) {
    let message: Message;
    try {
      message = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(frame));
    } catch {
      await send({ id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }
    if (!message || typeof message.method !== 'string') {
      await send({ id: null, error: { code: -32600, message: 'Invalid request' } });
      continue;
    }
    const { method, id, params } = message;
    const doc = params?.textDocument,
      uri = doc?.uri ?? '';
    if (method === 'exit') return;
    if (stopped) continue;
    let result: unknown = null;
    if (method === 'initialize')
      result = {
        capabilities: {
          textDocumentSync: { openClose: true, change: 1, save: { includeText: true } },
          completionProvider: {},
          definitionProvider: true,
          referencesProvider: true,
          renameProvider: !modern,
          ...(modern && { experimental: { typehtmlBatchRename: true } }),
          codeActionProvider: true,
        },
      };
    else if (method === 'shutdown') stopped = true;
    else if (modern && (method === 'typehtml/previewRename' || method === 'typehtml/applyRename')) {
      try {
        const text = await readFile(path, 'utf8');
        const current = await compile(text);
        if (method === 'typehtml/previewRename') {
          result = await previewRename(current, params?.changes ?? []);
        } else {
          const history = params?.history;
          if (!history) throw new TypeError('expected reviewed rename history');
          await applyRename(current, history);
          const fields = fieldIndex(current);
          const aliases = sourceIndex(text, 'aliases');
          const edits = history.changes.map(({ id, to }) => {
            const range = aliases.get(JSON.stringify([...fields.get(id)!.path, 'name']));
            if (!range) throw new TypeError('missing alias: ' + id);
            return { range, newText: JSON.stringify(to) };
          });
          result = { changes: { [pathToFileURL(path).href]: edits } };
        }
      } catch (error) {
        if (id !== undefined) await send({ id, error: { code: -32602, message: String(error) } });
        continue;
      }
    } else if (method === 'textDocument/didClose') {
      docs.delete(uri);
      await indexFiles.refresh(root, docs, graph);
      await send({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: [] } });
    } else if (['textDocument/didOpen', 'textDocument/didSave', 'textDocument/didChange'].includes(method)) {
      const html =
        params?.contentChanges?.[0]?.text ?? (params as { text?: string })?.text ?? doc?.text ?? docs.get(uri);
      if (typeof html === 'string') {
        docs.set(uri, html);
        indexFiles.set(uri, html);
        await publish(uri, html);
      }
    } else if (method === 'workspace/didChangeWatchedFiles') {
      try {
        const next = await readFile(path, 'utf8');
        if (next !== source) {
          if (modern) {
            current = await compile(next);
            graph = current.wire;
          } else graph = await editorGraph(next);
        }
        source = next;
      } catch {
        await send({
          method: 'window/showMessage',
          params: { type: 2, message: 'Invalid TypeHTML contract. Using the last valid version.' },
        });
        continue;
      }
      await indexFiles.refresh(root, docs, graph);
      for (const [key, html] of docs) await publish(key, html);
    } else if (
      method === 'textDocument/rename' ||
      method === 'typehtml/previewRename' ||
      method === 'textDocument/completion' ||
      method === 'textDocument/references' ||
      method === 'textDocument/definition' ||
      method === 'textDocument/codeAction'
    ) {
      const controls = indexFiles.controls(uri);
      const pos = params?.position;
      const selected =
        pos &&
        controls.find(
          (c) =>
            c.range.start.line === pos.line &&
            pos.character >= c.range.start.character &&
            pos.character <= c.range.end.character,
        );
      if (!modern && selected && (method === 'textDocument/rename' || method === 'typehtml/previewRename') && params?.newName) {
        try {
          const change = await renameField(
            graph,
            source,
            pathToFileURL(path).href,
            indexFiles,
            selected,
            params.newName,
          );
          result = method === 'textDocument/rename' && change ? { changes: change.changes } : change;
        } catch {
          result = null;
        }
      }
      const names = new Set(
        (selected ? selected.plans : Object.values(graph.plans)).flatMap((plan) => [...nodes(plan.fields).keys()]),
      );
      if (method === 'textDocument/completion')
        result = [...names].map((label) => ({ label, kind: 5, detail: 'TypeHTML field' }));
      if (selected && (method === 'textDocument/definition' || method === 'textDocument/references')) {
        const paths = selected.plans
          .filter((p) => nodes(p.fields).has(selected.key))
          .map((p) => definitionPath(source, p, selected.key));
        if (method === 'textDocument/definition') {
          const index = sourceIndex(source);
          result = [...new Set(paths)].flatMap((key) => {
            const hit = index.get(key);
            return hit ? [{ uri: pathToFileURL(path).href, range: hit }] : [];
          });
        } else
          result = [...indexFiles.entries()].flatMap(([uri, doc]) =>
            doc.controls
              .filter(
                (c) =>
                  c.key === selected.key &&
                  c.plans.some(
                    (plan) => nodes(plan.fields).has(c.key) && paths.includes(definitionPath(source, plan, c.key)),
                  ),
              )
              .map((c) => ({ uri, range: c.range })),
          );
      }
      if (method === 'textDocument/codeAction') {
        const actions = [];
        for (const d of params?.context?.diagnostics ?? []) {
          if (typeof d.code !== 'string' || !d.code.startsWith('CONTROL:')) continue;
          const bad = d.code.slice(8);
          const hits = controls.filter((c) => c.raw === bad);
          const c = hits[0];
          if (hits.length !== 1 || !c || c.plans.length !== 1) continue;
          const candidates = [...nodes(c.plans[0]!.fields).keys()].filter(
            (n) => n.toLowerCase() === c.key.toLowerCase(),
          );
          if (candidates.length !== 1 || candidates[0] === c.key) continue;
          const ids = bad.match(/\{[^}]+\}/g) ?? [];
          const newText = candidates[0]!.replace(/\[\]/g, () => ids.shift() ?? '[]');
          actions.push({
            title: 'Use ' + newText,
            kind: 'quickfix',
            edit: { changes: { [uri]: [{ range: c.range, newText }] } },
          });
        }
        result = actions;
      }
    } else if (id !== undefined) {
      await send({ id, error: { code: -32601, message: 'Method not found' } });
      continue;
    }
    if (id !== undefined) await send({ id, result });
  }
}
