// bc-dclk T20 on the organiser page: where no tray icon can show, the
// computer running a launch gets the Stop button at the foot of the
// dashboard, read from the launcher's own state route (answered to that
// computer alone); a copy with a tray icon, a hall device and a `mobile-app`
// page never ask and draw nothing. Mounts the REAL AdminDashboard; only the
// reads and the event stream are stubbed.
import React from 'react';
import { render, act, cleanup, screen } from '@testing-library/react';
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
let launcherState;
const launcherCalls = [];

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../qr.jsx');
  await import('../../admin_helpers.jsx');
  await import('../../admin_shell.jsx');
  AdminDashboard = window.AdminDashboard;
  realFetch = global.fetch;
  global.fetch = vi.fn(async (url, init) => {
    if (url === '/api/launcher/state') {
      launcherCalls.push(init && init.headers);
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => launcherState };
    }
    return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
  });
});

afterAll(() => {
  global.fetch = realFetch;
  restoreGlobals();
});

beforeEach(() => {
  cleanup();
  launcherCalls.length = 0;
  launcherState = { folderOpen: true, recent: [], stopOffered: true };
});

const COMP = { id: 'c1', name: 'Mudansha', status: 'setup', format: 'mixed', kind: 'individual', courts: ['A'], players: [] };
const LAUNCH_HERE = { scheduleEnabled: false, launch: { folderOpen: true, canChooseFolder: true, folder: '/Users/sensei/Documents/Bracket Creator/Spring Taikai' } };

async function mount({ comps = [COMP], authConfig = LAUNCH_HERE } = {}) {
  const t = { name: 'Spring Taikai', courts: ['A'], competitions: comps };
  await act(async () => {
    render(
      <AdminDashboard
        tournament={t}
        password="pw"
        authConfig={authConfig}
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
}

describe('the Stop button on the organiser page', () => {
  it('is drawn on the computer running a launch with no tray icon', async () => {
    await mount();
    expect(screen.getByRole('button', { name: 'Stop Bracket Creator' })).toBeInTheDocument();
    expect(launcherCalls).toHaveLength(1);
    expect(launcherCalls[0]['X-Bracket-Launcher']).toBe('1');
  });

  it('is drawn on an empty tournament too', async () => {
    await mount({ comps: [] });
    expect(screen.getByRole('button', { name: 'Stop Bracket Creator' })).toBeInTheDocument();
  });

  it('is not drawn where a tray icon shows', async () => {
    launcherState = { folderOpen: true, recent: [], stopOffered: false };
    await mount();
    expect(screen.queryByRole('button', { name: 'Stop Bracket Creator' })).toBeNull();
  });

  it('is not asked for by a hall device of a launch or a mobile-app page', async () => {
    await mount({ authConfig: { launch: { folderOpen: true, canChooseFolder: false } } });
    await mount({ authConfig: { scheduleEnabled: false } });
    expect(launcherCalls).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Stop Bracket Creator' })).toBeNull();
  });
});
