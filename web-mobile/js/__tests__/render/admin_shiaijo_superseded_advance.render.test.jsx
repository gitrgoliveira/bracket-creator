import React from 'react';
import { render, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

// bc-lww1 regression. The shiaijo console optimistically advances its LOCAL
// bracket when a knockout bout is scored to completion, so a court running
// offline sees the next match become runnable without waiting for the server.
//
// That is right for a QUEUED write (it lands on reconnect) and wrong for a
// SUPERSEDED one: the server stored nothing because a different device's newer
// result won, so advancing paints the operator's own DISCARDED winner onto the
// queue — on the very surface the "Not saved: check the recorded result" banner
// is telling them to go and look at. Nothing reconciles it either: a superseded
// write emits no SSE broadcast and deliberately does not fire the bracket-resync
// channel, so the phantom advance survives until an unrelated refetch.
//
// The optimistic advance used to run BEFORE the not-landed check, so it applied
// to both. These tests pin the split. They observe the real symptom rather than
// spying on an internal: AdminShiaijoPage derives its whole match list from
// courtComps via window.tournamentMatches({competitions}), so the competitions
// handed to that function on the next render ARE the local bracket.

const capturedSubmit = { onSubmit: null, onSubmitAndNext: null };
const tournamentMatchesSpy = vi.fn();

const STUBBED_GLOBALS = {
  AdminTopbar: ({ children }) => <div data-testid="topbar">{children}</div>,
  Breadcrumbs: () => null,
  // Capture the editor's submit handler so the test can drive the exact code
  // path the operator's "Finish" tap takes.
  ScoreEditorModal: (props) => {
    capturedSubmit.onSubmit = props.onSubmit;
    capturedSubmit.onSubmitAndNext = props.onSubmitAndNext;
    return <div data-testid="score-editor" />;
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
  },
  confirmDialog: vi.fn().mockResolvedValue(true),
  PoolsViewer: () => null,
  compMatches: () => [],
  // No write_result entries here: admin_shiaijo.jsx imports the predicates and
  // the clock copy DIRECTLY from write_result.jsx, so it never reads them off
  // window and the component under test always gets the real implementations.
};

let restoreGlobals;
let AdminShiaijoPage;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_shiaijo.jsx');
  AdminShiaijoPage = window.AdminShiaijoPage;
});

afterAll(() => restoreGlobals());

// A two-round knockout: the running semifinal r1-m0 feeds the final r2-m0,
// whose sideA is still a "Winner of" placeholder. Advancing r1-m0 writes the
// winner into that slot and promotes the final to scheduled, which is exactly
// the state that must NOT appear after a superseded write.
//
// The final's sideB is a RESOLVED competitor (the other semifinal is already
// decided) on purpose: propagateBracketWinnerLocal only promotes a match to
// scheduled once BOTH sides are real, so leaving it a "Winner of" placeholder
// would make the final stay pending for a reason unrelated to what these tests
// are about, and the no-advance assertion would pass trivially.
function makeBracketTournament() {
  return {
    name: 'Test Tournament',
    courts: ['A'],
    competitions: [{
      id: 'c1',
      name: 'Cup',
      bracket: {
        rounds: [
          [{
            id: 'r1-m0', status: 'running',
            sideA: { id: 'p1', name: 'Yamada' },
            sideB: { id: 'p2', name: 'Tanaka' },
          }],
          [{
            id: 'r2-m0', status: 'pending',
            sideA: { id: '', name: 'Winner of r1-m0' },
            sideB: { id: 'p3', name: 'Sato' },
          }],
        ],
      },
    }],
  };
}

const runningSemi = {
  id: 'r1-m0', compId: 'c1', compName: 'Cup', status: 'running',
  phase: 'bracket', matchNumber: 1, court: 'A',
  sideA: { id: 'p1', name: 'Yamada' },
  sideB: { id: 'p2', name: 'Tanaka' },
};

// The completing patch the score editor emits when the operator taps Finish.
const finishPatch = { status: 'completed', winner: { id: 'p1', name: 'Yamada' } };

function renderPage(onEditScore) {
  return render(
    <AdminShiaijoPage
      tournament={makeBracketTournament()}
      court="A"
      onBack={vi.fn()}
      onEditScore={onEditScore}
      onMoveCourt={vi.fn()}
      onLogout={vi.fn()}
      onViewerMode={vi.fn()}
      password=""
      showToast={vi.fn()}
      tweaks={{}}
      onSwitchCourt={vi.fn()}
    />
  );
}

// The local bracket as the page last saw it, read off the competitions the page
// handed to tournamentMatches on its most recent render.
function lastLocalSemi() {
  const calls = tournamentMatchesSpy.mock.calls;
  const last = calls[calls.length - 1][0];
  return last.competitions[0].bracket.rounds[0][0];
}

function lastLocalFinal() {
  const calls = tournamentMatchesSpy.mock.calls;
  const last = calls[calls.length - 1][0];
  return last.competitions[0].bracket.rounds[1][0];
}

beforeEach(() => {
  capturedSubmit.onSubmit = null;
  tournamentMatchesSpy.mockReset();
  tournamentMatchesSpy.mockImplementation(() => [runningSemi]);
  window.tournamentMatches = tournamentMatchesSpy;
});

describe('AdminShiaijo optimistic bracket advance vs a superseded write (bc-lww1)', () => {
  it('does NOT advance the local bracket when the server superseded the write', async () => {
    // 200 {applied:false}: a newer result for this match is already stored.
    const onEditScore = vi.fn().mockResolvedValue({ applied: false, reason: 'superseded' });
    renderPage(onEditScore);
    expect(capturedSubmit.onSubmit).toBeTypeOf('function');

    await act(async () => { await capturedSubmit.onSubmit(finishPatch); });

    // The operator's winner was discarded by the server, so it must not appear
    // anywhere locally: not as this bout's result...
    const semi = lastLocalSemi();
    expect(semi.status).toBe('running');
    expect(semi.winner).toBeUndefined();

    // ...and not promoted into the final, which must still show its placeholder.
    const final = lastLocalFinal();
    expect(final.sideA.name).toBe('Winner of r1-m0');
    expect(final.status).toBe('pending');
  });

  it('DOES advance the local bracket when the write was merely queued offline', async () => {
    // The counter-case, and the reason this is a split rather than a blanket
    // "never advance on a not-landed write": a queued write reconciles on
    // reconnect, and the local advance is the only thing that keeps an offline
    // court moving through its bracket.
    const onEditScore = vi.fn().mockResolvedValue({ queued: true });
    renderPage(onEditScore);

    await act(async () => { await capturedSubmit.onSubmit(finishPatch); });

    const semi = lastLocalSemi();
    expect(semi.status).toBe('completed');
    expect(semi.winner).toMatchObject({ id: 'p1', name: 'Yamada' });

    const final = lastLocalFinal();
    expect(final.sideA).toMatchObject({ id: 'p1', name: 'Yamada' });
    expect(final.status).toBe('scheduled');
  });

  it('advances normally when the write landed', async () => {
    const onEditScore = vi.fn().mockResolvedValue({ id: 'r1-m0', status: 'completed' });
    renderPage(onEditScore);

    await act(async () => { await capturedSubmit.onSubmit(finishPatch); });

    expect(lastLocalSemi().status).toBe('completed');
    expect(lastLocalFinal().status).toBe('scheduled');
  });
});

// bc-kadv: on a slow link a court read answered before the queued finish
// reached the server still carries the next round's "Winner of" placeholder.
// The advance is derived from the outbox's own record of the finish on every
// render, so that read never takes the next match away from the court.
describe('AdminShiaijo keeps the advance of a queued finish over a court read that predates it (bc-kadv)', () => {
  afterEach(() => { delete window.API.ownStatusMove; });

  it('shows the winner in the next round while the finish is still queued', () => {
    const queuedFinish = { kind: 'score', status: 'completed', payload: finishPatch, landed: false };
    window.API.ownStatusMove = vi.fn((compId, matchId) => (compId === 'c1' && matchId === 'r1-m0' ? queuedFinish : null));
    // The tournament handed in is the stale read: the semi running, the final
    // still waiting on its placeholder.
    renderPage(vi.fn());

    const final = lastLocalFinal();
    expect(final.sideA).toMatchObject({ id: 'p1', name: 'Yamada' });
    expect(final.status).toBe('scheduled');
  });

  it('leaves the bracket as the feed holds it when no result is queued', () => {
    window.API.ownStatusMove = vi.fn(() => null);
    renderPage(vi.fn());
    expect(lastLocalFinal().sideA.name).toBe('Winner of r1-m0');
  });
});

// bc-cse: the Up-Next card's Start button is a start path none of the earlier
// call-site sweeps enumerated (it is pickMatch -> startMatch, not an editor
// mount). Found in browser verification: a clock_skew refusal left a dead
// first tap - the match stayed scheduled, nothing said why, and only the
// refusal-triggered relearn made the SECOND tap work. The card must say so.
describe('AdminShiaijo Up-Next start vs a clock_skew refusal (bc-cse)', () => {
  const scheduledMatch = {
    id: 'r1-m0', compId: 'c1', compName: 'Cup', status: 'scheduled',
    phase: 'bracket', matchNumber: 1, court: 'A',
    sideA: { id: 'p1', name: 'Yamada' },
    sideB: { id: 'p2', name: 'Tanaka' },
  };

  it('a refused start shows the clock message and does not pretend to have started', async () => {
    tournamentMatchesSpy.mockImplementation(() => [scheduledMatch]);
    const onEditScore = vi.fn().mockResolvedValue({ applied: false, reason: 'clock_skew', serverNowMs: 1 });
    renderPage(onEditScore);

    const btn = [...document.querySelectorAll('.shiaijo-upnext__card button')].find(b => b.textContent.startsWith('Start match'));
    expect(btn).toBeTruthy();
    await act(async () => { btn.click(); });

    const err = [...document.querySelectorAll('[role=alert]')].map(a => a.textContent).join(' ');
    expect(err).toContain('clock');
    expect(err).toContain('try again');
    // Exactly one start attempt: the fix must not retry on its own here (the
    // relearn already ran; the RETRY is the operator's informed second tap).
    expect(onEditScore).toHaveBeenCalledTimes(1);
  });

  it('a normal start stays silent (the branch is refusal-only)', async () => {
    tournamentMatchesSpy.mockImplementation(() => [scheduledMatch]);
    const onEditScore = vi.fn().mockResolvedValue({ id: 'r1-m0', status: 'running' });
    renderPage(onEditScore);
    const btn = [...document.querySelectorAll('.shiaijo-upnext__card button')].find(b => b.textContent.startsWith('Start match'));
    await act(async () => { btn.click(); });
    expect([...document.querySelectorAll('[role=alert]')].length).toBe(0);
  });
});

// Stage 6 review 1: a finish the outbox holds advances the local bracket at
// once (an offline court keeps moving). When that finish is later refused
// (match_closed, a newer stored result) or discarded from the held-writes
// list, nothing of it will ever land, so the local advance is taken back:
// the court shows what the server holds, not the operator's dropped winner.
// One rule for every kind of finish the console hands the editor (individual
// and engi alike go through onSubmit / onSubmitAndNext).
describe('a queued knockout finish refused or discarded later takes its local advance back', () => {
  const pendingFinish = () => {
    let settle; let refuse;
    const settled = new Promise((res, rej) => { settle = res; refuse = rej; });
    settled.catch(() => {});
    return { res: { applied: true, pending: true, key: 'k-finish', settled }, settle: (b) => settle(b), refuse: (e) => refuse(e) };
  };
  const advanced = () => lastLocalSemi().status === 'completed' && lastLocalFinal().sideA.name === 'Yamada';
  const takenBack = () => lastLocalSemi().status === 'running' && lastLocalFinal().sideA.name === 'Winner of r1-m0' && lastLocalFinal().status === 'pending';

  for (const [what, end] of [
    ['refused as superseded (match_closed)', (p) => p.settle({ applied: false, reason: 'superseded', heldGroups: ['result'], heldReason: 'match_closed' })],
    ['refused outright', (p) => p.refuse(new Error('Not saved: the match is finished.'))],
    ['discarded', (p) => p.settle({ discarded: true })],
  ]) {
    for (const door of ['onSubmit', 'onSubmitAndNext']) {
      it(`${door}: ${what}`, async () => {
        const p = pendingFinish();
        renderPage(vi.fn().mockResolvedValue(p.res));
        await act(async () => { await capturedSubmit[door](finishPatch); });
        expect(advanced(), 'the queued finish advances at once').toBe(true);
        await act(async () => { end(p); await new Promise((r) => setTimeout(r, 0)); });
        expect(takenBack(), 'the advance is taken back').toBe(true);
      });
    }
  }

  it('a finish that lands keeps its advance', async () => {
    const p = pendingFinish();
    renderPage(vi.fn().mockResolvedValue(p.res));
    await act(async () => { await capturedSubmit.onSubmit(finishPatch); });
    await act(async () => { p.settle({ id: 'r1-m0', status: 'completed', modifiedAt: 5 }); await new Promise((r) => setTimeout(r, 0)); });
    expect(advanced()).toBe(true);
  });
});

// Stage 6 review 2, F5: a refused or discarded finish reads the court's feed
// again even when its local advance changed nothing to take back (the final
// already named the winner).
describe('a refused finish whose local advance changed nothing still reads the court again', () => {
  it('refetches the court on the refusal', async () => {
    const fetchCourtMatches = vi.fn().mockResolvedValue([]);
    const prev = window.API.fetchCourtMatches;
    window.API.fetchCourtMatches = fetchCourtMatches;
    try {
      let settle;
      const settled = new Promise((res) => { settle = res; });
      const t = makeBracketTournament();
      t.competitions[0].bracket.rounds[1][0] = { ...t.competitions[0].bracket.rounds[1][0], sideA: { id: 'p1', name: 'Yamada' }, status: 'scheduled' };
      render(
        <AdminShiaijoPage tournament={t} court="A" onBack={vi.fn()} onEditScore={vi.fn().mockResolvedValue({ applied: true, pending: true, key: 'k', settled })}
          onMoveCourt={vi.fn()} onLogout={vi.fn()} onViewerMode={vi.fn()} password="" showToast={vi.fn()} tweaks={{}} onSwitchCourt={vi.fn()} />
      );
      await act(async () => { await capturedSubmit.onSubmit(finishPatch); });
      const before = fetchCourtMatches.mock.calls.length;
      await act(async () => { settle({ applied: false, reason: 'superseded', heldGroups: ['result'], heldReason: 'match_closed' }); await new Promise((r) => setTimeout(r, 0)); });
      expect(fetchCourtMatches.mock.calls.length, 'the court is read again').toBeGreaterThan(before);
    } finally {
      window.API.fetchCourtMatches = prev;
    }
  });
});
