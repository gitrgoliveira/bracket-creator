// Creating the first tournament signs the organiser in, and keeps them in. The
// page learns the new tournament's id from the answer to the create; the
// stored-credential step the mount effect holds runs when the id is learned,
// and an id learned only after the sign-in was set made that step read an
// empty store and sign the organiser straight back out (the form's
// onCreated learns the id first now).
import React from 'react';
import { act, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle } from '../helpers/mount_app.js';
import { storedCredential } from '../../tournament_scope.jsx';

const NEW_ID = '3f2b8c1e-9d4a-4b6e-8a17-5c0d2e9f7a41';
const PASSWORD = 'a-long-enough-pass1';

// The folder holds nothing until the create answers; every read after it
// finds the tournament, as the server's would.
let created = null;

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
    subscribeToEvents: vi.fn(() => () => {}),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
  },
  AdminApp: () => <div data-testid="admin-app" />,
};

let unmount;

beforeAll(async () => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  ({ unmount } = await mountApp({ path: '/', globals: STUBBED_GLOBALS }));
});

afterAll(() => { unmount(); });

describe('creating the first tournament', () => {
  it('keeps the organiser signed in for the tournament just made', async () => {
    expect(screen.getByText('Welcome to Bracket Creator')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Tournament Name'), { target: { value: 'Spring Open' } });
    fireEvent.change(screen.getByLabelText('Number of days'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Admin Password'), { target: { value: PASSWORD } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /create/i })); });
    await settle();

    expect(STUBBED_GLOBALS.API.createTournament.mock.calls[0][0]).toMatchObject({ name: 'Spring Open', durationDays: 2 });
    expect(screen.getByTestId('admin-app')).toBeInTheDocument();
    expect(storedCredential()).toEqual({ authed: true, password: PASSWORD });
  });
});
