// pause_rules.jsx: the rules of the tournament's pauses: their lengths, their
// status sentences and when two are the same. The form is pause_dialog.jsx.
// Pinned to internal/engine/testdata/block_duration_cases.json and scheduler_slots.go.

import { andList } from './list_phrase.jsx';

export const MAX_PAUSES = 20;

/**
 * Converts a Go-style duration string ("30m", "1h", "1h30m", etc.) to whole minutes.
 * Returns 0 for empty or unparseable duration strings.
 * Matches Go's parseDurationMinutes in internal/engine/scheduler_slots.go.
 */
export function blockMinutes(text) {
  if (typeof text !== 'string' || text === '') return 0;

  // Match Go time.ParseDuration: optional sign, then sequences of number+unit.
  // Leading/trailing whitespace or invalid unit makes it invalid.
  const fullMatch = /^([+-])?(?:(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|ms|s|m|h))+$/.test(text);
  if (!fullMatch) return 0;

  const sign = text.startsWith('-') ? -1 : 1;
  const unitSeconds = {
    h: 3600,
    m: 60,
    s: 1,
    ms: 0.001,
    us: 0.000001,
    'µs': 0.000001,
    ns: 0.000000001,
  };

  const partRegex = /(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|ms|s|m|h)/g;
  let match;
  let totalSeconds = 0;
  while ((match = partRegex.exec(text)) !== null) {
    const val = parseFloat(match[1]);
    const unit = match[2];
    totalSeconds += val * unitSeconds[unit];
  }
  totalSeconds *= sign;
  if (totalSeconds <= 0) return 0;
  return Math.round(totalSeconds / 60);
}

/**
 * Parses "HH:MM" (or "H:MM") clock into minutes since midnight (0-1439).
 * Returns null if invalid or empty.
 */
export function parseClock(str) {
  if (typeof str !== 'string') return null;
  const m = str.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/**
 * Formats minutes since midnight into "HH:MM".
 */
export function formatClock(minutes) {
  const norm = ((minutes % 1440) + 1440) % 1440;
  const h = Math.floor(norm / 60);
  const m = norm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * Whether the schedule works around this pause: its "Matches stop for this
 * pause" box is ticked. A pause saved before the box existed carries no
 * matchesGoOn and stops matches. The browser's one owner of the question,
 * mirroring Go's state.Pause.StopsMatches.
 */
export function pauseStopsMatches(pause) {
  return pause?.matchesGoOn !== true;
}

/**
 * The shiaijo of the tournament's (courts) that a pause holds, in the
 * tournament's order: every one for a pause with no list, otherwise those it
 * names that the tournament still has, so a pause naming only shiaijo that are
 * gone holds none. The browser's copy of Go's state.Tournament.PauseHolds.
 * Whether its matches stop is pauseStopsMatches' question, not this one's.
 */
export function pauseCourts(pause, courts) {
  const all = Array.isArray(courts) ? courts : [];
  const named = Array.isArray(pause?.courts) ? pause.courts : [];
  if (named.length === 0) return [...all];
  return all.filter((court) => named.includes(court));
}

/**
 * The words that say a pause holds only some of a competition's shiaijo
 * (`own`, in the competition's order): " (Shiaijo B only)", or " (Shiaijo A
 * and C only)". Nothing when it holds all of them, or none (a pause on none of
 * them is not listed beside the competition at all). Reads the pause's own
 * list, or a draft estimate break's, whose list names the competition's
 * shiaijo it holds.
 */
export function onlyOnShiaijo(pause, own) {
  const ownCourts = Array.isArray(own) ? own : [];
  const on = pauseCourts(pause, ownCourts);
  return on.length > 0 && on.length < ownCourts.length ? ` (Shiaijo ${andList(on)} only)` : '';
}

/**
 * A pause as it is stored: trimmed text, its day (0 for every day),
 * matchesGoOn only when the box is unticked (absent stops matches), and its
 * shiaijo sorted, only when it names some (absent is every shiaijo).
 */
export function normalizePause(p) {
  const courts = Array.isArray(p?.courts) ? [...p.courts].sort() : [];
  return {
    name: (p?.name || '').trim(),
    start: (p?.start || '').trim(),
    length: (p?.length || '').trim(),
    day: Number.isInteger(p?.day) ? p.day : 0,
    ...(pauseStopsMatches(p) ? {} : { matchesGoOn: true }),
    ...(courts.length ? { courts } : {}),
  };
}

/**
 * Whether two pauses are equal in every field, the order of their shiaijo
 * aside, as Go's state.Pause.Equal. A pause has no id.
 */
export function samePause(a, b) {
  return JSON.stringify(normalizePause(a)) === JSON.stringify(normalizePause(b));
}

const WILL_NOT_STOP = 'Matches will not stop for this pause';

/**
 * Computes status explanation for a pause row.
 */
export function computePauseRowStatus(pause, index, allPauses, durationDays = 1) {
  const day = pause.day ?? 0;
  const daysCount = durationDays > 0 ? durationDays : 1;

  if (day > daysCount) {
    return {
      type: 'invalid_day',
      text: `${WILL_NOT_STOP}: the tournament no longer has Day ${day}.`,
      warn: true,
    };
  }

  const startMin = parseClock(pause.start);
  if (startMin === null) {
    return {
      type: 'missing_start',
      text: `${WILL_NOT_STOP}: give it a start time.`,
      warn: true,
    };
  }

  const durMin = blockMinutes(pause.length);
  if (durMin <= 0) {
    return {
      type: 'missing_length',
      text: `${WILL_NOT_STOP}: give it a length like 30m.`,
      warn: true,
    };
  }

  const endMin = startMin + durMin;

  if (!pauseStopsMatches(pause)) {
    const pastMidnight = endMin > 1440 ? ' (after midnight)' : '';
    return {
      type: 'matches_go_on',
      text: `Matches go on through it, ${formatClock(startMin)} to ${formatClock(endMin)}${pastMidnight}.`,
      warn: false,
    };
  }

  // Check for overlaps with other usable pauses on the same day.
  // Day 0 overlaps every day.
  const overlaps = [];
  allPauses.forEach((other, otherIdx) => {
    if (otherIdx === index) return;
    if (!pauseStopsMatches(other)) return;
    const oDay = other.day ?? 0;
    if (oDay > daysCount) return;

    // Check if days overlap
    let daysOverlap = false;
    let conflictDay = 0; // 0 = every day / 1-day tournament
    if (daysCount <= 1 || (day === 0 && oDay === 0)) {
      daysOverlap = true;
      conflictDay = 0;
    } else if (day === 0 && oDay > 0) {
      daysOverlap = true;
      conflictDay = oDay;
    } else if (day > 0 && oDay === 0) {
      daysOverlap = true;
      conflictDay = day;
    } else if (day > 0 && oDay > 0 && day === oDay) {
      daysOverlap = true;
      conflictDay = day;
    }

    if (!daysOverlap) return;

    const oStart = parseClock(other.start);
    if (oStart === null) return;
    const oDur = blockMinutes(other.length);
    if (oDur <= 0) return;
    const oEnd = oStart + oDur;

    // Time window overlap (non-empty intersection)
    if (Math.max(startMin, oStart) < Math.min(endMin, oEnd)) {
      overlaps.push({
        pause: other,
        start: oStart,
        end: oEnd,
        conflictDay,
      });
    }
  });

  if (overlaps.length > 0) {
    const otherNames = overlaps
      .map((o) => (o.pause.name || '').trim() || 'another pause')
      .join(', ');

    const groupStarts = [startMin, ...overlaps.map((o) => o.start)];
    const groupEnds = [endMin, ...overlaps.map((o) => o.end)];
    const mergedStart = Math.min(...groupStarts);
    const mergedEnd = Math.max(...groupEnds);

    const mergedStartClock = formatClock(mergedStart);
    const mergedEndClock = formatClock(mergedEnd);
    const pastMidnight = mergedEnd > 1440 ? ' (after midnight)' : '';

    const firstConflictDay = overlaps[0].conflictDay;
    const dayClause = (daysCount > 1 && firstConflictDay > 0) ? ` on Day ${firstConflictDay}` : '';

    return {
      type: 'overlap',
      text: `Together with ${otherNames}: matches stop ${mergedStartClock} to ${mergedEndClock}${pastMidnight}${dayClause}.`,
      warn: false,
    };
  }

  // Usable standalone row
  const startClock = formatClock(startMin);
  const endClock = formatClock(endMin);
  const pastMidnight = endMin > 1440 ? ' (after midnight)' : '';

  return {
    type: 'usable',
    text: `Matches stop ${startClock} to ${endClock}${pastMidnight}.`,
    warn: false,
  };
}
