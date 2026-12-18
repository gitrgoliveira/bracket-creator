import { describe, it, expect } from 'vitest';
import { pausesInBlock } from '../calendar_grid.jsx';
import { pauseLabelLane } from '../calendar_layout.jsx';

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
  it('picks the first uncovered lane among candidates and stays inside them when all are covered', () => {
    const blocks = [{ startMins: 700, endMins: 800, minCourtIdx: 1, maxCourtIdx: 1 }];
    expect(pauseLabelLane(blocks, 4, 720, 780, [1, 2])).toBe(2);
    expect(pauseLabelLane([], 4, 720, 780, [1, 2])).toBe(1);

    const allCovered = [{ startMins: 700, endMins: 800, minCourtIdx: 1, maxCourtIdx: 2 }];
    expect(pauseLabelLane(allCovered, 4, 720, 780, [1, 2])).toBe(1);
  });
});
