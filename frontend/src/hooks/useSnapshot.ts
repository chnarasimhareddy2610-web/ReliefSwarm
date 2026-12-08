import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../api/client';
import type { Snapshot } from '../api/types';

export type Connection = 'connecting' | 'live' | 'reconnecting' | 'polling' | 'offline';

const POLL_MS = 30_000;

/**
 * Keeps the command-centre snapshot current. Uses the server's event stream
 * (pushes only when something changes) and falls back to polling where
 * EventSource is unavailable.
 */
export function useSnapshot() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [connection, setConnection] = useState<Connection>(() => (typeof EventSource === 'undefined' ? 'polling' : 'connecting'));
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setSnapshot(await api.snapshot());
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load the situation picture.');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Initial load runs asynchronously; state is only set after the request resolves.
    void api
      .snapshot()
      .then((s) => {
        if (cancelled) return;
        setSnapshot(s);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof ApiError ? e.message : 'Could not load the situation picture.');
      });

    if (typeof EventSource === 'undefined') {
      const timer = setInterval(() => void refresh(), POLL_MS);
      return () => {
        cancelled = true;
        clearInterval(timer);
      };
    }

    const source = new EventSource('/api/stream');
    source.addEventListener('snapshot', (event) => {
      try {
        setSnapshot(JSON.parse((event as MessageEvent<string>).data) as Snapshot);
        setConnection('live');
        setError(null);
      } catch {
        setError('Received an unreadable update from the server.');
      }
    });
    source.onerror = () => setConnection(source.readyState === EventSource.CLOSED ? 'offline' : 'reconnecting');
    return () => {
      cancelled = true;
      source.close();
    };
  }, [refresh]);

  return { snapshot, connection, error, refresh };
}
