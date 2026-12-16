// The question asked before the first knockout match of a competition whose
// saved knockout leaves pool winners out, and the words every screen shares.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const TOURNAMENT = '11111111-1111-4111-8111-111111111111';
const unseated = { count: 9, winners: true, canRebuild: true };
const side = (id) => ({ id, name: id });
const bracketWith = (status) => ({ rounds: [[{ id: 'm-r1-0', status, sideA: side('p1'), sideB: side('p2') }]] });
const comp = (over = {}) => ({ id: 'c1', name: 'Open', status: 'pools', poolMatches: [], bracket: bracketWith('scheduled'), unseated, ...over });

let first;
let owner;
let API;
let es;
let _orig;
const load = async () => {
    vi.resetModules();
    const scope = await import('../tournament_scope.jsx');
    scope.learnTournamentId(TOURNAMENT);
    API = (await import('../api_client.jsx')).API;
    first = await import('../first_result_confirm.jsx');
    owner = await import('../unseated_confirm.jsx');
};
beforeEach(async () => {
    localStorage.clear();
    _orig = { fetch: global.fetch, ES: global.EventSource, confirm: window.confirmDialog };
    global.EventSource = class FakeES { constructor() { es = this; this.close = () => {}; } };
    global.EventSource.OPEN = 1;
    global.fetch = vi.fn(() => Promise.reject(new TypeError('offline')));
    await load();
});
afterEach(() => {
    vi.resetModules();
    global.fetch = _orig.fetch;
    global.EventSource = _orig.ES;
    window.confirmDialog = _orig.confirm;
    localStorage.clear();
});
const push = (type, data) => {
    es.onopen();
    es.onmessage({ data: JSON.stringify({ type, data }), lastEventId: '' });
};
const asks = (matchId = 'm-r1-0') => first.firstResultAsks('c1', matchId);
const agree = () => first.confirmFirstResult({ confirmDialog: vi.fn().mockResolvedValue(true), compId: 'c1', matchId: 'm-r1-0' });

describe('the words', () => {
    it.each([
        [{ count: 9, winners: true }, false, '9 pool winners have no place'],
        [{ count: 1, winners: true }, true, '1 pool winner has no place'],
        [{ count: 2, winners: false }, false, '2 people who qualified have no place'],
        [{ count: 1, winners: false }, true, '1 team that qualified has no place'],
    ])('%o, team %s', (count, isTeam, words) => {
        expect(owner.unseatedTitle({ ...count, isTeam })).toBe(words);
    });
    it('reads a competition, and says nothing when nobody is missing', () => {
        expect(owner.competitionUnseatedTitle(comp())).toBe('9 pool winners have no place');
        expect(owner.competitionUnseatedTitle(comp({ kind: 'team', unseated: { count: 2, winners: false } }))).toBe('2 teams that qualified have no place');
        expect(owner.competitionUnseatedTitle(comp({ unseated: undefined }))).toBe('');
        expect(owner.competitionUnseatedTitle(null)).toBe('');
    });
});

describe('whether the first knockout match asks', () => {
    it('asks for a knockout match, and never for a pool match', () => {
        first.noteFirstResultCompetitions([comp()]);
        expect(asks()).toBe(true);
        expect(asks('Pool A-0')).toBe(false);
        expect(asks('Pool A-TB-0')).toBe(false);
    });
    it.each([
        ['nobody is missing', comp({ unseated: undefined })],
        ['the server says it can no longer be rebuilt', comp({ unseated: { ...unseated, canRebuild: false } })],
        ['a knockout match is running', comp({ bracket: bracketWith('running') })],
        ['a knockout match is completed', comp({ bracket: bracketWith('completed') })],
    ])('never asks when %s', (_why, c) => {
        first.noteFirstResultCompetitions([c]);
        expect(asks()).toBe(false);
    });
    it('a pool match under way does not stop the question', () => {
        first.noteFirstResultCompetitions([comp({ poolMatches: [{ id: 'Pool A-0', status: 'completed' }] })]);
        expect(asks()).toBe(true);
    });
    it('a knockout match started on another device stops it at once', () => {
        const off = API.subscribeToEvents(() => {});
        first.noteFirstResultCompetitions([comp()]);
        push('match_updated', { competitionId: 'c1', matchId: 'Pool A-0', result: { id: 'Pool A-0', status: 'running' } });
        push('match_updated', { competitionId: 'c1', matchId: 'm-r1-0', result: { id: 'm-r1-0', status: 'scheduled' } });
        expect(asks()).toBe(true);
        push('match_updated', { competitionId: 'c1', matchId: 'm-r1-0', result: { id: 'm-r1-0', status: 'running' } });
        expect(asks()).toBe(false);
        off();
    });
});

describe('the question', () => {
    it('says who, what starting costs and whom to ask, and Don\'t start keeps it', async () => {
        first.noteFirstResultCompetitions([comp()]);
        const confirmDialog = vi.fn().mockResolvedValue(false);
        expect(await first.confirmFirstResult({ confirmDialog, compId: 'c1', matchId: 'm-r1-0' })).toBe(false);
        expect(confirmDialog.mock.calls).toEqual([[{
            title: '9 pool winners have no place',
            message: 'Once this match starts, the knockout can\'t be rebuilt and they stay out. Ask the organiser to rebuild it first.',
            confirmLabel: 'Start anyway',
            cancelLabel: 'Don\'t start',
            cancelIsDefault: true,
        }]]);
        expect(asks(), 'a no is asked again').toBe(true);
        expect(first.firstResultKept('c1')).toBe('Not started: 9 pool winners have no place in the knockout. Ask the organiser to rebuild it first.');
    });
    it('Start anyway is not asked again on this device, after a reload too', async () => {
        first.noteFirstResultCompetitions([comp()]);
        expect(await agree()).toBe(true);
        expect(asks()).toBe(false);
        await load();
        first.noteFirstResultCompetitions([comp(), comp({ id: 'c2' })]);
        expect(asks()).toBe(false);
        expect(first.firstResultAsks('c2', 'm-r1-0'), 'another competition asks for itself').toBe(true);
    });
    it('a knockout rebuilt, or drawn again, forgets the answer', async () => {
        const off = API.subscribeToEvents(() => {});
        first.noteFirstResultCompetitions([comp()]);
        await agree();
        push('draw_generated', { competitionId: 'c1' });
        expect(asks()).toBe(true);
        await agree();
        first.noteFirstResultCompetitions([comp({ unseated: undefined })]);
        first.noteFirstResultCompetitions([comp()]);
        expect(asks()).toBe(true);
        off();
    });
    it('comes after the question that starts a drawn competition, and each is answered on its own', async () => {
        first.noteFirstResultCompetitions([comp({ status: 'draw-ready' })]);
        const confirmDialog = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        expect(await first.confirmFirstResult({ confirmDialog, compId: 'c1', matchId: 'm-r1-0' })).toBe(false);
        expect(confirmDialog.mock.calls.map(([q]) => q.title)).toEqual(['Start Open?', '9 pool winners have no place']);
        expect(first.firstResultAsks('c1', 'Pool A-0')).toBe(false);
        expect(asks()).toBe(true);
    });
});

// The public page of a self-run tournament, whose participants start their own
// matches.
describe('what the public page notes', () => {
    it('asks about the knockout alone, never about starting a drawn competition', async () => {
        first.notePublicCompetitions([comp({ status: 'draw-ready' }), null, {}]);
        expect(first.firstResultAsks('c1', 'Pool A-0')).toBe(false);
        expect(asks()).toBe(true);
        const confirmDialog = vi.fn().mockResolvedValue(true);
        expect(await first.confirmFirstResult({ confirmDialog, compId: 'c1', matchId: 'm-r1-0' })).toBe(true);
        expect(confirmDialog.mock.calls.map(([q]) => q.title)).toEqual(['9 pool winners have no place']);
        expect(asks()).toBe(false);
        first.notePublicCompetitions(undefined);
    });
});

// The doors of the API are the last ones: a screen that forgets to ask still
// cannot start the match without the question.
describe('the API asks, whatever screen calls it', () => {
    const m = { id: 'm-r1-0', status: 'scheduled', sideA: side('p1'), sideB: side('p2') };
    const queued = () => Object.keys(localStorage).some((k) => k.includes('write_queue') && localStorage.getItem(k).includes('m-r1-0'));
    const doors = [
        ['a start', () => API.recordScore('c1', m.id, { status: 'running' }, 'pw', m)],
        ['a result', () => API.recordScore('c1', m.id, { status: 'completed', ipponsA: ['M'] }, 'pw', m)],
        ['a decision', () => API.recordDecision('c1', m.id, { decision: 'fusensho', decisionBy: 'aka' }, 'pw')],
    ];
    it.each(doors)('%s: Don\'t start sends and queues nothing', async (_name, call) => {
        first.noteFirstResultCompetitions([comp()]);
        window.confirmDialog = vi.fn().mockResolvedValue(false);
        const e = await call().then(() => null, (err) => err);
        expect(window.confirmDialog).toHaveBeenCalledTimes(1);
        expect(e.firstResultCancelled).toBe(true);
        expect(e.message).toMatch(/^Not started: 9 pool winners have no place in the knockout\./);
        expect(global.fetch.mock.calls.filter(([url]) => String(url).includes('/matches/'))).toEqual([]);
        expect(queued()).toBe(false);
    });
    it.each(doors)('%s: Start anyway goes into the outbox, offline too, and the next asks nothing', async (_name, call) => {
        first.noteFirstResultCompetitions([comp()]);
        window.confirmDialog = vi.fn().mockResolvedValue(true);
        const answer = await call();
        expect(answer.pending).toBe(true);
        expect(queued(), 'the outbox holds it').toBe(true);
        await call();
        expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    });
    it('asks nothing for a pool match, a match left scheduled, or a competition with everyone in', async () => {
        window.confirmDialog = vi.fn().mockResolvedValue(false);
        first.noteFirstResultCompetitions([comp()]);
        await API.recordScore('c1', 'Pool A-0', { status: 'running' }, 'pw', { ...m, id: 'Pool A-0' });
        await API.recordScore('c1', m.id, { status: 'scheduled' }, 'pw', m);
        first.noteFirstResultCompetitions([comp({ unseated: undefined })]);
        await API.recordScore('c1', m.id, { status: 'running' }, 'pw', m);
        expect(window.confirmDialog).not.toHaveBeenCalled();
    });
    it('asks nothing on a page that noted no competition', async () => {
        window.confirmDialog = undefined;
        const answer = await API.recordScore('c1', m.id, { status: 'running' }, '', m);
        expect(answer.pending).toBe(true);
    });
});
