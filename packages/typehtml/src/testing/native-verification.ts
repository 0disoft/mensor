import type { NativeComparisonProfile } from '../contract/comparison-profiles.ts';
import { win32 } from 'node:path';
import { validateNativeFormActions, type NativeFormActions, type NativeFormActionTarget } from '../form/native-actions.ts';
import { validateFormAddress } from '../form/form-options.ts';
import { uniqueBrowserEvidenceId } from './browser-report.ts';
import { browserEvidenceLocation } from './browser-pair-report.ts';
import { MAX_SUBMISSION_SCENARIOS } from './submission-report.ts';
import { fullSubmissionSteps } from './submission-steps.ts';
import type { FormSubmissionFixtureOptions, FormSubmissionScenario } from './submission-fixture.ts';

interface NativeVerificationContract {
  readonly source: string;
  readonly baseline: string;
  readonly outDir: string;
  /** Defaults to action-1, action-2, and so on in native submitter order. */
  readonly stepId?: string;
  readonly profile?: NativeComparisonProfile;
  readonly failOn?: 'breaking' | 'any-risk';
}
interface NativeVerificationScenario {
  readonly id: string;
  readonly actionId: string;
  readonly initial: Omit<FormSubmissionFixtureOptions['initial'], 'bindings'>;
  readonly invalid: Omit<FormSubmissionFixtureOptions['invalid'], 'bindings'>;
  readonly corrected: FormSubmissionFixtureOptions['corrected'];
}
export interface NativeFormVerificationOptions {
  /** Keys are the action IDs declared by the native form. */
  readonly contracts: Readonly<Record<string, NativeVerificationContract>>;
  readonly scenarios: readonly NativeVerificationScenario[];
}
export interface NativeVerificationEvidence {
  /** Paths are interpreted relative to the verify config's declared root. */
  readonly doctorConfig: string;
  readonly root?: string;
  readonly submissionReport?: string;
  readonly browserReport?: string;
}

interface VerificationContract {
  readonly actionId: string;
  readonly formId: string;
  readonly states: readonly string[];
  readonly generation: { id: string; source: string; outDir: string };
  readonly comparison: { id: string; before: string; after: string; failOn: 'breaking' | 'any-risk'; profile: NativeComparisonProfile };
}

type RecoveryScenario = FormSubmissionScenario & Readonly<Pick<FormSubmissionFixtureOptions, 'invalid' | 'corrected'>>;
const planContracts = new WeakMap<object, readonly VerificationContract[]>();

function nonemptyPath(path: string, option: string): string {
  if (typeof path !== 'string' || path.length === 0) throw new TypeError(option + ' must be a non-empty path');
  return path;
}

function verificationPlan(contracts: readonly VerificationContract[], scenarios: readonly RecoveryScenario[]) {
  const required = scenarios.map(({ id, formId, action, initial, invalid }) =>
    ({ id, formId, actionId: action.id, initialStateId: initial.id, invalidStateId: invalid.id }));
  const states = required.flatMap(({ initialStateId, invalidStateId }) => [initialStateId, invalidStateId]);
  const inputs = contracts.map(({ generation }) => ({ kind: 'form-projection' as const, path: generation.outDir + '/form-check.generated.json' }));
  function config({ doctorConfig, root, submissionReport, browserReport }: NativeVerificationEvidence) {
    return {
      format: 'typehtml-verify/3' as const, ...(root === undefined ? {} : { root }),
      generation: contracts.map(({ generation }) => ({ ...generation })),
      comparisons: contracts.map(({ comparison }) => ({ ...comparison })),
      doctor: { config: nonemptyPath(doctorConfig, 'Doctor config'), states: [...states] },
      contracts: contracts.map(({ actionId, formId, states, generation, comparison }) => ({ generation: generation.id, comparison: comparison.id,
        actions: states.map((stateId) => ({ stateId, formId, actionId })),
      })),
      ...(submissionReport === undefined ? {} : { submissionSuites: [{
        path: nonemptyPath(submissionReport, 'submission report'),
        required: required.map(({ id, formId, actionId }) => ({ id, formId, actionId, statuses: fullSubmissionSteps.map(({ status }) => status) })),
      }] }),
      ...(browserReport === undefined ? {} : { browserEvidence: {
        path: nonemptyPath(browserReport, 'browser report'), required: required.map((rule) => ({ ...rule })),
      } }),
    };
  }
  const plan = { scenarios, inputs, config };
  planContracts.set(plan, contracts);
  return plan;
}

export type NativeFormVerificationPlan = ReturnType<typeof verificationPlan>;

/** Derive /3 capture selections and contract links from an existing native verification plan. */
export function definePairedBrowserVerification(plan: NativeFormVerificationPlan) {
  const contracts = planContracts.get(plan);
  if (contracts === undefined) throw new TypeError('expected a native form verification plan');
  const statesByForm = new Map<string, string[]>();
  const states: string[] = [];
  const scenarios = plan.scenarios.map((scenario, index) => {
    const prefix = `pair-${index + 1}`;
    const captureIds = {
      nativeInitialStateId: prefix + '-native-initial', nativeInvalidStateId: prefix + '-native-invalid',
      enhancedInitialStateId: prefix + '-enhanced-initial', enhancedDomStateId: prefix + '-enhanced-dom',
    };
    const ids = Object.values(captureIds);
    states.push(...ids);
    const formStates = statesByForm.get(scenario.formId) ?? [];
    formStates.push(...ids);
    statesByForm.set(scenario.formId, formStates);
    return { ...scenario, location: browserEvidenceLocation(scenario.corrected.location), captureIds };
  });
  const config = ({ doctorConfig, root, browserReport }: Required<Pick<NativeVerificationEvidence, 'doctorConfig' | 'browserReport'>> &
    Pick<NativeVerificationEvidence, 'root'>,
  ) => {
    const base = plan.config({ doctorConfig, root });
    return { ...base, doctor: { ...base.doctor, states: [...states] }, contracts: contracts.map(({ actionId, formId, generation, comparison }) => ({
      generation: generation.id, comparison: comparison.id,
      actions: (statesByForm.get(formId) ?? []).map((stateId) => ({ stateId, formId, actionId })),
    })), browserEvidence: { path: nonemptyPath(browserReport, 'browser report'), profile: 'v3' as const,
      required: scenarios.map(({ id, formId, action, location, captureIds }) => ({ id, formId, actionId: action.id, location, ...captureIds })),
    } };
  };
  return { scenarios, inputs: plan.inputs, config };
}

/** Derive fixture selections and named CI links from the actions the application already renders. */
export function defineNativeFormVerification(primary: NativeFormActionTarget, native: NativeFormActions, options: NativeFormVerificationOptions): NativeFormVerificationPlan {
  const { binding, viewOptions: { additionalActions } } = native;
  validateFormAddress(primary);
  validateNativeFormActions(primary, additionalActions);
  if (binding.actionId !== primary.id || additionalActions.length !== (binding.additionalActionIds?.length ?? 0) ||
      additionalActions.some(({ form }, index) => form.id !== binding.additionalActionIds?.[index])) {
    throw new TypeError('verification actions do not match the native form binding');
  }
  const targets = new Map<string, { path: string; submitter: 'primary' | 'secondary'; skipValidation: boolean }>([
    [primary.id, { path: primary.path, submitter: 'primary', skipValidation: false }],
  ]);
  for (const { form, formNoValidate } of additionalActions) {
    targets.set(form.id, { path: form.path, submitter: 'secondary', skipValidation: formNoValidate ?? false });
  }
  if (Object.keys(options.contracts).length !== targets.size || [...targets.keys()].some((id) => !Object.hasOwn(options.contracts, id))) {
    throw new TypeError('verification requires one explicit contract for each native action');
  }
  const stepIds = new Set<string>();
  const contracts = [...targets.keys()].map((actionId, index) => {
    const mapping = options.contracts[actionId]!;
    const source = nonemptyPath(mapping.source, 'contract source');
    const outDir = nonemptyPath(mapping.outDir, 'generation output');
    const before = nonemptyPath(mapping.baseline, 'baseline contract');
    const id = uniqueBrowserEvidenceId(mapping.stepId ?? 'action-' + (index + 1), stepIds, 'verification step ID');
    return { actionId, generation: { id, source, outDir },
      comparison: { id, before, after: source, failOn: mapping.failOn ?? 'any-risk', profile: mapping.profile ?? 'v5' } };
  });
  if (new Set(contracts.map(({ generation }) => generation.outDir)).size !== contracts.length) {
    throw new TypeError('native action contracts must have distinct generation outputs');
  }
  if (options.scenarios.length < 1 || options.scenarios.length > MAX_SUBMISSION_SCENARIOS) throw new TypeError('invalid native verification scenario count');
  const ids = new Set<string>();
  const captureIds = new Set<string>();
  const planned = options.scenarios.map(({ id, actionId, initial, invalid, corrected }) => {
    uniqueBrowserEvidenceId(id, ids, 'verification scenario ID');
    uniqueBrowserEvidenceId(initial.id, captureIds, 'verification capture state ID');
    uniqueBrowserEvidenceId(invalid.id, captureIds, 'verification capture state ID');
    const target = targets.get(actionId);
    if (target === undefined) throw new TypeError('verification scenario must select a declared native action');
    return {
      id, formId: binding.formId, action: { id: actionId, path: target.path }, submitter: target.submitter, skipValidation: target.skipValidation,
      initial: { ...initial, bindings: [binding] }, invalid: { ...invalid, bindings: [binding] }, corrected: { ...corrected },
    } satisfies RecoveryScenario;
  });
  const states = planned.flatMap(({ initial, invalid }) => [initial.id, invalid.id]);
  return verificationPlan(contracts.map((contract) => ({ ...contract, formId: binding.formId, states })), planned);
}

/** Combine plans with caller-chosen step namespaces in one app's existing verify/3 format. */
export function composeNativeFormVerification(plans: Readonly<Record<string, NativeFormVerificationPlan>>): NativeFormVerificationPlan {
  const namespaces = new Set<string>();
  const scenarioIds = new Set<string>();
  const captureIds = new Set<string>();
  const stepIds = new Set<string>();
  const actionIds = new Set<string>();
  const outputs: string[] = [];
  const contracts: VerificationContract[] = [];
  const scenarios: RecoveryScenario[] = [];

  for (const [namespace, plan] of Object.entries(plans)) {
    uniqueBrowserEvidenceId(namespace, namespaces, 'verification namespace');
    const actions = planContracts.get(plan);
    if (actions === undefined) throw new TypeError('expected a native form verification plan for ' + namespace);
    for (const { generation, comparison, actionId, ...contract } of actions) {
      // A portable plan must keep generated directories distinct on case-insensitive filesystems too.
      const directory = win32.normalize(generation.outDir).replace(/\\+$/u, '').toLowerCase() + '\\';
      const output = directory === '.\\' ? '' : directory;
      if (outputs.some((path) => path.startsWith(output) || output.startsWith(path))) {
        throw new TypeError('overlapping verification generation output: ' + generation.outDir);
      }
      outputs.push(output);
      if (actionIds.has(actionId)) throw new TypeError('duplicate verification action ID: ' + actionId);
      actionIds.add(actionId);
      const id = uniqueBrowserEvidenceId(namespace + '-' + generation.id, stepIds, 'composed verification step ID');
      contracts.push({ ...contract, actionId, generation: { ...generation, id }, comparison: { ...comparison, id } });
    }
    for (const scenario of plan.scenarios) {
      uniqueBrowserEvidenceId(scenario.id, scenarioIds, 'verification scenario ID');
      uniqueBrowserEvidenceId(scenario.initial.id, captureIds, 'verification capture state ID');
      uniqueBrowserEvidenceId(scenario.invalid.id, captureIds, 'verification capture state ID');
      scenarios.push(scenario);
    }
  }
  if (scenarios.length < 1 || scenarios.length > MAX_SUBMISSION_SCENARIOS) throw new TypeError('invalid composed verification scenario count');
  return verificationPlan(contracts, scenarios);
}
