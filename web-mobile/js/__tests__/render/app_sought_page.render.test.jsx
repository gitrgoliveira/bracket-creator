// A visitor who opened a public page on a server with no tournament was sent to
// /admin (app_no_tournament_crossing). If the tournament is made on another
// device while they wait there, they go back to the page they asked for rather
// than meeting the organiser's sign-in.
import React from 'react';
import { screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mountApp } from '../helpers/mount_app.js';

// jsdom cannot load a page, so the load is seen where the app asks for it.
vi.mock('../../bundle_crossing.jsx', async (original) => ({ ...(await original()), loadPage: vi.fn() }));

const API = {
  fetchTournament: vi.fn(async () => ({ id: 't1', name: 'Cup', mode: 'officiated', courts: ['A'], date: '2026-05-01' })),
  fetchCompetitions: vi.fn(async () => []),
  fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
  fetchAnnouncements: vi.fn(async () => []),
  fetchCompetitionDetails: vi.fn(async () => null),
  subscribeToEvents: vi.fn(() => () => {}),
  reconnectEvents: vi.fn(),
  resumeAfterAuth: vi.fn(),
  persistQueue: () => true,
  unsentWrites: () => ({ total: 0, terminal: 0, authBlocked: 0 }),
};

let app;
let loadPage;
beforeEach(() => {
  // A fresh App for each test: mountApp imports it once per module instance.
  vi.resetModules();
  window.sessionStorage.clear();
  window.localStorage.clear();
});
afterEach(() => { app.unmount(); });

const open = async () => {
  ({ loadPage } = await import('../../bundle_crossing.jsx'));
  app = await mountApp({ path: '/admin', globals: { AppRouter: { pageBundle: () => 'operator' }, API, ViewerHome: () => null } });
};

describe('the organiser page a visitor was sent to, once the tournament exists', () => {
  it('goes back to the public page it asked for, once', async () => {
    window.sessionStorage.setItem('bcSoughtPage', '/competitions/x');
    await open();
    expect(loadPage).toHaveBeenCalledTimes(1);
    expect(loadPage).toHaveBeenCalledWith('/competitions/x');
    expect(window.sessionStorage.getItem('bcSoughtPage')).toBeNull();
  });

  it('stays on the sign-in when it asked for no page', async () => {
    await open();
    expect(loadPage).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });
});
