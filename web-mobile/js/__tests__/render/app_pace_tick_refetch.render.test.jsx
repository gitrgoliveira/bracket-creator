import React from 'react';
import { act } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle, propsProbe } from '../helpers/mount_app.js';
import { PACE_TICK_MS, paceDisplayOf } from '../../court_pace.jsx';
import { HELD_PUSH_WAIT_MS } from '../../refetch_gate.jsx';

// On a competition page the pace tick refetches the tournament every
// PACE_TICK_MS, so shared-court pace drift stays current. That refetch goes
// through the SSE effect's gates (maybeLoad, the sign-in prompt, a hidden
// tab) and lands after a random delay, so the open tabs do not all ask at the
// same moment. The delay starts at HELD_PUSH_WAIT_MS (the list gate's window,
// createRefetchGate, refetch_gate.jsx), so even a zero draw lands after it.

const sse = { emit: null };
const page = propsProbe(() => <div data-testid="viewer-competition" />);

const STUBBED_GLOBALS = {
  ViewerCompetition: page.Component,
  API: {
    fetchTournament: vi.fn(async () => ({ name: 'T', courts: ['A'] })),
    fetchCompetitions: vi.fn(async () => [{ id: 'c1', name: 'Open', date: '2026-11-01' }]),
    fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
    fetchAnnouncements: vi.fn(async () => []),
    fetchCompetitionDetails: vi.fn(async (id) => ({
      config: { id, name: 'Open', kind: 'individual', format: 'league', status: 'pools', courts: ['A'], date: '2026-11-01' },
      pools: [], poolMatches: [], standings: {}, bracket: null,
    })),
    subscribeToEvents: vi.fn((onEvent) => { sse.emit = onEvent; return () => {}; }),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
  },
};

// Every live interval the app sets on the pace period, run by hand.
const paceIntervals = new Map();
const realSetInterval = globalThis.setInterval;
const realClearInterval = globalThis.clearInterval;
let intervalSpy;
let clearSpy;
let unmount;

const loads = () => window.API.fetchTournament.mock.calls.length;
const tick = async (random = 0) => {
  const spy = vi.spyOn(Math, 'random').mockReturnValue(random);
  try {
    await act(async () => { [...paceIntervals.values()].forEach((fn) => fn()); });
  } finally {
    spy.mockRestore();
  }
  await settle();
};
// gateWait: past the shortest delay the list gate draws.
const gateWait = () => act(async () => { await new Promise((r) => setTimeout(r, HELD_PUSH_WAIT_MS + 20)); });

beforeAll(async () => {
  intervalSpy = vi.spyOn(globalThis, 'setInterval').mockImplementation((fn, ms, ...rest) => {
    const id = realSetInterval(fn, ms, ...rest);
    if (ms === PACE_TICK_MS) paceIntervals.set(id, fn);
    return id;
  });
  clearSpy = vi.spyOn(globalThis, 'clearInterval').mockImplementation((id) => {
    paceIntervals.delete(id);
    return realClearInterval(id);
  });
  ({ unmount } = await mountApp({ path: '/competition/c1', globals: STUBBED_GLOBALS }));
});

afterAll(() => {
  if (unmount) unmount();
  intervalSpy.mockRestore();
  clearSpy.mockRestore();
});

describe('the estimates the app hands its public pages', () => {
  it("count the tournament's pauses, and a changed pause moves them without a reload", async () => {
    const day = '29-10-2026';
    const at = (h, m) => new Date(2026, 9, 29, h, m, 0).getTime();
    // A clock that reads 12:30 on that day and keeps moving.
    const shift = at(12, 30) - Date.now();
    const realNow = Date.now;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + shift);
    const tournament = (length) => ({
      name: 'T', date: day, durationDays: 1, courts: ['A'],
      pauses: [{ name: 'Lunch', start: '12:00', length, day: 0 }],
    });
    const tournaments = window.API.fetchTournament.getMockImplementation();
    const competitions = window.API.fetchCompetitions.getMockImplementation();
    window.API.fetchCompetitions.mockImplementation(async () => [{
      id: 'c1', name: 'Open', date: day, slotMinutes: 10, bracket: null,
      poolMatches: [
        // Finished 20 minutes late, so Lunch is expected from 12:20 for its full length.
        { id: 'm1', court: 'A', status: 'completed', scheduledAt: '11:50', startedAt: at(12, 10), modifiedAt: at(12, 20) },
        { id: 'm2', court: 'A', status: 'scheduled', scheduledAt: '13:00' },
      ],
    }]);
    const saved = async (length) => {
      window.API.fetchTournament.mockImplementation(async () => tournament(length));
      await act(async () => { sse.emit({ type: 'tournament_updated', data: null }); });
      await gateWait();
      await settle();
      return paceDisplayOf(page.props.paceLookup, 'c1', 'm2')?.text;
    };
    // The lowest draw of the gate's delay, so each push is read within gateWait.
    const draw = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      expect(await saved('1h30m')).toBe('~13:50');
      expect(await saved('2h')).toBe('~14:20');
    } finally {
      draw.mockRestore();
      clock.mockRestore();
      window.API.fetchTournament.mockImplementation(tournaments);
      window.API.fetchCompetitions.mockImplementation(competitions);
    }
  });
});

describe('the pace tick refetch', () => {
  it('refetches the tournament once a tick, after a random delay', async () => {
    expect(page.props).toBeTruthy();
    const before = loads();
    await tick(0.5);
    expect(loads(), 'not at the tick itself').toBe(before);
    // A draw of 0.5 lands halfway between HELD_PUSH_WAIT_MS and 2,000 ms.
    await act(async () => { await new Promise((r) => setTimeout(r, 1200)); });
    expect(loads(), 'within the jitter window').toBe(before + 1);
  });

  it('skips a hidden tab', async () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      const before = loads();
      await tick();
      await gateWait();
      expect(loads()).toBe(before);
    } finally {
      hidden.mockRestore();
    }
  });

  it('skips while the sign-in prompt is open', async () => {
    const start = loads();
    await tick();
    await gateWait();
    expect(loads(), 'a tick with no prompt refetches').toBe(start + 1);
    const before = loads();
    await act(async () => { page.props.onAdminClick(); });
    await settle();
    await tick();
    await gateWait();
    expect(loads()).toBe(before);
  });
});
