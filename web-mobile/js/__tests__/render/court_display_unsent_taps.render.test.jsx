import React from 'react';
import { act } from '@testing-library/react';
import { describe, it, expect, vi, afterAll } from 'vitest';
import { mountApp, propsProbe } from '../helpers/mount_app.js';
import { HELD_PUSH_WAIT_MS } from '../../refetch_gate.jsx';

// The court console's unsent taps on the court display, through the display's
// real load path (bc-dfol, FR5 and FR6): App mounted at /display?court=A,
// its shiaijo's court feed read from a stubbed API, its server pushes from a fake event
// stream, and the console's boards arriving over the court channel.
//
// The console is another tab of the same browser. Most cases post its boards
// as raw court-channel messages with a foreign `origin` (the display's bridge
// drops its own tab's messages, a check this test must not weaken). The
// scoring-screen-closed cases (decision ship-disp-1 D2 (c)) load the bridge a
// second time, which is the console tab's own bridge, and keep a board there
// with keepBoardOverlay and no editor at all: the kept entry rebuilds its board
// when the match's pending taps change, as it does once the editor has gone.

// FakeChannel: BroadcastChannel stand-in. Every instance of a name hears
// every other instance's message (never its own), at once, as a structured
// clone. Node's own BroadcastChannel reaches every worker thread of the run, so
// it is never used here.
class FakeChannel {
  constructor(name) {
    this.name = name;
    this.onmessage = null;
    this.onmessageerror = null;
    if (!FakeChannel.peers.has(name)) FakeChannel.peers.set(name, new Set());
    FakeChannel.peers.get(name).add(this);
  }

  postMessage(data) {
    for (const peer of FakeChannel.peers.get(this.name) || []) {
      if (peer !== this && typeof peer.onmessage === 'function') peer.onmessage({ data: structuredClone(data) });
    }
  }

  close() {
    const set = FakeChannel.peers.get(this.name);
    if (set) set.delete(this);
  }
}
FakeChannel.peers = new Map();

const CHANNEL = 'bc-court-hub-v1';
const CONSOLE_TAB = 'console-tab-of-this-test';

// The server: what the stubbed list reads answer. Each read answers a copy.
const comp = (matches) => ({
  id: 'c1', name: 'Open', kind: 'individual', format: 'mixed', status: 'pools',
  courts: ['A'], date: '2026-11-01', participants: [], pools: [], poolMatches: matches,
});
const bout = (id, fields) => ({
  id, court: 'A', scheduledAt: '09:00', sideA: 'Aoki', sideB: 'Baba', sideAId: 'pa', sideBId: 'pb',
  status: 'running', ipponsA: [], ipponsB: [], hansokuA: 0, hansokuB: 0, ...fields,
});
const server = {
  matches: {
    // Cases 1 to 4: raw boards and refetches.
    'Pool A-0': bout('Pool A-0', { scoreVersion: 3 }),
    // The scoring screen closed with taps unsent (D2 (c)).
    'Pool A-1': bout('Pool A-1', { scoreVersion: 5 }),
    // The release (P7): the console stops sending.
    'Pool A-2': bout('Pool A-2', { scoreVersion: 2 }),
    // The console holds a tap and the operator makes no other (D2 (c)).
    'Pool A-3': bout('Pool A-3', { scoreVersion: 4 }),
  },
};
const setServer = (id, fields) => { server.matches[id] = { ...server.matches[id], ...fields }; };

// The console tab's pending-tap listeners (API.subscribePendingTaps), by match.
const pendingListeners = new Map();

const display = propsProbe(() => <div data-testid="display-route" />);
const sse = { emit: null };

const STUBBED_GLOBALS = {
  DisplayRoute: display.Component,
  API: {
    fetchTournament: vi.fn(async () => ({ name: 'T', mode: 'officiated', courts: ['A'] })),
    // The single-court display reads its shiaijo's court feed (bc-slim).
    fetchCourtMatches: vi.fn(async () => [structuredClone(comp(Object.values(server.matches)))]),
    fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
    fetchAnnouncements: vi.fn(async () => []),
    subscribeToEvents: vi.fn((onEvent) => { sse.emit = onEvent; return () => {}; }),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
    // The console tab's outbox, as the kept board's bridge reads it.
    subscribePendingTaps: vi.fn((compId, matchId, fn) => {
      pendingListeners.set(`${compId}/${matchId}`, fn);
      return () => pendingListeners.delete(`${compId}/${matchId}`);
    }),
  },
};

// settle: past the shortest delay the page's list gate draws (Math.random is
// held at 0 while it runs), so a refetch the step asked for has been shown.
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, HELD_PUSH_WAIT_MS + 40)); });

const shown = (id) => {
  const c = (display.props.competitions || []).find((x) => x.id === 'c1');
  return c && (c.poolMatches || []).find((m) => m.id === id);
};
const listReads = () => window.API.fetchCourtMatches.mock.calls.length;

// The console tab's raw channel, for boards posted by hand.
let consoleChannel;
const postBoard = async (result) => {
  await act(async () => {
    consoleChannel.postMessage({
      v: 1, type: 'patch', origin: CONSOLE_TAB, court: 'A', compId: 'c1',
      payload: { result: { court: 'A', ...result }, board: true },
    });
  });
};

// emitAndSettle: a server event on the display's stream, past the delay of
// any read it asks for.
const emitAndSettle = async (event) => {
  const random = vi.spyOn(Math, 'random').mockReturnValue(0);
  try {
    await act(async () => { sse.emit(event); });
    await settle();
  } finally {
    random.mockRestore();
  }
};

// A server push (match_updated) on the display's stream. The court feed holds
// the match, so the copy is applied in place (bc-slim); only a copy that moves
// the match (its status, shiaijo or time) also reads the feed again.
const push = (id) => emitAndSettle({ type: 'match_updated', data: { competitionId: 'c1', result: { ...server.matches[id] } } });

// A court move (schedule_updated): the display reads its court feed again.
const courtMove = () => emitAndSettle({ type: 'schedule_updated', data: {} });

let unmount;
afterAll(() => {
  if (unmount) unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the court display shows the court console\'s unsent taps (bc-dfol)', () => {
  it('keeps them over server copies no newer, until the server answers them or the console is gone', async () => {
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    // The display's 5 s tick and the clock are faked from the start, so the
    // release (P7) is reached without waiting 20 s; every other timer is real.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'], shouldAdvanceTime: true });
    ({ unmount } = await mountApp({ path: '/display?court=A', globals: STUBBED_GLOBALS }));
    consoleChannel = new FakeChannel(CHANNEL);
    expect(shown('Pool A-0'), 'the display read the list').toBeTruthy();
    expect(shown('Pool A-0').scoreVersion).toBe(3);

    // 1. A board marked unsent applies over a newer running copy held: the
    // console's tap is newer than any server copy the display holds.
    await postBoard({ id: 'Pool A-0', status: 'running', ipponsA: ['M'], ipponsB: [], scoreVersion: 2, unsent: true });
    expect(shown('Pool A-0').ipponsA, 'the unsent tap shows over v3').toEqual(['M']);
    expect(shown('Pool A-0').scoreVersion, 'the higher version is kept').toBe(3);
    expect(shown('Pool A-0').followsConsole).toBe(true);
    expect(shown('Pool A-0').unsent, 'the board\'s own mark is not kept').toBeUndefined();

    // A board with no mark, older than the copy held, still changes nothing.
    await postBoard({ id: 'Pool A-2', status: 'running', ipponsA: ['D'], ipponsB: [], scoreVersion: 1 });
    expect(shown('Pool A-2').ipponsA, 'an unmarked older board is dropped').toEqual([]);

    // 2. A server push of the version held is applied in place, reading
    // nothing, and keeps the taps.
    let before = listReads();
    await push('Pool A-0');
    expect(listReads(), 'a score push reads nothing').toBe(before);
    expect(shown('Pool A-0').ipponsA, 'a push no newer keeps the tap').toEqual(['M']);
    expect(shown('Pool A-0').followsConsole).toBe(true);

    // A refetch that answers the version held keeps them too. The same read
    // changes another match, so the refetch is known to have been shown.
    setServer('Pool A-2', { hansokuB: 1 });
    before = listReads();
    await courtMove();
    expect(listReads(), 'the court move read the feed again').toBeGreaterThan(before);
    expect(shown('Pool A-2').hansokuB, 'the refetch was shown').toBe(1);
    expect(shown('Pool A-0').ipponsA, 'a refetch no newer keeps the tap').toEqual(['M']);
    expect(shown('Pool A-0').followsConsole).toBe(true);

    // 3. A newer running push (the console's earlier taps landing while a
    // later one is unsent) is applied in place under the push rule
    // (mergeMatchPatch, data.jsx): the board stays, and the server copy
    // becomes the base the release puts back.
    setServer('Pool A-0', { ipponsA: ['K'], scoreVersion: 4 });
    before = listReads();
    await push('Pool A-0');
    expect(listReads(), 'a score push reads nothing').toBe(before);
    expect(shown('Pool A-0').ipponsA, 'a running push keeps the board').toEqual(['M']);
    expect(shown('Pool A-0').scoreVersion).toBe(4);
    expect(shown('Pool A-0').consoleBase.ipponsA, 'the push is the new base').toEqual(['K']);
    expect(shown('Pool A-0').followsConsole).toBe(true);

    // A refetch that answers a higher version than the one held replaces them.
    setServer('Pool A-0', { ipponsA: ['K'], scoreVersion: 5 });
    before = listReads();
    await courtMove();
    expect(listReads(), 'the court move read the feed again').toBeGreaterThan(before);
    expect(shown('Pool A-0').ipponsA, 'a newer server copy replaces the tap').toEqual(['K']);
    expect(shown('Pool A-0').scoreVersion).toBe(5);
    expect(shown('Pool A-0').followsConsole).toBeUndefined();

    // 4. A finished copy always replaces, even at the version held.
    await postBoard({ id: 'Pool A-0', status: 'running', ipponsA: ['K', 'M'], ipponsB: [], scoreVersion: 5, unsent: true });
    expect(shown('Pool A-0').ipponsA).toEqual(['K', 'M']);
    setServer('Pool A-0', { status: 'completed', winner: 'Aoki', ipponsA: ['K'], scoreVersion: 5 });
    await push('Pool A-0');
    expect(shown('Pool A-0').status, 'a finished copy replaces the board').toBe('completed');
    expect(shown('Pool A-0').ipponsA).toEqual(['K']);
    expect(shown('Pool A-0').followsConsole).toBeUndefined();

    // 5. The scoring screen closed with a tap unsent (D2 (c)): the console
    // tab's bridge keeps the board and rebuilds it from the outbox, no editor.
    vi.resetModules();
    const consoleBridge = await import('../../court_bridge.jsx');
    // That tab's court console runs shiaijo A (bc-dkal): only then does its
    // bridge rebuild a kept board, on a pending-tap change or the display's ask.
    consoleBridge.setCourtAnswerer((court) => court === 'A');
    let board = { match: { ...server.matches['Pool A-1'], compId: 'c1', ipponsA: ['M'] }, unsent: true };
    consoleBridge.keepBoardOverlay('c1', 'Pool A-1', () => board);
    expect(pendingListeners.has('c1/Pool A-1'), 'the kept board follows the outbox').toBe(true);
    // The outbox moves (another tap queued behind it): the board is rebuilt.
    await act(async () => { pendingListeners.get('c1/Pool A-1')(); });
    expect(shown('Pool A-1').ipponsA, 'the unsent tap shows with no editor open').toEqual(['M']);
    expect(shown('Pool A-1').followsConsole).toBe(true);
    // A push for another match, and a refetch no newer, leave the tap.
    await push('Pool A-0');
    expect(shown('Pool A-1').ipponsA, 'a push for another match keeps it').toEqual(['M']);
    await courtMove();
    expect(shown('Pool A-1').ipponsA, 'a refetch no newer keeps it').toEqual(['M']);

    // The tap lands: the answer is the server's copy, which holds it. The
    // display keeps the tap on the screen, and the mark goes.
    setServer('Pool A-1', { ipponsA: ['M'], scoreVersion: 6 });
    board = { match: { ...server.matches['Pool A-1'], compId: 'c1' }, unsent: false };
    await act(async () => { pendingListeners.get('c1/Pool A-1')(); });
    expect(shown('Pool A-1').ipponsA, 'a landed tap stays on the screen').toEqual(['M']);
    expect(shown('Pool A-1').scoreVersion).toBe(6);
    expect(shown('Pool A-1').followsConsole, 'the mark goes once nothing is unsent').toBeUndefined();
    expect(pendingListeners.has('c1/Pool A-1'), 'the kept board is dropped').toBe(false);

    // Another tap, then the server refuses it: it leaves the display.
    board = { match: { ...server.matches['Pool A-1'], compId: 'c1', ipponsA: ['M', 'K'] }, unsent: true };
    consoleBridge.keepBoardOverlay('c1', 'Pool A-1', () => board);
    await act(async () => { pendingListeners.get('c1/Pool A-1')(); });
    expect(shown('Pool A-1').ipponsA).toEqual(['M', 'K']);
    board = { match: { ...server.matches['Pool A-1'], compId: 'c1' }, unsent: false };
    await act(async () => { pendingListeners.get('c1/Pool A-1')(); });
    expect(shown('Pool A-1').ipponsA, 'a refused tap leaves the display').toEqual(['M']);
    expect(shown('Pool A-1').followsConsole).toBeUndefined();

    // 6. The release (P7): boards stop coming (the console is gone, so nothing
    // answers the display's ask). About 20 s on, the display's tick puts the
    // match back to the server copy it held before the first board, and asks
    // the server again.
    consoleBridge.setCourtAnswerer(null);
    await postBoard({ id: 'Pool A-2', status: 'running', ipponsA: ['D'], ipponsB: [], scoreVersion: 2, unsent: true });
    expect(shown('Pool A-2').ipponsA).toEqual(['D']);
    expect(shown('Pool A-2').followsConsole).toBe(true);
    await act(async () => { vi.advanceTimersByTime(10000); });
    expect(shown('Pool A-2').ipponsA, 'still kept 10 s on').toEqual(['D']);
    before = listReads();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      await act(async () => { vi.advanceTimersByTime(15000); });
      await settle();
    } finally {
      random.mockRestore();
    }
    expect(shown('Pool A-2').ipponsA, 'released back to the server copy').toEqual([]);
    expect(shown('Pool A-2').scoreVersion).toBe(2);
    expect(shown('Pool A-2').hansokuB, 'the copy held before the first board').toBe(1);
    expect(shown('Pool A-2').followsConsole).toBeUndefined();
    expect(shown('Pool A-2').consoleBase).toBeUndefined();
    expect(listReads(), 'the release asks the server for the match').toBeGreaterThan(before);

    // 7. A console runs the shiaijo again, holds a tap and the operator taps
    // nothing more: the display asks on its 5 s tick, the console answers and
    // sends the kept board again (bc-dkal), so the display keeps it far past
    // the 20 s a silent console would lose it in, until the tap lands.
    consoleBridge.setCourtAnswerer((court) => court === 'A');
    let heldBoard = { match: { ...server.matches['Pool A-3'], compId: 'c1', ipponsA: ['M'] }, unsent: true };
    consoleBridge.keepBoardOverlay('c1', 'Pool A-3', () => heldBoard);
    await act(async () => { pendingListeners.get('c1/Pool A-3')(); });
    expect(shown('Pool A-3').ipponsA).toEqual(['M']);
    for (let seconds = 0; seconds < 90; seconds += 5) {
      await act(async () => { vi.advanceTimersByTime(5000); });
    }
    expect(shown('Pool A-3').ipponsA, 'still on the display 90 s on').toEqual(['M']);
    expect(shown('Pool A-3').followsConsole).toBe(true);
    // The tap lands: the kept board is dropped, so an ask sends it no more.
    setServer('Pool A-3', { ipponsA: ['M'], scoreVersion: 5 });
    heldBoard = { match: { ...server.matches['Pool A-3'], compId: 'c1' }, unsent: false };
    await act(async () => { pendingListeners.get('c1/Pool A-3')(); });
    expect(shown('Pool A-3').followsConsole).toBeUndefined();
    expect(shown('Pool A-3').ipponsA).toEqual(['M']);
    expect(pendingListeners.has('c1/Pool A-3')).toBe(false);
  });
});
