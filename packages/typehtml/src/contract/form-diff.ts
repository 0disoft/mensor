import { cacheableComparison, comparisonProfiles, type ComparisonProfile } from './comparison-profiles.ts';
import { realpath } from 'node:fs/promises';
import { canonicalJson } from './canonical-json.ts';
import { readContractSnapshot, type ContractSnapshot, type ContractSnapshotCache } from './json-snapshot.ts';
import { FORM_FORMAT } from '../form/definition.ts';
import { formFromSnapshot } from '../form/manifest.ts';
import { wireFormFromSnapshot, WIRE_FORM_FORMAT, type DefinedWireForm, type WireFormDefinition } from '../form/wire-manifest.ts';
import type { FormReadLimits } from '../runtime/wire.ts';
import type { FormField } from '../form/fields.ts';
import type { InputDigest, InputDigestSink } from './behavior.ts';
import { compareMultipartFileLimit, compareRichDeclarations, type AddFormChange, type CountEvidence } from './form-diff-rich.ts';
import { replayPolicy, createTransportReplay, limitReplayTargets, type ReplayForm, type ReplayTarget, type ReplayUnknownReason, type TransportWitness } from './form-diff-replay.ts';
import { FORM_CONTRACT_FORMAT, contractAction, type DefinedFormContract, type FormContractAction } from '../form/contract.ts';
import { contractFromSnapshot } from '../form/contract-projection.ts';
import { describeOutputChanges, type OutputChangeDetail } from './form-diff-output.ts';
import type { OutputContract } from './types.ts';

type Effect = 'breaking' | 'compatible' | 'unknown';
type Change = Readonly<{ path: string; effect: Effect; message: string; outputChanges?: readonly OutputChangeDetail[] }>;
type DecodedShape = 'changed' | 'unchanged' | 'unknown';
type Field = Readonly<{ required: boolean; rule: FormField }>;
type FormDeclaration = Readonly<{
  format: string; id: string; path: string; fields: ReadonlyMap<string, Field>; limits: Required<FormReadLimits>;
  requestKey: boolean; multipart?: WireFormDefinition['multipart']; collections?: WireFormDefinition['collections'];
  uploads?: WireFormDefinition['uploads']; output?: FormContractAction['output'] | OutputContract; rich?: DefinedWireForm; form: ReplayForm;
  identity?: Readonly<{ formId: string; primaryActionId: string; contractSha256: string; formNoValidate: boolean }>;
  canonical?: DefinedFormContract;
}>;
type DeclaredForm = FormDeclaration & Readonly<{ source: InputDigest & { behaviorSha256: string } }>;

// Only verification's bounded cache shares these snapshots. File provenance belongs to the read.
const snapshotDeclarations = new WeakMap<ContractSnapshot, FormDeclaration>();

async function readDeclaredForm(path: string, onInput?: InputDigestSink, snapshots?: ContractSnapshotCache, actionId?: string): Promise<DeclaredForm> {
  const selected = onInput === undefined ? path : await realpath(path);
  const snapshot = await readContractSnapshot(selected, onInput, snapshots);
  let declaration = snapshot.format === FORM_CONTRACT_FORMAT ? undefined : snapshotDeclarations.get(snapshot);
  if (declaration === undefined) {
    declaration = compileDeclaration(snapshot, actionId);
    if (snapshots !== undefined && snapshot.format !== FORM_CONTRACT_FORMAT) snapshotDeclarations.set(snapshot, declaration);
  }
  return { ...declaration, source: { path: selected, sha256: snapshot.sourceSha256, behaviorSha256: declaration.identity?.contractSha256 ?? declaration.form.behaviorSha256 } };
}

function compileDeclaration(snapshot: ContractSnapshot, actionId?: string): FormDeclaration {
  const { format } = snapshot;
  if (format === FORM_FORMAT) {
    const { form } = formFromSnapshot(snapshot);
    const required = new Set(form.input.schema.required);
    const fields = new Map(Object.entries(form.input.schema.properties).map(([name, rule]) => [name, { rule, required: required.has(name) }]));
    return { format, id: form.id, path: form.path, fields, limits: form.limits, requestKey: form.definition.protocol !== undefined, output: form.output, form };
  }
  if (format === WIRE_FORM_FORMAT) {
    const { form } = wireFormFromSnapshot(snapshot);
    return wireDeclaration(form);
  }
  if (format === FORM_CONTRACT_FORMAT) {
    const form = contractFromSnapshot(snapshot);
    if (actionId === undefined && Object.keys(form.actions).length !== 1) throw new TypeError('select an action ID when comparing a multi-action contract');
    const action = contractAction(form, actionId ?? form.definition.primaryActionId);
    return { ...wireDeclaration(action.wire), format, output: action.declaration.output, canonical: form,
      identity: { formId: action.formId, primaryActionId: form.definition.primaryActionId, contractSha256: action.contractSha256, formNoValidate: action.declaration.formNoValidate === true },
    };
  }
  throw new TypeError(`expected ${FORM_FORMAT}, ${WIRE_FORM_FORMAT}, or ${FORM_CONTRACT_FORMAT} manifest`);
}

function wireDeclaration(form: DefinedWireForm): FormDeclaration {
  const { multipart, collections, uploads, protocol, limits } = form.definition;
  const fields = new Map(Object.entries(form.prepared.fixedDeclarations).map(([name, { required, ...rule }]) => [name, {
    rule, required: required === true || rule.type === 'array' && (rule.minItems ?? 0) > 0,
  }]));
  return { format: WIRE_FORM_FORMAT, id: form.id, path: form.path, fields, limits, requestKey: protocol !== undefined, multipart, collections, uploads, rich: form, form };
}

function equal(before: unknown, after: unknown): boolean {
  return before === after || before !== undefined && after !== undefined && canonicalJson(before) === canonicalJson(after);
}

function pointer(name: string): string {
  return name.replaceAll('~', '~0').replaceAll('/', '~1');
}

function canonicalOutput(output: FormDeclaration['output']): output is FormContractAction['output'] {
  return output === 'opaque' || output !== undefined && 'type' in output;
}

function missingValue(field: Field): DecodedShape {
  if (field.required) return 'unchanged';
  const { type } = field.rule;
  return type === 'array' || type === 'boolean' ? 'changed' : 'unchanged';
}

/** Direction is reported only for intervals over an unchanged, supported codec. */
function compareIntervals(before: Field, after: Field): Effect | undefined {
  const { control: _beforeControl, ...oldRule } = before.rule;
  const { control: _afterControl, ...newRule } = after.rule;
  if (equal(oldRule, newRule)) return 'compatible';
  if (oldRule.type === 'string' && newRule.type === 'string') {
    if ([oldRule, newRule].some((rule) => rule.const !== undefined || rule.enum !== undefined || rule.pattern !== undefined)) return;
    return (newRule.minLength ?? 0) > (oldRule.minLength ?? 0)
      || (newRule.maxLength ?? Infinity) < (oldRule.maxLength ?? Infinity) ? 'breaking' : 'compatible';
  }
  if (oldRule.type === 'integer' && newRule.type === 'integer') {
    if ([oldRule, newRule].some((rule) => rule.const !== undefined || rule.enum !== undefined)) return;
    return (newRule.minimum ?? -Number.MAX_SAFE_INTEGER) > (oldRule.minimum ?? -Number.MAX_SAFE_INTEGER)
      || (newRule.maximum ?? Number.MAX_SAFE_INTEGER) < (oldRule.maximum ?? Number.MAX_SAFE_INTEGER) ? 'breaking' : 'compatible';
  }
  if (oldRule.type === 'array' && newRule.type === 'array' && equal(oldRule.items, newRule.items)) {
    const min = (field: Field, minItems = 0) => Math.max(field.required ? 1 : 0, minItems);
    return min(after, newRule.minItems) > min(before, oldRule.minItems)
      || (newRule.maxItems ?? Infinity) < (oldRule.maxItems ?? Infinity) ? 'breaking' : 'compatible';
  }
}

function addComparisons(before: DeclaredForm, after: DeclaredForm, version: ComparisonProfile) {
  const changes: Change[] = [];
  const shapes: DecodedShape[] = [];
  const evidence: (CountEvidence | undefined)[] = [];
  const replayTargets = new Map<number, readonly ReplayTarget[]>();
  // A canonical comparison is scoped to the selected action, including the
  // shared transport. Keep raw file digests for provenance in the report.
  const sameDeclaration = before.identity !== undefined && after.identity !== undefined
    ? before.identity.contractSha256 === after.identity.contractSha256
    : before.source.sha256 === after.source.sha256;
  if (sameDeclaration) {
    return { status: 'compatible' as const, changes, shapes, evidence, replayTargets };
  }
  const profile = comparisonProfiles[version];
  const withReplay = profile.replay !== 'none';
  const canonical = before.identity === undefined ? undefined : { id: before.id, primary: before.id === before.identity.primaryActionId };
  const add: AddFormChange = (path, effect, message, decoded = 'unchanged', counts, targets) => {
    if (targets?.length) replayTargets.set(changes.length, targets);
    changes.push({ path, effect, message });
    shapes.push(decoded);
    evidence.push(counts);
  };
  if (before.path !== after.path) add('/path', 'breaking', 'Existing forms submit to a different path.');
  if (before.id !== after.id) add('/id', 'unknown', 'The form ID changed. Review Doctor bindings and consumers of generated IDs.');
  if (before.identity !== undefined && after.identity !== undefined) {
    if (before.identity.formId !== after.identity.formId) add('/formId', 'breaking', 'The native form and response identify a different form.');
    if (before.identity.primaryActionId !== after.identity.primaryActionId) add('/primaryActionId', 'breaking', 'Implicit submissions can select a different action.');
    if (before.identity.formNoValidate !== after.identity.formNoValidate) add('/formNoValidate', 'unknown', 'Native submitter validation changed.');
  }
  if (before.requestKey !== after.requestKey) add('/protocol/requestKey', 'breaking', 'The declared request-key protocol changed.');
  if ((before.multipart === undefined) !== (after.multipart === undefined)) {
    add('/multipart', 'breaking', 'The form requires a different content type.');
  } else if (withReplay && before.multipart !== undefined && after.multipart !== undefined) {
    for (const key of Object.keys(before.multipart).sort() as (keyof NonNullable<DeclaredForm['multipart']>)[]) {
      const previous = before.multipart[key]!;
      const next = after.multipart[key]!;
      if (previous < next) add(`/multipart/${key}`, 'compatible', 'The multipart limit was raised.');
      if (previous > next) add(`/multipart/${key}`, 'unknown', 'The multipart limit was reduced. No replay has established a rejection.',
        'unchanged', undefined, limitReplayTargets('multipart', key, next));
    }
  } else if (!equal(before.multipart, after.multipart)) {
    if (profile.counts && before.rich !== undefined && after.rich !== undefined) compareMultipartFileLimit(before.rich, after.rich, add, equal, canonical);
    else add('/multipart', 'unknown', 'Multipart limits changed. Review existing uploads.');
  }
  for (const key of Object.keys(before.limits).sort() as (keyof FormReadLimits)[]) {
    if (before.limits[key] === after.limits[key]) continue;
    if (withReplay && before.multipart !== undefined && after.multipart !== undefined && (key === 'maxBytes' || key === 'readTimeoutMs')) {
      add(`/limits/${key}`, 'compatible', 'The multipart reader uses its own setting for this limit.');
    } else if (before.limits[key] > after.limits[key]) {
      add(`/limits/${key}`, withReplay ? 'unknown' : 'breaking',
        withReplay ? 'The transport limit was reduced. No replay has established a rejection.' : 'The limit was reduced.',
        'unchanged', undefined, withReplay ? limitReplayTargets('limits', key, after.limits[key]) : undefined);
    }
    else if (before.limits[key] < after.limits[key]) add(`/limits/${key}`, 'compatible', 'The limit was raised for existing submissions.');
  }
  if (before.format !== after.format) {
    add('/format', 'unknown', 'The form profile changed. Field and output compatibility must be reviewed separately.', 'unknown');
  } else {
    for (const name of [...new Set([...before.fields.keys(), ...after.fields.keys()])].sort()) {
      const oldField = before.fields.get(name);
      const newField = after.fields.get(name);
      const path = `${before.format === FORM_FORMAT ? '/input/properties' : '/fields'}/${pointer(name)}`;
      if (newField === undefined) add(path, 'breaking', 'Submissions containing this removed field can be rejected.', missingValue(oldField!));
      else if (oldField === undefined) {
        const shape = missingValue(newField);
        const indexedDefault = version !== 'v1' && shape === 'changed' && name.includes('[');
        add(path, newField.required ? 'breaking' : indexedDefault ? 'unknown' : 'compatible', newField.required ? 'A required field was added.'
          : indexedDefault ? 'A default at a fixed array index can alter array contiguity; review old submissions.'
          : version !== 'v1' && shape === 'changed' ? `An omitted field now decodes to ${newField.rule.type === 'boolean' ? 'false' : '[]'}.` : 'An optional field was added.', shape);
      }
      else {
        if (oldField.required !== newField.required) add(path, newField.required ? 'breaking' : 'compatible', newField.required ? 'The field became required.' : 'The field became optional.');
        if (!equal(oldField.rule, newField.rule)) {
          const effect = version !== 'v1' ? compareIntervals(oldField, newField) : undefined;
          add(path, effect ?? 'unknown', effect === undefined ? 'The field codec or constraints changed.'
            : effect === 'breaking' ? 'A declared input interval narrowed.' : 'The accepted declaration interval was preserved or widened.',
          effect === undefined ? 'unknown' : 'unchanged');
        }
      }
    }
    if ((profile.counts || withReplay) && before.rich !== undefined && after.rich !== undefined) {
      compareRichDeclarations(before.rich, after.rich, add, equal, pointer, profile.counts, canonical,
        keyedReplayActions(before, after, profile.replay) !== undefined);
    } else {
      if (!equal(before.collections, after.collections)) add('/collections', 'unknown', 'Collection declarations changed.', 'unknown');
      if (!equal(before.uploads, after.uploads)) add('/uploads', 'unknown', 'File field declarations changed.', 'unknown');
    }
    if (!equal(before.output, after.output)) {
      add('/output', 'unknown', 'The declared public output changed.');
      if (canonicalOutput(before.output) && canonicalOutput(after.output)) {
        const outputChanges = describeOutputChanges(before.output, after.output);
        if (outputChanges.length > 0) changes[changes.length - 1] = { ...changes[changes.length - 1]!, outputChanges };
      }
    }
  }
  return { status: changeStatus(changes), changes, shapes, evidence, replayTargets };
}

function changeStatus(changes: readonly Change[]): Effect {
  return changes.some(({ effect }) => effect === 'breaking') ? 'breaking' :
    changes.some(({ effect }) => effect === 'unknown') ? 'unknown' : 'compatible';
}

function formatDiffV1(status: Effect, changes: Change[]) {
  return { format: comparisonProfiles.v1.format, status, scope: 'declared-wire' as const,
    applicationBehavior: 'not-evaluated' as const, changes };
}

function formatDiffV2(status: Effect, changes: Change[], shapes: DecodedShape[]) {
  const decodedShape: DecodedShape = shapes.includes('changed') ? 'changed' : shapes.includes('unknown') ? 'unknown' : 'unchanged';
  return { format: comparisonProfiles.v2.format, status, decodedShape, scope: 'declared-wire-and-decoded-input' as const,
    applicationBehavior: 'not-evaluated' as const, changes: changes.map(({ effect, ...change }, index) => ({
      ...change, wireEffect: effect, decodedShape: shapes[index]!,
    })) };
}

function formatDiffV3(status: Effect, changes: Change[], shapes: DecodedShape[], evidence: readonly (CountEvidence | undefined)[]) {
  const report = formatDiffV2(status, changes, shapes);
  return { ...report, format: comparisonProfiles.v3.format, changes: report.changes.map((change, index) =>
    evidence[index] === undefined ? change : { ...change, counts: evidence[index] },
  ) };
}

type FormDiffV1 = ReturnType<typeof formatDiffV1>;
type FormDiffV2 = ReturnType<typeof formatDiffV2>;
type FormDiffV3 = ReturnType<typeof formatDiffV3>;
type FormDiffV4 = Awaited<ReturnType<typeof compareV4>>;
type FormDiffV5 = Awaited<ReturnType<typeof compareStrict<'v5'>>>;
type FormDiffV7 = Awaited<ReturnType<typeof compareStrict<'v7'>>>;
type FormDiffV6 = Awaited<ReturnType<typeof compareStrict<'v6'>>>;

const reasonOrder = ['budget-exhausted', 'no-confirmed-rejection', 'before-rejected', 'no-candidate', 'out-of-scope'] as const;

type ReplayScope = (typeof comparisonProfiles)[ComparisonProfile]['replay'];
function keyedReplayActions(before: DeclaredForm, after: DeclaredForm, scope: ReplayScope) {
  if (scope !== 'strict-with-canonical-urlencoded' && scope !== 'strict-with-canonical-multipart') return;
  if (before.canonical === undefined || after.canonical === undefined ||
      (before.multipart === undefined) !== (after.multipart === undefined) ||
      (before.multipart !== undefined && scope !== 'strict-with-canonical-multipart') ||
      before.id !== after.id || before.path !== after.path || before.requestKey !== after.requestKey ||
      before.identity?.formId !== after.identity?.formId || before.identity?.primaryActionId !== after.identity?.primaryActionId) return;
  return { before: before.canonical, after: after.canonical };
}

async function compareWithReplay(before: DeclaredForm, after: DeclaredForm,
  { changes, shapes, evidence, replayTargets }: ReturnType<typeof addComparisons>, strictAttribution: boolean,
  scope: ReplayScope = 'transport',
) {
  const witnesses = new Map<number, TransportWitness>();
  const reasons = new Map<number, ReplayUnknownReason>();
  const canonical = keyedReplayActions(before, after, scope);
  let replay: ReturnType<typeof createTransportReplay> | undefined;
  for (const [index, change] of changes.entries()) {
    if (change.effect !== 'unknown') continue;
    const targets = shapes[index] === 'unchanged' && before.format === after.format && (before.identity === undefined || canonical !== undefined)
      ? replayTargets.get(index) : undefined;
    const unsuccessful = new Set<ReplayUnknownReason>();
    const counts = evidence[index];
    for (const target of targets ?? []) {
      replay ??= createTransportReplay(before.form, after.form, strictAttribution, canonical);
      const result = await replay(target);
      if (result.status === 'unknown') {
        unsuccessful.add(result.reason);
        continue;
      }
      const { witness } = result;
      witnesses.set(index, witness);
      changes[index] = { path: change.path, effect: 'breaking', message: 'Identical request bytes were accepted by the previous transport and rejected by the new transport.' };
      if (counts !== undefined && witness.count !== undefined) evidence[index] = { ...counts, witnessCount: witness.count };
      break;
    }
    if (!witnesses.has(index)) reasons.set(index, reasonOrder.find((reason) => unsuccessful.has(reason)) ?? 'out-of-scope');
  }
  const report = formatDiffV3(changeStatus(changes), changes, shapes, evidence);
  const result = { ...report, scope: 'declared-wire-and-transport-replay' as const,
    changes: report.changes.map((change, index) => {
      const witness = witnesses.get(index);
      return witness === undefined ? change : { ...change, transportWitness: witness };
    }) };
  return { result, reasons };
}

type DeclaredComparison = ReturnType<typeof addComparisons>;

async function compareV4(before: DeclaredForm, after: DeclaredForm, comparison: DeclaredComparison) {
  const { result } = await compareWithReplay(before, after, comparison, false);
  return { ...result, format: comparisonProfiles.v4.format };
}

async function compareStrict<Version extends 'v5' | 'v6' | 'v7'>(version: Version, before: DeclaredForm, after: DeclaredForm, comparison: DeclaredComparison) {
  const { result, reasons } = await compareWithReplay(before, after, comparison, true, comparisonProfiles[version].replay);
  const format: (typeof comparisonProfiles)[Version]['format'] = comparisonProfiles[version].format;
  return { ...result, format, changes: result.changes.map((change, index) => {
    const reason = reasons.get(index);
    return reason === undefined ? change : { ...change, replay: { reason } };
  }) };
}

type DetailedComparison = FormDiffV2 | FormDiffV3 | Promise<FormDiffV4> | Promise<FormDiffV5> | Promise<FormDiffV6> | Promise<FormDiffV7>;

function compareDeclared(before: DeclaredForm, after: DeclaredForm, version: Exclude<ComparisonProfile, 'v1' | 'v4'>): FormDiffV2 | FormDiffV3 | Promise<FormDiffV5> | Promise<FormDiffV6> | Promise<FormDiffV7>;
function compareDeclared(before: DeclaredForm, after: DeclaredForm, version: Exclude<ComparisonProfile, 'v1'>): DetailedComparison;
function compareDeclared(before: DeclaredForm, after: DeclaredForm, version: ComparisonProfile): FormDiffV1 | DetailedComparison;
function compareDeclared(before: DeclaredForm, after: DeclaredForm, version: ComparisonProfile): FormDiffV1 | DetailedComparison {
  const comparison = addComparisons(before, after, version);
  if (version === 'v4') return compareV4(before, after, comparison);
  if (version === 'v5') return compareStrict('v5', before, after, comparison);
  if (version === 'v6') return compareStrict('v6', before, after, comparison);
  if (version === 'v7') return compareStrict('v7', before, after, comparison);
  const { status, changes, shapes, evidence } = comparison;
  if (version === 'v3') return formatDiffV3(status, changes, shapes, evidence);
  return version === 'v1' ? formatDiffV1(status, changes) : formatDiffV2(status, changes, shapes);
}

/** Compare static declarations. Validator logic and application effects remain opaque. */
export function compareFormFiles(beforePath: string, afterPath: string, version?: 'v1'): Promise<FormDiffV1>;
export function compareFormFiles(beforePath: string, afterPath: string, version: 'v2'): Promise<FormDiffV2>;
export function compareFormFiles(beforePath: string, afterPath: string, version: 'v1' | 'v2'): Promise<FormDiffV1 | FormDiffV2>;
export function compareFormFiles(beforePath: string, afterPath: string, version: 'v3'): Promise<FormDiffV3>;
export function compareFormFiles(beforePath: string, afterPath: string, version: 'v4'): Promise<FormDiffV4>;
export function compareFormFiles(beforePath: string, afterPath: string, version: 'v5'): Promise<FormDiffV5>;
export function compareFormFiles(beforePath: string, afterPath: string, version: 'v6', actionId?: string): Promise<FormDiffV6>;
export function compareFormFiles(beforePath: string, afterPath: string, version: 'v7', actionId?: string): Promise<FormDiffV7>;
export function compareFormFiles(beforePath: string, afterPath: string, version: ComparisonProfile, actionId?: string): Promise<FormDiffV1 | FormDiffV2 | FormDiffV3 | FormDiffV4 | FormDiffV5 | FormDiffV6 | FormDiffV7>;
export async function compareFormFiles(beforePath: string, afterPath: string, version: ComparisonProfile = 'v1', actionId?: string) {
  const [before, after] = await Promise.all([readDeclaredForm(beforePath, undefined, undefined, actionId), readDeclaredForm(afterPath, undefined, undefined, actionId)]);
  return compareDeclared(before, after, version);
}

export type IncrementalComparison = FormDiffV2 | FormDiffV3 | FormDiffV5 | FormDiffV6 | FormDiffV7;

export async function inspectFormComparison(beforePath: string, afterPath: string, onInput: InputDigestSink, profile: Exclude<ComparisonProfile, 'v1'> = 'v2',
  snapshots?: ContractSnapshotCache, actionId?: string,
  reuse?: (inputs: readonly unknown[], compute: () => Promise<IncrementalComparison>) => Promise<IncrementalComparison>,
) {
  const [before, after] = await Promise.allSettled([
    readDeclaredForm(beforePath, onInput, snapshots, actionId), readDeclaredForm(afterPath, onInput, snapshots, actionId),
  ]);
  if (before.status === 'rejected') throw before.reason;
  if (after.status === 'rejected') throw after.reason;
  const { value: left } = before;
  const { value: right } = after;
  const report = reuse !== undefined && cacheableComparison(profile) && left.identity !== undefined && right.identity !== undefined
    ? await reuse([profile, left.identity.contractSha256, right.identity.contractSha256, 'output-diagnostics/1',
      ...(comparisonProfiles[profile].replay !== 'none' ? [left.id, right.id, left.source.sha256, right.source.sha256, replayPolicy] : [])],
      async () => compareDeclared(left, right, profile))
    : await compareDeclared(left, right, profile);
  return { report,
    after: { ...after.value.source, actionId: after.value.id, actionPath: after.value.path,
      ...(after.value.identity === undefined ? {} : { formId: after.value.identity.formId }),
    },
    actions: left.identity === undefined || right.identity === undefined ? undefined : {
      baseline: { formId: left.identity.formId, actionId: left.id, contractSha256: left.identity.contractSha256 },
      candidate: { formId: right.identity.formId, actionId: right.id, contractSha256: right.identity.contractSha256 },
    } };
}


export function formDiffFailsGate(
  report: FormDiffV1 | FormDiffV2 | FormDiffV3 | FormDiffV4 | FormDiffV5 | FormDiffV6 | FormDiffV7, gate?: 'breaking' | 'any-risk',
): boolean {
  return gate === 'breaking' && report.status === 'breaking' || gate === 'any-risk' &&
    (report.status !== 'compatible' || 'decodedShape' in report && report.decodedShape !== 'unchanged');
}
