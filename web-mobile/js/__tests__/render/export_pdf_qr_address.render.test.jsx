// The Export PDFs dialog's printed QR address safety (FR5, FR8 to FR11,
// FR14), mounted with REAL React: the moved-network banner or else the
// reprint list between the intro and the list; the Tags and All rows naming
// the address or "Without QR codes" only when some competition's tags carry
// codes; the "QR codes on tags" group after the list with the phone test and
// the "Print QR codes on the tags" tick box; `qr=off` sent with a Tags or All
// download only when the box is unticked; and the Reveal link note naming
// every competition hidden by a link per person whose tags can carry codes.
// The address requests are mocked at the module qr_address.jsx imports them
// from; `qr` is built with the real useAddressStatus by a small host, as the
// dashboard does.

import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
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

const {
  useAddressStatus, MOVED_TITLE, PAPER_WARNING, REPRINT_TITLE, REPRINTED_LABEL, CODES_ON_LABEL, TAGS_WITHOUT_CODES, ROW_WITHOUT_CODES,
  SET_PUBLIC_URL_HINT, TEST_PHONE_LABEL, EDIT_DETAILS_LABEL,
} = await import('../../qr_address.jsx');

const OLD = 'http://192.168.1.20:8093';
const NEW = 'http://10.0.4.37:8093';

let restoreGlobals;
let ExportPdfModal;
let exportPDFs;

beforeAll(async () => {
  restoreGlobals = installWindowStubs({ useEscapeToClose: () => {} });
  await import('../../admin_shell.jsx');
  ExportPdfModal = window.ExportPdfModal;
});

afterAll(() => restoreGlobals());

let savedURL;
beforeEach(() => {
  for (const fn of Object.values(req)) fn.mockReset();
  req.makeCheckCode.mockResolvedValue({ code: 'abcdefghijklmnopqrstuv', expiresInMs: 600000 });
  exportPDFs = vi.fn().mockResolvedValue({ blob: new Blob([], { type: 'application/zip' }), skipped: [] });
  window.API = { exportPDFs, subscribeToEvents: vi.fn(() => () => {}) };
  savedURL = { createObjectURL: window.URL.createObjectURL, revokeObjectURL: window.URL.revokeObjectURL };
  window.URL.createObjectURL = vi.fn(() => 'blob:mock');
  window.URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  window.URL.createObjectURL = savedURL.createObjectURL;
  window.URL.revokeObjectURL = savedURL.revokeObjectURL;
  vi.restoreAllMocks();
  delete window.API;
});

function status(over = {}) {
  return {
    publicURL: NEW, host: '10.0.4.37', hostIsIP: true, held: true,
    addresses: ['10.0.4.37'], records: [], pass: null, confirmation: null,
    ...over,
  };
}

const comp = (over = {}) => ({
  id: 'c1', name: 'Men up to 2D', status: 'pools', format: 'mixed', kind: 'individual',
  numberPrefix: 'M', publicNames: '', courts: ['A'], players: [],
  ...over,
});

function Host({ tournament, comps, onEditTournament }) {
  const qr = useAddressStatus({ password: 'pw', publicURL: tournament.publicURL });
  return (
    <ExportPdfModal
      tournament={tournament} password="pw" comps={comps} qr={qr}
      onClose={() => {}} onEditTournament={onEditTournament} showToast={vi.fn()}
    />
  );
}

async function mount({ publicURL = NEW, comps = [comp()], mode = 'officiated', onEditTournament = vi.fn() } = {}) {
  const tournament = { name: 'Kanto Open', publicURL, mode, courts: ['A'], competitions: comps };
  let result;
  await act(async () => {
    result = render(<Host tournament={tournament} comps={comps} onEditTournament={onEditTournament} />);
  });
  await act(async () => {});
  return { ...result, onEditTournament };
}

// The row of a download, found by its label.
function row(label) {
  const title = Array.from(document.querySelectorAll('.modal__body div'))
    .find((d) => d.textContent === label && d.style.fontWeight === '600');
  return title.parentElement.parentElement;
}

async function download(label) {
  const btn = row(label).querySelector('button');
  await act(async () => { fireEvent.click(btn); });
}

const tickBox = () => screen.getByTestId('qr-on-switch');

describe('Export PDFs: the banner or the reprint list (FR5, FR8)', () => {
  it('holds the paper warning until the first read lands, so the moved banner never replaces it', async () => {
    let land;
    req.fetchAddressStatus.mockReturnValue(new Promise((resolve) => { land = resolve; }));
    await mount({ publicURL: OLD });
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    await act(async () => { land(status({ publicURL: OLD, host: '192.168.1.20', held: false })); });
    expect(await screen.findByTestId('qr-moved-banner')).toBeInTheDocument();
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
  });

  it('shows the moved-network banner between the intro and the list, and not the reprint list', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      publicURL: OLD, host: '192.168.1.20', held: false,
      records: [{ kind: 'tags-pdf', address: 'http://172.16.0.9:8093', at: Date.now(), competitionId: 'c1' }],
    }));
    const onEditTournament = vi.fn();
    await mount({ publicURL: OLD, onEditTournament });
    const banner = await screen.findByTestId('qr-moved-banner');
    expect(banner).toHaveTextContent(MOVED_TITLE);
    expect(screen.queryByTestId('qr-reprint-list')).toBeNull();
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
    // Between the intro paragraph and the first download row.
    const intro = Array.from(document.querySelectorAll('.modal__body p'))
      .find((p) => p.textContent.includes('Generates print-ready PDFs'));
    expect(intro.nextElementSibling).toBe(banner);
    expect(banner.compareDocumentPosition(row('All (everything)')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The dialog's own status read, on top of the host's.
    expect(req.fetchAddressStatus.mock.calls.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(Array.from(banner.querySelectorAll('button')).find((b) => b.textContent === EDIT_DETAILS_LABEL));
    expect(onEditTournament).toHaveBeenCalledTimes(1);
  });

  it('says a confirmed address was confirmed, in the paper warning or in the reprint list that carries it, with no banner and no Undo', async () => {
    const confirmation = { publicURL: OLD, addresses: ['10.0.4.37'], at: 5 };
    const confirmed = { publicURL: OLD, host: '192.168.1.20', held: false, confirmation };
    req.fetchAddressStatus.mockResolvedValue(status(confirmed));
    const first = await mount({ publicURL: OLD });
    const paper = await screen.findByTestId('qr-paper-warning');
    expect(paper).toHaveTextContent('you said it reaches this server');
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    first.unmount();

    req.fetchAddressStatus.mockResolvedValue(status({
      ...confirmed, records: [{ kind: 'tags-pdf', address: 'http://172.16.0.9:8093', at: Date.now(), competitionId: 'c1' }],
    }));
    await mount({ publicURL: OLD });
    const list = await screen.findByTestId('qr-reprint-list');
    expect(list).toHaveTextContent('you said it reaches this server');
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('folds the paper warning into the reprint list when the computer has not moved and a printout carries another address', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      records: [{ kind: 'tags-pdf', address: OLD, at: Date.now(), competitionId: 'c1' }],
    }));
    const { onEditTournament } = await mount();
    const list = await screen.findByTestId('qr-reprint-list');
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
    expect(list).toHaveTextContent(REPRINT_TITLE);
    expect(list).toHaveTextContent('Tags for Men up to 2D were printed on');
    expect(list).toHaveTextContent(OLD);
    const aside = screen.getByTestId('qr-reprint-paper');
    expect(list).toContainElement(aside);
    expect(aside).toHaveTextContent(`${NEW} ${PAPER_WARNING}`);
    const reprintedBtn = Array.from(list.querySelectorAll('button')).find((b) => b.textContent === REPRINTED_LABEL);
    const editBtn = Array.from(list.querySelectorAll('button')).find((b) => b.textContent === EDIT_DETAILS_LABEL);
    expect(reprintedBtn).toBeTruthy();
    expect(editBtn).toBeTruthy();
    fireEvent.click(editBtn);
    expect(onEditTournament).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();

    await act(async () => { fireEvent.click(tickBox()); });
    expect(screen.getByTestId('qr-reprint-list')).toBeInTheDocument();
    expect(screen.queryByTestId('qr-reprint-paper')).toBeNull();
    expect(Array.from(list.querySelectorAll('button')).find((b) => b.textContent === EDIT_DETAILS_LABEL)).toBeUndefined();
  });

  it('shows the paper warning with an Edit details button for a local Public URL when codes are on, and hides it when unticked', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    const onEditTournament = vi.fn();
    await mount({ publicURL: NEW, onEditTournament });
    const paper = screen.getByTestId('qr-paper-warning');
    expect(paper).toHaveTextContent(`${NEW} ${PAPER_WARNING}`);
    const btn = Array.from(paper.querySelectorAll('button')).find((b) => b.textContent === EDIT_DETAILS_LABEL);
    expect(btn).toBeTruthy();
    fireEvent.click(btn);
    expect(onEditTournament).toHaveBeenCalledTimes(1);

    await act(async () => { fireEvent.click(tickBox()); });
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
  });

  it('shows neither when the status could not be read', async () => {
    req.fetchAddressStatus.mockRejectedValue(new Error('offline'));
    await mount();
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    expect(screen.queryByTestId('qr-reprint-list')).toBeNull();
    // The rows and the group still show the Public URL the page holds.
    expect(row('Tags')).toHaveTextContent(`QR codes open ${NEW}`);
  });

  it('"Test with your phone" brings the group\'s own phone test into view', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: OLD, host: '192.168.1.20', held: false }));
    await mount({ publicURL: OLD });
    const banner = await screen.findByTestId('qr-moved-banner');
    const test = screen.getByTestId('qr-phone-test');
    test.scrollIntoView = vi.fn();
    fireEvent.click(Array.from(banner.querySelectorAll('button')).find((b) => b.textContent === TEST_PHONE_LABEL));
    expect(test.scrollIntoView).toHaveBeenCalled();
    expect(document.activeElement).toBe(test);
    expect(screen.getAllByTestId('qr-phone-test')).toHaveLength(1);
  });

  it('"Test with your phone" with the box unticked shows the test under the banner, never a second dialog', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: OLD, host: '192.168.1.20', held: false }));
    await mount({ publicURL: OLD });
    const banner = await screen.findByTestId('qr-moved-banner');
    await act(async () => { fireEvent.click(tickBox()); });
    expect(screen.queryByTestId('qr-phone-test')).toBeNull();
    await act(async () => {
      fireEvent.click(Array.from(banner.querySelectorAll('button')).find((b) => b.textContent === TEST_PHONE_LABEL));
    });
    const test = screen.getByTestId('qr-phone-test');
    // Under the banner (past its screen-reader announcement region), in its own group.
    expect(test.closest('.qr-group--dialog').parentElement).toBe(banner.parentElement);
    expect(banner.compareDocumentPosition(test) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelectorAll('.modal-backdrop')).toHaveLength(1);
    await waitFor(() => expect(req.makeCheckCode).toHaveBeenCalledWith('pw', OLD));
  });
});

describe('Export PDFs: the Tags and All rows (FR9, FR10)', () => {
  it('name the address on Tags and All only, while the box is ticked', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount();
    expect(row('Tags')).toHaveTextContent(`QR codes open ${NEW}`);
    expect(row('All (everything)')).toHaveTextContent(`QR codes open ${NEW}`);
    for (const label of ['Registration', 'Names to Print', 'Pools & Trees', 'Full bracket']) {
      expect(row(label).querySelector('[data-testid="qr-row-address"]')).toBeNull();
    }
    await act(async () => { fireEvent.click(tickBox()); });
    expect(row('Tags')).toHaveTextContent(ROW_WITHOUT_CODES);
    expect(row('All (everything)')).toHaveTextContent(ROW_WITHOUT_CODES);
    expect(row('Tags')).not.toHaveTextContent('QR codes open');
  });

  it.each([
    ['the Public URL is blank', { publicURL: '' }],
    ['every competition is in setup', { comps: [comp({ status: 'setup' })] }],
    ['no competition numbers its competitors', { comps: [comp({ numberPrefix: '' })] }],
    ['every competition is Swiss', { comps: [comp({ format: 'swiss' })] }],
    ['every competition is a team one (the Tags PDF leaves them out)', { comps: [comp({ kind: 'team', teamSize: 3 })] }],
  ])('say nothing of QR codes when %s', async (_why, opts) => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount(opts);
    expect(screen.queryAllByTestId('qr-row-address')).toHaveLength(0);
  });

  it('name the address when one competition of several carries codes', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount({ comps: [comp({ id: 'c0', status: 'setup' }), comp({ id: 'c2', format: 'swiss' }), comp()] });
    expect(screen.queryAllByTestId('qr-row-address')).toHaveLength(2);
  });
});

describe('Export PDFs: the "QR codes on tags" group (FR9 to FR11, FR14)', () => {
  it('follows the list, ticked by default, with the address line and the phone test', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount();
    const group = screen.getByTestId('qr-tags-group');
    expect(row('Full bracket').compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tickBox().checked).toBe(true);
    expect(group).toHaveTextContent(CODES_ON_LABEL);
    expect(group).toHaveTextContent(`QR codes on these tags open ${NEW}.`);
    expect(screen.getByTestId('qr-phone-test')).toBeTruthy();
    await waitFor(() => expect(req.makeCheckCode).toHaveBeenCalledWith('pw', NEW));
  });

  it('unticked, says the tags print without QR codes', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount();
    await act(async () => { fireEvent.click(tickBox()); });
    const group = screen.getByTestId('qr-tags-group');
    expect(group).toHaveTextContent(TAGS_WITHOUT_CODES);
    expect(screen.queryByTestId('qr-phone-test')).toBeNull();
    expect(screen.queryByTestId('qr-off-reveal-note')).toBeNull();
  });

  it('with a blank Public URL, shows the box unticked and disabled with the hint', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: '', host: '', hostIsIP: false }));
    const { onEditTournament } = await mount({ publicURL: '' });
    expect(tickBox().checked).toBe(false);
    expect(tickBox().disabled).toBe(true);
    const hint = screen.getByTestId('qr-set-url-hint');
    expect(hint).toHaveTextContent(SET_PUBLIC_URL_HINT);
    expect(tickBox()).toHaveAttribute('aria-describedby', hint.id);
    const group = screen.getByTestId('qr-tags-group');
    const btn = Array.from(group.querySelectorAll('button')).find((b) => b.textContent === EDIT_DETAILS_LABEL);
    expect(btn).toBeTruthy();
    fireEvent.click(btn);
    expect(onEditTournament).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['every competition is in setup', { comps: [comp({ status: 'setup' })] }],
    ['every competition is Swiss', { comps: [comp({ format: 'swiss' })] }],
    ['every competition is a team one', { comps: [comp({ kind: 'team', teamSize: 3 })] }],
  ])('does not show when %s', async (_why, opts) => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount(opts);
    expect(screen.queryByTestId('qr-tags-group')).toBeNull();
  });

  it('adds the after-rows modifier class so only one divider shows below the list', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount();
    expect(screen.getByTestId('qr-tags-group')).toHaveClass('qr-group', 'qr-group--after-rows');
  });
});

describe('Export PDFs: qr=off (FR10)', () => {
  it('is not sent while the box is ticked', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount();
    await download('Tags');
    expect(exportPDFs).toHaveBeenCalledWith('tags', 'pw');
    await download('All (everything)');
    expect(exportPDFs).toHaveBeenLastCalledWith('all', 'pw');
  });

  it('is sent with Tags and All once the box is unticked, and with no other download', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount();
    await act(async () => { fireEvent.click(tickBox()); });
    await download('Tags');
    expect(exportPDFs).toHaveBeenLastCalledWith('tags', 'pw', 'off');
    await download('All (everything)');
    expect(exportPDFs).toHaveBeenLastCalledWith('all', 'pw', 'off');
    await download('Names to Print');
    expect(exportPDFs).toHaveBeenLastCalledWith('names', 'pw');
  });

  it('is not sent with a blank Public URL', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: '', host: '', hostIsIP: false }));
    await mount({ publicURL: '' });
    await download('Tags');
    expect(exportPDFs).toHaveBeenLastCalledWith('tags', 'pw');
  });

  it('a Tags download reads the address status again (the printout was recorded)', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount();
    const before = req.fetchAddressStatus.mock.calls.length;
    await download('Tags');
    await waitFor(() => expect(req.fetchAddressStatus.mock.calls.length).toBe(before + 1));
    await download('Registration');
    await act(async () => {});
    expect(req.fetchAddressStatus.mock.calls.length).toBe(before + 1);
  });
});

describe('Export PDFs: the Reveal link note (FR11)', () => {
  it('names the one competition hidden by a link per person once the box is unticked', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount({ comps: [comp({ publicNames: 'person' }), comp({ id: 'c2', name: 'Women', publicNames: 'competition' })] });
    expect(screen.queryByTestId('qr-off-reveal-note')).toBeNull();
    await act(async () => { fireEvent.click(tickBox()); });
    expect(screen.getByTestId('qr-off-reveal-note').textContent).toBe(
      'Men up to 2D hides names with a link per person. Its tags carry that link only with QR codes printed, '
      + 'so those competitors get their link from the Reveal link button on the Participants tab.',
    );
  });

  it('names every qualifying competition, joined with "and", and says "hide"', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount({
      comps: [
        comp({ publicNames: 'person' }),
        comp({ id: 'c2', name: 'Women', publicNames: 'person' }),
        comp({ id: 'c3', name: 'Juniors', publicNames: 'person' }),
        // Left out: a team competition, a Swiss one, one not drawn.
        comp({ id: 'c4', name: 'Teams', publicNames: 'person', kind: 'team', teamSize: 3 }),
        comp({ id: 'c5', name: 'Swiss', publicNames: 'person', format: 'swiss' }),
        comp({ id: 'c6', name: 'Setup', publicNames: 'person', status: 'setup' }),
      ],
    });
    await act(async () => { fireEvent.click(tickBox()); });
    const note = screen.getByTestId('qr-off-reveal-note').textContent;
    expect(note.startsWith('Men up to 2D, Women and Juniors hide names with a link per person. Their tags')).toBe(true);
    for (const left of ['Teams', 'Swiss', 'Setup']) expect(note).not.toContain(left);
  });

  it('is not shown in a self-run tournament, where names always show', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    await mount({ mode: 'self-run', comps: [comp({ publicNames: 'person' })] });
    await act(async () => { fireEvent.click(tickBox()); });
    expect(screen.queryByTestId('qr-off-reveal-note')).toBeNull();
  });
});

describe('Export PDFs: a host that passes no address status', () => {
  it('shows no banner, no reprint list, and the downloads work as before', async () => {
    const tournament = { name: 'Kanto Open', publicURL: NEW, courts: ['A'], competitions: [] };
    await act(async () => {
      render(<ExportPdfModal tournament={tournament} password="pw" comps={[]} onClose={() => {}} showToast={vi.fn()} />);
    });
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    expect(screen.queryByTestId('qr-reprint-list')).toBeNull();
    expect(req.fetchAddressStatus).not.toHaveBeenCalled();
    await download('Tags');
    expect(exportPDFs).toHaveBeenCalledWith('tags', 'pw');
  });
});
