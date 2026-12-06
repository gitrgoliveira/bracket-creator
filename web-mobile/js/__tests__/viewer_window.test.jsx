// bc-slim P3.1: the public home reads the window (GET /api/viewer/window), and
// viewer_window.jsx is the one owner of that read's life: a score tap is
// applied in place with no request (FR10), a burst of status changes is one
// refetch and an older answer is never shown (FR11), a push for a match the
// window does not hold changes and fetches nothing unless the push states its
// status (FR13), and with no answer for 18 minutes the window is read again (FR12).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    createSlimRead, slimReadAction, patchHeldList, slimListKind, readListOfKind,
    useWantFullList, useFullListWanted, WINDOW_REFRESH_MS, LIST_WINDOW, LIST_AGGREGATE,
} from '../viewer_window.jsx';
import { fetchViewerWindow } from '../api_client_requests.jsx';
// The outbox family's late calls (normalizeViewerCompItem asks one) are
// provided once api_client.jsx has loaded, as on the page.
import '../api_client.jsx';
import { HELD_PUSH_WAIT_MS } from '../refetch_gate.jsx';
import { noteReadSeq, readSeqOf, EVENT_SEQ_HEADER } from '../read_seq.jsx';
import { matchInComp } from '../patch.jsx';
import { makeReactive } from './helpers/reactive_react.js';

const resWithSeq = (seq) => ({ headers: { get: (name) => (name === EVENT_SEQ_HEADER && seq != null ? String(seq) : null) } });
const answerAt = (seq, list) => noteReadSeq(list, resWithSeq(seq));

const match = (id, over = {}) => ({
    id, court: 'A', status: 'scheduled', scheduledAt: '10:00',
    sideA: { id: 'p1', name: 'Ann' }, sideB: { id: 'p2', name: 'Bea' },
    ipponsA: [], ipponsB: [], modifiedAt: 1000, scoreVersion: 1, ...over,
});

const windowList = () => [{
    id: 'c1', name: 'Open', players: [],
    poolMatches: [
        match('Pool A-1', { status: 'running' }),
        match('Pool A-2'),
        match('Pool A-3', { court: 'B', status: 'running' }),
    ],
    bracket: null,
}];

const pushOf = (seq, result, competitionId = 'c1') => ({ type: 'match_updated', seq, data: { competitionId, result } });

// harness: a slim read over a fake clock (vi.useFakeTimers), its fetch a
// promise the test answers, so a test sees each request and decides what it
// answers.
function harness({ refreshMs = WINDOW_REFRESH_MS, court = null } = {}) {
    const sent = [];
    const shown = [];
    const slim = createSlimRead({
        schedule: (run, ms) => setTimeout(run, ms),
        fetch: () => new Promise((resolve) => sent.push(resolve)),
        take: () => (value) => { shown.push(value); return true; },
        maxDelayMs: 2000,
        random: () => 0,
        refreshMs,
        court,
    });
    return { slim, sent, shown };
}

describe('the window read (viewer_window.jsx)', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it('applies a score tap in place and makes no request', async () => {
        const { slim, sent } = harness();
        slim.seed(10);
        const held = windowList();
        const tap = pushOf(11, match('Pool A-1', { status: 'running', ipponsA: ['M'], modifiedAt: 2000, scoreVersion: 2 }));
        const action = slim.onEvent(tap, held);
        expect(action).toEqual({ apply: true, refetch: false });
        const next = patchHeldList(held, tap);
        expect(next).not.toBe(held);
        expect(matchInComp(next[0], 'Pool A-1').modifiedAt).toBe(2000);
        await vi.advanceTimersByTimeAsync(5000);
        expect(sent).toHaveLength(0);
        slim.dispose();
    });

    it('refetches once for a burst of finishes', async () => {
        const { slim, sent } = harness();
        slim.seed(10);
        const held = windowList();
        slim.onEvent(pushOf(11, match('Pool A-1', { status: 'completed', winner: 'Ann' })), held);
        slim.onEvent(pushOf(12, match('Pool A-3', { court: 'B', status: 'completed', winner: 'Bea' })), held);
        slim.onEvent(pushOf(13, match('Pool A-2', { status: 'running' })), held);
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(sent).toHaveLength(1);
        slim.dispose();
    });

    it('never shows an answer older than one already shown', async () => {
        const { slim, sent, shown } = harness();
        slim.applied(20);
        // A push asks for a read; its answer was built before the one shown.
        slim.onEvent(pushOf(21, match('Pool A-1', { status: 'completed' })), windowList());
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(sent).toHaveLength(1);
        sent[0](answerAt(15, windowList()));
        await vi.advanceTimersByTimeAsync(0);
        expect(shown).toHaveLength(0);
        expect(slim.appliedSeq()).toBe(20);
        slim.dispose();
    });

    it('reads again at 18 minutes with no answer, and not before', async () => {
        const { slim, sent } = harness();
        slim.seed(10);
        await vi.advanceTimersByTimeAsync(WINDOW_REFRESH_MS - 1);
        expect(sent).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1 + HELD_PUSH_WAIT_MS + 2000);
        expect(sent).toHaveLength(1);
        slim.dispose();
    });

    it('keeps reading on its 18 minute tick after a read failed', async () => {
        let asked = 0;
        const slim = createSlimRead({
            schedule: (run, ms) => setTimeout(run, ms),
            fetch: () => { asked += 1; return Promise.reject(new Error('offline')); },
            take: () => (value) => value,
            maxDelayMs: 2000,
            random: () => 0,
            refreshMs: WINDOW_REFRESH_MS,
            onError: () => {},
        });
        slim.seed(10);
        await vi.advanceTimersByTimeAsync(WINDOW_REFRESH_MS + HELD_PUSH_WAIT_MS + 20000);
        const afterFirstTick = asked;
        expect(afterFirstTick).toBeGreaterThan(0);
        await vi.advanceTimersByTimeAsync(WINDOW_REFRESH_MS + HELD_PUSH_WAIT_MS + 20000);
        expect(asked).toBeGreaterThan(afterFirstTick);
        slim.dispose();
    });

    it('counts the 18 minutes from the last answer shown', async () => {
        const { slim, sent } = harness();
        slim.seed(10);
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        slim.onEvent(pushOf(11, match('Pool A-1', { status: 'completed' })), windowList());
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(sent).toHaveLength(1);
        sent[0](answerAt(11, windowList()));
        await vi.advanceTimersByTimeAsync(0);
        // 18 minutes from the start have passed; 18 from the answer have not.
        await vi.advanceTimersByTimeAsync(WINDOW_REFRESH_MS - 60 * 1000);
        expect(sent).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(60 * 1000 + HELD_PUSH_WAIT_MS + 2000);
        expect(sent).toHaveLength(2);
        slim.dispose();
    });

    it('changes and fetches nothing for a score event outside the window', async () => {
        const { slim, sent } = harness();
        slim.seed(10);
        const held = windowList();
        // A status-less partial push on a match the window does not hold.
        const partial = match('Pool B-9', { ipponsA: ['K'], modifiedAt: 3000 });
        delete partial.status;
        const outside = pushOf(11, partial);
        expect(slim.onEvent(outside, held)).toEqual({ apply: false, refetch: false });
        expect(patchHeldList(held, outside)).toBe(held);
        // And a status-less push in a competition the window holds nothing of.
        const otherPartial = match('Pool A-1');
        delete otherPartial.status;
        const otherComp = pushOf(12, otherPartial, 'c9');
        expect(slim.onEvent(otherComp, held)).toEqual({ apply: false, refetch: false });
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(sent).toHaveLength(0);
        slim.dispose();
    });

    it('refetches for a match started outside the window', async () => {
        const { slim, sent } = harness();
        slim.seed(10);
        const started = pushOf(11, match('Pool B-9', { status: 'running' }));
        expect(slim.onEvent(started, windowList())).toEqual({ apply: false, refetch: true });
        await vi.advanceTimersByTimeAsync(HELD_PUSH_WAIT_MS + 2000);
        expect(sent).toHaveLength(1);
        slim.dispose();
    });

    it('refetches for a push naming no match and for a draw or schedule change', () => {
        const held = windowList();
        expect(slimReadAction({ type: 'match_updated', seq: 3, data: { competitionId: 'c1' } }, held)).toEqual({ apply: false, refetch: true });
        expect(slimReadAction({ type: 'schedule_updated', seq: 4, data: {} }, held)).toEqual({ apply: false, refetch: true });
        expect(slimReadAction({ type: 'draw_generated', seq: 5, data: { competitionId: 'c1' } }, held)).toEqual({ apply: false, refetch: true });
        expect(slimReadAction({ type: 'announcement', seq: 6, data: [] }, held)).toEqual({ apply: false, refetch: false });
    });

    it('refetches the window for an unheld completed match, while a court feed ignores another court', () => {
        const held = windowList();
        expect(slimReadAction(pushOf(11, match('Pool B-9', { status: 'completed' })), held)).toEqual({ apply: false, refetch: true });
        expect(slimReadAction(pushOf(11, match('Pool B-9', { court: 'B', status: 'completed' })), held, { court: 'A' })).toEqual({ apply: false, refetch: false });
    });

    it('refetches the window for an unheld match reopened to waiting', () => {
        const held = windowList();
        expect(slimReadAction(pushOf(11, match('Pool B-9', { status: 'scheduled' })), held)).toEqual({ apply: false, refetch: true });
        expect(slimReadAction(pushOf(11, match('Pool B-9', { court: 'A', status: 'scheduled' })), held, { court: 'A' })).toEqual({ apply: false, refetch: true });
        expect(slimReadAction(pushOf(11, match('Pool B-9', { court: 'B', status: 'scheduled' })), held, { court: 'A' })).toEqual({ apply: false, refetch: false });
    });

    it('keeps the server\'s queue numbers on a slim list, and restamps the whole one', () => {
        const held = () => [{
            ...windowList()[0],
            poolMatches: [
                match('Pool A-1', { queuePosition: 4 }),
                match('Pool A-2', { queuePosition: 5 }),
            ],
        }];
        const done = pushOf(11, match('Pool A-1', { status: 'completed', modifiedAt: 2500, scoreVersion: 3 }));
        const slim = patchHeldList(held(), done);
        expect(matchInComp(slim[0], 'Pool A-1').status).toBe('completed');
        // The match ahead left the court's queue, so the held one moves up one
        // from the SERVER's number; the other matches ahead (not held) still count.
        expect(matchInComp(slim[0], 'Pool A-2').queuePosition).toBe(4);
        const whole = patchHeldList(held(), done, { full: true });
        expect(matchInComp(whole[0], 'Pool A-2').queuePosition).toBe(1);
    });

    it('patches a follower\'s aggregate and the window with the same event', () => {
        const win = windowList();
        const aggregate = [{ ...windowList()[0], poolMatches: [...windowList()[0].poolMatches, match('Pool A-9')] }];
        const tap = pushOf(11, match('Pool A-1', { status: 'running', ipponsB: ['D'], modifiedAt: 2500, scoreVersion: 3 }));
        const nextWin = patchHeldList(win, tap);
        const nextAll = patchHeldList(aggregate, tap);
        expect(matchInComp(nextWin[0], 'Pool A-1').modifiedAt).toBe(2500);
        expect(matchInComp(nextAll[0], 'Pool A-1').modifiedAt).toBe(2500);
        expect(matchInComp(nextAll[0], 'Pool A-9')).toBeTruthy();
    });
});

describe('which list a page reads (slimListKind)', () => {
    it('reads the window on the public home and the whole tournament elsewhere', () => {
        expect(slimListKind({ mode: 'viewer', viewerScreen: 'home', viewerCompId: null })).toBe(LIST_WINDOW);
        expect(slimListKind({ mode: 'viewer', viewerScreen: 'schedule', viewerCompId: null })).toBe(LIST_AGGREGATE);
        expect(slimListKind({ mode: 'viewer', viewerScreen: 'results', viewerCompId: null })).toBe(LIST_AGGREGATE);
        expect(slimListKind({ mode: 'viewer', viewerScreen: 'home', viewerCompId: 'c1' })).toBe(LIST_AGGREGATE);
        expect(slimListKind({ mode: 'admin', viewerScreen: 'home', viewerCompId: null })).toBe(LIST_AGGREGATE);
    });

    it('sends the window read alone for the window', () => {
        const api = { fetchCompetitions: vi.fn(), fetchCourtMatches: vi.fn() };
        const readWindow = vi.fn(() => 'window');
        expect(readListOfKind(LIST_WINDOW, { api, readWindow })).toBe('window');
        expect(api.fetchCompetitions).not.toHaveBeenCalled();
        expect(api.fetchCourtMatches).not.toHaveBeenCalled();
    });
});

describe('fetchViewerWindow', () => {
    afterEach(() => { vi.unstubAllGlobals(); });

    it('answers the normalized competitions with the answer\'s seq and counts', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            status: 200,
            headers: { get: (name) => (name === EVENT_SEQ_HEADER ? '42' : null) },
            json: async () => ({ competitions: [{ config: { id: 'c1', name: 'Open', players: [] }, poolMatches: [], matchCounts: { done: 8, total: 36 }, playerCount: 20 }] }),
            text: async () => '',
        })));
        const comps = await fetchViewerWindow();
        expect(global.fetch.mock.calls[0][0]).toBe('/api/viewer/window');
        expect(readSeqOf(comps)).toBe(42);
        expect(comps[0].id).toBe('c1');
        expect(comps[0].matchCounts).toEqual({ done: 8, total: 36 });
        expect(comps[0].playerCount).toBe(20);
    });

    it('refuses an unreadable answer rather than showing no competition', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true, status: 200, headers: { get: () => null }, json: async () => ({}), text: async () => '',
        })));
        await expect(fetchViewerWindow()).rejects.toThrow(/unreadable/);
    });
});

describe('the whole tournament beside the window (useWantFullList)', () => {
    let runtime;
    const realReact = global.React;
    afterEach(() => {
        if (runtime) runtime.unmount();
        global.React = realReact;
    });

    it('is wanted while a screen on the home asks for it', () => {
        runtime = makeReactive();
        global.React = runtime.React;
        let wanted = null;
        function Probe({ active }) {
            useWantFullList(active);
            wanted = useFullListWanted();
            return null;
        }
        runtime.mount(Probe, { active: false });
        expect(wanted).toBe(false);
        runtime.updateProps({ active: true });
        expect(wanted).toBe(true);
        runtime.updateProps({ active: false });
        expect(wanted).toBe(false);
    });
});
