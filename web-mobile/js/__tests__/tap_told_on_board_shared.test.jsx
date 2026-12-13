// Stage 6 review 9 (F3, F4): what a board told as not applied.
// F3: a `duplicate` answer says only that the tap's id is already in the log
// (a tap turned away is logged too), so it takes a board's "Not applied" back
// only when the match's newest copy does not list the tap turned away.
// F4: the record is the device's, not the tab's: the tab that sends the batch
// knows what another tab's board told, and N taps told at once are one alert.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toldTapsKey, TOLD_TAPS_PREFIX } from '../told_taps.jsx';

// bc-dclk FR15: the outbox and every per-device record are kept per
// tournament, and the page learns which one is open before they load
// (app.jsx, from auth-config). Every fresh copy of tournament_scope.jsx
// knows this test tournament at once.
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
// The key a match's told taps are stored under: the open tournament's
// (tournament_scope.jsx scopeKey).
const storedToldKey = (c, m) => toldTapsKey(c, m).replace(TOLD_TAPS_PREFIX, `${TOLD_TAPS_PREFIX}${TOURNAMENT_ID}:`);
vi.mock('../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

let mod;
let API;
let _lsStore;
let _orig;
let es;

async function load() {
    vi.resetModules();
    mod = await import('../api_client.jsx');
    API = mod.API;
}

beforeEach(async () => {
    vi.useFakeTimers();
    _orig = { fetch: global.fetch, ES: global.EventSource, ls: global.localStorage };
    global.EventSource = class FakeES { constructor() { es = this; this.close = () => {}; } };
    global.EventSource.OPEN = 1;
    _lsStore = {};
    global.localStorage = {
        getItem: (k) => (k in _lsStore ? _lsStore[k] : null),
        setItem: (k, v) => { _lsStore[k] = String(v); },
        removeItem: (k) => { delete _lsStore[k]; },
        clear: () => { _lsStore = {}; },
    };
    global.fetch = vi.fn(() => Promise.reject(new TypeError('offline')));
    await load();
});

afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    global.fetch = _orig.fetch;
    global.EventSource = _orig.ES;
    global.localStorage = _orig.ls;
});

async function flushMicrotasks() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
async function tick(ms = 0) { await vi.advanceTimersByTimeAsync(ms); await flushMicrotasks(); }
const shown = { id: 'm1', compId: 'c1', phase: 'bracket', matchNumber: 3, status: 'running', modifiedAt: 0 };
const strike = { kind: 'ippon.add', pos: 2, side: 'a', letter: 'M' };

function listen() {
    const alerts = [];
    const outcomes = [];
    mod.subscribeQueueAlert((a) => alerts.push(a));
    API.subscribeTapOutcome('c1', 'm1', (o) => outcomes.push(o));
    return {
        alerts, outcomes,
        notApplied: () => alerts.filter((a) => a.kind === 'not_applied'),
        applied: () => alerts.filter((a) => a.kind === 'tap_applied'),
    };
}

// A score-events door: the first send is lost (`lost`), later ones answer
// each tap with `outcome` and the match copy `match`.
function server({ outcome, match, lost = 0 }) {
    let sends = 0;
    global.fetch = vi.fn((url, opts) => {
        const u = String(url);
        if (u.includes('/api/time')) return Promise.reject(new TypeError('clock'));
        if (u.endsWith('/score-events')) {
            sends++;
            if (sends <= lost) return Promise.reject(new TypeError('answer lost'));
            const body = JSON.parse(opts.body);
            return Promise.resolve({
                ok: true, status: 200,
                json: async () => ({ outcomes: body.events.map((e) => ({ id: e.id, outcome })), match }),
            });
        }
        return Promise.reject(new TypeError('offline'));
    });
}

const push = (result) => es.onmessage({
    data: JSON.stringify({ type: 'match_updated', data: { competitionId: 'c1', matchId: 'm1', result: { id: 'm1', ...result } } }),
    lastEventId: '',
});

describe('a duplicate answer for a tap the board told as not applied (F3)', () => {
    it('keeps the notice when the match still lists the tap turned away, and tells nothing more', async () => {
        const off = API.subscribeToEvents(() => {});
        const heard = listen();
        const t = API.recordTap('c1', 'm1', strike, 'pw', shown);
        await tick(0);
        API.tellPendingTapRefused('c1', 'm1', { id: t.id, outcome: 'noTarget', reason: 'bout_removed' }, strike);
        await tick(0);
        expect(heard.notApplied()).toHaveLength(1);
        // The server logged it noTarget; that answer was lost, the resend is a duplicate.
        server({ outcome: 'duplicate', match: { id: 'm1', scoreVersion: 4, turnedAway: { [t.id]: 'noTarget' } } });
        window.dispatchEvent(new Event('online'));
        await tick(5_000);
        expect(heard.applied(), 'never "applied after all"').toHaveLength(0);
        expect(heard.outcomes.filter((o) => o.id === t.id).map((o) => o.outcome)).toEqual(['noTarget']);
        push({ status: 'running', scoreVersion: 5, turnedAway: { [t.id]: 'noTarget' } });
        await tick(25_000);
        expect(heard.notApplied(), 'told once').toHaveLength(1);
        off();
    });

    it('takes the notice back when the match\'s copy does not list the tap', async () => {
        const heard = listen();
        const t = API.recordTap('c1', 'm1', strike, 'pw', shown);
        await tick(0);
        API.tellPendingTapRefused('c1', 'm1', { id: t.id, outcome: 'noTarget', reason: 'bout_removed' }, strike);
        await tick(0);
        server({ outcome: 'duplicate', match: { id: 'm1', scoreVersion: 4 } });
        window.dispatchEvent(new Event('online'));
        await tick(5_000);
        expect(heard.applied()).toHaveLength(1);
        expect(heard.outcomes.filter((o) => o.id === t.id).map((o) => o.outcome)).toEqual(['noTarget', 'applied']);
    });
});

describe('the board\'s notices are the device\'s (F4)', () => {
    it('taps told in one go are one alert', async () => {
        const heard = listen();
        const ids = [1, 2, 3].map((n) => API.recordTap('c1', 'm1', { ...strike, letter: n === 1 ? 'M' : 'K' }, 'pw', shown).id);
        await tick(0);
        for (const id of ids) {
            API.tellPendingTapRefused('c1', 'm1', { id, outcome: 'noTarget', reason: 'bout_removed' }, strike);
        }
        await tick(0);
        expect(heard.notApplied()).toHaveLength(1);
        expect(heard.notApplied()[0].count).toBe(3);
        expect(heard.outcomes.map((o) => o.id)).toEqual(ids);
    });

    it('the tab that sends the batch knows what another tab\'s board told', async () => {
        const t = API.recordTap('c1', 'm1', strike, 'pw', shown);
        await tick(0);
        API.tellPendingTapRefused('c1', 'm1', { id: t.id, outcome: 'noTarget', reason: 'bout_removed' }, strike);
        await tick(0);
        // Another tab of the device, sharing storage, sends the queued tap.
        await load();
        const heard = listen();
        server({ outcome: 'noTarget', match: { id: 'm1', scoreVersion: 4, turnedAway: { [t.id]: 'noTarget' } } });
        window.dispatchEvent(new Event('online'));
        await tick(5_000);
        expect(heard.notApplied(), 'told once on the device, by the board').toHaveLength(0);
    });

    it('a tap another tab\'s board told that this tab\'s batch finds applied is taken back on the device', async () => {
        const t = API.recordTap('c1', 'm1', strike, 'pw', shown);
        await tick(0);
        API.tellPendingTapRefused('c1', 'm1', { id: t.id, outcome: 'noTarget', reason: 'bout_removed' }, strike);
        await tick(0);
        const before = _lsStore[storedToldKey('c1', 'm1')];
        // The tab whose board told it has gone (its page went away).
        window.dispatchEvent(new Event('pagehide'));
        await load();
        const heard = listen();
        server({ outcome: 'applied', match: { id: 'm1', scoreVersion: 4 } });
        window.dispatchEvent(new Event('online'));
        await tick(5_000);
        expect(heard.applied(), 'the operator is told once, by a shown tab').toHaveLength(1);
        const after = _lsStore[storedToldKey('c1', 'm1')];
        expect(JSON.parse(after)[t.id].back, 'every tab hears it was taken back').toBe(true);
        expect(before).toBeTruthy();
    });

    it('a tab hears another tab took a notice back and takes its own note down', async () => {
        const heard = listen();
        const t = API.recordTap('c1', 'm1', strike, 'pw', shown);
        await tick(0);
        API.tellPendingTapRefused('c1', 'm1', { id: t.id, outcome: 'noTarget', reason: 'bout_removed' }, strike);
        await tick(0);
        const key = storedToldKey('c1', 'm1');
        const oldValue = _lsStore[key];
        const rec = JSON.parse(oldValue);
        rec[t.id] = { ...rec[t.id], back: true };
        const newValue = JSON.stringify(rec);
        _lsStore[key] = newValue;
        window.__bcStoredQueueHandler({ key, oldValue, newValue });
        await tick(0);
        expect(heard.outcomes.filter((o) => o.id === t.id).map((o) => o.outcome)).toEqual(['noTarget', 'applied']);
        // Stage 6 review 10, m1: this tab's board said "Not applied", so this
        // tab says it was applied after all, once for the device.
        expect(heard.applied(), 'the tab that told it is told it was applied').toHaveLength(1);
        window.__bcStoredQueueHandler({ key, oldValue, newValue });
        await tick(0);
        expect(heard.applied(), 'once').toHaveLength(1);
    });

    // m7: what this tab holds of a told tap goes when another tab takes the
    // entry out (an answer it settled), so the set never only grows.
    it('a tab forgets a told tap another tab settled', async () => {
        const heard = listen();
        const t = API.recordTap('c1', 'm1', strike, 'pw', shown);
        await tick(0);
        API.tellPendingTapRefused('c1', 'm1', { id: t.id, outcome: 'noTarget', reason: 'bout_removed' }, strike);
        await tick(0);
        const key = storedToldKey('c1', 'm1');
        const oldValue = _lsStore[key];
        delete _lsStore[key];
        window.__bcStoredQueueHandler({ key, oldValue, newValue: null });
        await tick(0);
        // Stage 6 review 11, minor 2: this tab still holds the tap queued (the
        // other tab stores the record before the queue), so a board render
        // meanwhile tells it nothing more.
        API.tellPendingTapRefused('c1', 'm1', { id: t.id, outcome: 'noTarget', reason: 'bout_removed' }, strike);
        await tick(0);
        expect(heard.outcomes.filter((o) => o.id === t.id)).toHaveLength(1);
        // Once the tap leaves this tab's queue, nothing of it is held here.
        const queued = _lsStore[`bc_write_queue_v2:${TOURNAMENT_ID}`];
        _lsStore[`bc_write_queue_v2:${TOURNAMENT_ID}`] = '[]';
        window.__bcStoredQueueHandler({ key: `bc_write_queue_v2:${TOURNAMENT_ID}`, oldValue: queued, newValue: '[]' });
        await tick(0);
        expect(API.pendingTaps('c1', 'm1'), 'the tap left this tab\'s queue').toEqual([]);
        API.tellPendingTapRefused('c1', 'm1', { id: t.id, outcome: 'noTarget', reason: 'bout_removed' }, strike);
        await tick(0);
        expect(heard.outcomes.filter((o) => o.id === t.id)).toHaveLength(2);
    });

    // m1: the tab whose batch finds it applied says nothing while the tab that
    // told it is shown and alive: that tab says it.
    it('a batch that finds applied a tap a live shown tab told leaves the alert to that tab', async () => {
        const t = API.recordTap('c1', 'm1', strike, 'pw', shown);
        await tick(0);
        API.tellPendingTapRefused('c1', 'm1', { id: t.id, outcome: 'noTarget', reason: 'bout_removed' }, strike);
        await tick(0);
        await load();
        const heard = listen();
        server({ outcome: 'applied', match: { id: 'm1', scoreVersion: 4 } });
        window.dispatchEvent(new Event('online'));
        await tick(5_000);
        expect(heard.applied(), 'the teller says it').toHaveLength(0);
        const rec = JSON.parse(_lsStore[storedToldKey('c1', 'm1')])[t.id];
        expect(rec.back).toBe(true);
        expect(rec.alerted, 'still the teller\'s to raise').toBeFalsy();
    });
});
