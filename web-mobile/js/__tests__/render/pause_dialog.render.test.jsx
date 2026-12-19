import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { PauseDialog, SlotMenu, withPause } from '../../pause_dialog.jsx';

const lunch = { name: 'Lunch', start: '12:00', length: '1h', day: 0 };
const opening = { name: 'Opening ceremony', start: '09:00', length: '30m', day: 1 };
const oneDay = [{ day: 1, label: 'Sat 16 May (Day 1)' }];
const twoDays = [...oneDay, { day: 2, label: 'Sun 17 May (Day 2)' }];

const open = (props) => {
  const onSave = vi.fn();
  const onClose = vi.fn();
  render(<PauseDialog original={null} draft={{}} pauses={[]} dayOptions={oneDay} drawnCompetitions={[]} onSave={onSave} onClose={onClose} {...props} />);
  return { onSave, onClose };
};
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('withPause', () => {
  it('adds, replaces and removes one pause and keeps the others', () => {
    expect(withPause([opening], null, lunch)).toEqual([opening, lunch]);
    expect(withPause([opening, lunch], lunch, { ...lunch, length: '45m' })).toEqual([opening, { ...lunch, length: '45m' }]);
    expect(withPause([opening, lunch], opening, null)).toEqual([lunch]);
  });

  it('is null when the pause is no longer in the list', () => {
    expect(withPause([opening], lunch, null)).toBeNull();
  });

  it('keeps matchesGoOn only for a pause matches go on through', () => {
    expect(withPause([], null, { ...lunch, matchesGoOn: false })).toEqual([lunch]);
    expect(withPause([], null, { ...lunch, matchesGoOn: true })).toEqual([{ ...lunch, matchesGoOn: true }]);
  });
});

describe('PauseDialog', () => {
  it('adds a pause, saying what the schedule does with it as it is filled in', () => {
    const { onSave } = open({ pauses: [opening] });
    const add = screen.getByRole('button', { name: 'Save pause' });
    expect(add).toBeDisabled();
    expect(screen.getByText('Matches will not stop for this pause: give it a start time.')).toBeInTheDocument();
    type('Pause name', 'Lunch');
    expect(add).toBeEnabled();
    type('Starts at', '12:00');
    type('Length', '1h');
    expect(screen.getByText('Matches stop 12:00 to 13:00.')).toBeInTheDocument();
    fireEvent.click(add);
    expect(onSave.mock.calls[0][0]).toEqual([opening, lunch]);
  });

  it('changes a pause and saves only a change', () => {
    const { onSave } = open({ original: lunch, draft: lunch, pauses: [opening, lunch] });
    const save = screen.getByRole('button', { name: 'Save pause' });
    expect(save).toBeDisabled();
    type('Length', '45m');
    fireEvent.click(save);
    expect(onSave.mock.calls[0][0]).toEqual([opening, { ...lunch, length: '45m' }]);
  });

  it('removes a pause', () => {
    const { onSave } = open({ original: lunch, draft: lunch, pauses: [opening, lunch] });
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onSave.mock.calls[0][0]).toEqual([opening]);
  });

  it('saves nothing for a pause another device changed meanwhile', () => {
    const { onSave } = open({ original: lunch, draft: lunch, pauses: [{ ...lunch, start: '13:00' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('This pause was changed on another screen or device');
  });

  it('unticking the box saves matchesGoOn and says matches go on', () => {
    const { onSave } = open({ original: lunch, draft: lunch, pauses: [lunch] });
    const box = screen.getByRole('checkbox', { name: 'Matches stop for this pause' });
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(screen.getByText('Matches go on through it, 12:00 to 13:00.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save pause' }));
    expect(onSave.mock.calls[0][0]).toEqual([{ ...lunch, matchesGoOn: true }]);
  });

  it('asks for the day only when there is more than one', () => {
    open({});
    expect(screen.queryByLabelText('On')).toBeNull();
  });

  it('offers every day or one day of a longer tournament', () => {
    const { onSave } = open({ dayOptions: twoDays, draft: { start: '14:00', day: 2 } });
    expect(screen.getByLabelText('On')).toHaveValue('2');
    fireEvent.change(screen.getByLabelText('On'), { target: { value: '0' } });
    type('Length', '30m');
    fireEvent.click(screen.getByRole('button', { name: 'Save pause' }));
    expect(onSave.mock.calls[0][0]).toEqual([{ name: '', start: '14:00', length: '30m', day: 0 }]);
  });

  it('shows the day of a pause left past the end, so it can be moved', () => {
    const late = { ...lunch, day: 3 };
    const { onSave } = open({ original: late, draft: late, pauses: [late] });
    expect(screen.getByLabelText('On')).toHaveValue('3');
    fireEvent.change(screen.getByLabelText('On'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save pause' }));
    expect(onSave.mock.calls[0][0]).toEqual([{ ...lunch, day: 1 }]);
  });

  it('names the drawn competitions and an earlier refusal', () => {
    open({ drawnCompetitions: [{ name: "Men's Individual", courts: ['A'] }], error: 'Not saved: too long.' });
    expect(screen.getByText("Already drawn, keeps its times: Men's Individual.")).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Not saved: too long.');
  });
});

describe('PauseDialog: the Shiaijo row', () => {
  const courts = ['A', 'B', 'C'];
  const box = (name) => screen.getByRole('checkbox', { name });
  const ticks = () => ['All', 'A', 'B', 'C'].map((n) => box(n).checked);
  const saveBtn = () => screen.getByRole('button', { name: 'Save pause' });

  it('a new pause opens with every shiaijo ticked and is saved for all of them', () => {
    const { onSave } = open({ courts, draft: { start: '10:00' } });
    expect(screen.getByRole('group', { name: 'Shiaijo' })).toBeInTheDocument();
    expect(ticks()).toEqual([true, true, true, true]);
    type('Length', '15m');
    fireEvent.click(saveBtn());
    expect(onSave.mock.calls[0][0]).toEqual([{ name: '', start: '10:00', length: '15m', day: 0 }]);
  });

  it('All follows the boxes, and pressing it ticks or clears every one', () => {
    open({ courts, draft: { start: '10:00', length: '15m' } });
    fireEvent.click(box('B'));
    expect(ticks()).toEqual([false, true, false, true]);
    fireEvent.click(box('B'));
    expect(ticks()).toEqual([true, true, true, true]);
    fireEvent.click(box('All'));
    expect(ticks()).toEqual([false, false, false, false]);
    fireEvent.click(box('C'));
    fireEvent.click(box('All'));
    expect(ticks()).toEqual([true, true, true, true]);
  });

  it('with nothing ticked it asks for a shiaijo in the Shiaijo row and cannot be saved', () => {
    open({ courts, draft: { name: 'Lunch', start: '12:00', length: '1h' } });
    fireEvent.click(box('All'));
    const hint = screen.getByText('Choose at least one shiaijo.');
    expect(hint).toHaveClass('field__hint', 'field__hint--warn');
    expect(hint).not.toHaveClass('pause-row-status');
    expect(saveBtn()).toBeDisabled();
    expect(screen.queryByText(/^Matches stop 12:00/)).toBeNull();
    fireEvent.click(box('A'));
    expect(screen.queryByText('Choose at least one shiaijo.')).toBeNull();
    expect(saveBtn()).toBeEnabled();
  });

  it('keeps the status line\'s live region in the form while nothing is ticked and after', () => {
    open({ courts, draft: { name: 'Lunch', start: '12:00', length: '1h' } });
    const live = document.querySelector('.pause-row-live');
    expect(live).toHaveAttribute('aria-live', 'polite');
    fireEvent.click(box('All'));
    expect(live.textContent).toBe('');
    fireEvent.click(box('A'));
    expect(document.querySelector('.pause-row-live')).toBe(live);
    expect(live.textContent).toBe('Matches stop 12:00 to 13:00 on Shiaijo A.');
  });

  it('saves the shiaijo ticked, and says where matches stop', () => {
    const { onSave } = open({ courts, pauses: [opening] });
    type('Pause name', 'Lunch');
    type('Starts at', '12:00');
    type('Length', '1h');
    fireEvent.click(box('C'));
    expect(screen.getByText('Matches stop 12:00 to 13:00 on Shiaijo A and B.')).toBeInTheDocument();
    fireEvent.click(saveBtn());
    expect(onSave.mock.calls[0][0]).toEqual([opening, { ...lunch, courts: ['A', 'B'] }]);
    expect(onSave.mock.calls[0][1].ticked).toEqual(['A', 'B']);
  });

  it('opens a stored pause with the shiaijo it was saved for', () => {
    const onB = { ...lunch, courts: ['B'] };
    const { onSave } = open({ courts, original: onB, draft: onB, pauses: [lunch, onB] });
    expect(ticks()).toEqual([false, false, true, false]);
    expect(saveBtn()).toBeDisabled();
    fireEvent.click(box('All'));
    fireEvent.click(saveBtn());
    // Two pauses that differ only in their shiaijo: the one opened changes.
    expect(onSave.mock.calls[0][0]).toEqual([lunch, lunch]);
  });

  it('removes the pause opened, not another that differs only in its shiaijo', () => {
    const onB = { ...lunch, courts: ['B'] };
    const { onSave } = open({ courts, original: onB, draft: onB, pauses: [onB, lunch] });
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onSave.mock.calls[0][0]).toEqual([lunch]);
  });

  it('saves a stored list of every shiaijo as a pause for all, however the boxes were ticked', () => {
    const listed = { ...lunch, courts: ['A', 'B', 'C'] };
    const { onSave } = open({ courts, original: listed, draft: listed, pauses: [listed] });
    expect(ticks()).toEqual([true, true, true, true]);
    // Looking at it is no change: the list is the pause for all.
    expect(saveBtn()).toBeDisabled();
    fireEvent.click(box('B'));
    expect(saveBtn()).toBeEnabled();
    fireEvent.click(box('B'));
    expect(saveBtn()).toBeDisabled();
    type('Length', '45m');
    fireEvent.click(saveBtn());
    expect(onSave.mock.calls[0][0]).toEqual([{ ...lunch, length: '45m' }]);
  });

  it('reopens after a refusal with the boxes as they were ticked', () => {
    open({ courts, draft: { ...lunch, courts: ['A', 'B'], ticked: [] }, error: 'Not saved: refused.' });
    expect(ticks()).toEqual([false, false, false, false]);
  });

  it('shows no row for a tournament with one shiaijo', () => {
    const { onSave } = open({ courts: ['A'], draft: { start: '10:00', length: '15m' } });
    expect(screen.queryByRole('group', { name: 'Shiaijo' })).toBeNull();
    fireEvent.click(saveBtn());
    expect(onSave.mock.calls[0][0]).toEqual([{ name: '', start: '10:00', length: '15m', day: 0 }]);
  });

  describe('a shiaijo the tournament no longer has', () => {
    const late = { name: 'Late lunch', start: '13:00', length: '1h', day: 0, courts: ['C', 'D'] };

    it('keeps its box, and nothing else is saved while it is ticked', () => {
      const { onSave } = open({ courts, original: late, draft: late, pauses: [late] });
      expect(box('D, no longer in the tournament')).toBeChecked();
      expect(screen.getByText('Untick Shiaijo D before you save another change to this pause.')).toBeInTheDocument();
      expect(screen.getByText('Matches stop 13:00 to 14:00 on Shiaijo C.')).toBeInTheDocument();
      type('Length', '45m');
      expect(saveBtn()).toBeDisabled();
      fireEvent.click(box('A'));
      fireEvent.click(box('B'));
      // Every other box ticked: All stays unticked while D is.
      expect(ticks()).toEqual([false, true, true, true]);
      expect(saveBtn()).toBeDisabled();
      fireEvent.click(box('D, no longer in the tournament'));
      expect(screen.queryByText(/Untick Shiaijo D/)).toBeNull();
      expect(ticks()).toEqual([true, true, true, true]);
      fireEvent.click(saveBtn());
      // Every box ticked, by hand or by All: a pause for all.
      expect(onSave.mock.calls[0][0]).toEqual([{ name: 'Late lunch', start: '13:00', length: '45m', day: 0 }]);
    });

    it('All ticks every shiaijo the tournament has and clears the missing one', () => {
      const { onSave } = open({ courts, original: late, draft: late, pauses: [late] });
      fireEvent.click(box('All'));
      expect(ticks()).toEqual([true, true, true, true]);
      expect(box('D, no longer in the tournament')).not.toBeChecked();
      fireEvent.click(saveBtn());
      expect(onSave.mock.calls[0][0]).toEqual([{ name: 'Late lunch', start: '13:00', length: '1h', day: 0 }]);
    });

    it('shows the row in a tournament of one shiaijo, and says a pause only there stops nothing', () => {
      const gone = { name: 'Photos', start: '15:00', length: '30m', day: 0, courts: ['D'] };
      open({ courts: ['A'], original: gone, draft: gone, pauses: [gone] });
      expect(screen.getByRole('group', { name: 'Shiaijo' })).toBeInTheDocument();
      expect(screen.getByText('Matches will not stop for this pause: Shiaijo D is no longer in the tournament.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove' })).toBeEnabled();
    });
  });

  describe('the drawn competitions it lists', () => {
    const drawn = [
      { name: 'Men', courts: ['A'] },
      { name: 'Women', courts: ['B'] },
      { name: 'Teams', courts: ['B', 'C'] },
    ];
    const line = () => screen.queryByText(/^Already drawn, keeps its times/)?.textContent;

    it('lists every one for a pause for all shiaijo', () => {
      open({ courts, drawnCompetitions: drawn });
      expect(line()).toBe('Already drawn, keeps its times: Men, Women, Teams.');
    });

    it('lists those on a shiaijo the pause has, and keeps those it had', () => {
      const onB = { ...lunch, courts: ['B'] };
      open({ courts, original: onB, draft: onB, pauses: [onB], drawnCompetitions: drawn });
      expect(line()).toBe('Already drawn, keeps its times: Women, Teams.');
      fireEvent.click(box('A'));
      expect(line()).toBe('Already drawn, keeps its times: Men, Women, Teams.');
      fireEvent.click(box('B'));
      expect(line()).toBe('Already drawn, keeps its times: Men, Women, Teams.');
    });

    it('lists none that is on no shiaijo of the pause', () => {
      const onC = { ...lunch, courts: ['C'] };
      open({ courts, original: onC, draft: onC, pauses: [onC], drawnCompetitions: drawn.slice(0, 2) });
      expect(line()).toBeUndefined();
    });

    it('lists every one for a pause that was for all, whatever is ticked now', () => {
      open({ courts, original: lunch, draft: lunch, pauses: [lunch], drawnCompetitions: drawn });
      fireEvent.click(box('All'));
      fireEvent.click(box('C'));
      expect(line()).toBe('Already drawn, keeps its times: Men, Women, Teams.');
    });

    it('keeps only the original shiaijo when a stored pause has nothing ticked', () => {
      const onA = { ...lunch, courts: ['A'] };
      open({ courts, original: onA, draft: onA, pauses: [onA], drawnCompetitions: drawn.slice(0, 2) });
      expect(line()).toBe('Already drawn, keeps its times: Men.');
      fireEvent.click(box('A'));
      const hint = screen.getByText('Choose at least one shiaijo.');
      expect(hint).toHaveClass('field__hint', 'field__hint--warn');
      expect(hint).not.toHaveClass('pause-row-status');
      expect(line()).toBe('Already drawn, keeps its times: Men.');
    });

    it('lists no drawn competition for a new pause with nothing ticked', () => {
      open({ courts, drawnCompetitions: drawn });
      fireEvent.click(box('All'));
      expect(line()).toBeUndefined();
    });
  });
});

describe('SlotMenu', () => {
  const menu = (props) => render(<SlotMenu x={5000} y={5000} startTime="14:00" court="B" canAddPause onCompetition={vi.fn()} onPause={vi.fn()} onClose={vi.fn()} {...props} />);

  it('names the time and stays inside the window', () => {
    menu({});
    const box = screen.getByTestId('cal-slot-menu');
    expect(box).toHaveTextContent('14:00 · Shiaijo B');
    expect(parseInt(box.style.left, 10)).toBeLessThan(window.innerWidth - 240);
    expect(parseInt(box.style.top, 10)).toBeLessThan(window.innerHeight - 150);
  });

  it('closes on Escape and on a scroll', () => {
    const onClose = vi.fn();
    menu({ onClose });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.scroll(window);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('offers no pause once the tournament holds the most it can', () => {
    menu({ canAddPause: false });
    expect(screen.getByRole('button', { name: /Add a pause/ })).toBeDisabled();
  });
});
