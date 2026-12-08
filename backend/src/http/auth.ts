import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler, Response } from 'express';
import { sendError } from './errors.ts';

const digest = (value: string) => createHash('sha256').update(value).digest();

/** One person (or the legacy shared code) allowed to change state. Only the digest is kept in memory. */
export interface OperatorCredential {
  name: string;
  digest: Buffer;
}

/** Name recorded for the single shared OPERATOR_TOKEN, kept for backwards compatibility. */
export const SHARED_OPERATOR = 'operator';

/**
 * Builds the operator directory from the shared token and/or named tokens
 * (`OPERATOR_TOKENS="asha:<code>,ravi:<code>"`). Named codes give every action
 * an individual identity in the audit trail.
 */
export function operatorDirectory(sharedToken: string | undefined, named: Record<string, string> = {}): OperatorCredential[] {
  const entries = Object.entries(named).map(([name, token]) => ({ name, digest: digest(token) }));
  if (sharedToken) entries.push({ name: SHARED_OPERATOR, digest: digest(sharedToken) });
  return entries;
}

/** The authenticated operator for this request (set by `requireOperator`). */
export const operatorOf = (res: Response): string => (typeof res.locals.operator === 'string' ? res.locals.operator : SHARED_OPERATOR);

/**
 * Guards state-changing endpoints (`Authorization: Bearer <code>`). Read-only
 * endpoints stay open so the situation picture can be viewed without credentials.
 *
 * Codes are compared as SHA-256 digests with `timingSafeEqual`, and every
 * credential is checked (no early exit), so timing reveals neither where a
 * guess differs nor which operator matched.
 */
export function requireOperator(directory: OperatorCredential[]): RequestHandler {
  return (req, res, next) => {
    if (directory.length === 0) {
      sendError(res, 503, 'operator_auth_disabled', 'Operator actions are disabled: no OPERATOR_TOKEN or OPERATOR_TOKENS is set on the server.');
      return;
    }
    const match = /^Bearer\s+(\S+)$/.exec(req.get('authorization') ?? '');
    let found: string | null = null;
    if (match?.[1]) {
      const given = digest(match[1]);
      for (const cred of directory) if (timingSafeEqual(given, cred.digest) && found === null) found = cred.name;
    }
    if (found === null) {
      res.set('WWW-Authenticate', 'Bearer realm="reliefswarm-operator"');
      sendError(res, 401, 'unauthorized', 'A valid operator access code is required for this action.');
      return;
    }
    res.locals.operator = found;
    next();
  };
}
