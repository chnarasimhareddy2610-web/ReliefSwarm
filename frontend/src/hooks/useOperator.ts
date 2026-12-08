import { useCallback, useState } from 'react';
import { api, ApiError } from '../api/client';

export type AttemptResult<T> = { ok: true; value: T } | { ok: false; error: ApiError };

export interface OperatorSession {
  token: string | null;
  /** Who the server says this code belongs to (named codes), e.g. "asha". */
  name: string | null;
  unlocking: boolean;
  error: string | null;
  unlock: (code: string) => Promise<boolean>;
  lock: () => void;
  /** Runs an operator action; locks the session again if the server rejects the code. */
  run: <T>(action: (token: string) => Promise<T>) => Promise<T | undefined>;
  /** Like `run`, but returns the error so forms can show field-level issues. */
  attempt: <T>(action: (token: string) => Promise<T>) => Promise<AttemptResult<T>>;
  actionError: string | null;
  clearActionError: () => void;
}

/**
 * Holds the operator access code in memory only (never localStorage), so it
 * disappears when the tab closes and is not readable by other pages.
 */
export function useOperator(): OperatorSession {
  const [token, setToken] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const unlock = useCallback(async (code: string) => {
    const trimmed = code.trim();
    if (!trimmed) {
      setError('Enter the operator access code.');
      return false;
    }
    setUnlocking(true);
    setError(null);
    try {
      const who = await api.checkAccess(trimmed);
      setName(who?.operator ?? null);
      setToken(trimmed);
      return true;
    } catch (e) {
      setError(e instanceof ApiError && e.status === 401 ? 'That access code was not accepted.' : e instanceof Error ? e.message : 'Unlock failed.');
      return false;
    } finally {
      setUnlocking(false);
    }
  }, []);

  const lock = useCallback(() => {
    setToken(null);
    setName(null);
    setActionError(null);
  }, []);

  const run = useCallback(
    async <T>(action: (token: string) => Promise<T>) => {
      if (!token) return undefined;
      setActionError(null);
      try {
        return await action(token);
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) setToken(null);
        setActionError(e instanceof Error ? e.message : 'The action failed.');
        return undefined;
      }
    },
    [token],
  );

  const attempt = useCallback(
    async <T>(action: (token: string) => Promise<T>): Promise<AttemptResult<T>> => {
      if (!token) return { ok: false, error: new ApiError(401, 'locked', 'Unlock operator controls first.') };
      try {
        return { ok: true, value: await action(token) };
      } catch (e) {
        const error = e instanceof ApiError ? e : new ApiError(0, 'client_error', e instanceof Error ? e.message : 'The action failed.');
        if (error.status === 401) setToken(null);
        return { ok: false, error };
      }
    },
    [token],
  );

  return { token, name, unlocking, error, unlock, lock, run, attempt, actionError, clearActionError: () => setActionError(null) };
}
