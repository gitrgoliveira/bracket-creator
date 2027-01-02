// A court call held on the device for longer than its five minutes reaches the
// server expired and is never shown. The console has already said "Called ...",
// so once the server answers it tells the operator the call did not go out, in
// the console's own toast channel. The match itself stays called: the mark is
// on the match and does not run out with the announcement. The composer's counterpart is
// announcement_expired_call.render.test.jsx.
//
// Pointer taps pass detail: 1 (helpers/tap_events.js), or the guard exempts
// them.

import React from 'react';
import { render, act, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { pointerTap } from '../helpers/tap_events.js';

const CALL_TITLE = 'Announce this match to spectators and competitors';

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
    setMatchCalled: vi.fn(),
    fetchCourtMatches: vi.fn(),
    subscribeLocalMatchPatch: vi.fn(),
    updateMatchTime: vi.fn(),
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

beforeEach(() => {
  window.API.deleteAnnouncement = vi.fn(async () => ({ applied: true, pending: true, key: 'k', settled: Promise.resolve(true) }));
  // The court's feed, and the outbox's early mark put on it as a local patch.
  let onLocalPatch = () => {};
  window.API.subscribeLocalMatchPatch = vi.fn((cb) => { onLocalPatch = cb; return () => {}; });
  window.API.fetchCourtMatches = vi.fn(async () => [{ id: 'c1', name: 'Cup', status: 'pools', poolMatches: [{
    court: 'A', status: 'scheduled', phase: 'pool', poolName: 'Pool 1',
    id: 'm1', sideA: { id: 'p1', name: 'Yamada' }, sideB: { id: 'p2', name: 'Tanaka' },
  }] }]);
  window.tournamentMatches = (t) => (t.competitions || []).flatMap((c) => c.poolMatches.map((m) => ({ ...m, compId: c.id })));
  window.API.setMatchCalled = vi.fn(async (competitionId, matchId, on, _password, m) => {
    const call = { on, at: 1, court: m.court, sideAId: m.sideA.id, sideBId: m.sideB.id };
    onLocalPatch({ type: 'match_updated', local: true, data: { competitionId, matchId, result: { id: matchId, call } } });
    return { applied: true, pending: true, key: 'called:k', settled: new Promise(() => {}) };
  });
});

afterEach(() => {
  cleanup();
  window.tournamentMatches = STUBBED_GLOBALS.tournamentMatches;
});

// Renders the console, taps Call to court, and lets the server answer `stored`.
async function callAndAnswer(stored) {
  window.API.sendAnnouncement = vi.fn(async () => ({
    applied: true, pending: true, key: 'announce:ann-1', id: 'ann-1', settled: Promise.resolve(stored),
  }));
  const showToast = vi.fn();
  render(
    <AdminShiaijoPage
      tournament={{ name: 'Test Tournament', courts: ['A'], competitions: [] }}
      court="A"
      onBack={vi.fn()}
      onEditScore={vi.fn().mockResolvedValue({ applied: true })}
      onMoveCourt={vi.fn()}
      onLogout={vi.fn()}
      onViewerMode={vi.fn()}
      password=""
      showToast={showToast}
      tweaks={{}}
      onSwitchCourt={vi.fn()}
    />,
  );
  await act(async () => {});
  await pointerTap(screen.getAllByTitle(CALL_TITLE)[0]);
  await act(async () => {});
  return showToast;
}

describe('the court console after the server answers a call', () => {
  it('says the call did not go out when its five minutes had run out on arrival', async () => {
    const showToast = await callAndAnswer({ id: 'ann-1', message: 'x', expired: true });
    expect(window.API.sendAnnouncement).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(
      'That court call did not go out: its 5 minutes ran out before it reached the server.', 'error');
    // Nothing was announced, but the match is called, and can be called again.
    expectNotAnnounced();
  });

  it('says only "Called" when the call was shown', async () => {
    const showToast = await callAndAnswer({ id: 'ann-1', message: 'x' });
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('Called Tanaka and Yamada to Shiaijo A');
    expect(screen.getAllByText('Call again').length).toBeGreaterThan(0);
  });
});

// The card says "Announced" only while an announcement this console made for the
// match is still showing: once its time is over the match still reads as called,
// with Call again. Fake timers move the clock past the call's five minutes.
const ANNOUNCED = 'Announced to spectators. Start the match when both are at the line.';
const CALL_AGAIN = 'Start the match when both are at the line. Call again if they have not come.';
const MINUTE = 60 * 1000;

function renderConsole() {
  render(
    <AdminShiaijoPage
      tournament={{ name: 'Test Tournament', courts: ['A'], competitions: [] }}
      court="A"
      onBack={vi.fn()}
      onEditScore={vi.fn().mockResolvedValue({ applied: true })}
      onMoveCourt={vi.fn()}
      onLogout={vi.fn()}
      onViewerMode={vi.fn()}
      password=""
      showToast={vi.fn()}
      tweaks={{}}
      onSwitchCourt={vi.fn()}
    />,
  );
}

const tapCall = async () => {
  await act(async () => {});
  await pointerTap(screen.getAllByTitle(CALL_TITLE)[0]);
  await act(async () => {});
};
const advance = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
const expectAnnounced = () => {
  expect(screen.getByText(ANNOUNCED)).toBeTruthy();
  expect(screen.getByText('Call again')).toBeTruthy();
};
const expectNotAnnounced = () => {
  expect(screen.queryByText(ANNOUNCED)).toBeNull();
  expect(screen.getByText(CALL_AGAIN)).toBeTruthy();
  expect(screen.getByText('Call again')).toBeTruthy();
  expect(screen.getByTestId('called-mark')).toBeTruthy();
};

describe('the court console once a call has stopped showing', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
  afterEach(() => { vi.useRealTimers(); });

  it('stops saying announced once a shown call\'s time is over, and the match stays called', async () => {
    const expiresAt = new Date(Date.now() + 5 * MINUTE).toISOString();
    window.API.sendAnnouncement = vi.fn(async () => ({
      applied: true, pending: true, key: 'announce:ann-1', id: 'ann-1',
      settled: Promise.resolve({ id: 'ann-1', message: 'x', expiresAt }),
    }));
    renderConsole();
    await tapCall();
    expectAnnounced();
    await advance(5 * MINUTE - 1000);
    expectAnnounced();
    await advance(1000);
    expectNotAnnounced();
  });

  it('does not keep an earlier call that has expired standing when a held call arrives expired', async () => {
    const t0 = Date.now();
    let answerHeld;
    window.API.sendAnnouncement = vi.fn()
      .mockImplementationOnce(async () => ({
        applied: true, pending: true, key: 'announce:ann-1', id: 'ann-1',
        settled: Promise.resolve({ id: 'ann-1', message: 'x', expiresAt: new Date(t0 + 5 * MINUTE).toISOString() }),
      }))
      .mockImplementationOnce(async () => ({
        applied: true, pending: true, key: 'announce:ann-2', id: 'ann-2',
        settled: new Promise((resolve) => { answerHeld = resolve; }),
      }));
    renderConsole();
    await tapCall();
    expectAnnounced();
    // A second call made a minute later is held on the device (offline).
    await advance(MINUTE);
    await tapCall();
    expect(window.API.sendAnnouncement).toHaveBeenCalledTimes(2);
    expectAnnounced();
    // The first call's time is over; the held one would still show, had it
    // gone out. It arrives expired: nothing is showing now.
    await advance(4.5 * MINUTE);
    await act(async () => { answerHeld({ id: 'ann-2', message: 'x', expired: true }); });
    expectNotAnnounced();
  });

  it('reads not announced once a held call\'s time is over, before the server has answered', async () => {
    window.API.sendAnnouncement = vi.fn(async () => ({
      applied: true, pending: true, key: 'announce:ann-1', id: 'ann-1',
      settled: new Promise(() => {}),
    }));
    renderConsole();
    await tapCall();
    expectAnnounced();
    await advance(5 * MINUTE);
    expectNotAnnounced();
  });

  it('reads announced again when a held call whose time ran out on the device lands with time left', async () => {
    let answerHeld;
    window.API.sendAnnouncement = vi.fn(async () => ({
      applied: true, pending: true, key: 'announce:ann-1', id: 'ann-1',
      settled: new Promise((resolve) => { answerHeld = resolve; }),
    }));
    renderConsole();
    await tapCall();
    expectAnnounced();
    // Held offline past its five minutes: the device reads it as over.
    await advance(5 * MINUTE + 10 * 1000);
    expectNotAnnounced();
    // It lands late, and the server shows it for its one-minute floor: the
    // screens show the call, so the card says announced until that expiry.
    const expiresAt = new Date(Date.now() + MINUTE).toISOString();
    await act(async () => { answerHeld({ id: 'ann-1', message: 'x', expiresAt }); });
    expectAnnounced();
    await advance(MINUTE - 1000);
    expectAnnounced();
    await advance(1000);
    expectNotAnnounced();
  });
});
