#!/usr/bin/env node
import { runDoctor, runDoctorEvidence, configErrorReport } from './doctor/analyze.ts';
import { comparisonNames, comparisonProfiles, isComparisonProfile } from './contract/comparison-profiles.ts';
import { isStarterProfile, profileNames, profilesFor, type StarterProfile } from './init-profiles.ts';
import { VERSION } from './version.ts';
import { formatDoctorReport, type DoctorOutputFormat } from './doctor/format.ts';

const INIT_USAGE = `typehtml init <directory> [--profile ${profileNames.join('|')}] [--with-verify] [--with-verification-plan] [--with-scenarios] [--with-browser] [--runtime bun|node] [--package-manager bun|npm] [--package-source <local.tgz>]`;
const HELP = `TypeHTML ${VERSION}

Usage:
  ${INIT_USAGE}
  typehtml doctor --config <file> [--format json|text|sarif|json-v2] [--watch]
  typehtml capture --config <file> --out-dir <new-directory>
  typehtml catalog --config <file> --out-dir <new-directory>
  typehtml compare --before <manifest> --after <manifest> [--action <id>] [--format ${comparisonNames.join('|')}] [--fail-on breaking|any-risk]
  typehtml verify --config <file> [--format json|text]
  typehtml verify --workspace <file> [--format json|text]
  typehtml verify --workspace <file> --incremental <checkpoint> --environment <key> [--format json|text]
  typehtml verify --explain (--config <file> | --workspace <file>) [--format json|text]
  typehtml lsp --config <file> [--html-root <directory>]
  typehtml migrate v4 --from <v3.json> --scopes <scopes.json> [--to <new-v4.json>]
  typehtml manifest v4 --contract <file> --build <id> [--to <file>]
  typehtml doctor v4 --contract <file> --html <file>
  typehtml draft v4 --contract <file> --from <draft.json>
  typehtml verify v4 --contract <file> --config <file> [--previous <file>] [--checkpoint <new-file>] [--collect-recovery <new-file>]
  typehtml migrate v3 --from <v2.json> --execution-version <id> --validation-version <id> [--to <new-v3.json>]
  typehtml rename v3 --contract <file> --changes <list.json> [--to <history.json>]
  typehtml rename v3 --contract <file> (--apply | --reverse) <history.json> --to <new.json>
  typehtml impact v3 --from <before.json> --to <after.json>
  typehtml manifest v3 --contract <file> --build <id> [--to <file> | --inventory <file> --enforce]
  typehtml doctor v3 --contract <file> --html <file> [--explain]
  typehtml manifest v2 --contract <file> --build <id> [--to <file> | --inventory <file> --enforce]
  typehtml generate --form <file> --out-dir <directory> [--root <directory>] [--with-fetch] [--check]
  typehtml generate --contract <file> --out-dir <directory> [--root <directory>] [--with-fetch] [--check]
  typehtml migrate v2 --from <file> [--typescript] (--check|--plan|--write|--verify) [--to <file>]
  typehtml release v3 --fleet <file> --evidence <file>
  typehtml verify v3 --config <file> --environment <id> [--jobs <1..32>] [--previous <file>] [--checkpoint <new-file>]
  typehtml verify v2 --config <file> --environment <id> [--jobs <1..32>] [--previous <file>] [--checkpoint <new-file>]
  typehtml verify release --matrix <fleet> --journal --journal-input <jsonl> --fixture-digest <sha256> --ttl-ms <ms> [--workspace <file>] [--enforce]
  typehtml verify release --baseline <file> --candidate <file> [--deployment <file>] [--evidence <file> | --probe <trusted-module> --save <new-file>] [--format json|text|html] [--enforce]
  typehtml receipts inspect --contract <file> (--metadata <file> | --adapter <trusted-module>)
  typehtml contract impact --from <file> --to <file> [--consumers <file>] [--workspace <file>] [--directional]
  typehtml generate v2 --contract <file> --to <file> [--check]
  typehtml doctor v2 --contract <file> --html <file>
  typehtml migrate --config <file>
  typehtml --help
  typehtml --version

The CLI runs on Node.js 22+ or Bun 1.4+. Select the starter server with --runtime bun|node.
init writes files only; it does not install dependencies or start a server.
--with-verify adds an in-process verification command to ${profilesFor('verify').join(', ')} starters.
--with-scenarios adds named primary and secondary submission scenarios to ${profilesFor('scenarios').join(', ')} starters.
--with-browser adds JavaScript submission and paired browser verification to ${profilesFor('browser').join(', ')} starters.
--with-verification-plan shares a verification plan for ${profilesFor('verification-plan').join(', ')} starters.
`;

function usage(): never {
  const report = configErrorReport('<cli>', 'usage: ' + INIT_USAGE + ' | typehtml doctor --config <file> | typehtml generate --form <file> --out-dir <directory> [--root <directory>] [--with-fetch] [--check]');
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(2);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 1 && ['--help', '-h', 'help'].includes(args[0]!)) {
    process.stdout.write(HELP);
    return;
  }
  if (args.length === 1 && ['--version', '-v'].includes(args[0]!)) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (args[1] === 'v4' && ['manifest','migrate','doctor','draft','verify'].includes(args[0]!)) {
    try { console.log(JSON.stringify(await (await import('./v4/cli.ts')).run(args),null,2)); }
    catch (error) { console.error(String(error)); process.exitCode = 2; }
    return;
  }
  if (args[1] === 'v3' && ['manifest','migrate','impact','doctor','rename','verify','release'].includes(args[0]!)) {
    try { console.log(JSON.stringify(await (await import('./v3/cli.ts')).run(args), null, 2)); }
    catch (error) { console.error(String(error)); process.exitCode = 2; }
    return;
  }
  if ((args[0]==='receipts' && args[1]==='inspect') || (['manifest','generate','migrate','doctor','verify'].includes(args[0]!) && args[1]==='v2') || (args[0]==='contract' && args[1]==='impact') || (args[0]==='verify' && args[1]==='release')) {
    try { const result=await (await import('./v2/cli.ts')).run(args); console.log(typeof result==='string'?result:JSON.stringify(result,null,2)); }
    catch(error) { console.error(String(error)); process.exitCode=2; }
    return;
  }
  if (args[0] === 'migrate') {
    try {
      if (args.length !== 3 || args[1] !== '--config' || args[2] === undefined) throw new TypeError('usage: typehtml migrate --config <file>');
      const { migrateFormContract } = await import('./contract/migrate-form.ts');
      process.stdout.write(`${JSON.stringify(await migrateFormContract(args[2]), null, 2)}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : 'form migration failed'}\n`);
      process.exitCode = 2;
    }
    return;
  }
  if (args[0] === 'compare') {
    let reportFormat: string = comparisonProfiles.v1.format;
    try {
      const values = new Map<string, string>();
      for (let index = 1; index < args.length; index++) {
        const flag = args[index]!;
        const value = args[++index];
        if (!['--before', '--after', '--fail-on', '--format', '--action'].includes(flag) || values.has(flag) || value === undefined || value.startsWith('--')) throw new TypeError('invalid compare arguments');
        values.set(flag, value);
      }
      const before = values.get('--before');
      const after = values.get('--after');
      const gate = values.get('--fail-on');
      const version = values.get('--format') ?? 'v1';
      if (isComparisonProfile(version)) reportFormat = comparisonProfiles[version].format;
      if (before === undefined || after === undefined || gate !== undefined && gate !== 'breaking' && gate !== 'any-risk' ||
          !isComparisonProfile(version)) {
        // Preserve the historical usage text of older profiles.
        const end = comparisonNames.indexOf(isComparisonProfile(version) ? version : 'v1');
        const formats = comparisonNames.slice(0, end < 3 ? 2 : end + 1).join('|');
        throw new TypeError('usage: typehtml compare --before <manifest> --after <manifest> [--format ' + formats + '] [--fail-on breaking|any-risk]');
      }
      const { compareFormFiles, formDiffFailsGate } = await import('./contract/form-diff.ts');
      const report = await compareFormFiles(before, after, version, values.get('--action'));
      process.stdout.write(`${JSON.stringify(report)}\n`);
      if (formDiffFailsGate(report, gate)) process.exitCode = 1;
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ format: reportFormat, status: 'error', message: error instanceof Error ? error.message : 'comparison failed' })}\n`);
      process.exitCode = 2;
    }
    return;
  }
  if (args[0] === 'verify') {
    const explainIndex = args.indexOf('--explain');
    const explain = explainIndex !== -1;
    if (explain) args.splice(explainIndex, 1);
    const format = args.at(-2) === '--format' ? args.pop() : undefined;
    if (format !== undefined) args.pop();
    const file = args[2];
    const validFormat = format === undefined || format === 'json' || format === 'text';
    const flags = new Map<string, string>();
    let validOptions = !explain || (explainIndex % 2 === 1 && !args.includes('--explain'));
    for (let index = 3; index < args.length; index += 2) {
      const flag = args[index]!;
      const value = args[index + 1];
      if (args[1] !== '--workspace' || !['--incremental', '--environment'].includes(flag) || flags.has(flag) ||
          value === undefined || value === '' || value.startsWith('--')) { validOptions = false; break; }
      flags.set(flag, value);
    }
    const selected = validFormat && validOptions && (flags.size === 0 || flags.size === 2) && file && !file.startsWith('--') ? file : undefined;
    const checkpoint = flags.get('--incremental');
    const environment = flags.get('--environment');
    const incremental = checkpoint === undefined || environment === undefined ? undefined : { checkpoint, environment };
    if (explain) {
      const { explainVerification, formatVerificationPlan } = await import('./verify-explain.ts');
      if (selected === undefined || (args[1] !== '--config' && args[1] !== '--workspace')) {
        const error = 'usage: typehtml verify --explain (--config <file> | --workspace <file> [--incremental <checkpoint> --environment <key>]) [--format json|text]';
        process.stdout.write((format === 'text' ? error : JSON.stringify({ format: 'typehtml-verify-plan/1', status: 'error', exitCode: 2, error })) + '\n');
        process.exitCode = 2;
        return;
      }
      const plan = await explainVerification(selected, args[1] === '--workspace', incremental);
      process.stdout.write(format === 'text' ? formatVerificationPlan(plan) : JSON.stringify(plan, null, 2) + '\n');
      process.exitCode = plan.exitCode;
      return;
    }
    const report = args[1] === '--workspace' ? await import('./verify-workspace.ts').then(({ verifyWorkspace, verifyWorkspaceUsageError }) =>
      selected === undefined ? verifyWorkspaceUsageError() : verifyWorkspace(selected, incremental))
      : await import('./verify.ts').then(({ verifyProject, verifyUsageError }) =>
        args[1] === '--config' && selected !== undefined ? verifyProject(selected) : verifyUsageError());
    if (format === 'text') {
      const { formatVerifyText } = await import('./verify-format.ts');
      process.stdout.write(formatVerifyText(report));
    } else process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    process.exitCode = report.exitCode;
    return;
  }
  if (args[0] === 'catalog') {
    const values = new Map<string, string>();
    for (let index = 1; index < args.length; index++) {
      const flag = args[index]!;
      const value = args[++index];
      if (!['--config', '--out-dir'].includes(flag) || values.has(flag) || value === undefined || value.startsWith('--')) usage();
      values.set(flag, value);
    }
    if (!values.has('--config') || !values.has('--out-dir')) usage();
    try {
      const { writeFormCatalog } = await import('./catalog/files.ts');
      process.stdout.write(`${JSON.stringify(await writeFormCatalog({ configPath: values.get('--config')!, directory: values.get('--out-dir')! }))}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ format: 'typehtml-catalog/1', status: 'error', message: error instanceof Error ? error.message : 'catalog failed' })}\n`);
      process.exitCode = 2;
    }
    return;
  }
  if (args[0] === 'capture') {
    let reportFormat = 'typehtml-rendered-snapshots/1';
    let configPath: string | undefined;
    let directory: string | undefined;
    const seen = new Set<string>();
    for (let index = 1; index < args.length; index++) {
      const flag = args[index]!;
      if (seen.has(flag)) usage();
      seen.add(flag);
      const value = args[++index];
      if (value === undefined || value.startsWith('--')) usage();
      if (flag === '--config') configPath = value;
      else if (flag === '--out-dir') directory = value;
      else usage();
    }
    if (configPath === undefined || directory === undefined) usage();
    try {
      const { readStrictJson } = await import('./contract/strict-json.ts');
      const { collectRenderedHtml, collectSelectedHtml, writeRenderedCollection } = await import('./doctor/capture.ts');
      const { dirname, resolve } = await import('node:path');
      const value = await readStrictJson(configPath);
      if (value === null || typeof value !== 'object' || Array.isArray(value) || value.format !== 'typehtml-capture/1' && value.format !== 'typehtml-capture/2') throw new TypeError('unsupported capture config');
      const selected = value.format === 'typehtml-capture/2';
      if (selected) reportFormat = 'typehtml-rendered-snapshots/2';
      const allowed = new Set(['format', 'root', 'inputs', 'selections', 'allowedOrigins', 'timeoutMs', 'concurrency', 'maxBytes', 'maxTotalBytes', 'maxSnapshots', 'portable']);
      if (selected) { allowed.add('redactFields'); allowed.add('verifyEvidence'); }
      for (const key of Object.keys(value)) if (!allowed.has(key)) throw new TypeError(`unknown capture option: ${key}`);
      const { format: _, root: configuredRoot, inputs, verifyEvidence, portable, ...capture } = value;
      if (verifyEvidence !== undefined && typeof verifyEvidence !== 'boolean') throw new TypeError('verifyEvidence must be a boolean');
      if (portable !== undefined && typeof portable !== 'boolean') throw new TypeError('portable must be a boolean');
      if (configuredRoot !== undefined && typeof configuredRoot !== 'string') throw new TypeError('capture root must be a path');
      if (!Array.isArray(inputs) || inputs.some((input) => input === null || typeof input !== 'object' || Array.isArray(input) || input.kind !== 'form-projection' || typeof input.path !== 'string')) throw new TypeError('capture inputs must be form projections');
      const root = resolve(configuredRoot ?? dirname(resolve(configPath)));
      const collection = selected
        ? await collectSelectedHtml(capture as unknown as Parameters<typeof collectSelectedHtml>[0])
        : await collectRenderedHtml(capture as unknown as Parameters<typeof collectRenderedHtml>[0]);
      const result = await writeRenderedCollection(collection, { directory, root, verifyEvidence, portable,
        inputs: inputs as unknown as Parameters<typeof writeRenderedCollection>[1]['inputs'] });
      process.stdout.write(`${JSON.stringify({ format: collection.format, configPath: result.configPath, snapshots: collection.snapshots.length, applicationCompleteness: 'not-evaluated' })}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ format: reportFormat, status: 'error', message: error instanceof Error ? error.message : 'capture failed' })}\n`);
      process.exitCode = 2;
    }
    return;
  }
  if (args[0] === 'init') {
    let directory: string | undefined;
    let packageManager: 'bun' | 'npm' = 'bun';
    let runtime: 'bun' | 'node' = 'bun';
    let packageSource: string | undefined;
    let profile: StarterProfile | undefined;
    let selectedManager = false;
    let selectedRuntime = false;
    let withVerificationPlan = false;
    let withVerify = false;
    let withScenarios = false;
    let withBrowser = false;
    for (let index = 1; index < args.length; index++) {
      const argument = args[index]!;
      if (argument === '--runtime') {
        if (selectedRuntime) usage();
        selectedRuntime = true;
        const value = args[++index];
        if (value !== 'bun' && value !== 'node') usage();
        runtime = value;
      } else if (argument === '--package-manager') {
        if (selectedManager) usage();
        selectedManager = true;
        const value = args[++index];
        if (value !== 'bun' && value !== 'npm') usage();
        packageManager = value;
      } else if (argument === '--profile') {
        if (profile !== undefined) usage();
        const value = args[++index];
        if (!isStarterProfile(value)) usage();
        profile = value;
      } else if (argument === '--with-verification-plan') {
        if (withVerificationPlan) usage();
        withVerificationPlan = true;
      } else if (argument === '--with-verify') {
        if (withVerify) usage();
        withVerify = true;
      } else if (argument === '--with-scenarios') {
        if (withScenarios) usage();
        withScenarios = true;
      } else if (argument === '--with-browser') {
        if (withBrowser) usage();
        withBrowser = true;
      } else if (argument === '--package-source') {
        if (packageSource !== undefined) usage();
        const value = args[++index];
        if (value === undefined || value === '' || value.startsWith('--')) usage();
        packageSource = value;
      } else if (argument.startsWith('-') || directory !== undefined) {
        usage();
      } else {
        directory = argument;
      }
    }
    if (directory === undefined || directory === '') usage();
    try {
      const { initProject } = await import('./init.ts');
      process.stdout.write(`${JSON.stringify(await initProject({ directory, packageManager, packageSource, runtime, profile, withVerify, withScenarios, withBrowser, withVerificationPlan }), null, 2)}\n`);
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ format: 'typehtml-init/1', status: 'error', message: error instanceof Error ? error.message : 'starter creation failed' })}\n`);
      process.exitCode = 2;
    }
    return;
  }
  if (args[0] === 'generate') {
    const { generateFiles } = await import('./generate.ts');
    let contractPath: string | undefined;
    let outDir: string | undefined;
    let rootDir: string | undefined;
    let check = false;
    let withFetch = false;
    const seen = new Set<string>();
    for (let index = 1; index < args.length; index++) {
      const flag = args[index]!;
      if (seen.has(flag)) usage();
      seen.add(flag);
      if (flag === '--check') { check = true; continue; }
      if (flag === '--with-fetch') { withFetch = true; continue; }
      const value = args[++index];
      if (value === undefined || value.startsWith('--')) usage();
      if (flag === '--contract' || flag === '--form') {
        if (contractPath !== undefined) usage();
        contractPath = value;
      }
      else if (flag === '--out-dir') outDir = value;
      else if (flag === '--root') rootDir = value;
      else usage();
    }
    if (contractPath === undefined || outDir === undefined) usage();
    try {
      const result = await generateFiles({ contractPath, outDir, rootDir, check, withFetch });
      process.stdout.write(`${JSON.stringify(result)}\n`);
      process.exitCode = result.status === 'stale' ? 1 : 0;
    } catch (error) {
      process.stdout.write(`${JSON.stringify({ format: 'boundary-generation/1', status: 'error', message: error instanceof Error ? error.message : 'generation failed' })}\n`);
      process.exitCode = 2;
    }
    return;
  }
  if (args.length === 0 || !['doctor', 'lsp'].includes(args[0]!)) usage();
  let htmlRoot: string | undefined;
  let configPath: string | null = null;
  let format: DoctorOutputFormat | 'json-v2' = 'json';
  let watch = false;
  const seen = new Set<string>();
  for (let index = 1; index < args.length; index += 1) {
    const flag = args[index]!;
    if (seen.has(flag)) usage();
    seen.add(flag);
    if (flag === '--html-root' && args[0] === 'lsp') { htmlRoot = args[++index]; if (!htmlRoot || htmlRoot.startsWith('--')) usage(); continue; }
    if (flag === '--watch' && args[0] === 'doctor') { watch = true; continue; }
    if (flag === '--format' && args[0] === 'doctor') {
      const value = args[++index];
      if (value !== 'json' && value !== 'text' && value !== 'sarif' && value !== 'json-v2') usage();
      format = value;
      continue;
    }
    if (args[index] === '--config') {
      if (configPath !== null) usage();
      configPath = args[index + 1] ?? null;
      if (configPath === null || configPath.startsWith('--')) usage();
      index += 1;
    } else {
      usage();
    }
  }
  if (configPath === null) usage();
  if (args[0] === 'lsp') {
    const { runDoctorLanguageServer } = await import('./doctor/lsp.ts');
    try {
      if(configPath.endsWith('.v2.json') || configPath.endsWith('.v3.json')){
        const {runV2Editor}=await import('./v2/editor.ts');
        await runV2Editor(configPath,process.stdin,process.stdout,htmlRoot);
      }else await runDoctorLanguageServer(configPath, process.stdin, process.stdout);
    }
    catch (error) { process.stderr.write(`${error instanceof Error ? error.message : 'language server failed'}\n`); process.exitCode = 2; }
    return;
  }
  if (watch) {
    const { watchDoctor, watchDoctorEvidence } = await import('./doctor/watch.ts');
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    try {
      if (format === 'json-v2') await watchDoctorEvidence(configPath, { signal: controller.signal, onReport: (report) => {
        process.stdout.write(JSON.stringify(report, null, 2) + '\n');
        process.exitCode = report.exitCode;
      } });
      else await watchDoctor(configPath, { signal: controller.signal, onReport: (report) => {
        process.stdout.write(formatDoctorReport(report, format));
        process.exitCode = report.exitCode;
      } });
    }
    finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
    return;
  }
  if (format === 'json-v2') {
    const report = await runDoctorEvidence(configPath);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    process.exitCode = report.exitCode;
    return;
  }
  const report = await runDoctor(configPath);
  process.stdout.write(formatDoctorReport(report, format));
  process.exit(report.exitCode);
}

await main();
