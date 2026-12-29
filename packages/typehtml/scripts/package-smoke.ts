import { createServer } from 'node:net';
import { createHash } from 'node:crypto';
import { access, copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { DoctorConfig, DoctorEvidenceReport, RenderedSnapshotSelection } from '../src/doctor/index.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const archiveOverride = process.env.TYPEHTML_SMOKE_ARCHIVE;
const artifact = archiveOverride ? resolve(archiveOverride) : join(root, 'artifacts', `${manifest.name.replace(/^@/, '').replaceAll('/', '-')}-${manifest.version}.tgz`);
const bun = process.execPath;
const systemNode = Bun.which('node');
const node = process.env.TYPEHTML_SMOKE_NODE || systemNode;
const npmExecutable = Bun.which(process.platform === 'win32' ? 'npm.cmd' : 'npm');
const npm = process.platform === 'win32'
  ? [systemNode ?? 'node', join(dirname(npmExecutable ?? 'npm.cmd'), 'node_modules/npm/bin/npm-cli.js')]
  : [npmExecutable ?? 'npm'];
const checks: string[] = [];
const args = process.argv.slice(2);

async function run(label: string, command: string[], cwd: string, timeoutMs = 90_000, expectedExit = 0): Promise<string> {
  const child = Bun.spawn(command, { cwd, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore', env: { ...process.env, NO_COLOR: '1' } });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
  const [exitCode, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  clearTimeout(timer);
  if (timedOut || exitCode !== expectedExit) throw new Error(`${label} failed${timedOut ? ' (timeout)' : ` (${exitCode}, expected ${expectedExit})`}\n${(stdout + stderr).slice(-8000)}`);
  return stdout.trim();
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function consumer(directory: string, manager: 'npm' | 'bun'): Promise<void> {
  await mkdir(directory);
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: `typehtml-${manager}-consumer`, private: true, type: 'module' }));
  const localArchive = `./${basename(artifact)}`;
  await copyFile(artifact, join(directory, localArchive));
  const install = manager === 'npm'
    ? [...npm, 'install', localArchive, '--ignore-scripts', '--no-audit', '--no-fund']
    : [bun, 'add', localArchive, '--ignore-scripts'];
  await run(`${manager} fresh tarball install`, install, directory, 300_000);
  const installed = join(directory, 'node_modules/@0disoft/typehtml');
  const packageInfo = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  expect(packageInfo.version === manifest.version, `${manager}: installed package version differs`);
  for (const unwanted of ['typescript', '@types/bun', '@types/node', 'zod', 'valibot', 'arktype', 'vscode-languageclient', '@vscode/vsce']) {
    let exists = false;
    try { await access(join(directory, 'node_modules', unwanted)); exists = true; } catch { /* absent is expected */ }
    expect(!exists, `${manager}: package leaked development dependency ${unwanted}`);
  }
  await copyFile(join(root,'scripts/probes/v2-package.mjs'),join(directory,'v2-package.mjs'));
  if (!node) throw new Error('Node required for v2 package checks');
  const nodeDigest=await run('Node v2 contract', [node,'v2-package.mjs'],directory);
  const bunDigest=await run('Bun v2 contract', [bun,'v2-package.mjs'],directory);
  expect(/^[a-f0-9]{64}$/.test(nodeDigest) && nodeDigest===bunDigest, 'v2 runtime digest mismatch');
  checks.push(manager+' v2 package graph, browser, adapters, Doctor and Node/Bun parity');
  const v2Dir = join(directory, 'purchase-v2');
  const v2Runtime = manager === 'npm' ? 'node' : 'bun';
  const runner = manager === 'npm' ? npm : [bun];
  await run('v2 init', [node,join(installed,'dist/cli.js'),'init',v2Dir,'--profile','v2','--runtime',v2Runtime,
    '--package-manager',manager,'--package-source',artifact,'--with-verify'], directory);
  await run('v2 install', [...runner, 'install','--ignore-scripts',...(manager==='npm'?['--no-audit','--no-fund']:[])],v2Dir,300_000);
  for (const name of ['generate','check','verify']) await run('v2 '+name,[...runner,'run',name],v2Dir);
  checks.push(manager+' v2 starter generation, Doctor, verify/6 and real POST 303/422');
  const binaries = await readdir(join(directory, 'node_modules/.bin'));
  expect(binaries.some((name) => ['typehtml', 'typehtml.cmd', 'typehtml.exe'].includes(name)), `${manager}: installed CLI shim missing`);
  const shimCommand = manager === 'npm'
    ? [...npm, 'exec', '--offline', '--', 'typehtml', '--version']
    : [bun, '--bun', 'run', 'typehtml', '--version'];
  const shimVersion = await run(`${manager} installed CLI shim`, shimCommand, directory);
  expect(shimVersion === manifest.version, `${manager}: CLI shim version differs`);
  const shimHelp = await run(`${manager} installed CLI via Bun`, [bun, '--bun', 'run', 'typehtml', '--help'], directory);
  expect(shimHelp.includes('typehtml init <directory>'), `${manager}: Bun CLI help is missing init`);
  const cli = join(installed, 'dist/cli.js');
  const alias = manager === 'npm'
    ? [...npm, 'exec', '--offline', '--', 'boundary', '--version']
    : [bun, '--bun', 'run', 'boundary', '--version'];
  expect(await run(`${manager} boundary alias`, alias, directory) === manifest.version, `${manager}: boundary alias version differs`);
  expect((await run(`${manager} direct Node CLI help`, [node!, cli, '--help'], directory)).includes('--form <file>'), `${manager}: Node help missing generic form command`);
  expect((await run(`${manager} direct Bun CLI version`, [bun, cli, '--version'], directory)) === manifest.version, `${manager}: Bun version mismatch`);
  await checkAlphaWireArtifacts(directory, cli);
  await writeFile(join(directory, 'portable.mjs'), PORTABLE_PROBE);
  for (const [runtime, executable] of [['node', node], ['bun', bun]] as const) {
    const result = JSON.parse(await run(`${manager}/${runtime} imports and native handler`, [executable!, 'portable.mjs'], directory));
    expect(result.success === 303 && result.invalid === 422 && result.csrf === 403 && result.executions === 1, `${manager}/${runtime}: handler protocol mismatch`);
    checks.push(`${manager}/${runtime}: root+contract+doctor+runtime imports, handler 303/422/403, CLI`);
  }
  await access(join(installed, 'docs/FORM_INTEGRATIONS.md'));
  await access(join(installed, 'docs/DEVELOPER_TOOLS.md'));
  await writeFile(join(directory, 'developer.mjs'), DEVELOPER_PROBE);
  for (const [runtime, executable] of [['node', node], ['bun', bun]] as const) {
    expect(JSON.parse(await run(`${manager}/${runtime} developer tools`, [executable!, 'developer.mjs'], directory)).passed === true, `${manager}/${runtime}: developer tools mismatch`);
    checks.push(`${manager}/${runtime}: typed field helpers, native testing client, opt-in i18n and static catalog`);
  }
  await writeFile(join(directory, 'editor-rpc.mjs'), await readFile(join(root, 'scripts/probes/editor-rpc.mjs'), 'utf8'));
  expect(JSON.parse(await run(`${manager}/node installed editor LSP`, [node!, 'editor-rpc.mjs'], directory)).passed === true, `${manager}/node: saved snapshot LSP mismatch`);
  checks.push(`${manager}/node: installed CLI LSP, saved HTML above 1 MiB, metadata-only open, diagnostics and shutdown`);
  await writeFile(join(directory, 'extended.mjs'), EXTENDED_PROBE);
  for (const [runtime, executable] of [['node', node], ['bun', bun]] as const) {
    expect(JSON.parse(await run(`${manager}/${runtime} extended native forms`, [executable!, 'extended.mjs'], directory)).passed === true, `${manager}/${runtime}: extended form mismatch`);
    checks.push(`${manager}/${runtime}: schema forms, nested/repeated/boolean input, CSRF, replay, adapters and Node sockets`);
  }
  const canonicalReplayProbe = 'canonical-release-170.mjs';
  await writeFile(join(directory, canonicalReplayProbe), await readFile(join(root, 'scripts/probes', canonicalReplayProbe), 'utf8'));
  for (const [runtime, executable] of [['node', node], ['bun', bun]] as const) {
    const result = JSON.parse(await run(`${manager}/${runtime} canonical action evidence and replay`, [executable!, canonicalReplayProbe], directory));
    expect(result.passed === true, `${manager}/${runtime}: canonical action evidence or replay mismatch`);
    checks.push(`${manager}/${runtime}: output consumer evidence, action replay and transformed input fingerprint`);
  }
  const outputGateProbe = 'output-consumer-gate.mjs';
  await writeFile(join(directory, outputGateProbe), await readFile(join(root, 'scripts/probes', outputGateProbe), 'utf8'));
  for (const [runtime, executable] of [['node', node], ['bun', bun]] as const) {
    const result = JSON.parse(await run(`${manager}/${runtime} output consumer gate`, [executable!, outputGateProbe], directory));
    expect(result.passed === true, 'installed output consumer gate did not pass its checks');
    checks.push(`${manager}/${runtime}: output consumer gate, stale evidence, and independent static comparison`);
  }
  const keyedCompareProbe = 'canonical-comparison-v6.mjs';
  await copyFile(join(root, 'scripts/probes', keyedCompareProbe), join(directory, keyedCompareProbe));
  for (const [runtime, executable] of [['node', node], ['bun', bun]] as const) {
    const result = JSON.parse(await run(`${manager}/${runtime} canonical v6/v7 CLI comparison`, [executable!, keyedCompareProbe], directory));
    expect(result.passed === true, 'installed v6/v7 comparison did not confirm the selected action rejection');
    checks.push(`${manager}/${runtime}: canonical v6 row and v7 multipart witnesses, draft compatibility and legacy gates`);
  }
  await writeFile(join(directory, 'rich-form.mjs'), await readFile(join(root, 'scripts/probes/rich-form.mjs'), 'utf8'));
  for (const [runtime, executable] of [['node', node], ['bun', bun]] as const) {
    expect(JSON.parse(await run(`${manager}/${runtime} installed rich forms`, [executable!, 'rich-form.mjs'], directory)).passed === true, `${manager}/${runtime}: rich form mismatch`);
    checks.push(`${manager}/${runtime}: keyed custom rows, opt-in formnovalidate, streaming uploads/cleanup/limits, rich projection and adapters`);
  }
  await writeFile(join(directory, 'submission-fixture.mjs'), await readFile(join(root, 'scripts/probes/submission-fixture.mjs'), 'utf8'));
  for (const [runtime, executable] of [['node', node], ['bun', bun]] as const) {
    const submission = JSON.parse(await run(`${manager}/${runtime} submission fixture`, [executable!, 'submission-fixture.mjs'], directory));
    expect(submission.passed === true, `${manager}/${runtime}: installed submission fixture mismatch`);
    checks.push(`${manager}/${runtime}: multipart 200/422/303 fixture, action and cleanup failures, saved verify linkage`);
    expect(submission.rejectionEvidence === true, `${manager}/${runtime}: installed rejection suite mismatch`);
    checks.push(`${manager}/${runtime}: status-only 403, captured 409 and named evidence links`);
  }
  for (const document of ['UPLOADS.md', 'FORM_UX.md', 'FRAMEWORK_CAPTURE.md']) await access(join(installed, 'docs', document));
  await writeFile(join(directory, 'reference.mjs'), REFERENCE_PROBE);
  expect(JSON.parse(await run(`${manager} Node reference rejection`, [node!, 'reference.mjs'], directory)).unsupported === true, `${manager}: Node reference did not reject`);
  expect(JSON.parse(await run(`${manager} Bun reference example`, [bun, 'reference.mjs'], directory)).intents === 0, `${manager}: Bun reference could not create a memory store`);
  checks.push(`${manager}: Bun-only reference boundary and bundled contract`);
  const sqliteActionProbe = 'sqlite-atomic-action.mjs';
  await writeFile(join(directory, sqliteActionProbe), await readFile(join(root, 'scripts/probes', sqliteActionProbe), 'utf8'));
  expect(JSON.parse(await run(`${manager} Bun SQLite action`, [bun, sqliteActionProbe], directory)).passed === true,
    `${manager}: installed SQLite atomic action did not pass its checks`);
  checks.push(`${manager}/bun: SQLite atomic route rollback, concurrent replay, reconnect and current authorization`);
  await writeFile(join(directory, 'inference.ts'), TYPE_PROBE);
  await writeFile(join(directory, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
    strict: true, noEmit: true, skipLibCheck: false, allowImportingTsExtensions: false,
    target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', lib: ['ES2022', 'DOM'], types: [],
  }, files: ['inference.ts'] }));
  await run(`${manager} installed declarations and inferred types`, [bun, join(root, 'node_modules/typescript/bin/tsc'), '-p', join(directory, 'tsconfig.json')], directory);
  checks.push(`${manager}: installed declarations and positive/negative inference with skipLibCheck=false`);
}

async function checkAlphaWireArtifacts(directory: string, cli: string): Promise<void> {
  // Byte digests produced by the published 0.1.0-alpha.8 CLI with this exact fixture.
  const expected = {
    'contract-digests.generated.json': 'c4abd73567f2586358be1649db05ee92ef34b4231264f0ada3a2008ac47863a1',
    'form-check.generated.json': '1a847d2c89b5e170a25d9bde3f9c80b7057dcfa6f8de5726196381619b719d1f',
    'form-definition.ts': 'aefd09f9b6e61caad0017f6e149bebfd575bc9a028d014d218d60900a0908e00',
  };
  await writeFile(join(directory, 'form.json'), await readFile(join(root, 'scripts/probes/alpha8-wire.json')));
  const generate = [node!, cli, 'generate', '--contract', 'form.json', '--out-dir', 'alpha8-generated', '--root', directory];
  await run('legacy wire manifest generation', generate, directory);
  for (const [name, digest] of Object.entries(expected)) {
    const contents = await readFile(join(directory, 'alpha8-generated', name));
    expect(createHash('sha256').update(contents).digest('hex') === digest, `alpha.8 compatibility: generated bytes changed for ${name}`);
  }
  await run('legacy wire manifest generate --check', [...generate, '--check'], directory);
  checks.push(`${basename(directory)}: alpha.8 wire generation bytes and boundary alias`);
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListening, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolveListening());
  });
  const address = server.address();
  expect(address !== null && typeof address !== 'string', 'could not reserve a local test port');
  const port = address.port;
  await new Promise<void>((resolveClosed, reject) => server.close((error) => error ? reject(error) : resolveClosed()));
  return port;
}

async function checkCapturedStarter(
  directory: string, cli: string, runtime: 'node' | 'bun', origin: string, initial: Response, invalid: Response,
): Promise<void> {
  const installed = await import(pathToFileURL(join(dirname(cli), 'doctor/index.js')).href) as typeof import('../src/doctor/index.ts');
  const config = JSON.parse(await readFile(join(directory, 'doctor.config.json'), 'utf8')) as DoctorConfig;
  const bindings = config.documents[0]!.bindings;
  const collection = await installed.collectSelectedHtml({
    allowedOrigins: [origin],
    redactFields: ['contact.name'],
    selections: [
      { id: 'initial', url: origin + '/', expectedStatus: 200, bindings },
      { id: 'invalid', url: origin + '/preview', expectedStatus: 422, bindings },
    ],
    render: ({ id }: RenderedSnapshotSelection) => id === 'initial' ? initial : invalid,
  });
  const capture = await installed.writeRenderedCollection(collection, {
    root: directory, directory: join(directory, 'captured'), inputs: config.inputs, verifyEvidence: true,
  });
  const stateIds = ['initial', 'invalid'];
  const actionIds = ['greeting.create', 'greeting.preview'];
  const requiredActionEvidence = stateIds.flatMap((stateId) => actionIds.map((actionId) => ({ stateId, formId: bindings[0]!.formId, actionId })));
  await writeFile(capture.configPath, JSON.stringify({ ...capture.config, audit: { requiredActionEvidence } }));
  const report = JSON.parse(await run('installed Doctor on captured starter', [runtime === 'bun' ? bun : node!, cli,
    'doctor', '--config', capture.configPath, '--format', 'json-v2'], directory)) as DoctorEvidenceReport;
  expect(report.format === 'boundary-doctor-report/0.2-draft' && report.exitCode === 0
    && report.states.map(({ capture }) => capture?.recordedStatus).join(',') === '200,422'
    && report.states.every(({ capture }) => capture?.status === 'verified')
    && report.actionRequirements.length === 4 && report.actionRequirements.every(({ status }) => status === 'verified')
    && report.actionCoverage.every(({ activations }) => activations.every(({ ruleGroups }) => ruleGroups.constraints === 'unknown')),
  'installed Doctor did not verify both native actions and redacted captures in both HTTP states');
  checks.push(`standalone rich ${runtime}: captured GET200/POST422 evidence, four required actions, masked constraints unknown`);
  const forms = [['form.json', 'generated'], ['preview.form.json', 'generated-preview']] as const;
  for (const [source] of forms) await copyFile(join(directory, source), join(directory, `baseline-${source}`));
  const verifyConfig = {
    format: 'typehtml-verify/1',
    generation: forms.map(([source, outDir]) => ({ source, outDir })),
    comparisons: forms.map(([source]) => ({ before: `baseline-${source}`, after: source, failOn: 'any-risk' })),
    doctor: { config: capture.configPath, states: stateIds },
  };
  await writeFile(join(directory, 'verify.json'), JSON.stringify(verifyConfig));
  const verifyCommand = [runtime === 'bun' ? bun : node!, cli, 'verify', '--config', 'verify.json'];
  const plan = JSON.parse(await run('installed verification plan', [...verifyCommand, '--explain'], directory));
  expect(plan.format === 'typehtml-verify-plan/1' && plan.status === 'planned' && plan.projects.length === 1
    && plan.projects[0].steps.map((step: { kind: string }) => step.kind).join(',') === 'generation,generation,comparison,comparison,doctor'
    && plan.projects[0].steps[2].profile === 'v2', 'installed verification plan differs from the starter configuration');
  checks.push(`standalone rich ${runtime}: installed verify --explain and default comparison profile`);
  const verification = JSON.parse(await run('installed CI verification', verifyCommand, directory));
  expect(verification.format === 'typehtml-verify-report/1' && verification.exitCode === 0 && verification.steps.length === 5
    && verification.steps.every((step: { exitCode: number; inputs: unknown[] }) => step.exitCode === 0 && step.inputs.length > 0),
  'installed CI verification did not report all check results and input digests');
  checks.push(`standalone rich ${runtime}: installed verify gate with generation, comparison and capture digests`);
  await writeFile(join(directory, 'verify.json'), JSON.stringify({
    ...verifyConfig, format: 'typehtml-verify/2',
    comparisons: verifyConfig.comparisons.map((step, index) => index === 0 ? { ...step, profile: 'v3' } : step),
    contracts: actionIds.map((actionId, index) => ({
      generation: index, comparison: index, actions: requiredActionEvidence.filter((action) => action.actionId === actionId),
    })),
  }));
  const linked = JSON.parse(await run('installed CI contract links', verifyCommand, directory));
  expect(linked.format === 'typehtml-verify-report/2' && linked.exitCode === 0 && linked.links.length === 4
    && linked.links.every((link: { status: string }) => link.status === 'verified')
    && linked.steps[2].result.format === 'typehtml-form-diff/3' && linked.steps[3].result.format === 'typehtml-form-diff/2',
    'installed verify/2 did not link both generated and compared contracts to both captured states');
  checks.push(`standalone rich ${runtime}: installed verify/2 links primary and secondary contracts to both captured states`);
  checks.push(`standalone rich ${runtime}: installed verify/2 comparison v3 opt-in with v2 default`);

  const stepIds = ['greeting', 'preview'] as const;
  const namedConfig = {
    ...verifyConfig, format: 'typehtml-verify/3',
    generation: verifyConfig.generation.map((step, index) => ({ ...step, id: stepIds[index] })).reverse(),
    comparisons: verifyConfig.comparisons.map((step, index) => ({ ...step, id: stepIds[index] })),
    contracts: actionIds.map((actionId, index) => ({
      generation: stepIds[index], comparison: stepIds[index], actions: requiredActionEvidence.filter((action) => action.actionId === actionId),
    })),
  };
  await writeFile(join(directory, 'verify.json'), JSON.stringify(namedConfig));
  const named = JSON.parse(await run('installed named CI contract links', verifyCommand, directory));
  expect(named.format === 'typehtml-verify-report/3' && named.exitCode === 0 && named.links.length === 4
    && named.links.every(({ status, generation, comparison, actionId }: Record<string, string>) =>
      status === 'verified' && generation === comparison && generation === stepIds[actionIds.indexOf(actionId!)])
    && named.steps.slice(0, 4).map(({ id }: { id: string }) => id).join(',') === 'preview,greeting,greeting,preview',
  'installed verify/3 did not resolve stable IDs from reordered steps');
  checks.push(`standalone rich ${runtime}: installed verify/3 keeps links stable across reordered steps`);

  const baseline = JSON.parse(await readFile(join(directory, 'baseline-form.json'), 'utf8'));
  await writeFile(join(directory, 'workspace-baseline.json'), JSON.stringify({ ...baseline, id: 'greeting.previous' }));
  await writeFile(join(directory, 'workspace-app.json'), JSON.stringify({
    ...namedConfig, comparisons: namedConfig.comparisons.map((step, index) => index === 0
      ? { ...step, before: 'workspace-baseline.json', profile: 'v5', failOn: 'breaking' }
      : step),
  }));
  await writeFile(join(directory, 'verify.workspace.json'), JSON.stringify({
    format: 'typehtml-verify-workspace/1', projects: [
      { id: 'diagnostic', root: '.', config: 'workspace-app.json' },
      { id: 'legacy', root: '.', config: 'verify.json' },
    ],
  }));
  const workspace = JSON.parse(await run('installed workspace verification', [runtime === 'bun' ? bun : node!, cli,
    'verify', '--workspace', 'verify.workspace.json'], directory));
  expect(workspace.format === 'typehtml-verify-workspace-report/1' && workspace.exitCode === 0
    && workspace.projects.map(({ id }: { id: string }) => id).join(',') === 'diagnostic,legacy'
    && workspace.projects[0]?.report.steps[2]?.result.format === 'typehtml-form-diff/5'
    && workspace.projects[0]?.report.steps[2]?.result.changes[0]?.replay.reason === 'out-of-scope'
    && workspace.projects[1]?.report.steps[2]?.result.format === 'typehtml-form-diff/2',
  'installed workspace report did not preserve project order and nested compare profiles');
  const risk = JSON.parse(await run('installed v5 compare risk gate', [runtime === 'bun' ? bun : node!, cli,
    'compare', '--before', 'workspace-baseline.json', '--after', 'form.json', '--format', 'v5', '--fail-on', 'any-risk'],
  directory, 90_000, 1));
  expect(risk.format === 'typehtml-form-diff/5' && risk.status === 'unknown' &&
    risk.changes[0]?.replay.reason === 'out-of-scope', 'installed v5 comparison did not return its unknown reason and any-risk exit');
  checks.push(`standalone rich ${runtime}: installed workspace verification and v5 replay diagnostics`);

  const workspaceAppPath = join(directory, 'workspace-app.json');
  const workspaceApp = JSON.parse(await readFile(workspaceAppPath, 'utf8'));
  workspaceApp.comparisons[0].failOn = 'any-risk';
  await writeFile(workspaceAppPath, JSON.stringify(workspaceApp));
  const summary = await run('installed verify text summary', [runtime === 'bun' ? bun : node!, cli,
    'verify', '--workspace', 'verify.workspace.json', '--format', 'text'], directory, 90_000, 1);
  expect(summary.startsWith('Verify workspace — failed (exit 1)\nproject "diagnostic" — failed (exit 1)\n')
    && summary.includes('comparison "greeting" — failed (exit 1)')
    && summary.includes('"/id" — wire unknown, decoded shape unchanged, replay out-of-scope')
    && summary.endsWith('project "legacy" — passed (exit 0)'), 'installed summary lost project identity, named step or replay reason');
  checks.push(`standalone rich ${runtime}: installed text summary preserves app and comparison failure details`);

  const portable = await installed.writeRenderedCollection(collection, {
    root: directory, directory: join(directory, 'portable-capture'), inputs: config.inputs, verifyEvidence: true, portable: true,
  });
  const moved = join(directory, 'relocated evidence');
  await mkdir(moved);
  await cp(dirname(portable.configPath), join(moved, 'portable-capture'), { recursive: true });
  for (const [source, generated] of forms) {
    await cp(join(directory, generated), join(moved, generated), { recursive: true });
    for (const file of [source, `baseline-${source}`]) await copyFile(join(directory, file), join(moved, file));
  }
  const movedConfig = join(moved, 'verify.json');
  await writeFile(movedConfig, JSON.stringify({ ...namedConfig, doctor: { ...namedConfig.doctor, config: 'portable-capture/doctor.config.json' } }));
  const movedReport = JSON.parse(await run('installed verify on a relocated bundle', [runtime === 'bun' ? bun : node!, cli,
    'verify', '--config', movedConfig], directory));
  expect(portable.config.root === '..' && portable.config.rootRelativeTo === 'config'
    && movedReport.exitCode === 0 && movedReport.links.length === 4
    && movedReport.links.every(({ status }: { status: string }) => status === 'verified'), 'installed verify did not link relocated capture evidence');
  checks.push(`standalone rich ${runtime}: installed verify links portable capture from a different root`);
}

async function checkStarterVerify(directory: string, runtime: 'bun' | 'node', cli: string): Promise<void> {
  const verify = runtime === 'bun' ? [bun, 'run', '--silent', 'verify'] : [node!, 'build/verify.js'];
  const result = JSON.parse(await run('standalone verify script', verify, directory));
  const suite = result.steps.at(-1);
  expect(result.exitCode === 0 && result.format === 'typehtml-verify-report/3'
    && result.links.length === 8 && result.links.every(({ status }: { status: string }) => status === 'verified')
    && suite?.kind === 'submission-suite' && suite.result.status === 'verified'
    && JSON.stringify(suite.result.scenarios.map(({ id }: { id: string }) => id)) === '["final","preview"]'
    && JSON.stringify(result.steps.slice(0, 4).map(({ id }: { id: string }) => id)) === '["generated","generated-preview","generated","generated-preview"]'
    && result.steps.filter(({ kind }: { kind: string }) => kind === 'comparison').every(({ result }: { result: { format: string } }) =>
      result.format === 'typehtml-form-diff/4'), 'starter verify did not link the scenarios and select v4');

  const manifest = JSON.parse(await readFile(join(directory, 'form.json'), 'utf8'));
  const tight = join(directory, 'tight.form.json');
  await writeFile(tight, JSON.stringify({ ...manifest, limits: { maxBytes: 45 } }));
  const narrowed = JSON.parse(await run('installed compare replay', [runtime === 'bun' ? bun : node!, cli,
    'compare', '--before', 'form.json', '--after', tight, '--format', 'v4', '--fail-on', 'breaking'], directory, 90_000, 1));
  const witness = narrowed.changes[0]?.transportWitness;
  expect(narrowed.format === 'typehtml-form-diff/4' && witness?.before === 'accepted' && witness.after.code === 'BODY_TOO_LARGE'
    && witness.bodyBytes === 46 && /^[a-f0-9]{64}$/.test(witness.bodySha256), 'installed v4 comparison did not replay the URL-encoded limit');
  checks.push(`standalone rich ${runtime} verify: v4 real transport replay and breaking exit code`);

  const baselinePath = join(directory, 'baselines', 'preview.form.json');
  const baseline = await readFile(baselinePath, 'utf8');
  const oldForm = JSON.parse(baseline);
  oldForm.fields.quantity.maximum = 21;
  const accepted = JSON.stringify(oldForm);
  try {
    await writeFile(baselinePath, accepted);
    const blocked = JSON.parse(await run('starter verify with incompatible baseline', verify, directory, 90_000, 1));
    expect(blocked.steps.some(({ kind, result }: { kind: string; result: { status?: string } }) =>
      kind === 'comparison' && result.status === 'breaking'), 'starter verify did not reject wire breakage');
    expect(await readFile(baselinePath, 'utf8') === accepted, 'starter verify changed the baseline');
  } finally { await writeFile(baselinePath, baseline); }

  const outputPath = join(directory, 'generated-preview', 'form-definition.ts');
  const output = await readFile(outputPath, 'utf8');
  const stale = output + '\n// stale generated text\n';
  try {
    await writeFile(outputPath, stale);
    const blocked = JSON.parse(await run('starter verify with stale generation', verify, directory, 90_000, 1));
    expect(blocked.steps.some(({ kind, result }: { kind: string; result: { status?: string } }) =>
      kind === 'generation' && result.status === 'stale'), 'starter verify did not reject stale generation');
    expect(await readFile(outputPath, 'utf8') === stale, 'starter verify regenerated output');
  } finally { await writeFile(outputPath, output); }
  expect(!(await readdir(directory)).some((name) => name.startsWith('.typehtml-verify-')), 'starter verify left temporary evidence behind');
  checks.push(`standalone rich ${runtime} verify: linked final and preview scenarios, baseline gate, stale generation and temporary cleanup`);
}

async function starter(directory: string, installedCli: string, runtime: 'node' | 'bun', profile: 'plain' | 'rich' = 'plain'): Promise<void> {
  const rich = profile === 'rich';
  const manager = rich ? 'bun' : 'npm';
  const created = JSON.parse(await run('installed CLI init', [node!, installedCli, 'init', directory, '--package-manager', manager, '--runtime', runtime, '--package-source', artifact, ...(rich ? ['--profile', profile, '--with-scenarios'] : [])], dirname(directory)));
  expect(created.status === 'created', 'installed init did not create the starter');
  const appPackagePath = join(directory, 'package.json');
  const appPackage = JSON.parse(await readFile(appPackagePath, 'utf8'));
  expect(appPackage.dependencies['@0disoft/typehtml'] === 'file:./vendor/typehtml.tgz', 'starter local dependency was not written automatically');
  const install = rich ? [bun, 'install', '--ignore-scripts'] : [...npm, 'install', '--ignore-scripts', '--no-audit', '--no-fund'];
  await run(`starter fresh ${manager} install`, install, directory, 300_000);
  const cli = join(directory, 'node_modules/@0disoft/typehtml/dist/cli.js');
  const manifests = rich ? [['form.json', 'generated'], ['preview.form.json', 'generated-preview']] : [['form.json', 'generated']];
  for (const [manifestPath, output] of manifests) {
    const generate = ['generate', '--form', manifestPath!, '--out-dir', output!, '--root', '.'];
    expect(JSON.parse(await run('starter Node generate', [node!, cli, ...generate], directory)).status === 'written', 'starter generation failed');
    expect(JSON.parse(await run('starter Node generate check', [node!, cli, ...generate, '--check'], directory)).status === 'current', 'starter generation is stale');
  }
  const report = JSON.parse(await run('starter Node Doctor', [node!, cli, 'doctor', '--config', 'doctor.config.json'], directory));
  expect(report.exitCode === 0 && report.scope.paths === (rich ? 2 : 1) && (rich
    ? report.findings.every((finding: { severity: string; analysisStatus: string }) => finding.severity === 'info' && finding.analysisStatus === 'unknown')
    : report.findings.length === 0), 'starter Doctor did not verify its form');
  checks.push(`standalone ${profile} init: Node generation/check, source hashes, Doctor ${rich ? 2 : 1} native paths`);
  await writeFile(join(directory, 'catalog.config.json'), JSON.stringify({ format: `typehtml-catalog/${rich ? '2' : '1'}`, forms: ['form.json'] }));
  const catalog = JSON.parse(await run('installed Node static catalog', [node!, cli, 'catalog', '--config', 'catalog.config.json', '--out-dir', 'form catalog'], directory));
  expect(catalog.forms === 1 && catalog.status === 'written', 'installed static catalog failed');
  expect((await readFile(join(directory, 'form catalog', 'index.html'), 'utf8')).includes('greeting.create'), 'installed catalog HTML missing form');
  checks.push('installed Node catalog CLI: static JSON manifest to read-only HTML and JSON');
  const sarif = JSON.parse(await run('installed Node Doctor SARIF', [node!, cli, 'doctor', '--config', 'doctor.config.json', '--format', 'sarif'], directory));
  expect(sarif.version === '2.1.0' && sarif.runs.length === 1, 'installed Doctor SARIF mismatch');
  if (runtime === 'node') await run('Node starter ESM build', [...(rich ? [bun] : npm), 'run', 'build'], directory);
  if (rich) await checkStarterVerify(directory, runtime, cli);
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const server = Bun.spawn(runtime === 'bun' ? [bun, 'server.ts'] : [node!, 'build/server.js'], {
    cwd: directory, env: { ...process.env, PORT: String(port), ALLOWED_ORIGIN: origin },
    stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  });
  const stdout = new Response(server.stdout).text();
  const stderr = new Response(server.stderr).text();
  const deadline = setTimeout(() => server.kill('SIGKILL'), 60_000);
  let captured: { initial: Response; invalid: Response } | undefined;
  try {
    let start: Response | undefined;
    const until = performance.now() + 30_000;
    while (performance.now() < until) {
      if (server.exitCode !== null) throw new Error('starter server exited before listening');
      try { start = await fetch(origin, { signal: AbortSignal.timeout(1000) }); break; } catch { await Bun.sleep(50); }
    }
    expect(start?.status === 200, `starter server readiness failed (${start?.status ?? 'no HTTP response'})`);
    const initialCapture = rich ? start.clone() : undefined;
    const body = await start.text();
    const cookie = start.headers.get('set-cookie')?.split(';')[0];
    const csrf = body.match(/name="_bc_csrf" value="([^"]+)"/)?.[1];
    expect(cookie && csrf, 'starter did not issue its local session and CSRF token');
    const submit = (quantity: string, name = 'Ada', path = '/greet') => fetch(origin + path, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(2000),
      headers: { Cookie: cookie, Origin: origin, Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _bc_csrf: csrf, [rich ? 'contact.name' : 'name']: name, quantity }),
    });
    const invalid = await submit('21');
    expect(invalid.status === 422 && (await invalid.text()).includes('value="21"'), 'starter did not return a preserving 422');
    if (rich) {
      const refinement = await submit('2', '   ', '/preview');
      const invalidCapture = refinement.clone();
      const markup = await refinement.text();
      expect(refinement.status === 422 && markup.includes('name="contact.name"') && markup.includes('value="   "')
        && markup.includes('Enter a name') && markup.includes('autofocus') && markup.includes('formaction="/preview"')
        && markup.includes('action="/greet"'), 'rich starter did not preserve the shared view in its secondary 422');
      const corrected = await submit('2', 'Ada', '/preview');
      const redirect = corrected.headers.get('location');
      expect(corrected.status === 303 && redirect !== null && new URL(redirect, origin).searchParams.get('preview') === '1', 'rich starter did not complete the corrected secondary action');
      checks.push(`standalone rich ${runtime} secondary action: shared 422 and corrected 303`);
      captured = { initial: initialCapture!, invalid: invalidCapture };
    }
    const valid = await submit('2');
    const location = valid.headers.get('location');
    expect(valid.status === 303 && location !== null && location.startsWith('/thanks?'), 'starter did not redirect after success');
    const receipt = await fetch(new URL(location, origin), { headers: { Cookie: cookie }, signal: AbortSignal.timeout(2000) });
    const receiptBody = await receipt.text();
    expect(receipt.status === 200 && receiptBody.includes('Hello Ada! Quantity: 2') && !receiptBody.includes('not public'), 'starter public receipt mismatch');
    checks.push(`standalone ${profile} ${runtime} HTTP: GET200, invalid422/raw preservation, valid303, public receipt200`);
  } finally {
    clearTimeout(deadline);
    if (server.exitCode === null) server.kill('SIGTERM');
    const force = setTimeout(() => { if (server.exitCode === null) server.kill('SIGKILL'); }, 2000);
    await server.exited;
    clearTimeout(force);
    const output = (await stdout) + (await stderr);
    if (output.includes('error:')) process.stderr.write(output.slice(-4000));
  }
  if (captured !== undefined) await checkCapturedStarter(directory, cli, runtime, origin, captured.initial, captured.invalid);
}

async function checkCanonicalFastStarter(directory: string, installedCli: string, runtime: 'node' | 'bun', shared = false): Promise<void> {
  const manager = runtime === 'node' ? 'npm' : 'bun';
  const command = manager === 'npm' ? npm : [bun];
  const created = JSON.parse(await run('installed CLI canonical init', [node!, installedCli, 'init', directory,
    '--profile', 'contract', shared ? '--with-verification-plan' : '--with-verify', '--runtime', runtime, '--package-manager', manager, '--package-source', artifact], dirname(directory)));
  expect(created.status === 'created', 'installed init did not create the canonical starter');
  await run(`canonical starter ${manager} install`, [...command, 'install', '--ignore-scripts',
    ...(manager === 'npm' ? ['--no-audit', '--no-fund'] : [])], directory, 300_000);
  const modules = await readdir(join(directory, 'node_modules'));
  expect(!modules.includes('playwright') && !modules.includes('esbuild'), 'browser dependencies were installed for verify:fast');
  await run('canonical starter generate', [...command, 'run', 'generate'], directory);
  const verify = [...command, 'run', 'verify:fast'];
  const output = await run('canonical starter verify:fast', verify, directory);
  if (shared) expect(output.split('typehtml-form-diff/6').length === 3, 'expected a v6 comparison for each action');
  const line = output.split(/\r?\n/).find(item => item.startsWith('{"format":"typehtml-submission-fixture/3"'));
  expect(line, 'verify:fast did not emit a submission report');
  const report = JSON.parse(line);
  expect(report.status === 'passed' && report.scenarios.length === 2 &&
    report.scenarios[0]?.id === 'send-greeting' && report.scenarios[1]?.id === 'preview-greeting', 'verify:fast did not exercise both canonical actions');
  for (const scenario of report.scenarios) {
    expect(scenario.status === 'passed' && scenario.steps.map((step: { httpStatus: number }) => step.httpStatus).join(',') === '200,422,303',
      `verify:fast missed the expected responses for ${scenario.id}`);
  }

  const generatedPath = join(directory, 'generated/form-definition.ts');
  const stale = await readFile(generatedPath, 'utf8') + '\n// stale\n';
  await writeFile(generatedPath, stale);
  await run('canonical verify:fast rejects stale generation', verify, directory, 90_000, 1);
  expect(await readFile(generatedPath, 'utf8') === stale, 'verify:fast rewrote stale generated output');
  await run('canonical starter restore generation', [...command, 'run', 'generate'], directory);

  const appPath = join(directory, 'app.ts');
  const app = await readFile(appPath, 'utf8');
  const altered = app.replace(" + (isPreview ? '&preview=1' : '')", '');
  expect(app !== altered, 'canonical preview regression probe did not change the app');
  await writeFile(appPath, altered);
  await run('canonical verify:fast rejects the wrong preview redirect', verify, directory, 90_000, 1);
  expect(!(await readdir(directory)).some(name => name.startsWith('.typehtml-verify-')), 'verify:fast left temporary evidence behind');
  checks.push(`standalone canonical ${runtime}${shared ? " shared plan" : ""} verify:fast: both native actions, Doctor coverage, stale output and redirect regression`);
}

async function cleanup(directory: string, parent: string): Promise<void> {
  const candidate = resolve(directory);
  const same = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (!same(dirname(candidate), resolve(parent)) || !basename(candidate).startsWith('typehtml-package-smoke-')) throw new Error('refusing cleanup outside the dedicated smoke fixture');
  const info = await lstat(candidate);
  if (!info.isDirectory() || info.isSymbolicLink() || !same(await realpath(candidate), candidate)) throw new Error('smoke fixture cleanup target changed');
  await rm(candidate, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

async function main(): Promise<void> {
  let fixture: string | undefined;
  let fixtureParent: string | undefined;
  let failure: unknown;
  let cleanupError: string | undefined;
  let artifactSha256: string | null = null;
  const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  try {
    expect(node !== null, 'Node.js is required for the portable package smoke test');
    expect(npmExecutable !== null, 'npm is required for the fresh npm consumer');
    expect(!args.some((argument) => argument !== '--pack') && args.length <= 1, 'usage: bun run package:smoke [--pack]');
    expect(!archiveOverride || !args.includes('--pack'), 'TYPEHTML_SMOKE_ARCHIVE requires an existing archive');
    if (args.includes('--pack')) await run('package pack', [bun, 'run', 'pack'], root);
    artifactSha256 = hash(await readFile(artifact));
    expect(process.env.TYPEHTML_SMOKE_SHA256 === undefined || artifactSha256 === process.env.TYPEHTML_SMOKE_SHA256,
      'package smoke archive SHA-256 differs from the build artifact');
    fixtureParent = await realpath(tmpdir());
    fixture = await mkdtemp(join(fixtureParent, 'typehtml-package-smoke-'));
    const npmConsumer = join(fixture, 'npm-consumer');
    await consumer(npmConsumer, 'npm');
    await consumer(join(fixture, 'bun-consumer'), 'bun');
    for (const runtime of ['bun', 'node'] as const) await starter(join(fixture, `${runtime} starter app`), join(npmConsumer, 'node_modules/@0disoft/typehtml/dist/cli.js'), runtime);
    for (const runtime of ['bun', 'node'] as const) await starter(join(fixture, `${runtime} rich starter`), join(npmConsumer, 'node_modules/@0disoft/typehtml/dist/cli.js'), runtime, 'rich');
    for (const runtime of ['bun', 'node'] as const) await checkCanonicalFastStarter(join(fixture, `${runtime} canonical starter`), join(npmConsumer, 'node_modules/@0disoft/typehtml/dist/cli.js'), runtime);
    for (const runtime of ['bun', 'node'] as const) await checkCanonicalFastStarter(join(fixture, `${runtime} planned starter`), join(npmConsumer, 'node_modules/@0disoft/typehtml/dist/cli.js'), runtime, true);
    expect(hash(await readFile(artifact)) === artifactSha256, 'tarball changed while package smoke was running');
  } catch (error) {
    failure = error;
  } finally {
    if (fixture !== undefined && fixtureParent !== undefined) {
      try { await cleanup(fixture, fixtureParent); } catch (error) {
        failure = failure ?? error;
        cleanupError = `${fixture}: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
  }
  process.stdout.write(`${JSON.stringify({
    format: 'typehtml-package-smoke/1', status: failure === undefined ? 'passed' : 'failed',
    package: `${manifest.name}@${manifest.version}`, artifact, sha256: artifactSha256,
    checks, ...(failure === undefined ? {} : { error: failure instanceof Error ? failure.message : String(failure) }),
    ...(cleanupError === undefined ? {} : { cleanupError }),
  }, null, 2)}\n`);
  if (failure !== undefined) process.exitCode = 1;
}

const PORTABLE_PROBE = `import { defineForm, createFormHandler } from '@0disoft/typehtml/v1';
import * as contract from '@0disoft/typehtml/contract';
import * as doctor from '@0disoft/typehtml/doctor';
import * as runtime from '@0disoft/typehtml/runtime';
if (typeof contract.decodeStrictJson !== 'function' || typeof doctor.runDoctor !== 'function' || typeof runtime.readUrlEncodedForm !== 'function') throw new Error('portable subpath export missing');
const form = defineForm({ id: 'sample.submit', path: '/submit', input: { type: 'object', additionalProperties: false, required: ['name', 'quantity'], properties: { name: { type: 'string', minLength: 1, maxLength: 80 }, quantity: { type: 'integer', minimum: 1, maximum: 20 } } }, output: { type: 'object', additionalProperties: false, required: ['message'], properties: { message: { type: 'string', maxLength: 200 } } } });
let executions = 0;
const csrf = crypto.randomUUID();
const handler = createFormHandler(form, { allowedOrigins: ['https://consumer.invalid'], authenticate: () => ({ subject: 'test' }), csrfToken: () => csrf, authorize: () => true, execute: ({ input }) => { executions++; return { message: input.name + input.quantity, privateNote: 'not public' }; }, project: (result) => ({ message: result.message }), success: () => ({ location: '/receipt' }) });
const request = (quantity, token = csrf) => new Request('https://consumer.invalid/submit', { method: 'POST', headers: { Origin: 'https://consumer.invalid', Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _bc_csrf: token, name: 'Ada', quantity }) });
const success = await handler(request('2'));
const invalid = await handler(request('21'));
const rejected = await handler(request('2', 'wrong'));
if (success.headers.get('location') !== '/receipt') throw new Error('invalid success location');
console.log(JSON.stringify({ success: success.status, invalid: invalid.status, csrf: rejected.status, executions }));
`;

const REFERENCE_PROBE = `if (!process.versions.bun) {
  try { await import('@0disoft/typehtml/reference/order'); throw new Error('reference unexpectedly imported on Node'); }
  catch (error) { if (!String(error).includes('requires Bun')) throw error; }
  try { await import('@0disoft/typehtml/sqlite/idempotency'); throw new Error('SQLite unexpectedly imported on Node'); }
  catch (error) { if (!String(error).includes('requires Bun')) throw error; console.log(JSON.stringify({ unsupported: true })); }
} else {
  const { loadReferenceOrderContract, SqliteOrderStore } = await import('@0disoft/typehtml/reference/order');
  const loaded = await loadReferenceOrderContract();
  if (loaded.contract.id !== 'orders.createDraft') throw new Error('bundled reference contract unavailable');
  const store = new SqliteOrderStore(':memory:');
  try {
    const { SqliteIdempotencyStore } = await import('@0disoft/typehtml/sqlite/idempotency');
    const { createIdempotencyKey, idempotencyDigest } = await import('@0disoft/typehtml/v1');
    const idempotency = new SqliteIdempotencyStore(':memory:');
    try {
      let effects = 0;
      const operation = { scope:'consumer',key:createIdempotencyKey(),inputDigest:idempotencyDigest({}),authorize:()=>true,execute:()=>{effects++;return {ok:true}} };
      idempotency.executeAtomic(operation);
      if (!idempotency.executeAtomic(operation).replayed || effects !== 1) throw new Error('SQLite replay failed');
      console.log(JSON.stringify({ intents: store.countIntents() }));
    } finally { idempotency.close(); }
  } finally { store.close(); }
}
`;

const EXTENDED_PROBE = `import { createServer } from 'node:http';
import { defineSchemaForm, createSchemaFormHandler, createSignedCsrf, InMemoryIdempotencyStore, createIdempotencyKey, executeIdempotent, idempotencyDigest, getSchemaFieldProps, createFormState } from '@0disoft/typehtml/v1';
import { toHono, toAstro, toReactRouter, toSvelteKit } from '@0disoft/typehtml/adapters/web';
import { toNodeListener, toExpress, createFastifyRoute } from '@0disoft/typehtml/adapters/node';
const origin='https://consumer.invalid';
const identity={'~standard':{version:1,vendor:'consumer',validate:(value)=>({value})}};
const form=defineSchemaForm({id:'consumer.rich',path:'/submit',protocol:{requestKey:'required'},fields:{'person.name':{type:'string',required:true,minLength:1},tags:{type:'array',items:{type:'string'},maxItems:3},accepted:{type:'boolean'},count:{type:'integer',minimum:1}},input:identity,output:identity});
const csrf=createSignedCsrf({secret:new Uint8Array(32).fill(9)});
const store=new InMemoryIdempotencyStore();const key=createIdempotencyKey();let effects=0;
const handle=createSchemaFormHandler(form,{allowedOrigins:[origin],authenticate:()=>({id:'p'}),csrfToken:()=>csrf.issue('p'),verifyCsrf:({token})=>csrf.verify(token,'p'),authorize:()=>true,execute:async({input,requestKey,request})=>(await executeIdempotent({store,scope:'p:rich',key:requestKey,inputDigest:idempotencyDigest(input),authorize:()=>true,signal:request.signal,execute:()=>{effects++;if(input.person.name!=='Ada'||input.tags.join(',')!=='b,a,b'||input.accepted!==false)throw new Error('decode mismatch');return {message:'ok'}}})).value,project:(value)=>value,success:()=>({location:'/done'})});
const body=(count='2')=>new URLSearchParams([['_bc_csrf',csrf.issue('p')],['_bc_request',key],['person.name','Ada'],['tags','b'],['tags','a'],['tags','b'],['count',count]]);
const request=(count)=>new Request(origin+'/submit',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:body(count)});
if((await handle(request('0'))).status!==422)throw new Error('missing 422');
for(const adapter of [toAstro(handle),toReactRouter(handle),toSvelteKit(handle)])if((await adapter({request:request('2')})).status!==303)throw new Error('web adapter');
if((await toHono(handle)({req:{raw:request('2')}})).status!==303||effects!==1)throw new Error('replay');
if(typeof toExpress!=='function'||typeof createFastifyRoute!=='function')throw new Error('node exports');
if(!getSchemaFieldProps(form,'person.name',{state:createFormState({},[])}).required)throw new Error('props');
const outputTransform={'~standard':{version:1,vendor:'consumer',validate:(value)=>typeof value?.count==='string'?{value:{count:Number(value.count)}}:{issues:[{message:'expected projected string count'}]}}};
const transformed=defineSchemaForm({id:'consumer.transformed',path:'/transformed',fields:{name:{type:'string'}},input:identity,output:outputTransform});
const transformedHandler=createSchemaFormHandler(transformed,{allowedOrigins:[origin],authenticate:()=>({}),csrfToken:()=>'token',authorize:()=>true,execute:()=>({count:'2'}),project:(value)=>value,success:(output)=>({location:'/done?count='+output.count.toFixed(0)})});
const transformedResponse=await transformedHandler(new Request(origin+'/transformed',{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:'_bc_csrf=token&name=Ada'}));
if(transformedResponse.status!==303||transformedResponse.headers.get('location')!=='/done?count=2')throw new Error('output transformation mismatch');
const server=createServer(toNodeListener(handle,{origin}));
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
try{const port=server.address().port;const response=await fetch('http://127.0.0.1:'+port+'/submit',{method:'POST',redirect:'manual',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:body(),signal:AbortSignal.timeout(5000)});if(response.status!==303||effects!==1)throw new Error('Node socket integration');await response.arrayBuffer();}
finally{server.closeAllConnections?.();await new Promise((resolve,reject)=>server.close((error)=>error?reject(error):resolve()));}
console.log(JSON.stringify({passed:true}));
`;

const DEVELOPER_PROBE = `import assert from 'node:assert/strict';
import { defineForm, createFormHandler, defineSchemaForm, createFormHelpers, createFormMessages, createFormState, resolveFormLocale } from '@0disoft/typehtml/v1';
import { createFormRequest, createFormTestClient } from '@0disoft/typehtml/testing';
import { createFormCatalog, renderFormCatalog, serializeFormCatalog } from '@0disoft/typehtml/catalog';
const schema={type:'object',additionalProperties:false,required:['name'],properties:{name:{type:'string',minLength:1,maxLength:3}}};
const form=defineForm({id:'developer.submit',path:'/developer',input:schema,output:schema});
const helper=createFormHelpers(form);assert.equal(helper.field('name').name,'name');assert.equal(helper.form().action,'/developer');assert.throws(()=>helper.field('typo'));
let effects=0;
const handler=createFormHandler(form,{allowedOrigins:['https://typehtml.test'],authenticate:()=>({}),csrfToken:()=>'explicit-token',authorize:()=>true,execute:({input})=>{effects++;return input},project:(value)=>value,success:()=>({location:'/done'})});
const client=createFormTestClient(form,handler);
assert.equal((await client.submit({csrfToken:'explicit-token',entries:[['name','Ada']]})).status,303);
assert.equal((await client.submit({csrfToken:'wrong',entries:[['name','Ada']]})).status,403);
assert.equal((await client.submit({csrfToken:'explicit-token',entries:[['name','Ada'],['name','Ada']]})).status,400);
const invalid=await client.submit({csrfToken:'explicit-token',entries:[['name','Long'] ]});assert.equal(invalid.status,422);assert.match(await invalid.text(),/Long/);assert.equal(effects,1);
assert.equal(new URL(createFormRequest(form).url).pathname,'/developer');
const raw=createFormRequest(form,{rawBody:'name=%ZZ&note=한글😀'});assert.equal(raw.headers.get('content-type'),null);assert.equal(await raw.text(),'name=%ZZ&note=한글😀');
const messages=createFormMessages('ko',{fields:form.input.schema.properties,labels:{name:'이름'}});
const state=createFormState({name:'Long'},[{field:'name',code:'MAX_LENGTH',message:'original'}],{locale:'ko',messages});assert.match(state.fieldErrors.name[0],/3/);assert.equal(resolveFormLocale({supportedLocales:['en','ko'],fallbackLocale:'en',acceptLanguage:'ko-KR, en;q=0.8'}),'ko');
const identity={'~standard':{version:1,vendor:'not-exported',validate:(value)=>({value})}};
const rich=defineSchemaForm({id:'developer.rich',path:'/rich',fields:{'user.name':{type:'string'},tags:{type:'array',items:{type:'string'}}},input:identity,output:identity});
assert.equal(createFormHelpers(rich).name('user.name'),'user.name');
const catalog=createFormCatalog([form,rich],{title:'Developer <catalog>'});assert.equal(catalog.forms.length,2);assert.equal(catalog.forms[1].validation,'standard-schema-not-statically-analyzed');assert.ok(!serializeFormCatalog(catalog).includes('not-exported'));assert.match(renderFormCatalog(catalog),/Developer &lt;catalog&gt;/);
console.log(JSON.stringify({passed:true}));
`;

const TYPE_PROBE = `import { defineFormContract, bindContractAction, type DecodedContractInputWithUploads, type UploadedFile, defineForm, createFormHandler, defineNativeFormView, defineWireForm, bindTypedSchemaForm, bindSchemaForm, type InferInput } from '@0disoft/typehtml/v1';
import { createFormHelpers, createFormMessages, resolveFormLocale } from '@0disoft/typehtml/v1';
import { createFormRequest, createFormTestClient, runFormSubmissionFixture, trackFixtureUploads, writeFormSubmissionFixture } from '@0disoft/typehtml/testing';
import { createFormCatalog, renderFormCatalog } from '@0disoft/typehtml/catalog';
import { defineSchemaForm, createSchemaFormHandler, type StandardSchemaV1, type SchemaFormInput } from '@0disoft/typehtml/v1';
import { toHono, toAstro } from '@0disoft/typehtml/adapters/web';
import { collectRenderedHtml, doctorToSarif, runDoctorLanguageServer } from '@0disoft/typehtml/doctor';
const uploads = defineFormContract({ format: 'typehtml-form/2', formId: 'purchase', primaryActionId: 'submit',
  actions: { submit: { label: 'Submit', path: '/submit', output: 'opaque' } },
  fields: { 'order.qty': { type: 'integer', required: true } }, multipart: {},
  uploads: { 'order.files': { multiple: true, minFiles: 2 }, cover: {} },
});
type Purchase = DecodedContractInputWithUploads<typeof uploads>;
function verifyUploadTypes(input: Purchase) {
  const pair: readonly [UploadedFile, UploadedFile, ...UploadedFile[]] = input.order.files;
  // @ts-expect-error an optional single upload may be absent
  const cover: UploadedFile = input.cover;
  // @ts-expect-error the file list cannot be mutated
  input.order.files.push(pair[0]);
  // @ts-expect-error the declaration guarantees two files
  const missing: Purchase['order']['files'] = [pair[0]];
  return { name: pair[1].name, qty: input.order.qty.toFixed() };
}
void collectRenderedHtml;void doctorToSarif;void runDoctorLanguageServer;
const schema: StandardSchemaV1<unknown,{name:string}> = {'~standard':{version:1,vendor:'consumer',validate:(value)=>({value:value as {name:string}})}};
const purchase = bindContractAction(uploads, 'submit', {
  inferUploads: true, validateDecoded: input => ({ value: verifyUploadTypes(input) }), output: schema,
});
const qty: SchemaFormInput<typeof purchase>['qty'] = '2';
const rich=defineSchemaForm({id:'typed.rich',path:'/rich',fields:{name:{type:'string',required:true}},input:schema,output:schema});
const wire=defineWireForm({id:'typed.bound',path:'/bound',fields:{name:{type:'string'}},multipart:{},uploads:{receipt:{}},collections:{items:{maxItems:2,rowKey:'rowId',fields:{rowId:{type:'string',required:true,minLength:1,maxLength:40},quantity:{type:'integer'}}}}});
const boundHelpers=createFormHelpers(bindTypedSchemaForm(wire,{input:schema,output:schema}));
boundHelpers.field('receipt');boundHelpers.row('items',0,'a').field('quantity');
defineNativeFormView(bindTypedSchemaForm(wire,{input:schema,output:schema}),{collectionRows:()=>({items:[{key:'a',value:{quantity:'4'}}]})});
createFormRequest(wire,{multipart:new FormData()});void runFormSubmissionFixture;void trackFixtureUploads;void writeFormSubmissionFixture;
// @ts-expect-error undeclared upload names must fail
boundHelpers.field('reciept');
// @ts-expect-error undeclared row members must fail
boundHelpers.row('items',0,'a').field('quanity');
createFormHelpers(bindSchemaForm(wire,{input:schema,output:schema})).name('legacy-dynamic-name');
const richValue: SchemaFormInput<typeof rich>={name:'Ada'};
// @ts-expect-error vendor schema output inference must remain precise
const badRich: SchemaFormInput<typeof rich>={name:2};
const richHandler=createSchemaFormHandler(rich,{allowedOrigins:['https://consumer.invalid'],authenticate:()=>({id:'p'}),csrfToken:()=>'token',authorize:({input})=>input.name.length>0,execute:({input})=>input,project:(input)=>input,success:()=>({location:'/done'})});
createFormHelpers(rich).field('name');
// @ts-expect-error undeclared wire names must fail in installed declarations
createFormHelpers(rich).field('typo');
const client=createFormTestClient(rich,richHandler);void client;void createFormRequest;
const catalog=createFormCatalog([rich]);renderFormCatalog(catalog);
createFormMessages('ko',{fields:rich.fields});resolveFormLocale({supportedLocales:['en','ko'],fallbackLocale:'en'});
toHono(richHandler);toAstro(richHandler);void richValue;
const outputTransform: StandardSchemaV1<{count:string},{count:number}>={'~standard':{version:1,vendor:'consumer',validate:(value)=>({value:{count:Number((value as {count:string}).count)}})}};
const transformed=defineSchemaForm({id:'typed.transform',path:'/transform',fields:{name:{type:'string'}},input:schema,output:outputTransform});
createSchemaFormHandler(transformed,{allowedOrigins:['https://consumer.invalid'],authenticate:()=>({}),csrfToken:()=>'token',authorize:()=>true,execute:()=>({count:'2'}),project:(value)=>value,success:({count})=>({location:'/done?count='+count.toFixed(0)})});
const form = defineForm({ id: 'typed.submit', path: '/typed', input: { type: 'object', additionalProperties: false, required: ['name', 'quantity'], properties: { name: { type: 'string' }, quantity: { type: 'integer' }, choice: { type: 'string', enum: ['yes', 'no'] } } }, output: { type: 'object', additionalProperties: false, required: ['message'], properties: { message: { type: 'string' } } } });
declare const selected: typeof form | typeof rich;
createFormHelpers(selected).name('name');
// @ts-expect-error a field absent from one possible form cannot be promised safe
createFormHelpers(selected).field('quantity');
const valid: InferInput<typeof form> = { name: 'Ada', quantity: 2, choice: 'yes' };
const fieldName:'quantity'=createFormHelpers(form).field('quantity').name;void fieldName;
// @ts-expect-error legacy declaration keys must not widen into arbitrary strings
createFormHelpers(form).name('typo');
// @ts-expect-error the integer codec exposes decoded numbers, not wire strings
const invalidWire: InferInput<typeof form> = { name: 'Ada', quantity: '2' };
// @ts-expect-error required schema fields remain required
const missing: InferInput<typeof form> = { name: 'Ada' };
// @ts-expect-error finite enum literals remain precise
const invalidChoice: InferInput<typeof form> = { name: 'Ada', quantity: 2, choice: 'maybe' };
createFormHandler(form, { allowedOrigins: ['https://consumer.invalid'], authenticate: () => ({ subject: 'test' }), csrfToken: () => 'synthetic', authorize: ({ input }) => { const quantity: number = input.quantity; return quantity > 0; }, execute: ({ input }) => ({ message: input.name }), project: (result) => ({ message: result.message }), success: (output) => ({ location: '/done?message=' + encodeURIComponent(output.message) }) });
void valid;
`;

await main();
