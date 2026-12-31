// bc-late (FR11): the court console asks before a start ends a pause, at each of
// its doors: the Next card, an Upcoming row, and the match it starts by itself
// after a finish or a decision. "Not yet" sends nothing, and a start moves the
// console's own times at once, before the server has answered.
//
// Shiaijo A, Lunch planned 12:00 to 13:00, and it is 12:40 unless a test says so.

import React from 'react';
import { render, act, screen, within, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { createOwnStatusMoves } from '../helpers/own_status_moves.js';
import { keyboardClick } from '../helpers/tap_events.js';
import { tournamentMatches } from '../../viewer_utils.jsx';
import { confirmDialog, DialogHost } from '../../ui.jsx';
import { withOwnTimes } from '../../admin_shiaijo_feed.jsx';
import { courtTabId, COURT_HEARTBEAT_MS, TAB_CHECK_MS } from '../../court_control.jsx';
import { courtNotHeldAnswer, courtNotHeldError } from '../../write_result.jsx';
import { notePauseEndTournament, pauseEndQuestion } from '../../pause_end_confirm.jsx';
import { resetFirstResultConfirm } from '../../first_result_confirm.jsx';

const TODAY = '29-10-2026';
const at = (hhmm) => new Date(2026, 9, 29, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3))).getTime();

const outbox = createOwnStatusMoves();
const editor = { props: null };
const STUBBED_GLOBALS = {
  AdminTopbar: () => null,
  Breadcrumbs: () => null,
  ScoreEditorModal: (props) => { editor.props = props; return <div data-testid="score-editor" data-match={props.match.id} />; },
  CourtPicker: () => null,
  BracketTree: () => null,
  filterMatchesByCourt: (matches, court) => matches.filter((m) => m.court === court),
  tournamentMatches,
  API: {},
  confirmDialog: vi.fn(),
  PoolsViewer: () => null,
  compMatches: () => [],
};

let restoreGlobals;
beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_shiaijo.jsx');
  // The tab id is checked once per page, on a timer the first claim waits for:
  // run it before the tests put fake timers in.
  courtTabId();
  await new Promise((resolve) => { setTimeout(resolve, TAB_CHECK_MS + 20); });
});
afterAll(() => restoreGlobals());

const realFetch = global.fetch;
beforeEach(() => {
  // No answer about who runs the shiaijo: the console still scores.
  global.fetch = vi.fn(() => Promise.reject(new TypeError('offline')));
  vi.useFakeTimers();
  vi.setSystemTime(at('12:40'));
  editor.props = null;
  window.confirmDialog = vi.fn().mockResolvedValue(true);
  window.API = {
    ...outbox.api,
    checkStart: vi.fn(async () => ({ ok: true })),
    revertMatchToQueue: vi.fn(async (c, m) => outbox.hold(c, m, { status: 'scheduled', kind: 'revert' }, {
      applied: true, pending: true, key: `${m}-sendback`, settled: new Promise(() => {}),
    })),
  };
});
afterEach(() => {
  cleanup();
  outbox.clear();
  notePauseEndTournament(null);
  resetFirstResultConfirm();
  vi.useRealTimers();
  global.fetch = realFetch;
  sessionStorage.clear();
  localStorage.clear();
});

const waits = (id, scheduledAt, over = {}) => ({
  id, court: 'A', status: 'scheduled', scheduledAt, phase: 'pool', poolName: 'Pool A', modifiedAt: 0,
  sideA: { id: `${id}-a`, name: `Aka ${id}` }, sideB: { id: `${id}-b`, name: `Shiro ${id}` }, ...over,
});
const runs = (id, scheduledAt, started, over = {}) => waits(id, scheduledAt, {
  status: 'running', startedAt: at(started), modifiedAt: at(started), ...over,
});
const done = (id, scheduledAt, started, finished) => waits(id, scheduledAt, {
  status: 'completed', startedAt: at(started), modifiedAt: at(finished),
});
const comp = (id, poolMatches, over = {}) => ({
  id, name: `Cup ${id}`, status: 'pools', date: TODAY, startTime: '09:00', slotMinutes: 10, poolMatches, ...over,
});

// The console over `poolMatches` (one competition) or a list of competitions.
// onEditScore answers as the outbox does, at once and pending; `answer` settles
// or refuses the start of a match.
async function mount(poolMatches, { extra = [] } = {}) {
  const answers = {};
  const onEditScore = vi.fn(async (c, m, patch, _match, opts) => {
    // The host's own steps before the write reaches the outbox.
    await Promise.resolve();
    const settled = new Promise((resolve) => { answers[`${m}:${patch.status}`] = { resolve, opts }; });
    const move = patch.status === 'completed' ? { status: 'completed', kind: 'score', payload: patch, stamp: Date.now() } : null;
    return outbox.hold(c, m, move, { applied: true, pending: true, key: `${m}-${patch.status}`, settled });
  });
  const showToast = vi.fn();
  const page = (list) => (
    <>
      <window.AdminShiaijoPage
        tournament={{
          name: 'Open', date: TODAY, durationDays: 1, courts: ['A', 'B'],
          pauses: [{ name: 'Lunch', start: '12:00', length: '1h', day: 0 }], competitions: [comp('c1', list), ...extra],
        }}
        court="A" password="pw" tweaks={{}} onEditScore={onEditScore} showToast={showToast}
        onBack={vi.fn()} onMoveCourt={vi.fn()} onLogout={vi.fn()} onViewerMode={vi.fn()} onSwitchCourt={vi.fn()}
      />
      <DialogHost />
    </>
  );
  let utils;
  await act(async () => { utils = render(page(poolMatches)); });
  return {
    onEditScore, showToast, answers,
    feed: (list) => act(async () => { utils.rerender(page(list)); }),
    unmount: () => act(async () => { utils.unmount(); }),
  };
}

const starts = (onEditScore) => onEditScore.mock.calls.filter((c) => c[2].status === 'running').map(([, id, patch]) => [id, patch.endsPause]);
const startButtons = () => screen.getAllByRole('button', { name: 'Start match' });
const picker = () => document.querySelector('select[aria-label="Select competition to officiate"]');
const nextTime = () => document.querySelector('.shiaijo-upnext__time').textContent;
const asked = () => window.confirmDialog.mock.calls.map(([q]) => q.title);
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
const tap = async (el) => { await keyboardClick(el); await settle(); };
// What the editor of the running match hands over; the page renders the finish
// before a question that follows it is answered, as it does for an operator.
const finishAndNext = async () => {
  act(() => { editor.props.onSubmitAndNext({ status: 'completed', winner: editor.props.match.sideA }); });
  await settle();
};
// A question that waits for `answer(...)`.
const holdQuestion = () => {
  let resolve;
  window.confirmDialog = vi.fn(() => new Promise((r) => { resolve = r; }));
  return async (value) => { await act(async () => { resolve(value); }); await settle(); };
};

// Lunch waits for m1, still running at 12:40; m2 to m4 are planned after it.
const LUNCH_WAITS = [runs('m1', '11:50', '12:35'), waits('m2', '13:00'), waits('m3', '13:10'), waits('m4', '13:20')];
// Lunch began at 12:20; the shiaijo is empty.
const LUNCH_ON = [done('m1', '11:50', '12:10', '12:20'), waits('m2', '13:00'), waits('m3', '13:10'), waits('m4', '13:20')];
// The morning's last match is left over, and the shiaijo empty since 12:00.
const LEFTOVER = [done('m1', '11:40', '11:50', '12:00'), waits('m2', '11:50'), waits('m3', '13:00')];

describe('the Next card and the Upcoming rows ask before a start ends a pause (bc-late)', () => {
  it.each([['the Next card', 0], ['an Upcoming row', 1]])('Not yet on %s sends nothing, and the running bout is not sent back', async (_name, i) => {
    window.confirmDialog = vi.fn().mockResolvedValue(false);
    const { onEditScore, showToast } = await mount(LUNCH_WAITS);
    const before = nextTime();
    await tap(startButtons()[i]);

    expect(asked()).toEqual(['End Lunch on Shiaijo A?']);
    expect(window.API.revertMatchToQueue).not.toHaveBeenCalled();
    expect(onEditScore).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    expect(screen.getByTestId('score-editor')).toHaveAttribute('data-match', 'm1');
    expect(nextTime()).toBe(before);
    expect(startButtons()[i]).toBeEnabled();
  });

  it('a yes starts it once with the answer, and the matches after it are expected earlier at once', async () => {
    const { onEditScore } = await mount(LUNCH_ON);
    expect(nextTime()).toContain('~13:20');
    await tap(startButtons()[0]);

    expect(asked()).toEqual(['End Lunch on Shiaijo A?']);
    expect(starts(onEditScore)).toEqual([['m2', true]]);
    // Nothing has come back from the server, and m3 no longer waits for Lunch.
    expect(screen.getByTestId('score-editor')).toHaveAttribute('data-match', 'm2');
    expect(nextTime()).toContain('12:50');
  });

  it('a yes over a running bout sends that bout back, then starts', async () => {
    const { onEditScore } = await mount(LUNCH_WAITS);
    await tap(startButtons()[0]);
    expect(window.API.revertMatchToQueue).toHaveBeenCalledTimes(1);
    expect(starts(onEditScore)).toEqual([['m2', true]]);
    expect(onEditScore.mock.calls[0][2].after).toBe('m1-sendback');
  });

  it('a match left over from the morning asks whether Lunch is over, and "Lunch comes after" starts it with a no', async () => {
    window.confirmDialog = vi.fn().mockResolvedValue('third');
    const { onEditScore } = await mount(LEFTOVER);
    await tap(startButtons()[0]);
    expect(asked()).toEqual(['Is Lunch over on Shiaijo A?']);
    expect(starts(onEditScore)).toEqual([['m2', false]]);
    // Lunch is still to come, after m2 finishes (12:40 + 10 = 12:50).
    expect(nextTime()).toContain('~13:50');
  });

  it('a start the server refuses brings the pause back', async () => {
    const { answers, showToast } = await mount(LUNCH_ON);
    await tap(startButtons()[0]);
    expect(nextTime()).toContain('12:50');

    const refusal = new Error('Shiro m2 is fighting on Shiaijo B.');
    await act(async () => { answers['m2:running'].opts.onRefusal(refusal); });
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(nextTime()).toContain('~13:20');
  });

  it('a start the operator discards brings the pause back', async () => {
    const { answers } = await mount(LUNCH_ON);
    await tap(startButtons()[0]);
    await act(async () => { answers['m2:running'].resolve({ discarded: true }); });
    expect(nextTime()).toContain('~13:20');
  });

  it('sending back the match that ended the pause brings the pause back', async () => {
    await mount(LUNCH_ON);
    await tap(startButtons()[0]);
    await tap(screen.getByRole('button', { name: /send back to queue/i }));
    await tap(within(screen.getByRole('dialog')).getByRole('button', { name: /send back/i }));
    expect(window.API.revertMatchToQueue).toHaveBeenCalledTimes(1);
    expect(nextTime()).toContain('~13:20');
  });

  it('an afternoon match swapped for one left over from the morning keeps the pause over, with nothing asked', async () => {
    const { onEditScore } = await mount([
      done('m1', '11:40', '11:50', '12:00'), runs('m2', '13:00', '12:35'), waits('m3', '11:50'), waits('m4', '13:10'),
    ]);
    await tap(startButtons()[0]);
    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(window.API.revertMatchToQueue).toHaveBeenCalledTimes(1);
    expect(starts(onEditScore)).toEqual([['m3', true]]);
    // m2, sent back, is next at its plan, not an hour after m3.
    expect(nextTime()).toBe('13:00, Cup c1');
  });

  it('a start the server check refuses asks nothing', async () => {
    window.API.checkStart = vi.fn(async () => ({ refused: new Error('Shiro m2 is fighting on Shiaijo B.') }));
    const { onEditScore } = await mount(LUNCH_WAITS);
    await tap(startButtons()[0]);
    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(window.API.revertMatchToQueue).not.toHaveBeenCalled();
    expect(onEditScore).not.toHaveBeenCalled();
  });

  it('behind the question no button reads Starting, and Not yet gives Start match the focus back', async () => {
    const answer = holdQuestion();
    await mount(LUNCH_WAITS);
    const button = startButtons()[0];
    button.focus();
    await tap(button);
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent('Start match');
    // A browser drops the focus of a button disabled while the start was checked.
    button.blur();
    await answer(false);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(document.activeElement).toBe(button);
  });

  it('a court that changed while the question was open is judged again, and not asked twice', async () => {
    const answer = holdQuestion();
    const { onEditScore, feed } = await mount(LUNCH_WAITS);
    await tap(startButtons()[0]);
    // Another device finishes m1 meanwhile.
    await feed([done('m1', '11:50', '12:35', '12:40'), ...LUNCH_WAITS.slice(1)]);
    await answer(true);
    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(window.API.revertMatchToQueue).not.toHaveBeenCalled();
    expect(starts(onEditScore)).toEqual([['m2', true]]);
  });

  it('Not yet on another competition\'s match leaves the console on the one it showed', async () => {
    window.confirmDialog = vi.fn().mockResolvedValue(false);
    await mount([runs('m1', '11:50', '12:35'), waits('m4', '13:20')], { extra: [comp('c2', [waits('n1', '13:00')])] });
    const shown = () => document.querySelector('.shiaijo').innerHTML;
    const before = shown();
    await tap(startButtons()[0]);
    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(shown()).toBe(before);
  });

  it('Not yet still switches back after a refused Start tap while the check is out', async () => {
    let resolveCheck;
    window.API.checkStart = vi.fn(() => new Promise((r) => { resolveCheck = r; }));
    window.confirmDialog = vi.fn().mockResolvedValue(false);
    const { showToast } = await mount(
      [runs('m1', '11:50', '12:35'), waits('m2', '13:20')],
      { extra: [comp('c2', [waits('n1', '13:00'), waits('n2', '13:10')])] },
    );
    const picker = () => document.querySelector('select[aria-label="Select competition to officiate"]');
    expect(picker().value).toBe('c1');

    // First tap on c2's Next match (n1) switches to c2 while checkStart is out.
    await tap(within(screen.getByTestId('shiaijo-next')).getByRole('button', { name: 'Start match' }));
    expect(picker().value).toBe('c2');
    expect(window.API.checkStart).toHaveBeenCalledTimes(1);

    // While checkStart is out, a tap on either Upcoming match is refused:
    // c2's n2, then c1's m2, which leaves the console on c2.
    const [n2Start, m2Start] = [...document.querySelectorAll('.shiaijo-qrow')]
      .map((row) => within(row).getByRole('button', { name: 'Start match' }));
    await tap(n2Start);
    await tap(m2Start);
    expect(showToast).toHaveBeenCalledTimes(2);
    expect(window.API.checkStart).toHaveBeenCalledTimes(1);
    expect(picker().value).toBe('c2');

    await act(async () => { resolveCheck({ ok: true }); });
    await settle();

    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(window.API.revertMatchToQueue).not.toHaveBeenCalled();
    expect(picker().value).toBe('c1');
  });

  it('a refused Start tap on another competition while a correction is open leaves the competition picker unchanged', async () => {
    const { onEditScore, showToast } = await mount(
      [done('m1', '11:50', '12:10', '12:20'), waits('m2', '13:00')],
      { extra: [comp('c2', [waits('n1', '13:10')])] },
    );
    expect(picker().value).toBe('c1');

    // Open c1's finished match (m1) for correction.
    await tap(screen.getByRole('button', { name: 'Correct' }));
    expect(screen.getByTestId('score-editor')).toHaveAttribute('data-match', 'm1');
    expect(picker().value).toBe('c1');

    // A Start tap on c2's Upcoming match (n1) is refused and keeps the picker on c1.
    const n1Row = document.querySelector('.shiaijo-qrow');
    await tap(within(n1Row).getByRole('button', { name: 'Start match' }));
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(within(n1Row).getByRole('alert')).toBeInTheDocument();
    expect(onEditScore).not.toHaveBeenCalled();
    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(picker().value).toBe('c1');
    expect(screen.getByTestId('score-editor')).toHaveAttribute('data-match', 'm1');
  });

  it.each([
    [
      'the unsaved-entries question is declined (Keep entries)',
      {},
      () => { editor.props.hostUnsavedRef.current = () => true; },
      () => { expect(window.confirmDialog.mock.calls[0][0].cancelLabel).toBe('Keep entries'); },
    ],
    [
      'the first-result question is declined (Not yet)',
      { status: 'draw-ready' },
      () => {},
      () => { expect(asked()).toEqual(['Start Cup c2?']); },
    ],
  ])("another competition's match leaves the console on the one it showed when %s", async (_label, compOver, beforeTap, expectAsk) => {
    const answer = holdQuestion();
    const { onEditScore } = await mount(
      [runs('m1', '11:50', '12:35'), waits('m4', '13:20')],
      { extra: [comp('c2', [waits('n1', '13:00')], compOver)] },
    );
    expect(picker().value).toBe('c1');

    beforeTap();
    await tap(startButtons()[0]);
    expect(picker().value).toBe('c2');

    await answer(false);
    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expectAsk();
    expect(window.API.checkStart).not.toHaveBeenCalled();
    expect(window.API.revertMatchToQueue).not.toHaveBeenCalled();
    expect(onEditScore).not.toHaveBeenCalled();
    expect(picker().value).toBe('c1');
    expect(screen.getByTestId('score-editor')).toHaveAttribute('data-match', 'm1');
  });

  it("a start check the server refuses on another competition's match leaves the console on the one it showed and toasts the refusal", async () => {
    const refusal = new Error('Shiro n1 is fighting on Shiaijo B.');
    window.API.checkStart = vi.fn(async () => ({ refused: refusal }));
    const { onEditScore, showToast } = await mount(
      [runs('m1', '11:50', '12:35'), waits('m4', '13:20')],
      { extra: [comp('c2', [waits('n1', '13:00')])] },
    );
    expect(picker().value).toBe('c1');

    await tap(startButtons()[0]);
    expect(window.API.checkStart).toHaveBeenCalledTimes(1);
    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(window.API.revertMatchToQueue).not.toHaveBeenCalled();
    expect(onEditScore).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(refusal.message, 'error');
    expect(picker().value).toBe('c1');
    expect(screen.getByTestId('score-editor')).toHaveAttribute('data-match', 'm1');
  });

  it("a start the server refuses on another competition's match leaves the console on the one it showed and toasts the refusal", async () => {
    const refusal = new Error('Shiro n1 is fighting on Shiaijo B.');
    const { onEditScore, showToast } = await mount(
      [runs('m1', '11:50', '12:35'), waits('m4', '13:20')],
      { extra: [comp('c2', [waits('n1', '13:00')])] },
    );
    onEditScore.mockRejectedValueOnce(refusal);
    expect(picker().value).toBe('c1');

    await tap(startButtons()[0]);
    expect(onEditScore).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith(refusal.message, 'error');
    expect(picker().value).toBe('c1');
  });

  // Both judge the tap again once the question is answered; the start that
  // follows keeps the console on the match's competition.
  it.each([
    ['the court changed while the question was open', {}, [done('m1', '11:50', '12:35', '12:40'), waits('m4', '13:20')]],
    ['the first-result question is agreed', { status: 'draw-ready' }, null],
  ])("a start on another competition's match leaves the console on that competition when %s", async (_label, compOver, changedFeed) => {
    const answer = holdQuestion();
    const c2 = comp('c2', [waits('n1', '13:00')], compOver);
    const { onEditScore, feed } = await mount([runs('m1', '11:50', '12:35'), waits('m4', '13:20')], { extra: [c2] });
    await tap(startButtons()[0]);
    if (changedFeed) await feed(changedFeed);
    await answer(true);
    // The first-result question is followed by the pause's.
    if (!changedFeed) await answer(true);
    expect(starts(onEditScore)).toEqual([['n1', true]]);
    expect(picker().value).toBe('c2');
  });

  it('leaving the console forgets its note instead of noting the tournament', async () => {
    // The console holds its own shiaijo's competitions alone, and unmounting
    // clears the note so leaving the admin pages never leaves a tournament
    // noted; AdminApp notes the whole tournament again for another admin view.
    window.API.fetchCourtMatches = async () => [comp('c1', LUNCH_ON)];
    const { unmount } = await mount(LUNCH_ON, { extra: [comp('c2', [waits('n1', '13:00', { court: 'B' })])] });
    await settle();
    const onA = () => pauseEndQuestion({ compId: 'c1', matchId: 'm2', label: '' });
    const onB = () => pauseEndQuestion({ compId: 'c2', matchId: 'n1', label: '' });
    expect(onA()).toMatchObject({ kind: 'ends' });
    expect(onB()).toBeNull();
    await unmount();
    expect(onA()).toBeNull();
    expect(onB()).toBeNull();
  });

  it.each(['draw_generated', 'draw_discarded'])('forgetting a competition on %s drops its own starts so a redrawn match asks again', async (eventType) => {
    let onEvent;
    window.API.fetchCourtMatches = vi.fn(async () => null);
    window.API.subscribeToEvents = vi.fn((cb) => { onEvent = cb; return () => {}; });
    const { feed } = await mount(LUNCH_ON);
    await tap(startButtons()[0]);
    expect(pauseEndQuestion({ compId: 'c1', matchId: 'm3', label: '' })).toBeNull();

    await act(async () => { onEvent({ type: eventType, data: { competitionId: 'c1' } }); });
    await feed([waits('m2', '13:00'), waits('m3', '13:10')]);
    expect(pauseEndQuestion({ compId: 'c1', matchId: 'm2', label: '' })).toMatchObject({ kind: 'ends' });
    expect(pauseEndQuestion({ compId: 'c1', matchId: 'm3', label: '' })).toMatchObject({ kind: 'ends' });
  });
});

describe('the match the console starts by itself asks too (bc-late)', () => {
  it('Not yet after Finish + Start Next leaves the result saved and starts nothing', async () => {
    const answer = holdQuestion();
    // m1 is expected to end at 12:45, and is finished at 12:40.
    const { onEditScore } = await mount([done('m0', '11:40', '12:25', '12:35'), ...LUNCH_WAITS]);
    await finishAndNext();
    await answer(false);
    expect(asked()).toEqual(['End Lunch on Shiaijo A?']);
    // Lunch is worked out from the finish just made: 12:40 plus its hour.
    expect(window.confirmDialog.mock.calls[0][0].message).toContain('about 13:40');
    expect(onEditScore.mock.calls.map((c) => [c[1], c[2].status])).toEqual([['m1', 'completed']]);
    expect(screen.queryByTestId('score-editor')).toBeNull();
    expect(nextTime()).toContain('~13:40');
  });

  it('a yes starts the next match after the finish, with the answer', async () => {
    const answer = holdQuestion();
    const { onEditScore } = await mount(LUNCH_WAITS);
    await finishAndNext();
    await answer(true);
    expect(starts(onEditScore)).toEqual([['m2', true]]);
    expect(onEditScore.mock.calls[1][2].after).toBe('m1-completed');
    expect(screen.getByTestId('score-editor')).toHaveAttribute('data-match', 'm2');
    expect(nextTime()).toContain('12:50');
  });

  it('a match started and finished here keeps the pause over after the next one starts', async () => {
    const { onEditScore } = await mount(LUNCH_ON);
    await tap(startButtons()[0]);
    vi.setSystemTime(at('12:50'));
    await finishAndNext();
    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(starts(onEditScore)).toEqual([['m2', true], ['m3', false]]);
    expect(nextTime()).toContain('13:00');
  });

  it.each([['Not yet', false, []], ['a yes', true, [['m2', true]]]])('after a decision, %s', async (_name, given, sent) => {
    const answer = holdQuestion();
    const { onEditScore } = await mount(LUNCH_WAITS);
    const decided = { applied: true, pending: true, key: 'm1-kiken', settled: new Promise(() => {}), status: 'completed', decision: 'kiken-voluntary', decisionBy: 'aka' };
    act(() => {
      outbox.hold('c1', 'm1', { status: 'completed', kind: 'decision', payload: decided, stamp: at('12:40') }, decided);
      editor.props.onAfterDecision(decided);
    });
    await settle();
    await answer(given);
    expect(asked()).toEqual(['End Lunch on Shiaijo A?']);
    expect(starts(onEditScore)).toEqual(sent);
  });

  it('with another dialog open nothing starts by itself, and that dialog is left open', async () => {
    const { onEditScore } = await mount(LUNCH_WAITS);
    const answered = vi.fn();
    await act(async () => { confirmDialog({ title: 'Something else?' }).then(answered); });
    await finishAndNext();
    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(starts(onEditScore)).toEqual([]);
    expect(answered).not.toHaveBeenCalled();
    expect(screen.getByText('Something else?')).toBeInTheDocument();
    expect(nextTime()).toContain('Cup c1');
    // The operator can still start it from the Next card.
    expect(startButtons()[0]).toBeInTheDocument();
    await act(async () => { screen.getByText('Cancel').click(); });
  });

  it('a shiaijo another device started a match on meanwhile starts nothing, and says so', async () => {
    const answer = holdQuestion();
    const { onEditScore, feed, showToast } = await mount(LUNCH_WAITS);
    await finishAndNext();
    await feed([LUNCH_WAITS[0], LUNCH_WAITS[1], runs('m3', '13:10', '12:41'), LUNCH_WAITS[3]]);
    await answer(true);
    expect(starts(onEditScore)).toEqual([]);
    expect(showToast).toHaveBeenCalledWith('The shiaijo changed while you answered, so nothing was started.', 'error');
  });
});

it('a start the outbox refuses at its door says so, and the pause stays', async () => {
  const { onEditScore, showToast } = await mount(LUNCH_ON);
  // Control was lost while a question the write itself asks was open.
  onEditScore.mockImplementationOnce(async () => courtNotHeldAnswer());
  await tap(startButtons()[0]);
  expect(showToast).toHaveBeenCalledWith(courtNotHeldError().message, 'error');
  expect(screen.queryByTestId('score-editor')).toBeNull();
  expect(nextTime()).toContain('~13:20');
});

describe('withOwnTimes, what the times are worked out from (bc-late)', () => {
  const none = () => null;
  const bracket = () => ({
    id: 'c1', poolMatches: [],
    bracket: {
      rounds: [[waits('s1', '12:50'), waits('s2', '13:00')], [waits('f', '13:20')]], thirdPlaceMatch: waits('third', '13:10'),
    },
  });
  const own = { at: 0, startedAt: at('12:40'), endsPause: true };

  it('is the feed itself while nothing here is ahead of it', () => {
    const comps = [comp('c1', LUNCH_ON), bracket()];
    expect(withOwnTimes(comps, {}, none)).toBe(comps);
  });

  it.each([['a knockout match', 's1', (c) => c.bracket.rounds[0][0]], ['the 3rd-place match', 'third', (c) => c.bracket.thirdPlaceMatch]])(
    'lays a start on %s, until the feed holds a later copy', (_name, id, read) => {
      const [c] = withOwnTimes([bracket()], { [`c1:${id}`]: own }, none);
      expect(read(c)).toMatchObject({ status: 'running', startedAt: at('12:40'), endedPause: true });
      const later = [{ ...bracket() }];
      const comps = withOwnTimes(later, { [`c1:${id}`]: { ...own, at: 5 } }, none);
      expect(comps).toBe(later);
    },
  );

  it('dates a decision by its own stamp, over a knockout row already read as finished, and keeps its kind', () => {
    const c = bracket();
    c.bracket.rounds[0][0].status = 'completed';
    const move = { status: 'completed', kind: 'decision', payload: { decision: 'kiken-voluntary' }, landed: false, stamp: at('12:45') };
    const [shown] = withOwnTimes([c], {}, (m) => (m.id === 's1' ? move : null));
    expect(shown.bracket.rounds[0][0]).toMatchObject({ status: 'completed', modifiedAt: at('12:45'), decision: 'kiken-voluntary' });
    expect(shown.bracket.rounds[1]).toBe(c.bracket.rounds[1]);
  });

  it('reads a queued start when ownStarts has none for this copy, and ignores it when ownStarts matches', () => {
    const c = bracket();
    const queued = { startedAt: at('12:42'), endsPause: true };
    const [fromQueue] = withOwnTimes([c], {}, none, (m) => (m.id === 's1' ? queued : null));
    expect(fromQueue.bracket.rounds[0][0]).toMatchObject({ status: 'running', startedAt: at('12:42'), endedPause: true });

    const [fromOwn] = withOwnTimes([c], { 'c1:s1': own }, none, (m) => (m.id === 's1' ? queued : null));
    expect(fromOwn.bracket.rounds[0][0]).toMatchObject({ status: 'running', startedAt: at('12:40'), endedPause: true });

    // A queued send back after nothing started reads scheduled.
    const back = { status: 'scheduled', kind: 'revert', landed: false, stamp: at('12:43') };
    const [sentBack] = withOwnTimes([c], {}, (m) => (m.id === 's1' ? back : null), none);
    expect(sentBack.bracket.rounds[0][0].status).toBe('scheduled');
  });
});

// Last: the page keeps the answer about who runs the shiaijo.
describe('a console that does not run the shiaijo (bc-late)', () => {
  // Another device runs shiaijo A, as the next claim answers.
  const takenElsewhere = () => {
    global.fetch = vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ court: 'A', holderKey: 'bbbb', device: 'ipad', youHold: false, lastActiveAt: at('12:39') }),
    }));
  };

  it('control lost while the automatic start asks: a yes starts nothing, and says why', async () => {
    const answer = holdQuestion();
    const { onEditScore, showToast } = await mount(LUNCH_WAITS);
    await finishAndNext();
    takenElsewhere();
    await act(async () => { await vi.advanceTimersByTimeAsync(COURT_HEARTBEAT_MS); });
    expect(screen.getByTestId('court-control')).toHaveAttribute('data-state', 'other');
    await answer(true);
    expect(starts(onEditScore)).toEqual([]);
    expect(showToast).toHaveBeenCalledWith(courtNotHeldError().message, 'error');
  });

  it('a console that only watches asks nothing', async () => {
    takenElsewhere();
    const { onEditScore } = await mount(LUNCH_WAITS);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(screen.getByTestId('court-control')).toHaveAttribute('data-state', 'other');
    // The buttons are off; a tap that still reaches one asks nothing either.
    document.querySelectorAll('fieldset').forEach((f) => { f.disabled = false; });
    await tap(startButtons()[0]);
    await finishAndNext();
    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(window.API.revertMatchToQueue).not.toHaveBeenCalled();
    expect(starts(onEditScore)).toEqual([]);
  });
});
