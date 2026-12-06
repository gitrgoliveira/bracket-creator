// bc-slim P5.2: the top bar's pill and its outage strip carry the time the page
// was last known current ("as of", local clock, no date), read from the
// operator's stored copy (operator_snapshot.jsx), so a page that may be out of
// date never reads as current. Real React and RTL; the stream's status
// callback drives the link, the stored copy is the real owner over a memory
// backend with a clock the test sets.
import React from 'react';
import { render, screen, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

let savedApi;
let savedSync;
let savedSnap;
let onStatus;
let clock;
let snap;
let createOperatorSnapshot;
let memoryBackend;
let asOfClock;

// 13:52 on the tablet's own clock, whatever its zone.
const at1352 = new Date(2026, 11, 5, 13, 52, 30).getTime();

beforeAll(async () => {
  savedApi = { had: 'API' in window, value: window.API };
  savedSync = { had: 'subscribeSyncStatus' in window, value: window.subscribeSyncStatus };
  savedSnap = { had: 'operatorSnapshot' in window, value: window.operatorSnapshot };
  await import('../../admin_shell.jsx');
  ({ createOperatorSnapshot, memoryBackend } = await import('../../operator_snapshot.jsx'));
  ({ asOfClock } = await import('../../link_status.jsx'));
});

afterAll(() => {
  if (savedApi.had) window.API = savedApi.value; else delete window.API;
  if (savedSync.had) window.subscribeSyncStatus = savedSync.value; else delete window.subscribeSyncStatus;
  if (savedSnap.had) window.operatorSnapshot = savedSnap.value; else delete window.operatorSnapshot;
});

beforeEach(() => {
  vi.useFakeTimers();
  clock = at1352;
  snap = createOperatorSnapshot({ backend: memoryBackend(), now: () => clock });
  window.operatorSnapshot = snap;
  window.API = {
    ...savedApi.value,
    subscribeToEvents: (_cb, status) => { onStatus = status; return () => {}; },
    retryEventsNow: vi.fn(),
  };
  window.subscribeSyncStatus = (fn) => { fn('synced'); return () => {}; };
});

afterEach(() => { vi.useRealTimers(); });

const renderTopbar = () => render(
  <window.AdminTopbar tournament={{ name: 'Kanto Open', competitions: [] }} onLogout={vi.fn()} onViewerMode={vi.fn()} hideRunningStrip />
);
const pill = () => document.querySelector('.topbar__conn');
const goDown = async () => {
  await act(async () => { onStatus('error'); });
  await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
};

describe('asOfClock', () => {
  it('reads the local clock, 24 hours, no date', () => {
    expect(asOfClock(at1352)).toBe('13:52');
    expect(asOfClock(new Date(2026, 11, 5, 7, 5).getTime())).toBe('07:05');
  });
  it('has no time to give for nothing held', () => {
    expect(asOfClock(null)).toBeNull();
    expect(asOfClock(0)).toBeNull();
    expect(asOfClock(Number.NaN)).toBeNull();
  });
});

describe('the pill and the outage strip carry the time', () => {
  it('says "Offline, as of 13:52" once the link is down, and "Connected" again when it is back', async () => {
    snap.heard();
    renderTopbar();
    expect(pill().textContent).toContain('Connected');
    expect(pill().textContent).not.toContain('as of');
    await act(async () => { onStatus('error'); });
    expect(pill().textContent).toContain('Reconnecting…');
    expect(pill().textContent).not.toContain('Offline');
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(pill().textContent).toContain('Offline, as of 13:52');
    expect(pill().classList.contains('topbar__conn--down')).toBe(true);
    await act(async () => { onStatus('open'); });
    expect(pill().textContent).toContain('Connected');
    expect(pill().textContent).not.toContain('as of');
  });

  it('the strip names the tablet\'s copy, its time, and what happens to results', async () => {
    snap.heard();
    renderTopbar();
    expect(screen.queryByRole('alert')).toBeNull();
    await goDown();
    const strip = screen.getByRole('alert');
    expect(screen.getByTestId('conn-alert-text').textContent).toBe(
      "Offline. Showing this tablet's copy from 13:52. Results you record are kept here and sent when the link is back."
    );
    expect(strip.textContent).toContain('Retry now');
  });

  it('the time is when the page was last current, not when the link dropped', async () => {
    snap.heard();
    renderTopbar();
    clock = new Date(2026, 11, 5, 14, 30).getTime();
    await act(async () => { onStatus('error'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(pill().textContent).toContain('Offline, as of 13:52');
  });

  it('keeps the plain words when no copy is held, since there is no time to give', async () => {
    window.operatorSnapshot = createOperatorSnapshot({ backend: memoryBackend(), now: () => clock });
    renderTopbar();
    await goDown();
    expect(pill().textContent).toContain('Reconnecting…');
    expect(pill().textContent).not.toContain('as of');
    expect(screen.getByRole('alert').textContent).toContain('Connection interrupted.');
  });

  it('keeps the plain words where there is no stored copy at all', async () => {
    delete window.operatorSnapshot;
    renderTopbar();
    await goDown();
    expect(pill().textContent).toContain('Reconnecting…');
    expect(screen.getByRole('alert').textContent).toContain('Connection interrupted.');
  });

  it('keeps "Reconnecting…" for a brief drop, even with a stored copy held', async () => {
    snap.heard();
    renderTopbar();
    await act(async () => { onStatus('error'); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(pill().textContent).toContain('Reconnecting…');
    expect(pill().textContent).not.toContain('as of');
    expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => { onStatus('open'); });
    expect(pill().textContent).toContain('Connected');
  });
});

describe('a page still showing the stored copy says so while connected', () => {
  it('shows "Connected, as of" the copy\'s time and keeps the label visible, then goes plain', async () => {
    const stored = { tournament: { name: 'Kanto Open', competitions: [] }, seq: 4, run: 'r1', takenAt: at1352 };
    const fake = {
      asOf: () => stored.takenAt,
      showsStoredCopy: () => true,
      subscribe: vi.fn(() => () => {}),
    };
    window.operatorSnapshot = fake;
    renderTopbar();
    expect(pill().textContent).toContain('Connected, as of 13:52');
    expect(pill().classList.contains('topbar__conn--stored')).toBe(true);
    expect(pill().classList.contains('topbar__conn--down')).toBe(false);
    expect(fake.subscribe).toHaveBeenCalledTimes(1);
  });

  it('redraws when the stored copy stops being shown', async () => {
    let shown = true;
    let tell;
    window.operatorSnapshot = {
      asOf: () => (shown ? at1352 : at1352 + 3 * 60000),
      showsStoredCopy: () => shown,
      subscribe: (fn) => { tell = fn; return () => {}; },
    };
    renderTopbar();
    expect(pill().textContent).toContain('Connected, as of 13:52');
    shown = false;
    await act(async () => { tell(); });
    expect(pill().textContent).toContain('Connected');
    expect(pill().textContent).not.toContain('as of');
    expect(pill().classList.contains('topbar__conn--stored')).toBe(false);
  });
});
