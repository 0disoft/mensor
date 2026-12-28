import { dirname, resolve } from 'node:path';
import { canonicalJson } from './canonical-json.ts';
import { readContractSnapshot } from './json-snapshot.ts';
import type { JsonValue } from './strict-json.ts';
import { FORM_FORMAT } from '../form/definition.ts';
import { formFromSnapshot } from '../form/manifest.ts';
import { defineWireForm, WIRE_FORM_FORMAT, wireFormFromSnapshot, type DefinedWireForm } from '../form/wire-manifest.ts';
import { defineFormContract, FORM_CONTRACT_FORMAT, type FormContractAction } from '../form/contract.ts';
import { fieldPath } from '../form/fields.ts';

function object(value: JsonValue | undefined, keys: readonly string[], description: string) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) throw new TypeError(`invalid ${description}`);
  return value;
}

function sharedTransport(form: DefinedWireForm) {
  const { format: _format, id: _id, path: _path, ...transport } = form.definition;
  return transport;
}

/** Convert explicit groups without rewriting source, generated files, or captured evidence. */
export async function migrateFormContract(configPath: string) {
  const snapshot = await readContractSnapshot(configPath);
  const config = object(snapshot.value, ['format', 'formId', 'primaryActionId', 'actions'], 'migration plan');
  if (config.format !== 'typehtml-form-migration/1' || typeof config.formId !== 'string' || typeof config.primaryActionId !== 'string' ||
      !Array.isArray(config.actions) || config.actions.length < 1 || config.actions.length > 8) throw new TypeError('invalid form migration plan');
  const actions: Record<string, FormContractAction> = Object.create(null);
  let transport: ReturnType<typeof sharedTransport> | undefined;
  for (const selected of config.actions) {
    const mapping = object(selected, ['source', 'actionId', 'label', 'formNoValidate'], 'migration action');
    if (typeof mapping.source !== 'string' || typeof mapping.label !== 'string' || mapping.actionId !== undefined && typeof mapping.actionId !== 'string' ||
      mapping.formNoValidate !== undefined && typeof mapping.formNoValidate !== 'boolean') throw new TypeError('invalid migration action');
    const source = await readContractSnapshot(resolve(dirname(configPath), mapping.source));
    let wire: DefinedWireForm;
    let output: FormContractAction['output'];
    if (source.format === FORM_FORMAT) {
      const { form } = formFromSnapshot(source);
      const required = new Set(form.input.schema.required);
      const fields = Object.fromEntries(Object.entries(form.input.schema.properties).map(([name, field]) => {
        if (fieldPath(name).length !== 1) throw new TypeError(`flat field ${name} requires an explicit migration to the v1 decoded shape`);
        return [name, { ...field, ...(required.has(name) ? { required: true } : {}) }];
      }));
      wire = defineWireForm({ id: form.id, path: form.path, fields, limits: form.limits,
        ...(form.definition.protocol === undefined ? {} : { protocol: form.definition.protocol }),
      });
      output = form.output;
    } else if (source.format === WIRE_FORM_FORMAT) {
      wire = wireFormFromSnapshot(source).form;
      output = 'opaque';
    } else throw new TypeError('migration inputs must be v0 flat or wire form manifests');
    const actionId = mapping.actionId ?? wire.id;
    if (Object.hasOwn(actions, actionId)) throw new TypeError(`duplicate migration action: ${actionId}`);
    const current = sharedTransport(wire);
    if (transport !== undefined && canonicalJson(transport) !== canonicalJson(current)) throw new TypeError(`action ${actionId} has different transport declarations; migrate separately or reconcile them explicitly`);
    transport = current;
    actions[actionId] = { path: wire.path, label: mapping.label, output,
      ...(mapping.formNoValidate === undefined ? {} : { formNoValidate: mapping.formNoValidate }),
    };
  }
  if (transport === undefined) throw new TypeError('at least one migration action is required');
  return defineFormContract({ ...transport, format: FORM_CONTRACT_FORMAT, formId: config.formId, primaryActionId: config.primaryActionId, actions }).definition;
}
