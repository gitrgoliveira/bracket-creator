// bc-late (FR11): the score editors ask before a start ends a pause, at each of
// their doors: Start match in the individual and the team editor, Record bout on
// a waiting kachinuki encounter, and a representative bout added to a waiting
// match. "Not yet" sends nothing and leaves the sheet as it was. AdminApp notes
// what the question is judged on for every admin page that hosts an editor (the
// Scores tab and page, Pools, Bracket); the court console notes its own; the
// public score page notes nothing, so a participant is never asked.
//
// Shiaijo A, Lunch planned 12:00 to 13:00, and it is 12:40.

import React from 'react';
import { render, act, fireEvent, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { installIndividualEditor, resetOutbox, bout, marks, letterBtn, akaSide, API } from '../helpers/individual_editor.js';
import { teamBout, kachinukiBout, ipponBtn, marks as boutMarks, byTestId } from '../helpers/team_editor.js';
import { attemptScoreWrite, wasToasted } from '../../write_result.jsx';
import { noteFirstResultCompetitions, resetFirstResultConfirm } from '../../first_result_confirm.jsx';
import { notePauseEndTournament, pauseEndQuestion } from '../../pause_end_confirm.jsx';
import { START_KEPT_FOR_PAUSE } from '../../start_match.jsx';
import { matchesApi } from '../../api_client_matches.jsx';

const TODAY = '29-10-2026';
const at = (hhmm) => new Date(2026, 9, 29, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3))).getTime();

let ScoreEditorModal;
let AdminApp;
let restoreEditor;
let restoreAdmin;
const ConsoleStub = vi.fn(() => null);
const scorePage = { props: null };
beforeAll(async () => {
  ({ ScoreEditorModal, restore: restoreEditor } = await installIndividualEditor());
  // Read by admin.jsx as it loads.
  restoreAdmin = installWindowStubs({
    AdminScoreEditorPage: (props) => { scorePage.props = props; return null; },
    AdminCompetition: () => null,
    AdminShiaijoPage: (props) => ConsoleStub(props),
  });
  await import('../../admin.jsx');
  AdminApp = window.AdminApp;
});
afterAll(() => { restoreAdmin(); restoreEditor(); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at('12:40'));
  resetOutbox();
  resetFirstResultConfirm();
  API.subscribeToEvents = vi.fn(() => () => {});
  API.fetchCompetitions = vi.fn().mockResolvedValue([]);
  API.fetchCompetitionDetails = vi.fn().mockResolvedValue(null);
  ConsoleStub.mockImplementation(() => null);
  scorePage.props = null;
});
afterEach(() => {
  cleanup();
  notePauseEndTournament(null);
  resetFirstResultConfirm();
  vi.useRealTimers();
});

const done = (id, scheduledAt, started, finished) => ({
  id, court: 'A', status: 'completed', scheduledAt, startedAt: at(started), modifiedAt: at(finished),
});
const waits = (id, scheduledAt) => ({
  id, court: 'A', status: 'scheduled', scheduledAt, modifiedAt: 0,
  sideA: { id: `${id}-a`, name: `Aka ${id}` }, sideB: { id: `${id}-b`, name: `Shiro ${id}` },
});
const competition = (poolMatches, over = {}) => ({
  id: 'c1', name: 'Women', status: 'pools', date: TODAY, startTime: '09:00', slotMinutes: 10, poolMatches, bracket: null, ...over,
});
const tournament = (competitions) => ({
  name: 'Open', date: TODAY, durationDays: 1, courts: ['A', 'B'],
  pauses: [{ name: 'Lunch', start: '12:00', length: '1h', day: 0 }], competitions,
});
// Lunch began at 12:20; the match is planned after it.
const noteLunchOn = (id, over) => notePauseEndTournament(tournament([
  competition([done('m0', '11:50', '12:10', '12:20'), waits(id, '13:00')], over),
]));
// The match is left over from the morning, and the shiaijo empty since 12:00.
const noteLeftover = (id) => notePauseEndTournament(tournament([
  competition([done('m0', '11:40', '11:50', '12:00'), waits(id, '11:50')]),
]));

const settle = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
const tap = async (node) => { await act(async () => { fireEvent.click(node); }); await settle(); };
const button = (label) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const asked = () => window.confirmDialog.mock.calls.map(([q]) => q.title);
const pending = () => ({ applied: true, pending: true, settled: new Promise(() => {}) });
const answersWith = (...answers) => {
  window.confirmDialog = vi.fn();
  for (const a of answers) window.confirmDialog.mockResolvedValueOnce(a);
};
const mount = (match, onSubmit = vi.fn(async () => pending()), props = {}) => {
  const r = render(<ScoreEditorModal match={match} onClose={vi.fn()} onSubmit={onSubmit} password="pw" variant="inline" {...props} />);
  return { ...r, onSubmit };
};

// Each door: its waiting match, what the operator entered on the sheet first,
// the tap that starts the match, and the sheet's own reading of that entry.
const DOORS = [
  {
    name: 'Start match in the individual editor',
    match: () => bout({ status: 'scheduled', scoreVersion: 2 }),
    enter: async (c) => { await tap(letterBtn(akaSide(c), 'M')); },
    go: () => button('Start match'),
    entered: (c) => marks(c).length,
  },
  {
    name: 'Start match in the team editor',
    match: () => teamBout({ status: 'scheduled', phase: 'pool', scoreVersion: 2 }),
    enter: async (c) => { await tap(ipponBtn(c, 0, 'aka', 'M')); },
    go: () => button('Start match'),
    entered: (c) => boutMarks(c, 0, 'aka').length,
  },
  {
    name: 'Record bout on a waiting kachinuki encounter',
    match: () => kachinukiBout({ status: 'scheduled', scoreVersion: 2 }),
    enter: async (c) => { await tap(ipponBtn(c, 0, 'aka', 'M')); },
    go: () => button('Record bout'),
    entered: (c) => boutMarks(c, 0, 'aka').length,
  },
  {
    name: 'a representative bout added to a waiting match',
    match: () => teamBout({ status: 'scheduled', compFormat: 'knockout', teamMatchType: 'fixed', scoreVersion: 2 }),
    enter: async (c) => { await tap(ipponBtn(c, 0, 'aka', 'M')); },
    go: (c) => byTestId(c, 'scoring-modal-daihyosen-button'),
    entered: (c) => boutMarks(c, 0, 'aka').length,
    adds: true,
  },
];

describe.each(DOORS)('$name asks before it ends a pause (bc-late)', ({ match, enter, go, entered, adds }) => {
  const addCalls = () => API.recordDaihyosen.mock.calls.length;
  beforeEach(() => { API.recordDaihyosen = vi.fn(async () => pending()); });

  it('Not yet sends nothing and leaves the sheet as it was, and the next tap asks again', async () => {
    noteLunchOn(match().id);
    answersWith(false, false);
    const { container, onSubmit } = mount(match());
    await enter(container);
    expect(entered(container)).toBe(1);
    await tap(go(container));

    expect(asked()).toEqual(['End Lunch on Shiaijo A?']);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(addCalls()).toBe(0);
    expect(entered(container)).toBe(1);
    expect(button('Start match'), 'Start is still offered').toBeEnabled();
    expect(screen.queryByTestId('start-refused-notice')).toBeNull();

    await tap(go(container));
    expect(window.confirmDialog).toHaveBeenCalledTimes(2);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('while the question is open nothing is sent and the sheet is not shown as running', async () => {
    noteLunchOn(match().id);
    let answer;
    window.confirmDialog = vi.fn(() => new Promise((r) => { answer = r; }));
    const { container, onSubmit } = mount(match());
    await enter(container);
    await tap(go(container));
    expect(button('Start match')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();
    await act(async () => { answer(true); });
    await settle();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('a yes starts it once, with the answer', async () => {
    noteLunchOn(match().id);
    answersWith(true);
    const { container, onSubmit } = mount(match());
    await enter(container);
    await tap(go(container));
    expect(asked()).toEqual(['End Lunch on Shiaijo A?']);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ status: 'running', endsPause: true });
    expect(addCalls()).toBe(adds ? 1 : 0);
    if (adds) expect(onSubmit.mock.invocationCallOrder[0]).toBeLessThan(API.recordDaihyosen.mock.invocationCallOrder[0]);
  });

  it('"Lunch comes after" starts it with a no', async () => {
    noteLeftover(match().id);
    answersWith('third');
    const { container, onSubmit } = mount(match());
    await enter(container);
    await tap(go(container));
    expect(asked()).toEqual(['Is Lunch over on Shiaijo A?']);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ status: 'running', endsPause: false });
  });

  it('Start anyway on a busy shiaijo sends the same answer and does not ask again', async () => {
    noteLunchOn(match().id);
    const busy = Object.assign(new Error('Shiaijo A is running Pool A · Match 3.'), {
      code: 'court_busy', court: 'A', label: 'Pool A · Match 3', matchId: 'x', compId: 'c2',
    });
    const recordScore = vi.fn().mockRejectedValueOnce(busy).mockImplementation(async () => pending());
    answersWith(true, true);
    const m = match();
    const { container } = mount(m, (patch, opts) => attemptScoreWrite({
      recordScore, confirmDialog: window.confirmDialog, compId: 'c1', matchId: m.id, result: patch,
      password: 'pw', match: m, allowCourtForce: true, ...opts,
    }));
    await enter(container);
    await tap(go(container));
    expect(asked()).toEqual(['End Lunch on Shiaijo A?', 'Shiaijo A is already running a bout']);
    expect(recordScore).toHaveBeenCalledTimes(2);
    expect(recordScore.mock.calls[1][2]).toMatchObject({ status: 'running', endsPause: true, forceCourt: true });
  });

  it('"Start the competition" is asked first, and its Not yet never reaches the pause', async () => {
    noteLunchOn(match().id, { status: 'draw-ready' });
    noteFirstResultCompetitions([{ id: 'c1', name: 'Women', status: 'draw-ready', poolMatches: [], bracket: null }]);
    answersWith(false, true, true);
    const { container, onSubmit } = mount(match());
    await enter(container);
    await tap(go(container));
    expect(asked()).toEqual(['Start Women?']);
    expect(onSubmit).not.toHaveBeenCalled();

    await tap(go(container));
    expect(asked()).toEqual(['Start Women?', 'Start Women?', 'End Lunch on Shiaijo A?']);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('a page that noted no tournament, as the public score page, asks nothing', async () => {
    window.confirmDialog = vi.fn();
    // The public sheet offers no representative bout before the match runs.
    const { container, onSubmit } = mount(match(), undefined, adds ? {} : { selfReport: true, password: '' });
    await enter(container);
    await act(async () => { fireEvent.click(go(container)); });
    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].endsPause).not.toBe(true);
  });
});

describe('what is not a start is not asked about (bc-late)', () => {
  it('Record bout on a running encounter asks nothing and names no answer', async () => {
    // The feed the question reads still holds it waiting.
    noteLunchOn('km1');
    window.confirmDialog = vi.fn();
    const { container, onSubmit } = mount(kachinukiBout());
    await tap(ipponBtn(container, 0, 'aka', 'M'));
    await tap(button('Record bout'));
    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty('endsPause');
  });
});

describe('AdminApp notes what the question is judged on (bc-late)', () => {
  const LUNCH_ON = [done('m0', '11:50', '12:10', '12:20'), waits('m2', '13:00')];
  const app = (view, competitions = [competition(LUNCH_ON)], showToast = vi.fn()) => (
    <AdminApp
      tournament={tournament(competitions)}
      onUpdate={vi.fn()} onLogout={vi.fn()} onViewerMode={vi.fn()} onPasswordChange={vi.fn()}
      tweaks={{}} password="pw" view={view} setView={vi.fn()} showToast={showToast} authConfig={{}}
    />
  );
  const show = async (ui, r) => {
    let out = r;
    await act(async () => { if (r) r.rerender(ui); else out = render(ui); });
    await settle();
    return out;
  };
  const question = () => pauseEndQuestion({ compId: 'c1', matchId: 'm2' })?.title;

  it.each([
    ['the Scores page', { kind: 'scoreEditor' }],
    ['the Scores tab', { kind: 'competition', id: 'c1', section: 'scores' }],
    ['Pools', { kind: 'competition', id: 'c1', section: 'pools' }],
    ['Bracket', { kind: 'competition', id: 'c1', section: 'bracket' }],
  ])('%s: a start there is asked about', async (_name, view) => {
    await show(app(view));
    expect(question()).toBe('End Lunch on Shiaijo A?');
  });

  it('the open competition is judged on its detail, with the plan its list row carries', async () => {
    // The list still shows nothing played after Lunch began; the detail has the
    // match planned after it running, so Lunch is over there.
    API.fetchCompetitionDetails = vi.fn().mockResolvedValue({
      config: { id: 'c1', name: 'Women', status: 'pools' }, pools: [], standings: [], bracket: null,
      poolMatches: [LUNCH_ON[0], { ...waits('m1', '13:00'), status: 'running', startedAt: at('12:30'), modifiedAt: at('12:30') }, waits('m2', '13:10')],
    });
    await show(app({ kind: 'competition', id: 'c1', section: 'pools' }));
    expect(API.fetchCompetitionDetails).toHaveBeenCalledWith('c1');
    expect(question()).toBeUndefined();
  });

  it('nothing is noted over the court console, and the page after it is judged on the tournament again', async () => {
    // The console's note: its own court, where m2 already went out.
    const own = tournament([competition([LUNCH_ON[0]])]);
    ConsoleStub.mockImplementation(() => {
      React.useEffect(() => { notePauseEndTournament(own); }, []);
      return null;
    });
    const r = await show(app({ kind: 'shiaijo', court: 'A' }));
    expect(question()).toBeUndefined();
    // A new tournament from the feed does not take the console's note away.
    await show(app({ kind: 'shiaijo', court: 'A' }), r);
    expect(question()).toBeUndefined();

    await show(app({ kind: 'scoreEditor' }), r);
    expect(question()).toBe('End Lunch on Shiaijo A?');
  });

  it('leaving the admin pages forgets it', async () => {
    const r = await show(app({ kind: 'scoreEditor' }));
    expect(question()).toBe('End Lunch on Shiaijo A?');
    await act(async () => { r.unmount(); });
    expect(question()).toBeUndefined();
  });

  it('a start answered Not yet through editMatchScore toasts a plain note and sends nothing', async () => {
    const origRecord = API.recordScore;
    const origFetch = global.fetch;
    const fetchSpy = vi.fn();
    API.recordScore = matchesApi.recordScore;
    global.fetch = fetchSpy;
    window.confirmDialog = vi.fn().mockResolvedValue(false);
    const showToast = vi.fn();
    try {
      await show(app({ kind: 'scoreEditor' }, [competition(LUNCH_ON)], showToast));
      let caught;
      await act(async () => {
        try {
          await scorePage.props.onEditScore('c1', 'm2', { status: 'running' }, waits('m2', '13:00'));
        } catch (e) { caught = e; }
      });
      expect(asked()).toEqual(['End Lunch on Shiaijo A?']);
      expect(showToast.mock.calls).toEqual([[START_KEPT_FOR_PAUSE]]);
      expect(caught?.pauseEndCancelled).toBe(true);
      expect(wasToasted(caught)).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      API.recordScore = origRecord;
      global.fetch = origFetch;
    }
  });

  it('an offline start queued with the pause ended lets the next start ask nothing', async () => {
    const origQueuedStart = API.queuedStart;
    const origSub = API.subscribeOwnStatusMoves;
    const listeners = new Set();
    let queued = null;
    API.queuedStart = vi.fn((compId, matchId) => (compId === 'c1' && matchId === 'm1' ? queued : null));
    API.subscribeOwnStatusMoves = vi.fn((fn) => { listeners.add(fn); return () => listeners.delete(fn); });
    try {
      const r = await show(app({ kind: 'scoreEditor' }, [competition([done('m0', '11:40', '11:50', '12:00'), waits('m1', '11:50'), waits('m2', '13:00')])]));
      expect(question()).toBe('End Lunch on Shiaijo A?');
      expect(listeners.size).toBe(1);

      queued = { startedAt: at('12:35'), endsPause: true };
      await act(async () => { for (const fn of listeners) fn(); });
      expect(question()).toBeUndefined();

      await act(async () => { r.unmount(); });
      expect(listeners.size).toBe(0);
    } finally {
      API.queuedStart = origQueuedStart;
      API.subscribeOwnStatusMoves = origSub;
    }
  });
});
