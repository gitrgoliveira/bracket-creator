import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  blockMinutes,
  parseClock,
  formatClock,
  computePauseRowStatus,
  pauseStopsMatches,
  pauseCourts,
  pauseHeldCourts,
  missingPauseCourts,
  onlyOnShiaijo,
  normalizePause,
  samePause,
} from '../pause_rules.jsx';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

describe('blockMinutes (shared duration cases JSON table)', () => {
  const casesPath = resolve(__dirname, '../../../internal/engine/testdata/block_duration_cases.json');
  const rawData = readFileSync(casesPath, 'utf8');
  const { cases } = JSON.parse(rawData);

  it('matches every test case in block_duration_cases.json exactly', () => {
    cases.forEach(({ input, minutes }) => {
      const actual = blockMinutes(input);
      expect(actual, `Input: ${JSON.stringify(input)}`).toBe(minutes);
    });
  });

  it('returns 0 for non-string types or undefined/null', () => {
    expect(blockMinutes(null)).toBe(0);
    expect(blockMinutes(undefined)).toBe(0);
    expect(blockMinutes(123)).toBe(0);
    expect(blockMinutes({})).toBe(0);
  });
});

describe('parseClock and formatClock', () => {
  it('parses valid 24h clock strings into minutes since midnight', () => {
    expect(parseClock('00:00')).toBe(0);
    expect(parseClock('09:30')).toBe(570);
    expect(parseClock('12:00')).toBe(720);
    expect(parseClock('23:59')).toBe(1439);
    expect(parseClock('9:15')).toBe(555);
  });

  it('returns null for invalid clock strings', () => {
    expect(parseClock('')).toBe(null);
    expect(parseClock('24:00')).toBe(null);
    expect(parseClock('12:60')).toBe(null);
    expect(parseClock('abc')).toBe(null);
    expect(parseClock(null)).toBe(null);
  });

  it('formats minutes since midnight into HH:MM', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(570)).toBe('09:30');
    expect(formatClock(720)).toBe('12:00');
    expect(formatClock(1439)).toBe('23:59');
  });
});

describe('computePauseRowStatus', () => {
  describe('usable pause rows', () => {
    it('computes "Matches stop HH:MM to HH:MM." for valid start and duration', () => {
      const pauses = [{ name: 'Lunch', start: '12:00', length: '1h', day: 0 }];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 1);
      expect(status.text).toBe('Matches stop 12:00 to 13:00.');
      expect(status.warn).toBe(false);
    });

    it('identifies end times that pass midnight', () => {
      const pauses = [{ name: 'Late Break', start: '23:30', length: '1h', day: 1 }];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 1);
      expect(status.text).toBe('Matches stop 23:30 to 00:30 (after midnight).');
      expect(status.warn).toBe(false);
    });

    it('does not call a pause ending at 24:00 after midnight', () => {
      const atMidnight = [{ name: 'Late Break', start: '23:00', length: '1h', day: 1 }];
      const statusAt = computePauseRowStatus(atMidnight[0], 0, atMidnight, 1);
      expect(statusAt.text).toBe('Matches stop 23:00 to 00:00.');
      expect(statusAt.warn).toBe(false);

      const pastMidnight = [{ name: 'Late Break', start: '23:01', length: '1h', day: 1 }];
      const statusPast = computePauseRowStatus(pastMidnight[0], 0, pastMidnight, 1);
      expect(statusPast.text).toBe('Matches stop 23:01 to 00:01 (after midnight).');
      expect(statusPast.warn).toBe(false);
    });
  });

  describe('incomplete pause rows', () => {
    it('shows exact sentence when start time is missing', () => {
      const pauses = [{ name: 'Opening', start: '', length: '30m', day: 1 }];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 1);
      expect(status.text).toBe('Matches will not stop for this pause: give it a start time.');
      expect(status.warn).toBe(true);
    });

    it('shows missing length message when length is missing or unparseable', () => {
      const pauses = [{ name: 'Lunch', start: '12:00', length: '', day: 1 }];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 1);
      expect(status.text).toBe('Matches will not stop for this pause: give it a length like 30m.');
      expect(status.warn).toBe(true);
    });

    it('prioritizes missing start over missing length', () => {
      const pauses = [{ name: 'TBD', start: '', length: '', day: 1 }];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 1);
      expect(status.text).toBe('Matches will not stop for this pause: give it a start time.');
      expect(status.warn).toBe(true);
    });
  });

  describe('day out of range', () => {
    it('warns when day is greater than tournament durationDays', () => {
      const pauses = [{ name: 'Closing', start: '17:00', length: '45m', day: 3 }];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 2);
      expect(status.text).toBe('Matches will not stop for this pause: the tournament no longer has Day 3.');
      expect(status.warn).toBe(true);
    });
  });

  describe('overlapping pauses', () => {
    it('detects overlap on multi-day tournament and formats "Together with <Name>: matches stop ... on Day N."', () => {
      const pauses = [
        { name: 'Lunch', start: '12:30', length: '1h', day: 2 },
        { name: 'Ceremony', start: '13:00', length: '45m', day: 2 },
      ];
      const status0 = computePauseRowStatus(pauses[0], 0, pauses, 2);
      expect(status0.text).toBe('Together with Ceremony: matches stop 12:30 to 13:45 on Day 2.');

      const status1 = computePauseRowStatus(pauses[1], 1, pauses, 2);
      expect(status1.text).toBe('Together with Lunch: matches stop 12:30 to 13:45 on Day 2.');
    });

    it('omits "on Day N" when tournament is one day', () => {
      const pauses = [
        { name: 'Lunch', start: '12:00', length: '1h', day: 1 },
        { name: 'Meeting', start: '12:30', length: '45m', day: 1 },
      ];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 1);
      expect(status.text).toBe('Together with Meeting: matches stop 12:00 to 13:15.');
    });

    it('omits "on Day N" when both pauses are Every Day (day 0)', () => {
      const pauses = [
        { name: 'Lunch', start: '12:00', length: '1h', day: 0 },
        { name: 'Break', start: '12:45', length: '30m', day: 0 },
      ];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 3);
      expect(status.text).toBe('Together with Break: matches stop 12:00 to 13:15.');
    });

    it('uses fallback name "another pause" when the overlapping pause has blank name', () => {
      const pauses = [
        { name: 'Lunch', start: '12:00', length: '1h', day: 0 },
        { name: '   ', start: '12:30', length: '30m', day: 0 },
      ];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 1);
      expect(status.text).toBe('Together with another pause: matches stop 12:00 to 13:00.');
    });

    it('detects day 0 overlapping with day N on Day N in a multi-day tournament', () => {
      const pauses = [
        { name: 'Daily Meeting', start: '12:00', length: '1h', day: 0 },
        { name: 'Day 2 Special', start: '12:30', length: '45m', day: 2 },
      ];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 3);
      expect(status.text).toBe('Together with Day 2 Special: matches stop 12:00 to 13:15 on Day 2.');
    });

    it('does not report overlap if pauses are on different specific days', () => {
      const pauses = [
        { name: 'Day 1 Pause', start: '12:00', length: '1h', day: 1 },
        { name: 'Day 2 Pause', start: '12:00', length: '1h', day: 2 },
      ];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 2);
      expect(status.text).toBe('Matches stop 12:00 to 13:00.');
    });
  });

  describe('a pause matches go on through', () => {
    it('stops matches when the field is absent or false, not when true', () => {
      expect(pauseStopsMatches({ name: 'Lunch' })).toBe(true);
      expect(pauseStopsMatches({ name: 'Lunch', matchesGoOn: false })).toBe(true);
      expect(pauseStopsMatches({ name: 'Lunch', matchesGoOn: true })).toBe(false);
    });

    it('says matches go on through it', () => {
      const pauses = [{ name: 'Opening', start: '09:00', length: '30m', day: 0, matchesGoOn: true }];
      const status = computePauseRowStatus(pauses[0], 0, pauses, 1);
      expect(status).toEqual({ type: 'matches_go_on', text: 'Matches go on through it, 09:00 to 09:30.', warn: false });
    });

    it('is never named as a pause another one merges with', () => {
      const pauses = [
        { name: 'Lunch', start: '12:00', length: '1h', day: 0 },
        { name: 'Grading', start: '12:30', length: '1h', day: 0, matchesGoOn: true },
      ];
      expect(computePauseRowStatus(pauses[0], 0, pauses, 1).text).toBe('Matches stop 12:00 to 13:00.');
    });
  });
});

describe('computePauseRowStatus with the tournament\'s shiaijo', () => {
  const courts = ['A', 'B', 'C'];
  const status = (pauses, i = 0, days = 1, cts = courts) => computePauseRowStatus(pauses[i], i, pauses, days, cts).text;

  it('names the shiaijo of a pause for some of them, and none for a pause for all', () => {
    expect(status([{ name: 'Lunch', start: '12:00', length: '1h', courts: ['B', 'A'] }])).toBe('Matches stop 12:00 to 13:00 on Shiaijo A and B.');
    expect(status([{ name: 'Lunch', start: '12:00', length: '1h' }])).toBe('Matches stop 12:00 to 13:00.');
    // A list of every shiaijo holds them all.
    expect(status([{ name: 'Lunch', start: '12:00', length: '1h', courts: ['A', 'B', 'C'] }])).toBe('Matches stop 12:00 to 13:00.');
    expect(status([{ name: 'Grading', start: '16:00', length: '30m', matchesGoOn: true, courts: ['C'] }]))
      .toBe('Matches go on through it, 16:00 to 16:30 on Shiaijo C.');
  });

  it('does not join two pauses that overlap in time on different shiaijo', () => {
    const pauses = [
      { name: 'Lunch', start: '12:00', length: '1h', courts: ['A'] },
      { name: 'Lunch', start: '12:30', length: '1h', courts: ['B'] },
    ];
    expect(status(pauses, 0)).toBe('Matches stop 12:00 to 13:00 on Shiaijo A.');
    expect(status(pauses, 1)).toBe('Matches stop 12:30 to 13:30 on Shiaijo B.');
  });

  it('joins two pauses only on the shiaijo they share, naming them unless both are for all', () => {
    const pauses = [
      { name: 'Lunch', start: '12:30', length: '1h', courts: ['A', 'B'] },
      { name: 'Lunch', start: '13:00', length: '1h', courts: ['B', 'C'] },
    ];
    expect(status(pauses, 0)).toBe('Matches stop 12:30 to 13:30 on Shiaijo A. Together with Lunch at 13:00: matches stop 12:30 to 14:00 on Shiaijo B.');
    expect(status(pauses, 1)).toBe('Matches stop 13:00 to 14:00 on Shiaijo C. Together with Lunch at 12:30: matches stop 12:30 to 14:00 on Shiaijo B.');

    const same = [
      { name: 'Lunch', start: '12:30', length: '1h', courts: ['A', 'B'] },
      { name: 'Photos', start: '13:00', length: '1h', courts: ['A', 'B'] },
    ];
    expect(status(same)).toBe('Together with Photos: matches stop 12:30 to 14:00 on Shiaijo A and B.');

    const forAll = [
      { name: 'Lunch', start: '12:30', length: '1h' },
      { name: 'Photos', start: '13:00', length: '1h' },
    ];
    expect(status(forAll)).toBe('Together with Photos: matches stop 12:30 to 14:00.');
  });

  it('splits a pause for all by the shiaijo another one shares', () => {
    const pauses = [
      { name: 'Lunch', start: '12:30', length: '1h' },
      { name: 'Lunch', start: '13:00', length: '1h', courts: ['C'] },
    ];
    expect(status(pauses, 0)).toBe('Matches stop 12:30 to 13:30 on Shiaijo A and B. Together with Lunch at 13:00: matches stop 12:30 to 14:00 on Shiaijo C.');
    expect(status(pauses, 1)).toBe('Together with Lunch at 12:30: matches stop 12:30 to 14:00 on Shiaijo C.');
  });

  it('adds start times whenever another pause shares that name, not only the pause being edited', () => {
    const twoOtherLunches = [
      { name: 'Break', start: '12:15', length: '1h', courts: ['A', 'B'] },
      { name: 'Lunch', start: '12:00', length: '1h', courts: ['A'] },
      { name: 'Lunch', start: '12:30', length: '1h', courts: ['B'] },
    ];
    expect(status(twoOtherLunches, 0)).toBe(
      'Together with Lunch at 12:00: matches stop 12:00 to 13:15 on Shiaijo A. Together with Lunch at 12:30: matches stop 12:15 to 13:30 on Shiaijo B.');

    const caseAndTrimShared = [
      { name: 'Break', start: '12:15', length: '1h', courts: ['A'] },
      { name: 'Lunch', start: '12:00', length: '1h', courts: ['A'] },
      { name: '  lunch  ', start: '12:30', length: '1h', courts: ['A'] },
    ];
    expect(status(caseAndTrimShared, 0)).toBe(
      'Together with Lunch at 12:00, lunch at 12:30: matches stop 12:00 to 13:30 on Shiaijo A.');

    const uniqueOther = [
      { name: 'Break', start: '12:15', length: '1h', courts: ['A'] },
      { name: 'Lunch', start: '12:00', length: '1h', courts: ['A'] },
    ];
    expect(status(uniqueOther, 0)).toBe('Together with Lunch: matches stop 12:00 to 13:15 on Shiaijo A.');

    const sameAsEdited = [
      { name: 'Lunch', start: '12:00', length: '1h', courts: ['A'] },
      { name: 'Lunch', start: '12:30', length: '1h', courts: ['A'] },
    ];
    expect(status(sameAsEdited, 0)).toBe('Together with Lunch at 12:30: matches stop 12:00 to 13:30 on Shiaijo A.');
  });

  it('keeps "(after midnight)" and "on Day N" in each sentence', () => {
    const pauses = [
      { name: 'Late', start: '23:00', length: '1h30m', day: 2, courts: ['A', 'B'] },
      { name: 'Clean up', start: '23:30', length: '1h', day: 2, courts: ['B'] },
    ];
    expect(status(pauses, 0, 2)).toBe('Matches stop 23:00 to 00:30 (after midnight) on Shiaijo A. Together with Clean up: matches stop 23:00 to 00:30 (after midnight) on Shiaijo B on Day 2.');
  });

  it('says a pause on shiaijo that are all gone stops no match, after a missing time or length', () => {
    expect(status([{ name: 'Photos', start: '15:00', length: '30m', courts: ['D'] }]))
      .toBe('Matches will not stop for this pause: Shiaijo D is no longer in the tournament.');
    expect(status([{ name: 'Photos', start: '15:00', length: '30m', courts: ['E', 'D'] }]))
      .toBe('Matches will not stop for this pause: Shiaijo D and E are no longer in the tournament.');
    expect(status([{ name: 'Photos', start: '', length: '30m', courts: ['D'] }]))
      .toBe('Matches will not stop for this pause: give it a start time.');
    // One still on a shiaijo the tournament has is described there only.
    expect(status([{ name: 'Lunch', start: '12:00', length: '1h', courts: ['A', 'D'] }])).toBe('Matches stop 12:00 to 13:00 on Shiaijo A.');
  });

  it('reads every pause as for all shiaijo without the tournament\'s list', () => {
    const pauses = [
      { name: 'Lunch', start: '12:00', length: '1h', courts: ['A'] },
      { name: 'Photos', start: '12:30', length: '1h', courts: ['B'] },
    ];
    expect(status(pauses, 0, 1, [])).toBe('Together with Photos: matches stop 12:00 to 13:30.');
  });
});

describe('missingPauseCourts', () => {
  it('lists, sorted and once each, the shiaijo a pause names that the tournament does not have', () => {
    expect(missingPauseCourts({ courts: ['E', 'A', 'D', 'E'] }, ['A', 'B'])).toEqual(['D', 'E']);
    expect(missingPauseCourts({ courts: ['A'] }, ['A', 'B'])).toEqual([]);
    expect(missingPauseCourts({ name: 'Lunch' }, ['A'])).toEqual([]);
    expect(missingPauseCourts(null, undefined)).toEqual([]);
  });
});

describe('onlyOnShiaijo', () => {
  it('names the competition shiaijo a pause holds when it holds only some of them', () => {
    expect(onlyOnShiaijo({ courts: ['B'] }, ['A', 'B'])).toBe(' (Shiaijo B only)');
    expect(onlyOnShiaijo({ courts: ['C', 'A'] }, ['A', 'B', 'C'])).toBe(' (Shiaijo A and C only)');
    // A shiaijo the competition does not use is not named.
    expect(onlyOnShiaijo({ courts: ['A', 'D'] }, ['A', 'B'])).toBe(' (Shiaijo A only)');
  });

  it('says nothing for a pause on all of them, or on none', () => {
    expect(onlyOnShiaijo({ name: 'Lunch' }, ['A', 'B'])).toBe('');
    expect(onlyOnShiaijo({ courts: [] }, ['A', 'B'])).toBe('');
    expect(onlyOnShiaijo({ courts: ['A', 'B', 'C'] }, ['A', 'B'])).toBe('');
    expect(onlyOnShiaijo({ courts: ['C'] }, ['A', 'B'])).toBe('');
    expect(onlyOnShiaijo({ courts: ['A'] }, [])).toBe('');
    expect(onlyOnShiaijo({ courts: ['A'] }, undefined)).toBe('');
  });
});

describe('pauseCourts', () => {
  const courts = ['A', 'B', 'C', 'D'];
  it('holds every shiaijo of the tournament for a pause with no list', () => {
    expect(pauseCourts({ name: 'Lunch' }, courts)).toEqual(courts);
    expect(pauseCourts({ name: 'Lunch', courts: [] }, courts)).toEqual(courts);
  });
  it('holds the shiaijo it names that the tournament has, in the tournament\'s order', () => {
    expect(pauseCourts({ courts: ['C', 'A'] }, courts)).toEqual(['A', 'C']);
    expect(pauseCourts({ courts: ['B', 'E'] }, courts)).toEqual(['B']);
  });
  it('holds none when every shiaijo it names is gone', () => {
    expect(pauseCourts({ courts: ['E'] }, courts)).toEqual([]);
  });
  it('tolerates no tournament shiaijo', () => {
    expect(pauseCourts({ courts: ['A'] }, undefined)).toEqual([]);
    expect(pauseCourts(undefined, undefined)).toEqual([]);
  });
});

describe('pauseHeldCourts', () => {
  const own = ['A', 'C', 'D'];
  const tournamentCourts = ['A', 'B', 'C'];
  it('holds every shiaijo of own for a pause with no list', () => {
    expect(pauseHeldCourts({ name: 'Lunch' }, own, tournamentCourts)).toEqual(own);
    expect(pauseHeldCourts({ name: 'Lunch', courts: [] }, own, tournamentCourts)).toEqual(own);
  });
  it('holds the named own shiaijo that the tournament still has, in own\'s order', () => {
    expect(pauseHeldCourts({ courts: ['D', 'C', 'A', 'B'] }, own, tournamentCourts)).toEqual(['A', 'C']);
  });
  it('holds none when every named own shiaijo is gone from the tournament', () => {
    expect(pauseHeldCourts({ courts: ['D'] }, own, tournamentCourts)).toEqual([]);
  });
  it('keeps the named own shiaijo when tournament shiaijo are empty', () => {
    expect(pauseHeldCourts({ courts: ['D', 'A', 'B'] }, own, [])).toEqual(['A', 'D']);
    expect(pauseHeldCourts({ courts: ['D', 'A'] }, own, undefined)).toEqual(['A', 'D']);
  });
});

describe('normalizePause and samePause keep a pause\'s shiaijo', () => {
  it('keeps the shiaijo sorted, and none for every shiaijo', () => {
    expect(normalizePause({ name: ' Lunch ', start: '12:00', length: '1h', courts: ['C', 'A'] }))
      .toEqual({ name: 'Lunch', start: '12:00', length: '1h', day: 0, courts: ['A', 'C'] });
    expect(normalizePause({ name: 'Lunch', courts: [] })).not.toHaveProperty('courts');
    expect(normalizePause({ name: 'Lunch' })).not.toHaveProperty('courts');
  });
  it('does not change the pause it was given', () => {
    const p = { name: 'Lunch', courts: ['C', 'A'] };
    normalizePause(p);
    expect(p.courts).toEqual(['C', 'A']);
  });
  it('compares the shiaijo, their order aside', () => {
    const lunch = { name: 'Lunch', start: '12:00', length: '1h' };
    expect(samePause({ ...lunch, courts: ['A', 'C'] }, { ...lunch, courts: ['C', 'A'] })).toBe(true);
    expect(samePause({ ...lunch, courts: ['A'] }, { ...lunch, courts: ['B'] })).toBe(false);
    expect(samePause({ ...lunch, courts: ['A'] }, lunch)).toBe(false);
    expect(samePause({ ...lunch, courts: [] }, lunch)).toBe(true);
  });
});
