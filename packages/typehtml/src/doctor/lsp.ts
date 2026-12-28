import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { fileUri, LiveDocuments } from './lsp-documents.ts';
import { editorTools } from './editor-tools.ts';
import { previewDoctorDocument, createDoctorAnalysis } from './analyze.ts';
import { DOCTOR_RECONCILE_MS } from './incremental.ts';
import type { Diagnostic, DoctorDocumentConfig, LoadedDoctorConfig, DoctorReport } from './types.ts';
import { VERSION } from '../version.ts';
import { readLspFrames } from './lsp-frames.ts';

interface RpcMessage { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> }
/** Minimal stdio contract keeps Node type packages optional for other Doctor consumers. */
export interface DoctorLspOutput {
  write(chunk: Uint8Array, callback: (error?: Error | null) => void): unknown;
}

function diagnostic(finding: Diagnostic) {
  const at = finding.evidenceRef;
  const line = Math.max(0, (at?.line ?? 1) - 1);
  const character = Math.max(0, (at?.column ?? 1) - 1);
  return { range: { start: { line, character }, end: { line, character: character + 1 } },
    severity: finding.severity === 'error' ? 1 : finding.severity === 'warning' ? 2 : 3,
    code: finding.ruleId, source: 'TypeHTML', message: `[${finding.analysisStatus}] ${finding.note}${finding.remediation === undefined ? '' : `\nFix: ${finding.remediation}`}`,
    data: { analysisStatus: finding.analysisStatus, certainty: finding.certainty, applicationCompleteness: 'not-evaluated',
      ...(finding.schemaPath === undefined ? {} : { schemaPath: finding.schemaPath }),
      ...(finding.reason === undefined ? {} : { reason: finding.reason }),
      ...(finding.remediation === undefined ? {} : { remediation: finding.remediation }),
    } };
}

/** Saved and opt-in editor diagnostics over stdio. Does not analyze unsaved JSX, execute app code, or discover routes. */
export async function runDoctorLanguageServer(configPath: string, input: AsyncIterable<Uint8Array | string>, output: DoctorLspOutput): Promise<void> {
  let shutdown = false;
  let exited = false;
  let lastUris = new Set<string>();
  let previousReport: DoctorReport | undefined;
  let pending = Promise.resolve();
  const analyze = createDoctorAnalysis(configPath);
  const send = async (message: unknown) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...message as object }));
    const packet = Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`), body]);
    await new Promise<void>((resolve, reject) => output.write(packet, (error) => error ? reject(error) : resolve()));
  };
  let live = false;
  let loaded: LoadedDoctorConfig | undefined;
  const documents = new LiveDocuments();
  const preview = (document: DoctorDocumentConfig, text: string) => {
    if (!loaded || text === '\0') return;
    try { return previewDoctorDocument(loaded, document, text); }
    catch { return; }
  };
  const publishBuffer = async (uri: string) => {
    const current = documents.current(uri);
    if (!current) return;
    const { buffer, document } = current;
    const result = preview(document, buffer.text);
    const diagnostics: unknown[] = (result?.findings ?? []).map(finding => {
      const entry = diagnostic(finding);
      return { ...entry, source: 'TypeHTML (preview)', data: { ...entry.data, preview: true } };
    });
    if (!result || result.incomplete) diagnostics.push({ severity: 2, source: 'TypeHTML (preview)',
      message: 'Editor analysis incomplete. Save and run Doctor for verification.',
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } });
    await send({ method: 'textDocument/publishDiagnostics', params: { uri: buffer.uri, version: buffer.version, diagnostics } });
  };
  const publish = async (reconcile: boolean) => {
    if (shutdown || exited) return;
    if (reconcile) analyze.reset();
    const analysis = await analyze();
    const { report } = analysis;
    const sameInputs = !live || !reconcile || isDeepStrictEqual(loaded, analysis.loaded);
    loaded = analysis.loaded;
    documents.configure(loaded, live);
    if (reconcile && sameInputs && isDeepStrictEqual(report, previousReport)) return;
    previousReport = report;
    const root = loaded?.baseDir ?? process.cwd();
    const byUri = new Map<string, unknown[]>();
    for (const document of loaded?.config.documents ?? []) byUri.set(pathToFileURL(resolve(root, document.path)).href, []);
    for (const finding of report.findings) {
      const at = finding.evidenceRef;
      const uri = pathToFileURL(at === null ? resolve(configPath) : resolve(root, at.path)).href;
      const list = byUri.get(uri) ?? [];
      list.push(diagnostic(finding));
      byUri.set(uri, list);
    }
    if (report.error || report.analysisTruncated || report.findingsTruncated) {
      const uri = pathToFileURL(resolve(configPath)).href;
      const list = byUri.get(uri) ?? [];
      list.push({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
        severity: report.error ? 1 : 2, source: 'TypeHTML', message: report.error ?? 'Analysis is incomplete because a resource limit was reached.' });
      byUri.set(uri, list);
    }
    for (const uri of lastUris) if (!byUri.has(uri)) byUri.set(uri, []);
    for (const [uri, diagnostics] of byUri) {
      const key = live && fileUri(uri);
      const buffer = key && documents.current(key)?.buffer;
      if (key && buffer && !buffer.saved) await publishBuffer(key);
      else await send({ method: 'textDocument/publishDiagnostics', params: { uri, diagnostics } });
    }
    lastUris = new Set(byUri.keys());
  };
  const enqueuePublish = (reconcile = false) => {
    pending = pending.then(() => publish(reconcile));
    return pending;
  };
  const handle = async (message: RpcMessage) => {
    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      await send({ id: message.id ?? null, error: { code: -32600, message: 'Invalid Request' } }); return;
    }
    if (message.method === 'exit') { exited = true; return; }
    if (message.method === 'shutdown') {
      shutdown = true;
      await pending;
      await send({ id: message.id ?? null, result: null });
      return;
    }
    if (shutdown) { if (message.id !== undefined) await send({ id: message.id, error: { code: -32600, message: 'Server is shut down' } }); return; }
    if (message.method === 'initialize') {
      const options = message.params?.initializationOptions;
      live = !!options && typeof options === 'object' && 'liveHtml' in options && options.liveHtml === true;
      await send({ id: message.id ?? null, result: { capabilities: { ...(live ? { definitionProvider: true, codeActionProvider: true } : {}), positionEncoding: 'utf-16', textDocumentSync: { openClose: true, change: live ? 1 : 0, save: { includeText: false } } }, serverInfo: { name: live ? 'TypeHTML editor Doctor' : 'TypeHTML persisted-snapshot Doctor', version: VERSION } } });
      return;
    }
    if (live && message.method.startsWith('textDocument/')) {
      const doc = message.params?.textDocument as { uri?: string; text?: string; version?: number } | undefined;
      const uri = fileUri(doc?.uri);
      const method = message.method.slice('textDocument/'.length);
      if (method === 'definition' || method === 'codeAction') {
        await pending;
        const current = uri ? documents.current(uri) : undefined;
        const result = current && preview(current.document, current.buffer.text);
        const point = method === 'definition' ? message.params?.position : (message.params?.range as { start?: unknown })?.start;
        const answer = current && loaded && result
          ? await editorTools(loaded, current.document, result, current.buffer.uri, current.buffer.version, current.buffer.text,
              point as { line: number; character: number }, method === 'definition') : undefined;
        await send({ id: message.id ?? null, result: answer ?? (method === 'definition' ? null : []) });
        return;
      }
      if (uri && doc?.uri && ['didOpen', 'didChange', 'didSave', 'didClose'].includes(method)) {
        if (!loaded) await enqueuePublish();
        if (!documents.tracks(uri)) return;
        if (method === 'didClose' || method === 'didSave') {
          await pending;
          if (method === 'didSave') documents.save(uri);
          else documents.close(uri);
          await enqueuePublish();
          return;
        }
        const changes = message.params?.contentChanges;
        const text = method === 'didOpen' ? doc.text :
          Array.isArray(changes) && changes.length === 1 && !changes[0]?.range ? changes[0]?.text : undefined;
        const buffer = documents.update(uri, doc.uri, doc.version, text, method === 'didOpen');
        if (!buffer) return;
        pending = pending.then(async () => {
          if (documents.current(uri)?.buffer === buffer) await publishBuffer(uri);
        });
        return;
      }
    }
    if (['initialized', 'textDocument/didOpen', 'textDocument/didSave', 'workspace/didChangeConfiguration', 'workspace/didChangeWatchedFiles'].includes(message.method)) {
      await enqueuePublish();
      return;
    }
    if (message.id !== undefined) await send({ id: message.id, error: { code: -32601, message: 'Method not found' } });
  };
  let reconciling = false;
  const timer = setInterval(() => {
    if (previousReport === undefined || shutdown || exited || reconciling) return;
    reconciling = true;
    void enqueuePublish(true).catch(() => clearInterval(timer)).finally(() => { reconciling = false; });
  }, DOCTOR_RECONCILE_MS);
  timer.unref();
  try {
    for await (const body of readLspFrames(input)) {
      let message: unknown;
      try { message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); }
      catch { await send({ id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      if (message === null || typeof message !== 'object' || Array.isArray(message)) { await send({ id: null, error: { code: -32600, message: 'Invalid Request' } }); continue; }
      await handle(message as RpcMessage);
      if (exited) return;
    }
  } finally {
    exited = true;
    clearInterval(timer);
    await pending;
  }
}
