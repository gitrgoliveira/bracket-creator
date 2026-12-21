// bc-dclk FR5: in launch mode only the computer running Bracket Creator may
// create the tournament of an empty folder. A hall device that opens the
// address while the open folder holds no tournament sees the "not open yet"
// page, never the create-tournament form, and the tournament shows by itself
// once the organiser has made it (the page reads again on its own).
//
// Mounts the real App behind LaunchBoot, with the bc-launch meta tag and
// auth-config answering a hall device (canChooseFolder false).
import React from 'react';
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle } from '../helpers/mount_app.js';
import { LAUNCH_POLL_MS } from '../../launch_api.jsx';
import '../../tournament_create.jsx';

// The public home reads the live window (fetchViewerWindow); the open
// folder holds no competitions here.
const { fetchViewerWindow } = vi.hoisted(() => ({ fetchViewerWindow: vi.fn(async () => []) }));
vi.mock('../../api_client_requests.jsx', async (importOriginal) => ({ ...(await importOriginal()), fetchViewerWindow }));

let tournament = null;
function ProbeViewerHome(props) {
  return <div data-testid="viewer-home">{props.tournament && props.tournament.name}</div>;
}

const STUBBED_GLOBALS = {
  ViewerHome: ProbeViewerHome,
  API: {
    fetchTournament: vi.fn(async () => tournament),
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

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  realFetch = global.fetch;
  global.fetch = vi.fn(async (url) => {
    if (url === '/api/auth-config') {
      return { ok: true, status: 200, json: async () => ({ mode: 'file', resetEnabled: true, tournamentId: '', launch: { folderOpen: true, canChooseFolder: false } }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
  meta = document.createElement('meta');
  meta.setAttribute('name', 'bc-launch');
  meta.setAttribute('content', '1');
  document.head.appendChild(meta);
  window.localStorage.clear();
  ({ unmount } = await mountApp({ path: '/', globals: STUBBED_GLOBALS }));
  await settle();
});

afterAll(() => {
  unmount();
  meta.remove();
  global.fetch = realFetch;
  vi.useRealTimers();
});

describe('a hall device while the open folder holds no tournament', () => {
  it('sees "not open yet", never the create-tournament form', () => {
    expect(screen.getByTestId('launch-not-open')).toHaveTextContent('The tournament is not open yet');
    expect(screen.getByTestId('launch-not-open')).toHaveTextContent('setting it up');
    expect(screen.queryByText('Welcome to Bracket Creator')).toBeNull();
    expect(STUBBED_GLOBALS.API.fetchAuthConfig).not.toHaveBeenCalled();
  });

  it('reads again by itself and shows the tournament once it exists', async () => {
    const reads = STUBBED_GLOBALS.API.fetchTournament.mock.calls.length;
    tournament = { name: 'Spring Taikai', courts: ['A'] };
    await act(async () => { vi.advanceTimersByTime(LAUNCH_POLL_MS); });
    await settle();
    expect(STUBBED_GLOBALS.API.fetchTournament.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.queryByTestId('launch-not-open')).toBeNull();
    expect(screen.getByTestId('viewer-home')).toHaveTextContent('Spring Taikai');
  });
});
