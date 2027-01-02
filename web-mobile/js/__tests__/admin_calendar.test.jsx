import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import {
  MOUSE_SLOP_PX, TOUCH_SLOP_PX, REFRESH_DEBOUNCE_MS, formatUnusedPauseReason, unusedPauseText, coveredPauseText,
  pauseChangeLabel, unreadableCompetitionsText, touchMoveFits, MOVE_ROW_PX, NAME_ROW_PX, FINISH_ROW_PX,
  showsNameOnly, finishLineFits,
} from '../admin_calendar.jsx';
import {
  MIN_LANE_PX,
  CLOCK_COL_PX,
  PHONE_MAX_PX,
  PHONE_LANE_PX,
  PLACEHOLDER_MIN_PX,
  PX_PER_MINUTE,
  formatDayDate,
  getNextDayFormatted,
  computeHourRange,
  computeDaysShown,
  computePaging,
  detectOffScreenOverlaps,
  computeBlocksLayout,
  cascadeBlocks,
  CASCADE_PX,
  pauseLabelLane,
  pauseLabelStretch,
  pauseLineName,
  fitBlockLines,
  fitPauseStrips,
  calendarLayout,
  withContentKeys,
  coveredPauses,
} from '../calendar_layout.jsx';
import { shiftLanes } from '../calendar_move.jsx';

describe('withContentKeys', () => {
  it('gives identical pauses distinct keys, and a unique one its own key', () => {
    const blank = { name: '', reason: 'no_start' };
    const lunch = { name: 'Lunch', reason: 'no_length' };
    const keyed = withContentKeys([blank, lunch, blank, blank], (u) => `${u.name}|${u.reason}`);
    expect(keyed.map((k) => k.key)).toEqual(['|no_start', 'Lunch|no_length', '|no_start#1', '|no_start#2']);
    expect(keyed.map((k) => k.item)).toEqual([blank, lunch, blank, blank]);
  });
});

describe('calendar day dates', () => {
  // The calendar's days carry Tournament.Days() dates, DD-MM-YYYY.
  it('formats a DD-MM-YYYY day and the day after it', () => {
    expect(formatDayDate('16-05-2026')).toBe('Sat 16 May');
    expect(getNextDayFormatted('16-05-2026')).toBe('Sun 17 May');
    expect(getNextDayFormatted('31-12-2026')).toBe('Fri 1 Jan');
  });

  it('gives nothing to show for a date that is not DD-MM-YYYY', () => {
    expect(formatDayDate('2026-05-16')).toBe('');
    expect(formatDayDate(undefined)).toBe('');
    expect(getNextDayFormatted('2026-05-16')).toBe('the next day');
  });
});

describe('unreadableCompetitionsText', () => {
  it('names one competition or several', () => {
    expect(unreadableCompetitionsText(['kids'])).toBe(
      'The settings of competition kids could not be read, so it is not on the calendar. Check its config.md file.');
    expect(unreadableCompetitionsText(['kids', 'teams'])).toBe(
      'The settings of 2 competitions could not be read (kids, teams), so they are not on the calendar. Check their config.md files.');
  });
});

describe('formatUnusedPauseReason', () => {
  it('explains no_start_time', () => {
    expect(formatUnusedPauseReason('no_start_time')).toBe('it has no start time.');
  });

  it('explains no_length', () => {
    expect(formatUnusedPauseReason('no_length')).toBe('it has no length.');
  });

  it('explains day_not_in_tournament', () => {
    expect(formatUnusedPauseReason('day_not_in_tournament')).toBe('its day is outside the tournament.');
  });

  it('explains unreadable_start_time', () => {
    expect(formatUnusedPauseReason('unreadable_start_time')).toBe('its start time could not be read.');
  });

  it('explains no_tournament_date', () => {
    expect(formatUnusedPauseReason('no_tournament_date')).toBe('the tournament has no date.');
  });

  it('falls back to the default wording for an unknown reason', () => {
    expect(formatUnusedPauseReason('something_else')).toBe('it cannot be placed on the schedule.');
  });
});

describe('unusedPauseText', () => {
  it('says why matches will not stop, naming an unnamed pause by its place', () => {
    expect(unusedPauseText({ index: 2, name: 'Closing', reason: 'no_start_time' }))
      .toBe('Matches will not stop for Closing: it has no start time.');
    expect(unusedPauseText({ index: 1, name: '', reason: 'no_length' }))
      .toBe('Matches will not stop for Pause 2: it has no length.');
  });

  it('names the shiaijo that is gone, and where the pause still stops matches', () => {
    expect(unusedPauseText({ index: 0, name: 'Late lunch', reason: 'shiaijo_not_in_tournament', courts: ['D'], appliesElsewhere: true }))
      .toBe('Matches will not stop for Late lunch on Shiaijo D: it is no longer in the tournament.');
    expect(unusedPauseText({ index: 0, name: 'Late lunch', start: '12:00', end: '13:00', reason: 'shiaijo_not_in_tournament', courts: ['D'], appliesElsewhere: true }))
      .toBe('Matches will not stop for Late lunch 12:00 to 13:00 on Shiaijo D: it is no longer in the tournament.');
    expect(unusedPauseText({ index: 0, name: 'Late lunch', reason: 'shiaijo_not_in_tournament', courts: ['D', 'E'], appliesElsewhere: true }))
      .toBe('Matches will not stop for Late lunch on Shiaijo D and E: they are no longer in the tournament.');
    expect(unusedPauseText({ index: 1, name: 'Photos', reason: 'shiaijo_not_in_tournament', courts: ['D'] }))
      .toBe('Matches will not stop for Photos: Shiaijo D is no longer in the tournament.');
    expect(unusedPauseText({ index: 1, name: 'Photos', start: '15:00', end: '15:30', reason: 'shiaijo_not_in_tournament', courts: ['D'] }))
      .toBe('Matches will not stop for Photos 15:00 to 15:30: Shiaijo D is no longer in the tournament.');
    expect(unusedPauseText({ index: 1, name: 'Photos', reason: 'shiaijo_not_in_tournament', courts: ['D', 'E'] }))
      .toBe('Matches will not stop for Photos: Shiaijo D and E are no longer in the tournament.');
  });
});

describe('pauseChangeLabel', () => {
  it('keeps Change it first and adds the pause name and times when set', () => {
    expect(pauseChangeLabel({ index: 2, name: 'Closing' })).toBe('Change it: Closing');
    expect(pauseChangeLabel({ index: 0, name: 'Lunch', start: '12:00', end: '13:00' })).toBe('Change it: Lunch 12:00 to 13:00');
    expect(pauseChangeLabel({ index: 1, name: '' })).toBe('Change it: Pause 2');
    expect(pauseChangeLabel({ index: 1, name: '', start: '10:00', end: '10:15' })).toBe('Change it: Pause 2 10:00 to 10:15');
  });
});

describe('pauseLineName', () => {
  it('returns the pause name when set, Pause N from 0-based index, or Pause', () => {
    expect(pauseLineName({ index: 0, name: 'Lunch' })).toBe('Lunch');
    expect(pauseLineName({ index: 1, name: '' })).toBe('Pause 2');
    expect(pauseLineName({ index: 1, name: '   ' })).toBe('Pause 2');
    expect(pauseLineName({ name: '' })).toBe('Pause');
    expect(pauseLineName(null)).toBe('Pause');
  });
});

describe('coveredPauseText', () => {
  const behind = { competitions: true, pauses: [] };
  const lunch = { index: 0, name: 'Lunch', start: '13:00', end: '14:00', days: [1], behind };
  it('names the pause, its time and its shiaijo', () => {
    expect(coveredPauseText({ ...lunch, courts: ['C', 'D'] }, 1)).toBe('Lunch 13:00 to 14:00 is behind the competitions on Shiaijo C and D.');
    expect(coveredPauseText(lunch, 1)).toBe('Lunch 13:00 to 14:00 is behind the competitions.');
    expect(coveredPauseText({ ...lunch, name: '', index: 3 }, 1)).toBe('Pause 4 13:00 to 14:00 is behind the competitions.');
  });
  it('names the day of a pause that falls on one day of several', () => {
    expect(coveredPauseText({ ...lunch, days: [2], courts: ['A'] }, 2)).toBe('Lunch 13:00 to 14:00 on Day 2 is behind the competitions on Shiaijo A.');
    expect(coveredPauseText({ ...lunch, days: [1, 2] }, 2)).toBe('Lunch 13:00 to 14:00 is behind the competitions.');
  });
  it('names the later pauses that hide it, with the competitions when they do too', () => {
    const under = (b, extra = {}) => coveredPauseText({ ...lunch, behind: b, ...extra }, 1);
    expect(under({ competitions: false, pauses: ['Closing party'] })).toBe('Lunch 13:00 to 14:00 is behind Closing party.');
    expect(under({ competitions: false, pauses: ['Closing party', 'Prize giving'] }, { courts: ['A'] }))
      .toBe('Lunch 13:00 to 14:00 is behind Closing party and Prize giving on Shiaijo A.');
    expect(under({ competitions: true, pauses: ['Closing party'] })).toBe('Lunch 13:00 to 14:00 is behind the competitions and Closing party.');
  });
});

describe('coveredPauses', () => {
  const HOURS = { startHour: 7, endHour: 21 };
  const brk = (index, startMins, endMins, extra = {}) => ({
    index, name: `P${index}`, start: '', end: '', startMins, endMins, ...extra,
  });
  const comp = (id, day, courts, start, end, extra = {}) => ({
    id, name: id, placement: {
      placed: true, day, courts, lengthSource: 'estimate',
      windows: Object.fromEntries(courts.map((c) => [c, { start, end }])), ...extra,
    },
  });
  const names = (cal) => coveredPauses(cal, HOURS).map((p) => p.name);

  it('finds a pause whose every shiaijo is under competitions the whole time', () => {
    const cal = {
      courts: ['A', 'B', 'C', 'D'],
      days: [{ day: 1, breaks: [brk(0, 720, 780, { courts: ['A', 'B'] }), brk(1, 780, 840, { courts: ['C', 'D'] })] }],
      competitions: [comp('ab', 1, ['A', 'B'], 540, 900)],
    };
    expect(names(cal)).toEqual(['P0']);
    expect(coveredPauses(cal, HOURS)[0]).toMatchObject({ index: 0, courts: ['A', 'B'], days: [1], behind: { competitions: true, pauses: [] } });
  });

  it('counts a block over every column between its first and last shiaijo', () => {
    const cal = {
      courts: ['A', 'B', 'C'],
      days: [{ day: 1, breaks: [brk(0, 720, 780, { courts: ['B'] })] }],
      competitions: [comp('ac', 1, ['A', 'C'], 540, 900)],
    };
    expect(names(cal)).toEqual(['P0']);
  });

  it('leaves a pause with 10 free minutes on one of its shiaijo, judged on exact minutes', () => {
    const courts = ['A', 'B'];
    const breaks = [brk(0, 720, 780)];
    const at = (end) => ({ courts, days: [{ day: 1, breaks }], competitions: [comp('a', 1, ['A'], 540, 900), comp('b', 1, ['B'], 540, end)] });
    expect(names(at(770))).toEqual([]);
    expect(names(at(771))).toEqual(['P0']);
    // Two blocks leaving 9 minutes between them hide it; 10 do not.
    const gap = (from) => ({ courts: ['A'], days: [{ day: 1, breaks }], competitions: [comp('x', 1, ['A'], 540, 741), comp('y', 1, ['A'], from, 900)] });
    expect(names(gap(750))).toEqual(['P0']);
    expect(names(gap(751))).toEqual([]);
  });

  it('asks a pause shorter than 10 minutes for the whole of it', () => {
    const cal = (start) => ({ courts: ['A'], days: [{ day: 1, breaks: [brk(0, 720, 725)] }], competitions: [comp('a', 1, ['A'], start, 900)] });
    expect(names(cal(720))).toEqual(['P0']);
    expect(names(cal(725))).toEqual([]);
  });

  it('judges every day, the ones off screen included, and lists a pause once', () => {
    const daily = brk(0, 720, 780);
    const cal = (day2Comp) => ({
      courts: ['A'],
      days: [{ day: 1, breaks: [daily] }, { day: 2, breaks: [daily, brk(1, 600, 630)] }],
      competitions: [comp('one', 1, ['A'], 540, 900), ...(day2Comp ? [comp('two', 2, ['A'], 540, 900)] : [])],
    });
    expect(names(cal(false))).toEqual([]);
    const hidden = coveredPauses(cal(true), HOURS);
    expect(hidden.map((p) => [p.name, p.days])).toEqual([['P0', [1, 2]], ['P1', [2]]]);
  });

  it('counts a placeholder by the height it is drawn at', () => {
    const cal = {
      courts: ['A'],
      days: [{ day: 1, breaks: [brk(0, 720, 760)] }],
      competitions: [comp('p', 1, ['A'], 720, 730, { lengthSource: 'minimum' })],
    };
    expect(names(cal)).toEqual(['P0']);
  });

  it('agrees with pauseLabelStretch when a placeholder\'s drawn height covers a following pause', () => {
    const cal = {
      courts: ['A'],
      days: [{ day: 1, breaks: [brk(0, 720, 745, { courts: ['A'] })] }],
      competitions: [comp('p', 1, ['A'], 700, 710, { lengthSource: 'minimum' })],
    };
    expect(names(cal)).toEqual(['P0']);
    const blocks = [{ startMins: 700, endMins: 710, isPlaceholder: true, minCourtIdx: 0, maxCourtIdx: 0 }];
    expect(pauseLabelStretch(blocks, 1, 720, 745, [0])).toBeNull();
  });

  it('finds a pause a later pause covers, and names that pause', () => {
    const cal = (breaks) => ({ courts: ['A', 'B'], days: [{ day: 1, breaks }], competitions: [] });
    const lunch = brk(0, 720, 780, { name: 'Lunch', courts: ['A'] });
    const party = brk(1, 700, 800, { name: 'Closing party' });
    // The later one is drawn on top, so only the earlier one is hidden.
    const hidden = coveredPauses(cal([lunch, party]), HOURS);
    expect(hidden.map((p) => p.name)).toEqual(['Lunch']);
    expect(hidden[0].behind).toEqual({ competitions: false, pauses: ['Closing party'] });
    expect(names(cal([party, lunch]))).toEqual([]);
    // A band matches go on through is still drawn on top, so it covers too; one on other shiaijo or other minutes covers nothing.
    expect(names(cal([lunch, { ...party, matchesGoOn: true }]))).toEqual(['Lunch']);
    expect(names(cal([lunch, { ...party, courts: ['B'] }]))).toEqual([]);
    expect(names(cal([lunch, { ...party, startMins: 780, endMins: 800 }]))).toEqual([]);
  });

  it('says a pause is behind both the competitions and a later pause when both cover it', () => {
    const cal = {
      courts: ['A'],
      days: [{ day: 1, breaks: [brk(0, 720, 780), brk(1, 750, 800)] }],
      competitions: [comp('a', 1, ['A'], 700, 750)],
    };
    const hidden = coveredPauses(cal, HOURS);
    expect(hidden.map((p) => p.name)).toEqual(['P0']);
    expect(hidden[0].behind).toEqual({ competitions: true, pauses: ['P1'] });
  });

  it('finds nothing with no competitions or no pauses', () => {
    expect(coveredPauses({ courts: ['A'], days: [{ day: 1, breaks: [brk(0, 720, 780)] }], competitions: [] }, HOURS)).toEqual([]);
    expect(coveredPauses({ courts: ['A'], days: [{ day: 1 }], competitions: [comp('a', 1, ['A'], 540, 900)] }, HOURS)).toEqual([]);
    expect(coveredPauses(null, HOURS)).toEqual([]);
  });
});

describe('admin_calendar pure layout helper', () => {
  describe('exported constants', () => {
    it('matches required specification values', () => {
      expect(MOUSE_SLOP_PX).toBe(6);
      expect(TOUCH_SLOP_PX).toBe(10);
      expect(MIN_LANE_PX).toBe(110);
      expect(CLOCK_COL_PX).toBe(52);
      expect(PHONE_MAX_PX).toBe(720);
      expect(PHONE_LANE_PX).toBe(76);
      expect(PLACEHOLDER_MIN_PX).toBe(52);
      expect(REFRESH_DEBOUNCE_MS).toBe(1000);
      expect(PX_PER_MINUTE).toBe(1);
    });
  });

  describe('daysShown and lane width at 2, 4, 8 and 12 shiaijo on 1280 px', () => {
    const width = 1280; // gridWidth = 1280 - 52 = 1228
    const tournamentDays = 6;

    it('handles 2 shiaijo', () => {
      // 1228 / (2 * 110) = floor(1228 / 220) = 5 -> capped at min(4, 6) = 4
      const daysShown = computeDaysShown({ width, shiaijoCount: 2, tournamentDays });
      expect(daysShown).toBe(4);

      const layout = calendarLayout({
        calendar: {
          days: Array.from({ length: 6 }, (_, i) => ({ day: i + 1 })),
          courts: ['A', 'B'],
        },
        width,
      });
      expect(layout.daysShown).toBe(4);
      // 1228 / (4 * 2) = floor(1228 / 8) = 153 px
      expect(layout.laneWidth).toBe(153);
    });

    it('handles 4 shiaijo', () => {
      // 1228 / (4 * 110) = floor(1228 / 440) = 2
      const daysShown = computeDaysShown({ width, shiaijoCount: 4, tournamentDays });
      expect(daysShown).toBe(2);

      const layout = calendarLayout({
        calendar: {
          days: Array.from({ length: 6 }, (_, i) => ({ day: i + 1 })),
          courts: ['A', 'B', 'C', 'D'],
        },
        width,
      });
      expect(layout.daysShown).toBe(2);
      // 1228 / (2 * 4) = floor(1228 / 8) = 153 px
      expect(layout.laneWidth).toBe(153);
    });

    it('handles 8 shiaijo', () => {
      // 1228 / (8 * 110) = floor(1228 / 880) = 1
      const daysShown = computeDaysShown({ width, shiaijoCount: 8, tournamentDays });
      expect(daysShown).toBe(1);

      const layout = calendarLayout({
        calendar: {
          days: Array.from({ length: 6 }, (_, i) => ({ day: i + 1 })),
          courts: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'],
        },
        width,
      });
      expect(layout.daysShown).toBe(1);
      // 1228 / (1 * 8) = floor(1228 / 8) = 153 px
      expect(layout.laneWidth).toBe(153);
    });

    it('handles 12 shiaijo', () => {
      // 1228 / (12 * 110) = floor(1228 / 1320) = 0 -> clamped to 1
      const daysShown = computeDaysShown({ width, shiaijoCount: 12, tournamentDays });
      expect(daysShown).toBe(1);

      const courts = Array.from({ length: 12 }, (_, i) => String.fromCharCode(65 + i));
      const layout = calendarLayout({
        calendar: {
          days: Array.from({ length: 6 }, (_, i) => ({ day: i + 1 })),
          courts,
        },
        width,
      });
      expect(layout.daysShown).toBe(1);
      // lanes require at least MIN_LANE_PX (110 px), so dayGridWidth = 12 * 110 = 1320 px > 1228 px
      expect(layout.laneWidth).toBe(110);
      expect(layout.dayGridWidth).toBe(1320);
      expect(layout.lanesScrollSideways).toBe(true);
    });
  });

  describe('16 shiaijo on 1024 px (lanes scroll sideways)', () => {
    it('sets daysShown to 1, clamps laneWidth to MIN_LANE_PX, and marks sideways scroll', () => {
      const courts = Array.from({ length: 16 }, (_, i) => `Court ${i + 1}`);
      const layout = calendarLayout({
        calendar: {
          days: [{ day: 1 }, { day: 2 }],
          courts,
        },
        width: 1024,
      });
      expect(layout.daysShown).toBe(1);
      expect(layout.laneWidth).toBe(110);
      expect(layout.dayGridWidth).toBe(16 * 110); // 1760 px
      expect(layout.lanesScrollSideways).toBe(true);
    });
  });

  describe('phone width (one day, 76 px lanes)', () => {
    it('enforces 1 day and at least 76 px lanes on width <= 720 px or phone: true', () => {
      const courts = ['A', 'B', 'C', 'D'];
      const layout = calendarLayout({
        calendar: {
          days: [{ day: 1 }, { day: 2 }, { day: 3 }],
          courts,
        },
        width: 375,
        phone: true,
      });
      expect(layout.isPhone).toBe(true);
      expect(layout.daysShown).toBe(1);
      // four lanes fill the 375 px phone beside the 52 px clock column
      expect(layout.laneWidth).toBe(Math.floor((375 - 52) / 4));
    });

    it('keeps 76 px lanes and scrolls sideways when the shiaijo do not fit a phone', () => {
      const layout = calendarLayout({
        calendar: { days: [{ day: 1 }], courts: ['A', 'B', 'C', 'D', 'E', 'F'] },
        width: 375,
        phone: true,
      });
      expect(layout.daysShown).toBe(1);
      expect(layout.laneWidth).toBe(76);
      expect(layout.lanesScrollSideways).toBe(true);
    });
  });

  describe('hour range', () => {
    it('shows 07:00 to 21:00 with nothing placed, or a short day placed', () => {
      const short = { competitions: [{ id: 'c1', placement: { placed: true, windows: { A: { start: 570, end: 630 } } } }] };
      for (const cal of [null, { competitions: [] }, short]) {
        expect(computeHourRange(cal)).toMatchObject({ startHour: 7, endHour: 21, totalMinutes: 840 });
      }
    });

    it('widens to whole hours: earliest start less 1 h and latest end plus 1 h', () => {
      const calendar = {
        competitions: [
          {
            id: 'c1',
            placement: {
              placed: true,
              windows: {
                A: { start: 390, end: 1290 }, // 06:30 to 21:30
              },
            },
          },
        ],
      };
      // 390 - 60 = 330 -> floor(330 / 60) = 5
      // 1290 + 60 = 1350 -> ceil(1350 / 60) = 23
      const hr = computeHourRange(calendar);
      expect(hr.startHour).toBe(5);
      expect(hr.endHour).toBe(23);
      expect(hr.hours).toHaveLength(19);
      expect(hr.totalMinutes).toBe(1080);
    });
  });

  describe('paging', () => {
    it('pages days in groups and computes correct labels and boundaries', () => {
      const days = Array.from({ length: 6 }, (_, i) => ({ day: i + 1 }));
      const p1 = computePaging({ days, daysShown: 4, page: 0 });
      expect(p1.totalPages).toBe(2);
      expect(p1.currentPage).toBe(0);
      expect(p1.hasPrev).toBe(false);
      expect(p1.hasNext).toBe(true);
      expect(p1.label).toBe('Days 1 to 4 of 6');
      expect(p1.visibleDays.map(d => d.day)).toEqual([1, 2, 3, 4]);

      const p2 = computePaging({ days, daysShown: 4, page: 1 });
      expect(p2.currentPage).toBe(1);
      expect(p2.hasPrev).toBe(true);
      expect(p2.hasNext).toBe(false);
      expect(p2.label).toBe('Days 5 to 6 of 6');
      expect(p2.visibleDays.map(d => d.day)).toEqual([5, 6]);
    });
  });

  describe('off-screen overlap detection', () => {
    it('detects an overlap on a hidden day and formats the label', () => {
      const calendar = {
        days: Array.from({ length: 6 }, (_, i) => ({ day: i + 1 })),
        competitions: [
          {
            id: 'c1',
            name: 'Senior Individual',
            placement: {
              placed: true,
              day: 6,
              windows: { B: { start: 600, end: 720 } },
            },
            clashPartners: ['c2'],
          },
          {
            id: 'c2',
            name: 'Junior Individual',
            placement: {
              placed: true,
              day: 6,
              windows: { B: { start: 660, end: 780 } },
            },
            clashPartners: ['c1'],
          },
        ],
      };

      // When visible days are Days 1..4 (page 0), Day 6 is off screen
      const currentPageDays = [{ day: 1 }, { day: 2 }, { day: 3 }, { day: 4 }];
      const offScreen = detectOffScreenOverlaps({ calendar, currentPageDays });
      expect(offScreen).toHaveLength(1);
      expect(offScreen[0].day).toBe(6);
      expect(offScreen[0].label).toBe('Overlap on Day 6, Shiaijo B');

      // With the tournament's dates the label names the day the way the rest
      // of the page does.
      const dated = detectOffScreenOverlaps({
        calendar: { ...calendar, days: [{ day: 6, date: '21-05-2026' }] },
        currentPageDays,
      });
      expect(dated[0].label).toBe('Overlap on Thu 21 May (Day 6), Shiaijo B');
    });
  });

  describe('placeholder min height', () => {
    it('ensures placeholder blocks have at least PLACEHOLDER_MIN_PX height', () => {
      const calendar = {
        competitions: [
          {
            id: 'p1',
            name: 'New Division',
            placement: {
              placed: true,
              day: 1,
              courts: ['A'],
              lengthSource: 'minimum',
              lengthReason: 'no_participants',
              windows: { A: { start: 600, end: 620 } }, // 20 minutes
            },
          },
        ],
      };

      const blocks = computeBlocksLayout({
        calendar,
        visibleDays: [{ day: 1 }],
        courts: ['A'],
        laneWidth: 150,
        startHour: 8,
        endHour: 18,
      });

      expect(blocks).toHaveLength(1);
      expect(blocks[0].isPlaceholder).toBe(true);
      expect(blocks[0].height).toBe(PLACEHOLDER_MIN_PX); // 52 px despite 20 min span
    });
  });

  describe('clipping past midnight', () => {
    it('clips visual height at midnight (1440 mins) and flags pastMidnight', () => {
      const calendar = {
        competitions: [
          {
            id: 'm1',
            name: 'Night Championship',
            placement: {
              placed: true,
              day: 1,
              courts: ['A'],
              pastMidnight: true,
              windows: { A: { start: 1320, end: 1480 } }, // 22:00 to 00:40 (+1d)
            },
          },
        ],
      };

      const blocks = computeBlocksLayout({
        calendar,
        visibleDays: [{ day: 1 }],
        courts: ['A'],
        laneWidth: 150,
        startHour: 8,
        endHour: 24,
      });

      expect(blocks).toHaveLength(1);
      expect(blocks[0].pastMidnight).toBe(true);
      expect(blocks[0].effectiveEnd).toBe(1440);
      expect(blocks[0].height).toBe((1440 - 1320) * PX_PER_MINUTE); // 120 px
    });
  });

  describe('overlapping blocks cascade', () => {
    const comp = (id, name, courts, start, end) => ({
      id, name,
      placement: { placed: true, day: 1, courts, lengthSource: 'estimate', windows: Object.fromEntries(courts.map((c) => [c, { start, end }])) },
    });
    const layout = (competitions) => computeBlocksLayout({
      calendar: { competitions }, visibleDays: [{ day: 1 }], courts: ['A', 'B', 'C'], laneWidth: 200, startHour: 8, endHour: 18,
    });

    it('draws the later block after the earlier one, inset from the left, on a shared lane', () => {
      const blocks = layout([comp('late', 'Later', ['A'], 690, 760), comp('early', 'Earlier', ['A', 'B'], 600, 780)]);
      expect(blocks.map((b) => b.comp.id)).toEqual(['early', 'late']);
      expect(blocks[0].left).toBe(0);
      expect(blocks[0].width).toBe(400);
      expect(blocks[1].left).toBe(CASCADE_PX);
      expect(blocks[1].width).toBe(200 - CASCADE_PX);
    });

    it('leaves blocks on other lanes, or at other times, where they are', () => {
      const blocks = layout([comp('a', 'On A', ['A'], 600, 700), comp('b', 'On B', ['B'], 630, 700), comp('a2', 'On A later', ['A'], 700, 760)]);
      expect(blocks.map((b) => b.left)).toEqual([0, 200, 0]);
    });

    it('draws a block that starts with an earlier one at its real time, over the earlier one\'s right half', () => {
      const blocks = layout([comp('k', 'Kids Individual', ['A'], 600, 683), comp('l', 'Ladies Kata', ['A'], 600, 650)]);
      const top = (600 - 8 * 60) * PX_PER_MINUTE;
      // Both at their real start and end.
      expect(blocks.map((b) => [b.top, b.top + b.height])).toEqual([[top, top + 83], [top, top + 50]]);
      // The second covers the first's right half and is drawn on top (after it).
      expect(blocks.map((b) => b.comp.id)).toEqual(['k', 'l']);
      expect(blocks.map((b) => [b.left, b.width])).toEqual([[0, 200], [100, 100]]);
      // The first's text wraps in its uncovered left half.
      expect(blocks[0].coveredRight).toBe(100);
      expect(blocks[1].coveredRight).toBe(0);
    });

    it('steps a third block that starts with two others one step further in than the second', () => {
      const three = layout([comp('a', 'First', ['A'], 600, 800), comp('b', 'Second', ['A'], 600, 800), comp('c', 'Third', ['A'], 600, 800)]);
      const top = (600 - 8 * 60) * PX_PER_MINUTE;
      expect(three.map((b) => b.top)).toEqual([top, top, top]);
      expect(three.map((b) => b.left)).toEqual([0, 100, 100 + CASCADE_PX]);
      // Each keeps its text to the part the next one leaves in view.
      expect(three[0].coveredRight).toBe(100);
      expect(three[1].coveredRight).toBe(50);
      // On a phone's narrow lane it still overlaps at its real time, a quarter of the lane apart.
      const narrow = computeBlocksLayout({
        calendar: { competitions: [comp('a', 'First', ['A'], 600, 683), comp('b', 'Second', ['A'], 600, 650)] },
        visibleDays: [{ day: 1 }], courts: ['A'], laneWidth: 78, startHour: 8, endHour: 18,
      });
      expect(narrow.map((b) => [b.top, b.left])).toEqual([[top, 0], [top, 39]]);
    });

    it('keeps the earlier block\'s text clear of a later block that covers its right part', () => {
      const blocks = layout([comp('w', 'Wide', ['A', 'B'], 600, 700), comp('s', 'Later on B', ['B'], 630, 700)]);
      expect(blocks[1].left).toBe(200 + CASCADE_PX);
      expect(blocks[0].coveredRight).toBe(400 - (200 + CASCADE_PX));
      // The words keep to its left, so they keep their height.
      expect(blocks[0].coveredFoot).toBe(0);
    });

    it('records how far up a later block is drawn over the earlier one\'s words', () => {
      const [first, second] = layout([comp('a', 'First', ['A'], 600, 740), comp('b', 'Later', ['A'], 720, 800)]);
      expect([first.coveredFoot, second.coveredFoot]).toEqual([20 * PX_PER_MINUTE, 0]);
      // One that takes the right half from the start leaves the words their height,
      const beside = layout([comp('a', 'First', ['A'], 600, 700), comp('b', 'Beside', ['A'], 630, 700)]);
      expect(beside[0].coveredFoot).toBe(0);
      // as does one further across than any line runs.
      const far = layout([comp('w', 'Wide', ['A', 'B', 'C'], 600, 700), comp('s', 'Later on C', ['C'], 630, 700)]);
      expect(far[0].coveredFoot).toBe(0);
    });

    it('moves a wide block\'s words beside a later block drawn over its top', () => {
      const words = (b) => [b.coveredLeft, b.coveredRight, b.coveredFoot];
      // On its first shiaijo: too little room left of it, so right of it.
      const [first] = layout([comp('w', 'Wide', ['A', 'B', 'C'], 600, 750), comp('s', 'Later on A', ['A'], 620, 700)]);
      expect(words(first)).toEqual([200, 0, 0]);
      // Further across, a full line still fits left of it, where the words were.
      const [middle] = layout([comp('w', 'Wide', ['A', 'B', 'C'], 600, 750), comp('s', 'Later on B', ['B'], 620, 700)]);
      expect(words(middle)).toEqual([0, 600 - 300, 0]);
      // Over two of them, the words move past both.
      const [both] = layout([
        comp('w', 'Wide', ['A', 'B', 'C'], 600, 750),
        comp('a', 'Later on A', ['A'], 620, 700), comp('b', 'Later on B', ['B'], 630, 700),
      ]);
      expect(words(both)).toEqual([400, 0, 0]);
    });

    it('steps a third clash further in, and keeps at least half the width', () => {
      const blocks = layout([comp('1', 'One', ['A'], 600, 900), comp('2', 'Two', ['A'], 670, 900), comp('3', 'Three', ['A'], 740, 900)]);
      expect(blocks.map((b) => b.left)).toEqual([0, CASCADE_PX, 2 * CASCADE_PX]);
      const deep = computeBlocksLayout({
        calendar: { competitions: Array.from({ length: 8 }, (_, i) => comp(String(i), `C${i}`, ['A'], 600 + i, 800)) },
        visibleDays: [{ day: 1 }], courts: ['A'], laneWidth: 76, startHour: 8, endHour: 18,
      });
      // A quarter of each block always stays in view.
      for (const b of deep) expect(b.width).toBeGreaterThanOrEqual(19);
      // Starting a minute apart, the second takes the right half of the first.
      expect(deep[1].left).toBe(38);
      // A narrow lane insets a later start by a quarter of the lane, not the full step.
      const narrow = computeBlocksLayout({
        calendar: { competitions: [comp('x', 'X', ['A'], 600, 900), comp('y', 'Y', ['A'], 700, 900)] },
        visibleDays: [{ day: 1 }], courts: ['A'], laneWidth: 76, startHour: 8, endHour: 18,
      });
      expect(narrow[1].left).toBe(19);
    });
  });

  describe('lane widths', () => {
    const calendar = { courts: ['A', 'B', 'C'], days: [{ day: 1, date: '16-05-2026' }, { day: 2, date: '17-05-2026' }], competitions: [] };
    it('keeps a phone\'s lanes at the plan\'s 76 px at least, and scrolls only when they do not fit', () => {
      const tight = calendarLayout({ calendar, width: 240, phone: true });
      expect(tight.laneWidth).toBe(PHONE_LANE_PX);
      expect(tight.lanesScrollSideways).toBe(true);
      const phone = calendarLayout({ calendar, width: 320, phone: true });
      expect(phone.laneWidth).toBeGreaterThanOrEqual(PHONE_LANE_PX);
      expect(phone.lanesScrollSideways).toBe(false);
    });
    it('shares the inside of the grid\'s frame, not the page\'s width, so lanes that fit do not scroll', () => {
      // A 375 px phone: 16 px page padding each side and the frame's 1 px border.
      const layoutAt375 = calendarLayout({ calendar, width: 375, frameWidth: 341, phone: true });
      expect(layoutAt375.laneWidth).toBe(Math.floor((341 - CLOCK_COL_PX) / 3));
      expect(CLOCK_COL_PX + layoutAt375.dayGridWidth).toBeLessThanOrEqual(341);
      expect(layoutAt375.lanesScrollSideways).toBe(false);
      // The page's width still decides the phone layout.
      expect(calendarLayout({ calendar, width: 1280, frameWidth: 1214 }).isPhone).toBe(false);
    });
  });

  describe('a raised block', () => {
    it('takes its full width back on hover or focus, over the block that covers it', () => {
      const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'css', 'styles.css'), 'utf8');
      const rule = css.match(/\.cal-block:hover,\s*\.cal-block:focus-within\s*\{([^}]*)\}/g) || [];
      const body = rule.join('\n');
      expect(body).toMatch(/--cal-covered:\s*0px\s*!important/);
      expect(body).toMatch(/--cal-covered-left:\s*0px\s*!important/);
      expect(body).toMatch(/--cal-covered-foot:\s*0px\s*!important/);
            // The short block still lifts.
      expect(body).toMatch(/min-height:\s*52px/);
    });
    it('keeps the lines beside a raised block\'s Move button clear of it', () => {
      const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'css', 'styles.css'), 'utf8');
      const fine = [...css.matchAll(/@media \(pointer: fine\)\s*\{([\s\S]*?)\n\}/g)]
        .map((m) => m[1]).find((body) => body.includes('.cal-block'));
      expect(fine).toMatch(/\.cal-block--movable:hover \.cal-block__content::before/);
      expect(fine).toMatch(/\.cal-block--movable:focus-within \.cal-block__content::before/);
      expect(fine).toMatch(/float:\s*right/);
    });
  });

  describe('cascadeBlocks', () => {
    const lane = (name, startMins, endMins, height) => ({
      comp: { name }, day: 1, minCourtIdx: 0, maxCourtIdx: 0, left: 0, width: 200, top: startMins, startMins, endMins, height,
    });
    it('insets a block only when its minutes overlap an earlier one, not when a drawn height runs past its end', () => {
      const after = cascadeBlocks([lane('Unknown', 540, 570, 52), lane('Next', 570, 630, 60)], 200);
      expect(after.map((b) => [b.left, b.width, b.coveredRight])).toEqual([[0, 200, 0], [0, 200, 0]]);

      const during = cascadeBlocks([lane('Unknown', 540, 570, 52), lane('Next', 565, 630, 65)], 200);
      expect(during[1].cascadeDepth).toBe(1);
      expect(during[1].left).toBeGreaterThan(0);
      expect(during[0].coveredRight).toBeGreaterThan(0);
    });
  });

  describe('touchMoveFits', () => {
    it('fits a touch screen\'s Move beside the name from 46 px, and under it from 68 px', () => {
      expect(MOVE_ROW_PX).toBe(46);
      expect(NAME_ROW_PX + MOVE_ROW_PX).toBe(68);
      expect(touchMoveFits(45, false)).toBe(false);
      expect(touchMoveFits(46, false)).toBe(true);
      expect(touchMoveFits(67, true)).toBe(false);
      expect(touchMoveFits(68, true)).toBe(true);
    });
    it('draws every block at its real length on a touch screen: no minimum height for a movable block', () => {
      const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'css', 'styles.css'), 'utf8');
      const coarse = (css.match(/@media \(pointer: coarse\)\s*\{[\s\S]*?\n\}/g) || []).join('\n');
      const rules = coarse.match(/[^{}]*cal-block--movable[^{}]*\{[^}]*\}/g) || [];
      for (const r of rules) expect(r).not.toMatch(/min-height/);
      expect(coarse).toMatch(/\.cal-block--name-only:hover,\s*\.cal-block--name-only:focus-within\s*\{\s*min-height:\s*22px;/);
      // The same least height a tapped block has at rest, so it does not shrink under the finger.
      expect(css).toMatch(/\n\.cal-block \{[^}]*min-height:\s*22px;/);
    });
  });

  describe('showsNameOnly and finishLineFits', () => {
    const block = (height, width = 265) => ({ height, width, coveredRight: 0, short: height < 48 });
    const tablet = { movable: true, coarse: true, phone: false };
    it('shows only the name where a touch tablet has no room for Move, and on a touch phone\'s short block', () => {
      expect(showsNameOnly(block(45), tablet)).toBe(true);
      expect(showsNameOnly(block(46), tablet)).toBe(false);
      expect(showsNameOnly(block(67, 110), tablet)).toBe(true);
      expect(showsNameOnly(block(68, 110), tablet)).toBe(false);
      expect(showsNameOnly({ ...block(60), coveredRight: 150 }, tablet)).toBe(true);
      expect(showsNameOnly(block(40), { ...tablet, movable: false })).toBe(false);
      expect(showsNameOnly(block(40), { ...tablet, coarse: false })).toBe(false);
      expect(showsNameOnly(block(47, 76), { movable: false, coarse: true, phone: true })).toBe(true);
      expect(showsNameOnly(block(60, 76), { movable: true, coarse: true, phone: true })).toBe(false);
    });
    it('gives the expected finish a line unless the block is short, name-only or all name and Move row', () => {
      expect(finishLineFits(block(47), { ...tablet, coarse: false })).toBe(false);
      expect(finishLineFits(block(48), { ...tablet, coarse: false })).toBe(true);
      expect(finishLineFits(block(67, 110), tablet)).toBe(false);
      const least = NAME_ROW_PX + FINISH_ROW_PX + MOVE_ROW_PX;
      expect(least).toBe(84);
      expect(finishLineFits(block(least - 1, 110), tablet)).toBe(false);
      expect(finishLineFits(block(least, 110), tablet)).toBe(true);
      // With no Move button there is no row to keep clear of.
      expect(finishLineFits(block(68, 110), { ...tablet, movable: false })).toBe(true);
      expect(finishLineFits(block(68, 76), { ...tablet, phone: true })).toBe(true);
    });
  });

  describe('calendar CSS layering and pause bands', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'css', 'styles.css'), 'utf8');
    const ruleBody = (selectorPattern) => {
      const m = css.match(new RegExp(`${selectorPattern}\\s*\\{([^}]*)\\}`));
      expect(m).not.toBeNull();
      return m[1];
    };
    const zIndexOf = (selectorPattern) => {
      const m = ruleBody(selectorPattern).match(/z-index:\s*(\d+)/);
      expect(m).not.toBeNull();
      return Number(m[1]);
    };

    it('dashes all four sides of a part pause band when matches go on', () => {
      const body = ruleBody('\\.cal-pause-band--part\\.cal-pause-band--matches-go-on');
      expect(body).toMatch(/border-left-style:\s*dashed;/);
      expect(body).toMatch(/border-right-style:\s*dashed;/);
    });

    it('lifts a focused edit pause band above the blocks layer', () => {
      const body = ruleBody('\\.cal-pause-band--edit:focus-visible');
      expect(body).toMatch(/z-index:\s*3;/);
    });

    it('lets a focused covered pause band only grow, keeping the height a taller pause has', () => {
      const body = ruleBody('\\.cal-pause-band--edit:focus-visible:has\\(> \\.sr-only\\)');
      expect(body).toMatch(/min-height:\s*max-content;/);
      expect(body).not.toMatch(/height:\s*auto/);
    });

    it('breaks a long word in any pause band\'s name rather than run into the next lane', () => {
      expect(ruleBody('\\n\\.cal-pause-band__label')).toMatch(/overflow-wrap:\s*anywhere;/);
    });

    it('keeps space between the unused-pause lines on a touch screen', () => {
      const coarse = (css.match(/@media \(pointer: coarse\)\s*\{[\s\S]*?\n\}/g) || []).join('\n');
      expect(coarse).toMatch(/\.cal-unused-pauses\s*\{\s*gap:\s*8px;/);
    });

    it('keeps the sticky viewer header and tabs above the sticky calendar clock column', () => {
      const headZ = zIndexOf('\\.viewer__head');
      const tabsZ = zIndexOf('\\.viewer__tabs');
      const clockZ = zIndexOf('\\.cal-clock-col');
      expect(headZ).toBeGreaterThan(clockZ);
      expect(tabsZ).toBeGreaterThan(clockZ);
      expect(headZ).toBeGreaterThan(tabsZ);
    });
  });

  describe('pauseLabelLane', () => {
    it('puts a pause\'s name in the first lane no block covers during it, or null when all are covered', () => {
      const blocks = [{ startMins: 570, endMins: 900, minCourtIdx: 0, maxCourtIdx: 0 }];
      expect(pauseLabelLane(blocks, 3, 750, 810)).toBe(1);
      expect(pauseLabelLane(blocks, 3, 1000, 1060)).toBe(0);
      expect(pauseLabelLane([{ ...blocks[0], maxCourtIdx: 2 }], 3, 750, 810)).toBeNull();
    });

    it('uses a partially covered lane when at least 10 free minutes remain, and returns null under 10', () => {
      const fullOtherLanes = { startMins: 570, endMins: 900, minCourtIdx: 1, maxCourtIdx: 2 };
      expect(pauseLabelLane([{ startMins: 570, endMins: 765, minCourtIdx: 0, maxCourtIdx: 0 }, fullOtherLanes], 3, 750, 810)).toBe(0);
      expect(pauseLabelLane([{ startMins: 570, endMins: 801, minCourtIdx: 0, maxCourtIdx: 0 }, fullOtherLanes], 3, 750, 810)).toBeNull();
    });
  });

  describe('fitBlockLines', () => {
    const line = (offsetTop, offsetHeight) => ({ offsetTop, offsetHeight, style: {} });
    it('clamps the line a block\'s foot cuts to the lines that fit, and leaves out the rest', () => {
      const name = line(0, 15);
      const time = line(17, 14);
      const warn = line(33, 42);
      const meta = line(77, 14);
      const content = { offsetTop: 6, children: [name, time, warn, meta] };
      const open = { clientHeight: 80, querySelector: () => content };
      const root = { querySelectorAll: () => [open] };
      const saved = globalThis.getComputedStyle;
      globalThis.getComputedStyle = (el) => (el === open ? { paddingBottom: '6px', getPropertyValue: () => '' } : { lineHeight: '14px' });
      try {
        fitBlockLines(root);
      } finally {
        globalThis.getComputedStyle = saved;
      }
      expect(name.style).toEqual({});
      expect(time.style.display).toBe('');
      expect(warn.style.display).toBe('-webkit-box');
      expect(warn.style.webkitLineClamp).toBe('2');
      expect(meta.style.display).toBe('none');
    });
    it('keeps a name-only block to the whole name lines that fit, one at least, and none of its other lines', () => {
      const name = line(2, 30);
      const time = line(32, 14);
      const content = { children: [name, time] };
      const frame = { classList: { contains: (c) => c === 'cal-block--name-only' } };
      const open = { clientHeight: 34, querySelector: () => content, closest: () => frame };
      const saved = globalThis.getComputedStyle;
      globalThis.getComputedStyle = (el) => (el === open ? { paddingTop: '2px', paddingBottom: '2px', getPropertyValue: () => '' } : { lineHeight: '15px', getPropertyValue: () => '' });
      try {
        fitBlockLines({ querySelectorAll: () => [open] });
        expect(name.style.webkitLineClamp).toBe('2');
        expect(time.style.display).toBe('none');
        fitBlockLines({ querySelectorAll: () => [{ ...open, clientHeight: 10 }] });
        expect(name.style.webkitLineClamp).toBe('1');
      } finally {
        globalThis.getComputedStyle = saved;
      }
    });
    it('leaves a block that has no height yet alone', () => {
      const meta = line(77, 14);
      const content = { offsetTop: 6, children: [line(0, 15), meta] };
      const root = { querySelectorAll: () => [{ clientHeight: 0, querySelector: () => content }] };
      fitBlockLines(root);
      expect(meta.style.display).toBe('');
      expect(() => fitBlockLines(null)).not.toThrow();
    });
  });

  describe('fitPauseStrips', () => {
    // A box is [top, bottom, left, right]; a name sits at the strip's right edge.
    const rect = (top, bottom, left = 0, right = 200) => ({ top, bottom, left, right });
    const child = (top, bottom, offsetHeight = bottom - top, left = 0, right = 200) => ({
      offsetHeight, getBoundingClientRect: () => rect(top, bottom, left, right),
    });
    const stripAt = ({ top, bottom, left = 0, right = 200, nameRect = null, children = [], slot = null }) => {
      const nameEl = nameRect ? { style: { visibility: 'hidden' }, getBoundingClientRect: () => nameRect } : null;
      const strip = {
        style: { borderTopColor: 'transparent', borderBottomColor: 'transparent' },
        getBoundingClientRect: () => rect(top, bottom, left, right),
        querySelector: (sel) => (sel === '.cal-block-pause-strip__name' ? nameEl : null),
        closest: () => ({ querySelector: (sel) => (sel === '.cal-block__move-slot' ? slot : { children }) }),
      };
      return { strip, nameEl };
    };
    const nameAt = (top, bottom, children, left = 100, right = 180, slot = null) => (
      stripAt({ top: 0, bottom: 100, nameRect: rect(top, bottom, left, right), children, slot })
    );
    const run = (strip) => fitPauseStrips({ querySelectorAll: () => [strip] });

    it('leaves out a name the block\'s lines run through, and shows it where they stop short', () => {
      const lines = [child(0, 15), child(15, 29), child(29, 70)];
      const under = nameAt(40, 55, lines);
      run(under.strip);
      expect(under.nameEl.style.visibility).toBe('hidden');
      const clear = nameAt(75, 90, lines);
      run(clear.strip);
      expect(clear.nameEl.style.visibility).toBe('');
    });
    it('shows a name at the right of a short line that shares its height', () => {
      const short = nameAt(40, 55, [child(29, 70, 41, 0, 60)]);
      run(short.strip);
      expect(short.nameEl.style.visibility).toBe('');
      const meets = nameAt(40, 55, [child(29, 70, 41, 0, 120)]);
      run(meets.strip);
      expect(meets.nameEl.style.visibility).toBe('hidden');
    });
    it('measures the words a line draws, not its whole box', () => {
      const words = (...rects) => {
        const el = document.createElement('div');
        el.textContent = 'Men';
        Object.defineProperty(el, 'offsetHeight', { value: 40 });
        el.getBoundingClientRect = () => rect(29, 70);
        const range = { selectNodeContents() {}, getClientRects: () => rects };
        el.ownerDocument.createRange = () => range;
        return el;
      };
      try {
        const clear = nameAt(40, 55, [words(rect(29, 43, 0, 50))]);
        run(clear.strip);
        expect(clear.nameEl.style.visibility).toBe('');
        const under = nameAt(40, 55, [words(rect(29, 43, 0, 50), rect(43, 57, 90, 150))]);
        run(under.strip);
        expect(under.nameEl.style.visibility).toBe('hidden');
      } finally {
        delete document.createRange;
      }
    });
    it('leaves out a name the block\'s Move button sits under, which is outside its lines', () => {
      const move = (top, bottom, left, right, offsetHeight = bottom - top) => ({
        offsetHeight, getBoundingClientRect: () => rect(top, bottom, left, right),
      });
      const under = nameAt(5, 20, [], 100, 180, move(0, 44, 130, 200));
      run(under.strip);
      expect(under.nameEl.style.visibility).toBe('hidden');
      const below = nameAt(50, 65, [], 100, 180, move(0, 44, 130, 200));
      run(below.strip);
      expect(below.nameEl.style.visibility).toBe('');
      const gone = nameAt(5, 20, [], 100, 180, move(0, 44, 130, 200, 0));
      run(gone.strip);
      expect(gone.nameEl.style.visibility).toBe('');
    });
    it('ignores a line the block has left out', () => {
      const gone = nameAt(40, 55, [child(0, 15), child(40, 55, 0)]);
      run(gone.strip);
      expect(gone.nameEl.style.visibility).toBe('');
    });
    it('hides a strip\'s top or bottom border when that edge crosses a text line\'s words, and resets it when clear', () => {
      const line = [child(40, 54)];
      const bottomCrossed = stripAt({ top: 10, bottom: 47, children: line });
      run(bottomCrossed.strip);
      expect(bottomCrossed.strip.style.borderTopColor).toBe('');
      expect(bottomCrossed.strip.style.borderBottomColor).toBe('transparent');

      const topCrossed = stripAt({ top: 47, bottom: 90, children: line });
      run(topCrossed.strip);
      expect(topCrossed.strip.style.borderTopColor).toBe('transparent');
      expect(topCrossed.strip.style.borderBottomColor).toBe('');

      for (const [top, bottom] of [[60, 90], [54, 90], [10, 40]]) {
        const clear = stripAt({ top, bottom, children: line });
        run(clear.strip);
        expect(clear.strip.style.borderTopColor).toBe('');
        expect(clear.strip.style.borderBottomColor).toBe('');
      }
    });
    it('keeps a part strip\'s border when the block\'s words stop to its left', () => {
      const part = stripAt({ top: 10, bottom: 47, left: 120, right: 240, children: [child(40, 54, 14, 0, 80)] });
      run(part.strip);
      expect(part.strip.style.borderTopColor).toBe('');
      expect(part.strip.style.borderBottomColor).toBe('');
    });
    it('hides a strip border that crosses the Move button, and works on strips with no name', () => {
      const move = (offsetHeight) => ({ offsetHeight, getBoundingClientRect: () => rect(0, 44, 130, 200) });
      const crossed = stripAt({ top: 10, bottom: 60, nameRect: null, slot: move(44) });
      run(crossed.strip);
      expect(crossed.strip.style.borderTopColor).toBe('transparent');
      expect(crossed.strip.style.borderBottomColor).toBe('');

      const hiddenSlot = stripAt({ top: 10, bottom: 60, nameRect: null, slot: move(0) });
      run(hiddenSlot.strip);
      expect(hiddenSlot.strip.style.borderTopColor).toBe('');
      expect(hiddenSlot.strip.style.borderBottomColor).toBe('');
    });
    it('leaves a strip outside any block, and a missing root, alone', () => {
      const nameEl = { style: { visibility: '' } };
      const loose = {
        style: { borderTopColor: 'transparent', borderBottomColor: 'transparent' },
        querySelector: (sel) => (sel === '.cal-block-pause-strip__name' ? nameEl : null),
        closest: () => null,
      };
      run(loose);
      expect(nameEl.style.visibility).toBe('');
      expect(loose.style.borderTopColor).toBe('');
      expect(loose.style.borderBottomColor).toBe('');
      expect(() => fitPauseStrips(null)).not.toThrow();
    });
  });

  describe('shiftLanes', () => {
    const allCourts = ['A', 'B', 'C', 'D'];

    it('shifts a two-shiaijo block to the right', () => {
      expect(shiftLanes(['A', 'B'], allCourts, 1)).toEqual(['B', 'C']);
      expect(shiftLanes(['A', 'B'], allCourts, 2)).toEqual(['C', 'D']);
    });

    it('clamps at the right edge', () => {
      expect(shiftLanes(['A', 'B'], allCourts, 5)).toEqual(['C', 'D']);
    });

    it('clamps at the left edge', () => {
      expect(shiftLanes(['C', 'D'], allCourts, -5)).toEqual(['A', 'B']);
    });
  });
});
