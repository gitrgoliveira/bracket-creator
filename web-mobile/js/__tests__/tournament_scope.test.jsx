// bc-dclk FR15: tournament_scope.jsx is the ONE owner of "this key for this
// tournament". A launch can open another tournament folder while a device keeps
// what it stored for the one before, and competition ids are made from names,
// so every per-device key that names something of a tournament is stored under
// its id, and the outbox keeps one stored queue per tournament.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const ID = '7e570000-0000-4000-8000-000000000001';
const OTHER = '7e570000-0000-4000-8000-000000000002';

let scope;

beforeEach(async () => {
    localStorage.clear();
    sessionStorage.clear();
    vi.resetModules();
    scope = await import('../tournament_scope.jsx');
});

afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.resetModules();
});

describe('scopeKey and unscopeKey', () => {
    it('a key with no ":" carries the id after one; a key with one carries it after its first', () => {
        expect(scope.scopeKey('bc_watchlist', ID)).toBe(`bc_watchlist:${ID}`);
        expect(scope.scopeKey('bc_told_taps_v1:c1␟m1', ID)).toBe(`bc_told_taps_v1:${ID}:c1␟m1`);
        expect(scope.scopeKey('bc_write_queue_v2', scope.UNKNOWN_TOURNAMENT)).toBe('bc_write_queue_v2:unknown');
    });

    it('answers null while no tournament is known, or for something that is not an id', () => {
        expect(scope.scopeKey('bc_watchlist')).toBeNull();
        expect(scope.scopeKey('bc_watchlist', 'not-an-id')).toBeNull();
        expect(scope.unscopeKey(`bc_watchlist:${ID}`)).toBeNull();
    });

    it('reads back the name a store knows, and null for another tournament\'s key or an unlisted name', () => {
        scope.learnTournamentId(ID);
        expect(scope.unscopeKey(`bc_watchlist:${ID}`)).toBe('bc_watchlist');
        expect(scope.unscopeKey(`bc_told_taps_v1:${ID}:c1␟m1`)).toBe('bc_told_taps_v1:c1␟m1');
        expect(scope.unscopeKey(`bc_watchlist:${OTHER}`)).toBeNull();
        expect(scope.unscopeKey('bc_watchlist')).toBeNull();
        expect(scope.unscopeKey(`bc_operator_courts:${ID}`), 'a device setting is not a tournament key').toBeNull();
        expect(scope.unscopeKey(null)).toBeNull();
    });
});

// An operator's tablet that reloads while the server cannot say which
// tournament is open takes the one it had open last, on its own word.
describe('assumeLastTournament', () => {
    it('takes the tournament this device learned last, and runs what waited for one', async () => {
        scope.learnTournamentId(ID);
        vi.resetModules();
        scope = await import('../tournament_scope.jsx');
        const told = vi.fn();
        scope.afterTournamentKnown(told);
        scope.assumeLastTournament();
        expect(scope.openTournamentId()).toBe(ID);
        expect(scope.tournamentAssumed()).toBe(true);
        expect(told).toHaveBeenCalledExactlyOnceWith(ID);
    });

    it('takes none on a device that never had one open, and never over a tournament the page holds', () => {
        scope.assumeLastTournament();
        expect(scope.openTournamentId()).toBeNull();
        expect(scope.tournamentAssumed()).toBe(false);
        scope.learnTournamentId(ID);
        scope.keepLastTournament(OTHER);
        scope.assumeLastTournament();
        expect(scope.openTournamentId()).toBe(ID);
        expect(scope.tournamentAssumed()).toBe(false);
    });

    it('the server naming the same one confirms it, once; only then do the bare keys move under it', () => {
        localStorage.setItem('bc_watchlist', '["p1"]');
        scope.keepLastTournament(ID);
        const confirmed = vi.fn();
        scope.onTournamentConfirmed(confirmed);
        scope.assumeLastTournament();
        expect(localStorage.getItem('bc_watchlist'), 'a guess moves nothing').toBe('["p1"]');
        expect(confirmed).not.toHaveBeenCalled();
        expect(scope.learnTournamentId(ID)).toBe(true);
        expect(scope.learnTournamentId(ID)).toBe(true);
        expect(scope.tournamentAssumed()).toBe(false);
        expect(confirmed).toHaveBeenCalledExactlyOnceWith(ID);
        expect(localStorage.getItem(`bc_watchlist:${ID}`)).toBe('["p1"]');
        expect(localStorage.getItem('bc_watchlist')).toBeNull();
    });

    it('the server naming another one is not learned: the page stays on the assumed one until it reloads', () => {
        scope.keepLastTournament(ID);
        scope.assumeLastTournament();
        expect(scope.learnTournamentId(OTHER)).toBe(false);
        expect(scope.openTournamentId()).toBe(ID);
        expect(scope.tournamentAssumed()).toBe(true);
    });

    it('a tournament learned without a guess confirms nothing', () => {
        const confirmed = vi.fn();
        scope.onTournamentConfirmed(confirmed);
        scope.learnTournamentId(ID);
        expect(confirmed).not.toHaveBeenCalled();
    });

    it('forgets the tournament before when the new one cannot be stored, so a later start never takes the wrong one', () => {
        scope.keepLastTournament(ID);
        const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
        try {
            scope.keepLastTournament(OTHER);
        } finally {
            full.mockRestore();
        }
        expect(localStorage.getItem('bc_last_tournament_v1')).toBeNull();
    });

    it('a server that names none is remembered as none', () => {
        scope.keepLastTournament(ID);
        scope.keepLastTournament('');
        scope.assumeLastTournament();
        expect(scope.openTournamentId()).toBeNull();
    });
});

describe('learnTournamentId', () => {
    it('keeps the first id it learns for the page\'s life', () => {
        expect(scope.openTournamentId()).toBeNull();
        expect(scope.learnTournamentId('nope')).toBe(false);
        expect(scope.openTournamentId()).toBeNull();
        expect(scope.learnTournamentId(ID)).toBe(true);
        expect(scope.learnTournamentId(ID)).toBe(true);
        expect(scope.learnTournamentId(OTHER), 'another tournament is a reload, never a switch').toBe(false);
        expect(scope.openTournamentId()).toBe(ID);
    });

    it('runs what waited for it, in order, and a step that throws does not stop the others', () => {
        const ran = [];
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        scope.afterTournamentKnown((id) => ran.push(`a:${id}`));
        scope.afterTournamentKnown(() => { throw new Error('boom'); });
        scope.afterTournamentKnown((id) => ran.push(`b:${id}`));
        expect(ran).toEqual([]);
        scope.learnTournamentId(ID);
        expect(ran).toEqual([`a:${ID}`, `b:${ID}`]);
        expect(err).toHaveBeenCalledTimes(1);
        scope.afterTournamentKnown((id) => ran.push(`c:${id}`));
        expect(ran, 'runs at once once known').toEqual([`a:${ID}`, `b:${ID}`, `c:${ID}`]);
        err.mockRestore();
    });

    it('moves the bare keys of a build before the id under it, once; a key the id holds keeps its own value', () => {
        localStorage.setItem('bc_watchlist', '["old"]');
        localStorage.setItem('bc_reveal_keys', '[1]');
        localStorage.setItem(`bc_reveal_keys:${ID}`, '[2]');
        localStorage.setItem('bc_landed_taps_v2:c1␟m1', '{}');
        localStorage.setItem('bc_password', 'pw');
        localStorage.setItem('bc_operator_courts', '["A"]');
        localStorage.setItem('bc_write_queue_v2', '[]');
        sessionStorage.setItem('bc_court_control_answer_v1:A', '{"court":"A"}');
        scope.learnTournamentId(ID);
        expect(localStorage.getItem(`bc_watchlist:${ID}`)).toBe('["old"]');
        expect(localStorage.getItem('bc_watchlist')).toBeNull();
        expect(localStorage.getItem(`bc_reveal_keys:${ID}`), 'kept its own').toBe('[2]');
        expect(localStorage.getItem('bc_reveal_keys')).toBeNull();
        expect(localStorage.getItem(`bc_landed_taps_v2:${ID}:c1␟m1`)).toBe('{}');
        expect(localStorage.getItem(`bc_password:${ID}`)).toBe('pw');
        expect(localStorage.getItem('bc_operator_courts'), 'a device setting stays shared').toBe('["A"]');
        expect(localStorage.getItem('bc_write_queue_v2'), 'the outbox holds its own (api_client_queue.jsx)').toBe('[]');
        expect(localStorage.getItem(`bc_write_queue_v2:${ID}`)).toBeNull();
        expect(sessionStorage.getItem(`bc_court_control_answer_v1:${ID}:A`)).toBe('{"court":"A"}');
        expect(sessionStorage.getItem('bc_court_control_answer_v1:A')).toBeNull();
    });

    it('never moves a key that already belongs to a tournament', () => {
        localStorage.setItem(`bc_watchlist:${OTHER}`, '["theirs"]');
        localStorage.setItem('bc_write_queue_v2:unknown', '[]');
        scope.learnTournamentId(ID);
        expect(localStorage.getItem(`bc_watchlist:${OTHER}`)).toBe('["theirs"]');
        expect(localStorage.getItem(`bc_watchlist:${ID}`)).toBeNull();
        expect(localStorage.getItem('bc_write_queue_v2:unknown')).toBe('[]');
    });
});

describe('tournamentStorage', () => {
    it('throws while no tournament is known, so a store reads it as storage unavailable', () => {
        const s = scope.tournamentStorage(() => localStorage);
        expect(() => s.getItem('bc_watchlist')).toThrow();
        expect(() => s.setItem('bc_watchlist', '[]')).toThrow();
        expect(() => s.keys()).toThrow();
        expect(localStorage.length).toBe(0);
    });

    it('reads and writes the open tournament\'s keys under the store\'s own names, in both spellings', () => {
        localStorage.setItem(`bc_told_taps_v1:${OTHER}:c1␟m1`, 'theirs');
        scope.learnTournamentId(ID);
        const s = scope.tournamentStorage(localStorage);
        s.setItem('bc_told_taps_v1:c1␟m1', 'ours');
        expect(localStorage.getItem(`bc_told_taps_v1:${ID}:c1␟m1`)).toBe('ours');
        expect(s.get('bc_told_taps_v1:c1␟m1')).toBe('ours');
        s.set('bc_watchlist', '[]');
        expect(s.keys().sort()).toEqual(['bc_told_taps_v1:c1␟m1', 'bc_watchlist']);
        s.remove('bc_watchlist');
        s.removeItem('bc_told_taps_v1:c1␟m1');
        expect(s.keys()).toEqual([]);
        expect(localStorage.getItem(`bc_told_taps_v1:${OTHER}:c1␟m1`), 'another tournament\'s is untouched').toBe('theirs');
    });

    it('reaches the storage lazily, and throws when there is none', () => {
        scope.learnTournamentId(ID);
        let raw = null;
        const s = scope.tournamentStorage(() => raw);
        expect(() => s.getItem('bc_watchlist')).toThrow();
        raw = localStorage;
        s.setItem('bc_watchlist', '[1]');
        expect(localStorage.getItem(`bc_watchlist:${ID}`)).toBe('[1]');
    });
});

describe('storedTournamentIds', () => {
    it('lists every tournament storage holds the key for, unknown included', () => {
        localStorage.setItem(`bc_write_queue_v2:${ID}`, '[]');
        localStorage.setItem(`bc_write_queue_v2:${OTHER}`, '[]');
        localStorage.setItem('bc_write_queue_v2:unknown', '[]');
        localStorage.setItem('bc_write_queue_v2', '[]');
        localStorage.setItem('bc_write_queue_v2:junk', '[]');
        expect(scope.storedTournamentIds('bc_write_queue_v2').sort()).toEqual([ID, OTHER, 'unknown'].sort());
    });
});

describe('the organiser\'s sign-in', () => {
    it('is kept for the tournament it was made for', () => {
        expect(scope.storedCredential(), 'nothing before the tournament is known').toEqual({ authed: false, password: '' });
        expect(scope.storeCredential(true, 'pw'), 'nothing stored before then').toBe(false);
        localStorage.setItem(`bc_authed:${OTHER}`, 'true');
        localStorage.setItem(`bc_password:${OTHER}`, 'theirs');
        scope.learnTournamentId(ID);
        expect(scope.storedCredential(), 'another tournament\'s password asks for sign-in').toEqual({ authed: false, password: '' });
        expect(scope.storeCredential(true, 'ours')).toBe(true);
        expect(scope.storedCredential()).toEqual({ authed: true, password: 'ours' });
        scope.forgetStoredCredential();
        expect(scope.storedCredential()).toEqual({ authed: false, password: '' });
        expect(localStorage.getItem(`bc_password:${OTHER}`), 'another tournament\'s sign-in stays').toBe('theirs');
    });
});

describe('the outbox per tournament', () => {
    let _orig;
    beforeEach(() => {
        vi.useFakeTimers();
        _orig = { fetch: global.fetch, ES: global.EventSource };
        global.EventSource = class FakeES { constructor() { this.close = () => {}; } };
        global.EventSource.OPEN = 1;
        global.fetch = vi.fn(() => Promise.reject(new TypeError('offline')));
    });
    afterEach(() => {
        vi.clearAllTimers();
        vi.useRealTimers();
        global.fetch = _orig.fetch;
        global.EventSource = _orig.ES;
    });
    const tick = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); for (let i = 0; i < 30; i++) await Promise.resolve(); };

    it('stores nothing before the tournament is known, then stores what was queued meanwhile under its id', async () => {
        const { API } = await import('../api_client.jsx');
        await API.addTeamMember('c1', 't1', 'Ren Abe', 'pw');
        await tick(0);
        expect(Object.keys(localStorage).filter((k) => k.startsWith('bc_write_queue'))).toEqual([]);
        scope.learnTournamentId(ID);
        await tick(0);
        const stored = JSON.parse(localStorage.getItem(`bc_write_queue_v2:${ID}`));
        expect(stored).toHaveLength(1);
        expect(stored[0][1].kind).toBe('member');
        API.clearQueue();
    });

    it('loads the open tournament\'s queue alone, and holds a queue saved before the id as unknown', async () => {
        const { API } = await import('../api_client.jsx');
        scope.learnTournamentId(ID);
        await API.addTeamMember('c1', 't1', 'Ren Abe', 'pw');
        const entries = localStorage.getItem(`bc_write_queue_v2:${ID}`);
        API.clearQueue();
        localStorage.setItem(`bc_write_queue_v2:${OTHER}`, entries);
        localStorage.setItem('bc_write_queue_v2', entries);
        vi.resetModules();
        scope = await import('../tournament_scope.jsx');
        const again = await import('../api_client.jsx');
        expect(localStorage.getItem('bc_write_queue_v2'), 'moved at load').toBeNull();
        expect(localStorage.getItem('bc_write_queue_v2:unknown')).toBe(entries);
        scope.learnTournamentId(ID);
        await tick(0);
        expect(localStorage.getItem(`bc_write_queue_v2:${ID}`), 'nothing of the others loaded into it').toBeNull();
        expect(localStorage.getItem(`bc_write_queue_v2:${OTHER}`)).toBe(entries);
        again.API.clearQueue();
        expect(localStorage.getItem('bc_write_queue_v2:unknown'), 'a sign-out keeps the held writes').toBe(entries);
    });
});
