// P4.2: a Completed row on the court console puts each side's marks in that
// side's own tinted cell, a second row under the names, so no figure reads as
// the other side's. Team: "IV n PW n"; individual: the waza letters, a muted
// dash for none, a decision's mark on its winner. The editor's pool match list
// (PoolNumberedMatchRow under ShiaijoContext) shows two tinted chips in its
// middle, one beside each side, and "vs" while unscored; the public pages that
// share the row keep their single middle score.

import React from 'react';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

let restoreGlobals;
let ShiaijoQueueRow, PoolNumberedMatchRow, PoolsViewer, ShiaijoContext;

beforeAll(async () => {
  // bracket.jsx sets the window.* score helpers the public middle reads
  // (matchStateCell); imported first so the stubs below still win.
  await import('../../bracket.jsx');
  ({ PoolNumberedMatchRow, PoolsViewer } = await import('../../viewer_standings.jsx'));
  restoreGlobals = installWindowStubs({
    CourtPicker: () => null,
    Icon: ({ name }) => <span>{name}</span>,
    formatIpponsScore: () => '',
  });
  ({ ShiaijoQueueRow } = await import('../../admin_shiaijo_queue.jsx'));
  ({ ShiaijoContext } = await import('../../admin_shiaijo_context.jsx'));
});
afterAll(() => restoreGlobals());
afterEach(cleanup);

const SHIRO = { id: 'p-shiro', name: 'Shiro Person' };
const AKA = { id: 'p-aka', name: 'Aka Person' };
const done = (over = {}) => ({
  id: 'Pool A-0', compId: 'c1', compName: 'Cup', court: 'A', status: 'completed', phase: 'pool',
  poolName: 'Pool A', scheduledAt: '09:00', sideA: AKA, sideB: SHIRO, sideAId: AKA.id, sideBId: SHIRO.id,
  ...over,
});
const row = (m) => render(<ShiaijoQueueRow m={m} scheduled={[]} courts={['A']} />);
const result = (c) => c.querySelector('.shiaijo-qrow__result');

describe('a Completed console row, scores by side', () => {
  it('shows an individual side its letters in its own cell, and a muted dash for none', () => {
    const { container } = row(done({ winner: SHIRO, decision: 'fought', ipponsB: ['M', 'K'], ipponsA: [] }));
    const r = result(container);
    const cells = r.querySelectorAll('.side-fill--shiro, .side-fill--aka');
    expect(cells).toHaveLength(2);
    expect(cells[0].className).toContain('side-fill--shiro');
    expect(cells[1].className).toContain('side-fill--aka');
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro points: MK');
    expect(cells[0].contains(screen.getByTestId('side-pts-shiro'))).toBe(true);
    const aka = screen.getByTestId('side-pts-aka');
    expect(cells[1].contains(aka)).toBe(true);
    expect(aka.className).toContain('side-pts--none');
    expect(aka.querySelector('.sr-only').textContent).toBe('Aka: no points');
  });

  it('shows a team side its IV and PW, labels kept, in its own cell', () => {
    const { container } = row(done({
      compKind: 'team', teamSize: 3, winner: SHIRO, decision: 'fought',
      teamResult: { shiroIV: 2, akaIV: 1, shiroPW: 3, akaPW: 1 }, subResults: [{}],
    }));
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro score: individual victories 2, points won 3IV 2PW 3');
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka score: individual victories 1, points won 1IV 1PW 1');
    expect(result(container).querySelectorAll('[data-testid^="side-pts-"]')).toHaveLength(2);
  });

  it('keeps a team decision mark beside the team name only, never again in its cell', () => {
    const { container } = row(done({
      compKind: 'team', teamSize: 3, winner: SHIRO, decision: 'kiken', decisionBy: 'aka',
      teamResult: { shiroIV: 3, akaIV: 0, shiroPW: 6, akaPW: 0 }, subResults: [{}],
    }));
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka score: individual victories 0, points won 0IV 0PW 0');
    expect((container.textContent.match(/Kiken/g) || []).length).toBe(1);
  });

  it('puts a decision on its winner', () => {
    const { container } = row(done({ winner: AKA, decision: 'fusensho', ipponsA: [], ipponsB: [] }));
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka points: ○○Fus.');
    expect(screen.getByTestId('side-pts-shiro').className).toContain('side-pts--none');
    expect(screen.getByTestId('qrow-result-middle').textContent).toBe('');
    expect(result(container)).not.toBeNull();
  });

  // The row is EXPANDED (side by side with a centre column), so it has a
  // middle, and the middle mark lands there (operator ruling 2026-12-10).
  it('puts a tied individual match\'s X in the centre, not in either cell', () => {
    for (const tie of [{ decision: 'hikiwake' }, { decision: 'fought', score: { type: 'hikiwake' } }]) {
      const { unmount } = row(done({ winner: null, ipponsA: ['M'], ipponsB: ['K'], ...tie }));
      expect(screen.getByTestId('qrow-result-middle').textContent).toBe('X');
      expect(screen.getByTestId('qrow-result-middle').getAttribute('aria-hidden')).toBeNull();
      expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro points: K');
      expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka points: M');
      expect(screen.getByTestId('side-pts-shiro').querySelector('.side-pts__k')).toBeNull();
      expect(screen.getByTestId('side-pts-aka').querySelector('.side-pts__k')).toBeNull();
      unmount();
    }
  });

  it('puts (E) in the centre of an overtime match, with each side\'s marks in its own cell', () => {
    row(done({ winner: AKA, decision: 'hantei', decidedByHantei: true, encho: { periodCount: 1 }, ipponsB: ['M'], ipponsA: ['K'] }));
    expect(screen.getByTestId('qrow-result-middle').textContent).toBe('(E)');
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro points: M');
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka points: KHt');
    expect(screen.getByTestId('side-pts-shiro').textContent).not.toContain('(E)');
    expect(screen.getByTestId('side-pts-aka').textContent).not.toContain('(E)');
  });

  it('leaves a team encounter\'s centre empty: its marks land on the bout rows', () => {
    row(done({
      compKind: 'team', teamSize: 3, winner: null, decision: 'hikiwake', encho: { periodCount: 1 },
      teamResult: { shiroIV: 1, akaIV: 1, shiroPW: 2, akaPW: 2 }, subResults: [{}],
    }));
    expect(screen.getByTestId('qrow-result-middle').textContent).toBe('');
  });

  it('keeps a plain "vs" middle empty and hidden from assistive technology, and draws no result row before the match is done', () => {
    const { container, unmount } = row(done({ winner: SHIRO, ipponsB: ['M'], ipponsA: [] }));
    const vs = result(container).querySelector('.shiaijo-qrow__vs');
    expect(vs.textContent).toBe('');
    expect(vs.getAttribute('aria-hidden')).toBe('true');
    unmount();
    const { container: c2 } = row(done({ status: 'scheduled' }));
    expect(result(c2)).toBeNull();
  });

  it('announces each side once in a result cell', () => {
    const { container } = row(done({ winner: SHIRO, decision: 'fought', ipponsB: ['M', 'K'], ipponsA: [] }));
    const cells = result(container).querySelectorAll('.side-fill--shiro, .side-fill--aka');
    expect(cells).toHaveLength(2);
    expect(cells[0].textContent).toBe('Shiro points: MK');
    expect(cells[1].textContent).toBe('Aka: no points–');
    expect(cells[0].textContent).not.toMatch(/Shiro: Shiro/);
    expect(cells[1].textContent).not.toMatch(/Aka: Aka/);
  });
});

const chips = (c) => c.querySelector('.pts-split');

describe('the editor pool match list, scores by side', () => {
  it('puts each individual side its letters in a chip of its own tint, Shiro left and Aka right', () => {
    const { container } = render(<PoolNumberedMatchRow scoresBySide isTeam={false} num={1}
      m={done({ winner: SHIRO, decision: 'fought', ipponsB: ['M', 'K'], ipponsA: ['D'] })} />);
    const split = chips(container);
    expect(split).not.toBeNull();
    expect(split.className).toContain('pool-match-numbered-row__score');
    const [left, right] = split.children;
    expect(left.className).toContain('side-fill--shiro');
    expect(right.className).toContain('side-fill--aka');
    expect(left.contains(screen.getByTestId('side-pts-shiro'))).toBe(true);
    expect(right.contains(screen.getByTestId('side-pts-aka'))).toBe(true);
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro points: MK');
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka points: D');
    // The chips sit between the two side cells, Shiro's name first.
    const row = container.firstChild;
    const kids = Array.from(row.children);
    expect(kids.indexOf(split)).toBeGreaterThan(kids.findIndex((k) => k.className.includes('--shiro')));
    expect(kids.indexOf(split)).toBeLessThan(kids.findIndex((k) => k.className.includes('--aka')));
  });

  it('gives a team side its IV and PW, and a team match just started reads zero on each side', () => {
    const { container, unmount } = render(<PoolNumberedMatchRow scoresBySide isTeam num={1}
      m={done({ winner: SHIRO, decision: 'fought', teamResult: { shiroIV: 2, akaIV: 1, shiroPW: 3, akaPW: 1 }, subResults: [{}] })} />);
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro score: individual victories 2, points won 3IV 2PW 3');
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka score: individual victories 1, points won 1IV 1PW 1');
    expect(chips(container).children[0].className).toContain('pts-split__s--team');
    unmount();
    render(<PoolNumberedMatchRow scoresBySide isTeam num={1} m={done({ status: 'running', winner: null })} />);
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro score: individual victories 0, points won 0IV 0PW 0');
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka score: individual victories 0, points won 0IV 0PW 0');
  });

  it('marks a decision on its winner and X on both sides of a tie', () => {
    const { unmount } = render(<PoolNumberedMatchRow scoresBySide isTeam={false} num={1}
      m={done({ winner: AKA, decision: 'fusensho', ipponsA: [], ipponsB: [] })} />);
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka points: ○○Fus.');
    expect(screen.getByTestId('side-pts-shiro').className).toContain('side-pts--none');
    unmount();
    render(<PoolNumberedMatchRow scoresBySide isTeam={false} num={1}
      m={done({ winner: null, decision: 'hikiwake', ipponsA: [], ipponsB: [] })} />);
    expect(screen.getByTestId('side-pts-shiro').querySelector('.side-pts__k').textContent).toBe('X');
    expect(screen.getByTestId('side-pts-aka').querySelector('.side-pts__k').textContent).toBe('X');
  });

  it('keeps a team decision mark beside the team name only, never again in its chip', () => {
    const { container } = render(<PoolNumberedMatchRow scoresBySide isTeam num={1}
      m={done({ compKind: 'team', teamSize: 3, winner: SHIRO, decision: 'kiken', decisionBy: 'aka',
        teamResult: { shiroIV: 3, akaIV: 0, shiroPW: 6, akaPW: 0 }, subResults: [{}] })} />);
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka score: individual victories 0, points won 0IV 0PW 0');
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro score: individual victories 3, points won 6IV 3PW 6');
    expect((container.textContent.match(/Kiken/g) || []).length).toBe(1);
  });

  it('keeps a team kiken mark beside the team name even with empty subResults', () => {
    const { container, unmount } = render(<PoolNumberedMatchRow scoresBySide isTeam num={1}
      m={done({ compKind: 'team', teamSize: 3, winner: SHIRO, decision: 'kiken', decisionBy: 'aka',
        teamResult: { shiroIV: 3, akaIV: 0, shiroPW: 6, akaPW: 0 }, subResults: [] })} />);
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka score: individual victories 0, points won 0IV 0PW 0');
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro score: individual victories 3, points won 6IV 3PW 6');
    expect((container.textContent.match(/Kiken/g) || []).length).toBe(1);
    expect(container.querySelector('.pool-match-numbered-row__side--aka').textContent).toContain('Kiken');
    expect(chips(container).textContent).not.toContain('Kiken');
    unmount();
    const { container: noResult } = render(<PoolNumberedMatchRow scoresBySide isTeam num={1}
      m={done({ compKind: 'team', teamSize: 3, winner: SHIRO, decision: 'kiken', decisionBy: 'aka', subResults: [] })} />);
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka score: individual victories 0, points won 0IV 0PW 0');
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro score: individual victories 0, points won 0IV 0PW 0');
    expect((noResult.textContent.match(/Kiken/g) || []).length).toBe(1);
    expect(noResult.querySelector('.pool-match-numbered-row__side--aka').textContent).toContain('Kiken');
    expect(chips(noResult).textContent).not.toContain('Kiken');
  });

  it('keeps "vs" in the middle while the match is unscored', () => {
    const { container } = render(<PoolNumberedMatchRow scoresBySide isTeam={false} num={1} m={done({ status: 'scheduled' })} />);
    expect(chips(container)).toBeNull();
    expect(container.querySelector('.pool-match-numbered-row__score').textContent).toBe('vs');
  });

  it('leaves the public row its single middle score when the prop is not passed', () => {
    const { container } = render(<PoolNumberedMatchRow num={1}
      m={done({ winner: SHIRO, decision: 'fought', ipponsB: ['M'], ipponsA: [] })} />);
    expect(chips(container)).toBeNull();
    expect(container.querySelector('[data-testid^="side-pts-"]')).toBeNull();
    expect(container.querySelector('.pool-match-numbered-row__score')).not.toBeNull();
  });
});

describe('the court console context passes scoresBySide to its lists', () => {
  const seen = {};
  let restore;
  beforeAll(() => {
    restore = installWindowStubs({
      leagueAwareLabel: (_f, name, fallback) => name || fallback,
      PoolsViewer: (props) => { seen.pools = props; return <div data-testid="pools-viewer" />; },
      LeagueStandingsViewer: (props) => { seen.league = props; return <div data-testid="league-viewer" />; },
      API: { fetchCompetitionDetails: async () => ({ pools: [{ poolName: 'Pool A', players: [] }], standings: {}, poolMatches: [] }) },
    });
  });
  afterAll(() => restore());

  it('opts the pool list in', async () => {
    render(<ShiaijoContext match={done({ status: 'running' })} competitions={[{ id: 'c1', poolMatches: [] }]} court="A" open onToggle={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('pools-viewer')).toBeTruthy());
    expect(seen.pools.scoresBySide).toBe(true);
  });

  it('opts the league list in', () => {
    render(<ShiaijoContext match={done({ compFormat: 'league' })} competitions={[{ id: 'c1', poolMatches: [] }]} court="A" open onToggle={() => {}} />);
    expect(screen.getByTestId('league-viewer')).toBeTruthy();
    expect(seen.league.scoresBySide).toBe(true);
  });
});

describe('the court console pool list overlays live running scores from the court feed', () => {
  let restore;
  const staleDetailMatch = done({
    id: 'Pool A-1',
    status: 'running',
    winner: null,
    ipponsA: [],
    ipponsB: [],
  });
  const liveFeedMatch = done({
    id: 'Pool A-1',
    status: 'running',
    winner: null,
    ipponsA: ['D'],
    ipponsB: ['M', 'K'],
  });

  beforeAll(() => {
    restore = installWindowStubs({
      leagueAwareLabel: (_f, name, fallback) => name || fallback,
      PoolsViewer,
      API: {
        fetchCompetitionDetails: async () => ({
          pools: [{ poolName: 'Pool A', players: [SHIRO, AKA] }],
          standings: {},
          poolMatches: [staleDetailMatch],
        }),
      },
    });
  });
  afterAll(() => restore());

  it('shows live ippons from the court feed when the cached detail still has none', async () => {
    render(
      <ShiaijoContext
        match={liveFeedMatch}
        competitions={[{ id: 'c1', name: 'Cup', poolMatches: [liveFeedMatch] }]}
        court="A"
        open
        onToggle={() => {}}
      />
    );
    await waitFor(() => expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro points: MK'));
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka points: D');
  });
});
