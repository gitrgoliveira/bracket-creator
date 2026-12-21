// mp-yqxn.1: TeamScoreEditorModal config matrix.
//
// Mounts the REAL team editor (via the ScoreEditorModal dispatch, exactly as
// every mount site does) across the full config matrix
//   {format(+phase)} × {teamSize: 3, 5} × {teamMatchType: fixed, kachinuki}
//   × {naginata: on, off}
// and asserts, per cell, WHICH controls render. Config reaches the editor two
// ways, mirroring production: match-level stamps (compFormat, teamMatchType —
// stamped by viewer_utils.compMatches) and the async competition fetch
// (naginata — via window.API.fetchCompetitionDetails).
//
// Formats map to phases: knockout has ONLY bracket matches; league and swiss
// have ONLY pool-shaped matches; mixed has both. Cells outside that mapping
// are product-impossible and asserted as such in the IMPOSSIBLE CELLS block
// below, not silently skipped.
//
// REGRESSION-PIN ONLY (epic mp-yqxn constraint): DOM assertions prove nothing
// about rendering, friction, or legibility under time pressure. Judgement
// calls belong to the browser-review children named in the comments.

import React from 'react';
import { render, act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach, beforeEach } from 'vitest';
import { makeFakeOutbox } from '../helpers/fake_outbox.js';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { FORMAT_PHASES, IMPOSSIBLE_FORMAT_PHASES, cellKey, NAGINATA, KENDO_SET, NAGINATA_SET } from './score_editor_matrix_axes.js';

const STUBBED_GLOBALS = {
  isHikiwake: (_type) => false,
  arraysEqual: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]),
  isKikenDecision: (_kind) => false,
  isTextEntry: () => false,
  isInteractiveTarget: () => false,
  confirmDialog: vi.fn().mockResolvedValue(true),
  API: {
    fetchCompetitionDetails: vi.fn().mockResolvedValue(null),
    recordScore: vi.fn().mockResolvedValue(undefined),
    recordDaihyosen: vi.fn(),
    removeDaihyosen: vi.fn(),
    putMatchLineup: vi.fn(),
    recordDecision: vi.fn(),
  },
  AdminLineupHelpers: { rosterFor: vi.fn().mockReturnValue([]) },
  compMatches: () => [],
  Term: ({ children }) => <span>{children}</span>,
  GlossaryHint: ({ name }) => <span title={name} />,
};

let restoreGlobals;
let ScoreEditorModal;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_scoring_modal.jsx');
  ScoreEditorModal = window.ScoreEditorModal;
});

afterAll(() => restoreGlobals());

// ── matrix ───────────────────────────────────────────────────────────────────

// Shared axes + letter tables live in score_editor_matrix_axes.js (kept in
// lockstep with the individual-editor matrix). Team-only axes stay here.
const TEAM_SIZES = [3, 5];
const MATCH_TYPES = ['fixed', 'kachinuki'];

const CELLS = FORMAT_PHASES.flatMap(fp =>
  TEAM_SIZES.flatMap(teamSize =>
    MATCH_TYPES.flatMap(tmt =>
      NAGINATA.map(naginata => ({ ...fp, teamSize, tmt, naginata }))
    )
  )
);

function cellName(c) {
  return `${c.format}/${c.phase} size=${c.teamSize} ${c.tmt} naginata=${c.naginata}`;
}

function makeTeamMatch(cell, overrides = {}) {
  return {
    id: 'm1',
    compId: 'comp1',
    status: 'running',
    phase: cell.phase,
    court: 'A',
    compKind: 'team',
    teamSize: cell.teamSize,
    compFormat: cell.format,
    teamMatchType: cell.tmt,
    ...(cell.phase === 'pool'
      ? { poolName: 'Pool 1' }
      : { round: 'Semi-final', matchNumber: 1 }),
    sideA: { id: 'team-A', name: 'Team A' },
    sideB: { id: 'team-B', name: 'Team B' },
    ...overrides,
  };
}

// Mock the competition fetch for this cell, mount through the dispatcher, and
// flush the async compMeta effect inside act() so assertions see settled state.
async function renderCell(cell, matchOverrides = {}, props = {}) {
  window.API.fetchCompetitionDetails = vi.fn().mockResolvedValue({
    id: 'comp1',
    config: {
      format: cell.format,
      teamMatchType: cell.tmt,
      naginata: cell.naginata,
      players: [],
    },
  });
  let utils;
  await act(async () => {
    utils = render(
      <ScoreEditorModal
        match={makeTeamMatch(cell, matchOverrides)}
        onClose={vi.fn()}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        password=""
        {...props}
      />
    );
  });
  return utils;
}

describe('TeamScoreEditorModal config matrix (running match, admin surface)', () => {
  it.each(CELLS.map(c => [cellName(c), c]))('%s', async (_name, cell) => {
    const { container } = await renderCell(cell);

    // Bout rows: fixed renders every position; kachinuki renders ONLY the
    // current bout (bootstrap: bout 1 on a fresh match) — see
    // kachinukiVisiblePositions. Whether hiding earlier/later bouts is the
    // right operator affordance is ruled on by mp-yqxn.2.
    const rows = container.querySelectorAll('.team-sub-match');
    expect(rows.length).toBe(cell.tmt === 'kachinuki' ? 1 : cell.teamSize);

    // Sune: the per-bout ippon buttons gain "S" ONLY when the competition is
    // naginata (admin_scoring_shared.jsx getIpponButtons(isNaginataTeam)).
    const letters = new Set(
      [...container.querySelectorAll('.ipt-btn')].map(b => b.textContent)
    );
    expect(letters).toEqual(cell.naginata ? NAGINATA_SET : KENDO_SET);

    // Encho affordance: the top overtime pill is present for FIXED formats
    // (collapsed while no overtime is active; the stepper itself is now
    // unbounded above per mp-m4bn). mp-gmcg: in a running kachinuki match
    // (bout mode) the top pill is suppressed — declaring encho there is the
    // optional footer Encho on a tied bout, not a top period-stepper — so the
    // pill must be ABSENT for kachinuki cells.
    if (cell.tmt === 'kachinuki') {
      expect(screen.queryByTestId('scoring-modal-encho-pill')).toBeNull();
    } else {
      expect(screen.queryByTestId('scoring-modal-encho-pill')).not.toBeNull();
    }

    // Daihyosen affordance is knockout-only (T141): phase "bracket", or the
    // knockout/mixed fallback for non-pool phases. Pool matches resolve ties
    // via standings + the auto-injected pool daihyosen instead. mp-gmcg:
    // daihyosen does not exist in kachinuki (a tied final bout goes to encho
    // on that same bout), so the ADD affordance is hidden for kachinuki even
    // in a knockout — the tie resolves via the inline Encho path instead.
    const expectDaihyosen = cell.phase === 'bracket' && cell.tmt !== 'kachinuki';
    expect(!!screen.queryByTestId('scoring-modal-daihyosen-button')).toBe(expectDaihyosen);

    // Admin decision controls (kiken/fusenpai) render on the admin surface.
    expect(screen.queryByTestId('scoring-modal-kiken-voluntary-button')).not.toBeNull();
    expect(screen.queryByTestId('scoring-modal-kiken-injury-button')).not.toBeNull();
    expect(screen.queryByTestId('scoring-modal-fusenpai-button')).not.toBeNull();

    // Per-bout tie + fusensho affordances scale with the visible rows.
    expect(screen.queryAllByTestId('scoring-modal-tie-button').length).toBe(rows.length);
    expect(screen.queryAllByTestId('scoring-modal-fusensho-button').length).toBe(rows.length * 2);
  });
});

describe('TeamScoreEditorModal IMPOSSIBLE CELLS (asserted, not skipped)', () => {
  // kachinuki × teamSize<2 is rejected at create/settings time
  // (state.ValidateTeamMatchType: "kachinuki requires teamSize >= 2"), so the
  // matrix's teamSize axis {3,5} already covers every legal kachinuki size
  // bracket. Nothing to mount for size<2; recorded here so the cell is
  // visibly excluded rather than forgotten.

  // Expectations are pinned explicitly because the team editor's knockout gate
  // is TWO clauses (phase === "bracket" OR knockout/mixed with a non-pool
  // phase, admin_scoring_team.jsx isKnockoutPhase) — deriving the expected
  // value from phase alone would silently mis-pin a future cell exercising the
  // format clause. Pinned:
  //   knockout × pool      → NON-knockout: no in-match daihyosen (a drawn pool
  //                          match must never grow one). Ruled on by mp-yqxn.2.
  //   league|swiss × bracket → the phase clause runs FIRST, so the daihyosen
  //                          affordance renders although the round-robin format
  //                          has no rules for it. Ruled on by mp-yqxn.3
  //                          (league) / mp-yqxn.4 (swiss).
  const IMPOSSIBLE_EXPECT_DAIHYOSEN = {
    'knockout/pool': false,
    'league/bracket': true,
    'swiss/bracket': true,
  };

  // Both directions at once: a newly-derived cell with no pinned expectation
  // AND a stale expectation for a cell that became product-possible each fail
  // this 1:1 check by name.
  it('expectation map stays 1:1 with the derived impossible-cell list', () => {
    expect(Object.keys(IMPOSSIBLE_EXPECT_DAIHYOSEN).sort()).toEqual(
      IMPOSSIBLE_FORMAT_PHASES.map(cellKey).sort()
    );
  });

  it.each(IMPOSSIBLE_FORMAT_PHASES.map(fp => [`${fp.format} × phase "${fp.phase}"`, fp]))(
    '%s: product-impossible; the editor trusts the phase stamp',
    async (_name, fp) => {
      await renderCell({ ...fp, teamSize: 5, tmt: 'fixed', naginata: false });
      expect(!!screen.queryByTestId('scoring-modal-daihyosen-button')).toBe(IMPOSSIBLE_EXPECT_DAIHYOSEN[cellKey(fp)]);
    }
  );
});

describe('TeamScoreEditorModal selfReport (public self-run surface)', () => {
  it('selfReport hides the admin decision controls', async () => {
    await renderCell(
      { format: 'mixed', phase: 'pool', teamSize: 5, tmt: 'fixed', naginata: false },
      {},
      { selfReport: true }
    );
    expect(screen.queryByTestId('scoring-modal-kiken-voluntary-button')).toBeNull();
    expect(screen.queryByTestId('scoring-modal-fusenpai-button')).toBeNull();
    // Scoring itself stays available.
    expect(screen.queryAllByTestId('scoring-modal-tie-button').length).toBeGreaterThan(0);
  });
});

describe('TeamScoreEditorModal encho stepper is unbounded (mp-m4bn)', () => {
  async function expandEncho() {
    await act(async () => {
      fireEvent.click(screen.getByTestId('scoring-modal-encho-pill'));
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('scoring-modal-encho-checkbox'));
    });
  }

  it('the + stepper never disables, however many periods were fought', async () => {
    // mp-m4bn: unbounded by design — see the nextEnchoPeriod docstring in
    // admin_scoring_shared.jsx. This is the end-to-end pin: the button never
    // disables and there is no "maximum reached" alert to show.
    await renderCell({ format: 'mixed', phase: 'bracket', teamSize: 5, tmt: 'fixed', naginata: false });
    await expandEncho();
    const inc = screen.getByRole('button', { name: 'Increase overtime period count' });
    for (let i = 0; i < 6; i++) {
      expect(inc.disabled).toBe(false);
      await act(async () => { fireEvent.click(inc); });
    }
    expect(inc.disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    // 15s, not the 5s default. This case re-renders a five-person team editor
    // seven times (once per stepper tap plus the initial mount) and measures
    // around 5.4s on a busy box, so it timed out whenever the machine was
    // loaded -- reproduced by running several suites concurrently. The six
    // taps are the pin ("however many periods"), so they stay; the arbitrary
    // default is what gives way.
  }, 15000);
});

describe('TeamScoreEditorModal kachinuki bout navigation', () => {
  const KACHI_CELL = { format: 'knockout', phase: 'bracket', teamSize: 5, tmt: 'kachinuki', naginata: false };

  it('RUNNING: the fought bouts render as read-only rows above the current editable bout', async () => {
    // Server bout log: bout 1 fought (won by A1), bout 2 appended by
    // engine.AdvanceKachinuki and not yet scored. Both render (mp-gmcg): bout 1
    // as a READ-ONLY team-sheet row (no scoring controls) above bout 2, the
    // current editable bout — the operator sees the whole encounter like a
    // regular team sheet. The read-only row is TAPPABLE to reopen it inline
    // for correction (mp-gmcg; see the correction tests below); until tapped
    // it carries no scoring controls.
    const { container } = await renderCell(KACHI_CELL, {
      subResults: [
        { position: 1, sideA: 'A1', sideB: 'B1', ipponsA: ['M', 'K'], ipponsB: [], winner: 'A1' },
        { position: 2, sideA: 'A1', sideB: 'B2', ipponsA: [], ipponsB: [] },
      ],
    });
    const rows = container.querySelectorAll('.team-sub-match');
    expect(rows.length).toBe(2);
    expect([...rows].map(r => r.querySelector('.team-sub-match__pos-num').textContent)).toEqual(['1', '2']);
    // Bout 1 (fought) is read-only — no scoring controls; bout 2 (current) is editable.
    expect(rows[0].classList.contains('team-sub-match--readonly')).toBe(true);
    expect(rows[0].querySelector('.team-sub-match__btns')).toBeNull();
    expect(rows[1].classList.contains('team-sub-match--readonly')).toBe(false);
    expect(rows[1].querySelector('.team-sub-match__btns')).not.toBeNull();
  });

  it('RUNNING: a fought hikiwake bout shows an X on its read-only row', async () => {
    // Bout 1 fought to a hikiwake (both retire), bout 2 appended and unscored.
    // The read-only row for bout 1 carries the same centre X mark as an editable
    // tie, so a draw in the fought history is unambiguous.
    const { container } = await renderCell(KACHI_CELL, {
      subResults: [
        { position: 1, sideA: 'A1', sideB: 'B1', ipponsA: [], ipponsB: [], decision: 'hikiwake' },
        { position: 2, sideA: 'A2', sideB: 'B2', ipponsA: [], ipponsB: [] },
      ],
    });
    const rows = container.querySelectorAll('.team-sub-match');
    expect(rows.length).toBe(2);
    expect(rows[0].classList.contains('team-sub-match--readonly')).toBe(true);
    expect(rows[0].querySelector('.tsm-draw')?.textContent).toBe('X');
    // No winner is bolded on a tie.
    expect(rows[0].querySelector('.tsm-name__static--win')).toBeNull();
  });

  it('RUNNING: every non-tie bout middle reads "vs" — decided AND pending — never a dash', async () => {
    // Durable fix: the editor derives its centre from the single-source
    // boutMiddle (CLAUDE.md § Match Decision Types: the middle is vs/X/(E)/(DH)
    // only; a dash is a CELL value, never the middle). A DECIDED-by-points bout
    // reads "vs" like the bracket/scoreboard (the cell ippon letters carry the
    // score), and an unplayed bout reads "vs" too. Bout 1 fought (Aka wins,
    // read-only done row), bout 2 appended and unscored (live entry row).
    const { container } = await renderCell(KACHI_CELL, {
      subResults: [
        { position: 1, sideA: 'A1', sideB: 'B1', ipponsA: ['M', 'M'], ipponsB: [], winner: 'A1' },
        { position: 2, sideA: 'A1', sideB: 'B2', ipponsA: [], ipponsB: [] },
      ],
    });
    const rows = container.querySelectorAll('.team-sub-match');
    const decidedMid = rows[0].querySelector('.team-sub-match__score'); // done, decided by points
    const pendingMid = rows[1].querySelector('.team-sub-match__score'); // live, unscored
    expect(decidedMid?.textContent).toBe('vs');
    expect(pendingMid?.textContent).toBe('vs');
    expect((decidedMid?.textContent || '') + (pendingMid?.textContent || '')).not.toContain('–');
  });

  it('RUNNING: the keyboard cannot score a bout that is already decided (no impossible 2-2)', async () => {
    // Regression for the /simplify catch: keyboard scoring must honour the same
    // guards as the ippon buttons (disabled once decided, capped per side), so
    // it can't record a score the taps forbid.
    const { container } = await renderCell(KACHI_CELL, {
      subResults: [{ position: 1, sideA: 'A1', sideB: 'B1', ipponsA: [], ipponsB: [] }],
    });
    const filled = (side) => container.querySelectorAll(`.tsm-center-pts--${side} .editor-side__pt--filled`).length;
    // Score Shiro (no shift) to 2 ippons via the keyboard: the bout is now decided.
    await act(async () => { fireEvent.keyDown(document.body, { key: 'm' }); });
    await act(async () => { fireEvent.keyDown(document.body, { key: 'k' }); });
    expect(filled('shiro')).toBe(2);
    // A further Aka keystroke (Shift+M) is a no-op — a decided bout can't reach 2-2.
    await act(async () => { fireEvent.keyDown(document.body, { key: 'M', shiftKey: true }); });
    expect(filled('aka')).toBe(0);
  });

  it('RUNNING: tapping a fought bout reopens it inline with scoring controls (mp-gmcg)', async () => {
    // The mid-encounter correction path: a fought bout is read-only with a
    // black expand caret and aria-expanded=false, and tapping it reopens the
    // SAME scoring controls as the current bout, in place, flagged as the bout
    // being corrected with a collapse caret. No Reopen/End round-trip needed.
    const { container } = await renderCell(KACHI_CELL, {
      subResults: [
        { position: 1, sideA: 'A1', sideB: 'B1', ipponsA: [], ipponsB: ['M', 'K'], winner: 'B1' },
        { position: 2, sideA: 'A2', sideB: 'B1', ipponsA: [], ipponsB: [] },
      ],
    });
    const done = screen.getByTestId('kachinuki-done-bout-0');
    expect(done.classList.contains('team-sub-match--readonly')).toBe(true);
    expect(done.getAttribute('aria-expanded')).toBe('false');
    expect(done.querySelector('.tsm-caret')).not.toBeNull();
    expect(done.querySelector('.team-sub-match__btns')).toBeNull();
    await act(async () => { fireEvent.click(done); });
    const rows = container.querySelectorAll('.team-sub-match');
    expect(rows.length).toBe(2);
    // Bout 1 now editable + flagged as being corrected; bout 2 stays editable.
    expect(rows[0].classList.contains('team-sub-match--correcting')).toBe(true);
    expect(rows[0].querySelector('.team-sub-match__btns')).not.toBeNull();
    expect(rows[1].querySelector('.team-sub-match__btns')).not.toBeNull();
    // The collapse caret (rotated, aria-expanded=true) is the close control.
    const caret = screen.getByTestId('kachinuki-done-collapse-0');
    // bc-tp44: only the GLYPH is rotated. Rotating the button itself made its
    // 44x36 tap box hit-test as 36x44.
    expect(caret.classList.contains('tsm-caret--open')).toBe(false);
    expect(caret.classList.contains('tsm-caret-btn')).toBe(true);
    const glyph = caret.querySelector('.tsm-caret.tsm-caret--open');
    expect(glyph).not.toBeNull();
    expect(glyph.getAttribute('aria-hidden')).toBe('true');
    // Drawn by Icon, not a typed triangle (operator decision H1).
    expect(glyph.getAttribute('data-icon')).toBe('chevron-right');
    expect(caret.getAttribute('aria-expanded')).toBe('true');
  });

  it('RUNNING: correcting a fought bout without changing the winner shows no chain warning (mp-gmcg)', async () => {
    // Shiro (sideB) won 2-1. Removing the loser's (Aka) ippon is a pure score
    // fix: the winner is unchanged, so the later bouts are unaffected and no
    // warning shows.
    const { container } = await renderCell(KACHI_CELL, {
      subResults: [
        { position: 1, sideA: 'A1', sideB: 'B1', ipponsA: ['M'], ipponsB: ['M', 'K'], winner: 'B1' },
        { position: 2, sideA: 'A2', sideB: 'B1', ipponsA: [], ipponsB: [] },
      ],
    });
    await act(async () => { fireEvent.click(screen.getByTestId('kachinuki-done-bout-0')); });
    const bout0 = container.querySelectorAll('.team-sub-match')[0];
    const akaFilled = bout0.querySelectorAll('.tsm-center-pts--aka .editor-side__pt--filled');
    expect(akaFilled.length).toBe(1);
    await act(async () => { fireEvent.click(akaFilled[0]); });
    expect(screen.queryByTestId('kachinuki-done-edit-warn')).toBeNull();
  });

  it('RUNNING: changing who won a fought bout warns the later bouts need re-checking (mp-gmcg)', async () => {
    // Shiro (sideB) won 2-1. Removing a winner ippon makes it 1-1 — no longer
    // Shiro's win — which reshapes who-stays-on for every later bout. The app
    // never restacks them itself (only the courtside operator knows the real
    // later results), so it warns instead.
    const { container } = await renderCell(KACHI_CELL, {
      subResults: [
        { position: 1, sideA: 'A1', sideB: 'B1', ipponsA: ['M'], ipponsB: ['M', 'K'], winner: 'B1' },
        { position: 2, sideA: 'A2', sideB: 'B1', ipponsA: [], ipponsB: [] },
      ],
    });
    await act(async () => { fireEvent.click(screen.getByTestId('kachinuki-done-bout-0')); });
    expect(screen.queryByTestId('kachinuki-done-edit-warn')).toBeNull();
    const bout0 = container.querySelectorAll('.team-sub-match')[0];
    const shiroFilled = bout0.querySelectorAll('.tsm-center-pts--shiro .editor-side__pt--filled');
    expect(shiroFilled.length).toBe(2);
    await act(async () => { fireEvent.click(shiroFilled[0]); });
    expect(screen.getByTestId('kachinuki-done-edit-warn')).toBeTruthy();
  });

  it('RUNNING: the collapse caret returns a corrected bout to a read-only row (mp-gmcg)', async () => {
    await renderCell(KACHI_CELL, {
      subResults: [
        { position: 1, sideA: 'A1', sideB: 'B1', ipponsA: [], ipponsB: ['M', 'K'], winner: 'B1' },
        { position: 2, sideA: 'A2', sideB: 'B1', ipponsA: [], ipponsB: [] },
      ],
    });
    await act(async () => { fireEvent.click(screen.getByTestId('kachinuki-done-bout-0')); });
    expect(screen.getByTestId('kachinuki-done-collapse-0')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByTestId('kachinuki-done-collapse-0')); });
    expect(screen.getByTestId('kachinuki-done-bout-0').classList.contains('team-sub-match--readonly')).toBe(true);
    expect(screen.queryByTestId('kachinuki-done-collapse-0')).toBeNull();
  });

  it('RUNNING: tapping a different fought bout switches which one is open (mp-gmcg)', async () => {
    // Only one bout is open at a time: opening another collapses the current.
    await renderCell(KACHI_CELL, {
      subResults: [
        { position: 1, sideA: 'A1', sideB: 'B1', ipponsA: [], ipponsB: ['M', 'K'], winner: 'B1' },
        { position: 2, sideA: 'A2', sideB: 'B1', ipponsA: ['M', 'K'], ipponsB: [], winner: 'A2' },
        { position: 3, sideA: 'A2', sideB: 'B2', ipponsA: [], ipponsB: [] },
      ],
    });
    await act(async () => { fireEvent.click(screen.getByTestId('kachinuki-done-bout-0')); });
    expect(screen.getByTestId('kachinuki-done-collapse-0')).toBeTruthy();
    // Open bout 2: bout 1 collapses (its caret gone), bout 2's caret appears.
    await act(async () => { fireEvent.click(screen.getByTestId('kachinuki-done-bout-1')); });
    expect(screen.queryByTestId('kachinuki-done-collapse-0')).toBeNull();
    expect(screen.getByTestId('kachinuki-done-collapse-1')).toBeTruthy();
    expect(screen.getByTestId('kachinuki-done-bout-0').classList.contains('team-sub-match--readonly')).toBe(true);
  });

  it('RUNNING: an open past-bout correction survives a same-match reload (mp-gmcg)', async () => {
    // Each correction is a running write that round-trips back
    // over SSE as a fresh `match` object with the SAME id. The editor must stay
    // open across that reload (keyed on match id, not object identity) instead of
    // collapsing after every ippon change.
    const overrides = {
      subResults: [
        { position: 1, sideA: 'A1', sideB: 'B1', ipponsA: [], ipponsB: ['M', 'K'], winner: 'B1' },
        { position: 2, sideA: 'A2', sideB: 'B1', ipponsA: [], ipponsB: [] },
      ],
    };
    const utils = await renderCell(KACHI_CELL, overrides);
    await act(async () => { fireEvent.click(screen.getByTestId('kachinuki-done-bout-0')); });
    expect(screen.getByTestId('kachinuki-done-collapse-0')).toBeTruthy();
    // Simulate the SSE reload: a brand-new match object, same id + data.
    await act(async () => {
      utils.rerender(
        <ScoreEditorModal match={makeTeamMatch(KACHI_CELL, overrides)} onClose={vi.fn()}
          onSubmit={vi.fn().mockResolvedValue(undefined)} password="" />
      );
    });
    expect(screen.getByTestId('kachinuki-done-collapse-0')).toBeTruthy();
  });

  it('COMPLETED (correction): every fought server bout renders and is editable', async () => {
    const { container } = await renderCell(KACHI_CELL, {
      status: 'completed',
      winner: { id: 'team-A', name: 'Team A' },
      subResults: [
        { position: 1, sideA: 'A1', sideB: 'B1', ipponsA: ['M', 'K'], ipponsB: [], winner: 'A1' },
        { position: 2, sideA: 'A1', sideB: 'B2', ipponsA: ['D'], ipponsB: ['M'], winner: '' },
      ],
    });
    const nums = [...container.querySelectorAll('.team-sub-match__pos-num')].map(n => n.textContent);
    expect(nums).toEqual(['1', '2']);
  });
});

describe('TeamScoreEditorModal compact density is ONE condition on both hosts (bc-dnst)', () => {
  // The overlay and the inline shiaijo panel must never disagree on density:
  // teamSize <= 5 or kachinuki is compact, a larger fixed-order team stays roomy.
  const FP = { format: 'mixed', phase: 'pool', naginata: false };
  const CELLS = [
    { teamSize: 5, tmt: 'fixed', compact: true },
    { teamSize: 5, tmt: 'kachinuki', compact: true },
    { teamSize: 7, tmt: 'kachinuki', compact: true },
    { teamSize: 7, tmt: 'fixed', compact: false },
  ];
  it.each(CELLS)('inline panel size=$teamSize $tmt -> compact=$compact', async (cell) => {
    const { container } = await renderCell({ ...FP, ...cell }, {}, { variant: 'inline' });
    const panel = container.querySelector('.scoring-panel--team');
    expect(panel).not.toBeNull();
    expect(container.querySelector('.editor-modal--team')).toBeNull();
    expect(panel.classList.contains('editor-modal--compact')).toBe(cell.compact);
  });
  it.each(CELLS)('overlay modal size=$teamSize $tmt -> compact=$compact', async (cell) => {
    const { container } = await renderCell({ ...FP, ...cell });
    const modal = container.querySelector('.editor-modal--team');
    expect(modal).not.toBeNull();
    expect(modal.classList.contains('editor-modal--compact')).toBe(cell.compact);
  });
});

describe('TeamScoreEditorModal: a fixed-order row with no roster metadata still gets a name box (bc-dnst)', () => {
  // Operator ruling 2026-09-15: a fixed-order team registered without
  // members used to show a static dash and no number on every bout row
  // (rosterForSide returns [] here, via the AdminLineupHelpers.rosterFor
  // stub, exactly like a team with no team.metadata roster). Every numbered
  // position must now still offer a typeable name box, labelled with the
  // number of the blank squad member seeded for that position.
  afterEach(() => {
    delete window.API.fetchSquads;
    delete window.API.fetchLineupInForce;
  });

  it('every numbered row renders a name input on both sides, labelled with each blank member\'s own number', async () => {
    const blankSquad = (prefix) => Array.from({ length: 5 }, (_, i) => (
      { id: `${prefix}-m${i + 1}`, index: i + 1, name: '' }
    ));
    window.API.fetchSquads = vi.fn().mockResolvedValue({
      'team-A': blankSquad('a'),
      'team-B': blankSquad('b'),
    });
    const cell = { format: 'mixed', phase: 'pool', teamSize: 5, tmt: 'fixed', naginata: false };
    const { container } = await renderCell(cell, {
      sideA: { id: 'team-A', name: 'Team A', number: 'T1' }, // AKA
      sideB: { id: 'team-B', name: 'Team B', number: 'T2' }, // SHIRO
    });

    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="team-sub-match-member-label-shiro"]').length).toBe(5);
    });

    const rows = container.querySelectorAll('.team-sub-match');
    expect(rows.length).toBe(5);

    // Every row, both sides: a typeable name box (LineupNameInput), not the
    // old static dash.
    const inputs = container.querySelectorAll('input[aria-label$=" player"]');
    expect(inputs.length).toBe(10);
    expect(container.querySelectorAll('.tsm-name__static--empty').length).toBe(0);

    // SHIRO = sideB = Team B (T2); AKA = sideA = Team A (T1), matching this
    // file's side convention.
    const shiroLabels = [...container.querySelectorAll('[data-testid="team-sub-match-member-label-shiro"]')]
      .map(n => n.textContent);
    const akaLabels = [...container.querySelectorAll('[data-testid="team-sub-match-member-label-aka"]')]
      .map(n => n.textContent);
    expect(shiroLabels).toEqual(['T2.1', 'T2.2', 'T2.3', 'T2.4', 'T2.5']);
    expect(akaLabels).toEqual(['T1.1', 'T1.2', 'T1.3', 'T1.4', 'T1.5']);
  });

  // Operator ruling 2026-09-15 (bc-dnst): team order changes between
  // matches, so a squad member not currently placed in the lineup (a
  // reserve, or a fighter a reorder displaced) must still be pickable from
  // the row's own name box, not just the members already assigned to a
  // position.
  it('a squad member with no lineup position is still offered in the name box', async () => {
    const blankSquad = (prefix) => Array.from({ length: 5 }, (_, i) => (
      { id: `${prefix}-m${i + 1}`, index: i + 1, name: '' }
    ));
    window.API.fetchSquads = vi.fn().mockResolvedValue({
      'team-A': blankSquad('a'),
      'team-B': [...blankSquad('b'), { id: 'b6', index: 6, name: 'Reserve Sato' }],
    });
    const cell = { format: 'mixed', phase: 'pool', teamSize: 5, tmt: 'fixed', naginata: false };
    const { container } = await renderCell(cell, {
      sideA: { id: 'team-A', name: 'Team A', number: 'T1' }, // AKA
      sideB: { id: 'team-B', name: 'Team B', number: 'T2' }, // SHIRO
    });

    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="team-sub-match-member-label-shiro"]').length).toBe(5);
    });

    const shiroInput = container.querySelector('input[aria-label="Senpo Shiro player"]');
    expect(shiroInput).not.toBeNull();

    await act(async () => {
      fireEvent.focus(shiroInput);
      fireEvent.change(shiroInput, { target: { value: 'Res' } });
    });

    const optionNames = [...container.querySelectorAll('.pmf__opt-name')].map(n => n.textContent);
    expect(optionNames).toContain('Reserve Sato');
  });

  // Operator ruling 2026-09-15 (bc-dnst), slotLabelFor's "placed elsewhere"
  // guard: an unplaced fixed-order position shows its default seeded
  // member's number (named or still blank) UNLESS that member has already
  // been placed at ANOTHER position of this lineup, in which case the
  // number belongs to that other row and this one shows none -- a number
  // must never appear twice on the sheet.
  it('a default member placed at another position shows no number on its own row', async () => {
    const blankSquad = (prefix) => Array.from({ length: 5 }, (_, i) => (
      { id: `${prefix}-m${i + 1}`, index: i + 1, name: '' }
    ));
    const squadB = blankSquad('b').map(mem => (
      mem.index === 2 ? { id: 'b2', index: 2, name: 'Kenji Tanaka' } : mem
    ));
    window.API.fetchSquads = vi.fn().mockResolvedValue({
      'team-A': blankSquad('a'),
      'team-B': squadB,
    });
    // Kenji Tanaka (member b2, seeded to position 2) is placed at Chuken
    // (position 3) in the saved Shiro lineup.
    window.API.fetchLineupInForce = vi.fn().mockImplementation(async (_compId, teamId) => (
      teamId === 'team-B'
        ? { positions: { chuken: 'Kenji Tanaka' }, memberIds: { chuken: 'b2' } }
        : null
    ));
    const cell = { format: 'mixed', phase: 'pool', teamSize: 5, tmt: 'fixed', naginata: false };
    const { container } = await renderCell(cell, {
      sideA: { id: 'team-A', name: 'Team A', number: 'T1' }, // AKA
      sideB: { id: 'team-B', name: 'Team B', number: 'T2' }, // SHIRO
    });

    await waitFor(() => {
      // Row 3 (Chuken) resolves Kenji Tanaka via the lineup and carries a
      // label; row 2, his seeded default position, has none -- so only 4 of
      // the 5 rows show a Shiro label once the lineup fetch settles.
      expect(container.querySelectorAll('[data-testid="team-sub-match-member-label-shiro"]').length).toBe(4);
    });

    const rows = [...container.querySelectorAll('.team-sub-match')];
    expect(rows.length).toBe(5);
    const shiroLabels = rows.map(row => {
      const el = row.querySelector('[data-testid="team-sub-match-member-label-shiro"]');
      return el ? el.textContent : '';
    });
    expect(shiroLabels).toEqual(['T2.1', '', 'T2.2', 'T2.4', 'T2.5']);
  });

  // withoutPlacedElsewhere (bc-dnst): reuses the SAME fixture as the test
  // above -- Kenji Tanaka (member b2, seeded to position 2) is placed at
  // Chuken (position 3) in the saved Shiro lineup -- but asserts the
  // PICKER LIST itself rather than the label. A fixed-order lineup fields
  // each fighter once, so Kenji Tanaka must be absent from every OTHER
  // row's name box (Senpo) while still present on his OWN row (Chuken).
  it('a member placed at another position is hidden from that other row\'s list but offered on his own row', async () => {
    const blankSquad = (prefix) => Array.from({ length: 5 }, (_, i) => (
      { id: `${prefix}-m${i + 1}`, index: i + 1, name: '' }
    ));
    const squadB = blankSquad('b').map(mem => (
      mem.index === 2 ? { id: 'b2', index: 2, name: 'Kenji Tanaka' } : mem
    ));
    window.API.fetchSquads = vi.fn().mockResolvedValue({
      'team-A': blankSquad('a'),
      'team-B': squadB,
    });
    window.API.fetchLineupInForce = vi.fn().mockImplementation(async (_compId, teamId) => (
      teamId === 'team-B'
        ? { positions: { chuken: 'Kenji Tanaka' }, memberIds: { chuken: 'b2' } }
        : null
    ));
    const cell = { format: 'mixed', phase: 'pool', teamSize: 5, tmt: 'fixed', naginata: false };
    const { container } = await renderCell(cell, {
      sideA: { id: 'team-A', name: 'Team A', number: 'T1' }, // AKA
      sideB: { id: 'team-B', name: 'Team B', number: 'T2' }, // SHIRO
    });

    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="team-sub-match-member-label-shiro"]').length).toBe(4);
    });

    const senpoInput = container.querySelector('input[aria-label="Senpo Shiro player"]');
    expect(senpoInput).not.toBeNull();
    await act(async () => { fireEvent.focus(senpoInput); });
    const senpoOptionNames = [...container.querySelectorAll('.pmf__opt-name')].map(n => n.textContent);
    expect(senpoOptionNames).not.toContain('Kenji Tanaka');

    await act(async () => { fireEvent.blur(senpoInput); });
    const chukenInput = container.querySelector('input[aria-label="Chuken Shiro player"]');
    expect(chukenInput).not.toBeNull();
    await act(async () => { fireEvent.focus(chukenInput); });
    const chukenOptionNames = [...container.querySelectorAll('.pmf__opt-name')].map(n => n.textContent);
    expect(chukenOptionNames).toContain('Kenji Tanaka');
  });

  // squadFloor (bc-dnst, internal/state/squad.go): a squad is seeded to
  // team size + 2 reserves, so a 5-person team's floor is 7. The row's
  // list must offer every one of those 7 numbered slots, blank ones
  // included, labelled T2.1..T2.7 in order -- not just the 5 the team
  // fields at once.
  it('a 7-member squad (5-person team + 2 reserves) offers all 7 numbered entries in order', async () => {
    const squadB = Array.from({ length: 7 }, (_, i) => ({ id: `b-m${i + 1}`, index: i + 1, name: '' }));
    window.API.fetchSquads = vi.fn().mockResolvedValue({
      'team-A': Array.from({ length: 5 }, (_, i) => ({ id: `a-m${i + 1}`, index: i + 1, name: '' })),
      'team-B': squadB,
    });
    const cell = { format: 'mixed', phase: 'pool', teamSize: 5, tmt: 'fixed', naginata: false };
    const { container } = await renderCell(cell, {
      sideA: { id: 'team-A', name: 'Team A', number: 'T1' }, // AKA
      sideB: { id: 'team-B', name: 'Team B', number: 'T2' }, // SHIRO
    });

    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid="team-sub-match-member-label-shiro"]').length).toBe(5);
    });

    const senpoInput = container.querySelector('input[aria-label="Senpo Shiro player"]');
    expect(senpoInput).not.toBeNull();
    await act(async () => { fireEvent.focus(senpoInput); });

    const optionLabels = [...container.querySelectorAll('.pmf__opt-label')].map(n => n.textContent);
    expect(optionLabels).toEqual(['T2.1', 'T2.2', 'T2.3', 'T2.4', 'T2.5', 'T2.6', 'T2.7']);

    // The Aka side's list carries ITS team's number (a side-letter lookup
    // once labelled both lists with the Shiro team's number).
    await act(async () => { fireEvent.blur(senpoInput); });
    const akaInput = container.querySelector('input[aria-label="Senpo Aka player"]');
    expect(akaInput).not.toBeNull();
    await act(async () => { fireEvent.focus(akaInput); });
    const akaLabels = [...container.querySelectorAll('.pmf__opt-label')].map(n => n.textContent);
    expect(akaLabels).toEqual(['T1.1', 'T1.2', 'T1.3', 'T1.4', 'T1.5']);
  });
});

// bc-evts stage 5: a running team match is scored by taps handed to the outbox
// (API.recordTap); each test gets a fresh fake of that surface, whose pending
// taps the board folds on. Registered last, so it lands on the API the hooks
// above set up.
beforeEach(() => { if (window.API) Object.assign(window.API, makeFakeOutbox().api); });
