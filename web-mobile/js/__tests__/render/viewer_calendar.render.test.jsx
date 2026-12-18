import React from 'react';
import { render, screen, cleanup, act, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import '../../ui.jsx';
import { FIRST_READ_RETRY_MS } from '../../viewer_calendar.jsx';

let ViewerSchedule;
beforeAll(async () => { ({ ViewerSchedule } = await import('../../viewer_schedule.jsx')); });

const win = (start, end) => ({ start, end });
const comp = (id, name, day, courts, start, end, lengthSource = 'draw') => ({
  id, name, placement: { placed: true, day, courts, windows: Object.fromEntries(courts.map((c) => [c, win(start, end)])), lengthSource },
});
const CALENDAR = {
  available: true,
  days: [
    { day: 1, date: '19-12-2026', breaks: [
      { name: 'Lunch', start: '12:30', end: '13:30', startMins: 750, endMins: 810 },
      { name: 'Referee briefing', start: '15:30', end: '16:00', startMins: 930, endMins: 960, matchesGoOn: true },
      { name: 'Opening ceremony', start: '09:00', end: '09:30', startMins: 540, endMins: 570 },
    ] },
    { day: 2, date: '20-12-2026', breaks: [] },
  ],
  courts: ['A', 'B', 'C'],
  competitions: [
    comp('m', "Men's Individual", 1, ['A', 'B'], 570, 840),
    comp('w', "Women's Individual", 1, ['C'], 570, 720, 'estimate'),
    comp('k', 'Kids', 1, ['C'], 840, 900, 'minimum'),
    comp('n', 'Night Cup', 1, ['A'], 1380, 1470),
  ],
};
const NONE = { available: false, days: [], courts: [], competitions: [] };
const TOURNAMENT = { name: 'Kanto Open', courts: ['A'], competitions: [], hasCalendar: true };

let onEvent;
let onStatus;
let realWidth;
const setWidth = (w) => { window.innerWidth = w; };
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
// Each failed read is logged, and nothing else is.
const expectReadFailuresLogged = () => {
  expect(new Set(console.error.mock.calls.map((c) => c[0]))).toEqual(new Set(['Calendar refresh failed:']));
  console.error.mockClear();
};
const page = (props = {}) => <ViewerSchedule tournament={TOURNAMENT} onBack={() => {}} {...props} />;

beforeEach(() => {
  vi.useFakeTimers();
  realWidth = window.innerWidth;
  onEvent = null;
  window.API = {
    fetchViewerCalendar: vi.fn(async () => CALENDAR),
    subscribeToEvents: vi.fn((cb, st) => { onEvent = cb; onStatus = st; return () => { onEvent = null; }; }),
  };
});
afterEach(() => {
  cleanup();
  window.innerWidth = realWidth;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the Schedule page tabs', () => {
  it('gives a competition too short for two lines its start and finish on the one it has', async () => {
    setWidth(1280);
    window.API.fetchViewerCalendar = vi.fn(async () => ({ ...CALENDAR, competitions: [comp('s', 'Short Cup', 1, ['A'], 600, 620)] }));
    render(page());
    await settle();
    expect(screen.getByTestId('cal-block').querySelector('.cal-block__name').textContent).toBe('Short Cup · 10:00 to 10:20');
  });

  it('draws a drawn competition on every shiaijo it holds, and a short one on one line, after a placeholder on one of them', async () => {
    setWidth(1280);
    window.API.fetchViewerCalendar = vi.fn(async () => ({
      ...CALENDAR,
      days: [{ day: 1, date: '19-12-2026', breaks: [] }],
      courts: ['A', 'B'],
      competitions: [
        { id: 'men', name: 'men', placement: { placed: true, day: 1, courts: ['A', 'B'], lengthSource: 'estimate', windows: { A: { start: 570, end: 580 }, B: { start: 570, end: 575 } } } },
        { id: 'teams', name: 'teams', placement: { placed: true, day: 1, courts: ['B'], lengthSource: 'minimum', windows: { B: { start: 540, end: 570 } } } },
      ],
    }));
    const { container } = render(page());
    await settle();
    const dayWidth = parseFloat(container.querySelector('[data-cal-day="1"]').style.width);
    const [teams, men] = screen.getAllByTestId('cal-block');
    expect(men.style.left).toBe('0px');
    expect(parseFloat(men.style.width)).toBe(dayWidth);
    expect(men.style.height).toBe('10px');
    expect(parseFloat(teams.style.left)).toBe(dayWidth / 2);
    for (const el of [men, teams]) expect(el.className).toContain('cal-block--short');
    expect(men.querySelector('.cal-block__name').textContent).toBe('men · 09:30 to about 09:40');
    expect(teams.querySelector('.cal-block__name').textContent).toBe('teams · 09:00, finish time not known yet');
  });

  it('opens on Calendar, with Every match one tab away', async () => {
    render(page());
    await settle();
    const tabs = within(screen.getByRole('tablist', { name: 'Schedule' })).getAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['Calendar', 'Every match']);
    expect(tabs[0]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Calendar' })).toBeInTheDocument();
    expect(screen.getByText('Kanto Open, competitions and pauses, day by day')).toBeInTheDocument();

    fireEvent.click(tabs[1]);
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Kanto Open, all matches across courts and competitions')).toBeInTheDocument();
    expect(screen.queryByText("Men's Individual")).toBeNull();
  });

  it('moves between the tabs with the arrow, Home and End keys', async () => {
    render(page());
    await settle();
    const [cal, matches] = screen.getAllByRole('tab');
    expect([cal.tabIndex, matches.tabIndex]).toEqual([0, -1]);
    cal.focus();
    fireEvent.keyDown(cal, { key: 'ArrowRight' });
    expect(matches).toHaveFocus();
    expect(matches).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(matches, { key: 'ArrowRight' });
    expect(cal).toHaveFocus();
    fireEvent.keyDown(cal, { key: 'End' });
    expect(matches).toHaveFocus();
    fireEvent.keyDown(matches, { key: 'Home' });
    expect(cal).toHaveFocus();
  });

  it('has no tabs and asks for no calendar when there is none', async () => {
    render(page({ tournament: { ...TOURNAMENT, hasCalendar: false } }));
    await settle();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tabpanel')).toBeNull();
    expect(screen.getByText('Kanto Open, all matches across courts and competitions')).toBeInTheDocument();
    expect(window.API.fetchViewerCalendar).not.toHaveBeenCalled();
    expect(window.API.subscribeToEvents).not.toHaveBeenCalled();
  });

  it('falls back to Every match when the calendar goes away, and stays there when it returns', async () => {
    const { rerender } = render(page());
    await settle();
    rerender(page({ tournament: { ...TOURNAMENT, hasCalendar: false } }));
    await settle();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByText('Kanto Open, all matches across courts and competitions')).toBeInTheDocument();
    rerender(page());
    await settle();
    expect(screen.getByRole('tab', { name: 'Every match' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('the calendar on a phone', () => {
  beforeEach(() => setWidth(390));

  it('lists each day in time order, a pause before a competition starting with it, and says a finish not known yet', async () => {
    const { container } = render(page());
    await settle();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['19 Dec 2026', '20 Dec 2026']);
    const rows = [...container.querySelectorAll('.pubcal-row')].map((r) => [...r.querySelectorAll('.pubcal-row__time, .pubcal-row__name, .pubcal-row__sub')].map((e) => e.textContent).concat(r.matches('.pubcal-row--pause') ? r.querySelector('.pubcal-row__text').textContent : []));
    expect(rows).toEqual([
      ['09:00', 'Opening ceremony, until 09:30'],
      ['09:30', "Men's Individual", 'Shiaijo A and B, until 14:00'],
      ['09:30', "Women's Individual", 'Shiaijo C, until about 12:00'],
      ['12:30', 'Lunch, until 13:30'],
      ['14:00', 'Kids', 'Shiaijo C, finish time not known yet'],
      ['15:30', 'Referee briefing, until 16:00 (matches go on)'],
      ['23:00', 'Night Cup', 'Shiaijo A, until 00:30'],
    ]);
    expect(within(screen.getByRole('region', { name: '20 Dec 2026' })).getByText('No competitions')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Kids' })).toBeInTheDocument();
    const mensRow = [...container.querySelectorAll('.pubcal-row')].find((r) => r.querySelector('.pubcal-row__name')?.textContent === "Men's Individual");
    expect(mensRow.querySelector('.pubcal-row__sub').textContent).toBe('Shiaijo A and B, until 14:00');
    expect(mensRow.textContent).not.toMatch(/\babout\b/i);
  });

  it('gives the shiaijo of a pause for some of them on a line under it, as a competition gives its own', async () => {
    window.API.fetchViewerCalendar = vi.fn(async () => ({
      available: true,
      days: [
        { day: 1, date: '19-12-2026', breaks: [
          { name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: ['A', 'B'] },
          { name: 'Late lunch', start: '13:00', end: '14:00', startMins: 780, endMins: 840, courts: ['C'], matchesGoOn: true },
          { name: 'Closing', start: '17:00', end: '17:30', startMins: 1020, endMins: 1050 },
          { name: 'Dropped break', start: '14:00', end: '14:30', startMins: 840, endMins: 870, courts: [] },
        ] },
      ],
      courts: ['A', 'B', 'C'],
      competitions: [comp('m', "Men's Individual", 1, ['A', 'B'], 570, 840)],
    }));
    const { container } = render(page());
    await settle();
    const pauses = [...container.querySelectorAll('.pubcal-row--pause')].map((r) => [
      r.querySelector('.pubcal-row__time').textContent,
      [...r.querySelector('.pubcal-row__text').childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join(''),
      r.querySelector('.pubcal-row__sub')?.textContent ?? null,
    ]);
    expect(pauses).toEqual([
      ['12:00', 'Lunch, until 13:00', 'Shiaijo A and B'],
      ['13:00', 'Late lunch, until 14:00 (matches go on)', 'Shiaijo C'],
      // A pause for every shiaijo has no second line.
      ['17:00', 'Closing, until 17:30', null],
    ]);
    expect(screen.queryByText(/Dropped break/)).toBeNull();
  });
});

describe('the calendar on a wider screen', () => {
  it('draws a grid with nothing to press on it', async () => {
    render(page());
    await settle();
    const panel = screen.getByRole('tabpanel');
    expect(within(panel).queryAllByRole('button')).toEqual([]);
    expect(panel.querySelector('a, input, [role="button"]')).toBeNull();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Sat 19 Dec', 'Sun 20 Dec']);
    expect(screen.getByText('Lunch 12:30 to 13:30')).toBeInTheDocument();
    expect(screen.getByText('Referee briefing 15:30 to 16:00 · matches go on')).toBeInTheDocument();
  });

  it('draws a drawn competition solid and an estimate dashed, each said whole once, a finish not known yet said so', async () => {
    render(page());
    await settle();
    const [mens, womens, kids, night] = screen.getAllByTestId('cal-block');
    expect(mens).toHaveClass('cal-block--draw');
    expect(womens).toHaveClass('cal-block--estimate');
    const said = (b) => b.querySelector('.sr-only').textContent;
    expect(said(mens)).toBe("Men's Individual, Sat 19 Dec, Shiaijo A and B, 09:30 to 14:00");
    expect(said(womens)).toBe("Women's Individual, Sat 19 Dec, Shiaijo C, 09:30 to about 12:00 (estimate)");
    expect(said(kids)).toBe('Kids, Sat 19 Dec, Shiaijo C, from 14:00, finish time not known yet (estimate)');
    expect(said(night)).toBe('Night Cup, Sat 19 Dec, Shiaijo A, 23:00 to 00:30');
    expect(mens.querySelector('.cal-block__time').textContent).toBe('09:30 to 14:00');
    expect(womens.querySelector('.cal-block__time').textContent).toBe('09:30 to about 12:00');
    expect(kids.querySelector('.cal-block__time').textContent).toBe('14:00, finish time not known yet');
    for (const b of [mens, womens, kids, night]) {
      expect([...b.children].filter((c) => !c.matches('.sr-only')).every((c) => c.getAttribute('aria-hidden') === 'true')).toBe(true);
    }
  });

  it('names a pause inside a block only where its strip has room for a line', async () => {
    const strips = async (end) => {
      window.API.fetchViewerCalendar.mockResolvedValue({ ...CALENDAR, competitions: [comp('m', "Men's Individual", 1, ['A', 'B'], 570, end)] });
      const { container, unmount } = render(page());
      await settle();
      const texts = [...container.querySelectorAll('.cal-block-pause-strip')].map((s) => [s.style.height, s.textContent]);
      unmount();
      return texts;
    };
    expect(await strips(757)).toEqual([['7px', '']]);
    expect(await strips(764)).toEqual([['14px', '']]);
    expect(await strips(765)).toEqual([['15px', 'Lunch']]);
    expect(await strips(840)).toEqual([['60px', 'Lunch']]);
  });

  it('names a pause strip in a one-shiaijo block, and gives the one too short for a name a title', async () => {
    const strips = async (courts, end) => {
      window.API.fetchViewerCalendar.mockResolvedValue({ ...CALENDAR, competitions: [comp('m', "Men's Individual", 1, courts, 570, end)] });
      const { container, unmount } = render(page());
      await settle();
      const found = [...container.querySelectorAll('.cal-block-pause-strip')].map((s) => [s.textContent, s.getAttribute('title'), s.classList.contains('cal-block-pause-strip--unnamed')]);
      unmount();
      return found;
    };
    // A block only one column wide is named all the same, as a part strip is.
    expect(await strips(['A'], 840)).toEqual([['Lunch', null, false]]);
    expect(await strips(['A'], 757)).toEqual([['', 'Lunch 12:30 to 13:30', true]]);
  });

  describe('a pause for some shiaijo', () => {
    const PART = {
      ...CALENDAR,
      days: [{ day: 1, date: '19-12-2026', breaks: [
        { name: 'Lunch', start: '12:30', end: '13:30', startMins: 750, endMins: 810, courts: ['A', 'C'] },
      ] }],
      competitions: [
        comp('m', "Men's Individual", 1, ['A', 'B'], 570, 840),
        comp('w', "Women's Individual", 1, ['C'], 570, 840),
      ],
    };
    const lunchBands = (container) => [...container.querySelectorAll('.cal-pause-band')]
      .map((b) => [b.style.left, b.style.width, b.getAttribute('title')]);
    const stripsOf = (name) => {
      const block = screen.getAllByTestId('cal-block').find((b) => b.querySelector('.cal-block__name').textContent === name);
      return [...block.querySelectorAll('.cal-block-pause-strip')].map((s) => [s.style.left, s.style.width, s.textContent]);
    };

    it('covers only its own columns, and inside a competition only the lanes that stop', async () => {
      window.API.fetchViewerCalendar.mockResolvedValue(PART);
      const { container } = render(page());
      await settle();
      const lane = parseFloat(container.querySelector('[data-cal-day="1"]').style.width) / 3;
      expect(lunchBands(container)).toEqual([
        ['0px', `${lane}px`, 'Lunch 12:30 to 13:30, Shiaijo A'],
        [`${2 * lane}px`, `${lane}px`, 'Lunch 12:30 to 13:30, Shiaijo C'],
      ]);
      // Men's Individual stops on A only, so its strip covers A's lane.
      expect(stripsOf("Men's Individual")).toEqual([['-1.5px', `${lane}px`, expect.any(String)]]);
      // Women's Individual stops on all of its one shiaijo: the strip is whole.
      expect(stripsOf("Women's Individual")).toEqual([['', '', expect.any(String)]]);
    });

    it('follows a change to its shiaijo on an open page', async () => {
      window.API.fetchViewerCalendar.mockResolvedValue(PART);
      const { container } = render(page());
      await settle();
      const lane = parseFloat(container.querySelector('[data-cal-day="1"]').style.width) / 3;
      window.API.fetchViewerCalendar.mockResolvedValue({
        ...PART,
        days: [{ day: 1, date: '19-12-2026', breaks: [{ ...PART.days[0].breaks[0], courts: ['B'] }] }],
      });
      act(() => onEvent({ type: 'tournament_updated', seq: 1 }));
      await settle(2100);
      expect(lunchBands(container)).toEqual([[`${lane}px`, `${lane}px`, 'Lunch 12:30 to 13:30, Shiaijo B']]);
      expect(stripsOf("Men's Individual")).toEqual([[`${lane - 1.5}px`, `${lane}px`, expect.any(String)]]);
      expect(stripsOf("Women's Individual")).toEqual([]);
    });

    it('follows a change to its shiaijo on an open phone list', async () => {
      setWidth(390);
      window.API.fetchViewerCalendar.mockResolvedValue(PART);
      const { container } = render(page());
      await settle();
      const sub = () => container.querySelector('.pubcal-row--pause .pubcal-row__sub')?.textContent ?? null;
      expect(sub()).toBe('Shiaijo A and C');
      window.API.fetchViewerCalendar.mockResolvedValue({
        ...PART,
        days: [{ day: 1, date: '19-12-2026', breaks: [{ ...PART.days[0].breaks[0], courts: undefined }] }],
      });
      act(() => onEvent({ type: 'tournament_updated', seq: 1 }));
      await settle(2100);
      expect(sub()).toBeNull();
      expect(container.querySelector('.pubcal-row--pause .pubcal-row__text').textContent).toBe('Lunch, until 13:30');
    });
  });

  it('pages through days that do not fit', async () => {
    setWidth(760);
    window.API.fetchViewerCalendar.mockResolvedValue({ ...CALENDAR, courts: ['A', 'B', 'C', 'D', 'E'] });
    render(page());
    await settle();
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Sat 19 Dec');
    expect(screen.getByRole('button', { name: 'Previous days' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Next days' }));
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Sun 20 Dec');
    expect(screen.getByRole('button', { name: 'Next days' })).toBeDisabled();
  });
});

describe('keeping the calendar current', () => {
  it('reads again once for a burst of plan changes, never for a result', async () => {
    render(page());
    await settle();
    expect(window.API.fetchViewerCalendar).toHaveBeenCalledTimes(1);
    act(() => { for (let i = 1; i <= 5; i++) onEvent({ type: 'match_updated', seq: i }); });
    await settle(5000);
    expect(window.API.fetchViewerCalendar).toHaveBeenCalledTimes(1);
    act(() => { for (let i = 6; i <= 9; i++) onEvent({ type: 'schedule_updated', seq: i }); });
    expect(window.API.fetchViewerCalendar).toHaveBeenCalledTimes(1);
    await settle(2100);
    expect(window.API.fetchViewerCalendar).toHaveBeenCalledTimes(2);
  });

  it('reads nothing while Every match shows, and shows the last calendar at once on return', async () => {
    setWidth(390);
    render(page());
    await settle();
    fireEvent.click(screen.getByRole('tab', { name: 'Every match' }));
    expect(onEvent).toBeNull();
    window.API.fetchViewerCalendar.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('tab', { name: 'Calendar' }));
    expect(screen.getByText("Men's Individual")).toBeInTheDocument();
  });

  it('keeps the calendar shown when a later read fails', async () => {
    setWidth(390);
    render(page());
    await settle();
    window.API.fetchViewerCalendar.mockRejectedValue(new Error('down'));
    act(() => onEvent({ type: 'tournament_updated', seq: 1 }));
    await settle(10000);
    expect(window.API.fetchViewerCalendar.mock.calls.length).toBeGreaterThan(1);
    expect(screen.getByText("Men's Individual")).toBeInTheDocument();
    expect(screen.queryByText('Calendar not loaded')).toBeNull();
    expectReadFailuresLogged();
  });

  it('says the calendar is not loaded when the first read fails, and recovers by itself', async () => {
    setWidth(390);
    window.API.fetchViewerCalendar.mockRejectedValue(new Error('down'));
    render(page({ sseConnected: false }));
    await settle();
    expect(screen.getByText('Calendar not loaded')).toBeInTheDocument();
    expect(screen.getByText(/Connection interrupted/)).toBeInTheDocument();
    await settle(FIRST_READ_RETRY_MS * 3);
    window.API.fetchViewerCalendar.mockResolvedValue(CALENDAR);
    await settle(FIRST_READ_RETRY_MS + 2100);
    expect(screen.getByText("Men's Individual")).toBeInTheDocument();
    expect(screen.queryByText('Calendar not loaded')).toBeNull();
    expectReadFailuresLogged();
  });

  it('reads again when the event stream comes back', async () => {
    render(page());
    await settle();
    act(() => { onStatus('error'); onStatus('open'); });
    await settle(2100);
    expect(window.API.fetchViewerCalendar).toHaveBeenCalledTimes(2);
  });

  it('asks for an unread calendar no more than once per retry wait', async () => {
    window.API.fetchViewerCalendar.mockRejectedValue(new Error('down'));
    render(page());
    await settle(FIRST_READ_RETRY_MS * 4);
    // The gate tries each read twice.
    expect(window.API.fetchViewerCalendar.mock.calls.length).toBeLessThanOrEqual(10);
    expectReadFailuresLogged();
  });

  it('says there is none when it was taken down before the page knew', async () => {
    window.API.fetchViewerCalendar.mockResolvedValue(NONE);
    render(page());
    await settle();
    expect(screen.getByText('No calendar to show')).toBeInTheDocument();
  });
});
