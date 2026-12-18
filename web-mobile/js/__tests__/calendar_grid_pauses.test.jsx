import { describe, it, expect } from 'vitest';
import { pausesInBlock } from '../calendar_grid.jsx';
import { pauseLabelFit, pauseLabelLane, pauseNeeds, timeScale } from '../calendar_layout.jsx';

const makeBlock = (courts, startMins = 570, endMins = 840) => ({
  startMins,
  endMins,
  comp: {
    id: 'c1',
    name: 'Test',
    placement: courts === undefined ? {} : { courts },
  },
});

const lunchB = { name: 'Lunch B', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: ['B'] };
const lunchAll = { name: 'Lunch All', start: '12:00', end: '13:00', startMins: 720, endMins: 780 };
const lunchNone = { name: 'Lunch None', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: [] };

describe('pausesInBlock', () => {
  it('excludes a pause held only on shiaijo the block does not run on', () => {
    expect(pausesInBlock([lunchB], makeBlock(['A']))).toEqual([]);
  });

  it('includes a pause when it holds at least one of the block shiaijo', () => {
    expect(pausesInBlock([lunchB], makeBlock(['B']))).toEqual([lunchB]);
    expect(pausesInBlock([lunchB], makeBlock(['A', 'B']))).toEqual([lunchB]);
  });

  it('includes a pause with no courts field on every overlapping block', () => {
    expect(pausesInBlock([lunchAll], makeBlock(['A']))).toEqual([lunchAll]);
    expect(pausesInBlock([lunchAll], makeBlock(['B']))).toEqual([lunchAll]);
  });

  it('excludes a pause with an empty courts array from every block', () => {
    expect(pausesInBlock([lunchNone], makeBlock(['A']))).toEqual([]);
    expect(pausesInBlock([lunchNone], makeBlock([]))).toEqual([]);
    expect(pausesInBlock([lunchNone], makeBlock(undefined))).toEqual([]);
  });

  it('keeps legacy inclusion when block placement.courts is empty or missing, except for matchesGoOn or courts: []', () => {
    expect(pausesInBlock([lunchB, lunchAll, lunchNone], makeBlock([]))).toEqual([lunchB, lunchAll]);
    expect(pausesInBlock([lunchB, lunchAll, lunchNone], makeBlock(undefined))).toEqual([lunchB, lunchAll]);
    expect(pausesInBlock([{ ...lunchB, matchesGoOn: true }], makeBlock(['B']))).toEqual([]);
  });
});

describe('pauseLabelLane with candidate lanes', () => {
  it('picks the first uncovered lane among candidates and returns null when all are covered', () => {
    const blocks = [{ startMins: 700, endMins: 800, minCourtIdx: 1, maxCourtIdx: 1 }];
    expect(pauseLabelLane(blocks, 4, 720, 780, [1, 2])).toBe(2);
    expect(pauseLabelLane([], 4, 720, 780, [1, 2])).toBe(1);

    const allCovered = [{ startMins: 700, endMins: 800, minCourtIdx: 1, maxCourtIdx: 2 }];
    expect(pauseLabelLane(allCovered, 4, 720, 780, [1, 2])).toBeNull();
  });
});

describe('pauseLabelFit', () => {
  const text = 'Equipment check 15:00 to 15:15';
  it('needs one line when the words fit the column', () => {
    expect(pauseLabelFit([], 4, 900, 960, [1], text, 400)).toMatchObject({ lane: 1, lines: 1, height: 16 });
  });
  it('needs the lines its words wrap to in a narrow column', () => {
    const fit = pauseLabelFit([], 4, 900, 915, [1], text, 120);
    expect(fit.lane).toBe(1);
    expect(fit.lines).toBe(Math.ceil((text.length * 6.5) / (120 - 16)));
    expect(fit.height).toBe(fit.lines * 14 + 2);
  });
  it('wraps inside the free columns of the run and gives null when a block covers them all', () => {
    const over = { startMins: 910, endMins: 1000, minCourtIdx: 1, maxCourtIdx: 1 };
    expect(pauseLabelFit([over], 4, 900, 915, [1, 2], text, 120).lane).toBe(2);
    expect(pauseLabelFit([{ ...over, maxCourtIdx: 2 }], 4, 900, 915, [1, 2], text, 120).lane).toBeNull();
    // A block that starts when the pause ends does not cover it.
    expect(pauseLabelFit([{ ...over, startMins: 915 }], 4, 900, 915, [1, 2], text, 120).lane).toBe(1);
  });
});

describe('timeScale', () => {
  it('is one pixel a minute with no needs, and reads a place back to its minute', () => {
    const scale = timeScale(420);
    expect(scale.px(480)).toBe(60);
    expect(scale.minutes(60)).toBe(480);
  });
  it('makes a pause as tall as it needs and moves everything after it down', () => {
    const scale = timeScale(420, [{ start: 900, end: 915, px: 30 }]);
    expect(scale.px(900)).toBe(480);
    expect(scale.px(915)).toBe(510);
    expect(scale.px(930)).toBe(525);
    expect(scale.px(450)).toBe(30);
    expect(scale.minutes(510)).toBe(915);
    expect(scale.minutes(495)).toBe(907.5);
  });
  it('lets the tallest of overlapping needs set the height', () => {
    const scale = timeScale(420, [
      { start: 900, end: 915, px: 30 },
      { start: 900, end: 930, px: 90 },
    ]);
    expect(scale.px(930) - scale.px(900)).toBe(90);
    expect(scale.px(915) - scale.px(900)).toBe(45);
  });
});

describe('pauseNeeds', () => {
  const equipment = (startMins) => ({
    name: 'Equipment check', start: '', end: '', startMins, endMins: startMins + 15, courts: ['B'],
  });
  it('asks room for each band of a pause on some shiaijo, and none for a pause on every shiaijo', () => {
    const days = [{ day: 1, breaks: [equipment(900), { name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780 }] }];
    const needs = pauseNeeds({ days, blocks: [], courts: ['A', 'B', 'C', 'D'], laneWidth: 110 });
    expect(needs).toHaveLength(1);
    expect(needs[0]).toMatchObject({ start: 900, end: 915 });
    expect(needs[0].px).toBeGreaterThan(15);
  });
  it('asks nothing for a band every block covers', () => {
    const block = { day: 1, startMins: 800, endMins: 1000, minCourtIdx: 1, maxCourtIdx: 1 };
    expect(pauseNeeds({ days: [{ day: 1, breaks: [equipment(900)] }], blocks: [block], courts: ['A', 'B'], laneWidth: 110 })).toEqual([]);
  });
});
