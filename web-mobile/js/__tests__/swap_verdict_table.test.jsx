import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { separationChanges, swapVerdict } from '../admin_draw_swap_check.jsx';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const casesPath = resolve(__dirname, '../../../internal/engine/testdata/swap_verdict_cases.json');
const cases = JSON.parse(readFileSync(casesPath, 'utf8'));

describe('swap verdict (shared swap_verdict_cases.json)', () => {
  cases.cases.forEach((tc) => {
    it(tc.name, () => {
      const changes = separationChanges(tc.separation);
      const worseDojos = changes.filter((d) => d.shift < 0).map((d) => d.dojo).sort();
      const betterDojos = changes.filter((d) => d.shift > 0).map((d) => d.dojo).sort();
      const changedDojos = changes.filter((d) => d.shift !== 0).map((d) => d.dojo).sort();

      if (tc.verdict === 'worse') {
        expect(worseDojos).toEqual(tc.dojos);
      } else if (tc.verdict === 'better') {
        expect(worseDojos).toEqual([]);
        expect(betterDojos).toEqual(tc.dojos);
      } else {
        expect(changedDojos).toEqual([]);
      }

      if (tc.name === 'shared pool after') {
        expect(changes.some((d) => d.shift < 0 && d.intoPool)).toBe(true);
      }

      expect(swapVerdict(tc.separation).worse).toBe(tc.verdict === 'worse');
    });
  });
});
