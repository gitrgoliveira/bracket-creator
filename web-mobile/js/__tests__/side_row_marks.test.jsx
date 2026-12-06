// P3.3: a row's cell carries its side's own marks. The pure half: which marks
// each side gets (side_marks.jsx matchSideMarks, teamSideFigures) and what a
// cell shows of them (side_cell.jsx sidePointsFor). Individual and team
// matches alike. Shiro is sideB, Aka is sideA.
import { describe, it, expect } from 'vitest';
import { matchSideMarks, teamSideFigures } from '../side_marks.jsx';
import { sidePointsFor } from '../side_cell.jsx';

const SHIRO = { id: 'p-shiro', name: 'Shiro Person' };
const AKA = { id: 'p-aka', name: 'Aka Person' };

const indiv = (over = {}) => ({
  status: 'completed',
  sideA: AKA,
  sideB: SHIRO,
  ipponsA: [],
  ipponsB: [],
  winner: null,
  decision: 'fought',
  ...over,
});

const team = (over = {}) => ({
  status: 'completed',
  sideA: { id: 't-aka', name: 'Aka Team' },
  sideB: { id: 't-shiro', name: 'Shiro Team' },
  teamResult: { shiroIV: 2, akaIV: 1, shiroPW: 3, akaPW: 2 },
  subResults: [{}],
  winner: { id: 't-shiro', name: 'Shiro Team' },
  decision: 'fought',
  ...over,
});

describe('teamSideFigures', () => {
  it('reads each side from the server teamResult, shiro first', () => {
    expect(teamSideFigures(team())).toEqual({ shiro: { iv: 2, pw: 3 }, aka: { iv: 1, pw: 2 } });
  });
  it('is zero on both sides when the match has no result yet', () => {
    expect(teamSideFigures({ status: 'running' })).toEqual({ shiro: { iv: 0, pw: 0 }, aka: { iv: 0, pw: 0 } });
    expect(teamSideFigures(null)).toEqual({ shiro: { iv: 0, pw: 0 }, aka: { iv: 0, pw: 0 } });
  });
});

describe('matchSideMarks', () => {
  it('puts a fusensho mark on the winner, whichever side that is', () => {
    expect(matchSideMarks(indiv({ decision: 'fusensho', winner: SHIRO }))).toEqual({ shiro: 'Fus.', aka: '' });
    expect(matchSideMarks(indiv({ decision: 'fusensho', winner: AKA }))).toEqual({ shiro: '', aka: 'Fus.' });
  });
  it('puts kiken and fusenpai on the side that withdrew or did not appear', () => {
    expect(matchSideMarks(indiv({ decision: 'kiken-injury', winner: SHIRO }))).toEqual({ shiro: '', aka: 'Kiken' });
    expect(matchSideMarks(indiv({ decision: 'fusenpai', winner: AKA }))).toEqual({ shiro: 'Fus.', aka: '' });
  });
  it('puts hantei on the winner', () => {
    expect(matchSideMarks(indiv({ decidedByHantei: true, winner: AKA }))).toEqual({ shiro: '', aka: 'Ht' });
  });
  it('places nothing before the match is completed or when no winner is attributable', () => {
    expect(matchSideMarks(indiv({ status: 'running', decision: 'fusensho', winner: SHIRO }))).toEqual({ shiro: '', aka: '' });
    expect(matchSideMarks(indiv({ decision: 'fusensho', winner: null }))).toEqual({ shiro: '', aka: '' });
    expect(matchSideMarks(null)).toEqual({ shiro: '', aka: '' });
  });
  it('serves a team match too', () => {
    expect(matchSideMarks(team({ decision: 'kiken', winner: { id: 't-aka', name: 'Aka Team' } }))).toEqual({ shiro: 'Kiken', aka: '' });
  });
});

describe('sidePointsFor, individual', () => {
  it('shows nothing for a match that has not started', () => {
    expect(sidePointsFor(indiv({ status: 'scheduled' }), 'shiro')).toBeNull();
    expect(sidePointsFor(null, 'aka')).toBeNull();
  });
  it('gives each side its own letters', () => {
    const m = indiv({ ipponsB: ['M'], ipponsA: ['K', 'D'], winner: AKA });
    expect(sidePointsFor(m, 'shiro')).toEqual({ kind: 'letters', text: 'M', mark: '' });
    expect(sidePointsFor(m, 'aka')).toEqual({ kind: 'letters', text: 'KD', mark: '' });
  });
  it('reads no points as empty text, on a match just started too', () => {
    const m = indiv({ status: 'running', ipponsB: ['M'] });
    expect(sidePointsFor(m, 'aka').text).toBe('');
    expect(sidePointsFor(indiv({ status: 'running' }), 'shiro').text).toBe('');
  });
  it('drops the placeholder and the hantei mark from the letters, and puts Ht beside them', () => {
    const m = indiv({ ipponsB: ['M', 'Ht'], ipponsA: ['•', 'K'], decidedByHantei: true, winner: SHIRO });
    expect(sidePointsFor(m, 'shiro')).toEqual({ kind: 'letters', text: 'M', mark: 'Ht' });
    expect(sidePointsFor(m, 'aka')).toEqual({ kind: 'letters', text: 'K', mark: '' });
  });
  it('gives a decision winner the maru and the mark, the loser a dash', () => {
    const m = indiv({ decision: 'fusensho', winner: SHIRO });
    expect(sidePointsFor(m, 'shiro')).toEqual({ kind: 'letters', text: '○○', mark: 'Fus.' });
    expect(sidePointsFor(m, 'aka')).toEqual({ kind: 'letters', text: '', mark: '' });
  });
  it('keeps the maru it was recorded with and the loser struck points', () => {
    const m = indiv({ decision: 'kiken', winner: SHIRO, ipponsB: ['○', '○'], ipponsA: ['M'] });
    expect(sidePointsFor(m, 'shiro').text).toBe('○○');
    expect(sidePointsFor(m, 'aka')).toEqual({ kind: 'letters', text: 'M', mark: 'Kiken' });
  });
  it('awards one maru in encho', () => {
    const m = indiv({ decision: 'fusenpai', winner: AKA, encho: { periodCount: 1 } });
    expect(sidePointsFor(m, 'aka').text).toBe('○');
  });
  it('marks both sides X when the match is tied, with or without points', () => {
    const noPoints = indiv({ decision: 'hikiwake' });
    expect(sidePointsFor(noPoints, 'shiro')).toEqual({ kind: 'letters', text: '', mark: 'X' });
    expect(sidePointsFor(noPoints, 'aka')).toEqual({ kind: 'letters', text: '', mark: 'X' });
    const level = indiv({ decision: 'fought', score: { type: 'hikiwake' }, ipponsB: ['M'], ipponsA: ['K'] });
    expect(sidePointsFor(level, 'shiro')).toEqual({ kind: 'letters', text: 'M', mark: 'X' });
    expect(sidePointsFor(level, 'aka')).toEqual({ kind: 'letters', text: 'K', mark: 'X' });
  });
  it('marks no X on a match that is not a tie', () => {
    expect(sidePointsFor(indiv({ status: 'running', ipponsB: ['M'] }), 'shiro').mark).toBe('');
    expect(sidePointsFor(indiv({ decision: 'fought', winner: AKA, ipponsA: ['M'] }), 'aka').mark).toBe('');
  });
  it('shows an engi side its flag count', () => {
    const m = indiv({ flagsA: 1, flagsB: 2, winner: SHIRO });
    expect(sidePointsFor(m, 'shiro')).toMatchObject({ text: '2', flags: true });
    expect(sidePointsFor(m, 'aka')).toMatchObject({ text: '1', flags: true });
  });
});

describe('sidePointsFor, team', () => {
  it('gives each side its own IV and PW', () => {
    const m = team();
    expect(sidePointsFor(m, 'shiro')).toEqual({ kind: 'team', iv: 2, pw: 3, mark: '' });
    expect(sidePointsFor(m, 'aka')).toEqual({ kind: 'team', iv: 1, pw: 2, mark: '' });
  });
  it('reads IV 0 PW 0 on both sides of a team match just started', () => {
    const m = team({ status: 'running', teamResult: undefined, subResults: [] });
    expect(sidePointsFor(m, 'shiro', true)).toEqual({ kind: 'team', iv: 0, pw: 0, mark: '' });
    expect(sidePointsFor(m, 'aka', true)).toEqual({ kind: 'team', iv: 0, pw: 0, mark: '' });
  });
  it('lets the caller override the team signal', () => {
    expect(sidePointsFor(team(), 'shiro', false).kind).toBe('letters');
  });
  it('gives a tied team match no X', () => {
    const m = team({ decision: 'hikiwake', winner: null, teamResult: { shiroIV: 1, akaIV: 1, shiroPW: 2, akaPW: 2 } });
    expect(sidePointsFor(m, 'shiro').mark).toBe('');
    expect(sidePointsFor(m, 'aka').mark).toBe('');
  });
  it('carries a decision mark on the side it names', () => {
    const m = team({ decision: 'fusensho', winner: { id: 't-aka', name: 'Aka Team' } });
    expect(sidePointsFor(m, 'aka').mark).toBe('Fus.');
    expect(sidePointsFor(m, 'shiro').mark).toBe('');
  });
});
