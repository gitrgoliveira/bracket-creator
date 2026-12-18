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
 * Of the shiaijo `own` (a competition's, in its order), those a pause holds,
 * following Go's state.Tournament.PauseHolds: every one for a pause with no
 * list, otherwise the ones it names that the tournament (`tournamentCourts`)
 * still has (an empty `tournamentCourts` is treated as having them all).
 */
export function pauseHeldCourts(pause, own, tournamentCourts) {
  const named = Array.isArray(pause?.courts) ? pause.courts : [];
  const hasAll = !Array.isArray(tournamentCourts) || tournamentCourts.length === 0;
  return pauseCourts(pause, own).filter((court) => named.length === 0 || hasAll || tournamentCourts.includes(court));
}

/**
 * The shiaijo a pause names that the tournament (courts) no longer has, sorted
 * and once each; none for a pause with no list. The browser's copy of Go's
 * state.Tournament.MissingPauseCourts.
 */
export function missingPauseCourts(pause, courts) {
  const all = Array.isArray(courts) ? courts : [];
  const named = Array.isArray(pause?.courts) ? pause.courts : [];
  return [...new Set(named.filter((court) => !all.includes(court)))].sort();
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

// " on Shiaijo A and B" for a pause that holds only some of the tournament's
// shiaijo (all), nothing for one that holds every one of them.
const onShiaijo = (held, all) => (held.length === all.length ? '' : ` on Shiaijo ${andList(held)}`);

// What the sentence calls another pause. Two pauses often share a name (two
// staggered lunches both called Lunch), so one that shares its name with any
// other pause also says when it starts.
function otherName(other, allPauses) {
  const name = (other.name || '').trim();
  if (!name) return 'another pause';
  const low = name.toLowerCase();
  const shared = allPauses.some((p) => p !== other && (p.name || '').trim().toLowerCase() === low);
  return shared ? `${name} at ${other.start}` : name;
}

/**
 * Computes status explanation for a pause row. courts is the tournament's
 * shiaijo: with them, the sentence names the shiaijo of a pause that holds
 * only some, and two pauses are described together only where they share a
 * shiaijo, one sentence for each group of shiaijo that stop for the same ones.
 * Without them (an empty list), every pause is read as holding every shiaijo.
 */
export function computePauseRowStatus(pause, index, allPauses, durationDays = 1, courts = []) {
  const day = pause.day ?? 0;
  const daysCount = durationDays > 0 ? durationDays : 1;
  const tournamentCourts = Array.isArray(courts) ? courts : [];
  const perShiaijo = tournamentCourts.length > 0;
  const own = pauseCourts(pause, tournamentCourts);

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

  // Named only shiaijo the tournament no longer has: it holds none.
  if (perShiaijo && own.length === 0) {
    const gone = missingPauseCourts(pause, tournamentCourts);
    return {
      type: 'shiaijo_not_in_tournament',
      text: `${WILL_NOT_STOP}: Shiaijo ${andList(gone)} ${gone.length === 1 ? 'is' : 'are'} no longer in the tournament.`,
      warn: true,
    };
  }

  if (!pauseStopsMatches(pause)) {
    const pastMidnight = endMin > 1440 ? ' (after midnight)' : '';
    return {
      type: 'matches_go_on',
      text: `Matches go on through it, ${formatClock(startMin)} to ${formatClock(endMin)}${pastMidnight}${onShiaijo(own, tournamentCourts)}.`,
      warn: false,
    };
  }

  // Check for overlaps with other usable pauses on the same day.
  // Day 0 overlaps every day.
  const overlaps = [];
  allPauses.forEach((other, otherIdx) => {
    if (otherIdx === index) return;
    if (!pauseStopsMatches(other)) return;
    // Two pauses stop matches together only on a shiaijo both hold.
    const shared = pauseCourts(other, tournamentCourts).filter((court) => own.includes(court));
    if (perShiaijo && shared.length === 0) return;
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
        shared,
      });
    }
  });

  // One sentence for the shiaijo `held` that stop for this pause together with
  // the pauses `withPauses`, naming the shiaijo unless they are every one.
  const sentence = (held, withPauses) => {
    const from = Math.min(startMin, ...withPauses.map((o) => o.start));
    const to = Math.max(endMin, ...withPauses.map((o) => o.end));
    const pastMidnight = to > 1440 ? ' (after midnight)' : '';
    const conflictDay = withPauses.length > 0 ? withPauses[0].conflictDay : 0;
    const dayClause = (daysCount > 1 && conflictDay > 0) ? ` on Day ${conflictDay}` : '';
    const names = withPauses.map((o) => otherName(o.pause, allPauses)).join(', ');
    const lead = names ? `Together with ${names}: matches` : 'Matches';
    return `${lead} stop ${formatClock(from)} to ${formatClock(to)}${pastMidnight}${onShiaijo(held, tournamentCourts)}${dayClause}.`;
  };

  if (overlaps.length > 0) {
    // Each shiaijo stops for the pauses that hold it, so where the others
    // share only some of this pause's shiaijo, a sentence covers each group
    // of shiaijo that stop for the same pauses: alone first, then together.
    if (perShiaijo && overlaps.some((o) => o.shared.length < own.length)) {
      const groups = new Map();
      own.forEach((court) => {
        const key = overlaps.map((o) => (o.shared.includes(court) ? '1' : '0')).join('');
        if (!groups.has(key)) groups.set(key, { courts: [], with: overlaps.filter((o) => o.shared.includes(court)) });
        groups.get(key).courts.push(court);
      });
      const said = [...groups.values()]
        .sort((a, b) => a.with.length - b.with.length)
        .map((g) => sentence(g.courts, g.with));
      return { type: 'overlap', text: said.join(' '), warn: false };
    }
    return { type: 'overlap', text: sentence(own, overlaps), warn: false };
  }

  return { type: 'usable', text: sentence(own, []), warn: false };
}
