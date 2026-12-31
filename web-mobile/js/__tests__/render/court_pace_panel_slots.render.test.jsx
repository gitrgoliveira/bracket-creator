// The organiser's Court pace panel reads each match's slot from its
// competition (slotMinutes), as the public screens do, so both show the same
// drift; the page's "Time per match" is only the fallback. It counts the
// tournament's pauses, as they do.
import React from 'react';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { CourtPacePanel } from '../../admin_schedule_pacing.jsx';
import { installWindowStubs } from '../helpers/stub_globals.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 9, 29, 9, 15, 0));
  globalThis.React = React;
  window.React = React;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const finishedAt = new Date(2026, 9, 29, 9, 20, 0).getTime();
const poolMatches = [
  { id: 'm1', court: 'A', status: 'completed', scheduledAt: '09:00', modifiedAt: finishedAt },
  { id: 'm2', court: 'A', status: 'scheduled', scheduledAt: '09:10' },
];
// The panel's own counts come from byCourt; drift and the next bout from the
// competitions, as on the public screens.
const byCourt = {
  A: poolMatches.map((m) => ({ ...m, compId: 'c1' })),
};

function openPanel(props) {
  const view = render(<CourtPacePanel byCourt={byCourt} safeMatchDuration={12} {...props} />);
  fireEvent.click(view.getByText('Court pace'));
  return view;
}

describe('CourtPacePanel slots', () => {
  it('measures drift with the competition slot, not the page time per match', () => {
    const view = openPanel({ competitions: [{ id: 'c1', slotMinutes: 10, poolMatches }] });
    expect(view.container.textContent).toContain('10m behind');
  });

  it('falls back to the page time per match for a competition with no slot', () => {
    const view = openPanel({ competitions: [{ id: 'c1', poolMatches }] });
    // 09:00 + 12 minutes runs past the 09:10 bout: the finish at 09:20 is 8 past it.
    expect(view.container.textContent).toContain('8m behind');
  });

  it('says On track in the green that reads on the pale card', () => {
    const view = openPanel({ competitions: [{ id: 'c1', slotMinutes: 10, poolMatches: [
      { ...poolMatches[0], modifiedAt: new Date(2026, 9, 29, 9, 8, 0).getTime() },
      { ...poolMatches[1], scheduledAt: '09:15' },
    ] }] });
    expect(view.getByText('On track').style.color).toBe('var(--ok-strong)');
  });

  it('a knockout bout is projected with the knockout slot, as the public screens do', () => {
    const view = openPanel({
      competitions: [{
        id: 'c1', slotMinutes: 12, knockoutSlotMinutes: 10, poolMatches: [],
        bracket: { rounds: [[poolMatches[0], { ...poolMatches[1], id: 'k2' }]] },
      }],
    });
    expect(view.container.textContent).toContain('10m behind');
  });

  it('reads today only: another day\'s waiting bout on the court does not set today\'s drift', () => {
    const today = { id: 'c1', date: '29-10-2026', slotMinutes: 10, poolMatches: [{ id: 't1', court: 'A', status: 'scheduled', scheduledAt: '09:10' }] };
    const tomorrow = { id: 'c2', date: '30-10-2026', slotMinutes: 10, poolMatches: [{ id: 'n1', court: 'A', status: 'scheduled', scheduledAt: '08:00' }] };
    const view = render(
      <CourtPacePanel
        byCourt={{ A: [{ ...tomorrow.poolMatches[0], compId: 'c2' }, { ...today.poolMatches[0], compId: 'c1' }] }}
        safeMatchDuration={3}
        competitions={[tomorrow, today]}
      />,
    );
    fireEvent.click(view.getByText('Court pace'));
    // Idle since 09:10 at 09:15: 5 minutes behind, never the 75 the 08:00 bout of the next day would give.
    expect(view.container.textContent).toContain('5m behind');
    expect(view.container.textContent).toContain('Next ~09:15');
  });
});

describe('Court pace on the Tournament schedule page', () => {
  let restoreGlobals;
  let AdminSchedulePage;
  beforeAll(async () => {
    const none = () => null;
    restoreGlobals = installWindowStubs({
      AdminTopbar: none, Breadcrumbs: none, CourtPicker: none, StableInput: none, PlayerMultiFilter: none,
      pluralize: (n, a, b) => `${n} ${n === 1 ? a : b}`,
      hasBothSides: () => true,
      applyFilters: (list) => list,
      matchHighlightedBy: () => false,
      matchScoreStr: () => '',
      tournamentMatches: (t) => t.competitions.flatMap((c) => c.poolMatches.map((m) => ({ ...m, compId: c.id, compName: c.name }))),
    });
    ({ AdminSchedulePage } = await import('../../admin_schedule_page.jsx'));
  });
  afterAll(() => restoreGlobals());

  it("counts the tournament's pauses, and a changed pause moves the time without a reload", () => {
    vi.setSystemTime(new Date(2026, 9, 29, 12, 30, 0));
    const day = '29-10-2026';
    const sides = { sideA: { id: 'p1', name: 'Yamada' }, sideB: { id: 'p2', name: 'Tanaka' } };
    const page = (length) => (
      <AdminSchedulePage
        tournament={{
          name: 'T', date: day, durationDays: 1, courts: ['A'],
          pauses: [{ name: 'Lunch', start: '12:00', length, day: 0 }],
          competitions: [{
            id: 'c1', name: 'Open', date: day, slotMinutes: 10,
            poolMatches: [
              { ...sides, id: 'm1', court: 'A', status: 'completed', scheduledAt: '11:50', modifiedAt: new Date(2026, 9, 29, 12, 20, 0).getTime() },
              { ...sides, id: 'm2', court: 'A', status: 'scheduled', scheduledAt: '13:00' },
            ],
          }],
        }}
        onBack={vi.fn()} onMoveCourt={vi.fn()} onLogout={vi.fn()} onViewerMode={vi.fn()} password=""
      />
    );
    const view = render(page('1h30m'));
    fireEvent.click(view.getByText('Court pace'));
    const panel = () => view.getByTestId('court-pace-panel').textContent;
    // Lunch is expected from 12:20, when the morning finished, to 13:50.
    expect(panel()).toContain('Next ~13:50');
    expect(panel()).toContain('50m behind');

    view.rerender(page('2h'));
    expect(panel()).toContain('Next ~14:20');
    expect(panel()).toContain('80m behind');
  });
});
