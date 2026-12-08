import { useEffect, useRef } from 'react';
import { LEVEL_LABEL, LEVEL_SHAPE, levelRank } from '../../lib/risk';
import { loadGoogleMaps } from './loadGoogleMaps';
import type { MapSite } from './types';

const HALO_COLOUR: Record<string, string> = { watch: '#fbb315', warning: '#f18a59', severe: '#dc3c3d' };
const HALO_RADIUS_M: Record<string, number> = { watch: 500, warning: 800, severe: 1200 };

interface Props {
  apiKey: string;
  mapId: string;
  sites: MapSite[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onError: (message: string) => void;
}

/** Marker element built with DOM APIs; site names go in via textContent, never HTML. */
function markerElement(site: MapSite, selected: boolean): HTMLElement {
  const el = document.createElement('div');
  el.className = `gmap-marker map-marker--${site.level}${selected ? ' is-selected' : ''}`;
  const glyph = document.createElement('span');
  glyph.className = `gmap-marker__glyph gmap-marker__glyph--${LEVEL_SHAPE[site.level]}`;
  el.append(glyph);
  if (selected || levelRank(site.level) >= levelRank('warning')) {
    const label = document.createElement('span');
    label.className = 'map-marker__label';
    label.textContent = site.name;
    el.append(label);
  }
  return el;
}

/** Google Maps rendering of the same sites, used when a browser key is configured. */
export function GoogleSiteMap({ apiKey, mapId, sites, selectedId, onSelect, onError }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const overlays = useRef<{ markers: google.maps.marker.AdvancedMarkerElement[]; circles: google.maps.Circle[] }>({ markers: [], circles: [] });
  const onSelectRef = useRef(onSelect);
  const onErrorRef = useRef(onError);
  const sitesRef = useRef(sites);
  const drawRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    onSelectRef.current = onSelect;
    onErrorRef.current = onError;
  });

  const regionKey = sites.map((s) => s.site_id).join(',');

  // Create the map once per region.
  useEffect(() => {
    let cancelled = false;
    loadGoogleMaps(apiKey)
      .then(async () => {
        const { Map } = (await google.maps.importLibrary('maps')) as google.maps.MapsLibrary;
        if (cancelled || !containerRef.current) return;
        const map = new Map(containerRef.current, {
          mapId,
          disableDefaultUI: true,
          zoomControl: true,
          fullscreenControl: true,
          clickableIcons: false,
          gestureHandling: 'cooperative',
        });
        const bounds = new google.maps.LatLngBounds();
        for (const s of sitesRef.current) bounds.extend({ lat: s.lat, lng: s.lng });
        map.fitBounds(bounds, 48);
        mapRef.current = map;
        await drawRef.current();
      })
      .catch((error: unknown) => !cancelled && onErrorRef.current(error instanceof Error ? error.message : 'Google Maps failed to load.'));
    return () => {
      cancelled = true;
    };
  }, [apiKey, mapId, regionKey]);

  // Redraw markers and risk halos whenever assessments or selection change.
  useEffect(() => {
    sitesRef.current = sites;
    drawRef.current = async () => {
      const map = mapRef.current;
      if (!map) return;
      const { AdvancedMarkerElement } = (await google.maps.importLibrary('marker')) as google.maps.MarkerLibrary;
      for (const m of overlays.current.markers) m.map = null;
      for (const c of overlays.current.circles) c.setMap(null);
      overlays.current = { markers: [], circles: [] };
      for (const site of sitesRef.current) {
        const marker = new AdvancedMarkerElement({
          map,
          position: { lat: site.lat, lng: site.lng },
          title: `${site.name}: ${LEVEL_LABEL[site.level]}, score ${site.score}`,
          content: markerElement(site, site.site_id === selectedId),
          gmpClickable: true,
          zIndex: levelRank(site.level) + 2,
        });
        marker.addListener('gmp-click', () => onSelectRef.current(site.site_id));
        overlays.current.markers.push(marker);
        if (levelRank(site.level) >= levelRank('watch')) {
          overlays.current.circles.push(
            new google.maps.Circle({
              map,
              center: { lat: site.lat, lng: site.lng },
              radius: HALO_RADIUS_M[site.level] ?? 500,
              fillColor: HALO_COLOUR[site.level],
              fillOpacity: 0.12,
              strokeColor: HALO_COLOUR[site.level],
              strokeWeight: 1,
              clickable: false,
            }),
          );
        }
      }
    };
    void drawRef.current();
  }, [sites, selectedId]);

  return <div ref={containerRef} className="google-map" style={{ height: 380 }} />;
}
