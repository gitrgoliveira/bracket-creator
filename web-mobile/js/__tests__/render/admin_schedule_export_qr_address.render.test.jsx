// The Export & print page's part of the printed QR address safety: the moved
// banner or the reprint list above the cards, the "QR codes on tags" group in
// the Export card only where the tags can carry codes, `qr=off` on the template
// download only when the box is unticked, and the Reveal link note.
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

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
vi.mock('../../blob_download.jsx', () => ({ downloadBlob: vi.fn() }));

const { AdminExport } = await import('../../admin_schedule_export.jsx');
const { REVEAL_LINK_NOTE_HERE, TAGS_WITHOUT_CODES, MOVED_TITLE, PAPER_WARNING, REPRINT_TITLE, TEST_PHONE_LABEL, EDIT_DETAILS_LABEL, PHONE_TEST_DIALOG_MOVED_NOTE } =
  await import('../../qr_address.jsx');

const OLD = 'http://192.168.1.20:8093';
const NEW = 'http://10.0.4.37:8093';

const comp = (over = {}) => ({
  id: 'c1',
  name: 'Open Men',
  status: 'pools',
  config: {
    format: 'pools',
    numberPrefix: 'A',
    players: [{ name: 'Alice', dojo: 'DA' }],
    ...over.config,
  },
  ...over.top,
});

function status(over = {}) {
  return {
    publicURL: NEW, host: '10.0.4.37', hostIsIP: true, held: true,
    addresses: ['10.0.4.37'], records: [], pass: null, confirmation: null,
    ...over,
  };
}

let exportDrawTemplate;
beforeEach(() => {
  for (const fn of Object.values(req)) fn.mockReset();
  req.fetchAddressStatus.mockResolvedValue(status());
  // The phone test's code stays pending: this page's tests do not judge it.
  req.makeCheckCode.mockReturnValue(new Promise(() => {}));
  exportDrawTemplate = vi.fn().mockResolvedValue(new Blob(['x']));
  window.API = { subscribeToEvents: vi.fn(() => () => {}), exportDrawTemplate };
});
afterEach(() => { delete window.API; });

async function mount(c, t, props = {}) {
  let r;
  await act(async () => {
    r = render(<AdminExport c={c} t={t} password="pw" {...props} />);
  });
  return r;
}

const templateButton = (container) => Array.from(container.querySelectorAll('button.btn--full')).at(-1);

describe('AdminExport QR address safety', () => {
  it('shows the group in the Export card for a drawn, numbered competition with a Public URL', async () => {
    const { container } = await mount(comp(), { id: 't1', publicURL: NEW });
    expect(screen.getByTestId('qr-tags-group')).toBeTruthy();
    expect(container.querySelector('.export-qr [data-testid="qr-tags-group"]')).toBeTruthy();
    expect(screen.getByTestId('qr-on-switch').checked).toBe(true);
  });

  it('lets the Export and Public viewer link cards keep their own height', async () => {
    const { container } = await mount(comp(), { id: 't1', publicURL: NEW });
    const row = container.querySelector('.export-qr').closest('.row');
    expect(row.classList.contains('row--start')).toBe(true);
    expect(row.querySelectorAll(':scope > .card').length).toBe(2);
  });

  it.each([
    ['before the draw', comp({ top: { status: 'setup' } }), { publicURL: NEW }],
    ['for Swiss', comp({ config: { format: 'swiss' } }), { publicURL: NEW }],
    ['without a number prefix', comp({ config: { numberPrefix: '' } }), { publicURL: NEW }],
    ['without a Public URL', comp(), { publicURL: '' }],
  ])('has no group %s', async (_n, c, t) => {
    await mount(c, { id: 't1', ...t });
    expect(screen.queryByTestId('qr-tags-group')).toBeNull();
  });

  it('sends no qr option while the box is ticked', async () => {
    const { container } = await mount(comp(), { id: 't1', publicURL: NEW });
    await act(async () => { fireEvent.click(templateButton(container)); });
    expect(exportDrawTemplate).toHaveBeenCalledWith('c1', 'pw', null);
  });

  it('sends qr=off once the box is unticked, and says the tags print without codes', async () => {
    const { container } = await mount(comp(), { id: 't1', publicURL: NEW });
    fireEvent.click(screen.getByTestId('qr-on-switch'));
    expect(screen.getByText(TAGS_WITHOUT_CODES, { selector: 'p.qr-address' })).toBeTruthy();
    await act(async () => { fireEvent.click(templateButton(container)); });
    expect(exportDrawTemplate).toHaveBeenCalledWith('c1', 'pw', 'off');
  });

  it('sends no qr option where the group is not shown', async () => {
    const { container } = await mount(comp({ top: { status: 'draw-ready' } }), { id: 't1', publicURL: '' });
    await act(async () => { fireEvent.click(templateButton(container)); });
    expect(exportDrawTemplate).toHaveBeenCalledWith('c1', 'pw', null);
  });

  it('shows the Reveal link note only when unticked, for a competition hidden by a link per person', async () => {
    await mount(comp({ top: { publicNames: 'person' } }), { id: 't1', publicURL: NEW });
    expect(screen.queryByText(REVEAL_LINK_NOTE_HERE)).toBeNull();
    fireEvent.click(screen.getByTestId('qr-on-switch'));
    expect(screen.getByText(REVEAL_LINK_NOTE_HERE)).toBeTruthy();
  });

  it('shows no Reveal link note when names are not hidden by a link per person', async () => {
    await mount(comp({ top: { publicNames: 'hidden' } }), { id: 't1', publicURL: NEW });
    fireEvent.click(screen.getByTestId('qr-on-switch'));
    expect(screen.queryByText(REVEAL_LINK_NOTE_HERE)).toBeNull();
  });

  it('says a confirmed address was confirmed in the paper warning, with no banner and no Undo', async () => {
    const confirmation = { publicURL: OLD, addresses: ['10.0.4.37'], at: 5 };
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: OLD, held: false, confirmation }));
    await mount(comp(), { id: 't1', publicURL: OLD }, { onEditTournament: vi.fn() });
    const paper = await screen.findByTestId('qr-paper-warning');
    expect(paper).toHaveTextContent('you said it reaches this server');
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('shows the moved banner above the cards, its Edit details going to the tournament details', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: OLD, held: false }));
    const onEdit = vi.fn();
    const { container } = await mount(comp(), { id: 't1', publicURL: OLD }, { onEditTournament: onEdit });
    expect(screen.getByText(MOVED_TITLE)).toBeTruthy();
    const banner = screen.getByTestId('qr-moved-banner');
    expect(banner.compareDocumentPosition(container.querySelector('.row')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByText('Edit details'));
    expect(onEdit).toHaveBeenCalled();
    expect(screen.queryByTestId('qr-reprint-list')).toBeNull();
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
  });

  it('scrolls to the group\'s own phone test from the moved banner, with no dialog', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: OLD, held: false }));
    const scroll = vi.fn();
    window.HTMLElement.prototype.scrollIntoView = scroll;
    await mount(comp(), { id: 't1', publicURL: OLD });
    fireEvent.click(screen.getByRole('button', { name: TEST_PHONE_LABEL }));
    expect(scroll).toHaveBeenCalled();
    expect(screen.queryByTestId('qr-phone-test-dialog')).toBeNull();
  });

  it('opens the phone test in a dialog from the moved banner when the screen draws none', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({ publicURL: OLD, held: false }));
    await mount(comp({ top: { status: 'setup' } }), { id: 't1', publicURL: OLD });
    expect(screen.queryByTestId('qr-phone-test')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: TEST_PHONE_LABEL }));
    const dialog = await screen.findByTestId('qr-phone-test-dialog');
    expect(dialog.querySelector('[data-testid="qr-phone-test"]')).toBeTruthy();
    expect(screen.getByTestId('qr-phone-test-address')).toHaveTextContent(`This code opens ${OLD}. ${PHONE_TEST_DIALOG_MOVED_NOTE}`);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1));
    expect(screen.queryByTestId('qr-phone-test-dialog')).toBeNull();
  });

  it('shows the reprint list when printouts carry another address, and no banner', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      records: [{ kind: 'tags-workbook', competitionId: 'c1', address: OLD, at: Date.now() }],
    }));
    await mount(comp(), { id: 't1', publicURL: NEW });
    expect(screen.getByText(REPRINT_TITLE)).toBeTruthy();
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
  });

  it('shows the paper warning with an Edit details button for a local Public URL when codes are on, and hides it when unticked', async () => {
    req.fetchAddressStatus.mockResolvedValue(status());
    const onEdit = vi.fn();
    await mount(comp(), { id: 't1', publicURL: NEW }, { onEditTournament: onEdit });
    const paper = screen.getByTestId('qr-paper-warning');
    expect(paper).toHaveClass('qr-page-banner');
    expect(paper).toHaveTextContent(PAPER_WARNING);
    const btn = Array.from(paper.querySelectorAll('button')).find((b) => b.textContent === EDIT_DETAILS_LABEL);
    expect(btn).toBeTruthy();
    fireEvent.click(btn);
    expect(onEdit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('qr-on-switch'));
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
  });

  it('holds the paper warning until the first read lands, so the moved banner never replaces it', async () => {
    let land;
    req.fetchAddressStatus.mockReturnValue(new Promise((resolve) => { land = resolve; }));
    await mount(comp(), { id: 't1', publicURL: OLD });
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    await act(async () => { land(status({ publicURL: OLD, host: '192.168.1.20', held: false })); });
    expect(await screen.findByTestId('qr-moved-banner')).toBeTruthy();
    expect(screen.queryByTestId('qr-paper-warning')).toBeNull();
  });

  it('names another competition in the reprint list rather than its id', async () => {
    req.fetchAddressStatus.mockResolvedValue(status({
      records: [{ kind: 'tags-pdf', competitionId: 'women-open', address: OLD, at: Date.now() }],
    }));
    const t = {
      id: 't1',
      publicURL: NEW,
      competitions: [
        { id: 'c1', name: 'Open Men' },
        { id: 'women-open', name: 'Women Open' },
      ],
    };
    await mount(comp(), t);
    const list = screen.getByTestId('qr-reprint-list');
    expect(list).toHaveTextContent('Tags for Women Open');
    expect(list).not.toHaveTextContent('women-open');
  });

  it('shows neither when the status read fails', async () => {
    req.fetchAddressStatus.mockRejectedValue(new Error('down'));
    await mount(comp(), { id: 't1', publicURL: NEW });
    expect(screen.queryByTestId('qr-moved-banner')).toBeNull();
    expect(screen.queryByTestId('qr-reprint-list')).toBeNull();
  });

  it('reads the status again after a template download that drew codes', async () => {
    const { container } = await mount(comp(), { id: 't1', publicURL: NEW });
    const before = req.fetchAddressStatus.mock.calls.length;
    await act(async () => { fireEvent.click(templateButton(container)); });
    await waitFor(() => expect(req.fetchAddressStatus.mock.calls.length).toBeGreaterThan(before));
  });
});
