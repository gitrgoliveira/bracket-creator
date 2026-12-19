// A refused tournament-form box keeps its red edge when focused (the rule that
// reddens it outranks .input:focus's navy border), so its focus has to show as
// a strong outline: the soft 3px --accent-soft ring is about 1.2:1 on white.
// jsdom draws no cascade, so the stylesheet rule itself is pinned.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, '../../css/styles.css'), 'utf8');

describe('a refused tournament-form box in focus', () => {
  it('draws a firm danger outline, not only the soft ring', () => {
    expect(css).toMatch(
      /\.tform \.input\[aria-invalid="true"\]:focus\s*\{[^}]*outline:\s*2px solid var\(--danger\)/,
    );
  });
});
