// A screen of the admin app opens at its top. The page kept the scroll position
// of the screen before it, so saving Edit details returned to a dashboard
// scrolled past the warning the save had just raised.
import React from 'react';
import { render, cleanup, act } from '@testing-library/react';
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

const STUBBED_GLOBALS = {
  AdminDashboard: () => <div data-testid="dashboard-probe" />,
  AdminEditTournament: () => <div data-testid="edit-probe" />,
  AdminCompetition: () => <div />,
  AdminShiaijoPage: () => <div />,
  AdminTopbar: () => <div />,
  Breadcrumbs: () => <div />,
  isNonPublicOrigin: () => false,
  API: {
    subscribeToEvents: vi.fn(() => () => {}),
    fetchCompetitions: vi.fn().mockResolvedValue([]),
    fetchCompetitionDetails: vi.fn(() => new Promise(() => {})),
    CHECK_IN_WRITE_KINDS: Object.freeze(['checkin', 'checkin-bulk']),
    queuedWritesOf: () => 0,
    queuedCheckInsWere: () => new Map(),
    heldWrites: () => [],
  },
};

let restoreGlobals;
let AdminApp;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin.jsx');
  AdminApp = window.AdminApp;
});
afterAll(() => restoreGlobals());
beforeEach(() => { window.scrollTo.mockClear(); });
afterEach(() => cleanup());

const props = () => ({
  tournament: { name: 'Taikai', date: '01-07-2026', courts: ['A'], mode: 'officiated', competitions: [] },
  onUpdate: vi.fn(), onLogout: vi.fn(), onViewerMode: vi.fn(), onPasswordChange: vi.fn(),
  tweaks: {}, password: 'pw', setView: vi.fn(), showToast: vi.fn(), authConfig: { mode: 'file' },
});

async function mountAt(view) {
  const p = props();
  let result;
  await act(async () => { result = render(<AdminApp {...p} view={view} />); });
  const show = async (next) => { await act(async () => { result.rerender(<AdminApp {...p} view={next} />); }); };
  return show;
}

describe('the admin app opens each screen at its top', () => {
  it('does not scroll when it first opens', async () => {
    await mountAt({ kind: 'dashboard' });
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  it('scrolls to the top when the screen changes, there and back', async () => {
    const show = await mountAt({ kind: 'dashboard' });
    await show({ kind: 'editTournament', focusPublicURL: true });
    expect(window.scrollTo).toHaveBeenCalledTimes(1);
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
    await show({ kind: 'dashboard' });
    expect(window.scrollTo).toHaveBeenCalledTimes(2);
  });

  it('keeps the scroll for a change inside one screen, and scrolls for another competition', async () => {
    const show = await mountAt({ kind: 'competition', id: 'c1', section: 'overview' });
    await show({ kind: 'competition', id: 'c1', section: 'scores' });
    expect(window.scrollTo).not.toHaveBeenCalled();
    await show({ kind: 'competition', id: 'c2', section: 'overview' });
    expect(window.scrollTo).toHaveBeenCalledTimes(1);
  });

  it('scrolls to the top when the court changes inside the shiaijo screen', async () => {
    const show = await mountAt({ kind: 'shiaijo', court: 'A' });
    await show({ kind: 'shiaijo', court: 'B' });
    expect(window.scrollTo).toHaveBeenCalledTimes(1);
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
  });
});
