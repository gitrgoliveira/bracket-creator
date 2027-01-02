// The letter-key switch (letter_keys.jsx): turned off, the point keys of the
// score editors and the court console's four keys do nothing, on this device
// until someone turns them on again. A letter typed in a team member's name box
// presses no key either way. The console page's own drawing of the switched-off
// state is admin_shiaijo_shortcuts.render.test.jsx's.
import React from 'react';
import { render, act, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { installIndividualEditor, resetOutbox, API, teamBout, kachinukiBout } from '../helpers/team_editor.js';
import { bout } from '../helpers/individual_editor.js';
import { engiBout } from '../helpers/engi_editor.js';
import { isInteractiveTarget } from '../../ui.jsx';
import { ScoringShortcutHint } from '../../admin_scoring_shared.jsx';
import { useConsoleKeys } from '../../admin_shiaijo_keys.jsx';
import { setLetterKeysOn, letterKeysOn } from '../../letter_keys.jsx';

let ScoreEditorModal;
let restore;
beforeAll(async () => { ({ ScoreEditorModal, restore } = await installIndividualEditor()); });
afterAll(() => restore());
beforeEach(() => {
  resetOutbox();
  // The real test of what holds the focus, not the editor stubs' "nothing".
  window.isInteractiveTarget = isInteractiveTarget;
});
afterEach(() => {
  cleanup();
  setLetterKeysOn(true);
});

const el = (match) => <ScoreEditorModal match={match} onClose={vi.fn()} onSubmit={vi.fn()} password="pw" variant="inline" />;
const taps = () => API.recordTap.mock.calls.map((c) => c[2]);
const press = (key, more = {}, target = document.body) => act(async () => { fireEvent.keyDown(target, { key, ...more }); });
const theSwitch = (r) => r.getByRole('checkbox', { name: 'Keyboard letter shortcuts' });
const flip = (r) => act(async () => { fireEvent.click(theSwitch(r)); });
const listed = (r) => [...r.container.querySelectorAll('.scoring-shortcut-hint kbd')].map((k) => k.textContent);

describe('the switch', () => {
  it('starts on, and off is remembered on the device until it is turned on again', async () => {
    const r = render(<ScoringShortcutHint pointKeys="MKDTH" hasNav />);
    expect(theSwitch(r).checked).toBe(true);
    expect(listed(r)).toEqual(['M', 'K', 'D', 'T', 'H', '⇧', '←', '→']);

    await flip(r);
    expect(theSwitch(r).checked).toBe(false);
    expect(letterKeysOn()).toBe(false);
    expect(window.localStorage.getItem('bc_letter_keys_off')).toBe('1');
    expect(listed(r), 'only keys that act are listed').toEqual(['←', '→']);

    await flip(r);
    expect(window.localStorage.getItem('bc_letter_keys_off')).toBeNull();
    expect(listed(r)).toContain('M');
  });

  it('stays when the letters are off and nothing else is left to list', () => {
    setLetterKeysOn(false);
    const r = render(<ScoringShortcutHint pointKeys="MKDTH" />);
    expect(theSwitch(r).checked).toBe(false);
    expect(r.queryByTestId('scoring-modal-shortcut-hint')).toBeNull();
  });

  it('is not drawn where there is no letter key to switch', () => {
    const r = render(<ScoringShortcutHint pointKeys="" hasNav canClose />);
    expect(r.queryByRole('checkbox', { name: 'Keyboard letter shortcuts' })).toBeNull();
  });

  it('follows a change made in another tab of the device', async () => {
    const r = render(<ScoringShortcutHint pointKeys="MKDTH" />);
    await act(async () => {
      window.localStorage.setItem('bc_letter_keys_off', '1');
      window.dispatchEvent(new StorageEvent('storage', { key: 'bc_letter_keys_off' }));
    });
    expect(theSwitch(r).checked).toBe(false);
  });
});

describe('switched off, the score editors take no letter', () => {
  it('individual: M and X do nothing until the switch is on again', async () => {
    const r = render(el(bout()));
    await flip(r);
    await press('m');
    await press('K', { shiftKey: true });
    await press('x');
    expect(taps()).toEqual([]);

    await flip(r);
    await press('m');
    expect(taps()).toEqual([expect.objectContaining({ kind: 'ippon.add', side: 'b', letter: 'M' })]);
  });

  it('kachinuki: M does nothing', async () => {
    const r = render(el(kachinukiBout()));
    await flip(r);
    await press('m');
    expect(taps()).toEqual([]);
  });

  it('engi: A and S add no flag', async () => {
    const r = render(el(engiBout()));
    await flip(r);
    await press('a');
    await press('s');
    expect(taps()).toEqual([]);
    expect(listed(r)).toEqual(['Enter', 'Esc']);
  });

  it('fixed-order team: no letter key, so no switch', async () => {
    const r = render(el(teamBout()));
    await act(async () => {});
    expect(r.queryByRole('checkbox', { name: 'Keyboard letter shortcuts' })).toBeNull();
  });
});

describe("typing in a team member's name box", () => {
  it('presses no key, with the letter keys on', async () => {
    const r = render(el(kachinukiBout()));
    const nameBox = r.container.querySelector('input[aria-label$="player"]');
    expect(nameBox).toBeTruthy();
    await act(async () => { nameBox.focus(); });
    await press('m', {}, nameBox);
    await press('K', { shiftKey: true }, nameBox);
    expect(taps()).toEqual([]);
    // The same key away from the box scores.
    await press('m');
    expect(taps()).toHaveLength(1);
  });
});

describe('switched off, the court console keys do nothing', () => {
  const match = (id) => ({ id, compId: 'c1', status: 'scheduled', sideA: { id: `${id}a`, name: 'Aka' }, sideB: { id: `${id}b`, name: 'Shiro' } });
  const QUEUE = [match('m1'), match('m2')];

  it('N, P, C and R are left to the browser', async () => {
    const onCall = vi.fn();
    const onStart = vi.fn();
    let keys;
    function Console() {
      keys = useConsoleKeys({ matches: QUEUE, queueShown: true, canWrite: true, onCall, onStart });
      return null;
    }
    render(<Console />);
    setLetterKeysOn(false);
    for (const key of ['n', 'p', 'c', 'r']) {
      let leftAlone;
      await act(async () => { leftAlone = fireEvent.keyDown(document.body, { key }); });
      expect(leftAlone, key).toBe(true);
    }
    expect(onCall).not.toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
    expect(keys.presses).toBe(0);

    setLetterKeysOn(true);
    await press('c');
    expect(onCall).toHaveBeenCalledTimes(1);
  });
});
