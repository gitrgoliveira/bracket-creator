// bc-cdrn: a court console's writes that are ALREADY waiting go as one
// POST /api/write-sequence (a chain): a match's start, taps and finish or
// decision, then the next match whose start follows that finish (bc-sord), the
// match still being scored last. Nothing is held back (R0): on a link that
// keeps up every write leaves as it is made, as before. Each entry settles from
// its own part with the code that settles it alone; a resend never grows
// (R13), and after a time-out it carries one match.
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

vi.mock('../api_client_events.jsx', async (orig) => ({ ...(await orig()), _subscribeToEvents: () => () => {} }));

const HOLDS = { court: 'A', holderKey: 'aaaa', device: 'ipad', youHold: true, youWereDisplaced: false, sameDevice: true, since: 1, lastActiveAt: 2 };
const SEQ = '/api/write-sequence';
const strike = { kind: 'ippon.add', pos: 0, side: 'a', letter: 'M' };
const finishPatch = { status: 'completed', ipponsA: ['M'], ipponsB: [], winner: 'a' };
const startPatch = { status: 'running', startOnly: true, changed: ['result'] };
const matchOf = (id, comp = 'c1', court = 'A') => ({ id, compId: comp, status: 'scheduled', court, phase: 'pool', modifiedAt: 10, scoreVersion: 1 });

let mod, API, cc, flush, queue, alerts, sent, mode, held, seqAnswer, offs, _orig, warnsExpected;

async function flushMicrotasks() { for (let i = 0; i < 40; i++) await Promise.resolve(); }
async function tick(ms = 0) { await vi.advanceTimersByTimeAsync(ms); await flushMicrotasks(); }
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body });

// The door's own answer to a part when the test does not name one: what the
// separate door would answer.
function partAnswer(p) {
    if (p.door === 'events') return { status: 200, body: { outcomes: p.body.events.map((e) => ({ id: e.id, outcome: 'applied' })) } };
    return { status: 200, body: { id: p.matchId, status: p.body.status || 'completed' } };
}
function plainAnswer(u, init) {
    if (u.endsWith('/score-events')) {
        const b = JSON.parse(init.body);
        return json(200, { outcomes: b.events.map((e) => ({ id: e.id, outcome: 'applied' })) });
    }
    return json(200, { status: 'completed' });
}

beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    _orig = { fetch: global.fetch, ES: global.EventSource, BC: global.BroadcastChannel };
    global.BroadcastChannel = undefined;
    global.EventSource = class { constructor() { this.close = () => {}; } };
    localStorage.clear();
    sessionStorage.clear();
    sent = [];
    held = [];
    offs = [];
    mode = 'online';
    seqAnswer = null;
    warnsExpected = false;
    global.fetch = vi.fn((url, init = {}) => {
        const u = String(url);
        if (u.includes('/api/courts/')) return Promise.resolve(json(200, HOLDS));
        if (u.includes('/api/time')) return Promise.reject(new TypeError('clock'));
        const call = { url: u, method: init.method, body: init.body ? JSON.parse(init.body) : null };
        sent.push(call);
        if (mode === 'offline') return Promise.reject(new TypeError('offline'));
        if (mode === 'hold') {
            return new Promise((resolve, reject) => {
                held.push({ call, resolve, reject, answer: () => resolve(u === SEQ ? json(200, { answers: call.body.parts.map(partAnswer) }) : plainAnswer(u, init)) });
            });
        }
        if (mode === 'hang') return new Promise(() => {});
        if (u === SEQ) {
            if (seqAnswer) return Promise.resolve(seqAnswer(call.body.parts, call));
            return Promise.resolve(json(200, { answers: call.body.parts.map(partAnswer) }));
        }
        return Promise.resolve(plainAnswer(u, init));
    });
    mod = await import('../api_client.jsx');
    API = mod.API;
    alerts = [];
    mod.subscribeQueueAlert((a) => alerts.push(a));
    cc = await import('../court_control.jsx');
    flush = await import('../api_client_flush.jsx');
    queue = await import('../api_client_queue.jsx');
});

afterEach(async () => {
    for (const off of offs) off();
    API.clearQueue();
    await tick(0);
    // A refusal the outbox logs ([sync] ... rejected) is expected where a test says so.
    if (warnsExpected) console.warn.mockClear();
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.resetModules();
    global.fetch = _orig.fetch;
    global.EventSource = _orig.ES;
    global.BroadcastChannel = _orig.BC;
});

async function mountConsole() {
    offs.push(cc.mountCourtControl('A', () => 'pw'));
    await tick(0);
}
const writes = () => sent.filter((c) => c.method && c.method !== 'GET');
const chains = () => writes().filter((c) => c.url === SEQ);
const doorsOf = (c) => c.body.parts.map((p) => p.door);
const partsOf = (c) => c.body.parts.map((p) => `${p.door}:${p.competitionId}/${p.matchId}`);
const queued = () => API.unsentWrites().total;
const start = (m, after, comp = 'c1') => API.recordScore(comp, m, after ? { ...startPatch, after } : startPatch, 'pw', matchOf(m, comp));
const finish = (m, comp = 'c1') => API.recordScore(comp, m, finishPatch, 'pw', { ...matchOf(m, comp), status: 'running' });
const tap = (m, comp = 'c1') => API.recordTap(comp, m, strike, 'pw', { ...matchOf(m, comp), status: 'running' });
const quiet = (w) => { if (w && w.settled) w.settled.catch(() => {}); return w; };

// One match per base, linked as the court console links them (bc-sord).
async function courtMatches(n, { comp = () => 'c1', last = 'finish' } = {}) {
    let prev = null;
    const keys = [];
    for (let i = 1; i <= n; i++) {
        const m = `m${i}`;
        quiet(await start(m, prev && prev.key, comp(i)));
        for (let t = 0; t < 2; t++) tap(m, comp(i));
        if (i < n || last === 'finish') { prev = quiet(await finish(m, comp(i))); keys.push(prev.key); }
    }
    await flushMicrotasks();
    return keys;
}

// The link is down while the writes are made: the first send fails, so every
// entry has waited; then it comes back.
async function offlineThenOnline(make) {
    mode = 'offline';
    const out = await make();
    await tick(0);
    sent.length = 0;
    mode = 'online';
    await tick(1000);
    return out;
}

describe('R0: nothing is held back', () => {
    it('AC0.1 on a fast link a start, taps and a finish each go as they are made, never as a chain', async () => {
        await mountConsole();
        quiet(await start('m1'));
        await tick(0);
        expect(writes().map((c) => c.url)).toEqual(['/api/competitions/c1/matches/m1/score']);
        await tick(2000);
        tap('m1'); tap('m1');
        await tick(0);
        expect(writes().map((c) => c.url).at(-1)).toBe('/api/competitions/c1/matches/m1/score-events');
        await tick(5000);
        quiet(await finish('m1'));
        await tick(0);
        expect(writes()).toHaveLength(3);
        expect(chains()).toEqual([]);
        expect(queued()).toBe(0);
    });

    it('AC0.2 Finish + Start Next on a fast link go as two plain requests, the start after the finish', async () => {
        await mountConsole();
        const f = quiet(await finish('m1'));
        quiet(await start('m2', f.key));
        await tick(100);
        expect(writes().map((c) => c.url)).toEqual(['/api/competitions/c1/matches/m1/score', '/api/competitions/c1/matches/m2/score']);
        expect(chains()).toEqual([]);
    });

    it('AC0.3 taps and a finish made while the start is out go as ONE request once the start is answered', async () => {
        await mountConsole();
        mode = 'hold';
        quiet(await start('m1'));
        await tick(0);
        tap('m1'); tap('m1'); tap('m1');
        quiet(await finish('m1'));
        await tick(0);
        expect(writes(), 'nothing else goes while the start is out').toHaveLength(1);
        mode = 'online';
        held.shift().answer();
        await tick(0);
        expect(chains()).toHaveLength(1);
        expect(doorsOf(chains()[0])).toEqual(['events', 'score']);
        expect(writes()).toHaveLength(2);
        expect(queued()).toBe(0);
    });
});

describe('R1: a court\'s waiting chain goes in one request', () => {
    it('AC1.1 start, taps and finish of one match: [score, events, score]', async () => {
        await mountConsole();
        await offlineThenOnline(() => courtMatches(1));
        expect(writes()).toHaveLength(1);
        expect(doorsOf(chains()[0])).toEqual(['score', 'events', 'score']);
        expect(queued()).toBe(0);
    });

    it('AC1.2 the start already landed: the waiting taps and finish are [events, score]', async () => {
        await mountConsole();
        quiet(await start('m1'));
        await tick(0);
        await offlineThenOnline(async () => { tap('m1'); tap('m1'); tap('m1'); quiet(await finish('m1')); });
        expect(writes().map((c) => c.url)).toEqual([SEQ]);
        expect(doorsOf(chains()[0])).toEqual(['events', 'score']);
    });

    it('AC1.3 three matches of court A over two competitions: one request in court order, each part naming its own match', async () => {
        await mountConsole();
        await offlineThenOnline(() => courtMatches(3, { comp: (i) => (i === 3 ? 'c2' : 'c1') }));
        expect(writes()).toHaveLength(1);
        expect(partsOf(chains()[0])).toEqual([
            'score:c1/m1', 'events:c1/m1', 'score:c1/m1',
            'score:c1/m2', 'events:c1/m2', 'score:c1/m2',
            'score:c2/m3', 'events:c2/m3', 'score:c2/m3',
        ]);
        expect(queued()).toBe(0);
    });

    it('AC1.5 a kiken ends its match and the start after it follows: [score, events, decision, score]', async () => {
        await mountConsole();
        await offlineThenOnline(async () => {
            quiet(await start('m1'));
            tap('m1');
            const d = quiet(await API.recordDecision('c1', 'm1', { decision: 'kiken-injury', decisionBy: 'aka' }, 'pw', { court: 'A' }));
            quiet(await start('m2', d.key));
        });
        expect(writes()).toHaveLength(1);
        expect(partsOf(chains()[0])).toEqual(['score:c1/m1', 'events:c1/m1', 'decision:c1/m1', 'score:c1/m2']);
    });

    it('AC1.6 the match still being scored rides last; its finish goes in the next request', async () => {
        await mountConsole();
        await offlineThenOnline(() => courtMatches(2, { last: 'running' }));
        expect(partsOf(chains()[0])).toEqual(['score:c1/m1', 'events:c1/m1', 'score:c1/m1', 'score:c1/m2', 'events:c1/m2']);
        quiet(await finish('m2'));
        await tick(0);
        expect(writes().map((c) => c.url)).toEqual([SEQ, '/api/competitions/c1/matches/m2/score']);
    });

    it('AC1a.1 the same writes from an admin view (no court console) go as separate requests', async () => {
        await offlineThenOnline(() => courtMatches(1));
        expect(chains()).toEqual([]);
        expect(writes().map((c) => c.url)).toEqual([
            '/api/competitions/c1/matches/m1/score', '/api/competitions/c1/matches/m1/score-events', '/api/competitions/c1/matches/m1/score',
        ]);
    });
});

describe('R1 unchanged around it', () => {
    it('AC1.4 a start and finish with nothing between are one entry, sent as one plain request', async () => {
        await mountConsole();
        mode = 'hold';
        const f1 = quiet(await finish('m1'));
        await tick(0);
        quiet(await start('m2', f1.key));
        quiet(await finish('m2'));
        await tick(0);
        expect(queue._entriesFor('c1:m2'), 'coalesced into one entry').toHaveLength(1);
        mode = 'online';
        held.shift().answer();
        await tick(0);
        expect(chains()).toEqual([]);
        const m2 = writes().filter((c) => c.url === '/api/competitions/c1/matches/m2/score');
        expect(m2).toHaveLength(1);
        expect(m2[0].body.status).toBe('completed');
        expect(queued()).toBe(0);
    });
});

describe('R2: kachinuki encounters stay out', () => {
    const kachinuki = (id, status) => ({ ...matchOf(id), status, teamMatchType: 'kachinuki' });
    it('a kachinuki encounter\'s startOnly start, its taps and its finish are never chained, even when the later writes name no format', async () => {
        await mountConsole();
        await offlineThenOnline(async () => {
            quiet(await API.recordScore('c1', 'm1', startPatch, 'pw', kachinuki('m1', 'scheduled')));
            tap('m1'); tap('m1'); // a match that says nothing of its format: the competition was seen as kachinuki
            API.recordTap('c1', 'm1', strike, 'pw', kachinuki('m1', 'running'));
            quiet(await finish('m1'));
        });
        expect(chains()).toEqual([]);
        expect(writes().map((c) => c.url)).toEqual([
            '/api/competitions/c1/matches/m1/score', '/api/competitions/c1/matches/m1/score-events', '/api/competitions/c1/matches/m1/score',
        ]);
        expect(queued()).toBe(0);
    });

    it('the mark is stored with the entry, so a reloaded page never chains it either', async () => {
        await mountConsole();
        mode = 'offline';
        quiet(await API.recordScore('c1', 'm1', startPatch, 'pw', kachinuki('m1', 'scheduled')));
        API.recordTap('c1', 'm1', strike, 'pw', kachinuki('m1', 'running'));
        await tick(0);
        const stored = JSON.parse(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`));
        expect(stored.map(([, d]) => d.kachinuki)).toEqual([true, true]);
        expect(JSON.stringify(stored), 'never in a payload sent to the server').not.toMatch(/"payload":\{[^}]*kachinuki/);
        // A reload: the entries come back from storage (held), the link is up.
        for (const off of offs.splice(0)) off();
        vi.clearAllTimers(); // the old page's retries end with it
        vi.resetModules();
        sent.length = 0;
        mode = 'online';
        mod = await import('../api_client.jsx');
        API = mod.API;
        cc = await import('../court_control.jsx');
        await mountConsole();
        await tick(1000);
        expect(chains()).toEqual([]);
        expect(writes().map((c) => c.url)).toEqual([
            '/api/competitions/c1/matches/m1/score', '/api/competitions/c1/matches/m1/score-events',
        ]);
    });
});

describe('R2: a reloaded page still knows its kachinuki competitions', () => {
    it('a write that names no format, made after a reload, is marked kachinuki from the entry stored before it', async () => {
        await mountConsole();
        mode = 'offline';
        quiet(await API.recordScore('c1', 'm1', startPatch, 'pw', { ...matchOf('m1'), teamMatchType: 'kachinuki' }));
        await tick(0);
        for (const off of offs.splice(0)) off();
        vi.clearAllTimers();
        vi.resetModules();
        mod = await import('../api_client.jsx');
        API = mod.API;
        cc = await import('../court_control.jsx');
        await mountConsole();
        // The page knows of the competition only through the entry it loaded.
        tap('m1');
        await tick(0);
        const stored = JSON.parse(localStorage.getItem(`bc_write_queue_v2:${TOURNAMENT_ID}`));
        expect(stored.map(([, d]) => d.kachinuki)).toEqual([true, true]);
    });
});

describe('R2: what ends the chain', () => {
    it('a start that follows a queued court move goes after the move, out of the chain', async () => {
        await mountConsole();
        await offlineThenOnline(async () => {
            quiet(await start('m1'));
            tap('m1');
            quiet(await finish('m1'));
            const move = quiet(await API.moveMatchCourt('c1', 'm2', 'A', 'pw'));
            quiet(await start('m2', move.key));
        });
        expect(partsOf(chains()[0])).toEqual(['score:c1/m1', 'events:c1/m1', 'score:c1/m1']);
        expect(writes().some((c) => c.url === '/api/competitions/c1/matches/m2/score' && c.method === 'PUT')).toBe(true);
        expect(queued()).toBe(0);
    });

    it('an editor\'s own Start (no startOnly) is not chained', async () => {
        await mountConsole();
        await offlineThenOnline(async () => {
            quiet(await API.recordScore('c1', 'm1', { status: 'running', ipponsA: [], ipponsB: [] }, 'pw', matchOf('m1')));
            tap('m1');
            quiet(await finish('m1'));
        });
        // The chain ends before its first entry: nothing chains, all goes as before.
        expect(chains()).toEqual([]);
        expect(writes().map((c) => c.url)).toEqual([
            '/api/competitions/c1/matches/m1/score', '/api/competitions/c1/matches/m1/score-events', '/api/competitions/c1/matches/m1/score',
        ]);
    });

    it('a write with another password ends the chain', async () => {
        await mountConsole();
        await offlineThenOnline(async () => {
            quiet(await start('m1'));
            tap('m1');
            quiet(await API.recordScore('c1', 'm1', finishPatch, 'other', { ...matchOf('m1'), status: 'running' }));
        });
        expect(doorsOf(chains()[0])).toEqual(['score', 'events']);
        expect(writes().at(-1).url).toBe('/api/competitions/c1/matches/m1/score');
    });

    it('caps a backlog at 4 matches a request, in order', async () => {
        await mountConsole();
        await offlineThenOnline(() => courtMatches(6));
        expect(chains().map((c) => c.body.parts.filter((p) => p.door === 'score' && p.body.status === 'running').map((p) => p.matchId)))
            .toEqual([['m1', 'm2', 'm3', 'm4'], ['m5', 'm6']]);
        expect(queued()).toBe(0);
    });
});

describe('R2a: the door itself refused', () => {
    it.each([400, 404, 405, 413])('an outer %i settles nothing and the entries go the old way in the same turn', async (status) => {
        await mountConsole();
        seqAnswer = () => json(status, { error: 'nope' });
        await offlineThenOnline(() => courtMatches(1));
        expect(writes().map((c) => c.url)).toEqual([
            SEQ, '/api/competitions/c1/matches/m1/score', '/api/competitions/c1/matches/m1/score-events', '/api/competitions/c1/matches/m1/score',
        ]);
        expect(queued()).toBe(0);
        expect(alerts.filter((a) => a.kind === 'rejected')).toEqual([]);
    });

    it('AC4.3 an outer 401 parks the first entry and leaves the rest queued, untouched', async () => {
        warnsExpected = true;
        await mountConsole();
        seqAnswer = () => json(401, { error: 'invalid password' });
        await offlineThenOnline(() => courtMatches(1));
        const entries = [...queue._writeQueue.values()].sort((a, b) => a.enqueuedAt - b.enqueuedAt);
        expect(entries.map((d) => !!d.authBlocked)).toEqual([true, false, false, false]);
        expect(chains()).toHaveLength(1);
    });

    it.each([403, 429, 500])('an outer %i counts against the first entry alone', async (status) => {
        await mountConsole();
        seqAnswer = () => json(status, { error: 'busy' });
        await offlineThenOnline(() => courtMatches(1));
        const entries = [...queue._writeQueue.values()].sort((a, b) => a.enqueuedAt - b.enqueuedAt);
        expect(entries.map((d) => Number(d.attempts) || 0)).toEqual([1, 0, 0, 0]);
    });
});

describe('each entry settles from its own part', () => {
    it('AC5.2, AC7.1, AC1b.2 a refused decision rejects its settled, runs its onRefusal, stops the chain; the start after it stays queued and goes next', async () => {
        warnsExpected = true;
        await mountConsole();
        seqAnswer = (parts) => json(200, { answers: [partAnswer(parts[0]), { status: 409, body: { error: 'already_ineligible', reasonHuman: 'Already withdrawn.' } }] });
        let refused = null;
        let next = null;
        await offlineThenOnline(async () => {
            quiet(await start('m1'));
            const d = await API.recordDecision('c1', 'm1', { decision: 'kiken-injury', decisionBy: 'aka' }, 'pw', { court: 'A', onRefusal: () => true });
            d.settled.catch((e) => { refused = e; });
            next = quiet(await start('m2', d.key));
        });
        expect(doorsOf(chains()[0])).toEqual(['score', 'decision', 'score']);
        expect(refused).toBeInstanceOf(Error);
        expect(alerts.filter((a) => a.kind === 'rejected'), 'claimed by its onRefusal, told once').toHaveLength(0);
        // The unrun start was not held for that and goes on the next turn, alone.
        expect(writes().at(-1).url).toBe('/api/competitions/c1/matches/m2/score');
        expect(queued()).toBe(0);
        expect(next.key).toBeTruthy();
    });

    it('a refused start rejects its settled and its onRefusal runs', async () => {
        warnsExpected = true;
        await mountConsole();
        seqAnswer = () => json(200, { answers: [{ status: 409, body: { error: 'court_busy', court: 'A' } }] });
        let claimed = 0;
        let rejected = null;
        await offlineThenOnline(async () => {
            const s = await API.recordScore('c1', 'm1', startPatch, 'pw', matchOf('m1'), { onRefusal: () => { claimed++; return true; } });
            s.settled.catch((e) => { rejected = e; });
            tap('m1');
        });
        expect(rejected).toBeInstanceOf(Error);
        expect(claimed).toBe(1);
    });

    it('AC5a.1 a clock-skewed start ends what the answer settles and is resent', async () => {
        await mountConsole();
        seqAnswer = () => {
            mode = 'hold'; // what comes next waits, so this answer is seen alone
            return json(200, { answers: [{ status: 200, body: { applied: false, reason: 'clock_skew' } }] });
        };
        await offlineThenOnline(() => courtMatches(1));
        expect(queued(), 'nothing settled from that answer').toBe(4);
        expect(held, 'the re-stamped start goes again at once').toHaveLength(1);
        expect(held[0].call.body.status).toBe('running');
        mode = 'online';
        held.shift().answer();
        await tick(1000);
        expect(queued()).toBe(0);
    });

    it('AC5a.1 a clock-skewed tap ends what the answer settles; the finish after it is not settled from that answer', async () => {
        await mountConsole();
        seqAnswer = (parts) => {
            mode = 'hold';
            return json(200, { answers: [partAnswer(parts[0]), { status: 200, body: { outcomes: parts[1].body.events.map((e) => ({ id: e.id, outcome: 'clock_skew' })) } }] });
        };
        let done = false;
        await offlineThenOnline(async () => {
            quiet(await start('m1'));
            tap('m1');
            const f = await finish('m1');
            f.settled.then(() => { done = true; }, () => {});
        });
        expect(done, 'not settled from the first answer').toBe(false);
        mode = 'online';
        while (held.length) { held.shift().answer(); await tick(0); }
        await tick(1000);
        expect(done).toBe(true);
        expect(queued()).toBe(0);
    });

    it.each([['finish'], ['decision']])('AC5b.1 the second match\'s %s discarded while the chain is out leaves at once, and its answer settles nothing', async (row) => {
        const overlays = await import('../api_client_overlays.jsx');
        await mountConsole();
        // The first start is out and unanswered while the court goes on.
        mode = 'hold';
        const [f1] = await courtMatches(1);
        quiet(await start('m2', f1));
        tap('m2');
        const last = row === 'finish'
            ? await finish('m2')
            : await API.recordDecision('c1', 'm2', { decision: 'kiken-injury', decisionBy: 'aka' }, 'pw', { court: 'A' });
        let settledWith;
        last.settled.then((v) => { settledWith = { value: v }; }, (e) => { settledWith = { error: e }; });
        await tick(0);
        sent.length = 0;
        held.shift().answer(); // the start: the waiting chain goes, and is held open
        await tick(0);
        expect(chains()).toHaveLength(1);
        expect(chains()[0].body.parts.at(-1)).toMatchObject({ door: row === 'finish' ? 'score' : 'decision', matchId: 'm2' });
        const d = queue._writeQueue.get(last.key);
        expect(queue._dequeue(last.key, d, { value: { discarded: true }, byOperator: true })).toBe(true);
        expect(queue._writeQueue.has(last.key), 'left the queue at once').toBe(false);
        await tick(0);
        expect(settledWith, 'its door hears the discard').toEqual({ value: { discarded: true } });
        mode = 'online';
        held.shift().answer(); // the server answers every part, the discarded one too
        await tick(0);
        expect(queued()).toBe(0);
        expect(settledWith, 'the answer settles nothing more').toEqual({ value: { discarded: true } });
        expect(localStorage.getItem(queue.ANSWER_STORAGE_PREFIX + last.key), 'no outcome shared').toBe(null);
        const move = overlays._ownStatusMove('c1', 'm2');
        expect(move && move.status, 'no finished status move recorded').not.toBe('completed');
        expect(writes().filter((c) => c.url !== SEQ), 'nothing sent again').toEqual([]);
    });

    it('AC6.1 one tap matchClosed, two applied: the same not-applied alert as the unfolded batch', async () => {
        await mountConsole();
        seqAnswer = (parts) => json(200, {
            answers: parts.map((p, i) => (i === 1
                ? { status: 200, body: { outcomes: p.body.events.map((e, j) => ({ id: e.id, outcome: j === 0 ? 'matchClosed' : 'applied', reason: 'match_closed' })) } }
                : partAnswer(p))),
        });
        await offlineThenOnline(async () => {
            quiet(await start('m1'));
            tap('m1'); tap('m1'); tap('m1');
        });
        expect(doorsOf(chains()[0])).toEqual(['score', 'events']);
        expect(alerts.filter((a) => a.kind === 'not_applied')).toHaveLength(1);
        expect(queued()).toBe(0);
    });

    it('AC5.2 parts the rate limiter did not run stay queued, not held for it, and go in order later', async () => {
        await mountConsole();
        let first = true;
        seqAnswer = (parts) => {
            if (first) { first = false; return json(200, { answers: [partAnswer(parts[0])], rateLimited: true }); }
            return json(200, { answers: parts.map(partAnswer) });
        };
        await offlineThenOnline(() => courtMatches(1));
        const left = [...queue._writeQueue.values()];
        expect(left.map((d) => Number(d.attempts) || 0)).toEqual(left.map(() => 0));
        await tick(2000);
        expect(queued()).toBe(0);
        expect(doorsOf(chains()[1])).toEqual(['events', 'score']);
    });

    it('fewer answers than parts without rateLimited is no limiter stop: the parts after it go again at once, not on the backoff', async () => {
        await mountConsole();
        let first = true;
        seqAnswer = (parts) => {
            // What a stop on a clock refusal ends on: a 200 that is not the last part's.
            if (first) { first = false; return json(200, { answers: [partAnswer(parts[0])] }); }
            return json(200, { answers: parts.map(partAnswer) });
        };
        await offlineThenOnline(() => courtMatches(1));
        expect(chains().length, 'the rest went again within the same pass').toBeGreaterThanOrEqual(2);
        expect(queued()).toBe(0);
    });

    it('a 200 with a non-JSON body keeps the parts queued and waits for the backoff instead of resending at once', async () => {
        await mountConsole();
        let first = true;
        seqAnswer = (parts) => {
            if (first) {
                first = false;
                return { ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new SyntaxError('Unexpected token <'); } };
            }
            return json(200, { answers: parts.map(partAnswer) });
        };
        mode = 'offline';
        await courtMatches(1);
        await tick(0);
        sent.length = 0;
        mode = 'online';
        // Fires the 500ms offline backoff: sends the chain once and hits the non-JSON 200.
        await tick(500);
        expect(chains(), 'no immediate resend on an unreadable 200 body').toHaveLength(1);
        expect(queued(), 'parts stay queued').toBe(4);
        // Backoff is now 1000ms; 900ms later it has still not resent.
        await tick(900);
        expect(chains(), 'waiting for the backoff timer').toHaveLength(1);
        expect(queued()).toBe(4);
        // Completing the 1000ms backoff sends the chain again and drains it.
        await tick(100);
        expect(chains()).toHaveLength(2);
        expect(queued()).toBe(0);
    });
});

describe('R13: a resend never grows', () => {
    it('AC13.1 writes made while a chain is out wait and go in the next request', async () => {
        await mountConsole();
        mode = 'offline';
        await courtMatches(1, { last: 'running' });
        await tick(0);
        sent.length = 0;
        mode = 'hold';
        await tick(1000);
        expect(partsOf(chains()[0])).toEqual(['score:c1/m1', 'events:c1/m1']);
        tap('m1'); tap('m1'); tap('m1');
        quiet(await finish('m1'));
        await tick(0);
        expect(writes(), 'nothing sent while the chain is out').toHaveLength(1);
        mode = 'online';
        held.shift().answer();
        await tick(0);
        expect(writes()).toHaveLength(2);
        expect(doorsOf(chains()[1])).toEqual(['events', 'score']);
        expect(chains()[1].body.parts[0].body.events).toHaveLength(3);
    });

    it('AC13.3 a lost answer is resent with exactly the same parts, though more was queued meanwhile', async () => {
        await mountConsole();
        mode = 'offline';
        const keys = await courtMatches(1);
        await tick(0);
        sent.length = 0;
        mode = 'hold';
        await tick(1000);
        tap('m2');
        quiet(await start('m2', keys[0]));
        mode = 'online';
        held.shift().reject(new TypeError('lost'));
        await tick(1000);
        expect(chains()[1].body.parts).toEqual(chains()[0].body.parts);
        await tick(1000);
        expect(queued()).toBe(0);
        // AC8.2: the resend answered as recorded raises no alert of its own.
        expect(alerts.filter((a) => /supersed|not_applied|rejected/.test(a.kind))).toEqual([]);
    });

    it('AC13.2, AC13.6, AC10.1 a timed-out chain is resent as its first match, then unfolded; the cap returns once answered', async () => {
        await mountConsole();
        mode = 'offline';
        await courtMatches(3);
        await tick(0);
        sent.length = 0;
        mode = 'hang';
        await tick(1000);
        const matchesOf = (c) => [...new Set(c.body.parts.map((p) => p.matchId))];
        expect(matchesOf(chains()[0])).toEqual(['m1', 'm2', 'm3']);
        await tick(13_000); // the request deadline, then the backoff
        expect(chains()).toHaveLength(2);
        expect(matchesOf(chains()[1]), 'the resend carries the first match only').toEqual(['m1']);
        expect(flush._rememberedChainKeys('A')).toHaveLength(4);
        const before = writes().length;
        await tick(60_000); // the one-match resend times out too (the deadline doubled)
        const after = writes().slice(before);
        expect(after[0].url, 'that match now goes unfolded').toBe('/api/competitions/c1/matches/m1/score');
        sent.length = 0;
        mode = 'online';
        await tick(60_000);
        expect(queued()).toBe(0);
        // Once m1 is answered, the cap is back: m2 and m3 go in one request.
        expect(chains().map(matchesOf)).toEqual([['m2', 'm3']]);
    });

    it('AC13.5 the memory is cleared by an outer 5xx answer, and when its keys leave the queue', async () => {
        warnsExpected = true;
        await mountConsole();
        mode = 'offline';
        await courtMatches(1, { last: 'running' });
        await tick(0);
        mode = 'hold';
        await tick(1000);
        held.shift().reject(new TypeError('lost'));
        await tick(0);
        expect(flush._rememberedChainKeys('A')).toHaveLength(3);
        seqAnswer = () => json(503, { error: 'restarting' });
        mode = 'online';
        await tick(1000);
        expect(flush._rememberedChainKeys('A'), 'cleared by the 5xx').toBe(null);
        // Lost again, then every remembered key discarded: cleared, and a new
        // chain of the court takes new entries.
        seqAnswer = null;
        API.clearQueue();
        await tick(0);
        mode = 'offline';
        await courtMatches(1, { last: 'running' });
        await tick(0);
        mode = 'hold';
        await tick(1000);
        held.shift().reject(new TypeError('lost'));
        await tick(0);
        const keys = flush._rememberedChainKeys('A');
        expect(keys).toHaveLength(3);
        mode = 'offline';
        for (const k of keys) queue._dequeue(k, queue._writeQueue.get(k), { value: { discarded: true } });
        tap('m1');
        quiet(await finish('m1'));
        await tick(0);
        sent.length = 0;
        mode = 'online';
        await tick(2000);
        expect(flush._rememberedChainKeys('A')).toBe(null);
        expect(doorsOf(chains()[0])).toEqual(['events', 'score']);
    });

    it('AC13.4 a 12-match outage drains with at most 4 matches and 64 parts a request', async () => {
        await mountConsole();
        await offlineThenOnline(() => courtMatches(12));
        await tick(5000);
        expect(queued()).toBe(0);
        for (const c of chains()) {
            expect(new Set(c.body.parts.map((p) => p.matchId)).size).toBeLessThanOrEqual(4);
            expect(c.body.parts.length).toBeLessThanOrEqual(64);
        }
        expect(chains()).toHaveLength(3);
    });
});

describe('R5c: one sender per base', () => {
    it('AC5c.2 a chained base another tab holds is not sent by the chain, and is sent at the holder\'s wake', async () => {
        await mountConsole();
        const { createBaseLease } = await import('../base_sender_lease.jsx');
        const other = createBaseLease({ storage: localStorage, tab: 'z' });
        mode = 'offline';
        await courtMatches(2);
        await tick(0);
        expect(await other.claim('c1:m2')).toBe(true);
        sent.length = 0;
        mode = 'online';
        await tick(1000);
        expect(writes().every((c) => !JSON.stringify(c.body || {}).includes('"m2"') && !c.url.includes('/m2/'))).toBe(true);
        expect(flush._baseIsOut('c1:m2')).toBe(false);
        other.release('c1:m2', true);
        await tick(1000);
        expect(writes().some((c) => c.url === SEQ ? c.body.parts.some((p) => p.matchId === 'm2') : c.url.includes('/m2/'))).toBe(true);
    });
});
