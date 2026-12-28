import { generateContractArtifacts, generateSchemaType } from './contract/generate.ts';
import { boundaryFromSnapshot } from './contract/load.ts';
import { readContractSnapshot, type ContractSnapshotCache } from './contract/json-snapshot.ts';
import { FORM_FORMAT } from './form/definition.ts';
import { formFromSnapshot, projectForm } from './form/manifest.ts';
import { WIRE_FORM_FORMAT, wireFormFromSnapshot, projectWireForm } from './form/wire-manifest.ts';
import type { InputDigestSink } from './contract/behavior.ts';
import { FORM_CONTRACT_FORMAT } from './form/contract.ts';
import { contractFromSnapshot, contractProjectionFile, projectContractAction } from './form/contract-projection.ts';

export interface ArtifactBundle {
  readonly sourceSha256: string;
  readonly files: ReadonlyMap<string, string>;
}

export const FETCH_DEFINITION_FILE = 'form-definition.fetch.ts';
export const FETCH_DEFINITION_MARKER = '// TypeHTML generated Fetch form definition';

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** Static data artifacts only. Neither manifest format imports application code. */
export async function createArtifactBundle(sourcePath: string, sourceLabel: string, onInput?: InputDigestSink,
  snapshots?: ContractSnapshotCache, withFetch = false,
): Promise<ArtifactBundle> {
  const snapshot = await readContractSnapshot(sourcePath, onInput, snapshots);
  if (withFetch && snapshot.format !== FORM_CONTRACT_FORMAT) {
    throw new TypeError('--with-fetch requires a typehtml-form/2 contract');
  }
  if (snapshot.format === FORM_CONTRACT_FORMAT) {
    const form = contractFromSnapshot(snapshot);
    const header = `// GENERATED from ${sourceLabel}; do not edit.\n// Source SHA256: ${snapshot.sourceSha256}\n`;
    const entries = Object.values(form.actions);
    const actions = Object.fromEntries(entries.map(({ formId, actionId, contractSha256, wire }) => [actionId, { formId, actionId, contractSha256, path: wire.path }]));
    const definition = JSON.stringify(form.definition, null, 2);
    const files = new Map<string, string>([
      ['form-definition.ts', `${header}import { defineFormContract } from '@0disoft/typehtml/v1';\n\nexport const formContract = defineFormContract(${definition} as const);\n`],
      ['form-actions.ts', `${header}export const formActions = ${JSON.stringify(actions, null, 2)} as const;\n`],
      ['contract-digests.generated.json', json({ format: 'typehtml-form-digests/2', sourceSha256: snapshot.sourceSha256, behaviorSha256: form.behaviorSha256, actions })],
    ]);
    for (const { actionId } of entries) files.set(contractProjectionFile(actionId), json(projectContractAction(form, actionId, { sourcePath: sourceLabel, sourceSha256: snapshot.sourceSha256 })));
    if (withFetch) {
      files.set(FETCH_DEFINITION_FILE, `${FETCH_DEFINITION_MARKER}\n${header}import { defineFormContract } from '@0disoft/typehtml/fetch';\n\nexport const formContract = defineFormContract(${definition} as const);\n`);
    }
    return { sourceSha256: snapshot.sourceSha256, files };
  }
  if (snapshot.format === WIRE_FORM_FORMAT) {
    const loaded = wireFormFromSnapshot(snapshot);
    const projection = projectWireForm(loaded.form, { sourcePath: sourceLabel, sourceSha256: loaded.sourceSha256 });
    const header = `// GENERATED from ${sourceLabel}; do not edit.\n// Source SHA256: ${loaded.sourceSha256}\n`;
    const definition = `${header}import { defineWireForm } from '@0disoft/typehtml';\n\n// Static transport data only. Bind real input/output validators with defineSchemaForm.\nexport const wireForm = defineWireForm(${JSON.stringify(loaded.form.definition, null, 2)} as const);\n`;
    return { sourceSha256: loaded.sourceSha256, files: new Map([
      ['form-definition.ts', definition], ['form-check.generated.json', json(projection)],
      ['contract-digests.generated.json', json({ format: 'typehtml-wire-form-digests/1', sourceSha256: loaded.sourceSha256, behaviorSha256: loaded.form.behaviorSha256 })],
    ]) };
  }
  if (snapshot.format === FORM_FORMAT) {
    const loaded = formFromSnapshot(snapshot);
    const projection = projectForm(loaded.form, { sourcePath: sourceLabel, sourceSha256: loaded.sourceSha256 });
    const header = `// GENERATED from ${sourceLabel}; do not edit.\n// Source SHA256: ${loaded.sourceSha256}\n`;
    const types = header + generateSchemaType('FormInput', loaded.form.input.schema, '/input') +
      generateSchemaType('FormOutput', loaded.form.output, '/output');
    const definition = `${header}import { defineForm } from '@0disoft/typehtml/v1';\n\nexport const form = defineForm(${JSON.stringify(loaded.form.definition, null, 2)} as const);\n`;
    return { sourceSha256: loaded.sourceSha256, files: new Map([
      ['form-definition.ts', definition], ['form-types.ts', types],
      ['form-check.generated.json', json(projection)],
      ['contract-digests.generated.json', json({ format: 'typehtml-form-digests/1', sourceSha256: loaded.sourceSha256, behaviorSha256: loaded.form.behaviorSha256 })],
    ]) };
  }
  const loaded = boundaryFromSnapshot(snapshot);
  const artifacts = generateContractArtifacts(loaded, { sourcePath: sourceLabel, sourceSha256: loaded.sourceSha256 });
  return { sourceSha256: loaded.sourceSha256, files: new Map([
    ['order-contract.ts', artifacts.types], ['form-check.generated.json', json(artifacts.formCheck)],
    ['start-form-check.generated.json', json(artifacts.startFormCheck)], ['contract-digests.generated.json', json(artifacts.digests)],
  ]) };
}
