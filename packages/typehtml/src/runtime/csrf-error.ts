export class CsrfError extends Error {
  readonly status = 403;
  readonly code = 'CSRF_INVALID';

  constructor() {
    super('CSRF token does not match');
    this.name = 'CsrfError';
  }
}
