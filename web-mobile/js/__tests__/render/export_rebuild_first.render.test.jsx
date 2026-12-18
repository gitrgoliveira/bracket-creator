// The server refuses to print a knockout that leaves people out while it can
// still be rebuilt (409 knockout_leaves_out). Both export pages turn that into
// the question, rebuild it on a yes, and download nothing by themselves.
import React from 'react';
import { render, act, fireEvent, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { API } from '../../api_client.jsx';
import { AdminExport } from '../../admin_schedule_export.jsx';
import { installWindowStubs } from '../helpers/stub_globals.js';

vi.mock('../../qr_address.jsx', async (importOriginal) => ({
  ...(await importOriginal()),
  useAddressStatus: ({ password }) => ({ status: null, refresh: () => Promise.resolve(null), apply: () => {}, password }),
}));

const competition = {
  id: 'open', name: 'Open', status: 'draw-ready',
  config: { format: 'mixed', poolSize: 3, poolWinners: 1, courts: ['A'], players: [{ name: 'Alice', dojo: 'DA' }] },
};
// A pool result is in, so the results workbook is offered too.
const poolMatches = [{ id: 'Pool A-0', status: 'completed' }];
const open = { id: 'open', name: 'Open', count: 9, winners: true, isTeam: false };
const teams = { id: 'teams', name: 'Teams', count: 1, winners: false, isTeam: true };

const answer = (status, body) => Promise.resolve({ ok: status < 400, status, headers: new Headers(), json: () => Promise.resolve(body) });
const rebuilds = () => global.fetch.mock.calls.filter(([, o]) => o.method === 'POST').map(([url]) => url).filter((u) => u.endsWith('/knockout/rebuild'));

let restore;
let confirmDialog;
let showToast;
let refused;
beforeEach(() => {
  confirmDialog = vi.fn().mockResolvedValue(true);
  showToast = vi.fn();
  restore = installWindowStubs({ API, confirmDialog, useEscapeToClose: () => {} });
  refused = [open];
  vi.stubGlobal('fetch', vi.fn((url) => (url.endsWith('/knockout/rebuild')
    ? answer(200, { keptAs: 'bracket.json.replaced-1' })
    : answer(409, { code: 'knockout_leaves_out', error: 'the sentence', competitions: refused }))));
});
afterEach(() => { vi.unstubAllGlobals(); restore(); });

describe('Export & print', () => {
  const mount = () => {
    const onRefreshCompetition = vi.fn();
    render(<AdminExport c={competition} t={{ id: 't1' }} password="pw" showToast={showToast} poolMatches={poolMatches} onRefreshCompetition={onRefreshCompetition} />);
    return onRefreshCompetition;
  };

  it.each(['Download results (.xlsx)', 'Download blank template (.xlsx)'])('%s asks, and rebuilds on a yes', async (button) => {
    const refresh = mount();
    await act(async () => { fireEvent.click(screen.getByText(button)); });

    expect(confirmDialog.mock.calls).toEqual([[{
      title: '9 pool winners have no place in this knockout',
      message: 'Rebuild the knockout before you print it. It will look different from one you have already printed or posted. Every pool and every pool result stays as it is.',
      confirmLabel: 'Rebuild the knockout',
      cancelLabel: 'Cancel',
    }]]);
    expect(rebuilds()).toEqual(['/api/competitions/open/knockout/rebuild']);
    expect(showToast.mock.calls.map(([said]) => said)).toEqual([
      'Knockout rebuilt. Everyone who qualified has a place. The old one is kept as bracket.json.replaced-1',
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('export-template-error')).toBeNull();
    expect(screen.getByText(button).disabled).toBe(false);
  });

  it('rebuilds nothing on Cancel', async () => {
    confirmDialog.mockResolvedValue(false);
    mount();
    await act(async () => { fireEvent.click(screen.getByText('Download blank template (.xlsx)')); });
    expect(confirmDialog).toHaveBeenCalledTimes(1);
    expect(rebuilds()).toEqual([]);
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe('Export PDFs', () => {
  it('asks about each competition by name, and stops at the first Cancel', async () => {
    await import('../../admin_shell.jsx');
    refused = [open, teams];
    confirmDialog.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const Dialog = window.ExportPdfModal;
    render(<Dialog tournament={{ name: 'T' }} password="pw" comps={[competition]} showToast={showToast} onClose={() => {}} />);
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: /download/i })[0]); });

    expect(confirmDialog.mock.calls.map(([q]) => q.title)).toEqual([
      '9 pool winners have no place in the knockout of "Open"',
      '1 team that qualified has no place in the knockout of "Teams"',
    ]);
    expect(rebuilds()).toEqual(['/api/competitions/open/knockout/rebuild']);
    expect(showToast).toHaveBeenCalledTimes(1);
  });
});
