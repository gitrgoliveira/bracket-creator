// bc-sord: every start the court console makes follows this tab's newest
// queued write that moves a match of the court along. A plain Start match
// after a plain Finish (the knockout's next match, whose sides the finish
// resolves, is never offered Finish + Start Next) was its own outbox base, so
// on a slow link it reached the server before the finish and was refused
// court_busy, and that match's own finish was dropped with it.
//
// m1 is finished on Shiaijo A; the Up next card holds m2 and nothing runs.

import React from 'react';
import { render, act, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { pointerTap } from '../helpers/tap_events.js';

const STUBBED_GLOBALS = {
  AdminTopbar: ({ children }) => <div data-testid="topbar">{children}</div>,
  Breadcrumbs: () => null,
  ScoreEditorModal: (props) => <div data-testid="score-editor" data-match={props.match ? props.match.id : ''} />,
  CourtPicker: () => null,
  BracketTree: () => null,
  Icon: ({ name }) => <span>{name}</span>,
  filterMatchesByCourt: (matches) => matches,
  tournamentMatches: () => [],
  API: {
    fetchCompetitionDetails: vi.fn().mockResolvedValue(null),
    sendAnnouncement: vi.fn(),
    deleteAnnouncement: vi.fn(),
    updateMatchTime: vi.fn(),
    revertMatchToQueue: vi.fn(),
    checkStart: vi.fn(),
    startCheckUntrusted: vi.fn(),
    recordDecision: vi.fn().mockResolvedValue({ applied: true }),
    lastCourtStatusMoveKey: vi.fn(),
  },
  confirmDialog: vi.fn().mockResolvedValue(true),
  PoolsViewer: () => null,
  compMatches: () => [],
};

let restoreGlobals;
let AdminShiaijoPage;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_shiaijo.jsx');
  AdminShiaijoPage = window.AdminShiaijoPage;
});

afterAll(() => restoreGlobals());

const FINISH_KEY = 'c1:m1\u001ffinish';

beforeEach(() => {
  window.API.lastCourtStatusMoveKey = vi.fn(() => FINISH_KEY);
});

afterEach(() => {
  cleanup();
  window.tournamentMatches = STUBBED_GLOBALS.tournamentMatches;
  window.filterMatchesByCourt = STUBBED_GLOBALS.filterMatchesByCourt;
});

const base = { compId: 'c1', court: 'A', status: 'scheduled', phase: 'pool', poolName: 'Pool 1' };
const matches = () => [
  { ...base, id: 'm1', status: 'completed', winner: 'Yamada', ipponsA: ['M', 'M'], sideA: { id: 'p1', name: 'Yamada' }, sideB: { id: 'p2', name: 'Tanaka' } },
  { ...base, id: 'm2', sideA: { id: 'p3', name: 'Suzuki' }, sideB: { id: 'p4', name: 'Sato' } },
  { ...base, id: 'm3', sideA: { id: 'p5', name: 'Ito' }, sideB: { id: 'p6', name: 'Kato' } },
];

function renderConsole(list = matches()) {
  window.tournamentMatches = () => list;
  window.filterMatchesByCourt = (ms) => ms;
  const onEditScore = vi.fn().mockResolvedValue({ applied: true, status: 'running' });
  render(
    <AdminShiaijoPage
      tournament={{ name: 'Test Tournament', courts: ['A', 'B'], competitions: [] }}
      court="A"
      onEditScore={onEditScore}
      password="pw"
      showToast={vi.fn()}
      tweaks={{}}
      onBack={vi.fn()} onMoveCourt={vi.fn()} onLogout={vi.fn()} onViewerMode={vi.fn()} onSwitchCourt={vi.fn()}
    />,
  );
  return { onEditScore };
}

const starts = (onEditScore) => onEditScore.mock.calls.filter((c) => c[2] && c[2].status === 'running').map((c) => [c[1], c[2]]);
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('a plain Start match follows the court\'s queued writes (bc-sord)', () => {
  it('is queued after the court\'s newest queued status move, asked of the outbox over the court\'s matches', async () => {
    const { onEditScore } = renderConsole();
    await pointerTap(screen.getAllByRole('button', { name: 'Start match' })[0]);
    await settle();

    const started = starts(onEditScore);
    expect(started.map(([id]) => id)).toEqual(['m2']);
    expect(started[0][1].after).toBe(FINISH_KEY);
    const [asked, court] = window.API.lastCourtStatusMoveKey.mock.calls.at(-1);
    expect(court).toBe('A');
    expect(asked.map((m) => m.id)).toEqual(expect.arrayContaining(['m1', 'm2', 'm3']));
  });

  it('carries no `after` when nothing of the court is queued', async () => {
    window.API.lastCourtStatusMoveKey = vi.fn(() => '');
    const { onEditScore } = renderConsole();
    await pointerTap(screen.getAllByRole('button', { name: 'Start match' })[0]);
    await settle();

    const started = starts(onEditScore);
    expect(started.map(([id]) => id)).toEqual(['m2']);
    expect(started[0][1].after).toBeUndefined();
  });
});
