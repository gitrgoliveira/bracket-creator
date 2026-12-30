// The Called mark: the one test every screen asks (isMatchCalled), its form
// for a public screen, the one drawing, and the styles that go with it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isMatchCalled, isCalledInHall, CalledMark } from '../called_mark.jsx';
import { readStylesheet, readSource, cssBlock } from './helpers/source.js';

// The table the Go rule (CourtCall.stands, internal/state/court_call.go) is
// pinned by too.
const { cases } = JSON.parse(readFileSync(
  resolve(__dirname, '../../../internal/state/testdata/court_call_cases.json'), 'utf8'));

// The same match as a page holds it once api_serializers.jsx has read it: each
// side an object, an undecided one with an empty id.
function asPageMatch({ sideAId, sideBId, ...rest }) {
  return {
    ...rest,
    sideA: { id: sideAId || '', name: sideAId ? 'Tanaka' : '' },
    sideB: { id: sideBId || '', name: sideBId ? 'Suzuki' : '' },
  };
}

const CALLED = {
  status: 'scheduled', court: 'A', sideAId: 'p1', sideBId: 'p2',
  call: { on: true, at: 1000, court: 'A', sideAId: 'p1', sideBId: 'p2' },
};

describe('isMatchCalled (shared court_call_cases.json)', () => {
  it('reads a table that holds both answers', () => {
    expect(cases.some((c) => c.called)).toBe(true);
    expect(cases.some((c) => !c.called)).toBe(true);
  });

  it.each(cases.map((c) => [c.name, c]))('%s', (_name, c) => {
    expect(isMatchCalled(c.match)).toBe(c.called);
    expect(isMatchCalled(asPageMatch(c.match))).toBe(c.called);
  });

  it('answers false for no match, and for a call the server sent as null', () => {
    expect(isMatchCalled(null)).toBe(false);
    expect(isMatchCalled(undefined)).toBe(false);
    expect(isMatchCalled({ ...CALLED, call: null })).toBe(false);
  });

  it('still holds when a competitor is barred: the console keeps the mark and its undo', () => {
    expect(isMatchCalled({ ...CALLED, ineligibleSides: { a: 'kiken' } })).toBe(true);
  });
});

describe('isCalledInHall', () => {
  it('is the same answer for a match that can be fought', () => {
    for (const c of cases) expect(isCalledInHall(c.match)).toBe(c.called);
    expect(isCalledInHall(null)).toBe(false);
  });

  it('is false when either competitor is barred', () => {
    expect(isCalledInHall({ ...CALLED, ineligibleSides: { a: 'kiken' } })).toBe(false);
    expect(isCalledInHall({ ...CALLED, ineligibleSides: { b: 'fusenpai' } })).toBe(false);
  });
});

describe('CalledMark', () => {
  it('is the megaphone and the word, with the word as its text', () => {
    const el = CalledMark({});
    expect(el.type).toBe('span');
    expect(el.props.className).toBe('called-mark');
    expect(el.children[0].props.name).toBe('megaphone');
    expect(el.children[1]).toBe('Called');
  });

  it.each([
    ['tv', 'called-mark called-mark--tv'],
    ['lobby', 'called-mark called-mark--lobby'],
  ])('sizes itself for the %s screen', (variant, className) => {
    expect(CalledMark({ variant }).props.className).toBe(className);
  });
});

describe('the styles', () => {
  const css = readStylesheet();

  it('has a rule for every class the mark is drawn with', () => {
    for (const cls of ['.called-mark', '.called-mark--tv', '.called-mark--lobby']) {
      expect(cssBlock(css, cls), cls).toBeTruthy();
    }
  });

  it('gives the TV board\'s box an edge as well as a fill, so it is not colour alone', () => {
    const box = cssBlock(css, '.tvd-called');
    expect(box).toMatch(/background:\s*var\(--yellow-100\)/);
    expect(box).toMatch(/box-shadow:[^;]*var\(--warn\)/);
    expect(cssBlock(css, '.tvd-called--pair')).toBeTruthy();
  });

  it('gives a called pair room inside its edge, clear of the pair on the next line', () => {
    const edge = Number(cssBlock(css, '.tvd-called').match(/inset 0 0 0 ([\d.]+)vh/)?.[1]);
    const pair = cssBlock(css, '.tvd-called--pair');
    const padY = Number(pair.match(/padding:\s*([\d.]+)vh/)?.[1]);
    const outdentY = Number(pair.match(/margin:\s*-([\d.]+)vh/)?.[1]);
    expect(padY).toBeGreaterThanOrEqual(edge * 2);
    expect(outdentY).toBe(padY);
    // Two boxes on adjacent lines each reach their margin into the Up next
    // strip's row gap.
    const rowGap = Number(readSource('display_scoreboard.jsx').match(/gap: "([\d.]+)vh 3vw"/)?.[1]);
    expect(outdentY * 2).toBeLessThanOrEqual(rowGap);
  });

  it('draws no ring round a called Next card: a ring means the keyboard highlight', () => {
    expect(css).not.toMatch(/\.shiaijo-upnext__card\.is-called/);
  });

  it('scrolls the highlighted match clear of the topbar and the control bar', () => {
    const rule = cssBlock(css, '.is-key-target');
    expect(rule).toMatch(/scroll-margin-top:[^;]*--topbar-stack-h[^;]*--court-control-h/);
    expect(rule).toMatch(/scroll-margin-bottom:/);
  });

  it('stands the highlight\'s frame off the text, inside the queue column\'s padding', () => {
    const side = Number(cssBlock(css, '.is-key-target::before').match(/inset:\s*0 -([\d.]+)px/)?.[1]);
    const room = Number(cssBlock(css, '.shiaijo__queue').match(/padding:\s*0 ([\d.]+)px/)?.[1]);
    expect(side).toBeGreaterThanOrEqual(10);
    expect(side).toBeLessThanOrEqual(room);
  });

  it('keeps two lines for the sentence under the Next card', () => {
    expect(cssBlock(css, '.shiaijo-upnext__hint--state')).toMatch(/min-height:\s*2\.8em/);
  });

  it('keeps the mark on "Your next match" out of the dimmed label', () => {
    expect(cssBlock(css, '.my-match__lbl')).toMatch(/opacity/);
    expect(cssBlock(css, '.my-match__head')).toBeTruthy();
    expect(cssBlock(css, '.my-match__head')).not.toMatch(/opacity/);
  });
});
