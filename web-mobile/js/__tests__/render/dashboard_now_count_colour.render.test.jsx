// Running state is navy (--accent) everywhere; red means Aka or a problem. The
// Now count of running matches on the dashboard's stat strip and on a
// competition card is drawn in the accent colour (the Overview page's is pinned
// in admin_competition.render.test.jsx). Mounts the REAL AdminDashboard.
import React from 'react';
import { render, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

const STUBBED_GLOBALS = {
  competitionKindLabel: () => 'Individual',
  linkBase: () => 'http://localhost',
  API: {
    fetchTournament: vi.fn().mockResolvedValue(null),
    fetchCompetitions: vi.fn().mockResolvedValue([]),
    subscribeToEvents: vi.fn(() => () => {}),
    onOutboxChange: vi.fn(() => () => {}),
    unsentWrites: vi.fn(() => []),
  },
};

let restoreGlobals;
let AdminDashboard;
let realFetch;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../qr.jsx');
  await import('../../admin_helpers.jsx');
  await import('../../admin_shell.jsx');
  AdminDashboard = window.AdminDashboard;
  realFetch = global.fetch;
  global.fetch = vi.fn(async () => ({ ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) }));
});

afterAll(() => {
  global.fetch = realFetch;
  restoreGlobals();
});

beforeEach(cleanup);

const comp = (matchStatus) => ({
  id: 'c1',
  name: 'Mudansha',
  status: 'knockout',
  format: 'knockout',
  kind: 'individual',
  courts: ['A'],
  players: [{ id: 'p1', name: 'Alice' }, { id: 'p2', name: 'Bob' }],
  bracket: { rounds: [[{ sideA: { id: 'p1', name: 'Alice' }, sideB: { id: 'p2', name: 'Bob' }, status: matchStatus }]] },
});

async function mount(c) {
  const t = { name: 'Spring Taikai', courts: ['A'], competitions: [c] };
  let result;
  await act(async () => {
    result = render(
      <AdminDashboard
        tournament={t}
        password="pw"
        authConfig={{ scheduleEnabled: false }}
        showToast={vi.fn()}
        onOpenCompetition={vi.fn()}
        onCreateCompetition={vi.fn()}
        onEditTournament={vi.fn()}
        onAnnounce={vi.fn()}
        onOpenScoreEditor={vi.fn()}
        onOpenImport={vi.fn()}
        onOpenBackup={vi.fn()}
        onOpenPosters={vi.fn()}
        onStartAll={vi.fn()}
        onStartCompetition={vi.fn()}
        onSetDrawVisibility={vi.fn()}
        onLogout={vi.fn()}
        onViewerMode={vi.fn()}
        onUpdate={vi.fn()}
      />
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return result;
}

const nowValue = (scope) =>
  Array.from(scope.querySelectorAll('.stat-box, .tcard__stat'))
    .find((b) => b.querySelector('.l').textContent === 'Now')
    .querySelector('.v');

describe('the Now count of running matches', () => {
  it('is drawn in the accent colour on the dashboard stat strip', async () => {
    const { container } = await mount(comp('running'));
    const v = nowValue(container.querySelector('.stats-strip'));
    expect(v.textContent).toBe('1');
    expect(v.style.color).toBe('var(--accent)');
  });

  it('is drawn in the accent colour on a competition card', async () => {
    const { container } = await mount(comp('running'));
    const v = nowValue(container.querySelector('.tcard__stats'));
    expect(v.textContent).toBe('1');
    expect(v.style.color).toBe('var(--accent)');
  });
});
