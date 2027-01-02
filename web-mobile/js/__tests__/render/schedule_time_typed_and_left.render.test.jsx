// Stage 6 review 9 (F9): a time typed into the schedule row and left within
// the box's debounce was not saved, because the save read the time from the
// last render. The save reads what the box shows.
import React from 'react';
import { render, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import '../../ui.jsx';

let AdminTWMatch;
beforeAll(async () => {
  // Captured by the module as it loads; the row's court picker is not under test.
  window.CourtPicker = window.CourtPicker || (() => null);
  window.hasBothSides = window.hasBothSides || (() => true);
  ({ AdminTWMatch } = await import('../../admin_schedule_page.jsx'));
});

const match = {
  id: 'm1', compId: 'c1', compName: 'Autumn Cup', status: 'scheduled', phase: 'knockout', round: 0,
  scheduledAt: '09:00', court: 'A',
  sideA: { id: 'a', name: 'Alice' }, sideB: { id: 'b', name: 'Bob' },
};

describe('the schedule row time box', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function open(onTimeChange) {
    const r = render(<AdminTWMatch m={match} courts={['A']} onMove={() => {}} onTimeChange={onTimeChange} />);
    fireEvent.click(r.container.querySelector('.tw-match__time'));
    return { ...r, box: r.container.querySelector('input[type="time"]') };
  }

  it('names the time box by its match, Shiro first', () => {
    const { box } = open(vi.fn());
    expect(box.getAttribute('aria-label')).toBe('Planned time, Bob vs Alice');
  });

  it('saves a time typed and left at once', () => {
    const onTimeChange = vi.fn();
    const { box } = open(onTimeChange);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '10:30' } });
    fireEvent.blur(box);
    expect(onTimeChange).toHaveBeenCalledWith('10:30');
    expect(onTimeChange).toHaveBeenCalledTimes(1);
  });

  it('saves a time typed and sent with Enter at once', () => {
    const onTimeChange = vi.fn();
    const { box } = open(onTimeChange);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '11:15' } });
    fireEvent.submit(box.closest('form'));
    expect(onTimeChange).toHaveBeenCalledWith('11:15');
    expect(onTimeChange).toHaveBeenCalledTimes(1);
  });

  // A browser sends no submit for Enter in a time box, so the box answers the key.
  it('saves a time on the Enter key, once, and focuses the time again', () => {
    const onTimeChange = vi.fn();
    const { box, container } = open(onTimeChange);
    fireEvent.change(box, { target: { value: '11:15' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    // The blur a browser sends as the box goes.
    fireEvent.blur(box);
    expect(onTimeChange.mock.calls).toEqual([['11:15']]);
    expect(container.querySelector('input[type="time"]')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('.tw-match__time'));
  });

  it('drops a typed time on Escape and focuses the time again', async () => {
    const onTimeChange = vi.fn();
    const { box, container } = open(onTimeChange);
    fireEvent.change(box, { target: { value: '11:15' } });
    fireEvent.keyDown(box, { key: 'Escape' });
    fireEvent.blur(box);
    await act(async () => { vi.advanceTimersByTime(250); });
    expect(onTimeChange).not.toHaveBeenCalled();
    expect(container.querySelector('input[type="time"]')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('.tw-match__time'));
    expect(container.querySelector('.tw-match__time').textContent).toBe('09:00');
  });

  it('saves a time typed, waited on and left, once', async () => {
    const onTimeChange = vi.fn();
    const { box } = open(onTimeChange);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '12:00' } });
    await act(async () => { vi.advanceTimersByTime(250); });
    fireEvent.blur(box);
    expect(onTimeChange).toHaveBeenCalledWith('12:00');
    expect(onTimeChange).toHaveBeenCalledTimes(1);
  });
});
