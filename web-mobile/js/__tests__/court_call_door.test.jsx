// mp-pk7t: calling a match to its shiaijo, and undoing the call, through the
// outbox (API.setMatchCalled, kind `called`): sent in the match's own order,
// shown at once and taken back as the server has it, told once in a call's
// words, and never in the way of a Start queued behind it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { applyPatch, createPushLedger } from '../patch.jsx';
import { START_CHECK_WRITE_KINDS } from '../api_client_requests.jsx';
import { heldWriteWhat, heldWriteWhatWhere, heldWriteDiscardConfirm, isFinishedResultWrite } from '../write_result.jsx';

const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

const NOW = 1_800_000_000_000;
let mod;
let API;
let off;
let page; // the competition as a host shows it, following the local patches
let _lsStore;
let _orig;

const START = { status: 'running', startOnly: true };
const shown = () => page.poolMatches[0];
const showMatch = (over = {}) => {
    page = {
        id: 'c1',
        poolMatches: [{
            id: 'Pool A-0', compId: 'c1', phase: 'pool', status: 'scheduled', court: 'A',
            sideA: { id: 'p1', name: 'Ren Abe' }, sideB: { id: 'p2', name: 'Yui Sato' }, ...over,
        }],
    };
};

async function load() {
    vi.resetModules();
    mod = await import('../api_client.jsx');
    API = mod.API;
    off = mod.subscribeLocalMatchPatch((e) => { page = applyPatch(page, e); });
}
// A reload: a fresh page over the same storage, which fetched the match.
async function reload(over) {
    off();
    vi.clearAllTimers();
    showMatch(over);
    await load();
    await tick(0);
}

beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    _orig = { fetch: global.fetch, ES: global.EventSource, ls: global.localStorage };
    global.EventSource = class FakeES { constructor() { this.close = () => {}; } };
    global.EventSource.OPEN = 1;
    _lsStore = {};
    global.localStorage = {
        getItem: (k) => (k in _lsStore ? _lsStore[k] : null),
        setItem: (k, v) => { _lsStore[k] = String(v); },
        removeItem: (k) => { delete _lsStore[k]; },
        clear: () => { _lsStore = {}; },
    };
    global.fetch = vi.fn(() => Promise.reject(new TypeError('offline')));
    showMatch();
    await load();
});

afterEach(() => {
    off();
    API.clearQueue();
    console.warn.mockClear();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.resetModules();
    global.fetch = _orig.fetch;
    global.EventSource = _orig.ES;
    global.localStorage = _orig.ls;
});

async function flushMicrotasks() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
async function tick(ms = 0) { await vi.advanceTimersByTimeAsync(ms); await flushMicrotasks(); }
async function online() { window.dispatchEvent(new Event('online')); await tick(0); }
const stored = () => JSON.parse(_lsStore[`bc_write_queue_v2:${TOURNAMENT_ID}`] || '[]').map(([, d]) => d);
const alertsHeard = () => { const a = []; mod.subscribeQueueAlert((x) => a.push(x)); return a; };

// `answer(path, body, n)` returns [status, body], or null to leave it out.
function server(answer, { clock } = {}) {
    const sent = [];
    global.fetch = vi.fn((url, init = {}) => {
        if (String(url).includes('/api/time')) {
            return clock === undefined ? Promise.reject(new TypeError('clock'))
                : Promise.resolve({ ok: true, status: 200, json: async () => ({ nowMs: clock }) });
        }
        const path = String(url).split('/').pop();
        const body = init.body ? JSON.parse(init.body) : null;
        sent.push({ path, method: init.method, url: String(url), body });
        const a = answer(path, body, sent.length);
        if (!a) return new Promise(() => {});
        return Promise.resolve({ ok: a[0] < 400, status: a[0], json: async () => a[1] });
    });
    return sent;
}
// The match as the server answers it: names as strings, no `call` when none.
const wire = (over = {}) => ({
    id: 'Pool A-0', status: 'scheduled', court: 'A', sideA: 'Ren Abe', sideB: 'Yui Sato', sideAId: 'p1', sideBId: 'p2', ...over,
});
const markOf = (body) => ({ on: body.called, at: body.modifiedAt, court: body.court, sideAId: body.sideAId, sideBId: body.sideBId });
const accepts = (path, body) => [200, path === 'called' ? { applied: true, match: wire({ call: markOf(body) }) } : { applied: true }];
const refuses = (reason, message, match = wire()) => [200, { applied: false, reason, message, match }];

const call = (opts) => API.setMatchCalled('c1', 'Pool A-0', true, 'pw', shown(), opts);
const undo = (opts) => API.setMatchCalled('c1', 'Pool A-0', false, 'pw', shown(), opts);
const start = () => API.recordScore('c1', 'Pool A-0', START, 'pw', shown());

describe('the request', () => {
    it('is a PUT of the match as the console shows it, stamped, and the mark shows in the same tick', async () => {
        const sent = server(accepts);
        const p = call();
        expect(shown().call).toEqual({ on: true, at: NOW, court: 'A', sideAId: 'p1', sideBId: 'p2' });
        const res = await p;
        expect(res).toMatchObject({ applied: true, pending: true });
        await expect(res.settled).resolves.toMatchObject({ applied: true });
        expect(sent[0]).toMatchObject({
            method: 'PUT', url: '/api/competitions/c1/matches/Pool A-0/called',
            body: { called: true, court: 'A', sideAId: 'p1', sideBId: 'p2', modifiedAt: NOW },
        });
        expect(sent[0].body.courtControl).toBeUndefined();
        expect(shown().call.on).toBe(true);
        expect(stored()).toEqual([]);
    });

    it('names the announcement on the mark it shows and sends', async () => {
        const sent = server(accepts);
        const annId = 'a1b2c3d4-0000-4000-8000-0000000000e1';
        const p = call({ announcementId: annId });
        expect(shown().call.announcementId).toBe(annId);
        await (await p).settled;
        expect(sent[0].body.announcementId).toBe(annId);
    });

    it('an undo from a tablet whose clock runs behind is stamped after the mark and the result it shows', async () => {
        const at = NOW + 2000;
        showMatch({ call: { on: true, at, court: 'A', sideAId: 'p1', sideBId: 'p2' } });
        await undo();
        expect(stored()[0].payload.modifiedAt).toBe(at + 1);
        showMatch({ id: 'Pool A-0', modifiedAt: NOW + 3000 });
        await call();
        expect(stored()[1].payload.modifiedAt).toBe(NOW + 3001);
    });

    it('is no result and no status move: a start check still trusts the server', async () => {
        await call();
        expect(START_CHECK_WRITE_KINDS.has('called')).toBe(false);
        expect(isFinishedResultWrite(stored()[0])).toBe(false);
        expect(API.hasPendingTerminalWrite('c1', 'Pool A-0')).toBe(false);
        expect(API.lastCourtStatusMoveKey([{ compId: 'c1', id: 'Pool A-0' }], 'A')).toBe('');
    });
});

describe('offline', () => {
    it('keeps the mark over a reload and sends it when the connection returns', async () => {
        await call();
        await tick(0);
        await reload();
        expect(stored()).toHaveLength(1);
        // What a fetch answers carries it (the server does not know yet).
        const sent = server(accepts);
        await online();
        expect(sent.map((s) => s.path)).toEqual(['called']);
        expect(sent[0].body.modifiedAt).toBe(NOW);
        expect(stored()).toEqual([]);
    });

    it('a call and the start made after it arrive in that order', async () => {
        await call();
        await start();
        const sent = server(accepts);
        await online();
        expect(sent.map((s) => s.path)).toEqual(['called', 'score']);
    });

    it('two calls are two entries, the second stamped later', async () => {
        await call();
        await call();
        const sent = server(accepts);
        await online();
        expect(sent.map((s) => s.body.called)).toEqual([true, true]);
        expect(sent[1].body.modifiedAt).toBeGreaterThan(sent[0].body.modifiedAt);
        expect(shown().call).toMatchObject({ on: true, at: sent[1].body.modifiedAt });
    });

    it('a call then its undo go in order and end not called, never called again in between', async () => {
        await call();
        await undo();
        expect(shown().call.on).toBe(false);
        const marks = [];
        const stop = mod.subscribeLocalMatchPatch((e) => { if ('call' in e.data.result) marks.push(e.data.result.call && e.data.result.call.on); });
        const sent = server(accepts);
        await online();
        stop();
        expect(sent.map((s) => s.body.called)).toEqual([true, false]);
        expect(sent[1].body.modifiedAt).toBeGreaterThan(sent[0].body.modifiedAt);
        expect(marks).not.toContain(true);
        expect(shown().call.on).toBe(false);
    });

    it('the held-writes list names a call and an undo apart', async () => {
        await call();
        await undo();
        await tick(0);
        const held = API.heldWrites();
        expect(held.map(heldWriteWhat)).toEqual(['called mark', 'undo of a call']);
        expect(heldWriteWhatWhere(held[0])).toMatch(/^called mark \(.+\)$/);
        expect(heldWriteDiscardConfirm(held[0]).message).toContain('whether the match shows as called');
    });

    it('a call queued behind a send back is stamped past the send back landing time', async () => {
        showMatch({ status: 'running' });
        await API.revertMatchToQueue('c1', 'Pool A-0', 'pw', { match: shown() });
        await call();
        const landedAt = NOW + 10_000;
        vi.setSystemTime(landedAt);
        const sent = server(accepts);
        await online();
        expect(sent.map((s) => s.path)).toEqual(['revert-to-queue', 'called']);
        expect(sent[1].body.modifiedAt).toBeGreaterThan(landedAt);
        expect(shown().call).toMatchObject({ on: true, at: sent[1].body.modifiedAt });
        expect(stored()).toEqual([]);
    });

    it('a call and its undo queued behind a court move are both lifted, strictly increasing, ending not called', async () => {
        await API.moveMatchCourt('c1', 'Pool A-0', 'B', 'pw', { was: { court: 'A' } });
        await call();
        await undo();
        const marks = [];
        const stop = mod.subscribeLocalMatchPatch((e) => { if ('call' in e.data.result) marks.push(e.data.result.call && e.data.result.call.on); });
        const landedAt = NOW + 10_000;
        vi.setSystemTime(landedAt);
        const sent = server(accepts);
        await online();
        stop();
        expect(sent.map((s) => s.path)).toEqual(['court', 'called', 'called']);
        expect(sent.slice(1).map((s) => s.body.called)).toEqual([true, false]);
        expect(sent[1].body.modifiedAt).toBeGreaterThan(landedAt);
        expect(sent[2].body.modifiedAt).toBeGreaterThan(sent[1].body.modifiedAt);
        expect(marks).not.toContain(true);
        expect(shown().call).toMatchObject({ on: false, at: sent[2].body.modifiedAt });
        expect(stored()).toEqual([]);
    });

    it('keeps a retried lifted call ahead of its queued undo', async () => {
        await API.moveMatchCourt('c1', 'Pool A-0', 'B', 'pw', { was: { court: 'A' } });
        await call();
        await undo();
        const landedAt = NOW + 10_000;
        vi.setSystemTime(landedAt);
        let failCall = true;
        const sent = server((path, body) => (path === 'called' && body.called && failCall ? (failCall = false, [500, {}]) : accepts(path, body)));
        await online();
        await tick(1000);
        expect(sent.map((s) => [s.path, s.body.called])).toEqual([
            ['court', undefined],
            ['called', true],
            ['called', true],
            ['called', false],
        ]);
        expect(sent[2].body.modifiedAt).toBeGreaterThan(landedAt);
        expect(sent[3].body.modifiedAt).toBeGreaterThan(sent[2].body.modifiedAt);
        expect(shown().call).toMatchObject({ on: false, at: sent[3].body.modifiedAt });
        expect(stored()).toEqual([]);
    });

    it('a call queued behind a time change keeps the stamp of its tap', async () => {
        await API.updateMatchTime('c1', 'Pool A-0', '10:30', 'pw');
        await call();
        const tappedAt = stored()[1].payload.modifiedAt;
        const landedAt = NOW + 10_000;
        vi.setSystemTime(landedAt);
        const sent = server(accepts);
        await online();
        expect(sent.map((s) => s.path)).toEqual(['time', 'called']);
        expect(sent[1].body.modifiedAt).toBe(tappedAt);
        expect(sent[1].body.modifiedAt).toBeLessThan(landedAt);
        expect(shown().call).toMatchObject({ on: true, at: tappedAt });
        expect(stored()).toEqual([]);
    });

    it('a score write queued behind a send back and refused for clock skew is re-stamped before the landing time', async () => {
        showMatch({ status: 'running' });
        await API.revertMatchToQueue('c1', 'Pool A-0', 'pw', { match: shown() });
        const res = await start();
        const landedAt = NOW + 10_000;
        vi.setSystemTime(landedAt);
        let skewOnce = true;
        const sent = server((path, body) => (
            path === 'score' && skewOnce
                ? (skewOnce = false, [200, { applied: false, reason: 'clock_skew' }])
                : accepts(path, body)
        ), { clock: landedAt });
        await online();
        await expect(res.settled).resolves.toMatchObject({ applied: true });
        expect(sent.map((s) => s.path)).toEqual(['revert-to-queue', 'score', 'score']);
        expect(sent[2].body.modifiedAt).toBeLessThan(landedAt);
        expect(sent[2].body.modifiedAt).toBe(NOW + 1);
        expect(stored()).toEqual([]);
    });

    it('a call queued behind a reopen is stamped past the reopen landing time', async () => {
        showMatch({ status: 'completed' });
        await API.reopenMatch('c1', 'Pool A-0', 'pw');
        await call();
        const landedAt = NOW + 10_000;
        vi.setSystemTime(landedAt);
        const sent = server(accepts);
        await online();
        expect(sent.map((s) => s.path)).toEqual(['reopen', 'called']);
        expect(sent[1].body.modifiedAt).toBeGreaterThan(landedAt);
        expect(shown().call).toMatchObject({ on: true, at: sent[1].body.modifiedAt });
        expect(stored()).toEqual([]);
    });
});

describe('beside a chain of the court\'s waiting results', () => {
    // The first match's point and finish, then the next match's start behind
    // it, with or without a call of that next match in between.
    async function replay(withCall) {
        const cc = await import('../court_control.jsx');
        const holds = { court: 'A', holderKey: 'aaaa', device: 'ipad', youHold: true, youWereDisplaced: false, sameDevice: true, since: 1, lastActiveAt: 2 };
        const waiting = { ...shown(), id: 'Pool A-1' };
        const answers = (path, body) => {
            if (path === 'control') return [200, holds];
            if (path === 'write-sequence') {
                return [200, { answers: body.parts.map((p) => ({ status: 200, body: p.door === 'events'
                    ? { outcomes: p.body.events.map((e) => ({ id: e.id, outcome: 'applied' })) } : { applied: true } })) }];
            }
            return accepts(path, body);
        };
        server(answers);
        const unmount = cc.mountCourtControl('A', () => 'pw');
        try {
            await tick(0);
            global.fetch = vi.fn(() => Promise.reject(new TypeError('offline')));
            API.recordTap('c1', 'Pool A-0', { kind: 'ippon.add', pos: 0, side: 'a', letter: 'M' }, 'pw', { ...shown(), status: 'running' });
            const finish = await API.recordScore('c1', 'Pool A-0', { status: 'completed', ipponsA: ['M'], ipponsB: [], winner: 'a' }, 'pw', { ...shown(), status: 'running' });
            if (withCall) await API.setMatchCalled('c1', 'Pool A-1', true, 'pw', waiting);
            await API.recordScore('c1', 'Pool A-1', { ...START, after: finish.key }, 'pw', waiting);
            await tick(0);
            const sent = server(answers);
            await online();
            await tick(1000);
            expect(stored()).toEqual([]);
            return sent.filter((s) => s.path !== 'control')
                .map((s) => (s.path === 'write-sequence' ? s.body.parts.map((p) => `${p.door} ${p.matchId}`) : s.path));
        } finally {
            unmount();
        }
    }

    it('a call ends the chain and goes alone, ahead of the start made after it', async () => {
        expect(await replay(false)).toEqual([['events Pool A-0', 'score Pool A-0', 'score Pool A-1']]);
        showMatch();
        const withCall = await replay(true);
        // The call belongs to another match, so it may go beside the chain.
        expect(withCall).toContainEqual(['events Pool A-0', 'score Pool A-0']);
        expect(withCall.filter((s) => typeof s === 'string')).toEqual(['called', 'score']);
        expect(withCall).toHaveLength(3);
    });
});

describe('a refusal', () => {
    const CHANGED = 'Pool A match 1 changed after it was called here. Check the match, and call it again if it is still waiting.';

    it.each([
        ['superseded', () => refuses('superseded', CHANGED), CHANGED],
        ['not callable', () => refuses('not_callable', 'Pool A match 1 is already finished. Call the next match instead.'), 'Pool A match 1 is already finished. Call the next match instead.'],
        ['a match no longer in the draw', () => [404, { error: 'match Pool A-0 not found in competition c1' }], "This match is no longer in the draw. Check the court's list."],
        ['a request the server cannot read', () => [400, { error: 'Invalid request payload' }], 'Check the match, and call it again if it is still waiting.'],
    ])('%s: the mark goes, it is said once naming the match, and the start behind it goes on', async (_name, answer, detail) => {
        const alerts = alertsHeard();
        await call();
        await start();
        const sent = server((path, body) => (path === 'called' ? answer() : accepts(path, body)));
        await online();
        expect(shown().call).toBeUndefined();
        expect(sent.map((s) => s.path)).toEqual(['called', 'score']);
        expect(stored()).toEqual([]);
        const told = alerts.filter((a) => a.kind !== 'sent');
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({ kind: 'called_refused', called: true, terminalCount: 0, compID: 'c1', matchID: 'Pool A-0', detail });
        expect(told[0].where).toBeTruthy();
        expect(alerts.filter((a) => a.kind === 'sent')).toEqual([]);
    });

    it.each([
        ['superseded', () => refuses('superseded', CHANGED)],
        ['a 404', () => [404, { error: 'match not found' }]],
    ])('%s after a reload still takes the mark back and is said once, naming the match', async (_name, answer) => {
        await call();
        const pendingMark = shown().call;
        await tick(0);
        await reload({ call: pendingMark }); // the fetch, with the queued call put on
        const alerts = alertsHeard();
        server(answer);
        await online();
        expect(shown().call).toBeUndefined();
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toMatchObject({ kind: 'called_refused', called: true });
        expect(alerts[0].where).toBeTruthy();
    });

    it('is the caller\'s to show when it takes it: no alert, and `settled` says so', async () => {
        const alerts = alertsHeard();
        server(() => refuses('superseded', CHANGED));
        const heard = [];
        const res = await call({ onRefusal: (e) => { heard.push(e); return true; } });
        await expect(res.settled).resolves.toMatchObject({ applied: false, reason: 'superseded' });
        await tick(0);
        expect(heard.map((e) => [e.message, e.reason])).toEqual([[CHANGED, 'superseded']]);
        expect(alerts).toEqual([]);
        expect(shown().call).toBeUndefined();
    });

    it('a rejected request rejects `settled` with the same words', async () => {
        server(() => [404, { error: 'not found' }]);
        const res = await call({ onRefusal: () => true });
        await expect(res.settled).rejects.toThrow('no longer in the draw');
    });

    it('of an undo leaves the later call of another console showing', async () => {
        const mine = { on: true, at: NOW - 10, court: 'A', sideAId: 'p1', sideBId: 'p2' };
        const theirs = { ...mine, at: NOW + 50 };
        showMatch({ call: mine });
        const alerts = alertsHeard();
        server(() => refuses('superseded', 'x', wire({ call: theirs })));
        await undo();
        expect(shown().call.on).toBe(false);
        await tick(0);
        expect(shown().call).toEqual(theirs);
        expect(alerts).toEqual([expect.objectContaining({ kind: 'called_refused', called: false })]);
    });

    it('of a call and of the undo behind it leaves no mark', async () => {
        await call();
        await undo();
        server(() => [404, { error: 'not found' }]);
        await online();
        expect(stored()).toEqual([]);
        expect(shown().call).toBeUndefined();
    });

    it('of a call shows the stored match too: another desk started it', async () => {
        server(() => refuses('not_callable', 'x', wire({ status: 'running', modifiedAt: NOW + 5, scoreVersion: 1 })));
        await call();
        await tick(0);
        expect(shown()).toMatchObject({ status: 'running' });
        expect(shown().call).toBeUndefined();
    });

    it('for the clock is sent again on the server\'s time, and the mark moves to it', async () => {
        const behind = NOW - 60000; // this device runs a minute ahead
        const sent = server((path, body, n) => (n === 1 ? [200, { applied: false, reason: 'clock_skew' }] : accepts(path, body)), { clock: behind });
        const res = await call();
        expect(shown().call.at).toBe(NOW);
        await tick(0);
        await expect(res.settled).resolves.toMatchObject({ applied: true });
        expect(sent).toHaveLength(2);
        expect(sent[1].body.modifiedAt).toBeLessThan(NOW - 50000);
        // Left at the first stamp it would outrank another console's undo.
        expect(shown().call).toMatchObject({ on: true, at: sent[1].body.modifiedAt });
    });
});

describe('a discard', () => {
    it('of a call the server keeps failing on takes the mark back', async () => {
        server(() => [500, {}]);
        const res = await call();
        for (let i = 0; i < 6; i++) await tick(60000);
        expect(shown().call.on).toBe(true);
        expect(API.discardHeldWrite(res.key)).toBe(true);
        expect(shown().call).toBeUndefined();
    });

    it('of an undo whose call has landed leaves the match called', async () => {
        await call();
        await undo();
        server((path, body) => (body.called ? accepts(path, body) : [500, {}]));
        await online();
        for (let i = 0; i < 6; i++) await tick(60000);
        const [held] = API.heldWrites();
        expect(heldWriteWhat(held)).toBe('undo of a call');
        API.discardHeldWrite(held.key);
        expect(shown().call.on).toBe(true);
    });

    it('while the call is out, and then turned away, takes the mark back', async () => {
        let n = 0;
        let answer;
        server(() => (++n > 10 ? null : [500, {}]));
        const failing = global.fetch;
        global.fetch = vi.fn((url, init) => {
            const p = failing(url, init);
            return n > 10 && !String(url).includes('/api/time') ? new Promise((r) => { answer = r; }) : p;
        });
        const res = await call();
        for (let i = 0; i < 8 && !answer; i++) await tick(60000);
        expect(answer).toBeTypeOf('function');
        expect(API.discardHeldWrite(res.key)).toBe(true);
        answer({ ok: true, status: 200, json: async () => refuses('superseded', 'x')[1] });
        await tick(0);
        expect(shown().call).toBeUndefined();
    });
});

describe('while the call is out', () => {
    it('a push of the match as it was, or a refetch that left before it, does not take the mark off', async () => {
        const { _overlayPendingFields } = await import('../api_client_overlays.jsx');
        const ledger = createPushLedger();
        let answer;
        server(() => null);
        const inner = global.fetch;
        global.fetch = vi.fn((url, init) => { inner(url, init); return new Promise((r) => { answer = r; }); });
        await call();
        const push = { type: 'match_updated', data: { competitionId: 'c1', result: wire({ scheduledAt: '10:30' }) } };
        page = ledger.push(page, 'c1', push);
        expect(shown()).toMatchObject({ scheduledAt: '10:30', call: { on: true } });
        // Sent now, before the call is stored: the queued call is laid over it.
        const keepSentBefore = ledger.competitions();
        [page] = keepSentBefore([page], [_overlayPendingFields({ id: 'c1', poolMatches: [wire()] })]);
        expect(shown().call.on).toBe(true);
        const body = { called: true, modifiedAt: NOW, court: 'A', sideAId: 'p1', sideBId: 'p2' };
        answer({ ok: true, status: 200, json: async () => accepts('called', body)[1] });
        await tick(0);
        // The same refetch answered after the call landed and was pushed: the
        // queue holds nothing to lay over it, and the push ledger keeps the mark.
        page = ledger.push(page, 'c1', { type: 'match_updated', data: { competitionId: 'c1', result: wire({ call: markOf(body) }) } });
        [page] = keepSentBefore([page], [{ id: 'c1', poolMatches: [wire()] }]);
        expect(shown().call.on).toBe(true);
    });

    it('a fetched competition carries the queued call, a knockout match and the 3rd-place match too', async () => {
        const { _overlayPendingFields } = await import('../api_client_overlays.jsx');
        await API.setMatchCalled('c1', 'm-9', true, 'pw', { id: 'm-9', court: 'B', sideAId: 'p3', sideBId: 'p4' });
        const out = _overlayPendingFields({ id: 'c1', bracket: { rounds: [[{ id: 'm-1' }]], thirdPlaceMatch: { id: 'm-9' } } });
        expect(out.bracket.thirdPlaceMatch.call).toMatchObject({ on: true, court: 'B', sideAId: 'p3', sideBId: 'p4' });
        expect(out.bracket.rounds[0][0].call).toBeUndefined();
    });
});

describe('another tab sends the call', () => {
    const STARTED = 'Pool A match 1 has already started, so there is no need to call it.';
    const queueKey = `bc_write_queue_v2:${TOURNAMENT_ID}`;
    const answerKey = (key) => `bc_entry_answer_v1:${TOURNAMENT_ID}:${key}`;
    const shareRefusal = (key, enqueuedAt, match = wire({ status: 'running', modifiedAt: NOW + 5, scoreVersion: 1 })) => {
        const body = refuses('not_callable', STARTED, match)[1];
        _lsStore[answerKey(key)] = JSON.stringify({
            at: Date.now(), tab: 'other-tab', enqueuedAt, outcome: { value: body },
        });
        return body;
    };

    it('via storage event: runs onRefusal once with the refusal error, reverts the mark and raises no alert', async () => {
        const { _onStoredQueueChanged } = await import('../api_client_enqueue.jsx');
        const alerts = alertsHeard();
        const heard = [];
        const res = await call({ onRefusal: (e) => { heard.push(e); return true; } });
        await tick(0);
        const [entry] = stored();
        const oldRaw = _lsStore[queueKey];
        const body = shareRefusal(res.key, entry.enqueuedAt);
        _lsStore[queueKey] = '[]';

        _onStoredQueueChanged(oldRaw, '[]');
        await expect(res.settled).resolves.toEqual(body);
        expect(heard.map((e) => [e.message, e.reason])).toEqual([[STARTED, 'not_callable']]);
        expect(shown()).toMatchObject({ status: 'running' });
        expect(shown().call).toBeUndefined();
        expect(alerts).toEqual([]);
    });

    it('via _settleAnsweredElsewhere: runs onRefusal once with the refusal error, reverts the mark and raises no alert', async () => {
        const { _settleAnsweredElsewhere } = await import('../api_client_queue.jsx');
        const alerts = alertsHeard();
        const heard = [];
        const res = await call({ onRefusal: (e) => { heard.push(e); return true; } });
        await tick(0);
        const [entry] = stored();
        const body = shareRefusal(res.key, entry.enqueuedAt);

        expect(_settleAnsweredElsewhere('c1:Pool A-0')).toBe(true);
        await expect(res.settled).resolves.toEqual(body);
        expect(heard.map((e) => [e.message, e.reason])).toEqual([[STARTED, 'not_callable']]);
        expect(shown()).toMatchObject({ status: 'running' });
        expect(shown().call).toBeUndefined();
        expect(alerts).toEqual([]);
    });

    it('does not run onRefusal for a shared clock_skew answer', async () => {
        const { _settleAnsweredElsewhere } = await import('../api_client_queue.jsx');
        const heard = [];
        const res = await call({ onRefusal: (e) => { heard.push(e); return true; } });
        await tick(0);
        const [entry] = stored();
        _lsStore[answerKey(res.key)] = JSON.stringify({
            at: Date.now(), tab: 'other-tab', enqueuedAt: entry.enqueuedAt,
            outcome: { value: { applied: false, reason: 'clock_skew' } },
        });

        expect(_settleAnsweredElsewhere('c1:Pool A-0')).toBe(true);
        await tick(0);
        expect(heard).toEqual([]);
    });
});
