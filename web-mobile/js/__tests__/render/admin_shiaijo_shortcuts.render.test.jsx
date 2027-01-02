// The keyboard shortcuts on the court console itself: N and P move the
// highlight through the queue as it is drawn, C and R do what the highlighted
// match's own buttons do, and the page says which keys work. Which key means
// what, and when they stay quiet, is admin_shiaijo_keys.jsx's
// (admin_shiaijo_keys.test.jsx, admin_shiaijo_keys_hook.render.test.jsx); R's own
// question is admin_shiaijo_key_start.render.test.jsx's.
import { act, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { setupShiaijoConsole, probe, mountCourt, courtMatch, courtSide } from '../helpers/shiaijo_console.js';
import { pointerTap } from '../helpers/tap_events.js';
import { setLetterKeysOn } from '../../letter_keys.jsx';

setupShiaijoConsole();

const PAUSED = 'Keys are off while a button or field is selected. Click an empty part of the page to use them.';
const HOLDS = { court: 'A', holderKey: 'a', device: 'ipad', youHold: true, sameDevice: true, since: 5 };
const ELSEWHERE = { court: 'A', holderKey: 'b', device: 'ipad', youHold: false, sameDevice: false, since: 5 };

let c;
let control; // what the server says about who runs the shiaijo
let onEditScore;
let scrolled;
const saved = {};

beforeEach(() => {
  control = HOLDS;
  saved.fetch = global.fetch;
  global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => control }));
  saved.api = { ...window.API };
  window.API.sendAnnouncement = vi.fn(async () => ({ applied: true, pending: true, key: 'k', id: 'ann-1', settled: Promise.resolve({ id: 'ann-1' }) }));
  window.API.setMatchCalled = vi.fn(async () => ({ applied: true, pending: true, key: 'called', settled: new Promise(() => {}) }));
  window.API.checkStart = vi.fn(async () => ({ ok: true }));
  onEditScore = vi.fn(async () => ({ applied: true, status: 'running' }));
  scrolled = [];
  saved.scroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function scrollIntoView(opts) { scrolled.push([this, opts]); };
  saved.matchMedia = window.matchMedia;
});
afterEach(() => {
  if (c) { c.restore(); c.utils.unmount(); c = null; }
  global.fetch = saved.fetch;
  Element.prototype.scrollIntoView = saved.scroll;
  window.matchMedia = saved.matchMedia;
  window.API = saved.api;
  setLetterKeysOn(true);
});

const settle = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const open = async (rows, opts = {}) => { c = await mountCourt(rows, { onEditScore, ...opts }); return c; };
const press = async (key, more = {}) => {
  await act(async () => { fireEvent.keyDown(document.body, { key, ...more }); });
  await settle();
};
const touchScreen = () => { window.matchMedia = (q) => ({ matches: q === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }); };

const q = (sel) => c.utils.container.querySelector(sel);
const nextCard = () => q('.shiaijo-upnext__card');
const rowOf = (id) => [...c.utils.container.querySelectorAll('.shiaijo-qrow')].find((r) => r.textContent.includes(`Shiro ${id}`));
const shiroOf = (el) => /Shiro (m\d)/.exec(el.textContent)[1];
const framed = () => [...c.utils.container.querySelectorAll('.is-key-target')];
const framedId = () => framed().map(shiroOf);
const keysDrawnOn = (el) => [...el.querySelectorAll('button')].filter((b) => b.querySelector('.keycap'))
  .map((b) => [b.querySelector('.keycap').textContent, b.getAttribute('aria-keyshortcuts')]);
const keyLine = () => c.utils.queryByTestId('queue-shortcut-hint');
const button = (el, name) => within(el).getByRole('button', { name });
const ask = () => c.utils.queryByTestId('start-ask');
const starts = () => onEditScore.mock.calls.map((call) => call[1]);
const called = () => window.API.setMatchCalled.mock.calls.map((call) => call[1]);

const waiting = () => [courtMatch('m1', 'scheduled'), courtMatch('m2', 'scheduled'), courtMatch('m3', 'scheduled')];
const running = () => [courtMatch('m1', 'running', { modifiedAt: 1000 }), courtMatch('m2', 'scheduled'), courtMatch('m3', 'scheduled')];

describe('the highlight', () => {
  it('is on the Next card, with R and C drawn on its own buttons and told to screen readers', async () => {
    await open(waiting());
    expect(framed()).toEqual([nextCard()]);
    expect(keysDrawnOn(nextCard())).toEqual([['R', 'R'], ['C', 'C']]);
    expect(c.utils.container.querySelectorAll('.btn .keycap')).toHaveLength(2);
    // The drawn letter is no part of the button's name.
    expect(button(nextCard(), 'Start match')).toBeTruthy();
    expect(button(nextCard(), /Call to court$/)).toBeTruthy();
    expect(scrolled).toEqual([]);
  });

  it('follows N and P, taking the drawn keys with it, and scrolls each match into view', async () => {
    await open(waiting());
    await press('n');
    expect(framed()).toEqual([rowOf('m2')]);
    expect(keysDrawnOn(rowOf('m2'))).toEqual([['C', 'C'], ['R', 'R']]);
    expect(keysDrawnOn(nextCard())).toEqual([]);
    expect(nextCard().querySelector('[aria-keyshortcuts]')).toBeNull();
    await press('p');
    expect(framed()).toEqual([nextCard()]);
    // The end of the list, already there: still scrolled to.
    await press('p');
    expect(scrolled.map(([el]) => el)).toEqual([rowOf('m2'), nextCard(), nextCard()]);
    expect(scrolled[0][1]).toEqual({ block: 'nearest' });
  });

  it('tells a screen reader which match N and P moved it to, and marks that match current', async () => {
    await open(waiting());
    const said = () => c.utils.getByTestId('queue-highlight-said');
    const current = () => [...c.utils.container.querySelectorAll('[aria-current="true"]')];
    // There before the first press, so the change is heard.
    expect(said().getAttribute('aria-live')).toBe('polite');
    expect(said().textContent).toBe('');
    expect(current()).toEqual([nextCard()]);
    await press('n');
    expect(said().textContent).toMatch(/^Highlighted: .*Shiro m2, Aka /);
    expect(current()).toEqual([rowOf('m2')]);
    await press('p');
    expect(said().textContent).toMatch(/^Highlighted: .*Shiro m1, Aka /);
    expect(current()).toEqual([nextCard()]);
  });

  // One competition: Upcoming is drawn by pool, whatever order the queue is in.
  it('goes down the rows in the order they are drawn', async () => {
    const pool = (id, poolName) => courtMatch(id, 'scheduled', { poolName });
    await open([pool('m1', 'Pool A'), pool('m2', 'Pool A'), pool('m3', 'Pool B'), pool('m4', 'Pool A'), pool('m5', 'Pool B')]);
    const drawn = [...c.utils.container.querySelectorAll('.shiaijo-qrow')].map(shiroOf);
    expect(drawn).toEqual(['m2', 'm4', 'm3', 'm5']);
    const visited = [];
    for (let i = 0; i < 4; i++) { await press('n'); visited.push(framedId()[0]); }
    expect(visited).toEqual(drawn);
  });

  it('passes over a match with a barred competitor, which has no buttons to press', async () => {
    const rows = waiting();
    rows[1] = { ...rows[1], ineligibleSides: { a: 'kiken-voluntary' } };
    await open(rows);
    await press('n');
    expect(framedId()).toEqual(['m3']);
  });

  it('leaves the score editor and its unsaved entries alone', async () => {
    await open(running());
    probe.props.hostUnsavedRef.current = () => true;
    window.confirmDialog.mockClear();
    await press('n');
    await press('p');
    await press('n');
    expect(framedId()).toEqual(['m3']);
    expect(c.editorMatch()).toBe('m1');
    expect(window.confirmDialog).not.toHaveBeenCalled();
    expect(onEditScore).not.toHaveBeenCalled();
  });

  it('is on nothing, with no key line, when no match can be fought', async () => {
    await open([courtMatch('m1', 'scheduled', { ineligibleSides: { a: 'kiken-voluntary' } })]);
    expect(framed()).toEqual([]);
    expect(keyLine()).toBeNull();
  });
});

describe('C', () => {
  it('calls the Next match as its button does, and the highlighted one once moved', async () => {
    await open(waiting());
    await pointerTap(button(nextCard(), /Call/));
    await settle();
    await press('c');
    const [byButton, byKey] = window.API.setMatchCalled.mock.calls;
    expect(called()).toEqual(['m1', 'm1']);
    expect(byKey.slice(0, 5)).toEqual(byButton.slice(0, 5));
    const [announcedByButton, announcedByKey] = window.API.sendAnnouncement.mock.calls;
    expect(announcedByKey).toEqual(announcedByButton);
    await press('n');
    await press('c');
    expect(called()).toEqual(['m1', 'm1', 'm2']);
  });

  it('does nothing while the call is out, as the disabled button does', async () => {
    let answer;
    window.API.sendAnnouncement = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    await open(waiting());
    await press('c');
    expect(button(nextCard(), /Calling/).disabled).toBe(true);
    await press('c');
    expect(window.API.sendAnnouncement).toHaveBeenCalledTimes(1);
    await act(async () => { answer({ applied: true, pending: true, key: 'k', id: 'ann-1', settled: Promise.resolve({ id: 'ann-1' }) }); });
  });

  it('asks the same question for a draw still hidden from the public', async () => {
    const comps = [{ id: 'c1', name: 'Cup', status: 'draw-ready', drawHidden: true }];
    const prev = window.confirmDialog;
    window.confirmDialog = vi.fn().mockResolvedValue(false);
    try {
      await open(waiting(), { comps, tournament: { competitions: comps } });
      await pointerTap(button(nextCard(), /Call/));
      await press('c');
      const [byButton, byKey] = window.confirmDialog.mock.calls;
      expect(byKey[0].title).toBe('Call to court?');
      expect(byKey).toEqual(byButton);
      expect(window.API.sendAnnouncement).not.toHaveBeenCalled();
    } finally { window.confirmDialog = prev; }
  });

  it('is neither drawn nor listed where the page cannot call', async () => {
    delete window.API.sendAnnouncement;
    await open(waiting());
    expect(keysDrawnOn(nextCard())).toEqual([['R', 'R']]);
    expect(keyLine().textContent).toBe('NPnext/previous match;Rstart');
  });
});

describe('R', () => {
  it('starts the Next match at once with nothing running, and the highlighted one once moved', async () => {
    await open(waiting());
    await press('n');
    await press('r');
    expect(ask()).toBeNull();
    expect(starts()).toEqual(['m2']);
    expect(c.editorMatch()).toBe('m2');
  });

  it('asks before it sends a running bout back, then does it', async () => {
    await open(running());
    await press('r');
    expect(ask().textContent).toContain('Start Shiro m2 vs Aka m2?');
    // The question covers the console, so the keys are quiet under it.
    await press('n');
    expect(framedId()).toEqual(['m2']);
    expect(window.API.revertMatchToQueue).not.toHaveBeenCalled();
    await act(async () => { button(ask(), 'Send back and start').click(); });
    await settle();
    expect(window.API.revertMatchToQueue.mock.calls.map((call) => call[1])).toEqual(['m1']);
    expect(starts()).toEqual(['m2']);
  });

  it('shows the refusal the button shows, on the match it is about', async () => {
    window.API.checkStart = vi.fn(async () => ({ refused: new Error('Aka m3 is fighting now on Shiaijo B. Finish that match first.') }));
    await open(running());
    await press('n');
    await press('r');
    expect(within(rowOf('m3')).getByRole('alert').textContent).toBe('Aka m3 is fighting now on Shiaijo B. Finish that match first.');
    expect(ask()).toBeNull();
    expect(window.API.revertMatchToQueue).not.toHaveBeenCalled();
    expect(starts()).toEqual([]);
  });

  it("switches the console to the match's competition only once the start has gone out", async () => {
    const team = { compId: 'c2', compName: 'Teams', sideA: courtSide('x', 'Aka m2'), sideB: courtSide('y', 'Shiro m2') };
    const rows = [courtMatch('m1', 'running', { modifiedAt: 1000 }), courtMatch('m2', 'scheduled', team), courtMatch('m3', 'scheduled')];
    await open(rows, { comps: [{ id: 'c1', name: 'Cup' }, { id: 'c2', name: 'Teams' }] });
    const shown = () => q('select[aria-label="Select competition to officiate"]').value;
    await press('r');
    expect(ask()).toBeTruthy();
    expect(shown()).toBe('c1');
    await act(async () => { button(ask(), 'Keep it running').click(); });
    expect(shown()).toBe('c1');
    await press('r');
    await act(async () => { button(ask(), 'Send back and start').click(); });
    await settle();
    expect(starts()).toEqual(['m2']);
    expect(shown()).toBe('c2');
  });
});

describe('the key line', () => {
  it('sits under the Queue heading, out of the way of screen readers', async () => {
    await open(waiting());
    expect(keyLine().textContent).toBe('NPnext/previous match;Ccall;Rstart');
    expect(keyLine().closest('[aria-hidden="true"]')).toBeTruthy();
    expect(q('.shiaijo-queue__head').nextElementSibling.contains(keyLine())).toBe(true);
    expect(q('.keys-off')).toBeNull();
  });

  it('says why the keys are off while a button holds the focus, keeping the room of both lines', async () => {
    await open(waiting());
    act(() => button(nextCard(), /Call/).focus());
    expect(keyLine().textContent).toBe(PAUSED);
    // The drawn keys fade but stay, so the buttons keep their size.
    expect(q('.shiaijo__queue').classList.contains('keys-off')).toBe(true);
    expect(keysDrawnOn(nextCard())).toEqual([['R', 'R'], ['C', 'C']]);
    // The two lines share one place: the words not shown are laid out hidden, so
    // the button just pressed does not move when they differ in height.
    const spare = keyLine().parentElement.querySelector('.holds-space');
    expect(spare.textContent).toBe('NPnext/previous match;Ccall;Rstart');
    act(() => document.activeElement.blur());
    expect(keyLine().textContent).toBe('NPnext/previous match;Ccall;Rstart');
    expect(keyLine().parentElement.querySelector('.holds-space').textContent).toBe(PAUSED);
  });

  it('hides both wordings, keeps its room and fades the drawn keys while an inline question is open', async () => {
    await open(waiting());
    const prompt = document.createElement('form');
    prompt.className = 'decision-prompt';
    document.body.appendChild(prompt);
    try {
      await act(async () => {});
      expect(keyLine()).toBeNull();
      const slot = q('.queue-keys .hint-slot');
      const hidden = [...slot.querySelectorAll('.queue-shortcut-hint.holds-space')];
      expect(hidden.map((el) => el.textContent)).toEqual(['NPnext/previous match;Ccall;Rstart', PAUSED]);
      expect(q('.shiaijo__queue').classList.contains('keys-off')).toBe(true);
      expect(keysDrawnOn(nextCard())).toEqual([['R', 'R'], ['C', 'C']]);
      // Layer open wins over a focused control.
      act(() => button(nextCard(), /Call/).focus());
      expect(keyLine()).toBeNull();
      expect(q('.shiaijo__queue').classList.contains('keys-off')).toBe(true);
      act(() => document.activeElement.blur());
      prompt.remove();
      await act(async () => {});
      expect(keyLine().textContent).toBe('NPnext/previous match;Ccall;Rstart');
      expect(q('.shiaijo__queue').classList.contains('keys-off')).toBe(false);
    } finally {
      prompt.remove();
    }
  });

  it('on a view-only console lists N and P alone, and C and R neither show nor act', async () => {
    control = ELSEWHERE;
    await open(waiting());
    await settle(200);
    expect(keyLine().textContent).toBe('NPnext/previous match');
    expect(q('.queue-keys').classList.contains('queue-keys--view')).toBe(true);
    expect(framed()).toEqual([nextCard()]);
    expect(q('.btn .keycap')).toBeNull();
    expect(q('[aria-keyshortcuts]')).toBeNull();
    await press('n');
    expect(framedId()).toEqual(['m2']);
    await press('c');
    await press('r');
    expect(called()).toEqual([]);
    expect(starts()).toEqual([]);
  });

  it('goes with the queue when it is hidden, and no key acts', async () => {
    await open(waiting());
    await act(async () => { c.utils.getByTestId('shiaijo-queue-hide').click(); });
    act(() => document.activeElement.blur());
    expect(keyLine()).toBeNull();
    for (const key of ['n', 'c', 'r']) await press(key);
    expect(scrolled).toEqual([]);
    expect(called()).toEqual([]);
    expect(starts()).toEqual([]);
    await act(async () => { c.utils.getByTestId('shiaijo-queue-show').click(); });
    expect(framed()).toEqual([nextCard()]);
  });
});

describe('on a touch screen', () => {
  it('there is no key line, and the frame appears only once N or P is pressed', async () => {
    touchScreen();
    await open(waiting());
    expect(keyLine()).toBeNull();
    expect(framed()).toEqual([]);
    await press('n');
    expect(framed()).toEqual([rowOf('m2')]);
    expect(scrolled.map(([el]) => el)).toEqual([rowOf('m2')]);
    expect(keyLine()).toBeNull();
  });
});

describe('the letter-key switch on the console', () => {
  const theSwitch = () => within(q('.shiaijo__queue')).getByRole('checkbox', { name: 'Keyboard letter shortcuts' });
  const flip = async () => { await act(async () => { fireEvent.click(theSwitch()); }); await settle(); };

  it('turned off, no match is marked, no key is drawn or listed and C calls nobody, until it is turned on', async () => {
    await open(waiting());
    await flip();
    expect(theSwitch().checked).toBe(false);
    expect(framed()).toEqual([]);
    expect(c.utils.container.querySelectorAll('.btn .keycap')).toHaveLength(0);
    expect(c.utils.container.querySelector('[aria-keyshortcuts]')).toBeNull();
    expect(keyLine()).toBeNull();
    await press('n');
    await press('c');
    await press('r');
    expect(called()).toEqual([]);
    expect(starts()).toEqual([]);

    await flip();
    expect(framed()).toEqual([nextCard()]);
    expect(keysDrawnOn(nextCard())).toEqual([['R', 'R'], ['C', 'C']]);
    expect(keyLine()).toBeTruthy();
  });

  it('is on a touch screen too, where no key is drawn or listed', async () => {
    touchScreen();
    await open(waiting());
    expect(theSwitch().checked).toBe(true);
    expect(keyLine()).toBeNull();
  });
});
