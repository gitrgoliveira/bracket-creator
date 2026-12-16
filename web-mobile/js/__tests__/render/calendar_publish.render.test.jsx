import React from 'react';
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { AdminCalendarPage, CALENDAR_PUBLISHED_TOAST, CALENDAR_UNPUBLISHED_TOAST } from '../../admin_calendar.jsx';
import { operatorSnapshot } from '../../operator_snapshot.jsx';
import * as toasts from '../../toast_queue.jsx';

const CALENDAR = { days: [{ day: 1, date: '16-05-2026', breaks: [] }], courts: ['A'], competitions: [], calendarPublished: false };
const TOURNAMENT = { id: 't1', name: 'Kanto Open', courts: ['A'] };

let restore;
let onEvent;
beforeAll(() => { restore = installWindowStubs({ AdminTopbar: () => null, Breadcrumbs: () => null }); });
afterAll(() => restore());
beforeEach(() => {
  window.API = {
    fetchCalendar: vi.fn(async () => CALENDAR),
    publishCalendar: vi.fn(async () => ({ calendarPublished: true })),
    unpublishCalendar: vi.fn(async () => ({ calendarPublished: false })),
    subscribeToEvents: vi.fn((cb) => { onEvent = cb; return () => {}; }),
  };
  vi.spyOn(toasts, 'pushToast').mockImplementation(() => {});
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

const open = async (tournament = TOURNAMENT) => {
  render(<AdminCalendarPage tournament={tournament} password="pw" onBack={() => {}} />);
  await waitFor(() => expect(screen.getByTestId('cal-publish-toggle')).toBeInTheDocument());
};

describe('Publish calendar', () => {
  it('publishes, says so, and links to the page spectators see', async () => {
    let done;
    window.API.publishCalendar.mockReturnValue(new Promise((r) => { done = r; }));
    await open();
    expect(screen.getByTestId('cal-published-hint').textContent).toBe('Not published. Spectators see only competitions whose draw is published or that have started.');
    const button = screen.getByRole('button', { name: 'Publish calendar' });
    expect(button.nextElementSibling.textContent).toBe('+ Add a pause');
    fireEvent.click(button);
    expect(window.API.publishCalendar).toHaveBeenCalledWith('pw');
    expect(screen.getByRole('button', { name: 'Publishing…' })).toBeDisabled();
    await act(async () => done({ calendarPublished: true }));
    expect(toasts.pushToast).toHaveBeenCalledWith(CALENDAR_PUBLISHED_TOAST, 'success');
    expect(screen.getByRole('button', { name: 'Unpublish' })).toBeEnabled();
    expect(screen.getByText(/Spectators can see this calendar on the Schedule page/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Open the Schedule page' });
    expect(link).toHaveAttribute('href', '/schedule');
    expect(link).toHaveAttribute('target', '_blank');
  });

  it('opens as published, and unpublishes', async () => {
    window.API.fetchCalendar.mockResolvedValue({ ...CALENDAR, calendarPublished: true });
    await open();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Unpublish' })));
    expect(window.API.unpublishCalendar).toHaveBeenCalledWith('pw');
    expect(toasts.pushToast).toHaveBeenCalledWith(CALENDAR_UNPUBLISHED_TOAST, 'success');
    expect(screen.getByRole('button', { name: 'Publish calendar' })).toBeEnabled();
  });

  it('follows another device that publishes it', async () => {
    await open();
    window.API.fetchCalendar.mockResolvedValue({ ...CALENDAR, calendarPublished: true });
    act(() => onEvent({ type: 'tournament_updated' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unpublish' })).toBeInTheDocument(), { timeout: 3000 });
  });

  it('a refusal is shown and the button works again', async () => {
    window.API.publishCalendar.mockRejectedValue(new Error('No connection'));
    await open();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Publish calendar' })));
    expect(toasts.pushToast).toHaveBeenCalledWith('No connection', 'error');
    expect(console.error).toHaveBeenCalledTimes(1);
    console.error.mockClear();
    expect(screen.getByRole('button', { name: 'Publish calendar' })).toBeEnabled();
  });

  it('a self-run tournament has no published draws to speak of', async () => {
    await open({ ...TOURNAMENT, mode: 'self-run' });
    expect(screen.getByTestId('cal-published-hint').textContent).toBe('Not published. Spectators see only competitions whose draw is made.');
  });

  it('is not offered over the calendar this tablet stored', async () => {
    window.API.fetchCalendar.mockRejectedValue(new Error('offline'));
    vi.spyOn(operatorSnapshot, 'openCalendar').mockResolvedValue({ data: CALENDAR, takenAt: 0 });
    render(<AdminCalendarPage tournament={TOURNAMENT} password="pw" onBack={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('cal-stored-line')).toBeInTheDocument());
    expect(screen.queryByTestId('cal-publish-toggle')).toBeNull();
    expect(screen.queryByTestId('cal-published-hint')).toBeNull();
  });
});
