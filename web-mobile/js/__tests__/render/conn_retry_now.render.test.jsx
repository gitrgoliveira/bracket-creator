// q-fr12-wall-time (operator decision): the red "Connection interrupted" strip
// under the admin top bar carries a small Retry now, which starts a try of the
// event stream beside the ones under way (API.retryEventsNow). Real React and
// RTL: the strip is driven by the stream's status callback.
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

let savedApi;
let savedSync;
let onStatus;
let retryEventsNow;

beforeAll(async () => {
  savedApi = { had: 'API' in window, value: window.API };
  savedSync = { had: 'subscribeSyncStatus' in window, value: window.subscribeSyncStatus };
  await import('../../admin_shell.jsx');
});

afterAll(() => {
  if (savedApi.had) window.API = savedApi.value; else delete window.API;
  if (savedSync.had) window.subscribeSyncStatus = savedSync.value; else delete window.subscribeSyncStatus;
});

beforeEach(() => {
  vi.useFakeTimers();
  retryEventsNow = vi.fn();
  window.API = {
    ...savedApi.value,
    subscribeToEvents: (_cb, status) => { onStatus = status; return () => {}; },
    retryEventsNow,
  };
  window.subscribeSyncStatus = (fn) => { fn('synced'); return () => {}; };
});

afterEach(() => { vi.useRealTimers(); });

const renderTopbar = () => render(
  <window.AdminTopbar tournament={{ name: 'Kanto Open', competitions: [] }} onLogout={vi.fn()} onViewerMode={vi.fn()} hideRunningStrip />
);
const goDown = async () => {
  await act(async () => { onStatus('error'); });
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
};
// A pointer tap, as a touch screen makes it (a click with detail 1).
const tap = (el) => fireEvent.click(el, { detail: 1 });

describe('the connection strip\'s Retry now', () => {
  it('shows only while the strip does, and asks the stream to try now', async () => {
    renderTopbar();
    expect(screen.queryByTestId('conn-retry')).toBeNull();
    await act(async () => { onStatus('error'); });
    expect(screen.queryByTestId('conn-retry'), 'the calm pill comes first').toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    const retry = screen.getByTestId('conn-retry');
    expect(retry.textContent).toBe('Retry now');
    expect(retry.closest('[role="alert"]').textContent).toContain('Connection interrupted.');
    tap(retry);
    expect(retryEventsNow).toHaveBeenCalledTimes(1);
    await act(async () => { onStatus('open'); });
    expect(screen.queryByTestId('conn-retry')).toBeNull();
  });

  it('says it is trying for a few seconds, then goes back to Retry now', async () => {
    renderTopbar();
    await goDown();
    tap(screen.getByTestId('conn-retry'));
    expect(screen.getByTestId('conn-retry').textContent).toBe('Trying now…');
    await act(async () => { await vi.advanceTimersByTimeAsync(3999); });
    expect(screen.getByTestId('conn-retry').textContent).toBe('Trying now…');
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByTestId('conn-retry').textContent).toBe('Retry now');
  });

  it('a double tap is one retry, and a later tap is another', async () => {
    renderTopbar();
    await goDown();
    const retry = screen.getByTestId('conn-retry');
    tap(retry);
    tap(retry);
    expect(retryEventsNow).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    tap(retry);
    expect(retryEventsNow).toHaveBeenCalledTimes(2);
  });
});
