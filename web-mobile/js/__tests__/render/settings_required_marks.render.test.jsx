// Competition settings: the red asterisk sits on exactly the fields a save
// refuses blank. The start time and the shiaijo depend on what is stored: a
// saved one cannot be emptied, one never saved may stay empty.
import { screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { installSettingsHarness, mountSettings, makeSettingsCompetition } from './settings_mount_harness.jsx';
import { marked, required, saysOptional } from '../helpers/required_marks.js';

installSettingsHarness();

const COURTS = 'Assigned shiaijo (courts)';

describe('the required marks in Competition settings', () => {
  it.each([
    ['a knockout', {}, ['Display name', 'Start time', COURTS]],
    ['one saved with no start time and no shiaijo', { startTime: '', courts: null }, ['Display name']],
    ['pools', { format: 'mixed', poolSize: 4, poolWinners: 2 }, ['Display name', 'Start time', 'Players per pool', 'Winners per pool', COURTS]],
    ['Swiss', { format: 'swiss', swissRounds: 5 }, ['Display name', 'Start time', 'Number of Swiss rounds', COURTS]],
    ['a team competition', { kind: 'team', teamSize: 5 }, ['Display name', 'Start time', 'Team size', COURTS]],
    ['engi', { engi: true, engiSolo: false }, ['Display name', 'Start time', COURTS, 'Competitors per side']],
  ])('%s', async (_name, comp, labels) => {
    const { container } = await mountSettings(makeSettingsCompetition(comp), vi.fn());
    expect(marked(container)).toEqual(labels);
    expect(required(container)).toEqual(labels);
    expect(saysOptional(container)).toEqual([]);
    expect(screen.getByLabelText('Player number prefix')).toBeInTheDocument();
  });
});
