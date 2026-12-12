// The dashboard's moved-network banner (printed QR address safety, FR5),
// mounted with REAL React: it sits under the page head when the Public URL's
// IP is one this computer no longer holds, and never otherwise (a held
// address, a hostname, a blank Public URL, a passed phone test, "This address
// is right", or a status that could not be read). Its Edit details goes to
// Edit details, and its "Test with your phone" opens the dashboard's
// phone-test dialog, since the dashboard has no phone test of its own. The
// address requests are mocked at the module qr_address.jsx imports them from.

import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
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

const { MOVED_TITLE, EDIT_DETAILS_LABEL, TEST_PHONE_LABEL, ADDRESS_RIGHT_LABEL } = await import('../../qr_address.jsx');

const OLD = 'http://192.168.1.20:8093';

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

function status(over = {}) {
  return {
    publicURL: OLD, host: '192.168.1.20', hostIsIP: true, held: false,
    addresses: ['10.0.4.37'], records: [], pass: null, confirmation: null,
    ...over,
  };
}

const tournament = (over = {}) => ({
  name: 'Kanto Open', courts: ['A'], publicURL: OLD,
  competitions: [{ id: 'c1', name: 'Open', status: 'setup', courts: ['A'], players: [] }],
  ...over,
});

async function mount({ t = tournament(), onEditTournament = vi.fn() } = {}) {
  let result;
  await act(async () => {
    result = render(
      <AdminDashboard tournament={t} password="pw" onEditTournament={onEditTournament} onUpdate={vi.fn()} showToast={vi.fn()} />
    );
  });
  return { ...result, onEditTournament };
}

describe('Dashboard: the moved-network banner (FR5)', () => {
  it('shows under the page head, before the figures, when the computer moved', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    const { container } = await mount();
    const banner = await screen.findByTestId('qr-moved-banner');
    expect(banner).toHaveTextContent(MOVED_TITLE);
    expect(banner).toHaveTextContent(`The Public URL points at ${OLD}, but this computer is now at http://10.0.4.37:8093.`);
    // Read with the page's password.
    expect(req.fetchAddressStatus).toHaveBeenCalledWith('pw');
    // Directly after the page head.
    const head = container.querySelector('.page-head');
    expect(head.nextElementSibling).toBe(banner);
  });

  it.each([
    ['the computer holds the address', status({ held: true })],
    ['the Public URL is a hostname', status({ publicURL: 'https://kendo.example.org', host: 'kendo.example.org', hostIsIP: false })],
    ['the Public URL is blank', status({ publicURL: '', host: '', hostIsIP: false })],
    ['a phone test passed for it', status({ pass: { address: OLD, addresses: ['10.0.4.37'], at: 1 } })],
    ['"This address is right" was pressed', status({ confirmation: { publicURL: OLD, addresses: ['10.0.4.37'], at: 1 } })],
  ])('shows nothing when %s', async (_why, s) => {
    req.fetchAddressStatus.mockResolvedValue(s);
    await mount();
    await waitFor(() => expect(req.fetchAddressStatus).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
  });

  it('shows nothing when the status could not be read', async () => {
    req.fetchAddressStatus.mockRejectedValue(new Error('offline'));
    await mount();
    await waitFor(() => expect(req.fetchAddressStatus).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
  });

  it('Edit details goes to Edit details', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    const { onEditTournament } = await mount();
    const banner = await screen.findByTestId('qr-moved-banner');
    fireEvent.click(Array.from(banner.querySelectorAll('button')).find((b) => b.textContent === EDIT_DETAILS_LABEL));
    expect(onEditTournament).toHaveBeenCalledTimes(1);
  });

  it('"Test with your phone" opens the phone-test dialog for the Public URL', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount();
    const banner = await screen.findByTestId('qr-moved-banner');
    expect(screen.queryByTestId('qr-phone-test-dialog')).toBeNull();
    await act(async () => {
      fireEvent.click(Array.from(banner.querySelectorAll('button')).find((b) => b.textContent === TEST_PHONE_LABEL));
    });
    const dialog = await screen.findByTestId('qr-phone-test-dialog');
    expect(dialog).toBeTruthy();
    await waitFor(() => expect(req.makeCheckCode).toHaveBeenCalledWith('pw', OLD));
    await waitFor(() => expect(screen.getByTestId('qr-test-code').getAttribute('data-text'))
      .toBe(`${OLD}/check/abcdefghijklmnopqrstuv`));
    // Close takes the dialog away.
    await act(async () => {
      fireEvent.click(Array.from(document.querySelectorAll('.modal__foot button')).find((b) => b.textContent === 'Close'));
    });
    expect(screen.queryByTestId('qr-phone-test-dialog')).toBeNull();
  });

  it('"This address is right" sends the Public URL and the banner goes', async () => {
    req.fetchAddressStatus.mockResolvedValueOnce(status());
    const confirmed = status({ confirmation: { publicURL: OLD, addresses: ['10.0.4.37'], at: 2 } });
    req.confirmAddress.mockResolvedValue(confirmed);
    req.fetchAddressStatus.mockResolvedValue(confirmed);
    await mount();
    const banner = await screen.findByTestId('qr-moved-banner');
    await act(async () => {
      fireEvent.click(Array.from(banner.querySelectorAll('button')).find((b) => b.textContent === ADDRESS_RIGHT_LABEL));
    });
    expect(req.confirmAddress).toHaveBeenCalledWith('pw', OLD);
    await waitFor(() => expect(screen.queryByTestId('qr-moved-banner')).toBeNull());
  });

  it('reads the status again on the address_checked event, and the banner goes', async () => {
    req.fetchAddressStatus.mockResolvedValueOnce(status());
    await mount();
    await screen.findByTestId('qr-moved-banner');
    req.fetchAddressStatus.mockResolvedValue(status({ pass: { address: OLD, addresses: ['10.0.4.37'], at: 3 } }));
    await act(async () => { for (const l of listeners) l({ type: 'address_checked' }); });
    await waitFor(() => expect(screen.queryByTestId('qr-moved-banner')).toBeNull());
  });
});
