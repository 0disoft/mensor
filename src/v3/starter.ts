import type { PackageManager, StarterRuntime } from '../init.ts';
import { VERSION } from '../version.ts';
import type { Definition } from './graph.ts';

const definition = {
  format: 'typehtml-form/4',
  id: 'purchase',
  retired: [],
  fields: {
    items: {
      name: 'lines', type: 'collection', key: 'id', minItems: 2, maxItems: 2,
      fields: {
        id: { name: 'sku', type: 'string', required: true },
        q: { name: 'qty', type: 'integer', minimum: 1, required: true },
      },
    },
  },
  actions: { save: { path: '/purchase', output: 'opaque', executionVersion: '1' } },
} satisfies Definition;

export function starter(runtime: StarterRuntime, manager: PackageManager, vendored: boolean, verify = false) {
  const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
  return {
    'package.json': json({
      name: 'purchase-v3', private: true, type: 'module',
      scripts: {
        start: runtime + ' server.mjs',
        dev: runtime + ' server.mjs',
        generate: runtime + ' generate.mjs',
        ...(verify && { verify: runtime + ' generate.mjs && typehtml verify v3 --config generated/verify.json --environment ' + runtime }),
        check: 'typehtml doctor v3 --contract form.v3.json --html generated/index.html',
      },
      dependencies: { '@0disoft/typehtml': vendored ? 'file:./vendor/typehtml.tgz' : '^' + VERSION },
    }),
    'form.v3.json': json(definition),
    '.gitignore': 'node_modules/\ngenerated/\n',
    'app.mjs': app,
    'server.mjs': `import { handle, origin, port } from './app.mjs';
${runtime === 'node' ? `import { createServer } from 'node:http';
import { toNodeListener } from '@0disoft/typehtml/adapters/node';
createServer(toNodeListener(handle, { origin })).listen(port, '127.0.0.1', () => console.log(origin));`
      : `Bun.serve({ hostname: '127.0.0.1', port, fetch: handle });
console.log(origin);`}
`,
    'generate.mjs': `import { mkdir, writeFile } from 'node:fs/promises';
import { page } from './app.mjs';
await mkdir('generated', { recursive: true });
await writeFile('generated/index.html', page('fixture'));
${verify ? checks : ''}`,
    'README.md': `# Purchase request

Run these commands with ${runtime === 'node' ? 'Node.js 22+' : 'Bun 1.4+'} installed.

\`\`\`sh
${manager} install
${manager} run generate
${manager} run check
${verify ? manager + ' run verify\n' : ''}${manager} run dev
\`\`\`

${verify ? 'Verify runs isolated HTML and request checks, including a synthetic patch action for revision conflicts. No live endpoint is contacted.\n\n' : ''}Open http://127.0.0.1:3000/ and submit both quantities without JavaScript.
Set PORT before starting to change the loopback port. The generated HTML is a
Doctor fixture with a dummy token. Use the running server for submissions.

In form.v3.json, change fields.items.fields.q.name from qty to amount.
Keep the wire ID q. Restart, regenerate and check. The app reads the alias
from the contract, so the submitted names stay stable.

Local single-user demo only. The process shares a demo identity, a CSRF token
and the last saved request. Restarting clears the data. Before deployment,
provide session authentication, per-session CSRF, authorization for each item
and durable storage with your own transaction and retry policy.
`,
  };
}

const app = `import { readFile } from 'node:fs/promises';
import { bindFields, defineActions, defineForm, escapeHtml, formProps } from '@0disoft/typehtml';

export const definition = JSON.parse(await readFile(new URL('./form.v3.json', import.meta.url), 'utf8'));
const graph = await defineForm(definition);
const fields = bindFields(graph, 'save');
const { name: collection, fields: members } = definition.fields.items;
const quantity = members.q.name;
const productId = members.id.name;
const products = new Map([['pens', 'Pens'], ['paper', 'Paper']]);
export const lines = Array.from(products, ([sku, label]) => ({
  sku, label,
  identity: fields[collection].identity(sku),
  control: fields[collection].row(sku)[quantity].props(),
}));
export const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be an integer from 1 to 65535');
export const origin = 'http://127.0.0.1:' + port;
const csrf = crypto.randomUUID();

function attributes(props) {
  return Object.entries(props)
    .filter(([, value]) => value != null && value !== false)
    .map(([key, value]) => value === true ? key : key + '="' + escapeHtml(String(value)) + '"')
    .join(' ');
}

export function page(token, previous) {
  const rows = lines.map(({ label, identity, control }) => {
    const value = previous ? previous.get(control.name) ?? '' : '1';
    return '<p><input ' + attributes(identity) + '><label>' + label +
      ' <input ' + attributes({ ...control, value }) + '></label></p>';
  });
  return '<!doctype html><html lang="en"><meta charset="utf-8"><title>Purchase request</title>' +
    '<h1>Purchase request</h1>' +
    (previous ? '<p role="alert">Enter a whole number of at least 1 for each item.</p>' : '') +
    '<form ' + attributes(formProps(graph.plans.save)) + '>' +
    '<input type="hidden" name="_bc_csrf" value="' + escapeHtml(token) + '">' +
    rows.join('') + '<button type="submit">Save request</button></form></html>';
}

// Single-user demo. Replace the shared identity, token and storage in a real application.
let lastRequest;
const route = defineActions(graph, {
  allowedOrigins: [origin],
  authenticate: () => ({ id: 'demo' }),
  csrfToken: () => csrf,
}, {
  save: {
    authorize: ({ input }) => input[collection].every(line => products.has(line[productId])),
    execute: ({ input }) => {
      lastRequest = input[collection].map(line => products.get(line[productId]) + ': ' + line[quantity]).join(', ');
      return lastRequest;
    },
    success: () => ({ location: '/received' }),
  },
});

export async function handle(request) {
  const path = new URL(request.url).pathname;
  if (request.method === 'GET' && path === '/') {
    return new Response(page(csrf), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  if (request.method === 'GET' && path === '/received' && lastRequest) {
    return new Response('Request saved. ' + lastRequest, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (request.method !== 'POST' || path !== graph.plans.save.url) return route(request);
  // Only restore submitted fields after the router checks transport limits and CSRF.
  const response = await route(request.clone());
  if (response.status === 422 && response.headers.get('content-type')?.startsWith('text/html')) {
    return new Response(page(csrf, await request.formData()), { status: 422, headers: response.headers });
  }
  return response;
}
`;

const checks = `import { definition, lines } from './app.mjs';
const entries = lines.flatMap(row => [
  { key: row.identity.name, value: row.identity.value },
  { key: row.control.name, value: '2' },
]);
const invalid = entries.map(e => e.key === lines[1].control.name ? { ...e, value: '0' } : e);
const issues = [{ address: [{ field: 'items' }, { row: lines[1].sku }, { field: 'q' }], code: 'MINIMUM' }];
const purchase = {
  id: 'purchase', definition, checks: [
    { id: 'page', kind: 'template', action: 'save', html: page('fixture') },
    { id: 'redirect', kind: 'request', action: 'save', html: true, entries, expect: { status: 303 } },
    { id: 'html-invalid', kind: 'request', action: 'save', html: true, entries: invalid, expect: { status: 422, issues } },
    { id: 'success', kind: 'request', action: 'save', entries, expect: { status: 200 } },
    { id: 'invalid', kind: 'request', action: 'save', entries: invalid, expect: { status: 422, issues } },
  ],
};
// This synthetic patch plan is never mounted on the purchase server.
const patch = {
  id: 'patch-example',
  definition: { ...definition, actions: { save: { ...definition.actions.save, patch: true } } },
  checks: ['1', '2'].map(revision => ({
    id: revision === '1' ? 'stale' : 'current', kind: 'request', action: 'save',
    snapshot: { revision: '2', entries }, revision,
    changes: [{ op: 'set', name: lines[0].control.name, values: ['4'] }],
    expect: { status: revision === '1' ? 409 : 200 },
  })),
};
await writeFile('generated/verify.json', JSON.stringify({ format: 'typehtml-verify/7', projects: [purchase, patch] }, null, 2));
`;
