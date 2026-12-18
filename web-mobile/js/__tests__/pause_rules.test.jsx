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
