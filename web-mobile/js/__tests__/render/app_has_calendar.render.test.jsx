// bc-pcal: an open home and Schedule page follow the server's hasCalendar,
// whichever event changed it.
import React from 'react';
import { act } from '@testing-library/react';
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { mountApp, settle, propsProbe } from '../helpers/mount_app.js';
import { HELD_PUSH_WAIT_MS } from '../../refetch_gate.jsx';

vi.mock('../../api_client_requests.jsx', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchViewerWindow: vi.fn(async () => []),
}));

let hasCalendar = false;
const home = propsProbe(() => <div />);
const schedule = propsProbe(() => <div />);
const sse = {};
let seq = 0;
let unmount;
let random;

beforeAll(async () => {
  window.localStorage.clear();
  // The bottom of the jitter window, so each refetch goes as early as it may.
  random = vi.spyOn(Math, 'random').mockReturnValue(0);
  ({ unmount } = await mountApp({
    path: '/',
    globals: {
      ViewerHome: home.Component,
      ViewerSchedule: schedule.Component,
      API: {
        fetchTournament: vi.fn(async () => ({ name: 'London Cup', courts: ['A'], hasCalendar })),
        fetchCompetitions: vi.fn(async () => []),
        fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
        fetchAnnouncements: vi.fn(async () => []),
        subscribeToEvents: vi.fn((cb) => { sse.emit = cb; return () => {}; }),
        reconnectEvents: vi.fn(),
        resumeAfterAuth: vi.fn(),
      },
    },
  }));
});
afterAll(() => { random.mockRestore(); unmount(); window.localStorage.clear(); });

const EVENTS = ['tournament_updated', 'draw_visibility_changed', 'draw_generated', 'draw_discarded', 'competition_started', 'schedule_updated'];

async function follows(type, page) {
  hasCalendar = !hasCalendar;
  seq += 1;
  await act(async () => {
    sse.emit({ type, seq, data: { competitionId: 'c1' } });
    await new Promise((r) => setTimeout(r, HELD_PUSH_WAIT_MS + 50));
  });
  expect(page.props.tournament.hasCalendar, type).toBe(hasCalendar);
}

it('the open home follows it', async () => {
  for (const type of EVENTS) await follows(type, home);
});

it('the open Schedule page follows it', async () => {
  await act(async () => { home.props.onOpenSchedule(); });
  await settle();
  for (const type of EVENTS) await follows(type, schedule);
});
