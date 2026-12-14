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
    open({ drawnCompetitions: ["Men's Individual"], error: 'Not saved: too long.' });
    expect(screen.getByText("Already drawn, keeps its times: Men's Individual.")).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Not saved: too long.');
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
