import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fitViewport, tilesFor, toScreen, type Point } from '../../lib/tiles';
import { LEVEL_LABEL, levelRank } from '../../lib/risk';
import { RiskIcon } from '../common/RiskIcon';
import type { MapSite } from './types';

const HEIGHT = 380;

/** Converts a coordinate to a pixel position on the current map. */
export type Projector = (lat: number, lng: number) => Point;

interface TileMapProps {
  sites: MapSite[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  height?: number;
  /** SVG drawn between the basemap and the markers (roads, routes). Decorative; give a text alternative elsewhere. */
  overlay?: (project: Projector) => ReactNode;
  /** Extra HTML markers drawn above the sites (vehicles, suppliers). */
  extras?: (project: Projector) => ReactNode;
}

/**
 * Keyless basemap: OpenStreetMap raster tiles positioned by hand (no map
 * library). Markers are real buttons, so the map is keyboard-operable, and the
 * site table remains the complete text alternative.
 */
export function TileMap({ sites, selectedId, onSelect, height = HEIGHT, overlay, extras }: TileMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [failedTiles, setFailedTiles] = useState(0);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(Math.round(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const view = useMemo(() => fitViewport(sites, width, height, 56, 14), [sites, width, height]);
  const projector: Projector = (lat, lng) => toScreen(lat, lng, view);
  const tiles = useMemo(() => tilesFor(view), [view]);
  // Draw the riskiest sites last so they sit on top where markers overlap.
  const ordered = useMemo(() => [...sites].sort((a, b) => levelRank(a.level) - levelRank(b.level)), [sites]);

  return (
    <div className="tile-map" ref={containerRef} style={{ height }}>
      <div className="tile-map__tiles" aria-hidden="true">
        {tiles.map((t) => (
          <img
            key={t.key}
            src={t.url}
            alt=""
            width={256}
            height={256}
            loading="lazy"
            // OSM's tile policy rejects requests with no Referer; the page-wide policy is no-referrer.
            referrerPolicy="strict-origin-when-cross-origin"
            draggable={false}
            style={{ left: t.left, top: t.top }}
            onError={() => setFailedTiles((n) => n + 1)}
          />
        ))}
      </div>
      {overlay && (
        <svg className="map-overlay" width={width} height={height} aria-hidden="true" focusable="false">
          {overlay(projector)}
        </svg>
      )}
      {ordered.map((site) => {
        const p = toScreen(site.lat, site.lng, view);
        const selected = site.site_id === selectedId;
        const showLabel = selected || levelRank(site.level) >= levelRank('warning');
        return (
          <button
            key={site.site_id}
            type="button"
            className={`map-marker map-marker--${site.level}${selected ? ' is-selected' : ''}`}
            style={{ left: p.x, top: p.y }}
            aria-label={`${site.name}: ${LEVEL_LABEL[site.level]}, score ${site.score}`}
            aria-current={selected ? 'true' : undefined}
            onClick={() => onSelect(site.site_id)}
          >
            {levelRank(site.level) >= levelRank('watch') && <span className="map-marker__halo" aria-hidden="true" />}
            <RiskIcon level={site.level} size={selected ? 22 : 18} />
            {showLabel && (
              <span className="map-marker__label" aria-hidden="true">
                {site.name}
              </span>
            )}
          </button>
        );
      })}
      {extras?.(projector)}
      {failedTiles > 0 && <p className="tile-map__offline">Basemap tiles unavailable; site positions are still accurate.</p>}
      <p className="map-attribution">
        ©{' '}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer noopener">
          OpenStreetMap
        </a>{' '}
        contributors
      </p>
    </div>
  );
}
