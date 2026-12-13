// bc-dclk FR7 and FR4 on the organiser page: the "Court address" button heads
// the page-head row (with the qr-code icon) and opens the Court address
// dialog, in launch mode and in `mobile-app` alike, with or without
// competitions; the "Open another tournament" tile (and, on an empty
// tournament, its button in the empty state's row) shows only to the computer
// running a launch, names the open folder, and goes back to the folder page.
// Mounts the REAL AdminDashboard; only the reads and the event stream are
// stubbed.
import React from 'react';
import { render, act, cleanup, screen, fireEvent, within } from '@testing-library/react';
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
  global.fetch = vi.fn(async (url) => {
    if (url === '/api/network/addresses') {
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ port: 8080, localhostOnly: false, addresses: [{ ip: '192.168.1.23', url: 'http://192.168.1.23:8080', interface: 'en0' }] }) };
    }
    return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
  });
});

afterAll(() => {
  global.fetch = realFetch;
  restoreGlobals();
});

beforeEach(() => cleanup());

const COMP = { id: 'c1', name: 'Mudansha', status: 'setup', format: 'mixed', kind: 'individual', courts: ['A'], players: [] };
const LAUNCH_HERE = { scheduleEnabled: false, launch: { folderOpen: true, canChooseFolder: true, folder: '/Users/sensei/Documents/Bracket Creator/Spring Taikai' } };

async function mount({ comps = [COMP], authConfig = { scheduleEnabled: false }, onOpenAnotherTournament = vi.fn() } = {}) {
  const t = { name: 'Spring Taikai', courts: ['A'], competitions: comps };
  await act(async () => {
    render(
      <AdminDashboard
        tournament={t}
        password="pw"
        authConfig={authConfig}
        showToast={vi.fn()}
        onOpenAnotherTournament={onOpenAnotherTournament}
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
  return { onOpenAnotherTournament };
}

const actionsRow = () => document.querySelector('.page-head__actions');

describe('the Court address button', () => {
  it('is first in the page-head row, with the qr-code icon', async () => {
    await mount();
    const first = actionsRow().querySelector('button');
    expect(first.textContent).toBe('Court address');
    expect(first.querySelector('svg').getAttribute('data-icon')).toBe('qr-code');
    expect(first.getAttribute('aria-haspopup')).toBe('dialog');
  });

  it('opens the Court address dialog, which reads the addresses', async () => {
    await mount();
    await act(async () => { fireEvent.click(within(actionsRow()).getByRole('button', { name: 'Court address' })); });
    const d = screen.getByRole('dialog', { name: 'Court address' });
    expect(within(d).getByTestId('share-link-url').textContent).toBe('http://192.168.1.23:8080');
    await act(async () => { fireEvent.click(within(d).getAllByRole('button', { name: 'Close' }).find((b) => b.textContent === 'Close')); });
    expect(screen.queryByRole('dialog', { name: 'Court address' })).toBeNull();
  });

  it('is there and enabled on a tournament with no competitions yet', async () => {
    await mount({ comps: [] });
    const btn = within(actionsRow()).getByRole('button', { name: 'Court address' });
    expect(btn).not.toBeDisabled();
  });
});

describe('the Open another tournament tile', () => {
  it('is not drawn outside launch mode (a mobile-app page)', async () => {
    await mount();
    expect(screen.queryByText('Open another tournament')).toBeNull();
  });

  it('is not drawn for a hall device of a launch', async () => {
    await mount({ authConfig: { launch: { folderOpen: true, canChooseFolder: false } } });
    expect(screen.queryByText('Open another tournament')).toBeNull();
  });

  it('on the computer running a launch: names the open folder and goes back to the folder page', async () => {
    const { onOpenAnotherTournament } = await mount({ authConfig: LAUNCH_HERE });
    const tile = screen.getByText('Open another tournament').closest('button');
    expect(tile.classList.contains('tcard--add')).toBe(true);
    expect(tile.querySelector('svg').getAttribute('data-icon')).toBe('folder-open');
    expect(tile).toHaveTextContent('Now open: /Users/sensei/Documents/Bracket Creator/Spring Taikai');
    await act(async () => { fireEvent.click(tile); });
    expect(onOpenAnotherTournament).toHaveBeenCalledTimes(1);
  });

  it('on an empty tournament it is a button in the empty state row', async () => {
    const { onOpenAnotherTournament } = await mount({ comps: [], authConfig: LAUNCH_HERE });
    const row = document.querySelector('.empty__cta');
    const btn = within(row).getByRole('button', { name: 'Open another tournament' });
    await act(async () => { fireEvent.click(btn); });
    expect(onOpenAnotherTournament).toHaveBeenCalledTimes(1);
  });
});
