// bc-slim: App crosses between the viewer and operator bundles via a full
// page load, asks before dropping unsaved writes that storage refused, keeps
// history clean when Stay is chosen after a popstate, passes the password in
// the history entry when crossing, and keeps the operator bundle on /admin
// with the sign-in prompt when a password_reset arrives.
import React from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createOperatorSnapshot, memoryBackend } from '../../operator_snapshot.jsx';
import { mountApp, settle, propsProbe } from '../helpers/mount_app.js';
import { setOutboxIdleProbe } from '../../app_version.jsx';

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

let currentBundle = 'viewer';

const home = propsProbe(() => <div data-testid="viewer-home" />);
const admin = propsProbe(() => <div data-testid="admin-app" />);
const sse = { emit: null };

const STUBBED_GLOBALS = {
  AppRouter: { pageBundle: () => currentBundle },
  ViewerHome: home.Component,
  AdminApp: admin.Component,
  confirmDialog: vi.fn(async () => false),
  API: {
    fetchTournament: vi.fn(async () => ({ name: 'London Cup', courts: ['A'] })),
    fetchCompetitions: vi.fn(async () => [{ id: 'c1', name: 'Open', date: '2026-11-01' }]),
    fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
    fetchAnnouncements: vi.fn(async () => []),
    fetchCompetitionDetails: vi.fn(async () => null),
    subscribeToEvents: vi.fn((onEvent) => {
      sse.emit = onEvent;
      return () => {};
    }),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
    parkQueueForReauth: vi.fn(),
    persistQueue: () => true,
    unsentWrites: () => ({ total: 0, terminal: 0, authBlocked: 0 }),
  },
};

let unmount;

beforeAll(async () => {
  window.localStorage.clear();
  window.localStorage.setItem(`bc_authed:${TOURNAMENT_ID}`, 'true');
  window.localStorage.setItem(`bc_password:${TOURNAMENT_ID}`, 'pw');
  window.history.replaceState(null, '', '/');
  currentBundle = 'viewer';
  ({ unmount } = await mountApp({ path: '/', globals: STUBBED_GLOBALS }));
});

afterAll(() => {
  setOutboxIdleProbe(null);
  unmount();
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
});

describe('crossing between viewer and operator bundles in App', () => {
  it('stays on the viewer page without handing across a credential when leaving is declined', async () => {
    window.API.persistQueue = () => false;
    window.API.unsentWrites = () => ({ total: 1, terminal: 0, authBlocked: 0 });
    setOutboxIdleProbe(() => false);
    window.confirmDialog.mockClear();
    window.confirmDialog.mockResolvedValue(false);

    const lenBefore = window.history.length;
    await act(async () => { home.props.onAdminClick(); });
    await settle();

    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('viewer-home')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    expect(window.history.state && window.history.state.bcCrossingCredential).toBeFalsy();
    expect(window.history.length).toBe(lenBefore);
  });

  it('replaces the history entry on Stay when back or forward landed on the other bundle', async () => {
    window.API.persistQueue = () => false;
    window.API.unsentWrites = () => ({ total: 1, terminal: 0, authBlocked: 0 });
    setOutboxIdleProbe(() => false);
    window.confirmDialog.mockClear();
    window.confirmDialog.mockResolvedValue(false);

    window.history.pushState(null, '', '/admin');
    const lenAtOtherBundle = window.history.length;
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    await settle();

    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('viewer-home')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    expect(window.history.length).toBe(lenAtOtherBundle);
    expect(window.history.state && window.history.state.bcCrossingCredential).toBeFalsy();
  });

  it('asks again on a later crossing after askBeforeCrossing rejects and does not reload', async () => {
    window.API.persistQueue = () => false;
    window.API.unsentWrites = () => ({ total: 1, terminal: 0, authBlocked: 0 });
    setOutboxIdleProbe(() => false);
    window.confirmDialog.mockReset();
    window.confirmDialog
      .mockRejectedValueOnce(new Error('dialog closed'))
      .mockResolvedValueOnce(false);

    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await act(async () => { home.props.onAdminClick(); });
      await settle();

      expect(window.confirmDialog).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('viewer-home')).toBeInTheDocument();
      expect(window.location.pathname).toBe('/');
      expect(window.history.state && window.history.state.bcCrossingCredential).toBeFalsy();

      await act(async () => { home.props.onAdminClick(); });
      await settle();

      expect(window.confirmDialog).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('viewer-home')).toBeInTheDocument();
      expect(window.location.pathname).toBe('/');
      expect(window.history.state && window.history.state.bcCrossingCredential).toBeFalsy();
      expect(logged).not.toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  it('does not reload when Leave resolves after navigating back to this bundle', async () => {
    window.API.persistQueue = () => false;
    window.API.unsentWrites = () => ({ total: 1, terminal: 0, authBlocked: 0 });
    setOutboxIdleProbe(() => false);
    let answerDialog;
    window.confirmDialog.mockReset();
    window.confirmDialog.mockImplementationOnce(() => new Promise((resolve) => {
      answerDialog = resolve;
    }));

    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await act(async () => { home.props.onAdminClick(); });
      await settle();

      expect(window.confirmDialog).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('viewer-home')).toBeNull();

      window.history.replaceState(null, '', '/');
      await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
      await settle();
      expect(screen.getByTestId('viewer-home')).toBeInTheDocument();

      await act(async () => { answerDialog(true); });
      await settle();

      expect(logged).not.toHaveBeenCalled();
      expect(screen.getByTestId('viewer-home')).toBeInTheDocument();
      expect(window.location.pathname).toBe('/');
      expect(window.history.state && window.history.state.bcCrossingCredential).toBeFalsy();
    } finally {
      logged.mockRestore();
    }
  });

  it('hands the password across in the history entry without asking when the outbox survives a reload', async () => {
    window.API.persistQueue = () => true;
    window.API.unsentWrites = () => ({ total: 0, terminal: 0, authBlocked: 0 });
    setOutboxIdleProbe(() => true);
    window.confirmDialog.mockClear();
    window.confirmDialog.mockResolvedValue(false);

    // jsdom logs an error when window.location.reload() is called.
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await act(async () => { home.props.onAdminClick(); });
      await settle();
      for (const call of logged.mock.calls) {
        expect(String(call[0])).toMatch(/Not implemented: navigation/i);
      }
    } finally {
      logged.mockRestore();
    }

    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/admin');
    expect(window.history.state).toEqual({ bcCrossingCredential: { password: 'pw', tournamentId: TOURNAMENT_ID } });
    expect(screen.queryByTestId('viewer-home')).toBeNull();
  });

  it('keeps the operator bundle on /admin, opens Admin sign in, clears stored credentials and the stored copy, and parks the queue on password_reset', async () => {
    currentBundle = 'operator';
    // The page the operator bundle serves; set here so this test needs no
    // earlier one to have crossed to it.
    window.history.pushState(null, '', '/admin');
    await act(async () => { window.dispatchEvent(new PopStateEvent('popstate')); });
    await settle();

    expect(screen.getByTestId('admin-app')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/admin');

    const removeItem = vi.spyOn(Object.getPrototypeOf(window.localStorage), 'removeItem');
    // The real stored-copy owner, kept in memory, so every call the page
    // makes on it works; only its clear is watched.
    const storedCopy = window.operatorSnapshot;
    window.operatorSnapshot = createOperatorSnapshot({ backend: memoryBackend() });
    const clearStoredCopy = vi.spyOn(window.operatorSnapshot, 'clear');
    try {
      await act(async () => { sse.emit({ type: 'password_reset', seq: 50, data: {} }); });
      await settle();

      expect(window.location.pathname).toMatch(/^\/admin/);
      expect(screen.getByText('Admin sign in')).toBeInTheDocument();
      expect(screen.queryByTestId('admin-app')).toBeNull();
      expect(window.API.parkQueueForReauth).toHaveBeenCalledTimes(1);
      expect(removeItem).toHaveBeenCalledWith(`bc_authed:${TOURNAMENT_ID}`);
      expect(removeItem).toHaveBeenCalledWith(`bc_password:${TOURNAMENT_ID}`);
      expect(window.localStorage.getItem(`bc_password:${TOURNAMENT_ID}`) || '').toBe('');
      expect(window.localStorage.getItem(`bc_authed:${TOURNAMENT_ID}`)).not.toBe('true');
      // The organiser's stored copy goes with the refused password.
      expect(clearStoredCopy).toHaveBeenCalledTimes(1);
    } finally {
      removeItem.mockRestore();
      window.operatorSnapshot = storedCopy;
    }
  });

  it('hands no password across when the credential is cleared while the crossing ask is open', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({}),
    })));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const input = screen.getByLabelText('Password');
      await act(async () => { fireEvent.change(input, { target: { value: 'pw-fresh' } }); });
      await act(async () => { fireEvent.submit(input.closest('form')); });
      await settle();
      expect(screen.getByTestId('admin-app')).toBeInTheDocument();

      window.API.persistQueue = () => false;
      window.API.unsentWrites = () => ({ total: 1, terminal: 0, authBlocked: 0 });
      setOutboxIdleProbe(() => false);
      let answerDialog;
      window.confirmDialog.mockReset();
      window.confirmDialog.mockImplementationOnce(() => new Promise((resolve) => {
        answerDialog = resolve;
      }));

      await act(async () => { admin.props.onViewerMode(); });
      await settle();
      expect(window.confirmDialog).toHaveBeenCalledTimes(1);

      await act(async () => { sse.emit({ type: 'password_reset', seq: 60, data: {} }); });
      await settle();

      await act(async () => { answerDialog(true); });
      await settle();

      for (const call of logged.mock.calls) {
        expect(String(call[0])).toMatch(/Not implemented: navigation/i);
      }
      expect(window.location.pathname).toBe('/');
      expect(window.history.state).toBeNull();
    } finally {
      logged.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
