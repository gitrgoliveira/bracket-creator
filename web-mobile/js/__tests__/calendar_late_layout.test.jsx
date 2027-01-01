// What a delay adds to the calendar's layout: the tails, the hours, which lines
// a block keeps and where a short block says its expected finish. The plan's own
// layout (block positions, overlap warnings, pause room) must not change.
import { describe, it, expect } from 'vitest';
import {
  TAIL_TIME_PX, calendarLayout, computeHourRange, coveredPauses, fitBlockLines, isNarrowBlock, saysFinishShort,
} from '../calendar_layout.jsx';

const COURTS = ['A', 'B', 'C', 'D'];
const comp = (id, courts, start, end, extra = {}) => ({
  id, name: id, placement: {
    placed: true, day: 1, courts, lengthSource: 'draw',
    windows: Object.fromEntries(courts.map((c) => [c, { start, end }])), ...extra,
  },
});
const lunch = { index: 0, name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780 };
const finish = (planned, expected) => ({ planned, expected, late: expected > planned });
const layoutOf = (competitions, finishes, { breaks = [], courts = COURTS, ...opts } = {}) => calendarLayout({
  calendar: { courts, days: [{ day: 1, date: '16-05-2026', breaks }], competitions },
  width: 1052, frameWidth: 1052, finishes: new Map(Object.entries(finishes)), ...opts,
});
// Each tail in short: whose, its shiaijo, its minutes, and whether it was cut.
const tailsOf = (layout) => layout.tails.map((t) => [
  t.block.comp.id, COURTS.slice(t.minCourtIdx, t.maxCourtIdx + 1).join(''), t.startMins, t.endMins, t.cut,
]);

describe('the tail of a late competition', () => {
  it('runs from the planned finish to the expected one, over the shiaijo it holds', () => {
    const layout = layoutOf([comp('men', ['A', 'B'], 570, 720)], { men: finish(720, 740) });
    expect(tailsOf(layout)).toEqual([['men', 'AB', 720, 740, false]]);
    expect(layout.tails[0]).toMatchObject({
      day: 1, left: 0, width: 2 * layout.laneWidth, top: layout.scale.px(720), height: 20,
    });
  });

  it('is not drawn for an early finish, or one on its plan', () => {
    const comps = [comp('early', ['A'], 570, 720), comp('onTime', ['B'], 570, 720)];
    const layout = layoutOf(comps, { early: finish(720, 700) });
    expect(layout.tails).toEqual([]);
    expect(layout.placedBlocks.find((b) => b.comp.id === 'early').finish).toEqual(finish(720, 700));
    expect(layout.placedBlocks.find((b) => b.comp.id === 'onTime').finish).toBeUndefined();
  });

  it('stops where the next competition on that shiaijo starts, and not on the others', () => {
    const layout = layoutOf(
      [comp('women', ['A', 'B'], 780, 880), comp('veterans', ['A'], 890, 950)],
      { women: finish(880, 900) },
    );
    expect(tailsOf(layout)).toEqual([['women', 'A', 880, 890, true], ['women', 'B', 880, 900, false]]);
  });

  it('is left out on a shiaijo where the next one starts at once, or is under 2 px', () => {
    const next = (start) => tailsOf(layoutOf(
      [comp('women', ['A', 'B'], 780, 880), comp('veterans', ['A'], start, 950)],
      { women: finish(880, 900) },
    ));
    expect(next(880)).toEqual([['women', 'B', 880, 900, false]]);
    expect(next(881)).toEqual([['women', 'B', 880, 900, false]]);
    expect(next(882)).toEqual([['women', 'A', 880, 882, true], ['women', 'B', 880, 900, false]]);
  });

  it('joins neighbours cut at the same time, and never over a shiaijo that is not its own', () => {
    expect(tailsOf(layoutOf(
      [comp('women', ['A', 'B', 'C'], 780, 880), comp('teams', ['A', 'B'], 890, 950)],
      { women: finish(880, 900) },
    ))).toEqual([['women', 'AB', 880, 890, true], ['women', 'C', 880, 900, false]]);
    expect(tailsOf(layoutOf([comp('apart', ['A', 'C'], 780, 880)], { apart: finish(880, 900) })))
      .toEqual([['apart', 'A', 880, 900, false], ['apart', 'C', 880, 900, false]]);
  });

  it('never comes out from under a competition that overlaps it in the plan', () => {
    // Kyu is over the end of women on B, and runs on past it.
    expect(tailsOf(layoutOf(
      [comp('women', ['A', 'B'], 780, 880), comp('kyu', ['B', 'C'], 840, 890)],
      { women: finish(880, 925) },
    ))).toEqual([['women', 'A', 880, 925, false]]);
    // One that ends first hides nothing of it, and has no tail of its own there.
    expect(tailsOf(layoutOf(
      [comp('women', ['A'], 780, 880), comp('kyu', ['A'], 800, 860)],
      { women: finish(880, 900), kyu: finish(860, 920) },
    ))).toEqual([['women', 'A', 880, 900, false]]);
    // Of two that end together only the one drawn on top has one.
    expect(tailsOf(layoutOf(
      [comp('women', ['A'], 780, 880), comp('kyu', ['A'], 800, 880)],
      { women: finish(880, 900), kyu: finish(880, 920) },
    ))).toEqual([['kyu', 'A', 880, 920, false]]);
  });

  it('starts at the drawn foot of a competition too short for its least height', () => {
    const layout = layoutOf([comp('tiny', ['A'], 600, 610)], { tiny: finish(610, 640) });
    const block = layout.placedBlocks[0];
    expect(layout.tails[0]).toMatchObject({ top: block.top + 22, height: 18 });
  });

  it('stops at the grid\'s foot after midnight, and is not there when the plan already ends past it', () => {
    const layout = layoutOf([comp('night', ['A'], 1200, 1420)], { night: finish(1420, 1470) });
    expect(layout.hourRange.endHour).toBe(24);
    expect(tailsOf(layout)).toEqual([['night', 'A', 1420, 1440, true]]);
    expect(tailsOf(layoutOf([comp('night', ['A'], 1200, 1450)], { night: finish(1450, 1500) }))).toEqual([]);
  });

  it('is drawn only on the days shown', () => {
    const calendar = {
      courts: COURTS,
      days: [{ day: 1, date: '16-05-2026' }, { day: 2, date: '17-05-2026' }],
      competitions: [comp('second', ['A'], 570, 720, { day: 2 })],
    };
    const finishes = new Map([['second', finish(720, 740)]]);
    const tailDays = (page) => calendarLayout({ calendar, width: 400, phone: true, page, finishes }).tails.map((t) => t.day);
    expect(tailDays(0)).toEqual([]);
    expect(tailDays(1)).toEqual([2]);
  });
});

describe('the hours with a delay', () => {
  it('grow to hold an expected finish as they do a planned one, up to midnight', () => {
    const calendar = { competitions: [comp('c', ['A'], 1000, 1190)] };
    const endHour = (expected) => computeHourRange(calendar, new Map([['c', finish(1190, expected)]])).endHour;
    expect(computeHourRange(calendar).endHour).toBe(21);
    expect(endHour(1230)).toBe(22);
    expect(endHour(1500)).toBe(24);
    expect(endHour(1100)).toBe(21);
  });
});

describe('the plan under a delay', () => {
  const comps = [
    comp('men', ['A', 'B', 'C', 'D'], 570, 720),
    { ...comp('women', ['A', 'B'], 780, 880), clashPartners: ['kyu'] },
    { ...comp('kyu', ['B', 'C'], 840, 940), clashPartners: ['women'] },
  ];
  const finishes = { men: finish(720, 775), women: finish(880, 925), kyu: finish(940, 985) };

  it('keeps every block, its overlap warning and the room of a pause as they were', () => {
    const plain = layoutOf(comps, {}, { breaks: [lunch] });
    const late = layoutOf(comps, finishes, { breaks: [lunch] });
    const asPlanned = (b) => ({ ...b, finish: undefined, finishInTail: undefined });
    expect(late.placedBlocks.map(asPlanned)).toEqual(plain.placedBlocks.map(asPlanned));
    expect(late.placedBlocks.map((b) => b.overlapDetail?.durationStr)).toEqual([undefined, '40 min', '40 min']);
    for (const m of [570, 720, 780, 900, 1200]) expect(late.scale.px(m)).toBe(plain.scale.px(m));
  });

  it('never says that a pause is hidden', () => {
    // The tails leave 5 minutes of Lunch on every shiaijo.
    const calendar = { courts: COURTS, days: [{ day: 1, breaks: [lunch] }], competitions: comps };
    const late = layoutOf(comps, finishes, { breaks: [lunch] });
    expect(late.tails.some((t) => t.block.comp.id === 'men' && t.maxCourtIdx === 3)).toBe(true);
    expect(coveredPauses(calendar, late.hourRange)).toEqual([]);
  });
});

describe('where a block with one line says its expected finish', () => {
  const veterans = (expected, opts, courts = ['A']) => {
    const layout = layoutOf([comp('veterans', courts, 880, 920), comp('next', ['A'], 940, 1000)], { veterans: finish(920, expected) }, opts);
    return { says: layout.tails.map((t) => !!t.saysFinish), inTail: !!layout.placedBlocks[0].finishInTail };
  };

  it('is its tail when that is tall enough', () => {
    expect(TAIL_TIME_PX).toBe(17);
    expect(veterans(937)).toEqual({ says: [true], inTail: true });
    expect(veterans(936)).toEqual({ says: [false], inTail: false });
  });

  it('is its own line when it has no tail', () => {
    expect(veterans(905)).toEqual({ says: [], inTail: false });
  });

  it('is one tail only, the first tall enough', () => {
    const layout = layoutOf(
      [comp('veterans', ['A', 'B', 'C'], 880, 920), comp('next', ['A'], 930, 1000), comp('last', ['C'], 945, 1000)],
      { veterans: finish(920, 950) },
    );
    expect(layout.tails.map((t) => [t.height, !!t.saysFinish])).toEqual([[10, false], [30, true], [25, false]]);
  });

  it('is its tail when a later block leaves its own line no room and no part of it clear', () => {
    // Lanes of a phone's 76 px: nowhere beside the later block is wide enough.
    const layout = layoutOf(
      [comp('men', ['A', 'B'], 570, 720), comp('kata', ['A'], 590, 650)],
      { men: finish(720, 750) },
      { phone: true, width: 320, frameWidth: 320 },
    );
    const men = layout.placedBlocks[0];
    expect([men.coveredLeft, men.height - men.coveredFoot]).toEqual([0, 20]);
    expect(layout.tails.map((t) => !!t.saysFinish)).toEqual([true]);
    expect(men.finishInTail).toBe(true);
  });

  it('is never the tail of a block with a line for it, unless the page says it has none', () => {
    const says = (opts) => layoutOf([comp('men', ['A'], 570, 635)], { men: finish(635, 660) }, opts).tails.map((t) => !!t.saysFinish);
    expect(says()).toEqual([false]);
    expect(says({ finishLineFits: () => false })).toEqual([true]);
  });
});

describe('the words of the expected finish', () => {
  it('are short in a narrow block, counting only the width in view', () => {
    expect(isNarrowBlock({ width: 119, height: 200 })).toBe(true);
    expect(isNarrowBlock({ width: 120, height: 200 })).toBe(false);
    expect(isNarrowBlock({ width: 152, height: 200, coveredRight: 57 })).toBe(true);
    expect(saysFinishShort({ width: 100, height: 200 })).toBe(true);
    expect(saysFinishShort({ width: 150, height: 200 })).toBe(false);
  });

  it('are short too where they would wrap and the second line, with the time, has no height', () => {
    expect(saysFinishShort({ width: 150, height: 74 })).toBe(true);
    expect(saysFinishShort({ width: 150, height: 75 })).toBe(false);
    expect(saysFinishShort({ width: 230, height: 50 })).toBe(false);
    // The height a later block drawn over its foot leaves it is what counts.
    expect(saysFinishShort({ width: 150, height: 200, coveredFoot: 140 })).toBe(true);
  });
});

describe('fitBlockLines with an expected finish', () => {
  const line = (offsetTop, offsetHeight, className = '') => ({
    offsetTop, offsetHeight, style: {}, classList: { contains: (c) => c === className },
  });
  const LATE = 'cal-block__late';
  // Name, overlap warning on three lines, time, expected finish, status: as the organiser's block draws them.
  const fit = (clientHeight, { nameHeight = 15, warn = true, padBottom = 6, coveredFoot = 0 } = {}) => {
    let at = 0;
    const put = (height, className, margin = 2) => {
      const el = line(at + margin, height, className);
      at += margin + height;
      return el;
    };
    const lines = {
      name: put(nameHeight, '', 0), ...(warn ? { warn: put(42) } : {}), time: put(14), late: put(14, LATE), status: put(14),
    };
    // The lines are measured from the content, under the block's top padding.
    const open = { clientHeight, querySelector: () => ({ offsetTop: 6, children: Object.values(lines) }) };
    const saved = globalThis.getComputedStyle;
    globalThis.getComputedStyle = (el) => {
      if (el === open) return { paddingBottom: `${padBottom}px`, getPropertyValue: () => `${coveredFoot}px` };
      return { lineHeight: el === lines.name ? '15px' : '14px' };
    };
    try {
      fitBlockLines({ querySelectorAll: () => [open] });
    } finally {
      globalThis.getComputedStyle = saved;
    }
    return Object.fromEntries(Object.entries(lines).map(([k, el]) => [k, el.style.display === 'none' ? 0 : el.style.webkitLineClamp || 'whole']));
  };

  it('leaves every line whole where they all fit', () => {
    expect(fit(119)).toEqual({ name: 'whole', warn: 'whole', time: 'whole', late: 'whole', status: 'whole' });
  });

  it('takes the lines from the last one up and keeps the expected finish', () => {
    expect(fit(118)).toEqual({ name: 'whole', warn: 'whole', time: 'whole', late: 'whole', status: 0 });
    expect(fit(102)).toEqual({ name: 'whole', warn: 'whole', time: 0, late: 'whole', status: 0 });
    expect(fit(86)).toEqual({ name: 'whole', warn: '2', time: 0, late: 'whole', status: 0 });
    expect(fit(58)).toEqual({ name: 'whole', warn: 0, time: 0, late: 'whole', status: 0 });
  });

  it('keeps the expected finish above a later block drawn over the foot', () => {
    // As a block 58 px tall: the 98 px under it are hidden.
    expect(fit(150, { coveredFoot: 98 })).toEqual({ name: 'whole', warn: 0, time: 0, late: 'whole', status: 0 });
  });

  it('cuts the name down to one line for it, and no further', () => {
    expect(fit(50, { nameHeight: 30, warn: false })).toEqual({ name: '1', time: 0, late: 'whole', status: 0 });
    // A Move button's own row takes the room: the finish is left out rather than cut.
    expect(fit(80, { warn: false, padBottom: 46 })).toMatchObject({ name: 'whole', late: 0 });
  });
});
