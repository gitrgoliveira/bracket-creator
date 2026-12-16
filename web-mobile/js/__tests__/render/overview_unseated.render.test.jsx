// The Overview's notice for a saved knockout that leaves people out: who is
// missing, and the one button that lays the knockout out again.
import React from 'react';
import { render, act, screen, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

const winners = (names = {}) => [...'HIJ'].map((l) => ({ pool: `Pool ${l}`, rank: 1, place: '1st', ...names[l] }));
const nobody = { missing: [], canRebuild: false };
const api = {
  fetchUnseated: vi.fn(),
  rebuildKnockout: vi.fn(),
  estimateCompetitionSchedule: vi.fn(() => new Promise(() => {})),
  subscribeToEvents: vi.fn(() => () => {}),
};
const confirmDialog = vi.fn();

let restore;
let AdminCompOverview;
beforeAll(async () => {
  restore = installWindowStubs({ API: api, confirmDialog });
  await import('../../admin_competition_overview.jsx');
  AdminCompOverview = window.AdminCompOverview;
});
afterAll(() => restore());
beforeEach(() => {
  vi.clearAllMocks();
  confirmDialog.mockResolvedValue(true);
});
afterEach(() => cleanup());

const pools = [...'ABCDEFGHIJ'].map((l) => ({ poolName: `Pool ${l}`, players: [] }));
const showToast = vi.fn();
const onRefreshCompetition = vi.fn();
const page = (c, bracket = null) => (
  <AdminCompOverview c={{ id: 'c1', name: 'Open', format: 'mixed', status: 'pools', players: [], ...c }} tournament={{ courts: ['A'] }}
    pools={pools} poolMatches={[]} bracket={bracket} onSection={() => {}} password="pw" showToast={showToast} onRefreshCompetition={onRefreshCompetition} />
);
async function mount(c) {
  let view;
  await act(async () => { view = render(page(c)); });
  return view;
}
const notice = () => screen.queryByTestId('knockout-unseated');
const button = () => screen.queryByRole('button', { name: /Rebuild the knockout|Rebuilding/ });

describe('the Overview of a competition whose knockout leaves people out', () => {
  it('says who, and rebuilds after the confirm', async () => {
    api.fetchUnseated.mockResolvedValue({ missing: winners(), canRebuild: true });
    let finish;
    api.rebuildKnockout.mockReturnValue(new Promise((r) => { finish = r; }));
    await mount();
    expect(api.fetchUnseated).toHaveBeenCalledWith('c1', 'pw');
    expect(notice()).toHaveTextContent('3 pool winners have no place in this knockout');
    expect(notice()).toHaveTextContent('An older version of the app left out the winners of pools H to J.');
    expect(notice()).toHaveTextContent('Every pool and every pool result stays as it is.');

    await act(async () => { fireEvent.click(button()); });
    expect(confirmDialog.mock.calls[0][0].message).toMatch(/look different from one you have already printed or posted/);
    expect(api.rebuildKnockout).toHaveBeenCalledWith('c1', 'pw');
    expect(button()).toBeDisabled();
    await act(async () => { finish({ keptAs: 'bracket.json.replaced-1' }); });
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('bracket.json.replaced-1'));
    expect(onRefreshCompetition).toHaveBeenCalled();
    expect(button()).toBeEnabled();
  });

  it('writes nothing when the confirm is refused', async () => {
    api.fetchUnseated.mockResolvedValue({ missing: winners(), canRebuild: true });
    confirmDialog.mockResolvedValue(false);
    await mount();
    await act(async () => { fireEvent.click(button()); });
    expect(api.rebuildKnockout).not.toHaveBeenCalled();
  });

  it('shows why a rebuild was refused, and reads the competition again', async () => {
    api.fetchUnseated.mockResolvedValue({ missing: winners(), canRebuild: true });
    api.rebuildKnockout.mockRejectedValue(new Error('A knockout match has already started.'));
    await mount();
    await act(async () => { fireEvent.click(button()); });
    expect(showToast).toHaveBeenCalledWith('A knockout match has already started.', 'error');
    expect(onRefreshCompetition).toHaveBeenCalled();
  });

  it('names them and offers no button once a knockout match has been fought', async () => {
    api.fetchUnseated.mockResolvedValue({ missing: winners({ H: { name: 'Aiko Mori', dojo: 'Mumeishi' } }), canRebuild: false });
    await mount({ status: 'knockout' });
    expect(notice()).toHaveTextContent('Aiko Mori (Mumeishi), winner of Pool H');
    expect(notice()).toHaveTextContent('Winner of Pool J');
    expect(notice()).toHaveTextContent('one of its matches has already started');
    expect(button()).toBeNull();
  });

  it('follows the knockout while someone is missing, and asks once when nobody is', async () => {
    api.fetchUnseated.mockResolvedValue({ missing: winners(), canRebuild: true });
    const view = await mount();
    api.fetchUnseated.mockResolvedValue(nobody);
    await act(async () => { view.rerender(page({}, { rounds: [] })); });
    expect(notice()).toBeNull();

    api.fetchUnseated.mockClear();
    await act(async () => { view.rerender(page({}, { rounds: [[]] })); });
    expect(api.fetchUnseated).not.toHaveBeenCalled();
  });

  it('asks nothing for a competition with no pool-fed knockout drawn', async () => {
    await mount({ status: 'setup' });
    await mount({ format: 'league' });
    expect(api.fetchUnseated).not.toHaveBeenCalled();
    expect(notice()).toBeNull();
  });
});
