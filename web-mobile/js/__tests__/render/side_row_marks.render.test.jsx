// P3.3: a row cell carries its side's marks. SideCell draws the cell's own score
// at its right end, for an individual match and a team match alike, with the
// screen-reader words ("no points", "score") and the muted dash.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { SideCell, SidePoints, sidePointsFor } from '../../side_cell.jsx';

const SHIRO = { id: 'p-shiro', name: 'Shiro Person' };
const AKA = { id: 'p-aka', name: 'Aka Person' };

const Row = ({ match, isTeam }) => (
  <div>
    <SideCell side="shiro" className="cell" points={sidePointsFor(match, 'shiro', isTeam)}>Shiro Person</SideCell>
    <SideCell side="aka" className="cell" points={sidePointsFor(match, 'aka', isTeam)}>Aka Person</SideCell>
  </div>
);

describe('a side cell carries its own score', () => {
  it('shows a team side its IV and PW with the labels', () => {
    const m = {
      status: 'completed', sideA: AKA, sideB: SHIRO, winner: SHIRO, decision: 'fought',
      teamResult: { shiroIV: 1, akaIV: 0, shiroPW: 2, akaPW: 1 }, subResults: [{}],
    };
    render(<Row match={m} />);
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro score: individual victories 1, points won 2IV 1PW 2');
    expect(screen.getByTestId('side-pts-aka').textContent).toBe('Aka score: individual victories 0, points won 1IV 0PW 1');
  });

  it('shows a team match just started as IV 0 PW 0 on each side', () => {
    const m = { status: 'running', sideA: AKA, sideB: SHIRO, teamResult: { shiroIV: 0, akaIV: 0, shiroPW: 0, akaPW: 0 } };
    render(<Row match={m} />);
    expect(screen.getByTestId('side-pts-shiro').textContent).toContain('IV 0');
    expect(screen.getByTestId('side-pts-aka').textContent).toContain('PW 0');
  });

  it('reads a team side score aloud in full and hides the visible IV/PW figures from assistive technology', () => {
    const m = {
      status: 'completed', sideA: AKA, sideB: SHIRO, winner: SHIRO, decision: 'fought',
      teamResult: { shiroIV: 2, akaIV: 1, shiroPW: 3, akaPW: 1 }, subResults: [{}],
    };
    render(<Row match={m} />);
    const shiro = screen.getByTestId('side-pts-shiro');
    expect(shiro.querySelector('.sr-only').textContent).toBe('Shiro score: individual victories 2, points won 3');
    const vis = shiro.querySelector('[aria-hidden="true"]');
    expect(vis).not.toBeNull();
    expect(vis.textContent).toBe('IV 2PW 3');
  });

  it('shows an individual side its letters, and a muted dash that reads "no points" for none', () => {
    const m = { status: 'completed', sideA: AKA, sideB: SHIRO, winner: SHIRO, decision: 'fought', ipponsB: ['M'], ipponsA: [] };
    render(<Row match={m} />);
    expect(screen.getByTestId('side-pts-shiro').textContent).toBe('Shiro points: M');
    const aka = screen.getByTestId('side-pts-aka');
    expect(aka.className).toContain('side-pts--none');
    expect(aka.textContent).toBe('Aka: no points–');
    expect(aka.querySelector('[aria-hidden="true"]').textContent).toBe('–');
    expect(aka.querySelector('.sr-only').textContent).toBe('Aka: no points');
  });

  it('shows an individual match just started as a dash on both sides', () => {
    const m = { status: 'running', sideA: AKA, sideB: SHIRO, ipponsA: [], ipponsB: [] };
    render(<Row match={m} />);
    expect(screen.getByTestId('side-pts-shiro').className).toContain('side-pts--none');
    expect(screen.getByTestId('side-pts-aka').className).toContain('side-pts--none');
  });

  it('puts a decision on the winner as maru and its mark, and the loser a dash', () => {
    const m = { status: 'completed', sideA: AKA, sideB: SHIRO, winner: AKA, decision: 'fusensho', ipponsA: [], ipponsB: [] };
    render(<Row match={m} />);
    const aka = screen.getByTestId('side-pts-aka');
    expect(aka.textContent).toBe('Aka points: ○○Fus.');
    expect(aka.querySelector('.side-pts__k').textContent).toBe('Fus.');
    expect(screen.getByTestId('side-pts-shiro').className).toContain('side-pts--none');
  });

  it('shows a tied individual match as an X on each side, so it never reads as unscored', () => {
    const m = { status: 'completed', sideA: AKA, sideB: SHIRO, winner: null, decision: 'hikiwake', ipponsA: [], ipponsB: [] };
    render(<Row match={m} />);
    for (const side of ['shiro', 'aka']) {
      const cell = screen.getByTestId(`side-pts-${side}`);
      expect(cell.className).toContain('side-pts--none');
      expect(cell.querySelector('.side-pts__k').textContent).toBe('X');
    }
  });

  it('keeps the score after the name, inside the tinted cell, with the cell side label first', () => {
    const m = { status: 'completed', sideA: AKA, sideB: SHIRO, winner: SHIRO, decision: 'fought', ipponsB: ['M'], ipponsA: [] };
    const { container } = render(<Row match={m} />);
    const cell = container.querySelector('.side-fill--shiro');
    const kids = Array.from(cell.children).map((c) => c.className);
    expect(kids).toEqual(['sr-only', 'side-pts']);
    expect(cell.textContent.startsWith('Shiro: Shiro Person')).toBe(true);
  });

  it('labels an engi flag count so it is not read as an ippon count', () => {
    const m = { status: 'completed', flagsA: 1, flagsB: 2 };
    const { container } = render(<SidePoints side="shiro" points={sidePointsFor(m, 'shiro')} />);
    expect(container.textContent).toBe('Shiro flags: Flags 2');
  });

  it('draws nothing for a scheduled match, and nothing without points', () => {
    const m = { status: 'scheduled', sideA: AKA, sideB: SHIRO };
    const { container } = render(<Row match={m} />);
    expect(container.querySelector('.side-pts')).toBeNull();
    const bare = render(<SidePoints side="aka" points={null} />);
    expect(bare.container.firstChild).toBeNull();
  });
});
