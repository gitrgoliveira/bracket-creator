import React from 'react';
import { render, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { CalendarGrid } from '../../calendar_grid.jsx';
import { calendarLayout } from '../../calendar_layout.jsx';

function buildGrid({ courts, breaks, competitions = [], onPause }) {
  const calendar = {
    courts,
    days: [{ day: 1, date: '16-05-2026', breaks }],
    competitions,
  };
  const layout = calendarLayout({ calendar, width: 1280 });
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

  it('grows a short part band to hold its whole words, and cuts nothing', () => {
    const { container } = buildGrid({
      courts: ['A', 'B', 'C', 'D'],
      breaks: [{ name: 'Equipment check', start: '15:00', end: '15:15', startMins: 900, endMins: 915, courts: ['B'] }],
    });
    const band = container.querySelector('.cal-pause-band');
    const label = band.querySelector('.cal-pause-band__label');
    expect(label.textContent).toContain('Equipment check 15:00 to 15:15');
    expect(label.style.webkitLineClamp).toBe('');
    expect(band.style.height).toBe('auto');
    expect(parseFloat(band.style.minHeight)).toBeGreaterThanOrEqual(15);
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
});
