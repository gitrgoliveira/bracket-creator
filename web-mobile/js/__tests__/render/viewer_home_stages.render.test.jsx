// P3.4 (FR14): the public home's board. One Now section holds every shiaijo's
// running match with each side's live score in its own cell, and a shiaijo
// between matches keeps a row there; then one card per shiaijo with Next, Get
// ready and Go to court from the court-wide order (courtStages), a barred match
// skipped. The board reads the window (windowCompetitions); its slot times are
// the projected ones the pace lookup gives over the window, which carries the
// finished match the estimate reads and the "Winner of ..." matches it walks
// through, none of which the board lists. The competition card counts from the
// window's matchCounts, with no "now" badge.
import React from 'react';
import { render, cleanup, act, fireEvent, within, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { courtPaceLookup, paceKey } from '../../court_pace.jsx';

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
let homeBoardCourts;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  ({ ViewerHome, homeBoardCourts } = await import('../../viewer_home.jsx'));
});

afterAll(() => restoreGlobals());

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const p = (id, name, dojo = 'Kita') => ({ id, name, dojo });
const pool = (id, fields) => ({ id, ipponsA: [], ipponsB: [], ...fields });

// Teams and Men share Shiaijo A; Men also runs B; C has only a waiting match.
const teams = {
  id: 'ct', name: 'Teams', kind: 'team', teamSize: 3, format: 'mixed', status: 'pools',
  date: '29-10-2026', courts: ['A'], players: [], matchCounts: { done: 8, total: 36 },
  poolMatches: [
    pool('Pool A-0', {
      status: 'running', court: 'A', scheduledAt: '10:00',
      sideB: p('t1', 'Bath Ravens'), sideA: p('t2', 'Kendokai Copper'),
      teamResult: { shiroIV: 1, akaIV: 0, shiroPW: 2, akaPW: 1 },
    }),
    // Barred: a side withdrew. Skipped, so Get ready is the match after it.
    pool('Pool A-1', {
      status: 'scheduled', court: 'A', scheduledAt: '10:20', queuePosition: 2,
      sideB: p('t3', 'York Cranes'), sideA: p('t4', 'Renshin Coral'),
      ineligibleSides: { a: 'kiken-voluntary' },
    }),
    pool('Pool A-2', {
      status: 'scheduled', court: 'A', scheduledAt: '10:40', queuePosition: 3,
      sideB: p('t5', 'Mushin Jade'), sideA: p('t6', 'Renbukan Frost'),
    }),
  ],
};

const men = {
  id: 'ci', name: 'Men', kind: 'individual', teamSize: 0, format: 'mixed', status: 'pools',
  date: '29-10-2026', courts: ['A', 'B', 'C'], players: [], matchCounts: { done: 3, total: 54 },
  poolMatches: [
    pool('Pool B-0', {
      status: 'running', court: 'B', scheduledAt: '10:05',
      sideB: p('i1', 'Ulysses Hernandez'), sideA: p('i2', 'Benjamin Evans'), ipponsB: ['M'],
    }),
    pool('Pool B-1', {
      status: 'scheduled', court: 'B', scheduledAt: '10:10', queuePosition: 1,
      sideB: p('i3', 'Charles Dickens'), sideA: p('i4', 'Ray Bradbury'),
    }),
    pool('Pool A-1', {
      status: 'scheduled', court: 'A', scheduledAt: '10:15', queuePosition: 1,
      sideB: p('i5', 'Owen Rodriguez'), sideA: p('i6', 'Virginia Woolf'),
    }),
    pool('Pool A-2', {
      status: 'scheduled', court: 'A', scheduledAt: '10:50', queuePosition: 4,
      sideB: p('i7', 'Herman Melville'), sideA: p('i6', 'Virginia Woolf'),
    }),
    pool('Pool A-3', {
      status: 'scheduled', court: 'A', scheduledAt: '11:00', queuePosition: 5,
      sideB: p('i8', 'Parker Lewis'), sideA: p('i9', 'Caleb Wilson'),
    }),
    pool('Pool C-0', {
      status: 'scheduled', court: 'C', scheduledAt: '10:30', queuePosition: 1,
      sideB: p('i10', 'Zora Hurston'), sideA: p('i11', 'Toni Morrison'),
    }),
  ],
};

const tournament = (competitions) => ({ mode: 'officiated', name: 'Cup', date: '29-10-2026', courts: ['A', 'B', 'C'], competitions });

function home(competitions, props = {}) {
  const t = tournament(competitions);
  return render(
    <ViewerHome tournament={t} windowCompetitions={competitions} onSelectCompetition={vi.fn()}
      onAdminClick={vi.fn()} onOpenSchedule={vi.fn()} onOpenResults={vi.fn()} {...props} />,
  );
}

const nowSection = () => screen.getByTestId('home-now');
const card = (court) => screen.getByTestId(`home-court-${court}`);
const slotLabels = (el) => [...el.querySelectorAll('.slot-lbl')].map((n) => n.textContent.trim());
const slotRow = (el, label) => [...el.querySelectorAll('.court-slot')].find((r) => r.querySelector('.slot-lbl').textContent.trim() === label);

describe('the public home board (P3.4)', () => {
  it('Now holds every shiaijo, a running match with each side\'s score in its own cell, a shiaijo between matches with its own row', () => {
    home([teams, men]);
    const now = nowSection();
    expect(within(now).getByRole('heading', { level: 2 }).textContent).toBe('Now');
    expect(now.textContent).toContain('Live scores, every shiaijo');
    expect(slotLabels(now)).toEqual(['Shiaijo A', 'Shiaijo B', 'Shiaijo C']);

    const a = slotRow(now, 'Shiaijo A');
    expect(a.className).toContain('tw-match--running');
    expect(within(a).getByTestId('side-pts-shiro').textContent).toBe('Shiro score: individual victories 1, points won 2IV 1PW 2');
    expect(within(a).getByTestId('side-pts-aka').textContent).toBe('Aka score: individual victories 0, points won 1IV 0PW 1');
    // The running matches span two competitions, so each row names its own.
    expect(a.querySelector('.tw-match__comp').textContent).toBe('Teams');

    const b = slotRow(now, 'Shiaijo B');
    expect(within(b).getByTestId('side-pts-shiro').textContent).toBe('Shiro points: M');
    expect(within(b).getByTestId('side-pts-aka').className).toContain('side-pts--none');

    const c = slotRow(now, 'Shiaijo C');
    expect(c.className).toContain('court-slot--empty');
    expect(c.textContent).toContain('Between matches');
  });

  it('Now names the competition of a running match when another competition waits on the board', () => {
    const menWaitingOnly = { ...men, poolMatches: men.poolMatches.filter((m) => m.status !== 'running') };
    home([teams, menWaitingOnly]);
    const a = slotRow(nowSection(), 'Shiaijo A');
    expect(a.querySelector('.tw-match__comp').textContent).toBe('Teams');
  });

  it('Now omits the competition name when the whole board belongs to a single competition', () => {
    home([men]);
    const b = slotRow(nowSection(), 'Shiaijo B');
    expect(b.querySelector('.tw-match__comp')).toBeNull();
  });

  it('a team match just started, with no bouts and no teamResult yet, reads IV 0 PW 0 on each side', () => {
    const started = { ...teams, poolMatches: teams.poolMatches.map((m) => (m.status === 'running' ? { ...m, teamResult: undefined } : m)) };
    home([started, men]);
    const a = slotRow(nowSection(), 'Shiaijo A');
    expect(within(a).getByTestId('side-pts-shiro').textContent).toBe('Shiro score: individual victories 0, points won 0IV 0PW 0');
    expect(within(a).getByTestId('side-pts-aka').textContent).toBe('Aka score: individual victories 0, points won 0IV 0PW 0');
  });

  it('each shiaijo\'s card lists Next, Get ready and Go to court in the court-wide order, skipping a barred match', () => {
    home([teams, men]);
    const a = card('A');
    expect(within(a).getByRole('heading', { level: 3 }).textContent).toBe('Shiaijo A');
    // The card head names its competitions, the waiting ones first.
    expect(a.querySelector('.tw-court__sub').textContent).toBe('Men, Teams');
    expect(slotLabels(a)).toEqual(['Next', 'Get ready', 'Go to court']);
    expect(slotRow(a, 'Next').textContent).toContain('Owen Rodriguez');
    expect(slotRow(a, 'Next').querySelector('.slot-lbl').className).toContain('slot-lbl--next');
    // York Cranes v Renshin Coral is barred: Get ready is the match after it.
    expect(a.textContent).not.toContain('York Cranes');
    expect(slotRow(a, 'Get ready').textContent).toContain('Mushin Jade');
    expect(slotRow(a, 'Get ready').querySelector('.slot-lbl').className).toContain('slot-lbl--ready');
    expect(slotRow(a, 'Go to court').textContent).toContain('Herman Melville');
    expect(slotRow(a, 'Go to court').querySelector('.slot-lbl').className).toContain('slot-lbl--court');
    // A card mixing competitions names each row's; a waiting match shows no score.
    expect(slotRow(a, 'Get ready').querySelector('.tw-match__comp').textContent).toBe('Teams');
    expect(a.querySelector('.side-pts')).toBeNull();
    // Only the first three waiting matches.
    expect(a.textContent).not.toContain('Parker Lewis');
    expect(a.textContent).not.toContain('Nothing else waiting');
  });

  it('a shiaijo with fewer matches left shows what it has, then says nothing else is waiting', () => {
    home([teams, men]);
    const b = card('B');
    expect(slotLabels(b)).toEqual(['Next']);
    expect(b.textContent).toContain('Nothing else waiting on this shiaijo.');
    // One competition on the card: the head names it and the rows do not.
    expect(b.querySelector('.tw-court__sub').textContent).toBe('Men');
    expect(b.querySelector('.tw-match__comp')).toBeNull();
  });

  it('a shiaijo running its last match shows in Now, and its card says nothing else is waiting', () => {
    const last = { ...men, poolMatches: men.poolMatches.filter((m) => m.court !== 'B' || m.status === 'running') };
    home([teams, last]);
    expect(slotLabels(nowSection())).toContain('Shiaijo B');
    expect(slotLabels(card('B'))).toEqual([]);
    expect(card('B').textContent).toContain('Nothing else waiting on this shiaijo.');
  });

  it('the shiaijo filter narrows the board to one shiaijo', async () => {
    home([teams, men]);
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox', { name: 'Filter by shiaijo' }), { target: { value: 'B' } });
    });
    expect(slotLabels(nowSection())).toEqual(['Shiaijo B']);
    expect(screen.queryByTestId('home-court-A')).toBeNull();
    expect(screen.getByTestId('home-court-B')).toBeTruthy();
  });

  it('an empty window reads as one line', () => {
    const quiet = { ...men, poolMatches: [] };
    home([{ ...teams, poolMatches: [] }, quiet]);
    expect(screen.getByTestId('home-board-none').textContent).toBe(
      "No match is running or waiting on any shiaijo right now. Each competition's page has its full schedule.");
    expect(screen.queryByTestId('home-next')).toBeNull();
  });

  it('tapping a slot opens the match card for that match', async () => {
    home([teams, men]);
    await act(async () => { fireEvent.click(slotRow(card('A'), 'Next')); });
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('Owen Rodriguez');
  });

  it('the competition card counts from the window\'s matchCounts and shows no "now" badge; Full schedule reads Every match', () => {
    home([teams, men]);
    const teamsCard = [...document.querySelectorAll('.vlist-item--comp')].find((el) => el.textContent.includes('Teams'));
    expect(teamsCard.querySelector('.vlist-item__pct').textContent).toBe('8 matches / 36');
    expect(document.body.textContent).not.toMatch(/\bnow\b/);
    expect(document.querySelector('.viewer-nav-card__sub').textContent).toBe('Every match');
    // The old strips are gone.
    expect(document.querySelector('.hero-running')).toBeNull();
    expect(document.querySelector('.viewer__upnext-title')).toBeNull();
  });

  it('Full schedule names the calendar when there is one', () => {
    home([teams, men], { tournament: { ...tournament([teams, men]), hasCalendar: true } });
    expect(document.querySelector('.viewer-nav-card__sub').textContent).toBe('Calendar and every match');
  });

  it('a slot shows the projected time the pace lookup gives over the window, from the finished match it carries', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 29, 9, 30, 0));
    // The window keeps the court's last finished match the estimate reads: it
    // finished 20 minutes late, so the waiting match projects to ~09:50.
    const morning = {
      id: 'c1', name: 'Morning Cup', date: '29-10-2026', startTime: '09:00', slotMinutes: 10,
      courts: ['A'], status: 'pools', players: [], matchCounts: { done: 1, total: 2 },
      poolMatches: [pool('m1', {
        court: 'A', status: 'completed', scheduledAt: '09:00', modifiedAt: new Date(2026, 9, 29, 9, 30, 0).getTime(),
        sideA: p('p1', 'Yamada'), sideB: p('p2', 'Tanaka'), winner: p('p2', 'Tanaka'), ipponsB: ['M'],
      })],
    };
    const afternoon = {
      id: 'c2', name: 'Afternoon Cup', date: '29-10-2026', startTime: '09:30', slotMinutes: 10,
      courts: ['A'], status: 'pools', players: [], matchCounts: { done: 0, total: 1 },
      poolMatches: [pool('m2', {
        court: 'A', status: 'scheduled', scheduledAt: '09:30', queuePosition: 1,
        sideA: p('p3', 'Sato'), sideB: p('p4', 'Suzuki'),
      })],
    };
    const window_ = [morning, afternoon];
    const lookup = courtPaceLookup(window_, { now: 9 * 60 + 30, today: '29-10-2026' });
    home(window_, { paceLookup: lookup });
    const next = slotRow(card('A'), 'Next');
    const projected = next.querySelector('.pace-projected');
    expect(projected).toBeTruthy();
    expect(projected.querySelector('[aria-hidden="true"]').textContent).toBe('~09:50');
    expect(next.querySelector('.tw-match__time').textContent).not.toContain('09:30');
    // The finished match is the estimate's, never a stage.
    expect(document.body.textContent).not.toContain('Yamada');
  });

  describe('a knockout match still waiting for its sides, which the window carries for the estimate', () => {
    const stubbed = STUBBED_GLOBALS.hasBothSides;
    // The page's own rule for "both sides known", which a "Winner of ..." and a
    // "Pool A-1st" side do not pass; the stub above lets any name through.
    beforeAll(async () => {
      window.hasBothSides = (await import('../../admin_helpers.jsx')).hasBothSides;
    });
    afterAll(() => { window.hasBothSides = stubbed; });

    const at = (h, m) => new Date(2026, 9, 29, h, m, 0).getTime();
    // Shiaijo A runs 20 minutes late. Its next matches in court order are the
    // semifinal at 11:00, still "Winner of ...", then two of Men at 11:05 and 11:20.
    const menOnA = {
      id: 'ci', name: 'Men', date: '29-10-2026', startTime: '09:00', slotMinutes: 10, kind: 'individual',
      courts: ['A'], status: 'pools', players: [], matchCounts: { done: 1, total: 3 },
      poolMatches: [
        pool('Pool A-0', { court: 'A', status: 'completed', scheduledAt: '09:30', modifiedAt: at(10, 0), sideA: p('p1', 'Yamada'), sideB: p('p2', 'Tanaka') }),
        pool('Pool A-1', { court: 'A', status: 'scheduled', scheduledAt: '11:05', queuePosition: 2, sideA: p('p3', 'Sato'), sideB: p('p4', 'Suzuki') }),
        pool('Pool A-2', { court: 'A', status: 'scheduled', scheduledAt: '11:20', queuePosition: 3, sideA: p('p5', 'Kato'), sideB: p('p6', 'Abe') }),
      ],
    };
    const semi = (fields) => pool('m-r2-0', {
      status: 'scheduled', court: 'A', scheduledAt: '11:00', queuePosition: 1,
      sideA: p('', 'Winner of r1-m1'), sideB: p('k3', 'Mori'), ...fields,
    });
    const knockout = (rounds) => ({
      id: 'ko', name: 'Women', date: '29-10-2026', startTime: '09:00', slotMinutes: 10, knockoutSlotMinutes: 10,
      kind: 'individual', format: 'knockout', courts: ['A', 'B'], status: 'knockout', players: [],
      matchCounts: { done: 0, total: 1 }, poolMatches: [], bracket: { rounds },
    });
    const quarter = pool('m-r1-0', {
      status: 'running', court: 'B', scheduledAt: '10:00', sideA: p('k1', 'Ito'), sideB: p('k2', 'Ono'),
    });
    const homeAt10 = (competitions) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(at(10, 0)));
      const lookup = courtPaceLookup(competitions, { now: 10 * 60, today: '29-10-2026' });
      home(competitions, { paceLookup: lookup });
      return lookup;
    };
    const timeOf = (row) => row.querySelector('.pace-projected [aria-hidden="true"]').textContent;

    it('is listed nowhere, and the match after it starts once it is done', () => {
      homeAt10([menOnA, knockout([[quarter], [semi()], []])]);
      const a = card('A');
      expect(slotLabels(a)).toEqual(['Next', 'Get ready']);
      expect(slotRow(a, 'Next').textContent).toContain('Sato');
      expect(document.body.textContent).not.toContain('Winner of');
      expect(document.body.textContent).not.toContain('Mori');
      // 11:05 is 20 late, and the semifinal holds the shiaijo from ~11:20 to ~11:30.
      expect(timeOf(slotRow(a, 'Next'))).toBe('~11:30');
      expect(timeOf(slotRow(a, 'Get ready'))).toBe('~11:40');
    });

    it('a "Pool A-1st" side is listed nowhere either', () => {
      homeAt10([menOnA, knockout([[], [semi({ sideA: p('', 'Pool A-1st') })], []])]);
      expect(slotRow(card('A'), 'Next').textContent).toContain('Sato');
      expect(document.body.textContent).not.toContain('Pool A-1st');
    });

    it('the round after a running match has an estimate the home never shows', () => {
      // The semifinal its winner goes to is alone on Shiaijo C, 30 minutes overdue.
      const lookup = homeAt10([knockout([[quarter], [semi({ court: 'C', scheduledAt: '09:30' })], []])]);
      expect(lookup.byMatch.get(paceKey('ko', 'm-r2-0')).display.text).toBe('~10:00');
      expect(slotLabels(nowSection())).toEqual(['Shiaijo B']);
      expect(screen.queryByTestId('home-court-C')).toBeNull();
      expect(document.body.textContent).not.toContain('Winner of');
      expect(document.querySelector('.pace-projected')).toBeNull();
    });
  });
});

describe('homeBoardCourts', () => {
  const m = (court, status, extra = {}) => ({ id: `${court}-${status}`, court, status, compName: 'X', ...extra });

  it('orders by the tournament\'s court list, then any other court, and leaves out a shiaijo with nothing running or waiting', () => {
    const courts = homeBoardCourts([
      m('Z', 'scheduled', { queuePosition: 1 }), m('B', 'running'), m('A', 'scheduled', { queuePosition: 1 }),
      m('C', 'completed'),
    ], ['A', 'B', 'C']);
    expect(courts.map((c) => c.court)).toEqual(['A', 'B', 'Z']);
  });

  it('floors Next on the day it is given, so a day that turns over asks again', () => {
    const rows = [
      m('A', 'scheduled', { queuePosition: 1, compDate: '01-01-2026' }),
      m('A', 'scheduled', { id: 'later', queuePosition: 2, compDate: '05-12-2026' }),
    ];
    expect(homeBoardCourts(rows, ['A'], 'all', '05-12-2026')[0].next.id).toBe('later');
    expect(homeBoardCourts(rows, ['A'], 'all', '01-01-2026')[0].next.id).toBe('A-scheduled');
  });

  it('leaves out a shiaijo whose only waiting match is barred', () => {
    const courts = homeBoardCourts([
      m('A', 'scheduled', { queuePosition: 1, ineligibleSides: { b: 'kiken-voluntary' } }),
    ], ['A']);
    expect(courts).toEqual([]);
  });
});
