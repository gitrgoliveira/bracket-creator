// Two lines name where an operator or a competitor has to go, at their end:
// the queue row's match number and the match alert's shiaijo. Both were one
// line cut with an ellipsis, which lost exactly that. jsdom draws no layout,
// so the stylesheet rules themselves are pinned.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, '../../css/styles.css'), 'utf8');
const rules = (selector) => [...css.matchAll(new RegExp(`\\n\\s*\\${selector}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1]);

describe('text that ends in where to go', () => {
  it.each([
    ['the queue row’s time, competition and match number', '.shiaijo-qrow__time'],
    ['the match alert’s names and shiaijo', '.match-alert-banner__text'],
  ])('wraps %s rather than cutting it', (_what, selector) => {
    const found = rules(selector);
    expect(found.length).toBeGreaterThan(0);
    for (const body of found) expect(body).not.toMatch(/nowrap|ellipsis/);
  });
});
