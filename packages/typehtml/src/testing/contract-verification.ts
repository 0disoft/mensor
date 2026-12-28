import { supportsVerifyProfile, type ComparisonProfile } from '../contract/comparison-profiles.ts';
import type { FormSubmissionScenarioV3 } from './submission-fixture.ts';
import { posix, win32 } from 'node:path';
import { sourceSha256 } from '../contract/behavior.ts';
import { contractAction, type DefinedFormContract } from '../form/contract.ts';
import { contractProjectionFile } from '../form/contract-projection.ts';
import { browserEvidenceLocation, uniqueBrowserEvidenceEngine, type BrowserEvidenceEngine } from './browser-pair-report.ts';
import { uniqueBrowserEvidenceId } from './browser-report.ts';
import { MAX_SUBMISSION_SCENARIOS } from './submission-report.ts';

interface ContractVerificationOptions {
  readonly source: string;
  readonly baseline: string;
  readonly outDir: string;
  readonly requiredEngines?: readonly BrowserEvidenceEngine[];
  readonly stableIds?: boolean;
  readonly details?: boolean;
  readonly scenarios: readonly Readonly<{ id: string; actionId: string; location: string }>[];
}

function path(value: string, option: string) {
  if (typeof value !== 'string' || value.length === 0 || /[\r\n\0]/.test(value)) throw new TypeError(`${option} must be a non-empty path`);
  return value;
}

function stableId(prefix: string, formId: string, id: string) {
  return prefix + '-' + sourceSha256(Buffer.from(JSON.stringify([formId, id]))).slice(0, 24);
}

function captureIds(prefix: string) {
  return Object.freeze({ nativeInitialStateId: prefix + '-native', nativeInvalidStateId: prefix + '-invalid',
    enhancedInitialStateId: prefix + '-enhanced', enhancedDomStateId: prefix + '-dom' });
}

/** Derive the capture selection and the generation/comparison dependencies from one form contract. */
export function defineContractBrowserVerification(contract: DefinedFormContract, options: ContractVerificationOptions) {
  return browserPlan(contract, options, dependencies(contract, options, options.stableIds ?? false, 'v3', 'any-risk'));
}

type Paths = Pick<ContractVerificationOptions, 'source' | 'baseline' | 'outDir'>;
type BrowserOptions = Omit<ContractVerificationOptions, keyof Paths | 'stableIds'>;
type Profile = Exclude<ComparisonProfile, 'v1'>;
type Gate = 'breaking' | 'any-risk';
type NativeCase<T = FormSubmissionScenarioV3> = T extends FormSubmissionScenarioV3
  ? Omit<T, 'formId' | 'action' | 'submitter' | 'actionIdentity' | 'skipValidation'> & { readonly actionId: string } : never;

function dependencies<P extends Profile, G extends Gate>(contract: DefinedFormContract, options: Paths,
  stable: boolean, profile: P, failOn: G, withFetch?: boolean) {
  const source = path(options.source, 'source');
  const baseline = path(options.baseline, 'baseline');
  const outDir = path(options.outDir, 'outDir');
  if ([source, baseline, outDir].some(value => posix.isAbsolute(value) || win32.parse(value).root !== '' || value.includes('\\'))) throw new TypeError('contract paths must be relative and use forward slashes');
  const actions = Object.values(contract.actions);
  if (!supportsVerifyProfile(profile, 4)) throw new TypeError('unsupported contract comparison profile');
  if (failOn !== 'breaking' && failOn !== 'any-risk') throw new TypeError('invalid comparison failOn');
  if (withFetch !== undefined && typeof withFetch !== 'boolean') throw new TypeError('withFetch must be a boolean');
  const generation = Object.freeze({ id: 'form', source, outDir, ...(withFetch === undefined ? {} : { withFetch }) });
  const comparisons = Object.freeze(actions.map(({ actionId }, index) => Object.freeze({
    id: stable ? stableId('action', contract.definition.formId, actionId) : `action-${index + 1}`,
    before: baseline, after: source, actionId, profile, failOn,
  })));
  const inputs = Object.freeze(actions.map(({ actionId }) => Object.freeze({
    kind: 'form-projection' as const, path: posix.join(outDir, contractProjectionFile(actionId)),
  })));
  return { generation, comparisons, inputs };
}

/** Share one canonical generation and comparison plan across native and browser runs. */
export function defineContractVerification(contract: DefinedFormContract, options: Paths & {
  readonly comparison?: { readonly profile?: Profile; readonly failOn?: Gate };
  readonly generation?: { readonly withFetch?: boolean };
}) {
  const plan = dependencies(contract, options, true, options.comparison?.profile ?? 'v6',
    options.comparison?.failOn ?? 'any-risk', options.generation?.withFetch);
  return Object.freeze({
    ...plan,
    browser(selection: BrowserOptions) {
      return browserPlan(contract, { ...selection, stableIds: true }, plan);
    },
    native<const T extends NativeCase>(cases: readonly T[]) {
      if (!cases.length || cases.length > MAX_SUBMISSION_SCENARIOS) throw new TypeError('invalid native scenario count');
      const ids = new Set<string>();
      const selected = new Set<string>();
      const scenarios = cases.map(item => {
        const { actionId, ...steps } = item;
        const action = contractAction(contract, actionId);
        uniqueBrowserEvidenceId(item.id, ids, 'native scenario ID');
        selected.add(actionId);
        const submitter: 'primary' | 'secondary' = actionId === contract.definition.primaryActionId ? 'primary' : 'secondary';
        return Object.freeze({ ...steps, formId: action.formId, action: Object.freeze({ id: actionId, path: action.wire.path }),
          actionIdentity: action, submitter, skipValidation: action.declaration.formNoValidate === true });
      });
      if (selected.size !== plan.comparisons.length) throw new TypeError('each contract action requires a native scenario');
      return Object.freeze(scenarios);
    },
  });
}

function browserPlan<P extends Profile, G extends Gate>(contract: DefinedFormContract,
  options: BrowserOptions & { stableIds?: boolean },
  { generation, comparisons, inputs }: ReturnType<typeof dependencies<P, G>>) {
  const actions = Object.values(contract.actions);
  const engines = new Set<BrowserEvidenceEngine>();
  if (options.requiredEngines !== undefined) {
    if (!Array.isArray(options.requiredEngines) || options.requiredEngines.length === 0) throw new TypeError('expected at least one required browser engine');
    for (const engine of options.requiredEngines) uniqueBrowserEvidenceEngine(engine, engines);
  }
  const requiredEngines = Object.freeze([...engines]);
  if (options.scenarios.length < 1 || options.scenarios.length * Math.max(engines.size, 1) > MAX_SUBMISSION_SCENARIOS) {
    throw new TypeError('invalid browser scenario count');
  }
  const formId = contract.definition.formId;
  const details = options.details ?? (engines.size > 0);
  const ids = new Set<string>();
  const selections = options.scenarios.map(({ id, actionId, location }, index) => {
    const action = contractAction(contract, actionId);
    const prefix = options.stableIds ? stableId('pair', formId, id) : `pair-${index + 1}`;
    return { prefix, id: uniqueBrowserEvidenceId(id, ids, 'browser scenario ID'), formId: action.formId,
      action: Object.freeze({ id: actionId, path: action.wire.path }), location: browserEvidenceLocation(location) };
  });
  if (actions.some(action => !selections.some(({ action: selected }) => selected.id === action.actionId))) throw new TypeError('each contract action requires a browser scenario');
  const scenarios = selections.map(({ prefix, ...scenario }) => Object.freeze({ ...scenario, captureIds: captureIds(prefix) }));
  const runs = requiredEngines.length === 0
    ? scenarios.map(scenario => Object.freeze({ ...scenario, engine: undefined }))
    : requiredEngines.flatMap(engine => selections.map(({ prefix, ...scenario }) =>
      Object.freeze({ ...scenario, engine, captureIds: captureIds(engine + '-' + prefix) })));
  const states = runs.flatMap(({ captureIds }) => Object.values(captureIds));
  return Object.freeze({ scenarios: Object.freeze(scenarios), runs: Object.freeze(runs), requiredEngines, inputs,
    config({ root, doctorConfig, browserReport }: { root?: string; doctorConfig: string; browserReport: string }) {
      return { format: 'typehtml-verify/4' as const, ...(root === undefined ? {} : { root }),
        generation: [{ ...generation }], comparisons: comparisons.map(comparison => ({ ...comparison })),
        doctor: { config: path(doctorConfig, 'doctor config'), states: [...states] },
        contracts: comparisons.map(({ id, actionId }) => ({ generation: 'form', comparison: id,
          actions: states.map(stateId => ({ stateId, formId: contract.definition.formId, actionId })),
        })),
        browserEvidence: { path: path(browserReport, 'browser report'), profile: 'v4' as const,
          ...(requiredEngines.length === 0 ? {} : { requiredEngines }), ...(details ? { details: true } : {}),
          required: runs.map(({ id, engine, formId, action, location, captureIds }) => ({
            id, formId, actionId: action.id, location, ...captureIds, ...(engine === undefined ? {} : { engine }),
          })),
        },
      };
    },
  });
}
