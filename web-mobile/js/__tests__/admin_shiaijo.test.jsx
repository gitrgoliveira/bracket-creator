import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { makeReactive } from './helpers/reactive_react.js';
import { parsePath, pathFromState } from '../app.jsx';
import { sortShiaijoMatches, partitionShiaijoMatches, shiaijoScoreCell, isTeamMatch, groupQueueMatches } from '../admin_shiaijo_queue.jsx';
import { shiaijoStandingsKind } from '../admin_shiaijo_context.jsx';
import { propagateBracketWinnerLocal, applyBronzeLoserLocal, withOwnBracketAdvances } from '../admin_shiaijo_feed.jsx';
import { makeReconnectRefetcher } from '../refetch_gate.jsx';
import { swissRoundLabel } from '../pool_ids.jsx';

// A team encounter's score must never be shown as a bare number; it always
// carries an IV (Individual Victories) label, since a raw figure could read as
// wins or points. Engi (flag-count scoring) is the ONLY competition type where
// the headline figure is a number at all, and it too carries an explicit
// label. Every other individual bout shows the self-explanatory ippon LETTERS.
describe('shiaijoScoreCell; team and engi numbers are never context-free', () => {
  const orig = {};
  beforeEach(() => {
    orig.iv = window.teamIVScore; orig.ivpw = window.teamIVPWScore; orig.fmt = window.formatIpponsScore; orig.engi = window.engiFlagScore;
    // teamIVPWScore is the PRIMARY path shiaijoScoreCell takes (it only falls
    // back to teamIVScore when the former is absent), and bracket.js publishes
    // both on every page, so production always uses it. Stubbing only the
    // fallback made these cases pass just because bracket.jsx was not in this
    // file's module graph — an accident that ended the moment anything in the
    // graph imported it.
    window.teamIVPWScore = (m) => (m.subResults && m.subResults.length ? '2–1' : null);
    window.teamIVScore = (m) => (m.subResults && m.subResults.length ? '2–1' : null);
    window.formatIpponsScore = () => 'M–K';
    window.engiFlagScore = (m) => (m.flagsA != null || m.flagsB != null ? `${m.flagsB || 0}–${m.flagsA || 0}` : null);
  });
  afterEach(() => {
    window.teamIVScore = orig.iv; window.teamIVPWScore = orig.ivpw; window.formatIpponsScore = orig.fmt; window.engiFlagScore = orig.engi;
  });

  it('routes a completed team match to a labeled IV cell', () => {
    expect(shiaijoScoreCell({ status: 'completed', compKind: 'team', teamSize: 5, subResults: [{}] }))
      .toEqual({ kind: 'team', iv: '2–1' });
  });

  it('shows nothing (not a bare number) for a running team match with no decided bouts', () => {
    expect(shiaijoScoreCell({ status: 'running', teamSize: 5, subResults: [] }))
      .toEqual({ kind: 'none' });
  });

  it('routes an individual match to the self-explanatory ippon score', () => {
    expect(shiaijoScoreCell({ status: 'completed', teamSize: 0 }))
      .toEqual({ kind: 'ippon', ippon: 'M–K' });
  });

  it('routes a completed engi match to a labeled flags cell, not a bare number', () => {
    expect(shiaijoScoreCell({ status: 'completed', teamSize: 0, flagsA: 2, flagsB: 3 }))
      .toEqual({ kind: 'engi', flags: '3–2' });
  });

  it('engi flags take priority over the ippon fallback when both are present', () => {
    expect(shiaijoScoreCell({ status: 'completed', teamSize: 0, flagsA: 1, flagsB: 0 }))
      .toEqual({ kind: 'engi', flags: '0–1' });
  });

  it('shows "vs" for a scheduled match regardless of team size', () => {
    expect(shiaijoScoreCell({ status: 'scheduled', teamSize: 5 })).toEqual({ kind: 'vs' });
    expect(shiaijoScoreCell({ status: 'scheduled', teamSize: 0 })).toEqual({ kind: 'vs' });
  });
});

// Standings ordering is decided by FORMAT, not surface (mp-ahu6): a league's
// court-side standings must render through the rank-ordered viewer, exactly
// like the public viewer and admin Pools tab, never the draw-order pool
// viewer. This pins the routing decision so it cannot silently regress.
describe('shiaijoStandingsKind; standings viewer routing follows format (mp-ahu6/mp-pglr)', () => {
  it('routes a league match to the rank-ordered viewer', () => {
    expect(shiaijoStandingsKind({ compFormat: 'league' })).toBe('league');
  });

  it('routes a swiss match to the swiss standings viewer (mp-pglr)', () => {
    // Swiss matches piggyback on the pool pipeline with a synthetic pool
    // name but never write pools.csv; the pool path would spin on
    // "Loading standings…" forever.
    expect(shiaijoStandingsKind({ compFormat: 'swiss' })).toBe('swiss');
  });

  it('routes mixed and knockout matches to the draw-order viewer', () => {
    expect(shiaijoStandingsKind({ compFormat: 'mixed' })).toBe('pool');
    expect(shiaijoStandingsKind({ compFormat: 'knockout' })).toBe('pool');
  });

  it('defaults to the draw-order viewer for a missing/unknown format', () => {
    expect(shiaijoStandingsKind({})).toBe('pool');
    expect(shiaijoStandingsKind(null)).toBe('pool');
  });
});

describe('swissRoundLabel; synthetic engine pool name → operator-facing label', () => {
  it('converts the canonical Swiss-RN shape to "Round N"', () => {
    expect(swissRoundLabel('Swiss-R1')).toBe('Round 1');
    expect(swissRoundLabel('Swiss-R12')).toBe('Round 12');
  });

  it('passes through non-canonical values unchanged', () => {
    expect(swissRoundLabel('Pool A')).toBe('Pool A');
    expect(swissRoundLabel('')).toBe('');
    expect(swissRoundLabel(null)).toBe('');
  });

  it('groupQueueMatches labels a swiss round group "Round N", not the synthetic pool name', () => {
    const groups = groupQueueMatches([
      { phase: 'pool', poolName: 'Swiss-R2', compFormat: 'swiss' },
      { phase: 'pool', poolName: 'Pool A', compFormat: 'mixed' },
    ]);
    expect(groups.map((g) => g.label)).toEqual(['Round 2', 'Pool A']);
  });
});

// The completed result is rendered on its own centred line BELOW the names
// (.shiaijo-qrow__result), NOT in the top-right state slot; so the (often long)
// names keep the full-width matchup line. The state slot is EMPTY for a
// completed row: its "Final" badge was removed by operator ruling 2026-09-20
// (bc-sccl), "Final" being the name of a knockout's last match and not a
// done marker. The slot still carries "Waiting" for a blocked row.
describe('ShiaijoQueueRow; completed result placement', () => {
  const realReact = global.React;
  let runtime, ShiaijoQueueRow, orig = {};

  function walk(node, visit) {
    if (node == null || node === false || node === true) return;
    if (Array.isArray(node)) { for (const n of node) walk(n, visit); return; }
    if (typeof node !== 'object') return;
    visit(node);
    const kids = (node.children !== undefined && node.children !== null && !(Array.isArray(node.children) && !node.children.length))
      ? node.children : node.props?.children;
    walk(kids, visit);
  }
  const byClass = (tree, cls) => {
    const out = [];
    walk(tree, n => { if (n && typeof n.props?.className === 'string' && n.props.className.split(/\s+/).includes(cls)) out.push(n); });
    return out;
  };
  const text = (node) => {
    if (node == null) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(text).join('');
    if (node.children) return text(node.children);
    if (node.props?.children) return text(node.props.children);
    return '';
  };

  beforeEach(async () => {
    orig.fmt = window.formatIpponsScore;
    orig.iv = window.teamIVScore;
    orig.winnerSideLR = window.winnerSideLR;
    orig.teamMatchMarks = window.teamMatchMarks;

    window.formatIpponsScore = () => '·;MK';
    window.teamIVScore = () => null;

    // bc-tmwn: stubs for winner and team marks, based on sameCompetitor from competitor_identity.jsx
    const competitorKey = (c) => c && (c.id ? c.id : (c.name && c.dojo ? `${c.name}|${c.dojo}` : null));
    const sameCompetitor = (a, b) => {
      const ka = competitorKey(a);
      return !!ka && ka === competitorKey(b);
    };

    window.winnerSideLR = (m) => {
      if (!m || !m.winner) return null;
      if (sameCompetitor(m.winner, m.sideB)) return "left";  // Shiro = left = sideB
      if (sameCompetitor(m.winner, m.sideA)) return "right"; // Aka = right = sideA
      return null;
    };

    window.teamMatchMarks = (m, _isTeam) => {
      if (!m) return { shiro: "", aka: "" };

      let shiroMark = "", akaMark = "";
      if (m.decision && m.decision.startsWith("kiken")) {
        // Kiken: mark the side that withdrew
        if (m.decisionBy === "shiro" || sameCompetitor(m.decisionBy, m.sideB)) {
          shiroMark = "Kiken";
        } else if (m.decisionBy === "aka" || sameCompetitor(m.decisionBy, m.sideA)) {
          akaMark = "Kiken";
        }
      } else if (m.decision === "fusenpai") {
        // Fusenpai: mark the side that no-showed
        if (m.decisionBy === "shiro" || sameCompetitor(m.decisionBy, m.sideB)) {
          shiroMark = "Fus.";
        } else if (m.decisionBy === "aka" || sameCompetitor(m.decisionBy, m.sideA)) {
          akaMark = "Fus.";
        }
      }
      return { shiro: shiroMark, aka: akaMark };
    };

    runtime = makeReactive();
    global.React = runtime.React;
    ({ ShiaijoQueueRow } = await import('../admin_shiaijo_queue.jsx'));
  });
  afterEach(() => {
    runtime.unmount(); global.React = realReact;
    window.formatIpponsScore = orig.fmt;
    window.teamIVScore = orig.iv;
    window.winnerSideLR = orig.winnerSideLR;
    window.teamMatchMarks = orig.teamMatchMarks;
  });

  it('puts the score in a result line below the names, one cell per side, not the corner', () => {
    runtime.mount(ShiaijoQueueRow, {
      m: { id: 'm1', compId: 'c1', status: 'completed', teamSize: 0,
           sideA: { name: 'Mens Player 01' }, sideB: { name: 'Mens Player 03' } },
      scheduled: [], courts: ['A'],
    });
    const tree = runtime.currentTree();
    const result = byClass(tree, 'shiaijo-qrow__result');
    expect(result.length).toBe(1);
    // Each side's points sit in its own cell under its name (the rendered
    // marks are pinned by admin_shiaijo_scores_by_side.render.test.jsx).
    expect(byClass(result[0], 'shiaijo-qrow__pts').length).toBe(2);
    // The top-right state slot stays EMPTY on a completed row, and in
    // particular the score is NOT there: it belongs to the result line above.
    const state = byClass(tree, 'shiaijo-qrow__state');
    expect(state.length).toBe(1);
    expect(text(state[0]).trim()).toBe('');
  });

  it('shows no result line for a scheduled match (centre stays vs)', () => {
    runtime.mount(ShiaijoQueueRow, {
      m: { id: 'm2', compId: 'c1', status: 'scheduled', teamSize: 0,
           sideA: { name: 'A' }, sideB: { name: 'B' } },
      scheduled: [], courts: ['A'],
    });
    const tree = runtime.currentTree();
    expect(byClass(tree, 'shiaijo-qrow__result').length).toBe(0);
    expect(byClass(tree, 'shiaijo-qrow__vs').length).toBe(1);
  });

  // bc-tmwn: tests for winner display on completed rows
  it('W1: shows winner class and tick for daihyosen-decided team match (sideA winner)', () => {
    runtime.mount(ShiaijoQueueRow, {
      m: {
        id: 'm-dh1', compId: 'c1', status: 'completed', teamSize: 3,
        compKind: 'team',
        sideA: { id: 'a1', name: 'Team A' },
        sideB: { id: 'b1', name: 'Team B' },
        winner: { id: 'a1', name: 'Team A' },  // sideA won (Aka)
        score: [],
        subResults: [
          { position: 1, sideA: 'M1', sideB: 'M2', winner: 'M1' },
          { position: 2, sideA: 'M3', sideB: 'M4', winner: 'M4' },
        ]
      },
      scheduled: [], courts: ['A'],
    });
    const tree = runtime.currentTree();
    const sides = byClass(tree, 'shiaijo-qrow__side');
    expect(sides.length).toBe(2);

    // Find Aka side (sideA, should be second side, but order depends on implementation)
    // The Aka side should have the winner class and tick
    const akaSide = sides[1];
    expect(akaSide.props.className).toContain('shiaijo-qrow__side--aka');
    expect(akaSide.props.className).toContain('shiaijo-qrow__side--win');

    // The tick is the WinnerTick component (side_cell.jsx). This runtime does not
    // expand components, so it is found by name and rendered to reach the sr-only
    // word a screen reader hears.
    let hasTick = false;
    walk(akaSide, (n) => {
      if (n && n.type?.name === 'WinnerTick') {
        walk(n.type(n.props), (c) => {
          // The separator is part of the announced text: without it a screen
          // reader reads the tick run into the name ("WinnerK1 Alice").
          if (c && c.props?.className === 'sr-only' && text(c) === 'Winner: ') hasTick = true;
        });
      }
    });
    expect(hasTick).toBe(true);

    // Shiro side should NOT have winner class
    const shiroSide = sides[0];
    expect(shiroSide.props.className).not.toContain('shiaijo-qrow__side--win');
  });

  it('W2: shows team mark and winner cue for kiken-decided team match', () => {
    runtime.mount(ShiaijoQueueRow, {
      m: {
        id: 'm-kiken1', compId: 'c1', status: 'completed', teamSize: 3,
        compKind: 'team',
        sideA: { id: 'a1', name: 'Team A' },
        sideB: { id: 'b1', name: 'Team B' },
        winner: { id: 'a1', name: 'Team A' },  // sideA won (Aka), sideB withdrew
        decision: 'kiken-voluntary',
        decisionBy: 'shiro',  // sideB withdrew (shiro is sideB)
        score: [],
        subResults: []
      },
      scheduled: [], courts: ['A'],
    });
    const tree = runtime.currentTree();
    const sides = byClass(tree, 'shiaijo-qrow__side');
    expect(sides.length).toBe(2);

    // Shiro side should have the Kiken mark
    const shiroSide = sides[0];
    expect(shiroSide.props.className).toContain('shiaijo-qrow__side--shiro');
    let kikenMarkFound = false;
    walk(shiroSide, (n) => {
      if (n && n.props?.['data-testid'] === 'team-summary-mark-shiro') {
        kikenMarkFound = true;
      }
    });
    expect(kikenMarkFound).toBe(true);

    // Aka side should have winner cue
    const akaSide = sides[1];
    expect(akaSide.props.className).toContain('shiaijo-qrow__side--aka');
    expect(akaSide.props.className).toContain('shiaijo-qrow__side--win');
  });

  it('W3: shows winner cue on individual kiken match without team mark', () => {
    runtime.mount(ShiaijoQueueRow, {
      m: {
        id: 'm-ind-kiken', compId: 'c1', status: 'completed', teamSize: 0,
        sideA: { id: 'p1', name: 'Player A' },
        sideB: { id: 'p2', name: 'Player B' },
        winner: { id: 'p1', name: 'Player A' },
        decision: 'kiken-voluntary',
        decisionBy: 'p2',
        score: []
      },
      scheduled: [], courts: ['A'],
    });
    const tree = runtime.currentTree();
    const sides = byClass(tree, 'shiaijo-qrow__side');

    // Aka side (sideA) should have winner cue
    const akaSide = sides[1];
    expect(akaSide.props.className).toContain('shiaijo-qrow__side--win');

    // Should NOT have team mark (individual match)
    let hasTeamMark = false;
    walk(akaSide, (n) => {
      if (n && n.props?.['data-testid']?.startsWith('team-summary-mark-')) {
        hasTeamMark = true;
      }
    });
    expect(hasTeamMark).toBe(false);
  });

  it('W4: shows no winner cue for hikiwake (drawn) match', () => {
    runtime.mount(ShiaijoQueueRow, {
      m: {
        id: 'm-draw', compId: 'c1', status: 'completed', teamSize: 0,
        sideA: { id: 'p1', name: 'Player A' },
        sideB: { id: 'p2', name: 'Player B' },
        winner: null,  // No winner
        decision: 'hikiwake',
        score: []
      },
      scheduled: [], courts: ['A'],
    });
    const tree = runtime.currentTree();
    const sides = byClass(tree, 'shiaijo-qrow__side');

    // Neither side should have winner class
    expect(sides[0].props.className).not.toContain('shiaijo-qrow__side--win');
    expect(sides[1].props.className).not.toContain('shiaijo-qrow__side--win');

    // No tick on either side
    let tickCount = 0;
    walk(tree, (n) => {
      if (n && n.type?.name === 'WinnerTick') {
        tickCount++;
      }
    });
    expect(tickCount).toBe(0);
  });
});

// mp-tidg: viewer competition tab routing; /competition/:id/:tab gives
// browser back/forward support across tabs (Overview / Pools / Bracket / etc).
describe('parsePath; /competition/:id/:tab', () => {
  it('parses a tab segment into viewerTab', () => {
    expect(parsePath('/competition/abc/bracket')).toEqual({
      mode: 'viewer', viewerCompId: 'abc', viewerTab: 'bracket',
    });
  });

  it('returns viewerTab null when no tab segment is present', () => {
    expect(parsePath('/competition/abc')).toEqual({
      mode: 'viewer', viewerCompId: 'abc', viewerTab: null,
    });
  });

  it('normalizes an explicit /overview segment to null (canonical default)', () => {
    expect(parsePath('/competition/abc/overview')).toEqual({
      mode: 'viewer', viewerCompId: 'abc', viewerTab: null,
    });
  });
});

describe('pathFromState; viewer competition tab round-trip', () => {
  it('emits bare /competition/:id for overview (default tab)', () => {
    expect(pathFromState('viewer', undefined, 'abc', {}, 'overview')).toBe('/competition/abc');
    expect(pathFromState('viewer', undefined, 'abc', {}, null)).toBe('/competition/abc');
  });

  it('appends the tab segment for non-overview tabs', () => {
    expect(pathFromState('viewer', undefined, 'abc', {}, 'bracket')).toBe('/competition/abc/bracket');
  });

  it('round-trips bracket tab through parsePath', () => {
    const url = pathFromState('viewer', undefined, 'abc', {}, 'bracket');
    expect(parsePath(url)).toEqual({
      mode: 'viewer', viewerCompId: 'abc', viewerTab: 'bracket',
    });
  });

  it('register takes precedence over vcid; no tab suffix', () => {
    expect(pathFromState('viewer', 'register', 'abc', {}, 'bracket')).toBe('/register/abc');
  });

  // mp-tidg: encode/decode symmetry; pathFromState encodeURIComponent's the
  // tab and parsePath safeDecode's it, so a URL-special tab id round-trips.
  // (Real tab ids are plain ASCII, so this is a defensive contract, not a
  // behaviour change for current tabs.)
  it('encodes a URL-special tab segment and round-trips it', () => {
    const url = pathFromState('viewer', undefined, 'abc', {}, 'a b');
    expect(url).toBe('/competition/abc/a%20b');
    expect(parsePath(url)).toEqual({
      mode: 'viewer', viewerCompId: 'abc', viewerTab: 'a b',
    });
  });
});

// Routing for the dedicated shiaijo operator view (mp-c2yr).
describe('parsePath; /admin/shiaijo/:court', () => {
  it('maps a court segment to the shiaijo admin kind', () => {
    expect(parsePath('/admin/shiaijo/A')).toEqual({
      mode: 'admin', admin: { kind: 'shiaijo', court: 'A' },
    });
  });

  it('percent-decodes a court label', () => {
    // "Court B" → "/admin/shiaijo/Court%20B"
    expect(parsePath('/admin/shiaijo/Court%20B')).toEqual({
      mode: 'admin', admin: { kind: 'shiaijo', court: 'Court B' },
    });
  });

  it('does NOT throw on malformed percent-encoding; falls back to the raw segment', () => {
    // decodeURIComponent('%E0') throws; parsePath runs in the popstate
    // handler with no try/catch, so a crash here would break back/forward
    // navigation. safeDecode swallows the error and keeps the raw value.
    expect(() => parsePath('/admin/shiaijo/%E0')).not.toThrow();
    expect(parsePath('/admin/shiaijo/%E0')).toEqual({
      mode: 'admin', admin: { kind: 'shiaijo', court: '%E0' },
    });
  });

  it('falls back to the dashboard when the court segment is missing', () => {
    expect(parsePath('/admin/shiaijo')).toEqual({
      mode: 'admin', admin: { kind: 'dashboard' },
    });
  });
});

describe('parsePath; /admin/calendar', () => {
  it('maps the calendar path to the calendar admin kind and back', () => {
    expect(parsePath('/admin/calendar')).toEqual({ mode: 'admin', admin: { kind: 'calendar' } });
    const url = pathFromState('admin', undefined, undefined, { kind: 'calendar' });
    expect(url).toBe('/admin/calendar');
    expect(parsePath(url)).toEqual({ mode: 'admin', admin: { kind: 'calendar' } });
  });
});

describe('pathFromState; shiaijo round-trip', () => {
  const toPath = (court) =>
    pathFromState('admin', undefined, undefined, { kind: 'shiaijo', court });

  it('emits /admin/shiaijo/:court for a real court', () => {
    expect(toPath('A')).toBe('/admin/shiaijo/A');
  });

  it('encodes a court label with spaces', () => {
    expect(toPath('Court B')).toBe('/admin/shiaijo/Court%20B');
  });

  it('falls back to /admin (not /admin/shiaijo/) when court is empty', () => {
    // A blank court would otherwise emit an unroutable /admin/shiaijo/
    // that parsePath bounces back to the dashboard; a state↔URL mismatch.
    expect(toPath('')).toBe('/admin');
    expect(toPath(undefined)).toBe('/admin');
  });

  it('round-trips a normal court through parsePath', () => {
    const url = toPath('A');
    expect(parsePath(url)).toEqual({
      mode: 'admin', admin: { kind: 'shiaijo', court: 'A' },
    });
  });
});

// Match ordering + grouping for the operator sections.
describe('sortShiaijoMatches', () => {
  const m = (status, scheduledAt, id) => ({ status, scheduledAt, id });

  it('orders running → scheduled → completed', () => {
    const out = sortShiaijoMatches([
      m('completed', '09:00', 'c'),
      m('scheduled', '09:30', 's'),
      m('running', '09:15', 'r'),
    ]);
    expect(out.map((x) => x.id)).toEqual(['r', 's', 'c']);
  });

  it('breaks ties within a status by scheduled time', () => {
    const out = sortShiaijoMatches([
      m('scheduled', '10:00', 'late'),
      m('scheduled', '09:00', 'early'),
      m('scheduled', '09:30', 'mid'),
    ]);
    expect(out.map((x) => x.id)).toEqual(['early', 'mid', 'late']);
  });

  it('sorts untimed matches last within their group', () => {
    const out = sortShiaijoMatches([
      m('scheduled', null, 'untimed'),
      m('scheduled', '09:00', 'timed'),
    ]);
    expect(out.map((x) => x.id)).toEqual(['timed', 'untimed']);
  });

  it('does not mutate the input array', () => {
    const input = [m('completed', '09:00', 'c'), m('running', '09:15', 'r')];
    const before = input.map((x) => x.id);
    sortShiaijoMatches(input);
    expect(input.map((x) => x.id)).toEqual(before);
  });

  it('places an unknown status after the known ones', () => {
    const out = sortShiaijoMatches([
      m('mystery', '08:00', 'x'),
      m('running', '09:15', 'r'),
    ]);
    expect(out.map((x) => x.id)).toEqual(['r', 'x']);
  });

  it('orders scheduled rows by date before scheduled time (31-05-2026 before 01-06-2026)', () => {
    const june = { id: 'june', status: 'scheduled', scheduledAt: '10:00', date: '01-06-2026' };
    const may = { id: 'may', status: 'scheduled', scheduledAt: '15:00', date: '31-05-2026' };
    const out = sortShiaijoMatches([june, may]);
    expect(out.map((x) => x.id)).toEqual(['may', 'june']);
  });

  it('sorts a running row first on the same date regardless of scheduled time', () => {
    const running = { id: 'run', status: 'running', scheduledAt: '16:00', date: '31-05-2026' };
    const scheduled = { id: 'sched', status: 'scheduled', scheduledAt: '09:00', date: '31-05-2026' };
    const out = sortShiaijoMatches([scheduled, running]);
    expect(out.map((x) => x.id)).toEqual(['run', 'sched']);
  });

  it('orders by date before running status (earlier date scheduled row precedes later date running row)', () => {
    const runningLate = { id: 'runLate', status: 'running', scheduledAt: '09:00', date: '02-06-2026' };
    const schedEarly = { id: 'schedEarly', status: 'scheduled', scheduledAt: '15:00', date: '31-05-2026' };
    const out = sortShiaijoMatches([runningLate, schedEarly]);
    expect(out.map((x) => x.id)).toEqual(['schedEarly', 'runLate']);
  });

  it('orders completed rows by scheduled time', () => {
    const out = sortShiaijoMatches([
      m('completed', '10:00', 'late'),
      m('completed', '09:00', 'early'),
      m('completed', '09:30', 'mid'),
    ]);
    expect(out.map((x) => x.id)).toEqual(['early', 'mid', 'late']);
  });

  it('orders completed rows by date before scheduled time', () => {
    const june = { id: 'june', status: 'completed', scheduledAt: '10:00', date: '01-06-2026' };
    const may = { id: 'may', status: 'completed', scheduledAt: '15:00', date: '31-05-2026' };
    const out = sortShiaijoMatches([june, may]);
    expect(out.map((x) => x.id)).toEqual(['may', 'june']);
  });

  it('sorts untimed completed rows last', () => {
    const out = sortShiaijoMatches([
      m('completed', null, 'untimed'),
      m('completed', '09:00', 'timed'),
    ]);
    expect(out.map((x) => x.id)).toEqual(['timed', 'untimed']);
  });

  it('breaks ties on the same date and scheduled time by drawIndex (0 before 2)', () => {
    const row2 = { id: 'r2', status: 'scheduled', scheduledAt: '10:00', date: '29-10-2026', drawIndex: 2 };
    const row0 = { id: 'r0', status: 'scheduled', scheduledAt: '10:00', date: '29-10-2026', drawIndex: 0 };
    const out = sortShiaijoMatches([row2, row0]);
    expect(out.map((x) => x.id)).toEqual(['r0', 'r2']);
  });

  it('treats a row with no drawIndex as drawIndex 0, sorting before drawIndex 1', () => {
    const row1 = { id: 'r1', status: 'scheduled', scheduledAt: '10:00', date: '29-10-2026', drawIndex: 1 };
    const rowNone = { id: 'r0', status: 'scheduled', scheduledAt: '10:00', date: '29-10-2026' };
    const out = sortShiaijoMatches([row1, rowNone]);
    expect(out.map((x) => x.id)).toEqual(['r0', 'r1']);
  });

  it('breaks ties by competitionId (a first) and supports the compId alias', () => {
    const rowB = { id: 'rowB', status: 'scheduled', scheduledAt: '10:00', date: '29-10-2026', competitionId: 'b' };
    const rowA = { id: 'rowA', status: 'scheduled', scheduledAt: '10:00', date: '29-10-2026', competitionId: 'a' };
    const outCompId = sortShiaijoMatches([rowB, rowA]);
    expect(outCompId.map((x) => x.id)).toEqual(['rowA', 'rowB']);

    const aliasB = { id: 'aliasB', status: 'scheduled', scheduledAt: '10:00', date: '29-10-2026', compId: 'b' };
    const aliasA = { id: 'aliasA', status: 'scheduled', scheduledAt: '10:00', date: '29-10-2026', compId: 'a' };
    const outAlias = sortShiaijoMatches([aliasB, aliasA]);
    expect(outAlias.map((x) => x.id)).toEqual(['aliasA', 'aliasB']);
  });

  it('orders earlier competitionStartTime before later start even when later row has smaller competitionId', () => {
    const lateRow = { id: 'late', status: 'scheduled', scheduledAt: '10:00', date: '29-10-2026', competitionStartTime: '14:00', competitionId: 'a' };
    const earlyRow = { id: 'early', status: 'scheduled', scheduledAt: '10:00', date: '29-10-2026', competitionStartTime: '09:00', competitionId: 'b' };
    const out = sortShiaijoMatches([lateRow, earlyRow]);
    expect(out.map((x) => x.id)).toEqual(['early', 'late']);
  });
});

describe('partitionShiaijoMatches', () => {
  const m = (status, scheduledAt, id) => ({ status, scheduledAt, id });

  it('splits a mixed list into the three operator sections', () => {
    const { running, scheduled, completed, sorted } = partitionShiaijoMatches([
      m('completed', '09:00', 'c1'),
      m('running', '09:15', 'r1'),
      m('scheduled', '09:30', 's1'),
      m('scheduled', '09:20', 's2'),
    ]);
    expect(running.map((x) => x.id)).toEqual(['r1']);
    expect(scheduled.map((x) => x.id)).toEqual(['s2', 's1']); // time-ordered
    expect(completed.map((x) => x.id)).toEqual(['c1']);
    // sorted is the full running→scheduled→completed ordering used for
    // prev/next modal navigation.
    expect(sorted.map((x) => x.id)).toEqual(['r1', 's2', 's1', 'c1']);
  });

  it('returns empty groups for an empty input', () => {
    const out = partitionShiaijoMatches([]);
    expect(out).toEqual({ sorted: [], running: [], scheduled: [], completed: [] });
  });

  // Completed reads in the order the bouts were PLAYED, oldest first, so the
  // newest result is the TAIL. That is what lets the context strip anchor to
  // the tail and the Completed preview stay a contiguous window whose "Show
  // all" extends the list (mp-jnvl, operator ruling 2026-09-19).
  it('orders completed by play time, so the newest result is the tail', () => {
    const { completed } = partitionShiaijoMatches([
      { id: 'played-2nd', status: 'completed', scheduledAt: '09:20', modifiedAt: 2000 },
      { id: 'played-3rd', status: 'completed', scheduledAt: '09:00', modifiedAt: 3000 },
      { id: 'played-1st', status: 'completed', scheduledAt: '09:10', modifiedAt: 1000 },
    ]);
    expect(completed.map((m) => m.id)).toEqual(['played-1st', 'played-2nd', 'played-3rd']);
  });

  it('keeps schedule order for completed bouts when none carries a stamp', () => {
    const { completed } = partitionShiaijoMatches([
      { id: 'c', status: 'completed', scheduledAt: '09:20' },
      { id: 'a', status: 'completed', scheduledAt: '09:00' },
      { id: 'b', status: 'completed', scheduledAt: '09:10' },
    ]);
    // Exactly the order this list had before the stamp existed.
    expect(completed.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  // Running and scheduled are what happens NEXT, so they keep schedule order.
  it('leaves the running and scheduled groups in schedule order', () => {
    const { running, scheduled } = partitionShiaijoMatches([
      { id: 's2', status: 'scheduled', scheduledAt: '09:30', modifiedAt: 9000 },
      { id: 'r1', status: 'running', scheduledAt: '09:00', modifiedAt: 1 },
      { id: 's1', status: 'scheduled', scheduledAt: '09:10' },
    ]);
    expect(running.map((m) => m.id)).toEqual(['r1']);
    expect(scheduled.map((m) => m.id)).toEqual(['s1', 's2']);
  });
});


// makeReconnectRefetcher gates a court re-sync on a genuine SSE reconnect (mp-y3nk
// Phase 2): a court whose tablet dropped offline may have missed events (e.g. a
// feeder resolved on another court), so on reconnect it must refetch to self-heal
// rather than wait for the next ordinary event. Crucially it must NOT refetch on
// the FIRST connect (that is the mount fetch's job) or it would double-fetch on
// every page load.
describe('makeReconnectRefetcher; refetch only on reconnect (open-after-error)', () => {
  it('does not refetch on the first open (initial connect)', () => {
    const spy = vi.fn();
    makeReconnectRefetcher(spy)('open');
    expect(spy).not.toHaveBeenCalled();
  });

  it('refetches on an open that follows an error (a real reconnect)', () => {
    const spy = vi.fn();
    const h = makeReconnectRefetcher(spy);
    h('error'); h('open');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('collapses a burst of errors into a single refetch on reconnect', () => {
    const spy = vi.fn();
    const h = makeReconnectRefetcher(spy);
    h('error'); h('error'); h('open');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('refetches again on each subsequent drop → reconnect cycle', () => {
    const spy = vi.fn();
    const h = makeReconnectRefetcher(spy);
    h('error'); h('open'); h('error'); h('open');
    expect(spy).toHaveBeenCalledTimes(2);
  });

  // The device came back online: app.jsx reopens the stream by closing it,
  // which fires no error, so the console marks it lost itself.
  it('refetches on the open that follows markLost (back online, no error seen)', () => {
    const spy = vi.fn();
    const h = makeReconnectRefetcher(spy);
    h('open');
    h.markLost(); h('open');
    expect(spy).toHaveBeenCalledTimes(1);
    h('open');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('ignores a repeated open with no intervening error (no spurious refetch)', () => {
    const spy = vi.fn();
    const h = makeReconnectRefetcher(spy);
    h('error'); h('open'); h('open');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});


// propagateBracketWinnerLocal advances a winner into the next round's placeholder
// side ON THE CLIENT, so a court running fully offline (mp-y3nk offline console)
// can complete a bout and have the next match: including the final: become
// runnable without waiting for the server to propagate and the client to
// refetch. It mirrors the Go engine's propagateBracketWinner positional rule:
// a completed match at rounds[r][m] feeds rounds[r+1][floor(m/2)], filling sideA
// when m is even and sideB when m is odd. Pure + immutable (returns fresh rounds)
// so it is safe to drop into React state.
describe('propagateBracketWinnerLocal; offline bracket advancement', () => {
  const rounds = () => ([
    [
      { id: 'm-r2-0', status: 'scheduled', sideA: { id: 'a', name: 'Alice' }, sideB: { id: 'b', name: 'Bob' } },
      { id: 'm-r2-1', status: 'scheduled', sideA: { id: 'c', name: 'Carol' }, sideB: { id: 'd', name: 'Dan' } },
    ],
    [
      { id: 'm-r1-0', status: 'scheduled', sideA: { id: '', name: 'Winner of r2-m0' }, sideB: { id: '', name: 'Winner of r2-m1' } },
    ],
  ]);

  it('completes the match and fills the final\'s sideA from an even-index feeder', () => {
    const out = propagateBracketWinnerLocal(rounds(), 'm-r2-0', 'Alice');
    expect(out[0][0].status).toBe('completed');
    expect(out[0][0].winner).toMatchObject({ name: 'Alice' });
    expect(out[1][0].sideA).toMatchObject({ id: 'a', name: 'Alice' }); // carries id, not just name
    expect(out[1][0].sideB).toMatchObject({ name: 'Winner of r2-m1' });  // untouched
  });

  it('fills the final\'s sideB from an odd-index feeder', () => {
    const out = propagateBracketWinnerLocal(rounds(), 'm-r2-1', 'Dan');
    expect(out[1][0].sideB).toMatchObject({ id: 'd', name: 'Dan' });
    expect(out[1][0].sideA).toMatchObject({ name: 'Winner of r2-m0' });
  });

  it('marks the final startable once BOTH feeders have resolved', () => {
    let out = propagateBracketWinnerLocal(rounds(), 'm-r2-0', 'Alice');
    out = propagateBracketWinnerLocal(out, 'm-r2-1', 'Carol');
    expect(out[1][0].sideA).toMatchObject({ name: 'Alice' });
    expect(out[1][0].sideB).toMatchObject({ name: 'Carol' });
    expect(out[1][0].status).toBe('scheduled'); // both sides real → runnable
  });

  it('does not mutate the input (immutable)', () => {
    const input = rounds();
    const out = propagateBracketWinnerLocal(input, 'm-r2-0', 'Alice');
    expect(input[1][0].sideA).toMatchObject({ name: 'Winner of r2-m0' }); // original untouched
    expect(out).not.toBe(input);
  });

  it('completes a final with no downstream round and no error', () => {
    const r = rounds();
    r[1][0].sideA = { id: 'a', name: 'Alice' };
    r[1][0].sideB = { id: 'c', name: 'Carol' };
    const out = propagateBracketWinnerLocal(r, 'm-r1-0', 'Alice');
    expect(out[1][0].status).toBe('completed');
    expect(out[1][0].winner).toMatchObject({ name: 'Alice' });
  });

  it('returns the input unchanged for an unknown match id or missing rounds', () => {
    const r = rounds();
    expect(propagateBracketWinnerLocal(r, 'nope', 'X')).toBe(r);
    expect(propagateBracketWinnerLocal(null, 'm-r2-0', 'Alice')).toBe(null);
  });

  it('resolves same-named competitors by participant id rather than sideA-first name match', () => {
    const sameNameRounds = [
      [
        {
          id: 'm-r2-0',
          status: 'scheduled',
          sideA: { id: 'a1', name: 'Tanaka Kenji', dojo: 'Dojo A' },
          sideB: { id: 'b1', name: 'Tanaka Kenji', dojo: 'Dojo B' },
        },
        { id: 'm-r2-1', status: 'scheduled', sideA: { id: 'c', name: 'Carol' }, sideB: { id: 'd', name: 'Dan' } },
      ],
      [
        { id: 'm-r1-0', status: 'pending', sideA: { id: '', name: 'Winner of r2-m0' }, sideB: { id: '', name: 'Winner of r2-m1' } },
      ],
    ];
    const out = propagateBracketWinnerLocal(sameNameRounds, 'm-r2-0', { id: 'b1', name: 'Tanaka Kenji', dojo: 'Dojo B' });
    expect(out[0][0].winner).toMatchObject({ id: 'b1', dojo: 'Dojo B' });
    expect(out[1][0].sideA).toMatchObject({ id: 'b1', name: 'Tanaka Kenji', dojo: 'Dojo B' });
  });
});

describe('withOwnBracketAdvances; a queued knockout result keeps its advance (bc-kadv)', () => {
    // A court read answered before the queued finish reached the server: M1 still
    // running, Match 3 still waiting on "Winner of r0-m0".
    const feed = () => [{
        id: 'ko', bracket: { rounds: [
            [
                { id: 'r0-m0', status: 'running', sideA: { id: 'p1', name: 'P1' }, sideB: { id: 'p2', name: 'P2' }, modifiedAt: 10 },
                { id: 'r0-m1', status: 'running', sideA: { id: 'p3', name: 'P3' }, sideB: { id: 'p4', name: 'P4' }, modifiedAt: 10 },
            ],
            [{ id: 'r1-m0', status: 'pending', sideA: 'Winner of r0-m0', sideB: 'Winner of r0-m1' }],
        ] },
    }];
    const finish = (winner) => ({ status: 'completed', kind: 'score', payload: { status: 'completed', winner }, landed: false });

    it('advances the winner of a finish still queued over a court read that does not show it', () => {
        const moves = { 'ko/r0-m0': finish('P2'), 'ko/r0-m1': finish('P3') };
        const out = withOwnBracketAdvances(feed(), (m) => moves[`${m.compId}/${m.id}`] || null);
        const next = out[0].bracket.rounds[1][0];
        expect(next.sideA).toEqual({ id: 'p2', name: 'P2' });
        expect(next.sideB).toEqual({ id: 'p3', name: 'P3' });
        expect(next.status).toBe('scheduled');
    });

    it('keeps the flag counts of a queued engi finish on the completed feeder row', () => {
        const engi = { status: 'completed', kind: 'score', payload: { status: 'completed', flagsA: 3, flagsB: 2 }, landed: false };
        const moves = { 'ko/r0-m0': engi };
        const out = withOwnBracketAdvances(feed(), (m) => moves[`${m.compId}/${m.id}`] || null);
        const row = out[0].bracket.rounds[0][0];
        expect(row.status).toBe('completed');
        expect(row).toMatchObject({ flagsA: 3, flagsB: 2 });
        expect(out[0].bracket.rounds[1][0].sideA).toEqual({ id: 'p1', name: 'P1' });
    });

    it('advances again a winner this device advanced and then also finished', () => {
        const moves = { 'ko/r0-m0': finish('P1'), 'ko/r0-m1': finish('P4'), 'ko/r1-m0': finish('P4') };
        const comps = feed();
        comps[0].bracket.rounds.push([{ id: 'r2-m0', status: 'pending', sideA: 'Winner of r1-m0', sideB: 'Winner of r1-m1' }]);
        const out = withOwnBracketAdvances(comps, (m) => moves[`${m.compId}/${m.id}`] || null);
        expect(out[0].bracket.rounds[2][0].sideA).toEqual({ id: 'p4', name: 'P4' });
    });

    it('returns the same competitions when this device holds no knockout result', () => {
        const comps = feed();
        expect(withOwnBracketAdvances(comps, () => null)).toBe(comps);
    });

    it('leaves a result the feed already shows to the feed', () => {
        const comps = feed();
        comps[0].bracket.rounds[0][0] = { ...comps[0].bracket.rounds[0][0], status: 'completed', winner: { id: 'p1', name: 'P1' } };
        const out = withOwnBracketAdvances(comps, () => finish('P2'));
        expect(out[0].bracket.rounds[1][0].sideA).toBe('Winner of r0-m0');
    });

    it('advances side B and seeds side A to bronze when same-named different-dojo semifinalists meet and Aka withdraws', () => {
        const comps = [{
            id: 'ko',
            bracket: {
                rounds: [
                    [
                        {
                            id: 'sf-0',
                            status: 'running',
                            sideA: { id: 'a1', name: 'Tanaka Kenji', dojo: 'Dojo A' },
                            sideB: { id: 'b1', name: 'Tanaka Kenji', dojo: 'Dojo B' },
                            modifiedAt: 10,
                        },
                        {
                            id: 'sf-1',
                            status: 'running',
                            sideA: { id: 'p3', name: 'P3', dojo: 'Dojo C' },
                            sideB: { id: 'p4', name: 'P4', dojo: 'Dojo D' },
                            modifiedAt: 10,
                        },
                    ],
                    [{ id: 'r1-m0', status: 'pending', sideA: 'Winner of r0-m0', sideB: 'Winner of r0-m1' }],
                ],
                thirdPlaceMatch: { id: 'bronze', status: 'pending', sideA: 'Winner of r0-m0', sideB: 'Winner of r0-m1' },
            },
        }];
        const move = {
            status: 'completed',
            kind: 'decision',
            payload: { decision: 'kiken-injury', decisionBy: 'aka' },
            landed: false,
        };
        const out = withOwnBracketAdvances(comps, (m) => (m.id === 'sf-0' ? move : null));
        expect(out[0].bracket.rounds[1][0].sideA).toEqual({ id: 'b1', name: 'Tanaka Kenji', dojo: 'Dojo B' });
        expect(out[0].bracket.thirdPlaceMatch.sideA).toEqual({ id: 'a1', name: 'Tanaka Kenji', dojo: 'Dojo A' });
    });

    it('advances side B by winnerId when same-named different-dojo semifinalists finish by score', () => {
        const comps = [{
            id: 'ko',
            bracket: {
                rounds: [
                    [
                        {
                            id: 'sf-0',
                            status: 'running',
                            sideA: { id: 'a1', name: 'Tanaka Kenji', dojo: 'Dojo A' },
                            sideB: { id: 'b1', name: 'Tanaka Kenji', dojo: 'Dojo B' },
                            modifiedAt: 10,
                        },
                        {
                            id: 'sf-1',
                            status: 'running',
                            sideA: { id: 'p3', name: 'P3', dojo: 'Dojo C' },
                            sideB: { id: 'p4', name: 'P4', dojo: 'Dojo D' },
                            modifiedAt: 10,
                        },
                    ],
                    [{ id: 'r1-m0', status: 'pending', sideA: 'Winner of r0-m0', sideB: 'Winner of r0-m1' }],
                ],
                thirdPlaceMatch: { id: 'bronze', status: 'pending', sideA: 'Winner of r0-m0', sideB: 'Winner of r0-m1' },
            },
        }];
        const move = {
            status: 'completed',
            kind: 'score',
            payload: { status: 'completed', winner: 'Tanaka Kenji', winnerId: 'b1' },
            landed: false,
        };
        const out = withOwnBracketAdvances(comps, (m) => (m.id === 'sf-0' ? move : null));
        expect(out[0].bracket.rounds[1][0].sideA).toEqual({ id: 'b1', name: 'Tanaka Kenji', dojo: 'Dojo B' });
        expect(out[0].bracket.thirdPlaceMatch.sideA).toEqual({ id: 'a1', name: 'Tanaka Kenji', dojo: 'Dojo A' });
    });

    it('preserves flat sideAId/sideBId when same-named raw-string semifinalists advance on Aka withdrawal', () => {
        const comps = [{
            id: 'ko',
            bracket: {
                rounds: [
                    [
                        {
                            id: 'sf-0',
                            status: 'running',
                            sideA: 'Tanaka Kenji',
                            sideAId: 'a1',
                            sideB: 'Tanaka Kenji',
                            sideBId: 'b1',
                            modifiedAt: 10,
                        },
                        {
                            id: 'sf-1',
                            status: 'running',
                            sideA: 'P3',
                            sideAId: 'p3',
                            sideB: 'P4',
                            sideBId: 'p4',
                            modifiedAt: 10,
                        },
                    ],
                    [{ id: 'r1-m0', status: 'pending', sideA: 'Winner of r0-m0', sideB: 'Winner of r0-m1' }],
                ],
                thirdPlaceMatch: { id: 'bronze', status: 'pending', sideA: 'Winner of r0-m0', sideB: 'Winner of r0-m1' },
            },
        }];
        const move = {
            status: 'completed',
            kind: 'decision',
            payload: { decision: 'kiken-injury', decisionBy: 'aka' },
            landed: false,
        };
        const out = withOwnBracketAdvances(comps, (m) => (m.id === 'sf-0' ? move : null));
        expect(out[0].bracket.rounds[1][0]).toMatchObject({ sideA: 'Tanaka Kenji', sideAId: 'b1' });
        expect(out[0].bracket.thirdPlaceMatch).toMatchObject({ sideA: 'Tanaka Kenji', sideAId: 'a1' });
    });
});

describe('groupQueueMatches; Upcoming queue grouping', () => {
  const pool = (poolName, id) => ({ phase: 'pool', compFormat: 'mixed', poolName, id });
  const bracket = (round, roundIndex, id) => ({ phase: 'bracket', compFormat: 'mixed', round, roundIndex, id });

  it('returns null (flat) for a league competition; no grouping', () => {
    const matches = [
      { phase: 'pool', compFormat: 'league', poolName: 'League table', id: 'l1' },
      { phase: 'pool', compFormat: 'league', poolName: 'League table', id: 'l2' },
    ];
    expect(groupQueueMatches(matches)).toBeNull();
  });

  it('returns null for an empty list', () => {
    expect(groupQueueMatches([])).toBeNull();
  });

  it('groups pool matches by pool name in first-appearance order', () => {
    const groups = groupQueueMatches([
      pool('Pool A', 'a1'), pool('Pool A', 'a2'), pool('Pool B', 'b1'),
    ]);
    expect(groups.map((g) => g.label)).toEqual(['Pool A', 'Pool B']);
    expect(groups[0].matches.map((m) => m.id)).toEqual(['a1', 'a2']);
    expect(groups[1].matches.map((m) => m.id)).toEqual(['b1']);
  });

  it('groups knockout matches by round name', () => {
    const groups = groupQueueMatches([
      bracket('Semifinals', 0, 's1'), bracket('Semifinals', 0, 's2'), bracket('Final', 1, 'f1'),
    ]);
    expect(groups.map((g) => g.label)).toEqual(['Semifinals', 'Final']);
    expect(groups[0].matches.map((m) => m.id)).toEqual(['s1', 's2']);
    expect(groups[1].matches.map((m) => m.id)).toEqual(['f1']);
  });

  it('keeps pools and rounds as separate groups for a mixed comp mid-transition', () => {
    const groups = groupQueueMatches([
      pool('Pool A', 'a1'), bracket('Semifinals', 0, 's1'),
    ]);
    expect(groups.map((g) => g.label)).toEqual(['Pool A', 'Semifinals']);
  });
});


describe('isTeamMatch; gates the "Enter lineup" affordance', () => {
  it('true for team encounters (by compKind or teamSize)', () => {
    expect(isTeamMatch({ compKind: 'team' })).toBe(true);
    expect(isTeamMatch({ teamSize: 5 })).toBe(true);
  });
  it('false for individual bouts and missing matches', () => {
    expect(isTeamMatch({ compKind: 'individual', teamSize: 0 })).toBe(false);
    expect(isTeamMatch({})).toBe(false);
    expect(isTeamMatch(null)).toBe(false);
  });
});

// applyBronzeLoserLocal mirrors the Go engine's bronze-seeding rule: when a
// SEMIFINAL completes (R === rounds.length - 2) and a thirdPlaceMatch exists,
// the loser is placed in thirdPlaceMatch.sideA (M even) or sideB (M odd).
// This is the client-side mirror used by applyLocalBracketWin so an offline
// court running both semifinals can start the bronze bout without a server
// round-trip. Pure + immutable: returns a new thirdPlaceMatch object or null.
describe('applyBronzeLoserLocal; offline bronze-match seeding from semifinal loser', () => {
  // 4-player bracket: rounds[0] = 2 semifinals (R=0), rounds[1] = final (R=1).
  // rounds.length - 2 = 0, so rounds[0] is the semifinal round.
  const makeBracket = () => ({
    rounds: [
      [
        { id: 'sf-0', status: 'scheduled', sideA: { id: 'a', name: 'Alice' }, sideB: { id: 'b', name: 'Bob' } },
        { id: 'sf-1', status: 'scheduled', sideA: { id: 'c', name: 'Carol' }, sideB: { id: 'd', name: 'Dan' } },
      ],
      [
        { id: 'final', status: 'pending', sideA: { id: '', name: 'Winner of r2-m0' }, sideB: { id: '', name: 'Winner of r2-m1' } },
      ],
    ],
    thirdPlaceMatch: {
      id: 'bronze',
      status: 'pending',
      sideA: { id: '', name: 'Winner of r2-m0' },
      sideB: { id: '', name: 'Winner of r2-m1' },
    },
  });

  it('[CONFIRMING] seeds the loser into thirdPlaceMatch.sideA when M is even (sf-0)', () => {
    // sf-0 is M=0 (even): Alice wins → Bob (loser) goes to bronze.sideA
    const { rounds, thirdPlaceMatch } = makeBracket();
    const newBronze = applyBronzeLoserLocal(rounds, 'sf-0', 'Alice', thirdPlaceMatch);
    expect(newBronze).not.toBeNull();
    expect(newBronze.sideA).toMatchObject({ id: 'b', name: 'Bob' });
    expect(newBronze.sideB).toMatchObject({ name: 'Winner of r2-m1' }); // untouched
  });

  it('seeds the loser into thirdPlaceMatch.sideB when M is odd (sf-1)', () => {
    // sf-1 is M=1 (odd): Carol wins → Dan (loser) goes to bronze.sideB
    const { rounds, thirdPlaceMatch } = makeBracket();
    const newBronze = applyBronzeLoserLocal(rounds, 'sf-1', 'Carol', thirdPlaceMatch);
    expect(newBronze).not.toBeNull();
    expect(newBronze.sideB).toMatchObject({ id: 'd', name: 'Dan' });
    expect(newBronze.sideA).toMatchObject({ name: 'Winner of r2-m0' }); // untouched
  });

  it('returns null (no-op) when the scored match is not a semifinal (final round)', () => {
    const b = makeBracket();
    b.rounds[1][0].sideA = { id: 'a', name: 'Alice' };
    b.rounds[1][0].sideB = { id: 'c', name: 'Carol' };
    const result = applyBronzeLoserLocal(b.rounds, 'final', 'Alice', b.thirdPlaceMatch);
    expect(result).toBeNull();
  });

  it('returns null when thirdPlaceMatch is absent', () => {
    const { rounds } = makeBracket();
    expect(applyBronzeLoserLocal(rounds, 'sf-0', 'Alice', null)).toBeNull();
    expect(applyBronzeLoserLocal(rounds, 'sf-0', 'Alice', undefined)).toBeNull();
  });

  it('does not assign a placeholder "Winner of …" loser to the bronze', () => {
    // If sideA of the semifinal is itself an unresolved placeholder, the
    // "loser" would be a placeholder name — must be rejected.
    const b = makeBracket();
    b.rounds[0][0].sideA = { id: '', name: 'Winner of r3-m0' };
    // Bob wins against an unresolved sideA; loser is the placeholder — no assignment
    const result = applyBronzeLoserLocal(b.rounds, 'sf-0', 'Bob', b.thirdPlaceMatch);
    expect(result).toBeNull();
  });

  it('is immutable: does not mutate the input thirdPlaceMatch', () => {
    const { rounds, thirdPlaceMatch } = makeBracket();
    const origSideA = thirdPlaceMatch.sideA;
    applyBronzeLoserLocal(rounds, 'sf-0', 'Alice', thirdPlaceMatch);
    expect(thirdPlaceMatch.sideA).toBe(origSideA);
  });

  it('seeds the losing side by id when same-named competitors meet in a semifinal', () => {
    const b = {
      rounds: [
        [
          {
            id: 'sf-0',
            status: 'scheduled',
            sideA: { id: 'a1', name: 'Tanaka Kenji', dojo: 'Dojo A' },
            sideB: { id: 'b1', name: 'Tanaka Kenji', dojo: 'Dojo B' },
          },
          { id: 'sf-1', status: 'scheduled', sideA: { id: 'c', name: 'Carol' }, sideB: { id: 'd', name: 'Dan' } },
        ],
        [
          { id: 'final', status: 'pending', sideA: { id: '', name: 'Winner of r2-m0' }, sideB: { id: '', name: 'Winner of r2-m1' } },
        ],
      ],
      thirdPlaceMatch: {
        id: 'bronze',
        status: 'pending',
        sideA: { id: '', name: 'Winner of r2-m0' },
        sideB: { id: '', name: 'Winner of r2-m1' },
      },
    };
    const newBronze = applyBronzeLoserLocal(b.rounds, 'sf-0', { id: 'b1', name: 'Tanaka Kenji', dojo: 'Dojo B' }, b.thirdPlaceMatch);
    expect(newBronze).not.toBeNull();
    expect(newBronze.sideA).toMatchObject({ id: 'a1', name: 'Tanaka Kenji', dojo: 'Dojo A' });
  });
});
