// The dashboard card of a competition whose saved knockout leaves people out
// says how many, and tapping it opens the Overview, where the rebuild is.
import React from 'react';
import { render, act, fireEvent, cleanup, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

let restore;
let AdminDashboard;
beforeAll(async () => {
  restore = installWindowStubs({
    competitionKindLabel: () => 'Individual',
    linkBase: () => 'http://localhost',
    StatusBadge: () => null,
    API: {
      fetchTournament: vi.fn().mockResolvedValue(null),
      fetchCompetitions: vi.fn().mockResolvedValue([]),
      subscribeToEvents: vi.fn(() => () => {}),
    },
  });
  await import('../../admin_shell.jsx');
  AdminDashboard = window.AdminDashboard;
});
afterAll(() => restore());
afterEach(() => cleanup());

const comp = (over = {}) => ({ id: 'c1', name: 'Open', status: 'pools', format: 'mixed', kind: 'individual', courts: ['A'], players: [], ...over });
async function mount(c) {
  const onOpenCompetition = vi.fn();
  await act(async () => {
    render(<AdminDashboard tournament={{ name: 'Cup', courts: ['A'], competitions: [c] }} password="pw" authConfig={{}}
      onOpenCompetition={onOpenCompetition} onStartCompetition={vi.fn()} showToast={vi.fn()} />);
  });
  return { onOpenCompetition, card: screen.getAllByText('Open')[0].closest('.tcard') };
}

describe('the dashboard card of a knockout that leaves people out', () => {
  it('counts them, and the card opens the Overview', async () => {
    const { card, onOpenCompetition } = await mount(comp({ unseated: { count: 9, winners: true, canRebuild: true } }));
    expect(screen.getAllByTestId('card-unseated')[0].textContent).toBe('9 pool winners have no place in the knockout');
    fireEvent.click(card);
    expect(onOpenCompetition).toHaveBeenLastCalledWith('c1', 'overview');
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(onOpenCompetition).toHaveBeenCalledTimes(2);
    expect(onOpenCompetition).toHaveBeenLastCalledWith('c1', 'overview');
    // The button says where it goes.
    fireEvent.click(screen.getAllByRole('button', { name: 'Go to Scoring' })[0]);
    expect(onOpenCompetition).toHaveBeenLastCalledWith('c1', 'scores');
  });

  it('says nothing for any other competition, which opens where it did', async () => {
    const { card, onOpenCompetition } = await mount(comp());
    expect(screen.queryByTestId('card-unseated')).toBeNull();
    fireEvent.click(card);
    expect(onOpenCompetition).toHaveBeenLastCalledWith('c1', 'scores');
  });
});
