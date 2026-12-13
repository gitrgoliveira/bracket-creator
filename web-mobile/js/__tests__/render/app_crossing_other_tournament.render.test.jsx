// bc-dclk FR15: the organiser crosses into /admin as the server opens another
// tournament. The password that rode across is for the tournament before, so
// the page uses the sign-in this device kept for the one open now, and leaves
// it as it was.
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
  window.localStorage.setItem(`bc_authed:${TOURNAMENT_ID}`, 'true');
  window.localStorage.setItem(`bc_password:${TOURNAMENT_ID}`, 'its-own');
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

describe('crossing into /admin as another tournament opens', () => {
  it('uses the sign-in kept for the tournament open now, and does not overwrite it', () => {
    expect(openTournamentId()).toBe(TOURNAMENT_ID);
    expect(screen.getByTestId('admin-app')).toBeInTheDocument();
    expect(admin.props.password).toBe('its-own');
    expect(window.localStorage.getItem(`bc_password:${TOURNAMENT_ID}`)).toBe('its-own');
  });
});
