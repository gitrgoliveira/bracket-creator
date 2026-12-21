// bc-tfrm: a public page on a server with no tournament goes to the organiser
// page, where the new tournament form is, taking its history entry's place so
// Back never lands on it again. Once per page load: Stay waits here instead.
// Never for a read that failed, never for a display, never in launch mode on a
// device that may not create the tournament.
import React from 'react';
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountApp, settle } from '../helpers/mount_app.js';

const API = {
  fetchTournament: vi.fn(),
  fetchCompetitions: vi.fn(async () => []),
  fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
  fetchAnnouncements: vi.fn(async () => []),
  fetchCompetitionDetails: vi.fn(async () => null),
  subscribeToEvents: vi.fn(() => () => {}),
  reconnectEvents: vi.fn(),
  resumeAfterAuth: vi.fn(),
};

let app;
let logged;
let meta;
let setOutboxIdleProbe;
let replaced;
let pushed;

beforeEach(() => {
  vi.resetModules();
  // A failed read is logged.
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  window.sessionStorage.clear();
});
afterEach(() => {
  if (replaced) { replaced.mockRestore(); pushed.mockRestore(); }
  setOutboxIdleProbe(null);
  app.unmount();
  if (meta) meta.remove();
  meta = null;
  logged.mockRestore();
  vi.unstubAllGlobals();
});

const toAdmin = (spy) => spy.mock.calls.filter(([, , url]) => /\/admin/.test(String(url))).length;

async function open(path, { tournament = async () => null, idle = true, confirm = false, launch = null } = {}) {
  API.fetchTournament.mockReset().mockImplementation(tournament);
  if (launch) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'bc-launch');
    meta.setAttribute('content', '1');
    document.head.appendChild(meta);
    vi.stubGlobal('fetch', vi.fn(async (url) => ({
      ok: url === '/api/auth-config', status: url === '/api/auth-config' ? 200 : 404, headers: { get: () => null },
      json: async () => (url === '/api/auth-config' ? { mode: 'file', resetEnabled: true, tournamentId: '', launch } : {}),
    })));
  }
  // Loaded ahead of the stubs: it sets window.confirmDialog as it loads.
  await import('../../ui.jsx');
  ({ setOutboxIdleProbe } = await import('../../app_version.jsx'));
  setOutboxIdleProbe(() => idle);
  API.persistQueue = () => idle;
  API.unsentWrites = () => ({ total: idle ? 0 : 1, terminal: 0, authBlocked: 0 });
  window.localStorage.clear();
  const confirmDialog = vi.fn(async () => confirm);
  replaced = vi.spyOn(window.history, 'replaceState');
  pushed = vi.spyOn(window.history, 'pushState');
  const before = window.history.length;
  app = await mountApp({ path, globals: { AppRouter: { pageBundle: () => 'viewer' }, confirmDialog, API, CreateTournament: undefined } });
  await settle();
  // mountApp's own push of `path` is the one entry it adds.
  return { confirmDialog, added: window.history.length - before - 1 };
}

describe('a public page on a server with no tournament', () => {
  it('loads the organiser page once, in place of its own history entry', async () => {
    const { confirmDialog, added } = await open('/');
    expect(confirmDialog).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/admin');
    expect(toAdmin(replaced)).toBe(1);
    expect(toAdmin(pushed)).toBe(0);
    expect(added).toBe(0);
    // The page it asked for is kept, to go back to (below).
    expect(window.sessionStorage.getItem('bcSoughtPage')).toBe('/');
  });

  it('waits on this page after Stay, and never asks again', async () => {
    const { confirmDialog } = await open('/', { idle: false, confirm: false });
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/');
    expect(screen.getByTestId('launch-not-open')).toHaveTextContent('setting it up');
    await settle();
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await settle();
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(toAdmin(replaced) + toAdmin(pushed)).toBe(0);
  });

  it('waits when the read failed, which says nothing about a tournament', async () => {
    await open('/', { tournament: async () => { throw new Error('connection lost'); } });
    expect(screen.getByTestId('launch-not-open')).toHaveTextContent('Waiting for the tournament');
    expect(window.location.pathname).toBe('/');
    expect(toAdmin(replaced) + toAdmin(pushed)).toBe(0);
  });

  it('leaves a display on its own page', async () => {
    await open('/display');
    expect(window.location.pathname).toBe('/display');
    expect(toAdmin(replaced) + toAdmin(pushed)).toBe(0);
  });

  it('leaves a hall device of a launch waiting', async () => {
    await open('/', { launch: { folderOpen: true, canChooseFolder: false } });
    expect(screen.getByTestId('launch-not-open')).toHaveTextContent('setting it up');
    expect(window.location.pathname).toBe('/');
    expect(toAdmin(replaced) + toAdmin(pushed)).toBe(0);
  });

  it('crosses on the computer running a launch, whose folder is empty', async () => {
    await open('/', { launch: { folderOpen: true, canChooseFolder: true, folder: '/t' } });
    expect(window.location.pathname).toBe('/admin');
    expect(toAdmin(pushed)).toBe(0);
  });
});
