import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseClockTime,
  formatClockHHMM,
  pastMidnight,
  overlaps,
  skipBreaks,
  firstOpen,
  courtStops,
  tournamentStops,
} from '../calendar_rules.jsx';
import { pauseCourts, pauseStopsMatches, blockMinutes } from '../pause_rules.jsx';
import { snapStart } from '../calendar_move.jsx';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const casesPath = resolve(__dirname, '../../../internal/engine/testdata/calendar_rule_cases.json');
const rawData = readFileSync(casesPath, 'utf8');
const cases = JSON.parse(rawData);

// The pause windows of a case's pauses that stop matches, in minutes, as the
// calendar's breaks carry them: courts only for a pause that names some, and
// then only the tournament's (pauseCourts).
function caseWindows(tc) {
  return tc.pauses.filter(pauseStopsMatches).map((p) => {
    const start = parseClockTime(p.start);
    return {
      start,
      end: start + blockMinutes(p.length),
      ...(p.courts?.length ? { courts: pauseCourts(p, tc.courts) } : {}),
    };
  });
}

// The same windows in the calendar's break shape, which snapStart reads.
function caseCalendarBreaks(tc) {
  return tc.pauses.map((p) => {
    const startMins = parseClockTime(p.start);
    return {
      startMins,
      endMins: startMins + blockMinutes(p.length),
      ...(p.matchesGoOn ? { matchesGoOn: true } : {}),
      ...(p.courts?.length ? { courts: pauseCourts(p, tc.courts) } : {}),
    };
  });
}

describe('pauses per shiaijo (shared calendar_rule_cases.json)', () => {
  expect(cases.shiaijoPauses.length).toBeGreaterThan(0);
  cases.shiaijoPauses.forEach((tc) => {
    describe(tc.name, () => {
      it('pauseCourts says which shiaijo each pause holds', () => {
        expect(tc.pauses.map((p) => pauseCourts(p, tc.courts))).toEqual(tc.holds);
      });
      it('skipBreaks takes a time on one shiaijo past its own pauses', () => {
        const windows = caseWindows(tc);
        tc.skip.forEach((sk) => {
          expect(formatClockHHMM(skipBreaks(parseClockTime(sk.at), windows, sk.court)), `${sk.court} at ${sk.at}`).toBe(sk.expected);
        });
      });
      it('firstOpen is the first time one shiaijo of a group is open', () => {
        const windows = caseWindows(tc);
        tc.firstOpen.forEach((fo) => {
          expect(formatClockHHMM(firstOpen(parseClockTime(fo.at), windows, fo.courts)), `${fo.courts} at ${fo.at}`).toBe(fo.expected);
        });
      });
      it('snapStart lands where the server would start a match', () => {
        const breaks = caseCalendarBreaks(tc);
        tc.skip.forEach((sk) => {
          expect(formatClockHHMM(snapStart(parseClockTime(sk.at), breaks, [sk.court])), `${sk.court} at ${sk.at}`).toBe(sk.expected);
        });
        tc.firstOpen.forEach((fo) => {
          expect(formatClockHHMM(snapStart(parseClockTime(fo.at), breaks, fo.courts)), `${fo.courts} at ${fo.at}`).toBe(fo.expected);
        });
      });
    });
  });

  it('skipBreaks with no shiaijo counts every window, a list included', () => {
    const windows = [{ start: 720, end: 780, courts: ['B'] }];
    expect(skipBreaks(725, windows)).toBe(780);
    expect(skipBreaks(725, windows, 'A')).toBe(725);
    expect(skipBreaks(725, windows, 'B')).toBe(780);
  });

  it('firstOpen with no shiaijo counts only the windows for every shiaijo', () => {
    const windows = [{ start: 720, end: 780, courts: ['B'] }, { start: 600, end: 630 }];
    expect(firstOpen(725, windows, [])).toBe(725);
    expect(firstOpen(605, windows, undefined)).toBe(630);
    expect(firstOpen(725, undefined, ['A'])).toBe(725);
  });
});

describe('tournamentStops (shared calendar_rule_cases.json)', () => {
  expect(cases.courtStops.length).toBeGreaterThan(0);
  const clock = (stop) => ({ name: stop.name, start: formatClockHHMM(stop.start), end: formatClockHHMM(stop.end) });
  cases.courtStops.forEach((tc) => {
    it(tc.name, () => {
      tc.stops.forEach((row) => {
        expect(tournamentStops(tc.tournament, tc.date, row.court).map(clock), `shiaijo ${row.court}`).toEqual(row.expected);
      });
    });
  });

  it('a tournament not loaded, or with no pauses, has no stops', () => {
    expect(tournamentStops(null, '01-07-2026', 'A')).toEqual([]);
    expect(tournamentStops({ date: '01-07-2026', durationDays: 1, courts: ['A'] }, '01-07-2026', 'A')).toEqual([]);
  });

  it('a pause with no name gives a stop with no name', () => {
    const tournament = { courts: ['A'], pauses: [{ start: '12:00', length: '1h', day: 0 }] };
    expect(tournamentStops(tournament, '', 'A')).toEqual([{ start: 720, end: 780, name: '' }]);
  });
});

describe('courtStops', () => {
  it('merges only the windows that hold the shiaijo', () => {
    const windows = [
      { start: 750, end: 810, name: 'Late lunch', courts: ['B'] },
      { start: 720, end: 780, name: 'Lunch' },
    ];
    expect(courtStops(windows, 'A')).toEqual([{ start: 720, end: 780, name: 'Lunch' }]);
    expect(courtStops(windows, 'B')).toEqual([{ start: 720, end: 810, name: 'Late lunch' }]);
  });

  it('leaves the windows it was given unchanged', () => {
    const windows = [{ start: 750, end: 810, name: 'B' }, { start: 720, end: 780, name: 'A' }];
    const before = JSON.parse(JSON.stringify(windows));
    courtStops(windows, 'A');
    expect(windows).toEqual(before);
  });

  it('of two that end together, keeps the name of the one that began first', () => {
    const windows = [{ start: 750, end: 780, name: 'Photos' }, { start: 720, end: 780, name: 'Lunch' }];
    expect(courtStops(windows, 'A')).toEqual([{ start: 720, end: 780, name: 'Lunch' }]);
  });

  it('no windows are no stops', () => {
    expect(courtStops([], 'A')).toEqual([]);
    expect(courtStops(undefined, 'A')).toEqual([]);
  });
});

describe('pastMidnight (shared calendar_rule_cases.json)', () => {
  cases.pastMidnight.forEach((tc) => {
    it(tc.name, () => {
      expect(pastMidnight(tc.endMins)).toBe(tc.expected);
    });
  });
});

describe('overlaps (shared calendar_rule_cases.json)', () => {
  cases.overlaps.forEach((tc) => {
    it(tc.name, () => {
      expect(overlaps(tc.a, tc.b)).toBe(tc.expected);
    });
  });
});

describe('parseClockTime additional cases', () => {
  it('accepts 9:30 and rejects invalid inputs', () => {
    expect(parseClockTime('9:30')).toBe(570);
    expect(parseClockTime(' 09:00')).toBe(null);
    expect(parseClockTime('24:00')).toBe(null);
    expect(parseClockTime('9:5')).toBe(null);
    expect(parseClockTime(null)).toBe(null);
  });
});

describe('formatClockHHMM additional cases', () => {
  it('formats unwrapped hours and clamps negative minutes to zero', () => {
    expect(formatClockHHMM(1470)).toBe('24:30');
    expect(formatClockHHMM(-5)).toBe('00:00');
  });
});
