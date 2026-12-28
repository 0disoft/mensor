import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { collectRenderedHtml, collectSelectedHtml, writeRenderedCollection, type RenderedSnapshotSelection } from '../../src/doctor/capture.ts';

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });
const selection = (id = 'page'): RenderedSnapshotSelection => ({ id, url: `https://example.test/${id}`, bindings: [
  { formId: 'form', actionId: 'test.submit', required: true, submitterPolicy: 'enumerate-native', constraintMismatchSeverity: 'warning' },
] });
const options = { selections: [selection()], allowedOrigins: ['https://example.test'] };

describe('explicit rendered HTML capture', () => {
  test('records real selected HTTP status and writes only redacted HTML and provenance', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'typehtml-selected-capture-'));
    dirs.push(dir);
    const selected = { ...options, selections: [
      { ...selection('initial'), expectedStatus: 200 },
      { ...selection('invalid'), url: 'https://example.test/invalid?contact.name=private-name', expectedStatus: 422 },
    ], redactFields: ['contact.name'] };
    const render = ({ id }: RenderedSnapshotSelection) => new Response(
      '<input name="_bc_csrf" value="private-token"><input name="contact.name" value="private-name"><input name="count" value="2">',
      { status: id === 'initial' ? 200 : 422, headers: { 'Content-Type': 'text/html;charset=utf-8' } },
    );
    const result = await collectSelectedHtml({ ...selected, render });
    const out = join(dir, 'capture');
    await writeRenderedCollection(result, { directory: out, root: dir, inputs: [{ kind: 'form-projection', path: 'projection.json' }] });
    const html = await readFile(join(out, 'invalid.html'), 'utf8');
    const metadata = await readFile(join(out, 'capture-metadata.json'), 'utf8');
    if (process.platform !== 'win32') {
      expect((await stat(out)).mode & 0o077).toBe(0);
      for (const name of ['initial.html', 'invalid.html', 'capture-metadata.json', 'doctor.config.json']) {
        expect((await stat(join(out, name))).mode & 0o077).toBe(0);
      }
    }
    expect(html).toContain('name="count" value="2"');
    expect(html + metadata).not.toMatch(/private-(?:name|token)/);
    expect(JSON.parse(metadata).snapshots.map((snapshot: { httpStatus: number }) => snapshot.httpStatus)).toEqual([200, 422]);
    expect(result.snapshots[1]?.document.sourceKind).toBe('redacted-snapshot');
    await expect(collectRenderedHtml({ ...options, selections: [selection('invalid')], render })).rejects.toThrow('422');
    await expect(collectSelectedHtml({ ...selected, render: () => '<p>no status</p>' })).rejects.toThrow('require a Response');
  });

  test('accepts 1024 custom fields in addition to the automatic protocol fields', async () => {
    const selected = { ...options, selections: [{ ...selection(), expectedStatus: 200 }],
      render: () => '<input name="field1022" value="example"><input name="_bc_csrf" value="test-token">' };
    const fields = Array.from({ length: 1024 }, (_, index) => 'field' + index);
    for (const count of [1023, 1024]) {
      const redactFields = fields.slice(0, count);
      const result = await collectSelectedHtml({ ...selected, redactFields });
      expect(result.redactedFields).toEqual(['_bc_csrf', '_bc_request', ...redactFields]);
      expect(result.snapshots[0]?.capture.controls).toBe(2);
      expect(result.snapshots[0]?.html).not.toMatch(/value="(?:example|test-token)"/);
    }
    await expect(collectSelectedHtml({ ...selected, redactFields: [...fields, 'extra'] }))
      .rejects.toThrow('invalid capture redaction fields');
  });
  test('bounds concurrency, preserves selected-state order and does not mutate selections', async () => {
    let active = 0;
    let peak = 0;
    const selections = Object.freeze([selection('one'), selection('two'), selection('three')]);
    const result = await collectRenderedHtml({ ...options, selections, concurrency: 2, render: async (state, { signal }) => {
      peak = Math.max(peak, ++active);
      expect(signal.aborted).toBe(false);
      await Bun.sleep(state.id === 'one' ? 10 : 1);
      active--;
      return `<p>${state.id}</p>`;
    } });
    expect(peak).toBe(2);
    expect(result.snapshots.map((snapshot) => snapshot.id)).toEqual(['one', 'two', 'three']);
    expect(result.applicationCompleteness).toBe('not-evaluated');
    expect(result.snapshots[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.snapshots[0]?.document.executionAssumption).toContain('other-routes-and-states-not-evaluated');
  });

  test('cancels sibling capture and discards its late response when a worker fails', async () => {
    const failure = new Error('renderer failed');
    const started: string[] = [];
    let startSibling!: (signal: AbortSignal) => void;
    const siblingStarted = new Promise<AbortSignal>((resolve) => { startSibling = resolve; });
    let respond!: (response: Response) => void;
    const lateResponse = new Promise<Response>((resolve) => { respond = resolve; });
    let cancelBody!: () => void;
    const bodyCancelled = new Promise<void>((resolve) => { cancelBody = resolve; });
    let pulls = 0;
    let cancellations = 0;
    const capturing = collectRenderedHtml({
      ...options, selections: [selection('broken'), selection('late'), selection('queued')], concurrency: 2,
      async render({ id }, { signal }) {
        started.push(id);
        if (id === 'broken') { await siblingStarted; throw failure; }
        if (id === 'late') { startSibling(signal); return lateResponse; }
        return '<p>queued render</p>';
      },
    });

    try {
      await expect(capturing).rejects.toBe(failure);
      const signal = await siblingStarted;
      expect(signal.aborted).toBe(true);
      expect(signal.reason).toBe(failure);
    } finally {
      respond(new Response(new ReadableStream<Uint8Array>({
        pull(controller) { pulls++; controller.close(); },
        cancel() { cancellations++; cancelBody(); },
      }, { highWaterMark: 0 }), { headers: { 'content-type': 'text/html' } }));
    }
    await bodyCancelled;
    expect(started.sort()).toEqual(['broken', 'late']);
    expect(pulls).toBe(0);
    expect(cancellations).toBe(1);
  });

  test('fetches GET HTML only and refuses redirects, failures and other media types', async () => {
    let requestOptions: RequestInit | undefined;
    const result = await collectRenderedHtml({ ...options, fetch: (async (_url, init) => {
      requestOptions = init;
      return new Response('<form></form>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }) as typeof fetch });
    expect(result.snapshots[0]?.html).toBe('<form></form>');
    expect(requestOptions?.redirect).toBe('manual');
    expect(requestOptions?.method).toBeUndefined();
    for (const response of [new Response('', { status: 302, headers: { Location: 'https://other.test' } }), new Response('', { status: 500 }), new Response('{}', { headers: { 'Content-Type': 'application/json' } })]) {
      await expect(collectRenderedHtml({ ...options, render: () => response })).rejects.toThrow();
    }
  });

  test('checks byte limits at the exact UTF-8 threshold and total budget', async () => {
    await expect(collectRenderedHtml({ ...options, maxBytes: 4, render: () => '😀' })).resolves.toBeDefined();
    await expect(collectRenderedHtml({ ...options, maxBytes: 3, render: () => '😀' })).rejects.toThrow('maxBytes');
    await expect(collectRenderedHtml({ ...options, maxBytes: 4, render: () => new Response('12345', { headers: { 'Content-Type': 'text/html' } }) })).rejects.toThrow('maxBytes');
    await expect(collectRenderedHtml({ ...options, selections: [selection('a'), selection('b')], maxTotalBytes: 7, render: () => '1234' })).rejects.toThrow('maxTotalBytes');
  });

  test('preserves UTF-8 bytes and digests for both renderer strings and response bodies', async () => {
    const html = '\uFEFF<p>한글 😀</p>';
    const bytes = new TextEncoder().encode(html);
    const expected = { html, sha256: createHash('sha256').update(bytes).digest('hex') };
    const sources = [() => html, () => new Response(bytes, { headers: { 'content-type': 'text/html' } })];
    for (const render of sources) {
      const captured = await collectRenderedHtml({ ...options, maxBytes: bytes.byteLength, render });
      expect(captured.snapshots).toMatchObject([expected]);
      await expect(collectRenderedHtml({ ...options, maxBytes: bytes.byteLength - 1, render })).rejects.toThrow('maxBytes');
    }
  });

  test('rejects invalid UTF-8, malformed declared length and ill-formed rendered Unicode', async () => {
    for (const rendered of [new Response(new Uint8Array([0xff]), { headers: { 'Content-Type': 'text/html' } }), new Response('a', { headers: { 'Content-Type': 'text/html', 'Content-Length': 'x' } }), new Response('a', { headers: { 'Content-Type': 'text/html; charset=shift_jis' } }), '\ud800']) {
      await expect(collectRenderedHtml({ ...options, render: () => rendered })).rejects.toThrow();
    }
  });

  test('propagates exact cancellation and times out uncooperative render callbacks', async () => {
    const controller = new AbortController();
    const reason = { cancelled: true };
    controller.abort(reason);
    await expect(collectRenderedHtml({ ...options, signal: controller.signal, render: () => 'unused' })).rejects.toBe(reason);
    await expect(collectRenderedHtml({ ...options, timeoutMs: 10, render: () => new Promise(() => {}) })).rejects.toHaveProperty('name', 'TimeoutError');
  });

  test.each([4, 5, 6])('checks the exclusive deadline after a ready renderer at %ims', async (elapsed) => {
    let measured = 0;
    const now = spyOn(performance, 'now').mockImplementation(() => measured);
    try {
      const capture = collectRenderedHtml({ ...options, timeoutMs: 5, render: () => { measured = elapsed; return '<form></form>'; } });
      if (elapsed < 5) await expect(capture).resolves.toBeDefined();
      else await expect(capture).rejects.toHaveProperty('name', 'TimeoutError');
    } finally { now.mockRestore(); }
  });

  test('captures callback references before asynchronous selected states can change host options', async () => {
    const calls: string[] = [];
    const mutable = {
      ...options, selections: [selection('one'), selection('two')], concurrency: 1,
      render: (state: RenderedSnapshotSelection) => {
        calls.push(state.id);
        mutable.render = () => '<p>replacement</p>';
        return `<p>${state.id}</p>`;
      },
    };
    const collection = await collectRenderedHtml(mutable);
    expect(calls).toEqual(['one', 'two']);
    expect(collection.snapshots.map((snapshot) => snapshot.html)).toEqual(['<p>one</p>', '<p>two</p>']);
  });

  test('cancels streamed resources after byte overflow or header rejection', async () => {
    let cancelled = 0;
    const response = new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(5)); }, cancel() { cancelled++; } }), { headers: { 'Content-Type': 'text/html' } });
    await expect(collectRenderedHtml({ ...options, maxBytes: 4, render: () => response })).rejects.toThrow('maxBytes');
    expect(cancelled).toBe(1);
    expect(response.body?.locked).toBe(false);
    const invalid = new Response(new ReadableStream({ cancel() { cancelled++; } }), { headers: { 'Content-Type': 'text/plain' } });
    await expect(collectRenderedHtml({ ...options, render: () => invalid })).rejects.toThrow('text/html');
    expect(cancelled).toBe(2);
  });

  test('refuses undeclared origins, ambiguous filenames, credentials and empty bindings', async () => {
    for (const selections of [[{ ...selection(), url: 'https://evil.test/' }], [selection('Page'), selection('page')], [selection('../bad')], [{ ...selection(), url: 'https://user:pass@example.test' }], [{ ...selection(), bindings: [] }]]) {
      await expect(collectRenderedHtml({ ...options, selections, render: () => '' })).rejects.toThrow();
    }
    for (const concurrency of [0, -1, 1.5, Infinity]) await expect(collectRenderedHtml({ ...options, concurrency, render: () => '' })).rejects.toThrow();
  });

  test('writes a new artifact directory and runnable Doctor document declarations without overwriting', async () => {
    const root = await mkdtemp(join(tmpdir(), 'typehtml-capture-')); dirs.push(root);
    const directory = join(root, 'snapshots');
    const collection = await collectRenderedHtml({ ...options, render: () => '<form id="form"></form>' });
    const written = await writeRenderedCollection(collection, { directory, root, inputs: [{ kind: 'form-projection', path: 'generated/form-check.json' }] });
    expect(await readFile(join(directory, 'page.html'), 'utf8')).toBe('<form id="form"></form>');
    const config = JSON.parse(await readFile(written.configPath, 'utf8'));
    expect(config.documents[0].documentUrl).toBe('https://example.test/page');
    expect(config.audit.releaseRequiresCompleteDeclaredBoundary).toBe(true);
    await writeFile(join(directory, 'keep.txt'), 'application data');
    await expect(writeRenderedCollection(collection, { directory, root, inputs: [{ kind: 'form-projection', path: 'projection.json' }] })).rejects.toThrow('already exists');
    expect(await readFile(join(directory, 'keep.txt'), 'utf8')).toBe('application data');
    expect((await readdir(root)).filter((entry) => entry.startsWith('.typehtml-capture-'))).toEqual([]);
    await expect(writeRenderedCollection(collection, { directory: join(root, '..', 'escape'), root, inputs: [{ kind: 'form-projection', path: 'projection.json' }] })).rejects.toThrow('inside');
  });
});
