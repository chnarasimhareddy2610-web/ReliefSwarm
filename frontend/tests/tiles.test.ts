import { describe, expect, it } from 'vitest';
import { fitViewport, project, tilesFor, toScreen } from '../src/lib/tiles';

const points = [
  { lat: 17.44, lng: 78.5 },
  { lat: 17.31, lng: 78.41 },
  { lat: 17.4, lng: 78.56 },
];

describe('tile maths', () => {
  it('projects the equator/prime meridian to the world centre', () => {
    const p = project(0, 0, 1);
    expect(p.x).toBeCloseTo(256);
    expect(p.y).toBeCloseTo(256);
  });

  it('fits every point inside the padded viewport', () => {
    const view = fitViewport(points, 640, 380, 40, 15);
    for (const pt of points) {
      const s = toScreen(pt.lat, pt.lng, view);
      expect(s.x).toBeGreaterThanOrEqual(40 - 1);
      expect(s.x).toBeLessThanOrEqual(600 + 1);
      expect(s.y).toBeGreaterThanOrEqual(40 - 1);
      expect(s.y).toBeLessThanOrEqual(340 + 1);
    }
  });

  it('covers the viewport with tiles and no duplicates', () => {
    const view = fitViewport(points, 640, 380);
    const tiles = tilesFor(view);
    expect(tiles.length).toBeGreaterThan(0);
    expect(new Set(tiles.map((t) => t.key)).size).toBe(tiles.length);
    expect(tiles.every((t) => t.url.startsWith('https://tile.openstreetmap.org/'))).toBe(true);
  });
});
