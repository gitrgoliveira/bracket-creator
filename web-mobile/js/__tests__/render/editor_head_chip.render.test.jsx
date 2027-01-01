import React from 'react';
import { render } from '@testing-library/react';
import { describe, it, expect, beforeAll, afterAll, vi as viMock } from 'vitest';
import { installWindowStubs } from '../helpers/stub_globals.js';
import { cssBlock, readStylesheet } from '../helpers/source.js';

// The court console marks the match it officiates "Now" in the editor's own
// title row: the host hands the editor a `headChip` and each of the three
// editors (individual, team, engi) draws it beside the shiaijo and time.

const STUBBED_GLOBALS = {
  isHikiwake: () => false,
  arraysEqual: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]),
  isKikenDecision: () => false,
  isTextEntry: () => false,
  isInteractiveTarget: () => false,
  confirmDialog: viMock.fn().mockResolvedValue(true),
  API: {
    fetchCompetitionDetails: viMock.fn().mockResolvedValue(null),
    recordScore: viMock.fn(),
    recordDaihyosen: viMock.fn(),
    removeDaihyosen: viMock.fn(),
    putMatchLineup: viMock.fn(),
    recordDecision: viMock.fn(),
  },
  AdminLineupHelpers: { rosterFor: viMock.fn().mockReturnValue([]) },
  compMatches: () => [],
  Term: ({ children }) => <span>{children}</span>,
  GlossaryHint: ({ name }) => <span title={name} />,
};

let restoreGlobals;
let ScoreEditorModal;

beforeAll(async () => {
  restoreGlobals = installWindowStubs(STUBBED_GLOBALS);
  await import('../../admin_scoring_modal.jsx');
  ScoreEditorModal = window.ScoreEditorModal;
});

afterAll(() => restoreGlobals());

const sides = { sideA: { id: 'p1', name: 'Yamada' }, sideB: { id: 'p2', name: 'Tanaka' } };
const chip = <span data-testid="head-chip">Now</span>;
const titleOf = (container) => container.querySelector('.editor-modal__title');

describe('the editor shows the host\'s head chip in its title row', () => {
  it('on an individual match', () => {
    const match = { id: 'm1', status: 'running', phase: 'pool', court: 'A', ...sides };
    const { container } = render(
      <ScoreEditorModal match={match} variant="inline" canClose={false} headChip={chip} onClose={viMock.fn()} onSubmit={viMock.fn()} password="" />
    );
    expect(titleOf(container).querySelector('[data-testid="head-chip"]')).not.toBeNull();
  });

  it('on a team match', () => {
    const match = { id: 'm1', status: 'running', phase: 'pool', court: 'A', compKind: 'team', teamSize: 3, ...sides };
    const { container } = render(
      <ScoreEditorModal match={match} teamSize={3} variant="inline" canClose={false} headChip={chip} onClose={viMock.fn()} onSubmit={viMock.fn()} password="" />
    );
    expect(titleOf(container).querySelector('[data-testid="head-chip"]')).not.toBeNull();
  });

  it('on an engi match', () => {
    const match = { id: 'm1', status: 'running', phase: 'pool', court: 'A', compEngi: true, ...sides };
    const { container } = render(
      <ScoreEditorModal match={match} variant="inline" canClose={false} headChip={chip} onClose={viMock.fn()} onSubmit={viMock.fn()} password="" />
    );
    expect(titleOf(container).querySelector('[data-testid="head-chip"]')).not.toBeNull();
  });

  // The title is the same row in all three editors, so the gap lives in it.
  it('with a gap between the time and the chip', () => {
    const title = cssBlock(readStylesheet(), '.editor-modal__title');
    expect(title).toMatch(/display: flex/);
    expect(title).toMatch(/gap: 8px/);
  });

  it('and draws nothing extra without one', () => {
    const match = { id: 'm1', status: 'running', phase: 'pool', court: 'A', ...sides };
    const { container } = render(
      <ScoreEditorModal match={match} variant="inline" canClose={false} onClose={viMock.fn()} onSubmit={viMock.fn()} password="" />
    );
    expect(container.querySelector('[data-testid="head-chip"]')).toBeNull();
  });
});
