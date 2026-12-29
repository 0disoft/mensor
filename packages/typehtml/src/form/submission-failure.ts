export type SubmissionRetryAfter = Readonly<{ kind: 'delay'; seconds: number }> |
  Readonly<{ kind: 'date'; timeMs: number }>;

function retryAfter(value: string | null): SubmissionRetryAfter | undefined {
  if (value === null) return;
  if (/^\d+$/.test(value)) {
    const seconds = Number(value);
    return Number.isSafeInteger(seconds) ? Object.freeze({ kind: 'delay', seconds }) : undefined;
  }
  const timeMs = Date.parse(value);
  if (Number.isFinite(timeMs) && new Date(timeMs).toUTCString() === value) return Object.freeze({ kind: 'date', timeMs });
}

/** Unexpected HTTP status from an opted-in submission. The response body is never exposed. */
export class SubmissionHttpError extends TypeError {
  readonly retryAfter?: SubmissionRetryAfter;

  constructor(readonly status: number, retryAfterHeader: string | null = null) {
    super(`unexpected structured submission response (HTTP ${status})`);
    this.name = 'SubmissionHttpError';
    this.retryAfter = retryAfter(retryAfterHeader);
  }
}

/** No usable response arrived. The server may already have completed the write. */
export class SubmissionTransportError extends TypeError {
  constructor(cause: unknown) {
    super('structured submission outcome is unknown', { cause });
    this.name = 'SubmissionTransportError';
  }
}
