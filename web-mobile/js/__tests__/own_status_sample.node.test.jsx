// The local sample of the own-status permutation gate
// (helpers/own_status_combinations.js): how OWN_STATUS_SAMPLE is read, and
// that a sample is fixed and split over the shards with nothing run twice.
// That the sample keeps every scenario value, and that CI runs every
// combination, is the gate's guard file's
// (render/own_status_permutations.shards.render.test.jsx). Passes with
// OWN_STATUS_SAMPLE unset and with it set: nothing here reads the environment
// except through ownStatusSample, compared with the parser's own answer.
import { describe, it, expect } from 'vitest';
import { combinations, parseOwnStatusSample, ownStatusSample, sampleOf } from './helpers/own_status_combinations.js';
import { shardOf } from './helpers/shards.js';

const SHARDS = 7;

describe('parseOwnStatusSample', () => {
  it('reads unset or empty as every combination', () => {
    expect(parseOwnStatusSample(undefined)).toBe(1);
    expect(parseOwnStatusSample('')).toBe(1);
  });

  it('reads a whole number of 1 or more', () => {
    expect(parseOwnStatusSample('1')).toBe(1);
    expect(parseOwnStatusSample('4')).toBe(4);
    expect(parseOwnStatusSample('100')).toBe(100);
  });

  for (const bad of ['0', '-1', '1.5', 'four', ' 4', '4 ', '04', '1e3', '0x4']) {
    it(`refuses ${JSON.stringify(bad)}, naming the variable and the value`, () => {
      expect(() => parseOwnStatusSample(bad)).toThrow(`OWN_STATUS_SAMPLE is "${bad}"`);
      expect(() => parseOwnStatusSample(bad)).toThrow(/whole number of 1 or more/);
    });
  }

  it('is what ownStatusSample answers for this run\'s environment', () => {
    expect(ownStatusSample()).toBe(parseOwnStatusSample(process.env.OWN_STATUS_SAMPLE));
  });
});

describe('sampleOf', () => {
  const all = combinations();

  it('is the whole list at 1', () => {
    expect(sampleOf(all, 1)).toEqual(all);
  });

  it('takes the same combinations every time, in list order', () => {
    for (const every of [2, 4, 7]) {
      const first = sampleOf(all, every);
      const again = sampleOf(combinations(), every);
      expect(again.map((c) => c.name)).toEqual(first.map((c) => c.name));
      expect(again.map((c) => c.loop)).toEqual(first.map((c) => c.loop));
      const at = first.map((c) => all.indexOf(c));
      expect(at).toEqual([...at].sort((x, y) => x - y));
    }
  });

  it('takes about one in N, never more than the whole list', () => {
    for (const every of [2, 3, 4, 5, 7]) {
      const n = sampleOf(all, every).length;
      expect(n).toBeGreaterThanOrEqual(Math.floor(all.length / every));
      expect(n).toBeLessThan(all.length / every * 1.1);
    }
    // A very large setting still keeps at least one of every value, so it is
    // never empty.
    const tiny = sampleOf(all, 100);
    expect(tiny.length).toBeGreaterThan(0);
    expect(tiny.length).toBeLessThan(all.length / 10);
  });

  it('takes every feed and order pairing of the chain loop at 2, 3 and 4', () => {
    for (const every of [2, 3, 4]) {
      const pairs = new Set(sampleOf(all, every).filter((c) => c.loop === 'chain').map((c) => `${c.sc.feed}/${c.sc.order}`));
      expect([...pairs].sort(), `1 in ${every}`).toEqual(['after/firstFirst', 'after/secondFirst', 'before/firstFirst', 'before/secondFirst']);
    }
  });

  it('refuses a setting that is not a whole number of 1 or more', () => {
    for (const bad of [0, -1, 1.5, NaN, '4']) {
      expect(() => sampleOf(all, bad)).toThrow(/whole number of 1 or more/);
    }
  });

  it('is split over the shards with each member run once', () => {
    for (const every of [1, 4, 7, ownStatusSample()]) {
      const sample = sampleOf(all, every);
      const ran = [];
      for (let k = 1; k <= SHARDS; k++) ran.push(...shardOf(sample, k, SHARDS));
      expect(ran.length).toBe(sample.length);
      expect(new Set(ran).size).toBe(ran.length);
      expect(new Set(ran)).toEqual(new Set(sample));
    }
  });
});
