import React from 'react';
import { render, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { CalendarGrid } from '../../calendar_grid.jsx';
import { calendarLayout } from '../../calendar_layout.jsx';

function buildGrid({ courts, breaks, competitions = [], onPause, finishes = {} }) {
  const calendar = {
    courts,
    days: [{ day: 1, date: '16-05-2026', breaks }],
    competitions,
  };
  const layout = calendarLayout({ calendar, width: 1280, finishes: new Map(Object.entries(finishes)) });
  const result = render(
    <CalendarGrid
      courts={courts}
      layout={layout}
      onPause={onPause}
      renderBlock={() => null}
    />
  );
  return { ...result, layout };
}

describe('CalendarGrid per-shiaijo pause bands', () => {
  it('draws a courts:["B"] pause band across only lane B with inline left, width and right:auto', () => {
    const onPause = vi.fn();
    const lunchB = { name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: ['B'] };
    const { container, layout } = buildGrid({
      courts: ['A', 'B'],
      breaks: [lunchB],
      onPause,
    });

    const bands = container.querySelectorAll('.cal-pause-band');
    expect(bands).toHaveLength(1);
    const band = bands[0];
    expect(band.style.width).toBe(`${layout.laneWidth}px`);
    expect(parseFloat(band.style.width)).toBeLessThan(layout.dayGridWidth);
    expect(band.style.left).toBe(`${layout.laneWidth}px`);
    expect(band.style.right).toBe('auto');
    expect(band.querySelector('.cal-pause-band__label').style.marginLeft).toBe('0px');

    fireEvent.click(band);
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(onPause).toHaveBeenCalledWith(lunchB);
  });

  it('makes the time of a short part band taller to hold its whole words, and cuts nothing', () => {
    const { container, layout } = buildGrid({
      courts: ['A', 'B', 'C', 'D'],
      breaks: [{ name: 'Equipment check', start: '15:00', end: '15:15', startMins: 900, endMins: 915, courts: ['B'] }],
    });
    const band = container.querySelector('.cal-pause-band');
    const label = band.querySelector('.cal-pause-band__label');
    expect(label.textContent).toContain('Equipment check 15:00 to 15:15');
    expect(label.style.webkitLineClamp).toBe('');
    expect(parseFloat(band.style.height)).toBeGreaterThan(15);
    expect(layout.scale.px(915) - layout.scale.px(900)).toBe(parseFloat(band.style.height));
    // The clock and the lane lines are as tall as the grid says.
    const hours = layout.hourRange.hours;
    const cells = [...container.querySelectorAll('.cal-clock-cell')].map((c) => parseFloat(c.style.height));
    expect(cells[hours.indexOf(15)]).toBeGreaterThan(60);
    expect(cells.reduce((sum, h) => sum + h, 0) - cells[cells.length - 1]).toBe(parseFloat(container.querySelector('.cal-day-body').style.height));
  });

  it('keeps back-to-back short pauses apart, each tall enough for its words', () => {
    const names = ['Equipment check', 'Shinpan briefing', 'Referee meeting and photos', 'Opening words'];
    const { container } = buildGrid({
      courts: ['A', 'B', 'C', 'D'],
      breaks: names.map((name, i) => ({ name, start: '', end: '', startMins: 900 + 15 * i, endMins: 915 + 15 * i, courts: ['B'] })),
    });
    const bands = [...container.querySelectorAll('.cal-pause-band')];
    expect(bands).toHaveLength(4);
    bands.slice(1).forEach((band, i) => {
      expect(parseFloat(band.style.top)).toBe(parseFloat(bands[i].style.top) + parseFloat(bands[i].style.height));
    });
  });

  it('moves a competition that starts when a short pause ends down with it', () => {
    const { layout } = buildGrid({
      courts: ['A', 'B', 'C', 'D'],
      breaks: [{ name: 'Equipment check and kit', start: '', end: '', startMins: 885, endMins: 900, courts: ['B'] }],
      competitions: [{ id: 'c1', name: 'Juniors', placement: { placed: true, day: 1, courts: ['B'], windows: { B: { start: 900, end: 960 } } } }],
    });
    const [block] = layout.placedBlocks;
    expect(block.top).toBe(layout.scale.px(900));
    expect(block.top).toBeGreaterThan((900 - layout.hourRange.startHour * 60));
    expect(block.height).toBe(60);
  });

  it('keeps a pause for every shiaijo at its time\'s height', () => {
    const { container } = buildGrid({
      courts: ['A', 'B'],
      breaks: [{ name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780 }],
    });
    expect(container.querySelector('.cal-pause-band').style.height).toBe('60px');
  });

  it('draws no band at all for a pause with courts: []', () => {
    const { container } = buildGrid({
      courts: ['A', 'B'],
      breaks: [{ name: 'Empty', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: [] }],
    });

    expect(container.querySelectorAll('.cal-pause-band')).toHaveLength(0);
  });

  it('keeps full-width styling (no inline left or width) when courts is absent', () => {
    const { container } = buildGrid({
      courts: ['A', 'B'],
      breaks: [{ name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780 }],
    });

    const bands = container.querySelectorAll('.cal-pause-band');
    expect(bands).toHaveLength(1);
    expect(bands[0].style.left).toBe('');
    expect(bands[0].style.width).toBe('');
  });

  it('splits non-contiguous held shiaijo into one band per run and keeps each label inside its run', () => {
    const { container, layout } = buildGrid({
      courts: ['A', 'B', 'C', 'D'],
      breaks: [{ name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: ['A', 'C', 'D'] }],
      competitions: [
        {
          id: 'c1',
          name: 'Comp C',
          placement: {
            placed: true,
            day: 1,
            courts: ['C'],
            windows: { C: { start: 660, end: 840 } },
          },
        },
      ],
    });

    const bands = container.querySelectorAll('.cal-pause-band');
    expect(bands).toHaveLength(2);

    expect(bands[0].style.left).toBe('0px');
    expect(bands[0].style.width).toBe(`${layout.laneWidth}px`);
    expect(bands[0].style.right).toBe('auto');
    expect(bands[0].querySelector('.cal-pause-band__label').style.marginLeft).toBe('0px');

    expect(bands[1].style.left).toBe(`${2 * layout.laneWidth}px`);
    expect(bands[1].style.width).toBe(`${2 * layout.laneWidth}px`);
    expect(bands[1].style.right).toBe('auto');
    expect(bands[1].querySelector('.cal-pause-band__label').style.marginLeft).toBe(`${layout.laneWidth}px`);
  });

  it('names a pause for every shiaijo in the lane with the longest free stretch', () => {
    const lunch = { name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780 };
    const comp = (id, court, start, end) => ({
      id,
      name: id,
      placement: {
        placed: true,
        day: 1,
        courts: [court],
        lengthSource: 'estimate',
        windows: { [court]: { start, end } },
      },
    });

    const oneFree = buildGrid({
      courts: ['A', 'B'],
      breaks: [lunch],
      competitions: [comp('a', 'A', 600, 750)],
    });
    const label = oneFree.container.querySelector('.cal-pause-band .cal-pause-band__label');
    expect(label).not.toBeNull();
    expect(label.style.marginTop).toBe('');
    expect(label.style.marginLeft).toBe(`${oneFree.layout.laneWidth}px`);

    const noneWhole = buildGrid({
      courts: ['A', 'B'],
      breaks: [lunch],
      competitions: [comp('a', 'A', 600, 750), comp('b', 'B', 600, 765)],
    });
    const named = noneWhole.container.querySelector('.cal-pause-band .cal-pause-band__label');
    expect(named).not.toBeNull();
    expect(named.textContent).toContain('Lunch 12:00 to 13:00');
    expect(named.style.marginLeft).toBe('0px');
    expect(named.style.marginTop).not.toBe('');
    // Its words sit in the middle of the stretch that stays free, not at its top edge.
    expect(parseFloat(named.style.height)).toBeGreaterThan(0);
    expect(named.style.display).toBe('flex');
    expect(named.style.alignItems).toBe('center');
    expect(label.style.height).toBe('');

    const allCovered = buildGrid({
      courts: ['A', 'B'],
      breaks: [lunch],
      competitions: [comp('a', 'A', 600, 780), comp('b', 'B', 600, 775)],
    });
    const band = allCovered.container.querySelector('.cal-pause-band');
    expect(band.querySelector('.cal-pause-band__label')).toBeNull();
    expect(band.querySelector('.sr-only')?.textContent).toContain('Lunch 12:00 to 13:00');
  });

  describe('under the tail of a late competition', () => {
    const lunch = { name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780 };
    const men = (courts) => ({
      id: 'men', name: 'Men', placement: {
        placed: true, day: 1, courts, lengthSource: 'draw', windows: Object.fromEntries(courts.map((c) => [c, { start: 570, end: 720 }])),
      },
    });
    const late = { men: { planned: 720, expected: 740, late: true } };
    const draw = (courts, finishes, pause = lunch, props = {}) => {
      const { container, layout } = buildGrid({ courts: ['A', 'B', 'C', 'D'], breaks: [pause], competitions: [men(courts)], finishes, ...props });
      return { container, layout, band: container.querySelector('.cal-pause-band'), label: container.querySelector('.cal-pause-band__label') };
    };

    it('moves the name to a shiaijo no tail runs through, and leaves the band as it was', () => {
      const plain = draw(['A', 'B'], {});
      expect(plain.label.style.marginLeft).toBe('0px');
      const { band, label, layout } = draw(['A', 'B'], late);
      expect(label.style.marginLeft).toBe(`${2 * layout.laneWidth}px`);
      expect(label.style.maxWidth).toBe(`${2 * layout.laneWidth - 16}px`);
      expect(label.textContent).toContain('Lunch 12:00 to 13:00');
      expect(band.style.cssText).toBe(plain.band.style.cssText);
    });

    it('moves it inside the shiaijo the pause holds', () => {
      const { label, layout } = draw(['A', 'B'], late, { ...lunch, courts: ['B', 'C'] });
      expect(label.style.marginLeft).toBe(`${layout.laneWidth}px`);
    });

    it('moves the name clear of the finish edge when a tail runs through every shiaijo, and keeps it put under stripes alone', () => {
      const { label } = draw(['A', 'B', 'C', 'D'], late);
      expect(label.style.marginLeft).toBe('0px');
      expect(label.style.marginTop).toBe('20px');
      expect(label.textContent).toContain('Lunch 12:00 to 13:00');
      const past = draw(['A', 'B', 'C', 'D'], { men: { planned: 720, expected: 800, late: true } });
      expect(past.label.style.marginLeft).toBe('0px');
      expect(past.label.style.marginTop).toBe('');
      expect(past.label.textContent).toContain('Lunch 12:00 to 13:00');
    });

    it('still opens the pause', () => {
      const onPause = vi.fn();
      const { band } = draw(['A', 'B'], late, lunch, { onPause });
      fireEvent.click(band);
      expect(onPause).toHaveBeenCalledWith(lunch);
    });
  });
});
