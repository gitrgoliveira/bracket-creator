import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeDate, deriveTournamentDays } from '../tournament_days.jsx';
import * as adminHelpers from '../admin_helpers.jsx';

// The rules' cases are in admin_helpers.test.jsx, which reads these same two
// functions through admin_helpers.jsx.
describe('tournament_days.jsx', () => {
  it('names each day of the tournament, across a month end', () => {
    expect(deriveTournamentDays('30-06-2026', 3)).toEqual(['30-06-2026', '01-07-2026', '02-07-2026']);
    expect(deriveTournamentDays('', 3)).toEqual([]);
    expect(normalizeDate('2026-07-01')).toBe('01-07-2026');
  });

  it('is what admin_helpers.jsx exports and puts on the page', () => {
    expect(adminHelpers.normalizeDate).toBe(normalizeDate);
    expect(adminHelpers.deriveTournamentDays).toBe(deriveTournamentDays);
    expect(window.normalizeDate).toBe(normalizeDate);
    expect(window.deriveTournamentDays).toBe(deriveTournamentDays);
  });

  // The estimate loads on its own in a page (the shared-shiaijo journey), so
  // what it imports must bring in no admin module and set no page global.
  it('is a leaf: imports nothing and touches no page global', () => {
    const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../tournament_days.jsx'), 'utf8')
      .replace(/^\s*\/\/.*$/gm, '');
    expect(source).not.toMatch(/\bimport\b|\bwindow\b/);
  });
});
