// The update notice's buttons keep one line each, so on a phone narrower than
// both labels the row has to wrap: without flex-wrap the second button ran past
// the notice and the screen edge (measured at 320 px). jsdom draws no layout,
// so the stylesheet rule itself is pinned.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, '../../css/styles.css'), 'utf8');

describe('the update notice actions row on a phone', () => {
  const phone = css.slice(css.indexOf('@media (max-width: 560px) {\n  .update-notice {'));
  const block = phone.slice(0, phone.indexOf('\n}\n'));

  it('wraps, so a button never leaves the notice', () => {
    expect(block).toMatch(/\.update-notice__actions\s*\{[^}]*flex-wrap:\s*wrap/);
  });

  it('keeps each label on one line', () => {
    expect(block).toMatch(/\.update-notice__actions \.btn\s*\{[^}]*white-space:\s*nowrap/);
  });
});
