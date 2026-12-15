// The guard of the own-status permutation gate, which is split over the shard
// files `own_status_permutations.shard-<k>-of-<n>.render.test.jsx` (the
// harness is `../helpers/own_status_permutations.jsx`). It fails when a shard
// file is deleted, added, emptied or left over from another count, when the shards stop
// covering every combination exactly once, or when a loop's number of
// combinations changes. A change to a loop's combinations updates COUNTS here
// on purpose, in the same change.
//
// It also guards the local sample (OWN_STATUS_SAMPLE, see
// ../helpers/own_status_combinations.js): the sample keeps every value of
// every scenario field at the settings a developer may try, every combination
// has a runner, and CI runs every combination.
import { describe, it, expect } from 'vitest';
import path from 'path';
import { fileURLToPath } from 'url';
import { shardOf, expectShardFiles } from '../helpers/shards.js';
import { combinations, rowsByLoop } from '../helpers/own_status_permutations.jsx';
import { ownStatusSample, sampleOf } from '../helpers/own_status_combinations.js';

const SHARDS = 7;
const STEM = 'own_status_permutations';
const SUFFIX = '.render.test.jsx';
const SHARD_BODY = `import { defineOwnStatusShard } from '../helpers/own_status_permutations.jsx';
defineOwnStatusShard(import.meta.url);
`;
// Each loop's number of combinations, in the order the gate runs the loops.
const COUNTS = [
  ['chain', 312],
  ['runningRep', 64],
  ['individual', 2161],
  ['team', 1257],
  ['kachinuki Record bout', 805],
  ['engi', 36],
];
const TOTAL = 4635;

const here = path.dirname(fileURLToPath(import.meta.url));
const key = (c) => `${c.loop}\t${JSON.stringify(c.sc)}`;

describe('the own-status permutation gate\'s shards', () => {
  it(`are exactly the ${SHARDS} shard files`, () => {
    expectShardFiles(here, STEM, SUFFIX, SHARDS, SHARD_BODY);
  });

  it('keep every loop\'s number of combinations, in the gate\'s order', () => {
    const all = combinations();
    const counts = [];
    for (const c of all) {
      if (!counts.length || counts.at(-1)[0] !== c.loop) counts.push([c.loop, 0]);
      counts.at(-1)[1] += 1;
    }
    expect(counts).toEqual(COUNTS);
    expect(all.length).toBe(TOTAL);
    expect(COUNTS.reduce((sum, [, n]) => sum + n, 0)).toBe(TOTAL);
  });

  it('run every combination exactly once between them', () => {
    const all = combinations();
    const slices = [];
    for (let k = 1; k <= SHARDS; k++) slices.push(shardOf(all, k, SHARDS));
    const ran = slices.flat();
    // Disjoint, and nothing left out: each combination is in one slice only.
    expect(new Set(ran).size).toBe(ran.length);
    expect(ran.length).toBe(all.length);
    expect(new Set(ran)).toEqual(new Set(all));
    // No combination is repeated within its loop either.
    expect(new Set(all.map(key)).size).toBe(all.length);
    // Every shard runs a share of every loop.
    for (const slice of slices) {
      expect(new Set(slice.map((c) => c.loop))).toEqual(new Set(COUNTS.map(([loop]) => loop)));
    }
  });
});

// The values of one scenario, worked out here rather than by the chooser: each
// leaf as [path, value], an array also giving its length, so a field only some
// combinations hold (writes.0.cancelFirst, writes.1.outcome) is a path too.
function leaves(v, at, out) {
  if (Array.isArray(v)) {
    out.push([`${at}#length`, v.length]);
    for (let i = 0; i < v.length; i++) leaves(v[i], `${at}[${i}]`, out);
  } else if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) leaves(v[k], at === '' ? k : `${at}.${k}`, out);
  } else {
    out.push([at, v]);
  }
  return out;
}

// Each value of each field of each loop that `picked` holds fewer times than
// its floor, half its fair share of a 1-in-`every` sample (and at least once).
function valuesShort(all, picked, every) {
  const tally = (list) => {
    const m = new Map();
    for (const c of list) {
      for (const [at, v] of leaves(c.sc, '', [])) {
        const k = `${c.loop} ${at}=${typeof v}:${String(v)}`;
        m.set(k, (m.get(k) ?? 0) + 1);
      }
    }
    return m;
  };
  const inAll = tally(all);
  const inPicked = tally(picked);
  const short = [];
  for (const [k, count] of inAll) {
    const floor = Math.max(1, Math.floor(count / every / 2));
    const got = inPicked.get(k) ?? 0;
    if (got < floor) short.push(`${k}: ${got} of at least ${floor}`);
  }
  return short;
}

// CI=false, CI=0 or empty is not CI.
const isCI = (value) => !['', '0', 'false'].includes(String(value ?? '').trim().toLowerCase());

describe('the own-status gate\'s local sample', () => {
  const all = combinations();
  const current = ownStatusSample();

  // CI runs at 1, so checking only the current setting would prove nothing
  // there: the settings a developer is likely to try are checked as well.
  for (const every of new Set([2, 3, 4, 5, 7, 100, current])) {
    it(`keeps every value of every scenario field at 1 in ${every}`, () => {
      const picked = sampleOf(all, every);
      expect(valuesShort(all, picked, every)).toEqual([]);
      expect(picked.length).toBeLessThanOrEqual(all.length);
      if (every === 1) expect(picked).toEqual(all);
    });
  }

  it('is checked by a check that a plain every-4th pick fails', () => {
    // The inner loops repeat every 4 or 8 items, so a plain pick never takes
    // feed=after in the chain loop: the check above must see that.
    const plain = all.filter((_, i) => i % 4 === 0);
    const short = valuesShort(all, plain, 4);
    expect(short).toContain('chain feed=string:after: 0 of at least 19');
    expect(short.length).toBeGreaterThan(1);
  });

  it('gives every combination a runner', () => {
    const groups = rowsByLoop(all);
    expect(groups.map((g) => g.loop.id)).toEqual(COUNTS.map(([loop]) => loop));
    expect(groups.reduce((sum, g) => sum + g.rows.length, 0)).toBe(all.length);
    const stray = { loop: 'no such loop', sc: {}, name: 'stray' };
    expect(() => rowsByLoop([...all.slice(0, 3), stray])).toThrow(/no runner for loop "no such loop"/);
  });

  it('runs every combination on CI', () => {
    const onCI = isCI(process.env.CI);
    expect(
      onCI && current !== 1,
      `CI is set and OWN_STATUS_SAMPLE is "${process.env.OWN_STATUS_SAMPLE}", which runs 1 in ${current} of the own-status combinations: CI must run all of them, so leave OWN_STATUS_SAMPLE unset or 1 there`,
    ).toBe(false);
  });

  it('reads CI=false, CI=0 and an empty CI as not CI', () => {
    expect(isCI(undefined)).toBe(false);
    expect(isCI('')).toBe(false);
    expect(isCI('0')).toBe(false);
    expect(isCI('false')).toBe(false);
    expect(isCI('FALSE')).toBe(false);
    expect(isCI('1')).toBe(true);
    expect(isCI('true')).toBe(true);
  });
});
