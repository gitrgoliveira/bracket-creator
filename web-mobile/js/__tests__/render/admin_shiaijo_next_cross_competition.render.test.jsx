import { act, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { setupShiaijoConsole, probe, mountCourt, courtSide } from '../helpers/shiaijo_console.js';
import { courtStages, withCourtQueuePositions } from '../../court_queue.jsx';
import { paceClockNow } from '../../court_pace.jsx';

setupShiaijoConsole();

// FR15: the court console shows Now (the match in the editor), Next (from the
// court-wide order, any competition) and the queue (every competition on the
// shiaijo, individual and team mixed, in court order). Shiaijo A runs two
// competitions that alternate: Men (individual, Pool I) and Teams (Pool D).

const DAY = '06-06-2026';
const men = { compId: 'men', compName: 'Men up to 2D', poolName: 'Pool I' };
const teams = { compId: 'teams', compName: 'Teams', poolName: 'Pool D', compKind: 'team', teamSize: 3 };

const row = (id, status, at, comp, over = {}) => ({
  id, status, phase: 'pool', court: 'A', scheduledAt: at, ...comp,
  sideA: courtSide(`${id}-a`, `Aka ${id}`), sideB: courtSide(`${id}-b`, `Shiro ${id}`),
  ...over,
});

const pendingRow = (id, at, comp, over = {}) => row(id, 'scheduled', at, comp, {
  phase: 'bracket',
  poolName: '',
  round: 'Final',
  sideA: courtSide('', 'Winner of r1-m0'),
  sideB: courtSide('', 'Winner of r1-m1'),
  ...over,
});

// The competitions the court feed answers: what the queue's day and the draw
// order are read from (courtQueueEntriesOf), and what the public board's
// window would carry for the same shiaijo.
const compsOf = (rows, dates = {}) => {
  const byComp = new Map();
  for (const r of rows) {
    if (!byComp.has(r.compId)) {
      byComp.set(r.compId, {
        id: r.compId, name: r.compName, status: 'running', date: dates[r.compId] || DAY,
        kind: r.compKind || 'individual', poolMatches: [],
      });
    }
    byComp.get(r.compId).poolMatches.push({ ...r });
  }
  return [...byComp.values()];
};

// The court: a Teams bout running, then Men, Teams, Men, Teams in court order.
const alternating = () => [
  row('t1', 'running', '13:06', teams),
  row('m2', 'scheduled', '13:33', men),
  row('t3', 'scheduled', '13:38', teams),
  row('m4', 'scheduled', '14:05', men),
  row('t5', 'scheduled', '14:10', teams),
];

const nextCard = (c) => c.utils.queryByTestId('shiaijo-next');
const picker = (c) => c.utils.container.querySelector('select[aria-label="Select competition to officiate"]');
const subgroupTitles = (c) => [...c.utils.container.querySelectorAll('.shiaijo-subgroup__title')].map((t) => t.textContent);

async function mountAlternating(rows = alternating(), opts = {}) {
  return mountCourt(rows, { comps: compsOf(rows, opts.dates), ...opts });
}

describe('Next comes from the court-wide order (FR15)', () => {
  it("is the court's next match of any competition, and says so when it is another competition's", async () => {
    const c = await mountAlternating();
    try {
      expect(picker(c).value, 'the console shows the running bout\'s competition').toBe('teams');
      const card = nextCard(c);
      expect(card.querySelector('.section-title').textContent).toBe('Next');
      expect(card.textContent).toContain('Shiro m2');
      expect(c.utils.getByTestId('shiaijo-next-other').textContent)
        .toBe('From Men up to 2D. Start match switches this console to that competition first.');
      // A team match carries Enter lineup; Men's individual Next does not.
      expect([...card.querySelectorAll('button')].some((b) => /lineup/i.test(b.textContent))).toBe(false);
    } finally { c.restore(); }
  });

  it("matches the public board's Next for the same shiaijo", async () => {
    const rows = alternating();
    const comps = compsOf(rows);
    // What the public home's board reads: the window's matches, each with
    // the queue position the server numbers per court and its day.
    const publicMatches = withCourtQueuePositions(comps)
      .flatMap((comp) => comp.poolMatches.map((m) => ({ ...m, compDate: comp.date })));
    const boardNext = courtStages(publicMatches, 'A').next;
    expect(boardNext.id).toBe('m2');
    const c = await mountCourt(rows, { comps });
    try {
      expect(nextCard(c).textContent).toContain(`Shiro ${boardNext.id}`);
      expect(nextCard(c).textContent).toContain(`Aka ${boardNext.id}`);
    } finally { c.restore(); }
  });

  it('skips a barred match, as the board does', async () => {
    const rows = alternating();
    // m2's Aka withdrew in an earlier match: m2 cannot be fought as scheduled.
    rows[1] = { ...rows[1], ineligibleSides: { a: 'kiken-voluntary' } };
    const c = await mountAlternating(rows);
    try {
      const publicMatches = withCourtQueuePositions(compsOf(rows))
        .flatMap((comp) => comp.poolMatches.map((m) => ({ ...m, compDate: comp.date })));
      const boardNext = courtStages(publicMatches, 'A').next;
      expect(boardNext.id).toBe('t3');
      expect(nextCard(c).textContent).toContain('Shiro t3');
    } finally { c.restore(); }
  });

  it('carries no "From" line when Next belongs to the competition the console shows', async () => {
    const rows = [
      row('t1', 'running', '13:06', teams),
      row('t3', 'scheduled', '13:10', teams),
      row('m4', 'scheduled', '14:05', men),
    ];
    const c = await mountAlternating(rows);
    try {
      expect(nextCard(c).textContent).toContain('Shiro t3');
      expect(c.utils.queryByTestId('shiaijo-next-other')).toBeNull();
      expect([...nextCard(c).querySelectorAll('button')].some((b) => /enter lineup/i.test(b.textContent)), 'a team Next carries Enter lineup').toBe(true);
    } finally { c.restore(); }
  });

  it('hides Move down on the Next card when a barred match ahead leaves Next last in the queue', async () => {
    const rows = [
      row('m1', 'scheduled', '13:00', men, { ineligibleSides: { a: 'kiken-voluntary' } }),
      row('m2', 'scheduled', '13:10', men),
    ];
    const c = await mountAlternating(rows);
    try {
      const card = nextCard(c);
      expect(card.textContent).toContain('Shiro m2');
      expect(within(card).queryByRole('button', { name: 'Move down' })).toBeNull();
    } finally { c.restore(); }
  });

  it('shows Move down on the Next card when another waiting match follows it in the queue', async () => {
    const rows = [
      row('m1', 'scheduled', '13:00', men, { ineligibleSides: { a: 'kiken-voluntary' } }),
      row('m2', 'scheduled', '13:10', men),
      row('m3', 'scheduled', '13:20', men),
    ];
    const c = await mountAlternating(rows);
    try {
      const card = nextCard(c);
      expect(card.textContent).toContain('Shiro m2');
      expect(within(card).getByRole('button', { name: 'Move down' })).toBeTruthy();
    } finally { c.restore(); }
  });

  it('prefers today over an earlier-day leftover waiting match, while keeping the leftover in the queue', async () => {
    const today = paceClockNow().today;
    const rows = [
      row('m1', 'scheduled', '09:00', men),
      row('t1', 'scheduled', '10:00', teams),
      row('t2', 'scheduled', '10:15', teams),
    ];
    const c = await mountAlternating(rows, { dates: { men: '01-01-2020', teams: today } });
    try {
      expect(nextCard(c).textContent).toContain('Shiro t1');
      const upcoming = [...c.utils.container.querySelectorAll('.shiaijo-group .shiaijo-qrow')];
      expect(upcoming.some((r) => r.textContent.includes('Shiro m1'))).toBe(true);
      expect(upcoming.some((r) => r.textContent.includes('Shiro t2'))).toBe(true);
      expect(c.utils.queryByTestId('shiaijo-also')).toBeNull();
    } finally { c.restore(); }
  });
});

// Move up and Move down reorder the court-wide queue by swapping the two
// matches' times, which moves nothing when they share a time or sit on
// different days: the console says so and sends nothing, never "Moved".
describe('Move up and Move down over the court-wide queue', () => {
  const upcomingRow = (c, name) => [...c.utils.container.querySelectorAll('.shiaijo-group .shiaijo-qrow')]
    .find((r) => r.textContent.includes(name));
  const tap = async (c, name, label) => {
    window.API.updateMatchTime.mockClear();
    await act(async () => { within(upcomingRow(c, name)).getByRole('button', { name: label }).click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };

  it("swaps the times with another competition's match above when the times differ", async () => {
    const rows = [
      row('m1', 'scheduled', '13:00', men),
      row('m2', 'scheduled', '13:30', men),
      row('t3', 'scheduled', '13:40', teams),
    ];
    const c = await mountAlternating(rows);
    try {
      await tap(c, 'Shiro t3', 'Move up');
      expect(window.API.updateMatchTime.mock.calls.map((call) => call.slice(0, 3))).toEqual([
        ['teams', 't3', '13:30'], ['men', 'm2', '13:40'],
      ]);
      expect(c.showToast).toHaveBeenLastCalledWith('Moved Shiro t3 earlier in the queue');
    } finally { c.restore(); }
  });

  it('sends nothing and says why when the match above has the same time', async () => {
    const rows = [
      row('m1', 'scheduled', '13:00', men),
      row('m2', 'scheduled', '13:30', men),
      row('t3', 'scheduled', '13:30', teams),
    ];
    const c = await mountAlternating(rows);
    try {
      await tap(c, 'Shiro t3', 'Move up');
      expect(window.API.updateMatchTime).not.toHaveBeenCalled();
      expect(c.showToast).toHaveBeenLastCalledWith(
        'Shiro t3 cannot move earlier here: it has the same time as the match above it. Change its time on the Schedule page.', 'error');
    } finally { c.restore(); }
  });

  it("sends nothing and says why when the match below is on another day", async () => {
    const today = paceClockNow().today;
    const rows = [
      row('m1', 'scheduled', '09:00', men),
      row('t1', 'scheduled', '10:00', teams),
      row('t2', 'scheduled', '10:15', teams),
    ];
    const c = await mountAlternating(rows, { dates: { men: '01-01-2020', teams: today } });
    try {
      await tap(c, 'Shiro m1', 'Move down');
      expect(window.API.updateMatchTime).not.toHaveBeenCalled();
      expect(c.showToast).toHaveBeenLastCalledWith(
        'Shiro m1 cannot move later here: the match below it is on another day. Change its time on the Schedule page.', 'error');
    } finally { c.restore(); }
  });
});

describe('Start match on another competition switches the console first (FR15)', () => {
  it('switches to the Next match\'s competition and starts it', async () => {
    const rows = [
      row('m2', 'scheduled', '13:33', men),
      row('t3', 'scheduled', '13:38', teams),
    ];
    const onEditScore = vi.fn().mockResolvedValue({ status: 'running' });
    const c = await mountAlternating(rows, { onEditScore });
    try {
      await act(async () => { fireEvent.change(picker(c), { target: { value: 'teams' } }); });
      expect(picker(c).value).toBe('teams');
      expect(c.utils.getByTestId('shiaijo-next-other').textContent).toContain('From Men up to 2D.');
      const start = [...nextCard(c).querySelectorAll('button')].find((b) => /start match/i.test(b.textContent));
      await act(async () => { start.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(picker(c).value, 'the console switched first').toBe('men');
      expect(onEditScore).toHaveBeenCalled();
      expect(onEditScore.mock.calls[0].slice(0, 2)).toEqual(['men', 'm2']);
    } finally { c.restore(); }
  });

  it("an Upcoming row of another competition switches too", async () => {
    const rows = [
      row('m2', 'scheduled', '13:33', men),
      row('t3', 'scheduled', '13:38', teams),
      row('m4', 'scheduled', '14:05', men),
    ];
    const onEditScore = vi.fn().mockResolvedValue({ status: 'running' });
    const c = await mountAlternating(rows, { onEditScore });
    try {
      expect(picker(c).value).toBe('men');
      const teamRow = [...c.utils.container.querySelectorAll('.shiaijo-qrow')].find((r) => r.textContent.includes('Shiro t3'));
      const start = [...teamRow.querySelectorAll('button')].find((b) => /start match/i.test(b.textContent));
      await act(async () => { start.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
      expect(picker(c).value).toBe('teams');
      expect(onEditScore.mock.calls[0].slice(0, 2)).toEqual(['teams', 't3']);
    } finally { c.restore(); }
  });
});

describe('the queue lists the whole shiaijo (FR15)', () => {
  it('mixes the competitions in court order, each run titled with its competition and pool', async () => {
    const c = await mountAlternating();
    try {
      // Next is m2; Upcoming holds the rest of the court in order.
      expect(subgroupTitles(c)).toEqual(['Teams · Pool D', 'Men up to 2D · Pool I', 'Teams · Pool D']);
      const rows = [...c.utils.container.querySelectorAll('.shiaijo-group .shiaijo-qrow')];
      expect(rows.map((r) => (r.textContent.match(/Shiro ([a-z]\d)/) || [])[1])).toEqual(['t3', 'm4', 't5']);
      // Lineup only on team rows.
      const hasLineup = (r) => [...r.querySelectorAll('button')].some((b) => b.textContent === 'Lineup');
      expect(rows.map(hasLineup)).toEqual([true, false, true]);
    } finally { c.restore(); }
  });

  it('names only the competitions the queue does not list in one quiet line', async () => {
    const rows = [
      ...alternating(),
      row('w1', 'scheduled', '09:00', { compId: 'women', compName: 'Women up to 2D', poolName: 'Pool A' }),
      row('w2', 'scheduled', '09:05', { compId: 'women', compName: 'Women up to 2D', poolName: 'Pool A' }),
    ];
    // Women fight on Shiaijo A the next day: the queue lists today only.
    const c = await mountAlternating(rows, { dates: { women: '07-06-2026' } });
    try {
      const line = c.utils.getByTestId('shiaijo-also');
      expect(line.textContent).toBe('Also waiting here: 2 Women up to 2D matches.');
      expect(line.querySelector('button'), 'text only, no switch').toBeNull();
      expect(c.utils.queryByTestId('shiaijo-nudge')).toBeNull();
    } finally { c.restore(); }
  });

  it('keeps a next-day pending knockout bout out of Later and counts it in Also waiting here', async () => {
    const rows = [
      ...alternating(),
      pendingRow('m-final', '15:00', men),
      pendingRow('w-final', '15:00', { compId: 'women', compName: 'Women up to 2D' }, {
        sideA: courtSide('', 'Winner of r2-m0'),
        sideB: courtSide('', 'Winner of r2-m1'),
      }),
    ];
    const c = await mountAlternating(rows, { dates: { women: '07-06-2026' } });
    try {
      const later = c.utils.container.querySelector('.shiaijo-pending');
      expect(later).toBeTruthy();
      expect(later.querySelector('.shiaijo-count').textContent).toBe('1');
      expect(later.textContent).toContain('Winner of r1-m0');
      expect(later.textContent).toContain('Winner of r1-m1');
      expect(later.textContent).not.toContain('Winner of r2-m0');
      expect(later.textContent).not.toContain('Women up to 2D');
      expect(c.utils.getByTestId('shiaijo-also').textContent).toBe('Also waiting here: 1 Women up to 2D match.');
    } finally { c.restore(); }
  });

  it('lists the first day under Later when a court has only pending knockout bouts', async () => {
    const rows = [
      pendingRow('m-final', '15:00', men),
      pendingRow('w-final', '15:00', { compId: 'women', compName: 'Women up to 2D' }, {
        sideA: courtSide('', 'Winner of r2-m0'),
        sideB: courtSide('', 'Winner of r2-m1'),
      }),
    ];
    const c = await mountAlternating(rows, { dates: { women: '07-06-2026' } });
    try {
      const later = c.utils.container.querySelector('.shiaijo-pending');
      expect(later).toBeTruthy();
      expect(later.querySelector('.shiaijo-count').textContent).toBe('1');
      expect(later.textContent).toContain('Winner of r1-m0');
      expect(later.textContent).not.toContain('Winner of r2-m0');
      expect(c.utils.getByTestId('shiaijo-also').textContent).toBe('Also waiting here: 1 Women up to 2D match.');
    } finally { c.restore(); }
  });

  it('shows no line while every competition waiting here is in the queue', async () => {
    const c = await mountAlternating();
    try {
      expect(c.utils.queryByTestId('shiaijo-also')).toBeNull();
    } finally { c.restore(); }
  });
});

describe('Completed is court-wide, like Next and the queue (FR15)', () => {
  it('lists the finished matches of every competition on the shiaijo, not only the one the console shows', async () => {
    const rows = [
      row('m0', 'completed', '12:30', men, { winner: 'Aka m0' }),
      row('t0', 'completed', '12:40', teams, { winner: 'Aka t0' }),
      row('t1', 'running', '13:06', teams),
      row('m2', 'scheduled', '13:33', men),
    ];
    const c = await mountAlternating(rows);
    try {
      expect(picker(c).value).toBe('teams');
      const done = c.utils.container.querySelector('.shiaijo-completed');
      expect(done.querySelector('.shiaijo-count').textContent).toBe('2');
      expect(done.textContent).toContain('Shiro m0');
      expect(done.textContent).toContain('Shiro t0');
    } finally { c.restore(); }
  });
});

describe('Now, and the plain Finish while Next is another competition\'s (FR15)', () => {
  it('marks the officiated match Now', async () => {
    const c = await mountAlternating();
    try {
      expect(c.editorMatch()).toBe('t1');
      expect(c.utils.getByTestId('shiaijo-now').textContent).toBe('Now');
    } finally { c.restore(); }
  });

  it('finishes only, and points at the Next card, while Next is another competition\'s', async () => {
    const onEditScore = vi.fn().mockImplementation((_c, _m, patch) => Promise.resolve({ applied: true, status: patch && patch.status }));
    const c = await mountAlternating(alternating(), { onEditScore });
    try {
      expect(probe.props.startsNext, 'the button reads plain Finish').toBe(false);
      expect(c.utils.getByTestId('shiaijo-finish-note').textContent)
        .toBe('Next is from Men up to 2D. Start it from the Next card.');
      await act(async () => { await probe.props.onSubmitAndNext({ status: 'completed', winner: 'Aka t1' }); });
      expect(onEditScore).toHaveBeenCalledTimes(1);
      expect(onEditScore.mock.calls[0].slice(0, 2), 'the finish, and no start').toEqual(['teams', 't1']);
    } finally { c.restore(); }
  });

  it("starts the Next card's match when it is the finished match's own competition", async () => {
    const onEditScore = vi.fn().mockImplementation((_c, _m, patch) => Promise.resolve({ applied: true, status: patch && patch.status }));
    const rows = [
      row('t1', 'running', '13:06', teams),
      row('t3', 'scheduled', '13:10', teams),
      row('m4', 'scheduled', '14:05', men),
    ];
    const c = await mountAlternating(rows, { onEditScore });
    try {
      expect(probe.props.startsNext).toBe(true);
      expect(c.utils.queryByTestId('shiaijo-finish-note')).toBeNull();
      await act(async () => { await probe.props.onSubmitAndNext({ status: 'completed', winner: 'Aka t1' }); });
      expect(onEditScore).toHaveBeenCalledTimes(2);
      expect(onEditScore.mock.calls[1].slice(0, 2)).toEqual(['teams', 't3']);
    } finally { c.restore(); }
  });

  it('starts nothing after a decision while Next is another competition\'s', async () => {
    const onEditScore = vi.fn().mockResolvedValue({ status: 'running' });
    const c = await mountAlternating(alternating(), { onEditScore });
    try {
      await act(async () => {
        await probe.props.onAfterDecision({
          id: 't1', sideA: 'Aka t1', sideB: 'Shiro t1', sideAId: 't1-a', sideBId: 't1-b',
          winner: 'Shiro t1', winnerId: 't1-b', status: 'completed', decision: 'fusenpai', decisionBy: 'aka',
        });
      });
      expect(onEditScore).not.toHaveBeenCalled();
    } finally { c.restore(); }
  });
});
