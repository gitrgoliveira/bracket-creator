// bc-cdon: the court console never says a competition is complete on its
// shiaijo, or that nothing is left, while this device still holds results of
// its matches there: the server has not got them, so it has not built what
// follows (a mixed competition's knockout). It says how many are waiting
// instead, and the done state comes back once they are sent.

import React from 'react';
import { render, act, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

let queued = new Set();
let unsentListeners = new Set();

const STUBBED_GLOBALS = {
  AdminTopbar: ({ children }) => <div data-testid="topbar">{children}</div>,
  Breadcrumbs: () => null,
  ScoreEditorModal: () => null,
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
    // Entries per match: two for m1 (a tap and its finish), one for m2.
    queuedWritesOfMatches: (ms) => ms.reduce((n, m) => n + (queued.has(m.id) ? (m.id === 'm1' ? 2 : 1) : 0), 0),
  },
  subscribeUnsentWrites: (fn) => { unsentListeners.add(fn); return () => unsentListeners.delete(fn); },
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

beforeEach(() => {
  queued = new Set();
  unsentListeners = new Set();
});

afterEach(() => {
  cleanup();
  window.tournamentMatches = STUBBED_GLOBALS.tournamentMatches;
});

const base = { compId: 'c1', court: 'A', status: 'completed', phase: 'pool', poolName: 'Pool 1' };
const finished = [
  { ...base, id: 'm1', winner: 'Yamada', ipponsA: ['M', 'M'], sideA: { id: 'p1', name: 'Yamada' }, sideB: { id: 'p2', name: 'Tanaka' } },
  { ...base, id: 'm2', winner: 'Suzuki', ipponsA: ['K'], sideA: { id: 'p3', name: 'Suzuki' }, sideB: { id: 'p4', name: 'Sato' } },
  { ...base, id: 'm3', winner: 'Ito', ipponsA: ['D'], sideA: { id: 'p5', name: 'Ito' }, sideB: { id: 'p6', name: 'Kato' } },
];

function renderConsole() {
  window.tournamentMatches = () => finished;
  render(
    <AdminShiaijoPage
      tournament={{ name: 'Test Tournament', courts: ['A'], competitions: [{ id: 'c1', name: 'Open Mixed' }] }}
      court="A"
      onEditScore={vi.fn()}
      password="pw"
      showToast={vi.fn()}
      tweaks={{}}
      onBack={vi.fn()} onMoveCourt={vi.fn()} onLogout={vi.fn()} onViewerMode={vi.fn()} onSwitchCourt={vi.fn()}
    />,
  );
}

const WAITING = '2 results from this court are still waiting to be sent. The next matches appear here once they reach the server.';

describe('the done state while results of the court are unsent (bc-cdon)', () => {
  it('says how many results are waiting, never that the competition is complete or that nothing is left', () => {
    queued = new Set(['m1', 'm2']);
    renderConsole();
    const box = screen.getByTestId('court-done-unsent');
    expect(box.textContent).toContain(WAITING);
    expect(document.body.textContent).not.toMatch(/is complete on Shiaijo|All matches complete|Nothing left to run/);
    expect(document.body.textContent).not.toContain('—');
  });

  it('counts one result', () => {
    queued = new Set(['m2']);
    renderConsole();
    expect(screen.getByTestId('court-done-unsent').textContent)
      .toContain('1 result from this court is still waiting to be sent.');
  });

  it('says the competition is complete once the outbox has sent them', () => {
    queued = new Set(['m1']);
    renderConsole();
    expect(screen.getByTestId('court-done-unsent')).toBeTruthy();
    act(() => {
      queued = new Set();
      for (const fn of unsentListeners) fn();
    });
    expect(screen.queryByTestId('court-done-unsent')).toBeNull();
    expect(document.body.textContent).toMatch(/complete on Shiaijo A|All matches complete on Shiaijo A/);
    expect(document.body.textContent).toContain('Nothing left to run on this court.');
  });
});
