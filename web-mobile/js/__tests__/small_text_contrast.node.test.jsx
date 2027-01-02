// Small text on a grey fill needs the darker token to reach 4.5:1 (WCAG 1.4.3).
// jsdom paints nothing, so this pins the rules in the stylesheet.
import { describe, it, expect } from 'vitest';
import { cssBlock, readStylesheet } from './helpers/source.js';

const css = readStylesheet();

describe('small text on a grey fill', () => {
  it('a bracket card\'s match number on its header strip', () => {
    expect(cssBlock(css, '.bc-match-num')).toMatch(/color: var\(--ink-3\)/);
  });

  it('a calendar block\'s expected time, which can sit on a pause strip', () => {
    expect(cssBlock(css, '.cal-block .pace-projected')).toMatch(/color: var\(--warn-ink\)/);
  });
});
