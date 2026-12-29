export class IdempotencyError extends Error {
  constructor(readonly status: 403 | 409 | 410 | 503, readonly code: string, options?: ErrorOptions) {
    super(code, options); this.name = 'IdempotencyError';
  }
}
