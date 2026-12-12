// bc-slim FR16: sign-out on the operator bundle forgets the stored password
// and clears the offline queue BEFORE it waits for the tablet's stored copy to
// be deleted (a page reloaded during the wait opens signed out), and clears
// the queue again after the wait (a write tapped while the page was still
// signed in was queued with the password).
import React from 'react';
import { act } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createOperatorSnapshot, memoryBackend } from '../../operator_snapshot.jsx';
import { mountApp, settle, propsProbe } from '../helpers/mount_app.js';

// bc-dclk FR15: the organiser's sign-in is kept per tournament, and the page
// learns which one is open before it reads it (app.jsx, from auth-config).
// Every fresh copy of tournament_scope.jsx knows this test tournament at once.
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../../tournament_scope.jsx', async (importOriginal) => {
  const scope = await importOriginal();
  scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
  return scope;
});

const { fetchViewerWindow } = vi.hoisted(() => ({ fetchViewerWindow: vi.fn() }));
vi.mock('../../api_client_requests.jsx', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchViewerWindow,
}));
fetchViewerWindow.mockImplementation(async () => [{ id: 'c1', name: 'Open', date: '2026-11-01' }]);

const admin = propsProbe(() => <div data-testid="admin-app" />);
const home = propsProbe(() => <div data-testid="viewer-home" />);

const STUBBED_GLOBALS = {
  AppRouter: { pageBundle: () => 'operator' },
  ViewerHome: home.Component,
  AdminApp: admin.Component,
  confirmDialog: vi.fn(async () => true),
  API: {
    fetchTournament: vi.fn(async () => ({ name: 'London Cup', courts: ['A'] })),
    fetchCompetitions: vi.fn(async () => [{ id: 'c1', name: 'Open', date: '2026-11-01' }]),
    fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
    fetchAnnouncements: vi.fn(async () => []),
    fetchCompetitionDetails: vi.fn(async () => null),
    subscribeToEvents: vi.fn(() => () => {}),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
    parkQueueForReauth: vi.fn(),
    clearQueue: vi.fn(),
    persistQueue: () => true,
    unsentWrites: () => ({ total: 0, terminal: 0, authBlocked: 0 }),
  },
};

let unmount;

beforeAll(async () => {
  window.localStorage.clear();
  window.localStorage.setItem(`bc_authed:${TOURNAMENT_ID}`, 'true');
  window.localStorage.setItem(`bc_password:${TOURNAMENT_ID}`, 'pw');
  window.history.replaceState(null, '', '/admin');
  ({ unmount } = await mountApp({ path: '/admin', globals: STUBBED_GLOBALS }));
});

afterAll(() => {
  unmount();
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
});

describe('sign-out on the operator page', () => {
  it('forgets the password before the stored copy is deleted, and clears the queue again after', async () => {
    expect(admin.props).toBeTruthy();
    const storedCopy = window.operatorSnapshot;
    window.operatorSnapshot = createOperatorSnapshot({ backend: memoryBackend() });
    let finishDelete;
    vi.spyOn(window.operatorSnapshot, 'clear').mockImplementation(() => new Promise((resolve) => { finishDelete = resolve; }));
    const clearQueue = window.API.clearQueue;
    clearQueue.mockClear();
    try {
      let signedOut;
      await act(async () => { signedOut = admin.props.onLogout(); });

      // During the wait: the stored credential and the queue are already gone.
      expect(window.operatorSnapshot.clear).toHaveBeenCalledTimes(1);
      expect(window.localStorage.getItem(`bc_password:${TOURNAMENT_ID}`)).toBeNull();
      expect(window.localStorage.getItem(`bc_authed:${TOURNAMENT_ID}`)).toBeNull();
      expect(clearQueue).toHaveBeenCalledTimes(1);

      await act(async () => { finishDelete(); await signedOut; });
      await settle();

      // After it: the queue is cleared once more, for a write tapped meanwhile.
      expect(clearQueue).toHaveBeenCalledTimes(2);
    } finally {
      window.operatorSnapshot = storedCopy;
    }
  });
});
