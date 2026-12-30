// The finished matches the viewer window keeps for the home's pace estimate
// (engine.ViewerWindow rule 5), pinned by the case table the Go test reads
// too: projectCourtPace over a court's full list must give the same drift and
// projections as over the list without the finished matches the window
// leaves out, with no pause and with one anywhere on the court's day, and the
// oldest finished match it keeps must matter to one of those.
//
// The random days check the same over whole days, with the waiting matches cut
// as rule 3 cuts them: every match the home can list shows the time the full
// data gives it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectCourtPace, paceClockMinutes, stampMinutesOfDay } from '../court_pace.jsx';
import { compareCourtQueue } from '../court_queue.jsx';
import { isTeamDefaultWinDecision } from '../team_default_credit.jsx';

const __dirname = dirname(fileURLToPath(import.meta.url));
const table = JSON.parse(readFileSync(
    resolve(__dirname, '../../../internal/engine/testdata/pace_finished_cases.json'),
    'utf8',
));

// A local stamp on the table's day, as the server reads one in its own zone.
function stampOf(clock) {
    if (clock === null || clock === undefined) return 0;
    const [dd, mm, yyyy] = table.date.split('-').map(Number);
    const [h, m, s = 0] = clock.split(':').map(Number);
    return new Date(yyyy, mm - 1, dd, h, m, s).getTime();
}

// The court's entries in the court queue's shape, each competition's matches
// numbered in the order the table lists them.
function entriesOf(tc) {
    const comps = new Map(tc.competitions.map((c) => [c.id, c]));
    const drawIndex = new Map();
    return tc.matches.map((m) => {
        const comp = comps.get(m.competitionId);
        const index = drawIndex.get(m.competitionId) || 0;
        drawIndex.set(m.competitionId, index + 1);
        return {
            competitionId: m.competitionId,
            competitionStartTime: comp.startTime,
            date: table.date,
            court: table.court,
            matchId: m.id,
            status: m.status,
            scheduledAt: m.scheduledAt,
            drawIndex: index,
            barred: false,
            slotMinutes: comp.slotMinutes,
            modifiedAt: stampOf(m.finishedAt),
            startedAt: stampOf(m.startedAt),
            endedPause: m.endedPause === true,
            noBout: !m.startedAt && isTeamDefaultWinDecision(m.decision),
        };
    });
}

const isFinished = (e) => e.status !== 'running' && e.status !== 'scheduled';

// What the pace makes of the entries at `now` (minutes of day) around `stops`.
function paceOf(entries, now, stops = []) {
    const pace = projectCourtPace(entries, { now, stops });
    return {
        drift: pace.drift,
        completedDrift: pace.completedDrift,
        idleDrift: pace.idleDrift,
        stops: pace.stops,
        projections: pace.projections.map((p) => ({
            matchId: p.entry.matchId,
            plannedMinutes: p.plannedMinutes,
            projectedMinutes: p.projectedMinutes,
        })),
    };
}

// The finished matches of rule 5, as Go's keepPaceFinished picks them: from the
// last in court order back to the first with a bout, a finish at or after its
// plan, no start stamp before its plan and a slot, and every one that ended a
// pause. Checked against the shared table below, so the random days use the
// window's own cut.
function keptFinished(entries) {
    const kept = new Set();
    let found = false;
    for (const e of entries.filter(isFinished).toSorted(compareCourtQueue).toReversed()) {
        if (!found || e.endedPause) kept.add(e.matchId);
        const planned = paceClockMinutes(e.scheduledAt);
        const finish = stampMinutesOfDay(e.modifiedAt);
        const started = stampMinutesOfDay(e.startedAt);
        found = found || (!e.noBout && planned !== null && e.slotMinutes > 0
            && finish !== null && finish >= planned
            && (started === null || started >= planned));
    }
    return kept;
}

// No pause, then a short and a long one from every fifth minute around `tc`'s
// matches.
function pausesAround(tc) {
    const plans = tc.matches.map((m) => paceClockMinutes(m.scheduledAt)).filter((p) => p !== null);
    const last = Math.max(paceClockMinutes(tc.now), ...plans);
    const all = [[]];
    for (let start = Math.min(...plans) - 10; start <= last + 10; start += 5) {
        for (const length of [15, 60]) all.push([{ start, end: start + length, name: 'Pause' }]);
    }
    return all;
}

// Two cases in the table's shape where the window leaves a finished match out
// and what it keeps matters only around a pause. Go's own copies of them are in
// viewer_window_test.go.
const pauseCases = [
    {
        name: 'a fusensho with no start is walked past, and what is older is left out',
        now: '12:35',
        competitions: [{ id: 'c1', startTime: '09:00', slotMinutes: 10 }],
        matches: [
            { id: 'f1', competitionId: 'c1', status: 'completed', scheduledAt: '11:40', startedAt: '11:50', finishedAt: '12:00' },
            { id: 'f2', competitionId: 'c1', status: 'completed', scheduledAt: '11:50', startedAt: '12:10', finishedAt: '12:20' },
            { id: 'f3', competitionId: 'c1', status: 'completed', scheduledAt: '12:10', finishedAt: '12:30', decision: 'fusensho' },
            { id: 'w1', competitionId: 'c1', status: 'scheduled', scheduledAt: '13:00' },
        ],
        kept: ['f2', 'f3'],
    },
    {
        name: 'the match that ended a pause is kept behind another left over from the morning',
        now: '13:05',
        competitions: [{ id: 'c1', startTime: '09:00', slotMinutes: 10 }],
        matches: [
            { id: 'f1', competitionId: 'c1', status: 'completed', scheduledAt: '11:20', startedAt: '11:50', finishedAt: '12:00' },
            { id: 'f2', competitionId: 'c1', status: 'completed', scheduledAt: '11:30', startedAt: '12:40', finishedAt: '12:50', endedPause: true },
            { id: 'f3', competitionId: 'c1', status: 'completed', scheduledAt: '11:40', startedAt: '12:52', finishedAt: '13:02' },
            { id: 'w1', competitionId: 'c1', status: 'scheduled', scheduledAt: '13:00' },
        ],
        kept: ['f2', 'f3'],
    },
];

// changesPace: whether the pace over the window without `e` differs from the
// full one, with no pause or with one of `pauses`.
function changesPace(e, { full, windowed, now, pauses }) {
    const fewer = windowed.filter((x) => x !== e);
    return pauses.some((stops) => JSON.stringify(paceOf(fewer, now, stops)) !== JSON.stringify(paceOf(full, now, stops)));
}

describe('the window keeps the finished matches the pace reads (shared pace_finished_cases.json)', () => {
    it('has cases', () => {
        expect(table.cases.length).toBeGreaterThan(0);
    });

    [...table.cases, ...pauseCases].forEach((tc) => {
        it(tc.name, () => {
            const full = entriesOf(tc);
            const now = paceClockMinutes(tc.now);
            const kept = new Set(tc.kept);
            const finished = full.filter(isFinished);
            kept.forEach((id) => {
                expect(finished.some((e) => e.matchId === id), `${id} is a finished match`).toBe(true);
            });
            expect(keptFinished(full)).toEqual(kept);

            const windowed = full.filter((e) => !isFinished(e) || kept.has(e.matchId));
            const pauses = pausesAround(tc);
            pauses.forEach((stops) => {
                expect(paceOf(windowed, now, stops), JSON.stringify(stops)).toEqual(paceOf(full, now, stops));
            });

            // Fewer would not do: when the window leaves some finished match
            // out, the pace reads the oldest one it keeps, with no pause or
            // with one of them. One kept for the pause it ended may be older.
            if (kept.size > 0 && kept.size < finished.length) {
                const oldest = finished.sort(compareCourtQueue).find((e) => kept.has(e.matchId) && !e.endedPause);
                expect(changesPace(oldest, { full, windowed, now, pauses })).toBe(true);
            }
        });
    });

    it('a match kept for the pause it ended matters behind a later finish', () => {
        const tc = pauseCases[1];
        const full = entriesOf(tc);
        const windowed = full.filter((e) => !isFinished(e) || tc.kept.includes(e.matchId));
        const ended = full.find((e) => e.endedPause);
        expect(changesPace(ended, { full, windowed, now: paceClockMinutes(tc.now), pauses: pausesAround(tc) })).toBe(true);
    });
});

describe('the home shows the time the full data gives, on random days with a pause', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
    const upTo = (n) => Math.floor(rnd() * n);
    const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const stamp = (m) => stampOf('00:00') + Math.round(m * 60) * 1000;

    // One shiaijo's day of 30 matches in court order, up to 29 of them finished,
    // around one pause: late, early, out of a pause with and without the
    // operator's answer, closed without a bout, entered without a start.
    // `listable` is false for a "Winner of ..." match, which the home never lists.
    function randomDay() {
        const pause = { start: 660 + upTo(30), end: 0, name: 'Lunch' };
        pause.end = pause.start + 30 + upTo(31);
        const slotMinutes = 5 + upTo(8);
        const finished = upTo(30);
        const live = rnd() < 0.5;
        let plan = 540 + upTo(30);
        let t = plan + upTo(60) - 15;
        const entries = [];
        for (let i = 0; i < 30; i++) {
            if (plan >= pause.start && plan < pause.end) plan = pause.end;
            const e = {
                competitionId: 'c1', competitionStartTime: '09:00', matchId: `m${i}`, drawIndex: i,
                scheduledAt: clock(plan), slotMinutes, status: 'scheduled', barred: false, listable: rnd() > 0.15,
            };
            if (i > finished) e.barred = rnd() < 0.05;
            if (i < finished || (i === finished && live)) {
                t = Math.max(t, plan - upTo(40));
                const leftover = plan < pause.start && t >= pause.start;
                if (leftover && rnd() < 0.3) {
                    t += 15 + upTo(40);
                    e.endedPause = rnd() < 0.5;
                }
                e.startedAt = stamp(t);
                e.status = 'running';
            }
            if (i < finished) {
                e.status = 'completed';
                e.noBout = !e.endedPause && rnd() < 0.1;
                if (e.noBout || (!e.endedPause && rnd() < 0.1)) e.startedAt = 0;
                if (!e.noBout) t += 1 + rnd() * slotMinutes;
                e.modifiedAt = stamp(t);
            }
            entries.push(e);
            plan += slotMinutes + (rnd() < 0.1 ? 20 : 0);
        }
        return { entries, stops: [pause], now: Math.ceil(t) + upTo(30) };
    }

    // Rule 3: the first three waiting matches the board can list, with the ones
    // stepped over on the way; a barred one is left out.
    function windowOf(entries) {
        const finished = keptFinished(entries);
        const waiting = entries.filter((e) => e.status === 'scheduled' && !e.barred);
        const third = waiting.filter((e) => e.listable)[2];
        const last = third ? third.drawIndex : Infinity;
        return entries.filter((e) => e.status === 'running' || finished.has(e.matchId)
            || (e.status === 'scheduled' && !e.barred && e.drawIndex <= last));
    }

    it('for every match it can list', () => {
        let trimmed = 0;
        let ended = 0;
        for (let day = 0; day < 3000; day++) {
            const { entries, stops, now } = randomDay();
            const windowed = windowOf(entries);
            const listed = new Set(windowed.filter((e) => e.listable && e.status === 'scheduled').map((e) => e.matchId));
            const times = (list) => paceOf(list, now, stops).projections.filter((p) => listed.has(p.matchId));
            expect(times(windowed), `day ${day}`).toEqual(times(entries));
            if (windowed.length < entries.length) trimmed++;
            if (projectCourtPace(entries, { now, stops }).stops[0].over) ended++;
        }
        // The days say something: most are trimmed, and pauses end on many.
        expect(trimmed).toBeGreaterThan(2000);
        expect(ended).toBeGreaterThan(500);
    });
});
