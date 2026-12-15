// The banner script run before `make js/test` (web-mobile/own-status-sample.mjs):
// prints the count of own-status combinations this run will take from the gate's
// own module, omits the local override hint when running all of them, and exits 1
// with nothing on stdout on a bad OWN_STATUS_SAMPLE so make stops before tests run.
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { combinations, sampleOf } from './helpers/own_status_combinations.js';

const scriptPath = fileURLToPath(new URL('../../own-status-sample.mjs', import.meta.url));
const fmt = (n) => n.toLocaleString('en-US');

function runScript(sample) {
  const env = { ...process.env };
  delete env.CI;
  if (sample === undefined) {
    delete env.OWN_STATUS_SAMPLE;
  } else {
    env.OWN_STATUS_SAMPLE = sample;
  }
  return spawnSync(process.execPath, [scriptPath], { env, encoding: 'utf8' });
}

describe('own-status-sample.mjs', () => {
  const all = combinations();
  const fullLine = `Own-status permutations: running ${fmt(all.length)} of ${fmt(all.length)} `
    + '(all of them, OWN_STATUS_SAMPLE=1). CI runs all of them.';

  it('prints the sampled count and override hint when OWN_STATUS_SAMPLE is 4', () => {
    const taken = sampleOf(all, 4).length;
    const res = runScript('4');
    expect(res.status).toBe(0);
    expect(res.stdout).toContain(
      `Own-status permutations: running ${fmt(taken)} of ${fmt(all.length)} `
      + `(about 1 in ${Math.round(all.length / taken)}, OWN_STATUS_SAMPLE=4). CI runs all of them; `
      + 'to run all of them here: make go/test OWN_STATUS_SAMPLE=1.',
    );
  });

  it('prints the real ratio when the per-value floor keeps OWN_STATUS_SAMPLE=100 larger than 1 in 100', () => {
    const taken = sampleOf(all, 100).length;
    const res = runScript('100');
    expect(res.status).toBe(0);
    expect(res.stdout).toContain(
      `running ${fmt(taken)} of ${fmt(all.length)} (about 1 in ${Math.round(all.length / taken)}, OWN_STATUS_SAMPLE=100)`,
    );
    expect(res.stdout).not.toContain('about 1 in 100');
  });

  it('prints the full count with no override hint when OWN_STATUS_SAMPLE is 1', () => {
    const res = runScript('1');
    expect(res.status).toBe(0);
    expect(res.stdout).toContain(fullLine);
    expect(res.stdout).not.toContain('to run all of them here');
  });

  for (const [label, value] of [['unset', undefined], ['empty', '']]) {
    it(`treats ${label} OWN_STATUS_SAMPLE as 1`, () => {
      const res = runScript(value);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain(fullLine);
      expect(res.stdout).not.toContain('to run all of them here');
    });
  }

  for (const bad of ['four', '0']) {
    it(`exits 1 with empty stdout when OWN_STATUS_SAMPLE is ${JSON.stringify(bad)}`, () => {
      const res = runScript(bad);
      expect(res.status).toBe(1);
      expect(res.stderr).toContain(`OWN_STATUS_SAMPLE is "${bad}"`);
      expect(res.stderr).toContain('whole number of 1 or more');
      expect(res.stdout).toBe('');
    });
  }
});
