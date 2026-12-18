// The court console asks before the first knockout match of a competition whose
// saved knockout leaves pool winners out: on its Start, before anything is sent
// back or checked, and on the start that follows a Finish by itself.
import React from 'react';
import { render, act, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { createOwnStatusMoves } from '../helpers/own_status_moves.js';
import { pointerTap } from '../helpers/tap_events.js';
import { resetFirstResultConfirm } from '../../first_result_confirm.jsx';
import { attemptScoreWrite } from '../../write_result.jsx';

const captured = { props: null };
const outbox = createOwnStatusMoves();
let restore;
let AdminShiaijoPage;
beforeAll(async () => {
  restore = installWindowStubs({
    AdminTopbar: ({ children }) => <div>{children}</div>,
    Breadcrumbs: () => null,
    ScoreEditorModal: (props) => { captured.props = props; return <div data-testid="score-editor" />; },
    CourtPicker: () => null,
    BracketTree: () => null,
    Icon: () => null,
    filterMatchesByCourt: (ms) => ms,
    tournamentMatches: () => [],
    API: {
      fetchCompetitionDetails: vi.fn().mockResolvedValue(null),
      revertMatchToQueue: vi.fn(), checkStart: vi.fn(), startCheckUntrusted: vi.fn(() => false),
      ...outbox.api,
    },
    confirmDialog: vi.fn(),
    PoolsViewer: () => null,
    compMatches: () => [],
  });
  await import('../../admin_shiaijo.jsx');
  AdminShiaijoPage = window.AdminShiaijoPage;
});
afterAll(() => restore());
beforeEach(() => {
  captured.props = null;
  outbox.clear();
  resetFirstResultConfirm();
  window.API.checkStart.mockClear();
  window.API.revertMatchToQueue.mockClear();
});
afterEach(() => cleanup());

const side = (id, name) => ({ id, name });
const poolBout = (status) => ({
  id: 'Pool A-0', compId: 'c1', compName: 'Open', court: 'A', status, phase: 'pool', poolName: 'Pool A', scoreVersion: 2,
  sideA: side('p1', 'Yamada'), sideB: side('p2', 'Tanaka'),
});
const knockout = (id) => ({
  id, compId: 'c1', compName: 'Open', court: 'A', status: 'scheduled', phase: 'bracket', scoreVersion: 0,
  sideA: side(`${id}-a`, 'Suzuki'), sideB: side(`${id}-b`, 'Sato'),
});
const KEPT = 'Not started: 9 pool winners have no place in the knockout. Ask the organiser to rebuild it first.';
const unseated = { count: 9, winners: true, canRebuild: true };

// onEditScore is the real door every host has: attemptScoreWrite.
function mount(list, over = { unseated }) {
  window.tournamentMatches = () => list;
  const recordScore = vi.fn(async (_c, mid) => ({ applied: true, pending: true, key: `K:${mid}`, settled: new Promise(() => {}) }));
  const onEditScore = (compId, matchId, result, match) => attemptScoreWrite({
    recordScore, confirmDialog: window.confirmDialog, compId, matchId, result, password: 'pw', match,
  });
  const comp = {
    id: 'c1', name: 'Open', status: 'pools', format: 'mixed',
    poolMatches: list.filter((m) => m.phase === 'pool'), bracket: { rounds: [list.filter((m) => m.phase === 'bracket')] }, ...over,
  };
  render(
    <AdminShiaijoPage tournament={{ name: 'Cup', courts: ['A'], competitions: [comp] }} court="A" onEditScore={outbox.scoreDoor(onEditScore)}
      password="pw" showToast={vi.fn()} tweaks={{}} onBack={vi.fn()} onMoveCourt={vi.fn()} onLogout={vi.fn()} onViewerMode={vi.fn()} onSwitchCourt={vi.fn()} />,
  );
  return { sent: () => recordScore.mock.calls.map(([, mid, r]) => `${mid} ${r.status}`) };
}
const start = () => screen.getAllByRole('button', { name: 'Start match' })[0];
const settle = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });

describe('the first knockout match on the court console', () => {
  it('asks on Start, before the running bout is sent back; Don\'t start leaves the court as it was', async () => {
    window.confirmDialog = vi.fn().mockResolvedValue(false);
    const { sent } = mount([poolBout('completed'), knockout('m-r1-0'), knockout('m-r1-1')]);
    await pointerTap(start());
    await settle();
    expect(window.confirmDialog.mock.calls.map(([q]) => q.title)).toEqual(['9 pool winners have no place']);
    expect(window.API.checkStart).not.toHaveBeenCalled();
    expect(window.API.revertMatchToQueue).not.toHaveBeenCalled();
    expect(sent()).toEqual([]);
  });

  it('Start anyway starts it, asked once', async () => {
    window.confirmDialog = vi.fn().mockResolvedValue(true);
    const { sent } = mount([poolBout('completed'), knockout('m-r1-0'), knockout('m-r1-1')]);
    await pointerTap(start());
    await settle();
    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(['m-r1-0 running']);
  });

  it('Finish + Start Next asks too: the finish stands, and the next match says why it was not started', async () => {
    window.confirmDialog = vi.fn().mockResolvedValue(false);
    const { sent } = mount([poolBout('running'), knockout('m-r1-0')]);
    await act(async () => { await captured.props.onSubmitAndNext({ status: 'completed', winner: side('p1', 'Yamada') }); });
    await settle();
    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual(['Pool A-0 completed']);
    expect(document.body.textContent).toContain(KEPT);
  });

  it('a knockout that holds everyone asks nothing', async () => {
    window.confirmDialog = vi.fn().mockResolvedValue(false);
    const { sent } = mount([poolBout('completed'), knockout('m-r1-0')], {});
    await pointerTap(start());
    await settle();
    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(sent()).toEqual(['m-r1-0 running']);
  });
});
