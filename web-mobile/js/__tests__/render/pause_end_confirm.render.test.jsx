// bc-late (FR11): the question before a start ends a pause, in the app's own
// dialog: each button's answer, Escape and the backdrop, and a double tap on
// Start, whose bounce never answers it.

import React from 'react';
import { render, act, cleanup, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DialogHost, confirmDialog } from '../../ui.jsx';
import { TAP_BOUNCE_MS } from '../../tap_guard.jsx';
import { confirmPauseEnd, notePauseEndTournament } from '../../pause_end_confirm.jsx';
import { pointerTap } from '../helpers/tap_events.js';

const TODAY = '29-10-2026';
const at = (h, m) => new Date(2026, 9, 29, h, m).getTime();
// One list per opened question: a dialog a test leaves open is answered (false)
// by the next one, and must not write into that one's list.
let answers;

function note(name = 'Lunch') {
  notePauseEndTournament(
    { date: TODAY, durationDays: 1, courts: ['A', 'B'], pauses: [{ name, start: '12:00', length: '1h', day: 0 }] },
    [{
      id: 'c1', status: 'pools', date: TODAY, slotMinutes: 10, poolMatches: [
        { id: 'm1', court: 'A', status: 'completed', scheduledAt: '11:40', startedAt: at(11, 50), modifiedAt: at(12, 0) },
        { id: 'm2', court: 'A', status: 'scheduled', scheduledAt: '11:50' },
        { id: 'p1', court: 'A', status: 'scheduled', scheduledAt: '13:00' },
      ],
    }],
  );
}

function StartButton({ matchId, sink }) {
  return (
    <button type="button" onClick={() => {
      confirmPauseEnd({ confirmDialog, compId: 'c1', matchId, label: 'Pool A · Match 2' }).then((a) => sink.push(a));
    }}>Start match</button>
  );
}

const wait = (ms) => act(async () => { vi.advanceTimersByTime(ms); });
const dialog = () => screen.queryByRole('dialog');
const buttons = () => [...dialog().querySelectorAll('.modal__foot button')].map((b) => b.textContent);

async function open(matchId) {
  answers = [];
  render(<div><StartButton matchId={matchId} sink={answers} /><DialogHost /></div>);
  await pointerTap(screen.getByText('Start match'));
  expect(dialog()).not.toBeNull();
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at(12, 20)); note(); });
afterEach(() => { cleanup(); notePauseEndTournament(null); vi.useRealTimers(); });

describe('the question before a pause ends', () => {
  it.each([
    ['m2', 'Lunch is over, start', { start: true, endsPause: true }],
    ['m2', 'Start, Lunch comes after', { start: true, endsPause: false }],
    ['m2', 'Not yet', { start: false, endsPause: false }],
    ['p1', 'End Lunch and start', { start: true, endsPause: true }],
    ['p1', 'Not yet', { start: false, endsPause: false }],
  ])('%s: "%s"', async (matchId, label, answer) => {
    await open(matchId);
    await wait(TAP_BOUNCE_MS + 50);
    await pointerTap(screen.getByText(label));
    expect(answers).toEqual([answer]);
    expect(dialog()).toBeNull();
  });

  it('shows three buttons for a morning match and two for an afternoon one', async () => {
    await open('m2');
    expect(buttons()).toEqual(['Not yet', 'Start, Lunch comes after', 'Lunch is over, start']);
    cleanup();
    await open('p1');
    expect(buttons()).toEqual(['Not yet', 'End Lunch and start']);
  });

  it('the cross, Escape and a tap outside start nothing', async () => {
    const ways = [
      () => pointerTap(dialog().querySelector('.modal__close')),
      () => act(async () => { fireEvent.keyDown(dialog(), { key: 'Escape' }); }),
      () => pointerTap(dialog().parentElement),
    ];
    for (const leave of ways) {
      await open('m2');
      await wait(TAP_BOUNCE_MS + 50);
      await leave();
      expect(answers).toEqual([{ start: false, endsPause: false }]);
      cleanup();
    }
  });

  it('a double tap on Start answers nothing, whatever its second tap lands on', async () => {
    await open('m2');
    await wait(30);
    for (const label of buttons()) await pointerTap(screen.getByText(label));
    await pointerTap(dialog().parentElement);
    expect(dialog()).not.toBeNull();
    expect(answers).toEqual([]);
  });

  it('shows a name of 60 characters whole', async () => {
    const name = 'Closing ceremony, group photograph and the sensei speeches!!';
    expect(name).toHaveLength(60);
    note(name);
    await open('m2');
    expect(buttons()).toEqual(['Not yet', `Start, ${name} comes after`, `${name} is over, start`]);
    expect(dialog().getAttribute('aria-label')).toBe(`Is ${name} over on Shiaijo A?`);
  });
});
