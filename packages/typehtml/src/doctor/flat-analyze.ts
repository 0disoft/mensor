import type { FormCheck } from '../contract/types.ts';
import type { Collector } from './collector.ts';
import {
  acceptsNativeInteger, nativeIntegerLimits, readNativeIntegerConstraints, selectNativeIntegerControl,
  type NativeIntegerControl, type NativeIntegerLimit,
} from './constraints.ts';
import type { IndexedEntries } from './entries.ts';
import type { CollectionResult, ControlFact, FormFact } from './html.ts';
import { diagnosticError, diagnosticUnknown, type Diagnostic, type Severity, type SourceLocation } from './types.ts';

function fieldLocation(control: ControlFact | undefined): SourceLocation | null {
  return control?.location ?? null;
}

export function checkFlatSupply(
  collector: Collector,
  check: FormCheck,
  form: FormFact,
  collection: CollectionResult,
  entriesByName: ReadonlyMap<string, IndexedEntries>,
  target: string,
  actionId: string,
  location: SourceLocation,
): void {
  const properties = new Set(Object.keys(check.input.schema.properties));
  const protocol = new Set(check.protocolFields);
  const allowed = new Set([...properties, ...protocol]);
  const required = new Set([...check.input.schema.required, ...check.protocolFields]);
  let checked = collection.unsupportedControls.length === 0 && !form.hasDynamicControls;
  const causeBase = `${actionId}/native`;
  for (const entry of collection.entries) {
    if (!allowed.has(entry.name)) {
      collector.add(
        diagnosticError(
          'BC011',
          'unregistered-field',
          `${causeBase}/${entry.name}/unregistered`,
          'unregistered-field',
          `native field ${JSON.stringify(entry.name)} is not declared by the selected contract`,
          entry.control.location,
        ),
      );
    }
  }
  for (const [name, count] of collection.possibleCounts) {
    if (allowed.has(name) && count > 1) {
      collector.add(
        diagnosticError(
          'BC011',
          'duplicate-scalar',
          `${causeBase}/${name}/duplicate`,
          'duplicate-scalar',
          `native form can supply scalar ${JSON.stringify(name)} more than once`,
          fieldLocation(entriesByName.get(name)?.first.control),
        ),
      );
    }
  }
  for (const control of collection.unsupportedControls) {
    if (control.control.name && allowed.has(control.control.name)) checked = false;
    collector.add(
      diagnosticUnknown(
        'BC012',
        'unsupported-control',
        `${causeBase}/${control.control.name ?? 'unnamed'}/unsupported-${control.reason}`,
        `unsupported-control-${control.reason}`,
        `native control cannot be represented by the form-only profile: ${control.reason}`,
        control.control.location,
      ),
    );
  }
  for (const name of required) {
    if (collection.conditionalNames.has(name)) {
      checked = false;
      collector.add(diagnosticUnknown('BC010', 'conditional-required-field', `${causeBase}/${name}/conditional`,
        'conditional-required-field', `required field ${JSON.stringify(name)} can be omitted by a native user choice; add native required validation or handle absence in the contract`,
        fieldLocation(entriesByName.get(name)?.first.control)));
      continue;
    }
    if (entriesByName.has(name)) continue;
    if (collection.unsupportedNames.has(name) || form.hasDynamicControls) {
      checked = false;
      collector.add(
        diagnosticUnknown(
          'BC010',
          'missing-required-field',
          `${causeBase}/${name}/supply-unknown`,
          'required-supply-unknown',
          `required field ${JSON.stringify(name)} may be supplied by an unsupported control`,
          fieldLocation(entriesByName.get(name)?.first.control),
        ),
      );
      continue;
    }
    collector.add(
      diagnosticError(
        'BC010',
        'missing-required-field',
        `${causeBase}/${name}/missing`,
        'missing-required-field',
        `required field ${JSON.stringify(name)} has no successful native control`,
        location,
      ),
    );
  }
  if (form.hasDynamicControls) {
    collector.add(diagnosticUnknown('BC012', 'unsupported-control', `${causeBase}/custom-element`, 'unsupported-custom-element', 'custom elements may provide entries outside the native-form/1 control model', form.location));
  }
  collector.cover({
    target,
    ruleGroup: 'supply',
    actualStatus: checked ? 'checked' : 'unknown',
    evidenceRef: location,
    note: checked
      ? 'required fields and declared key namespace compared against enumerated native controls'
      : 'at least one required or declared field is supplied by an unsupported control',
  });
  collector.cover({
    target,
    ruleGroup: 'cardinality',
    actualStatus: checked ? 'checked' : 'unknown',
    evidenceRef: location,
    note: 'scalar multiplicity is approximated from the native control set; submitter paths are enumerated separately',
  });
}

export function checkFlatConstraints(
  collector: Collector,
  check: FormCheck,
  entriesByName: ReadonlyMap<string, IndexedEntries>,
  target: string,
  binding: { actionId: string; constraintMismatchSeverity: Severity },
  skipValidation: boolean,
): void {
  let compared = false;
  let incomplete = false;
  for (const [name, schema] of Object.entries(check.input.schema.properties)) {
    const entry = entriesByName.get(name)?.first;
    if (!entry) continue;
    const native = selectNativeIntegerControl(schema, entry.control, skipValidation);
    if (native === null) { incomplete = true; continue; }
    compared = true;
    emitConstraintWitnesses(collector, check, binding, name, native);
  }
  collector.cover({
    target,
    ruleGroup: 'constraints',
    actualStatus: incomplete || !compared ? 'unknown' : 'checked',
    evidenceRef: null,
    note: compared ? 'bounded integer witnesses checked against native min/max/step or the known ASCII integer pattern; this is not equivalence proof' : 'no supported native integer constraint comparison; other constraint semantics remain unknown',
  });
}

function emitConstraintWitnesses(
  collector: Collector, check: FormCheck,
  binding: { actionId: string; constraintMismatchSeverity: Severity }, name: string, native: NativeIntegerControl,
): void {
  const constraints = readNativeIntegerConstraints(native);
  for (const limit of nativeIntegerLimits(native.schema, constraints)) {
    const { candidate, server } = limit;
    if (candidate === undefined || server === undefined || !acceptsNativeInteger(candidate, constraints)) continue;
    collector.add(constraintWitness(check, binding, name, native.control, { ...limit, candidate, server }));
  }
}

/** Calculate one public witness record without changing the schema, control, or collector. */
function constraintWitness(
  check: FormCheck, binding: { actionId: string; constraintMismatchSeverity: Severity }, name: string, control: ControlFact,
  limit: NativeIntegerLimit & { readonly candidate: number; readonly server: number },
): Diagnostic {
  return {
    ...diagnosticError('BC013', 'known-constraint-witness', `${binding.actionId}/${name}/${limit.kind}-witness`, `${limit.kind}-witness`, `native ${control.type} control permits ${limit.candidate}, which the selected contract rejects`, control.location, binding.constraintMismatchSeverity),
    witness: {
      rawValue: String(limit.candidate), codecValue: limit.candidate,
      codec: 'decimal-integer',
      schemaPointer: `/input/schema/properties/${name.replace(/~/g, '~0').replace(/\//g, '~1')}/${limit.kind === 'max' ? 'maximum' : 'minimum'}`,
      source: check.source,
      synthetic: true,
      nativeValidation: 'enabled-for-selected-activation',
      ...(limit.kind === 'max' ? { hypotheticalServerMaximum: limit.server } : { hypotheticalServerMinimum: limit.server }),
      ...(limit.kind === 'max' && limit.html !== null ? { unchangedHtmlMaximum: limit.html } : {}),
    },
  };
}
