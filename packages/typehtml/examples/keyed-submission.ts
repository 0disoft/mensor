import { createFormHandler, createIdempotencyKey, defineForm, executeIdempotent, idempotencyDigest, InMemoryIdempotencyStore } from '../src/index.ts';
import { sendStructuredSubmission, STRUCTURED_SUBMISSION_MEDIA_TYPE, SubmissionHttpError, SubmissionTransportError } from '../src/browser.ts';

/** In-process demonstration with synthetic input, an injected disconnect, and a process-local store. */
export async function runKeyedSubmissionExample() {
  const origin = 'https://example.test';
  const path = '/orders';
  const csrf = 'fixture-session-token';
  const store = new InMemoryIdempotencyStore();
  const form = defineForm({ format: 'typehtml-form/1', id: 'order.create', path, protocol: { requestKey: 'required' },
    input: { type: 'object', additionalProperties: false, required: ['quantity'], properties: { quantity: { type: 'integer', minimum: 1, maximum: 20 } } },
    output: { type: 'object', additionalProperties: false, required: ['receipt'], properties: { receipt: { type: 'string', minLength: 1 } } },
  });
  let writes = 0;
  let requests = 0;
  const authorized = () => true; // The fixture has one pre-authorized principal. Replace this decision in an app.
  const app = createFormHandler(form, {
    allowedOrigins: [origin], authenticate: () => ({ id: 'fixture-account' }), csrfToken: () => csrf, authorize: authorized,
    structuredSubmission: {},
    async execute({ input, principal, request, requestKey }) {
      if (requestKey === undefined) throw new Error('expected a request key');
      return (await executeIdempotent({ store, scope: principal.id + ':' + path, key: requestKey,
        inputDigest: idempotencyDigest(input), authorize: authorized, signal: request.signal,
        execute: () => ({ receipt: 'order-' + (++writes) }),
      })).value;
    },
    project: (output) => output,
    success: (output) => ({ location: '/receipts/' + encodeURIComponent(output.receipt) }),
  });

  // Retain the original encoded fields and key in memory. The user chooses when to resend them.
  const key = createIdempotencyKey();
  const encode = (quantity: string) => new URLSearchParams({ quantity, _bc_request: key, _bc_csrf: csrf }).toString();
  const original = encode('2');
  async function submit(body: string, loseResponse = false) {
    return sendStructuredSubmission(new Request(origin + path, { method: 'POST', body, redirect: 'error', credentials: 'same-origin',
      headers: { Origin: origin, 'Content-Type': 'application/x-www-form-urlencoded', Accept: STRUCTURED_SUBMISSION_MEDIA_TYPE },
    }), { failureDetails: true, async fetch(request) {
      requests++;
      const response = await app(request);
      if (loseResponse) {
        if (response.status !== 200) throw new Error('fixture expected a completed write');
        await response.body?.cancel();
        throw new TypeError('fixture disconnected after the server committed the result');
      }
      return response;
    } });
  }

  let connectionLost = false;
  try { await submit(original, true); }
  catch (error) {
    if (!(error instanceof SubmissionTransportError)) throw error;
    connectionLost = true;
  }
  const requestsBeforeRecovery = requests;
  // This explicit call represents the user's choice to recover the original result.
  const recovered = await submit(original);
  let changedInputStatus: number | undefined;
  try { await submit(encode('3')); }
  catch (error) {
    if (!(error instanceof SubmissionHttpError)) throw error;
    changedInputStatus = error.status;
  }
  return { connectionLost, requestsBeforeRecovery, recovered, changedInputStatus, writes, requests };
}

if (import.meta.main) console.log(JSON.stringify(await runKeyedSubmissionExample(), null, 2));
