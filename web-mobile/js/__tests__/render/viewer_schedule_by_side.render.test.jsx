// P3.5: the public schedule's rows (TWMatch) put each side's score in that
// side's own tinted cell and have no third score column, for an individual
// match and a team match alike. A queued match shows no score; a result mark
// (Kiken, Fus.) rides the side it names, once.
import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, beforeAll, afterEach } from 'vitest';

const SHIRO = { id: 'p-shiro', name: 'Shiro Person', dojo: 'Nara' };
const AKA = { id: 'p-aka', name: 'Aka Person', dojo: 'Osaka' };

const base = {
  id: 'Pool A-1', compId: 'c1', compName: 'Open', phase: 'pool', poolName: 'Pool A',
  court: 'A', scheduledAt: '10:00', sideA: AKA, sideB: SHIRO,
};
const individual = { ...base, compKind: '', teamSize: 0 };
const team = { ...base, compKind: 'team', teamSize: 3 };

let TWMatch, ViewerSchedule;
beforeAll(async () => {
  ({ TWMatch, ViewerSchedule } = await import('../../viewer_schedule.jsx'));
});
afterEach(() => cleanup());

const row = (container) => container.querySelector('.tw-match');
const cell = (container, side) => container.querySelector(`.side-fill--${side}`);

describe('the public schedule row puts each side\'s score in its own cell', () => {
  it('has two columns: the meta block and the players, no score column', () => {
    const m = { ...individual, status: 'completed', winner: SHIRO, decision: 'fought', ipponsB: ['M'], ipponsA: [] };
    const { container } = render(<TWMatch m={m} />);
    const tw = row(container);
    expect(tw.className).toContain('tw-match--by-side');
    expect(Array.from(tw.children).map((c) => c.className)).toEqual(['tw-match__meta', 'tw-match__players']);
  });

  it('shows an individual finished match as letters in the scorer\'s cell and a dash in the other', () => {
    const m = { ...individual, status: 'completed', winner: SHIRO, decision: 'fought', ipponsB: ['M', 'K'], ipponsA: [] };
    const { container } = render(<TWMatch m={m} />);
    const shiro = cell(container, 'shiro');
    const aka = cell(container, 'aka');
    expect(shiro.querySelector('[data-testid="side-pts-shiro"]').textContent).toBe('Shiro points: MK');
    expect(aka.querySelector('[data-testid="side-pts-aka"]').className).toContain('side-pts--none');
    expect(screen.getByTestId('side-pts-aka').querySelector('.sr-only').textContent).toBe('Aka: no points');
    // The figures are in the cells, never beside the row.
    expect(shiro.contains(screen.getByTestId('side-pts-shiro'))).toBe(true);
    expect(aka.contains(screen.getByTestId('side-pts-aka'))).toBe(true);
  });

  it('shows a team match as IV and PW in each side\'s own cell', () => {
    const m = {
      ...team, status: 'completed', winner: SHIRO, decision: 'fought', subResults: [{}],
      teamResult: { shiroIV: 2, akaIV: 1, shiroPW: 3, akaPW: 1 },
    };
    const { container } = render(<TWMatch m={m} />);
    expect(cell(container, 'shiro').querySelector('.side-pts').textContent).toBe('Shiro score: individual victories 2, points won 3IV 2PW 3');
    expect(cell(container, 'aka').querySelector('.side-pts').textContent).toBe('Aka score: individual victories 1, points won 1IV 1PW 1');
  });

  it('shows a team match just started as IV 0 PW 0 on each side, not "no points"', () => {
    const m = { ...team, status: 'running', teamResult: { shiroIV: 0, akaIV: 0, shiroPW: 0, akaPW: 0 } };
    const { container } = render(<TWMatch m={m} />);
    expect(row(container).className).toContain('tw-match--running');
    expect(cell(container, 'shiro').querySelector('.side-pts').textContent).toContain('IV 0');
    expect(cell(container, 'aka').querySelector('.side-pts').textContent).toContain('PW 0');
    expect(container.querySelector('.side-pts--none')).toBeNull();
  });

  it('shows a queued match with no score in either cell', () => {
    const m = { ...individual, status: 'scheduled', ipponsB: ['M'], ipponsA: [] };
    const { container } = render(<TWMatch m={m} />);
    expect(container.querySelector('.side-pts')).toBeNull();
    const t = { ...team, status: 'scheduled', teamResult: { shiroIV: 1, akaIV: 0, shiroPW: 1, akaPW: 0 } };
    cleanup();
    const second = render(<TWMatch m={t} />);
    expect(second.container.querySelector('.side-pts')).toBeNull();
  });

  it('puts a decision\'s mark on the side it names, once, in an individual match', () => {
    const m = { ...individual, status: 'completed', winner: AKA, decision: 'fusensho', ipponsA: [], ipponsB: [] };
    const { container } = render(<TWMatch m={m} />);
    expect(cell(container, 'aka').querySelector('.side-pts').textContent).toBe('Aka points: ○○Fus.');
    expect(cell(container, 'shiro').querySelector('.side-pts--none')).not.toBeNull();
    expect((container.textContent.match(/Fus\./g) || []).length).toBe(1);
  });

  it('puts a team match\'s Kiken beside the withdrawn side\'s score, not its name', () => {
    const m = {
      ...team, status: 'completed', winner: SHIRO, decision: 'kiken', subResults: [{}],
      teamResult: { shiroIV: 0, akaIV: 0, shiroPW: 0, akaPW: 0 },
    };
    const { container } = render(<TWMatch m={m} />);
    const aka = cell(container, 'aka');
    expect(aka.querySelector('.side-pts').textContent).toBe('Aka score: individual victories 0, points won 0IV 0PW 0Kiken');
    expect(aka.querySelector('.msb-name__text').textContent).not.toContain('Kiken');
    expect((container.textContent.match(/Kiken/g) || []).length).toBe(1);
  });
});

describe('the public schedule names each shiaijo card as a level-2 heading', () => {
  it('renders each shiaijo card title as an h2 under the Schedule h1', () => {
    const tournament = {
      name: 'Kanto Open',
      courts: ['A', 'B'],
      competitions: [
        {
          id: 'c1',
          name: 'Open',
          format: 'mixed',
          status: 'pools',
          players: [SHIRO, AKA],
          poolMatches: [
            { ...individual, id: 'Pool A-1', poolName: 'Pool A', court: 'A', status: 'scheduled' },
            { ...individual, id: 'Pool B-1', poolName: 'Pool B', court: 'B', status: 'scheduled' },
          ],
        },
      ],
    };
    render(<ViewerSchedule tournament={tournament} onBack={() => {}} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Schedule');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Shiaijo A',
      'Shiaijo B',
    ]);
  });
});
