// The court console's key map and where N and P take the highlight. The listener
// is pinned in render/admin_shiaijo_keys_hook.render.test.jsx.
import { describe, it, expect } from 'vitest';
import { keyAction, highlightedMatch, moveHighlight, OPEN_LAYER } from '../admin_shiaijo_keys.jsx';
import { getValidPointKeys } from '../admin_scoring_shared.jsx';
import { modules, readCode, readFamilyCode } from './helpers/source.js';

const press = (key, more = {}) => keyAction({ key, ...more });

describe('keyAction', () => {
  it.each([
    ['n', 'next'], ['N', 'next'],
    ['p', 'previous'], ['P', 'previous'],
    ['c', 'call'], ['C', 'call'],
    ['r', 'start'], ['R', 'start'],
  ])('%s is %s', (key, action) => {
    expect(press(key)).toBe(action);
  });

  it('reads Shift as the plain key', () => {
    expect(press('N', { shiftKey: true })).toBe('next');
  });

  it.each(['ctrlKey', 'metaKey', 'altKey'])('leaves every key alone while %s is held', (modifier) => {
    for (const key of ['n', 'p', 'c', 'r']) expect(press(key, { [modifier]: true }), key).toBeNull();
  });

  it('calls and starts once however long the key is held, and keeps moving', () => {
    for (const key of ['c', 'C', 'r', 'R']) expect(press(key, { repeat: true }), key).toBeNull();
    expect(press('n', { repeat: true })).toBe('next');
    expect(press('p', { repeat: true })).toBe('previous');
  });

  it('answers nothing for a key it does not know', () => {
    for (const key of ['q', '1', ' ', 'Enter', 'Escape', 'ArrowDown', 'Tab', 'Process', '', undefined]) {
      expect(press(key), String(key)).toBeNull();
    }
  });
});

describe('the console keys and the score editors', () => {
  // The keys an editor's listener compares: `ev.key === "Enter"`, `k === "x"`,
  // `case "a":`, plus the point letters.
  const EDITORS = {
    individual: readCode('admin_scoring_individual.jsx'),
    'team and kachinuki': readFamilyCode('admin_scoring_team.jsx'),
    engi: readCode('admin_scoring_engi.jsx'),
    shared: readCode('admin_scoring_shared.jsx'),
  };
  const keysOf = (src) => [...src.matchAll(/(?:\.key|\bk) === "([^"]+)"|\bcase "([^"]+)":/g)].map((m) => m[1] || m[2]);

  it('finds the editors\' own keys', () => {
    expect(keysOf(EDITORS.individual)).toEqual(expect.arrayContaining(['ArrowLeft', 'ArrowRight', 'Enter', 'x', 'X']));
    expect(keysOf(EDITORS['team and kachinuki'])).toEqual(expect.arrayContaining(['Escape', 'ArrowLeft', 'ArrowRight']));
    expect(keysOf(EDITORS.engi)).toEqual(expect.arrayContaining(['a', 'A', 's', 'S', 'Backspace', 'Delete', 'Enter']));
  });

  it.each(Object.entries(EDITORS))('share no key with the %s editor', (_name, src) => {
    expect(keysOf(src).filter((key) => press(key) !== null)).toEqual([]);
  });

  it('share no key with a point letter, naginata included', () => {
    const letters = [...getValidPointKeys(false), ...getValidPointKeys(true)];
    expect(letters.length).toBeGreaterThan(0);
    expect(letters.filter((key) => press(key) !== null)).toEqual([]);
  });
});

const match = (id, more = {}) => ({
  id, compId: 'c1', status: 'scheduled', sideA: { id: `${id}a`, name: `${id} Aka` }, sideB: { id: `${id}b`, name: `${id} Shiro` }, ...more,
});
const barred = (id) => match(id, { ineligibleSides: { a: 'kiken-injury' } });
const undecided = (id) => match(id, { sideA: { name: 'Winner of r1-m0' } });

describe('moveHighlight', () => {
  const three = [match('m1'), match('m2'), match('m3')];

  it('goes down and back up one match at a time', () => {
    expect(moveHighlight(three, 'c1:m1', 1)).toBe('c1:m2');
    expect(moveHighlight(three, 'c1:m2', 1)).toBe('c1:m3');
    expect(moveHighlight(three, 'c1:m3', -1)).toBe('c1:m2');
  });

  it('stops at each end', () => {
    expect(moveHighlight(three, 'c1:m1', -1)).toBe('c1:m1');
    expect(moveHighlight(three, 'c1:m3', 1)).toBe('c1:m3');
  });

  it('passes over a barred and an undecided match, both ways', () => {
    const list = [match('m1'), barred('m2'), undecided('m3'), match('m4'), barred('m5')];
    expect(moveHighlight(list, 'c1:m1', 1)).toBe('c1:m4');
    expect(moveHighlight(list, 'c1:m4', -1)).toBe('c1:m1');
    expect(moveHighlight(list, 'c1:m4', 1), 'only a barred match is below').toBe('c1:m4');
  });

  it('starts from the first match when none is chosen, or the chosen one has gone', () => {
    expect(moveHighlight(three, null, 1)).toBe('c1:m2');
    expect(moveHighlight(three, 'c1:gone', 1)).toBe('c1:m2');
  });

  it('tells two competitions\' matches with one id apart', () => {
    const list = [match('m1'), match('m1', { compId: 'c2' }), match('m2')];
    expect(moveHighlight(list, 'c1:m1', 1)).toBe('c2:m1');
    expect(moveHighlight(list, 'c2:m1', 1)).toBe('c1:m2');
  });

  it('has nowhere to go when no match can be fought', () => {
    expect(moveHighlight([], null, 1)).toBeNull();
    expect(moveHighlight([barred('m1'), undecided('m2')], null, 1)).toBeNull();
  });
});

describe('highlightedMatch', () => {
  it('is the chosen match, else the first that can be fought', () => {
    const list = [barred('m1'), match('m2'), match('m3')];
    expect(highlightedMatch(list, 'c1:m3').id).toBe('m3');
    expect(highlightedMatch(list, null).id).toBe('m2');
    expect(highlightedMatch(list, 'c1:m1').id, 'barred since it was chosen').toBe('m2');
    expect(highlightedMatch([barred('m1')], 'c1:m1')).toBeNull();
  });
});

describe('OPEN_LAYER', () => {
  // A class renamed in its own module would leave the keys on under that layer.
  it('names only classes a module still draws', () => {
    const source = modules().filter((f) => f !== 'admin_shiaijo_keys.jsx').map(readCode).join('\n');
    const classes = [...OPEN_LAYER.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    expect(classes).toHaveLength(4);
    expect(classes.filter((c) => !new RegExp(`["' ]${c}["' ]`).test(source))).toEqual([]);
  });
});
