// bc-dclk FR15: the organiser crosses into /admin as the server opens another
// tournament, one this device never signed in to. The password that rode
// across is for the tournament before: it is not kept for this one, and the
// page asks for a sign-in.
import { screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle, propsProbe } from '../helpers/mount_app.js';
import { handCredentialAcross } from '../../bundle_crossing.jsx';
import { openTournamentId } from '../../tournament_scope.jsx';

const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';

const admin = propsProbe(() => <div data-testid="admin-app" />);
const home = propsProbe(() => <div data-testid="viewer-home" />);
const STUBBED_GLOBALS = {
  AdminApp: admin.Component,
  ViewerHome: home.Component,
  API: {
    fetchTournament: vi.fn(async () => ({ name: 'London Cup', courts: ['A'] })),
    fetchCompetitions: vi.fn(async () => []),
    fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true, tournamentId: TOURNAMENT_ID })),
    fetchAnnouncements: vi.fn(async () => []),
    fetchCompetitionDetails: vi.fn(async () => null),
    subscribeToEvents: vi.fn(() => () => {}),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
  },
};

let unmount;

beforeAll(async () => {
  window.history.replaceState(null, '', '/admin');
  handCredentialAcross('/admin', 'sensei', '7e570000-0000-4000-8000-000000000002');
  // mountApp pushes an entry of its own: the one the crossing wrote stays.
  const push = vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
  ({ unmount } = await mountApp({ path: '/admin', globals: STUBBED_GLOBALS }));
  push.mockRestore();
  await settle();
});
afterAll(() => {
  unmount();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('crossing into /admin as a tournament this device never signed in to opens', () => {
  it('asks for a sign-in, and keeps nothing of the password that rode across', () => {
    expect(openTournamentId()).toBe(TOURNAMENT_ID);
    expect(screen.queryByTestId('admin-app')).toBeNull();
    expect(screen.getByText('Admin sign in')).toBeInTheDocument();
    expect(window.localStorage.getItem(`bc_password:${TOURNAMENT_ID}`) || '').toBe('');
  });
});
