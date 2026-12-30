// calendar_pace.jsx: when each competition on a calendar is now expected to
// finish (bc-late). Both calendars, the organiser's and the public one, carry
// today's matches as `pace` ({ date, rows }, engine.NewCalendarPace, its shape
// pinned by internal/engine/testdata/calendar_pace_rows.json). The rule is
// court_pace.jsx's, asked here as the match screens ask it and with the same
// stops (tournamentStops), so a competition's finish never disagrees with the
// "~" time of its last match. Nothing here is stored: the plan stays the plan.

import { placementSpan } from './calendar_layout.jsx';
import { offPlan, projectCourtDays, usePaceClock } from './court_pace.jsx';

// matchEnds: when each match of `rows` still to be finished is expected to end,
// as { row, end }. A barred match, and one with no planned time or no length,
// is expected at no time and is left out.
function matchEnds(rows, { date, now, tournament }) {
  const ends = [];
  const entries = rows.map((row) => ({ ...row, date }));
  for (const court of projectCourtDays(entries, { now, today: date, tournament }).values()) {
    for (const { entry, endMinutes } of court.running) {
      if (endMinutes !== null) ends.push({ row: entry, end: endMinutes });
    }
    for (const { entry, projectedMinutes } of court.projections) {
      if (projectedMinutes !== null) ends.push({ row: entry, end: projectedMinutes + entry.slotMinutes });
    }
  }
  return ends;
}

/**
 * The competitions of `calendar` now expected to finish 5 minutes or more off
 * their plan (offPlan), as a Map from competition id to { planned, expected,
 * late }: the planned and the expected finish in whole minutes of the day (past
 * 1440 after midnight), and whether the expected one is the later. The expected
 * finish is the latest end of the matches the competition still has to finish,
 * on any shiaijo. `clock` is paceClockNow's { now, today }.
 *
 * A competition missing from the Map shows its plan alone: on time, finished,
 * not drawn, hidden from this audience, or on another day. The Map is empty
 * when the calendar carries no rows or those of another day (a page left open
 * past midnight).
 */
export function expectedFinishes(calendar, tournament, { now, today }) {
  const finishes = new Map();
  const pace = calendar?.pace;
  if (!pace || pace.date !== today) return finishes;

  // The match screens do not hold a knockout match still waiting for its pools
  // (`preview`), so the others are projected without those, as there. A second
  // pass with every match is read for the waiting ones alone.
  const at = { date: pace.date, now, tournament };
  const ends = [
    ...matchEnds(pace.rows.filter((row) => !row.preview), at),
    ...matchEnds(pace.rows, at).filter(({ row }) => row.preview),
  ];
  const lastEnd = new Map();
  for (const { row, end } of ends) {
    lastEnd.set(row.competitionId, Math.max(end, lastEnd.get(row.competitionId) ?? end));
  }

  for (const { id, placement } of calendar.competitions || []) {
    const planned = placementSpan(placement).end;
    const end = lastEnd.get(id);
    if (planned === undefined || end === undefined || !offPlan(planned, end)) continue;
    const expected = Math.round(end);
    finishes.set(id, { planned, expected, late: expected > planned });
  }
  return finishes;
}

/**
 * expectedFinishes on the pace clock, so a finish moves on by itself between
 * reads. `saved` says the calendar is the copy this tablet stored, not a server
 * answer: it is only to look at, and nothing is expected of it.
 */
export function useExpectedFinishes(calendar, tournament, { saved = false } = {}) {
  const { now, today } = usePaceClock();
  return React.useMemo(
    () => expectedFinishes(saved ? null : calendar, tournament, { now, today }),
    [calendar, tournament, saved, now, today]
  );
}
