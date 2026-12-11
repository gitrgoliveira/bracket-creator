// The Posters page's printed-address safety (FR2, FR5, FR6, FR8, FR9, FR14):
// the moved-network banner, or else the paper warning, then the reprint list,
// above the picker; the "QR codes on these posters" group with the phone test
// and no tick box under the Print row; and one posters record per print, made
// by Print and Print all before the dialog opens and by the browser's own
// Print as it begins, never while a text over its limit blocks the poster.
// The requests are mocked at the module qr_address.jsx imports them from.
import React from 'react';
import { createPortal } from 'react-dom';
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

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

const { AdminPostersPage, PRINTING_CLASS } = await import('../../admin_posters.jsx');
const { POSTER_RULES } = await import('../../posters_model.jsx');
const { MOVED_TITLE, PAPER_WARNING, PAPER_WARNING_CONFIRMED, REPRINT_TITLE, UNTESTED_LABEL, TESTED_LABEL, EDIT_DETAILS_LABEL } = await import('../../qr_address.jsx');

const OLD = 'http://192.168.1.20:8093';
const VENUE = 'http://10.0.4.37:8093';

const base = (extra) => ({
  name: 'Spring Open',
  publicURL: OLD,
  courts: ['A', 'B'],
  competitions: [{ id: 'men', name: 'Men up to 2D' }],
  theme: { primaryColor: '#1d3557' },
  tournamentVersion: 'v1',
  ...extra,
});

function status(over = {}) {
  return {
    publicURL: OLD, host: '192.168.1.20', hostIsIP: true, held: true,
    addresses: ['192.168.1.20'], records: [], pass: null, confirmation: null,
    ...over,
  };
}

let savedReactDOM;
beforeAll(() => {
  savedReactDOM = window.ReactDOM;
  window.ReactDOM = { ...savedReactDOM, createPortal };
});
afterAll(() => { window.ReactDOM = savedReactDOM; });

let onEditTournament;
beforeEach(() => {
  for (const fn of Object.values(req)) fn.mockReset();
  req.fetchAddressStatus.mockResolvedValue(status());
  req.makeCheckCode.mockResolvedValue({ code: 'c0de', expiresInMs: 600000 });
  req.recordPostersPrint.mockImplementation(async (_pw, address) => ({
    records: [{ kind: 'posters', address, at: 1 }],
  }));
  window.API = { subscribeToEvents: vi.fn(() => () => {}) };
  window.confirmDialog = vi.fn(async () => true);
  window.print = vi.fn();
  onEditTournament = vi.fn();
});
afterEach(() => {
  cleanup();
  delete window.API;
  delete window.confirmDialog;
  document.body.classList.remove(PRINTING_CLASS);
});

async function mount(t = base()) {
  const props = {
    tournament: t, password: 'pw', onSave: vi.fn(async () => true), onBack: vi.fn(),
    onEditTournament, onLogout: vi.fn(), onViewerMode: vi.fn(),
  };
  const view = render(<AdminPostersPage {...props} />);
  await waitFor(() => expect(req.fetchAddressStatus).toHaveBeenCalled());
  await act(async () => {});
  return view;
}

const tap = async (name) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const printEvent = async (name) => { await act(async () => { window.dispatchEvent(new Event(name)); }); };

describe('the banners above the picker', () => {
  it('shows the moved banner alone when the computer moved, and Print stays enabled', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ held: false, addresses: ['10.0.4.37'] }));
    await mount();
    const banner = await screen.findByTestId('qr-moved-banner');
    expect(banner).toHaveTextContent(MOVED_TITLE);
    expect(banner).toHaveTextContent(`The Public URL points at ${OLD}, but this computer is now at ${VENUE}.`);
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
    expect(screen.getByRole('button', { name: 'Print this poster' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Print all posters' })).toBeEnabled();
    // The banners sit above the poster picker.
    const picker = screen.getByRole('group', { name: 'Poster' });
    expect(banner.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('hides the reprint list while the moved banner shows', async () => {
    const records = [
      { kind: 'posters', address: 'http://192.168.1.5:8093', at: Date.UTC(2026, 11, 3, 12) },
    ];
    req.fetchAddressStatus.mockResolvedValue(status({ held: false, addresses: ['10.0.4.37'], records }));
    await mount();
    await screen.findByTestId('qr-moved-banner');
    expect(screen.queryByTestId('qr-reprint-list')).toBeNull();
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
  });

  it('Edit details leaves for Edit details, and Test with your phone brings the phone test into view', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ held: false, addresses: ['10.0.4.37'] }));
    await mount();
    await screen.findByTestId('qr-moved-banner');
    const scroll = vi.fn();
    screen.getByTestId('qr-phone-test').scrollIntoView = scroll;
    await tap('Test with your phone');
    expect(scroll).toHaveBeenCalledTimes(1);
    await tap('Edit details');
    expect(onEditTournament).toHaveBeenCalledTimes(1);
  });

  it('says in the paper warning that the address was confirmed, with no banner and no Undo', async () => {
    const confirmation = { publicURL: OLD, addresses: ['10.0.4.37'], at: 5 };
    req.fetchAddressStatus.mockResolvedValue(status({ held: false, addresses: ['10.0.4.37'], confirmation }));
    await mount();
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    expect(screen.getByTestId('qr-paper-warning')).toHaveTextContent(PAPER_WARNING_CONFIRMED);
    expect(screen.getByTestId('qr-paper-warning')).not.toHaveTextContent(PAPER_WARNING);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('shows the paper warning for a saved local Public URL the computer still holds', async () => {
    await mount();
    expect(screen.getByTestId('qr-paper-warning')).toHaveTextContent(PAPER_WARNING);
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    expect(screen.queryByTestId('posters-address-warning')).toBeNull();
  });

  it('gives the paper warning an Edit details button that opens Edit details', async () => {
    await mount();
    const paper = screen.getByTestId('qr-paper-warning');
    expect(paper).toHaveTextContent(PAPER_WARNING);
    const btn = screen.getByRole('button', { name: EDIT_DETAILS_LABEL });
    expect(paper).toContainElement(btn);
    await tap(EDIT_DETAILS_LABEL);
    expect(onEditTournament).toHaveBeenCalledTimes(1);
  });

  it('holds the paper warning until the first read lands, so the moved banner never replaces it', async () => {
    let land;
    req.fetchAddressStatus.mockReturnValue(new Promise((resolve) => { land = resolve; }));
    render(<AdminPostersPage tournament={base()} password="pw" onSave={vi.fn(async () => true)} onBack={vi.fn()}
      onEditTournament={onEditTournament} onLogout={vi.fn()} onViewerMode={vi.fn()} />);
    await waitFor(() => expect(req.fetchAddressStatus).toHaveBeenCalled());
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    await act(async () => { land(status({ held: false, addresses: ['10.0.4.37'] })); });
    expect(await screen.findByTestId('qr-moved-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
  });

  it('shows the paper warning while the status cannot be read, since it judges the saved Public URL alone', async () => {
    req.fetchAddressStatus.mockRejectedValue(new Error('offline'));
    await mount();
    expect(screen.getByTestId('qr-paper-warning')).toBeInTheDocument();
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    expect(screen.queryByTestId('qr-reprint-list')).toBeNull();
    expect(screen.getByTestId('qr-test-badge')).toHaveTextContent(UNTESTED_LABEL);
  });

  it('shows no warning for a public https address without a port', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: 'https://kendo.example.org', host: 'kendo.example.org', hostIsIP: false, held: false }));
    await mount(base({ publicURL: 'https://kendo.example.org' }));
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
  });

  it('keeps the blank-URL warning as it is, never with the paper warning', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: '', host: '', hostIsIP: false, held: false }));
    await mount(base({ publicURL: '' }));
    expect(screen.getByTestId('posters-address-warning')).toBeInTheDocument();
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
  });

  it('lists the printouts made with another address, after the paper warning, and clears them', async () => {
    const records = [
      { kind: 'posters', address: 'http://192.168.1.5:8093', at: Date.UTC(2026, 11, 3, 12) },
      { kind: 'tags-pdf', competitionId: 'men', address: 'http://192.168.1.5:8093', at: Date.UTC(2026, 11, 3, 13) },
      { kind: 'posters', address: OLD, at: Date.UTC(2026, 11, 4, 12) },
    ];
    req.fetchAddressStatus.mockResolvedValue(status({ records }));
    req.clearPrintRecords.mockResolvedValue({ records: [records[2]] });
    await mount();
    const list = screen.getByTestId('qr-reprint-list');
    expect(list).toHaveTextContent(REPRINT_TITLE);
    expect(list).toHaveTextContent('The posters and the tags for Men up to 2D were printed on 3 Dec');
    expect(list).toHaveTextContent('http://192.168.1.5:8093');
    expect(list).not.toHaveTextContent(OLD);
    const paper = screen.getByTestId('qr-paper-warning');
    expect(paper.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    req.fetchAddressStatus.mockResolvedValue(status({ records: [records[2]] }));
    await tap('I have reprinted them');
    expect(req.clearPrintRecords).toHaveBeenCalledWith('pw', [
      { kind: 'posters', address: 'http://192.168.1.5:8093', at: records[0].at },
      { kind: 'tags-pdf', address: 'http://192.168.1.5:8093', at: records[1].at, competitionId: 'men' },
    ]);
    await waitFor(() => expect(screen.queryByTestId('qr-reprint-list')).toBeNull());
  });

  it('lists no posters printed elsewhere while the Public URL is blank, but still lists tags', async () => {
    const records = [
      { kind: 'posters', address: 'http://192.168.1.5:8093', at: Date.UTC(2026, 11, 3, 12) },
      { kind: 'tags-workbook', competitionId: 'men', address: 'http://192.168.1.5:8093', at: Date.UTC(2026, 11, 3, 13) },
    ];
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: '', host: '', hostIsIP: false, held: false, records }));
    await mount(base({ publicURL: '' }));
    const list = screen.getByTestId('qr-reprint-list');
    expect(list).toHaveTextContent('Tags for Men up to 2D were printed on 3 Dec');
    expect(list).not.toHaveTextContent('Posters');
  });
});

describe('the "QR codes on these posters" group', () => {
  it('sits right under the Print row with the address and the phone test, and has no tick box', async () => {
    await mount();
    const group = screen.getByTestId('qr-posters-group');
    expect(group).toHaveTextContent(`QR codes on these posters open ${OLD}.`);
    expect(group.querySelector('input[type="checkbox"]')).toBeNull();
    expect(screen.queryByTestId('qr-on-switch')).toBeNull();
    const row = document.querySelector('.posters-save-row');
    expect(row.nextElementSibling).toBe(group);
    await waitFor(() => expect(req.makeCheckCode).toHaveBeenCalledWith('pw', OLD));
    expect(screen.getByTestId('qr-test-badge')).toHaveTextContent(UNTESTED_LABEL);
  });

  it('names this browser\'s own address while the Public URL is blank', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: '', host: '', hostIsIP: false, held: false }));
    await mount(base({ publicURL: '' }));
    expect(screen.getByTestId('qr-posters-group')).toHaveTextContent(`QR codes on these posters open ${window.location.origin}.`);
  });

  it('reads Tested once a phone passed on this address and these addresses', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      pass: { address: OLD, addresses: ['192.168.1.20'], at: Date.now() },
    }));
    await mount();
    expect(screen.getByTestId('qr-test-badge')).toHaveTextContent(TESTED_LABEL);
  });
});

describe('one posters record per print', () => {
  it('Print this poster records the posters\' address once, before the print dialog opens', async () => {
    await mount();
    let recordedBeforePrint = false;
    window.print = vi.fn(() => { recordedBeforePrint = req.recordPostersPrint.mock.calls.length === 1; });
    await tap('Print this poster');
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
    expect(recordedBeforePrint).toBe(true);
    expect(req.recordPostersPrint).toHaveBeenCalledTimes(1);
    expect(req.recordPostersPrint).toHaveBeenCalledWith('pw', OLD);
    // The page's own print starts the browser's beforeprint: no second record.
    await printEvent('beforeprint');
    await printEvent('afterprint');
    expect(req.recordPostersPrint).toHaveBeenCalledTimes(1);
  });

  it('Print all records once for every sheet it prints, and Cancel records nothing', async () => {
    await mount();
    await tap('Print all posters');
    await tap('Cancel');
    expect(req.recordPostersPrint).not.toHaveBeenCalled();
    await tap('Print all posters');
    await tap('Print all');
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
    expect(req.recordPostersPrint).toHaveBeenCalledTimes(1);
    expect(req.recordPostersPrint).toHaveBeenCalledWith('pw', OLD);
    await printEvent('afterprint');
  });

  it('the browser\'s own Print records once as it begins', async () => {
    await mount();
    await printEvent('beforeprint');
    expect(req.recordPostersPrint).toHaveBeenCalledTimes(1);
    expect(req.recordPostersPrint).toHaveBeenCalledWith('pw', OLD);
    await printEvent('afterprint');
    expect(req.recordPostersPrint).toHaveBeenCalledTimes(1);
  });

  it('records nothing while a text over its limit blocks the poster', async () => {
    await mount();
    fireEvent.change(screen.getByLabelText('Heading'), { target: { value: 'x'.repeat(POSTER_RULES.headingMaxLength + 1) } });
    expect(screen.getByRole('button', { name: 'Print this poster' })).toBeDisabled();
    await printEvent('beforeprint');
    await printEvent('afterprint');
    expect(req.recordPostersPrint).not.toHaveBeenCalled();
  });

  it('prints even when the record cannot be written', async () => {
    req.recordPostersPrint.mockRejectedValue(new Error('offline'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mount();
    await tap('Print this poster');
    await waitFor(() => expect(window.print).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(warn).toHaveBeenCalled());
    warn.mockRestore();
    await printEvent('afterprint');
  });
});
