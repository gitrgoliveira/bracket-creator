// side_marks.jsx is a LEAF: the court console (admin_shiaijo.jsx) imports the
// result-mark placement helpers from it, and the console must not reach
// bracket.jsx. Its render suite stubs window.BracketTree before importing the
// console, the console reads that global at module eval, and bracket.jsx
// reassigns window.BracketTree in its own module body; an import's
// dependencies evaluate FIRST, so a path from the console to bracket.jsx would
// overwrite the stub (see the header of admin_shiaijo.jsx).
//
// So the leaf's imports are competitor_identity.jsx and result_slot.jsx (for
// enchoOn, which the middle mark reads), both leaves themselves. This test
// reads the source rather than the module graph because a graph walk would need
// a bundler; the rule is small enough to state as "the only `import` lines in
// the file name those two", and a third import fails it loudly.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripComments } from '../../check-helpers.mjs';
import { isDrawResult } from '../side_marks.jsx';

const JS = resolve(__dirname, '..');
const read = (name) => readFileSync(resolve(JS, name), 'utf8');

function importSpecifiers(src) {
  const out = [];
  const re = /^\s*import\s[^;]*?from\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]/gm;
  let m;
  while ((m = re.exec(stripComments(src))) !== null) out.push(m[1] || m[2]);
  return out;
}

describe('side_marks.jsx stays a leaf', () => {
  it('its only imports are ./competitor_identity.jsx and ./result_slot.jsx', () => {
    expect(importSpecifiers(read('side_marks.jsx'))).toEqual(['./competitor_identity.jsx', './result_slot.jsx']);
  });

  it('the two modules it reaches import nothing', () => {
    expect(importSpecifiers(read('competitor_identity.jsx'))).toEqual([]);
    expect(importSpecifiers(read('result_slot.jsx'))).toEqual([]);
  });

  it('exports the helpers the console, side_cell and bracket.jsx read', () => {
    const src = read('side_marks.jsx');
    for (const name of ['isKikenDecisionBC', 'isDrawResult', 'joinSp', 'placeMarks', 'sideMarks', 'winnerSideLR', 'teamMatchMarks', 'enchoLabel', 'middleMark', 'boutMiddle']) {
      expect(src, name).toMatch(new RegExp(`export\\s+(?:function|const)\\s+${name}\\b|export\\s*\\{[^}]*\\b${name}\\b`));
    }
  });
});

describe('isDrawResult', () => {
  it('detects hikiwake from either decision or score.type', () => {
    expect(isDrawResult('hikiwake', null)).toBe(true);
    expect(isDrawResult('', { type: 'hikiwake' })).toBe(true);
    expect(isDrawResult('hikiwake', { type: 'hikiwake' })).toBe(true);
    expect(isDrawResult('kiken', { type: 'ippon' })).toBe(false);
    expect(isDrawResult('', undefined)).toBe(false);
    expect(isDrawResult(undefined, null)).toBe(false);
  });
});
