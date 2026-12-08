import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { buildScene, extentMetres, hexagon, LEVEL_GLOW, sceneRoads } from '../src/components/map3d/scene';
import type { MapSite } from '../src/components/map/types';
import type { Snapshot } from '../src/api/types';
import { makePlannedSnapshot, makeSnapshot } from './fixtures';

const SITES: MapSite[] = [
  { site_id: 'HYD-DEP-01', name: 'Central Relief Depot', lat: 17.44, lng: 78.5, level: 'normal', score: 10 },
  { site_id: 'HYD-CMP-01', name: 'Relief Camp 01', lat: 17.37, lng: 78.5, level: 'severe', score: 88 },
];

describe('3D scene builder', () => {
  it('turns each site into a closed hexagonal column coloured by risk, taller when riskier', () => {
    const scene = buildScene({ sites: SITES, selectedId: 'HYD-DEP-01' });
    const [depot, camp] = scene.pillars.features;
    expect(depot?.geometry.coordinates[0]).toHaveLength(7);
    expect(depot?.geometry.coordinates[0]?.[0]).toEqual(depot?.geometry.coordinates[0]?.[6]);
    expect(camp?.properties.color).toBe(LEVEL_GLOW.severe);
    expect(camp!.properties.height).toBeGreaterThan(depot!.properties.height);
    // Labels only for the selected site and alarming ones, so the scene stays legible.
    expect(scene.pillars.features.map((f) => f.properties.label)).toEqual(['Central Relief Depot', 'Relief Camp 01']);
    expect(scene.points.features.find((f) => f.properties.site_id === 'HYD-CMP-01')?.properties.alarming).toBe(true);
  });

  it('frames every point and scales with the size of the area', () => {
    const scene = buildScene({ sites: SITES });
    expect(scene.bounds).toEqual({ west: 78.5, south: 17.37, east: 78.5, north: 17.44 });
    expect(extentMetres(scene.bounds!)).toBeCloseTo(0.07 * 111_320, -1);
    const ring = hexagon(78.5, 17.4, 100);
    const dLatM = Math.max(...ring.map((p) => p[1] - 17.4)) * 111_320;
    expect(dLatM).toBeCloseTo(100, 0);
  });

  it('colours roads with the routing thresholds and drops segments with unknown nodes', () => {
    const nodes = new Map([
      ['J-001', { node_id: 'J-001', lat: 17.4, lng: 78.4 }],
      ['J-002', { node_id: 'J-002', lat: 17.41, lng: 78.41 }],
    ]) as Parameters<typeof sceneRoads>[0];
    const road = (edge_id: string, to: string, extra: object) =>
      ({ edge_id, from: 'J-001', to, status: 'open', flooded: false, risk: 1, risk_unverified: false, road_class: 'arterial', ...extra }) as never;
    const roads = sceneRoads(nodes, [road('E-001A', 'J-002', { status: 'closed' }), road('E-002A', 'J-002', { risk: 9 }), road('E-003A', 'J-404', {})], 7);
    expect(roads.map((r) => r.tone)).toEqual(['closed', 'high', 'low']);
    const scene = buildScene({ sites: SITES, roads });
    expect(scene.roads.features).toHaveLength(2);
  });
});

function serve(snapshot: Snapshot, operator: string, audit: unknown[] = []) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/snapshot')) return Response.json(snapshot);
      if (url.endsWith('/api/auth/check')) return Response.json({ operator });
      if (url.endsWith('/api/audit')) return Response.json({ entries: audit });
      return Response.json({ error: { code: 'not_found', message: 'nope' } }, { status: 404 });
    }),
  );
}

async function unlock() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Operator access code'), 'asha-personal-code-0123456789');
  await user.click(screen.getByRole('button', { name: 'Unlock' }));
  await screen.findByRole('button', { name: 'Lock controls' });
}

describe('Operator identity and audit trail', () => {
  it('shows who is signed in', async () => {
    serve(makeSnapshot(), 'asha');
    window.location.hash = '#/hazards';
    render(<App />);
    await screen.findByLabelText('Operator access code');
    await unlock();
    expect(screen.getByText(/Signed in as/).textContent).toContain('asha');
  });

  it('lists operator actions by name once unlocked, and hides them when locked', async () => {
    serve(makePlannedSnapshot(), 'ravi', [
      { seq: 2, at: '2026-12-08T10:05:00.000Z', operator: 'ravi', action: 'Approved trip', target: 'TRP-0001', status: 200, outcome: 'ok' },
      { seq: 1, at: '2026-12-08T10:01:00.000Z', operator: '(invalid code)', action: 'Unlocked controls', target: null, status: 401, outcome: 'rejected' },
    ]);
    window.location.hash = '#/activity';
    render(<App />);
    await screen.findByRole('heading', { name: 'Agent activity', level: 2 });
    const panel = screen.getByRole('region', { name: 'Operator audit trail' });
    expect(within(panel).getByText(/Unlock operator controls to see the audit trail/)).toBeTruthy();
    await unlock();
    const table = await within(panel).findByRole('table');
    expect(within(table).getByText('Approved trip')).toBeTruthy();
    expect(within(table).getByText('TRP-0001')).toBeTruthy();
    expect(within(table).getByText('Refused · 401')).toBeTruthy();
  });
});
