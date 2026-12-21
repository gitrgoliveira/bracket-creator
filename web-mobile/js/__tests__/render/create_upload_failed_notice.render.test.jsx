// The dashboard's notice after a Create tournament whose images did not save
// (FR6), mounted with REAL React: under the page head after the moved-network
// banner, one line per failed file with its reason, Open Edit details and a
// close button, and nothing at all when the list is empty. The address
// requests are mocked at the module qr_address.jsx imports them from.

import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

const req = vi.hoisted(() => ({
  fetchAddressStatus: vi.fn(),
  confirmAddress: vi.fn(),
  recordPostersPrint: vi.fn(),
  clearPrintRecords: vi.fn(),
  makeCheckCode: vi.fn(),
}));

vi.mock('../../api_client_requests.jsx', async (importOriginal) => ({
  ...(await importOriginal()),
  ...req,
}));

const Stub = (name) => {
  const C = () => <div data-stub={name} />;
  C.displayName = `Stub(${name})`;
  return C;
};

let listeners = [];
const STUBBED_GLOBALS = {
  competitionKindLabel: () => 'Individual',
  linkBase: () => 'http://localhost',
  StatusBadge: Stub('StatusBadge'),
  confirmDialog: vi.fn(),
  API: {
    fetchTournament: vi.fn().mockResolvedValue(null),
    fetchCompetitions: vi.fn().mockResolvedValue([]),
    subscribeToEvents: vi.fn((fn) => {
      listeners.push(fn);
      return () => { listeners = listeners.filter((l) => l !== fn); };
    }),
    subscribeSyncStatus: vi.fn(() => () => {}),
    subscribeUnsentWrites: vi.fn(() => () => {}),
    heldWrites: vi.fn(() => []),
    queuedWritesOf: vi.fn(() => 0),
    retryEventsNow: vi.fn(),
  },
};

let restoreGlobals;
let AdminDashboard;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_shell.jsx');
  AdminDashboard = window.AdminDashboard;
});

afterAll(() => restoreGlobals());

beforeEach(() => {
  for (const fn of Object.values(req)) fn.mockReset();
  req.makeCheckCode.mockResolvedValue({ code: 'abcdefghijklmnopqrstuv', expiresInMs: 600000 });
  listeners = [];
});

beforeEach(() => {
  for (const fn of Object.values(req)) fn.mockReset();
  req.fetchAddressStatus.mockResolvedValue(null);
  listeners = [];
});

const tournament = (over = {}) => ({
  name: 'London Cup 2026', courts: ['A', 'B'], publicURL: '',
  competitions: [],
  ...over,
});

const FAILURES = [
  { id: 'logo', what: 'logo', name: '', fileName: 'london-cup-logo.jpg', reason: 'the file is larger than 1 MB.' },
  { id: 'sponsor-1', what: 'sponsor', name: 'Northside Bogu Repairs', fileName: 'northside.png', reason: 'the connection dropped while it was sent' },
];

async function mount({ failures = FAILURES, onEditTournament = vi.fn(), onDismiss = vi.fn(), t = tournament() } = {}) {
  let result;
  await act(async () => {
    result = render(
      <AdminDashboard
        tournament={t}
        password="pw"
        onEditTournament={onEditTournament}
        onUpdate={vi.fn()}
        showToast={vi.fn()}
        createUploadFailures={failures}
        onDismissCreateUploadFailures={onDismiss}
      />
    );
  });
  return { ...result, onEditTournament, onDismiss };
}

describe('Dashboard: the notice after a create whose images did not save (FR6)', () => {
  it('names the tournament and the count, one line per file with its reason', async () => {
    const { container } = await mount();
    const notice = screen.getByTestId('create-uploads-failed');
    expect(notice.className).toContain('alert--warn');
    expect(notice.querySelector('.upload-failed__title').textContent)
      .toBe('London Cup 2026 was created, but 2 images were not saved');
    const lines = Array.from(notice.querySelectorAll('li')).map((li) => li.textContent);
    expect(lines).toEqual([
      'The logo, london-cup-logo.jpg: the file is larger than 1 MB.',
      'The sponsor Northside Bogu Repairs, northside.png: the connection dropped while it was sent.',
    ]);
    expect(notice).toHaveTextContent('Everything else you filled in was saved. Add these again in Edit details.');
    // Directly under the page head (no moved-network banner here).
    expect(container.querySelector('.page-head').nextElementSibling).toBe(notice);
  });

  it('is an alert, so a screen reader says it as the dashboard opens', async () => {
    await mount();
    expect(screen.getByTestId('create-uploads-failed').getAttribute('role')).toBe('alert');
  });

  it('says "1 image was" for one failure', async () => {
    await mount({ failures: [FAILURES[0]] });
    expect(screen.getByTestId('create-uploads-failed').querySelector('.upload-failed__title').textContent)
      .toBe('London Cup 2026 was created, but 1 image was not saved');
  });

  it('says "Add it again" for one failure', async () => {
    await mount({ failures: [FAILURES[0]] });
    expect(screen.getByTestId('create-uploads-failed')).toHaveTextContent('Add it again in Edit details.');
  });

  it('sits after the moved-network banner when both show', async () => {
    req.fetchAddressStatus.mockResolvedValue({
      publicURL: 'http://192.168.1.20:8093', host: '192.168.1.20', hostIsIP: true, held: false,
      addresses: ['10.0.4.37'], records: [], pass: null, confirmation: null,
    });
    await mount({ t: tournament({ publicURL: 'http://192.168.1.20:8093' }) });
    const banner = await screen.findByTestId('qr-moved-banner');
    expect(banner.nextElementSibling).toBe(screen.getByTestId('create-uploads-failed'));
  });

  it('Open Edit details is a plain button that opens Edit details and keeps the notice', async () => {
    const { onEditTournament, onDismiss } = await mount();
    const notice = screen.getByTestId('create-uploads-failed');
    const open = Array.from(notice.querySelectorAll('button')).find((b) => b.textContent === 'Open Edit details');
    expect(open.className).not.toContain('btn--primary');
    fireEvent.click(open);
    expect(onEditTournament).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('the close button asks the host to drop the notice', async () => {
    const { onDismiss } = await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Close this notice' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('closing the notice moves the focus to Edit details, not to the page body', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Close this notice' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit details' }));
  });

  it.each([['an empty list', []], ['no list', null]])('shows nothing for %s', async (_w, failures) => {
    await mount({ failures });
    expect(screen.queryByTestId('create-uploads-failed')).toBeNull();
  });
});
