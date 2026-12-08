import { useState } from 'react';
import { LEVEL_LABEL, LEVEL_ORDER } from '../../lib/risk';
import { RiskIcon } from '../common/RiskIcon';
import { MapStage } from '../map3d/MapStage';
import { GoogleSiteMap } from './GoogleSiteMap';
import { TileMap } from './TileMap';
import type { MapSite } from './types';

const GOOGLE_KEY = import.meta.env.VITE_GOOGLE_MAPS_BROWSER_KEY as string | undefined;
const GOOGLE_MAP_ID = (import.meta.env.VITE_GOOGLE_MAPS_MAP_ID as string | undefined) || 'DEMO_MAP_ID';

interface SiteMapProps {
  sites: MapSite[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  approximate: boolean;
}

/**
 * Google Maps when a browser key is configured; otherwise (or if Google
 * refuses the key) the keyless OpenStreetMap basemap. Both show the same data.
 */
export function SiteMap({ sites, selectedId, onSelect, approximate }: SiteMapProps) {
  const [googleError, setGoogleError] = useState<string | null>(null);
  const useGoogle = Boolean(GOOGLE_KEY) && !googleError;

  return (
    <div className="site-map">
      <div className="site-map__canvas" role="region" aria-label="Map of monitored sites. The site table below lists the same information.">
        {useGoogle && GOOGLE_KEY ? (
          <GoogleSiteMap apiKey={GOOGLE_KEY} mapId={GOOGLE_MAP_ID} sites={sites} selectedId={selectedId} onSelect={onSelect} onError={setGoogleError} />
        ) : (
          <MapStage
            height={420}
            sites={sites}
            selectedId={selectedId}
            onSelect={onSelect}
            flat={<TileMap sites={sites} selectedId={selectedId} onSelect={onSelect} />}
          />
        )}
      </div>
      <div className="site-map__footer">
        <ul className="map-legend" aria-label="Map legend">
          {LEVEL_ORDER.map((level) => (
            <li key={level}>
              <RiskIcon level={level} /> {LEVEL_LABEL[level]}
            </li>
          ))}
        </ul>
        <p className="site-map__source">
          {useGoogle ? 'Google Maps' : 'OpenStreetMap data · 3D: column height = risk score'}
          {googleError ? ` (Google Maps unavailable: ${googleError})` : ''}
          {approximate ? ' · positions approximate (dataset gives offsets in metres)' : ''}
        </p>
      </div>
    </div>
  );
}
