// bc-mrgc phase 3 (operator ruling 2026-10-03: "Nothing should be dropped.
// All events must be ordered."): the offline queue keeps, per match, a list
// of pending writes. A later running write never replaces a queued Finish or
// a decision, a decision and a score for the same match are two entries, and
// a flush pass sends the entries in the order of the stamps they carry. Since
// bc-evts (F1) every write is an outbox entry, a running one included, and a
// match's entries go strictly in order: one that keeps failing holds back the
// writes made after it for that match, and other matches still flow. A
// queue persisted by the previous build (one entry per match, keyed by the
// match itself) loads and replays as it is.
//
// Setup mirrors sync_queue.test.jsx (functional localStorage, EventSource
// stub, every fetch mock wrapped so the background clock poll never reaches it).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// bc-dclk FR15: the outbox and every per-device record are kept per
// tournament, and the page learns which one is open before they load
// (app.jsx, from auth-config). Every fresh copy of tournament_scope.jsx
// knows this test tournament at once.
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

let mod;
let API;
let _origFetch;
let _origEventSource;
let _origLocalStorage;
let _lsStore;

beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    _origEventSource = global.EventSource;
    global.EventSource = class FakeES { constructor() { this.close = () => {}; } };
    global.EventSource.OPEN = 1;
    _origFetch = global.fetch;
    _origLocalStorage = global.localStorage;
    _lsStore = {};
    global.localStorage = {
        getItem: (k) => (k in _lsStore ? _lsStore[k] : null),
        setItem: (k, v) => { _lsStore[k] = String(v); },
        removeItem: (k) => { delete _lsStore[k]; },
        clear: () => { _lsStore = {}; },
    };
    mod = await import('../api_client.jsx');
    API = mod.API;
});

afterEach(() => {
    // Quiesce this test's module instance BEFORE the real timers come back, as
    // sync_queue.test.jsx does. A test that ends with writes queued and a flush
    // still out (the storage-full test: setItem throws, the server is offline)
    // leaves that flush running: its continuation schedules the backoff retry
    // with a REAL setTimeout, and a moment later _persistQueue merges its
    // m1, m2, m3 into the next test's fresh localStorage. Under load that landed
    // in "a write that leaves the queue" ([m1, m2, m1, m2, m3]). clearQueue
    // empties the queue and cancels the flush (_queueGen) and its timers.
    if (API && typeof API.clearQueue === 'function') API.clearQueue();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.resetModules();
    global.fetch = _origFetch;
    if (_origEventSource === undefined) delete global.EventSource;
    else global.EventSource = _origEventSource;
    if (_origLocalStorage === undefined) delete global.localStorage;
    else global.localStorage = _origLocalStorage;
});

async function flushMicrotasks() {
    for (let i = 0; i < 12; i++) await Promise.resolve();
}
async function tick(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    await flushMicrotasks();
}

const isClockPoll = (url) => String(url).includes('/api/time');

// A server: `online()` decides whether a send fails; every write that reaches
// it is recorded (path + body), in order.
function server({ answer = () => ({}), status = () => 200 } = {}) {
    const sent = [];
    let up = false;
    global.fetch = vi.fn((url, opts) => {
        if (isClockPoll(url)) return Promise.reject(new TypeError('clock poll: not part of this test'));
        if (!up) return Promise.reject(new TypeError('offline'));
        const body = JSON.parse(opts.body);
        sent.push({ url: String(url), body });
        const code = status(String(url), body);
        return Promise.resolve({
            ok: code >= 200 && code < 300, status: code,
            json: () => Promise.resolve(answer(String(url), body)),
        });
    });
    return { sent, online: () => { up = true; window.dispatchEvent(new Event('online')); }, offline: () => { up = false; } };
}

const storedEntries = () => JSON.parse(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`) || '[]');

// Let a flush pass started while offline end (its sends fail at once), so
// the pass `online()` starts holds every queued entry, in replay order.
const settleOfflinePass = async () => { for (let i = 0; i < 4; i++) await tick(0); };

describe('a later running write never replaces a queued Finish', () => {
    it('keeps the Finish and sends both, the Finish first', async () => {
        const s = server();
        // Finish made offline: queued.
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A', ipponsA: ['M', 'K'] }, 'pw', null);
        expect(API.hasPendingTerminalWrite('c1', 'm1')).toBe(true);
        vi.advanceTimersByTime(1000);
        // The editor stayed open (queued keeps it open) and the operator
        // tapped again: a running write, made after the Finish.
        const res = await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M', 'K'], ipponsB: ['D'] }, 'pw', null);
        expect(res.pending).toBe(true); // the outbox's (bc-evts), after the Finish
        expect(API.hasPendingTerminalWrite('c1', 'm1')).toBe(true); // the Finish is still queued
        expect(storedEntries()).toHaveLength(2);

        await settleOfflinePass();
        s.online();
        await tick(50);
        expect(s.sent.map((w) => w.body.status)).toEqual(['completed', 'running']);
        expect(s.sent[0].body.winner).toBe('A');
        expect(API.hasPendingTerminalWrite('c1', 'm1')).toBe(false);
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
    });

    // bc-evts F1 (reversing bc-mrgc C2): a match's writes go strictly in
    // order, so a Finish that keeps failing holds back the writes made after
    // it for THAT match; other matches still flow.
    it('a Finish that keeps failing holds back its match\'s later writes, not other matches\'', async () => {
        const s = server({ status: (url, body) => (url.includes('/m1/') && body.status === 'completed' ? 503 : 200) });
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A' }, 'pw', null);
        vi.advanceTimersByTime(1000);
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        const other = await API.recordScore('c1', 'm2', { status: 'completed', winner: 'A' }, 'pw', null);
        await settleOfflinePass();
        s.online();
        await tick(50);
        // The Finish was refused with a retryable 503 and stays queued; the
        // running write made after it waits behind it; m2's Finish lands.
        expect(s.sent.filter((w) => w.url.includes('/m1/')).map((w) => w.body.status)).toEqual(['completed']);
        expect(storedEntries().map(([, d]) => d.payload.status)).toEqual(['completed', 'running']);
        await expect(other.settled).resolves.toEqual({});
    });

    it('with a Finish stuck on the server, a decision for the match waits behind it; another match\'s write goes', async () => {
        const s = server({ status: (url, body) => (body.status === 'completed' ? 500 : 200) });
        s.online();
        await flushMicrotasks();
        const finish = await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A' }, 'pw', null);
        expect(finish.pending).toBe(true);
        await tick(50);
        const before = s.sent.length;
        // A RUNNING write is the outbox's too (bc-evts, the governing rule), so
        // it waits behind the Finish like the decision does.
        const running = await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        const decision = await API.recordDecision('c1', 'm1', { decision: 'kiken-voluntary', decisionBy: 'aka' }, 'pw');
        const m2Write = await API.recordDecision('c1', 'm2', { decision: 'fusensho', decisionBy: 'A' }, 'pw');
        expect(running.pending).toBe(true);
        expect(decision.pending).toBe(true);
        await expect(m2Write.settled).resolves.toEqual({});
        const after = s.sent.slice(before).map((w) => w.url.split('/').slice(-2).join('/') + (w.body.status ? `:${w.body.status}` : ''));
        expect(after).toContain('m2/decision');
        expect(after).not.toContain('m1/score:running');
        expect(after).not.toContain('m1/decision');
        // The stuck Finish and the writes behind it are still queued, in order.
        expect(storedEntries().map(([, d]) => d.kind + (d.payload.status ? `:${d.payload.status}` : ''))).toEqual(['score:completed', 'score:running', 'decision']);
    });

    it('Retry on a stuck Finish restates the queued one, sends it at once and, when it now lands, clears it', async () => {
        let refuse = true;
        const s = server({ status: (url, body) => (body.status === 'completed' && refuse ? 503 : 200) });
        s.online();
        await flushMicrotasks();
        const finish = { status: 'completed', winner: 'A', ipponsA: ['M', 'K'] };
        await API.recordScore('c1', 'm1', { ...finish }, 'pw', null);
        await tick(50);
        expect(storedEntries()).toHaveLength(1);
        refuse = false;
        const before = s.sent.length;
        vi.advanceTimersByTime(10);
        const res = await API.recordScore('c1', 'm1', { ...finish }, 'pw', null);
        // It takes the place of the copy it restates and goes now, not on the
        // backoff timer.
        expect(storedEntries()).toHaveLength(1);
        await res.settled;
        expect(s.sent.length).toBe(before + 1);
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
        expect(API.hasPendingTerminalWrite('c1', 'm1')).toBe(false);
    });

    it('running writes still coalesce with the running write queued just before them, never across the Finish', async () => {
        const s = server();
        // Each offline send (and each backoff retry the clock moving sets off)
        // fails at once (settleOfflinePass), so the entry is no longer out when
        // the next write comes: one already being sent is never replaced
        // (bc-evts).
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        await settleOfflinePass();
        vi.advanceTimersByTime(1000);
        await settleOfflinePass();
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M', 'K'] }, 'pw', null);
        await settleOfflinePass();
        expect(storedEntries()).toHaveLength(1);
        vi.advanceTimersByTime(1000);
        await settleOfflinePass();
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A', ipponsA: ['M', 'K'] }, 'pw', null);
        await settleOfflinePass();
        // A Finish takes the place of the running write it follows (it carries
        // the later state and claims its groups), as it always did.
        expect(storedEntries()).toHaveLength(1);
        vi.advanceTimersByTime(1000);
        await settleOfflinePass();
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M', 'K'], ipponsB: ['D'] }, 'pw', null);
        await settleOfflinePass();
        vi.advanceTimersByTime(1000);
        await settleOfflinePass();
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M', 'K'], ipponsB: ['D', 'K'] }, 'pw', null);
        // The two running writes after the Finish fold into one; the Finish
        // stays its own entry.
        expect(storedEntries()).toHaveLength(2);
        await settleOfflinePass();
        s.online();
        await tick(50);
        expect(s.sent.map((w) => w.body.status)).toEqual(['completed', 'running']);
        expect(s.sent[1].body.ipponsB).toEqual(['D', 'K']);
    });
});

describe('the editor\'s Retry of a queued Finish', () => {
    it('re-sending the queued Finish restates it: still one entry, one send', async () => {
        const s = server();
        const finish = { status: 'completed', winner: 'A', ipponsA: ['M', 'K'] };
        await API.recordScore('c1', 'm1', { ...finish }, 'pw', null);
        await settleOfflinePass();
        vi.advanceTimersByTime(1000);
        await settleOfflinePass();
        // "Retry now" re-invokes the same submit while still offline: a later
        // Finish of the same result, which takes the queued one's place.
        const res = await API.recordScore('c1', 'm1', { ...finish }, 'pw', null);
        expect(res.pending).toBe(true); // the outbox's (bc-evts)
        expect(storedEntries()).toHaveLength(1);
        s.online();
        await tick(50);
        expect(s.sent).toHaveLength(1);
        expect(s.sent[0].body).toMatchObject({ status: 'completed', winner: 'A' });
    });

    it('a running write never takes the place of the queued Finish', async () => {
        server();
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A' }, 'pw', null);
        vi.advanceTimersByTime(1000);
        await settleOfflinePass();
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        // Exactly two entries, the Finish first (stamp order): the running
        // write took nobody's place.
        const stored = storedEntries().map(([, d]) => d);
        expect(stored.map((d) => [d.terminal, d.payload.status])).toEqual([[true, 'completed'], [false, 'running']]);
        expect(stored[0].payload.winner).toBe('A');
    });
});

describe('a decision and a score for the same match are both kept', () => {
    it('a decision made after a queued score is its own entry, and both are sent in stamp order', async () => {
        const s = server();
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        vi.advanceTimersByTime(1000);
        const res = await API.recordDecision('c1', 'm1', { decision: 'kiken-voluntary', decisionBy: 'aka' }, 'pw');
        expect(res.pending).toBe(true); // the outbox's (bc-evts)
        expect(storedEntries()).toHaveLength(2);
        await settleOfflinePass();
        s.online();
        await tick(50);
        expect(s.sent.map((w) => w.url.split('/').pop())).toEqual(['score', 'decision']);
        expect(s.sent[0].body.ipponsA).toEqual(['M']);
        expect(s.sent[1].body.decision).toBe('kiken-voluntary');
    });

    it('a score made after a queued decision does not replace it, and both are sent in stamp order', async () => {
        const s = server();
        await API.recordDecision('c1', 'm1', { decision: 'fusenpai', decisionBy: 'shiro' }, 'pw');
        vi.advanceTimersByTime(1000);
        const res = await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        expect(res.pending).toBe(true);
        expect(storedEntries()).toHaveLength(2);
        await settleOfflinePass();
        s.online();
        await tick(50);
        expect(s.sent.map((w) => w.url.split('/').pop())).toEqual(['decision', 'score']);
    });
});

describe('a queue persisted by the previous build', () => {
    // The previous build kept ONE entry per match, keyed by the match itself
    // ('c1:m1'). Such a key is its own base, so the entry is a valid entry of
    // the ordered queue: it loads, keeps its place, and replays.
    const oldShape = (key, d) => [key, { enqueuedAt: Date.now() - 60_000, password: 'pw', ...d }];

    it('loads, and a new write for the same match is queued beside it and sent after it', async () => {
        localStorage.setItem(`bc_write_queue_v2:${TOURNAMENT_ID}`, JSON.stringify([
            oldShape('c1:m1', {
                compID: 'c1', matchID: 'm1', kind: 'decision', terminal: true, method: 'POST',
                url: '/api/competitions/c1/matches/m1/decision',
                payload: { decision: 'kiken-voluntary', decisionBy: 'aka', modifiedAt: Date.now() - 60_000 },
            }),
            oldShape('c1:m2', {
                compID: 'c1', matchID: 'm2', kind: 'decision', terminal: true, method: 'POST',
                url: '/api/competitions/c1/matches/m2/decision',
                payload: { decision: 'fusensho', decisionBy: 'A', modifiedAt: Date.now() - 60_000 },
            }),
        ]));
        vi.resetModules();
        mod = await import('../api_client.jsx');
        API = mod.API;
        const s = server();
        expect(API.hasPendingTerminalWrite('c1', 'm1')).toBe(true);
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        expect(storedEntries()).toHaveLength(3);
        await settleOfflinePass();
        s.online();
        await tick(50);
        const m1 = s.sent.filter((w) => w.url.includes('/matches/m1/')).map((w) => w.url.split('/').pop());
        expect(m1).toEqual(['decision', 'score']);
        expect(s.sent.some((w) => w.url.endsWith('/matches/m2/decision'))).toBe(true);
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
    });
});

describe('engi: the finish is stamped like every other write', () => {
    it('an engi Save carries modifiedAt and the groups it changed', async () => {
        const s = server();
        s.online();
        await flushMicrotasks();
        await API.recordScore('c1', 'm1', { status: 'completed', flagsA: 3, flagsB: 0, changed: ['result', 'flags'] }, 'pw', null);
        expect(s.sent).toHaveLength(1);
        expect(Number.isInteger(s.sent[0].body.modifiedAt)).toBe(true);
        expect(s.sent[0].body.modifiedAt).toBeGreaterThan(0);
        expect(s.sent[0].body).toMatchObject({ flagsA: 3, flagsB: 0, status: 'completed' });
    });
});

describe('a lineup save takes the place of a queued save of the same lineup', () => {
    // A lineup PUT restates the whole lineup and carries no stamp the server
    // could order it by, so a later save of the same lineup replaces the
    // queued one (the flush sends it at once) rather than go out beside it
    // and be overwritten by the older one's replay.
    it('two saves of one lineup while offline: one entry, the later one, sent once', async () => {
        const s = server();
        await API.putMatchLineup('c1', 'team-A', 'm1', { 1: 'Aoki' }, 'pw');
        vi.advanceTimersByTime(1000);
        const res = await API.putMatchLineup('c1', 'team-A', 'm1', { 1: 'Baba' }, 'pw');
        // bc-evts M5: an entry of the match, answered at once.
        expect(res.pending).toBe(true);
        // A different lineup is an entry of its own.
        await API.putMatchLineup('c1', 'team-B', 'm1', { 1: 'Chiba' }, 'pw');
        const stored = storedEntries().map(([, d]) => d.payload);
        expect(stored).toHaveLength(2);
        expect(stored.find((p) => p.teamId === 'team-A').positions).toEqual({ 1: 'Baba' });
        await settleOfflinePass();
        s.online();
        await tick(50);
        const teamA = s.sent.filter((w) => w.body.teamId === 'team-A');
        expect(teamA.map((w) => w.body.positions)).toEqual([{ 1: 'Baba' }]);
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
    });
});

describe('nothing is dropped for its age', () => {
    it('an entry several days old is still replayed', async () => {
        const fiveDays = 5 * 24 * 60 * 60 * 1000;
        const old = Date.now() - fiveDays;
        localStorage.setItem(`bc_write_queue_v2:${TOURNAMENT_ID}`, JSON.stringify([
            ['c1:m1\u001fold.1.x', {
                compID: 'c1', matchID: 'm1', kind: 'score', terminal: true, method: 'PUT',
                url: '/api/competitions/c1/matches/m1/score', password: 'pw', enqueuedAt: old,
                payload: { status: 'completed', winner: 'A', ipponsA: ['M', 'K'], ipponsB: [], modifiedAt: old },
            }],
        ]));
        vi.resetModules();
        mod = await import('../api_client.jsx');
        API = mod.API;
        const alerts = [];
        const unsub = mod.subscribeQueueAlert((a) => alerts.push(a));
        expect(API.hasPendingTerminalWrite('c1', 'm1')).toBe(true);
        const s = server();
        s.online();
        await tick(50);
        unsub();
        expect(s.sent).toHaveLength(1);
        expect(s.sent[0].body).toMatchObject({ status: 'completed', winner: 'A', modifiedAt: old });
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
        // Nothing was announced as discarded, expired or unreadable.
        expect(alerts.filter((a) => a.kind !== 'sent')).toEqual([]);
    });
});

describe('the queued answer says whether the write reached browser storage', () => {
    it('stored: pending, with no persisted: false', async () => {
        server();
        const res = await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A' }, 'pw', null);
        expect(res.pending).toBe(true);
        expect(res).not.toHaveProperty('persisted');
    });

    it('storage full: persisted: false for a score, a decision and a lineup', async () => {
        server();
        global.localStorage.setItem = () => { throw new Error('QuotaExceededError'); };
        // bc-evts: a Finish and a decision are the outbox's (pending).
        expect(await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A' }, 'pw', null))
            .toMatchObject({ pending: true, persisted: false });
        expect(await API.recordDecision('c1', 'm2', { decision: 'fusenpai', decisionBy: 'aka' }, 'pw'))
            .toMatchObject({ pending: true, persisted: false });
        expect(await API.putMatchLineup('c1', 'team-A', 'm3', { 1: 'Aoki' }, 'pw'))
            .toMatchObject({ pending: true, persisted: false });
    });
});

// A deferred fetch: each score request waits until the test answers it.
function heldServer() {
    const calls = [];
    let netDown = false;
    global.fetch = vi.fn((url, opts) => {
        if (isClockPoll(url)) return Promise.reject(new TypeError('clock poll: not part of this test'));
        const call = { url: String(url), body: JSON.parse(opts.body), password: opts.headers['X-Tournament-Password'] };
        calls.push(call);
        if (netDown) return Promise.reject(new TypeError('offline'));
        if (call.hold) return call.promise;
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
    });
    return {
        calls,
        setNetDown: (v) => { netDown = v; },
    };
}
// Install a fetch whose NEXT score request is held until answered.
function holdNextRequest(srv) {
    const prev = global.fetch;
    let answer;
    const promise = new Promise((r) => { answer = r; });
    global.fetch = vi.fn((url, opts) => {
        if (isClockPoll(url)) return Promise.reject(new TypeError('clock poll: not part of this test'));
        global.fetch = prev;
        srv.calls.push({ url: String(url), body: JSON.parse(opts.body), password: opts.headers['X-Tournament-Password'] });
        return promise;
    });
    return () => answer({ ok: true, status: 200, json: () => Promise.resolve({}) });
}

describe('the page-hide copy of a write still being sent', () => {
    it('a tap made and hidden while the earlier write is in flight is sent without any other trigger', async () => {
        const srv = heldServer();
        const answerM = holdNextRequest(srv);
        const pM = API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        await flushMicrotasks();
        // The page is hidden with M's fetch open: M is kept, and the editor's
        // own page-hide flush writes the newer tap K durably.
        window.dispatchEvent(new Event('pagehide'));
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M', 'K'], durable: true }, 'pw', null);
        await flushMicrotasks();
        answerM();
        await pM;
        await tick(0);
        const scores = srv.calls.map((c) => c.body.ipponsA.join(''));
        expect(scores).toContain('MK');
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
    });

    // bc-evts F1: the write queued behind the page-hide copy waits for that
    // copy's fetch (strict order per match), then goes at once.
    it('when the held copy settles, the write queued behind it is sent at once, not on its backoff timer', async () => {
        const srv = heldServer();
        const answerM = holdNextRequest(srv);
        const pM = API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        await flushMicrotasks();
        window.dispatchEvent(new Event('pagehide'));
        // K is written durably and its send fails (the connection dropped):
        // queued, with a backoff timer armed.
        srv.setNetDown(true);
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M', 'K'], durable: true }, 'pw', null);
        await flushMicrotasks();
        const kSends = () => srv.calls.filter((c) => c.body.ipponsA.join('') === 'MK').length;
        expect(kSends()).toBe(0);
        // The connection is back and M's fetch answers.
        srv.setNetDown(false);
        answerM();
        await pM;
        await tick(0); // no timer advanced past the backoff
        expect(kSends()).toBe(1);
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
    });

    it('the held copy goes when its own fetch answers, even after a later write took its place in flight', async () => {
        const srv = heldServer();
        const answerM = holdNextRequest(srv);
        const pM = API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        await flushMicrotasks();
        window.dispatchEvent(new Event('pagehide'));
        // The tab comes back and the operator taps K: sent straight away
        // while M's fetch is still open.
        const answerK = holdNextRequest(srv);
        const pK = API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M', 'K'] }, 'pw', null);
        await flushMicrotasks();
        answerM();
        await pM;
        answerK();
        await pK;
        await tick(0);
        // M's copy did not stay behind in the outbox.
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
        expect(API.unsentWrites().total).toBe(0);
    });
});

describe('signing in again re-stamps every write carrying the refused password', () => {
    it('a write queued after the parked one, with the same old password, is sent with the new one', async () => {
        // Parking a write, and a write crossing the notice threshold, each
        // console.warn for devtools: expected here.
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const sent = [];
        let up = false;
        global.fetch = vi.fn((url, opts) => {
            if (isClockPoll(url)) return Promise.reject(new TypeError('clock poll: not part of this test'));
            if (!up) return Promise.reject(new TypeError('offline'));
            const password = opts.headers['X-Tournament-Password'];
            sent.push({ url: String(url), password });
            const code = password === 'new' ? 200 : 401;
            return Promise.resolve({ ok: code === 200, status: code, json: () => Promise.resolve({}) });
        });
        // A queued Finish meets the rotated password and is parked.
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A' }, 'old', null);
        await settleOfflinePass();
        up = true;
        window.dispatchEvent(new Event('online'));
        await tick(50);
        expect(API.unsentWrites().authBlocked).toBe(1);
        // Offline again: a second result is queued with the same old password
        // and has never been answered.
        up = false;
        await API.recordScore('c1', 'm2', { status: 'completed', winner: 'B' }, 'old', null);
        await settleOfflinePass();
        // Back online, and the operator signs in with the new password.
        up = true;
        const before = sent.length;
        API.resumeAfterAuth('new');
        await tick(50);
        expect(sent.slice(before).map((r) => r.password)).toEqual(['new', 'new']);
        expect(API.unsentWrites()).toEqual({ total: 0, terminal: 0, authBlocked: 0, failing: 0, held: 0 });
        warnSpy.mockRestore();
    });

    it('never gives the password to a write queued without one (a self-run participant)', async () => {
        // Parking a write, and a write crossing the notice threshold, each
        // console.warn for devtools: expected here.
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const sent = [];
        let up = false;
        global.fetch = vi.fn((url, opts) => {
            if (isClockPoll(url)) return Promise.reject(new TypeError('clock poll: not part of this test'));
            if (!up) return Promise.reject(new TypeError('offline'));
            const password = opts.headers['X-Tournament-Password'];
            sent.push({ url: String(url), password });
            const code = password === 'old' ? 401 : 200;
            return Promise.resolve({ ok: code === 200, status: code, json: () => Promise.resolve({}) });
        });
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A' }, 'old', null);
        await settleOfflinePass();
        up = true;
        window.dispatchEvent(new Event('online'));
        await tick(50);
        up = false;
        await API.recordScore('c1', 'm2', { status: 'completed', winner: 'B' }, '', null);
        await settleOfflinePass();
        up = true;
        const before = sent.length;
        API.resumeAfterAuth('new');
        await tick(50);
        const after = sent.slice(before);
        expect(after.find((r) => r.url.includes('/m1/')).password).toBe('new');
        expect(after.find((r) => r.url.includes('/m2/')).password).toBe('');
        warnSpy.mockRestore();
    });
});

describe('the way past a held write the server keeps refusing', () => {
    it('only that match\'s failing write is discarded; the status leaves "server-error"', async () => {
        // Parking a write, and a write crossing the notice threshold, each
        // console.warn for devtools: expected here.
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const s = server({ status: (url) => (url.includes('/m1/') ? 500 : 200) });
        s.online();
        await flushMicrotasks();
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A' }, 'pw', null);
        await tick(60_000); // well past the server-error notice threshold
        // A second match's result made while m1 keeps failing lands.
        await (await API.recordScore('c1', 'm2', { status: 'completed', winner: 'B' }, 'pw', null)).settled;
        const statuses = [];
        const unsub = mod.subscribeSyncStatus((st) => statuses.push(st));
        expect(statuses.at(-1)).toBe('server-error');
        expect(API.heldWriteKeepsFailing('c1', 'm1')).toBe(true);
        expect(API.heldWriteKeepsFailing('c1', 'm2')).toBe(false);
        expect(API.discardFailingHeldWrites('c1', 'm2')).toBe(0);
        expect(API.discardFailingHeldWrites('c1', 'm1')).toBe(1);
        unsub();
        expect(statuses.at(-1)).not.toBe('server-error');
        expect(API.unsentWrites().total).toBe(0);
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
        warnSpy.mockRestore();
    });
});

// The topbar's held-writes list (HeldWritesPanel) reaches the held writes no
// editor offers to discard: a running write, a lineup save, a decision.
// Each is discarded on its own, and only once the server keeps
// refusing it; a write only waiting for the connection is never discarded.
describe('any held write the server keeps refusing can be discarded on its own', () => {
    it('lists every kind, refuses to discard one only waiting, discards each failing one', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const s = server({ status: (url) => (url.includes('/m2/') ? 200 : 500) });
        await API.recordScore('c1', 'm1', { status: 'running', ipponsA: ['M'] }, 'pw', null);
        await API.putTeamLineup('c1', 't1', '1', { 1: 'Ito' }, 'pw');
        await API.recordDecision('c1', 'r1-m1', { decision: 'fusensho', decisionBy: 'A' }, 'pw');
        await API.recordScore('c1', 'm2', { status: 'completed', winner: 'B' }, 'pw', null);
        await settleOfflinePass();
        const waiting = API.heldWrites();
        expect(waiting.map((h) => h.kind).sort()).toEqual(['decision', 'lineup', 'score', 'score']);
        expect(waiting.every((h) => !h.keepsFailing)).toBe(true);
        // Only waiting for the connection: not discarded through this door.
        expect(API.discardHeldWrite(waiting[0].key)).toBe(false);
        expect(API.heldWrites()).toHaveLength(4);
        s.online();
        await tick(60_000); // past the server-error notice threshold
        const failing = API.heldWrites();
        // m2 landed; the other three keep failing.
        expect(failing.map((h) => [h.kind, h.terminal, h.keepsFailing]).sort()).toEqual([
            ['decision', true, true], ['lineup', true, true], ['score', false, true],
        ]);
        const lineup = failing.find((h) => h.kind === 'lineup');
        expect(lineup).toMatchObject({ compID: 'c1', teamId: 't1', round: '1' });
        expect(failing.find((h) => h.kind === 'decision')).toMatchObject({ compID: 'c1', matchID: 'r1-m1' });
        const statuses = [];
        const unsub = mod.subscribeSyncStatus((st) => statuses.push(st));
        expect(statuses.at(-1)).toBe('server-error');
        expect(API.discardHeldWrite(lineup.key)).toBe(true);
        expect(API.discardHeldWrite(lineup.key)).toBe(false);
        expect(API.heldWrites().map((h) => h.kind).sort()).toEqual(['decision', 'score']);
        expect(storedEntries()).toHaveLength(2);
        for (const h of API.heldWrites()) expect(API.discardHeldWrite(h.key)).toBe(true);
        unsub();
        expect(statuses.at(-1)).not.toBe('server-error');
        expect(API.unsentWrites().total).toBe(0);
        warnSpy.mockRestore();
    });
});

// Once one held write keeps failing, the sync status is already
// "server-error", so a SECOND write crossing the threshold changes no status.
// The held counts carry `failing`, so it is still published, at the crossing:
// that match's editor offers its discard, and the topbar's list re-reads.
describe('a second held write crossing the server-error threshold is published', () => {
    it('the held counts move to two failing at the second crossing', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const s = server({ status: () => 500 });
        s.online();
        await flushMicrotasks();
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A' }, 'pw', null);
        await tick(60_000);
        expect(API.heldWriteKeepsFailing('c1', 'm1')).toBe(true);
        const published = [];
        const unsub = mod.subscribeUnsentWrites((c) => published.push(c));
        await API.recordScore('c1', 'm2', { status: 'completed', winner: 'B' }, 'pw', null);
        await tick(60_000);
        unsub();
        expect(API.heldWriteKeepsFailing('c1', 'm2')).toBe(true);
        expect(published.at(-1)).toMatchObject({ total: 2, failing: 2 });
        warnSpy.mockRestore();
    });
});

describe('a queued change turned away because the match is finished', () => {
    // The closed-match rule (2026-10-15): the server keeps the match's recorded
    // finish and the change in its history, and says why (heldReason). The
    // replay tells the editor and the operator to tap Correct.
    it('the not-applied banner and the alert both say to tap Correct', async () => {
        const s = server({ answer: () => ({ applied: false, reason: 'superseded', heldGroups: ['points'], heldReason: 'match_closed' }) });
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A', ipponsA: ['M'] }, 'pw', null);
        await settleOfflinePass();
        const failed = [];
        const alerts = [];
        const unsubFail = mod.subscribeTerminalWriteFailed((i) => failed.push(i));
        const unsubAlert = mod.subscribeQueueAlert((a) => alerts.push(a));
        s.online();
        await tick(50);
        unsubFail();
        unsubAlert();
        expect(failed).toHaveLength(1);
        expect(failed[0].reason).toMatch(/the match is finished/);
        expect(failed[0].advice).toBe('To change the result, tap Correct.');
        expect(alerts.filter((a) => a.kind === 'superseded')).toEqual([
            expect.objectContaining({ count: 1, matchClosed: true, matchID: 'm1' }),
        ]);
    });

    it('a plain superseded replay keeps the plain copy', async () => {
        const s = server({ answer: () => ({ applied: false, reason: 'superseded', heldGroups: ['points'] }) });
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A', ipponsA: ['M'] }, 'pw', null);
        await settleOfflinePass();
        const failed = [];
        const unsubFail = mod.subscribeTerminalWriteFailed((i) => failed.push(i));
        s.online();
        await tick(50);
        unsubFail();
        expect(failed).toHaveLength(1);
        expect(failed[0].reason).toMatch(/newer change/);
    });
});

describe('a queued finish that moved a later change to the history', () => {
    // The server records the finish and moves a newer scoring change that
    // would have left the knockout without a winner into the history. The
    // answer is applied: the finish counts as sent, the operator is told
    // once that a later change was moved, and no "not applied" is raised.
    it('sent, plus one displaced alert; no not-applied banner', async () => {
        const s = server({ answer: () => ({ id: 'm1', status: 'completed', displacedGroups: ['points'], heldReason: 'match_closed' }) });
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A', ipponsA: ['M'] }, 'pw', null);
        await settleOfflinePass();
        const failed = [];
        const alerts = [];
        const unsubFail = mod.subscribeTerminalWriteFailed((i) => failed.push(i));
        const unsubAlert = mod.subscribeQueueAlert((a) => alerts.push(a));
        s.online();
        await tick(50);
        unsubFail();
        unsubAlert();
        expect(failed).toEqual([]);
        expect(alerts.map((a) => a.kind)).toEqual(['sent', 'displaced']);
        expect(alerts.find((a) => a.kind === 'displaced')).toEqual(expect.objectContaining({ count: 1 }));
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
    });

    // A change can also be moved for another reason (a representative's pick
    // stamped after the representative bout's removal): the answer carries no
    // heldReason, and the alert counts it as moved, not as moved for a winner.
    it('a change moved with no reason is told as moved, not as moved for a winner', async () => {
        const s = server({ answer: () => ({ id: 'm1', status: 'completed', displacedGroups: ['repPickB'] }) });
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A', ipponsA: ['M'] }, 'pw', null);
        await settleOfflinePass();
        const failed = [];
        const alerts = [];
        const unsubFail = mod.subscribeTerminalWriteFailed((i) => failed.push(i));
        const unsubAlert = mod.subscribeQueueAlert((a) => alerts.push(a));
        s.online();
        await tick(50);
        unsubFail();
        unsubAlert();
        expect(failed).toEqual([]);
        expect(alerts.map((a) => a.kind)).toEqual(['sent', 'displaced']);
        expect(alerts.find((a) => a.kind === 'displaced')).toEqual(expect.objectContaining({ count: 1 }));
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
    });

    it("a court result that replaced another device's result counts in byCourt", async () => {
        const s = server({ answer: () => ({ id: 'm1', status: 'completed', displacedGroups: ['points', 'result'] }) });
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A', ipponsA: ['M'] }, 'pw', null);
        await settleOfflinePass();
        const failed = [];
        const alerts = [];
        const unsubFail = mod.subscribeTerminalWriteFailed((i) => failed.push(i));
        const unsubAlert = mod.subscribeQueueAlert((a) => alerts.push(a));
        s.online();
        await tick(50);
        unsubFail();
        unsubAlert();
        expect(failed).toEqual([]);
        expect(alerts.map((a) => a.kind)).toEqual(['sent', 'displaced']);
        expect(alerts.find((a) => a.kind === 'displaced')).toEqual(expect.objectContaining({
            count: 1, terminalCount: 1, byCourt: 1,
        }));
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
    });

    it('a pass with both a court replacement and a closed-match move counts both in count and only the court one in byCourt', async () => {
        const s = server({
            answer: (url) => (url.includes('/m1/')
                ? { id: 'm1', status: 'completed', displacedGroups: ['result'] }
                : { id: 'm2', status: 'completed', displacedGroups: ['points'], heldReason: 'match_closed' }),
        });
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A', ipponsA: ['M'] }, 'pw', null);
        vi.advanceTimersByTime(1000);
        await API.recordScore('c1', 'm2', { status: 'completed', winner: 'B', ipponsB: ['K'] }, 'pw', null);
        await settleOfflinePass();
        const alerts = [];
        const unsubAlert = mod.subscribeQueueAlert((a) => alerts.push(a));
        s.online();
        await tick(50);
        unsubAlert();
        expect(alerts.map((a) => a.kind)).toEqual(['sent', 'displaced']);
        expect(alerts.find((a) => a.kind === 'displaced')).toEqual(expect.objectContaining({
            count: 2, terminalCount: 2, byCourt: 1,
        }));
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
    });
});

describe('a write that leaves the queue leaves browser storage at once', () => {
    // A queued write the server has answered must not wait in storage for
    // the rest of the pass: a page that goes away meanwhile (a reload, the
    // tab closed) leaves it there, and the next load sends it again. A Finish
    // sent twice is refused the second time (an equal stamp over a finished
    // match asks for a correction reason) and the operator is told a result
    // that is recorded was not.
    const twoFinishesOneHeld = async (status) => {
        let release;
        const sent = [];
        let up = false;
        global.fetch = vi.fn((url) => {
            if (isClockPoll(url)) return Promise.reject(new TypeError('clock poll: not part of this test'));
            if (!up) return Promise.reject(new TypeError('offline'));
            sent.push(String(url));
            const answer = (code) => ({ ok: code >= 200 && code < 300, status: code, json: () => Promise.resolve(code === 200 ? { id: 'x' } : { error: 'refused' }) });
            if (String(url).includes('/m2/')) return new Promise((resolve) => { release = () => resolve(answer(200)); });
            return Promise.resolve(answer(status));
        });
        await API.recordScore('c1', 'm1', { status: 'completed', winner: 'A', ipponsA: ['M'] }, 'pw', null);
        vi.advanceTimersByTime(1000);
        await API.recordScore('c1', 'm2', { status: 'completed', winner: 'B', ipponsB: ['K'] }, 'pw', null);
        await settleOfflinePass();
        expect(storedEntries().map(([, d]) => d.matchID)).toEqual(['m1', 'm2']);
        up = true;
        window.dispatchEvent(new Event('online'));
        await tick(50);
        return { sent, release: () => release() };
    };

    it('a landed write is gone from storage while a later one is still being sent', async () => {
        const { sent, release } = await twoFinishesOneHeld(200);
        expect(sent.map((u) => u.split('/matches/')[1])).toEqual(['m1/score', 'm2/score']);
        // m2 is still out: m1, answered, is no longer stored.
        expect(storedEntries().map(([, d]) => d.matchID)).toEqual(['m2']);
        release();
        await tick(50);
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
    });

    it('a refused write is gone from storage while a later one is still being sent', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const { release } = await twoFinishesOneHeld(400);
        expect(storedEntries().map(([, d]) => d.matchID)).toEqual(['m2']);
        release();
        await tick(50);
        expect(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`)).toBe('[]');
        warnSpy.mockRestore();
    });
});
