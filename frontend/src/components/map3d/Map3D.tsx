import maplibregl, { type GeoJSONSource, type Map as MlMap } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { buildScene, prefersReducedMotion, type Scene, type SceneInput } from './scene';

/** Keyless dark vector basemap (OpenFreeMap, OpenMapTiles schema, © OpenStreetMap contributors). */
const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
const FONT = ['Noto Sans Regular'];
const PITCH = 58;
const SOURCES = ['pillars', 'points', 'roads', 'routes', 'vehicles'] as const;

export interface Map3DProps extends SceneInput {
  height: number;
  onSelect?: (siteId: string) => void;
  /** Called when the basemap cannot load (offline, blocked), so the caller can show the flat map. */
  onFail: (reason: string) => void;
}

/**
 * Tilted 3D command view: dark vector city with extruded buildings, a glowing
 * hexagonal column per site (colour = risk, height = score), live roads, animated
 * route flow and vehicles. Decorative for assistive technology — the tables on
 * every screen carry the same facts, and the flat map is one click away.
 */
export default function Map3D({ height, onSelect, onFail, ...input }: Map3DProps) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const [orbit, setOrbit] = useState(() => !prefersReducedMotion());
  const orbitRef = useRef(orbit);
  const onSelectRef = useRef(onSelect);
  const onFailRef = useRef(onFail);

  const { sites, selectedId, roads, routes, vehicles, selectedVehicleId } = input;
  const scene = useMemo(
    () => buildScene({ sites, selectedId, roads, routes, vehicles, selectedVehicleId }),
    [sites, selectedId, roads, routes, vehicles, selectedVehicleId],
  );
  const sceneRef = useRef(scene);
  // Latest values for map event handlers, which are registered once.
  useLayoutEffect(() => {
    orbitRef.current = orbit;
    onSelectRef.current = onSelect;
    onFailRef.current = onFail;
    sceneRef.current = scene;
  });

  // Create the map once.
  useEffect(() => {
    if (!container.current) return;
    const initial = sceneRef.current;
    const map = new maplibregl.Map({
      container: container.current,
      style: STYLE_URL,
      // Starts top-down, then tilts into 3D once the basemap is ready (see 'load').
      pitch: prefersReducedMotion() ? PITCH : 0,
      bearing: prefersReducedMotion() ? -24 : 0,
      maxPitch: 75,
      attributionControl: { compact: true },
      ...(initial.bounds
        ? {
            bounds: [
              [initial.bounds.west, initial.bounds.south],
              [initial.bounds.east, initial.bounds.north],
            ],
            fitBoundsOptions: { padding: 50, pitch: prefersReducedMotion() ? PITCH : 0 },
          }
        : { center: [78.47, 17.38], zoom: 11 }),
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    map.getCanvas().setAttribute('aria-hidden', 'true');

    let loaded = false;
    const failTimer = window.setTimeout(() => !loaded && onFailRef.current('the 3D basemap did not load in time'), 12_000);
    // Only a style that never arrives is fatal; a missing tile or icon is not.
    map.on('error', (e) => {
      if (!loaded && !map.isStyleLoaded()) onFailRef.current(e.error?.message ?? 'the 3D basemap could not load');
    });
    // The basemap references a few decorative pattern images it does not ship; draw them as transparent.
    map.on('styleimagemissing', (e) => {
      if (!map.hasImage(e.id)) map.addImage(e.id, { width: 1, height: 1, data: new Uint8Array(4) });
    });

    map.on('load', () => {
      loaded = true;
      window.clearTimeout(failTimer);
      addLayers(map, sceneRef.current);
      if (!prefersReducedMotion()) map.easeTo({ pitch: PITCH, bearing: -24, duration: 2400 });
      map.on('click', 'site-pillars', (e) => {
        const id = e.features?.[0]?.properties?.site_id;
        if (typeof id === 'string') onSelectRef.current?.(id);
      });
      map.on('mouseenter', 'site-pillars', () => (map.getCanvas().style.cursor = onSelectRef.current ? 'pointer' : ''));
      map.on('mouseleave', 'site-pillars', () => (map.getCanvas().style.cursor = ''));
      setReady(true);
    });

    // Any hands-on interaction stops the slow orbit, so the operator keeps control.
    const stop = () => setOrbit(false);
    map.on('mousedown', stop);
    map.on('touchstart', stop);
    map.on('wheel', stop);

    return () => {
      window.clearTimeout(failTimer);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Push new data into the existing sources (no re-creation, no flicker).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    for (const id of SOURCES) (map.getSource(id) as GeoJSONSource | undefined)?.setData(scene[id]);
  }, [scene, ready]);

  // Animation: slow orbit + pulsing hazard rings + flowing routes. Off under reduced motion.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || prefersReducedMotion()) return;
    let frame = 0;
    let last = performance.now();
    let tick = 0;
    const loop = (t: number) => {
      const dt = t - last;
      if (dt > 60) {
        last = t;
        tick++;
        if (orbitRef.current && !map.isMoving()) map.setBearing(map.getBearing() + 0.25);
        const phase = (tick % 30) / 30;
        map.setPaintProperty('site-pulse', 'circle-radius', 8 + phase * 26);
        map.setPaintProperty('site-pulse', 'circle-stroke-opacity', 0.9 * (1 - phase));
        map.setPaintProperty('route-flow', 'line-dasharray', DASHES[tick % DASHES.length]);
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [ready]);

  const recentre = () => {
    const b = sceneRef.current.bounds;
    if (mapRef.current && b)
      mapRef.current.fitBounds(
        [
          [b.west, b.south],
          [b.east, b.north],
        ],
        { padding: 50, pitch: PITCH, bearing: -24, duration: prefersReducedMotion() ? 0 : 1200 },
      );
  };

  return (
    <div className="map3d" style={{ height }}>
      <div ref={container} className="map3d__canvas" />
      {!ready && (
        <p className="map3d__loading" role="status">
          Building 3D scene…
        </p>
      )}
      <div className="map3d__hud">
        {!prefersReducedMotion() && (
          <button type="button" className="map3d__chip" aria-pressed={orbit} onClick={() => setOrbit((o) => !o)}>
            {orbit ? 'Pause orbit' : 'Orbit'}
          </button>
        )}
        <button type="button" className="map3d__chip" onClick={recentre}>
          Re-centre
        </button>
      </div>
    </div>
  );
}

// Successive dash patterns give the impression of goods flowing along a route.
const DASHES: number[][] = [
  [0, 4, 3],
  [0.5, 4, 2.5],
  [1, 4, 2],
  [1.5, 4, 1.5],
  [2, 4, 1],
  [2.5, 4, 0.5],
  [3, 4, 0],
  [0, 0.5, 3, 3.5],
  [0, 1, 3, 3],
  [0, 1.5, 3, 2.5],
  [0, 2, 3, 2],
  [0, 2.5, 3, 1.5],
  [0, 3, 3, 1],
  [0, 3.5, 3, 0.5],
];

function addLayers(map: MlMap, scene: Scene) {
  for (const id of SOURCES) map.addSource(id, { type: 'geojson', data: scene[id] });

  // Real buildings, extruded and tinted, so the city reads as a 3D model.
  if (map.getSource('openmaptiles')) {
    map.addLayer({
      id: 'buildings-3d',
      type: 'fill-extrusion',
      source: 'openmaptiles',
      'source-layer': 'building',
      minzoom: 12,
      paint: {
        'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 8], 0, '#151b26', 60, '#23304a', 160, '#33507a'],
        'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 8],
        'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
        'fill-extrusion-opacity': 0.75,
      },
    });
  }

  map.addLayer({
    id: 'roads-glow',
    type: 'line',
    source: 'roads',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': ['match', ['get', 'kind'], 'low', 1.5, 3.5], 'line-opacity': 0.85 },
  });
  map.addLayer({
    id: 'routes-alt',
    type: 'line',
    source: 'routes',
    filter: ['==', ['get', 'kind'], 'alt'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 3, 'line-opacity': 0.6, 'line-dasharray': [2, 2] },
  });
  map.addLayer({
    id: 'routes-halo',
    type: 'line',
    source: 'routes',
    filter: ['==', ['get', 'kind'], 'main'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 14, 'line-blur': 10, 'line-opacity': 0.45 },
  });
  map.addLayer({
    id: 'routes-core',
    type: 'line',
    source: 'routes',
    filter: ['==', ['get', 'kind'], 'main'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': ['get', 'color'], 'line-width': 3.5, 'line-opacity': 0.55 },
  });
  map.addLayer({
    id: 'route-flow',
    type: 'line',
    source: 'routes',
    filter: ['==', ['get', 'kind'], 'main'],
    paint: { 'line-color': '#e9fbff', 'line-width': 3.5, 'line-dasharray': [0, 4, 3] },
  });

  map.addLayer({
    id: 'site-pulse',
    type: 'circle',
    source: 'points',
    filter: ['==', ['get', 'alarming'], true],
    paint: {
      'circle-radius': 18,
      'circle-color': 'rgba(0,0,0,0)',
      'circle-stroke-color': ['get', 'color'],
      'circle-stroke-width': 2.5,
      'circle-stroke-opacity': 0.7,
      'circle-pitch-alignment': 'map',
    },
  });
  map.addLayer({
    id: 'site-pillars',
    type: 'fill-extrusion',
    source: 'pillars',
    paint: {
      'fill-extrusion-color': ['get', 'color'],
      'fill-extrusion-height': ['get', 'height'],
      'fill-extrusion-base': 0,
      'fill-extrusion-opacity': 0.88,
      'fill-extrusion-vertical-gradient': true,
    },
  });
  map.addLayer({
    id: 'site-labels',
    type: 'symbol',
    source: 'pillars',
    filter: ['!=', ['get', 'label'], ''],
    layout: {
      'text-field': ['get', 'label'],
      'text-font': FONT,
      'text-size': 12,
      'text-offset': [0, -1.6],
      'text-anchor': 'bottom',
      'text-allow-overlap': false,
    },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#0b0f17', 'text-halo-width': 1.6 },
  });

  map.addLayer({
    id: 'vehicles-halo',
    type: 'circle',
    source: 'vehicles',
    paint: { 'circle-radius': 13, 'circle-color': ['get', 'color'], 'circle-opacity': 0.22, 'circle-blur': 0.6 },
  });
  map.addLayer({
    id: 'vehicles-dot',
    type: 'circle',
    source: 'vehicles',
    paint: {
      'circle-radius': ['case', ['get', 'selected'], 7.5, 5.5],
      'circle-color': ['get', 'color'],
      'circle-stroke-color': '#0b0f17',
      'circle-stroke-width': 1.5,
    },
  });
  map.addLayer({
    id: 'vehicles-label',
    type: 'symbol',
    source: 'vehicles',
    filter: ['!=', ['get', 'label'], ''],
    layout: { 'text-field': ['get', 'label'], 'text-font': FONT, 'text-size': 11, 'text-offset': [0, 1.3], 'text-anchor': 'top' },
    paint: { 'text-color': '#bff3ff', 'text-halo-color': '#0b0f17', 'text-halo-width': 1.4 },
  });
}
