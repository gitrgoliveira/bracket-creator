import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// bc-dclk FR15: a write queued before the page knows its tournament is held in
// memory only (the stored queue is the open tournament's, and its key needs
// the id). When the id is learned the load stores what was held, whatever the
// stored value holds: nothing, or something that is not a queue (corrupt
// storage), which used to end the load before the store.
const ID = '7e570000-0000-4000-8000-000000000001';
const KEY = `bc_write_queue_v2:${ID}`;

let API;
let scope;
let _lsStore;
let _orig;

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
    vi.resetModules();
    scope = await import('../tournament_scope.jsx');
    API = (await import('../api_client.jsx')).API;
});

afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.resetModules();
    global.fetch = _orig.fetch;
    global.EventSource = _orig.ES;
    global.localStorage = _orig.ls;
});

describe('the writes held before the tournament id is known', () => {
    for (const [label, stored] of [['no stored queue', null], ['a stored value that is not a queue', '{"not":"a queue"}']]) {
        it(`are stored once the id arrives over ${label}`, async () => {
            await API.addTeamMember('c1', 't1', 'Ren Abe', 'pw');
            expect(scope.openTournamentId()).toBe(null);
            expect(_lsStore[KEY], 'nothing is stored before the id').toBeUndefined();

            if (stored !== null) _lsStore[KEY] = stored;
            scope.learnTournamentId(ID);

            const entries = JSON.parse(_lsStore[KEY]);
            expect(Array.isArray(entries)).toBe(true);
            expect(entries).toHaveLength(1);
        });
    }
});
