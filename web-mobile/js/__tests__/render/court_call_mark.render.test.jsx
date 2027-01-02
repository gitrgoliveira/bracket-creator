// mp-pk7t: "Called" on the court console. The mark is on the match (`call`),
// so a reload and every other device show it, and it names the announcement
// made with the call, so any console can take that down. This console's own
// announcement also words the line under the Next card. Call to court makes
// both, Undo call takes both back, a start takes the announcement down, and a
// refusal puts the match back as the server holds it, says why once, and leaves
// no announcement up for a call that did not stand.
//
// The outbox door is a stub that does to the page what the real one does
// (court_call_door.test.jsx): the mark goes on or off at once through the local
// match patch, and a refusal puts the old one back before it asks onRefusal.
//
// Pointer taps pass detail: 1 (helpers/tap_events.js), or the tap guard exempts
// them and the double tap cases could never go red.

import React from 'react';
import { render, act, screen, cleanup, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { TAP_BOUNCE_MS } from '../../tap_guard.jsx';
import { CALL_MINUTES } from '../../admin_shiaijo_calls.jsx';
import { _calledRefusal } from '../../api_client_requests.jsx';
import { pointerTap, keyboardClick } from '../helpers/tap_events.js';

const CALL_TITLE = 'Announce this match to spectators and competitors';
const ANNOUNCED = 'Announced to spectators. Start the match when both are at the line.';
const CALLED = 'Start the match when both are at the line. Call again if they have not come.';
const NOT_CALLED = 'Start when both competitors are at the line. Call to court announces the match to spectators (optional).';

const STUBBED_GLOBALS = {
  AdminTopbar: ({ children }) => <div data-testid="topbar">{children}</div>,
  Breadcrumbs: () => null,
  ScoreEditorModal: () => null,
  CourtPicker: () => null,
  BracketTree: () => null,
  Icon: ({ name }) => <span>{name}</span>,
  filterMatchesByCourt: (matches, court) => (matches || []).filter((m) => (m.court || '') === (court || '')),
  tournamentMatches: (t) => ((t && t.competitions) || []).flatMap((c) => (c.poolMatches || []).map((m) => ({ ...m, compId: c.id, compName: c.name || '' }))),
  API: {
    fetchCompetitionDetails: vi.fn().mockResolvedValue(null),
    fetchCourtMatches: vi.fn(),
    subscribeToEvents: vi.fn(),
    subscribeLocalMatchPatch: vi.fn(),
    sendAnnouncement: vi.fn(),
    deleteAnnouncement: vi.fn(),
    setMatchCalled: vi.fn(),
    updateMatchTime: vi.fn(),
    recordDecision: vi.fn().mockResolvedValue({ applied: true }),
    reinstateCompetitor: vi.fn().mockResolvedValue({}),
    courtMoveQueued: vi.fn(() => false),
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

let push; // the event stream's handler
let localListeners;
let doors; // every setMatchCalled, as { matchID, called, refuse }
let nextAnn;

const patchCall = (matchID, call) => {
  for (const cb of localListeners) {
    cb({ type: 'match_updated', local: true, data: { competitionId: 'c1', matchId: matchID, result: { id: matchID, call } } });
  }
};

beforeEach(() => {
  push = null;
  localListeners = new Set();
  doors = [];
  nextAnn = 0;
  window.API.subscribeToEvents = vi.fn((cb) => { push = cb; return () => {}; });
  window.API.subscribeLocalMatchPatch = vi.fn((cb) => { localListeners.add(cb); return () => { localListeners.delete(cb); }; });
  window.API.sendAnnouncement = vi.fn(async () => {
    const id = `ann-${++nextAnn}`;
    return { applied: true, pending: true, key: `announce:${id}`, id, settled: Promise.resolve({ id, message: 'x' }) };
  });
  window.API.deleteAnnouncement = vi.fn(async () => ({ applied: true, pending: true, key: 'k', settled: Promise.resolve(true) }));
  window.API.setMatchCalled = vi.fn(async (compID, matchID, called, password, match, opts) => {
    const { announcementId } = opts;
    patchCall(matchID, { on: called, at: Date.now(), court: match.court, sideAId: match.sideA.id, sideBId: match.sideB.id,
      ...(announcementId ? { announcementId } : {}) });
    const door = {
      matchID, called,
      // The server's refusal: its copy goes back first, then the caller is asked.
      // `storedOnly` is what only the copy the refusal carries says.
      refuse: (message, call = match.call || null, serverFields = null, storedOnly = null) => act(async () => {
        if (serverFields) {
          for (const cb of localListeners) {
            cb({ type: 'match_updated', local: true, data: { competitionId: 'c1', matchId: matchID, result: { id: matchID, ...serverFields, call } } });
          }
        } else {
          patchCall(matchID, call);
        }
        const stored = {
          id: matchID, status: 'scheduled', court: match.court, sideA: match.sideA.name, sideB: match.sideB.name,
          sideAId: match.sideA.id, sideBId: match.sideB.id, ...serverFields, ...storedOnly, call,
        };
        door.claimed = opts.onRefusal(_calledRefusal({ payload: { called } }, 200, { reason: 'superseded', message, match: stored }));
      }),
    };
    doors.push(door);
    return { applied: true, pending: true, key: `called:${doors.length}`, settled: new Promise(() => {}) };
  });
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const callOf = (m, over = {}) => ({ on: true, at: 1000, court: 'A', sideAId: m.sideA.id, sideBId: m.sideB.id, ...over });
const row = (n, a, b, over = {}) => ({
  id: `m${n}`, court: 'A', status: 'scheduled', phase: 'pool', poolName: 'Pool 1', scheduledAt: `10:0${n}`,
  sideA: { id: `p${n}a`, name: a }, sideB: { id: `p${n}b`, name: b }, ...over,
});
const NEXT = row(1, 'Yamada', 'Tanaka');
const LATER = row(2, 'Suzuki', 'Sato');
const called = (m, over) => ({ ...m, call: callOf(m), ...over });
// Called from another console: its mark names that console's announcement.
const calledElsewhere = (m, over) => called(m, { call: callOf(m, { announcementId: 'ann-other' }), ...over });
const withdrawn = () => window.API.deleteAnnouncement.mock.calls.map((c) => c[0]);

async function open(matches = [NEXT, LATER]) {
  const comp = { id: 'c1', name: 'Cup', status: 'pools', poolMatches: matches };
  window.API.fetchCourtMatches = vi.fn().mockResolvedValue([comp]);
  const showToast = vi.fn();
  const utils = render(
    <AdminShiaijoPage
      tournament={{ name: 'Test Tournament', courts: ['A', 'B'], competitions: [comp] }}
      court="A"
      onBack={vi.fn()}
      onEditScore={vi.fn().mockResolvedValue({ applied: true })}
      onMoveCourt={vi.fn()}
      onLogout={vi.fn()}
      onViewerMode={vi.fn()}
      password="pw"
      showToast={showToast}
      tweaks={{}}
      onSwitchCourt={vi.fn()}
    />,
  );
  await act(async () => {});
  return { ...utils, showToast };
}

const wait = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
const nextCard = () => screen.getByTestId('shiaijo-next');
const upcoming = (name = 'Suzuki') => [...document.querySelectorAll('.shiaijo-qrow')].find((r) => r.textContent.includes(name));
const PLACES = [['the Next card', nextCard, NEXT], ['an Upcoming row', upcoming, LATER]];

const callButton = (el) => within(el).queryByTitle(CALL_TITLE);
const undoButton = (el) => within(el).queryByRole('button', { name: 'Undo call' });
const mark = (el) => within(el).queryByTestId('called-mark');
const expectCalled = (el) => {
  expect(mark(el), 'the Called mark').toBeTruthy();
  expect(undoButton(el), 'Undo call').toBeTruthy();
  expect(callButton(el).textContent).toContain('Call again');
};
const expectNotCalled = (el) => {
  expect(mark(el)).toBeNull();
  expect(undoButton(el)).toBeNull();
  expect(callButton(el).textContent).toContain('Call to court');
};

describe.each(PLACES)('%s', (_name, place, match) => {
  const others = (m) => [NEXT, LATER].map((x) => (x.id === m.id ? m : x));

  it('shows a match called before the page was opened', async () => {
    await open(others(called(match)));
    expectCalled(place());
  });

  it('shows nothing for a match not called, one whose call has ended, and one called to another shiaijo', async () => {
    const { unmount } = await open();
    expectNotCalled(place());
    unmount();
    const second = await open(others(called(match, { call: callOf(match, { on: false }) })));
    expectNotCalled(place());
    second.unmount();
    await open(others(called(match, { call: callOf(match, { court: 'B' }) })));
    expectNotCalled(place());
  });

  it('holds the room of the mark and Undo call until the match is called', async () => {
    await open();
    const line = () => place().querySelector('.called-state');
    expect(line().classList.contains('holds-space')).toBe(true);
    expect(line().textContent).toBe('CalledUndo call');
    expectNotCalled(place());
    await pointerTap(callButton(place()));
    expect(line().classList.contains('holds-space')).toBe(false);
    expectCalled(place());
  });

  it('shows a call and an undo made on another device as they happen', async () => {
    await open();
    // The push asks the console to read the court's feed again.
    const live = async (call) => {
      window.API.fetchCourtMatches.mockResolvedValue([{ id: 'c1', name: 'Cup', status: 'pools', poolMatches: others({ ...match, call }) }]);
      await act(async () => { push({ type: 'match_updated', data: { competitionId: 'c1', matchId: match.id, result: { id: match.id, status: 'scheduled', call } } }); });
      await wait(1000);
    };
    await live(callOf(match));
    expectCalled(place());
    await live(callOf(match, { on: false, at: 2000 }));
    expectNotCalled(place());
  });

  it('Call to court marks the match and announces it, once each, and a double tap undoes nothing', async () => {
    const { showToast } = await open();
    await pointerTap(callButton(place()));
    expectCalled(place());
    await wait(30);
    await pointerTap(callButton(place()));
    expect(window.API.setMatchCalled).toHaveBeenCalledTimes(1);
    expect(window.API.setMatchCalled.mock.calls[0].slice(0, 4)).toEqual(['c1', match.id, true, 'pw']);
    expect(window.API.setMatchCalled.mock.calls[0][4]).toMatchObject({ id: match.id, court: 'A', sideA: match.sideA, sideB: match.sideB });
    expect(window.API.sendAnnouncement).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledTimes(1);
    expectCalled(place());
  });

  it('Call again marks and announces once more', async () => {
    await open(others(called(match)));
    await pointerTap(callButton(place()));
    expect(doors.map((d) => d.called)).toEqual([true]);
    expect(window.API.sendAnnouncement).toHaveBeenCalledTimes(1);
    expect(within(place()).getAllByTestId('called-mark')).toHaveLength(1);
  });

  it('Undo call takes the mark off at once, withdraws the announcement and says so', async () => {
    const { showToast } = await open();
    await pointerTap(callButton(place()));
    await wait(TAP_BOUNCE_MS + 50);
    showToast.mockClear();
    await pointerTap(undoButton(place()));
    expect(doors.map((d) => [d.matchID, d.called])).toEqual([[match.id, true], [match.id, false]]);
    expectNotCalled(place());
    expect(window.API.setMatchCalled.mock.calls[0][5]).toMatchObject({ announcementId: 'ann-1' });
    expect(withdrawn()).toEqual(['ann-1']);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(`Call undone: ${match.sideB.name} and ${match.sideA.name}`);
    expect(window.confirmDialog).not.toHaveBeenCalled();
  });

  // A console reloaded since its call holds nothing of its own either: the
  // mark names the announcement.
  it('Undo call withdraws the announcement the mark names, whichever console called', async () => {
    await open(others(calledElsewhere(match)));
    await pointerTap(undoButton(place()));
    expect(doors.map((d) => d.called)).toEqual([false]);
    expectNotCalled(place());
    expect(withdrawn()).toEqual(['ann-other']);
  });

  it('a match called elsewhere and started takes its announcement down, once', async () => {
    await open(others(calledElsewhere(match)));
    const running = { ...match, status: 'running', call: callOf(match, { announcementId: 'ann-other', on: false, at: 2000 }) };
    window.API.fetchCourtMatches.mockResolvedValue([{ id: 'c1', name: 'Cup', status: 'pools', poolMatches: others(running) }]);
    await act(async () => { push({ type: 'match_updated', data: { competitionId: 'c1', matchId: match.id, result: { id: match.id, status: 'running', call: running.call } } }); });
    await wait(1000);
    expect(withdrawn()).toEqual(['ann-other']);
  });

  it('a call undone elsewhere leaves nothing for this console to take down later', async () => {
    await open(others(calledElsewhere(match)));
    const live = async (m) => {
      window.API.fetchCourtMatches.mockResolvedValue([{ id: 'c1', name: 'Cup', status: 'pools', poolMatches: others(m) }]);
      await act(async () => { push({ type: 'match_updated', data: { competitionId: 'c1', matchId: match.id, result: { id: match.id, status: m.status, call: m.call } } }); });
      await wait(1000);
    };
    const undone = { ...match, call: callOf(match, { on: false, at: 2000 }) };
    await live(undone);
    await live({ ...undone, status: 'running' });
    expect(window.API.deleteAnnouncement).not.toHaveBeenCalled();
  });

  it('a waiting match whose call the server ended withdraws its announcement once', async () => {
    const live = async (m) => {
      window.API.fetchCourtMatches.mockResolvedValue([{ id: 'c1', name: 'Cup', status: 'pools', poolMatches: others(m) }]);
      await act(async () => { push({ type: 'match_updated', data: { competitionId: 'c1', matchId: match.id, result: { id: match.id, status: m.status, call: m.call } } }); });
      await wait(1000);
    };
    const { unmount } = await open(others(calledElsewhere(match)));
    const ended = { ...match, call: callOf(match, { announcementId: 'ann-other', on: false, at: 2000 }) };
    await live(ended);
    await live(ended);
    expect(withdrawn()).toEqual(['ann-other']);
    unmount();

    window.API.deleteAnnouncement.mockClear();
    await open();
    await pointerTap(callButton(place()));
    const endedOwn = { ...match, call: callOf(match, { announcementId: 'ann-1', on: false, at: Date.now() + 2000 }) };
    await live(endedOwn);
    await live(endedOwn);
    expect(withdrawn()).toEqual(['ann-1']);
  });

  it('an ended or undone mark without a matching announcement id withdraws nothing', async () => {
    const live = async (call) => {
      const m = { ...match, call };
      window.API.fetchCourtMatches.mockResolvedValue([{ id: 'c1', name: 'Cup', status: 'pools', poolMatches: others(m) }]);
      await act(async () => { push({ type: 'match_updated', data: { competitionId: 'c1', matchId: match.id, result: { id: match.id, status: 'scheduled', call } } }); });
      await wait(1000);
    };
    const { unmount } = await open(others(calledElsewhere(match)));
    await live(callOf(match, { announcementId: 'ann-stale', on: false, at: 2000 }));
    expect(window.API.deleteAnnouncement).not.toHaveBeenCalled();
    unmount();

    await open(others(calledElsewhere(match)));
    await live(callOf(match, { on: false, at: 2000 }));
    expect(window.API.deleteAnnouncement).not.toHaveBeenCalled();
  });

  // Undo call removes itself, so a keyboard press must not leave the focus on
  // the page body; a tap must leave it there, or the console's keys go off.
  it('Undo call pressed from the keyboard moves the focus to Call to court, a tap leaves it', async () => {
    await open(others(called(match)));
    await pointerTap(undoButton(place()));
    expect(document.activeElement).toBe(document.body);
    await wait(TAP_BOUNCE_MS);
    await pointerTap(callButton(place()));
    await wait(TAP_BOUNCE_MS);
    await keyboardClick(undoButton(place()));
    expectNotCalled(place());
    expect(document.activeElement).toBe(callButton(place()));
  });

  it('the bounce of Undo call neither undoes twice nor calls the match again', async () => {
    await open(others(called(match)));
    const link = undoButton(place());
    await pointerTap(link);
    await wait(30);
    await pointerTap(link);
    await pointerTap(callButton(place()));
    expect(doors.map((d) => d.called)).toEqual([false]);
    expect(window.API.sendAnnouncement).not.toHaveBeenCalled();
    await wait(TAP_BOUNCE_MS);
    await pointerTap(callButton(place()));
    expect(doors.map((d) => d.called)).toEqual([false, true]);
  });

  it('a refused undo brings the mark back with the reason, told once by this console', async () => {
    const { showToast } = await open(others(called(match)));
    await pointerTap(undoButton(place()));
    expectNotCalled(place());
    showToast.mockClear();
    await doors[0].refuse('Match 1 changed after it was un-called here.');
    expectCalled(place());
    expect(showToast.mock.calls).toEqual([['Match 1 changed after it was un-called here.', 'error']]);
    expect(doors[0].claimed).toBe(true);
  });

  // Another console called after this one, in the same words: the server keeps
  // one banner for both, so withdrawing this console's id would take theirs
  // down. The refusal is the first this console hears of their call.
  it('a refused call leaves another console\'s call and announcement up', async () => {
    await open();
    await pointerTap(callButton(place()));
    const theirs = callOf(match, { announcementId: 'ann-other', at: Date.now() + 1 });
    await doors[0].refuse('Match 1 changed after it was called here.', theirs);
    expectCalled(place());
    expect(withdrawn()).toEqual([]);
  });

  // Their call names a competitor renamed since: different words, so two
  // banners, and this console's own is the out-of-date one.
  it('a refused call takes its own announcement down when the other call words it differently', async () => {
    await open();
    await pointerTap(callButton(place()));
    const theirs = callOf(match, { announcementId: 'ann-other', at: Date.now() + 1 });
    await doors[0].refuse('Match 1 changed after it was called here.', theirs, null, { sideA: 'Kato' });
    expect(withdrawn()).toEqual(['ann-1']);
  });

  it('a refused call takes the mark and the announcement down and says why, once', async () => {
    const { showToast } = await open();
    await pointerTap(callButton(place()));
    expectCalled(place());
    showToast.mockClear();
    await doors[0].refuse('Match 1 has already started, so there is no need to call it.');
    expectNotCalled(place());
    expect(window.API.deleteAnnouncement).toHaveBeenCalledTimes(1);
    expect(window.API.deleteAnnouncement.mock.calls[0][0]).toBe('ann-1');
    expect(showToast.mock.calls).toEqual([['Match 1 has already started, so there is no need to call it.', 'error']]);
    expect(doors[0].claimed).toBe(true);
  });

  it('a refused call whose match already started withdraws the announcement once only', async () => {
    await open();
    await pointerTap(callButton(place()));
    await doors[0].refuse('Match 1 has already started, so there is no need to call it.', null, { status: 'running' });
    expect(withdrawn()).toEqual(['ann-1']);
  });
});

describe('a refusal and the calls made since', () => {
  it('a first call refused after a second was made leaves the second\'s announcement up', async () => {
    await open();
    await pointerTap(callButton(nextCard()));
    await wait(TAP_BOUNCE_MS + 50);
    await pointerTap(callButton(nextCard()));
    await doors[0].refuse('Match 1 changed after it was called here.', callOf(NEXT, { at: 9000 }));
    expect(window.API.deleteAnnouncement).not.toHaveBeenCalled();
    expect(within(nextCard()).getByText(ANNOUNCED)).toBeTruthy();
  });

  it('with the console closed, the announcement still comes down and the outbox tells the refusal', async () => {
    const { showToast, unmount } = await open();
    await pointerTap(callButton(nextCard()));
    showToast.mockClear();
    unmount();
    await doors[0].refuse('Match 1 is now on shiaijo B.');
    expect(window.API.deleteAnnouncement).toHaveBeenCalledTimes(1);
    expect(showToast).not.toHaveBeenCalled();
    expect(doors[0].claimed).toBe(false);
  });
});

describe('the line under the Next card', () => {
  const line = (text) => within(nextCard()).queryByText(text);

  it('explains Call to court while the match is not called', async () => {
    await open();
    expect(line(NOT_CALLED)).toBeTruthy();
  });

  it('says a match called elsewhere can be called again', async () => {
    await open([called(NEXT), LATER]);
    expect(line(CALLED)).toBeTruthy();
    expect(line(ANNOUNCED)).toBeNull();
  });

  it('says it is announced while this console\'s announcement shows; the match stays called after it ends', async () => {
    await open();
    await pointerTap(callButton(nextCard()));
    expect(line(ANNOUNCED)).toBeTruthy();
    expect(line(CALLED)).toBeNull();
    await wait(CALL_MINUTES * 60000 + 1000);
    expect(line(ANNOUNCED)).toBeNull();
    expect(line(CALLED)).toBeTruthy();
    expectCalled(nextCard());
  });

  it('dismissing the announcement does not un-call the match', async () => {
    await open();
    await pointerTap(callButton(nextCard()));
    window.API.setMatchCalled.mockClear();
    // The organiser dismissed it: the server says no announcement is left.
    await act(async () => { push({ type: 'announcement', data: [] }); });
    await wait(1000);
    expectCalled(nextCard());
    expect(window.API.setMatchCalled).not.toHaveBeenCalled();
  });
});

describe('a called match one competitor of which is barred since', () => {
  it('keeps the mark and Undo call, and offers no Call', async () => {
    await open([NEXT, called(LATER, { ineligibleSides: { a: 'kiken-voluntary' } })]);
    expect(mark(upcoming())).toBeTruthy();
    expect(callButton(upcoming())).toBeNull();
    await pointerTap(undoButton(upcoming()));
    expect(doors.map((d) => [d.matchID, d.called])).toEqual([['m2', false]]);
    expect(mark(upcoming())).toBeNull();
  });

  it('a keyboard Undo call still undoes where there is no Call button to take the focus', async () => {
    await open([NEXT, called(LATER, { ineligibleSides: { a: 'kiken-voluntary' } })]);
    await keyboardClick(undoButton(upcoming()));
    expect(doors.map((d) => [d.matchID, d.called])).toEqual([['m2', false]]);
    expect(mark(upcoming())).toBeNull();
  });
});

describe('the sentence under the Next card', () => {
  it('has the two lines of room, called or not', async () => {
    await open();
    const sentence = () => nextCard().querySelector('.shiaijo-upnext__hint--state');
    expect(sentence().textContent).toContain('Start when both competitors');
    await pointerTap(callButton(nextCard()));
    expect(sentence().textContent).toContain('Announced to spectators');
  });
});

describe('the time line', () => {
  it('holds the time, competition and match number in one piece, with the mark after it', async () => {
    await open([called(NEXT), LATER]);
    const time = nextCard().querySelector('.shiaijo-upnext__time');
    expect(time.children).toHaveLength(2);
    expect([...time.childNodes].every((n) => n.nodeType === 1)).toBe(true);
    expect(time.children[0].textContent).toContain('Cup');
    expect(time.children[1].className).toBe('called-state');
  });
});
