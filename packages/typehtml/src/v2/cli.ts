import { readFile, writeFile } from 'node:fs/promises';
import { decodeStrictJson } from '../contract/strict-json.ts';
import { defineForm as scalar, type FormDefinition } from '../form/definition.ts';
import { compileWireDefinition, type WireFormDefinition } from '../form/wire-definition.ts';
import { compileContractDefinition } from '../form/contract-definition.ts';
import { defineForm, type Definition, type Fields, type Node } from './graph.ts';
import { inspectHtml, projectV2 } from './doctor.ts';

function convert(wire: WireFormDefinition): Fields {
  const fields: Record<string, Node> = Object.assign(Object.create(null), wire.fields);
  for (const [name, { rowKey, ...group }] of Object.entries(wire.collections ?? {}))
    fields[name] = { type: 'collection', key: rowKey, ...group };
  for (const [name, file] of Object.entries(wire.uploads ?? {})) fields[name] = { type: 'file', ...file };
  return fields;
}
export async function migrate(source: unknown) {
  if (!source || typeof source !== 'object' || !('format' in source))
    throw new TypeError('expected a versioned declaration');
  if (source.format === 'typehtml-form/1') {
    const { id, input, output, path, limits, protocol } = scalar(source as FormDefinition).definition;
    const fields = Object.fromEntries(
      Object.entries(input.properties).map(([k, v]) => [k, { ...v, required: input.required.includes(k) }]),
    );
    return defineForm({
      format: 'typehtml-form/3',
      id,
      fields,
      actions: { submit: { path, limits, output, requestKey: !!protocol } },
    });
  }
  if (source.format === 'typehtml-wire-form/1') {
    const wire = compileWireDefinition(source as WireFormDefinition).definition;
    const { id, path, multipart, limits, protocol } = wire;
    return defineForm({
      format: 'typehtml-form/3',
      id,
      fields: convert(wire),
      actions: { submit: { path, limits, output: 'opaque', requestKey: !!protocol, ...(multipart && { multipart }) } },
    });
  }
  const { definition, actions } = compileContractDefinition(source);
  return defineForm({
    format: 'typehtml-form/3',
    id: definition.formId,
    fields: convert(actions.find((a) => a.actionId === definition.primaryActionId)!.wire.definition),
    actions: Object.fromEntries(
      actions.map(({ actionId, wire: { definition: w }, declaration }) => [
        actionId,
        {
          fields: convert(w),
          label: declaration.label,
          ...(declaration.formNoValidate !== undefined && { formNoValidate: declaration.formNoValidate }),
          output: declaration.output,
          path: w.path,
          limits: w.limits,
          requestKey: !!w.protocol,
          ...(w.multipart && { multipart: w.multipart }),
        },
      ]),
    ),
  });
}
export async function load(path: string) {
  return decodeStrictJson(await readFile(path), { integerOnly: true });
}
export async function graphAt(path: string) {
  return defineForm((await load(path)) as unknown as Definition);
}
export async function run(args: string[]) {
  const option = (key: string) => {
    const i = args.indexOf('--' + key);
    if (i < 0 || !args[i + 1] || args[i + 1]!.startsWith('--')) throw new Error('expected --' + key);
    return args[i + 1]!;
  };
  if (args[0] === 'manifest') {
    const { buildManifest, compareManifest } = await import('./manifest.ts');
    const manifest = buildManifest(await graphAt(option('contract')), option('build'));
    if (args.includes('--inventory')) {
      const report = compareManifest(manifest, await load(option('inventory')));
      if (!report.matches && args.includes('--enforce')) process.exitCode = 2;
      return report;
    }
    if (args.includes('--to')) await writeFile(option('to'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    return manifest;
  }
  if (args[0] === 'receipts') {
    const { inspectReceipts } = await import('./inspection.ts');
    const graph = await graphAt(option('contract'));
    if (args.includes('--adapter') === args.includes('--metadata')) throw new TypeError('select one receipt source');
    if (args.includes('--adapter')) {
      const { pathToFileURL } = await import('node:url');
      const adapter = await import(pathToFileURL(option('adapter')).href);
      return inspectReceipts(graph, await adapter.readReceiptMetadata(graph.definition.id));
    }
    const data = await load(option('metadata'));
    if (!Array.isArray(data)) throw new TypeError('expected receipt metadata array');
    return inspectReceipts(graph, data as unknown as import('./inspection.ts').ReceiptMetadata[]);
  }
  if (args[0] === 'generate') {
    const projection = projectV2(await graphAt(option('contract')));
    const bytes = JSON.stringify(projection, null, 2) + '\n';
    const path = option('to');
    if (args.includes('--check')) {
      if ((await readFile(path, 'utf8')) !== bytes) throw new Error('stale contract projection');
    } else await writeFile(path, bytes, { flag: 'wx' });
    return { contract: projection.contract, actions: projection.actions.map((a) => a.url) };
  }
  if (args[0] === 'migrate') {
    const modes = ['check', 'plan', 'write', 'verify'].filter((m) => args.includes('--' + m));
    if (modes.length !== 1) throw new Error('select one migration mode');
    const source = option('from');
    const graph = await migrate(
      args.includes('--typescript')
        ? (await import('./typescript-migration.ts')).extractDeclaration(await readFile(source, 'utf8'))
        : await load(source),
    );
    if (modes[0] === 'write')
      await writeFile(option('to'), JSON.stringify(graph.definition, null, 2) + '\n', { flag: 'wx' });
    if (modes[0] === 'verify' && (await graphAt(option('to'))).digest !== graph.digest)
      throw new Error('migration mismatch');
    return {
      digest: graph.digest,
      actions: Object.values(graph.plans).map((p) => p.url),
      manual: ['HTML targets and row keys', 'runtime bindings', 'receipts and evidence'],
      ...(modes[0] === 'plan' && { definition: graph.definition }),
    };
  }
  if (args[1] === 'v2' && args[0] === 'verify') {
    const { inspectWorkspace } = await import('./workspace.ts');
    const previous = args.includes('--previous') ? await load(option('previous')) : {};
    const report = await inspectWorkspace(
      (await load(option('config'))) as unknown as import('./workspace.ts').Workspace,
      [process.version, process.versions.bun ?? 'node', process.platform, process.arch, option('environment')].join(
        '/',
      ),
      previous as unknown as Record<string, import('./verify.ts').Checkpoint>,
      {},
      { concurrency: args.includes('--jobs') ? Number(option('jobs')) : 1 },
    );
    if (args.includes('--checkpoint'))
      await writeFile(option('checkpoint'), JSON.stringify(report.checkpoints) + '\n', { flag: 'wx' });
    if (!report.passed) process.exitCode = 2;
    return report;
  }
  if (args[0] === 'verify') {
    const { release } = await import('./release.ts');

    const deployment = args.includes('--deployment')
      ? ((await load(option('deployment'))) as unknown as import('./deployment.ts').Deployment)
      : undefined;
    const journal = args.includes('--journal');
    if ((args.includes('--resume') || args.includes('--journal-input')) && !journal)
      throw new TypeError('journal required');
    const readJournal = async (path: string) => {
      const { createReadStream } = await import('node:fs');
      const { createInterface } = await import('node:readline');
      const { compactEvidence } = await import('./evidence.ts');
      async function* rows() {
        const file = createReadStream(path, { encoding: 'utf8' });
        try {
          for await (const line of createInterface({ input: file, crlfDelay: Infinity })) {
            if (line)
              yield decodeStrictJson(line, { integerOnly: true }) as unknown as import('./evidence.ts').EvidenceRecord;
          }
        } finally {
          file.destroy();
        }
      }
      return compactEvidence(rows(), { fixtureDigest: option('fixture-digest'), ttlMs: Number(option('ttl-ms')) });
    };
    if (args.includes('--matrix')) {
      if (
        args.includes('--probe') ||
        args.includes('--save') ||
        args.includes('--evidence') ||
        args.includes('--resume')
      )
        throw new TypeError('matrix reads completed journals only');
      const config = (await load(option('matrix'))) as unknown as import('./matrix.ts').Fleet<string>;
      const builds = await Promise.all(config.builds.map(async (b) => ({ ...b, graph: await graphAt(b.graph) })));
      const consumers =
        builds.length && args.includes('--workspace')
          ? (await import('./workspace.ts')).discoverConsumers(
              (await load(option('workspace'))) as unknown as import('./workspace.ts').Workspace,
              builds[0]!.graph.definition.id,
            )
          : [];
      const report = await (
        await import('./matrix.ts')
      ).releaseMatrix(
        { ...config, builds },
        await readJournal(option('journal-input')),
        { fixtureDigest: option('fixture-digest'), ttlMs: Number(option('ttl-ms')) },
        consumers,
      );
      if (args.includes('--enforce') && report.decision !== 'READY')
        process.exitCode = report.decision === 'BLOCKED' ? 2 : 3;
      return report;
    }
    const baseline = await graphAt(option('baseline')),
      candidate = await graphAt(option('candidate'));
    let observations: unknown = args.includes('--evidence') ? await load(option('evidence')) : [];
    if (args.includes('--save') && !args.includes('--probe')) throw new TypeError('--save requires --probe');
    if (journal) {
      if (!deployment || args.includes('--evidence') || args.includes('--probe') === args.includes('--journal-input'))
        throw new TypeError('journal requires deployment and either probe or journal-input');
      const { collectEvidence, freshObservations } = await import('./evidence.ts');
      const opts = { fixtureDigest: option('fixture-digest'), ttlMs: Number(option('ttl-ms')) };
      if (args.includes('--probe')) {
        const { pathToFileURL } = await import('node:url');
        const { open } = await import('node:fs/promises');
        const prior = args.includes('--resume') ? await readJournal(option('resume')) : [];
        const adapter = await import(pathToFileURL(option('probe')).href);
        if (typeof adapter.fixture !== 'function') throw new TypeError('missing fixture');
        const file = await open(option('save'), 'wx', 0o600);
        try {
          const records = await collectEvidence(baseline, candidate, deployment, adapter.fixture, {
            ...opts,
            prior,
            concurrency: args.includes('--jobs') ? Number(option('jobs')) : 1,
            isolated: args.includes('--isolated'),
            save: async (record) => {
              await file.writeFile(JSON.stringify(record) + '\n');
              await file.sync();
            },
          });
          observations = freshObservations(records, opts);
        } finally {
          await file.close();
        }
      } else observations = freshObservations(await readJournal(option('journal-input')), opts);
    } else if (args.includes('--probe')) {
      if (!deployment || args.includes('--evidence'))
        throw new TypeError('probe requires deployment and no evidence input');
      const { pathToFileURL } = await import('node:url');
      const adapter = await import(pathToFileURL(option('probe')).href);
      observations = await (
        await import('./deployment.ts')
      ).collectObservations(baseline, candidate, deployment, adapter.fixture);
      if (args.includes('--save'))
        await writeFile(option('save'), JSON.stringify(observations, null, 2), { flag: 'wx' });
    }
    if (!Array.isArray(observations)) throw new TypeError('expected observations');
    const report = release(
      baseline,
      candidate,
      observations as unknown as import('./release.ts').Observation[],
      deployment,
    );
    if (args.includes('--enforce') && report.decision !== 'ready')
      process.exitCode = report.decision === 'insufficient-evidence' ? 3 : 2;
    if (args.includes('--format') && option('format') !== 'json')
      return (await import('./deployment.ts')).formatRelease(report, option('format') as 'text' | 'html');
    return report;
  }
  if (args[0] === 'contract') {
    const { impact, directionalImpact } = await import('./impact.ts');
    const consumers = args.includes('--consumers') ? await load(option('consumers')) : [];
    if (!Array.isArray(consumers)) throw new TypeError('expected consumers');
    const before = await graphAt(option('from'));
    const after = await graphAt(option('to'));
    const auto = args.includes('--workspace')
      ? (await import('./workspace.ts')).discoverConsumers(
          (await load(option('workspace'))) as unknown as import('./workspace.ts').Workspace,
          before.definition.id,
        )
      : [];
    return (args.includes('--directional') ? directionalImpact : impact)(before, after, [
      ...(consumers as unknown as import('./impact.ts').Consumer[]),
      ...auto,
    ]);
  }
  const evidence = await inspectHtml(await graphAt(option('contract')), await readFile(option('html'), 'utf8'));
  if (evidence.problems.length) process.exitCode = 2;
  return evidence;
}
