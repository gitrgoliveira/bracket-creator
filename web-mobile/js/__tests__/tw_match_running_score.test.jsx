// Regression (bc-cse): TWMatch (viewer_schedule.jsx, the tournament-wide
// per-court schedule row) gated its score on `m.status === "completed"`, so a
// team match's live score never showed while the match was RUNNING -- the
// viewer only saw it once the match ended. The row now puts each side's score
// in that side's own tinted cell (sidePointsFor, side_cell.jsx) and has no
// third score column, so these tests read each side's cell: live while
// running, kept once finished, empty while queued.
//
// These tests mount the real TWMatch against the real sidePointsFor, so the
// figures come from production code rather than a stub.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeReactive } from './helpers/reactive_react.js';
import { findAll, findInTree, collectText } from './helpers/vdom.js';

const realReact = global.React;

describe('bc-cse: TWMatch shows each side\'s score live while running, not just at completion', () => {
  let runtime, TWMatch;

  beforeEach(async () => {
    runtime = makeReactive();
    global.React = runtime.React;
    global.window.queueLabelCompact = null;
    vi.resetModules();
    await import('../bracket.jsx');
    ({ TWMatch } = await import('../viewer_schedule.jsx'));
  });

  afterEach(() => {
    runtime.unmount();
    global.React = realReact;
    delete global.window.queueLabelCompact;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  // phase: 'bracket' (not 'pool') so the row's phase label takes the plain
  // m.round string rather than routing through poolLabel, which needs a
  // fuller pool shape this fixture doesn't carry. compKind is the team signal
  // compMatches stamps on every row.
  const teamMatch = (status) => ({
    id: 'm-1', compId: 'c1', compName: 'Team Kumite', compKind: 'team', court: 'A',
    phase: 'bracket', round: 'Final',
    sideA: { id: 'a', name: 'Aka Dojo' }, sideB: { id: 'b', name: 'Shiro Dojo' },
    status,
    // A team match's score lives in teamResult, never the match-level ippon
    // arrays (see CLAUDE.md).
    teamResult: { shiroIV: 1, akaIV: 1, shiroPW: 3, akaPW: 2 },
  });

  // The row's two SideCells. The mount is shallow, so each cell is a vnode
  // whose `points` prop is what SidePoints draws at that cell's right end; the
  // render test viewer_schedule_by_side pins the drawn text.
  const sidePoints = (m) => {
    const tree = runtime.mount(TWMatch, { m });
    const pick = (side) => findInTree(tree, (n) => n?.type?.name === 'SideCell' && n.props?.side === side);
    return { tree, shiro: pick('shiro').props.points, aka: pick('aka').props.points };
  };

  it('a RUNNING team match shows its live IV and PW in each side\'s own cell', () => {
    const { shiro, aka } = sidePoints(teamMatch('running'));
    expect(shiro).toEqual({ kind: 'team', iv: 1, pw: 3, mark: '' });
    expect(aka).toEqual({ kind: 'team', iv: 1, pw: 2, mark: '' });
  });

  it('a COMPLETED team match still shows its final score (no regression)', () => {
    const { shiro, aka } = sidePoints(teamMatch('completed'));
    expect(shiro).toEqual({ kind: 'team', iv: 1, pw: 3, mark: '' });
    expect(aka).toEqual({ kind: 'team', iv: 1, pw: 2, mark: '' });
  });

  it('a SCHEDULED team match shows no score in either cell (not yet played)', () => {
    const { shiro, aka } = sidePoints(teamMatch('scheduled'));
    expect(shiro).toBeNull();
    expect(aka).toBeNull();
  });

  // The old third column (a mono block holding the whole "IV 1–1\nPW 3–2"
  // string) is gone: no figure can be read as the other side's.
  it('has no third score column', () => {
    const { tree } = sidePoints(teamMatch('running'));
    expect(findAll(tree, (n) => n?.props?.style?.fontFamily === 'var(--font-mono)')).toHaveLength(0);
    expect(collectText(tree)).not.toContain('IV 1–1');
  });

  // A running INDIVIDUAL match shows its live letters too, not just team: the
  // scorer's letters in its cell, none in the other (drawn as a dash heard as
  // "no points").
  it('a RUNNING individual match shows its live ippon letters in the scorer\'s cell', () => {
    const individualMatch = {
      id: 'm-2', compId: 'c1', compName: 'Individual Kumite', compKind: 'individual', court: 'A',
      phase: 'bracket', round: 'Semifinal',
      sideA: { id: 'a', name: 'Ryu' }, sideB: { id: 'b', name: 'Kaze' }, winner: null,
      status: 'running', ipponsB: ['M'], ipponsA: [],
    };
    const { shiro, aka } = sidePoints(individualMatch);
    expect(shiro).toEqual({ kind: 'letters', text: 'M', mark: '' });
    expect(aka).toEqual({ kind: 'letters', text: '', mark: '' });
  });
});
