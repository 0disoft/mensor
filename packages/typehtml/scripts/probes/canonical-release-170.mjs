import assert from 'node:assert/strict';
import { bindContractAction, createContractFormRouter, defineFormContract, InMemoryIdempotencyStore } from '@0disoft/typehtml/v1';
import { runFormOutputConsumerFixture } from '@0disoft/typehtml/testing';

const origin = 'https://purchase.invalid';
const form = maximum => defineFormContract({
  format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'buy', protocol: { requestKey: 'required' },
  fields: { date: { type: 'string', required: true } },
  actions: { buy: { label: 'Buy', path: '/purchase', output: {
    type: 'object', properties: { amount: { type: 'integer', maximum } }, required: ['amount'], additionalProperties: false,
  } } },
});

const baseline = form(400);
const candidate = form(401);
let referred = 0;
const evidence = await runFormOutputConsumerFixture({
  baseline, candidate, actionId: 'buy',
  samples: [{ id: 'baseline', output: { amount: 400 } }, { id: 'widened', output: { amount: 401 } }],
  consumer: {
    schema: { '~standard': { version: 1, vendor: 'fixture', validate: value =>
      value.amount <= 400 ? { value: value.amount } : { issues: [{ message: 'old limit' }] } } },
    consume: amount => { referred = amount; },
  },
});
assert.equal(referred, 400);
assert.equal(evidence.declaration, 'unknown');
assert.equal(evidence.evidence, 'failed');
assert.equal(evidence.samples[1].status, 'consumer-rejected');

const bound = bindContractAction(candidate, 'buy', {
  validateDecoded: input => ({ value: new Date(input.date) }),
});
const store = new InMemoryIdempotencyStore();
let effects = 0;
const post = createContractFormRouter(candidate, {
  allowedOrigins: [origin], authenticate: () => ({ id: 'buyer' }), csrfToken: () => 'csrf',
}, action => ({
  buy: action(bound, {
    authorize: () => true,
    execute: ({ input, signal }) => {
      assert.ok(input instanceof Date);
      assert.ok(signal instanceof AbortSignal);
      effects++;
      return { amount: 401 };
    },
    idempotency: { store, principalScope: principal => principal.id, identifyInput: date => date.toISOString() },
    project: result => result,
    success: ({ amount }) => ({ location: '/receipt/' + amount }),
  }),
}));
const request = date => new Request(origin + '/purchase', {
  method: 'POST', headers: { Origin: origin },
  body: new URLSearchParams({ date, _bc_request: 'purchase-key-001', _bc_csrf: 'csrf' }),
});
assert.equal((await post(request('2026-12-08'))).status, 303);
assert.equal((await post(request('2026-12-08T00:00:00.000Z'))).headers.get('location'), '/receipt/401');
assert.equal((await post(request('2026-12-09'))).status, 409);
assert.equal(effects, 1);
console.log(JSON.stringify({ passed: true }));
