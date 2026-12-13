// bc-dclk FR15: a page that could not ask which tournament is open works in the
// one this device had open last (assumeLastTournament, tournament_scope.jsx).
// Its outbox sends nothing on that word alone: each pass first asks the server
// itself (auth-config), so a held result goes out once the server is back, even
// when the event stream never opens. The server naming another tournament, or
// none, sends nothing and reloads the page; one that does not answer is a pass
// with no connection.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const CUP = '7e570000-0000-4000-8000-000000000001';
const OTHER = '7e570000-0000-4000-8000-000000000002';
const STORED_QUEUE = `bc_write_queue_v2:${CUP}`;
const finishPatch = { status: 'completed', ipponsA: ['M'], ipponsB: [], winner: 'a' };
const matchOf = (id) => ({ id, compId: 'c1', status: 'running', court: 'A', phase: 'pool', modifiedAt: 10, scoreVersion: 1 });
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body, clone() { return this; } });

let API, scope, reload, server, _orig;

async function tick(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 60; i++) await Promise.resolve();
}
const quiet = (w) => { if (w && w.settled) w.settled.catch(() => {}); return w; };
const finish = async (id) => quiet(await API.recordScore('c1', id, finishPatch, 'pw', matchOf(id)));
const stored = () => JSON.parse(localStorage.getItem(STORED_QUEUE) || '[]').map(([, d]) => d.matchID);

beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    _orig = { fetch: global.fetch, BC: global.BroadcastChannel };
    global.BroadcastChannel = undefined;
    localStorage.clear();
    sessionStorage.clear();
    // authConfig: what auth-config answers ('down', 'failing' for a 503,
    // 'hanging' for a link that drops it, or the tournament id it names).
    server = { authConfig: 'down', asked: 0, writes: [] };
    global.fetch = vi.fn(async (url, init = {}) => {
        const u = String(url);
        if (u === '/api/auth-config') {
            server.asked++;
            if (server.authConfig === 'hanging') {
                return new Promise((_resolve, reject) => {
                    init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
                });
            }
            if (server.authConfig === 'failing') return json(503, { error: 'x', tournamentId: CUP });
            if (server.authConfig !== 'down') return json(200, { mode: 'file', resetEnabled: true, tournamentId: server.authConfig });
        }
        if (server.authConfig === 'down' || !init.method || init.method === 'GET') throw new TypeError('offline');
        server.writes.push(u);
        return json(200, { status: 'completed' });
    });
    localStorage.setItem('bc_last_tournament_v1', CUP);
    ({ API } = await import('../api_client.jsx'));
    scope = await import('../tournament_scope.jsx');
    reload = vi.fn();
    (await import('../app_version.jsx')).setReloader(reload);
    scope.assumeLastTournament();
});

afterEach(async () => {
    API.clearQueue();
    await tick(0);
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.resetModules();
    global.fetch = _orig.fetch;
    global.BroadcastChannel = _orig.BC;
});

describe('the outbox of a page that only assumes its tournament', () => {
    it('asks the server which tournament is open and sends in the same pass, with no event stream', async () => {
        server.authConfig = CUP;
        await finish('m1');
        await tick(0);
        expect(server.writes).toEqual(['/api/competitions/c1/matches/m1/score']);
        expect(server.asked).toBe(1);
        expect(API.unsentWrites().total).toBe(0);
        expect(scope.tournamentAssumed()).toBe(false);
        expect(reload).not.toHaveBeenCalled();
    });

    it.each([
        ['does not answer', 'down'],
        ['answers an error', 'failing'],
    ])('keeps a result when auth-config %s, says it is not sent, and sends it on a retry', async (_what, how) => {
        server.authConfig = how;
        await finish('m1');
        await tick(0);
        expect(server.writes).toEqual([]);
        expect(scope.tournamentAssumed()).toBe(true);
        expect(reload).not.toHaveBeenCalled();
        // As an offline pass leaves it: the editor's "not sent yet" banner and
        // the held badge (useMatchHeldWrite, held_writes_panel.jsx).
        expect(API.hasHeldWrite('c1', 'm1')).toBe(true);
        expect(API.unsentWrites().held).toBe(1);
        // Asked once a pass, at the backoff's pace.
        expect(server.asked).toBe(1);
        server.authConfig = CUP;
        await tick(500);
        expect(server.asked).toBe(2);
        expect(server.writes).toEqual(['/api/competitions/c1/matches/m1/score']);
        expect(API.unsentWrites().total).toBe(0);
    });

    it.each([
        ['another tournament', OTHER, OTHER],
        ['no tournament', '', null],
    ])('sends nothing when the server names %s, and the page reloads once', async (_what, named, kept) => {
        server.authConfig = named;
        await finish('m1');
        await tick(120000);
        expect(server.writes).toEqual([]);
        expect(stored()).toEqual(['m1']);
        expect(reload).toHaveBeenCalledTimes(1);
        expect(localStorage.getItem('bc_last_tournament_v1')).toBe(kept);
    });

    // The link drops auth-config's packets, and the stream's hello or a list
    // read names the tournament meanwhile.
    describe('while auth-config hangs', () => {
        beforeEach(async () => {
            server.authConfig = 'hanging';
            await finish('m1');
            await tick(0);
            expect(server.asked).toBe(1);
            expect(server.writes).toEqual([]);
        });

        it('sends as soon as something else names the tournament', async () => {
            scope.learnTournamentId(CUP);
            await tick(0);
            expect(server.writes).toEqual(['/api/competitions/c1/matches/m1/score']);
            expect(API.unsentWrites().total).toBe(0);
        });

        it.each([
            ['a sign-out', () => API.clearQueue(), 0],
            ['a refused password', () => API.parkQueueForReauth(), 1],
        ])('sends nothing after %s', async (_what, end, left) => {
            end();
            scope.learnTournamentId(CUP);
            await tick(120000);
            expect(server.writes).toEqual([]);
            expect(API.unsentWrites().total).toBe(left);
        });
    });

    it('never asks once the server has named the tournament', async () => {
        scope.learnTournamentId(CUP);
        server.authConfig = CUP;
        await finish('m1');
        await tick(0);
        expect(server.asked).toBe(0);
        expect(server.writes).toHaveLength(1);
    });
});
