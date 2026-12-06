import React from 'react';
import { render, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

// bc-qrfw, bc-qrpr: Edit details judges the Public URL as typed. A local
// address shows the paper warning, printouts made with another address are
// listed, the blank-URL warning stays as it was and never shows with the paper
// warning, and the collapsed "Public information" card opens by itself when
// either shows.

const noop = () => {};
const Stub = (name) => {
  const C = () => <div data-stub={name} />;
  C.displayName = `Stub(${name})`;
  return C;
};

const req = vi.hoisted(() => ({
  fetchAddressStatus: vi.fn(),
  clearPrintRecords: vi.fn(),
}));
vi.mock('../../api_client_requests.jsx', async (importOriginal) => ({
  ...(await importOriginal()),
  ...req,
}));

// admin_setup.jsx reads window.isNonPublicOrigin once at load, for the
// blank-URL warning, so the test flips what this stub answers.
const browserOrigin = { local: false };

const STUBBED_GLOBALS = {
  AdminTopbar: Stub('AdminTopbar'),
  Breadcrumbs: Stub('Breadcrumbs'),
  BrandingManager: Stub('BrandingManager'),
  SponsorsManager: Stub('SponsorsManager'),
  isNonPublicOrigin: () => browserOrigin.local,
  confirmDialog: vi.fn(),
  API: {
    subscribeToEvents: vi.fn(() => noop),
  },
};

let restoreGlobals;
let AdminEditTournament;
let REPRINTED_LABEL;
let REPRINT_SAVE_FIRST;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_setup.jsx');
  AdminEditTournament = window.AdminEditTournament;
  ({ REPRINTED_LABEL, REPRINT_SAVE_FIRST } = await import('../../qr_address.jsx'));
});
afterAll(() => restoreGlobals());

const OLD = 'http://192.168.1.20:8093';
const NEW = 'http://10.0.4.37:8093';

const status = (over = {}) => ({
  publicURL: NEW, host: '10.0.4.37', hostIsIP: true, held: true,
  addresses: ['10.0.4.37'], records: [], pass: null, confirmation: null,
  ...over,
});
const postersRecord = { kind: 'posters', address: OLD, at: Date.now() - 86400000 };

const makeTournament = (overrides = {}) => ({
  name: 'Spring Taikai',
  venue: 'Kendo Hall',
  date: '10-08-2026',
  durationDays: 1,
  courts: ['A', 'B'],
  mode: 'officiated',
  competitions: [],
  ...overrides,
});

async function mountEditor(tournament) {
  let result;
  await act(async () => {
    result = render(
      <AdminEditTournament
        tournament={tournament}
        onCancel={noop}
        onSave={vi.fn()}
        onLogout={noop}
        onViewerMode={noop}
        authConfig={{ mode: 'file' }}
        password="pw"
        showToast={noop}
      />
    );
  });
  return result;
}

const urlInput = (c) => c.querySelector('#edit-public-url');
const setUrl = async (c, value) => {
  await act(async () => { fireEvent.change(urlInput(c), { target: { value } }); });
};

beforeEach(() => {
  req.fetchAddressStatus.mockReset().mockResolvedValue(status());
  req.clearPrintRecords.mockReset();
});

describe('Edit details: the Public URL as typed', () => {
  it('shows the paper warning for a local address as it is typed, and not for a public one', async () => {
    const { container, queryByTestId } = await mountEditor(makeTournament({ publicURL: 'https://cup.example.com' }));
    expect(queryByTestId('qr-paper-warning')).toBeNull();
    await setUrl(container, NEW);
    expect(queryByTestId('qr-paper-warning')).not.toBeNull();
    await setUrl(container, 'https://cup.example.com');
    expect(queryByTestId('qr-paper-warning')).toBeNull();
  });

  it('lists the printouts made with another address than the one typed, and none for the same one', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ records: [postersRecord] }));
    const { container, queryByTestId } = await mountEditor(makeTournament({ publicURL: NEW }));
    const list = queryByTestId('qr-reprint-list');
    expect(list).not.toBeNull();
    expect(list.textContent).toContain(OLD);
    await setUrl(container, OLD);
    expect(queryByTestId('qr-reprint-list')).toBeNull();
  });

  it('shows the paper warning and the reprint list together under the field', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ records: [postersRecord] }));
    const { container, queryByTestId } = await mountEditor(makeTournament({ publicURL: NEW }));
    const field = urlInput(container).closest('.field');
    expect(field.contains(queryByTestId('qr-paper-warning'))).toBe(true);
    expect(field.contains(queryByTestId('qr-reprint-list'))).toBe(true);
  });

  it('keeps the blank-URL warning as it was and never shows it with the paper warning', async () => {
    browserOrigin.local = true;
    try {
      const { container, queryByTestId, queryByText } = await mountEditor(makeTournament({ publicURL: '' }));
      await act(async () => { fireEvent.click(container.querySelector('button.disclosure')); });
      expect(queryByText(/Links will use this device's address/)).not.toBeNull();
      expect(queryByTestId('qr-paper-warning')).toBeNull();
      await setUrl(container, NEW);
      expect(queryByText(/Links will use this device's address/)).toBeNull();
      expect(queryByTestId('qr-paper-warning')).not.toBeNull();
    } finally {
      browserOrigin.local = false;
    }
  });

  it('opens the collapsed Public information card by itself when the list arrives', async () => {
    // Nothing else is set, so the card starts collapsed: a blank Public URL
    // draws no paper warning, but the tags' record still lists.
    req.fetchAddressStatus.mockResolvedValue(status({ records: [{ kind: 'tags-workbook', competitionId: 'c1', address: OLD, at: Date.now() - 86400000 }] }));
    const { container, queryByTestId } = await mountEditor(makeTournament({ publicURL: '', competitions: [{ id: 'c1', name: 'Men' }] }));
    expect(container.querySelector('button.disclosure').getAttribute('aria-expanded')).toBe('true');
    expect(queryByTestId('qr-reprint-list')).not.toBeNull();
  });

  it('leaves the card collapsed when nothing warns', async () => {
    const { container } = await mountEditor(makeTournament({ publicURL: '' }));
    expect(container.querySelector('button.disclosure').getAttribute('aria-expanded')).toBe('false');
    expect(urlInput(container)).toBeNull();
  });

  it('shows no reprint list when the status read fails', async () => {
    req.fetchAddressStatus.mockRejectedValue(new Error('down'));
    const { queryByTestId } = await mountEditor(makeTournament({ publicURL: 'https://cup.example.com' }));
    expect(queryByTestId('qr-reprint-list')).toBeNull();
  });

  it('hides the reprinted button while the typed Public URL differs from the saved one, and shows it when they match', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ records: [postersRecord] }));
    const { container, queryByTestId, queryByRole } = await mountEditor(makeTournament({ publicURL: NEW }));
    expect(queryByTestId('qr-reprint-list')).not.toBeNull();
    expect(queryByRole('button', { name: REPRINTED_LABEL })).not.toBeNull();
    await setUrl(container, `${NEW}/`);
    expect(queryByRole('button', { name: REPRINTED_LABEL })).not.toBeNull();
    await setUrl(container, `${NEW}/venue-b`);
    const list = queryByTestId('qr-reprint-list');
    expect(list).not.toBeNull();
    expect(queryByRole('button', { name: REPRINTED_LABEL })).toBeNull();
    expect(list.textContent).toContain(REPRINT_SAVE_FIRST);
    expect(req.clearPrintRecords).not.toHaveBeenCalled();
  });
});
