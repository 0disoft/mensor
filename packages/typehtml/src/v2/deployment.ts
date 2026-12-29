import { reportStyle, releaseStyle } from '../render/document-style.ts';
import { escapeHtml } from '../render/html-escape.ts';
import type { Graph } from './graph.ts';
import type { Observation, release } from './release.ts';
import { observe } from './observation.ts';
import type { Target, Result } from './browser.ts';
export interface Deployment {
  environment: string;
  baseline: { build: string; routes: readonly string[] };
  candidate: { build: string; routes: readonly string[] };
  scenarios: Readonly<Record<string, readonly string[]>>;
}
export function checkDeployment(value: Deployment, graphs: Graph[]) {
  const valid = (s: unknown) => typeof s === 'string' && s.trim().length > 0;
  if (!value || !valid(value.environment) || !value.scenarios) throw new TypeError('invalid deployment');
  for (const entry of [value.baseline, value.candidate]) {
    if (
      !entry ||
      !valid(entry.build) ||
      !Array.isArray(entry.routes) ||
      entry.routes.some((p) => !valid(p) || !p.startsWith('/'))
    )
      throw new TypeError('invalid route inventory');
  }
  for (const graph of graphs)
    for (const id of Object.keys(graph.plans)) {
      const cases = value.scenarios[id];
      if (!Array.isArray(cases) || !cases.length || !cases.every(valid) || new Set(cases).size !== cases.length)
        throw new TypeError('missing scenarios for ' + id);
    }
}
export interface Probe {
  origin: string;
  send(target: Target): Promise<Response>;
  checkHttp?(response: Response): boolean | Promise<boolean>;
  check(result: Result): boolean | Promise<boolean>;
  receipts?(): Promise<boolean>;
}
export type ProbeFactory = (context: {
  client: Graph;
  server: Graph;
  clientBuild: string;
  serverBuild: string;
  environment: string;
  scenario: string;
  action: string;
}) => Probe | Promise<Probe>;
/** Explicit isolated fixtures only. The host owns the test server and browser. */
export async function collectObservations(
  baseline: Graph,
  candidate: Graph,
  deployment: Deployment,
  fixture: ProbeFactory,
) {
  const observations: Observation[] = [];
  for (const job of observationJobs(baseline, candidate, deployment)) observations.push(await job.run(fixture));
  return observations;
}
export function* observationJobs(baseline: Graph, candidate: Graph, deployment: Deployment) {
  checkDeployment(deployment, [baseline, candidate]);

  const builds = [
    { ...deployment.baseline, graph: baseline },
    { ...deployment.candidate, graph: candidate },
  ];
  const seen = new Set<string>();
  for (const client of builds)
    for (const server of builds)
      for (const plan of Object.values(client.graph.plans)) {
        if (!server.routes.includes(plan.url)) continue;
        for (const scenario of deployment.scenarios[plan.id]!) {
          const data = {
            clientBuild: client.build,
            serverBuild: server.build,
            environment: deployment.environment,
            scenario,
            action: plan.id,
          };
          const key = JSON.stringify([data, client.graph.digest, server.graph.digest]);
          if (seen.has(key)) continue;
          seen.add(key);
          yield {
            requiresReceipt: plan.action.requestKey === true,
            identity: { ...data, client: client.graph.digest, server: server.graph.digest, digest: plan.digest },
            async run(fixture: ProbeFactory) {
              const probe = await fixture({ ...data, client: client.graph, server: server.graph });
              const observation = await observe(
                client.graph,
                server.graph,
                plan.id,
                scenario,
                (t) => probe.send(t),
                (r) => probe.check(r),
                {
                  origin: probe.origin,
                  receipts: probe.receipts?.bind(probe),
                  checkHttp: probe.checkHttp?.bind(probe),
                },
              );
              return { ...observation, ...data };
            },
          };
        }
      }
}
export function formatRelease(report: ReturnType<typeof release>, format: 'text' | 'html' | 'json') {
  if (format === 'json') return JSON.stringify(report, null, 2);
  if (format !== 'text' && format !== 'html') throw new TypeError('invalid report format');
  if (format === 'html') return releasePage(report);
  const lines = ['Release decision ' + report.decision];
  if (report.deployment)
    lines.push(
      report.deployment.environment +
        ' ' +
        report.deployment.baseline.build +
        ' -> ' +
        report.deployment.candidate.build,
    );
  for (const [direction, row] of Object.entries(report.matrix)) {
    lines.push(direction + ' ' + row.status);
    for (const action of row.actions)
      if (action.status !== 'pass') lines.push('  ' + action.action + ' ' + action.reason + ' — ' + action.remediation);
  }
  for (const change of report.diff.changes) lines.push([change.action, change.node, change.risk].join(' '));
  return lines.join('\n');
}

function releasePage(report: ReturnType<typeof release>) {
  const { decision, deployment, matrix, diff } = report;
  const state = decision === 'ready' ? 'pass' : decision === 'block' ? 'block' : 'unknown';
  const directions = [
    ['Baseline', 'Baseline', matrix.baseline],
    ['Baseline', 'Candidate', matrix.forward],
    ['Candidate', 'Baseline', matrix.rollback],
    ['Candidate', 'Candidate', matrix.candidate],
  ] as const;
  const labels = ['Baseline', 'Forward', 'Rollback', 'Candidate'];
  const summary = (['block', 'unknown'] as const).map(status => {
    const affected = directions.flatMap(([, , row], i) => row.status === status ? [`<a href="#pair-${i}">${labels[i]}</a>`] : []);
    if (!affected.length) return '';
    const heading = status === 'block' ? 'Blocked' : 'Missing evidence';
    return `<p data-state="${status}">${heading}: ${affected.join(', ')}</p>`;
  }).join('');
  const rank = (status: string) => status === 'block' ? 0 : status === 'unknown' ? 1 : 2;
  const order = directions.map((_, i) => i).sort((a, b) =>
    rank(directions[a]![2].status) - rank(directions[b]![2].status));
  const first = order[0];
  const rows = order.map((index, position) => {
    const [client, server, row] = directions[index]!;
    const issues = row.actions.filter(action => action.status !== 'pass').map(action =>
      `<p><strong>${escapeHtml(action.action)}</strong> · ${escapeHtml(action.reason)}<br>${escapeHtml(action.remediation).replace(/^retain (\/.*)$/, 'Keep this route available<code class="route">$1</code>').replace(/^[a-z]/, letter => letter.toUpperCase())}</p>`
    );
    const build = (side: string) => side === 'Baseline' ? deployment?.baseline.build : deployment?.candidate.build;
    return `<tr data-result="${row.status}">
      <th scope="row"><a href="#pair-${index}" data-state="${row.status}">${labels[index]}</a></th>
      <td><code>${escapeHtml(build(client) ?? client)}</code> &rarr; <code>${escapeHtml(build(server) ?? server)}</code><small>${client} client &rarr; ${server} server</small></td>
      <td><strong data-state="${row.status}">${row.status}</strong></td>
      <td><section tabindex="-1" aria-label="${labels[index]}" id="pair-${index}"${index === first ? ' class="initial"' : ''}>
      ${issues.join('') || '<p class="clear">No failing actions reported.</p>'}
      <nav aria-label="${labels[index]} navigation"><a href="#pair-${order[(position + order.length - 1) % order.length]}">Previous</a><a href="#matrix">Matrix</a><a href="#pair-${order[(position + 1) % order.length]}">Next</a></nav>
    </section></td></tr>`;
  });
  const changes = diff.changes.map(change =>
    `<tr><th scope="row"><code>${escapeHtml(change.action)}</code></th><td><code>${escapeHtml(change.node)}</code></td><td><strong>${escapeHtml(change.risk)}</strong> &middot; ${escapeHtml(change.reason)}</td></tr>`
  );
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>TypeHTML release decision ${escapeHtml(decision)}</title><style>${reportStyle}${releaseStyle}</style></head>
<body><header><strong>TypeHTML</strong>Release verification</header><main>
<div id="decision"><h1 data-state="${state}">${escapeHtml(decision.replaceAll('-', ' '))}</h1>
${deployment ? `<p>${escapeHtml(deployment.environment)} &middot; <code>${escapeHtml(deployment.baseline.build)} &rarr; ${escapeHtml(deployment.candidate.build)}</code></p>` : ''}
${summary ? `<div class="summary">${summary}</div>` : ''}
</div>
<div class="comparison"><table id="matrix" tabindex="-1"><caption>Compatibility by direction</caption>
<thead><tr><th scope="col">Direction</th><th scope="col">Client &rarr; server</th><th scope="col">Result</th><th scope="col">Evidence and next steps</th></tr></thead>
<tbody>${rows.join('')}</tbody></table></div>
${changes.length ? `<table><caption>Contract changes</caption><thead><tr><th scope="col">Action</th><th scope="col">Node</th><th scope="col">Risk and reason</th></tr></thead><tbody>${changes.join('')}</tbody></table>` : '<h2>Contract changes</h2><p>No changes detected.</p>'}
</main><footer>This decision covers declared routes and supplied observations only.</footer>
<script>
const rows = Array.from(document.querySelectorAll('[data-result]'));
const filters = document.createElement('div');
filters.setAttribute('role','group');
filters.setAttribute('aria-label','Filter directions');
function filter(value) {
  for (const row of rows) row.hidden = value !== 'all' && row.dataset.result !== value;
  for (const button of filters.children) button.setAttribute('aria-pressed', String(value === button.value));
}
for (const [value,label] of Object.entries({all:'All', block:'Blocked', unknown:'Missing evidence', pass:'Passed'})) {
  const count = rows.filter(row => value === 'all' || row.dataset.result === value).length;
  if (!count) continue;
  const button = document.createElement('button');
  button.value = value;
  button.textContent = label + ' ' + count;
  button.onclick = () => filter(value);
  filters.append(button);
}
if (filters.childElementCount > 2) {
  document.querySelector('#matrix').before(filters);
  filter('all');
  document.querySelector('.summary')?.addEventListener('click', event => {
    if (event.target.closest('a')) filter('all');
  });
  window.addEventListener('hashchange', () => {
    const target = document.getElementById(location.hash.slice(1));
    if (target?.closest('tr[hidden]')) {
      filter('all');
      target.focus();
    }
  });
}
if (navigator.clipboard?.writeText) {
  for (const target of document.querySelectorAll('#decision,code.route')) {
    const button = document.createElement('button');
    const label = target.id ? 'Copy decision' : 'Copy route';
    button.textContent = label;
    button.setAttribute('aria-live', 'polite');
    let reset;
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(target.innerText);
        button.textContent = 'Copied';
      } catch {
        window.getSelection()?.selectAllChildren(target);
        button.textContent = 'Use your device’s copy command';
      }
      clearTimeout(reset);
      reset = setTimeout(() => button.textContent = label, 2200);
    };
    target.after(button);
  }
}
</script></body></html>`;
}
