// isMainModule (check-helpers.mjs) decides whether a gate runs its main(). A gate
// started through a symlinked path must still run: a plain path comparison was
// false there, main() never ran and the gate exited 0 having checked nothing.
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { isMainModule } from '../../check-helpers.mjs';

const WEB_MOBILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const scratch = mkdtempSync(join(tmpdir(), 'gate-main-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('isMainModule', () => {
  const gate = join(WEB_MOBILE, 'check-imports.mjs');

  it('is true for the script node was started on', () => {
    expect(isMainModule(pathToFileURL(gate).href, gate)).toBe(true);
  });

  it('is true when that script was reached through a symlink', () => {
    const link = join(scratch, 'web-mobile-link');
    symlinkSync(WEB_MOBILE, link);
    expect(isMainModule(pathToFileURL(gate).href, join(link, 'check-imports.mjs'))).toBe(true);
  });

  it('is false for another script, or none', () => {
    expect(isMainModule(pathToFileURL(gate).href, join(WEB_MOBILE, 'check-helpers.mjs'))).toBe(false);
    expect(isMainModule(pathToFileURL(gate).href, undefined)).toBe(false);
  });

  it('runs the import gate when it is started through a symlinked folder', () => {
    const link = join(scratch, 'gate-link');
    symlinkSync(WEB_MOBILE, link);
    const out = execFileSync(process.execPath, [join(link, 'check-imports.mjs')], { encoding: 'utf8' });
    expect(out).toContain('All sibling imports OK.');
  });
});
