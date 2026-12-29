import { expect, test } from 'bun:test';
import { z } from 'zod';
import { createFormHandler, createSchemaFormHandler, defineForm, defineSchemaForm, STRUCTURED_SUBMISSION_MEDIA_TYPE as media,
  type StructuredSubmissionOptions } from '../../src/index.ts';
import { readStructuredSubmission } from '../../src/form/submission-response.ts';

const origin = 'https://forms.test';
const path = '/save';
const input = z.object({ name: z.string().min(2), secret: z.string().refine(() => false, 'Custom diagnostic with private data'),
  tags: z.array(z.string()) });
const schema = defineSchemaForm({ id: 'example.save', path, fields: {
  name: { type: 'string', required: true }, secret: { type: 'string', required: true },
  tags: { type: 'array', items: { type: 'string' } },
}, input, output: z.string() });

function submit(accept: string | undefined = media, entries = new URLSearchParams([
  ['name', 'A'], ['secret', 'private-value'], ['tags', 'first'], ['tags', 'second'], ['_bc_csrf', 'fixture-token'],
]), requestOrigin = origin) {
  return new Request(origin + path, { method: 'POST', headers: { origin: requestOrigin, ...(accept === '' ? {} : { accept }) }, body: entries });
}

const hooks = {
  allowedOrigins: [origin], authenticate: () => ({ id: 'host-private-principal' }), csrfToken: () => 'fixture-token',
  authorize: () => true, execute: () => 'server-projection', project: (result: string) => result, success: () => ({ location: '/done' }),
};

test('structured 422 requires explicit acceptance and leaves the custom native renderer intact', async () => {
  let rendered = 0;
  const options: StructuredSubmissionOptions = { fields: ['name'], values: ['tags'], messages: { SCHEMA: 'Enter at least two characters.' } };
  const invalid = () => { rendered++; return '<p>Custom invalid page</p>'; };
  const disabled = createSchemaFormHandler(schema, { ...hooks, invalid });
  const handler = createSchemaFormHandler(schema, { ...hooks, structuredSubmission: options, invalid });
  for (const accept of ['', '*/*', 'application/*, text/html', `${media};q=0, */*`, `${media};q=0.3, text/html;q=0.8`]) {
    const native = await handler(submit(accept));
    expect(native.status).toBe(422);
    expect(native.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(await native.text()).toBe('<p>Custom invalid page</p>');
  }
  expect(rendered).toBe(5);
  const disabledResponse = await disabled(submit());
  expect(disabledResponse.status).toBe(406);
  expect(disabledResponse.headers.get('Vary')).toBeNull();
  for (const accept of ['application/json', 'application/*', `${media};q=0`, `${media};q=1.5`]) {
    expect((await handler(submit(accept))).status).toBe(406);
  }
  const response = await handler(submit(`TEXT/HTML, ${media.toUpperCase()};charset=utf-8`));
  expect(response.status).toBe(422);
  expect(response.headers.get('Vary')).toBe('Accept');
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  const body = await response.clone().text();
  for (const privateValue of ['private-value', 'Custom diagnostic', 'host-private-principal', 'fixture-token', 'secret']) expect(body).not.toContain(privateValue);
  expect(await readStructuredSubmission(response, origin)).toMatchObject({ status: 'invalid', state: {
    fieldErrors: { name: ['Enter at least two characters.'] }, rawValues: { tags: ['first', 'second'] }, formErrors: ['Check the submitted form.'],
  } });
  expect(rendered).toBe(5);
  expect(() => createSchemaFormHandler(schema, { ...hooks, structuredSubmission: { values: ['_bc_csrf'] } })).toThrow('public');
});

test('structured submission shares native transport, origin, authentication, CSRF, and authorization checks', async () => {
  const log: string[] = [];
  const wire = { type: 'object', additionalProperties: false, required: ['name'], properties: { name: { type: 'string' } } } as const;
  const flat = defineForm({ id: 'example.flat', path, input: wire, output: wire });
  const handler = createFormHandler(flat, { ...hooks, structuredSubmission: {},
    authenticate: (request) => { log.push('authenticate'); return request.headers.has('x-deny') ? null : {}; },
    csrfToken: () => { log.push('csrf'); return 'fixture-token'; },
    authorize: ({ input }) => { log.push('authorize'); return input.name === 'allowed'; },
    execute: ({ input }) => { log.push('execute'); return input; },
    project: (value) => { log.push('project'); return value; },
    success: () => { log.push('success'); return { location: '/item/../done?ok=1#top' }; },
  });
  const params = new URLSearchParams({ _bc_csrf: 'fixture-token', name: 'allowed' });
  const denied = submit(media, params);
  denied.headers.set('x-deny', '1');
  expect((await handler(submit(media, params, 'https://other.test'))).status).toBe(403);
  expect(log).toEqual([]);
  expect((await handler(denied)).status).toBe(401);
  expect(log.splice(0)).toEqual(['authenticate']);
  expect((await handler(submit(media, new URLSearchParams({ name: 'allowed', _bc_csrf: 'wrong' })))).status).toBe(403);
  expect(log.splice(0)).toEqual(['authenticate', 'csrf']);
  expect((await handler(submit(media, new URLSearchParams({ unknown: 'x', _bc_csrf: 'fixture-token' })))).status).toBe(400);
  expect(log.splice(0)).toEqual(['authenticate', 'csrf']);
  expect((await handler(submit(media, new URLSearchParams({ name: 'denied', _bc_csrf: 'fixture-token' })))).status).toBe(404);
  expect(log.splice(0)).toEqual(['authenticate', 'csrf', 'authorize']);
  const structured = await handler(submit(media, params));
  expect(await readStructuredSubmission(structured.clone(), origin)).toEqual({ status: 'success', location: '/done?ok=1#top' });
  expect(await structured.text()).not.toContain('allowed');
  expect(structured.headers.get('Location')).toBeNull();
  const native = await handler(submit('text/html', params));
  expect(native.status).toBe(303);
  expect(native.headers.get('Location')).toBe('/done?ok=1#top');
  const chain = ['authenticate', 'csrf', 'authorize', 'execute', 'project', 'success'];
  expect(log).toEqual([...chain, ...chain]);
});

test('the shared location check applies to both server output and the browser response reader', async () => {
  const response = (location: string) => new Response(JSON.stringify({ format: 'typehtml-submission-result/1', status: 'success', location }), {
    headers: { 'Content-Type': media },
  });
  for (const location of ['//other.test', 'https://forms.test/done', '/safe/..//other.test', '/\\other.test']) {
    await expect(readStructuredSubmission(response(location), origin)).rejects.toThrow('same-origin');
    const validSchema = defineSchemaForm({ id: 'simple', path, fields: { name: { type: 'string' } }, input: z.object({ name: z.string() }), output: z.string() });
    const handler = createSchemaFormHandler(validSchema, { ...hooks, structuredSubmission: {}, success: () => ({ location }) });
    expect((await handler(submit(media, new URLSearchParams({ _bc_csrf: 'fixture-token', name: 'ok' })))).status).toBe(500);
  }
  await expect(readStructuredSubmission(new Response('<p>fallback</p>', { status: 422 }), origin)).rejects.toThrow('HTTP 422');
});
