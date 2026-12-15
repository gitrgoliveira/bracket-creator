// The combinations of the own-status permutation gate, and the sample of them
// a run takes. Plain JavaScript with no React and no vitest, so plain Node can
// load it too (web-mobile/own-status-sample.mjs prints the number a make run
// takes from here, never from a second copy). The gate's harness, with the
// editors and the runners, is ./own_status_permutations.jsx; it re-exports
// `combinations`.
//
// One job per export:
//   combinations()          every combination of the six loops, in the order
//                           the gate runs them;
//   parseOwnStatusSample    reads a setting of OWN_STATUS_SAMPLE ("1 in N");
//   ownStatusSample()       the one place that reads the environment;
//   sampleOf(all, every)    the combinations a 1-in-`every` run takes.
//
// The sample is for the local gate only (`make js/test` defaults to 4, or 1
// when CI is set): CI and a plain `npm test` leave the setting unset, which
// runs every combination, and the guard file fails when CI is set and the
// sample is not the full set.

const OUTCOMES = ['landed', 'refused', 'held', 'discarded'];

// The chain loop's combinations (runChain), in the order the gate runs them.
function* chainScenarios() {
  for (const family of ['startRep', 'presave', 'addRemove']) {
    for (const draft of [false, true]) {
      for (const o1 of OUTCOMES) {
        for (const o2 of OUTCOMES) {
          // The second write lands only on what the first made: an add after
          // a Start that did not land, or a remove after an add that did
          // not, is refused by the server.
          if (o1 !== 'landed' && o2 === 'landed') continue;
          for (const feed of ['before', 'after']) {
            for (const order of ['firstFirst', 'secondFirst']) yield { family, draft, o1, o2, feed, order };
          }
        }
      }
    }
  }
}

const chainName = (sc) => `${sc.family}${sc.draft ? '+draft' : ''} ${sc.o1}/${sc.o2} feed ${sc.feed} ${sc.order}`;

// One editor family's combinations (run), in the order the gate runs them.
// `fam` is the family's name: individual, team, kachinuki Record bout or engi.
function* scenarios(fam) {
  for (const draft of [false, true]) {
    for (const final of draft ? (fam === 'engi' ? ['save', 'discard', 'host'] : ['save', 'discard', 'decide', 'host']) : ['save']) {
      // No own write: only the feed moves.
      for (const after of [['start'], ['start', 'finish'], ['start', 'sendback'], ['restamp'], ['none']]) {
        yield { start: 'scheduled', draft, final, writes: [], after };
      }
      if (fam === 'engi') {
        for (const after of [['reopen'], ['reopen', 'finish'], ['reopen', 'sendback'], ['restamp']]) yield { start: 'completed', draft, final, writes: [], after };
        continue;
      }
      // One own Start, or two when the first does not land.
      for (const outcome of OUTCOMES) {
        const timings = outcome === 'landed' ? ['before', 'after'] : ['before', 'after', 'afterLeft'];
        for (const timing of timings) {
          const foreigns = outcome === 'landed' ? ['shown', 'skipped'] : (timing === 'afterLeft' ? ['none', 'finish'] : ['start', 'restamp', 'none']);
          for (const foreignName of foreigns) {
            for (const after of [['finish'], ['sendback'], ['none']]) {
              const w = { kind: 'start', outcome, timing, foreign: foreignName, skip: foreignName === 'skipped' };
              yield { start: 'scheduled', draft, final, writes: [w], after };
              if (outcome === 'landed' || timing === 'afterLeft' || foreignName !== 'restamp') continue;
              for (const outcome2 of OUTCOMES) {
                yield { start: 'scheduled', draft, final, writes: [w, { kind: 'start', outcome: outcome2, timing: 'after', foreign: 'start' }], after };
              }
            }
          }
        }
      }
      // A status write over a finished match.
      const kinds = fam === 'individual' ? ['reopen', 'requeue', 'confirm'] : fam === 'kachinuki Record bout' ? [] : ['rep'];
      for (const kind of kinds) {
        for (const outcome of OUTCOMES) {
          for (const timing of outcome === 'landed' ? ['before', 'after'] : ['before', 'after', 'afterLeft']) {
            const foreigns = outcome === 'landed' ? ['shown', 'skipped'] : (timing === 'afterLeft' ? ['none', 'finish'] : ['reopen', 'restamp', 'none']);
            for (const foreignName of foreigns) {
              for (const after of [['finish'], ['sendback'], ['none']]) {
                yield { start: 'completed', draft, final, writes: [{ kind, outcome, timing, foreign: foreignName, skip: foreignName === 'skipped' }], after };
              }
            }
          }
        }
        // R1: over a draft the operator first answers Keep entries, then
        // taps again and discards them.
        if (!draft) continue;
        for (const outcome of OUTCOMES) {
          const w = { kind, outcome, timing: 'before', foreign: outcome === 'landed' ? 'shown' : 'none', skip: false, cancelFirst: true };
          for (const after of [['finish'], ['none']]) yield { start: 'completed', draft, final, writes: [w], after };
        }
      }
    }
  }
}

const describeName = (sc) => `${sc.start}${sc.draft ? `+draft(${sc.final})` : ''} ${sc.writes.map((w) => `${w.kind}:${w.outcome}/${w.timing}/${w.foreign}${w.cancelFirst ? '/keep-first' : ''}`).join(' ') || 'no own write'} then ${[].concat(sc.after).join('+')}`;

// The running-rep loop's combinations (runRunningRep), in the order the gate
// runs them.
function* runningRepScenarios() {
  for (const draft of [false, true]) {
    for (const kind of ['add', 'remove']) {
      for (const foreign of ['restamp', 'finish']) {
        for (const outcome of OUTCOMES) {
          for (const timing of ['before', 'after']) yield { draft, kind, foreign, outcome, timing };
        }
      }
    }
  }
}

const runningRepName = (sc) => `${sc.draft ? 'draft+Start' : 'running'} ${sc.kind}:${sc.outcome}/${sc.timing} ${sc.foreign}`;

const familyLoop = (fam) => ({ id: fam, scenarios: () => scenarios(fam), name: describeName });

// The gate's six loops, in the order the gate runs them: each one's id, its
// combinations and the name a failure is reported under. The harness pairs
// each id with its runner.
const LOOPS = [
  { id: 'chain', scenarios: chainScenarios, name: chainName },
  { id: 'runningRep', scenarios: runningRepScenarios, name: runningRepName },
  ...['individual', 'team', 'kachinuki Record bout', 'engi'].map(familyLoop),
];

// Every combination of all six loops, in the order the gate runs them, each
// tagged with its loop's id and the name a failure is reported under.
export function combinations() {
  const out = [];
  for (const loop of LOOPS) {
    for (const sc of loop.scenarios()) out.push({ loop: loop.id, sc, name: loop.name(sc) });
  }
  return out;
}

// A setting of OWN_STATUS_SAMPLE as the number N of a 1-in-N sample. Unset or
// empty is 1, every combination. Anything but a whole number of 1 or more is
// refused, so a mistyped setting never runs a smaller or empty set quietly.
// No default argument: a test passing `undefined` must get 1, not whatever
// the environment holds.
export function parseOwnStatusSample(raw) {
  if (raw === undefined || raw === '') return 1;
  const text = String(raw);
  const n = Number(text);
  if (!/^[1-9][0-9]*$/.test(text) || !Number.isSafeInteger(n)) {
    throw new Error(`OWN_STATUS_SAMPLE is "${text}": it must be a whole number of 1 or more `
      + '(1 runs every own-status combination, 4 runs about one in four), or empty for every combination.');
  }
  return n;
}

// The sample this run takes: the one read of the environment.
export function ownStatusSample() {
  return parseOwnStatusSample(process.env.OWN_STATUS_SAMPLE);
}

// Every (path, value) one scenario holds: `writes.0.outcome`, `after.1`, and
// each array's length (`writes.length`), keyed `path=JSON(value)`.
function valueKeys(sc) {
  const keys = [];
  const walk = (v, p) => {
    if (Array.isArray(v)) {
      keys.push(`${p}.length=${v.length}`);
      v.forEach((x, i) => walk(x, `${p}.${i}`));
    } else if (v !== null && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k);
    } else {
      keys.push(`${p}=${JSON.stringify(v)}`);
    }
  };
  walk(sc, '');
  return keys;
}

// The combinations a 1-in-`every` run takes, in list order. Nothing random,
// so a run takes the same ones every time. Two steps:
//   1. the item at index i when
//      i % every === (floor(i / every) + floor(i / (every * every))) % every:
//      the offset moves on by one in each block of `every` and by one more in
//      each block of every*every, so the pick does not line up with the inner
//      loops, which repeat every 2, 4 or 8 items (a plain every-4th pick never
//      takes feed=after in the chain loop, and without the second move the pick
//      at 2 never takes two of the chain loop's four feed x order pairings);
//   2. then, walking the list in order, every combination that holds a value
//      still below its floor, half that value's fair share:
//      max(1, floor(count / every / 2)) for a value `count` combinations of
//      its loop hold, counted per loop and per path. This step is what keeps
//      every value in at 3, 5 and 7, where step 1 alone still misses some.
// At 1 it is the whole list.
export function sampleOf(all, every) {
  if (!Number.isInteger(every) || every < 1) throw new Error(`sampleOf: every must be a whole number of 1 or more, got ${every}`);
  if (every === 1) return all.slice();
  const keysOf = all.map((c) => valueKeys(c.sc).map((k) => `${c.loop}\t${k}`));
  const total = new Map();
  for (const keys of keysOf) for (const k of keys) total.set(k, (total.get(k) || 0) + 1);
  const taken = Array.from({ length: all.length }).fill(false);
  const have = new Map();
  const take = (i) => {
    taken[i] = true;
    for (const k of keysOf[i]) have.set(k, (have.get(k) || 0) + 1);
  };
  const offset = (i) => (Math.floor(i / every) + Math.floor(i / (every * every))) % every;
  all.forEach((_, i) => {
    if (i % every === offset(i)) take(i);
  });
  const floor = (k) => Math.max(1, Math.floor(total.get(k) / every / 2));
  all.forEach((_, i) => {
    if (!taken[i] && keysOf[i].some((k) => (have.get(k) || 0) < floor(k))) take(i);
  });
  return all.filter((_, i) => taken[i]);
}
