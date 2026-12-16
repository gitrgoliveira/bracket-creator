import React from 'react';
import { render, act, fireEvent, waitFor, screen, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
// Pure helper (no fetch, no DOM, no globals), imported directly so the
// dataIssues-on-detail render test below exercises the REAL normalisation
// boundary rather than hand-setting the field on the fixture.
import { normalizeCompetitionDetail } from '../../api_serializers.jsx';

// mp-hpe3 Phase 0 safety net: RENDER-SMOKE characterization of the sections
// inside admin_competition.jsx that the upcoming split moves into their own
// modules: AdminCompOverview, AdminSettings, FightingSpiritAwardsEditor,
// AdminBracket, and AdminSwissRounds.
//
// These components are module-internal (not on window), so they are exercised
// through the PUBLIC AdminCompetition entry by routing each `section`. That
// also means the test survives the split unchanged; AdminCompetition stays on
// window and pins exactly what a split must preserve: every section must
// still mount with zero console errors. The render harness mounts with REAL
// React and FAILS on any console.warn/error, so a moved component that
// references a window.* dep not yet loaded at its render time throws here
// (the load-order class of breakage that vitest's default stub cannot catch).
//
// All window.* deps captured at admin_competition.jsx module load (the
// `const X = window.X` block at the top) MUST be set before the dynamic import,
// or the captured const is undefined and the component throws on render.

const noop = () => {};
const Stub = (name) => {
  const C = () => <div data-stub={name} />;
  C.displayName = `Stub(${name})`;
  return C;
};

const STUBBED_GLOBALS = {
  // Components rendered by AdminCompetition / its sections.
  AdminTopbar: Stub('AdminTopbar'),
  Breadcrumbs: Stub('Breadcrumbs'),
  StatusBadge: Stub('StatusBadge'),
  CourtPicker: Stub('CourtPicker'),
  AdminParticipants: Stub('AdminParticipants'),
  AdminPools: Stub('AdminPools'),
  AdminScoreEditor: Stub('AdminScoreEditor'),
  AdminExport: Stub('AdminExport'),
  BracketTree: Stub('BracketTree'),
  AdminTeamLineupsList: Stub('AdminTeamLineupsList'),
  // NOTE: the pure helpers admin_competition_* consumes (compMatchStats,
  // hasBothSides, hasPoolOriginPlaceholder, dmyToIso, isoToDmy, isValidDate,
  // validateAndNormalizeDate, decideNumericUpdate, deriveTournamentDays) are
  // deliberately NOT stubbed here; the render harness (vitest.setup.render.js)
  // loads the real admin_helpers.jsx, so the components run against the genuine
  // implementations and contracts. Hand-rolled stubs drifted from the real
  // signatures/shapes (e.g. decideNumericUpdate is (raw, min), not (field, value)),
  // which made the smoke test less representative; using the real helpers removes
  // that whole class of drift. Only cross-module components, browser APIs, dialogs,
  // and the backend API are stubbed below.
  competitionKindLabel: () => 'Individual',
  formatDate: (d) => String(d ?? ''),
  matchMedia: () => ({
    matches: false,
    addEventListener: noop, removeEventListener: noop,
    addListener: noop, removeListener: noop,
  }),
  // Dialogs / async: only reached from handlers; safe resolved stubs.
  confirmDialog: vi.fn().mockResolvedValue(false),
  promptDialog: vi.fn().mockResolvedValue(null),
  API: {
    estimateCompetitionSchedule: vi.fn().mockResolvedValue(null),
    swissGenerateRound: vi.fn().mockResolvedValue(null),
    updateCompetitionAwards: vi.fn().mockResolvedValue(null),
    completeCompetition: vi.fn().mockResolvedValue({ status: 'completed' }),
    discardDraw: vi.fn().mockResolvedValue({}),
    // Advisory fetch made on every competition mount; per-test overrides in the
    // draw-warning suite below.
    fetchDrawWarnings: vi.fn().mockResolvedValue([]),
    fetchUnseated: vi.fn().mockResolvedValue({ missing: [], canRebuild: false }),
  },
};

let restoreGlobals;
let AdminCompetition;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_competition.jsx');
  AdminCompetition = window.AdminCompetition;
});

afterAll(() => restoreGlobals());

function makeCompetition(overrides = {}) {
  return {
    id: 'c1',
    name: 'Mudansha',
    status: 'setup',
    format: 'pools',
    kind: 'individual',
    players: [
      { id: 'p1', name: 'Yamada', seed: 1 },
      { id: 'p2', name: 'Tanaka' },
    ],
    courts: ['A'],
    startTime: '09:00',
    date: '',
    fightingSpiritAwards: [],
    swissCurrentRound: 0,
    swissRounds: 0,
    ...overrides,
  };
}

function makeTournament(comp, overrides = {}) {
  return {
    name: 'Spring Taikai',
    courts: ['A', 'B'],
    competitions: [comp, { id: 'c2', name: 'Yudansha' }],
    ...overrides,
  };
}

// Mount within act() so async effects (e.g. AdminSettings' schedule-estimate
// fetch) flush and settle their state updates inside the act boundary: the
// render harness fails the test on the "not wrapped in act(...)" console.error
// otherwise. Returns the render result; a throw during mount fails the test.
async function mountSection(section, { comp = makeCompetition(), tweaks = {}, bracket = null, tournament = {} } = {}) {
  const t = makeTournament(comp, tournament);
  let result;
  await act(async () => {
    result = render(
      <AdminCompetition
        tournament={t}
        competition={comp}
        pools={[]}
        poolMatches={[]}
        standings={[]}
        bracket={bracket}
        section={section}
        onSection={noop}
        onBack={noop}
        onOpenCompetition={noop}
        onUpdate={noop}
        onRefreshCompetition={noop}
        onMoveCourt={noop}
        onEditScore={noop}
        onLogout={noop}
        onViewerMode={noop}
        tweaks={tweaks}
        password=""
        showToast={noop}
      />
    );
  });
  return result;
}

describe('AdminCompetition section render-smoke (mp-hpe3 split characterization)', () => {
  it('renders Overview section without throwing', async () => {
    const { container } = await mountSection('overview');
    expect(container.querySelector('[data-stub="AdminTopbar"]')).not.toBeNull();
  });

  it('renders Settings section without throwing', async () => {
    const { container } = await mountSection('settings');
    expect(container.querySelector('[data-stub="AdminTopbar"]')).not.toBeNull();
  });

  it('renders Fighting Spirit (awards) section without throwing', async () => {
    const { container } = await mountSection('awards');
    expect(container.querySelector('[data-stub="AdminTopbar"]')).not.toBeNull();
  });

  it('renders Bracket section (not-generated empty state) without throwing', async () => {
    const { container } = await mountSection('bracket');
    expect(container.querySelector('[data-stub="AdminTopbar"]')).not.toBeNull();
  });

  it('renders Swiss-rounds section without throwing', async () => {
    const comp = makeCompetition({ format: 'swiss', swissRounds: 5, swissCurrentRound: 1 });
    const { container } = await mountSection('swiss', { comp });
    expect(container.querySelector('[data-stub="AdminTopbar"]')).not.toBeNull();
  });

  it('renders Overview for a team competition without throwing', async () => {
    const comp = makeCompetition({ kind: 'team', players: [{ id: 't1', name: 'Team A' }] });
    const { container } = await mountSection('overview', { comp });
    expect(container.querySelector('[data-stub="AdminTopbar"]')).not.toBeNull();
  });

  // The server's own text ("internal error") goes to the console; the panel
  // says what happened in the organiser's words.
  it('says a failed schedule estimate in plain words, and logs the server text', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    window.API.estimateCompetitionSchedule.mockRejectedValueOnce(new Error('internal error'));
    const { getByTestId } = await mountSection('overview');
    const panel = getByTestId('overview-estimate');
    expect(panel.textContent).toContain('Could not estimate the schedule. Reload the page to try again.');
    expect(panel.textContent).not.toContain('internal error');
    expect(logged).toHaveBeenCalledWith('Schedule estimate failed:', 'internal error');
    logged.mockRestore();
  });
});

// The page keeps its 1400px width everywhere except the Bracket section, which
// takes the whole window so a six-round tree (33 to 64 competitors) has room
// on a large monitor (operator decision).
describe('AdminCompetition page width', () => {
  it('lifts the 1400px width only on the Bracket section', async () => {
    const page = (c) => c.querySelector('.page');
    const { container: bracket } = await mountSection('bracket');
    expect(page(bracket).style.maxWidth).toBe('none');
    const { container: overview } = await mountSection('overview');
    expect(page(overview).style.maxWidth).toBe('1400px');
  });
});

// mp-gy6g: "Complete competition" is the only trigger for a bracket-based
// (knockout, or mixed-after-knockout) competition to ever reach status
// "completed" — MaybeAutoCompletePools only auto-transitions League on its
// last pool match. Gated on canComplete (admin_competition.jsx), which
// delegates to bracketFullyComplete (admin_helpers.jsx, exercised for real
// here per this file's header comment).
describe('AdminCompetition "Complete competition" action (mp-gy6g)', () => {
  const realMatch = (status) => ({
    sideA: { id: 'p1', name: 'Alice' },
    sideB: { id: 'p2', name: 'Bob' },
    status,
  });
  const findButton = (container, text) =>
    Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === text);

  it('is hidden while a bracket match is still unfinished', async () => {
    const comp = makeCompetition({ format: 'knockout', status: 'knockout' });
    const bracket = { rounds: [[realMatch('completed')], [realMatch('running')]] };
    const { container } = await mountSection('overview', { comp, bracket });
    expect(findButton(container, 'Complete competition')).toBeUndefined();
  });

  it('stays hidden once every round match is done but the bronze match is not (thirdPlaceMatch is a sibling of rounds)', async () => {
    const comp = makeCompetition({ format: 'knockout', status: 'knockout', naginata: true });
    const bracket = {
      rounds: [[realMatch('completed')], [realMatch('completed')]],
      thirdPlaceMatch: realMatch('running'),
    };
    const { container } = await mountSection('overview', { comp, bracket });
    expect(findButton(container, 'Complete competition')).toBeUndefined();
  });

  it('appears once every bracket match, including the bronze match, is completed', async () => {
    const comp = makeCompetition({ format: 'knockout', status: 'knockout', naginata: true });
    const bracket = {
      rounds: [[realMatch('completed')], [realMatch('completed')]],
      thirdPlaceMatch: realMatch('completed'),
    };
    const { container } = await mountSection('overview', { comp, bracket });
    expect(findButton(container, 'Complete competition')).not.toBeUndefined();
  });

  it('is hidden once the competition is already completed', async () => {
    const comp = makeCompetition({ format: 'knockout', status: 'completed' });
    const bracket = { rounds: [[realMatch('completed')], [realMatch('completed')]] };
    const { container } = await mountSection('overview', { comp, bracket });
    expect(findButton(container, 'Complete competition')).toBeUndefined();
  });

  it('is hidden while setup/draw-ready, even if a stale bracket looks complete', async () => {
    const bracket = { rounds: [[realMatch('completed')]] };
    for (const status of ['setup', 'draw-ready']) {
      const comp = makeCompetition({ format: 'knockout', status });
      const { container } = await mountSection('overview', { comp, bracket });
      expect(findButton(container, 'Complete competition')).toBeUndefined();
    }
  });

  it('calls the API and refreshes on confirm, asking for no password', async () => {
    window.confirmDialog.mockResolvedValueOnce(true);
    window.promptDialog.mockClear();
    window.API.completeCompetition.mockClear();
    const onRefreshCompetition = vi.fn();
    const showToast = vi.fn();
    const comp = makeCompetition({ id: 'nagi-1', format: 'knockout', status: 'knockout' });
    const bracket = { rounds: [[realMatch('completed')], [realMatch('completed')]] };
    const t = makeTournament(comp);
    let container;
    await act(async () => {
      ({ container } = render(
        <AdminCompetition
          tournament={t}
          competition={comp}
          pools={[]}
          poolMatches={[]}
          standings={[]}
          bracket={bracket}
          section="overview"
          onSection={noop}
          onBack={noop}
          onOpenCompetition={noop}
          onUpdate={noop}
          onRefreshCompetition={onRefreshCompetition}
          onMoveCourt={noop}
          onEditScore={noop}
          onLogout={noop}
          onViewerMode={noop}
          tweaks={{}}
          password="shiaijo2026"
          showToast={showToast}
        />
      ));
    });

    const btn = findButton(container, 'Complete competition');
    expect(btn).not.toBeUndefined();
    await act(async () => { fireEvent.click(btn); });

    // bc-cmpw: the confirm is the only step; the admin password the
    // operator signed in with authorises it, and nothing else is sent.
    await waitFor(() => expect(window.API.completeCompetition).toHaveBeenCalledTimes(1));
    expect(window.API.completeCompetition.mock.calls[0]).toEqual(['nagi-1', 'shiaijo2026']);
    expect(window.promptDialog).not.toHaveBeenCalled();
    expect(onRefreshCompetition).toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('marked complete'));
  });

  it('does not call the API when the operator cancels the confirm dialog', async () => {
    window.confirmDialog.mockResolvedValueOnce(false);
    window.API.completeCompetition.mockClear();
    const comp = makeCompetition({ format: 'knockout', status: 'knockout' });
    const bracket = { rounds: [[realMatch('completed')]] };
    const { container } = await mountSection('overview', { comp, bracket });

    const btn = findButton(container, 'Complete competition');
    await act(async () => { fireEvent.click(btn); });

    expect(window.API.completeCompetition).not.toHaveBeenCalled();
  });
});

// bc-cmpw: discarding a draw keeps its confirm, and once confirmed it goes
// straight to the API with the signed-in admin password: there is no
// second, destructive-ops password to prompt for.
describe('AdminCompetition "Discard draw" action (bc-cmpw)', () => {
  const findButton = (container, text) =>
    Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === text);

  async function mountDrawReady() {
    const comp = makeCompetition({ id: 'mud-1', status: 'draw-ready' });
    const t = makeTournament(comp);
    let container;
    await act(async () => {
      ({ container } = render(
        <AdminCompetition
          tournament={t}
          competition={comp}
          pools={[]}
          poolMatches={[]}
          standings={[]}
          bracket={null}
          section="overview"
          onSection={noop}
          onBack={noop}
          onOpenCompetition={noop}
          onUpdate={noop}
          onRefreshCompetition={noop}
          onMoveCourt={noop}
          onEditScore={noop}
          onLogout={noop}
          onViewerMode={noop}
          tweaks={{}}
          password="shiaijo2026"
          showToast={noop}
        />
      ));
    });
    return container;
  }

  it('calls discardDraw with exactly (id, password) after the confirm, with no password prompt', async () => {
    window.confirmDialog.mockClear();
    window.confirmDialog.mockResolvedValueOnce(true);
    window.promptDialog.mockClear();
    window.API.discardDraw.mockClear();
    const container = await mountDrawReady();

    const btn = findButton(container, 'Discard draw');
    expect(btn).not.toBeUndefined();
    await act(async () => { fireEvent.click(btn); });

    await waitFor(() => expect(window.API.discardDraw).toHaveBeenCalledTimes(1));
    expect(window.API.discardDraw.mock.calls[0]).toEqual(['mud-1', 'shiaijo2026']);
    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(window.promptDialog).not.toHaveBeenCalled();
  });

  it('still asks for the confirm and does nothing when it is cancelled', async () => {
    window.confirmDialog.mockClear();
    window.confirmDialog.mockResolvedValueOnce(false);
    window.API.discardDraw.mockClear();
    const container = await mountDrawReady();

    await act(async () => { fireEvent.click(findButton(container, 'Discard draw')); });

    expect(window.confirmDialog).toHaveBeenCalledTimes(1);
    expect(window.API.discardDraw).not.toHaveBeenCalled();
  });
});

// bc-draw R9 UAT gap 1: the settings screen renders Save TWICE (header and
// foot of a long form) and the two disabled conditions had drifted. The footer
// copy omitted both hasDurationError and blockingCourtsErr, so with an
// unpairable shiaijo count the header greyed out while the footer stayed live,
// fired the PUT and took a 400. Both now read one derived `saveDisabled`.
describe('AdminSettings Save buttons (bc-draw R9 gap 1)', () => {
  const saveButtons = (container) =>
    Array.from(container.querySelectorAll('button')).filter((b) => b.textContent.trim().startsWith('Save changes'));

  const clickPill = async (container, label) => {
    const pill = Array.from(container.querySelectorAll('button.radio-pill'))
      .find((b) => b.textContent.trim() === label);
    expect(pill, `pill "${label}" not found`).not.toBeUndefined();
    await act(async () => { fireEvent.click(pill); });
  };

  it('renders exactly two Save buttons, both disabled while nothing is dirty', async () => {
    const { container } = await mountSection('settings');
    const saves = saveButtons(container);
    expect(saves).toHaveLength(2);
    saves.forEach((b) => expect(b.disabled).toBe(true));
  });

  it('enables BOTH Save buttons after a valid court change', async () => {
    // Guards the fix from over-correcting into "footer always disabled":
    // A + B is a pairable allocation, so both buttons must go live.
    const comp = makeCompetition({ courts: ['A'], format: 'knockout' });
    const { container } = await mountSection('settings', { comp, tournament: { courts: ['A', 'B', 'C'] } });
    await clickPill(container, 'Shiaijo (court) B');
    const saves = saveButtons(container);
    expect(saves).toHaveLength(2);
    saves.forEach((b) => expect(b.disabled).toBe(false));
  });

  it('disables BOTH Save buttons on an unpairable shiaijo count', async () => {
    const comp = makeCompetition({ courts: ['A', 'B'], format: 'knockout' });
    const { container } = await mountSection('settings', { comp, tournament: { courts: ['A', 'B', 'C'] } });
    await clickPill(container, 'Shiaijo (court) C'); // → A, B, C: 3 shiaijo
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).not.toBeNull();
    const saves = saveButtons(container);
    expect(saves).toHaveLength(2);
    saves.forEach((b) => expect(b.disabled).toBe(true));
  });
});

// bc-draw R9 UAT gap 3: shrinking the tournament's shiaijo count left the
// competition holding a court the venue no longer has. The pills were built
// from tournament.courts alone, so a competition storing [A B C D] under a
// 3-shiaijo tournament rendered three selected pills while four were on disk:
// the screen showed one allocation and would have saved another, and no rule
// fired because the SHOWN count (3) was not the STORED count (4).
describe('AdminSettings orphaned shiaijo (bc-draw R9 gap 3)', () => {
  const pillLabels = (container) =>
    Array.from(container.querySelectorAll('button.radio-pill'))
      .map((b) => b.textContent.trim())
      .filter((t) => t.startsWith('Shiaijo'));

  const orphanComp = () => makeCompetition({ courts: ['A', 'B', 'C', 'D'], format: 'knockout' });
  const threeCourtVenue = { courts: ['A', 'B', 'C'] };

  it('renders a flagged pill for a court the tournament no longer has', async () => {
    const { container } = await mountSection('settings', { comp: orphanComp(), tournament: threeCourtVenue });
    const labels = pillLabels(container);
    // Four pills for four stored courts: what is shown equals what is stored.
    expect(labels).toHaveLength(4);
    expect(labels[3]).toContain('D');
    expect(labels[3]).toContain('not in tournament');
    expect(container.querySelector('[data-testid="orphan-court-D"]')).not.toBeNull();
  });

  it('every rendered pill is selected, matching the stored allocation exactly', async () => {
    const { container } = await mountSection('settings', { comp: orphanComp(), tournament: threeCourtVenue });
    const selected = Array.from(container.querySelectorAll('button.radio-pill.is-active'))
      .map((b) => b.textContent.trim())
      .filter((t) => t.startsWith('Shiaijo'));
    expect(selected).toHaveLength(4);
  });

  it('explains the orphaned shiaijo instead of silently hiding it', async () => {
    const { container } = await mountSection('settings', { comp: orphanComp(), tournament: threeCourtVenue });
    const hint = container.querySelector('[data-testid="orphan-shiaijo-hint"]');
    expect(hint).not.toBeNull();
    expect(hint.textContent).toContain('D');
    expect(hint.textContent).toContain('no longer part of this tournament');
  });

  it('says nothing when every assigned shiaijo still exists', async () => {
    const comp = makeCompetition({ courts: ['A', 'B'], format: 'knockout' });
    const { container } = await mountSection('settings', { comp, tournament: threeCourtVenue });
    expect(container.querySelector('[data-testid="orphan-shiaijo-hint"]')).toBeNull();
    expect(pillLabels(container)).toHaveLength(3);
  });

  it('blocks Generate draw and explains why, rather than letting it 400', async () => {
    // The engine refuses a draw onto a shiaijo the tournament lacks, so the
    // overview must not offer the button. Needs >=2 players and status setup.
    const comp = orphanComp();
    const { container } = await mountSection('overview', { comp, tournament: threeCourtVenue });
    const draw = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Generate draw');
    expect(draw).not.toBeUndefined();
    expect(draw.disabled).toBe(true);
    const block = container.querySelector('[data-testid="draw-block"]');
    expect(block).not.toBeNull();
    expect(block.textContent).toContain('no longer part of this tournament');
  });
});

// The rule reached the operator ONLY as a rejection: pick a bad count, get a
// red line. The standing hint states what may be picked, and why, before
// anything is blocked, and is venue-aware so a 3-shiaijo tournament answers
// "why can't I pick all three of my shiaijo" at the field.
describe('AdminSettings standing shiaijo hint (spec 007 R9)', () => {
  const threeCourtVenue = { courts: ['A', 'B', 'C'] };
  const hintText = (container) => {
    const el = container.querySelector('[data-testid="shiaijo-count-hint"]');
    return el && el.textContent;
  };
  const clickPill = async (container, label) => {
    const pill = Array.from(container.querySelectorAll('button.radio-pill'))
      .find((b) => b.textContent.trim() === label);
    expect(pill, `pill "${label}" not found`).not.toBeUndefined();
    await act(async () => { fireEvent.click(pill); });
  };

  it('shows on a VALID allocation, stating the counts and the reason', async () => {
    const comp = makeCompetition({ courts: ['A', 'B'], format: 'knockout' });
    const { container } = await mountSection('settings', { comp, tournament: threeCourtVenue });
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).toBeNull();
    const hint = hintText(container);
    expect(hint).not.toBeNull();
    expect(hint).toContain('can use 1 or 2 shiaijo');
    expect(hint).toContain('this tournament has 3');
    expect(hint).toContain('merge in pairs');
    expect(hint).toContain('halve cleanly');
  });

  it('names every valid count a bigger venue allows', async () => {
    const comp = makeCompetition({ courts: ['A', 'B'], format: 'knockout' });
    const { container } = await mountSection('settings', {
      comp, tournament: { courts: ['A', 'B', 'C', 'D', 'E'] },
    });
    expect(hintText(container)).toContain('can use 1, 2 or 4 shiaijo');
  });

  it('survives the selection going invalid, without restating the mechanism', async () => {
    const comp = makeCompetition({ courts: ['A', 'B'], format: 'knockout' });
    const { container } = await mountSection('settings', { comp, tournament: threeCourtVenue });
    await clickPill(container, 'Shiaijo (court) C'); // → A, B, C
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).not.toBeNull();
    const hint = hintText(container);
    expect(hint).toContain('can use 1 or 2 shiaijo');
    expect(hint).not.toContain('halve cleanly');
  });

  // Deselecting every pill is an unfinished form, not a request to inherit.
  // shiaijoCountError answers null for 0 by design (an empty list ON DISK does
  // mean "inherit"), so without its own rule this screen showed nothing and
  // offered a live Save that stored an allocation the operator never chose.
  //
  // Both formats, because the emptiness rule applies whatever the format,
  // unlike the count rule.
  it.each(['knockout', 'league'])('refuses a selection the operator has emptied, and blocks Save (%s)', async (format) => {
    const comp = makeCompetition({ courts: ['A', 'B'], format });
    const { container } = await mountSection('settings', { comp, tournament: threeCourtVenue });
    await clickPill(container, 'Shiaijo (court) A');
    await clickPill(container, 'Shiaijo (court) B'); // → none selected

    const err = container.querySelector('[data-testid="shiaijo-count-error"]');
    expect(err).not.toBeNull();
    expect(err.textContent).toContain(window.SHIAIJO_NONE_SELECTED);
    const save = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim().startsWith('Save'));
    expect(save).not.toBeUndefined();
    expect(save.disabled).toBe(true);
  });

  // A STORED empty list is the legacy/imported record that legitimately
  // inherits, and inheriting a legal count is fine. The hint tells the operator
  // to make it explicit, but Save must stay live: blocking here would lock them
  // out of every unrelated edit on this screen, which is the one outcome this
  // rule must not cause.
  it('does not block Save on a record that merely arrived with no shiaijo', async () => {
    const comp = makeCompetition({ courts: [], format: 'knockout' });
    const { container } = await mountSection('settings', { comp, tournament: { courts: ['A', 'B'] } });
    // Inheriting 2 of 2 is a legal allocation, so no banner...
    expect(container.querySelector('[data-testid="shiaijo-count-banner"]')).toBeNull();
    // ...and nothing is blocking a save. (The Save buttons are disabled here
    // only because the form is not dirty, which is why this asserts on the
    // block message rather than on `disabled`.)
    expect(container.textContent).not.toContain('Fix shiaijo allocation');
    // And NO red rule under the pills either. The operator has not emptied
    // anything: this is what arrived off disk, and it is legal. Demanding they
    // "select at least one" here contradicts both the absent banner and the
    // live Save, and points at a competition with nothing wrong with it.
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).toBeNull();
  });

  it('is absent for league, whose courts the rule does not govern', async () => {
    const comp = makeCompetition({ courts: ['A', 'B', 'C'], format: 'league' });
    const { container } = await mountSection('settings', { comp, tournament: threeCourtVenue });
    expect(hintText(container)).toBeNull();
    expect(container.querySelector('[data-testid="shiaijo-count-error"]')).toBeNull();
  });
});

// The stored-allocation banner and the blocked-start explanation both carry
// the rule, so both move with it. Their test ids used to say "odd", which the
// power-of-two rule made wrong (6 is even and still invalid).
describe('AdminSettings stored-allocation banner (spec 007 R9)', () => {
  it('warns about a stored 6-shiaijo allocation the old parity rule allowed', async () => {
    // Exactly the tolerated case: a record written by a pre-rule binary must
    // keep loading and rendering, with the banner explaining the block.
    const courts = ['A', 'B', 'C', 'D', 'E', 'F'];
    const comp = makeCompetition({ courts, format: 'knockout' });
    const { container } = await mountSection('settings', { comp, tournament: { courts } });
    const banner = container.querySelector('[data-testid="shiaijo-count-banner"]');
    expect(banner).not.toBeNull();
    expect(banner.textContent).toContain('6 shiaijo cannot be paired down');
    expect(banner.textContent).toContain('halve cleanly');
    // Venue-aware, because this banner sits at the top of the card with no
    // hint beside it to correct an option the venue cannot supply. The venue
    // here has 6 shiaijo, so 8 is not on offer.
    expect(banner.textContent).toContain('This tournament has 6, so this competition can use 1, 2 or 4');
    expect(banner.textContent).not.toContain('or 8');
  });

  // The banner judges the RESOLVED allocation. An empty court list MEANS
  // "inherit the tournament's shiaijo" and is what the server stores and
  // validates, so measuring the raw list asked about a value never persisted:
  // shiaijoCountError(0) is null, so this screen showed nothing at all while
  // the dashboard refused the draw and sent the operator here to fix it.
  it('warns about an INHERITED allocation the competition never chose', async () => {
    const comp = makeCompetition({ courts: [], format: 'knockout' });
    const { container } = await mountSection('settings', { comp, tournament: { courts: ['A', 'B', 'C'] } });
    const banner = container.querySelector('[data-testid="shiaijo-count-banner"]');
    expect(banner).not.toBeNull();
    // Names where the count came from, or the operator is handed a number they
    // never picked and no way to connect it to anything on screen.
    expect(banner.textContent).toContain('no shiaijo of its own');
    expect(banner.textContent).toContain("all 3 of the tournament's");
    expect(banner.textContent).toContain('3 shiaijo cannot be paired down');
    // The competition's own list is empty; that must not be reported as its
    // allocation.
    expect(banner.textContent).not.toContain('assigned 0');
  });

  it('stays silent when the inherited count is legal', async () => {
    const comp = makeCompetition({ courts: [], format: 'knockout' });
    const { container } = await mountSection('settings', { comp, tournament: { courts: ['A', 'B'] } });
    expect(container.querySelector('[data-testid="shiaijo-count-banner"]')).toBeNull();
  });

  it('blocks the start of a stored 6-shiaijo competition and says why', async () => {
    const courts = ['A', 'B', 'C', 'D', 'E', 'F'];
    // Date set on purpose: an invalid one disables the same button, so without
    // it this would pass even with the shiaijo blocker gone.
    const comp = makeCompetition({ courts, format: 'knockout', date: '01-06-2026' });
    const { container } = await mountSection('overview', { comp, tournament: { courts } });
    const start = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Start competition');
    expect(start).not.toBeUndefined();
    expect(start.disabled).toBe(true);
    const block = container.querySelector('[data-testid="draw-block"]');
    expect(block).not.toBeNull();
    expect(block.textContent).toContain('6 shiaijo cannot be paired down to a single bracket');
  });
});

// An incomplete seeding is refused by the draw, so the console refuses it
// FIRST. The operator reaches this state through the seeding panel's ordinary
// behaviour: it saves each rank as it is typed, so entering seed 4 before seeds
// 1 to 3 leaves the competition holding {4}. Pre-fix, both header buttons were
// live and the only trace of the refusal was an expiring toast.
describe('Header start blocked by an incomplete seeding', () => {
  // A valid date is load-bearing: the same buttons are disabled by an invalid
  // one, so a blank date would make every `disabled` assertion below pass
  // whether or not the seeding blocker exists.
  const halfSeeded = () => makeCompetition({
    courts: ['A', 'B'],
    format: 'knockout',
    date: '01-06-2026',
    players: [
      { id: 'p1', name: 'Yamada' },
      { id: 'p2', name: 'Tanaka' },
      { id: 'p3', name: 'Suzuki' },
      { id: 'p4', name: 'Kobayashi', seed: 4 },
    ],
  });

  it('disables Generate draw and Start, and names the ranks to type', async () => {
    const { container } = await mountSection('overview', {
      comp: halfSeeded(), tournament: { courts: ['A', 'B'] },
    });
    const button = (label) =>
      Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === label);
    expect(button('Generate draw').disabled).toBe(true);
    expect(button('Start competition').disabled).toBe(true);

    const block = container.querySelector('[data-testid="draw-block"]');
    expect(block).not.toBeNull();
    expect(block.textContent).toContain('seed ranks 1, 2 and 3 have not been set');
    expect(block.textContent).toContain('but rank 4 has');
    // The remedy has to name the screen that fixes THIS blocker.
    expect(block.textContent).toContain('Participants & seeds');
    expect(block.textContent).not.toContain('Reassign shiaijo');
  });

  it('routes the checklist to the seeding panel, not to Settings', async () => {
    const { container } = await mountSection('overview', {
      comp: halfSeeded(), tournament: { courts: ['A', 'B'] },
    });
    const step = container.querySelector('[data-testid="step-generate"]');
    expect(step.textContent).toContain('seed ranks 1, 2 and 3 have not been set');
    expect(step.textContent).toContain('Fix seeding');
  });

  it('leaves the buttons live once the seeding is complete', async () => {
    const comp = makeCompetition({
      courts: ['A', 'B'],
      format: 'knockout',
      date: '01-06-2026',
      players: [
        { id: 'p1', name: 'Yamada', seed: 1 },
        { id: 'p2', name: 'Tanaka', seed: 2 },
        { id: 'p3', name: 'Suzuki' },
      ],
    });
    const { container } = await mountSection('overview', { comp, tournament: { courts: ['A', 'B'] } });
    const generate = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Generate draw');
    expect(generate.disabled).toBe(false);
    expect(container.querySelector('[data-testid="draw-block"]')).toBeNull();
  });
});

// "Next steps" told the operator to press a button the court rule had just
// disabled. A checklist that points at a dead control is worse than silent.
describe('AdminCompOverview next steps under a court block (spec 007 R9)', () => {
  const stepText = (container, id) => {
    const el = container.querySelector(`[data-testid="step-${id}"]`);
    return el && el.textContent;
  };

  it('points at the Generate draw button when nothing blocks it', async () => {
    const comp = makeCompetition({ courts: ['A', 'B'], format: 'knockout' });
    const { container } = await mountSection('overview', { comp, tournament: { courts: ['A', 'B', 'C'] } });
    expect(stepText(container, 'generate')).toContain('Use the “Generate draw” button in the header above');
  });

  it('points at Settings instead when the shiaijo count blocks the draw', async () => {
    const comp = makeCompetition({ courts: ['A', 'B', 'C'], format: 'knockout' });
    const { container } = await mountSection('overview', { comp, tournament: { courts: ['A', 'B', 'C'] } });
    const text = stepText(container, 'generate');
    expect(text).not.toContain('Use the “Generate draw” button in the header above');
    expect(text).toContain('3 shiaijo cannot be paired down to a single bracket');
    expect(text).toContain('Reassign shiaijo in Settings.');
  });
});

// bc-drpb audit A2: the draw-ready guidance names Publish draw while the draw
// is hidden, and says nothing of it once the draw is public or in self-run,
// where there is no Publish draw button.
describe('AdminCompOverview draw-ready guidance names Publish draw (bc-drpb)', () => {
  const guidance = (container) => container.textContent;

  it('mentions Publish draw while the draw is hidden', async () => {
    const comp = makeCompetition({ status: 'draw-ready', courts: ['A', 'B'], drawHidden: true });
    const { container } = await mountSection('overview', { comp, tournament: { mode: 'officiated', courts: ['A', 'B'] } });
    expect(guidance(container)).toContain('is hidden from the public. Preview it below, then use Publish draw in the header to show it to the public');
    expect(guidance(container)).toContain('it also publishes the draw. To show the draw first, use Publish draw.');
  });

  it('leaves Publish draw out once the draw is public, and in self-run', async () => {
    for (const [drawHidden, mode] of [[false, 'officiated'], [true, 'self-run']]) {
      const comp = makeCompetition({ status: 'draw-ready', courts: ['A', 'B'], drawHidden });
      const { container, unmount } = await mountSection('overview', { comp, tournament: { mode, courts: ['A', 'B'] } });
      expect(guidance(container)).toContain('The draw has been generated. Preview it below, then use the Start competition button in the header to begin.');
      expect(guidance(container)).not.toContain('To show the draw first');
      if (unmount) unmount();
    }
  });
});

// The draw's seed-placement warnings (spec 007 R2/D7). The seeding rules never
// refuse a draw: a constraint the configuration cannot satisfy gives way and
// the operator is TOLD what was relaxed. The banner is therefore an advisory
// that sits alongside the generated draw, never a blocker, and it must not
// appear at all for a competition that had nothing to relax.
describe('AdminCompetition draw seed warnings (spec 007 R2/D7)', () => {
  const banner = (container) => container.querySelector('[data-testid="draw-seed-warnings"]');
  const withWarnings = (...warnings) => {
    window.API.fetchDrawWarnings = vi.fn().mockResolvedValue(warnings);
  };

  afterEach(() => {
    window.API.fetchDrawWarnings = vi.fn().mockResolvedValue([]);
  });

  it('renders every warning the draw reported', async () => {
    withWarnings(
      'Seed 4 ignored: two seeds must never share a pool, and this competition has 3 pools for 4 seeds. The draw used seeds 1, 2 and 3.',
      'Not every seed could be given its own quarter of the draw (seeds 2 and 4). The draw was made anyway.',
    );
    const comp = makeCompetition({ status: 'draw-ready', courts: ['A', 'B'] });
    const { container } = await mountSection('overview', { comp });
    const el = banner(container);
    expect(el).not.toBeNull();
    expect(el.querySelectorAll('li').length).toBe(2);
    expect(el.textContent).toContain('Seed 4 ignored');
    expect(el.textContent).toContain('own quarter of the draw');
  });

  it('does not block the draw: Start competition stays enabled', async () => {
    withWarnings('Not every seed could be given its own quarter of the draw (seeds 2 and 4). The draw was made anyway.');
    const comp = makeCompetition({ status: 'draw-ready', courts: ['A', 'B'] });
    const { container } = await mountSection('overview', { comp });
    expect(banner(container)).not.toBeNull();
    const start = Array.from(container.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Start competition');
    expect(start).not.toBeUndefined();
    expect(start.disabled).toBe(false);
  });

  it('renders nothing when the draw had nothing to relax', async () => {
    const comp = makeCompetition({ status: 'draw-ready', courts: ['A', 'B'] });
    const { container } = await mountSection('overview', { comp });
    expect(banner(container)).toBeNull();
  });

  // Switching between two STARTED competitions kept the previous one's
  // sentences on screen for the length of the new fetch, under the new
  // competition's name and the heading "the draw could not honour every rule".
  // The effect only cleared on its setup branch, so the non-setup path went
  // straight to the fetch with the old list still rendered. The warnings are
  // now held with the competition id they describe and rendered only when the
  // two match.
  it('never shows the previous competition\'s warnings while the new fetch is in flight', async () => {
    const first = makeCompetition({ id: 'first', name: 'Mudansha', status: 'pools', courts: ['A', 'B'] });
    withWarnings('Seed 4 ignored: Mudansha had 3 pools for 4 seeds.');
    const { container, rerender } = await mountSection('overview', { comp: first });
    expect(banner(container).textContent).toContain('Seed 4 ignored');

    // The second competition's fetch is held open, which is exactly the window
    // the stale render happened in.
    let releaseSecond;
    window.API.fetchDrawWarnings = vi.fn(() => new Promise((resolve) => { releaseSecond = resolve; }));

    const second = makeCompetition({ id: 'second', name: 'Yudansha', status: 'pools', courts: ['A', 'B'] });
    await act(async () => {
      rerender(
        <AdminCompetition
          tournament={makeTournament(second)}
          competition={second}
          pools={[]} poolMatches={[]} standings={[]} bracket={null}
          section="overview"
          onSection={noop} onBack={noop} onOpenCompetition={noop} onUpdate={noop}
          onRefreshCompetition={noop} onMoveCourt={noop} onEditScore={noop}
          onLogout={noop} onViewerMode={noop} tweaks={{}} password="" showToast={noop}
        />
      );
    });

    expect(container.textContent).toContain('Yudansha');
    expect(banner(container), "Mudansha's warnings are still on screen under Yudansha's name").toBeNull();

    // And the new competition's own warnings still arrive when they land.
    await act(async () => {
      releaseSecond(['Seed 2 ignored: Yudansha had 1 pool for 2 seeds.']);
    });
    expect(banner(container).textContent).toContain('Yudansha had 1 pool');
    expect(banner(container).textContent).not.toContain('Mudansha');
  });
});

// A competition stored without a courts key arrives from the API as
// `courts: null` (Go ships a nil slice as JSON null). The page head read
// `c.courts.join(", ")` directly, so the WHOLE console died with "Cannot read
// properties of null (reading 'join')" and every section became unreachable -
// on the one screen whose Settings tab is the documented remedy for that
// record. The render harness fails on any console.error, so an unguarded read
// surfaces here as a hard failure rather than a silent blank.
describe('AdminCompetition survives a null courts list (U1)', () => {
  const SECTIONS = ['overview', 'settings', 'participants', 'export'];

  SECTIONS.forEach((section) => {
    it(`renders the ${section} section with courts: null`, async () => {
      const comp = makeCompetition({ courts: null });
      const { container } = await mountSection(section, { comp });
      expect(container.querySelector('[data-stub="AdminTopbar"]')).not.toBeNull();
    });
  });

  it('says the allocation is empty rather than printing nothing', async () => {
    // U1's guarantee is that the subtitle SAYS something about an absent
    // allocation instead of rendering a blank where the shiaijo go. What it
    // says was sharpened in the bc-qual review round: an empty list MEANS
    // "inherit the tournament's", so on a venue that has shiaijo the line names
    // the ones the draw would actually run on rather than implying none.
    const comp = makeCompetition({ courts: null });
    const { container } = await mountSection('overview', { comp });
    const sub = container.querySelector('.page-head__sub').textContent;
    expect(sub).toContain('no shiaijo of its own');
    expect(sub).toContain('A and B');
  });

  it('falls back to "No shiaijo assigned" when the venue has none either', async () => {
    // Nothing to inherit: the tournament itself carries no shiaijo (a record
    // mid-setup, or one whose venue list was cleared). Naming an inherited
    // allocation here would be a lie, so the plain statement stands.
    const comp = makeCompetition({ courts: null });
    const { container } = await mountSection('overview', { comp, tournament: { courts: [] } });
    expect(container.querySelector('.page-head__sub').textContent).toContain('no shiaijo assigned');
  });

  it('does not report 1 Court one line under "No shiaijo assigned"', async () => {
    // courtCount() floors at 1 by design (the schedule divides by it), which
    // read as a flat contradiction of the page head on this record. The
    // dashboard card already showed 0 for the same competition.
    const comp = makeCompetition({ courts: null });
    const { container } = await mountSection('overview', { comp });
    const box = Array.from(container.querySelectorAll('.stat-box'))
      .find((b) => b.querySelector('.l').textContent.endsWith('Shiaijo'));
    expect(box.querySelector('.v').textContent).toBe('0');
    expect(box.textContent).toContain('Shiaijo');
  });

  it('still reports a real allocation unchanged', async () => {
    const comp = makeCompetition({ courts: ['A', 'B'] });
    const { container } = await mountSection('overview', { comp });
    const box = Array.from(container.querySelectorAll('.stat-box'))
      .find((b) => b.querySelector('.l').textContent.endsWith('Shiaijo'));
    expect(box.querySelector('.v').textContent).toBe('2');
  });

  it('renders the league/partial court hint, the sibling read that was unguarded', async () => {
    // `local.courts.length` in the league suggestion branch of the settings
    // screen: guarding only the page head would have moved the crash here.
    const comp = makeCompetition({ courts: null, format: 'league' });
    const { container } = await mountSection('settings', { comp });
    expect(container.querySelector('[data-stub="AdminTopbar"]')).not.toBeNull();
  });

  it('renders with a null players list too', async () => {
    const comp = makeCompetition({ courts: null, players: null });
    const { container } = await mountSection('overview', { comp });
    expect(container.querySelector('[data-stub="AdminTopbar"]')).not.toBeNull();
  });
});

// D26 and D29: participants.csv unreadable. The roster arrives empty, so the
// Overview must not report 0 participants or offer to add them. The banner is
// the one full statement of the failure: the header says "roster unreadable"
// in its own muted ink, and no other place on the page repeats it in red.
describe('AdminCompOverview with participants.csv unreadable (D26)', () => {
  const unreadable = { kind: 'corrupt-file', file: 'participants.csv', line: 0, column: 0, detail: 'could not be opened', cause: 'unopened' };

  it('shows n/a in the participants and seeded tiles, and no Add participants step', async () => {
    const comp = makeCompetition({ players: [], rosterAvailable: false, dataIssues: [unreadable] });
    const { container } = await mountSection('overview', { comp });
    const tile = container.querySelector('[data-testid="stat-participants"]');
    expect(tile.querySelector('.v').textContent).toBe('n/a');
    expect(tile.querySelector('.l').textContent).toBe('Participants unreadable');
    expect(container.querySelector('[data-testid="stat-seeded"] .v').textContent).toBe('n/a');
    expect(container.querySelector('[data-testid="step-participants"]')).toBeNull();
    expect(container.querySelector('[data-testid="participants-hint"]')).toBeNull();
    expect(container.textContent).not.toMatch(/Add participants/);
    const sub = container.querySelector('.page-head__sub');
    expect(sub.textContent).toContain('roster unreadable');
    expect(sub.textContent).not.toContain('participants.csv');
    // No primary call to action leads the page: the repair is the banner's.
    expect(container.querySelector('.comp-step__cta')).toBeNull();
    // The banner names the file by its place and offers the reload.
    const banner = container.querySelector('.data-issue--banner');
    expect(banner.textContent).toContain('competitions/c1/participants.csv');
    expect(Array.from(banner.querySelectorAll('button')).map((b) => b.textContent.trim())).toContain('Reload');
  });

  it('asks for no estimate and says why, never the server error', async () => {
    const comp = makeCompetition({ players: [], rosterAvailable: false, dataIssues: [unreadable] });
    const original = window.API.estimateCompetitionSchedule;
    const estimate = vi.fn(() => Promise.reject(new Error('internal error')));
    window.API.estimateCompetitionSchedule = estimate;
    try {
      const { container } = await mountSection('overview', { comp });
      expect(estimate).not.toHaveBeenCalled();
      const footer = container.querySelector('[data-testid="overview-estimate"]');
      expect(footer.textContent).toContain('No estimate until the roster can be read.');
      expect(container.textContent).not.toContain('internal error');
    } finally {
      window.API.estimateCompetitionSchedule = original;
    }
  });

  it('keeps the count and the step for a roster that loaded', async () => {
    const { container } = await mountSection('overview');
    const tile = container.querySelector('[data-testid="stat-participants"]');
    expect(tile.querySelector('.v').textContent).toBe('2');
    expect(tile.querySelector('.l').textContent).toBe('Participants');
    expect(container.querySelector('[data-testid="step-participants"]')).not.toBeNull();
    expect(container.querySelector('.page-head__sub').textContent).not.toContain('unreadable');
  });
});

// The header block, the checklist row and their siblings all render the rule
// with nothing beneath them to correct it, so the counts they name have to be
// counts the venue can actually supply.
describe('Competition header + checklist name only reachable counts (U2)', () => {
  const threeCourtVenue = { courts: ['A', 'B', 'C'] };

  it('does not offer a 4th shiaijo to a 3-shiaijo venue in the header block', async () => {
    const comp = makeCompetition({ courts: ['A', 'B', 'C'], format: 'knockout' });
    const { container } = await mountSection('overview', { comp, tournament: threeCourtVenue });
    const block = container.querySelector('[data-testid="draw-block"]');
    expect(block).not.toBeNull();
    expect(block.textContent).toContain('This tournament has 3, so this competition can use 1 or 2');
    expect(block.textContent).not.toContain('4');
  });

  it('does not offer a 4th shiaijo in the next-steps checklist either', async () => {
    const comp = makeCompetition({ courts: ['A', 'B', 'C'], format: 'knockout' });
    const { container } = await mountSection('overview', { comp, tournament: threeCourtVenue });
    const step = container.querySelector('[data-testid="step-generate"]');
    expect(step.textContent).toContain('This tournament has 3, so this competition can use 1 or 2');
    expect(step.textContent).not.toContain('4');
  });
});

// The "Reassign shiaijo →" call to action authored on the generate step could
// never render: only an `active` step draws its button, and "Review seeds &
// settings" is emitted non-done forever, so it held `active` on every render.
describe('AdminCompOverview blocked-draw CTA is reachable (U5)', () => {
  it('renders the Reassign shiaijo button and navigates to Settings', async () => {
    const onSection = vi.fn();
    const comp = makeCompetition({ courts: ['A', 'B', 'C'], format: 'knockout' });
    const t = makeTournament(comp, { courts: ['A', 'B', 'C'] });
    let container;
    await act(async () => {
      ({ container } = render(
        <AdminCompetition
          tournament={t} competition={comp} pools={[]} poolMatches={[]} standings={[]}
          bracket={null} section="overview" onSection={onSection} onBack={noop}
          onOpenCompetition={noop} onUpdate={noop} onRefreshCompetition={noop}
          onMoveCourt={noop} onEditScore={noop} onLogout={noop} onViewerMode={noop}
          tweaks={{}} password="" showToast={noop}
        />
      ));
    });
    const cta = container.querySelector('[data-testid="step-generate-cta"]');
    expect(cta).not.toBeNull();
    expect(cta.textContent).toBe('Reassign shiaijo');
    await act(async () => { fireEvent.click(cta); });
    expect(onSection).toHaveBeenCalledWith('settings');
  });

  it('shows exactly one Settings call to action, not two', async () => {
    const comp = makeCompetition({ courts: ['A', 'B', 'C'], format: 'knockout' });
    const { container } = await mountSection('overview', { comp, tournament: { courts: ['A', 'B', 'C'] } });
    expect(container.querySelector('[data-testid="step-settings-cta"]')).toBeNull();
    expect(container.querySelector('[data-testid="step-generate-cta"]')).not.toBeNull();
  });

  it('leaves the ordinary checklist CTA alone when nothing blocks the draw', async () => {
    const comp = makeCompetition({ courts: ['A', 'B'], format: 'knockout' });
    const { container } = await mountSection('overview', { comp, tournament: { courts: ['A', 'B', 'C'] } });
    expect(container.querySelector('[data-testid="step-settings-cta"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="step-generate-cta"]')).toBeNull();
  });
});

// bc-qual LP-5a (round 2): the competition SETTINGS page (AdminSettings)
// renders the same "Pool size is a" selection the CREATE form does, so per
// the operator ruling ("the UI shows the 3 options whenever minimum-per-pool
// is selected") it must show the "Knockout qualifiers" radio too, not just
// round-trip the field. Covers: gating on poolSizeMode, the pool-winners
// coupling in both directions, the reset-to-standard on leaving min sizing,
// the draw-ready lock (matching poolSizeMode/poolSize/poolWinners' own
// disabled state), and the live preview line computed from the REAL roster
// (c.players.length), which the create form never has at creation time.
describe('AdminSettings Knockout qualifiers (bc-qual LP-5a)', () => {
  const clickPill = async (container, label) => {
    const pill = Array.from(container.querySelectorAll('button.radio-pill'))
      .find((b) => b.textContent.trim() === label);
    expect(pill, `pill "${label}" not found`).not.toBeUndefined();
    await act(async () => { fireEvent.click(pill); });
    return pill;
  };

  const findPill = (container, label) =>
    Array.from(container.querySelectorAll('button.radio-pill'))
      .find((b) => b.textContent.trim() === label);

  const winnersInput = (container) => {
    const label = Array.from(container.querySelectorAll('label.field__label'))
      .find((l) => l.textContent.trim() === 'Winners per pool');
    expect(label, 'Winners per pool label not found').not.toBeUndefined();
    return label.parentElement.querySelector('input');
  };

  const makePlayers = (n, tweak = () => ({})) =>
    Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Player ${i}`, ...tweak(i) }));

  // 11 named players: matches the bc-qual known-arithmetic table (n=11,
  // minSize=3, poolWinners=1 -> standard 3/3, larger-pools 3/5, fill-bracket
  // 3+1draft/4) so the preview assertions below are pinned against the same
  // numbers qualifier_preview.test.jsx verifies the arithmetic against.
  const elevenPlayers = makePlayers(11);

  const mixedMinComp = (overrides = {}) => makeCompetition({
    format: 'mixed', poolSizeMode: 'min', poolSize: 3, poolWinners: 1,
    players: elevenPlayers,
    ...overrides,
  });

  it('hidden when poolSizeMode is "max"', async () => {
    const comp = mixedMinComp({ poolSizeMode: 'max' });
    const { container } = await mountSection('settings', { comp });
    expect(Array.from(container.querySelectorAll('label.field__label')).some((l) => l.textContent.trim() === 'Knockout qualifiers')).toBe(false);
  });

  it('shown when poolSizeMode is "min" on a mixed competition', async () => {
    const comp = mixedMinComp();
    const { container } = await mountSection('settings', { comp });
    expect(Array.from(container.querySelectorAll('label.field__label')).some((l) => l.textContent.trim() === 'Knockout qualifiers')).toBe(true);
    expect(findPill(container, 'Standard')).not.toBeUndefined();
    expect(findPill(container, 'Oversized send +1')).not.toBeUndefined();
    expect(findPill(container, 'Fit the knockout')).not.toBeUndefined();
  });

  it('switching poolSizeMode to "min" shows it appear (via re-render), switching to "max" hides it and resets the stored selection', async () => {
    const comp = mixedMinComp({ extraQualifiers: 'larger-pools' });
    const { container } = await mountSection('settings', { comp });
    expect(findPill(container, 'Oversized send +1').className).toContain('is-active');

    await clickPill(container, 'maximum');
    expect(Array.from(container.querySelectorAll('label.field__label')).some((l) => l.textContent.trim() === 'Knockout qualifiers')).toBe(false);

    // Switch back to "min" to re-reveal the radio; it must show Standard now
    // (resetExtraQualifiersOnPoolModeChange fired on the "max" click above),
    // not the stale "larger-pools" the competition was seeded with.
    await clickPill(container, 'minimum');
    expect(findPill(container, 'Standard').className).toContain('is-active');
    expect(findPill(container, 'Oversized send +1').className).not.toContain('is-active');
  });

  it('selecting a non-standard option forces Winners per pool to 1 and disables the input', async () => {
    const comp = mixedMinComp({ poolWinners: 2 });
    const { container } = await mountSection('settings', { comp });
    expect(winnersInput(container).disabled).toBe(false);
    expect(winnersInput(container).value).toBe('2');

    await clickPill(container, 'Oversized send +1');
    expect(winnersInput(container).value).toBe('1');
    expect(winnersInput(container).disabled).toBe(true);
    expect(container.textContent).toContain('Set to 1 by the knockout qualifiers setting');
  });

  it('switching back to standard re-enables Winners per pool', async () => {
    const comp = mixedMinComp({ extraQualifiers: 'fill-bracket', poolWinners: 1 });
    const { container } = await mountSection('settings', { comp });
    expect(winnersInput(container).disabled).toBe(true);

    await clickPill(container, 'Standard');
    expect(winnersInput(container).disabled).toBe(false);
  });

  it('draw-ready disables all three pills, matching poolSizeMode/poolSize/poolWinners', async () => {
    const comp = mixedMinComp({ status: 'draw-ready', extraQualifiers: 'larger-pools', poolWinners: 1 });
    const { container } = await mountSection('settings', { comp });
    expect(findPill(container, 'Standard').disabled).toBe(true);
    expect(findPill(container, 'Oversized send +1').disabled).toBe(true);
    expect(findPill(container, 'Fit the knockout').disabled).toBe(true);
    // Winners is disabled by BOTH draw-ready and the non-standard coupling;
    // either alone is sufficient, but it must be disabled either way.
    expect(winnersInput(container).disabled).toBe(true);
  });

  it('preview line shows real numbers for Standard mode (11 players, min 3, 1 winner -> 3 pools/3 qualifiers)', async () => {
    const comp = mixedMinComp();
    const { container } = await mountSection('settings', { comp });
    const preview = container.querySelector('[data-testid="qualifier-preview-line"]');
    expect(preview).not.toBeNull();
    expect(preview.textContent).toBe('3 pools -> 3 qualifiers -> 4-slot knockout (1 bye)');
  });

  it('preview line updates to larger-pools numbers on selection (3 pools/5 qualifiers, 8-slot, 3 byes)', async () => {
    const comp = mixedMinComp();
    const { container } = await mountSection('settings', { comp });
    await clickPill(container, 'Oversized send +1');
    const preview = container.querySelector('[data-testid="qualifier-preview-line"]');
    expect(preview.textContent).toBe('3 pools -> 5 qualifiers -> 8-slot knockout (3 byes)');
  });

  it('preview line updates to fill-bracket numbers on selection (3 pools + 1 draft = 4 qualifiers, zero byes)', async () => {
    const comp = mixedMinComp();
    const { container } = await mountSection('settings', { comp });
    await clickPill(container, 'Fit the knockout');
    const preview = container.querySelector('[data-testid="qualifier-preview-line"]');
    expect(preview.textContent).toBe('3 pools -> 4 qualifiers -> 4-slot knockout (no byes)');
  });

  it('preview line falls back gracefully when the competition has no roster', async () => {
    const comp = mixedMinComp({ players: [] });
    const { container } = await mountSection('settings', { comp });
    const preview = container.querySelector('[data-testid="qualifier-preview-line"]');
    expect(preview.textContent).toContain('Preview appears once this competition has participants');
  });

  // --- WKC-method supply wiring (code-review round): the fill preview reads
  // the roster's SEED RANKS off the EFFECTIVE (check-in-masked) roster, the
  // same inputs generate-draw uses. 9 entrants at min 3 is the sharpest
  // fixture: three pools of three have no bigger pool to send a 2nd, so one
  // seed makes three pools and none makes two.
  it('unseeded 9-entrant roster fills the knockout from two bigger pools', async () => {
    const comp = mixedMinComp({ players: makePlayers(9), extraQualifiers: 'fill-bracket' });
    const { container } = await mountSection('settings', { comp });
    const preview = container.querySelector('[data-testid="qualifier-preview-line"]');
    expect(preview.textContent).toBe('2 pools -> 2 qualifiers -> 2-slot knockout (no byes)');
  });

  it('one seed makes the same 9-entrant cut previewable', async () => {
    const comp = mixedMinComp({
      players: makePlayers(9, (i) => (i === 0 ? { seed: 1 } : {})),
      extraQualifiers: 'fill-bracket',
    });
    const { container } = await mountSection('settings', { comp });
    const preview = container.querySelector('[data-testid="qualifier-preview-line"]');
    expect(preview.textContent).toBe('3 pools -> 4 qualifiers -> 4-slot knockout (no byes)');
  });

  it('a seeded no-show drops out of the preview when check-in is enabled, exactly as generate-draw will drop them', async () => {
    // 10 registered, 9 checked in; the ONLY seed is the no-show. The
    // effective roster is the 9 checked-in unseeded players, so the fill
    // preview must show two pools -- a preview computed off the raw roster
    // would promise the seeded cut the draw will not make.
    const players = [
      { id: 'noshow', name: 'No Show', seed: 1, checkedIn: false },
      ...makePlayers(9, () => ({ checkedIn: true })),
    ];
    const comp = mixedMinComp({ players, checkInEnabled: true, extraQualifiers: 'fill-bracket' });
    const { container } = await mountSection('settings', { comp });
    const preview = container.querySelector('[data-testid="qualifier-preview-line"]');
    expect(preview.textContent).toBe('2 pools -> 2 qualifiers -> 2-slot knockout (no byes)');
  });

  // Six pools of three need a 2nd from one seeded pool in each half. Seeds 1 and
  // 3 stand one in each on one shiaijo and both in one half on two, so there
  // five pools are cut instead.
  it('the preview reads the shiaijo count the form holds', async () => {
    const line = async (courts) => {
      const comp = mixedMinComp({
        courts,
        players: makePlayers(18, (i) => (i < 2 ? { seed: i * 2 + 1 } : {})),
        extraQualifiers: 'fill-bracket',
      });
      const { container } = await mountSection('settings', { comp });
      return container.querySelector('[data-testid="qualifier-preview-line"]').textContent;
    };
    expect(await line(['A'])).toBe('6 pools -> 8 qualifiers -> 8-slot knockout (no byes)');
    expect(await line(['A', 'B'])).toBe('5 pools -> 8 qualifiers -> 8-slot knockout (no byes)');
  });

  it('toggling check-in tracking in the form updates the preview before saving', async () => {
    // Same roster, but check-in tracking OFF on the server: the seeded
    // no-show still counts, so the fill cut previews. Ticking the checkbox
    // must flip the preview IMMEDIATELY -- it reads the PENDING
    // local.checkInEnabled exactly like its sibling pool-config inputs, not
    // the last-saved value.
    const players = [
      { id: 'noshow', name: 'No Show', seed: 1, checkedIn: false },
      ...makePlayers(9, () => ({ checkedIn: true })),
    ];
    const comp = mixedMinComp({ players, checkInEnabled: false, extraQualifiers: 'fill-bracket' });
    const { container } = await mountSection('settings', { comp });
    const preview = () => container.querySelector('[data-testid="qualifier-preview-line"]');
    expect(preview().textContent).toBe('3 pools -> 4 qualifiers -> 4-slot knockout (no byes)');
    const checkbox = Array.from(container.querySelectorAll('label.checkbox'))
      .find((l) => l.textContent.includes('Check-in tracking'))
      .querySelector('input');
    await act(async () => { fireEvent.click(checkbox); });
    expect(preview().textContent).toBe('2 pools -> 2 qualifiers -> 2-slot knockout (no byes)');
  });

  // Operator ruling 2026-10-13: "Self run mode has no check-in." The setting
  // is hidden there and the draw ignores it, so the preview reads the whole
  // roster even though the stored setting is on.
  const checkInLabel = (container) => Array.from(container.querySelectorAll('label.checkbox'))
    .find((l) => l.textContent.includes('Check-in tracking'));

  it('offers the check-in toggle in an officiated tournament', async () => {
    const comp = mixedMinComp({ players: makePlayers(9), checkInEnabled: false });
    const { container } = await mountSection('settings', { comp, tournament: { mode: 'officiated' } });
    expect(checkInLabel(container)).toBeTruthy();
  });

  it('hides the check-in toggle in a self-run tournament', async () => {
    const comp = mixedMinComp({ players: makePlayers(9), checkInEnabled: true });
    const { container } = await mountSection('settings', { comp, tournament: { mode: 'self-run' } });
    expect(checkInLabel(container)).toBeFalsy();
  });

  it('previews the whole roster in a self-run tournament although the stored setting is on', async () => {
    const players = [
      { id: 'noshow', name: 'No Show', seed: 1, checkedIn: false },
      ...makePlayers(9, () => ({ checkedIn: true })),
    ];
    const comp = mixedMinComp({ players, checkInEnabled: true, extraQualifiers: 'fill-bracket' });
    const { container } = await mountSection('settings', { comp, tournament: { mode: 'self-run' } });
    const preview = container.querySelector('[data-testid="qualifier-preview-line"]');
    expect(preview.textContent).not.toContain('Needs seeded pools');
  });
});

// bc-pnum ruling 1e follow-up: GET /api/viewer/competitions/:id used to
// compute no dataIssues at all, so the Overview lost a competition's
// missing-ids/corrupt-file notice the moment its detail loaded (admin.jsx
// renders `detail?.config || c`, and `detail.config.dataIssues` did not
// exist). handlers_viewer.go now shares viewerDataIssues with the aggregate
// and puts the list on the detail response as a sibling of "config", and
// api_serializers.jsx's normalizeCompetitionDetail maps that sibling key
// onto the nested config exactly as the aggregate's own per-item mapping
// does. This proves the WHOLE chain: a raw detail-shaped payload (the shape
// the server now emits) goes through the real normaliser, and the resulting
// config -- fed to AdminCompetition exactly as admin.jsx feeds
// `detail.config` -- renders the notice.
describe('AdminCompetition Overview renders a dataIssues notice from the detail response (bc-pnum ruling 1e follow-up)', () => {
  it('shows the missing-ids notice text for a competition whose detail carried the issue', async () => {
    const rawDetail = {
      config: makeCompetition(),
      pools: [],
      poolMatches: [],
      standings: {},
      bracket: null,
      dataIssues: [{
        kind: 'missing-ids',
        file: 'participants.csv',
        detail: 'Dave (Dojo D): no id on file. Save the roster once and the ids are assigned.',
      }],
    };
    const normalized = normalizeCompetitionDetail(rawDetail);
    expect(normalized.config.dataIssues).toEqual(rawDetail.dataIssues);

    const { container } = await mountSection('overview', { comp: normalized.config });
    expect(container.textContent).toContain('Save the roster once and the ids are assigned.');
  });

  it('shows no notice when the detail carried no dataIssues', async () => {
    const rawDetail = { config: makeCompetition(), pools: [], poolMatches: [], standings: {}, bracket: null };
    const normalized = normalizeCompetitionDetail(rawDetail);
    expect(normalized.config.dataIssues).toBeUndefined();

    const { container } = await mountSection('overview', { comp: normalized.config });
    expect(container.textContent).not.toContain('no id on file');
  });
});

// The page-head subtitle composes the date, the start time and the shiaijo
// summary. A missing start time rendered "<date> at, A" and a missing date
// AND time rendered "players, , A": each separator must only appear when
// something sits on both sides of it. The tournament's name leads the line,
// where the eyebrow above the heading used to carry it.
describe('AdminCompetition page-head subtitle (bc-shfu)', () => {
  const subtitle = async (overrides) => {
    const { container } = await mountSection('overview', { comp: makeCompetition(overrides) });
    return container.querySelector('.page-head__sub').textContent.replace(/\s+/g, ' ').trim();
  };

  it('joins the date and start time with "at"', async () => {
    expect(await subtitle({ date: '2026-06-01', startTime: '09:00' }))
      .toBe('Spring Taikai, Individual, 2 players, 2026-06-01 at 09:00, Shiaijo A');
  });

  it('drops "at" when there is no start time', async () => {
    expect(await subtitle({ date: '2026-06-01', startTime: '' }))
      .toBe('Spring Taikai, Individual, 2 players, 2026-06-01, Shiaijo A');
  });

  it('shows a start time with no date on its own', async () => {
    expect(await subtitle({ date: '', startTime: '09:00' }))
      .toBe('Spring Taikai, Individual, 2 players, 09:00, Shiaijo A');
  });

  it('adds no extra separator when there is neither', async () => {
    expect(await subtitle({ date: '', startTime: '' }))
      .toBe('Spring Taikai, Individual, 2 players, Shiaijo A');
  });
});

// bc-lbla: the settings twin of the create form's hand-written fields is
// reachable by label, and its two hand-written pill rows are named groups
// whose pills say which are chosen (aria-pressed through PillButton).
describe('AdminSettings names its hand-written fields (bc-lbla)', () => {
  const pressed = (group) => within(group).getAllByRole('button')
    .filter((b) => b.getAttribute('aria-pressed') === 'true')
    .map((b) => b.textContent.trim());

  it('Display name, Day and Start time are reachable by their labels', async () => {
    await mountSection('settings');
    expect(screen.getByLabelText('Display name').value).toBe('Mudansha');
    expect(screen.getByLabelText('Day').type).toBe('date');
    expect(screen.getByLabelText('Start time').value).toBe('09:00');
  });

  it('Day is the day select when the tournament has days', async () => {
    await mountSection('settings', { tournament: { date: '10-08-2026', durationDays: 2 } });
    expect(screen.getByLabelText('Day').tagName).toBe('SELECT');
  });

  it('Assigned shiaijo is a named group, the orphan pill included', async () => {
    const comp = makeCompetition({ courts: ['A', 'D'], format: 'knockout' });
    await mountSection('settings', { comp, tournament: { courts: ['A', 'B', 'C'] } });
    const group = screen.getByRole('group', { name: 'Assigned shiaijo (courts)' });
    expect(pressed(group)).toEqual(['Shiaijo (court) A', 'Shiaijo (court) D (not in tournament)']);
    expect(within(group).getByRole('button', { name: 'Shiaijo (court) B' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('Knockout qualifiers is a named group; a stored "" announces Standard', async () => {
    const comp = makeCompetition({ format: 'mixed', poolSizeMode: 'min', extraQualifiers: '' });
    await mountSection('settings', { comp });
    const group = screen.getByRole('group', { name: 'Knockout qualifiers' });
    expect(within(group).getAllByRole('button')).toHaveLength(3);
    expect(pressed(group)).toHaveLength(1);
    expect(within(group).getAllByRole('button')[0].getAttribute('aria-pressed')).toBe('true');
  });
});

describe('Schedule estimate effect dependencies (p2-overview)', () => {
  it('Overview re-fetches estimate when teamMatchType, extraQualifiers, twoThirdPlaces, naginata or expectedParticipants changes', async () => {
    const comp1 = makeCompetition();
    const t = makeTournament(comp1);
    const estimateSpy = vi.fn().mockResolvedValue(null);
    window.API.estimateCompetitionSchedule = estimateSpy;

    let result;
    await act(async () => {
      result = render(
        <AdminCompetition
          tournament={t}
          competition={comp1}
          pools={[]}
          poolMatches={[]}
          standings={[]}
          bracket={null}
          section="overview"
          onSection={noop}
          onBack={noop}
          onOpenCompetition={noop}
          onUpdate={noop}
          onRefreshCompetition={noop}
          onMoveCourt={noop}
          onEditScore={noop}
          onLogout={noop}
          onViewerMode={noop}
          tweaks={{}}
          password=""
          showToast={noop}
        />
      );
    });

    const initialCalls = estimateSpy.mock.calls.length;
    expect(initialCalls).toBeGreaterThanOrEqual(1);

    const testDeps = [
      { teamMatchType: 'kachinuki' },
      { extraQualifiers: 'larger_pools' },
      { twoThirdPlaces: true },
      { naginata: true },
      { expectedParticipants: 40 },
    ];

    let currentComp = comp1;
    for (const diff of testDeps) {
      currentComp = { ...currentComp, ...diff };
      const callCountBefore = estimateSpy.mock.calls.length;
      await act(async () => {
        result.rerender(
          <AdminCompetition
            tournament={t}
            competition={currentComp}
            pools={[]}
            poolMatches={[]}
            standings={[]}
            bracket={null}
            section="overview"
            onSection={noop}
            onBack={noop}
            onOpenCompetition={noop}
            onUpdate={noop}
            onRefreshCompetition={noop}
            onMoveCourt={noop}
            onEditScore={noop}
            onLogout={noop}
            onViewerMode={noop}
            tweaks={{}}
            password=""
            showToast={noop}
          />
        );
      });
      expect(estimateSpy.mock.calls.length).toBeGreaterThan(callCountBefore);
    }
  });

  it('Settings re-fetches estimate when teamMatchType, extraQualifiers, twoThirdPlaces, naginata or expectedParticipants changes', async () => {
    const comp1 = makeCompetition();
    const t = makeTournament(comp1);
    const estimateSpy = vi.fn().mockResolvedValue(null);
    window.API.estimateCompetitionSchedule = estimateSpy;

    let result;
    await act(async () => {
      result = render(
        <AdminCompetition
          tournament={t}
          competition={comp1}
          pools={[]}
          poolMatches={[]}
          standings={[]}
          bracket={null}
          section="settings"
          onSection={noop}
          onBack={noop}
          onOpenCompetition={noop}
          onUpdate={noop}
          onRefreshCompetition={noop}
          onMoveCourt={noop}
          onEditScore={noop}
          onLogout={noop}
          onViewerMode={noop}
          tweaks={{}}
          password=""
          showToast={noop}
        />
      );
    });

    const initialCalls = estimateSpy.mock.calls.length;
    expect(initialCalls).toBeGreaterThanOrEqual(1);

    const testDeps = [
      { teamMatchType: 'kachinuki' },
      { extraQualifiers: 'larger_pools' },
      { twoThirdPlaces: true },
      { naginata: true },
      { expectedParticipants: 40 },
    ];

    let currentComp = comp1;
    for (const diff of testDeps) {
      currentComp = { ...currentComp, ...diff };
      const callCountBefore = estimateSpy.mock.calls.length;
      await act(async () => {
        result.rerender(
          <AdminCompetition
            tournament={t}
            competition={currentComp}
            pools={[]}
            poolMatches={[]}
            standings={[]}
            bracket={null}
            section="settings"
            onSection={noop}
            onBack={noop}
            onOpenCompetition={noop}
            onUpdate={noop}
            onRefreshCompetition={noop}
            onMoveCourt={noop}
            onEditScore={noop}
            onLogout={noop}
            onViewerMode={noop}
            tweaks={{}}
            password=""
            showToast={noop}
          />
        );
      });
      expect(estimateSpy.mock.calls.length).toBeGreaterThan(callCountBefore);
    }
  });
});

describe('Overview Est. duration tile (p2-overview)', () => {
  async function mountWithEstimate(estimate, compOverrides = {}, tournament = {}) {
    const original = window.API.estimateCompetitionSchedule;
    window.API.estimateCompetitionSchedule = vi.fn().mockResolvedValue(estimate);
    try {
      const comp = makeCompetition(compOverrides);
      const { container } = await mountSection('overview', { comp, tournament });
      return container;
    } finally {
      window.API.estimateCompetitionSchedule = original;
    }
  }
  const tile = (container) => container.querySelector('[data-testid="stat-est-duration"]');

  it('shows about, the finish and the expected count in setup', async () => {
    const c = await mountWithEstimate(
      { totalDurationMinutes: 248, bestCaseMinutes: 248, worstCaseMinutes: 248, perCourtMinutes: [248, 242], participants: 40, participantsSource: 'expected' },
      { startTime: '09:30', players: [{ id: 'p1', name: 'A' }, { id: 'p2', name: 'B' }] },
    );
    const t = tile(c);
    expect(t.querySelector('.l').textContent).toBe('Est. duration');
    expect(t.querySelector('.v').textContent).toBe('about 4h 08m');
    expect(t.textContent).toContain('Finishes about 13:38');
    expect(t.textContent).toContain('For 40 expected participants (2 registered)');
    expect(t.textContent).toContain('2 registered, fewer than the 40 you expected.');
    expect(c.textContent).toContain('Per shiaijo:');
    expect(c.textContent).toContain('A about 4h 08m');
    expect(c.textContent).toContain('Pauses:');
  });

  it('says checked in when check-in applies', async () => {
    const c = await mountWithEstimate(
      { totalDurationMinutes: 60, bestCaseMinutes: 60, worstCaseMinutes: 60, perCourtMinutes: [60], participants: 40, participantsSource: 'expected' },
      { checkInEnabled: true, players: [{ id: 'p1', name: 'A', checkedIn: true }, { id: 'p2', name: 'B' }] },
      { checkInEnabled: true },
    );
    expect(tile(c).textContent).toContain('(1 checked in)');
  });

  it('uses the average label and the range for kachinuki', async () => {
    const c = await mountWithEstimate(
      { totalDurationMinutes: 229, bestCaseMinutes: 129, worstCaseMinutes: 268, perCourtMinutes: [229], participants: 8, participantsSource: 'expected' },
      { kind: 'team', teamSize: 3, teamMatchType: 'kachinuki', startTime: '09:30' },
    );
    const t = tile(c);
    expect(t.querySelector('.l').textContent).toBe('Average est. duration');
    expect(t.textContent).toContain('Best 2h 09m to worst 4h 28m');
    expect(t.textContent).toContain('For 8 expected teams');
  });

  it('never names the count assumed while nobody has registered', async () => {
    const c = await mountWithEstimate(
      { totalDurationMinutes: 30, bestCaseMinutes: 30, worstCaseMinutes: 30, perCourtMinutes: [30], participants: 10, participantsSource: 'default' },
      { startTime: '09:30', players: [] },
    );
    expect(tile(c).textContent).toContain('Finishes about 10:00');
    expect(tile(c).querySelector('.stat-box__count')).toBeNull();
  });

  it('after the draw counts the draw and finishes at the latest court end', async () => {
    const c = await mountWithEstimate(
      { totalDurationMinutes: 60, bestCaseMinutes: 60, worstCaseMinutes: 60, perCourtMinutes: [60, 50], courtEnds: { A: '11:00', B: '16:45' }, participants: 18, participantsSource: 'roster' },
      { status: 'draw-ready', startTime: '09:00' },
    );
    const t = tile(c);
    expect(t.textContent).toContain('For the 18 participants in the draw');
    expect(t.textContent).toContain('Finishes about 16:45');
    expect(t.textContent).not.toContain('Finishes about 10:00');
  });
});
