import { expect, test } from 'bun:test';
import { runKeyedSubmissionExample } from '../../examples/keyed-submission.ts';
import { sendStructuredSubmission, STRUCTURED_SUBMISSION_MEDIA_TYPE, SubmissionHttpError, SubmissionTransportError } from '../../src/browser.ts';

test('opts into HTTP status and bounded Retry-After metadata without changing the default error', async () => {
  const url = 'https://example.test/form';
  const date = 'Tue, 08 Dec 2026 10:00:00 GMT';
  for (const [status, header, expected] of [[409, null, undefined], [429, '15', { kind: 'delay', seconds: 15 }],
    [503, date, { kind: 'date', timeMs: Date.parse(date) }], [503, '99999999999999999999', undefined]] as const) {
    const fetch = async () => new Response('private fixture text', { status, headers: header === null ? {} : { 'Retry-After': header } });
    await expect(sendStructuredSubmission(new Request(url), { fetch })).rejects.toMatchObject({ name: 'TypeError', message: `unexpected structured submission response (HTTP ${status})` });
    try { await sendStructuredSubmission(new Request(url), { fetch, failureDetails: true }); throw new Error('expected failure'); }
    catch (error) {
      expect(error).toBeInstanceOf(SubmissionHttpError);
      expect(error).toMatchObject({ status, retryAfter: expected });
      expect(String(error)).not.toContain('private fixture text');
    }
  }
});

test('separates lost fetches and response streams from invalid content and cancellation', async () => {
  const url = 'https://example.test/form';
  const cause = new TypeError('connection lost');
  const lost = async () => { throw cause; };
  await expect(sendStructuredSubmission(new Request(url), { fetch: lost })).rejects.toBe(cause);
  await expect(sendStructuredSubmission(new Request(url), { fetch: lost, failureDetails: true })).rejects.toMatchObject({ name: 'SubmissionTransportError', cause });
  const headers = { 'Content-Type': STRUCTURED_SUBMISSION_MEDIA_TYPE };
  const broken = async () => new Response(new ReadableStream({ start: (controller) => controller.error(cause) }), { headers });
  await expect(sendStructuredSubmission(new Request(url), { fetch: broken, failureDetails: true })).rejects.toBeInstanceOf(SubmissionTransportError);
  await expect(sendStructuredSubmission(new Request(url), { fetch: async () => new Response('{', { headers }), failureDetails: true })).rejects.toBeInstanceOf(SyntaxError);
  const controller = new AbortController();
  controller.abort(new DOMException('stop', 'AbortError'));
  await expect(sendStructuredSubmission(new Request(url, { signal: controller.signal }), { fetch: lost, failureDetails: true })).rejects.toBe(controller.signal.reason);
});

test('explicitly recovers the same keyed result after a lost response and rejects changed input', async () => {
  expect(await runKeyedSubmissionExample()).toEqual({ connectionLost: true, requestsBeforeRecovery: 1,
    recovered: { status: 'success', location: '/receipts/order-1' }, changedInputStatus: 409, writes: 1, requests: 3 });
});
