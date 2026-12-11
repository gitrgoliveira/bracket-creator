// The finished matches the viewer window keeps for the home's pace estimate
// (engine.ViewerWindow rule 5), pinned by the case table the Go test reads
// too: projectCourtPace over a court's full list must give the same drift and
// projections as over the list without the finished matches the window
// leaves out, and the oldest finished match it keeps must matter.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectCourtPace, paceClockMinutes } from '../court_pace.jsx';
import { compareCourtQueue } from '../court_queue.jsx';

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
            match: { id: m.id, status: m.status, scheduledAt: m.scheduledAt, modifiedAt: stampOf(m.finishedAt) },
        };
    });
}

const isFinished = (e) => e.status !== 'running' && e.status !== 'scheduled';

function paceOf(entries, now) {
    const pace = projectCourtPace(entries, { now: paceClockMinutes(now) });
    return {
        drift: pace.drift,
        completedDrift: pace.completedDrift,
        idleDrift: pace.idleDrift,
        projections: pace.projections.map((p) => ({
            matchId: p.entry.matchId,
            plannedMinutes: p.plannedMinutes,
            projectedMinutes: p.projectedMinutes,
        })),
    };
}

describe('the window keeps the finished matches the pace reads (shared pace_finished_cases.json)', () => {
    it('has cases', () => {
        expect(table.cases.length).toBeGreaterThan(0);
    });

    table.cases.forEach((tc) => {
        it(tc.name, () => {
            const full = entriesOf(tc);
            const kept = new Set(tc.kept);
            const finished = full.filter(isFinished);
            kept.forEach((id) => {
                expect(finished.some((e) => e.matchId === id), `${id} is a finished match`).toBe(true);
            });

            const windowed = full.filter((e) => !isFinished(e) || kept.has(e.matchId));
            expect(paceOf(windowed, tc.now)).toEqual(paceOf(full, tc.now));

            // Fewer would not do: when the window leaves some finished match
            // out, the oldest one it keeps is the one the pace reads.
            if (kept.size > 0 && kept.size < finished.length) {
                const ordered = [...finished].sort(compareCourtQueue).filter((e) => kept.has(e.matchId));
                const oldest = ordered[0].matchId;
                const fewer = windowed.filter((e) => e.matchId !== oldest);
                expect(paceOf(fewer, tc.now).completedDrift).not.toEqual(paceOf(full, tc.now).completedDrift);
            }
        });
    });
});
