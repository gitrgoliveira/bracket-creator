// The ONE owner of the court pace projection (decision D4).
// Pure functions, plus the one hook a screen reads them through
// (useCourtPaceLookup) and its clock (usePaceClock); no imports from admin_* modules.
//
// Free time in the plan makes up a delay (projectCourtPace): a match planned
// after an empty gap is late only by what the gap does not cover, so a shiaijo
// expected to be free by then shows it on time. An early shiaijo stays early
// across a gap, until it stands idle past its next match's plan.
//
// The pause rule (projectCourtPace), for one shiaijo and day. A STOP is a pause
// that holds the shiaijo and stops its matches (tournamentStops,
// calendar_rules.jsx). "Before" and "after" a stop go by the plan: a match
// planned at or after the stop's start comes after it.
//   - The matches before a stop are played first, then the stop runs for its
//     full length, then the rest. It begins at its planned start, or when the
//     matches and any stop before it are done if that is later (its shift).
//     Only that shift carries on past it. While a stop is still to come, a
//     running match ends no sooner than its start plus its length.
//   - A stop is over once a match after it has begun at or after its start, or
//     once a match before it has, with the operator's answer that the pause is
//     over (endedPause). A stop that is over is ignored, and so is every
//     earlier one. How that match ended does not matter, but a kiken, fusenpai
//     or fusensho of a match that was never started (noBout) began nothing.
//   - After a stop that is over, how late the shiaijo runs is read from the
//     matches after it alone: a match left over from before it is no delay.
//   - With no stops, none of this applies.

import { skipBreaks, tournamentStops } from './calendar_rules.jsx';
import {
    compareCourtQueue,
    courtQueueEntriesOf,
    courtQueueKey,
    queueStartRank,
} from './court_queue.jsx';
import { serverNowMs } from './server_clock.jsx';
import { isTeamDefaultWinDecision } from './team_default_credit.jsx';

export const PACE_SHOW_THRESHOLD_MINUTES = 5;

// PACE_TICK_MS: how often a screen showing projected times reads the clock again.
export const PACE_TICK_MS = 60000;

// paceClockMinutes: "HH:MM" to minutes of day, or null when invalid.
export function paceClockMinutes(hhmm) {
    const rank = queueStartRank(hhmm);
    return rank === Infinity ? null : rank;
}

// formatPaceClock: minutes of day to zero-padded "HH:MM" (rounded to nearest minute, wraps past 24h).
export function formatPaceClock(minutes) {
    if (typeof minutes !== 'number' || !Number.isFinite(minutes)) {
        return "";
    }
    const rounded = Math.round(minutes);
    const mod = ((rounded % 1440) + 1440) % 1440;
    const h = Math.floor(mod / 60);
    const m = mod % 60;
    const hh = String(h).padStart(2, '0');
    const mm = String(m).padStart(2, '0');
    return `${hh}:${mm}`;
}

// stampMinutesOfDay: local minutes of day of an epoch-ms stamp, or null for 0/missing/non-finite.
export function stampMinutesOfDay(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) {
        return null;
    }
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) {
        return null;
    }
    return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

// offPlan: whether a projected time is far enough from the planned one to be
// shown, both in minutes of day and judged on the whole minutes a reader sees.
export function offPlan(plannedMinutes, projectedMinutes) {
    return Math.abs(Math.round(projectedMinutes) - plannedMinutes) >= PACE_SHOW_THRESHOLD_MINUTES;
}

// paceDisplay: formats display text, ariaLabel and projected flag.
// When projected start differs from plan by 5 minutes or more, projected time is shown alone as "~HH:MM".
export function paceDisplay(scheduledAt, projectedMinutes) {
    const textDefault = scheduledAt || "";
    if (typeof projectedMinutes !== 'number' || !Number.isFinite(projectedMinutes)) {
        return { text: textDefault, ariaLabel: textDefault, projected: false };
    }
    const planned = paceClockMinutes(scheduledAt);
    if (planned === null) {
        return { text: textDefault, ariaLabel: textDefault, projected: false };
    }
    if (offPlan(planned, projectedMinutes)) {
        const timeStr = formatPaceClock(projectedMinutes);
        return {
            text: `~${timeStr}`,
            ariaLabel: `about ${timeStr}`,
            projected: true,
        };
    }
    return { text: textDefault, ariaLabel: textDefault, projected: false };
}

// paceKey: lookup key for competitionId and matchId.
export function paceKey(competitionId, matchId) {
    return `${competitionId || ""}\u0000${matchId || ""}`;
}

// paceClockNow: the ONE reading of the clock a pace lookup takes, as local
// minutes of day plus today's date in the canonical DD-MM-YYYY (the format a
// competition's own `date` carries, which courtPaceLookup compares it with).
// It reads the SERVER's time, the frame the finish stamps (modifiedAt) are in,
// so a device whose own clock is off projects the same times as every other.
export function paceClockNow(d = new Date(serverNowMs())) {
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return { now: d.getHours() * 60 + d.getMinutes(), today: `${dd}-${mm}-${d.getFullYear()}` };
}

// paceDisplayOf: the projected-time display of one match, or null when the
// lookup is absent or holds nothing for it.
export function paceDisplayOf(lookup, competitionId, matchId) {
    return lookup?.byMatch?.get(paceKey(competitionId, matchId))?.display || null;
}

// PaceTime: the projected time as a marked span when the display is projected,
// otherwise `fallback` (the planned time). Extra props land on the span. The
// spoken "about HH:MM" is an sr-only span beside the hidden "~HH:MM": a plain
// span may not be named, so an aria-label on it is ignored by screen readers.
export function PaceTime({ display, fallback = null, ...rest }) {
    return display?.projected ? (
        <span className="pace-projected" {...rest}>
            <span aria-hidden="true">{display.text}</span>
            <span className="sr-only">{display.ariaLabel}</span>
        </span>
    ) : fallback;
}

// PlanAndEstimate: both times of a match on the operators' lists (Upcoming on
// the court console, the Scores tab, the Tournament schedule rows), such as
// "13:00 ~13:20": the planned time as the host draws it (`children`), then the
// projected one when there is one. The plan comes first and stays the one that
// is edited, sorted by and saved.
export function PlanAndEstimate({ display, children }) {
    return <>{children}{display?.projected && <> <PaceTime display={display} /></>}</>;
}

// usePaceClock: paceClockNow, read on every render and again on the pace tick,
// so what a screen works out from it moves on with the clock between pushes.
export function usePaceClock() {
    const [, setTick] = React.useState(0);
    React.useEffect(() => {
        const id = setInterval(() => setTick((t) => t + 1), PACE_TICK_MS);
        return () => clearInterval(id);
    }, []);
    return paceClockNow();
}

// useCourtPaceLookup: courtPaceLookup over `competitions` and the pauses of
// `tournament`, worked out again when the pace clock's minute or day moves on.
export function useCourtPaceLookup(competitions, tournament) {
    const { now, today } = usePaceClock();
    return React.useMemo(
        () => courtPaceLookup(competitions, { now, today, tournament }),
        [competitions, tournament, now, today]
    );
}

// latestOf: the latest of the given minutes, null and undefined ones left out;
// null when none is left.
function latestOf(...minutes) {
    const known = minutes.filter((v) => v !== null && v !== undefined);
    return known.length > 0 ? Math.max(...known) : null;
}

// lastOf: the last item of a list, undefined for an empty one.
const lastOf = (list) => list[list.length - 1];

// beganAt: when a running or finished match began, in minutes of day, or null
// when nothing says so. A running match with no start of its own (an old file)
// is read as begun at its plan; a finished one with none had its result entered
// without being started, so it began one length before that.
function beganAt(m) {
    if (m.startedAt !== null) return m.startedAt;
    if (m.entry.status === 'running') return m.planned;
    if (m.entry.noBout || m.finish === null) return null;
    return m.finish - (m.slot ?? 0);
}

// endsStop: whether a running or finished match says that `stop` is over (see
// the header). An answer counts only with the start it was given for.
function endsStop(m, stop) {
    if (m.planned === null) return false;
    if (m.planned < stop.start) {
        return m.entry.endedPause === true && m.startedAt !== null && m.startedAt >= stop.start;
    }
    // A result entered without a start, at or after the match's own plan.
    if (m.startedAt === null && !m.entry.noBout && m.finish !== null && m.finish >= m.planned) return true;
    const began = beganAt(m);
    return began !== null && began >= stop.start;
}

// stopAfterIsOver: whether the stop that follows a match planned at
// `plannedMinutes` is already over, from the stops projectCourtPace returns.
export function stopAfterIsOver(stops, plannedMinutes) {
    return (stops || []).find((s) => s.start > plannedMinutes)?.over === true;
}

// projectCourtPace: projects waiting match starts for ONE court-day.
// entries: every match of the court-day (any status), in the court_queue entry
//   shape, or any plain object with the fields read here: status, scheduledAt,
//   barred, the queue order's keys (compareCourtQueue), modifiedAt (the last
//   write; a finished match's finish) and startedAt (both ms), endedPause and
//   noBout (see the header).
// now: current minutes of day.
// slotOf: returns slot in minutes for an entry (defaults to reading entry.slotMinutes).
// stops: the court-day's stops as { start, end, name }, in order (tournamentStops).
// Returns:
//   drift, the minutes the court runs late (negative: early) before any free
//     time in the plan makes them up, with the completedDrift and idleDrift it
//     comes from;
//   projections, one { entry, plannedMinutes, projectedMinutes } per waiting match;
//   running, one { entry, endMinutes } per running match: when it is expected
//     to end, never before now, null without a plan or a slot;
//   stops, each with `over`, and while it is not over its expectedStart and
//     expectedEnd and lastFinish, the finish it is counted from (null: none);
//   stopInPlay, the last of those not over whose planned start has come, or null.
export function projectCourtPace(entries, { now, slotOf, stops = [] } = {}) {
    if (!entries || !Array.isArray(entries)) {
        return { drift: 0, completedDrift: null, idleDrift: null, projections: [], running: [], stops: [], stopInPlay: null };
    }

    const clock = Number.isFinite(now) ? now : null;
    const getSlot = typeof slotOf === 'function'
        ? slotOf
        : (e => e?.slotMinutes);

    // One match as the rule reads it, every time in minutes of day.
    const read = (entry) => {
        const slot = getSlot(entry);
        return {
            entry,
            planned: paceClockMinutes(entry.scheduledAt),
            slot: Number.isFinite(slot) && slot > 0 ? slot : null,
            startedAt: stampMinutesOfDay(entry.startedAt),
            finish: stampMinutesOfDay(entry.modifiedAt),
        };
    };

    const waiting = [];
    const completed = [];
    const running = [];

    for (const e of [...entries].sort(compareCourtQueue)) {
        if (e.status === 'running') {
            running.push(read(e));
        } else if (e.status === 'scheduled') {
            // A barred match is never played (the console skips it and the
            // operator records its fusensho), so it takes no place in the
            // pace: it keeps its plan and moves no other match.
            if (!e.barred) waiting.push(read(e));
        } else {
            completed.push(read(e));
        }
    }

    const begun = [...running, ...completed];
    const overIndex = stops.reduce((last, stop, i) => (begun.some((m) => endsStop(m, stop)) ? i : last), -1);
    const overStop = overIndex >= 0 ? stops[overIndex] : null;
    const pending = stops.slice(overIndex + 1);
    const nextStop = pending[0] || null;
    const timed = (m) => m.planned !== null && m.slot !== null;

    // A match closed before its own planned start (a fusensho or kiken recorded
    // ahead of its slot) says nothing about the court's pace.
    const finishedInTurn = completed.filter((m) => timed(m) && m.finish !== null && m.finish >= m.planned);

    // After a stop that is over, a match begun more than the stop's own length
    // ahead of its plan, or one planned after the next stop, was taken out of
    // its turn: it says nothing about how late the court runs.
    const inTurnAfterStop = (m, at) => m.planned >= overStop.start && (at >= m.planned
        || (at >= m.planned - (overStop.end - overStop.start) && !(nextStop && m.planned >= nextStop.start)));

    // Completed drift: finish stamp minus planned end of the LAST match by
    // court-queue keys (scheduledAt, competition start time, competition id,
    // draw index; NOT newest modifiedAt) that says something about the pace.
    const paceMatches = overStop
        ? completed.filter((m) => timed(m) && !m.entry.noBout && m.finish !== null && inTurnAfterStop(m, m.finish))
        : finishedInTurn;
    const lastCompleted = lastOf(paceMatches);
    const completedDrift = lastCompleted
        ? lastCompleted.finish - (lastCompleted.planned + lastCompleted.slot)
        : null;

    // With none finished since a stop that is over, the running match says how
    // late the court started again.
    const lastRunning = overStop && !lastCompleted
        ? lastOf(running.filter((m) => timed(m) && inTurnAfterStop(m, beganAt(m))))
        : null;
    const runningDrift = lastRunning ? beganAt(lastRunning) - lastRunning.planned : null;

    // Idle drift:
    // ONLY when no bout is running on the court: now minus first waiting match scheduledAt,
    // counted only when positive. A stop to come is no delay, so a plan inside
    // one counts from its end; nor is a match left over from before a stop that
    // is over.
    let idleDrift = null;
    if (running.length === 0 && clock !== null) {
        const first = waiting.find((m) => m.planned !== null && (!overStop || m.planned >= overStop.start));
        const from = first ? skipBreaks(first.planned, pending) : null;
        if (from !== null && clock > from) idleDrift = clock - from;
    }

    // D is the larger of those that exist; with none, 0.
    const drift = latestOf(completedDrift, runningDrift, idleDrift) ?? 0;

    // The plan's busy time: the matches still waiting. A finished one takes no
    // more of it, and the next match already waits for a running one.
    const busy = waiting
        .filter(timed)
        .sort((a, b) => a.planned - b.planned);

    // The free minutes the plan leaves from `from` to `until`, minutes of the day.
    const freeTime = (from, until) => {
        let busyTo = from;
        let free = 0;
        for (const m of busy) {
            if (m.planned >= until) break;
            free += Math.max(0, m.planned - busyTo);
            busyTo = Math.max(busyTo, m.planned + m.slot);
        }
        return free + Math.max(0, until - busyTo);
    };

    // How late (negative: early) the shiaijo runs, and the planned minute that
    // was measured at. The idle time of D needs no place here (no match starts
    // before now, and each waits for the one ahead of it), but standing idle
    // past the next plan ends any head start.
    const measured = lastCompleted || lastRunning;
    let late = completedDrift ?? runningDrift ?? 0;
    if (idleDrift !== null) late = Math.max(0, late);
    let lateFrom = measured ? measured.planned + measured.slot : 0;
    // How late a match planned at `planned` is by that: free time makes up a
    // delay, and an early shiaijo stays early.
    const lateAt = (planned) => late > 0 ? Math.max(0, late - freeTime(lateFrom, planned)) : late;

    // Running bout expected end: its plan + the delay still on it + slot, or its
    // start + slot for one played out of its place around a stop, whose plan says
    // nothing. While a stop is still to come, an in-place running match ends no
    // sooner than its own start + slot so a late start does not sit before now.
    // With several running bouts, the next match waits for the latest.
    const expectedEnd = (m) => {
        if (!timed(m)) return null;
        const began = beganAt(m);
        const outOfPlace = (nextStop && m.planned >= nextStop.start)
            || (overStop && (m.planned < overStop.start ? began >= overStop.start : !inTurnAfterStop(m, began)));
        if (outOfPlace) return began + m.slot;
        const inPlace = m.planned + lateAt(m.planned);
        return (nextStop ? Math.max(inPlace, began) : inPlace) + m.slot;
    };
    const runningEnds = running.map(expectedEnd);
    const latestRunningEnd = latestOf(...runningEnds);

    // The finish a stop to come is counted from: the last match before it that
    // the pace reads, or one from after it that began before it, if later.
    const lastFinishBefore = (stop) => latestOf(
        lastOf(finishedInTurn.filter((m) => m.planned < stop.start))?.finish,
        ...completed
            .filter((m) => m.planned !== null && m.planned >= stop.start && beganAt(m) !== null && beganAt(m) < stop.start)
            .map((m) => m.finish),
    );

    // Projected start of each waiting match = scheduledAt + the delay still on
    // it, clamped:
    // never before now;
    // never before a running bout's expected end;
    // never before the previous waiting match's projected start plus ONE slot (the previous match's own slot);
    // and, after a stop to come, never before its expected end, and as late as the stop is.
    let prevProjectedEnd = null;
    let resumeAt = null;
    const projections = [];
    const expectedStops = [];

    const passStop = (stop) => {
        const lastFinish = lastFinishBefore(stop);
        const lastEnd = running.length > 0
            ? latestOf(prevProjectedEnd, latestRunningEnd, clock)
            : prevProjectedEnd;
        const shift = Math.max(0, (latestOf(lastEnd, lastFinish, resumeAt) ?? stop.start) - stop.start);
        late = shift;
        lateFrom = stop.end;
        resumeAt = stop.end + shift;
        expectedStops.push({ ...stop, over: false, expectedStart: stop.start + shift, expectedEnd: resumeAt, lastFinish });
    };

    for (const m of waiting) {
        if (!timed(m)) {
            projections.push({ entry: m.entry, plannedMinutes: m.planned, projectedMinutes: null });
            continue;
        }

        while (expectedStops.length < pending.length && m.planned >= pending[expectedStops.length].start) {
            passStop(pending[expectedStops.length]);
        }

        const projected = latestOf(m.planned + lateAt(m.planned), resumeAt, clock, latestRunningEnd, prevProjectedEnd);
        projections.push({ entry: m.entry, plannedMinutes: m.planned, projectedMinutes: projected });
        prevProjectedEnd = projected + m.slot;
    }
    // The stops no waiting match comes after.
    while (expectedStops.length < pending.length) passStop(pending[expectedStops.length]);

    return {
        drift,
        completedDrift,
        idleDrift,
        projections,
        running: running.map((m, i) => ({
            entry: m.entry,
            endMinutes: runningEnds[i] === null ? null : latestOf(runningEnds[i], clock),
        })),
        stops: [
            ...stops.slice(0, overIndex + 1).map((stop) => ({ ...stop, over: true })),
            ...expectedStops,
        ],
        stopInPlay: clock === null ? null : lastOf(expectedStops.filter((stop) => stop.start <= clock)) || null,
    };
}

// courtPaceEntriesOf: maps an array of competitions to courtQueueEntriesOf entries stamped with slotMinutes (pool slot for pools, knockout slot for bracket)
// and with what the pace reads of each match: its finish and start stamps, the
// operator's answer that a pause was over, and whether its result came with no bout.
export function courtPaceEntriesOf(competitions) {
    if (!competitions || !Array.isArray(competitions)) return [];
    const all = [];
    for (const comp of competitions) {
        const poolSlot = comp?.slotMinutes !== undefined
            ? comp.slotMinutes
            : comp?.config?.slotMinutes;
        const koSlot = comp?.knockoutSlotMinutes ?? comp?.config?.knockoutSlotMinutes ?? poolSlot;
        const poolLen = (comp?.poolMatches || []).length;
        const entries = courtQueueEntriesOf(comp);
        for (const e of entries) {
            const slot = e.drawIndex >= poolLen ? koSlot : poolSlot;
            const { modifiedAt, startedAt, endedPause, decision } = e.match;
            all.push({
                ...e,
                slotMinutes: slot,
                modifiedAt,
                startedAt,
                endedPause: endedPause === true,
                noBout: !startedAt && isTeamDefaultWinDecision(decision),
            });
        }
    }
    return all;
}

// projectCourtDays: projects every court-day of `entries` that is today's or
// undated (another day's schedule is not today's pace: it keeps the plan), each
// with the stops `tournament` puts on it. Entries are projectCourtPace's, each
// with its date and court. Returns a Map from courtQueueKey(date, court) to
// that court-day's projectCourtPace answer. The match screens ask it through
// courtPaceLookup and the calendars through expectedFinishes (calendar_pace.jsx).
export function projectCourtDays(entries, { now, today, tournament, slotOf } = {}) {
    const todayStr = (today || "").trim();
    const groups = new Map();
    for (const e of entries || []) {
        const court = (e.court || "").trim();
        const date = (e.date || "").trim();
        if (!court || (date !== "" && date !== todayStr)) continue;
        const key = courtQueueKey(date, court);
        const group = groups.get(key);
        if (group) group.entries.push(e);
        else groups.set(key, { date, court, entries: [e] });
    }

    const paces = new Map();
    for (const [key, group] of groups) {
        const stops = tournamentStops(tournament, group.date, group.court);
        paces.set(key, projectCourtPace(group.entries, { now, slotOf, stops }));
    }
    return paces;
}

// courtPaceLookup: projects today's court-days of `competitions` around the
// pauses of `tournament` and returns { byMatch, driftByCourtDay, nextByCourtDay,
// paceByCourtDay }: byMatch maps paceKey(competitionId, matchId) to
// { plannedMinutes, projectedMinutes, display } for every waiting match of a
// projected court-day; the others map courtQueueKey(date, court).
// driftByCourtDay is how many minutes the court-day's next match is expected
// after its plan (negative: before it), or D when no next match has a
// projected time. paceByCourtDay is the whole projectCourtPace answer.
export function courtPaceLookup(competitions, { now, today, tournament, fallbackSlot } = {}) {
    const byMatch = new Map();
    const driftByCourtDay = new Map();
    // The first waiting match's display per court-day, null when it cannot be
    // projected (the organiser's Court pace panel reads it).
    const nextByCourtDay = new Map();

    // A competition with no slot of its own takes `fallbackSlot` when given.
    const slotOf = (e) => (typeof e.slotMinutes === 'number' && e.slotMinutes > 0) ? e.slotMinutes : fallbackSlot;

    const paceByCourtDay = projectCourtDays(courtPaceEntriesOf(competitions), { now, today, tournament, slotOf });
    for (const [key, pace] of paceByCourtDay) {
        const first = pace.projections[0];
        const projected = typeof first?.projectedMinutes === 'number';
        driftByCourtDay.set(key, projected ? first.projectedMinutes - first.plannedMinutes : pace.drift);
        nextByCourtDay.set(key, projected ? paceDisplay(first.entry.scheduledAt, first.projectedMinutes) : null);

        for (const p of pace.projections) {
            byMatch.set(paceKey(p.entry.competitionId, p.entry.matchId), {
                plannedMinutes: p.plannedMinutes,
                projectedMinutes: p.projectedMinutes,
                display: paceDisplay(p.entry.scheduledAt, p.projectedMinutes),
            });
        }
    }

    return { byMatch, driftByCourtDay, nextByCourtDay, paceByCourtDay };
}
