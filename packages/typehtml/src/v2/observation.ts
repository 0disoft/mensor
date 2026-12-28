import type { Graph } from './graph.ts';
import type { Observation } from './release.ts';
/** The caller supplies an isolated test handler. Never issue a second POST implicitly. */
export async function observe(
  client: Graph,
  server: Graph,
  action: string,
  source: string,
  probe: (target: import('./browser.ts').Target) => Promise<Response>,
  check: (result: import('./browser.ts').Result) => boolean | Promise<boolean>,
  options: {
    origin: string;
    checkHttp?: (response: Response) => boolean | Promise<boolean>;
    receipts?: () => Promise<boolean>;
  },
): Promise<Observation> {
  const { browserTarget, readResult } = await import('./browser.ts');
  if (!source.trim()) throw new TypeError('expected a named observation');
  const target = browserTarget(client, action);
  const response = await probe(target);
  let passed: boolean;
  let fieldError = false;
  if (options.checkHttp && (response.status === 303 || response.status === 409)) {
    passed = await options.checkHttp(response);
  } else {
    const result = await readResult(response, target, options.origin);
    fieldError = result.status === 'invalid' && result.issues.some((issue) => issue.address.length > 0);
    passed = await check(result);
  }
  const receipts = options.receipts ? await options.receipts() : undefined;
  return {
    ...(options.checkHttp && { httpStatus: response.status }),
    ...(options.checkHttp && fieldError && { fieldError: true }),
    client: client.digest,
    server: server.digest,
    action,
    digest: target.digest,
    source,
    status: passed === true ? 'pass' : 'fail',
    ...(receipts !== undefined && { receipts: receipts ? 'verified' : 'conflict' }),
  };
}
