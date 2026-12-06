// bc-evts stage 3 review 3, F4: a tab of an older build open across the upgrade
// shared the outbox's storage key with the new build, read the new build's
// entries (tap events it does not know), rewrote them into its own score writes
// and pruned the shared key on a 4xx, so new taps were sent out of order or lost.
// bc-dclk FR15: the outbox now lives under one key per tournament,
// `bc_write_queue_v2:<tournament id>`. What a build before the tournament id
// left under `bc_write_queue` or the bare `bc_write_queue_v2` names no
// tournament, so it is held under `bc_write_queue_v2:unknown` and never sent by
// itself (assumption 20): on load the old key is removed; when an older tab
// still open writes it, it is handed back EMPTY ("[]", not removed: an older
// tab drops every entry of its own that the stored list no longer holds, so it
// stops sending what moved, where a removal would only make it drop the
// entries it took up from other tabs).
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

let API;
let _lsStore;
let _orig;

async function load() {
    vi.resetModules();
    API = (await import('../api_client.jsx')).API;
}

beforeEach(async () => {
    vi.useFakeTimers();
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
    await load();
});

afterEach(() => {
    if (API && typeof API.clearQueue === 'function') API.clearQueue();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.resetModules();
    global.fetch = _orig.fetch;
    global.EventSource = _orig.ES;
    global.localStorage = _orig.ls;
});

async function flushMicrotasks() { for (let i = 0; i < 30; i++) await Promise.resolve(); }
async function tick(ms = 0) { await vi.advanceTimersByTimeAsync(ms); await flushMicrotasks(); }
const NEW_KEY = `bc_write_queue_v2:${TOURNAMENT_ID}`;
const OLD_KEY = 'bc_write_queue';
const BARE_KEY = 'bc_write_queue_v2';
const UNKNOWN_KEY = 'bc_write_queue_v2:unknown';
const OTHER_KEY = 'bc_write_queue_v2:7e570000-0000-4000-8000-000000000002';
const read = (k) => JSON.parse(_lsStore[k] || '[]');
const answer = (status, body) => Promise.resolve({
    ok: status >= 200 && status < 300, status, headers: { get: () => null },
    json: async () => body, text: async () => JSON.stringify(body),
});
function server() {
    const sent = [];
    global.fetch = vi.fn((url, opts) => {
        if (String(url).includes('/api/time')) return Promise.reject(new TypeError('clock'));
        sent.push({ method: opts.method, url: String(url) });
        return answer(200, { id: 'x', index: 1, name: 'x', modifiedAt: 1 });
    });
    return sent;
}
const reconnect = async () => { window.dispatchEvent(new Event('online')); await tick(50); };

// A queued entry as a previous page left it: built by this module, then moved
// under the old key, as an older build would have stored it.
async function entryLeftUnderOldKey(name) {
    await API.addTeamMember('c1', 't1', name, 'pw');
    const entries = read(NEW_KEY);
    // This page's copy goes too, so only what is left under the old key holds it.
    API.clearQueue();
    return entries;
}

describe('the outbox\'s own storage key (F4, bc-dclk FR15)', () => {
    it('stores a write under the open tournament\'s key and never under a key an older build reads', async () => {
        await API.addTeamMember('c1', 't1', 'Ren Abe', 'pw');
        expect(read(NEW_KEY)).toHaveLength(1);
        expect(_lsStore[OLD_KEY]).toBeUndefined();
        expect(_lsStore[BARE_KEY]).toBeUndefined();
        expect(_lsStore[UNKNOWN_KEY]).toBeUndefined();
    });

    for (const [label, key] of [['the old key', OLD_KEY], ['the bare key, before the tournament id', BARE_KEY]]) {
        it(`holds what an older build left under ${label} on load, removes the key, and never sends it`, async () => {
            const left = await entryLeftUnderOldKey('Ren Abe');
            _lsStore[key] = JSON.stringify(left);
            await load();
            expect(read(UNKNOWN_KEY).map(([k]) => k), 'held, verbatim').toEqual(left.map(([k]) => k));
            expect(_lsStore[key], 'the old key goes').toBeUndefined();
            expect(read(NEW_KEY), 'not taken into the open tournament\'s queue').toEqual([]);

            const sent = server();
            await reconnect();
            expect(sent, 'never sent by itself').toEqual([]);
            expect(read(UNKNOWN_KEY)).toHaveLength(1);
        });
    }

    it('holds what an older tab writes under the old key while this page is open and hands it back empty', async () => {
        const left = await entryLeftUnderOldKey('Ren Abe');
        await load();
        const before = _lsStore[OLD_KEY] ?? null;
        _lsStore[OLD_KEY] = JSON.stringify(left);
        window.dispatchEvent(Object.assign(new Event('storage'), { key: OLD_KEY, oldValue: before, newValue: _lsStore[OLD_KEY] }));
        await tick(0);
        expect(read(UNKNOWN_KEY).map(([k]) => k)).toEqual(left.map(([k]) => k));
        expect(_lsStore[OLD_KEY], 'handed back empty, so an older tab drops its copy').toBe('[]');
        const sent = server();
        await reconnect();
        expect(sent).toEqual([]);
        expect(read(NEW_KEY)).toEqual([]);
    });

    it('a key both the held queue and the old key hold keeps the later write', async () => {
        const left = await entryLeftUnderOldKey('Ren Abe');
        const [[key, d]] = left;
        _lsStore[UNKNOWN_KEY] = JSON.stringify([[key, { ...d, enqueuedAt: d.enqueuedAt + 10, payload: { ...d.payload, name: 'Later' } }]]);
        _lsStore[OLD_KEY] = JSON.stringify(left);
        await load();
        expect(read(UNKNOWN_KEY)).toHaveLength(1);
        expect(read(UNKNOWN_KEY)[0][1].payload.name).toBe('Later');
        // The other way round: the older build's copy is the later one.
        delete _lsStore[UNKNOWN_KEY];
        _lsStore[UNKNOWN_KEY] = JSON.stringify([[key, { ...d, enqueuedAt: d.enqueuedAt - 10, payload: { ...d.payload, name: 'Earlier' } }]]);
        _lsStore[OLD_KEY] = JSON.stringify(left);
        await load();
        expect(read(UNKNOWN_KEY)[0][1].payload.name).toBe('Ren Abe');
    });

    it('a storage event that empties the old key takes nothing', async () => {
        await API.addTeamMember('c1', 't1', 'Ren Abe', 'pw');
        window.dispatchEvent(Object.assign(new Event('storage'), { key: OLD_KEY, oldValue: '[]', newValue: null }));
        await tick(0);
        expect(read(NEW_KEY)).toHaveLength(1);
        expect(_lsStore[UNKNOWN_KEY]).toBeUndefined();
    });

    it('another tournament\'s stored queue is never loaded, taken up or sent', async () => {
        const left = await entryLeftUnderOldKey('Ren Abe');
        _lsStore[OTHER_KEY] = JSON.stringify(left);
        await load();
        const sent = server();
        await reconnect();
        expect(sent).toEqual([]);
        // A tab of the other tournament writes its queue while this page is open.
        window.dispatchEvent(Object.assign(new Event('storage'), { key: OTHER_KEY, oldValue: null, newValue: _lsStore[OTHER_KEY] }));
        await tick(0);
        await reconnect();
        expect(sent).toEqual([]);
        expect(read(NEW_KEY)).toEqual([]);
        expect(read(OTHER_KEY), 'kept for its own tournament').toHaveLength(1);
    });

    it('a check-in, a court call and a settings save a previous page left are replayed after a reload (bc-obox)', async () => {
        await API.toggleCheckIn('c1', 'p1', true, 'pw');
        await API.sendAnnouncement('Call', 5, 'pw');
        await API.updateTournament({ name: 'Cup', tournamentVersion: 'v0', password: 'pw' }, 'pw');
        await API.updateCompetitionAwards('c1', [], 'pw', 'a0');
        expect(read(NEW_KEY)).toHaveLength(4);
        await load();
        const sent = server();
        await reconnect();
        expect(sent.map((r) => `${r.method} ${r.url}`).sort()).toEqual([
            'POST /api/tournament/announce',
            'PUT /api/competitions/c1/awards',
            'PUT /api/competitions/c1/participants/p1/checkin',
            'PUT /api/tournament',
        ]);
        expect(read(NEW_KEY)).toEqual([]);
    });

    it('a logout wipe clears the open tournament\'s queue only', async () => {
        _lsStore[UNKNOWN_KEY] = '[["k",{}]]';
        _lsStore[OTHER_KEY] = '[["k",{}]]';
        await API.addTeamMember('c1', 't1', 'Ren Abe', 'pw');
        API.clearQueue();
        expect(_lsStore[NEW_KEY]).toBeUndefined();
        expect(_lsStore[UNKNOWN_KEY], 'the writes held from before the update wait for their own choice').toBe('[["k",{}]]');
        expect(_lsStore[OTHER_KEY], 'another tournament\'s writes are kept').toBe('[["k",{}]]');
    });
});
