// bc-dclk FR4, FR5: in launch mode a first read of the tournament that failed
// says nothing about whether the folder is empty, so the organiser's own
// computer is never shown the create-tournament form for it: it sees a page
// that waits and reads again by itself. Once a read answers that the folder
// holds no tournament, the form shows (this computer may create it).
//
// A `mobile-app` page keeps its old boot; that path is pinned elsewhere
// (app_failed_reload_keeps_tournament and create_tournament_labels).
import React from 'react';
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle } from '../helpers/mount_app.js';
import { LAUNCH_POLL_MS } from '../../launch_api.jsx';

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
    expect(screen.queryByText('Welcome to Bracket Creator')).toBeNull();
  });

  it('shows the create form once a read answers that the folder is empty', async () => {
    fail = false;
    await act(async () => { vi.advanceTimersByTime(LAUNCH_POLL_MS); });
    await settle();
    expect(screen.queryByTestId('launch-not-open')).toBeNull();
    expect(screen.getByText('Welcome to Bracket Creator')).toBeInTheDocument();
  });
});
