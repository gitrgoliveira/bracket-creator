import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import {
  EXTRA_QUALIFIERS_STANDARD, EXTRA_QUALIFIERS_LARGER_POOLS, EXTRA_QUALIFIERS_FILL_BRACKET,
  resetExtraQualifiersOnPoolModeChange, extraQualifiersLabel,
} from '../qualifier_preview.jsx';

const __dirname = dirname(fileURLToPath(import.meta.url));

describe('EXTRA_QUALIFIERS_* constants', () => {
  it('mirror state.ExtraQualifiersNone/LargerPools/FillBracket byte-for-byte', () => {
    expect(EXTRA_QUALIFIERS_STANDARD).toBe('');
    expect(EXTRA_QUALIFIERS_LARGER_POOLS).toBe('larger-pools');
    expect(EXTRA_QUALIFIERS_FILL_BRACKET).toBe('fill-bracket');
  });
});

describe('resetExtraQualifiersOnPoolModeChange', () => {
  it('a change TO "max" resets a non-standard value to standard', () => {
    expect(resetExtraQualifiersOnPoolModeChange('max', EXTRA_QUALIFIERS_LARGER_POOLS)).toBe(EXTRA_QUALIFIERS_STANDARD);
    expect(resetExtraQualifiersOnPoolModeChange('max', EXTRA_QUALIFIERS_FILL_BRACKET)).toBe(EXTRA_QUALIFIERS_STANDARD);
  });
  it('a change TO "max" is a no-op when already standard', () => {
    expect(resetExtraQualifiersOnPoolModeChange('max', EXTRA_QUALIFIERS_STANDARD)).toBe(EXTRA_QUALIFIERS_STANDARD);
  });
  it('a change TO "min" leaves the current selection alone', () => {
    expect(resetExtraQualifiersOnPoolModeChange('min', EXTRA_QUALIFIERS_LARGER_POOLS)).toBe(EXTRA_QUALIFIERS_LARGER_POOLS);
    expect(resetExtraQualifiersOnPoolModeChange('min', EXTRA_QUALIFIERS_FILL_BRACKET)).toBe(EXTRA_QUALIFIERS_FILL_BRACKET);
    expect(resetExtraQualifiersOnPoolModeChange('min', EXTRA_QUALIFIERS_STANDARD)).toBe(EXTRA_QUALIFIERS_STANDARD);
  });
  // Regression (bc-qual LP-5a round 2): a never-normalized/legacy
  // competition record can carry extraQualifiers: undefined; a change TO
  // "min" must normalize that to the explicit standard sentinel, not
  // propagate undefined (which would then fail a strict === comparison
  // against EXTRA_QUALIFIERS_STANDARD elsewhere).
  it('a change TO "min" normalizes an undefined/null current value to standard', () => {
    expect(resetExtraQualifiersOnPoolModeChange('min', undefined)).toBe(EXTRA_QUALIFIERS_STANDARD);
    expect(resetExtraQualifiersOnPoolModeChange('min', null)).toBe(EXTRA_QUALIFIERS_STANDARD);
  });
});

describe('extraQualifiersLabel', () => {
  it('names the three choices as the operator worded them', () => {
    expect(extraQualifiersLabel(EXTRA_QUALIFIERS_STANDARD)).toBe('Standard');
    expect(extraQualifiersLabel(undefined)).toBe('Standard');
    expect(extraQualifiersLabel(EXTRA_QUALIFIERS_LARGER_POOLS)).toBe('Oversized send +1');
    expect(extraQualifiersLabel(EXTRA_QUALIFIERS_FILL_BRACKET)).toBe('Fit the knockout');
  });

  // Read as SOURCE, since a render cannot see where the words came from.
  it.each(['admin_setup.jsx', 'admin_competition_settings.jsx', 'knockout_qualifiers.jsx'])('%s does not spell them itself', (screen) => {
    const src = readFileSync(resolve(__dirname, '..', screen), 'utf8');
    for (const label of ['Oversized send +1', 'Fit the knockout']) expect(src).not.toContain(label);
  });
});
