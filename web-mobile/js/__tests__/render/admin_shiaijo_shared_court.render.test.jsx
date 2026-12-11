import React from 'react';
import { render, act, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

// bc-shcr: one shiaijo hosting two competitions. Pins only what the operator
// rulings call correct (2026-09-26/27: one match at a time on a court; the
// operator may switch the console to the other competition on the same court;
// an automatic advance stays in the scored match's competition; FR15: Next and
// the queue follow the court-wide order of every competition). It does NOT
// pin which competition the console shows by itself when nothing was picked.

// Captures the latest ScoreEditorModal props so a test can drive
// onSubmitAndNext / onAfterDecision directly.
const probe = { props: null };

const STUBBED_GLOBALS = {
  // MODULE-EVAL-TIME: captured at import, so set before the dynamic import.
  AdminTopbar: ({ children }) => <div data-testid="topbar">{children}</div>,
  Breadcrumbs: () => null,
  ScoreEditorModal: (props) => { probe.props = props; return <div data-testid="score-editor" data-match={props.match ? props.match.id : ''} />; },
  CourtPicker: () => null,
  BracketTree: () => null,
  Icon: ({ name }) => <span>{name}</span>,
  filterMatchesByCourt: (matches) => matches,
  tournamentMatches: () => [],
  API: {
    fetchCompetitionDetails: vi.fn().mockResolvedValue(null),
    fetchCourtMatches: vi.fn().mockResolvedValue([]),
    subscribeToEvents: () => () => {},
    sendAnnouncement: vi.fn(),
    updateMatchTime: vi.fn(),
    startMatch: vi.fn(),
    recordDecision: vi.fn().mockResolvedValue({ applied: true }),
    reinstateCompetitor: vi.fn().mockResolvedValue({}),
    revertMatchToQueue: vi.fn().mockResolvedValue(true),
  },
  confirmDialog: vi.fn().mockResolvedValue(true),
  PoolsViewer: () => null,
  compMatches: () => [],
};

let restoreGlobals;
let AdminShiaijoPage;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_shiaijo.jsx');
  AdminShiaijoPage = window.AdminShiaijoPage;
});

afterAll(() => restoreGlobals());

afterEach(() => {
  window.tournamentMatches = STUBBED_GLOBALS.tournamentMatches;
  probe.props = null;
});

// Two competitions on Shiaijo A: Cup (c1, individual pools) and League (c2).
const side = (id, name) => ({ id, name });
const row = (id, status, at, over = {}) => ({
  id, compId: 'c1', compName: 'Cup', status, phase: 'pool', poolName: 'Pool A', court: 'A', scheduledAt: at,
  sideA: side(`${id}-a`, `Aka ${id}`), sideB: side(`${id}-b`, `Shiro ${id}`),
  ...over,
});
const league = { compId: 'c2', compName: 'League' };

async function mountCourt(initial, onEditScore = vi.fn().mockResolvedValue({ status: 'running' })) {
  const feed = { current: initial };
  window.tournamentMatches = () => feed.current;
  let utils;
  await act(async () => {
    utils = render(
      <AdminShiaijoPage tournament={{ name: 'T', courts: ['A', 'B'], competitions: [] }} court="A"
        onBack={vi.fn()} onEditScore={onEditScore} onMoveCourt={vi.fn()} onLogout={vi.fn()}
        onViewerMode={vi.fn()} password="" showToast={vi.fn()} tweaks={{}} onSwitchCourt={vi.fn()} />
    );
  });
  const picker = () => utils.container.querySelector('select[aria-label="Select competition to officiate"]');
  return {
    utils,
    feed,
    onEditScore,
    picker,
    pick: async (compId) => { await act(async () => { fireEvent.change(picker(), { target: { value: compId } }); }); },
    refresh: async () => { await act(async () => { utils.getByRole('button', { name: /refresh/i }).click(); }); },
    alsoLine: () => utils.queryByTestId('shiaijo-also'),
    fromLine: () => { const el = utils.queryByTestId('shiaijo-next-other'); return el ? el.textContent : ''; },
    upNext: () => {
      const title = [...utils.container.querySelectorAll('.section-title')].find((t) => t.textContent === 'Next');
      return title ? title.parentElement.textContent : '';
    },
  };
}

describe('the competition picker on a shared court (bc-shcr)', () => {
  it('is not offered when only one competition is on the court', async () => {
    const c = await mountCourt([row('m1', 'running', '09:01'), row('m2', 'scheduled', '09:02')]);
    expect(c.picker(), 'one competition: a plain heading, no picker').toBeNull();
    expect(c.utils.container.querySelector('.shiaijo-officiating__name').textContent).toBe('Cup');
  });

  it('is offered with both competitions once a second one is on the court', async () => {
    const c = await mountCourt([
      row('m1', 'running', '09:01'),
      row('m2', 'scheduled', '09:02'),
      row('m3', 'scheduled', '09:03', league),
    ]);
    expect(c.picker(), 'two competitions: the picker').toBeTruthy();
    expect([...c.picker().options].map((o) => o.textContent)).toEqual(['Cup', 'League']);
  });

  it("keeps an explicit pick, while Next stays the court's next match", async () => {
    const c = await mountCourt([
      row('m1', 'running', '09:01'),
      row('m2', 'scheduled', '09:02'),
      row('m3', 'scheduled', '09:03', league),
    ]);
    await c.pick('c2');
    expect(c.picker().value).toBe('c2');
    expect(c.upNext(), "the court's next match, whatever the pick (FR15)").toContain('Shiro m2');
    expect(c.fromLine()).toBe('From Cup. Start match switches this console to that competition first.');
    // A refetch keeps the operator's pick even though Cup's bout still runs here.
    await c.refresh();
    expect(c.picker().value, 'the pick is held across a refresh').toBe('c2');
    expect(c.upNext()).toContain('Shiro m2');
  });
});

describe('the queue on a shared court lists every competition (FR15)', () => {
  it("offers the other competition's match as Next once the picked one has nothing here, with no switch rows", async () => {
    const c = await mountCourt([
      row('m1', 'completed', '09:01', { winner: side('m1-a', 'Aka m1') }),
      row('m2', 'scheduled', '09:02', league),
      row('m3', 'scheduled', '09:03', league),
    ]);
    await c.pick('c1');
    expect(c.upNext()).toContain('Shiro m2');
    expect(c.fromLine()).toContain('From League.');
    expect(c.utils.queryByTestId('shiaijo-nudge'), 'the switch rows are gone').toBeNull();
    expect(c.alsoLine(), 'League is in the queue, so the line names nobody').toBeNull();
  });

  it("lists the other competition's waiting matches in Upcoming while the picked one still has work", async () => {
    const c = await mountCourt([
      row('m1', 'scheduled', '09:01'),
      row('m2', 'scheduled', '09:02', league),
      row('m3', 'scheduled', '09:03', league),
    ]);
    await c.pick('c1');
    expect(c.upNext()).toContain('Shiro m1');
    const upcoming = [...c.utils.container.querySelectorAll('.shiaijo-group .shiaijo-qrow')].map((r) => r.textContent);
    expect(upcoming.some((t) => t.includes('Shiro m2'))).toBe(true);
    expect(upcoming.some((t) => t.includes('Shiro m3'))).toBe(true);
    expect(c.alsoLine()).toBeNull();
  });

  // Stage 6 review 2, F4: the bout this console just started (its start still
  // out) is the picked competition's live bout, not a waiting match.
  it('takes the bout this console just started out of Next, which moves on to the other competition', async () => {
    const pendingStart = vi.fn().mockResolvedValue({ applied: true, pending: true, key: 'k', settled: new Promise(() => {}) });
    const c = await mountCourt([
      row('m1', 'scheduled', '09:01', { modifiedAt: 100 }),
      row('m2', 'scheduled', '09:02', league),
    ], pendingStart);
    await c.pick('c1');
    const start = [...c.utils.container.querySelector('.shiaijo-upnext__card').querySelectorAll('button')].find((b) => /start match/i.test(b.textContent));
    await act(async () => { start.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(probe.props && probe.props.match.id, 'the editor runs the started bout').toBe('m1');
    expect(c.upNext()).toContain('Shiro m2');
    expect(c.upNext()).not.toContain('Shiro m1');
  });

  // Stage 6 review 7 (minor 18): the bout this console just started is never
  // counted as waiting, whichever competition the console shows.
  it("never counts the bout this console just started among the waiting matches", async () => {
    const pendingStart = vi.fn().mockResolvedValue({ applied: true, pending: true, key: 'k', settled: new Promise(() => {}) });
    const c = await mountCourt([
      row('m1', 'scheduled', '09:01', { modifiedAt: 100 }),
      row('m2', 'scheduled', '09:02', league),
    ], pendingStart);
    await c.pick('c1');
    const start = [...c.utils.container.querySelector('.shiaijo-upnext__card').querySelectorAll('button')].find((b) => /start match/i.test(b.textContent));
    await act(async () => { start.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await c.pick('c2');
    const queue = c.utils.container.querySelector('#shiaijo-queue').textContent;
    expect(queue, 'Cup has nothing waiting: its one match is the live bout').not.toContain('Shiro m1');
    expect(c.alsoLine()).toBeNull();
  });
});

describe('the "Another bout is running" alert on a shared court (bc-shcr)', () => {
  it('lists every running bout beyond the first, with its competition', async () => {
    const c = await mountCourt([
      row('m1', 'running', '09:01'),
      row('m2', 'running', '09:02', league),
      row('m3', 'running', '09:03', league),
    ]);
    const alert = c.utils.container.querySelector('.shiaijo-also-running');
    expect(alert, 'two bouts running on one court is flagged').toBeTruthy();
    expect(alert.querySelector('.shiaijo-also-running__title').textContent).toBe('Another bout is running on Shiaijo A');
    const items = [...alert.querySelectorAll('.shiaijo-also-running__list li')].map((li) => li.textContent);
    expect(items).toEqual(['Shiro m2 vs Aka m2 · League', 'Shiro m3 vs Aka m3 · League']);
  });

  it('is not shown while only one bout runs on the court', async () => {
    const c = await mountCourt([
      row('m1', 'running', '09:01'),
      row('m2', 'scheduled', '09:02', league),
    ]);
    expect(c.utils.container.querySelector('.shiaijo-also-running')).toBeNull();
  });
});

describe('the automatic advance never crosses competitions on a shared court (bc-shcr, FR15)', () => {
  // League's m2 is the court's Next (scheduled EARLIER than Cup's m3): the
  // advance must not start the other competition's match, nor skip the Next
  // card to start Cup's later one. The Finish there finishes only.
  const sharedQueue = () => [
    row('m1', 'running', '09:01'),
    row('m2', 'scheduled', '09:02', league),
    row('m3', 'scheduled', '09:03'),
  ];

  it("Finish finishes only while the court's Next is another competition's", async () => {
    const onEditScore = vi.fn().mockImplementation((_cid, _mid, patch) =>
      Promise.resolve({ applied: true, status: patch && patch.status }));
    const c = await mountCourt(sharedQueue(), onEditScore);
    expect(probe.props.match?.id).toBe('m1');
    expect(probe.props.startsNext, 'the button reads plain Finish').toBe(false);
    expect(c.utils.getByTestId('shiaijo-finish-note').textContent).toBe('Next is from League. Start it from the Next card.');
    await act(async () => {
      await probe.props.onSubmitAndNext({ status: 'completed', winner: 'Aka m1' });
    });
    expect(c.onEditScore).toHaveBeenCalledTimes(1);
    expect(c.onEditScore.mock.calls[0].slice(0, 2), 'the finish').toEqual(['c1', 'm1']);
  });

  it('starts nothing after a withdrawal while Next is another competition\'s', async () => {
    const c = await mountCourt(sharedQueue());
    expect(probe.props.match?.id).toBe('m1');
    await act(async () => {
      await probe.props.onAfterDecision({
        id: 'm1', sideA: 'Aka m1', sideB: 'Shiro m1', sideAId: 'm1-a', sideBId: 'm1-b',
        winner: 'Shiro m1', winnerId: 'm1-b', status: 'completed', decision: 'kiken-voluntary', decisionBy: 'aka',
      });
    });
    expect(c.onEditScore).not.toHaveBeenCalled();
  });

  it("the start after a no-show starts the court's Next when it is the scored competition's", async () => {
    const c = await mountCourt([
      row('m1', 'running', '09:01'),
      row('m3', 'scheduled', '09:02'),
      row('m2', 'scheduled', '09:03', league),
    ]);
    await act(async () => {
      await probe.props.onAfterDecision({
        id: 'm1', sideA: 'Aka m1', sideB: 'Shiro m1', sideAId: 'm1-a', sideBId: 'm1-b',
        winner: 'Aka m1', winnerId: 'm1-a', status: 'completed', decision: 'fusenpai', decisionBy: 'shiro',
      });
    });
    expect(c.onEditScore).toHaveBeenCalledTimes(1);
    expect(c.onEditScore.mock.calls[0].slice(0, 2)).toEqual(['c1', 'm3']);
  });
});
