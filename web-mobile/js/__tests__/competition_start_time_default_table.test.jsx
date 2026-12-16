// JS half of the shared Go/JS table of the default competition start time
// (internal/mobileapp/testdata/default_competition_start_time.json). Go half:
// TestDefaultCompetitionStartTime_SharedTable. The Add competition form fills
// COMPETITION_DEFAULTS.startTime, and the server gives the same time to a
// competition created or imported with none.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { COMPETITION_DEFAULTS, startTimeError, START_TIME_REQUIRED } from '../competition_shape.jsx';

const table = JSON.parse(readFileSync(
  resolve(__dirname, '..', '..', '..', 'internal', 'mobileapp', 'testdata', 'default_competition_start_time.json'), 'utf8'));

describe('the default competition start time', () => {
  it('is the server default', () => {
    expect(table.startTime).toMatch(/^\d\d:\d\d$/);
    expect(COMPETITION_DEFAULTS.startTime).toBe(table.startTime);
  });
});

describe('startTimeError', () => {
  it('refuses emptying a saved start time', () => {
    expect(startTimeError('09:00', '')).toBe(START_TIME_REQUIRED);
    expect(startTimeError('09:00', '  ')).toBe(START_TIME_REQUIRED);
    expect(START_TIME_REQUIRED).toBe('A start time is needed.');
  });
  it('lets a start time be changed, given, or stay unset', () => {
    expect(startTimeError('09:00', '10:00')).toBeNull();
    expect(startTimeError('', '10:00')).toBeNull();
    expect(startTimeError('', '')).toBeNull();
    expect(startTimeError(undefined, undefined)).toBeNull();
  });
});
