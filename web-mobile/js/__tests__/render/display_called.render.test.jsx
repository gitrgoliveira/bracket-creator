// Called on the hall screens (mp-pk7t, spec FR9): the TV board of a shiaijo and
// the lobby screen mark a match that was called to its shiaijo and has not
// started. The test for it and the drawing of the mark are called_mark.jsx's;
// these pin WHERE each board puts it, and that it is never between the two
// sides. The TV board's lists draw a yellow box (.tvd-called) instead.
import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { TvDisplay, LobbyDisplay } from '../../display.jsx';

const NAMES = ['Aoki', 'Endo', 'Sato', 'Ito', 'Mori', 'Kato', 'Ueda', 'Ono'];
const side = (i) => ({ id: `p${i}`, name: NAMES[i] });

// One match between competitors a and b, with their call when `called`.
function match(id, a, b, { called = false, court = 'A', ...rest } = {}) {
  return {
    id, court, status: 'scheduled', sideA: side(a), sideB: side(b), ipponsA: [], ipponsB: [],
    ...(called ? { call: { on: true, at: 1000, court, sideAId: `p${a}`, sideBId: `p${b}` } } : {}),
    ...rest,
  };
}

const RUNNING = { status: 'running' };
const CALLED = { called: true };
const BARRED = { called: true, ineligibleSides: { b: 'kiken-voluntary' } };

function comp(poolMatches, over = {}) {
  return {
    id: 'c1', name: 'Kendo Cup', kind: 'individual', teamSize: 0, format: 'mixed',
    withZekkenName: false, poolMatches, bracket: { rounds: [] }, ...over,
  };
}
const teamComp = (poolMatches, over = {}) => comp(poolMatches, { kind: 'team', teamSize: 3, name: 'Team Cup', ...over });

const tv = (...competitions) => <TvDisplay court="A" tournament={{ name: 'Cup' }} competitions={competitions} connected />;
const lobby = (...competitions) => <LobbyDisplay tournament={{ name: 'Cup', courts: ['A'] }} competitions={competitions} />;

const marks = (root) => [...root.querySelectorAll('[data-testid="called-mark"]')];
const boxes = (root) => [...root.querySelectorAll('.tvd-called')];
const rows = (root) => [...root.querySelectorAll('.tvd-indiv-row')];
const rowOf = (root, name) => rows(root).find((r) => r.textContent.includes(name));
const cellOf = (root, name) => [...root.querySelectorAll('.lobby-cell')].find((c) => c.textContent.includes(name));
// The right-hand group of the board's top line: [mark,] competition name, dot.
const topLine = (root) => root.querySelector('[data-testid="display-link-dot"]').parentElement;
const nextWord = (root) => [...root.querySelectorAll('span')].find((s) => s.textContent === 'Next');

// A team board holds the mark's room without showing it (.holds-space).
function expectNothingCalled(root) {
  expect(marks(root)).toEqual([]);
  const shown = root.cloneNode(true);
  shown.querySelectorAll('.called-mark.holds-space').forEach((el) => el.remove());
  expect(shown.innerHTML).not.toMatch(/called|lobby-meta|--warn/);
}

// The mark never sits in the shared centre cell, on any board.
function expectCentresClean(root) {
  const centres = [...root.querySelectorAll('.msb-vs, [data-testid="lobby-team-centre"]')];
  expect(centres.length).toBeGreaterThan(0);
  for (const c of centres) expect(c.textContent).toBe('vs');
}

describe('TV board, individual rows', () => {
  const board = (second, third = {}) => tv(comp([
    match('Pool A-0', 0, 1, RUNNING), match('Pool A-1', 2, 3, second), match('Pool A-2', 4, 5, third),
  ]));

  it('boxes a called row, at full strength and with no word', () => {
    const { container } = render(board(CALLED));
    const row = rowOf(container, 'Sato');
    expect(boxes(container)).toEqual([row]);
    expect(row.classList.contains('tvd-called--pair')).toBe(false);
    expect(marks(container)).toEqual([]);
    expect(row.style.opacity).toBe('1');
    expect(row.style.background).toBe('');
    expectCentresClean(container);
  });

  it('leaves the other rows as they are: a waiting row stays faded', () => {
    const { container } = render(board(CALLED));
    const row = rowOf(container, 'Mori');
    expect(row.className).toBe('tvd-indiv-row');
    expect(row.style.opacity).toBe('0.78');
  });

  it('boxes a called match that stands first because nothing is running', () => {
    const { container } = render(tv(comp([match('Pool A-0', 0, 1, CALLED), match('Pool A-1', 2, 3)])));
    const now = container.querySelector('[data-testid="tvd-indiv-row-now"]');
    expect(boxes(container)).toEqual([now]);
    // The box stands in place of the current row's tint.
    expect(now.style.background).toBe('');
  });

  it('boxes a called knockout match that stands first', () => {
    const { container } = render(tv(comp([], { bracket: { rounds: [[match('r1-m0', 0, 1, CALLED)]] } })));
    expect(boxes(container)).toEqual([rowOf(container, 'Aoki')]);
  });

  it('draws no box on a match with a barred competitor', () => {
    const { container } = render(board(BARRED));
    expectNothingCalled(container);
    expect(rowOf(container, 'Sato').style.opacity).toBe('0.78');
  });

  it('draws the same board with no call and with a call that has ended', () => {
    const { container } = render(board());
    expectNothingCalled(container);
    const ended = render(board({ call: { on: false, at: 1000, court: 'A', sideAId: 'p2', sideBId: 'p3' } }));
    expect(ended.container.innerHTML).toBe(container.innerHTML);
  });

  it('appears when the call arrives and goes when the match starts', () => {
    const { container, rerender } = render(board());
    rerender(board(CALLED));
    expect(boxes(container)).toHaveLength(1);
    // The page keeps the call until the server's copy arrives without it.
    rerender(tv(comp([
      match('Pool A-0', 0, 1, { status: 'completed' }),
      match('Pool A-1', 2, 3, { ...CALLED, ...RUNNING }), match('Pool A-2', 4, 5),
    ])));
    expectNothingCalled(container);
  });
});

describe('TV board, the Up next strip', () => {
  const board = (first, second = {}) => tv(comp([
    match('Pool A-0', 0, 1, { ...RUNNING, queuePosition: 1 }),
    match('Pool B-0', 2, 3, { queuePosition: 2, ...first }),
    match('Pool B-1', 4, 5, { queuePosition: 3, ...second }),
  ]));
  const bouts = (root) => [...root.querySelectorAll('[data-testid="tvd-next-bout"]')];

  it('boxes the called pair, and no other', () => {
    const { container } = render(board({}, CALLED));
    const calledBout = bouts(container)[1];
    expect(boxes(container)).toEqual([calledBout]);
    expect(calledBout.classList.contains('tvd-called--pair')).toBe(true);
    expect(marks(container)).toEqual([]);
  });

  it('is unchanged with nothing called', () => {
    const { container } = render(board({}));
    expect(bouts(container)).toHaveLength(2);
    expectNothingCalled(container);
  });

  it('draws no box for a barred pair, which the strip leaves out', () => {
    const { container } = render(board(BARRED));
    expect(bouts(container)).toHaveLength(1);
    expectNothingCalled(container);
  });

  it('leaves a called bout moved to another shiaijo off this board altogether', () => {
    const { container } = render(board({}, { ...CALLED, court: 'B' }));
    expect(bouts(container)).toHaveLength(1);
    expect(container.textContent).not.toContain('Mori');
    expectNothingCalled(container);
  });

  it('does not list or box a called bout that sits 4th or later in the next pool', () => {
    const { container } = render(tv(comp([
      match('Pool A-0', 0, 1, { ...RUNNING, queuePosition: 1 }),
      match('Pool B-0', 2, 3, { queuePosition: 2 }),
      match('Pool B-1', 4, 5, { queuePosition: 3 }),
      match('Pool B-2', 2, 4, { queuePosition: 4 }),
      match('Pool B-3', 6, 7, { queuePosition: 5, ...CALLED }),
    ])));
    expect(bouts(container)).toHaveLength(3);
    expect(container.textContent).not.toContain('Ueda');
    expect(boxes(container)).toEqual([]);
    expectNothingCalled(container);
  });
});

describe('TV board, the Next line', () => {
  // A second competition's match is next on the shiaijo, so it is in the Next
  // line and not among the rows above it.
  const next = (opts) => comp([match('Pool A-0', 6, 7, { queuePosition: 2, ...opts })], { id: 'c2', name: 'Veterans', format: 'league' });
  const boards = [
    ['individual', (opts) => tv(comp([match('Pool A-0', 0, 1, { ...RUNNING, queuePosition: 1 })], { format: 'league' }), next(opts))],
    ['team', (opts) => tv(teamComp([match('Pool A-0', 0, 1, { ...RUNNING, queuePosition: 1 })]), next(opts))],
  ];

  it.each(boards)('%s board: the pair is boxed, with no word', (_name, board) => {
    const { container } = render(board(CALLED));
    expect(marks(container)).toEqual([]);
    expect(boxes(container)).toHaveLength(1);
    expect(boxes(container)[0].classList.contains('tvd-called--pair')).toBe(true);
    expect(nextWord(container).parentElement.contains(boxes(container)[0])).toBe(true);
    expect(boxes(container)[0].textContent).toContain('Ueda');
  });

  it.each(boards)('%s board: unchanged with nothing called', (_name, board) => {
    const { container } = render(board({}));
    expect(nextWord(container)).toBeTruthy();
    expectNothingCalled(container);
  });

  it.each(boards)('%s board: no box for a barred match', (_name, board) => {
    const { container } = render(board(BARRED));
    expectNothingCalled(container);
  });
});

describe('TV board, a team match that fills it', () => {
  const board = (first, second = {}) => tv(teamComp([
    match('Pool A-0', 0, 1, first), match('Pool A-1', 2, 3, second),
  ]));

  it('puts the mark in the top line, left of the competition and pool name, and nowhere else', () => {
    const { container } = render(board(CALLED));
    expect(marks(container)).toHaveLength(1);
    const group = topLine(container);
    expect(group.firstElementChild).toBe(marks(container)[0]);
    expect(group.children[1].textContent).toBe('Team Cup · Pool A');
    expect(boxes(container)).toEqual([]);
    expectCentresClean(container);
  });

  it('drops the mark and its room once the match runs', () => {
    const { container, rerender } = render(board(CALLED));
    rerender(board({ ...CALLED, ...RUNNING }));
    expectNothingCalled(container);
    expect(topLine(container).children).toHaveLength(2);
  });

  it('shows no mark in the top line when only the Next match is called', () => {
    const { container } = render(board({}, CALLED));
    expect(marks(container)).toEqual([]);
    expect(topLine(container).firstElementChild.classList.contains('holds-space')).toBe(true);
    expect(boxes(container)).toHaveLength(1);
  });

  it('shows both when both are called: the word on top, the Next pair boxed', () => {
    const { container } = render(board(CALLED, CALLED));
    expect(marks(container)).toEqual([topLine(container).firstElementChild]);
    expect(boxes(container)).toHaveLength(1);
  });

  // A long competition name must not wrap only when the call arrives.
  it("holds the mark's room with nothing called, so a call moves nothing", () => {
    const { container, rerender } = render(board({}));
    expectNothingCalled(container);
    const room = () => topLine(container).firstElementChild;
    expect(room().className).toBe('called-mark called-mark--tv holds-space');
    rerender(board(CALLED));
    expect(room().className).toBe('called-mark called-mark--tv');
    expect(topLine(container).children).toHaveLength(3);
  });

  it('does the same for a called representative bout of a pool', () => {
    const { container } = render(tv(teamComp([match('Pool A-DH-0', 0, 1, CALLED)])));
    expect(marks(container)).toHaveLength(1);
    expect(topLine(container).firstElementChild).toBe(marks(container)[0]);
  });
});

describe('lobby screen', () => {
  const board = (opts, over) => lobby(comp([
    match('Pool A-0', 0, 1, RUNNING), match('Pool A-1', 2, 3, opts), match('Pool A-2', 4, 5),
  ], over));

  it('starts the small line with the mark and gives the cell an amber border', () => {
    const { container } = render(board({ ...CALLED, scheduledAt: '10:30' }));
    const cell = cellOf(container, 'Sato');
    expect(marks(container)).toHaveLength(1);
    const line = cell.firstElementChild;
    expect(line.className).toBe('lobby-meta');
    expect(line.firstElementChild).toBe(marks(container)[0]);
    expect(marks(container)[0].className).toBe('called-mark called-mark--lobby');
    expect(line.querySelector('.lobby-meta__text').textContent).toContain('Kendo Cup, Pool A');
    expect(line.querySelector('.lobby-meta__text').textContent).toContain('10:30');
    expect(cell.style.border).toContain('var(--warn)');
    expectCentresClean(container);
  });

  it('shows the line for a called match with no pool, competition name or time to put in it', () => {
    const one = (opts) => lobby(comp([], { name: '', bracket: { rounds: [] }, poolMatches: [match('m', 0, 1, opts)] }));
    const plain = render(one({}));
    expect(cellOf(plain.container, 'Aoki').children).toHaveLength(1);
    plain.unmount();
    const { container } = render(one(CALLED));
    const line = cellOf(container, 'Aoki').firstElementChild;
    expect(line.children).toHaveLength(1);
    expect(line.firstElementChild).toBe(marks(container)[0]);
  });

  it('marks a called team match, away from its centre', () => {
    const { container } = render(lobby(teamComp([match('Pool A-0', 0, 1, CALLED)])));
    expect(cellOf(container, 'Aoki').firstElementChild.firstElementChild).toBe(marks(container)[0]);
    expectCentresClean(container);
  });

  it('gives a called match in the Now row the amber border, not the running navy', () => {
    const { container } = render(lobby(comp([match('Pool A-0', 0, 1, CALLED)])));
    expect(cellOf(container, 'Aoki').style.border).toContain('var(--warn)');
  });

  it('draws the same screen with no call and with a call that has ended, and leaves a barred match out', () => {
    const { container } = render(board({}));
    expectNothingCalled(container);
    const ended = render(board({ call: { on: false, at: 1000, court: 'A', sideAId: 'p2', sideBId: 'p3' } }));
    expect(ended.container.innerHTML).toBe(container.innerHTML);
    expectNothingCalled(render(board(BARRED)).container);
  });

  it('appears when the call arrives and goes when it is undone', () => {
    const { container, rerender } = render(board({}));
    rerender(board(CALLED));
    expect(marks(container)).toHaveLength(1);
    rerender(board({}));
    expectNothingCalled(container);
  });
});
