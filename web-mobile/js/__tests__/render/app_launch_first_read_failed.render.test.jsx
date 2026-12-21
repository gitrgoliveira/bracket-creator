// bc-dclk FR4, FR5: in launch mode a first read of the tournament that failed
// says nothing about whether the folder is empty, so the organiser's own
// computer is never shown the create-tournament form for it: it sees a page
// that waits and reads again by itself. Once a read answers that the folder
// holds no tournament, the form shows (this computer may create it).
//
// A `mobile-app` page keeps its old boot; that path is pinned elsewhere
// (app_failed_reload_keeps_tournament and create_tournament_labels).
import React from 'react';
import { act, screen, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle } from '../helpers/mount_app.js';
import { LAUNCH_POLL_MS } from '../../launch_api.jsx';
import '../../tournament_create.jsx';

let fail = true;
const STUBBED_GLOBALS = {
  API: {
    fetchTournament: vi.fn(async () => {
      if (fail) throw new Error('connection lost');
      return null;
    }),
    fetchCompetitions: vi.fn(async () => []),
    fetchAuthConfig: vi.fn(async () => { throw new Error('a launch page never asks this'); }),
    fetchAnnouncements: vi.fn(async () => []),
    fetchCompetitionDetails: vi.fn(async () => null),
    subscribeToEvents: vi.fn(() => () => {}),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
  },
};

let unmount;
let realFetch;
let meta;
let errorSpy;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  // The failed read is logged ("Failed to load tournament"), as it always is.
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  realFetch = global.fetch;
  global.fetch = vi.fn(async (url) => {
    if (url === '/api/auth-config') {
      return { ok: true, status: 200, json: async () => ({ mode: 'file', resetEnabled: true, tournamentId: '', launch: { folderOpen: true, canChooseFolder: true, folder: '/t' } }) };
    }
    if (url === '/api/launcher/state') {
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ folderOpen: true, recent: [], stopOffered: true }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
  meta = document.createElement('meta');
  meta.setAttribute('name', 'bc-launch');
  meta.setAttribute('content', '1');
  document.head.appendChild(meta);
  window.localStorage.clear();
  ({ unmount } = await mountApp({ path: '/admin', globals: STUBBED_GLOBALS }));
  await settle();
});

afterAll(() => {
  unmount();
  meta.remove();
  global.fetch = realFetch;
  errorSpy.mockRestore();
  vi.useRealTimers();
});

describe('the organiser computer when the first read failed', () => {
  it('waits rather than offering to create a tournament', () => {
    expect(screen.getByTestId('launch-not-open')).toHaveTextContent('Waiting for the tournament');
    // The tournament is open already, so the page does not say it waits for that.
    expect(screen.getByTestId('launch-not-open')).toHaveTextContent('This page tries again by itself.');
    expect(screen.getByTestId('launch-not-open')).not.toHaveTextContent('once it is open');
    expect(screen.queryByText('Welcome to Bracket Creator')).toBeNull();
  });

  // A folder that can never be read must not leave the operator waiting with no next step.
  it('offers the open folder, the way to another tournament and Stop under the message', async () => {
    const away = screen.getByTestId('launch-unread-away');
    expect(away).toHaveTextContent('/t');
    expect(within(away).getByRole('button', { name: 'Open another tournament' })).toBeInTheDocument();
    await settle();
    expect(await within(away).findByRole('button', { name: 'Stop Bracket Creator' })).toBeInTheDocument();
  });

  it('shows the create form once a read answers that the folder is empty', async () => {
    fail = false;
    await act(async () => { vi.advanceTimersByTime(LAUNCH_POLL_MS); });
    await settle();
    expect(screen.queryByTestId('launch-not-open')).toBeNull();
    expect(screen.getByText('Welcome to Bracket Creator')).toBeInTheDocument();
  });

  // An operator who opened the wrong folder is not stranded on the form.
  it('offers the way back to the folder page, and the Stop button, beside the create form', async () => {
    const away = screen.getByTestId('create-tournament-away');
    expect(away).toHaveTextContent('/t');
    expect(within(away).getByRole('button', { name: 'Open another tournament' })).toBeInTheDocument();
    await settle();
    expect(await within(away).findByRole('button', { name: 'Stop Bracket Creator' })).toBeInTheDocument();
  });
});
