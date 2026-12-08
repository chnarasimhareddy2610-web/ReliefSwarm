/**
 * Web-Mercator tile maths for the keyless OpenStreetMap basemap.
 * Pure functions, so placement can be unit-tested without a browser.
 */
export const TILE_SIZE = 256;

export interface Point {
  x: number;
  y: number;
}

/** World pixel coordinates at a zoom level. */
export function project(lat: number, lng: number, zoom: number): Point {
  const scale = TILE_SIZE * 2 ** zoom;
  const sin = Math.min(Math.max(Math.sin((lat * Math.PI) / 180), -0.9999), 0.9999);
  return {
    x: ((lng + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
}

export interface Viewport {
  zoom: number;
  /** World-pixel coordinate of the viewport's top-left corner. */
  origin: Point;
  width: number;
  height: number;
}

/** Largest zoom (≤ maxZoom) at which every point fits inside the box with padding. */
export function fitViewport(points: { lat: number; lng: number }[], width: number, height: number, padding = 48, maxZoom = 15): Viewport {
  const usableW = Math.max(1, width - padding * 2);
  const usableH = Math.max(1, height - padding * 2);
  let zoom = maxZoom;
  for (; zoom > 1; zoom--) {
    const projected = points.map((p) => project(p.lat, p.lng, zoom));
    const spanX = Math.max(...projected.map((p) => p.x)) - Math.min(...projected.map((p) => p.x));
    const spanY = Math.max(...projected.map((p) => p.y)) - Math.min(...projected.map((p) => p.y));
    if (spanX <= usableW && spanY <= usableH) break;
  }
  const projected = points.map((p) => project(p.lat, p.lng, zoom));
  const centre = {
    x: (Math.max(...projected.map((p) => p.x)) + Math.min(...projected.map((p) => p.x))) / 2,
    y: (Math.max(...projected.map((p) => p.y)) + Math.min(...projected.map((p) => p.y))) / 2,
  };
  return { zoom, origin: { x: centre.x - width / 2, y: centre.y - height / 2 }, width, height };
}

export interface Tile {
  key: string;
  url: string;
  left: number;
  top: number;
}

/** Tiles covering the viewport, positioned relative to its top-left corner. */
export function tilesFor(view: Viewport): Tile[] {
  const count = 2 ** view.zoom;
  const tiles: Tile[] = [];
  const x0 = Math.floor(view.origin.x / TILE_SIZE);
  const y0 = Math.floor(view.origin.y / TILE_SIZE);
  const x1 = Math.floor((view.origin.x + view.width) / TILE_SIZE);
  const y1 = Math.floor((view.origin.y + view.height) / TILE_SIZE);
  for (let ty = Math.max(0, y0); ty <= Math.min(count - 1, y1); ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const wrapped = ((tx % count) + count) % count;
      tiles.push({
        key: `${view.zoom}/${tx}/${ty}`,
        url: `https://tile.openstreetmap.org/${view.zoom}/${wrapped}/${ty}.png`,
        left: tx * TILE_SIZE - view.origin.x,
        top: ty * TILE_SIZE - view.origin.y,
      });
    }
  }
  return tiles;
}

export function toScreen(lat: number, lng: number, view: Viewport): Point {
  const p = project(lat, lng, view.zoom);
  return { x: p.x - view.origin.x, y: p.y - view.origin.y };
}
