// bc-slim P3.1 (decision D1): the single-court display keeps its board and
// loads only its own shiaijo, through the existing court feed (GET
// /api/viewer/court/:court/matches), never the whole tournament nor, while it
// has a match to show, the window. viewer_window.jsx keeps the feed live: a
// score tap is applied in place, a burst of finishes or a court move is one
// refetch, and the feed never refreshes on time (it holds its whole shiaijo).
// While the board has no match to show it reads the window, only for its line
// naming the other shiaijo still playing.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    createSlimRead, slimListKind, readListOfKind, courtOfListKind, useLiveWindow, patchHeldList,
    WINDOW_REFRESH_MS, LIST_AGGREGATE,
} from '../viewer_window.jsx';
import { TvDisplay } from '../display_scoreboard.jsx';
import { HELD_PUSH_WAIT_MS } from '../refetch_gate.jsx';
import { matchInComp } from '../patch.jsx';
import { findAll } from './helpers/vdom.js';
import { makeReactive } from './helpers/reactive_react.js';

const match = (id, over = {}) => ({
    id, court: 'A', status: 'scheduled', scheduledAt: '10:00',
    sideA: { id: 'p1', name: 'Ann' }, sideB: { id: 'p2', name: 'Bea' },
    ipponsA: [], ipponsB: [], modifiedAt: 1000, scoreVersion: 1, ...over,
});

// The court feed of shiaijo A: its competition whole, a match on B included.
const feed = () => [{
    id: 'c1', name: 'Open', kind: 'individual', teamSize: 0, players: [],
    poolMatches: [
        match('Pool A-1', { status: 'running' }),
        match('Pool A-2'),
        match('Pool A-3', { court: 'B', status: 'running' }),
    ],
    bracket: null,
}];

const pushOf = (seq, result, competitionId = 'c1') => ({ type: 'match_updated', seq, data: { competitionId, result } });

function courtHarness(court = 'A') {
    const sent = [];
    const slim = createSlimRead({
        schedule: (run, ms) => setTimeout(run, ms),
        fetch: () => new Promise((resolve) => sent.push(resolve)),
        take: () => () => true,
        maxDelayMs: 2000,
        random: () => 0,
        refreshMs: null,
        court,
    });
    return { slim, sent };
}

describe('the single-court display reads its own shiaijo', () => {
    it('reads the court feed, never the whole tournament or the window', async () => {
        const kind = slimListKind({ mode: 'display', displayCourt: 'A', displayOverlay: false });
        expect(courtOfListKind(kind)).toBe('A');
        const api = { fetchCompetitions: vi.fn(), fetchCourtMatches: vi.fn(() => 'feed') };
        const readWindow = vi.fn();
        await expect(readListOfKind(kind, { api, readWindow })).resolves.toBe('feed');
        expect(api.fetchCourtMatches).toHaveBeenCalledWith('A');
        expect(api.fetchCompetitions).not.toHaveBeenCalled();
        expect(readWindow).not.toHaveBeenCalled();
    });

    it('treats a 404 court feed as an answered empty feed', async () => {
        const kind = slimListKind({ mode: 'display', displayCourt: 'C', displayOverlay: false });
        const err = Object.assign(new Error('court_not_found'), { status: 404 });
        const api = { fetchCompetitions: vi.fn(), fetchCourtMatches: vi.fn(() => Promise.reject(err)) };
        await expect(readListOfKind(kind, { api, readWindow: vi.fn() })).resolves.toEqual([]);
    });

    it('still rejects when the court feed fails with 500', async () => {
        const kind = slimListKind({ mode: 'display', displayCourt: 'C', displayOverlay: false });
        const err = Object.assign(new Error('server error'), { status: 500 });
        const api = { fetchCompetitions: vi.fn(), fetchCourtMatches: vi.fn(() => Promise.reject(err)) };
        await expect(readListOfKind(kind, { api, readWindow: vi.fn() })).rejects.toBe(err);
    });

    it('keeps the whole tournament for the lobby and the overlay', () => {
        expect(slimListKind({ mode: 'display', displayCourt: 'ALL', displayOverlay: false })).toBe(LIST_AGGREGATE);
        expect(slimListKind({ mode: 'display', displayCourt: 'A', displayOverlay: true })).toBe(LIST_AGGREGATE);
    });
});

describe('the court feed stays live', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('applies a score tap in place and makes no request', async () => {
        const { slim, sent } = courtHarness();
        slim.seed(10);
        const held = feed();
        const tap = pushOf(11, match('Pool A-1', { status: 'running', ipponsA: ['M'], modifiedAt: 2000, scoreVersion: 2 }));
        expect(slim.onEvent(tap, held)).toEqual({ apply: true, refetch: false });
        expect(matchInComp(patchHeldList(held, tap)[0], 'Pool A-1').modifiedAt).toBe(2000);
        await vi.advanceTimersByTimeAsync(5000);
        expect(sent).toHaveLength(0);
        slim.dispose();
    });

    it('refetches once for a burst of finishes', async () => {
        const { slim, sent } = courtHarness();
        slim.seed(10);
        const held = feed();
        slim.onEvent(pushOf(11, match('Pool A-1', { status: 'completed' })), held);
        slim.onEvent(pushOf(12, match('Pool A-2', { status: 'running' })), held);
        slim.onEvent(pushOf(13, match('Pool A-3', { court: 'B', status: 'completed' })), held);
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(sent).toHaveLength(1);
        slim.dispose();
    });

    it('refetches for a court move, and for a match moved onto this shiaijo', async () => {
        const { slim, sent } = courtHarness();
        slim.seed(10);
        const held = feed();
        expect(slim.onEvent(pushOf(11, match('Pool A-2', { court: 'C' })), held)).toEqual({ apply: true, refetch: true });
        expect(slim.onEvent(pushOf(12, match('Pool Z-1', { court: 'A' }), 'c7'), held)).toEqual({ apply: false, refetch: true });
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(sent).toHaveLength(1);
        slim.dispose();
    });

    it('changes nothing for a score on another shiaijo it does not hold', () => {
        const held = feed();
        const elsewhere = pushOf(11, match('Pool Z-1', { court: 'D', status: 'running', ipponsA: ['K'] }), 'c7');
        const { slim } = courtHarness();
        expect(slim.onEvent(elsewhere, held)).toEqual({ apply: false, refetch: false });
        expect(patchHeldList(held, elsewhere)).toBe(held);
        slim.dispose();
    });

    it('never refreshes on time', async () => {
        const { slim, sent } = courtHarness();
        slim.seed(10);
        await vi.advanceTimersByTimeAsync(3 * WINDOW_REFRESH_MS);
        expect(sent).toHaveLength(0);
        slim.dispose();
    });
});

describe('the board and the other shiaijo', () => {
    let reported;
    const onBoardEmpty = (e) => reported.push(e);
    // The stub React records effects (vitest.setup.js): run the board's report,
    // the one effect keyed on the onBoardEmpty it was handed.
    const runReport = () => React.useEffect.mock.calls
        .filter(([, deps]) => Array.isArray(deps) && deps.includes(onBoardEmpty))
        .forEach(([fn]) => fn());
    beforeEach(() => {
        reported = [];
        React.useEffect.mockClear();
        window.renderQR = () => {};
    });
    afterEach(() => {
        delete window.renderQR;
    });
    const tournament = { name: 'Cup', courts: ['A', 'B', 'C'] };

    it('reports a board with a match to show as not empty', () => {
        TvDisplay({ court: 'A', tournament, competitions: feed(), feedAnswered: true, onBoardEmpty });
        runReport();
        expect(reported).toEqual([false]);
    });

    it('shows an answered empty feed as an empty board, not as loading', () => {
        const tree = TvDisplay({ court: 'A', tournament, competitions: [], feedAnswered: true, onBoardEmpty });
        runReport();
        expect(JSON.stringify(tree)).not.toContain('Loading');
        expect(findAll(tree, (n) => n?.props?.['data-testid'] === 'display-no-matches')).toHaveLength(1);
        expect(reported).toEqual([true]);
    });

    it('still reads an unanswered empty list as loading, and reports no empty board', () => {
        const tree = TvDisplay({ court: 'A', tournament, competitions: [], onBoardEmpty });
        runReport();
        expect(JSON.stringify(tree)).toContain('Loading');
        expect(reported).toEqual([false]);
    });

    it('lists the other shiaijo still playing from the window', () => {
        const done = [{ ...feed()[0], poolMatches: [match('Pool A-1', { status: 'completed' })] }];
        const windowList = [{ id: 'c2', name: 'Teams', players: [], poolMatches: [match('Pool B-1', { court: 'C', status: 'running' })], bracket: null }];
        const tree = TvDisplay({ court: 'A', tournament, competitions: done, feedAnswered: true, otherCourtsCompetitions: windowList });
        const strip = findAll(tree, (n) => n?.props?.['data-testid'] === 'tvd-active-courts');
        expect(strip).toHaveLength(1);
        const courts = findAll(strip[0], (n) => n?.props?.['data-court']).map((n) => n.props['data-court']);
        expect(courts).toEqual(['C']);
    });
});

describe('the empty board reads the window (useLiveWindow)', () => {
    let runtime;
    let handler;
    let onStatus;
    const realReact = global.React;
    beforeEach(() => {
        vi.useFakeTimers();
        handler = null;
        onStatus = null;
        window.API = {
            subscribeToEvents: (fn, statusFn) => {
                handler = fn;
                onStatus = statusFn;
                return () => { handler = null; onStatus = null; };
            },
        };
    });
    afterEach(() => {
        if (runtime) runtime.unmount();
        global.React = realReact;
        delete window.API;
        vi.useRealTimers();
    });

    it('requests nothing while the board has a match to show', async () => {
        runtime = makeReactive();
        global.React = runtime.React;
        const read = vi.fn();
        function Probe({ active }) { return useLiveWindow(active, read); }
        runtime.mount(Probe, { active: false });
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(read).not.toHaveBeenCalled();
        expect(handler).toBeNull();
    });

    it('requests the window once the board is empty and keeps it live without asking again for a score', async () => {
        runtime = makeReactive();
        global.React = runtime.React;
        const windowList = [{ id: 'c2', name: 'Teams', players: [], poolMatches: [match('Pool B-1', { court: 'C', status: 'running' })], bracket: null }];
        const read = vi.fn(async () => windowList);
        let shown = null;
        function Probe({ active }) { shown = useLiveWindow(active, read); return null; }
        runtime.mount(Probe, { active: true });
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(read).toHaveBeenCalledTimes(1);
        expect(shown).toHaveLength(1);
        handler(pushOf(5, match('Pool B-1', { court: 'C', status: 'running', ipponsA: ['M'], modifiedAt: 2000, scoreVersion: 2 }), 'c2'));
        expect(matchInComp(shown[0], 'Pool B-1').modifiedAt).toBe(2000);
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(read).toHaveBeenCalledTimes(1);
        runtime.updateProps({ active: false });
        expect(shown).toBeNull();
        expect(handler).toBeNull();
    });

    it('reads the window again on an open that follows a stream error, not on the first open', async () => {
        runtime = makeReactive();
        global.React = runtime.React;
        const windowList = [{ id: 'c2', name: 'Teams', players: [], poolMatches: [], bracket: null }];
        const read = vi.fn(async () => windowList);
        function Probe({ active }) { useLiveWindow(active, read); return null; }
        runtime.mount(Probe, { active: true });
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(read).toHaveBeenCalledTimes(1);

        onStatus('open');
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(read).toHaveBeenCalledTimes(1);

        onStatus('error');
        onStatus('open');
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(read).toHaveBeenCalledTimes(2);
    });

    it('reads the window again on an open that follows coming back online', async () => {
        runtime = makeReactive();
        global.React = runtime.React;
        const windowList = [{ id: 'c2', name: 'Teams', players: [], poolMatches: [], bracket: null }];
        const read = vi.fn(async () => windowList);
        function Probe({ active }) { useLiveWindow(active, read); return null; }
        runtime.mount(Probe, { active: true });
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(read).toHaveBeenCalledTimes(1);

        window.dispatchEvent(new Event('online'));
        onStatus('open');
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(read).toHaveBeenCalledTimes(2);

        runtime.updateProps({ active: false });
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(read).toHaveBeenCalledTimes(2);
    });
});
