// The operators' lists show the planned time and, when the shiaijo runs 5
// minutes or more off it, the estimate beside it ("13:00 ~13:20"): Upcoming and
// Later on the court console, the Scores tab and the Tournament schedule rows. The
// estimate is the one every other screen shows; the plan stays the time that is
// edited, sorted by and opened.
import React from 'react';
import { render, act, cleanup, fireEvent, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { StableInput } from '../../ui.jsx';
// The real rule: the console splits its queue from its Later rows by it.
import { hasBothSides } from '../../admin_helpers.jsx';
import { readStylesheet, cssBlock } from '../helpers/source.js';

const none = () => null;
const withComp = (c) => [...(c.poolMatches || []), ...(c.bracket?.rounds || []).flat()]
  .map((m) => ({ ...m, compId: c.id, compName: c.name }));
const STUBS = {
  AdminTopbar: ({ children }) => <div>{children}</div>,
  Breadcrumbs: none, CourtPicker: none, BracketTree: none, PoolsViewer: none, PlayerMultiFilter: none, StableInput,
  ScoreEditorModal: none,
  Icon: none,
  pluralize: (n, a, b) => `${n} ${n === 1 ? a : b}`,
  getScoreBtnClass: () => '',
  hasBothSides,
  applyFilters: (list) => list,
  matchHighlightedBy: () => false,
  matchScoreStr: () => '',
  poolLabel: () => 'Pool A',
  filterMatchesByCourt: (matches, c) => (matches || []).filter((m) => !c || m.court === c),
  tournamentMatches: (t) => t.competitions.flatMap(withComp),
  compMatches: withComp,
  confirmDialog: vi.fn().mockResolvedValue(true),
  API: {
    fetchCompetitionDetails: vi.fn().mockResolvedValue(null),
    fetchCourtMatches: vi.fn(),
    subscribeToEvents: () => () => {},
  },
};

let restoreGlobals, AdminShiaijoPage, AdminSchedulePage, AdminScoreEditor;
beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBS);
  await import('../../admin_shiaijo.jsx');
  AdminShiaijoPage = window.AdminShiaijoPage;
  ({ AdminSchedulePage } = await import('../../admin_schedule_page.jsx'));
  ({ AdminScoreEditor } = await import('../../admin_schedule_score_editor.jsx'));
});
afterAll(() => restoreGlobals());

const DAY = '29-10-2026';
const at = (h, m) => new Date(2026, 9, 29, h, m, 0);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at(12, 30)); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const match = (id, scheduledAt, over = {}) => ({
  id, court: 'A', status: 'scheduled', scheduledAt,
  sideA: { id: `${id}-a`, name: `Aka ${id}` }, sideB: { id: `${id}-b`, name: `Shiro ${id}` }, ...over,
});
const comp = (id, name, poolMatches, over = {}) => ({
  id, name, date: DAY, startTime: '09:00', slotMinutes: 10, status: 'running', format: 'pools', poolMatches, ...over,
});
// The Morning Cup's last match on Shiaijo A, planned 11:50 to 12:00, finished at
// `finish`: the empty time after it makes up a delay, a pause in it or not.
const morning = (finish = at(12, 20)) => comp('c1', 'Morning Cup', [
  match('m1', '11:50', { status: 'completed', startedAt: at(12, 0).getTime(), modifiedAt: finish.getTime() }),
]);
// The match planned right before the afternoon, 12:50 to 13:00, finished `late`
// minutes after that, which is now: the afternoon runs that late.
const justBefore = (late = 20) => {
  vi.setSystemTime(at(13, late));
  return comp('c1', 'Morning Cup', [
    match('m1', '12:50', { status: 'completed', startedAt: at(12, 55).getTime(), modifiedAt: at(13, late).getTime() }),
  ]);
};
const afternoon = (...matches) => comp('c2', 'Afternoon Cup', matches);
const LUNCH = [{ name: 'Lunch', start: '12:00', length: '1h30m', day: 0 }];
const tournamentOf = (competitions, over = {}) => ({
  name: 'Tournament', date: DAY, durationDays: 1, courts: ['A', 'B'], pauses: [], competitions, ...over,
});

const nothing = {
  onBack: none, onEditScore: none, onMoveCourt: none, onLogout: none, onViewerMode: none, showToast: none, password: '',
};
// Each list: how it is drawn, its rows and the plan in a row.
const LISTS = {
  'Upcoming on the court console': {
    page: (t) => <AdminShiaijoPage {...nothing} tournament={t} court="A" tweaks={{}} onSwitchCourt={none} />,
    rows: '.shiaijo__queue .shiaijo-qrow',
    plan: (row) => row.querySelector('.shiaijo-qrow__time').firstChild.textContent,
  },
  'the Scores tab': {
    page: (t) => <AdminScoreEditor {...nothing} t={t} />,
    rows: '.score-edit-row',
    plan: (row) => row.querySelector('.score-edit-row__time').textContent,
  },
  'the Tournament schedule': {
    page: (t) => <AdminSchedulePage {...nothing} tournament={t} />,
    rows: '.tw-match',
    plan: (row) => row.querySelector('.tw-match__time').textContent,
  },
};
const CONSOLE = 'Upcoming on the court console';
const SCORES = 'the Scores tab';
const SCHEDULE = 'the Tournament schedule';

async function show(list, t) {
  window.API.fetchCourtMatches = vi.fn().mockResolvedValue(t.competitions);
  let view;
  await act(async () => { view = render(LISTS[list].page(t)); });
  return view.container;
}
const rowOf = (c, list, id) => [...c.querySelectorAll(LISTS[list].rows)].find((r) => r.textContent.includes(`Shiro ${id}`));
const estimateIn = (el) => el.querySelector('.pace-projected [aria-hidden="true"]')?.textContent ?? null;
const times = (c, list, id) => {
  const row = rowOf(c, list, id);
  expect(row, `${list} lists ${id}`).toBeTruthy();
  return [LISTS[list].plan(row), estimateIn(row)];
};
// What a screen reader hears of an element: its text without the hidden parts.
const spoken = (el) => {
  const copy = el.cloneNode(true);
  copy.querySelectorAll('[aria-hidden="true"]').forEach((e) => e.remove());
  return copy.textContent.replace(/\s+/g, ' ').trim();
};

describe.each(Object.keys(LISTS))('both times on %s', (list) => {
  it('shows the plan, then the estimate, when the shiaijo runs late', async () => {
    const c = await show(list, tournamentOf([justBefore(), afternoon(match('m2', '13:00'), match('m3', '13:10'))]));
    expect(times(c, list, 'm3')).toEqual(['13:10', '~13:30']);
    expect(spoken(rowOf(c, list, 'm3'))).toMatch(/13:10 ?about 13:30/);
  });

  it('shows the plan alone once empty time has made the delay up', async () => {
    const c = await show(list, tournamentOf([morning(), afternoon(match('m2', '13:00'), match('m3', '13:10'))]));
    expect(times(c, list, 'm3')).toEqual(['13:10', null]);
  });

  it('counts a pause', async () => {
    const c = await show(list, tournamentOf([morning(), afternoon(match('m2', '13:00'), match('m3', '13:10'))], { pauses: LUNCH }));
    expect(times(c, list, 'm3')).toEqual(['13:10', '~14:00']);
  });

  it.each([[4, null], [5, '~13:15']])('%i minutes late: the estimate is %s', async (late, estimate) => {
    const c = await show(list, tournamentOf([justBefore(late), afternoon(match('m2', '13:00'), match('m3', '13:10'))]));
    expect(times(c, list, 'm3')).toEqual(['13:10', estimate]);
  });

  it('keeps the plan alone for a barred match and one with no time', async () => {
    const c = await show(list, tournamentOf([justBefore(), afternoon(
      match('m2', '13:00'),
      match('m3', '13:10', { ineligibleSides: { a: 'kiken-voluntary' } }),
      match('m4', ''),
    )]));
    expect(times(c, list, 'm3')).toEqual(['13:10', null]);
    expect(times(c, list, 'm4')).toEqual(['-', null]);
  });

  it('moves on with the clock', async () => {
    vi.setSystemTime(at(14, 0));
    const c = await show(list, tournamentOf([morning(), afternoon(match('m2', '13:00'), match('m3', '13:10'))]));
    expect(times(c, list, 'm3')).toEqual(['13:10', '~14:10']);
    await act(async () => { vi.advanceTimersByTime(60000); });
    expect(times(c, list, 'm3')).toEqual(['13:10', '~14:11']);
  });
});

describe.each([SCORES, SCHEDULE])('plan alone on %s', (list) => {
  it('for a running match, a finished one and one of another day', async () => {
    const c = await show(list, tournamentOf([
      morning(),
      afternoon(match('m2', '13:00', { status: 'running', startedAt: at(12, 25).getTime() }), match('m3', '13:10')),
      comp('c3', 'Sunday Cup', [match('m5', '09:00')], { date: '30-10-2026' }),
    ], { durationDays: 2 }));
    expect(times(c, list, 'm1')).toEqual(['11:50', null]);
    expect(times(c, list, 'm2')).toEqual(['13:00', null]);
    expect(times(c, list, 'm5')).toEqual(['09:00', null]);
  });
});

describe('the court console', () => {
  const t = () => tournamentOf([morning(), afternoon(match('m2', '13:00'), match('m3', '13:10'))], { pauses: LUNCH });

  it('the Next card shows the time the other lists show for the same match', async () => {
    const card = (await show(CONSOLE, t())).querySelector('.shiaijo-upnext__time');
    expect(estimateIn(card)).toBe('~13:50');
    cleanup();
    expect(times(await show(SCORES, t()), SCORES, 'm2')).toEqual(['13:00', '~13:50']);
    cleanup();
    expect(times(await show(SCHEDULE, t()), SCHEDULE, 'm2')).toEqual(['13:00', '~13:50']);
  });

  it('a Later row shows both times, like the Upcoming rows above it', async () => {
    // A final still waiting for its two semi-finals is listed under Later.
    const final = match('m4', '13:20', { sideA: { name: 'Winner of r1-m0' }, sideB: { name: 'Winner of r1-m1' } });
    const knockout = comp('c2', 'Afternoon Cup', [], {
      format: 'knockout', bracket: { rounds: [[match('m2', '13:00'), match('m3', '13:10')], [final]] },
    });
    const c = await show(CONSOLE, tournamentOf([justBefore(), knockout]));
    const later = c.querySelector('.shiaijo-pending .shiaijo-qrow');
    expect(later.querySelector('.shiaijo-qrow__time').firstChild.textContent).toBe('13:20');
    expect(estimateIn(later)).toBe('~13:40');
    expect(spoken(later)).toMatch(/13:20 ?about 13:40/);
    expect(times(c, CONSOLE, 'm3')).toEqual(['13:10', '~13:30']);
  });

  it('a finished row shows the plan alone', async () => {
    vi.setSystemTime(at(13, 20));
    const c = await show(CONSOLE, tournamentOf([afternoon(
      match('m1', '12:50', { status: 'completed', modifiedAt: at(13, 20).getTime() }), match('m2', '13:00'), match('m3', '13:10'),
    )]));
    const completed = c.querySelector('.shiaijo-completed .shiaijo-qrow');
    expect(completed.querySelector('.shiaijo-qrow__time').textContent).toContain('12:50, Afternoon Cup');
    expect(estimateIn(completed)).toBeNull();
    expect(times(c, CONSOLE, 'm3')).toEqual(['13:10', '~13:30']);
  });
});

describe('the Scores tab', () => {
  it("counts another competition's delay on a competition's own tab, whatever the filter", async () => {
    let view;
    const t = tournamentOf([morning(), afternoon(match('m2', '13:00'), match('m3', '13:10'))], { pauses: LUNCH });
    await act(async () => { view = render(<AdminScoreEditor {...nothing} t={t} restrictToCompId="c2" />); });
    expect(view.container.querySelectorAll('.score-edit-row')).toHaveLength(2);
    expect(times(view.container, SCORES, 'm2')).toEqual(['13:00', '~13:50']);
    await act(async () => { fireEvent.input(view.getByPlaceholderText(/Search player/), { target: { value: 'Shiro m3' } }); });
    expect(view.container.querySelectorAll('.score-edit-row')).toHaveLength(1);
    expect(times(view.container, SCORES, 'm3')).toEqual(['13:10', '~14:00']);
  });

  it('keeps the rows in the order of the plan', async () => {
    const c = await show(SCORES, tournamentOf([justBefore(), afternoon(
      match('m2', '13:00'), match('b1', '13:25', { court: 'B' }), match('m3', '13:10'),
    )]));
    const rows = [...c.querySelectorAll('.score-edit-row')].map((r) => [LISTS[SCORES].plan(r), estimateIn(r)]);
    // Shiaijo B's 13:25 bout is on time: before m3 (~13:30) by estimate, after it by plan.
    expect(rows).toEqual([['13:00', '~13:20'], ['13:10', '~13:30'], ['13:25', null], ['12:50', null]]);
  });
});

describe('the Tournament schedule', () => {
  const t = () => tournamentOf([morning(), afternoon(match('m2', '13:00'), match('m3', '13:10'))], { pauses: LUNCH });

  // Beside the time and the shiaijo picker a narrow column leaves the names two
  // letters, so there the picker goes under them. It wraps by flex: a size
  // container above the picker traps its choices in the card in older browsers.
  it('puts a row’s shiaijo picker on its own line in a narrow column', async () => {
    const c = await show(SCHEDULE, t());
    expect(rowOf(c, SCHEDULE, 'm2').querySelector(':scope > .tw-match__actions')).toBeTruthy();
    const css = readStylesheet();
    expect(cssBlock(css, '.tw-match:has(> .tw-match__actions)')).toMatch(/flex-wrap:\s*wrap;/);
    expect(cssBlock(css, '.tw-match__actions')).toMatch(/width:\s*min-content;/);
    for (const ancestor of ['.tw-board', '.tw-court', '.tw-court__list', '.tw-match', '.tw-match:has(> .tw-match__actions)']) {
      expect(cssBlock(css, ancestor) || '', ancestor).not.toMatch(/container|contain:/);
    }
  });

  // With a mouse the picker is small enough to sit under the time, in the room
  // the names leave there. A row with a score keeps its third column.
  it('puts the picker of a row with no score under the time with a mouse', () => {
    const row = '.tw-match:has(> .tw-match__actions > :only-child)';
    const css = readStylesheet();
    const start = css.indexOf(`@media (pointer: fine) {\n  ${row}`);
    expect(start).toBeGreaterThan(-1);
    const fine = css.slice(start, css.indexOf('\n}', start));
    expect(fine).toContain(`${row} > .tw-match__players {\n    grid-column: 2;\n    grid-row: 1 / -1;`);
    expect(fine).toContain(`${row} > .tw-match__actions {\n    grid-column: 1;`);
  });

  it('Court pace skips a shiaijo shown later than the source when suggesting a move', async () => {
    vi.setSystemTime(at(13, 20));
    const c = await show(SCHEDULE, tournamentOf([
      comp('c1', 'Cup', [
        ...['13:20', '13:21', '13:22', '13:23', '13:24', '13:25'].map((t, i) => match(`a${i}`, t, { court: 'A' })),
        match('b0', '12:50', { court: 'B', status: 'completed', startedAt: at(12, 55).getTime(), modifiedAt: at(13, 20).getTime() }),
        match('b1', '13:00', { court: 'B' }),
        match('b2', '13:50', { court: 'B' }),
        match('c1', '13:35', { court: 'C' }),
      ]),
    ], { courts: ['A', 'B', 'C'] }));
    fireEvent.click(screen.getByText('Court pace'));
    const text = c.querySelector('[data-testid="court-pace-panel"]').textContent;
    expect(text).toContain('20m behind');
    expect(text).toContain('Move 3 matches from Shiaijo A to Shiaijo C');
  });

  it('shows the estimate the Court pace panel shows', async () => {
    const c = await show(SCHEDULE, t());
    fireEvent.click(screen.getByText('Court pace'));
    expect(c.querySelector('[data-testid="court-pace-panel"]').textContent).toContain('Next ~13:50');
    expect(times(c, SCHEDULE, 'm2')).toEqual(['13:00', '~13:50']);
  });

  it('keeps the rows in the order of the plan', async () => {
    const c = await show(SCHEDULE, t());
    expect([...c.querySelectorAll('.tw-match')].map((r) => LISTS[SCHEDULE].plan(r))).toEqual(['13:00', '13:10', '11:50']);
  });

  it('the time button is named by the plan and opens it, with no estimate beside the box', async () => {
    const c = await show(SCHEDULE, t());
    const row = rowOf(c, SCHEDULE, 'm2');
    const button = row.querySelector('button.tw-match__time');
    expect(button.textContent).toBe('13:00');
    fireEvent.click(button);
    const input = row.querySelector('input[type="time"]');
    expect(input.value).toBe('13:00');
    expect(document.activeElement).toBe(input);
    expect(estimateIn(row)).toBeNull();
    fireEvent.blur(input);
    expect(row.querySelector('input[type="time"]')).toBeNull();
  });

  it("a time typed and not yet sent survives the minute's refresh", async () => {
    vi.setSystemTime(at(14, 0));
    const c = await show(SCHEDULE, t());
    const row = rowOf(c, SCHEDULE, 'm2');
    fireEvent.click(row.querySelector('button.tw-match__time'));
    const box = row.querySelector('input[type="time"]');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '14:30' } });
    await act(async () => { vi.advanceTimersByTime(60000); });
    expect(times(c, SCHEDULE, 'm3')).toEqual(['13:10', '~14:11']);
    expect(row.querySelector('input[type="time"]')).toBe(box);
    expect(box.value).toBe('14:30');
  });
});
