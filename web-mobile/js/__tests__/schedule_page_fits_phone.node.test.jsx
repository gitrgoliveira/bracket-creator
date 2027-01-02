// The Schedule page's competition filter is as wide as its longest option, so
// an uncapped grid column made the whole page wider than a phone, and the part
// past the edge could not be scrolled to (568 px at a 320 px viewport). jsdom
// draws no layout, so the stylesheet rule itself is pinned.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, '../../css/styles.css'), 'utf8');

describe('the Schedule page on a phone', () => {
  it('caps its column, so a long competition name cannot widen it', () => {
    expect(css).toMatch(/\n\.tw-sched\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  });
});
