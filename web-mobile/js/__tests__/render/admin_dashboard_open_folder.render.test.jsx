import React from 'react';
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

const TOURNAMENT = {
  name: 'Spring Taikai',
  date: '06-12-2026',
  venue: 'Budokan',
  courts: ['A', 'B'],
  competitions: [],
};

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

let savedApi;
let hasApi;
let realFetch;

beforeAll(async () => {
  hasApi = 'API' in window;
  savedApi = window.API;
  realFetch = global.fetch;
  await import('../../admin_shell.jsx');
});

afterAll(() => {
  if (hasApi) window.API = savedApi;
  else delete window.API;
  global.fetch = realFetch;
});

beforeEach(() => {
  window.API = {
    subscribeToEvents: vi.fn(() => () => {}),
    fetchTournament: vi.fn(async () => TOURNAMENT),
    fetchCompetitions: vi.fn(async () => []),
  };
  global.fetch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ stopOffered: false }),
  }));
});

afterEach(() => {
  cleanup();
});

describe('AdminDashboard empty state open folder', () => {
  it('shows the open folder as visible text under Open another tournament', async () => {
    const onOpenCalendar = vi.fn();
    const folder = '/Users/ana/Documents/Bracket Creator/Spring Taikai';
    const { container } = render(
      <window.AdminDashboard
        tournament={TOURNAMENT}
        password=""
        authConfig={{ launch: { canChooseFolder: true, folder } }}
        onCreateCompetition={vi.fn()}
        onOpenImport={vi.fn()}
        onOpenBackup={vi.fn()}
        onOpenCalendar={onOpenCalendar}
        onEditTournament={vi.fn()}
        onAnnounce={vi.fn()}
        onOpenScoreEditor={vi.fn()}
        onLogout={vi.fn()}
        onViewerMode={vi.fn()}
        onUpdate={vi.fn()}
        showToast={vi.fn()}
        onOpenAnotherTournament={vi.fn()}
      />,
    );
    await settle();

    expect(screen.getByRole('heading', { name: 'Add your first competition' })).toBeInTheDocument();
    // The calendar is reachable before the first competition exists.
    fireEvent.click(screen.getByRole('button', { name: 'Open the calendar' }));
    expect(onOpenCalendar).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Open another tournament' })).toBeInTheDocument();
    const folderLine = container.querySelector('.tcard__folder');
    expect(folderLine).not.toBeNull();
    expect(folderLine.textContent).toBe(`Now open: ${folder}`);
  });

  it('hides Open another tournament and the open folder when folder switching is unavailable', async () => {
    const { container } = render(
      <window.AdminDashboard
        tournament={TOURNAMENT}
        password=""
        authConfig={{ launch: { canChooseFolder: false, folder: '/Users/ana/Documents/Spring Taikai' } }}
        onCreateCompetition={vi.fn()}
        onOpenImport={vi.fn()}
        onOpenBackup={vi.fn()}
        onEditTournament={vi.fn()}
        onAnnounce={vi.fn()}
        onOpenScoreEditor={vi.fn()}
        onLogout={vi.fn()}
        onViewerMode={vi.fn()}
        onUpdate={vi.fn()}
        showToast={vi.fn()}
        onOpenAnotherTournament={vi.fn()}
      />,
    );
    await settle();

    expect(screen.queryByRole('button', { name: 'Open another tournament' })).toBeNull();
    expect(container.querySelector('.tcard__folder')).toBeNull();
  });
});
