// bc-dclk FR3/FR7: the tray's "Show court address (QR)" opens
// /admin?show=court-address. On a page already signed in the organiser page
// opens with the Court address dialog showing, and the parameter leaves the
// address bar, so a reload does not open it again.
//
// Mounts the real App on /admin?show=court-address with a stored sign-in.
import React from 'react';
import { act, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle } from '../helpers/mount_app.js';

// bc-dclk FR15: the outbox and every per-device record are kept per
// tournament, and the page learns which one is open before they load
// (app.jsx, from auth-config). Every fresh copy of tournament_scope.jsx
// knows this test tournament at once.
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

function ProbeAdminApp() {
  return <div data-testid="admin-app">organiser page</div>;
}

const STUBBED_GLOBALS = {
  AdminApp: ProbeAdminApp,
  API: {
    fetchTournament: vi.fn(async () => ({ name: 'Spring Taikai', courts: ['A'] })),
    fetchCompetitions: vi.fn(async () => []),
    fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
    fetchAnnouncements: vi.fn(async () => []),
    fetchCompetitionDetails: vi.fn(async () => null),
    subscribeToEvents: vi.fn(() => () => {}),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
  },
};

let unmount;
let realFetch;

beforeAll(async () => {
  await import('../../qr.jsx');
  realFetch = global.fetch;
  global.fetch = vi.fn(async (url, opts) => {
    if (url === '/api/network/addresses') {
      const pw = opts && opts.headers && opts.headers['X-Tournament-Password'];
      if (pw !== 'pw') return { ok: false, status: 401, headers: { get: () => null }, json: async () => ({ error: 'unauthorized' }) };
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ port: 8080, localhostOnly: false, addresses: [{ ip: '192.168.1.23', url: 'http://192.168.1.23:8080', interface: 'en0' }] }) };
    }
    return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
  });
  window.localStorage.setItem(`bc_authed:${TOURNAMENT_ID}`, 'true');
  window.localStorage.setItem(`bc_password:${TOURNAMENT_ID}`, 'pw');
  ({ unmount } = await mountApp({ path: '/admin?show=court-address', globals: STUBBED_GLOBALS }));
  await settle();
});

afterAll(() => {
  unmount();
  global.fetch = realFetch;
  window.localStorage.clear();
});

describe('the tray deep link on a signed-in page', () => {
  it('opens the organiser page with the Court address dialog, read with the password', () => {
    expect(screen.getByTestId('admin-app')).toBeInTheDocument();
    const d = screen.getByRole('dialog', { name: 'Court address' });
    expect(within(d).getByTestId('share-link-url').textContent).toBe('http://192.168.1.23:8080');
  });

  it('leaves the address bar without the parameter', () => {
    expect(window.location.pathname).toBe('/admin');
    expect(window.location.search).toBe('');
  });

  it('closes like any dialog, leaving the organiser page', async () => {
    const d = screen.getByRole('dialog', { name: 'Court address' });
    await act(async () => { fireEvent.click(within(d).getAllByRole('button', { name: 'Close' }).find((b) => b.textContent === 'Close')); });
    expect(screen.queryByRole('dialog', { name: 'Court address' })).toBeNull();
    expect(screen.getByTestId('admin-app')).toBeInTheDocument();
  });
});
