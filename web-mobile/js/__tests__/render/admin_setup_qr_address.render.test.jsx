import React from 'react';
import { render, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

// bc-qrfw, bc-qrpr: Edit details judges the Public URL as typed. A local
// address shows the paper warning, printouts made with another address are
// listed, the blank-URL warning stays as it was and never shows with the paper
// warning, and a closed "Public information" section opens by itself when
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

// The blank-URL warning asks window.isNonPublicOrigin, so the test flips what
// this stub answers.
const browserOrigin = { local: false };

const STUBBED_GLOBALS = {
  AdminTopbar: Stub('AdminTopbar'),
  Breadcrumbs: Stub('Breadcrumbs'),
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
let REPRINT_MOVED_FIRST;
let REPRINT_USE_ADDRESS_FIRST;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_setup.jsx');
  AdminEditTournament = window.AdminEditTournament;
  ({ REPRINTED_LABEL, REPRINT_SAVE_FIRST, REPRINT_MOVED_FIRST, REPRINT_USE_ADDRESS_FIRST } = await import('../../qr_address.jsx'));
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

async function mountEditor(tournament, extra = {}) {
  let result;
  await act(async () => {
    result = render(
      <AdminEditTournament
        tournament={tournament}
        {...extra}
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
const publicHeader = (c) => c.querySelector('[data-section="public"] button.disclosure');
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

  it('holds the paper warning until the first read lands', async () => {
    let land;
    req.fetchAddressStatus.mockReturnValue(new Promise((resolve) => { land = resolve; }));
    const { queryByTestId } = await mountEditor(makeTournament({ publicURL: NEW }));
    expect(queryByTestId('qr-paper-warning')).toBeNull();
    await act(async () => { land(status()); });
    expect(queryByTestId('qr-paper-warning')).not.toBeNull();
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
      expect(queryByText(/Links will use this device's address/)).not.toBeNull();
      expect(queryByTestId('qr-paper-warning')).toBeNull();
      await setUrl(container, NEW);
      expect(queryByText(/Links will use this device's address/)).toBeNull();
      expect(queryByTestId('qr-paper-warning')).not.toBeNull();
    } finally {
      browserOrigin.local = false;
    }
  });

  it('opens a closed Public information section by itself when the list arrives', async () => {
    // The organiser closes the section before the status read lands: a blank
    // Public URL draws no paper warning, but the tags' record still lists.
    let land;
    req.fetchAddressStatus.mockReturnValue(new Promise((resolve) => { land = resolve; }));
    const { container, queryByTestId } = await mountEditor(makeTournament({ publicURL: '', competitions: [{ id: 'c1', name: 'Men' }] }));
    const header = publicHeader(container);
    await act(async () => { fireEvent.click(header); });
    expect(header.getAttribute('aria-expanded')).toBe('false');
    await act(async () => { land(status({ records: [{ kind: 'tags-workbook', competitionId: 'c1', address: OLD, at: Date.now() - 86400000 }] })); });
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(queryByTestId('qr-reprint-list')).not.toBeNull();
  });

  it('leaves the section closed when nothing warns', async () => {
    let land;
    req.fetchAddressStatus.mockReturnValue(new Promise((resolve) => { land = resolve; }));
    const { container } = await mountEditor(makeTournament({ publicURL: '' }));
    const header = publicHeader(container);
    await act(async () => { fireEvent.click(header); });
    await act(async () => { land(status()); });
    expect(header.getAttribute('aria-expanded')).toBe('false');
  });

  it('opens a closed Public information section and focuses Public URL when the computer turns out to have moved', async () => {
    let land;
    req.fetchAddressStatus.mockReturnValue(new Promise((resolve) => { land = resolve; }));
    const { container } = await mountEditor(makeTournament({ publicURL: OLD }));
    const header = publicHeader(container);
    await act(async () => { fireEvent.click(header); });
    await act(async () => { land(status({ publicURL: OLD, host: '192.168.1.20', held: false, addresses: ['10.0.4.37'] })); });
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(urlInput(container));
  });

  it('keeps the hint and the warnings in the description beside a refused address', async () => {
    const { container } = await mountEditor(makeTournament({ publicURL: NEW }));
    await setUrl(container, 'kendo.local:8093');
    await act(async () => { fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Save changes')); });
    const input = urlInput(container);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const ids = input.getAttribute('aria-describedby').split(' ');
    expect(ids).toContain('edit-public-url-hint');
    expect(ids).toContain('edit-public-url-error');
    ids.forEach((id) => expect(document.getElementById(id), id).not.toBeNull());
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

describe('Edit details: moved-network guidance, accessibility and field notes', () => {
  it('shows a single current address with a Use this computer\'s address button that fills Public URL', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: OLD, host: '192.168.1.20', held: false, addresses: ['10.0.4.37'] }));
    const { container, getByTestId, getByRole, queryByRole } = await mountEditor(makeTournament({ publicURL: OLD }));
    const block = getByTestId('qr-current-address');
    expect(block.textContent).toContain(`This computer is now at ${NEW}.`);
    expect(block.classList.contains('alert--warn')).toBe(true);
    expect(block.querySelector('.qr-banner__icon svg')).not.toBeNull();
    const btn = getByRole('button', { name: 'Use this computer\'s address' });
    expect(btn.classList.contains('btn')).toBe(true);
    expect(btn.classList.contains('btn--ghost')).toBe(false);
    expect(btn.classList.contains('btn--sm')).toBe(false);
    btn.focus();
    expect(document.activeElement).toBe(btn);
    await act(async () => { fireEvent.click(btn); });
    expect(urlInput(container).value).toBe(NEW);
    expect(document.activeElement).toBe(urlInput(container));
    expect(queryByRole('button', { name: 'Use this computer\'s address' })).toBeNull();
    expect(block.textContent).toContain('Filled in. Save changes to use it.');
  });

  it('lists multiple current addresses on separate lines with per-address buttons', async () => {
    const SECOND = 'http://10.0.5.2:8093';
    req.fetchAddressStatus.mockResolvedValue(status({
      publicURL: OLD, host: '192.168.1.20', held: false, addresses: ['10.0.4.37', '10.0.5.2'],
    }));
    const { container, getByTestId, getByRole, queryByRole } = await mountEditor(makeTournament({ publicURL: OLD }));
    const lines = getByTestId('qr-current-address').querySelectorAll('.qr-current-address__line');
    expect(lines).toHaveLength(2);
    expect(getByRole('button', { name: `Use ${NEW}` })).toBeTruthy();
    const secondBtn = getByRole('button', { name: `Use ${SECOND}` });
    secondBtn.focus();
    expect(document.activeElement).toBe(secondBtn);
    await act(async () => { fireEvent.click(secondBtn); });
    expect(urlInput(container).value).toBe(SECOND);
    expect(document.activeElement).toBe(urlInput(container));
    expect(queryByRole('button', { name: `Use ${SECOND}` })).toBeNull();
    expect(lines[1].textContent).toContain('Filled in. Save changes to use it.');
    expect(queryByRole('button', { name: `Use ${NEW}` })).toBeTruthy();
  });

  it('hides the current-address block when not moved or when there are no addresses', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ held: true }));
    const first = await mountEditor(makeTournament({ publicURL: NEW }));
    expect(first.queryByTestId('qr-current-address')).toBeNull();
    first.unmount();

    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: OLD, host: '192.168.1.20', held: false, addresses: [] }));
    const second = await mountEditor(makeTournament({ publicURL: OLD }));
    expect(second.queryByTestId('qr-current-address')).toBeNull();
  });

  it('focuses and scrolls Public URL when opened moved, respecting prefers-reduced-motion', async () => {
    const savedScroll = window.HTMLElement.prototype.scrollIntoView;
    const savedMatchMedia = window.matchMedia;
    const scroll = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scroll;
    try {
      window.matchMedia = vi.fn(() => ({ matches: false }));
      req.fetchAddressStatus.mockResolvedValue(status({ publicURL: OLD, host: '192.168.1.20', held: false, addresses: ['10.0.4.37'] }));
      const movedSmooth = await mountEditor(makeTournament({ publicURL: OLD }));
      expect(document.activeElement).toBe(urlInput(movedSmooth.container));
      expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
      movedSmooth.unmount();

      scroll.mockClear();
      window.matchMedia = vi.fn((q) => ({ matches: q === '(prefers-reduced-motion: reduce)' }));
      const movedReduced = await mountEditor(makeTournament({ publicURL: OLD }));
      expect(document.activeElement).toBe(urlInput(movedReduced.container));
      expect(scroll).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' });
      movedReduced.unmount();

      scroll.mockClear();
      req.fetchAddressStatus.mockResolvedValue(status({ held: true }));
      const notMoved = await mountEditor(makeTournament({ publicURL: NEW }));
      expect(document.activeElement).not.toBe(urlInput(notMoved.container));
      expect(scroll).not.toHaveBeenCalled();
    } finally {
      window.HTMLElement.prototype.scrollIntoView = savedScroll;
      window.matchMedia = savedMatchMedia;
    }
  });

  it('focuses Public URL when an address warning sent the organiser there, though the computer has not moved', async () => {
    const savedScroll = window.HTMLElement.prototype.scrollIntoView;
    const scroll = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scroll;
    try {
      req.fetchAddressStatus.mockResolvedValue(status({ held: true }));
      const plain = await mountEditor(makeTournament({ publicURL: NEW }));
      expect(document.activeElement).not.toBe(urlInput(plain.container));
      plain.unmount();

      const sent = await mountEditor(makeTournament({ publicURL: NEW }), { focusPublicURL: true });
      expect(document.activeElement).toBe(urlInput(sent.container));
      expect(scroll).toHaveBeenCalled();
    } finally {
      window.HTMLElement.prototype.scrollIntoView = savedScroll;
    }
  });

  it('connects Public URL to its hint and paper warning via aria-describedby', async () => {
    const { container, queryByTestId } = await mountEditor(makeTournament({ publicURL: 'https://cup.example.com' }));
    expect(container.querySelector('#edit-public-url-hint')).not.toBeNull();
    expect(urlInput(container).getAttribute('aria-describedby')).toBe('edit-public-url-hint');

    await setUrl(container, NEW);
    const warning = queryByTestId('qr-paper-warning');
    expect(warning).not.toBeNull();
    expect(warning.id).toBe('edit-public-url-paper-warning');
    expect(warning.getAttribute('role')).toBeNull();
    expect(urlInput(container).getAttribute('aria-describedby')).toBe('edit-public-url-hint edit-public-url-paper-warning');
  });

  it('connects Public URL to the current-address block via aria-describedby when moved', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      publicURL: OLD, host: '192.168.1.20', held: false, addresses: ['10.0.4.37'],
    }));
    const { container, getByTestId } = await mountEditor(makeTournament({ publicURL: OLD }));
    const block = getByTestId('qr-current-address');
    expect(block.getAttribute('id')).toBeNull();
    expect(document.getElementById('edit-public-url-current-address')).toBeNull();
    const sentence = document.getElementById('edit-public-url-current-address-0');
    expect(sentence).not.toBeNull();
    expect(sentence.tagName).toBe('SPAN');
    expect(sentence.textContent).toBe(`This computer is now at ${NEW}.`);
    expect(sentence.textContent).not.toContain('Use this computer\'s address');
    expect(urlInput(container).getAttribute('aria-describedby').split(' ')).toContain('edit-public-url-current-address-0');
  });

  it('uses qr-field-notes classes without inline styles or the dead qr-banner--field class', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ records: [postersRecord] }));
    const withPaper = await mountEditor(makeTournament({ publicURL: NEW }));
    const paperWrapper = withPaper.queryByTestId('qr-paper-warning').parentElement;
    expect(paperWrapper.classList.contains('qr-field-notes')).toBe(true);
    expect(paperWrapper.classList.contains('qr-field-notes--spaced')).toBe(false);
    expect(paperWrapper.getAttribute('style')).toBeNull();
    const reprintWithPaper = withPaper.queryByTestId('qr-reprint-list');
    expect(reprintWithPaper.classList.contains('qr-banner--field')).toBe(false);
    expect(reprintWithPaper.classList.contains('qr-page-banner')).toBe(false);
    withPaper.unmount();

    const withoutPaper = await mountEditor(makeTournament({ publicURL: 'https://cup.example.com' }));
    const spacedWrapper = withoutPaper.queryByTestId('qr-reprint-list').parentElement;
    expect(spacedWrapper.classList.contains('qr-field-notes')).toBe(true);
    expect(spacedWrapper.classList.contains('qr-field-notes--spaced')).toBe(true);
    expect(spacedWrapper.getAttribute('style')).toBeNull();
  });

  it('hides the paper warning while moved until the typed Public URL matches a current address', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      publicURL: OLD, host: '192.168.1.20', held: false, addresses: ['10.0.4.37'],
    }));
    const { container, queryByTestId, getByRole } = await mountEditor(makeTournament({ publicURL: OLD }));
    expect(queryByTestId('qr-paper-warning')).toBeNull();
    expect(urlInput(container).getAttribute('aria-describedby')).toBe('edit-public-url-hint edit-public-url-current-address-0');

    await act(async () => { fireEvent.click(getByRole('button', { name: 'Use this computer\'s address' })); });
    expect(urlInput(container).value).toBe(NEW);
    const warning = queryByTestId('qr-paper-warning');
    expect(warning).not.toBeNull();
    expect(warning.querySelector('button')).toBeNull();
    expect(urlInput(container).getAttribute('aria-describedby')).toBe('edit-public-url-hint edit-public-url-current-address-0 edit-public-url-paper-warning');
  });

  it('shows the loopback paper warning while moved, since it never contradicts the current-address line', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      publicURL: OLD, host: '192.168.1.20', held: false, addresses: ['10.0.4.37'],
    }));
    const { container, queryByTestId } = await mountEditor(makeTournament({ publicURL: OLD }));
    expect(queryByTestId('qr-paper-warning')).toBeNull();
    await act(async () => { fireEvent.input(urlInput(container), { target: { value: 'http://localhost:8094' } }); });
    const warning = queryByTestId('qr-paper-warning');
    expect(warning).not.toBeNull();
    expect(warning.textContent).toContain('only opens on this computer');
  });

  it('shows the paper warning with no Edit details button when not moved and Public URL is local', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ held: true }));
    const { container, queryByTestId } = await mountEditor(makeTournament({ publicURL: NEW }));
    const warning = queryByTestId('qr-paper-warning');
    expect(warning).not.toBeNull();
    expect(warning.querySelector('button')).toBeNull();
    expect(urlInput(container).getAttribute('aria-describedby')).toBe('edit-public-url-hint edit-public-url-paper-warning');
  });

  it('offers this computer\'s address, not the paper warning, for a typed local IP it does not hold', async () => {
    const { container, queryByTestId, getByRole } = await mountEditor(makeTournament({ publicURL: NEW }));
    expect(queryByTestId('qr-current-address')).toBeNull();
    await setUrl(container, OLD);
    expect(queryByTestId('qr-paper-warning')).toBeNull();
    const text = queryByTestId('qr-current-address').textContent;
    expect(text).toContain(`This computer is not at ${OLD}; it is at ${NEW}.`);
    expect(text).toContain('QR codes printed with the typed address only open if that address reaches this server.');
    expect(text).not.toContain('now at');
    expect(urlInput(container).getAttribute('aria-describedby').split(' ')).toContain('edit-public-url-current-address-0');
    await act(async () => { fireEvent.click(getByRole('button', { name: 'Use this computer\'s address' })); });
    expect(urlInput(container).value).toBe(NEW);
    expect(queryByTestId('qr-paper-warning')).not.toBeNull();
  });

  it('points the reprint list to this computer\'s address, not to saving, for a typed local IP it does not hold', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      publicURL: NEW, host: '10.0.4.37', held: true, addresses: ['10.0.4.37'],
      records: [{ kind: 'posters', address: 'http://192.168.1.5:8093', at: Date.now() - 86400000 }],
    }));
    const { container, getByTestId } = await mountEditor(makeTournament({ publicURL: NEW }));
    await setUrl(container, OLD);
    expect(getByTestId('qr-current-address')).not.toBeNull();
    expect(getByTestId('qr-reprint-save-first').textContent).toBe(REPRINT_USE_ADDRESS_FIRST);
  });

  it('keeps the paper warning for a typed hostname, which is never judged against the addresses', async () => {
    const { container, queryByTestId } = await mountEditor(makeTournament({ publicURL: NEW }));
    await setUrl(container, 'http://kendo.local:8093');
    expect(queryByTestId('qr-paper-warning')).not.toBeNull();
    expect(queryByTestId('qr-current-address')).toBeNull();
  });

  it('keeps the reprint list non-clearable while moved even when the saved Public URL is unchanged', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      publicURL: OLD, host: '192.168.1.20', held: false, addresses: ['10.0.4.37'],
      records: [{ kind: 'posters', address: 'http://192.168.1.5:8093', at: Date.now() - 86400000 }],
    }));
    const { getByTestId, queryByRole } = await mountEditor(makeTournament({ publicURL: OLD }));
    expect(getByTestId('qr-reprint-list')).not.toBeNull();
    expect(queryByRole('button', { name: REPRINTED_LABEL })).toBeNull();
    // No new URL was typed, so it must not ask to save one.
    expect(getByTestId('qr-reprint-save-first').textContent).toBe(REPRINT_MOVED_FIRST);
  });

  it('keeps the reprint list non-clearable while moved with no network address', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      publicURL: OLD, host: '192.168.1.20', held: false, addresses: [],
      records: [{ kind: 'posters', address: 'http://192.168.1.5:8093', at: Date.now() - 86400000 }],
    }));
    const { getByTestId, queryByRole } = await mountEditor(makeTournament({ publicURL: OLD }));
    expect(getByTestId('qr-reprint-list')).not.toBeNull();
    expect(queryByRole('button', { name: REPRINTED_LABEL })).toBeNull();
    expect(getByTestId('qr-reprint-save-first').textContent).toBe(REPRINT_MOVED_FIRST);
  });

  it('asks to save the typed Public URL, not the moved sentence, once it differs while moved', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      publicURL: OLD, host: '192.168.1.20', held: false, addresses: ['10.0.4.37'],
      records: [{ kind: 'posters', address: 'http://192.168.1.5:8093', at: Date.now() - 86400000 }],
    }));
    const { container, getByTestId } = await mountEditor(makeTournament({ publicURL: OLD }));
    await setUrl(container, 'http://10.0.4.37:8080');
    expect(getByTestId('qr-reprint-save-first').textContent).toBe(REPRINT_SAVE_FIRST);
  });
});
