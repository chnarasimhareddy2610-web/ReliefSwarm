import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import { App, buildNav } from '../src/App';
import { makeSnapshot } from './fixtures';

function mockServer(snapshot = makeSnapshot()) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/api/snapshot')) return new Response(JSON.stringify(snapshot), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/api/auth/check')) return new Response(null, { status: 401 });
    return new Response(JSON.stringify({ error: { code: 'not_found', message: 'nope' } }), { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('App shell', () => {
  it('renders the hazard picture with the severe site and its alert', async () => {
    mockServer();
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Hazard picture' })).toBeTruthy();
    const alerts = screen.getByRole('region', { name: 'Alerts' });
    expect(within(alerts).getByText('Relief Camp 01')).toBeTruthy();
    expect(within(alerts).getByText(/Unlock operator controls/)).toBeTruthy();
  });

  it('lists agents that are not built yet without linking to them', async () => {
    mockServer();
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Workspace' });
    expect(within(nav).getByRole('link', { name: /Weather & Hazard/ })).toBeTruthy();
    expect(within(nav).queryByRole('link', { name: /Demand & Priority/ })).toBeNull();
    expect(within(nav).getByText('Not deployed yet')).toBeTruthy();
  });

  it('navigates to the activity log and describes events in words', async () => {
    mockServer();
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('link', { name: /Activity log/ }));
    expect(await screen.findByRole('heading', { name: 'Agent activity' })).toBeTruthy();
    expect(screen.getByText('Relief Camp 01: normal → severe (score 88)')).toBeTruthy();
  });

  it('shows a retry banner when the server is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    );
    render(<App />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Cannot reach the command-centre server/);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('rejects a wrong operator code without unlocking controls', async () => {
    mockServer();
    const user = userEvent.setup();
    render(<App />);
    await user.type(await screen.findByLabelText('Operator access code'), 'not-the-code-123456');
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    expect((await screen.findByText('That access code was not accepted.')).getAttribute('role')).toBe('alert');
    expect(screen.queryByRole('button', { name: 'Run scan now' })).toBeNull();
  });

  it('has no detectable accessibility violations (axe)', async () => {
    mockServer();
    const { container } = render(<App />);
    await screen.findByRole('heading', { name: 'Hazard picture' });
    // jsdom cannot compute colours, so contrast is checked against the design tokens instead.
    const results = await axe.run(container, { rules: { 'color-contrast': { enabled: false } } });
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
});

describe('buildNav', () => {
  it('counts unacknowledged alerts on the hazard agent', () => {
    const items = buildNav(makeSnapshot(), Date.parse('2026-12-08T10:05:00Z'));
    const hazard = items.find((i) => i.view === 'hazards');
    expect(hazard?.count).toBe(1);
    expect(hazard?.countTone).toBe('alert');
    expect(items.at(-1)?.view).toBe('activity');
  });
});
