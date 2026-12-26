import { stat } from 'node:fs/promises';
import { decodeStrictJson, readBoundedJsonBytes, StrictJsonError } from '../contract/strict-json.ts';
import { canonicalJson } from '../contract/canonical-json.ts';
import { dirname, resolve } from 'node:path';
import { load } from '../v2/cli.ts';
import { keys } from '../v2/graph.ts';
import { defineForm, type Definition } from './graph.ts';
import { releaseMatrix, type Fleet, type EvidencePolicy, type EvidenceRecord } from './release.ts';

type FleetFile = Omit<Fleet, 'builds'> & {
  builds: (Omit<Fleet['builds'][number], 'graph'> & { graph: string | Definition })[];
  policy: Omit<EvidencePolicy, 'now'>;
};

// Full 100-build matrices contain 40,000 observations. Keep the larger budget
// local to evidence and bound the read even if the journal grows during I/O.
async function readEvidence(path: string) {
  const maxBytes = 64 * 1024 * 1024;
  try {
    const { size } = await stat(path);
    if (size > maxBytes) throw new StrictJsonError('JSON_TOO_LARGE');
    const bytes = await readBoundedJsonBytes(path, maxBytes, size);
    return decodeStrictJson(bytes, { integerOnly: true, maxBytes });
  } catch (error) {
    if (error instanceof StrictJsonError && error.code === 'JSON_TOO_LARGE')
      throw new TypeError('--evidence exceeds the 64 MiB limit');
    throw error;
  }
}

export async function inspectFleet(file: string, evidence: string) {
  const config = await load(file) as unknown as FleetFile;
  keys(config, ['environment', 'complete', 'builds', 'clients', 'servers', 'rollback', 'scenarios', 'forwards', 'policy']);
  const { policy, ...inventory } = config;
  if (!policy) throw new TypeError('expected fleet.policy with fixtureDigest and ttlMs');
  keys(policy, ['fixtureDigest', 'ttlMs']);
  if (typeof policy.fixtureDigest !== 'string' || !/^[a-f0-9]{64}$/.test(policy.fixtureDigest))
    throw new TypeError('expected policy.fixtureDigest as 64 lowercase hex digits');
  if (typeof inventory.complete !== 'boolean' || !Array.isArray(inventory.builds) || !inventory.builds.length)
    throw new TypeError('expected complete flag and nonempty builds');
  for (const name of ['clients', 'servers', 'rollback'] as const)
    if (!Array.isArray(inventory[name])) throw new TypeError('expected fleet.' + name + ' build list');
  if (!inventory.scenarios) throw new TypeError('expected fleet.scenarios by action');
  keys(inventory.scenarios);
  for (const scenarios of Object.values(inventory.scenarios))
    if (!Array.isArray(scenarios) || scenarios.some(s => typeof s !== 'string' || !s.trim()))
      throw new TypeError('expected scenario names per action');
  if (inventory.forwards !== undefined && !Array.isArray(inventory.forwards))
    throw new TypeError('expected forwards array');
  for (const item of inventory.forwards ?? []) keys(item, ['serverBuild', 'approval']);

  const builds = [];
  const compiled = new Map<string, Awaited<ReturnType<typeof defineForm>>>();
  for (const item of inventory.builds) {
    keys(item, ['build', 'graph', 'routes', 'receipts']);
    if (item.routes !== undefined && (!Array.isArray(item.routes) ||
        item.routes.some((url: unknown) => typeof url !== 'string' || !url.startsWith('/'))))
      throw new TypeError('expected route paths for ' + item.build);
    if (item.receipts !== undefined && !Array.isArray(item.receipts))
      throw new TypeError('expected receipt metadata array for ' + item.build);
    const source = typeof item.graph === 'string' ? await load(resolve(dirname(file), item.graph)) : item.graph;
    const key = canonicalJson(source);
    const graph = compiled.get(key) ?? await defineForm(source as Definition);
    compiled.set(key, graph);
    builds.push({ ...item, graph });
  }
  const records = await readEvidence(evidence);
  if (!Array.isArray(records)) throw new TypeError('expected a JSON array of typehtml-evidence/2 records');
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record) || record.format !== 'typehtml-evidence/2' ||
        (record.forwardDigest !== undefined &&
          (typeof record.forwardDigest !== 'string' || !/^[a-f0-9]{64}$/.test(record.forwardDigest))))
      throw new TypeError('expected typehtml-evidence/2 records with valid forward digests');
  }
  return releaseMatrix({ ...inventory, builds }, records as unknown as EvidenceRecord[], policy);
}
