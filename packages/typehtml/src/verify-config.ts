import { comparisonNames as profileNames, supportsVerifyProfile } from './contract/comparison-profiles.ts';
import { dirname, posix, resolve, win32 } from 'node:path';
import type { JsonObject, JsonValue } from './contract/strict-json.ts';
import { CAPTURE_STATE_ID } from './doctor/capture-redaction.ts';
import { MAX_SUBMISSION_SCENARIOS } from './testing/submission-report.ts';
import { fullSubmissionSteps, submissionSteps } from './testing/submission-steps.ts';
import { actionKey, type ContractLink, type VerifyStepKey } from './verify-links.ts';
import type { RequiredSubmissionScenario } from './verify-submission.ts';
import type { RequiredBrowserEvidence } from './verify-browser.ts';
import { uniqueBrowserEvidenceId } from './testing/browser-report.ts';
import { browserEvidenceLocation, pairedCaptureKeys, uniqueBrowserEvidenceEngine, type BrowserEvidenceEngine } from './testing/browser-pair-report.ts';
import { MAX_OUTPUT_CONSUMER_SAMPLES, outputConsumerPath, outputConsumerSampleId, outputConsumerSourcePaths } from './testing/output-consumer-evidence.ts';
import type { RequiredOutputConsumer } from './verify-output-consumer.ts';

export type VerifyConfigVersion = 1 | 2 | 3 | 4 | 5;

function object(value: JsonValue | undefined, path: string, keys: readonly string[]): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError(`${path} must be an object`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw new TypeError(`unknown verify option ${path}.${key}`);
  return value;
}

function text(value: JsonValue | undefined, path: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`${path} must be a non-empty string`);
  return value;
}

function list(value: JsonValue | undefined, path: string): JsonValue[] {
  if (!Array.isArray(value) || value.length === 0) throw new TypeError(`${path} must be a non-empty array`);
  return value;
}

function stepIndex(value: JsonValue | undefined, length: number, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= length) {
    throw new TypeError(`${path} must index an existing step`);
  }
  return value;
}

function stepKey(value: JsonValue | undefined, path: string, names: Set<string> | undefined, index: number): VerifyStepKey {
  if (names === undefined) return index;
  const id = text(value, path);
  if (!CAPTURE_STATE_ID.test(id) || names.has(id)) throw new TypeError(`${path} must be a unique step ID`);
  names.add(id);
  return id;
}

function stepReference(value: JsonValue | undefined, path: string, length: number, names: ReadonlySet<string> | undefined): VerifyStepKey {
  if (names === undefined) return stepIndex(value, length, path);
  if (typeof value !== 'string' || !names.has(value)) throw new TypeError(`${path} must name an existing step`);
  return value;
}

function parseLinks(value: JsonValue | undefined, states: readonly string[],
  generation: { count: number; names?: ReadonlySet<string> }, comparisons: { count: number; names?: ReadonlySet<string> },
): ContractLink[] {
  const selected = new Set(states);
  const usedStates = new Set<string>();
  const keys = new Set<string>();
  const links = list(value, '$.contracts').flatMap((value, index) => {
    const path = `$.contracts[${index}]`;
    const entry = object(value, path, ['generation', 'comparison', 'actions']);
    const generationKey = stepReference(entry.generation, `${path}.generation`, generation.count, generation.names);
    const comparisonKey = stepReference(entry.comparison, `${path}.comparison`, comparisons.count, comparisons.names);
    return list(entry.actions, `${path}.actions`).map((action, actionIndex) => {
      const location = `${path}.actions[${actionIndex}]`;
      const { stateId, formId, actionId } = object(action, location, ['stateId', 'formId', 'actionId']);
      const link = { generation: generationKey, comparison: comparisonKey, stateId: text(stateId, `${location}.stateId`),
        formId: text(formId, `${location}.formId`), actionId: text(actionId, `${location}.actionId`) };
      if (!selected.has(link.stateId)) throw new TypeError(`${location}.stateId must be selected in $.doctor.states`);
      const key = actionKey(link);
      if (keys.has(key)) throw new TypeError(`${location} duplicates a state, form, and action link`);
      keys.add(key);
      usedStates.add(link.stateId);
      return link;
    });
  });
  for (const state of states) if (!usedStates.has(state)) throw new TypeError(`missing contract links for selected state ${JSON.stringify(state)}`);
  return links;
}

export function verifyConfigVersion(value: JsonValue): VerifyConfigVersion {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 1;
  if (value.format === 'typehtml-verify/5') return 5;
  if (value.format === 'typehtml-verify/4') return 4;
  if (value.format === 'typehtml-verify/3') return 3;
  return value.format === 'typehtml-verify/2' ? 2 : 1;
}

export function parseVerifyWorkspaceConfig(value: JsonValue) {
  const incremental = value !== null && typeof value === 'object' && !Array.isArray(value) && value.format === 'typehtml-verify-workspace/2';
  const config = object(value, '$', incremental ? ['format', 'concurrency', 'projects', 'sharedInputs'] : ['format', 'concurrency', 'projects']);
  if (!incremental && config.format !== 'typehtml-verify-workspace/1') throw new TypeError('unsupported verify workspace config format');
  const concurrency = config.concurrency === undefined ? 2 : config.concurrency;
  if (typeof concurrency !== 'number' || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) {
    throw new TypeError('$.concurrency must be an integer from 1 to 8');
  }
  function relativePath(value: JsonValue | undefined, location: string) {
    const path = text(value, location);
    if (posix.isAbsolute(path) || win32.parse(path).root !== '') throw new TypeError(`${location} must be relative`);
    return path;
  }
  function inputs(value: JsonValue | undefined, location: string) {
    if (value === undefined) return;
    if (!Array.isArray(value) || value.length > 128) throw new TypeError(`${location} must contain at most 128 paths`);
    const paths = value.map((entry, index) => {
      const path = relativePath(entry, `${location}[${index}]`);
      if (path.length > 512 || /[\\:\x00-\x1f\x7f]/u.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new TypeError(`${location} must contain normalized relative paths with forward slashes`);
      }
      return path;
    });
    if (new Set(paths).size !== paths.length) throw new TypeError(`${location} must contain unique paths`);
    return paths;
  }
  const ids = new Set<string>();
  const projects = list(config.projects, '$.projects');
  if (projects.length > 32) throw new TypeError('$.projects must contain at most 32 projects');
  return { concurrency, sharedInputs: inputs(config.sharedInputs, '$.sharedInputs'), projects: projects.map((value, index) => {
    const path = `$.projects[${index}]`;
    const project = object(value, path, incremental ? ['id', 'root', 'config', 'runtimeInputs'] : ['id', 'root', 'config']);
    const id = text(project.id, `${path}.id`);
    if (!CAPTURE_STATE_ID.test(id) || ids.has(id.toLowerCase())) throw new TypeError(`${path}.id must be a unique project ID`);
    ids.add(id.toLowerCase());
    return { id, root: relativePath(project.root, `${path}.root`), config: relativePath(project.config, `${path}.config`),
      runtimeInputs: inputs(project.runtimeInputs, `${path}.runtimeInputs`) };
  }) };
}

export function parseVerifyConfig(value: JsonValue, configPath: string, version: VerifyConfigVersion) {
  const keys = ['format', 'root', 'generation', 'comparisons', 'doctor'];
  const linked = version >= 2;
  const named = version >= 3;
  const canonical = version >= 4;
  if (linked) keys.push('contracts', 'submissionFixtures', 'submissionSuites');
  if (named) keys.push('browserEvidence');
  if (version === 5) keys.push('outputConsumers');
  const config = object(value, '$', keys);
  if (config.format !== `typehtml-verify/${version}`) throw new TypeError('unsupported verify config format');
  const root = resolve(dirname(configPath), config.root === undefined ? '.' : text(config.root, '$.root'));
  const toPath = (value: JsonValue | undefined, location: string) => resolve(root, text(value, location));
  const generationNames = named ? new Set<string>() : undefined;
  const comparisonNames = named ? new Set<string>() : undefined;
  const generation = list(config.generation, '$.generation').map((value, index) => {
    const path = `$.generation[${index}]`;
    const keys = ['source', 'outDir', 'withFetch'];
    const step = object(value, path, named ? [...keys, 'id'] : keys);
    const key = stepKey(step.id, `${path}.id`, generationNames, index);
    if (step.withFetch !== undefined && typeof step.withFetch !== 'boolean') throw new TypeError(`${path}.withFetch must be a boolean`);
    return { key, contractPath: toPath(step.source, `${path}.source`), outDir: toPath(step.outDir, `${path}.outDir`), rootDir: root,
      ...(step.withFetch === undefined ? {} : { withFetch: step.withFetch }),
    };
  });
  const comparisons = list(config.comparisons, '$.comparisons').map((value, index) => {
    const path = `$.comparisons[${index}]`;
    const keys = ['before', 'after', 'failOn'];
    if (linked) keys.push('profile');
    if (named) keys.push('id');
    if (canonical) keys.push('actionId');
    const step = object(value, path, keys);
    const key = stepKey(step.id, `${path}.id`, comparisonNames, index);
    const failOn = step.failOn === undefined ? 'breaking' : step.failOn;
    if (failOn !== 'breaking' && failOn !== 'any-risk') throw new TypeError(`${path}.failOn must be breaking or any-risk`);
    const profile = step.profile === undefined ? 'v2' : step.profile;
    if (!supportsVerifyProfile(profile, version)) {
      const allowed = profileNames.filter(name => supportsVerifyProfile(name, version));
      throw new TypeError(path + '.profile must be ' + allowed.slice(0, -1).join(', ') + ' or ' + allowed.at(-1));
    }
    return { key, before: toPath(step.before, `${path}.before`), after: toPath(step.after, `${path}.after`), failOn, profile,
      actionId: canonical ? text(step.actionId, `${path}.actionId`) : undefined,
    } as const;
  });
  const doctor = object(config.doctor, '$.doctor', ['config', 'states']);
  const states = list(doctor.states, '$.doctor.states').map((value, index) => text(value, `$.doctor.states[${index}]`));
  if (new Set(states).size !== states.length || states.some((state) => !CAPTURE_STATE_ID.test(state))) {
    throw new TypeError('$.doctor.states must contain unique capture state IDs');
  }
  const links = linked ? parseLinks(config.contracts, states,
    { count: generation.length, names: generationNames }, { count: comparisons.length, names: comparisonNames },
  ) : undefined;
  const fixtures = config.submissionFixtures === undefined ? [] : list(config.submissionFixtures, '$.submissionFixtures')
    .map((file, index) => toPath(file, `$.submissionFixtures[${index}]`));
  if (new Set(fixtures).size !== fixtures.length) throw new TypeError('submission fixture paths must be unique');
  const suites = config.submissionSuites === undefined ? [] : list(config.submissionSuites, '$.submissionSuites').map((value, index) => {
    const path = '$.submissionSuites[' + index + ']';
    const suite = object(value, path, ['path', 'required']);
    const ids = new Set<string>();
    const required = list(suite.required, path + '.required');
    if (required.length > MAX_SUBMISSION_SCENARIOS) throw new TypeError(path + '.required has too many scenarios');
    return { path: toPath(suite.path, path + '.path'), required: required.map((value, index): RequiredSubmissionScenario => {
      const location = path + '.required[' + index + ']';
      const keys = ['id', 'formId', 'actionId', 'statuses', 'requireUploadCleanup'];
      if (named) keys.push('requireRejectionCapture');
      const spec = object(value, location, keys);
      const id = text(spec.id, location + '.id');
      if (!CAPTURE_STATE_ID.test(id) || ids.has(id.toLowerCase())) throw new TypeError(location + '.id must be a unique scenario ID');
      ids.add(id.toLowerCase());
      const statuses = spec.statuses === undefined ? undefined : list(spec.statuses, location + '.statuses');
      const steps = statuses === undefined ? undefined : submissionSteps(statuses, named);
      if (statuses !== undefined && steps === undefined) throw new TypeError(location + '.statuses must declare a supported HTTP sequence');
      const requireUploadCleanup = spec.requireUploadCleanup;
      if (requireUploadCleanup !== undefined && typeof requireUploadCleanup !== 'boolean') throw new TypeError(location + '.requireUploadCleanup must be a boolean');
      const requireRejectionCapture = spec.requireRejectionCapture;
      if (requireRejectionCapture !== undefined && typeof requireRejectionCapture !== 'boolean') {
        throw new TypeError(location + '.requireRejectionCapture must be a boolean');
      }
      if (requireRejectionCapture === true && steps !== undefined && !steps.some(({ phase }) => phase === 'rejected')) {
        throw new TypeError(location + '.requireRejectionCapture requires a rejection sequence');
      }
      return { id, formId: text(spec.formId, location + '.formId'), actionId: text(spec.actionId, location + '.actionId'),
        statuses: steps?.map(({ status }) => status), requireUploadCleanup, requireRejectionCapture };
    }) };
  });
  if (new Set([...fixtures, ...suites.map(({ path }) => path)]).size !== fixtures.length + suites.length) {
    throw new TypeError('submission evidence paths must be unique');
  }
  let browserEvidence: RequiredBrowserEvidence | undefined;
  if (config.browserEvidence !== undefined) {
    const evidence = object(config.browserEvidence, '$.browserEvidence', ['path', 'required', 'profile', ...(canonical ? ['requiredEngines', 'details'] : [])]);
    const profile = evidence.profile === undefined ? 'v1' : evidence.profile;
    if (canonical ? profile !== 'v4' : profile !== 'v1' && profile !== 'v2' && profile !== 'v3') throw new TypeError(canonical ? `verify/${version} requires browser evidence profile v4` : '$.browserEvidence.profile must be v1, v2, or v3');
    if (profile !== 'v1' && profile !== 'v2' && profile !== 'v3' && profile !== 'v4') throw new TypeError('invalid browser evidence profile');
    const paired = profile === 'v3' || profile === 'v4';
    const path = toPath(evidence.path, '$.browserEvidence.path');
    if (fixtures.includes(path) || suites.some((suite) => suite.path === path)) throw new TypeError('submission evidence paths must be unique');
    const specs = list(evidence.required, '$.browserEvidence.required');
    if (specs.length > MAX_SUBMISSION_SCENARIOS) throw new TypeError('too many required browser scenarios');
    if (evidence.details !== undefined && typeof evidence.details !== 'boolean') throw new TypeError('$.browserEvidence.details must be a boolean');
    const engines = new Set<BrowserEvidenceEngine>();
    if (evidence.requiredEngines !== undefined) {
      for (const engine of list(evidence.requiredEngines, '$.browserEvidence.requiredEngines')) uniqueBrowserEvidenceEngine(engine, engines);
    }
    const engineRules = new Map([...engines].map(engine => [engine, new Map<string, string>()]));
    const ids = new Set<string>();
    const captureIds = new Set<string>();
    const linkedActions = new Set(links?.map(actionKey));
    const required = specs.map((value, index) => {
      const location = '$.browserEvidence.required[' + index + ']';
      const keys = ['id', 'formId', 'actionId', ...(paired ? [...pairedCaptureKeys, 'location'] : ['initialStateId', 'invalidStateId'])];
      if (profile === 'v2') keys.push('statuses');
      if (engines.size > 0) keys.push('engine');
      const rule = object(value, location, keys);
      const engine = [...engines].find(engine => engine === rule.engine);
      if (engines.size > 0 && engine === undefined) throw new TypeError(location + '.engine must name a required browser engine');
      const id = uniqueBrowserEvidenceId(rule.id, ids, location + '.id', engine);
      const formId = text(rule.formId, location + '.formId');
      const actionId = text(rule.actionId, location + '.actionId');
      if (paired) {
        const captureStateIds = pairedCaptureKeys.map((key) => uniqueBrowserEvidenceId(rule[key], captureIds, location + '.' + key));
        if (captureStateIds.some((stateId) => !linkedActions.has(actionKey({ stateId, formId, actionId })))) {
          throw new TypeError(location + ' must name contract links for all browser capture states');
        }
        const destination = browserEvidenceLocation(rule.location);
        if (engine !== undefined) engineRules.get(engine)!.set(id, JSON.stringify([formId, actionId, destination]));
        return { id, formId, actionId, captureStateIds, location: destination, ...(engine === undefined ? {} : { engine }) };
      }
      const plan = profile === 'v1' ? fullSubmissionSteps : submissionSteps(list(rule.statuses, location + '.statuses'), true);
      if (plan === undefined) throw new TypeError(location + '.statuses must declare a supported browser HTTP sequence');
      const captureStateIds = [uniqueBrowserEvidenceId(rule.initialStateId, captureIds, location + '.initialStateId')];
      if (plan.some(({ phase }) => phase === 'invalid')) {
        captureStateIds.push(uniqueBrowserEvidenceId(rule.invalidStateId, captureIds, location + '.invalidStateId'));
      } else if (rule.invalidStateId !== undefined) {
        throw new TypeError(location + '.invalidStateId requires a 422 step');
      }
      if (captureStateIds.some((stateId) => !linkedActions.has(actionKey({ stateId, formId, actionId })))) {
        throw new TypeError(location + (profile === 'v1' ? ' must name contract links for both browser capture states'
          : ' must name contract links for all browser capture states'));
      }
      return { id, formId, actionId, captureStateIds, statuses: plan.map(({ status }) => status) };
    });
    const [reference, ...otherEngines] = engineRules.values();
    if (reference !== undefined && otherEngines.some(rules => rules.size !== reference.size ||
        [...reference].some(([id, signature]) => rules.get(id) !== signature))) {
      throw new TypeError('each required browser engine must cover the same scenarios, actions, and destinations');
    }
    if (canonical) {
      const observed = new Set(required.map(({ formId, actionId }) => JSON.stringify([formId, actionId])));
      if (links?.some(({ formId, actionId }) => !observed.has(JSON.stringify([formId, actionId])))) throw new TypeError(`verify/${version} requires observed browser POSTs for every linked action`);
    }
    browserEvidence = { path, profile, required, matrix: engines.size > 0, details: evidence.details === true };
  }
  if (version === 4 && browserEvidence === undefined) throw new TypeError('verify/4 requires browser evidence profile v4');
  const outputConsumers: RequiredOutputConsumer[] = [];
  if (version === 5) {
    const entries = list(config.outputConsumers, '$.outputConsumers');
    if (entries.length > 64) throw new TypeError('$.outputConsumers must contain at most 64 entries');
    const paths = new Set<string>();
    const ids = new Set<string>();
    for (const [index, value] of entries.entries()) {
      const location = `$.outputConsumers[${index}]`;
      const entry = object(value, location, ['comparison', 'path', 'requiredSamples', 'sources']);
      const comparison = text(entry.comparison, location + '.comparison');
      if (!comparisonNames?.has(comparison) || ids.has(comparison)) {
        throw new TypeError(location + '.comparison must name a unique existing comparison step');
      }
      const path = outputConsumerPath(entry.path, location + '.path');
      if (paths.has(path)) throw new TypeError('output consumer evidence paths must be unique');
      const samples = list(entry.requiredSamples, location + '.requiredSamples').map(value => text(value, location + '.requiredSamples'));
      if (samples.length > MAX_OUTPUT_CONSUMER_SAMPLES || new Set(samples).size !== samples.length ||
          samples.some(id => !outputConsumerSampleId.test(id))) {
        throw new TypeError(location + '.requiredSamples must contain at most 128 unique sample IDs');
      }
      const sources = outputConsumerSourcePaths(entry.sources, location + '.sources');
      if (sources.includes(path)) throw new TypeError(location + '.sources must not include the evidence file');
      ids.add(comparison);
      paths.add(path);
      outputConsumers.push({ comparison, path, samples, sources });
    }
  }
  return { root, generation, comparisons, doctor: { config: toPath(doctor.config, '$.doctor.config'), states }, links, fixtures, suites, browserEvidence, outputConsumers };
}
