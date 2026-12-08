/**
 * Base class for expected, user-facing failures (bad input, missing entity,
 * conflicting state). The HTTP layer maps it to `{ error: { code, message,
 * details } }` with `status`; anything else is treated as an internal error.
 */
export class DomainError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(status: number, message: string, options: { code?: string; details?: unknown } = {}) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.code = options.code ?? defaultCode(status);
    this.details = options.details;
  }
}

function defaultCode(status: number): string {
  if (status === 400) return 'validation_failed';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 422) return 'unprocessable';
  return 'operation_rejected';
}
