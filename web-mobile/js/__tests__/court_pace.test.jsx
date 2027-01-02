import { describe, it, expect, vi } from 'vitest';
import {
    formatPaceClock,
    projectCourtPace,
    paceDisplay,
    paceKey,
    paceClockNow,
    courtPaceEntriesOf,
    courtPaceLookup,
    offPlan,
    projectCourtDays,
    stopAfterIsOver,
} from '../court_pace.jsx';
import { courtQueueKey } from '../court_queue.jsx';
import { setServerClockOffsetMs } from '../server_clock.jsx';

function localStamp(h, m, s = 0) {
    return new Date(2026, 9, 29, h, m, s).getTime();
}

function makeEntry({
    competitionId = 'c1',
    competitionStartTime = '09:00',
    date = '29-10-2026',
    court = 'A',
    matchId = 'm1',
    status = 'scheduled',
    scheduledAt = '10:00',
    drawIndex = 0,
    slotMinutes = 10,
    modifiedAt = 0,
    startedAt = 0,
    endedPause = false,
    noBout = false,
    barred = false,
} = {}) {
    return {
        competitionId,
        competitionStartTime,
        date,
        court,
        matchId,
        status,
        scheduledAt,
        drawIndex,
        slotMinutes,
        modifiedAt,
        startedAt,
        endedPause,
        noBout,
        barred,
    };
}

describe('court_pace projection table tests', () => {
    it('late: last completed planned 10:00 (slot 10) finished 10:25, next waiting planned 10:10 -> D = 15, projected 10:25, display ~10:25 (aria about 10:25)', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'completed', scheduledAt: '10:00', slotMinutes: 10, modifiedAt: localStamp(10, 25), drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '10:10', slotMinutes: 10, drawIndex: 1 }),
        ];
        const res = projectCourtPace(entries, { now: 10 * 60 + 25 });
        expect(res.completedDrift).toBe(15);
        expect(res.drift).toBe(15);
        expect(res.projections).toHaveLength(1);
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 25);
        const disp = paceDisplay(entries[1].scheduledAt, res.projections[0].projectedMinutes);
        expect(disp).toEqual({
            text: '~10:25',
            ariaLabel: 'about 10:25',
            projected: true,
        });
    });

    it('early: last completed planned 10:00 finished 10:05 (D = -5), next waiting planned 10:30, now 10:06 -> projected 10:25, display ~10:25', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'completed', scheduledAt: '10:00', slotMinutes: 10, modifiedAt: localStamp(10, 5), drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '10:30', slotMinutes: 10, drawIndex: 1 }),
        ];
        const res = projectCourtPace(entries, { now: 10 * 60 + 6 });
        expect(res.completedDrift).toBe(-5);
        expect(res.drift).toBe(-5);
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 25);
        const disp = paceDisplay(entries[1].scheduledAt, res.projections[0].projectedMinutes);
        expect(disp).toEqual({
            text: '~10:25',
            ariaLabel: 'about 10:25',
            projected: true,
        });
    });

    it('idle: nothing completed, nothing running, first waiting planned 10:00, now 10:20 -> idle drift 20, projected 10:20, display ~10:20; second waiting planned 10:10 -> 10:30', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'scheduled', scheduledAt: '10:00', slotMinutes: 10, drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '10:10', slotMinutes: 10, drawIndex: 1 }),
        ];
        const res = projectCourtPace(entries, { now: 10 * 60 + 20 });
        expect(res.idleDrift).toBe(20);
        expect(res.completedDrift).toBeNull();
        expect(res.drift).toBe(20);
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 20);
        expect(res.projections[1].projectedMinutes).toBe(10 * 60 + 30);
        const disp1 = paceDisplay(entries[0].scheduledAt, res.projections[0].projectedMinutes);
        expect(disp1.text).toBe('~10:20');
        const disp2 = paceDisplay(entries[1].scheduledAt, res.projections[1].projectedMinutes);
        expect(disp2.text).toBe('~10:30');
    });

    it('idle after an on-time finish: last completed planned 10:00 finished 10:10 (completed drift 0), nothing running, next waiting planned 10:10, now 10:30 -> D = 20 (idle wins), projected 10:30', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'completed', scheduledAt: '10:00', slotMinutes: 10, modifiedAt: localStamp(10, 10), drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '10:10', slotMinutes: 10, drawIndex: 1 }),
        ];
        const res = projectCourtPace(entries, { now: 10 * 60 + 30 });
        expect(res.completedDrift).toBe(0);
        expect(res.idleDrift).toBe(20);
        expect(res.drift).toBe(20);
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 30);
        const disp = paceDisplay(entries[1].scheduledAt, res.projections[0].projectedMinutes);
        expect(disp.text).toBe('~10:30');
    });

    it('running bout: a running match planned 10:10 (slot 10), D = 0, next waiting planned 10:20, now 10:12 -> projected 10:20, display the plan 10:20 (projected false)', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'running', scheduledAt: '10:10', slotMinutes: 10, drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '10:20', slotMinutes: 10, drawIndex: 1 }),
        ];
        const res = projectCourtPace(entries, { now: 10 * 60 + 12 });
        expect(res.drift).toBe(0);
        expect(res.idleDrift).toBeNull();
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 20);
        const disp = paceDisplay(entries[1].scheduledAt, res.projections[0].projectedMinutes);
        expect(disp).toEqual({
            text: '10:20',
            ariaLabel: '10:20',
            projected: false,
        });
    });

    it('a bout running long: running planned 10:10, slot 10, D = 0, now 10:40 -> next waiting planned 10:20 projected 10:40 (never before now)', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'running', scheduledAt: '10:10', slotMinutes: 10, drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '10:20', slotMinutes: 10, drawIndex: 1 }),
        ];
        const res = projectCourtPace(entries, { now: 10 * 60 + 40 });
        expect(res.drift).toBe(0);
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 40);
        const disp = paceDisplay(entries[1].scheduledAt, res.projections[0].projectedMinutes);
        expect(disp.text).toBe('~10:40');
    });

    it('two competitions on one court: competition X (slot 10) and Y (slot 6) interleaved on one court; the last completed by queue keys is Y; waiting matches of both are chained in court-queue order with each previous match own slot; assert every projection', () => {
        const entries = [
            makeEntry({ competitionId: 'X', matchId: 'mX_comp', status: 'completed', scheduledAt: '09:00', slotMinutes: 10, drawIndex: 0 }),
            makeEntry({ competitionId: 'Y', matchId: 'mY_comp', status: 'completed', scheduledAt: '09:10', slotMinutes: 6, modifiedAt: localStamp(9, 20), drawIndex: 0 }),
            makeEntry({ competitionId: 'X', matchId: 'mX_wait1', status: 'scheduled', scheduledAt: '09:16', slotMinutes: 10, drawIndex: 1 }),
            makeEntry({ competitionId: 'Y', matchId: 'mY_wait1', status: 'scheduled', scheduledAt: '09:26', slotMinutes: 6, drawIndex: 1 }),
            makeEntry({ competitionId: 'X', matchId: 'mX_wait2', status: 'scheduled', scheduledAt: '09:32', slotMinutes: 10, drawIndex: 2 }),
        ];
        // Given in reverse: the projection orders the court itself, across competitions.
        const res = projectCourtPace(entries.toReversed(), { now: 9 * 60 });
        expect(res.drift).toBe(4);
        expect(res.projections.map(p => p.entry.matchId)).toEqual(['mX_wait1', 'mY_wait1', 'mX_wait2']);
        expect(res.projections).toHaveLength(3);
        // mX_wait1: planned 09:16 (556) + 4 = 560 (09:20). Slot is 10, chaining bound = 570.
        expect(res.projections[0].projectedMinutes).toBe(9 * 60 + 20);
        // mY_wait1: planned 09:26 (566) + 4 = 570 (09:30). Clamped to 570. Slot is 6, chaining bound = 576.
        expect(res.projections[1].projectedMinutes).toBe(9 * 60 + 30);
        // mX_wait2: planned 09:32 (572) + 4 = 576 (09:36). Clamped to 576.
        expect(res.projections[2].projectedMinutes).toBe(9 * 60 + 36);
    });

    it('nothing completed: no completed, a running bout or nothing, now before the first plan -> D = 0, everything shows the plan', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'running', scheduledAt: '10:00', slotMinutes: 10, drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '10:10', slotMinutes: 10, drawIndex: 1 }),
        ];
        const res = projectCourtPace(entries, { now: 9 * 60 + 50 });
        expect(res.drift).toBe(0);
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 10);
        const disp = paceDisplay(entries[1].scheduledAt, res.projections[0].projectedMinutes);
        expect(disp).toEqual({
            text: '10:10',
            ariaLabel: '10:10',
            projected: false,
        });
    });

    it('below the threshold: D = 4 -> projected differs by 4 -> display shows the plan (projected false); D = 5 -> ~HH:MM shown', () => {
        const d4 = paceDisplay('10:00', 10 * 60 + 4);
        expect(d4).toEqual({
            text: '10:00',
            ariaLabel: '10:00',
            projected: false,
        });

        const d5 = paceDisplay('10:00', 10 * 60 + 5);
        expect(d5).toEqual({
            text: '~10:05',
            ariaLabel: 'about 10:05',
            projected: true,
        });
    });

    it('a correction of an early match: the court early completed match (planned 09:00) was corrected later so its modifiedAt is the newest stamp (e.g. 10:50); the last completed by queue keys (planned 10:00, finished 10:15) still decides D = 5, not the corrected one', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'completed', scheduledAt: '09:00', slotMinutes: 10, modifiedAt: localStamp(10, 50), drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'completed', scheduledAt: '10:00', slotMinutes: 10, modifiedAt: localStamp(10, 15), drawIndex: 1 }),
            makeEntry({ matchId: 'm3', status: 'scheduled', scheduledAt: '10:10', slotMinutes: 10, drawIndex: 2 }),
        ];
        const res = projectCourtPace(entries, { now: 10 * 60 + 15 });
        expect(res.completedDrift).toBe(5);
        expect(res.drift).toBe(5);
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 15);
    });

    it('a correction of the last one: the last completed (planned 10:00) re-stamped at 10:40 by a correction -> D moves to 30 (this is a known limit, pin it)', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'completed', scheduledAt: '10:00', slotMinutes: 10, modifiedAt: localStamp(10, 40), drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '10:10', slotMinutes: 10, drawIndex: 1 }),
        ];
        const res = projectCourtPace(entries, { now: 10 * 60 + 40 });
        expect(res.completedDrift).toBe(30);
        expect(res.drift).toBe(30);
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 40);
    });
});

describe('court_pace early decisions', () => {
    it('a later bout closed by a decision long before its slot does not drag drift negative', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'running', scheduledAt: '09:00', slotMinutes: 5, drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '10:35', slotMinutes: 5, drawIndex: 1 }),
            makeEntry({ matchId: 'm3', status: 'completed', scheduledAt: '10:30', slotMinutes: 5, modifiedAt: localStamp(9, 1), drawIndex: 2 }),
        ];
        const res = projectCourtPace(entries, { now: 9 * 60 + 2 });
        expect(res.completedDrift).toBeNull();
        expect(res.drift).toBe(0);
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 35);
    });
});

describe('court_pace helper small cases', () => {
    it('paceDisplay with null projection and empty scheduledAt', () => {
        expect(paceDisplay('', null)).toEqual({ text: '', ariaLabel: '', projected: false });
        expect(paceDisplay('10:00', null)).toEqual({ text: '10:00', ariaLabel: '10:00', projected: false });
    });

    it('formatPaceClock zero padding', () => {
        expect(formatPaceClock(5)).toBe('00:05');
        expect(formatPaceClock(605)).toBe('10:05');
        expect(formatPaceClock(1445)).toBe('00:05');
    });

    it('courtPaceLookup skips a court-day whose date is not today and projects one whose date is today', () => {
        const compToday = {
            id: 'comp1',
            date: '29-10-2026',
            slotMinutes: 10,
            poolMatches: [
                { id: 'p1', court: 'A', status: 'scheduled', scheduledAt: '10:00' }
            ],
        };
        const compTomorrow = {
            id: 'comp2',
            date: '30-10-2026',
            slotMinutes: 10,
            poolMatches: [
                { id: 'p2', court: 'A', status: 'scheduled', scheduledAt: '10:00' }
            ],
        };
        const lookup = courtPaceLookup([compToday, compTomorrow], { now: 10 * 60, today: '29-10-2026' });
        expect(lookup.byMatch.has(paceKey('comp1', 'p1'))).toBe(true);
        expect(lookup.byMatch.has(paceKey('comp2', 'p2'))).toBe(false);
        expect(lookup.driftByCourtDay.size).toBe(1);
    });

    it('a barred waiting match takes no place: the idle drift anchors on the first playable match and the barred one is not projected', () => {
        const entries = [
            { ...makeEntry({ matchId: 'm1', status: 'scheduled', scheduledAt: '10:00', drawIndex: 0 }), barred: true },
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '10:10', drawIndex: 1 }),
            makeEntry({ matchId: 'm3', status: 'scheduled', scheduledAt: '10:20', drawIndex: 2 }),
        ];
        const res = projectCourtPace(entries, { now: 10 * 60 + 30 });
        expect(res.idleDrift).toBe(20);
        expect(res.projections.map(p => p.entry.matchId)).toEqual(['m2', 'm3']);
        expect(res.projections[0].projectedMinutes).toBe(10 * 60 + 30);
        expect(res.projections[1].projectedMinutes).toBe(10 * 60 + 40);
    });

    it('courtPaceLookup leaves a barred match (ineligibleSides) out, so it shows its plan', () => {
        const comp = {
            id: 'comp1',
            date: '29-10-2026',
            slotMinutes: 10,
            poolMatches: [
                { id: 'p1', court: 'A', status: 'scheduled', scheduledAt: '10:00', ineligibleSides: { a: 'fusenpai' } },
                { id: 'p2', court: 'A', status: 'scheduled', scheduledAt: '10:10' },
            ],
        };
        const lookup = courtPaceLookup([comp], { now: 10 * 60 + 30, today: '29-10-2026' });
        expect(lookup.byMatch.has(paceKey('comp1', 'p1'))).toBe(false);
        expect(lookup.byMatch.get(paceKey('comp1', 'p2')).projectedMinutes).toBe(10 * 60 + 30);
    });

    it('courtPaceLookup names each court-day\'s next bout and gives a slotless competition the fallback slot', () => {
        const comp = {
            id: 'comp1',
            date: '29-10-2026',
            poolMatches: [
                { id: 'p1', court: 'A', status: 'scheduled', scheduledAt: '10:00' },
                { id: 'p2', court: 'A', status: 'scheduled', scheduledAt: '10:05' },
            ],
        };
        const key = courtQueueKey('29-10-2026', 'A');
        const noSlot = courtPaceLookup([comp], { now: 10 * 60 + 20, today: '29-10-2026' });
        expect(noSlot.nextByCourtDay.get(key)).toBeNull();
        const withFallback = courtPaceLookup([comp], { now: 10 * 60 + 20, today: '29-10-2026', fallbackSlot: 7 });
        expect(withFallback.nextByCourtDay.get(key)).toEqual({ text: '~10:20', ariaLabel: 'about 10:20', projected: true });
        expect(withFallback.byMatch.get(paceKey('comp1', 'p2')).projectedMinutes).toBe(10 * 60 + 27);
    });

    it('paceClockNow reads the server clock, not the device clock', () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 9, 29, 10, 0, 0));
        try {
            setServerClockOffsetMs(25 * 60 * 1000);
            expect(paceClockNow()).toEqual({ now: 10 * 60 + 25, today: '29-10-2026' });
        } finally {
            setServerClockOffsetMs(0);
            vi.useRealTimers();
        }
    });

    it('a waiting match with no scheduledAt gets null and does not break the chain', () => {
        const entries = [
            makeEntry({ matchId: 'm1', status: 'scheduled', scheduledAt: '10:00', slotMinutes: 10, drawIndex: 0 }),
            makeEntry({ matchId: 'm2', status: 'scheduled', scheduledAt: '', slotMinutes: 10, drawIndex: 1 }),
            makeEntry({ matchId: 'm3', status: 'scheduled', scheduledAt: '10:10', slotMinutes: 10, drawIndex: 2 }),
        ];
        const res = projectCourtPace(entries, { now: 10 * 60 });
        // A match with no time sorts last in the court queue (queueSortTime).
        const byId = Object.fromEntries(res.projections.map(p => [p.entry.matchId, p.projectedMinutes]));
        expect(res.projections.map(p => p.entry.matchId)).toEqual(['m1', 'm3', 'm2']);
        expect(byId.m1).toBe(10 * 60);
        expect(byId.m3).toBe(10 * 60 + 10);
        expect(byId.m2).toBeNull();
    });

    it('courtPaceEntriesOf stamps bracket entries with knockoutSlotMinutes falling back to pool slot', () => {
        const comp = {
            id: 'c1',
            startTime: '09:00',
            date: '29-10-2026',
            slotMinutes: 10,
            knockoutSlotMinutes: 6,
            poolMatches: [{ id: 'p1', court: 'A', status: 'scheduled', scheduledAt: '09:00' }],
            bracket: { rounds: [[{ id: 'b1', court: 'A', status: 'scheduled', scheduledAt: '09:10' }]] },
        };
        const entries = courtPaceEntriesOf([comp]);
        const byId = Object.fromEntries(entries.map((e) => [e.matchId, e.slotMinutes]));
        expect(byId.p1).toBe(10);
        expect(byId.b1).toBe(6);

        const compFallback = {
            id: 'c2',
            startTime: '09:00',
            date: '29-10-2026',
            slotMinutes: 10,
            poolMatches: [{ id: 'p2', court: 'A', status: 'scheduled', scheduledAt: '09:00' }],
            bracket: { rounds: [[{ id: 'b2', court: 'A', status: 'scheduled', scheduledAt: '09:10' }]] },
        };
        const entriesFallback = courtPaceEntriesOf([compFallback]);
        const byIdFallback = Object.fromEntries(entriesFallback.map((e) => [e.matchId, e.slotMinutes]));
        expect(byIdFallback.p2).toBe(10);
        expect(byIdFallback.b2).toBe(10);
    });
});

// The pause rule. A day is written as its matches in any order: plan, then what
// happened to it. Every match is 10 minutes long unless said.
const mins = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const at = (hhmm) => localStamp(Number(hhmm.slice(0, 2)), Number(hhmm.slice(3)));
const LUNCH = { start: mins('12:00'), end: mins('13:00'), name: 'Lunch' };
const BREAK = { start: mins('15:00'), end: mins('15:30'), name: 'Break' };

const waits = (scheduledAt, more = {}) => ({ status: 'scheduled', scheduledAt, ...more });
const runs = (scheduledAt, started, more = {}) => ({
    status: 'running', scheduledAt, ...(started ? { startedAt: at(started) } : {}), ...more,
});
const done = (scheduledAt, finished, { started, ...more } = {}) => ({
    status: 'completed', scheduledAt, modifiedAt: at(finished), ...(started ? { startedAt: at(started) } : {}), ...more,
});

function paceAt(now, day, stops = [LUNCH]) {
    const entries = day.map((m, i) => makeEntry({ matchId: `m${i}`, drawIndex: i, ...m }));
    return projectCourtPace(entries, { now: mins(now), stops });
}
const timesOf = (pace) => pace.projections.map((p) => [p.entry.scheduledAt, formatPaceClock(p.projectedMinutes)]);
const timesAt = (...args) => Object.fromEntries(timesOf(paceAt(...args)));

describe('the pause rule: the approved table (lunch 12:00 to 13:00)', () => {
    // [case, now, day, the time every waiting match shows]
    const morningDone = done('11:50', '12:20', { started: '12:10' });
    const table = [
        ['two morning matches left, 20 late', '12:00',
            [done('11:30', '12:00', { started: '11:50' }), waits('11:40'), waits('11:50'), waits('13:00')],
            { '11:40': '12:00', '11:50': '12:10', '13:00': '13:20' }],
        ['morning done 12:20, during lunch', '12:30', [morningDone, waits('13:00')], { '13:00': '13:20' }],
        ['morning done 12:20, at the planned end of lunch', '13:00', [morningDone, waits('13:00')], { '13:00': '13:20' }],
        ['morning done 12:20, at 13:25 and still not started', '13:25', [morningDone, waits('13:00')], { '13:00': '13:25' }],
        ['morning done 13:10, later than the whole lunch', '13:10',
            [done('11:50', '13:10', { started: '13:00' }), waits('13:00')], { '13:00': '14:10' }],
        ['running 10 early', '11:52', [done('11:50', '11:50', { started: '11:40' }), waits('13:00')], { '13:00': '13:00' }],
        ['20 late, the last morning match still running at 12:30', '12:30',
            [done('11:40', '12:10', { started: '12:00' }), runs('11:50', '12:10'), waits('13:00')], { '13:00': '13:30' }],
        ['a match planned inside a pause added later', '12:30',
            [done('11:50', '12:00', { started: '11:50' }), waits('12:10')], { '12:10': '13:00' }],
        ['the plan runs in, on time', '11:55',
            [done('11:30', '11:55', { started: '11:30', slotMinutes: 25 }), waits('11:55', { slotMinutes: 25 }), waits('13:00', { slotMinutes: 25 })],
            { '11:55': '11:55', '13:00': '13:20' }],
        ['the plan runs in, 20 late', '12:15',
            [done('11:30', '12:15', { started: '11:50', slotMinutes: 25 }), waits('11:55', { slotMinutes: 25 }), waits('13:00', { slotMinutes: 25 })],
            { '11:55': '12:15', '13:00': '13:40' }],
        ['the 13:00 match started at 12:40', '12:45', [morningDone, runs('13:00', '12:40'), waits('13:10')], { '13:10': '12:50' }],
        ['that match finished 12:50', '12:52', [morningDone, done('13:00', '12:50', { started: '12:40' }), waits('13:10')], { '13:10': '12:52' }],
        ['it ended by kiken at 12:45 instead', '12:47', [morningDone, done('13:00', '12:45', { started: '12:40' }), waits('13:10')], { '13:10': '12:47' }],
        ['the 13:00 match started at 13:05', '13:07', [morningDone, runs('13:00', '13:05'), waits('13:10')], { '13:10': '13:15' }],
        ['morning done 11:58, the 13:00 match 12:02 to 12:06', '12:08',
            [done('11:50', '11:58', { started: '11:48' }), done('13:00', '12:06', { started: '12:02' }), waits('13:10')], { '13:10': '12:08' }],
        ['a fusensho recorded at 12:40 for the 13:00 match, never started', '12:45',
            [morningDone, done('13:00', '12:40', { noBout: true }), waits('13:10')], { '13:10': '13:20' }],
        ['a leftover morning match started at 12:40, the pause is over', '12:45',
            [done('11:40', '12:00', { started: '11:50' }), runs('11:50', '12:40', { endedPause: true }), waits('13:00')], { '13:00': '13:00' }],
        ['that match done 12:50', '12:52',
            [done('11:40', '12:00', { started: '11:50' }), done('11:50', '12:50', { started: '12:40', endedPause: true }), waits('13:00')], { '13:00': '13:00' }],
        ['the same, but the pause comes after it', '12:52',
            [done('11:40', '12:00', { started: '11:50' }), done('11:50', '12:50', { started: '12:40' }), waits('13:00')], { '13:00': '13:50' }],
        ['the same start at 12:05, no question asked', '12:10',
            [done('11:40', '12:00', { started: '11:50' }), runs('11:50', '12:05'), waits('13:00')], { '13:00': '13:15' }],
        ['the 13:00 match started early at 11:55', '12:00',
            [done('11:40', '11:52', { started: '11:42' }), runs('13:00', '11:55'), waits('13:10')], { '13:10': '13:10' }],
        ['that match done 12:05', '12:07',
            [done('11:40', '11:52', { started: '11:42' }), done('13:00', '12:05', { started: '11:55' }), waits('13:10')], { '13:10': '13:10' }],
        ['two left over, one played after the pause, the other not started', '12:52',
            [done('11:30', '12:00', { started: '11:50' }), done('11:40', '12:50', { started: '12:40', endedPause: true }), waits('11:50'), waits('13:00')],
            { '11:50': '12:52', '13:00': '13:02' }],
    ];
    table.forEach(([name, now, day, want]) => {
        it(`${name}, at ${now}`, () => {
            expect(timesAt(now, day)).toEqual(want);
        });
    });

    it('a late start before a pending pause holds the pause at start + slot instead of creeping with now', () => {
        const day = [runs('11:50', '12:40'), waits('13:00')];
        expect(timesAt('12:41', day)).toEqual({ '13:00': '13:50' });
        expect(timesAt('12:45', day)).toEqual({ '13:00': '13:50' });
    });
});

describe('a running match counts from its real start', () => {
    // Six matches from 14:00, planned to finish at 15:00; the first ended on
    // time and the second starts at 14:30 instead of 14:10.
    const day = [
        done('14:00', '14:10', { started: '14:00' }),
        runs('14:10', '14:30'),
        waits('14:20'), waits('14:30'), waits('14:40'), waits('14:50'),
    ];

    it('holds the waiting times and the finish while the match runs its length', () => {
        for (const now of ['14:30', '14:35', '14:40']) {
            expect(timesAt(now, day, [])).toEqual({ '14:20': '14:40', '14:30': '14:50', '14:40': '15:00', '14:50': '15:10' });
            expect(paceAt(now, day, []).running.map((r) => r.endMinutes)).toEqual([mins('14:40')]);
        }
    });

    it('the same once the day\'s last pause is over', () => {
        expect(paceAt('14:30', day).stops[0].over).toBe(true);
        expect(timesAt('14:30', day)).toEqual({ '14:20': '14:40', '14:30': '14:50', '14:40': '15:00', '14:50': '15:10' });
    });

    it('a later match picked ahead of the waiting ones ends its length after its start, not after its plan', () => {
        const picked = [
            done('10:00', '10:10', { started: '10:00' }),
            waits('10:10'), waits('10:20'), waits('10:30'),
            runs('10:40', '10:12'),
        ];
        expect(paceAt('10:13', picked, []).running.map((r) => r.endMinutes)).toEqual([mins('10:22')]);
        expect(timesAt('10:13', picked, [])).toEqual({ '10:10': '10:22', '10:20': '10:32', '10:30': '10:42' });
    });
});

describe('the pause rule: what ends a pause', () => {
    const morningDone = done('11:50', '12:20', { started: '12:10' });

    it('two pauses, only the first ended early: the second is still expected in full', () => {
        const pace = paceAt('12:45', [morningDone, runs('13:00', '12:40'), waits('14:55'), waits('15:30')], [LUNCH, BREAK]);
        expect(pace.stops.map((s) => [s.name, s.over])).toEqual([['Lunch', true], ['Break', false]]);
        // 20 ahead of the plan, and no match comes before the end of the second pause.
        expect(timesOf(pace)).toEqual([['14:55', '14:35'], ['15:30', '15:30']]);
    });

    it('a second pending stop waits for the first to finish, so no match is projected inside the first', () => {
        const second = { start: mins('13:05'), end: mins('13:20'), name: 'Break' };
        const pace = paceAt('12:45', [done('11:50', '12:40', { started: '12:30' }), waits('13:20')], [LUNCH, second]);
        expect(pace.stops).toMatchObject([
            { name: 'Lunch', over: false, expectedStart: mins('12:40'), expectedEnd: mins('13:40') },
            { name: 'Break', over: false, expectedStart: mins('13:40'), expectedEnd: mins('13:55') },
        ]);
        expect(timesOf(pace)).toEqual([['13:20', '13:55']]);
    });

    it('a match of the second pause also ends the first, whatever is left of the morning', () => {
        const pace = paceAt('15:20', [done('11:40', '12:00', { started: '11:50' }), waits('11:50'), runs('15:30', '15:15')], [LUNCH, BREAK]);
        expect(pace.stops.map((s) => s.over)).toEqual([true, true]);
        expect(pace.stopInPlay).toBeNull();
    });

    it('a late afternoon match taken during the pause ends it and moves no other match', () => {
        const day = [morningDone, waits('13:00'), waits('13:10')];
        expect(timesAt('12:45', [...day, runs('17:00', '12:40')])).toEqual({ '13:00': '13:00', '13:10': '13:10' });
        expect(timesAt('12:55', [...day, done('17:00', '12:50', { started: '12:40' })])).toEqual({ '13:00': '13:00', '13:10': '13:10' });
    });

    it('a match planned after the next pause and played before it says nothing about the pace', () => {
        const day = [morningDone, done('13:00', '13:10', { started: '13:00' }), waits('14:40'), waits('14:50')];
        const plain = timesAt('14:35', day, [LUNCH, BREAK]);
        expect(plain).toEqual({ '14:40': '14:40', '14:50': '14:50' });
        expect(timesAt('14:35', [...day, done('15:30', '14:34', { started: '14:24' })], [LUNCH, BREAK])).toEqual(plain);
    });

    it('a waiting match that carries a start and an answer has not begun', () => {
        const pace = paceAt('12:45', [morningDone, waits('13:00', { startedAt: at('12:40'), endedPause: true }), waits('13:10')]);
        expect(pace.stops[0].over).toBe(false);
        expect(timesOf(pace)).toEqual([['13:00', '13:20'], ['13:10', '13:30']]);
    });

    it('a morning match left over after lunch is no delay for the afternoon', () => {
        const afternoon = [morningDone, done('13:00', '13:10', { started: '13:00' })];
        // Waiting: only its own length pushes the next match.
        expect(timesAt('13:12', [...afternoon, waits('11:40'), waits('13:10')])).toEqual({ '11:40': '13:12', '13:10': '13:22' });
        // Running, and finished.
        expect(timesAt('13:15', [...afternoon, runs('11:40', '13:12'), waits('13:10'), waits('13:40')])).toEqual({ '13:10': '13:22', '13:40': '13:40' });
        expect(timesAt('13:22', [...afternoon, done('11:40', '13:22', { started: '13:12' }), waits('13:40')])).toEqual({ '13:40': '13:40' });
    });

    it('a morning match reopened during the pause holds the pause back while it runs', () => {
        const day = [done('11:40', '11:50', { started: '11:40' }), waits('13:00')];
        expect(timesAt('12:30', [...day, done('11:50', '12:00', { started: '11:50' })])).toEqual({ '13:00': '13:00' });
        expect(timesAt('12:30', [...day, runs('11:50', '11:50')])).toEqual({ '13:00': '13:30' });
    });

    it('a result entered without a start ends the pause when its bout fell inside it, or it finished at or after its plan', () => {
        const over = (finished) => paceAt('13:12', [done('11:50', '12:00', { started: '11:50' }), done('13:00', finished), waits('13:10')]).stops[0].over;
        expect(over('12:10')).toBe(true);
        expect(over('12:09')).toBe(false);
        expect(over('13:05')).toBe(true);
    });

    it('a running match with no start is read as begun at its plan', () => {
        const over = (scheduledAt) => paceAt('13:05', [morningDone, runs(scheduledAt), waits('13:10')]).stops[0].over;
        expect(over('13:00')).toBe(true);
        expect(over('11:55')).toBe(false);
    });

    it('a fusensho recorded after its plan, never started, neither ends the pause nor moves it', () => {
        const pace = paceAt('13:10', [morningDone, done('13:00', '13:05', { noBout: true }), waits('13:10')]);
        expect(pace.stops[0]).toMatchObject({ over: false, expectedStart: mins('12:20'), expectedEnd: mins('13:20') });
        // The 13:00 slot is free, so the delay does not reach past the pause's end.
        expect(timesOf(pace)).toEqual([['13:10', '13:20']]);
    });

    it('a fusensho recorded during the pause for a match planned before it, never started, does not move the pause', () => {
        const pace = paceAt('12:45', [
            done('11:40', '12:00', { started: '11:50' }),
            done('11:50', '12:30', { noBout: true }),
            waits('13:00'),
        ]);
        expect(pace.stops[0]).toMatchObject({
            over: false,
            expectedStart: mins('12:00'),
            expectedEnd: mins('13:00'),
            lastFinish: mins('12:00'),
        });
        expect(timesOf(pace)).toEqual([['13:00', '13:00']]);
    });

    it('an answer given before the pause began, or with no start, ends nothing', () => {
        const over = (match) => paceAt('12:45', [match, waits('13:00')]).stops[0].over;
        expect(over(done('11:50', '12:05', { started: '11:55', endedPause: true }))).toBe(false);
        expect(over(done('11:50', '12:40', { endedPause: true }))).toBe(false);
        expect(over(done('11:50', '12:40', { started: '12:00', endedPause: true }))).toBe(true);
    });

    it('an idle shiaijo counts a match planned inside the pause from the end of the pause', () => {
        const pace = paceAt('13:30', [done('11:50', '12:00', { started: '11:50' }), waits('12:10'), waits('13:00')]);
        expect(pace.idleDrift).toBe(30);
        expect(timesOf(pace)).toEqual([['12:10', '13:30'], ['13:00', '13:40']]);
    });

    it('a barred match takes no part around a pause', () => {
        const day = [morningDone, waits('11:55', { barred: true }), waits('13:00', { barred: true }), waits('13:10')];
        expect(timesAt('12:45', day)).toEqual({ '13:10': '13:20' });
    });

    it('a running match with no planned time ends no pause, which is expected once it is done', () => {
        const pace = paceAt('12:45', [morningDone, runs('', '12:40'), waits('13:00')]);
        expect(pace.stops[0]).toMatchObject({ over: false, expectedStart: mins('12:45') });
        expect(timesOf(pace)).toEqual([['13:00', '13:45']]);
    });
});

describe('free time in the plan makes up a delay', () => {
    // [case, now, day, the time every waiting match shows]
    const table = [
        ['the morning ran late and was done before lunch', '11:55',
            [done('11:20', '11:50', { started: '11:40' }), waits('13:00'), waits('13:10')],
            { '13:00': '13:00', '13:10': '13:10' }, [LUNCH]],
        ['an empty gap with no pause, after the matches that are still late', '10:35',
            [done('10:00', '10:35', { started: '10:20' }), waits('10:10'), waits('10:20'), waits('11:00')],
            { '10:10': '10:35', '10:20': '10:45', '11:00': '11:00' }],
        ['a gap shorter than the delay makes up its own length', '10:35',
            [done('10:00', '10:35', { started: '10:20' }), waits('10:30'), waits('10:40')],
            { '10:30': '10:35', '10:40': '10:45' }],
        ['a match running on time after a gap', '11:05',
            [done('10:00', '10:35', { started: '10:20' }), runs('11:00', '11:00'), waits('11:10')],
            { '11:10': '11:10' }],
        ['an overdue shiaijo catches up over a gap', '10:25',
            [waits('10:00'), waits('10:10'), waits('11:00')],
            { '10:00': '10:25', '10:10': '10:35', '11:00': '11:00' }],
        ['a slot closed with a fusensho ahead of time is free', '10:20',
            [done('10:00', '10:20', { started: '10:10' }), done('10:10', '09:00', { noBout: true }), waits('10:20')],
            { '10:20': '10:20' }],
        ['a match already fought ahead of its slot leaves its slot free', '10:20',
            [done('10:00', '10:20', { started: '10:10' }), done('10:10', '09:50', { started: '09:40' }), waits('10:20')],
            { '10:20': '10:20' }],
        ['an early shiaijo stays early across a gap', '10:06',
            [done('10:00', '10:05', { started: '10:00' }), waits('11:00')],
            { '11:00': '10:55' }],
        ['after a pause still to come only its own delay goes on, up to the next gap', '12:25',
            [done('11:50', '12:20', { started: '12:10' }), waits('13:00'), waits('14:00')],
            { '13:00': '13:20', '14:00': '14:00' }, [LUNCH]],
    ];
    table.forEach(([name, now, day, want, stops = []]) => {
        it(name, () => {
            expect(timesAt(now, day, stops)).toEqual(want);
        });
    });

    it('an early shiaijo that now stands idle past its next plan does not project later matches early', () => {
        const pace = paceAt('10:15', [
            done('10:00', '10:02', { started: '10:00' }),
            waits('10:10'),
            waits('10:30'),
            waits('11:00'),
        ], []);
        expect(pace.completedDrift).toBe(-8);
        expect(pace.idleDrift).toBe(5);
        expect(pace.drift).toBe(5);
        expect(timesOf(pace)).toEqual([['10:10', '10:15'], ['10:30', '10:30'], ['11:00', '11:00']]);
    });

    it('completed matches in overlapping slots of two competitions do not count as busy time', () => {
        const earlier = makeEntry({
            competitionId: 'c0', competitionStartTime: '08:00', matchId: 'f0',
            status: 'completed', scheduledAt: '10:00', slotMinutes: 20,
            startedAt: at('10:00'), modifiedAt: at('10:10'), drawIndex: 0,
        });
        const later = makeEntry({
            competitionId: 'c1', competitionStartTime: '09:00', matchId: 'f1',
            status: 'completed', scheduledAt: '10:00', slotMinutes: 10,
            startedAt: at('10:15'), modifiedAt: at('10:25'), drawIndex: 0,
        });
        const waiting = makeEntry({
            competitionId: 'c1', competitionStartTime: '09:00', matchId: 'w1',
            status: 'scheduled', scheduledAt: '10:25', slotMinutes: 10, drawIndex: 1,
        });
        const full = projectCourtPace([earlier, later, waiting], { now: mins('10:25') });
        const windowed = projectCourtPace([later, waiting], { now: mins('10:25') });
        expect(timesOf(full)).toEqual([['10:25', '10:25']]);
        expect(timesOf(windowed)).toEqual(timesOf(full));
    });
});

describe('the pause rule: what the question and the calendars read', () => {
    const day = [done('11:50', '12:20', { started: '12:10' }), waits('13:00')];

    it('names the stop in play, when it is expected and the finish it is counted from', () => {
        const pace = paceAt('12:40', day, [LUNCH, BREAK]);
        expect(pace.stopInPlay).toEqual({
            ...LUNCH, over: false, expectedStart: mins('12:20'), expectedEnd: mins('13:20'), lastFinish: mins('12:20'),
        });
        expect(paceAt('11:59', day).stopInPlay).toBeNull();
        expect(paceAt('12:41', [day[0], runs('13:00', '12:40')]).stopInPlay).toBeNull();
    });

    it('the stop is expected after the waiting matches before it, its last finish unmoved', () => {
        const pace = paceAt('12:15', [done('11:40', '12:00', { started: '11:50' }), waits('11:50'), waits('13:00')]);
        expect(pace.stopInPlay).toMatchObject({ expectedStart: mins('12:25'), lastFinish: mins('12:00') });
    });

    it('a stop with no match after it, or none before it, still has its times', () => {
        expect(paceAt('12:40', [day[0]]).stopInPlay).toMatchObject({ expectedEnd: mins('13:20') });
        expect(paceAt('12:40', [waits('13:00')]).stopInPlay).toMatchObject({ expectedStart: mins('12:00'), expectedEnd: mins('13:00'), lastFinish: null });
    });

    it('stopAfterIsOver: whether the stop that follows a match is over', () => {
        const { stops } = paceAt('12:45', [day[0], runs('13:00', '12:40')], [LUNCH, BREAK]);
        expect(stopAfterIsOver(stops, mins('11:40'))).toBe(true);
        expect(stopAfterIsOver(stops, mins('13:10'))).toBe(false);
        expect(stopAfterIsOver(stops, mins('16:00'))).toBe(false);
        expect(stopAfterIsOver(paceAt('12:45', day).stops, mins('11:40'))).toBe(false);
        expect(stopAfterIsOver([], mins('11:40'))).toBe(false);
    });

    it('gives each running match its expected end, never before now', () => {
        const ends = (now, d, stops) => paceAt(now, d, stops).running.map((r) => r.endMinutes);
        expect(ends('12:45', [day[0], runs('13:00', '12:40')])).toEqual([mins('12:50')]);
        expect(ends('12:55', [day[0], runs('13:00', '12:40')])).toEqual([mins('12:55')]);
        expect(ends('10:12', [runs('10:10', '10:10')], [])).toEqual([mins('10:20')]);
        expect(ends('10:12', [runs('', '10:10')], [])).toEqual([null]);
    });

    it('with no entries there is nothing in play', () => {
        expect(projectCourtPace(null, { now: 0 })).toMatchObject({ projections: [], running: [], stops: [], stopInPlay: null });
    });
});

// Random days from a fixed seed, so a failure repeats. One shiaijo, one or two
// pauses, matches played late, early, out of a pause, by an answer or without a bout.
describe('the pause rule on random days', () => {
    let seed = 1;
    const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    const upTo = (n) => Math.floor(rnd() * n);
    const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const stampAt = (m) => new Date(2026, 9, 29, 0, 0, 0).getTime() + Math.round(m * 60) * 1000;

    function randomDay() {
        const stops = [{ start: 660 + upTo(30), end: 0, name: 'Lunch' }];
        stops[0].end = stops[0].start + 30 + upTo(31);
        if (rnd() < 0.5) stops.push({ start: stops[0].end + 30 + upTo(120), end: 0, name: 'Break' });
        if (stops[1]) stops[1].end = stops[1].start + 15 + upTo(20);
        const slotMinutes = [5, 10, 25][upTo(3)];
        const plans = [];
        let plan = 540 + upTo(30);
        const count = slotMinutes === 25 ? 18 : 30;
        for (let i = 0; i < count; i++) {
            for (const s of stops) if (plan >= s.start && plan < s.end) plan = s.end;
            plans.push(plan);
            plan += slotMinutes + (rnd() < 0.1 ? 20 : 0);
        }
        const finished = upTo(count);
        let t = plans[0] + upTo(60) - 15;
        const entries = plans.map((p, i) => {
            const base = { matchId: `m${i}`, drawIndex: i, slotMinutes, scheduledAt: hhmm(p) };
            if (i > finished) return makeEntry(base);
            t = Math.max(t, p - upTo(40));
            const answered = stops.some((s) => p < s.start && t >= s.start) && rnd() < 0.3;
            if (answered) t += 15 + upTo(40);
            const startedAt = stampAt(t);
            if (i === finished) return makeEntry({ ...base, status: 'running', startedAt, endedPause: answered });
            const noBout = !answered && rnd() < 0.08;
            t += noBout ? 0 : 1 + rnd() * slotMinutes;
            return makeEntry({
                ...base, status: 'completed', modifiedAt: stampAt(t), noBout, endedPause: answered,
                startedAt: noBout || (!answered && rnd() < 0.1) ? 0 : startedAt,
            });
        });
        if (rnd() < 0.5) entries[finished] = makeEntry({ ...entries[finished], status: 'scheduled' });
        return { entries, stops, now: Math.ceil(t) + upTo(30) };
    }

    it('no waiting match starts inside an expected pause, before now, or before the one ahead of it ends', () => {
        for (let day = 0; day < 3000; day++) {
            const { entries, stops, now } = randomDay();
            if (now >= 1440) continue; // the day ran past midnight
            const pace = projectCourtPace(entries, { now, stops });
            const pending = pace.stops.filter((s) => !s.over);
            pending.forEach((s) => expect(s.expectedEnd - s.expectedStart).toBeCloseTo(s.end - s.start, 6));
            pace.projections.forEach((p, i) => {
                const label = `day ${day}, match planned ${p.entry.scheduledAt}`;
                const starts = p.projectedMinutes;
                expect(starts, label).toBeGreaterThanOrEqual(now);
                expect(pending.some((s) => starts > s.expectedStart - 1e-6 && starts < s.expectedEnd - 1e-6), label).toBe(false);
                if (i > 0) {
                    expect(starts, label).toBeGreaterThanOrEqual(pace.projections[i - 1].projectedMinutes + p.entry.slotMinutes - 1e-6);
                }
            });
        }
    });
});

describe('courtPaceLookup with the pauses of a tournament', () => {
    const today = '29-10-2026';
    const day = { today };
    const tournament = { date: today, durationDays: 1, courts: ['A', 'B'], pauses: [{ name: 'Lunch', start: '12:00', length: '1h', day: 0 }] };
    // Shiaijo A and B, each with its morning done at 12:20 and two matches after lunch.
    const comp = (over = {}) => ({
        id: 'c1', date: today, startTime: '09:00', slotMinutes: 10,
        poolMatches: ['A', 'B'].flatMap((court) => [
            { id: `${court}1`, court, status: 'completed', scheduledAt: '11:50', startedAt: at('12:10'), modifiedAt: at('12:20') },
            { id: `${court}2`, court, status: 'scheduled', scheduledAt: '13:00' },
            { id: `${court}3`, court, status: 'scheduled', scheduledAt: '13:10' },
        ]).map((m) => ({ ...m, ...over[m.id] })),
    });
    const lookupAt = (now, c, t = tournament) => courtPaceLookup([c], { ...day, now: mins(now), tournament: t });
    const shown = (lookup, id) => lookup.byMatch.get(paceKey('c1', id)).display.text;

    it('moves the matches after the pause, and a changed pause moves them again', () => {
        expect(shown(lookupAt('12:30', comp()), 'A2')).toBe('~13:20');
        const shorter = { ...tournament, pauses: [{ ...tournament.pauses[0], length: '30m' }] };
        // Over at 12:50, so the 13:00 match is on time.
        expect(shown(lookupAt('12:30', comp(), shorter), 'A2')).toBe('13:00');
        const longer = { ...tournament, pauses: [{ ...tournament.pauses[0], length: '1h30m' }] };
        expect(shown(lookupAt('12:30', comp(), longer), 'A2')).toBe('~13:50');
    });

    it('only the pauses that stop this shiaijo today count', () => {
        const paused = (over) => lookupAt('12:30', comp(), { ...tournament, durationDays: 2, pauses: [{ ...tournament.pauses[0], length: '2h', ...over }] });
        const [with2h, without] = ['~14:20', '13:00'];
        expect(shown(paused({}), 'A2')).toBe(with2h);
        expect(shown(paused({ day: 1 }), 'A2')).toBe(with2h);
        expect(shown(paused({ day: 2 }), 'A2')).toBe(without);
        expect(shown(paused({ matchesGoOn: true }), 'A2')).toBe(without);
        expect(shown(paused({ start: 'noon' }), 'A2')).toBe(without);
        const onB = paused({ courts: ['B'] });
        expect([shown(onB, 'A2'), shown(onB, 'B2')]).toEqual([without, with2h]);
    });

    it('a pause ended on one shiaijo goes on at the other', () => {
        const lookup = lookupAt('12:45', comp({ A2: { status: 'running', startedAt: at('12:40') } }));
        expect(shown(lookup, 'A3')).toBe('~12:50');
        expect(shown(lookup, 'B3')).toBe('~13:30');
        expect(lookup.paceByCourtDay.get(courtQueueKey(today, 'A')).stopInPlay).toBeNull();
        expect(lookup.paceByCourtDay.get(courtQueueKey(today, 'B')).stopInPlay).toMatchObject({ name: 'Lunch', expectedEnd: mins('13:20') });
    });

    it('a kiken after a start keeps the pause over; a fusensho with no start does not end it', () => {
        const closed = (over) => shown(lookupAt('12:47', comp({ A2: { status: 'completed', modifiedAt: at('12:45'), ...over } })), 'A3');
        expect(closed({ decision: 'kiken-injury', startedAt: at('12:40') })).toBe('~12:47');
        expect(closed({ decision: 'fusensho' })).toBe('~13:20');
        expect(closed({})).toBe('~12:47');
    });

    it('the match that ended the pause, moved to another shiaijo once finished, takes the end of the pause with it', () => {
        const finished = { status: 'completed', startedAt: at('12:40'), modifiedAt: at('12:50') };
        const moved = lookupAt('12:52', comp({ A2: { ...finished, court: 'B' } }));
        expect(shown(moved, 'A3')).toBe('~13:20');
        expect(shown(moved, 'B3')).not.toBe('~13:20');
        // Until the next afternoon match starts here.
        const restarted = lookupAt('12:56', comp({ A2: { ...finished, court: 'B' }, A3: { status: 'running', startedAt: at('12:55') } }));
        expect(restarted.paceByCourtDay.get(courtQueueKey(today, 'A')).stops[0].over).toBe(true);
    });

    it('an answer kept with a leftover morning match ends the pause', () => {
        const leftover = (more) => shown(lookupAt('12:52', comp({ A1: { startedAt: at('12:40'), modifiedAt: at('12:50'), ...more } })), 'A2');
        expect(leftover({ endedPause: true })).toBe('13:00');
        expect(leftover({})).toBe('~13:50');
    });

    it('the drift of a court-day is how far its next match is from its plan', () => {
        const key = courtQueueKey(today, 'A');
        // An overrunning bout: the pace itself is on time, the next match is not.
        const overrun = courtPaceLookup([{
            id: 'c1', date: today, slotMinutes: 10,
            poolMatches: [
                { id: 'r', court: 'A', status: 'running', scheduledAt: '10:00', startedAt: at('10:00') },
                { id: 'w', court: 'A', status: 'scheduled', scheduledAt: '10:10' },
            ],
        }], { ...day, now: mins('10:25') });
        expect(overrun.nextByCourtDay.get(key).text).toBe('~10:25');
        expect(overrun.driftByCourtDay.get(key)).toBe(15);
        // The plan runs into lunch: 13:00 is expected 20 later, with nobody late.
        expect(lookupAt('12:30', comp()).driftByCourtDay.get(key)).toBe(20);
        // No next match: the court's own drift.
        const last = { ...comp(), poolMatches: comp().poolMatches.slice(0, 1) };
        expect(lookupAt('12:30', last).driftByCourtDay.get(key)).toBe(20);
    });

    it('an undated competition is on the first day, and with no pauses there is no stop', () => {
        const undated = { ...comp(), date: '' };
        expect(shown(lookupAt('12:30', undated), 'A2')).toBe('~13:20');
        for (const t of [undefined, null, {}, { ...tournament, pauses: [] }]) {
            const lookup = courtPaceLookup([comp()], { ...day, now: mins('12:30'), tournament: t });
            // The empty time before 13:00 makes up the morning's delay.
            expect(lookup.byMatch.get(paceKey('c1', 'A2')).projectedMinutes).toBe(mins('13:00'));
            expect(lookup.paceByCourtDay.get(courtQueueKey(today, 'A')).stops).toEqual([]);
        }
    });
});

describe('projectCourtDays over plain entries (the calendars\' rows)', () => {
    const today = '29-10-2026';
    const tournament = { date: today, durationDays: 1, courts: ['A', 'B'], pauses: [{ name: 'Lunch', start: '12:00', length: '1h', day: 0, courts: ['A'] }] };
    // No match id and no match, as the calendars' rows are.
    const plain = (court, scheduledAt, drawIndex, more = {}) => ({
        competitionId: 'c1', competitionStartTime: '09:00', date: today, court, scheduledAt, drawIndex, status: 'scheduled', slotMinutes: 10, ...more,
    });

    it('projects each shiaijo of the day apart, with its own stops, and no other day', () => {
        const late = { status: 'completed', startedAt: at('12:10'), modifiedAt: at('12:20') };
        const paces = projectCourtDays([
            plain('A', '11:50', 0, late), plain('A', '13:00', 1), plain('B', '11:50', 2, late), plain('B', '13:00', 3),
            plain('', '13:00', 4), plain('A', '13:00', 5, { date: '30-10-2026' }),
        ], { now: mins('12:30'), today, tournament });
        expect([...paces.keys()]).toEqual([courtQueueKey(today, 'A'), courtQueueKey(today, 'B')]);
        expect(timesOf(paces.get(courtQueueKey(today, 'A')))).toEqual([['13:00', '13:20']]);
        expect(timesOf(paces.get(courtQueueKey(today, 'B')))).toEqual([['13:00', '13:00']]);
    });
});

describe('offPlan', () => {
    it('is 5 minutes or more either way, on whole minutes', () => {
        expect([594, 595, 595.4, 595.5, 600, 604.4, 604.5, 605].map((m) => offPlan(600, m)))
            .toEqual([true, true, true, false, false, false, true, true]);
    });
});
