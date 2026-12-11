import React from 'react';
import { render, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { createOwnStatusMoves } from '../helpers/own_status_moves.js';

// The outbox's status moves (M4): the stubbed score door holds the finish.
const outbox = createOwnStatusMoves();

// The court console reads a decision it recorded as finished at once, from
// the decision the outbox holds (withOwnStatusMove). The row showed the
// winner's tick but no decision marks (Shiro '–', Aka '–', no Kiken) until the
// next feed read brought the server's copy: the move carried the winner but
// not the decision itself. The answer's fields ride on the move, so the row
// reads as the server's copy will from the first render after the answer.

const captured = { props: null };

const STUBBED_GLOBALS = {
  AdminTopbar: ({ children }) => <div data-testid="topbar">{children}</div>,
  Breadcrumbs: () => null,
  ScoreEditorModal: (props) => {
    captured.props = props;
    return <div data-testid="score-editor" data-match={props.match && props.match.id} />;
  },
  CourtPicker: () => null,
  BracketTree: () => null,
  Icon: ({ name }) => <span>{name}</span>,
  filterMatchesByCourt: (matches) => matches,
  API: {
    fetchCompetitionDetails: vi.fn().mockResolvedValue(null),
    sendAnnouncement: vi.fn(),
    updateMatchTime: vi.fn(),
    startMatch: vi.fn(),
    ...outbox.api,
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

// sideA (Yamada) is Aka, the right-hand side; sideB (Tanaka) is Shiro.
const running = {
  id: 'Pool A-1', compId: 'c1', compName: 'Kumite', status: 'running', phase: 'pool',
  court: 'A', scheduledAt: '10:00', modifiedAt: 100, scoreVersion: 3,
  ipponsA: [], ipponsB: ['M'],
  sideA: { id: 'p1', name: 'Yamada' }, sideB: { id: 'p2', name: 'Tanaka' },
};
const tournament = { name: 'T', courts: ['A'], competitions: [{ id: 'c1', name: 'Kumite' }] };

const page = () => (
  <AdminShiaijoPage
    tournament={tournament} court="A" onBack={vi.fn()} onEditScore={outbox.scoreDoor(vi.fn())} onMoveCourt={vi.fn()}
    onLogout={vi.fn()} onViewerMode={vi.fn()} password="" showToast={vi.fn()} tweaks={{}} onSwitchCourt={vi.fn()}
  />
);
const completedRow = () => document.querySelector('.shiaijo-qrow--complete');
const cellText = (row, side) => row.querySelector(`[data-testid="side-pts-${side}"]`).textContent;

beforeEach(() => {
  captured.props = null;
  outbox.clear();
  // The feed's copy stays the running match throughout: no refetch brings the
  // server's completed copy, so what the row shows comes from the answer.
  window.tournamentMatches = () => [running];
});

// A decision the editor recorded, answered by the server (landed, stamped
// after the feed's copy).
async function recordDecision(payload) {
  const answer = { ...running, ...payload, status: 'completed', modifiedAt: 200, scoreVersion: 4 };
  const settled = Promise.resolve(answer);
  const res = { applied: true, pending: false, key: 'K:decision', settled, ...answer };
  await act(async () => {
    outbox.hold('c1', 'Pool A-1', { status: 'completed', kind: 'decision', payload }, res);
    await settled;
  });
  await act(async () => { await captured.props.onAfterDecision(res); });
}

describe('a decision recorded on the court console shows its marks on the Completed row at once', () => {
  it('kiken: the withdrawing side carries Kiken and keeps its points, the winner the maru', async () => {
    render(page());
    await recordDecision({ decision: 'kiken', decisionBy: 'shiro' });
    const row = completedRow();
    expect(row, 'the decided match is on the Completed list').not.toBeNull();
    expect(row.querySelector('.shiaijo-qrow__side--aka .bc-winner-tick'), 'Aka wins, as Shiro withdrew').not.toBeNull();
    expect(cellText(row, 'shiro'), 'Shiro keeps the M it struck and carries the Kiken mark').toMatch(/M.*Kiken/);
    expect(cellText(row, 'aka'), 'Aka carries the default-win maru').toContain('○○');
  });

  it('fusensho in overtime: the winner carries Fus. and the one maru, replacing the points it had', async () => {
    render(page());
    await recordDecision({ decision: 'fusensho', decisionBy: 'aka', encho: { periodCount: 1 } });
    const row = completedRow();
    expect(row.querySelector('.shiaijo-qrow__side--shiro .bc-winner-tick'), 'Shiro wins, as Aka did not appear').not.toBeNull();
    const shiro = cellText(row, 'shiro');
    expect(shiro).toMatch(/○.*Fus\./);
    expect(shiro, 'one maru in overtime, and the M it had is replaced').not.toMatch(/○○|M/);
    expect(cellText(row, 'aka')).toContain('–');
  });
});
