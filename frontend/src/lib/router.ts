import { useCallback, useEffect, useState } from 'react';

/** Every workspace view, in navigation order. */
export const VIEW_IDS = ['overview', 'hazards', 'requests', 'suppliers', 'routes', 'fleet', 'deliveries', 'coordinator', 'activity'] as const;
export type ViewId = (typeof VIEW_IDS)[number];

/** Reads `#/requests` (or `#requests`) into a known view id; anything else falls back. */
export function parseHash(hash: string, fallback: ViewId): ViewId {
  const id = hash.replace(/^#\/?/, '').split(/[/?]/)[0] ?? '';
  return (VIEW_IDS as readonly string[]).includes(id) ? (id as ViewId) : fallback;
}

export const viewHref = (id: ViewId) => `#/${id}`;

/**
 * Minimal hash router: the URL is the source of truth, so views are
 * bookmarkable and the browser back button works, without a routing library.
 */
export function useHashView(fallback: ViewId): [ViewId, (id: ViewId) => void] {
  const [view, setView] = useState<ViewId>(() => (typeof window === 'undefined' ? fallback : parseHash(window.location.hash, fallback)));

  useEffect(() => {
    const onChange = () => setView(parseHash(window.location.hash, fallback));
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, [fallback]);

  const navigate = useCallback((id: ViewId) => {
    if (window.location.hash !== viewHref(id)) window.location.hash = viewHref(id);
  }, []);

  return [view, navigate];
}
