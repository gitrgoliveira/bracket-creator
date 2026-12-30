// mp-pk7t (FR10): the watchlist is where a competitor, or a parent, follows one
// person, so a call matters most here. The large card takes an amber band,
// "Called to court", where "On court now" stands once the match runs, and says
// it through the live message the card already has. The rows below carry the
// small mark. Both come and go on a live push.
import React from 'react';
import { render, cleanup, act } from '@testing-library/react';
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
  pluralize: (n, one, many) => `${n} ${n === 1 ? one : many || `${one}s`}`,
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
let WatchHeroCard;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  // The home and the panel read each other's helpers from window.
  await import('../../viewer.jsx');
  ({ WatchHeroCard } = await import('../../viewer_watchlist.jsx'));
  ({ ViewerHome } = await import('../../viewer_home.jsx'));
});

afterAll(() => restoreGlobals());

afterEach(() => {
  cleanup();
  localStorage.clear();
  // The home keeps the watchlist in the address too, and a page opened there
  // follows whoever the address names.
  window.history.replaceState(null, '', '/');
});

const p = (id, name) => ({ id, name, dojo: 'Kita' });
const PLAYERS = [p('p1', 'Yamada'), p('p2', 'Tanaka'), p('p3', 'Suzuki'), p('p4', 'Kato')];

// The call the server keeps on the match, for the match as it stands.
const callOf = (m, extra) => ({ on: true, at: 1000, court: m.court, sideAId: m.sideA.id, sideBId: m.sideB.id, ...extra });
const withCall = (m) => ({ ...m, call: callOf(m) });

const row = (n, sideA, sideB) => ({
  id: `Pool A-${n}`, court: 'A', status: 'scheduled', scheduledAt: `10:${n}0`, queuePosition: n,
  sideA, sideB, ipponsA: [], ipponsB: [], modifiedAt: 0,
});
// Yamada, who is followed, fights the first and the third.
const NEXT = row(1, PLAYERS[0], PLAYERS[1]);
const LATER = row(3, PLAYERS[0], PLAYERS[3]);
const ROWS = [NEXT, row(2, PLAYERS[1], PLAYERS[2]), LATER];
// ROWS with one of them replaced.
const having = (m) => ROWS.map((r) => (r.id === m.id ? m : r));

const competition = (poolMatches) => ({
  id: 'c1', name: 'Open', kind: 'individual', teamSize: 0, format: 'mixed', status: 'pools',
  date: '', courts: ['A'], players: PLAYERS, poolMatches,
});
const homePage = (comp) => (
  <ViewerHome tournament={{ mode: 'officiated', name: 'Cup', date: '', courts: ['A'], competitions: [comp] }}
    windowCompetitions={[comp]} onSelectCompetition={vi.fn()}
    onAdminClick={vi.fn()} onOpenSchedule={vi.fn()} onOpenResults={vi.fn()} />
);
const follow = (...entries) => localStorage.setItem(`bc_watchlist:${TOURNAMENT_ID}`, JSON.stringify(entries));
const YAMADA = { type: 'player', id: 'p1', name: 'Yamada' };
const open = (poolMatches, ...entries) => {
  follow(...(entries.length ? entries : [YAMADA]));
  return render(homePage(competition(poolMatches)));
};

const card = () => document.querySelector('[data-testid="watch-hero"]');
const band = () => card().querySelector('.wl-hero__called');
const spoken = () => card().querySelector('[role="status"]');
const marksIn = (el) => [...el.querySelectorAll('.called-mark')];

describe('the watchlist card of a called match', () => {
  it('opens with the amber band, before everything else on the card', () => {
    open(having(withCall(NEXT)));
    expect(band().textContent).toBe('Called to court');
    expect(band().querySelector('svg').getAttribute('aria-hidden')).toBe('true');
    expect(card().firstElementChild).toBe(band());
    expect(card().className).toBe('wl-hero wl-hero--called');
    expect(card().querySelector('.wl-hero__now')).toBeNull();
  });

  it('leaves the shiaijo to the large letter, and keeps the time and the place in the queue', () => {
    open(having(withCall(NEXT)));
    expect(card().querySelector('.wl-hero__where-v').textContent).toBe('A');
    const when = card().querySelector('.wl-hero__when');
    const seen = when.cloneNode(true);
    seen.querySelectorAll('.sr-only').forEach((el) => el.remove());
    expect(seen.textContent).toBe('10:10 · Next up');
  });

  it('says it for a followed dojo too', () => {
    open(having(withCall(NEXT)), { type: 'dojo', dojo: 'Kita' });
    expect(card().querySelector('.wl-hero__lbl').textContent).toBe('Kita');
    expect(band()).toBeTruthy();
    expect(spoken().textContent).toBe('Called to court. Next up');
  });

  it('is the plain card when nothing is called, or once the call has ended', () => {
    const { container } = open(ROWS);
    expect(card().className.trim()).toBe('wl-hero');
    expect(band()).toBeNull();
    expect(spoken().innerHTML).toBe('Next up');
    const plain = container.innerHTML;
    cleanup();
    expect(open(having({ ...NEXT, call: callOf(NEXT, { on: false }) })).container.innerHTML).toBe(plain);
  });

  it('is not amber for a call to another match of the same person', () => {
    open(having(withCall(LATER)));
    expect(card().textContent).toContain('Tanaka');
    expect(band()).toBeNull();
    expect(spoken().textContent).toBe('Next up');
  });

  it.each([
    ['running', { status: 'running' }],
    ['finished', { status: 'completed', winner: PLAYERS[0], decision: 'fought', ipponsA: ['M'] }],
    ['barred', { ineligibleSides: { b: 'kiken-voluntary' } }],
  ])('has no band on a %s match', (_state, fields) => {
    render(<WatchHeroCard nextMatch={{ ...withCall(NEXT), ...fields }} primaryIds={new Set(['p1'])}
      entityLabel="Yamada" onMatchClick={vi.fn()} />);
    expect(card().textContent).toContain('Yamada');
    expect(band()).toBeNull();
    expect(document.body.textContent).not.toContain('Called to court');
  });
});

describe('a live push', () => {
  it('brings the band and speaks it, then takes both away on an undo or the start', async () => {
    follow(YAMADA);
    let comp = competition(ROWS);
    const view = render(homePage(comp));
    const send = async (result) => {
      comp = applyPatch(comp, { type: 'match_updated', data: { competitionId: comp.id, result } });
      await act(async () => { view.rerender(homePage(comp)); });
    };
    // A screen reader speaks a live message only when the element it already
    // knows changes, so it must stay the same element all the way through.
    const region = spoken();
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.getAttribute('aria-atomic')).toBe('true');

    await send({ ...NEXT, call: callOf(NEXT) });
    expect(band()).toBeTruthy();
    expect(spoken()).toBe(region);
    expect(region.textContent).toBe('Called to court. Next up');

    await send({ ...NEXT, call: callOf(NEXT, { on: false, at: 2000 }) });
    expect(band()).toBeNull();
    expect(spoken()).toBe(region);
    expect(region.textContent).toBe('Next up');

    await send({ ...NEXT, call: callOf(NEXT, { at: 3000 }) });
    expect(band()).toBeTruthy();

    await send({ ...NEXT, status: 'running', modifiedAt: 4000, call: callOf(NEXT, { on: false, at: 4000 }) });
    expect(band()).toBeNull();
    expect(card().querySelector('.wl-hero__now').textContent).toBe('On court now');
    expect(spoken()).toBe(region);
    expect(region.textContent).toBe('Now');
  });
});

describe('the rows below the card', () => {
  // The panel lists rows only for a reader who follows more than one.
  const KATO = { type: 'player', id: 'p4', name: 'Kato' };
  const rows = () => [...document.querySelectorAll('.vsched-item')];

  it('carry the small mark, and the card itself does not', () => {
    open(having(withCall(LATER)), YAMADA, KATO);
    expect(rows()).toHaveLength(1);
    expect(marksIn(rows()[0]).map((m) => m.textContent)).toEqual(['Called']);
    expect(marksIn(card())).toHaveLength(0);
  });

  it('have none when nothing is called', () => {
    open(ROWS, YAMADA, KATO);
    expect(rows()).toHaveLength(1);
    expect(marksIn(rows()[0])).toHaveLength(0);
  });
});
