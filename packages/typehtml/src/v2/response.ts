import { explicitMediaQuality, htmlQuality } from '../runtime/negotiation.ts';
import type { Graph, Plan } from './graph.ts';
import type { Issue } from './decode.ts';
import { protocolFor } from '../form/action-protocol.ts';
import { successLocation } from '../form/location.ts';
export function respond(graph: Graph, plan: Plan, request: Request, revision: string, target: URL) {
  const { media, result } = protocolFor(plan);
  const envelope = {
    format: result,
    formId: graph.definition.id,
    actionId: plan.id,
    contractDigest: plan.digest,
    revision,
  };
  const accept = request.headers.get('accept');
  const quality = explicitMediaQuality(accept, media);
  const json = quality > 0 && quality >= htmlQuality(accept);
  const headers = { 'Content-Type': media, 'Cache-Control': 'no-store', Vary: 'Accept' };

  return {
    invalid(issues: readonly Issue[], render?: (issues: readonly Issue[], plan: Plan) => string) {
      return json
        ? Response.json({ ...envelope, status: 'invalid', issues }, { status: 422, headers })
        : new Response(render?.(issues, plan) ?? 'Invalid form', {
            status: 422,
            headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' },
          });
    },
    success(success: { location: string; revision?: string }) {
      const location = successLocation(success, target.origin);
      return json
        ? Response.json(
            { ...envelope, revision: success.revision ?? revision, status: 'success', location },
            { headers },
          )
        : new Response(null, {
            status: 303,
            headers: { Location: location, Vary: 'Accept', 'Cache-Control': 'no-store' },
          });
    },
  };
}
