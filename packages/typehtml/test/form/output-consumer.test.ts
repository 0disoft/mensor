import { expect, test } from 'bun:test';
import { z } from 'zod';
import { mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineFormContract } from '../../src/form/contract.ts';
import { runFormOutputConsumerFixture, writeFormOutputConsumerEvidence } from '../../src/testing/index.ts';
import { inspectOutputConsumer } from '../../src/verify-output-consumer.ts';

function form(maximum: number, opaque = false, formId = 'purchase') {
  return defineFormContract({
    format: 'typehtml-form/2', formId, primaryActionId: 'submit', fields: { name: { type: 'string' } },
    actions: { submit: { path: '/purchase', label: 'Submit', output: opaque ? 'opaque' : {
      type: 'object', additionalProperties: false, required: ['amount'],
      properties: { amount: { type: 'integer', minimum: 1, maximum } },
    } } },
  });
}

test('reports declaration changes next to validation, execution and candidate failures', async () => {
  const baseline = form(400);
  const candidate = form(401);
  const seen: string[] = [];
  const report = await runFormOutputConsumerFixture({
    baseline, candidate, actionId: 'submit',
    samples: [
      { id: 'upper-bound', output: { amount: 401 } },
      { id: 'legacy-renderer', output: { amount: 400 } },
      { id: 'regular', output: { amount: 300 } },
      { id: 'outside-candidate', output: { amount: 402 } },
      { id: 'extra-field', output: { amount: 300, private: 'internal-value' } },
    ],
    consumer: {
      schema: z.object({ amount: z.number().int().max(400).transform(value => String(value)) }),
      async consume({ amount }) {
        seen.push(amount);
        if (amount === '400') throw new Error('private consumer details');
      },
    },
  });
  expect(report).toEqual({
    formId: 'purchase', actionId: 'submit', baselineContractSha256: baseline.actions.submit.contractSha256,
    candidateContractSha256: candidate.actions.submit.contractSha256, declaration: 'unknown', evidence: 'failed',
    outputChanges: [{ path: '/output/properties/amount/maximum', before: 400, after: 401, constraint: 'widened' }],
    samples: [
      { id: 'upper-bound', status: 'consumer-rejected' }, { id: 'legacy-renderer', status: 'consumer-execution-error' },
      { id: 'regular', status: 'passed' }, { id: 'outside-candidate', status: 'candidate-invalid' },
      { id: 'extra-field', status: 'candidate-invalid' },
    ],
  });
  expect(seen).toEqual(['400', '300']);
});

test('passing examples preserve an unknown declaration and absent or opaque evidence remains unknown', async () => {
  let calls = 0;
  const fixture = {
    baseline: form(400), candidate: form(401), actionId: 'submit',
    samples: [{ id: 'typical', output: { amount: 200 } }],
    consumer: { schema: z.object({ amount: z.number() }), consume() { calls++; } },
  };
  expect(await runFormOutputConsumerFixture(fixture)).toMatchObject({ declaration: 'unknown', evidence: 'passed' });
  expect(await runFormOutputConsumerFixture({ ...fixture, samples: [] })).toMatchObject({ declaration: 'unknown', evidence: 'unknown' });
  expect(await runFormOutputConsumerFixture({ ...fixture, candidate: form(401, true) })).toMatchObject({
    declaration: 'unknown', evidence: 'unknown', samples: [{ id: 'typical', status: 'candidate-opaque' }],
  });
  expect(calls).toBe(1);
});

test('labels a failing validator separately and rejects ambiguous fixture identities before running the consumer', async () => {
  const fixture = {
    baseline: form(400), candidate: form(400), actionId: 'submit',
    samples: [{ id: 'case', output: { amount: 300 } }],
    consumer: {
      schema: z.object({ amount: z.number().refine(() => { throw new Error('validator fault'); }) }),
      consume() { throw new Error('must not run'); },
    },
  };
  expect(await runFormOutputConsumerFixture(fixture)).toMatchObject({
    declaration: 'unchanged', evidence: 'failed', samples: [{ id: 'case', status: 'consumer-validator-error' }],
  });
  await expect(runFormOutputConsumerFixture({ ...fixture, samples: [...fixture.samples, ...fixture.samples] })).rejects.toThrow('duplicate');
  await expect(runFormOutputConsumerFixture({ ...fixture, candidate: form(400, false, 'unrelated') })).rejects.toThrow('same form ID');
  await expect(runFormOutputConsumerFixture({ ...fixture, actionId: 'other' })).rejects.toThrow('unknown form contract action');
});

test('verifies redacted consumer evidence against both actions, tracked sources and required samples', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-output-consumer-'));
  try {
    const source = join(root, 'renderer.mjs');
    const evidenceFile = join(root, 'evidence.json');
    await writeFile(source, "throw new Error('never execute in verify');");
    const options = { root, path: 'evidence.json', comparisonId: 'legacy-receipt', sources: ['renderer.mjs'] };
    const baseline = form(400);
    const candidate = form(401);
    const fixture = {
      baseline, candidate, actionId: 'submit', samples: [{ id: 'edge', output: { amount: 401 } }],
      consumer: { schema: z.object({ amount: z.number().max(400) }), consume() {} },
    };
    const actions = { baseline: baseline.actions.submit, candidate: candidate.actions.submit };
    const required = { comparison: options.comparisonId, path: options.path, sources: options.sources, samples: ['edge'] };
    const check = (selection = required, comparison = actions) => inspectOutputConsumer(root, selection, comparison, () => {});
    expect(await check()).toMatchObject({ exitCode: 3, result: { reason: 'evidence-missing' } });
    await writeFormOutputConsumerEvidence(fixture, options);
    expect(await check()).toMatchObject({ exitCode: 1, result: { samples: [{ id: 'edge', status: 'consumer-rejected' }] } });
    const accepted = { ...fixture, consumer: { schema: z.object({ amount: z.number() }), consume() {} } };
    const evidence = await writeFormOutputConsumerEvidence(accepted, options);
    expect(JSON.parse(await readFile(evidenceFile, 'utf8'))).toEqual(evidence);
    expect(await readFile(evidenceFile, 'utf8')).not.toContain('amount');
    expect(await check()).toMatchObject({ exitCode: 0, result: { status: 'verified' } });
    expect(await check({ ...required, comparison: 'other' })).toMatchObject({ exitCode: 3, result: { reason: 'comparison-id-mismatch' } });
    expect(await check(required, { ...actions, baseline: form(399).actions.submit })).toMatchObject({ exitCode: 3, result: { reason: 'action-contract-mismatch' } });
    expect(await check(required, { ...actions, candidate: form(402).actions.submit })).toMatchObject({ exitCode: 3, result: { reason: 'action-contract-mismatch' } });
    expect(await check({ ...required, sources: ['other.mjs'] })).toMatchObject({ exitCode: 3, result: { reason: 'tracked-sources-mismatch' } });
    expect(await check({ ...required, samples: ['other'] })).toMatchObject({ exitCode: 3, result: { reason: 'required-samples-missing', missing: ['other'] } });
    await writeFormOutputConsumerEvidence({ ...accepted, samples: [{ id: 'edge', output: { amount: 402 } }] }, options);
    expect(await check()).toMatchObject({ exitCode: 3, result: { reason: 'samples-unverified', samples: [{ id: 'edge', status: 'candidate-invalid' }] } });
    await writeFormOutputConsumerEvidence({ ...accepted, candidate: form(401, true) }, options);
    expect(await check(required, { ...actions, candidate: form(401, true).actions.submit })).toMatchObject({
      exitCode: 3, result: { reason: 'samples-unverified', samples: [{ id: 'edge', status: 'candidate-opaque' }] },
    });
    await writeFile(evidenceFile, JSON.stringify({ ...evidence, samples: [...evidence.samples, ...evidence.samples] }));
    await expect(check()).rejects.toThrow('duplicate');
    await writeFile(evidenceFile, JSON.stringify(evidence));
    await writeFile(source, 'changed');
    expect(await check()).toMatchObject({ exitCode: 3, result: { reason: 'tracked-source-changed' } });
    await unlink(source);
    expect(await check()).toMatchObject({ exitCode: 3, result: { reason: 'tracked-source-missing' } });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('does not publish evidence when a tracked source changes during the consumer test', async () => {
  const root = await mkdtemp(join(tmpdir(), 'typehtml-output-consumer-change-'));
  try {
    const source = join(root, 'consumer.ts');
    await writeFile(source, 'before');
    const options = { root, path: 'evidence.json', comparisonId: 'legacy-receipt', sources: ['consumer.ts'] };
    const fixture = {
      baseline: form(400), candidate: form(401), actionId: 'submit', samples: [{ id: 'edge', output: { amount: 401 } }],
      consumer: { schema: z.object({ amount: z.number() }), async consume() { await writeFile(source, 'after'); } },
    };
    await expect(writeFormOutputConsumerEvidence(fixture, { ...options, path: 'consumer.ts' })).rejects.toThrow('overwrite');
    await expect(writeFormOutputConsumerEvidence(fixture, options)).rejects.toThrow('tracked source changed');
    expect(await readdir(root)).toEqual(['consumer.ts']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
