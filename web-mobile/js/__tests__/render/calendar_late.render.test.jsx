// What a late or early competition draws on the grid both calendars share
// (bc-late): the tail under its block, the key in the day's header, and the
// words of its expected finish. Where each tail sits is calendar_layout.jsx's
// (calendar_late_layout.test.jsx); a pause's moved name is in
// calendar_grid_pauses.render.test.jsx.
import React from 'react';
import { readFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { render } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { BlockName, CalendarGrid, ExpectedFinish, ExpectedFinishLine, expectedFinishSpoken } from '../../calendar_grid.jsx';
import { calendarLayout } from '../../calendar_layout.jsx';

const COURTS = ['A', 'B', 'C', 'D'];
const comp = (id, courts, start, end, day = 1) => ({
  id,
  name: id,
  placement: {
    placed: true, day, courts, lengthSource: 'draw', windows: Object.fromEntries(courts.map((c) => [c, { start, end }])),
  },
});
const finish = (planned, expected) => ({ planned, expected, late: expected > planned });

function drawGrid(competitions, finishes, { days = [{ day: 1, date: '16-05-2026' }], ...props } = {}) {
  const calendar = { courts: COURTS, days, competitions };
  const layout = calendarLayout({ calendar, width: 1900, finishes: new Map(Object.entries(finishes)) });
  const { container } = render(
    <CalendarGrid courts={COURTS} layout={layout} renderBlock={(block) => <div key={block.comp.id} className="cal-block" />} {...props} />
  );
  return { container, layout, tails: [...container.querySelectorAll('.cal-late-tail')] };
}

describe('the tail of a late competition', () => {
  it('is drawn where the layout puts it, before the layer of the blocks, and is not spoken', () => {
    const { container, layout, tails } = drawGrid([comp('men', ['B', 'C'], 570, 720)], { men: finish(720, 740) });
    expect(tails).toHaveLength(1);
    const [tail] = tails;
    expect(tail.style.left).toBe(`${layout.laneWidth}px`);
    expect(tail.style.width).toBe(`${2 * layout.laneWidth}px`);
    expect(tail.style.top).toBe(`${layout.scale.px(720)}px`);
    expect(tail.style.height).toBe('20px');
    expect(tail.getAttribute('aria-hidden')).toBe('true');
    expect(tail.className).toBe('cal-late-tail');
    expect(tail.textContent).toBe('');
    // Inside the layer its stripes could not blend with the pause under them.
    const layer = container.querySelector('.cal-blocks-layer');
    expect(tail.parentElement).toBe(layer.parentElement);
    expect(tail.compareDocumentPosition(layer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is one for each stop, and has no finish edge where the next competition cuts it', () => {
    const { tails } = drawGrid(
      [comp('women', ['A', 'B'], 780, 880), comp('veterans', ['A'], 890, 950)],
      { women: finish(880, 900) },
    );
    expect(tails.map((t) => t.classList.contains('cal-late-tail--cut'))).toEqual([true, false]);
  });

  it('says the expected finish of a block that has no line for it', () => {
    const { tails } = drawGrid([comp('veterans', ['A'], 880, 920)], { veterans: finish(920, 940) });
    expect(tails[0].querySelector('.cal-late-tail__time .pace-projected [aria-hidden]').textContent).toBe('~15:40');
    expect(tails[0].querySelector('.cal-late-tail__time').textContent).toMatch(/^Now ~15:40/);
  });

  it('is not drawn for an early finish', () => {
    expect(drawGrid([comp('juniors', ['C'], 570, 715)], { juniors: finish(715, 705) }).tails).toEqual([]);
  });
});

describe('the key of the tails', () => {
  const days = [{ day: 1, date: '16-05-2026' }, { day: 2, date: '17-05-2026' }];
  const comps = [comp('men', ['A'], 570, 720), comp('women', ['A'], 570, 720, 2)];
  const keysOf = (container) => [...container.querySelectorAll('.cal-day-header')]
    .map((h) => h.querySelector('.cal-late-key')?.textContent ?? null);

  it('stands in the header of a day with a tail, and only there, unspoken', () => {
    const { container, layout, tails } = drawGrid(comps, { women: finish(720, 740) }, { days });
    expect(layout.paging.visibleDays).toHaveLength(2);
    expect(keysOf(container)).toEqual([null, 'Expected to finish late']);
    expect(container.querySelector('.cal-late-key').getAttribute('aria-hidden')).toBe('true');
    const second = container.querySelector('[data-cal-day="2"]');
    expect(tails.map((t) => t.parentElement)).toEqual([second]);
  });

  it('is not there with nothing late', () => {
    expect(keysOf(drawGrid(comps, { men: finish(720, 700) }, { days }).container)).toEqual([null, null]);
  });
});

describe('the words of the expected finish', () => {
  const seen = (el) => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll('.sr-only').forEach((s) => s.remove());
    return copy.textContent;
  };
  const drawn = (ui) => render(ui).container;

  it('are the same early and late, with the time in the amber of every estimate', () => {
    const late = drawn(<ExpectedFinish finish={finish(720, 740)} />);
    expect(seen(late)).toBe('Now expected to finish ~12:20');
    expect(late.querySelector('.pace-projected').textContent).toContain('~12:20');
    expect(seen(drawn(<ExpectedFinish finish={finish(715, 705)} />))).toBe('Now expected to finish ~11:45');
    expect(seen(drawn(<ExpectedFinish finish={finish(920, 890)} words="now" />))).toBe('now ~14:50');
  });

  it('read the clock past midnight', () => {
    expect(seen(drawn(<ExpectedFinish finish={finish(1420, 1470)} />))).toBe('Now expected to finish ~00:30');
    expect(expectedFinishSpoken(finish(1420, 1470))).toBe('Now expected to finish about 00:30.');
  });

  it('are a line of the block, short in a narrow one, and none without an expected finish', () => {
    const line = (block) => drawn(<ExpectedFinishLine block={block} />).querySelector('.cal-block__late');
    expect(seen(line({ width: 265, height: 150, finish: finish(720, 740) }))).toBe('Now expected to finish ~12:20');
    expect(seen(line({ width: 80, height: 150, finish: finish(715, 705) }))).toBe('Now ~11:45');
    // A phone's 76 px lane: "Now ~11:45" would take two lines there.
    expect(seen(line({ width: 76, height: 150, finish: finish(715, 705) }))).toBe('~11:45');
    expect(line({ width: 265, height: 150 })).toBeNull();
  });
});

describe('a short block\'s name line', () => {
  const line = (width) => {
    const block = { short: true, width, height: 30, finish: finish(740, 775) };
    const { container } = render(<BlockName block={block} start="12:20">Veterans</BlockName>);
    const copy = container.querySelector('.cal-block__short-start').cloneNode(true);
    copy.querySelectorAll('.sr-only').forEach((s) => s.remove());
    return copy.textContent.trim();
  };

  // The name is not squeezed to a letter: the line says less as the block narrows.
  it('says less about the expected finish as the name\'s room shrinks', () => {
    expect(line(200)).toBe('· 12:20, now ~12:55');
    expect(line(160)).toBe('· Now ~12:55');
    expect(line(114)).toBe('· ~12:55');
  });
});

describe('the styles of a delay', () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'css', 'styles.css'), 'utf8');
  const rule = (selector) => {
    const at = css.indexOf(`\n${selector} {`);
    expect(at).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf('}', at));
  };

  it('let a tap through a tail to the pause or the empty time under it', () => {
    expect(rule('.cal-late-tail')).toMatch(/pointer-events:\s*none;/);
  });

  it('draw a tail over the pauses, blended, and under the blocks', () => {
    expect(rule('.cal-late-tail')).toMatch(/z-index:\s*1;/);
    expect(rule('.cal-pause-band')).toMatch(/z-index:\s*1;/);
    expect(rule('.cal-blocks-layer')).toMatch(/z-index:\s*2;/);
    expect(rule('.cal-late-tail,\n.cal-late-key__swatch')).toMatch(/mix-blend-mode:\s*multiply;/);
  });

  it('leave the finish line out of a block at rest with one line, and of one with its name only', () => {
    expect(css).toMatch(/\.cal-block--short:not\(:hover\):not\(:focus-within\) \.cal-block__late,[^{}]*\{\s*display:\s*none;/);
    expect(css).toMatch(/\.cal-block--name-only \.cal-block__late,[^{}]*\{\s*display:\s*none;/);
  });

  it('give the expected finish one ink, inside a block and under it', () => {
    expect(rule('.cal-block .pace-projected,\n.cal-late-tail__time .pace-projected'))
      .toMatch(/color:\s*var\(--warn-ink\);/);
  });

  it('keep the tails over a focused pause, which rises over the blocks', () => {
    expect(rule('.cal-day-body:has(> .cal-pause-band--edit:focus-visible) > .cal-late-tail'))
      .toMatch(/z-index:\s*3;/);
    expect(rule('.cal-pause-band--edit:focus-visible')).toMatch(/z-index:\s*3;/);
  });

  it('keeps a short block\'s one-line expected finish unclipped at rest by shrinking the name', () => {
    expect(rule('.cal-block--short:not(:hover):not(:focus-within) .cal-block__name--with-finish'))
      .toMatch(/display:\s*flex;/);
    expect(rule('.cal-block__name--with-finish .cal-block__name-text'))
      .toMatch(/min-width:\s*0;[\s\S]*text-overflow:\s*ellipsis;/);
    expect(rule('.cal-block__name--with-finish .cal-block__short-start'))
      .toMatch(/flex:\s*none;/);
  });
});
