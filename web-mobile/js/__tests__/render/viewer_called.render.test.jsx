// mp-pk7t (FR10): a match called to its shiaijo is marked Called on the
// spectator's phone, wherever it is already listed as coming up: the home's
// Next on each shiaijo, the competition page's Up next and "Your next match",
// and the Schedule page's Every match. The mark comes and goes on a live push,
// never shows on a match that is running, finished or cannot be fought, and
// leaves every row as it was when nothing is called.
import React from 'react';
import { render, cleanup, act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { applyPatch } from '../../patch.jsx';

// The watchlist is kept per tournament, and the page learns which one is open
// before it reads one (tournament_scope.jsx).
const TOURNAMENT_ID = '7e570000-0000-4000-8000-000000000001';
vi.mock('../../tournament_scope.jsx', async (importOriginal) => {
  const scope = await importOriginal();
  scope.learnTournamentId('7e570000-0000-4000-8000-000000000001');
  return scope;
});

const STUBBED_GLOBALS = {
  hasBothSides: (m) => !!(m && m.sideA && m.sideA.name && m.sideB && m.sideB.name),
  matchScoreStr: () => '',
  bracketRoundLabel: () => 'Round 1',
  formatDate: (d) => d,
  StatusBadge: () => null,
  EmptyState: ({ title }) => <div>{title}</div>,
  Term: ({ children }) => <span>{children}</span>,
  GlossaryHint: ({ name }) => <span title={name} />,
  useEscapeToClose: () => {},
  ResizeObserver: class { observe() {} disconnect() {} },
  API: { fetchCompetitionDetails: vi.fn().mockResolvedValue(null), recordScore: vi.fn() },
};

let restoreGlobals;
let ViewerHome;
let ViewerCompetition;
let ViewerSchedule;
let VSchedItem;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  ({ ViewerHome } = await import('../../viewer_home.jsx'));
  ({ ViewerCompetition } = await import('../../viewer_competition.jsx'));
  ({ ViewerSchedule } = await import('../../viewer_schedule.jsx'));
  ({ VSchedItem } = await import('../../viewer_match.jsx'));
});

afterAll(() => restoreGlobals());

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const p = (id, name) => ({ id, name, dojo: 'Kita' });
const PLAYERS = [p('p1', 'Yamada'), p('p2', 'Tanaka'), p('p3', 'Suzuki'), p('p4', 'Kato'), p('p5', 'Mori'), p('p6', 'Ito')];

// The call the server keeps on the match, for the match as it stands.
const callOf = (m, extra) => ({ on: true, at: 1000, court: m.court, sideAId: m.sideA.id, sideBId: m.sideB.id, ...extra });
const withCall = (m) => ({ ...m, call: callOf(m) });

const row = (n, sideA, sideB, extra) => ({
  id: `Pool A-${n}`, court: 'A', status: 'scheduled', scheduledAt: `10:${n}0`, queuePosition: n,
  sideA, sideB, ipponsA: [], ipponsB: [], modifiedAt: 0, ...extra,
});
const NEXT = row(1, PLAYERS[0], PLAYERS[1]);
const THIRD = row(3, PLAYERS[4], PLAYERS[5]);
const ROWS = [NEXT, row(2, PLAYERS[2], PLAYERS[3]), THIRD];
// ROWS with one of them replaced.
const having = (m) => ROWS.map((r) => (r.id === m.id ? m : r));

const competition = (poolMatches) => ({
  id: 'c1', name: 'Open', kind: 'individual', teamSize: 0, format: 'mixed', status: 'pools',
  date: '', courts: ['A'], players: PLAYERS, poolMatches,
});
const tournament = (comp) => ({ mode: 'officiated', name: 'Cup', date: '', courts: ['A'], competitions: [comp] });

const homePage = (comp) => (
  <ViewerHome tournament={tournament(comp)} windowCompetitions={[comp]} onSelectCompetition={vi.fn()}
    onAdminClick={vi.fn()} onOpenSchedule={vi.fn()} onOpenResults={vi.fn()} />
);
const competitionPage = (comp) => (
  <ViewerCompetition tournament={tournament(comp)} competition={comp}
    pools={[{ poolName: 'Pool A', players: PLAYERS }]} poolMatches={comp.poolMatches} standings={{}} bracket={null}
    onBack={vi.fn()} authed={false} tweaks={{ cardVariant: 1, showDojo: true }} activeTab="overview" onTabChange={vi.fn()} />
);
const schedulePage = (comp) => <ViewerSchedule tournament={tournament(comp)} onBack={vi.fn()} tweaks={{ showDojo: true }} />;

const marksIn = (el) => [...el.querySelectorAll('.called-mark')];
// The listed row that names a competitor.
const rowNaming = (selector, name) => [...document.querySelectorAll(selector)].find((el) => el.textContent.includes(name));

// A push as the server broadcasts it after a call, an undo or a start.
const push = (comp, result) => applyPatch(comp, { type: 'match_updated', data: { competitionId: comp.id, result } });

const PAGES = [
  ['Home, Next on each shiaijo', homePage, '[data-testid="home-court-A"] .court-slot'],
  ['Competition page, Up next', competitionPage, '.vsched-item'],
  ['Schedule page, Every match', schedulePage, '.tw-match--by-side'],
];

describe.each(PAGES)('%s', (_name, page, selector) => {
  it('marks the called match, next up or further down the queue, and no other', () => {
    render(page(competition([withCall(NEXT), ROWS[1], withCall(THIRD)])));
    expect(marksIn(rowNaming(selector, 'Yamada')).map((m) => m.textContent)).toEqual(['Called']);
    expect(marksIn(rowNaming(selector, 'Mori'))).toHaveLength(1);
    expect(marksIn(rowNaming(selector, 'Suzuki'))).toHaveLength(0);
    expect(marksIn(document)).toHaveLength(2);
  });

  it('shows no mark when nothing is called, nor for a call that has ended', () => {
    const { container } = render(page(competition(ROWS)));
    expect(rowNaming(selector, 'Yamada')).toBeTruthy();
    expect(marksIn(document)).toHaveLength(0);
    const plain = container.innerHTML;
    cleanup();
    const ended = render(page(competition(having({ ...NEXT, call: callOf(NEXT, { on: false }) }))));
    expect(ended.container.innerHTML).toBe(plain);
  });

  it.each([
    ['running', { status: 'running' }],
    ['finished', { status: 'completed', winner: PLAYERS[0], decision: 'fought', ipponsA: ['M'] }],
    ['barred', { ineligibleSides: { a: 'kiken-voluntary' } }],
  ])('shows no mark on a %s match', (_state, fields) => {
    render(page(competition(having({ ...withCall(NEXT), ...fields }))));
    expect(rowNaming(selector, 'Mori')).toBeTruthy();
    expect(marksIn(document)).toHaveLength(0);
  });

  it('comes with a push of the call and goes with a push of its undo or of the start', async () => {
    let comp = competition(ROWS);
    const view = render(page(comp));
    const send = async (result) => {
      comp = push(comp, result);
      await act(async () => { view.rerender(page(comp)); });
    };
    await send({ ...NEXT, call: callOf(NEXT) });
    expect(marksIn(rowNaming(selector, 'Yamada'))).toHaveLength(1);
    await send({ ...NEXT, call: callOf(NEXT, { on: false, at: 2000 }) });
    expect(rowNaming(selector, 'Yamada')).toBeTruthy();
    expect(marksIn(document)).toHaveLength(0);
    await send({ ...NEXT, call: callOf(NEXT, { at: 3000 }) });
    expect(marksIn(rowNaming(selector, 'Yamada'))).toHaveLength(1);
    await send({ ...NEXT, status: 'running', modifiedAt: 4000, call: callOf(NEXT, { on: false, at: 4000 }) });
    expect(marksIn(document)).toHaveLength(0);
  });
});

describe('where the mark stands', () => {
  it('Home: in place of the stage word, for that match only', () => {
    render(homePage(competition(having(withCall(NEXT)))));
    const labels = [...document.querySelectorAll('[data-testid="home-court-A"] .slot-lbl')].map((el) => el.textContent.trim());
    expect(labels).toEqual(['Called', 'Get ready', 'Go to court']);
  });

  it('the shared row: after the shiaijo, before the place in the queue, never between the sides', () => {
    const { container } = render(<VSchedItem m={withCall(NEXT)} tweaks={{ showDojo: true }} />);
    const head = container.querySelector('.vsched-item__head');
    expect([...head.children].map((el) => el.textContent)).toEqual(['10:10', 'Shiaijo A', 'Called', 'Next up']);
    expect(marksIn(container.querySelector('.vsched-item__players'))).toHaveLength(0);
  });

  it.each([
    ['Next up', NEXT, 'Yamada'],
    ['#3', THIRD, 'Mori'],
  ])('Schedule: on its own line under "%s"', (place, m, name) => {
    render(schedulePage(competition(having(withCall(m)))));
    const meta = rowNaming('.tw-match--by-side', name).querySelector('.tw-match__meta');
    expect([...meta.children].slice(-2).map((el) => el.textContent)).toEqual([place, 'Called']);
  });
});

describe('the competition page\'s "Your next match" card', () => {
  const follow = () => localStorage.setItem(`bc_watchlist:${TOURNAMENT_ID}`,
    JSON.stringify([{ type: 'player', id: 'p1', name: 'Yamada' }]));
  const card = () => document.querySelector('.my-match');

  it('carries the mark beside its label, outside the dimmed words', () => {
    follow();
    render(competitionPage(competition(having(withCall(NEXT)))));
    expect(marksIn(card())).toHaveLength(1);
    const label = screen.getByText('Your next match');
    expect(label.className).toBe('my-match__lbl');
    expect(label.nextElementSibling.className).toBe('called-mark');
  });

  it('has none for a match not called, or once it runs', () => {
    follow();
    const view = render(competitionPage(competition(ROWS)));
    expect(card().textContent).toContain('Yamada');
    expect(marksIn(card())).toHaveLength(0);
    view.rerender(competitionPage(competition(having({ ...withCall(NEXT), status: 'running' }))));
    expect(card().textContent).toContain(', now');
    expect(marksIn(card())).toHaveLength(0);
  });
});
