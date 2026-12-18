import { describe, it, expect } from 'vitest';
import { pausesInBlock } from '../calendar_grid.jsx';
import { pauseLabelFit, pauseLabelLane } from '../calendar_layout.jsx';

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
  it('keeps the time\'s height when the words fit in it', () => {
    const fit = pauseLabelFit([], 4, 900, 960, [1], text, 400);
    expect(fit).toMatchObject({ lane: 1, lines: 1, height: 60 });
  });
  it('grows a short pause in a narrow column to the lines its words need', () => {
    const fit = pauseLabelFit([], 4, 900, 915, [1], text, 120);
    expect(fit.lane).toBe(1);
    expect(fit.lines).toBe(Math.ceil((text.length * 6.5) / (120 - 16)));
    expect(fit.height).toBe(fit.lines * 14 + 2);
    expect(fit.height).toBeGreaterThan(15);
  });
  it('looks for a lane free for the grown box, not just the pause, and gives null when none is', () => {
    const after = { startMins: 915, endMins: 1000, minCourtIdx: 1, maxCourtIdx: 1 };
    expect(pauseLabelFit([after], 4, 900, 915, [1, 2], text, 120).lane).toBe(2);
    expect(pauseLabelFit([{ ...after, maxCourtIdx: 2 }], 4, 900, 915, [1, 2], text, 120).lane).toBeNull();
  });
});
