import type { Graph } from './graph.ts';

export function buildManifest(graph: Graph, build: string) {
  if (!build.trim()) throw new TypeError('empty build');
  const actions = Object.values(graph.plans).map((p) => ({ id: p.id, url: p.url, digest: p.digest }));
  return {
    format: 'typehtml-manifest/1',
    formId: graph.definition.id,
    build,
    digest: graph.digest,
    routes: actions.map((a) => a.url),
    actions,
  } as const;
}
export function compareManifest(expected: ReturnType<typeof buildManifest>, inventory: unknown) {
  if (
    !inventory ||
    typeof inventory !== 'object' ||
    !('routes' in inventory) ||
    !Array.isArray(inventory.routes) ||
    inventory.routes.some((r) => typeof r !== 'string')
  )
    throw new TypeError('expected route inventory');
  const routes = new Set<string>(inventory.routes);
  const missing = expected.routes.filter((r) => !routes.has(r));
  const extra = [...routes].filter((r) => !expected.routes.includes(r));
  const identity =
    'build' in inventory &&
    inventory.build === expected.build &&
    (!('digest' in inventory) || inventory.digest === expected.digest) &&
    (!('formId' in inventory) || inventory.formId === expected.formId);
  return { matches: identity && !missing.length && !extra.length, identity, missing, extra };
}
