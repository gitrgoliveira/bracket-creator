// bc-dclk T20: the page an organiser's computer shows while the tournament
// could not be read waits and reads again by itself, and offers Stop. Once
// Bracket Creator has stopped there is nothing to wait for: the page says so,
// and neither says it waits nor asks the stopped server again.
import React from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle } from '../helpers/mount_app.js';
import { LAUNCH_POLL_MS } from '../../launch_api.jsx';

const STUBBED_GLOBALS = {
  API: {
    fetchTournament: vi.fn(async () => {
      throw new Error('connection lost');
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
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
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
    if (url === '/api/launcher/stop') {
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ stopping: true }) };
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

describe('the organiser computer after Stop on the page that waits', () => {
  it('says Bracket Creator has stopped, not that it waits, and reads nothing more', async () => {
    expect(screen.getByTestId('launch-not-open')).toHaveTextContent('This page tries again by itself.');
    fireEvent.click(await screen.findByRole('button', { name: 'Stop Bracket Creator' }));
    await settle();
    // A second tap at once is taken as the bounce of the first (tap_guard.jsx).
    vi.setSystemTime(Date.now() + 2000);
    fireEvent.click(screen.getByRole('button', { name: 'Stop now' }));
    await settle();

    const card = screen.getByTestId('launch-not-open');
    expect(screen.getByTestId('launch-stopped')).toHaveTextContent('Bracket Creator has stopped.');
    expect(card).not.toHaveTextContent('Waiting for the tournament');
    expect(card).not.toHaveTextContent('tries again by itself');
    expect(screen.queryByRole('button')).toBeNull();

    const asked = window.API.fetchTournament.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(3 * LAUNCH_POLL_MS); });
    await settle();
    expect(window.API.fetchTournament.mock.calls.length).toBe(asked);
  });
});
