import { verifyStatuses, type ExitCode, type VerifyReport, type VerifyStep } from './verify.ts';
import type { VerifyWorkspaceReport } from './verify-workspace.ts';
import type { ReplayUnknownReason } from './contract/form-diff-replay.ts';

const MAX_DETAILS = 5;
const quote = (value: string) => JSON.stringify(value);
const status = (code: ExitCode) => `${verifyStatuses[code]} (exit ${code})`;

function listDetails<T>(items: readonly T[], describe: (item: T) => string): string[] {
  const lines = items.slice(0, MAX_DETAILS).map(describe);
  if (items.length > MAX_DETAILS) lines.push(`… ${items.length - MAX_DETAILS} more in the JSON report`);
  return lines;
}

function stepDetails(step: VerifyStep): string[] {
  if ('error' in step) return [quote(step.error)];
  switch (step.kind) {
    case 'generation':
      return [step.result.status, ...listDetails(step.result.files, (file) => `file ${quote(file)}`)];
    case 'comparison': {
      const { status, decodedShape, changes } = step.result;
      const risks: readonly (typeof changes[number] & { replay?: { reason: ReplayUnknownReason } })[] =
        changes.filter((change) => change.wireEffect !== 'compatible' || change.decodedShape !== 'unchanged');
      const details = risks.flatMap(change => {
        const replay = change.replay === undefined ? '' : `, replay ${change.replay.reason}`;
        return [`${quote(change.path)} — wire ${change.wireEffect}, decoded shape ${change.decodedShape}${replay}`,
          ...(change.outputChanges ?? []).map(({ path, before, after, constraint }) =>
            `  ${quote(path)} — ${JSON.stringify(before)} → ${JSON.stringify(after)}${constraint === undefined ? '' : ` (${constraint})`}`)];
      });
      return [`wire ${status}, decoded shape ${decodedShape}`, ...listDetails(details, line => line)];
    }
    case 'doctor': {
      const { report, selectedStates } = step.result;
      const captures = new Map(report.states.map(({ stateId, capture }) => [stateId, capture]));
      return [
        ...(report.error === undefined ? [] : [quote(report.error)]),
        ...(report.analysisTruncated ? ['analysis limit reached'] : []),
        ...(report.findingsTruncated ? ['findings truncated'] : []),
        ...listDetails(selectedStates.filter(({ status }) => status !== 'verified'), ({ stateId, status }) => {
          const reason = captures.get(stateId)?.reason;
          return `state ${quote(stateId)} — ${status}${reason === undefined ? '' : ` (${quote(reason)})`}`;
        }),
        ...listDetails(report.actionRequirements.filter(({ status }) => status !== 'verified'), ({ stateId, formId, actionId, status }) =>
          `state ${quote(stateId)}, form ${quote(formId)}, action ${quote(actionId)} — ${status}`),
        ...listDetails(report.findings.filter(({ severity, outcome }) => severity === 'error' || outcome === 'defect' || outcome === 'inconclusive'),
          ({ ruleId, evidenceRef, note }) => {
            const location = evidenceRef === null ? '' : ` ${quote(evidenceRef.path)}:${evidenceRef.line}:${evidenceRef.column}`;
            return `${ruleId}${location} — ${quote(note)}`;
          }),
      ];
    }
    case 'output-consumer': {
      const result = step.result;
      if (result.status === 'verified') return [result.status];
      return [result.reason,
        ...listDetails('missing' in result ? result.missing ?? [] : [], id => quote(id)),
        ...listDetails('samples' in result ? result.samples : [], ({ id, status }) => `sample ${quote(id)} — ${status}`)];
    }
    case 'submission':
    case 'browser-evidence':
    case 'submission-suite': {
      const result = step.result;
      if (!('reason' in result)) return [result.status];
      const scenario = 'scenarioId' in result && result.scenarioId !== undefined ? `scenario ${quote(result.scenarioId)} — ` : '';
      const state = 'stateId' in result && result.stateId !== undefined ? ` (state ${quote(result.stateId)})` : '';
      const engine = 'engine' in result && result.engine !== undefined ? `${result.engine} ` : '';
      const diagnostics = 'scenarioDiagnostics' in result ? result.scenarioDiagnostics ?? [] : [];
      return [`${engine}${scenario}${result.reason}${state}`,
        ...listDetails(diagnostics.filter(({ status }) => status !== 'verified'), ({ id, engine, actionId, reason, status, path, stateId }) =>
          `${engine === undefined ? '' : engine + ' '}scenario ${quote(id)}, action ${quote(actionId)} — ${reason ?? status} in ${quote(path)}${stateId === undefined ? '' : ' (state ' + quote(stateId) + ')'}`),
      ];
    }
  }
}

function projectDetails(report: VerifyReport): string[] {
  const lines: string[] = [];
  if (report.error !== undefined) lines.push(`config ${quote(report.config.path)} — ${quote(report.error)}`);
  for (const step of report.steps) {
    if (step.exitCode === 0) continue;
    const id = step.id !== undefined ? ` ${quote(step.id)}` : step.index === undefined ? '' : `[${step.index}]`;
    lines.push(`${step.kind}${id} — ${status(step.exitCode)}`);
    lines.push(...stepDetails(step).map((detail) => `  ${detail}`));
  }
  const links = report.links?.filter(({ status }) => status !== 'verified') ?? [];
  if (links.length > 0) {
    const details = listDetails(links, ({ stateId, formId, actionId, status, reason }) =>
      `state ${quote(stateId)}, form ${quote(formId)}, action ${quote(actionId)} — ${reason ?? status}`);
    lines.push('contract links', ...details.map((detail) => `  ${detail}`));
  }
  return lines;
}

export function formatVerifyText(report: VerifyReport | VerifyWorkspaceReport): string {
  if (!('projects' in report)) return [`Verify — ${status(report.exitCode)}`, ...projectDetails(report)].join('\n') + '\n';
  const lines = [`Verify workspace — ${status(report.exitCode)}`];
  if (report.error !== undefined) lines.push(`config ${quote(report.config.path)} — ${quote(report.error)}`);
  if (report.incremental !== undefined) {
    const { checkpoint, fallback } = report.incremental;
    lines.push(`checkpoint ${checkpoint}${fallback === undefined ? '' : ` (${fallback})`}`);
  }
  const selections = new Map(report.incremental?.projects.map(project => [project.id, project]));
  for (const project of report.projects) {
    lines.push(`project ${quote(project.id)} — ${status(project.exitCode)}`);
    if ('report' in project) lines.push(...projectDetails(project.report).map((detail) => `  ${detail}`));
    else lines.push(`  root ${quote(project.root)} — ${quote(project.error)}`);
    const selected = selections.get(project.id);
    if (selected !== undefined) {
      const { mode, fallback, reused } = selected;
      lines.push(`  ${mode} verification${fallback === undefined ? '' : ` (${fallback})`}`,
        ...listDetails(reused.comparisons, id => `  reused comparison ${quote(id)}`),
        ...(reused.doctor ? ['  reused Doctor analysis'] : []),
        ...(selected.doctorBindingsReused === undefined ? [] : ['  reused Doctor bindings: ' + selected.doctorBindingsReused]),
        ...listDetails(reused.outputConsumers ?? [], id => `  reused output consumer ${quote(id)}`),
        ...listDetails(reused.scenarios, id => `  reused browser scenario ${quote(id)}`));
    }
  }
  return lines.join('\n') + '\n';
}
