#!/usr/bin/env node
// Prints how many of the own-status permutation gate's combinations this run
// takes, so the number is on the screen before the suite starts: `make js/test`
// runs this first. The count comes from the gate's own module
// (js/__tests__/helpers/own_status_combinations.js), never from a second copy
// of its rules. The printed ratio is the real one because the sample keeps at
// least one combination of every field value. A setting that is not a whole
// number of 1 or more prints the parser's message and exits 1, which stops
// make before any test runs.
import { combinations, ownStatusSample, sampleOf } from './js/__tests__/helpers/own_status_combinations.js';

const fmt = (n) => n.toLocaleString('en-US');

let every;
try {
  every = ownStatusSample();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const all = combinations();
const taken = sampleOf(all, every).length;
const how = every === 1 ? 'all of them' : `about 1 in ${Math.round(all.length / taken)}`;
const hint = every > 1 ? '; to run all of them here: make go/test OWN_STATUS_SAMPLE=1' : '';
console.log(
  `Own-status permutations: running ${fmt(taken)} of ${fmt(all.length)} (${how}, OWN_STATUS_SAMPLE=${every}). `
  + `CI runs all of them${hint}.`,
);
