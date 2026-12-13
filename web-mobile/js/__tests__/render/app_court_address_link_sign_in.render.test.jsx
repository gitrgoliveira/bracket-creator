// bc-dclk FR3/FR7: the tray's "Show court address (QR)" opens
// /admin?show=court-address on a page that is not signed in. The sign-in
// comes first, and the Court address dialog opens once it succeeds; a sign-in
// cancelled drops the request, so a later sign-in does not open it.
//
// Mounts the real App on /admin?show=court-address with no stored sign-in.
import React from 'react';
import { act, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle } from '../helpers/mount_app.js';

function ProbeAdminApp() {
  return <div data-testid="admin-app">organiser page</div>;
}

function ProbeViewerHome(props) {
  return <button type="button" onClick={props.onAdminClick}>Admin</button>;
}

const STUBBED_GLOBALS = {
  AdminApp: ProbeAdminApp,
  ViewerHome: ProbeViewerHome,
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

const ADDRESSES = { port: 8080, localhostOnly: false, addresses: [{ ip: '192.168.1.23', url: 'http://192.168.1.23:8080', interface: 'en0' }] };

let unmount;
let realFetch;

beforeAll(async () => {
  await import('../../qr.jsx');
  realFetch = global.fetch;
  global.fetch = vi.fn(async (url) => {
    const ok = (body) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body });
    if (url === '/api/tournament') return ok({ name: 'Spring Taikai' });
    if (url === '/api/network/addresses') return ok(ADDRESSES);
    return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
  });
  window.localStorage.clear();
  ({ unmount } = await mountApp({ path: '/admin?show=court-address', globals: STUBBED_GLOBALS }));
  await settle();
});

afterAll(() => {
  unmount();
  global.fetch = realFetch;
  window.localStorage.clear();
});

async function signIn() {
  const input = document.getElementById('admin-password');
  await act(async () => { fireEvent.change(input, { target: { value: 'pw' } }); });
  await act(async () => { fireEvent.submit(input.closest('form')); });
  await settle();
}

describe('the tray deep link on a page that is not signed in', () => {
  it('asks for the sign-in first, with no dialog yet', () => {
    expect(document.getElementById('admin-password')).not.toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Court address' })).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('opens the Court address dialog once signed in', async () => {
    await signIn();
    expect(screen.getByTestId('admin-app')).toBeInTheDocument();
    const d = screen.getByRole('dialog', { name: 'Court address' });
    expect(within(d).getByTestId('share-link-url').textContent).toBe('http://192.168.1.23:8080');
  });
});
