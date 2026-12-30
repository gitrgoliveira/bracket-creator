// The expected finishes both calendars show, worked out from today's rows
// (engine.NewCalendarPace). The rows come from the shared file the Go test
// builds them against, internal/engine/testdata/calendar_pace_rows.json.
import RealReact from 'react';
import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectedFinishes, useExpectedFinishes } from '../calendar_pace.jsx';
import { PACE_TICK_MS, courtPaceLookup, paceClockMinutes, paceKey } from '../court_pace.jsx';

const __dirname = dirname(fileURLToPath(import.meta.url));
const table = JSON.parse(readFileSync(
    resolve(__dirname, '../../../internal/engine/testdata/calendar_pace_rows.json'),
    'utf8',
));
const today = table.date;
const mins = paceClockMinutes;

// The table writes a stamp as HH:MM; it is sent in milliseconds.
function stampOf(clock) {
    const [dd, mm, yyyy] = today.split('-').map(Number);
    const [h, m] = clock.split(':').map(Number);
    return new Date(yyyy, mm - 1, dd, h, m).getTime();
}
const rowsOf = (rows) => rows.map((row) => ({
    ...row,
    ...(row.modifiedAt ? { modifiedAt: stampOf(row.modifiedAt) } : {}),
    ...(row.startedAt ? { startedAt: stampOf(row.startedAt) } : {}),
}));

// A competition as a calendar answer places it: its planned hours per shiaijo.
const placed = (id, windows) => ({
    id,
    placement: {
        placed: true,
        day: 1,
        courts: Object.keys(windows),
        windows: Object.fromEntries(Object.entries(windows).map(([court, [start, end]]) => [court, { start: mins(start), end: mins(end) }])),
    },
});
const calendarOf = (competitions, rows, date = today) => ({
    days: [{ day: 1, date: today, breaks: [] }], competitions, pace: { date, rows: rowsOf(rows) },
});

const tournament = {
    date: today, durationDays: 1, courts: ['A', 'B'],
    pauses: [{ name: 'Lunch', start: '12:00', length: '1h', day: 0 }],
};
const at = (now, day = today) => ({ now: mins(now), today: day });
const finishesAt = (now, competitions, rows, t = tournament) => Object.fromEntries(
    expectedFinishes(calendarOf(competitions, rows), t, at(now)),
);
const finish = (planned, expected) => ({ planned: mins(planned), expected: mins(expected), late: mins(expected) > mins(planned) });

let nextIndex = 0;
const row = (competitionId, court, scheduledAt, more = {}) => ({
    competitionId, competitionStartTime: '09:00', drawIndex: nextIndex++, court, scheduledAt,
    status: 'scheduled', slotMinutes: 10, ...more,
});
const done = (competitionId, court, scheduledAt, startedAt, modifiedAt) => row(competitionId, court, scheduledAt, { status: 'completed', startedAt, modifiedAt });

describe('the shared rows', () => {
    // [the competitions' planned hours, what is expected of them]
    const want = {
        'around a pause: running, finished, barred and waiting matches, and a knockout still waiting for its pools': [
            [placed('c1', { A: ['11:30', '14:45'], B: ['13:00', '14:15'] }), placed('c2', { A: ['11:55', '12:15'] })],
            // Shiaijo A went on 17 early, the final of 14:30 with it; c2 has nothing left.
            { c1: finish('14:45', '14:28') },
        ],
        'the match that ended a pause stays, however many finished after it': [
            [placed('c1', { A: ['11:50', '13:30'] })],
            { c1: finish('13:30', '13:40') },
        ],
        'a drawn knockout not started yet: the byes its draw resolved are left out': [
            [placed('c1', { A: ['09:00', '09:20'] })],
            {},
        ],
        'left out: another day, no date, setup, a hidden draw and a match on no shiaijo': [
            [
                placed('c1', { A: ['10:10', '10:20'] }), placed('tomorrow', { A: ['09:50', '10:00'] }),
                placed('undated', { A: ['10:00', '10:10'] }), placed('setup', { A: ['09:00', '09:10'] }), placed('hidden', { A: ['09:00', '09:10'] }),
            ],
            {},
        ],
        'nothing today: an empty list, never a missing one': [[placed('c1', { A: ['09:00', '09:10'] })], {}],
    };

    it('every case of the file is expected here', () => {
        expect(Object.keys(want)).toEqual(table.cases.map((c) => c.name));
    });

    table.cases.forEach((tc) => {
        it(tc.name, () => {
            const [competitions, expected] = want[tc.name];
            expect(finishesAt(tc.now, competitions, tc.rows)).toEqual(expected);
        });
    });
});

describe('expectedFinishes', () => {
    it('a delay reaches a later competition on the same shiaijo, and no other', () => {
        const competitions = [placed('late', { A: ['10:00', '10:20'] }), placed('next', { A: ['10:20', '10:30'] }), placed('other', { B: ['10:20', '10:30'] })];
        const rows = [
            done('late', 'A', '10:00', '10:20', '10:30'), row('late', 'A', '10:10'),
            row('next', 'A', '10:20', { competitionStartTime: '10:20' }),
            row('other', 'B', '10:20', { competitionStartTime: '10:20' }),
        ];
        expect(finishesAt('10:20', competitions, rows)).toEqual({
            late: finish('10:20', '10:40'),
            next: finish('10:30', '10:50'),
        });
    });

    it('is the latest end over every shiaijo the competition is on', () => {
        const rows = [
            done('c1', 'A', '10:00', '10:25', '10:35'), row('c1', 'A', '10:10'),
            row('c1', 'B', '10:10'),
        ];
        expect(finishesAt('10:10', [placed('c1', { A: ['10:00', '10:20'], B: ['10:10', '10:20'] })], rows)).toEqual({ c1: finish('10:20', '10:45') });
    });

    it('a pause that stops the shiaijo is taken in full after the late morning, and one for another shiaijo is not', () => {
        const rows = [done('c1', 'A', '11:50', '12:10', '12:20'), row('c1', 'A', '13:00')];
        const comps = [placed('c1', { A: ['11:50', '13:10'] })];
        expect(finishesAt('12:30', comps, rows)).toEqual({ c1: finish('13:10', '13:30') });
        const onB = { ...tournament, pauses: [{ ...tournament.pauses[0], courts: ['B'] }] };
        expect(finishesAt('12:30', comps, rows, onB)).toEqual({});
        expect(finishesAt('12:30', comps, rows, null)).toEqual({});
    });

    it('a running last match that overruns is expected to end now, and moves on with the clock', () => {
        const comps = [placed('c1', { A: ['10:00', '10:10'] })];
        const rows = [row('c1', 'A', '10:00', { status: 'running', startedAt: '10:00' })];
        expect(finishesAt('10:14', comps, rows)).toEqual({});
        expect(finishesAt('10:15', comps, rows)).toEqual({ c1: finish('10:10', '10:15') });
        expect(finishesAt('10:16', comps, rows)).toEqual({ c1: finish('10:10', '10:16') });
    });

    it('shows from 5 minutes off the plan, late or early, judged on whole minutes', () => {
        const comps = [placed('c1', { A: ['10:00', '10:20'] })];
        const finishedAt = (seconds) => {
            const calendar = calendarOf(comps, [done('c1', 'A', '10:00', '10:00', '10:10'), row('c1', 'A', '10:10')]);
            calendar.pace.rows[0].modifiedAt += seconds * 1000;
            return Object.fromEntries(expectedFinishes(calendar, tournament, at('10:00')));
        };
        expect(finishedAt(4 * 60 + 29)).toEqual({});
        expect(finishedAt(4 * 60 + 30)).toEqual({ c1: finish('10:20', '10:25') });
        expect(finishedAt(-4 * 60)).toEqual({});
        expect(finishedAt(-5 * 60)).toEqual({ c1: finish('10:20', '10:15') });
    });

    it('a barred match, and one with no planned time or no length, says nothing about the finish', () => {
        const comps = [placed('c1', { A: ['10:00', '10:40'] })];
        const rows = [
            row('c1', 'A', '10:00'), row('c1', 'A', '10:30', { barred: true }),
            row('c1', 'A', ''), row('c1', 'A', '10:20', { slotMinutes: 0 }), row('c1', 'B', '', { status: 'running' }),
        ];
        expect(finishesAt('10:00', comps, rows)).toEqual({ c1: finish('10:40', '10:10') });
        expect(finishesAt('10:00', comps, rows.slice(1))).toEqual({});
    });

    it('a finish after midnight is counted on from the day it began', () => {
        const comps = [placed('c1', { A: ['23:30', '23:50'] })];
        expect(finishesAt('23:55', comps, [row('c1', 'A', '23:40')]))
            .toEqual({ c1: { planned: mins('23:50'), expected: 24 * 60 + 5, late: true } });
    });

    it('never disagrees with the match screens: a knockout waiting for its pools moves no other match', () => {
        const poolMatches = [
            { id: 'f', court: 'A', status: 'completed', scheduledAt: '10:40', startedAt: stampOf('11:00'), modifiedAt: stampOf('11:10') },
            { id: 'w', court: 'A', status: 'scheduled', scheduledAt: '11:00' },
        ];
        // The match screens hold the pool matches alone.
        const lookup = courtPaceLookup([{ id: 'pools', date: today, startTime: '10:00', slotMinutes: 10, poolMatches }], { ...at('11:10'), tournament });
        const lastEnd = lookup.byMatch.get(paceKey('pools', 'w')).projectedMinutes + 10;

        const rows = [
            row('pools', 'A', '10:40', { competitionStartTime: '10:00', status: 'completed', startedAt: '11:00', modifiedAt: '11:10' }),
            row('pools', 'A', '11:00', { competitionStartTime: '10:00' }),
            // Ahead of the 11:00 match in the queue, were it held.
            row('mixed', 'A', '10:50', { preview: true }),
        ];
        const found = finishesAt('11:10', [placed('pools', { A: ['10:40', '11:10'] }), placed('mixed', { A: ['10:50', '11:00'] })], rows);
        expect(found.pools).toEqual({ planned: mins('11:10'), expected: lastEnd, late: true });
        expect(found.mixed).toEqual(finish('11:00', '11:20'));
    });

    it('a knockout waiting for its pools is itself pushed by the matches ahead of it', () => {
        const rows = [
            done('c1', 'A', '10:00', '10:20', '10:30'), row('c1', 'A', '10:10'),
            row('c1', 'A', '10:20', { preview: true, slotMinutes: 15 }),
        ];
        expect(finishesAt('10:30', [placed('c1', { A: ['10:00', '10:35'] })], rows)).toEqual({ c1: finish('10:35', '10:55') });
    });

    it('says nothing with no rows, on another day, or for a competition the calendar does not place', () => {
        const late = [row('c1', 'A', '10:00')];
        const comps = [placed('c1', { A: ['10:00', '10:10'] })];
        const sized = (calendar, clock = at('10:30')) => expectedFinishes(calendar, tournament, clock).size;
        expect(sized(calendarOf(comps, late))).toBe(1);
        expect(sized(null)).toBe(0);
        expect(sized({ ...calendarOf(comps, late), pace: undefined })).toBe(0);
        // Left open past midnight: the rows are yesterday's.
        expect(sized(calendarOf(comps, late), at('10:30', '06-12-2026'))).toBe(0);
        expect(sized(calendarOf([{ id: 'c1', placement: { placed: false, notPlacedReason: 'draw_unreadable' } }], late))).toBe(0);
        expect(sized(calendarOf([], late))).toBe(0);
    });
});

describe('useExpectedFinishes', () => {
    const stubReact = global.React;
    beforeEach(() => {
        global.React = RealReact;
        vi.useFakeTimers();
        vi.setSystemTime(new Date(stampOf('10:20')));
    });
    afterEach(() => {
        vi.useRealTimers();
        global.React = stubReact;
    });

    const calendar = calendarOf([placed('c1', { A: ['10:00', '10:10'] })], [row('c1', 'A', '10:00')]);

    it('moves on with the clock, without a new read, and keeps its answer within the minute', () => {
        const view = renderHook(() => useExpectedFinishes(calendar, tournament));
        const first = view.result.current;
        expect(first.get('c1')).toEqual(finish('10:10', '10:30'));
        view.rerender();
        expect(view.result.current).toBe(first);
        act(() => { vi.advanceTimersByTime(PACE_TICK_MS); });
        expect(view.result.current.get('c1')).toEqual(finish('10:10', '10:31'));
        view.unmount();
    });

    it('says nothing for the copy a tablet saved, and speaks again once the server answers', () => {
        const view = renderHook(({ saved }) => useExpectedFinishes(calendar, tournament, { saved }), { initialProps: { saved: true } });
        expect(view.result.current.size).toBe(0);
        view.rerender({ saved: false });
        expect(view.result.current.size).toBe(1);
        view.unmount();
    });
});
