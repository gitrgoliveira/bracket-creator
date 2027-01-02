import { describe, it, expect } from 'vitest';
import { pausesInBlock } from '../calendar_grid.jsx';
import { laterBandCovers, pauseLabelFit, pauseLabelLane, pauseLabelSpan, pauseLabelStretch, pauseNameFit, pauseNeeds, pauseWrapLines, timeScale } from '../calendar_layout.jsx';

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

describe('pauseLabelStretch', () => {
  it('picks the longest free stretch on a single partially covered lane', () => {
    const blocks = [{ startMins: 700, endMins: 735, minCourtIdx: 0, maxCourtIdx: 0 }];
    expect(pauseLabelStretch(blocks, 1, 720, 780, [0])).toEqual({ lane: 0, from: 735, to: 780 });
  });

  it('picks an empty lane over a partially covered one, and breaks ties by earlier lane', () => {
    const partial0 = [{ startMins: 700, endMins: 735, minCourtIdx: 0, maxCourtIdx: 0 }];
    expect(pauseLabelStretch(partial0, 2, 720, 780, [0, 1])).toEqual({ lane: 1, from: 720, to: 780 });
    expect(pauseLabelStretch(partial0, 2, 720, 780)).toEqual({ lane: 1, from: 720, to: 780 });

    expect(pauseLabelStretch([], 2, 720, 780, [0, 1])).toEqual({ lane: 0, from: 720, to: 780 });
    const equal45 = [
      { startMins: 700, endMins: 735, minCourtIdx: 0, maxCourtIdx: 0 },
      { startMins: 765, endMins: 800, minCourtIdx: 1, maxCourtIdx: 1 },
    ];
    expect(pauseLabelStretch(equal45, 2, 720, 780, [0, 1])).toEqual({ lane: 0, from: 735, to: 780 });
  });

  it('returns null when every free stretch is under 10 minutes, or shorter than a short pause', () => {
    expect(pauseLabelStretch([{ startMins: 700, endMins: 771, minCourtIdx: 0, maxCourtIdx: 0 }], 1, 720, 780, [0])).toBeNull();
    expect(pauseLabelStretch([{ startMins: 700, endMins: 770, minCourtIdx: 0, maxCourtIdx: 0 }], 1, 720, 780, [0]))
      .toEqual({ lane: 0, from: 770, to: 780 });

    expect(pauseLabelStretch([], 1, 720, 725, [0])).toEqual({ lane: 0, from: 720, to: 725 });
    expect(pauseLabelStretch([{ startMins: 720, endMins: 721, minCourtIdx: 0, maxCourtIdx: 0 }], 1, 720, 725, [0])).toBeNull();
  });

  it('counts a placeholder by its minimum drawn height when choosing the free stretch', () => {
    const placeholder = { startMins: 700, endMins: 710, isPlaceholder: true, minCourtIdx: 0, maxCourtIdx: 0 };
    expect(pauseLabelStretch([placeholder], 2, 720, 780, [0, 1])).toEqual({ lane: 1, from: 720, to: 780 });
    expect(pauseLabelStretch([placeholder], 2, 720, 780, [0])).toEqual({ lane: 0, from: 752, to: 780 });
    expect(pauseLabelStretch([{ ...placeholder, isPlaceholder: false }], 2, 720, 780, [0]))
      .toEqual({ lane: 0, from: 720, to: 780 });
  });
});

describe('pauseLabelSpan', () => {
  it('counts a placeholder\'s minimum drawn height as covering a neighbouring lane', () => {
    const placeholder = { startMins: 700, endMins: 710, isPlaceholder: true, minCourtIdx: 1, maxCourtIdx: 1 };
    expect(pauseLabelSpan([placeholder], 0, 2, 720, 780)).toBe(1);
    expect(pauseLabelSpan([{ ...placeholder, isPlaceholder: false }], 0, 2, 720, 780)).toBe(3);
  });
});

describe('pauseLabelFit', () => {
  const text = 'Equipment check 15:00 to 15:15';
  it('needs one line when the words fit the column', () => {
    expect(pauseLabelFit([], 4, 900, 960, [1], text, 400)).toMatchObject({ lane: 1, from: 900, to: 960, lines: 1, height: 24 });
  });
  it('needs the lines its words wrap to in a narrow column', () => {
    const fit = pauseLabelFit([], 4, 900, 915, [1], text, 120);
    expect(fit.lane).toBe(1);
    expect(fit.from).toBe(900);
    expect(fit.to).toBe(915);
    expect(fit.lines).toBe(2);
    expect(fit.height).toBe(fit.lines * 15 + 2 + 8);
  });
  it('is at least 24 px tall, the touch target a pause button needs', () => {
    expect(pauseLabelFit([], 4, 900, 915, [1], 'Lunch', 400).height).toBe(24);
  });
  it('keeps clear of a later band, one matches go on through included', () => {
    const later = [{ name: 'Grading', startMins: 900, endMins: 960, courts: ['B'] }];
    const covers = laterBandCovers(later, ['A', 'B']);
    expect(covers).toEqual([{ startMins: 900, endMins: 960, minCourtIdx: 1, maxCourtIdx: 1 }]);
    expect(pauseLabelFit(covers, 2, 900, 960, [0, 1], text, 120)).toMatchObject({ lane: 0, from: 900, to: 960 });
    // A band matches go on through has a clear background, but its name and its button are on top.
    expect(laterBandCovers([{ ...later[0], matchesGoOn: true }], ['A', 'B'])).toEqual(covers);
  });
  it('wraps inside the free columns of the stretch and gives null when no stretch reaches 10 minutes', () => {
    const over = { startMins: 910, endMins: 1000, minCourtIdx: 1, maxCourtIdx: 1 };
    expect(pauseLabelFit([over], 4, 900, 915, [1, 2], text, 120).lane).toBe(2);
    expect(pauseLabelFit([{ ...over, maxCourtIdx: 2 }], 4, 900, 915, [1, 2], text, 120))
      .toMatchObject({ lane: 1, from: 900, to: 910, span: 2 });
    expect(pauseLabelFit([{ ...over, startMins: 906, maxCourtIdx: 2 }], 4, 900, 915, [1, 2], text, 120).lane).toBeNull();
    // A block that starts when the pause ends does not cover it.
    expect(pauseLabelFit([{ ...over, startMins: 915 }], 4, 900, 915, [1, 2], text, 120).lane).toBe(1);
  });
  it('returns the free stretch from and to when a block partially overlaps', () => {
    const partial = { startMins: 700, endMins: 735, minCourtIdx: 0, maxCourtIdx: 0 };
    expect(pauseLabelFit([partial], 2, 720, 780, [0], text, 120))
      .toMatchObject({ lane: 0, from: 735, to: 780, span: 1 });
  });

  it('considers every lane when candidates is omitted', () => {
    expect(pauseLabelFit([], 4, 900, 960, undefined, text, 400))
      .toMatchObject({ lane: 0, from: 900, to: 960, span: 4 });
  });
});

describe('pauseNameFit', () => {
  const text = 'Lunch 12:00 to 13:00';
  const tail = (first, last, startMins = 720, endMins = 740) => ({ startMins, endMins, minCourtIdx: first, maxCourtIdx: last });
  const fitOf = ({ covers = [], tails = [], start = 720, end = 780, candidates, laneWidth = 265 }) => pauseNameFit({
    covers, tails, laneCount: 4, start, end, candidates, text, laneWidth, scale: timeScale(420),
  });
  it('is pauseLabelFit\'s answer with no tail during the pause', () => {
    const planned = pauseLabelFit([], 4, 720, 780, undefined, text, 265);
    expect(fitOf({})).toEqual(planned);
    // One that stops as the pause starts is not in it.
    expect(fitOf({ tails: [tail(0, 3, 700, 720)] })).toEqual(planned);
  });
  it('moves the name to a shiaijo no tail runs through', () => {
    expect(fitOf({ tails: [tail(0, 1)] })).toMatchObject({ lane: 2, from: 720, to: 780, span: 2 });
    expect(fitOf({ tails: [tail(0, 1)], candidates: [1, 2] })).toMatchObject({ lane: 2, span: 1 });
  });
  it('keeps its words clear of a tail on the shiaijo beside it', () => {
    expect(fitOf({ tails: [tail(1, 1)] })).toMatchObject({ lane: 0, span: 1 });
  });
  it('moves the name clear of a tail\'s finish edge when a tail runs through every shiaijo', () => {
    expect(fitOf({ tails: [tail(0, 3, 720, 750)] })).toMatchObject({ lane: 0, from: 750, to: 780, span: 4 });
    // A one-shiaijo day behaves the same.
    const one = pauseNameFit({
      covers: [], tails: [tail(0, 0, 720, 750)], laneCount: 1, start: 720, end: 780, candidates: [0], text, laneWidth: 265, scale: timeScale(420),
    });
    expect(one).toMatchObject({ lane: 0, from: 750, to: 780, span: 1 });
  });
  it('keeps the name clear of a tail\'s opaque finish chip as well as its finish edge', () => {
    // The chip covers 17 px above the tail's end (753..770), so the name moves above it.
    expect(fitOf({ tails: [{ ...tail(0, 3, 720, 770), saysFinish: true }] })).toMatchObject({ lane: 0, from: 720, to: 753, span: 4 });
    // Without the chip only the 2 px finish edge (768..770) is avoided.
    expect(fitOf({ tails: [tail(0, 3, 720, 770)] })).toMatchObject({ lane: 0, from: 720, to: 768, span: 4 });
    // A cut tail that still shows the chip keeps the name clear of the chip.
    expect(fitOf({ tails: [{ ...tail(0, 3, 720, 750), cut: true, saysFinish: true }] })).toMatchObject({ lane: 0, from: 750, to: 780, span: 4 });
  });
  it('leaves the name where the plan puts it when only stripes cross the pause or no free stretch has room', () => {
    // Tail ends past the pause: only blended stripes cross it.
    expect(fitOf({ tails: [tail(0, 3, 720, 800)] })).toMatchObject({ lane: 0, from: 720, to: 780, span: 4 });
    // Cut tail with no chip: no finish edge or chip inside the pause.
    expect(fitOf({ tails: [{ ...tail(0, 3, 720, 750), cut: true }] })).toMatchObject({ lane: 0, from: 720, to: 780, span: 4 });
    // Neither stretch (13 px above, 15 px below) reaches the 24 px label height.
    expect(fitOf({ start: 720, end: 750, tails: [tail(0, 3, 720, 735)] })).toMatchObject({ lane: 0, from: 720, to: 750, span: 4 });
    // With a chip (738..755), neither stretch (18 px above, 20 px below) reaches 24 px.
    expect(fitOf({ start: 720, end: 775, tails: [{ ...tail(0, 3, 720, 755), saysFinish: true }] })).toMatchObject({ lane: 0, from: 720, to: 775, span: 4 });
  });
  it('leaves it there too when the clear shiaijo are covered, or too short for its words', () => {
    const block = (endMins) => ({ startMins: 600, endMins, minCourtIdx: 1, maxCourtIdx: 3 });
    expect(fitOf({ covers: [block(900)], tails: [tail(0, 0)] })).toMatchObject({ lane: 0 });
    // 15 minutes are free there: a stretch the scale gave no room, since the plan put the name elsewhere.
    expect(fitOf({ covers: [block(765)], tails: [tail(0, 0)] })).toMatchObject({ lane: 0 });
    expect(fitOf({ covers: [block(750)], tails: [tail(0, 0)] })).toMatchObject({ lane: 1, from: 750, to: 780 });
  });
});

describe('pauseWrapLines', () => {
  it('counts a line short of its room, as a browser wraps by words', () => {
    // Each word is 6.5 px a letter: two 7-letter words need 91 px and a space 6.5.
    expect(pauseWrapLines('abcdefg abcdefg', 100)).toBe(1);
    expect(pauseWrapLines('abcdefg abcdefg', 95)).toBe(2);
    // Three 6-letter words in 60 px: one to a line, where characters over room reckon two lines.
    expect(pauseWrapLines('abcdef abcdef abcdef', 60)).toBe(3);
  });
  it('breaks a word wider than the room where the line ends', () => {
    expect(pauseWrapLines('abcdefghijklmnopqrst', 65)).toBe(2);
    expect(pauseWrapLines('', 65)).toBe(1);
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
  it('asks room for each band of a pause on some shiaijo and one for a pause on every shiaijo', () => {
    const days = [{ day: 1, breaks: [equipment(900), { name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780 }] }];
    const needs = pauseNeeds({ days, blocks: [], courts: ['A', 'B', 'C', 'D'], laneWidth: 110 });
    expect(needs).toHaveLength(2);
    expect(needs[0]).toMatchObject({ start: 900, end: 915 });
    expect(needs[0].px).toBeGreaterThan(15);
    expect(needs[1]).toMatchObject({ start: 720, end: 780 });
  });
  it('asks room for the free stretch of a pause on every shiaijo that blocks partly cover', () => {
    const lunch = { name: 'Grading', start: '15:30', end: '16:30', startMins: 930, endMins: 990 };
    const block = { day: 1, startMins: 800, endMins: 934, minCourtIdx: 0, maxCourtIdx: 1 };
    const needs = pauseNeeds({ days: [{ day: 1, breaks: [lunch] }], blocks: [block], courts: ['A', 'B'], laneWidth: 110 });
    expect(needs).toHaveLength(1);
    expect(needs[0]).toMatchObject({ start: 934, end: 990 });
  });
  it('asks a pause nothing on a column a later band covers, and the free column its room', () => {
    const early = { name: 'Equipment check', start: '', end: '', startMins: 900, endMins: 960, courts: ['A', 'B'] };
    const later = { name: 'Grading', start: '', end: '', startMins: 900, endMins: 960, courts: ['A'] };
    const needs = pauseNeeds({ days: [{ day: 1, breaks: [early, later] }], blocks: [], courts: ['A', 'B'], laneWidth: 110 });
    expect(needs).toHaveLength(2);
    // The earlier band's words go to the column B, a single column wide, so they wrap taller.
    const alone = pauseNeeds({ days: [{ day: 1, breaks: [early] }], blocks: [], courts: ['A', 'B'], laneWidth: 110 });
    expect(needs[0].px).toBeGreaterThanOrEqual(alone[0].px);
    const covering = { ...later, courts: ['A', 'B'] };
    expect(pauseNeeds({ days: [{ day: 1, breaks: [early, covering] }], blocks: [], courts: ['A', 'B'], laneWidth: 110 })).toHaveLength(1);
  });
  it('asks nothing for a band every block covers', () => {
    const block = { day: 1, startMins: 800, endMins: 1000, minCourtIdx: 1, maxCourtIdx: 1 };
    expect(pauseNeeds({ days: [{ day: 1, breaks: [equipment(900)] }], blocks: [block], courts: ['A', 'B'], laneWidth: 110 })).toEqual([]);
  });
  it('asks room for the free stretch rather than the whole pause when partially covered', () => {
    const partPause = { name: 'Equipment check', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: ['B'] };
    const block = { day: 1, startMins: 700, endMins: 765, minCourtIdx: 1, maxCourtIdx: 1 };
    const needs = pauseNeeds({ days: [{ day: 1, breaks: [partPause] }], blocks: [block], courts: ['A', 'B'], laneWidth: 110 });
    expect(needs).toHaveLength(1);
    expect(needs[0]).toMatchObject({ start: 765, end: 780 });
    expect(needs[0].px).toBeGreaterThan(15);
  });
});
