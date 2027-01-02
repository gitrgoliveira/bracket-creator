// The R key's start on the court console (tapStart with { byKey, onStarted },
// admin_shiaijo_start.jsx) beside the Start match button's: the same path, the
// same refusals and questions, and one question of its own while a bout is
// running (operator decision 2026-12-29: "Ask first").
//
// The two hooks and the console's confirms are the real ones, mounted in a
// small host that keeps what the page keeps: which match is live, picked and
// just started, and the competition the console shows. Its button switches the
// competition as it is tapped, as the page's does; its R key hands the switch
// over to be made once the start has gone out.

import React from 'react';
import { render, act, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { pointerTap, keyboardClick } from '../helpers/tap_events.js';
import { useCourtStart } from '../../admin_shiaijo_start.jsx';
import { useCourtMoves, ShiaijoConfirms } from '../../admin_shiaijo_moves.jsx';
import { matchKey } from '../../admin_shiaijo_feed.jsx';
import { confirmLeave } from '../../unsaved_entries.jsx';
import { noteFirstResultCompetitions, resetFirstResultConfirm } from '../../first_result_confirm.jsx';

const { useState, useRef, useEffect } = React;

const REVERT_KEY = 'c1:m1\u001fsendback';

let restoreGlobals;
beforeAll(() => { restoreGlobals = installWindowStubs({ API: {}, confirmDialog: vi.fn() }); });
afterAll(() => restoreGlobals());
beforeEach(() => {
  window.API = {
    revertMatchToQueue: vi.fn(async () => ({ applied: true, pending: true, key: REVERT_KEY, settled: Promise.resolve(true) })),
    checkStart: vi.fn(async () => ({ ok: true })),
    startCheckUntrusted: vi.fn(() => false),
  };
  window.confirmDialog = vi.fn(async () => true);
});
afterEach(() => resetFirstResultConfirm());

const base = { compId: 'c1', court: 'A', status: 'scheduled', phase: 'pool', poolName: 'Pool 1' };
// m1 (Tanaka vs Yamada) belongs to the competition the console shows, m2
// (Sato vs Suzuki), the one R and the button start, to another.
const matches = (firstStatus = 'running') => [
  { ...base, id: 'm1', status: firstStatus, scoreVersion: 4, sideA: { id: 'p1', name: 'Yamada' }, sideB: { id: 'p2', name: 'Tanaka' } },
  { ...base, id: 'm2', compId: 'c2', sideA: { id: 'p3', name: 'Suzuki' }, sideB: { id: 'p4', name: 'Sato' } },
  { ...base, id: 'm3', sideA: { id: 'p5', name: 'Ito' }, sideB: { id: 'p6', name: 'Kato' } },
];
const withStatus = (list, id, status) => list.map((m) => (m.id === id ? { ...m, status, scoreVersion: 2 } : m));

function Host({ list, onEditScore, showToast, unsavedRef, controlRef }) {
  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);
  const [comp, setComp] = useState('c1');
  const [pickedKey, setPickedKey] = useState(null);
  const [startedFrom, setStartedFrom] = useState(null);
  const [startingKey, setStartingKey] = useState(null);
  const [startError, setStartError] = useState(null);
  const [, setCorrectingKey] = useState(null);
  const running = list.filter((m) => m.status === 'running');
  const picked = list.find((m) => matchKey(m) === pickedKey) || null;
  const isStartedSnapshot = (m) => !!m && !!startedFrom && startedFrom.key === matchKey(m) && startedFrom.at === m.modifiedAt;
  const startedHere = list.find((m) => m.status !== 'completed' && isStartedSnapshot(m)) || null;
  const liveHere = (picked && picked.status === 'running') ? picked : startedHere || running[0] || null;
  const selectedMatch = picked || running[0] || null;
  const markSentBackHere = vi.fn();
  const { pickingRef, startNoticeFor, tapStart, pendingStartAsk, answerStartAsk } = useCourtStart({
    court: 'A', password: 'pw', showToast, onEditScore, mountedRef, editorUnsavedRef: unsavedRef,
    leaveEditorConfirmed: () => confirmLeave(unsavedRef, () => mountedRef.current),
    allMatches: list, courtMatchesRaw: list, liveHere, liveBout: liveHere, openCorrection: null, selectedMatch,
    isStartedSnapshot, startingKey, setStartingKey, startError, setStartError, setPickedKey, setCorrectingKey,
    setStartedFrom, markSentBackHere, controlRef,
  });
  const { confirms } = useCourtMoves({
    court: 'A', password: 'pw', showToast, onMoveCourt: vi.fn(), mountedRef, editorUnsavedRef: unsavedRef,
    selectedMatch, sorted: list, filteredScheduled: list, pickingRef, markSentBackHere, setPickedKey,
    setCorrectingKey, withdrawCall: vi.fn(), pendingStartAsk, answerStartAsk, controlRef,
  });
  const byKey = (m, ev) => tapStart(m, ev, { byKey: true, onStarted: () => setComp(m.compId) });
  return (
    <div>
      <div data-testid="comp">{comp}</div>
      <div data-testid="live">{liveHere ? liveHere.id : ''}</div>
      {list.map((m) => (
        <div key={m.id} data-testid={`row-${m.id}`} onKeyDown={(ev) => { if (ev.key === 'r') byKey(m, ev); }}>
          <button type="button" onClick={(ev) => { setComp(m.compId); tapStart(m, ev); }}>Start {m.id}</button>
          <span data-testid={`notice-${m.id}`}>{startNoticeFor(matchKey(m)) || ''}</span>
        </div>
      ))}
      <ShiaijoConfirms {...confirms} />
    </div>
  );
}

function mount(list = matches(), { onEditScore = vi.fn(async () => ({ applied: true, status: 'running' })) } = {}) {
  const showToast = vi.fn();
  const unsavedRef = { current: false };
  const controlRef = { current: { canWrite: true, tell: vi.fn() } };
  const host = (l) => <Host list={l} onEditScore={onEditScore} showToast={showToast} unsavedRef={unsavedRef} controlRef={controlRef} />;
  const { rerender } = render(host(list));
  return {
    onEditScore, showToast, unsavedRef, controlRef,
    courtBecomes: (next) => act(async () => { rerender(host(next)); }),
  };
}

const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const pressR = async (id = 'm2') => {
  await act(async () => { fireEvent.keyDown(screen.getByTestId(`row-${id}`), { key: 'r' }); });
  await settle();
};
const tapButton = async (id = 'm2') => {
  await pointerTap(screen.getByRole('button', { name: `Start ${id}` }));
  await settle();
};
const answer = async (name) => {
  await keyboardClick(screen.getByRole('button', { name }));
  await settle();
};

const ask = () => screen.queryByTestId('start-ask');
const comp = () => screen.getByTestId('comp').textContent;
const live = () => screen.getByTestId('live').textContent;
const notice = (id) => screen.getByTestId(`notice-${id}`).textContent;
const starts = (c) => c.onEditScore.mock.calls.map((call) => [call[1], call[2].after || null]);
const sentBack = () => window.API.revertMatchToQueue.mock.calls.map((call) => call[1]);
const errors = (c) => c.showToast.mock.calls.filter((call) => call[1] === 'error').map((call) => call[0]);
const expectNothingChanged = (c) => {
  expect(ask()).toBeNull();
  expect(sentBack()).toEqual([]);
  expect(starts(c)).toEqual([]);
  expect(comp()).toBe('c1');
  expect(live()).toBe('m1');
};
const R_WORDS = 'Start Sato vs Suzuki?Tanaka vs Yamada is still running. Send it back to the queue and start '
  + 'Sato vs Suzuki, or keep it running. The score already saved is kept: starting it again carries on from there.'
  + 'Keep it runningSend back and start';
const UNCHECKED_WORDS = 'Start Sato vs Suzuki?The app could not check with the server that Sato vs Suzuki can start. '
  + 'Tanaka vs Yamada is still running: send it back to the queue and start Sato vs Suzuki, or keep it running. '
  + 'The score already saved is kept: starting it again carries on from there.Keep it runningSend back and start';

const DOORS = [['the button', tapButton], ['R', pressR]];

describe('the server refuses the start', () => {
  const sentence = 'Suzuki is fighting now in Pool 1 · Match 9 on Shiaijo B. Finish that match first.';
  it.each(DOORS)('%s shows the same message and asks nothing', async (_, start) => {
    window.API.checkStart = vi.fn(async () => ({ refused: new Error(sentence) }));
    const c = mount();
    await start();
    expect(window.API.checkStart).toHaveBeenCalledWith('c2', 'm2', 'A', 'pw');
    expect(errors(c)).toEqual([sentence]);
    expect(notice('m2')).toBe(sentence);
    expect(ask()).toBeNull();
    expect(sentBack()).toEqual([]);
    expect(starts(c)).toEqual([]);
    expect(live()).toBe('m1');
  });

  it('R leaves the console on its competition', async () => {
    window.API.checkStart = vi.fn(async () => ({ refused: new Error(sentence) }));
    const c = mount();
    await pressR();
    expectNothingChanged(c);
  });
});

describe('nothing is running', () => {
  it.each(DOORS)('%s starts at once, with no check and no question, and the console shows its competition', async (_, start) => {
    const c = mount(matches('completed'));
    await start();
    expect(window.API.checkStart).not.toHaveBeenCalled();
    expect(ask()).toBeNull();
    expect(sentBack()).toEqual([]);
    expect(starts(c)).toEqual([['m2', null]]);
    expect(comp()).toBe('c2');
  });

  it('R leaves the console on its competition when the start is refused', async () => {
    const c = mount(matches('completed'), { onEditScore: vi.fn(async () => { throw new Error('Suzuki withdrew.'); }) });
    await pressR();
    expect(starts(c)).toEqual([['m2', null]]);
    expect(errors(c)).toHaveLength(1);
    expect(notice('m2')).toBe(errors(c)[0]);
    expect(comp()).toBe('c1');
  });
});

describe('the server allows the start while a bout is running', () => {
  it('the button sends the running bout back and starts, asking nothing', async () => {
    const c = mount();
    await tapButton();
    expect(ask()).toBeNull();
    expect(sentBack()).toEqual(['m1']);
    expect(starts(c)).toEqual([['m2', REVERT_KEY]]);
    expect(comp()).toBe('c2');
  });

  it('R asks first, naming both matches, and changes nothing until answered', async () => {
    const c = mount();
    await pressR();
    expect(window.API.checkStart).toHaveBeenCalledTimes(1);
    expect(ask().textContent).toBe(R_WORDS);
    expect(sentBack()).toEqual([]);
    expect(starts(c)).toEqual([]);
    expect(comp()).toBe('c1');
    expect(live()).toBe('m1');
  });

  it('R, then "Send back and start", sends the running bout back, starts after it and only then switches competition', async () => {
    const compAtStart = [];
    const c = mount(matches(), { onEditScore: vi.fn(async () => { compAtStart.push(comp()); return { applied: true, status: 'running' }; }) });
    await pressR();
    await answer('Send back and start');
    expect(ask()).toBeNull();
    expect(sentBack()).toEqual(['m1']);
    expect(starts(c)).toEqual([['m2', REVERT_KEY]]);
    expect(compAtStart).toEqual(['c1']);
    expect(comp()).toBe('c2');
    expect(window.API.checkStart).toHaveBeenCalledTimes(1);
  });

  it('R, then "Keep it running", changes nothing, and R asks again', async () => {
    const c = mount();
    await pressR();
    await answer('Keep it running');
    expectNothingChanged(c);
    expect(errors(c)).toEqual([]);
    await pressR();
    expect(ask().textContent).toBe(R_WORDS);
  });

  it('Escape is "Keep it running", which holds the focus as the question opens', async () => {
    const c = mount();
    await pressR();
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(document.activeElement.textContent).toBe('Keep it running');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await settle();
    expectNothingChanged(c);
  });

  it('R pressed again while the check is out or the question is open answers nothing', async () => {
    let checked;
    window.API.checkStart = vi.fn(() => new Promise((resolve) => { checked = resolve; }));
    const c = mount();
    await pressR();
    await pressR();
    await act(async () => { checked({ ok: true }); });
    await settle();
    expect(ask()).toBeTruthy();
    await pressR();
    expect(ask()).toBeTruthy();
    expect(window.API.checkStart).toHaveBeenCalledTimes(1);
    expect(sentBack()).toEqual([]);
    expect(starts(c)).toEqual([]);
    expect(errors(c)).toEqual([]);
  });

  it('a send back that fails starts nothing and leaves the console on its competition', async () => {
    window.API.revertMatchToQueue = vi.fn(async () => { throw new Error('Could not defer'); });
    const c = mount();
    await pressR();
    await answer('Send back and start');
    expect(errors(c)).toEqual(['Could not defer']);
    expect(starts(c)).toEqual([]);
    expect(comp()).toBe('c1');
  });

  it('"Send back and start" does nothing once this console no longer runs the shiaijo', async () => {
    const c = mount();
    await pressR();
    c.controlRef.current = { canWrite: false, tell: vi.fn() };
    await answer('Send back and start');
    expectNothingChanged(c);
  });
});

describe('the server gives no answer', () => {
  beforeEach(() => { window.API.checkStart = vi.fn(async () => ({ unknown: true })); });

  it.each(DOORS)('%s asks once, saying the app could not check', async (_, start) => {
    const c = mount();
    await start();
    expect(ask().textContent).toBe(UNCHECKED_WORDS);
    expect(sentBack()).toEqual([]);
    expect(starts(c)).toEqual([]);
    await answer('Send back and start');
    expect(ask()).toBeNull();
    expect(sentBack()).toEqual(['m1']);
    expect(starts(c)).toEqual([['m2', REVERT_KEY]]);
    expect(comp()).toBe('c2');
  });

  it('R, then "Keep it running", changes nothing', async () => {
    const c = mount();
    await pressR();
    await answer('Keep it running');
    expectNothingChanged(c);
  });

  it('offline R asks the same without a check', async () => {
    window.API.startCheckUntrusted = vi.fn(() => true);
    mount();
    await pressR();
    expect(window.API.checkStart).not.toHaveBeenCalled();
    expect(ask().textContent).toBe(UNCHECKED_WORDS);
  });
});

it('R asks even where there is no server check to make', async () => {
  delete window.API.checkStart;
  const c = mount();
  await pressR();
  expect(ask().textContent).toBe(R_WORDS);
  await answer('Keep it running');
  expectNothingChanged(c);
});

// Three questions can stand between the key and the start. The pick is judged
// again after each, and is still R's: a bout running by then is asked about,
// never sent back unasked.
describe('R is still R after another question', () => {
  const holdDialog = () => {
    let give;
    window.confirmDialog = vi.fn(() => new Promise((resolve) => { give = resolve; }));
    return async (go) => { await act(async () => { give(go); }); await settle(); };
  };
  const awaitFirstResult = () => noteFirstResultCompetitions([{ id: 'c2', name: 'Teams', status: 'draw-ready', poolMatches: [] }]);

  it('the first result of a drawn competition: a bout started meanwhile is asked about', async () => {
    awaitFirstResult();
    const give = holdDialog();
    const c = mount(matches('scheduled'));
    await pressR();
    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    await c.courtBecomes(matches());
    await give(true);
    expect(ask().textContent).toBe(R_WORDS);
    expect(sentBack()).toEqual([]);
    await answer('Send back and start');
    expect(starts(c)).toEqual([['m2', REVERT_KEY]]);
    expect(comp()).toBe('c2');
  });

  it('the first result of a drawn competition: the button sends that bout back as today', async () => {
    awaitFirstResult();
    const give = holdDialog();
    const c = mount(matches('scheduled'));
    await tapButton();
    await c.courtBecomes(matches());
    await give(true);
    expect(ask()).toBeNull();
    expect(sentBack()).toEqual(['m1']);
    expect(starts(c)).toEqual([['m2', REVERT_KEY]]);
  });

  it('the first result of a drawn competition: Not yet changes nothing', async () => {
    awaitFirstResult();
    const give = holdDialog();
    const c = mount();
    await pressR();
    await give(false);
    expectNothingChanged(c);
    expect(window.API.checkStart).not.toHaveBeenCalled();
  });

  it('unsaved entries: Discard entries goes on to R\'s question, Keep entries changes nothing', async () => {
    let give = holdDialog();
    const c = mount();
    c.unsavedRef.current = true;
    await pressR();
    await give(false);
    expectNothingChanged(c);
    expect(window.API.checkStart).not.toHaveBeenCalled();

    give = holdDialog();
    await pressR();
    await give(true);
    expect(ask().textContent).toBe(R_WORDS);
    expect(sentBack()).toEqual([]);
    expect(comp()).toBe('c1');
  });

  it('another bout running by the time of the answer is asked about in its turn', async () => {
    const c = mount();
    await pressR();
    await c.courtBecomes(withStatus(matches('scheduled'), 'm3', 'running'));
    await answer('Send back and start');
    expect(ask().textContent).toMatch(/Kato vs Ito is still running\. Send it back/);
    expect(sentBack()).toEqual([]);
    expect(starts(c)).toEqual([]);
    await answer('Send back and start');
    expect(sentBack()).toEqual(['m3']);
    expect(starts(c)).toEqual([['m2', REVERT_KEY]]);
    expect(comp()).toBe('c2');
  });

  it('a court free by the time of the answer starts the match with nothing more to ask', async () => {
    const c = mount();
    await pressR();
    await c.courtBecomes(matches('completed'));
    await answer('Send back and start');
    expect(ask()).toBeNull();
    expect(sentBack()).toEqual([]);
    expect(starts(c)).toEqual([['m2', null]]);
    expect(comp()).toBe('c2');
  });

  it.each(['running', 'completed'])('a match %s elsewhere by the time of the answer is left alone, and said', async (status) => {
    const c = mount();
    await pressR();
    await c.courtBecomes(withStatus(matches(), 'm2', status));
    await answer('Send back and start');
    expectNothingChanged(c);
    expect(errors(c)).toEqual(['That bout has already started or finished, so nothing was started.']);
  });

  it('a match gone from the court by the time of the answer is said', async () => {
    const c = mount();
    await pressR();
    await c.courtBecomes(matches().filter((m) => m.id !== 'm2'));
    await answer('Send back and start');
    expectNothingChanged(c);
    expect(errors(c)).toEqual(['That bout is no longer on this court, so nothing was started.']);
  });
});
