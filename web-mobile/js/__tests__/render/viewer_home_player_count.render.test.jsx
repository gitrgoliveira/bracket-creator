import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';

// The slim window read cuts a competition's players to the competitors its
// kept matches name and sends the whole roster's size as playerCount. The
// home's competition card must print that size, never the cut list's length.

const STUBBED_GLOBALS = {
  hasBothSides: () => true,
  matchScoreStr: () => '',
  bracketRoundLabel: () => 'Round 1',
  formatDate: (d) => d,
  StatusBadge: () => null,
  EmptyState: ({ title }) => <div>{title}</div>,
  Term: ({ children }) => <span>{children}</span>,
  GlossaryHint: ({ name }) => <span title={name} />,
  useEscapeToClose: () => {},
  ResizeObserver: class { observe() {} disconnect() {} },
  API: { fetchCompetitionDetails: vi.fn().mockResolvedValue(null), recordScore: vi.fn() },
};

let restoreGlobals;
let ViewerHome;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  ({ ViewerHome } = await import('../../viewer_home.jsx'));
});

afterAll(() => restoreGlobals());
afterEach(cleanup);

const comp = (extra) => ({
  id: 'c1',
  name: 'Morning Cup',
  kind: 'individual',
  format: 'knockout',
  date: '29-10-2026',
  startTime: '09:00',
  courts: ['A'],
  status: 'pools',
  poolMatches: [],
  players: [{ id: 'a', name: 'A', dojo: 'D' }, { id: 'b', name: 'B', dojo: 'D' }],
  ...extra,
});

const metaOf = (c) => {
  render(<ViewerHome tournament={{ name: 'T', date: '29-10-2026', courts: ['A'], competitions: [c] }} onSelectCompetition={vi.fn()} />);
  return document.querySelector('.vlist-item--comp .vlist-item__meta').textContent;
};

describe('the home competition card counts the whole roster', () => {
  it('prints playerCount when the slim read cut config.players', () => {
    expect(metaOf(comp({ playerCount: 6 }))).toContain('6 players');
  });

  it('prints the players list length when the read sends no playerCount', () => {
    expect(metaOf(comp({}))).toContain('2 players');
  });
});
