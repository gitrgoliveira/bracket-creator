// bc-dclk FR15: the organiser's password rides across the /admin crossing in
// the history entry (bundle_crossing.jsx), so the page that loads is signed in
// even where browser storage refuses everything. The page then learns which
// tournament is open and takes that tournament's kept sign-in: where storage
// holds none, the sign-in it was handed stands, instead of signing the
// organiser out on every crossing.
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
let refusals;

beforeAll(async () => {
  const refuse = () => { throw new DOMException('storage is turned off', 'SecurityError'); };
  refusals = ['getItem', 'setItem', 'removeItem'].map((m) => vi.spyOn(Storage.prototype, m).mockImplementation(refuse));
  window.history.replaceState(null, '', '/admin');
  handCredentialAcross('/admin', 'sensei', TOURNAMENT_ID);
  // mountApp pushes an entry of its own: the one the crossing wrote stays.
  const push = vi.spyOn(window.history, 'pushState').mockImplementationOnce(() => {});
  ({ unmount } = await mountApp({ path: '/admin', globals: STUBBED_GLOBALS }));
  push.mockRestore();
  await settle();
});
afterAll(() => {
  unmount();
  refusals.forEach((r) => r.mockRestore());
  window.history.replaceState(null, '', '/');
});

describe('crossing into /admin with browser storage refused', () => {
  it('stays signed in once the page knows its tournament', () => {
    expect(openTournamentId()).toBe(TOURNAMENT_ID);
    expect(screen.getByTestId('admin-app')).toBeInTheDocument();
    expect(admin.props.password).toBe('sensei');
  });
});
