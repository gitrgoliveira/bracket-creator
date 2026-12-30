import React from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { AdminCalendarPage } from '../../admin_calendar.jsx';
import { LONG_PRESS_MS } from '../../calendar_move.jsx';
import { toastSnapshot, resetToastQueue } from '../../toast_queue.jsx';

const STUBBED_GLOBALS = {
  AdminTopbar: () => <div data-testid="admin-topbar" />,
  Breadcrumbs: () => <nav data-testid="breadcrumbs" />,
};

const CONFIG = {
  name: 'Open', date: '14-03-2026', startTime: '09:00', format: 'mixed', kind: 'individual',
  poolSize: 4, poolWinners: 2, poolSizeMode: 'min', courts: ['A', 'B'], roundRobin: false,
  withZekkenName: false, teamSize: 0, numberPrefix: 'O',
  poolMatchDurationSeconds: 180, knockoutMatchDurationSeconds: 240, swissRounds: 0,
  naginata: false, engi: false, checkInEnabled: false, twoThirdPlaces: true,
  teamMatchType: '', extraQualifiers: '',
};

const placed = (id, name, status) => ({
  id, name, status, configVersion: 'v1', date: '14-03-2026',
  placement: { placed: true, day: 1, courts: ['A'], windows: { A: { start: 540, end: 600 } }, lengthSource: 'draw' },
  clashPartners: [],
});

const CALENDAR = {
  days: [{ day: 1, date: '14-03-2026', breaks: [] }, { day: 2, date: '15-03-2026', breaks: [] }],
  courts: ['A', 'B'],
  unusedPauses: [],
  unreadableCompetitions: [],
  competitions: [placed('c1', 'Open', 'setup'), placed('c2', 'Drawn', 'draw-ready')],
};

describe('moving a competition on the calendar', () => {
  let restoreGlobals;
  let originalAPI;
  beforeAll(() => { originalAPI = window.API; restoreGlobals = installWindowStubs(STUBBED_GLOBALS); });
  afterAll(() => { restoreGlobals(); window.API = originalAPI; });

  beforeEach(() => {
    resetToastQueue();
    window.API = {
      fetchCalendar: vi.fn().mockResolvedValue(CALENDAR),
      subscribeToEvents: vi.fn(() => () => {}),
      fetchCompetitions: vi.fn().mockResolvedValue([
        { ...CONFIG, id: 'c1', name: 'Open', status: 'setup', configVersion: 'v1' },
        { ...CONFIG, id: 'c2', name: 'Drawn', status: 'draw-ready', configVersion: 'v1' },
      ]),
      previewMove: vi.fn().mockResolvedValue({
        placement: { windows: { A: { start: 630, end: 690 } }, lengthSource: 'draw' },
        overlaps: [],
      }),
      updateCompetition: vi.fn(),
    };
  });
  afterEach(() => { resetToastQueue(); vi.restoreAllMocks(); });

  const open = async () => {
    const result = render(<AdminCalendarPage tournament={{ name: 'T', courts: ['A', 'B'] }} password="pw" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByText('Open')).toBeInTheDocument());
    return result;
  };

  it('moves a competition that is not drawn with the Move button, and Undo puts it back', async () => {
    window.API.updateCompetition
      .mockResolvedValueOnce({ ...CONFIG, id: 'c1', configVersion: 'v2', startTime: '10:30' })
      .mockResolvedValueOnce({ ...CONFIG, id: 'c1', configVersion: 'v3' });
    await open();

    fireEvent.click(screen.getByRole('button', { name: 'Move Open' }));
    const dialog = await screen.findByTestId('cal-move-dialog');
    const start = within(dialog).getByLabelText('Start time');
    await waitFor(() => expect(start.value).toBe('09:00'));
    fireEvent.change(start, { target: { value: '10:30' } });
    await waitFor(() => expect(window.API.previewMove).toHaveBeenCalled());
    expect(await within(dialog).findByText('Runs 10:30 to 11:30.')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
    const [id, body, pw] = window.API.updateCompetition.mock.calls[0];
    expect([id, pw]).toEqual(['c1', 'pw']);
    expect(body.startTime).toBe('10:30');
    expect(body.configVersion).toBe('v1');
    expect(body.restoreMatchTimes).toBeUndefined();

    const line = await screen.findByTestId('cal-moved-line');
    expect(line).toHaveTextContent('just now. Undo puts it back where it was.');
    // The toast names where it went from and to; the line carries Undo.
    expect(toastSnapshot()?.message).toMatch(/^Moved .+ from .+ at 09:00 to .+ at 10:30\.$/);
    fireEvent.click(within(line).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(2));
    const undoBody = window.API.updateCompetition.mock.calls[1][1];
    expect(undoBody.startTime).toBe('09:00');
    expect(undoBody.configVersion).toBe('v2');
    await waitFor(() => expect(screen.queryByTestId('cal-moved-line')).toBeNull());
  });

  it('shows what a drawn competition\'s matches would do, keeps its shiaijo, and Undo sends the exact times back', async () => {
    window.API.previewMove.mockResolvedValue({
      placement: {}, overlaps: [],
      retime: { anyChange: true, matchCount: 7, notFreshCount: 2, courts: [{ court: 'A', oldStart: 540, oldEnd: 600, newStart: 630, newEnd: 690 }] },
    });
    const times = [{ matchId: 'Pool A-0', was: '09:00', now: '10:30' }];
    window.API.updateCompetition
      .mockResolvedValueOnce({ ...CONFIG, id: 'c2', status: 'draw-ready', configVersion: 'v2', previousTimes: times })
      .mockResolvedValueOnce({ ...CONFIG, id: 'c2', status: 'draw-ready', configVersion: 'v3' });
    await open();

    fireEvent.click(screen.getByRole('button', { name: 'Move Drawn' }));
    const dialog = await screen.findByTestId('cal-move-dialog');
    const start = within(dialog).getByLabelText('Start time');
    await waitFor(() => expect(start.value).toBe('09:00'));
    fireEvent.change(start, { target: { value: '10:30' } });

    const warning = await within(dialog).findByTestId('retime-warning');
    expect(warning).toHaveTextContent('Moving it moves its 7 matches');
    expect(warning).toHaveTextContent('Shiaijo A: 10:30 to 11:30 (was 09:00 to 10:00)');
    expect(warning).toHaveTextContent('2 of its matches no longer have the times a fresh draw would give them now');
    expect(within(dialog).getByRole('button', { name: 'Shiaijo (court) A' })).toBeDisabled();
    expect(within(dialog).getByText('Its shiaijo stay as drawn. To use other shiaijo, discard the draw first.')).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
    expect(window.API.updateCompetition.mock.calls[0][1].courts).toEqual(['A', 'B']);

    const line = await screen.findByTestId('cal-moved-line');
    fireEvent.click(within(line).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(2));
    expect(window.API.updateCompetition.mock.calls[1][1].restoreMatchTimes).toEqual(times);
  });

  it('warns about a clash at the new time for a drawn competition, and still moves it', async () => {
    window.API.previewMove.mockResolvedValue({
      placement: {},
      overlaps: [{ competitionId: 'c1', name: 'Open', court: 'A', start: 630, end: 690 }],
      retime: { anyChange: true, matchCount: 7, notFreshCount: 0, courts: [{ court: 'A', oldStart: 540, oldEnd: 600, newStart: 630, newEnd: 690 }] },
    });
    window.API.updateCompetition.mockResolvedValue({ ...CONFIG, id: 'c2', status: 'draw-ready', configVersion: 'v2', previousTimes: [] });
    await open();

    fireEvent.click(screen.getByRole('button', { name: 'Move Drawn' }));
    const dialog = await screen.findByTestId('cal-move-dialog');
    const start = within(dialog).getByLabelText('Start time');
    await waitFor(() => expect(start.value).toBe('09:00'));
    fireEvent.change(start, { target: { value: '10:30' } });

    expect(await within(dialog).findByText('Overlaps Open on Shiaijo A. You can still move it.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('retime-warning')).toHaveTextContent('Moving it moves its 7 matches');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
  });

  it('keeps the dialog and the server\'s sentence when the move is refused', async () => {
    const err = new Error('This competition changed while you were moving it. Nothing was moved; try again.');
    err.code = 'retime_retry';
    window.API.updateCompetition.mockRejectedValue(err);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Move Drawn' }));
    const dialog = await screen.findByTestId('cal-move-dialog');
    const start = within(dialog).getByLabelText('Start time');
    await waitFor(() => expect(start.value).toBe('09:00'));
    fireEvent.change(start, { target: { value: '10:30' } });
    await waitFor(() => expect(window.API.previewMove).toHaveBeenCalled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Nothing was moved; try again.');
    expect(start.value).toBe('10:30');
    expect(screen.queryByTestId('cal-moved-line')).toBeNull();
  });

  it('closes the Move dialog on Escape, writing nothing', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Move Open' }));
    await screen.findByTestId('cal-move-dialog');
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('cal-move-dialog')).toBeNull());
    expect(window.API.updateCompetition).not.toHaveBeenCalled();
  });

  it('keeps the Move dialog open on Escape while the move is being saved', async () => {
    let resolveSave;
    window.API.updateCompetition.mockReturnValue(new Promise((r) => { resolveSave = r; }));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Move Open' }));
    const dialog = await screen.findByTestId('cal-move-dialog');
    const start = within(dialog).getByLabelText('Start time');
    await waitFor(() => expect(start.value).toBe('09:00'));
    fireEvent.change(start, { target: { value: '10:30' } });
    await waitFor(() => expect(window.API.previewMove).toHaveBeenCalled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('cal-move-dialog')).toBeInTheDocument();
    resolveSave({ ...CONFIG, id: 'c1', configVersion: 'v2', startTime: '10:30' });
    await waitFor(() => expect(screen.queryByTestId('cal-move-dialog')).toBeNull());
  });

  it('says so and drops the Undo line when something changed since the move', async () => {
    const stale = new Error('Changed since the move; Undo not applied.');
    stale.code = 'undo_stale';
    window.API.updateCompetition
      .mockResolvedValueOnce({ ...CONFIG, id: 'c2', status: 'draw-ready', configVersion: 'v2', previousTimes: [] })
      .mockRejectedValueOnce(stale);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Move Drawn' }));
    const dialog = await screen.findByTestId('cal-move-dialog');
    const start = within(dialog).getByLabelText('Start time');
    await waitFor(() => expect(start.value).toBe('09:00'));
    fireEvent.change(start, { target: { value: '10:30' } });
    await waitFor(() => expect(window.API.previewMove).toHaveBeenCalled());
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    const line = await screen.findByTestId('cal-moved-line');
    fireEvent.click(within(line).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.queryByTestId('cal-moved-line')).toBeNull());
    expect(toastSnapshot()?.message).toBe('Changed since the move; Undo not applied.');
  });

  it('offers no Move on a competition that has started', async () => {
    window.API.fetchCalendar.mockResolvedValue({
      ...CALENDAR,
      competitions: [placed('c1', 'Open', 'pools'), placed('c2', 'Drawn', 'completed')],
    });
    await open();
    expect(screen.queryByRole('button', { name: /^Move / })).toBeNull();
    expect(screen.getByText('Running: cannot be moved')).toBeInTheDocument();
  });

  describe('dragging a block', () => {
    let restoreRect;
    let dayRectCalls;
    beforeEach(() => {
      dayRectCalls = 0;
      const real = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function rect() {
        const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top });
        const day = this.getAttribute && this.getAttribute('data-cal-day');
        if (day) {
          dayRectCalls += 1;
          return box(day === '1' ? 100 : 500, 100, 380, 900);
        }
        if (this.classList && this.classList.contains('cal-grid-frame')) return box(48, 80, 440, 920);
        if (this.classList && this.classList.contains('cal-block')) return box(100, 220, 100, 60); // 540 minutes: two hours after the day's 07:00 top
        return real.call(this);
      };
      restoreRect = () => { Element.prototype.getBoundingClientRect = real; };
    });
    afterEach(() => { restoreRect(); });

    const drag = (from, to) => {
      const block = screen.getByRole('button', { name: /^Open, / });
      fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: from.x, clientY: from.y });
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: to.x, clientY: to.y });
      fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse', clientX: to.x, clientY: to.y });
    };

    it('drops a competition that is not drawn on another day and saves it, keeping the start', async () => {
      window.API.updateCompetition.mockResolvedValue({ ...CONFIG, id: 'c1', configVersion: 'v2' });
      await open();
      drag({ x: 105, y: 225 }, { x: 505, y: 225 });
      await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
      const body = window.API.updateCompetition.mock.calls[0][1];
      expect(body.date).toBe('15-03-2026');
      expect(body.startTime).toBe('09:00');
      expect(body.configVersion).toBe('v1');
      expect(await screen.findByTestId('cal-moved-line')).toHaveTextContent('just now. Undo puts it back where it was.');
    });

    it('saves the dropped start time when an undrawn block started later than its stored start', async () => {
      window.API.fetchCalendar.mockResolvedValue({
        ...CALENDAR,
        days: [
          { day: 1, date: '14-03-2026', breaks: [{ name: 'Opening', start: '09:00', end: '09:30', startMins: 540, endMins: 570 }] },
          { day: 2, date: '15-03-2026', breaks: [] },
        ],
        competitions: [
          {
            ...placed('c1', 'Open', 'setup'),
            placement: { placed: true, day: 1, courts: ['A'], windows: { A: { start: 570, end: 630 } }, lengthSource: 'estimate' },
          },
          placed('c2', 'Drawn', 'draw-ready'),
        ],
      });
      window.API.updateCompetition.mockResolvedValue({ ...CONFIG, id: 'c1', configVersion: 'v2', startTime: '14:00' });
      await open();
      drag({ x: 105, y: 225 }, { x: 105, y: 525 });
      await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
      const body = window.API.updateCompetition.mock.calls[0][1];
      expect(body.date).toBe('14-03-2026');
      expect(body.startTime).toBe('14:00');
    });

    it('reaches the afternoon on a day with morning competitions only, and shows the block there at once', async () => {
      let answer;
      window.API.updateCompetition.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      const { container } = await open();
      const block = screen.getByRole('button', { name: /^Open, / });
      fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 105, clientY: 225 });
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 105, clientY: 525 });
      // 300 px down is five hours later, outlined where it would land.
      expect(screen.getByTestId('cal-drop-slot').style.top).toBe('420px');
      expect(container.querySelector('.cal-block--dragging')).toHaveTextContent('Open');
      fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse', clientX: 105, clientY: 525 });
      // The save has not been answered yet.
      expect(await screen.findByRole('button', { name: /^Open, 14:00 to / })).toBeInTheDocument();
      expect(screen.queryByTestId('cal-drop-slot')).toBeNull();
      await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
      expect(window.API.updateCompetition.mock.calls[0][1].startTime).toBe('14:00');
      await act(async () => { answer({ ...CONFIG, id: 'c1', configVersion: 'v2' }); });
    });

    it('puts the block back when the move is refused', async () => {
      let refuse;
      window.API.updateCompetition.mockReturnValue(new Promise((_resolve, reject) => { refuse = reject; }));
      await open();
      drag({ x: 105, y: 225 }, { x: 105, y: 525 });
      expect(await screen.findByRole('button', { name: /^Open, 14:00 to / })).toBeInTheDocument();
      await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
      await act(async () => { refuse(new Error('No.')); });
      expect(await screen.findByRole('button', { name: /^Open, 09:00 to / })).toBeInTheDocument();
    });

    it('keeps the block where it was dropped when the follow-up calendar read fails, until a later server read lands', async () => {
      let sse = null;
      window.API.subscribeToEvents = vi.fn((cb) => { sse = cb; return () => {}; });
      let failRead;
      const movedCal = {
        ...CALENDAR,
        competitions: [
          {
            ...CALENDAR.competitions[0],
            placement: { placed: true, day: 1, courts: ['A'], windows: { A: { start: 845, end: 905 } }, lengthSource: 'draw' },
          },
          CALENDAR.competitions[1],
        ],
      };
      window.API.fetchCalendar
        .mockResolvedValueOnce(CALENDAR)
        .mockImplementationOnce(() => new Promise((_resolve, reject) => { failRead = reject; }))
        .mockResolvedValueOnce(movedCal);
      window.API.updateCompetition.mockResolvedValue({ ...CONFIG, id: 'c1', configVersion: 'v2', startTime: '14:00' });

      await open();
      drag({ x: 105, y: 225 }, { x: 105, y: 525 });
      await waitFor(() => expect(failRead).toBeTypeOf('function'));

      await act(async () => {
        failRead(new Error('Failed to fetch'));
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(screen.getByRole('button', { name: /^Open, 14:00 to / })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Open, 09:00 to / })).toBeNull();

      // Still held as a saved pending move until a server read lands, so a second drag does not start from stale data.
      drag({ x: 105, y: 525 }, { x: 105, y: 225 });
      expect(window.API.updateCompetition).toHaveBeenCalledTimes(1);

      vi.useFakeTimers();
      try {
        act(() => { sse({ type: 'schedule_updated' }); });
        await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      } finally {
        vi.useRealTimers();
      }

      expect(window.API.fetchCalendar).toHaveBeenCalledTimes(3);
      expect(screen.getByRole('button', { name: /^Open, 14:05 to / })).toBeInTheDocument();
    });

    it('writes nothing for a drop where the block already is, nor for a click', async () => {
      await open();
      drag({ x: 105, y: 225 }, { x: 108, y: 226 });
      drag({ x: 105, y: 225 }, { x: 105, y: 225 });
      expect(window.API.updateCompetition).not.toHaveBeenCalled();
      expect(screen.queryByTestId('cal-moved-line')).toBeNull();
    });

    it('asks first when a drawn competition\'s matches would change, and only then saves', async () => {
      window.API.previewMove.mockResolvedValue({
        placement: {}, overlaps: [],
        retime: { anyChange: true, matchCount: 3, notFreshCount: 0, courts: [{ court: 'A', oldStart: 540, oldEnd: 600, newStart: 540, newEnd: 600 }] },
      });
      window.API.updateCompetition.mockResolvedValue({ ...CONFIG, id: 'c2', status: 'draw-ready', configVersion: 'v2', previousTimes: [] });
      await open();
      const block = screen.getByRole('button', { name: /^Drawn, / });
      fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 105, clientY: 225 });
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 505, clientY: 225 });
      fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse', clientX: 505, clientY: 225 });
      const dialog = await screen.findByTestId('cal-move-dialog');
      expect(window.API.updateCompetition).not.toHaveBeenCalled();
      await within(dialog).findByTestId('retime-warning');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
      await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
      expect(window.API.updateCompetition.mock.calls[0][1].date).toBe('15-03-2026');
    });

    it('saves a drawn competition at once when no match would change its time', async () => {
      window.API.previewMove.mockResolvedValue({
        placement: {}, overlaps: [],
        retime: { anyChange: false, matchCount: 3, notFreshCount: 0, courts: [] },
      });
      window.API.updateCompetition.mockResolvedValue({ ...CONFIG, id: 'c2', status: 'draw-ready', configVersion: 'v2', previousTimes: [] });
      await open();
      const block = screen.getByRole('button', { name: /^Drawn, / });
      fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 105, clientY: 225 });
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 505, clientY: 225 });
      fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse', clientX: 505, clientY: 225 });
      await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('cal-move-dialog')).toBeNull();
    });

    it('leaves out the tail of a late competition while it is dragged, and only that one', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 2, 14, 10, 10) });
      try {
        // Both are planned to 10:00 and expected at 10:20.
        const waiting = (competitionId, court) => ({
          competitionId, competitionStartTime: '09:00', drawIndex: 0, court, scheduledAt: '09:50', status: 'scheduled', slotMinutes: 10,
        });
        const onB = { ...placed('c3', 'Beside', 'pools') };
        onB.placement = { ...onB.placement, courts: ['B'], windows: { B: { start: 540, end: 600 } } };
        window.API.fetchCalendar.mockResolvedValue({
          ...CALENDAR,
          competitions: [placed('c2', 'Drawn', 'draw-ready'), onB],
          pace: { date: '14-03-2026', rows: [waiting('c2', 'A'), waiting('c3', 'B')] },
        });
        const { container } = render(<AdminCalendarPage tournament={{ name: 'T', date: '14-03-2026', courts: ['A', 'B'] }} password="pw" onBack={() => {}} />);
        const block = await screen.findByRole('button', { name: /^Drawn, / });
        const tails = () => [...container.querySelectorAll('.cal-late-tail')].map((t) => t.style.left);
        const both = tails();
        expect(both).toHaveLength(2);
        expect(both).toContain('0px'); // Drawn's, on Shiaijo A
        const foot = container.querySelector('[data-cal-day="1"]').style.height;

        fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 105, clientY: 225 });
        expect(tails()).toEqual(both);
        fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 105, clientY: 325 });
        expect(container.querySelector('.cal-block--dragging')).toHaveTextContent('Drawn');
        expect(tails()).toEqual(both.filter((left) => left !== '0px'));
        // Nothing else moves under the drag.
        expect(container.querySelector('[data-cal-day="1"]').style.height).toBe(foot);

        fireEvent.keyDown(window, { key: 'Escape' });
        expect(tails()).toEqual(both);
      } finally {
        vi.useRealTimers();
      }
    });

    it('drops an undrawn competition across lanes on the same day and names the shiaijo in the toast', async () => {
      window.API.fetchCompetitions.mockResolvedValue([
        { ...CONFIG, id: 'c1', name: 'Open', status: 'setup', configVersion: 'v1', courts: ['A'] },
      ]);
      window.API.updateCompetition.mockResolvedValue({ ...CONFIG, id: 'c1', configVersion: 'v2', courts: ['B'] });
      await open();
      drag({ x: 105, y: 225 }, { x: 350, y: 225 });
      await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
      const body = window.API.updateCompetition.mock.calls[0][1];
      expect(body.date).toBe('14-03-2026');
      expect(body.startTime).toBe('09:00');
      expect(body.courts).toEqual(['B']);
      expect(await screen.findByTestId('cal-moved-line')).toHaveTextContent('just now.');
      expect(toastSnapshot()?.message).toMatch(/^Moved Open from .+ at 09:00 on Shiaijo A to .+ at 09:00 on Shiaijo B\.$/);
    });

    it('outlines where a dragged block lands: at the time dropped beside a pause, after it on the paused shiaijo', async () => {
      window.API.fetchCalendar.mockResolvedValue({
        ...CALENDAR,
        days: [
          { day: 1, date: '14-03-2026', breaks: [{ index: 0, name: 'Lunch', start: '12:00', end: '13:00', startMins: 720, endMins: 780, courts: ['B'] }] },
          { day: 2, date: '15-03-2026', breaks: [] },
        ],
      });
      window.API.fetchCompetitions.mockResolvedValue([
        { ...CONFIG, id: 'c1', name: 'Open', status: 'setup', configVersion: 'v1', courts: ['A'] },
      ]);
      window.API.updateCompetition.mockResolvedValue({ ...CONFIG, id: 'c1', configVersion: 'v2', courts: ['B'], startTime: '13:00' });
      const { container } = await open();
      const laneWidth = parseFloat(container.querySelector('[data-cal-day="1"]').style.width) / 2;
      const block = screen.getByRole('button', { name: /^Open, / });
      // Picked up 5 px inside its corner: the block's top is 5 px above the pointer.
      fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 105, clientY: 225 });
      // 12:00 on Shiaijo A, where nothing stops.
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 105, clientY: 405 });
      let slot = screen.getByTestId('cal-drop-slot');
      expect([slot.style.top, slot.style.left]).toEqual(['300px', '0px']);
      expect(container.querySelector('.cal-ghost')).toHaveTextContent('12:00 to 13:00, Shiaijo A');
      // 12:00 on Shiaijo B, lunch there until 13:00.
      const onB = 100 + laneWidth + 5;
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: onB, clientY: 405 });
      slot = screen.getByTestId('cal-drop-slot');
      expect([slot.style.top, slot.style.left]).toEqual(['360px', `${laneWidth}px`]);
      expect(container.querySelector('.cal-ghost')).toHaveTextContent('13:00 to 14:00, Shiaijo B');
      fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse', clientX: onB, clientY: 405 });
      await waitFor(() => expect(window.API.updateCompetition).toHaveBeenCalledTimes(1));
      const body = window.API.updateCompetition.mock.calls[0][1];
      expect([body.startTime, body.courts]).toEqual(['13:00', ['B']]);
    });

    it('clamps the drop-slot outline at the top of the day body', async () => {
      await open();
      const block = screen.getByRole('button', { name: /^Open, / });
      fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 105, clientY: 225 });
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 105, clientY: 80 });
      const slot = screen.getByTestId('cal-drop-slot');
      expect(slot.style.top).toBe('0px');
      expect(slot.style.height).toBe('35px');
      fireEvent.keyDown(window, { key: 'Escape' });
    });

    it('scrolls the lanes sideways when a mouse drag is held near the right edge', async () => {
      const { container } = await open();
      const frames = [];
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        frames.push(cb);
        return frames.length;
      });
      vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
      const frame = container.querySelector('.cal-grid-frame');
      Object.defineProperty(frame, 'scrollWidth', { value: 1200, configurable: true });
      Object.defineProperty(frame, 'clientWidth', { value: 440, configurable: true });

      const block = screen.getByRole('button', { name: /^Open, / });
      fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 105, clientY: 225 });
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 470, clientY: 225 });
      act(() => { frames.splice(0).forEach((cb) => cb(0)); });
      expect(frame.scrollLeft).toBeGreaterThan(0);
      fireEvent.keyDown(window, { key: 'Escape' });
    });

    it('does not recompute the drop slot when edge scrolling cannot move further', async () => {
      const { container } = await open();
      const frames = [];
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        frames.push(cb);
        return frames.length;
      });
      const scrollBySpy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
      const frame = container.querySelector('.cal-grid-frame');
      Object.defineProperty(frame, 'scrollWidth', { value: 1200, configurable: true });
      Object.defineProperty(frame, 'clientWidth', { value: 440, configurable: true });
      Object.defineProperty(frame, 'scrollLeft', { get: () => 760, set: () => {}, configurable: true });

      const block = screen.getByRole('button', { name: /^Open, / });
      fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 105, clientY: 225 });
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 470, clientY: window.innerHeight - 10 });
      const callsBefore = dayRectCalls;
      act(() => { frames.splice(0).forEach((cb) => cb(0)); });
      expect(scrollBySpy).toHaveBeenCalled();
      expect(dayRectCalls).toBe(callsBefore);
      fireEvent.keyDown(window, { key: 'Escape' });
    });

    it('stops the animation-frame loop when unmounted mid-drag', async () => {
      const { unmount } = await open();
      const frames = [];
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
        frames.push(cb);
        return frames.length;
      });
      const block = screen.getByRole('button', { name: /^Open, / });
      fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 105, clientY: 225 });
      fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 140, clientY: 225 });
      expect(frames).toHaveLength(1);
      unmount();
      act(() => { frames.splice(0).forEach((cb) => cb(0)); });
      expect(frames).toHaveLength(0);
    });

    it('clears a pending long-press timer when unmounted before pick-up', async () => {
      const { unmount } = await open();
      vi.useFakeTimers();
      try {
        const frames = [];
        vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
          frames.push(cb);
          return frames.length;
        });
        const block = screen.getByRole('button', { name: /^Open, / });
        fireEvent.pointerDown(block, { pointerId: 1, pointerType: 'touch', clientX: 105, clientY: 225 });
        unmount();
        act(() => { vi.advanceTimersByTime(LONG_PRESS_MS + 50); });
        expect(frames).toHaveLength(0);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
