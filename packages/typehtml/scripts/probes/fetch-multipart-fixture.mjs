// The private store holds only bounded synthetic bytes for this runtime probe.
export function createMultipartProbe(api, contract, origin, token) {
  return async function probe(mode) {
    const abort = new AbortController();
    const storeFailure = new Error('fixture store failure');
    const state = { opened: 0, disposed: 0, cancelled: false, bytes: null, canReadAfterResponse: null, originalStorageCause: null };
    let saved;
    const uploadStore = {
      async open(metadata, signal) {
        signal.throwIfAborted();
        state.opened++;
        const chunks = [];
        return {
          async write(chunk, signal) {
            if (mode === 'cancel') abort.abort();
            signal.throwIfAborted();
            if (mode === 'storage') throw storeFailure;
            chunks.push(chunk);
          },
          async finish() {
            const file = new Blob(chunks);
            return { ...metadata, kind: 'typehtml-upload/1', size: file.size, stream: () => file.stream() };
          },
          async dispose() { state.disposed++; chunks.length = 0; },
        };
      },
    };
    const action = api.bindContractAction(contract, 'submit', { inferUploads: true, validateDecoded: value => ({ value }) });
    const draft = api.bindContractAction(contract, 'draft', { inferUploads: true, validateDecoded: value => ({ value }) });
    const route = api.createContractFormRouter(contract, {
      allowedOrigins: [origin],
      authenticate: () => mode === 'unauthenticated' ? null : { session: 'fixture' },
      csrfToken: () => token,
      uploadStore,
      onError(error) { state.originalStorageCause = error instanceof api.UploadStorageError && error.cause === storeFailure; },
    }, prepare => ({ draft: prepare(draft, {
      authorize: () => true, execute: () => ({ receipt: 'draft' }), project: value => value,
      success: () => ({ location: '/done/draft' }),
    }), submit: prepare(action, {
      authorize: () => mode !== 'forbidden',
      async execute({ input }) {
        [saved] = input.quotes;
        state.bytes = await new Response(saved.stream()).text();
        return { receipt: 'ok' };
      },
      project: value => value, success: () => ({ location: '/done/attachment' }),
    }) }));

    const boundary = 'typehtml-multipart-probe';
    const part = (name, value, filename) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"` +
      (filename === undefined ? '' : `; filename="${filename}"\r\nContent-Type: text/plain`) + `\r\n\r\n${value}\r\n`;
    const firstFile = part('quotes', '', 'quote.txt').slice(0, -2);
    const chunks = mode === 'draft' || mode === 'missing' ? [
      part('_bc_csrf', token) + part('_bc_action', mode === 'draft' ? 'draft' : 'submit') + `--${boundary}--\r\n`,
    ] : [
      part('_bc_action', mode === 'selector' ? 'unknown' : 'submit') +
        part('_bc_csrf', mode === 'csrf' ? 'wrong' : token).slice(0, -1),
      '\n' + firstFile + '1',
      (mode === 'size' ? '23456789' : '2345678') + '\r\n' +
        (mode === 'count' ? part('quotes', '1', 'second.txt') : ''),
      `--${boundary}--\r\n`,
    ];
    const encoder = new TextEncoder();
    let offset = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (offset < chunks.length) {
          controller.enqueue(encoder.encode(chunks[offset++]));
        } else if (mode !== 'timeout' && mode !== 'cancel') {
          controller.close();
        }
      },
      cancel() { state.cancelled = true; },
    }, { highWaterMark: 0 });
    const request = new Request(origin + '/purchase/attachments', {
      method: 'POST', duplex: 'half', body: stream, signal: abort.signal,
      headers: { Origin: origin, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    });
    const response = await route(request);
    if (saved !== undefined) {
      try { await saved.stream().cancel(); state.canReadAfterResponse = true; }
      catch { state.canReadAfterResponse = false; }
    }
    return Response.json({
      ...state, released: !request.body.locked, response: await response.text(),
      location: response.headers.get('location'),
      digests: [contract.behaviorSha256, contract.actions.submit.contractSha256, contract.actions.submit.wire.behaviorSha256],
    }, { status: response.status, headers: { 'Content-Type': 'application/json' } });
  };
}
