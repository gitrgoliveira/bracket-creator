// calendar_rules.jsx: Browser ports of Go scheduling rules.
// Pinned to internal/engine/testdata/calendar_rule_cases.json.
// Go owners:
//   internal/engine:
//     - skipBreaks, dayClock.skip, dayClock.firstOpen (scheduler_slots.go)
//     - replayCourt (schedule.go)
//     - pastMidnight, Overlaps (calendar.go)
//     - ParseClockTime, ParseDurationMinutes (scheduler_slots.go)
//   internal/state:
//     - ParseClockMinutes, FormatClockHHMM (court_floor.go)
//     - pauseDayIndex (DayIndex, models.go)
//     - Tournament.PauseHolds (models.go): pauseCourts in pause_rules.jsx
//
// A pause window is { start, end, courts? } in minutes since midnight. With no
// courts it holds every shiaijo; with a list it holds the shiaijo listed (an
// empty list holds none), as the calendar's breaks carry them.

import { blockMinutes, parseClock } from './pause_rules.jsx';

export { blockMinutes };

/**
 * Strict parser for 24-hour "HH:MM" or "H:MM" clock string without trimming.
 * Returns minutes since midnight (0..1439) or null when invalid.
 */
export function parseClockTime(s) {
  return typeof s === 'string' && s === s.trim() ? parseClock(s) : null;
}

/**
 * Formats minutes since midnight as "HH:MM".
 * Negative numbers become 00:00. Does not wrap at 24h.
 */
export function formatClockHHMM(mins) {
  let m = mins;
  if (typeof m !== 'number' || m < 0) {
    m = 0;
  }
  const h = Math.floor(m / 60);
  const min = Math.floor(m % 60);
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

/**
 * Reports whether endMins is after midnight (greater than 1440 minutes).
 */
export function pastMidnight(endMins) {
  return endMins > 24 * 60;
}

/**
 * The day a pause's day is compared with for a competition dated date, as
 * Go's state.DayIndex: the 1-based position of the trimmed date in days, 1 for
 * an empty date or an undated tournament (no days), 0 for a date not in days.
 */
export function pauseDayIndex(days, date) {
  const dayList = Array.isArray(days) ? days : [];
  const dStr = typeof date === 'string' ? date.trim() : '';
  if (dStr === '' || dayList.length === 0) return 1;
  return dayList.indexOf(dStr) + 1;
}

/** Whether pause window b holds shiaijo court (see the header). */
export function windowHolds(b, court) {
  return !Array.isArray(b.courts) || b.courts.includes(court);
}

/**
 * Pushes time t past any pause window it falls inside until a fixed point is
 * reached: the first time at or after t that no window holds. With court, only
 * the windows that hold that shiaijo count (Go's dayClock.skip); without, every
 * window does.
 */
export function skipBreaks(t, breaks, court) {
  if (!Array.isArray(breaks) || breaks.length === 0) {
    return t;
  }
  const held = court === undefined ? breaks : breaks.filter((b) => windowHolds(b, court));
  let cur = t;
  while (true) {
    let moved = false;
    for (const b of held) {
      if (cur >= b.start && cur < b.end) {
        cur = b.end;
        moved = true;
        break;
      }
    }
    if (!moved) {
      return cur;
    }
  }
}

/**
 * The first time at or after t that at least one of courts is open: the
 * earliest of skipBreaks on each. With no shiaijo, the time an unnamed one
 * opens, which only the windows for every shiaijo hold. Go's dayClock.firstOpen.
 */
export function firstOpen(t, breaks, courts) {
  const list = Array.isArray(courts) ? courts : [];
  if (list.length === 0) return skipBreaks(t, breaks, '');
  return Math.min(...list.map((court) => skipBreaks(t, breaks, court)));
}

/**
 * Simulates a single court's match execution starting at start,
 * advancing past break windows via skipBreaks, and buffering match time.
 * Returns { end, duration } where duration is unrounded buffered minutes.
 */
export function replayCourt(start, recipe, breaks) {
  const runs = (recipe && Array.isArray(recipe.runs)) ? recipe.runs : [];
  const bufferPct = (recipe && typeof recipe.bufferPct === 'number') ? recipe.bufferPct : 0;
  const breakList = Array.isArray(breaks) ? breaks : [];

  let cur = start;
  let matchMin = 0;

  for (const run of runs) {
    const count = (run && typeof run.count === 'number') ? run.count : 0;
    const minutes = (run && typeof run.minutes === 'number') ? run.minutes : 0;
    if (count <= 0) continue;

    for (let i = 0; i < count; i++) {
      cur = skipBreaks(cur, breakList);
      cur += minutes;
    }
    matchMin += count * minutes;
  }

  const raw = cur - start;
  const fixedOverhead = raw - matchMin;
  let multiplier = 1.0;
  if (bufferPct > 0) {
    multiplier += bufferPct / 100.0;
  }
  const buffered = fixedOverhead + matchMin * multiplier;
  const end = start + Math.round(buffered);

  return { end, duration: buffered };
}

/**
 * Reports whether two half-open windows {start, end} in minutes overlap.
 */
export function overlaps(a, b) {
  if (!a || !b) return false;
  if (a.start >= a.end || b.start >= b.end) {
    return false;
  }
  return a.start < b.end && b.start < a.end;
}
