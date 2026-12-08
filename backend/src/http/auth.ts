import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { sendError } from './errors.ts';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * Guards state-changing endpoints with a shared operator token
 * (`Authorization: Bearer <token>`). Read-only endpoints stay open so the
 * situation picture can be viewed without credentials.
 *
 * Tokens are compared as SHA-256 digests with `timingSafeEqual`, so the check
 * takes constant time regardless of where a guess differs. Per-user sign-in
 * (Firebase Authentication) replaces this when operator identities are added.
 */
export function requireOperator(token: string | undefined): RequestHandler {
  const expected = token ? digest(token) : null;
  return (req, res, next) => {
    if (!expected) {
      sendError(res, 503, 'operator_auth_disabled', 'Operator actions are disabled: OPERATOR_TOKEN is not set on the server.');
      return;
    }
    const header = req.get('authorization') ?? '';
    const match = /^Bearer\s+(\S+)$/.exec(header);
    if (!match?.[1] || !timingSafeEqual(digest(match[1]), expected)) {
      res.set('WWW-Authenticate', 'Bearer realm="reliefswarm-operator"');
      sendError(res, 401, 'unauthorized', 'A valid operator access code is required for this action.');
      return;
    }
    next();
  };
}
