// T1: unit tests for the pure validateCreateTournament helper extracted from app.jsx.
// These run without mounting the component, so they are fast and deterministic.
import { describe, it, expect, beforeAll } from 'vitest';

const MAX_COURTS = window.MAX_COURTS || 26;

// Import the exported helper (app.jsx exports it via named export).
let validateCreateTournament;
beforeAll(async () => {
  ({ validateCreateTournament } = await import('../app.jsx'));
});

describe('validateCreateTournament', () => {
  const valid = {
    name: 'Tokyo Cup 2026',
    pass: 'secret',
    date: '12-07-2026',
    durationDays: 1,
    courts: 2,
    maxCourts: MAX_COURTS,
  };

  it('returns "" for valid input', () => {
    expect(validateCreateTournament(valid)).toBe('');
  });

  it('returns error when name is empty', () => {
    const msg = validateCreateTournament({ ...valid, name: '' });
    expect(msg).not.toBe('');
    expect(msg.length).toBeGreaterThan(0);
  });

  it('returns error when name is whitespace only', () => {
    const msg = validateCreateTournament({ ...valid, name: '   ' });
    expect(msg).not.toBe('');
  });

  it('returns error when pass is empty', () => {
    const msg = validateCreateTournament({ ...valid, pass: '' });
    expect(msg).not.toBe('');
  });

  // bc-cmpw: a self-run tournament needs only the admin password; the
  // form no longer collects a second one, so nothing else is validated.
  it('returns "" for a self-run tournament given only the admin password', () => {
    expect(validateCreateTournament({ ...valid, isSelfRun: true, locked: false })).toBe('');
    expect(validateCreateTournament({ ...valid, isSelfRun: true, locked: true })).toBe('');
  });

  it.each([0, 31, 1.5, NaN])('refuses %s days with the words Edit details uses', (durationDays) => {
    expect(validateCreateTournament({ ...valid, durationDays })).toBe('Number of days must be a whole number between 1 and 30.');
  });

  it('takes a tournament of 1 to 30 days', () => {
    expect(validateCreateTournament({ ...valid, durationDays: 2 })).toBe('');
    expect(validateCreateTournament({ ...valid, durationDays: 30 })).toBe('');
  });

  it('returns error for fractional courts', () => {
    const msg = validateCreateTournament({ ...valid, courts: 2.5 });
    expect(msg).not.toBe('');
  });

  it('returns error for courts = 0', () => {
    const msg = validateCreateTournament({ ...valid, courts: 0 });
    expect(msg).not.toBe('');
  });

  it('returns error for courts > maxCourts', () => {
    const msg = validateCreateTournament({ ...valid, courts: MAX_COURTS + 1 });
    expect(msg).not.toBe('');
  });

  it('returns "" for courts exactly at maxCourts', () => {
    const msg = validateCreateTournament({ ...valid, courts: MAX_COURTS });
    expect(msg).toBe('');
  });
});
