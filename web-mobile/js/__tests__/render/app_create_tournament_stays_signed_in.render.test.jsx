// Creating the first tournament signs the organiser in, and keeps them in. The
// page learns the new tournament's id from the answer to the create; the
// stored-credential step the mount effect holds runs when the id is learned,
// and an id learned only after the sign-in was set made that step read an
// empty store and sign the organiser straight back out (the form's
// onCreated learns the id first now).
//
// bc-tfrm: the server pushes the new tournament as it is created, while its
// images are still going up. The page reads it then, and must keep the form up
// until the last image was tried, or the sign-in and the images that failed
// would be lost with the form.
import React from 'react';
import { act, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle, propsProbe } from '../helpers/mount_app.js';
import { stubPictures } from '../helpers/stub_pictures.js';
import { HELD_PUSH_WAIT_MS } from '../../refetch_gate.jsx';
import { storedCredential } from '../../tournament_scope.jsx';
import '../../tournament_create.jsx';

const NEW_ID = '3f2b8c1e-9d4a-4b6e-8a17-5c0d2e9f7a41';
const PASSWORD = 'a-long-enough-pass1';

// The folder holds nothing until the create answers; every read after it
// finds the tournament, as the server's would.
let created = null;
let logoAnswers;
const sse = { emit: null };
const admin = propsProbe(() => <div data-testid="admin-app" />);

const STUBBED_GLOBALS = {
  API: {
    fetchTournament: vi.fn(async () => created),
    fetchCompetitions: vi.fn(async () => []),
    fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
    fetchAnnouncements: vi.fn(async () => []),
    fetchCompetitionDetails: vi.fn(async () => null),
    createTournament: vi.fn(async (config) => {
      created = { id: NEW_ID, name: config.name, courts: config.courts, mode: config.mode };
      return created;
    }),
    uploadBrandingLogo: vi.fn(() => new Promise((_resolve, reject) => { logoAnswers = reject; })),
    subscribeToEvents: vi.fn((onEvent) => { sse.emit = onEvent; return () => {}; }),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
  },
  AdminApp: admin.Component,
};

let unmount;
let pictures;

beforeAll(async () => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  pictures = stubPictures();
  ({ unmount } = await mountApp({ path: '/admin', globals: STUBBED_GLOBALS }));
});

afterAll(() => { unmount(); pictures.restore(); });

describe('creating the first tournament', () => {
  it('keeps the organiser signed in for the tournament just made', async () => {
    expect(screen.getByText('Welcome to Bracket Creator')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Tournament name'), { target: { value: 'Spring Open' } });
    fireEvent.change(screen.getByLabelText('Duration in days'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Admin password'), { target: { value: PASSWORD } });
    const logo = new File(['x'], 'logo.png', { type: 'image/png' });
    await act(async () => { fireEvent.change(screen.getByLabelText(/^Choose a logo/), { target: { files: [logo] } }); });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create tournament' })); });
    await settle();

    // The push about it, while the logo is going up.
    const reads = STUBBED_GLOBALS.API.fetchTournament.mock.calls.length;
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    await act(async () => { sse.emit({ type: 'tournament_updated', seq: 1 }); });
    await act(async () => { await new Promise((done) => setTimeout(done, HELD_PUSH_WAIT_MS + 60)); });
    random.mockRestore();
    expect(STUBBED_GLOBALS.API.fetchTournament.mock.calls.length).toBeGreaterThan(reads);
    expect(screen.getByText('Creating tournament...')).toBeInTheDocument();
    expect(screen.queryByTestId('admin-app')).toBeNull();

    await act(async () => { logoAnswers(new Error('logo must be ≤1 MB')); });
    await settle();

    expect(STUBBED_GLOBALS.API.createTournament.mock.calls[0][0]).toMatchObject({ name: 'Spring Open', durationDays: 2 });
    expect(screen.getByTestId('admin-app')).toBeInTheDocument();
    expect(storedCredential()).toEqual({ authed: true, password: PASSWORD });
    // The dashboard's notice: what failed, until it is closed.
    expect(admin.props.createUploadFailures).toEqual([{ id: 'logo', what: 'logo', name: '', fileName: 'logo.png', reason: 'logo must be ≤1 MB' }]);
    await act(async () => { admin.props.onDismissCreateUploadFailures(); });
    expect(admin.props.createUploadFailures).toEqual([]);
  });
});
