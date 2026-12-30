// bc-late (FR11): the operator's answer to the question asked before a start
// ends a pause (pause_end_confirm.jsx) travels with the start, offline too, and
// API.recordScore is the last door that asks it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { attemptScoreWrite } from '../write_result.jsx';
import { startPatch, START_KEPT_FOR_PAUSE } from '../start_match.jsx';

// bc-dclk FR15: the outbox is kept per tournament, and every fresh copy of
// tournament_scope.jsx knows this test tournament at once.
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../tournament_scope.jsx', async (importOriginal) => {
    const scope = await importOriginal();
    scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
    return scope;
});

const QUEUE_STORAGE_KEY = `bc_write_queue_v2:${TOURNAMENT_ID}`;
const TODAY = '29-10-2026';
const at = (hhmm) => new Date(2026, 9, 29, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3))).getTime();

let API;
let owner;
let status;
let _lsStore;
let _orig;

async function load() {
    vi.resetModules();
    API = (await import('../api_client.jsx')).API;
    owner = await import('../pause_end_confirm.jsx');
    status = await import('../api_client_status.jsx');
}

// Lunch is planned 12:00 to 13:00, and it is 12:40.
function note(matches, comp = {}) {
    owner.notePauseEndTournament(
        { date: TODAY, durationDays: 1, courts: ['A', 'B'], pauses: [{ name: 'Lunch', start: '12:00', length: '1h', day: 0 }] },
        [{ id: 'c1', status: 'pools', date: TODAY, startTime: '09:00', slotMinutes: 10, poolMatches: matches, ...comp }],
    );
}
const done = (id, scheduledAt, started, finished) => ({
    id, court: 'A', status: 'completed', scheduledAt, startedAt: at(started), modifiedAt: at(finished),
});
const waits = (id, scheduledAt) => ({
    id, court: 'A', status: 'scheduled', scheduledAt, phase: 'pool', modifiedAt: 0,
    sideA: { id: 'p1', name: 'Sato' }, sideB: { id: 'p2', name: 'Kato' },
});
// A morning match left over, with the shiaijo empty since 12:00: only the
// operator knows whether Lunch is over.
const LEFT = waits('Pool A-2', '11:50');
const noteLeftover = () => note([done('Pool A-1', '11:40', '11:50', '12:00'), LEFT, waits('Pool A-3', '13:00')]);
// The first match after Lunch, while Lunch is expected until about 13:20.
const AFTER = waits('Pool A-3', '13:00');
const noteAfternoon = () => note([done('Pool A-1', '11:50', '12:10', '12:20'), AFTER, waits('Pool A-4', '13:10')]);

let confirm;
beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(at('12:40'));
    _orig = { fetch: global.fetch, ES: global.EventSource, ls: global.localStorage, confirm: window.confirmDialog };
    global.EventSource = class FakeES { constructor() { this.close = () => {}; } };
    global.EventSource.OPEN = 1;
    _lsStore = {};
    global.localStorage = {
        getItem: (k) => (k in _lsStore ? _lsStore[k] : null),
        setItem: (k, v) => { _lsStore[k] = String(v); },
        removeItem: (k) => { delete _lsStore[k]; },
        clear: () => { _lsStore = {}; },
    };
    confirm = window.confirmDialog = vi.fn().mockResolvedValue(true);
    offline();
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
    window.confirmDialog = _orig.confirm;
});

async function tick(ms = 0) {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 40; i++) await Promise.resolve();
}
const isClock = (url) => String(url).includes('/api/time');
function offline() { global.fetch = vi.fn(() => Promise.reject(new TypeError('offline'))); }
// online answers every write, and lists the bodies it was sent.
function online(answer = (body) => ({ ok: true, status: 200, json: async () => ({ applied: true, status: body.status }) })) {
    const sent = [];
    global.fetch = vi.fn((url, opts) => {
        if (isClock(url)) return Promise.reject(new TypeError('clock'));
        const body = opts && opts.body ? JSON.parse(opts.body) : {};
        sent.push({ url: String(url), ...body });
        return Promise.resolve(answer(body, sent.length));
    });
    return sent;
}
const stored = () => JSON.parse(_lsStore[QUEUE_STORAGE_KEY] || '[]');
const payloads = () => stored().map(([, d]) => d.payload);
const start = (match, patch = startPatch()) => API.recordScore('c1', match.id, patch, 'pw', match);
const finish = { status: 'completed', winner: null, decision: 'hikiwake', ipponsA: [], ipponsB: [], changed: ['result'] };

describe('the answer travels with the start', () => {
    it('is sent only when it is a yes', async () => {
        const sent = online();
        await start(LEFT, startPatch(true));
        await tick();
        await start(waits('Pool B-1', '09:00'), startPatch(false));
        await tick();
        expect(sent).toHaveLength(2);
        expect(sent[0].endsPause).toBe(true);
        expect('endsPause' in sent[1]).toBe(false);
    });

    it('made offline, it is kept over a reload and sent when the network is back', async () => {
        noteLeftover();
        await start(LEFT);
        expect(payloads()).toEqual([expect.objectContaining({ status: 'running', endsPause: true })]);
        const sent = online();
        await load();
        await tick(50);
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({ status: 'running', endsPause: true });
        expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('is sent by another tab that takes the start over', async () => {
        const sent = online();
        const newValue = JSON.stringify([['c1:Pool A-2\u001fother-1', {
            compID: 'c1', matchID: 'Pool A-2', kind: 'score', terminal: false, enqueuedAt: Date.now(), password: 'pw',
            payload: { status: 'running', startOnly: true, endsPause: true },
        }]]);
        _lsStore[QUEUE_STORAGE_KEY] = newValue;
        window.__bcStoredQueueHandler({ key: QUEUE_STORAGE_KEY, oldValue: '[]', newValue });
        await tick(400);
        expect(sent).toHaveLength(1);
        expect(sent[0].endsPause).toBe(true);
    });

    it.each([['the start', true, undefined], ['the score after it', undefined, true]])(
        'is kept when the next score takes the start\'s place and %s carried it', async (_who, first, second) => {
            await start(LEFT, { status: 'running', ipponsA: ['M'], changed: ['points'], endsPause: first });
            await tick();
            await start(LEFT, { status: 'running', ipponsA: ['M', 'K'], changed: ['points'], endsPause: second });
            expect(payloads()).toEqual([expect.objectContaining({ ipponsA: ['M', 'K'], endsPause: true })]);
        });

    it('a finish made offline goes after a start that carries it, never in its place', async () => {
        await start(LEFT, startPatch(true));
        await tick();
        await API.recordScore('c1', LEFT.id, finish, 'pw', LEFT);
        await tick();
        // A corrected finish still takes the queued finish's place.
        await API.recordScore('c1', LEFT.id, { ...finish, encho: { periodCount: 1 } }, 'pw', LEFT);
        const [first, second, ...rest] = payloads();
        expect(rest).toEqual([]);
        expect(first).toMatchObject({ status: 'running', endsPause: true });
        expect(second).toMatchObject({ status: 'completed', encho: { periodCount: 1 } });
        expect('endsPause' in second).toBe(false);
    });

    it('a finish still takes the place of a start that does not carry it', async () => {
        await start(LEFT, startPatch(false));
        await tick();
        await API.recordScore('c1', LEFT.id, finish, 'pw', LEFT);
        expect(payloads().map((p) => p.status)).toEqual(['completed']);
    });

    it('never goes into the copy other tabs show', async () => {
        const { bridge } = await import('../court_bridge.jsx');
        const publish = vi.spyOn(bridge, 'publish');
        await start(LEFT, startPatch(true));
        const patches = publish.mock.calls.filter(([type]) => type === 'patch');
        expect(patches).toHaveLength(1);
        expect(patches[0][3].result.status).toBe('running');
        expect('endsPause' in patches[0][3].result).toBe(false);
    });
});

describe('API.recordScore asks as the last door', () => {
    it('asks before a start with no answer, naming the match, and sends the yes', async () => {
        noteLeftover();
        await start(LEFT);
        expect(confirm).toHaveBeenCalledTimes(1);
        const q = confirm.mock.calls[0][0];
        expect(q.title).toBe('Is Lunch over on Shiaijo A?');
        expect(q.message).toMatch(/Kato vs Sato was planned before Lunch/);
        expect(payloads()[0].endsPause).toBe(true);
    });

    it('"Start, Lunch comes after" starts the match with no yes', async () => {
        noteLeftover();
        confirm.mockResolvedValue('third');
        await start(LEFT);
        expect(payloads()).toHaveLength(1);
        expect('endsPause' in payloads()[0]).toBe(false);
    });

    it('asks before a start planned after the pause, which ends it', async () => {
        noteAfternoon();
        await start(AFTER);
        expect(confirm.mock.calls.map(([q]) => q.title)).toEqual(['End Lunch on Shiaijo A?']);
        expect(payloads()).toEqual([expect.objectContaining({ status: 'running', endsPause: true })]);
    });

    it('Not yet saves and sends nothing, and says so with a marked error', async () => {
        noteLeftover();
        confirm.mockResolvedValue(false);
        const err = await start(LEFT).catch((e) => e);
        expect(err.pauseEndCancelled).toBe(true);
        expect(err.message).toBe(START_KEPT_FOR_PAUSE);
        expect(stored()).toEqual([]);
        // The next tap is asked again.
        confirm.mockResolvedValue(true);
        await start(LEFT);
        expect(confirm).toHaveBeenCalledTimes(2);
        expect(stored()).toHaveLength(1);
    });

    it.each([[true], [false]])('a start that carries an answer (%s) is not asked again', async (answer) => {
        noteLeftover();
        await start(LEFT, startPatch(answer));
        expect(confirm).not.toHaveBeenCalled();
        expect(payloads()[0].endsPause).toBe(answer || undefined);
    });

    it.each([['yes', true, true], ['no', 'third', undefined]])(
        '"Start anyway" keeps the answer (%s) and asks about the pause once', async (_word, answer, wire) => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
            noteLeftover();
            confirm.mockResolvedValueOnce(answer).mockResolvedValue(true);
            const sent = online((_body, n) => (n === 1
                ? { ok: false, status: 409, json: async () => ({ error: 'court_busy', court: 'A', label: 'Pool A · Match 1' }) }
                : { ok: true, status: 200, json: async () => ({ applied: true, status: 'running' }) }));
            attemptScoreWrite({
                recordScore: API.recordScore, confirmDialog: window.confirmDialog, compId: 'c1', matchId: LEFT.id,
                result: startPatch(), password: 'pw', match: LEFT, label: 'Pool A · Match 3', allowCourtForce: true,
            }).catch(() => {});
            await tick(50);
            await tick(50);
            expect(sent).toHaveLength(2);
            expect(sent.map((b) => b.endsPause)).toEqual([wire, wire]);
            expect(sent[1].forceCourt).toBe(true);
            expect(confirm.mock.calls.map(([q]) => q.title)).toEqual([
                'Is Lunch over on Shiaijo A?', 'Shiaijo A is already running a bout',
            ]);
            warn.mockRestore();
        });

    it('is asked last, after "Start the competition"', async () => {
        note([done('Pool A-1', '11:40', '11:50', '12:00'), LEFT]);
        const { noteFirstResultCompetitions } = await import('../first_result_confirm.jsx');
        noteFirstResultCompetitions([{ id: 'c1', name: 'Kyu', status: 'draw-ready', poolMatches: [LEFT] }]);
        await start(LEFT);
        expect(confirm.mock.calls.map(([q]) => q.confirmLabel)).toEqual(['Start the competition', 'Lunch is over, start']);
    });

    it('a start on a page that noted nothing asks nothing and is queued in the same tick', () => {
        start(LEFT);
        expect(confirm).not.toHaveBeenCalled();
        expect(payloads()).toHaveLength(1);
        expect('endsPause' in payloads()[0]).toBe(false);
    });

    it('a start before the pause asks nothing and is queued in the same tick', () => {
        vi.setSystemTime(at('11:55'));
        noteLeftover();
        start(LEFT);
        expect(confirm).not.toHaveBeenCalled();
        expect(payloads()).toHaveLength(1);
    });

    it('a result for a match never started, and a decision, are not asked about', async () => {
        noteLeftover();
        await API.recordScore('c1', LEFT.id, finish, 'pw', LEFT);
        await API.recordDecision('c1', LEFT.id, { decision: 'kiken', decisionBy: 'aka' }, 'pw', {});
        expect(confirm).not.toHaveBeenCalled();
        expect(stored()).toHaveLength(2);
    });
});

describe('a write of a match this device already started is not a start', () => {
    const row = () => ({ status: 'running', ipponsA: ['M'], ipponsB: [], changed: ['points'] });

    it('while the start is queued, over a reload too', async () => {
        noteLeftover();
        await start(LEFT, startPatch(false));
        await API.recordScore('c1', LEFT.id, row(), 'pw', LEFT);
        await load();
        noteLeftover();
        await API.recordScore('c1', LEFT.id, row(), 'pw', LEFT);
        expect(confirm).not.toHaveBeenCalled();
    });

    it('once it landed and the page still shows the match waiting', async () => {
        noteLeftover();
        online();
        await start(LEFT, startPatch(false));
        await tick();
        expect(stored()).toEqual([]);
        await API.recordScore('c1', LEFT.id, row(), 'pw', LEFT);
        expect(confirm).not.toHaveBeenCalled();
    });

    it('nor one the page shows running', async () => {
        noteLeftover();
        await API.recordScore('c1', LEFT.id, row(), 'pw', { ...LEFT, status: 'running' });
        expect(confirm).not.toHaveBeenCalled();
    });

    it('but a start after a send back is asked about again, queued or landed', async () => {
        noteLeftover();
        await start(LEFT, startPatch(false));
        await API.revertMatchToQueue('c1', LEFT.id, 'pw', {});
        await start(LEFT);
        expect(confirm).toHaveBeenCalledTimes(1);

        online();
        await tick(60_000);
        expect(stored()).toEqual([]);
        await API.revertMatchToQueue('c1', LEFT.id, 'pw', {});
        await tick();
        expect(stored()).toEqual([]);
        await start(LEFT);
        expect(confirm).toHaveBeenCalledTimes(2);
    });

    it('and so is a start after one the server refused', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        noteLeftover();
        online(() => ({ ok: false, status: 409, json: async () => ({ error: 'Sato withdrew' }) }));
        const res = await start(LEFT, startPatch(false));
        res.settled.catch(() => {});
        await tick();
        expect(stored()).toEqual([]);
        await start(LEFT);
        expect(confirm).toHaveBeenCalledTimes(1);
        await tick();
        warn.mockRestore();
    });

    it.each([
        ['forgetting the competition\'s matches', () => status._forgetShownMatches('c1')],
        ['forgetting every competition\'s matches', () => status._forgetAllShownMatches()],
    ])('but a start of the same id is asked about again after %s', async (_label, forget) => {
        noteLeftover();
        online();
        await start(LEFT, startPatch(false));
        await tick();
        expect(stored()).toEqual([]);

        forget();
        await start(LEFT);
        expect(confirm).toHaveBeenCalledTimes(1);
        await tick();
    });
});
