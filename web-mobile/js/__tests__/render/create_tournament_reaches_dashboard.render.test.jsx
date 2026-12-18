// bc-tfrm FR6: a create whose sponsor image did not save reaches the dashboard
// with the notice that says so. The real App, the real new tournament form and
// the real AdminApp with its dashboard, joined by the two props and the failure
// shape the form and the notice share (`createUploadFailures`,
// `onDismissCreateUploadFailures`, `{id, what, name, fileName, reason}`); only the
// network (`window.API`) is stubbed. create_tournament_flow pins the form's
// side, create_upload_failed_notice the dashboard's; this pins that the App
// hands one to the other under those names.
import React from 'react';
import { act, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { mountApp, settle } from '../helpers/mount_app.js';

const NEW_ID = '3f2b8c1e-9d4a-4b6e-8a17-5c0d2e9f7a41';
const PASSWORD = 'a-long-enough-pass1';

// The folder holds nothing until the create answers; every read after finds
// the tournament, with the sponsors that landed.
let created = null;
let sponsors = [];

const API = {
  fetchTournament: vi.fn(async () => (created ? { ...created, sponsors } : null)),
  fetchCompetitions: vi.fn(async () => []),
  fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
  fetchAnnouncements: vi.fn(async () => []),
  fetchCompetitionDetails: vi.fn(async () => null),
  fetchCalendar: vi.fn(async () => ({ days: [], courts: [], competitions: [] })),
  createTournament: vi.fn(async (config) => {
    created = { id: NEW_ID, name: config.name, courts: config.courts, mode: config.mode, competitions: [] };
    return created;
  }),
  uploadBrandingLogo: vi.fn(async () => ({ ok: true })),
  uploadSponsor: vi.fn(async ({ name, link, file }) => {
    if (name === 'Northside') throw new Error('the file is larger than 1 MB.');
    const sponsor = { name, link, file: file.name };
    sponsors = [...sponsors, sponsor];
    return sponsor;
  }),
  subscribeToEvents: vi.fn(() => () => {}),
  subscribeSyncStatus: vi.fn(() => () => {}),
  subscribeUnsentWrites: vi.fn(() => () => {}),
  heldWrites: vi.fn(() => []),
  queuedWritesOf: vi.fn(() => 0),
  retryEventsNow: vi.fn(),
  reconnectEvents: vi.fn(),
  resumeAfterAuth: vi.fn(),
};

let restoreAdmin;
let unmount;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;

beforeAll(async () => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  URL.createObjectURL = vi.fn(() => 'blob:held');
  URL.revokeObjectURL = vi.fn();
  // The operator screens App renders: the real shell and AdminApp, which read
  // the window globals the other admin modules set at import.
  restoreAdmin = installWindowStubs({
    API,
    competitionKindLabel: () => 'Individual',
    linkBase: () => 'http://localhost',
    StatusBadge: () => null,
    confirmDialog: vi.fn(),
    AdminTopbar: () => null,
    Breadcrumbs: () => null,
  });
  await import('../../admin_shell.jsx');
  await import('../../admin.jsx');
  await import('../../tournament_create.jsx');
  ({ unmount } = await mountApp({ path: '/admin', globals: {} }));
});

afterAll(() => {
  unmount();
  restoreAdmin();
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});

describe('creating a tournament whose sponsor image does not save', () => {
  it('reaches the dashboard with the notice naming the sponsor, and closing it drops it', async () => {
    expect(screen.getByText('Welcome to Bracket Creator')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Tournament Name'), { target: { value: 'Spring Open' } });
    fireEvent.change(screen.getByLabelText(/^Admin Password/), { target: { value: PASSWORD } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Sponsors/ })); });
    for (const name of ['Northside', 'Southside']) {
      fireEvent.change(screen.getByLabelText('Sponsor name'), { target: { value: name } });
      const logo = new File(['x'], `${name}.png`, { type: 'image/png' });
      await act(async () => { fireEvent.change(screen.getByLabelText(/^Logo/), { target: { files: [logo] } }); });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add sponsor' })); });
    }
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create Tournament' })); });
    await settle();

    expect(API.createTournament).toHaveBeenCalledTimes(1);
    expect(API.uploadSponsor).toHaveBeenCalledTimes(2);
    expect(API.uploadSponsor.mock.calls.every(([a]) => a.password === PASSWORD)).toBe(true);

    const notice = screen.getByTestId('create-uploads-failed');
    expect(notice.querySelector('.upload-failed__title').textContent)
      .toBe('Spring Open was created, but 1 image was not saved');
    expect(within(notice).getByText(/Northside/)).toHaveTextContent('The sponsor Northside, Northside.png: the file is larger than 1 MB.');
    expect(within(notice).queryByText(/Southside/)).toBeNull();

    await act(async () => { fireEvent.click(within(notice).getByRole('button', { name: 'Close this notice' })); });
    expect(screen.queryByTestId('create-uploads-failed')).toBeNull();
  });
});
