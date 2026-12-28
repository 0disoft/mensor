import type { Plan } from '../v2/graph.ts';
import { isV3 } from '../v3/protocol.ts';
import { protocolFor, v4Protocol } from '../form/action-protocol.ts';

export function hasNamedFields(plan: Plan): plan is import('../v3/graph.ts').Plan | import('./graph.ts').Plan {
  return isV3(plan) || protocolFor(plan) === v4Protocol;
}
