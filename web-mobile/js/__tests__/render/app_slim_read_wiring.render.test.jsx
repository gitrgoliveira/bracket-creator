// bc-slim: App wires the public home to the live window, opens the whole
// tournament beside it while a screen wants it without tearing down the event
// stream, patches the held whole tournament in place, never hands an older
// audience's aggregate to the home after an audience change, and switches
// between the window and the whole tournament when moving to schedule and back.
import React from 'react';
import { act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { mountApp, settle, propsProbe } from '../helpers/mount_app.js';
import { noteReadSeq } from '../../read_seq.jsx';
import { useWantFullList } from '../../viewer_window.jsx';
import { rememberRevealKey } from '../../reveal_key.jsx';
import { matchInComp } from '../../patch.jsx';

const { fetchViewerWindow } = vi.hoisted(() => ({ fetchViewerWindow: vi.fn() }));
vi.mock('../../api_client_requests.jsx', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchViewerWindow,
}));

const withSeq = (value, seq) => noteReadSeq(value, { headers: { get: (k) => (k === 'X-Event-Seq' ? String(seq) : null) } });
let seq = 20;
const nextSeq = () => {
  seq += 1;
  return seq;
};

const clone = (x) => JSON.parse(JSON.stringify(x));

const makeMatch = (id, over = {}) => ({
  id,
  court: 'A',
  status: 'scheduled',
  scheduledAt: '10:00',
  sideA: { id: 'p1', name: 'Ann' },
  sideB: { id: 'p2', name: 'Bea' },
  ipponsA: [],
  ipponsB: [],
  modifiedAt: 1000,
  scoreVersion: 1,
  ...over,
});

const WINDOW_LIST = [
  {
    id: 'c1',
    name: 'Window Cup',
    date: '2026-11-01',
    players: [],
    poolMatches: [makeMatch('Pool A-1', { status: 'running' })],
    bracket: null,
  },
];

const FULL_LIST = [
  {
    id: 'c1',
    name: 'Full Cup A',
    date: '2026-11-01',
    players: [],
    poolMatches: [makeMatch('Pool A-1', { status: 'running' })],
    bracket: null,
  },
  {
    id: 'c2',
    name: 'Full Cup B',
    date: '2026-11-01',
    players: [],
    poolMatches: [makeMatch('Pool B-1', { court: 'B', status: 'running' })],
    bracket: null,
  },
];

const REVEALED_FULL_LIST = [
  {
    id: 'c1',
    name: 'Revealed Cup A',
    date: '2026-11-01',
    players: [],
    poolMatches: [],
    bracket: null,
  },
  {
    id: 'c2',
    name: 'Revealed Cup B',
    date: '2026-11-01',
    players: [],
    poolMatches: [],
    bracket: null,
  },
];

let nextFullList = FULL_LIST;
let holdFull = null;

fetchViewerWindow.mockImplementation(async () => withSeq(clone(WINDOW_LIST), nextSeq()));

// Keep wantFull outside ViewerHome so it survives the LoadingSpinner unmount
// during an audience change and asks for the new audience's aggregate at once.
let wantFullFlag = false;
const wantListeners = new Set();
const setWantFull = (next) => {
  wantFullFlag = next;
  wantListeners.forEach((fn) => fn(next));
};

const seenComps = [];

const home = propsProbe((props) => {
  const [want, setWant] = React.useState(() => wantFullFlag);
  React.useEffect(() => {
    const listener = (next) => setWant(next);
    wantListeners.add(listener);
    setWant(wantFullFlag);
    return () => { wantListeners.delete(listener); };
  }, []);
  useWantFullList(want);
  const compNames = props.tournament && Array.isArray(props.tournament.competitions)
    ? props.tournament.competitions.map((c) => c.name)
    : null;
  React.useLayoutEffect(() => {
    if (compNames) seenComps.push(compNames);
  });
  return <div data-testid="viewer-home" />;
});

const schedule = propsProbe(() => <div data-testid="viewer-schedule" />);

const sse = { emit: null };
const unsubSpy = vi.fn();

const STUBBED_GLOBALS = {
  ViewerHome: home.Component,
  ViewerSchedule: schedule.Component,
  API: {
    fetchTournament: vi.fn(async () => withSeq({ name: 'London Cup', courts: ['A'] }, nextSeq())),
    fetchCompetitions: vi.fn(async () => {
      if (holdFull) await holdFull;
      return withSeq(clone(nextFullList), nextSeq());
    }),
    fetchAuthConfig: vi.fn(async () => ({ mode: 'file', resetEnabled: true })),
    fetchAnnouncements: vi.fn(async () => []),
    fetchCompetitionDetails: vi.fn(async () => null),
    subscribeToEvents: vi.fn((onEvent) => {
      sse.emit = onEvent;
      return unsubSpy;
    }),
    reconnectEvents: vi.fn(),
    resumeAfterAuth: vi.fn(),
  },
};

let unmount;
let random;
// The reads the mount made, taken before the config's per-test mock clearing.
const mountReads = { window: 0, full: 0 };

beforeAll(async () => {
  window.localStorage.clear();
  // Top of the jitter window so any jittered refetch misses settle()'s 20 ms.
  random = vi.spyOn(Math, 'random').mockReturnValue(1);
  ({ unmount } = await mountApp({ path: '/', globals: STUBBED_GLOBALS }));
  mountReads.window = fetchViewerWindow.mock.calls.length;
  mountReads.full = window.API.fetchCompetitions.mock.calls.length;
});

afterAll(() => {
  random.mockRestore();
  unmount();
  window.localStorage.clear();
});

// Each test starts from the same shared inputs and sets up the screen state it
// needs itself, so none depends on an earlier one having run.
beforeEach(() => {
  nextFullList = FULL_LIST;
  holdFull = null;
});

const homeNames = () => home.props.tournament.competitions.map((c) => c.name);
const windowNames = () => home.props.windowCompetitions.map((c) => c.name);

describe('the public home slim-read wiring', () => {
  it('reads the live window on the public home and not the whole tournament', () => {
    expect(mountReads.window).toBe(1);
    expect(mountReads.full).toBe(0);
    expect(homeNames()).toEqual(['Window Cup']);
    expect(windowNames()).toEqual(['Window Cup']);
  });

  it('reads the whole tournament at once when a screen wants it without tearing down the event stream', async () => {
    const subsBefore = window.API.subscribeToEvents.mock.calls.length;
    const unsubsBefore = unsubSpy.mock.calls.length;

    await act(async () => { setWantFull(true); });
    await settle();

    expect(window.API.fetchCompetitions).toHaveBeenCalledTimes(1);
    expect(homeNames()).toEqual(['Full Cup A', 'Full Cup B']);
    expect(windowNames()).toEqual(['Window Cup']);
    expect(window.API.subscribeToEvents.mock.calls.length).toBe(subsBefore);
    expect(unsubSpy.mock.calls.length).toBe(unsubsBefore);
  });

  it('returns to the window list when the screen stops wanting the whole tournament, keeping the event stream open', async () => {
    const subsBefore = window.API.subscribeToEvents.mock.calls.length;
    const unsubsBefore = unsubSpy.mock.calls.length;

    await act(async () => { setWantFull(false); });
    await settle();

    expect(homeNames()).toEqual(['Window Cup']);
    expect(windowNames()).toEqual(['Window Cup']);
    expect(window.API.subscribeToEvents.mock.calls.length).toBe(subsBefore);
    expect(unsubSpy.mock.calls.length).toBe(unsubsBefore);
  });

  it('patches the held whole tournament in place on a pushed match update', async () => {
    await act(async () => { setWantFull(true); });
    await settle();
    expect(homeNames()).toEqual(['Full Cup A', 'Full Cup B']);

    const fullCallsBefore = window.API.fetchCompetitions.mock.calls.length;
    const winCallsBefore = fetchViewerWindow.mock.calls.length;

    await act(async () => {
      sse.emit({
        type: 'match_updated',
        seq: 100,
        data: {
          competitionId: 'c2',
          results: [{
            id: 'Pool B-1',
            court: 'B',
            status: 'completed',
            winner: 'Ann',
            ipponsA: ['M', 'K'],
            ipponsB: [],
            modifiedAt: 2000,
            scoreVersion: 2,
          }],
        },
      });
    });
    await settle();

    const compB = home.props.tournament.competitions.find((c) => c.id === 'c2');
    expect(matchInComp(compB, 'Pool B-1')).toMatchObject({
      status: 'completed',
      ipponsA: ['M', 'K'],
      scoreVersion: 2,
    });
    expect(window.API.fetchCompetitions.mock.calls.length).toBe(fullCallsBefore);
    expect(fetchViewerWindow.mock.calls.length).toBe(winCallsBefore);
    expect(windowNames()).toEqual(['Window Cup']);
  });

  it('never hands the old audience aggregate to the home after an audience change, and loads the new audience aggregate', async () => {
    await act(async () => { setWantFull(true); });
    await settle();
    expect(homeNames()).toEqual(['Full Cup A', 'Full Cup B']);

    nextFullList = REVEALED_FULL_LIST;
    let releaseFull;
    holdFull = new Promise((r) => { releaseFull = r; });
    const fullCallsBefore = window.API.fetchCompetitions.mock.calls.length;
    seenComps.length = 0;

    await act(async () => { rememberRevealKey('c1', 'a'.repeat(64)); });
    await settle();

    expect(seenComps.length).toBeGreaterThan(0);
    for (const names of seenComps) {
      expect(names).not.toContain('Full Cup A');
      expect(names).not.toContain('Full Cup B');
    }
    expect(homeNames()).toEqual(['Window Cup']);
    expect(window.API.fetchCompetitions.mock.calls.length).toBeGreaterThan(fullCallsBefore);

    holdFull = null;
    await act(async () => { releaseFull(); });
    await settle();

    expect(homeNames()).toEqual(['Revealed Cup A', 'Revealed Cup B']);
    expect(windowNames()).toEqual(['Window Cup']);
    for (const names of seenComps) {
      expect(names).not.toContain('Full Cup A');
      expect(names).not.toContain('Full Cup B');
    }
  });

  it('switches between the window and the whole tournament when moving to schedule and back', async () => {
    nextFullList = REVEALED_FULL_LIST;
    await act(async () => { setWantFull(false); });
    await settle();

    const fullBefore = window.API.fetchCompetitions.mock.calls.length;
    await act(async () => { home.props.onOpenSchedule(); });
    await settle();

    expect(window.API.fetchCompetitions.mock.calls.length).toBeGreaterThan(fullBefore);
    expect(screen.getByTestId('viewer-schedule')).toBeInTheDocument();
    expect(schedule.props.tournament.competitions.map((c) => c.name)).toEqual(['Revealed Cup A', 'Revealed Cup B']);

    const winBefore = fetchViewerWindow.mock.calls.length;
    await act(async () => { schedule.props.onBack(); });
    await settle();

    expect(fetchViewerWindow.mock.calls.length).toBeGreaterThan(winBefore);
    expect(screen.getByTestId('viewer-home')).toBeInTheDocument();
    expect(homeNames()).toEqual(['Window Cup']);
    expect(windowNames()).toEqual(['Window Cup']);
  });

  it('renders ViewerSchedule with waiting true while the whole read is held and false once it lands', async () => {
    await act(async () => { setWantFull(false); });
    await settle();

    let releaseFull;
    holdFull = new Promise((r) => { releaseFull = r; });
    try {
      await act(async () => { home.props.onOpenSchedule(); });
      await settle();

      expect(screen.getByTestId('viewer-schedule')).toBeInTheDocument();
      expect(schedule.props.waiting).toBe(true);

      holdFull = null;
      const done = releaseFull;
      releaseFull = null;
      await act(async () => { done(); });
      await settle();

      expect(schedule.props.waiting).toBe(false);

      await act(async () => { schedule.props.onBack(); });
      await settle();
    } finally {
      holdFull = null;
      if (releaseFull) releaseFull();
    }
  });
});
