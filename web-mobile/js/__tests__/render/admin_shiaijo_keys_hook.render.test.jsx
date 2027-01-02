// useConsoleKeys: the court console's one key listener, the highlight it holds
// and when it stays quiet.
import React from 'react';
import { render, act, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

let useConsoleKeys;

beforeAll(async () => {
  await import('../../admin_helpers.jsx');
  await import('../../ui.jsx');
  ({ useConsoleKeys } = await import('../../admin_shiaijo_keys.jsx'));
});

const strays = [];
afterEach(() => {
  cleanup();
  strays.splice(0).forEach((el) => el.remove());
  vi.restoreAllMocks();
});

const match = (id, more = {}) => ({
  id, compId: 'c1', status: 'scheduled', sideA: { id: `${id}a`, name: `${id} Aka` }, sideB: { id: `${id}b`, name: `${id} Shiro` }, ...more,
});
const QUEUE = [match('m1'), match('m2'), match('m3')];

function Console({ children, ...props }) {
  const keys = useConsoleKeys({ matches: QUEUE, queueShown: true, canWrite: true, ...props });
  return (
    <div>
      <output data-testid="keys">{JSON.stringify(keys)}</output>
      <button type="button">A button</button>
      <a href="#x">A link</a>
      <input aria-label="A field" />
      <p>Empty part</p>
      {children}
    </div>
  );
}

function open(props = {}) {
  const onCall = vi.fn();
  const onStart = vi.fn();
  const all = { onCall, onStart, ...props };
  const view = render(<Console {...all} />);
  return {
    ...view, onCall, onStart,
    update: (more) => view.rerender(<Console {...Object.assign(all, more)} />),
    keys: () => JSON.parse(view.getByTestId('keys').textContent),
  };
}
// Answers whether the browser's own action for the key was left alone.
const press = (key, more = {}, target = document.body) => fireEvent.keyDown(target, { key, ...more });

describe('the highlight', () => {
  it('starts on the Next match and follows N and P', () => {
    const c = open();
    expect(c.keys()).toMatchObject({ highlightKey: 'c1:m1', keysOff: false, layerOpen: false, presses: 0 });
    press('n');
    press('N');
    expect(c.keys().highlightKey).toBe('c1:m3');
    press('p');
    expect(c.keys()).toMatchObject({ highlightKey: 'c1:m2', keysOff: false, layerOpen: false, presses: 3 });
  });

  it('counts a press at the end of the list, so the match is still scrolled to', () => {
    const c = open();
    press('p');
    expect(c.keys()).toMatchObject({ highlightKey: 'c1:m1', keysOff: false, layerOpen: false, presses: 1 });
  });

  it('stays on its match when the queue changes round it', () => {
    const c = open();
    press('n');
    c.update({ matches: [match('m0'), match('m3'), match('m1'), match('m2')] });
    expect(c.keys()).toMatchObject({ highlightKey: 'c1:m2', presses: 1 });
  });

  it('goes back to Next when its match leaves, and stays there when the match returns', () => {
    const c = open();
    press('n');
    c.update({ matches: [match('m1'), match('m3')] });
    expect(c.keys().highlightKey).toBe('c1:m1');
    c.update({ matches: QUEUE });
    expect(c.keys().highlightKey).toBe('c1:m1');
  });

  it('goes back to Next when a competitor of its match is barred', () => {
    const c = open();
    press('n');
    c.update({ matches: [match('m1'), match('m2', { ineligibleSides: { b: 'fusenpai' } }), match('m3')] });
    expect(c.keys().highlightKey).toBe('c1:m1');
  });

  it('is on nothing, and no key acts, when no match can be fought', () => {
    const c = open({ matches: [] });
    ['n', 'p', 'c', 'r'].forEach((key) => expect(press(key), key).toBe(true));
    expect(c.keys()).toMatchObject({ highlightKey: null, keysOff: false, layerOpen: false, presses: 0 });
    expect(c.onCall).not.toHaveBeenCalled();
    expect(c.onStart).not.toHaveBeenCalled();
  });
});

describe('C and R', () => {
  it('act on the highlighted match, with the key event the tap guard reads', () => {
    const c = open();
    expect(press('c'), 'the key is used up').toBe(false);
    expect(c.onCall).toHaveBeenCalledTimes(1);
    expect(c.onCall.mock.calls[0][0].id).toBe('m1');
    expect(c.onCall.mock.calls[0][1]).toMatchObject({ type: 'keydown', key: 'c', detail: 0 });
    press('n');
    press('R');
    expect(c.onStart).toHaveBeenCalledTimes(1);
    expect(c.onStart.mock.calls[0][0].id).toBe('m2');
    expect(c.onStart.mock.calls[0][1]).toMatchObject({ type: 'keydown', key: 'R', detail: 0 });
  });

  it('act once while the key is held', () => {
    const c = open();
    press('c');
    press('c', { repeat: true });
    press('r');
    press('r', { repeat: true });
    expect(c.onCall).toHaveBeenCalledTimes(1);
    expect(c.onStart).toHaveBeenCalledTimes(1);
  });

  it('do nothing on a view-only console, where N and P still move', () => {
    const c = open({ canWrite: false });
    expect(press('c')).toBe(true);
    expect(press('r')).toBe(true);
    press('n');
    expect(c.onCall).not.toHaveBeenCalled();
    expect(c.onStart).not.toHaveBeenCalled();
    expect(c.keys().highlightKey).toBe('c1:m2');
  });

  it('leave the call alone when this page cannot make one', () => {
    open({ onCall: null });
    expect(press('c')).toBe(true);
  });
});

// Presses all four keys and says that none of them did anything.
function expectQuiet(c, target) {
  const before = c.keys();
  ['n', 'p', 'c', 'r'].forEach((key) => expect(press(key, {}, target), key).toBe(true));
  expect(c.keys()).toEqual(before);
  expect(c.onCall).not.toHaveBeenCalled();
  expect(c.onStart).not.toHaveBeenCalled();
}

describe('the keys are quiet', () => {
  it('while the queue is hidden', () => {
    expectQuiet(open({ queueShown: false }));
  });

  it.each(['button', 'a', 'input'])('while the focus is on a %s', (tag) => {
    const c = open();
    const el = c.container.querySelector(tag);
    act(() => el.focus());
    expect(c.keys().keysOff).toBe(true);
    expectQuiet(c, el);
  });

  it.each([
    ['a dialog, or the lineup panel', '<div role="dialog" aria-modal="true"></div>'],
    ['the court picker\'s list', '<div class="court-popover" role="listbox"></div>'],
    ['the score editor\'s decision question', '<form class="decision-prompt"></form>'],
    ['the score editor\'s correction reason', '<div class="reason-prompt"></div>'],
    ['a glossary explanation', '<span class="tw-tooltip tw-tooltip--open" role="tooltip"></span>'],
  ])('under %s, and work again once it closes', (_name, html) => {
    const c = open();
    const layer = document.createElement('div');
    layer.innerHTML = html;
    document.body.appendChild(layer);
    strays.push(layer);
    expectQuiet(c);
    layer.remove();
    press('c');
    expect(c.onCall).toHaveBeenCalledTimes(1);
  });

  it('but not beside the inline score editor or a closed explanation', () => {
    const c = open({ children: <><div className="editor-modal" /><span className="tw-tooltip" role="tooltip" /></> });
    press('c');
    expect(c.onCall).toHaveBeenCalledTimes(1);
  });
});

describe('keysOff', () => {
  it('ends when the focus leaves the control', () => {
    const c = open();
    const button = c.container.querySelector('button');
    act(() => button.focus());
    act(() => button.blur());
    expect(c.keys().keysOff).toBe(false);
  });

  it('stays while the focus goes from one control to another', () => {
    const c = open();
    act(() => c.container.querySelector('button').focus());
    act(() => c.container.querySelector('input').focus());
    expect(c.keys().keysOff).toBe(true);
  });

  // The control is taken out by a render, and the browser sends no focus event.
  it('is read again after a render that removes the focused control', () => {
    const c = open({ children: <button type="button" id="gone">Undo call</button> });
    act(() => document.getElementById('gone').focus());
    expect(c.keys().keysOff).toBe(true);
    c.update({ children: null });
    expect(document.activeElement).toBe(document.body);
    expect(c.keys().keysOff).toBe(false);
  });

  // The same with no render of the console: the line tells the operator to click
  // an empty part of the page.
  it('is read again by a click on an empty part of the page', () => {
    const c = open();
    const stray = document.createElement('button');
    document.body.appendChild(stray);
    act(() => stray.focus());
    expect(c.keys().keysOff).toBe(true);
    const silence = (ev) => ev.stopImmediatePropagation();
    window.addEventListener('focusout', silence, true);
    stray.remove();
    window.removeEventListener('focusout', silence, true);
    expect(c.keys().keysOff, 'nothing told the console').toBe(true);
    fireEvent.click(c.getByText('Empty part'));
    expect(c.keys().keysOff).toBe(false);
  });
});

describe('layerOpen', () => {
  it('reports a layer opening and closing with no console render and no focus event', async () => {
    const c = open();
    expect(c.keys().layerOpen).toBe(false);
    const prompt = document.createElement('form');
    prompt.className = 'decision-prompt';
    document.body.appendChild(prompt);
    strays.push(prompt);
    await act(async () => {});
    expect(c.keys().layerOpen).toBe(true);
    prompt.remove();
    await act(async () => {});
    expect(c.keys().layerOpen).toBe(false);
  });

  it('reports a class or aria-modal change on an existing element', async () => {
    const c = open();
    const tip = document.createElement('span');
    tip.className = 'tw-tooltip';
    document.body.appendChild(tip);
    strays.push(tip);
    await act(async () => {});
    expect(c.keys().layerOpen).toBe(false);
    tip.classList.add('tw-tooltip--open');
    await act(async () => {});
    expect(c.keys().layerOpen).toBe(true);
    tip.classList.remove('tw-tooltip--open');
    await act(async () => {});
    expect(c.keys().layerOpen).toBe(false);
    tip.setAttribute('aria-modal', 'true');
    await act(async () => {});
    expect(c.keys().layerOpen).toBe(true);
    tip.removeAttribute('aria-modal');
    await act(async () => {});
    expect(c.keys().layerOpen).toBe(false);
  });

  it('does not re-render on unrelated DOM mutations and stops observing on unmount', async () => {
    const rendered = vi.fn();
    function Counted() {
      rendered();
      useConsoleKeys({ matches: QUEUE, queueShown: true, canWrite: true, onCall: vi.fn(), onStart: vi.fn() });
      return null;
    }
    const view = render(<Counted />);
    const afterMount = rendered.mock.calls.length;
    const plain = document.createElement('div');
    plain.className = 'plain';
    document.body.appendChild(plain);
    strays.push(plain);
    await act(async () => {});
    expect(rendered).toHaveBeenCalledTimes(afterMount);
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
    view.unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
    const prompt = document.createElement('form');
    prompt.className = 'decision-prompt';
    document.body.appendChild(prompt);
    strays.push(prompt);
    await act(async () => {});
    expect(rendered).toHaveBeenCalledTimes(afterMount);
  });
});

describe('the listener', () => {
  it('is added once, reads the latest queue and handlers, and goes with the console', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const keydowns = (spy) => spy.mock.calls.filter(([type]) => type === 'keydown');
    const c = open();
    const later = vi.fn();
    c.update({ matches: [match('m9')], onCall: later });
    press('c');
    expect(later.mock.calls[0][0].id).toBe('m9');
    expect(c.onCall).not.toHaveBeenCalled();
    expect(keydowns(add)).toHaveLength(1);
    expect(keydowns(remove)).toHaveLength(0);
    c.unmount();
    expect(keydowns(remove)).toHaveLength(1);
    expect(keydowns(remove)[0][1]).toBe(keydowns(add)[0][1]);
    press('c');
    expect(later).toHaveBeenCalledTimes(1);
  });
});
