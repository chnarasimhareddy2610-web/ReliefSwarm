import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import type { ZodError } from 'zod';
import type { Logger } from '../core/logger.ts';
import { DomainError } from '../core/errors.ts';

export function sendError(res: Response, status: number, code: string, message: string, details?: unknown): void {
  res.status(status).json({ error: { code, message, ...(details === undefined ? {} : { details }) } });
}

export function validationDetails(error: ZodError) {
  return error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
}

export const notFound: RequestHandler = (req, res) => {
  sendError(res, 404, 'not_found', `No route for ${req.method} ${req.path}`);
};

/** Last-resort handler: maps known errors, hides internals for everything else. */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, _req, res, _next) => {
    if (error instanceof DomainError) {
      sendError(res, error.status, error.code, error.message, error.details);
      return;
    }
    const status = typeof error === 'object' && error !== null && 'status' in error ? Number(error.status) : 500;
    if (status === 413) return sendError(res, 413, 'payload_too_large', 'Request body is too large.');
    if (status === 400) return sendError(res, 400, 'bad_request', 'Malformed request body.');
    logger.error('unhandled request error', { error: error instanceof Error ? error.message : String(error) });
    sendError(res, 500, 'internal_error', 'Something went wrong. The error has been logged.');
  };
}
