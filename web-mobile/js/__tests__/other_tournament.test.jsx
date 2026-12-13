// bc-dclk FR15: a launch can open another tournament folder under a page that
// is still open, and competition ids are made from names, so two tournaments
// can share one. Every request names the tournament the page holds
// (X-Tournament-Id, requestHeaders) and the server refuses one naming another,
// 409 other_tournament. On the device that refusal never drops, parks or
// loops a write: a queued write, a tap batch and a court's write sequence are
// HELD in their own tournament's stored queue, the outbox sends nothing more,
// and the page reloads, once, onto the tournament open now. Any other request
// answered so reloads the page too, and so does the event stream naming
// another tournament (its hello, or a tournament_updated).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The outbox and every per-device record are kept per tournament, and the
// page learns which one is open before they load (app.jsx, from auth-config).
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
const OTHER_ID = '7e570000-0000-4000-8000-000000000002';
vi.mock('../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

const STORED_QUEUE = `bc_write_queue_v2:${TOURNAMENT_ID}`;
const SEQ = '/api/write-sequence';
const HOLDS = { court: 'A', holderKey: 'aaaa', device: 'ipad', youHold: true, youWereDisplaced: false, sameDevice: true, since: 1, lastActiveAt: 2 };
const strike = { kind: 'ippon.add', pos: 0, side: 'a', letter: 'M' };
const finishPatch = { status: 'completed', ipponsA: ['M'], ipponsB: [], winner: 'a' };
const startPatch = { status: 'running', startOnly: true, changed: ['result'] };
const matchOf = (id, status = 'running') => ({ id, compId: 'c1', status, court: 'A', phase: 'pool', modifiedAt: 10, scoreVersion: 1 });
const REFUSAL = { error: 'This page belongs to another tournament. Reload the page.', code: 'other_tournament' };

class FakeEventSource {
    constructor(url) {
        this.url = url;
        this.readyState = 0;
        FakeEventSource.instances.push(this);
    }
    close() { this.readyState = 2; }
}
FakeEventSource.OPEN = 1;
FakeEventSource.instances = [];

let mod, API, requests, version, cc, events, reload, alerts, sent, mode, offs, _orig;

async function flushMicrotasks() { for (let i = 0; i < 40; i++) await Promise.resolve(); }
async function tick(ms = 0) { await vi.advanceTimersByTimeAsync(ms); await flushMicrotasks(); }
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body, clone() { return this; } });

beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    _orig = { fetch: global.fetch, ES: global.EventSource, BC: global.BroadcastChannel };
    global.BroadcastChannel = undefined;
    FakeEventSource.instances = [];
    global.EventSource = FakeEventSource;
    localStorage.clear();
    sessionStorage.clear();
    sent = [];
    offs = [];
    // 'offline': every write fails to reach the server; 'other': the server
    // holds another tournament and refuses every write; 'online': answered.
    mode = 'other';
    global.fetch = vi.fn((url, init = {}) => {
        const u = String(url);
        if (u.includes('/api/courts/')) return Promise.resolve(json(200, HOLDS));
        if (u.includes('/api/time')) return Promise.reject(new TypeError('clock'));
        if (!init.method || init.method === 'GET') return Promise.reject(new TypeError('offline'));
        sent.push({ url: u, method: init.method, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
        if (mode === 'offline') return Promise.reject(new TypeError('offline'));
        if (mode === 'other') return Promise.resolve(json(409, REFUSAL));
        return Promise.resolve(json(200, { status: 'completed' }));
    });
    mod = await import('../api_client.jsx');
    API = mod.API;
    requests = await import('../api_client_requests.jsx');
    version = await import('../app_version.jsx');
    cc = await import('../court_control.jsx');
    events = await import('../api_client_events.jsx');
    reload = vi.fn();
    version.setReloader(reload);
    alerts = [];
    mod.subscribeQueueAlert((a) => alerts.push(a));
});

afterEach(async () => {
    for (const off of offs) off();
    API.clearQueue();
    await tick(0);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.resetModules();
    global.fetch = _orig.fetch;
    global.EventSource = _orig.ES;
    global.BroadcastChannel = _orig.BC;
});

const quiet = (w) => { if (w && w.settled) w.settled.catch(() => {}); return w; };
const queued = () => API.unsentWrites().total;
const stored = () => JSON.parse(localStorage.getItem(STORED_QUEUE) || '[]');
const storedMatches = () => stored().map(([, d]) => d.matchID).sort();

describe('a write the server refuses as another tournament\'s', () => {
    it('names the tournament this page holds on the request', async () => {
        quiet(await API.recordScore('c1', 'm1', finishPatch, 'pw', matchOf('m1')));
        await tick(0);
        expect(sent).toHaveLength(1);
        expect(sent[0].headers['X-Tournament-Id']).toBe(TOURNAMENT_ID);
        expect(sent[0].headers['X-Tournament-Password']).toBe('pw');
    });

    it('a queued result is held in its tournament\'s stored queue, the page reloads once, and nothing more is sent', async () => {
        quiet(await API.recordScore('c1', 'm1', finishPatch, 'pw', matchOf('m1')));
        await tick(0);
        expect(sent).toHaveLength(1);
        expect(requests.otherTournamentOpen()).toBe(true);
        expect(reload).toHaveBeenCalledTimes(1);
        // Held, not dropped and not parked: it waits for its tournament.
        expect(queued()).toBe(1);
        expect(storedMatches()).toEqual(['m1']);
        expect(stored().every(([, d]) => !d.parked)).toBe(true);
        expect(alerts.filter((a) => a.kind === 'rejected' || a.kind === 'not_applied')).toEqual([]);

        // Never retried in a loop, and a later write is not sent either.
        quiet(await API.recordScore('c1', 'm2', finishPatch, 'pw', matchOf('m2')));
        await tick(120000);
        expect(sent).toHaveLength(1);
        expect(queued()).toBe(2);
        expect(storedMatches()).toEqual(['m1', 'm2']);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('a tap batch keeps every tap queued with its id, never parked, and is not resent', async () => {
        API.recordTap('c1', 'm1', strike, 'pw', matchOf('m1'));
        API.recordTap('c1', 'm1', { ...strike, letter: 'K' }, 'pw', matchOf('m1'));
        await tick(0);
        const batches = sent.filter((c) => c.url.endsWith('/score-events'));
        expect(batches).toHaveLength(1);
        const ids = batches[0].body.events.map((e) => e.id);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(queued()).toBe(ids.length);
        const taps = stored().filter(([, d]) => d.kind === 'tap' || (d.payload && d.payload.id));
        expect(taps.map(([, d]) => d.payload.id).sort()).toEqual([...ids].sort());
        expect(stored().every(([, d]) => !d.parked)).toBe(true);
        await tick(120000);
        expect(sent).toHaveLength(1);
    });

    it('a court\'s write sequence holds every part, and the chain is not resent', async () => {
        offs.push(cc.mountCourtControl('A', () => 'pw'));
        await tick(0);
        mode = 'offline';
        quiet(await API.recordScore('c1', 'm1', startPatch, 'pw', matchOf('m1', 'scheduled')));
        API.recordTap('c1', 'm1', strike, 'pw', matchOf('m1'));
        quiet(await API.recordScore('c1', 'm1', finishPatch, 'pw', matchOf('m1')));
        await tick(0);
        const waiting = queued();
        expect(waiting).toBeGreaterThan(1);
        sent.length = 0;
        mode = 'other';
        await tick(1000);
        const chains = sent.filter((c) => c.url === SEQ);
        expect(chains).toHaveLength(1);
        expect(chains[0].headers['X-Tournament-Id']).toBe(TOURNAMENT_ID);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(queued()).toBe(waiting);
        expect(stored().every(([, d]) => !d.parked)).toBe(true);
        await tick(120000);
        expect(sent.filter((c) => c.url === SEQ)).toHaveLength(1);
        expect(sent).toHaveLength(1);
        // The court console's event stream, which this test never opens, gives
        // up at the cap in those two minutes and says so; nothing else warns.
        expect(console.warn.mock.calls.map((c) => c[0])).toEqual(['[sse] the event stream did not open within the cap']);
        console.warn.mockClear();
    });
});

describe('any other request the server refuses as another tournament\'s', () => {
    it('reloads the page, once, through every request wrapper', async () => {
        global.fetch = vi.fn(() => Promise.resolve(json(409, REFUSAL)));
        const res = await requests.fetchWithTimeout('/api/viewer/tournament', { headers: requests.requestHeaders() });
        expect(res.status).toBe(409);
        // The caller still reads the body as it came.
        expect((await res.json()).code).toBe('other_tournament');
        expect(reload).toHaveBeenCalledTimes(1);
        await requests.apiFetch('/api/tournament/backup');
        await requests._fetchJson('/api/viewer/competitions', {});
        expect(reload).toHaveBeenCalledTimes(1);
        expect(requests.otherTournamentOpen()).toBe(true);
    });

    it('a download through apiFetch reloads the page too', async () => {
        global.fetch = vi.fn(() => Promise.resolve(json(409, REFUSAL)));
        await requests.apiFetch('/api/tournament/backup');
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('another 409 does not reload the page, and the outbox goes on', async () => {
        global.fetch = vi.fn(() => Promise.resolve(json(409, { code: 'config_changed', error: 'changed' })));
        await requests.fetchWithTimeout('/api/competitions/c1', {});
        await requests._fetchJson('/api/competitions/c1', {});
        expect(reload).not.toHaveBeenCalled();
        expect(requests.otherTournamentOpen()).toBe(false);
    });

    it("the printed address's read and writes name the page's tournament", async () => {
        global.fetch = vi.fn(() => Promise.resolve(json(200, { records: [] })));
        await requests.fetchAddressStatus('pw');
        await requests.confirmAddress('pw', 'http://192.168.1.20:8080');
        await requests.clearPrintRecords('', []);
        const sent = global.fetch.mock.calls.map(([, init]) => init.headers);
        expect(sent).toEqual([
            { 'X-Tournament-Password': 'pw', 'X-Tournament-Id': TOURNAMENT_ID },
            { 'Content-Type': 'application/json', 'X-Tournament-Password': 'pw', 'X-Tournament-Id': TOURNAMENT_ID },
            { 'Content-Type': 'application/json', 'X-Tournament-Password': '', 'X-Tournament-Id': TOURNAMENT_ID },
        ]);
    });

    it('a request names no tournament before the page knows one is open', async () => {
        vi.resetModules();
        vi.doUnmock('../tournament_scope.jsx');
        try {
            const fresh = await import('../api_client_requests.jsx');
            expect(fresh.requestHeaders({ password: 'pw', json: true })).toEqual({
                'Content-Type': 'application/json', 'X-Tournament-Password': 'pw',
            });
            expect(fresh.requestHeaders({ always: true })).toEqual({ 'X-Tournament-Password': '' });
            expect(fresh.requestHeaders({ confirmPassword: 'typed' })).toEqual({ 'X-Confirm-Password': 'typed' });
        } finally {
            // The tests after this one read the test tournament again.
            vi.doMock('../tournament_scope.jsx', async (importOriginal) => {
                const scope = await importOriginal();
                scope.learnTournamentId(TOURNAMENT_ID);
                return scope;
            });
        }
    });
});

describe('the event stream naming the tournament the server holds', () => {
    async function openStream() {
        events.setAudienceAndReconnect('viewer', '');
        offs.push(API.subscribeToEvents(() => {}));
        await tick(0);
        const source = FakeEventSource.instances.at(-1);
        expect(source).toBeTruthy();
        source.readyState = 1;
        source.onopen();
        return (frame) => source.onmessage({ data: JSON.stringify(frame), lastEventId: '' });
    }

    it('a hello naming this page\'s tournament changes nothing', async () => {
        const push = await openStream();
        push({ type: 'heartbeat', hello: true, tournamentId: TOURNAMENT_ID });
        await tick(0);
        expect(reload).not.toHaveBeenCalled();
        expect(requests.otherTournamentOpen()).toBe(false);
    });

    it('a hello naming another tournament reloads the page and stops the outbox', async () => {
        const push = await openStream();
        push({ type: 'heartbeat', hello: true, tournamentId: OTHER_ID });
        await tick(0);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(requests.otherTournamentOpen()).toBe(true);
        mode = 'online';
        quiet(await API.recordScore('c1', 'm1', finishPatch, 'pw', matchOf('m1')));
        await tick(60000);
        expect(sent).toHaveLength(0);
        expect(queued()).toBe(1);
    });

    it('a tournament_updated naming another tournament reloads the page; one naming none does not', async () => {
        const push = await openStream();
        push({ type: 'tournament_updated', data: { name: 'Spring cup' } });
        await tick(0);
        expect(reload).not.toHaveBeenCalled();
        push({ type: 'tournament_updated', data: { tournamentId: OTHER_ID } });
        await tick(0);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('a hello naming no tournament (an id that is not one) changes nothing', async () => {
        const push = await openStream();
        push({ type: 'heartbeat', hello: true });
        push({ type: 'heartbeat', hello: true, tournamentId: 'not-an-id' });
        await tick(0);
        expect(reload).not.toHaveBeenCalled();
    });
});
