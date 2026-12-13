// bc-dclk FR3/FR7: a sign-in the tray's deep link asked for
// (/admin?show=court-address) and the organiser cancelled drops the request:
// signing in later, from the public page's Admin button, opens the organiser
// page alone, without the Court address dialog.
//
// Mounts the real App on /admin?show=court-address with no stored sign-in.
import React from 'react';
import { act, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle } from '../helpers/mount_app.js';

// The public home reads the live window (fetchViewerWindow); the open
// folder holds no competitions here.
const { fetchViewerWindow } = vi.hoisted(() => ({ fetchViewerWindow: vi.fn(async () => []) }));
vi.mock('../../api_client_requests.jsx', async (importOriginal) => ({ ...(await importOriginal()), fetchViewerWindow }));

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

let unmount;
let realFetch;

beforeAll(async () => {
  await import('../../qr.jsx');
  realFetch = global.fetch;
  global.fetch = vi.fn(async (url) => {
    if (url === '/api/tournament') return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ name: 'Spring Taikai' }) };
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

describe('a cancelled sign-in drops the deep link', () => {
  it('a later sign-in opens the organiser page without the dialog', async () => {
    const backdrop = document.getElementById('admin-password').closest('.modal-backdrop');
    // Past the bounce guard of the tap that opened it.
    await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
    await act(async () => { fireEvent.click(backdrop); });
    await settle();
    expect(document.getElementById('admin-password')).toBeNull();

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Admin' })); });
    await settle();
    const input = document.getElementById('admin-password');
    await act(async () => { fireEvent.change(input, { target: { value: 'pw' } }); });
    await act(async () => { fireEvent.submit(input.closest('form')); });
    await settle();
    expect(screen.getByTestId('admin-app')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Court address' })).toBeNull();
  });
});
