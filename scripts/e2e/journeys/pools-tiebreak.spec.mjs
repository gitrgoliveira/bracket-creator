// Pools + knockout with a MINIMUM pool size, and a pool tie that needs a
// tie-break bout (bc-e2tb). A second competition below (bc-xqtb) does the same
// with a tie over the extra place an oversized pool sends, and a third (bc-fbtb)
// with a tie over the 2nd place that "Fit the knockout" drafts one pool to send.
//
// Fixture: an individual "Pools + Knockout" competition, seven entrants, pool
// size a MINIMUM of 3, two qualifiers per pool, court A (the tournament has a
// court for each competition below too). The minimum rule
// divides the entrant count down (docs/user-guide/organisers/pool-draw.md:
// "every pool reaches the minimum and no extra pool opens for the remainder; the
// players left over join existing pools, one each"), so seven entrants make two
// pools, of 4 and of 3. A MAXIMUM of 3 would open three pools (3, 2, 2): seven
// is the smallest roster on which the two modes differ.
//
// The draw decides who is in which pool and who meets whom, so the bouts are
// scripted by the ROLE a competitor plays (their place in the pool's draw
// order), never by name, and a bout's script does not depend on which side the
// draw gives it:
//   pool of 3, players A B C   A beats B and C 1-0 (A is first, W2).
//                              B and C fight a 1-1 hikiwake. B and C end level on
//                              EVERY criterion (W0 L1 D1, PW1, PL2) for the 2nd
//                              place, which advances: the engine adds a
//                              tie-break bout between them (internal/engine/
//                              tiebreaker.go, id "Pool X-TB-N").
//   pool of 4, players P Q R S P beats Q, R and S (R by two points), Q and R beat
//                              S, and Q and R draw (Mark draw, no points). Q and R
//                              end level on W1 L1 D1 and PW1 and differ only on
//                              points lost (Q 1, R 2): the LATER criterion
//                              orders them, Q above R, so NO tie-break bout is
//                              added (CLAUDE.md, Key Algorithms: wins, losses,
//                              hikiwake, points scored, points lost).
// Expected figures and orders are tallied from these scripts, never read back
// from the app.
//
// Asserted: the pool sizes the minimum rule makes; the tie-break bout appearing
// on the court console and the Scores tab as the only bout left to score, with
// no "Match n of m" label, while the pool table (admin and public viewer) shows
// B and C level on every figure, marked tied, both at "=2nd" with no advancing
// mark; no tie-break bout for the pool settled on points lost; after the
// tie-break bout, the winner ranked above the loser and seated in the knockout
// (the loser out), on the admin pages and the public viewer.
//
// The first competition's evidence is named by the flow, as the league
// journeys name theirs: pool-tiebreak-console-up-next, -running,
// -before-finish and -after on the shiaijo route, pool-tiebreak-desk-table
// (and -table-after), -desk-bracket-before and -after on the desk, and
// pool-tiebreak-public-pools and -public-bracket on the phone.
import { test, expect } from '../fixtures/test.mjs';
import { journeyShots } from '../fixtures/shots.mjs';
import { auditLog } from '../fixtures/audit.mjs';
import { createTournament, enterTournament, login } from '../fixtures/setup.mjs';
import { createCompetition } from '../fixtures/wizard.mjs';
import { generateDraw, pasteRoster, startCompetition } from '../fixtures/competition.mjs';
import { completedRowFor, openShiaijo, sides, upNextCard } from '../fixtures/shiaijo.mjs';
import { EXPECT_TIMEOUT_MS, PUBLIC_DEVICE } from '../fixtures/devices.mjs';
import { INDIVIDUAL_FIGURES, openAdminPools, openViewerPools, playerRowFigures, poolBlocks, poolTeams, teamRow } from '../fixtures/pools.mjs';
import { ROSTER_7, editorSides, ensureRunning, inlineRunning, playScriptedBout, recordDecision } from '../fixtures/individual.mjs';
import { TEXT, circleNotice, drawnBoutNotices, recordLots } from '../fixtures/league.mjs';
import { awardIppon, finishMatch, markDraw, nextTapWrite, writeLanded, writtenMatchId } from '../fixtures/scoring.mjs';
import { scoreRows } from '../fixtures/scores.mjs';
import { bracketSlots, openCompetitionTab, openParticipants, setSeed } from '../fixtures/roster.mjs';
import { openViewer } from '../fixtures/public.mjs';
import { courtState } from '../fixtures/shared-court.mjs';

const JOURNEY = 'pools-tiebreak';
const MIN_POOL = 3;
const POOL_WINNERS = 2;
const NAMES = ROSTER_7.map(([name]) => name);
// One shiaijo per competition in this file: A to E.
const CUP_COURTS = 5;
const ORDINAL = ['1st', '2nd', '3rd', '4th'];
// A pool bout reads "Match n of m"; a tie-break bout is the bare pairing.
const POOL_MATCH_LABEL = /Match \d+ of \d+/i;

// The pool sizes the minimum rule makes: floor(n / min) pools, the remainder
// joining existing pools one each.
function minimumRuleSizes(entrants, min) {
  const pools = Math.floor(entrants / min);
  const leftover = entrants - pools * min;
  return Array.from({ length: pools }, (_, i) => min + (i < leftover ? 1 : 0)).sort((a, b) => b - a);
}

const zero = () => ({ W: 0, L: 0, D: 0, PW: 0, PL: 0 });
// The pool ranking: wins, then fewer losses, then more hikiwake, then more
// points scored, then fewer points lost. 0 means level on every criterion.
const order = (a, b) => (b.W - a.W) || (a.L - b.L) || (b.D - a.D) || (b.PW - a.PW) || (a.PL - b.PL);

// The scripted bouts of one competition and the figures they must produce:
// plan maps a sorted-pair key to { marks: { name: [waza] } } | { draw }, and
// tally is each competitor's expected W, L, D, PW, PL, tallied from the scripts.
function scripted(names = NAMES) {
  const plan = new Map();
  const tally = Object.fromEntries(names.map((n) => [n, zero()]));
  const key = (a, b) => [a, b].sort().join(' | ');

  // Script one bout and add it to the expected tally.
  function script(a, b, entry) {
    plan.set(key(a, b), entry);
    if (entry.draw) {
      tally[a].D += 1;
      tally[b].D += 1;
      return;
    }
    const pa = (entry.marks[a] || []).length;
    const pb = (entry.marks[b] || []).length;
    tally[a].PW += pa;
    tally[a].PL += pb;
    tally[b].PW += pb;
    tally[b].PL += pa;
    if (pa === pb) {
      tally[a].D += 1;
      tally[b].D += 1;
    } else {
      const [win, lose] = pa > pb ? [a, b] : [b, a];
      tally[win].W += 1;
      tally[lose].L += 1;
    }
  }

  const planFor = ({ shiro, aka }) => {
    const entry = plan.get(key(shiro, aka));
    if (!entry) throw new Error(`no scripted result for ${shiro} v ${aka}`);
    return entry.draw ? { draw: true } : { shiro: entry.marks[shiro] || [], aka: entry.marks[aka] || [] };
  };
  return { tally, script, planFor };
}

// The pools the draw made, as the competitor names in each pool's draw order,
// the largest pool first; asserts the sizes the draw was meant to make.
async function readDrawnPools(page, compId, want, names = NAMES) {
  await openAdminPools(page, compId);
  await expect(poolBlocks(page)).toHaveCount(want.length);
  const read = [];
  for (let i = 0; i < want.length; i += 1) {
    const drawn = await poolTeams(poolBlocks(page).nth(i));
    read.push(drawn.map((t) => names.find((n) => t.includes(n))));
  }
  const pools = read.sort((a, b) => b.length - a.length);
  expect(pools.map((p) => p.length), 'the draw cut the pools the minimum rule describes').toEqual(want);
  expect(pools.flat().sort(), 'every entrant is in exactly one pool').toEqual([...names].sort());
  return pools;
}

// The competitor the tie-break bout is between: the pairing on court `court`'s
// console, whether the bout waits as Next or already runs in the editor.
async function tieBreakPairingOn(page, court, between) {
  await openShiaijo(page, court);
  let pair = null;
  await expect.poll(async () => {
    pair = (await inlineRunning(page))
      ? await editorSides(page).catch(() => null)
      : await sides(upNextCard(page)).catch(() => null);
    return pair && [pair.shiro, pair.aka].sort();
  }, { message: 'the court holds the tie-break bout', timeout: EXPECT_TIMEOUT_MS }).toEqual([...between].sort());
  return pair;
}

async function expectTable(page, where, names, want) {
  for (const name of names) {
    await expect.poll(() => playerRowFigures(page, name), { message: `${where}: ${name}` })
      .toMatchObject(want(name));
  }
}

test.describe.configure({ mode: 'serial' });

test.describe('pools: minimum pool size and a tie-break bout', () => {
  let shot;
  let compId;
  const audit = auditLog(JOURNEY);
  const { record } = audit;

  // Draw order of each pool as the draw made it, the pool of 4 first.
  let big;
  let small;
  const { tally, script, planFor } = scripted();
  // Set once the tie-break bout is on the console.
  let tb;
  // Who won the tie-break bout, who lost it.
  let tbWinner;
  let tbLoser;

  test.beforeAll(() => {
    shot = journeyShots(JOURNEY);
  });

  test.afterAll(() => audit.flush());

  const tieBreakPairing = (page) => tieBreakPairingOn(page, 'A', [tb.b, tb.c]);

  test('seed: seven entrants, pool size a minimum of 3, the draw makes a pool of 4 and a pool of 3', async ({ page }) => {
    await createTournament(page, { name: 'Pools Tiebreak Cup', courts: CUP_COURTS });
    compId = await createCompetition(page, {
      name: 'Minimum Pools', kind: 'individual', format: 'mixed', poolSizeMode: 'minimum', poolSize: MIN_POOL,
      poolWinners: POOL_WINNERS, courts: ['A'],
    });
    await pasteRoster(page, compId, ROSTER_7);
    await generateDraw(page, compId);
    await startCompetition(page, compId);

    const want = minimumRuleSizes(NAMES.length, MIN_POOL);
    expect(want, 'the rule makes two pools, 4 and 3 (a maximum of 3 would make 3, 2 and 2)').toEqual([4, 3]);
    const pools = await readDrawnPools(page, compId, want);
    [big, small] = pools;
    record({ journey: JOURNEY, step: 'draw', action: 'pool sizes', rule: `floor(7 / ${MIN_POOL}) pools, leftover joins one each`, pools,
      screenshot: await shot(page, 'pools-drawn') });

    // The scripts, by role (draw order within the pool).
    const [A, B, C] = small;
    const [P, Q, R, S] = big;
    script(A, B, { marks: { [A]: ['M'] } });
    script(A, C, { marks: { [A]: ['M'] } });
    script(B, C, { marks: { [B]: ['M'], [C]: ['M'] } });
    script(P, Q, { marks: { [P]: ['M'] } });
    script(P, R, { marks: { [P]: ['M', 'K'] } });
    script(P, S, { marks: { [P]: ['M'] } });
    script(Q, S, { marks: { [Q]: ['M'] } });
    script(R, S, { marks: { [R]: ['M'] } });
    script(Q, R, { draw: true });
    tb = { a: A, b: B, c: C };
    // Level on every criterion, by construction.
    expect(order(tally[B], tally[C]), 'B and C are level on every criterion').toBe(0);
    // Q and R are level on W, L, D, PW and apart on PL only.
    expect(['W', 'L', 'D', 'PW'].map((f) => tally[Q][f]), 'Q and R agree up to points scored')
      .toEqual(['W', 'L', 'D', 'PW'].map((f) => tally[R][f]));
    expect(tally[Q].PL < tally[R].PL, 'points lost alone orders Q above R').toBe(true);
  });

  test('play the nine regular bouts on the court console', async ({ page }) => {
    await login(page);
    await openShiaijo(page, 'A');
    for (let n = 1; n <= 9; n += 1) {
      const played = await test.step(`regular bout ${n}`, () => playScriptedBout(page, planFor));
      record({ journey: JOURNEY, step: `bout ${n}`, action: 'Finish', shiro: played.shiro, aka: played.aka, plan: played.plan });
    }
    await shot(page, 'regular-bouts-done');
  });

  test('the level pair: a tie-break bout is added, and the table shows them level until it is fought', async ({ page, browser, baseURL }) => {
    await login(page);
    const pair = await tieBreakPairing(page);
    record({ journey: JOURNEY, step: 'tie-break', action: 'on the court console', pair, screenshot: await shot(page, 'pool-tiebreak-console-up-next', { fullPage: true }) });
    const card = (await inlineRunning(page)) ? page.locator('.editor-modal__meta').first() : upNextCard(page);
    expect((await card.innerText()), 'a tie-break bout carries no "Match n of m"').not.toMatch(POOL_MATCH_LABEL);

    // The Scores tab: it is the one bout left to score.
    await openCompetitionTab(page, compId, 'scores');
    await expect(scoreRows(page).first()).toBeVisible();
    const toScore = scoreRows(page).filter({ has: page.getByRole('button', { name: /^Score$/ }) });
    await expect(toScore, 'the tie-break bout is the only bout left to score').toHaveCount(1);
    await expect(toScore.first()).toContainText(tb.b);
    await expect(toScore.first()).toContainText(tb.c);
    expect(await toScore.first().innerText()).not.toMatch(POOL_MATCH_LABEL);
    await shot(page, 'pool-tiebreak-desk-scores');

    // The pool table: B and C level on every figure, marked tied, sharing ONE
    // place (=2nd) with no advancing mark on either, since the tie-break bout
    // decides which of them goes through; A first and advancing. The public
    // viewer's table reads the same.
    const level = (name) => ({ ...tally[name], rank: '=2nd', advancing: false, tied: true });
    await openAdminPools(page, compId);
    await expectTable(page, 'admin Pools tab', [tb.b, tb.c], level);
    const rows = { b: await playerRowFigures(page, tb.b), c: await playerRowFigures(page, tb.c) };
    record({ journey: JOURNEY, step: 'tie-break', action: 'table before the bout', columns: INDIVIDUAL_FIGURES, rows, screenshot: await shot(page, 'pool-tiebreak-desk-table', { fullPage: true }) });
    await expectTable(page, 'admin Pools tab', [tb.a], (n) => ({ ...tally[n], rank: '1st', advancing: true, tied: false }));
    const spectator = await browser.newContext({ ...PUBLIC_DEVICE, baseURL });
    try {
      const phone = await spectator.newPage();
      await openViewerPools(phone, compId);
      await expectTable(phone, 'public viewer Pools tab', [tb.b, tb.c], level);
      await expectTable(phone, 'public viewer Pools tab', [tb.a], (n) => ({ ...tally[n], rank: '1st', advancing: true, tied: false }));
    } finally {
      await spectator.close();
    }

    // The pool of 4: Q above R on points lost alone, no tie, no bout for them.
    const [P, Q, R, S] = big;
    const ranked = [P, Q, R, S];
    expect([...big].sort((x, y) => order(tally[x], tally[y])), 'the tally orders P, Q, R, S').toEqual(ranked);
    await expectTable(page, 'admin Pools tab', big, (n) => ({
      ...tally[n], rank: ORDINAL[ranked.indexOf(n)], advancing: ranked.indexOf(n) < POOL_WINNERS, tied: false,
    }));
    await shot(page, 'admin-pools-points-lost-order', { fullPage: true });

    // The bracket: the tied place is not seated yet (it waits for the tie-break).
    await openCompetitionTab(page, compId, 'bracket');
    // Read until the settled pool's two qualifiers are seated, so a refetch
    // still to land cannot make the tied pool's absence a false pass.
    const settled = (slots) => {
      const names = Object.values(slots).map((s) => s.name);
      return names.includes(ranked[0]) && names.includes(ranked[1]);
    };
    const seated = Object.values(await bracketSlots(page, settled)).map((s) => s.name);
    record({ journey: JOURNEY, step: 'tie-break', action: 'bracket before the bout', seated, screenshot: await shot(page, 'pool-tiebreak-desk-bracket-before') });
    expect(seated, 'the pool of 4 is settled: its two qualifiers are seated').toEqual(expect.arrayContaining([ranked[0], ranked[1]]));
    for (const name of [tb.b, tb.c]) {
      expect(seated, `${name} is not seated while the tie is open`).not.toContain(name);
    }
  });

  test('score the tie-break bout: the winner ranks above the loser', async ({ page }) => {
    await login(page);
    const pair = await tieBreakPairing(page);
    // The bout starts from its Next card unless a Finish + Start Next already did.
    const running = await ensureRunning(page);
    expect(running, 'the tie-break bout runs on the court').toEqual(pair);
    record({ journey: JOURNEY, step: 'tie-break', action: 'running on the court console', pair,
      screenshot: await shot(page, 'pool-tiebreak-console-running', { fullPage: true }) });
    // The last of the pair in the draw (role C) wins, one men: the table
    // read them level, so the bout, not the draw order, decides the place.
    const side = pair.shiro === tb.c ? 'shiro' : 'aka';
    tbWinner = pair[side];
    tbLoser = pair[side === 'shiro' ? 'aka' : 'shiro'];
    expect(tbWinner, 'role C wins the tie-break bout').toBe(tb.c);
    const wrote = nextTapWrite(page);
    await awardIppon(page, side, 'M');
    const res = await writeLanded(wrote, 'the tie-break bout\'s first mark');
    const id = writtenMatchId(res);
    expect(id, 'the bout is the pool\'s supplementary bout').toMatch(/^Pool [A-Z]-TB-\d+$/);
    await shot(page, 'pool-tiebreak-console-before-finish', { fullPage: true });
    await finishMatch(page);
    await expect(completedRowFor(page, pair)).toBeVisible();
    record({ journey: JOURNEY, step: 'tie-break', action: 'Finish', id, winner: tbWinner, loser: tbLoser,
      screenshot: await shot(page, 'pool-tiebreak-console-after', { fullPage: true }) });

    await openAdminPools(page, compId);
    await expectOrdered(page, 'admin Pools tab');
    await shot(page, 'pool-tiebreak-desk-table-after', { fullPage: true });
  });

  // After the tie-break bout: the pool of 3 is A, the winner, the loser; the
  // level pair is no longer marked tied; the pool of 4 is unchanged.
  async function expectOrdered(page, where) {
    const [A] = [tb.a];
    const first = [A, tbWinner, tbLoser];
    await expectTable(page, where, first, (n) => ({
      rank: ORDINAL[first.indexOf(n)], advancing: first.indexOf(n) < POOL_WINNERS, tied: false,
    }));
    const [P, Q, R, S] = big;
    const ranked = [P, Q, R, S];
    await expectTable(page, where, ranked, (n) => ({
      ...tally[n], rank: ORDINAL[ranked.indexOf(n)], advancing: ranked.indexOf(n) < POOL_WINNERS, tied: false,
    }));
    record({ journey: JOURNEY, step: 'tie-break', action: `table after the bout (${where})`,
      rows: Object.fromEntries(await Promise.all(first.map(async (n) => [n, await playerRowFigures(page, n)]))) });
  }

  test('the winner, not the loser, is seated in the knockout: admin and public viewer', async ({ page, browser, baseURL }) => {
    await login(page);
    const qualifiers = [big[0], big[1], tb.a, tbWinner].sort();
    // Roster names only, so an unresolved placeholder never counts as seated.
    const seatedIn = async (p) => Object.values(await bracketSlots(p, (slots) => Object.values(slots).filter((s) => NAMES.includes(s.name)).length === 4))
      .map((s) => s.name).filter((n) => NAMES.includes(n)).sort();
    await openCompetitionTab(page, compId, 'bracket');
    expect(await seatedIn(page), 'the admin bracket seats the four qualifiers').toEqual(qualifiers);
    await shot(page, 'pool-tiebreak-desk-bracket-after');

    const spectator = await browser.newContext({ ...PUBLIC_DEVICE, baseURL });
    try {
      const phone = await spectator.newPage();
      await openViewerPools(phone, compId);
      await expectOrdered(phone, 'public viewer Pools tab');
      await shot(phone, 'pool-tiebreak-public-pools', { fullPage: true });
      await openViewer(phone, compId);
      await phone.getByRole('button', { name: 'Bracket' }).tap();
      expect(await seatedIn(phone), 'the public bracket seats the same four').toEqual(qualifiers);
      await shot(phone, 'pool-tiebreak-public-bracket');
    } finally {
      await spectator.close();
    }
    expect(qualifiers, 'the tie-break loser is out').not.toContain(tbLoser);
    record({ journey: JOURNEY, step: 'knockout', action: 'seated', qualifiers, out: [tbLoser, big[2], big[3]] });
  });
});

// bc-xqtb: Knockout qualifiers "Oversized send +1" (larger-pools). The pool of 4
// is over the minimum of 3, so it sends one more than the 1 Winners per pool
// (the wizard locks that field at 1): its 1st and its 2nd. The 2nd is the extra
// place, and a tie over it decides who goes through exactly as any other
// qualifying place does, so it is owed a tie-break bout. It runs on court B,
// beside the competition above, in the same tournament.
//
//   pool of 3, players A B C   A beats B and C, B beats C: no tie. A is first
//                              and the pool's one qualifier.
//   pool of 4, players P Q R S P beats Q, R and S, Q and R beat S 1-0, and Q and
//                              R draw. Q and R end level on every criterion
//                              (W1 L1 D1, PW1, PL1) for 2nd, the extra place.
// Asserted: the tie-break bout appearing as the only bout left to score; Q and
// R both at "=2nd" with no advancing mark on admin and phone, and neither
// seated in the knockout meanwhile; after the bout, the winner ranked 2nd,
// marked advancing and seated, the loser out.
const JOURNEY_EXTRA = 'pools-tiebreak-extra-place';
const EXTRA_COURT = 'B';

test.describe('pools: a tie over the extra qualifier place of an oversized pool', () => {
  let shot;
  let compId;
  const audit = auditLog(JOURNEY_EXTRA);
  const { record } = audit;
  let big;
  let small;
  const { tally, script, planFor } = scripted();
  let tb;
  let tbWinner;
  let tbLoser;

  test.beforeAll(() => {
    shot = journeyShots(JOURNEY_EXTRA);
  });

  test.afterAll(() => audit.flush());

  const tieBreakPairing = (page) => tieBreakPairingOn(page, EXTRA_COURT, [tb.q, tb.r]);

  test('seed: Oversized send +1, seven entrants, the draw makes a pool of 4 and a pool of 3', async ({ page }) => {
    await enterTournament(page, { name: 'Pools Tiebreak Cup', courts: CUP_COURTS });
    compId = await createCompetition(page, {
      name: 'Extra Place Pools', kind: 'individual', format: 'mixed', poolSizeMode: 'minimum', poolSize: MIN_POOL,
      poolWinners: 1, extraQualifiers: 'larger-pools', courts: [EXTRA_COURT],
    });
    await pasteRoster(page, compId, ROSTER_7);
    await generateDraw(page, compId);
    await startCompetition(page, compId);

    const pools = await readDrawnPools(page, compId, minimumRuleSizes(NAMES.length, MIN_POOL));
    [big, small] = pools;
    record({ journey: JOURNEY_EXTRA, step: 'draw', action: 'pool sizes', pools, screenshot: await shot(page, 'pools-drawn') });

    const [A, B, C] = small;
    const [P, Q, R, S] = big;
    script(A, B, { marks: { [A]: ['M'] } });
    script(A, C, { marks: { [A]: ['M'] } });
    script(B, C, { marks: { [B]: ['M'] } });
    script(P, Q, { marks: { [P]: ['M'] } });
    script(P, R, { marks: { [P]: ['M'] } });
    script(P, S, { marks: { [P]: ['M'] } });
    script(Q, S, { marks: { [Q]: ['M'] } });
    script(R, S, { marks: { [R]: ['M'] } });
    script(Q, R, { draw: true });
    tb = { a: A, p: P, q: Q, r: R, s: S };
    expect(order(tally[Q], tally[R]), 'Q and R are level on every criterion').toBe(0);
    expect(order(tally[P], tally[Q]) < 0 && order(tally[Q], tally[S]) < 0, 'P is above them and S below').toBe(true);
  });

  test('play the nine regular bouts on court B', async ({ page }) => {
    await login(page);
    await openShiaijo(page, EXTRA_COURT);
    for (let n = 1; n <= 9; n += 1) {
      const played = await test.step(`regular bout ${n}`, () => playScriptedBout(page, planFor));
      record({ journey: JOURNEY_EXTRA, step: `bout ${n}`, action: 'Finish', shiro: played.shiro, aka: played.aka, plan: played.plan });
    }
    await shot(page, 'regular-bouts-done');
  });

  test('the level pair over the extra place: a tie-break bout is added, and both read =2nd until it is fought', async ({ page, browser, baseURL }) => {
    await login(page);
    const pair = await tieBreakPairing(page);
    record({ journey: JOURNEY_EXTRA, step: 'tie-break', action: 'on the court console', pair, screenshot: await shot(page, 'tie-break-on-console') });
    const card = (await inlineRunning(page)) ? page.locator('.editor-modal__meta').first() : upNextCard(page);
    expect((await card.innerText()), 'a tie-break bout carries no "Match n of m"').not.toMatch(POOL_MATCH_LABEL);

    await openCompetitionTab(page, compId, 'scores');
    await expect(scoreRows(page).first()).toBeVisible();
    const toScore = scoreRows(page).filter({ has: page.getByRole('button', { name: /^Score$/ }) });
    await expect(toScore, 'the tie-break bout is the only bout left to score').toHaveCount(1);
    await expect(toScore.first()).toContainText(tb.q);
    await expect(toScore.first()).toContainText(tb.r);
    expect(await toScore.first().innerText()).not.toMatch(POOL_MATCH_LABEL);

    // Q and R share 2nd, the extra place, with no advancing mark on either; P
    // first and advancing, S last. The pool of 3 is settled: one qualifier.
    const level = (name) => ({ ...tally[name], rank: '=2nd', advancing: false, tied: true });
    const settled = (name) => ({ ...tally[name], rank: '4th', advancing: false, tied: false });
    const first = (name) => ({ ...tally[name], rank: '1st', advancing: true, tied: false });
    const smallRanked = small;
    const smallRank = (name) => ({
      ...tally[name], rank: ORDINAL[smallRanked.indexOf(name)], advancing: smallRanked.indexOf(name) < 1, tied: false,
    });
    const expectPools = async (p, where) => {
      await expectTable(p, where, [tb.q, tb.r], level);
      await expectTable(p, where, [tb.p], first);
      await expectTable(p, where, [tb.s], settled);
      await expectTable(p, where, small, smallRank);
    };
    await openAdminPools(page, compId);
    await expectPools(page, 'admin Pools tab');
    record({ journey: JOURNEY_EXTRA, step: 'tie-break', action: 'table before the bout', columns: INDIVIDUAL_FIGURES,
      rows: { q: await playerRowFigures(page, tb.q), r: await playerRowFigures(page, tb.r) },
      screenshot: await shot(page, 'admin-pools-level', { fullPage: true }) });
    const spectator = await browser.newContext({ ...PUBLIC_DEVICE, baseURL });
    try {
      const phone = await spectator.newPage();
      await openViewerPools(phone, compId);
      await expectPools(phone, 'public viewer Pools tab');
      await shot(phone, 'viewer-pools-level', { fullPage: true });
    } finally {
      await spectator.close();
    }

    // The bracket: the pool of 3 is seated, the pool of 4 waits for the bout.
    await openCompetitionTab(page, compId, 'bracket');
    const seatedNames = async (until) => Object.values(await bracketSlots(page, until)).map((s) => s.name);
    const seated = await seatedNames((slots) => Object.values(slots).some((s) => s.name === small[0]));
    record({ journey: JOURNEY_EXTRA, step: 'tie-break', action: 'bracket before the bout', seated, screenshot: await shot(page, 'admin-bracket-before') });
    expect(seated, 'the pool of 3 is settled: its qualifier is seated').toContain(small[0]);
    for (const name of [tb.q, tb.r]) {
      expect(seated, `${name} is not seated while the tie over the extra place is open`).not.toContain(name);
    }
  });

  test('score the tie-break bout: the winner takes the extra place', async ({ page }) => {
    await login(page);
    const pair = await tieBreakPairing(page);
    const running = await ensureRunning(page);
    expect(running, 'the tie-break bout runs on the court').toEqual(pair);
    // Role R wins, one men: the table read them level, so the bout, not the
    // draw order, decides the place.
    const side = pair.shiro === tb.r ? 'shiro' : 'aka';
    tbWinner = pair[side];
    tbLoser = pair[side === 'shiro' ? 'aka' : 'shiro'];
    expect(tbWinner, 'role R wins the tie-break bout').toBe(tb.r);
    const wrote = nextTapWrite(page);
    await awardIppon(page, side, 'M');
    const res = await writeLanded(wrote, 'the tie-break bout\'s first mark');
    const id = writtenMatchId(res);
    expect(id, 'the bout is the pool\'s supplementary bout').toMatch(/^Pool [A-Z]-TB-\d+$/);
    await finishMatch(page);
    await expect(completedRowFor(page, pair)).toBeVisible();
    record({ journey: JOURNEY_EXTRA, step: 'tie-break', action: 'Finish', id, winner: tbWinner, loser: tbLoser,
      screenshot: await shot(page, 'tie-break-finished') });

    await openAdminPools(page, compId);
    await expectOrdered(page, 'admin Pools tab');
    await shot(page, 'admin-pools-after', { fullPage: true });
  });

  // After the bout: P, the winner, the loser, S; only P and the winner advance
  // from the pool of 4, and the pool of 3 sends its first alone.
  async function expectOrdered(page, where) {
    const ranked = [tb.p, tbWinner, tbLoser, tb.s];
    await expectTable(page, where, ranked, (n) => ({
      rank: ORDINAL[ranked.indexOf(n)], advancing: ranked.indexOf(n) < 2, tied: false,
    }));
    await expectTable(page, where, small, (n) => ({
      ...tally[n], rank: ORDINAL[small.indexOf(n)], advancing: small.indexOf(n) < 1, tied: false,
    }));
  }

  test('the winner, not the loser, is seated in the knockout: admin and public viewer', async ({ page, browser, baseURL }) => {
    await login(page);
    const qualifiers = [tb.p, tbWinner, small[0]].sort();
    const seatedIn = async (p) => {
      const slots = await bracketSlots(p, (read) => {
        const names = Object.values(read).map((s) => s.name);
        return qualifiers.every((q) => names.includes(q));
      });
      return Object.values(slots).map((s) => s.name).filter((n) => NAMES.includes(n)).sort();
    };
    await openCompetitionTab(page, compId, 'bracket');
    expect(await seatedIn(page), 'the admin bracket seats the three qualifiers').toEqual(qualifiers);
    await shot(page, 'admin-bracket-after');

    const spectator = await browser.newContext({ ...PUBLIC_DEVICE, baseURL });
    try {
      const phone = await spectator.newPage();
      await openViewerPools(phone, compId);
      await expectOrdered(phone, 'public viewer Pools tab');
      await openViewer(phone, compId);
      await phone.getByRole('button', { name: 'Bracket' }).tap();
      expect(await seatedIn(phone), 'the public bracket seats the same three').toEqual(qualifiers);
      await shot(phone, 'viewer-bracket-after');
    } finally {
      await spectator.close();
    }
    expect(qualifiers, 'the tie-break loser is out').not.toContain(tbLoser);
    record({ journey: JOURNEY_EXTRA, step: 'knockout', action: 'seated', qualifiers, out: [tbLoser, tb.s, small[1], small[2]] });
  });
});

// bc-fbtb: Knockout qualifiers "Fit the knockout" (fill-bracket). Nine entrants
// at a minimum of 3 make three pools of 3, which would send three qualifiers
// into a four-slot bracket with a bye. The draw fills the gap by DRAFTING one
// pool to send its 2nd as well, and it drafts a SEEDED pool first, so seeding
// one entrant says which pool: the one holding them. A tie over that pool's 2nd
// decides who takes the drafted place, so it is owed a tie-break bout; the same
// tie in a pool that was not drafted shares its place with no bout. It runs on
// court C, beside the competitions above, in the same tournament.
//
//   drafted pool, A B C      A beats B and C; B and C draw 1-1: level on every
//                            criterion for 2nd, the drafted place.
//   undrafted pool, D E F    D beats E and F; E and F draw 1-1: the same tie,
//                            but 2nd sends nobody here.
//   undrafted pool, G H I    G beats H and I, H beats I: no tie.
// Asserted: the drafted pool's tie-break bout as the only bout left to score (so
// the undrafted pool's identical tie got none); B and C at "=2nd" with a title
// naming the bout, E and F at "=2nd" with a title naming no bout, none of the
// four marked advancing; neither B nor C seated in the knockout while the bout
// is open; after it, the winner ranked 2nd, marked advancing and seated beside
// the three pool winners in the four-slot bracket, the loser out.
const JOURNEY_FILL = 'pools-tiebreak-fit-the-knockout';
const FILL_COURT = 'C';
const ROSTER_9 = [
  ['Akio Tanabe', 'Tokyo Kai'], ['Bruno Lopes', 'Lisbon Kan'], ['Chika Moriya', 'Nara Dojo'],
  ['Daigo Hirano', 'Chiba Kai'], ['Emi Kashima', 'Himeji Kan'], ['Farid Nasser', 'Cairo Dojo'],
  ['Gen Yamada', 'Akita Kai'], ['Hugo Brandt', 'Bonn Kan'], ['Iris Okada', 'Gifu Dojo'],
];
const NAMES_9 = ROSTER_9.map(([name]) => name);
const SEEDED = NAMES_9[0];

test.describe('pools: a tie over the 2nd place a Fit the knockout draw drafted', () => {
  let shot;
  let compId;
  const audit = auditLog(JOURNEY_FILL);
  const { record } = audit;
  let drafted;
  let tied;
  let clean;
  const { tally, script, planFor } = scripted(NAMES_9);
  let tb;
  let tbWinner;
  let tbLoser;

  test.beforeAll(() => {
    shot = journeyShots(JOURNEY_FILL);
  });

  test.afterAll(() => audit.flush());

  const tieBreakPairing = (page) => tieBreakPairingOn(page, FILL_COURT, [tb.b, tb.c]);
  const badgeTitle = (page, name) => teamRow(page, name).locator('.rank-badge').getAttribute('title');

  test('seed: Fit the knockout, nine entrants with one seed, the draw makes three pools of 3', async ({ page }) => {
    await enterTournament(page, { name: 'Pools Tiebreak Cup', courts: CUP_COURTS });
    compId = await createCompetition(page, {
      name: 'Fit Knockout Pools', kind: 'individual', format: 'mixed', poolSizeMode: 'minimum', poolSize: MIN_POOL,
      poolWinners: 1, extraQualifiers: 'fill-bracket', courts: [FILL_COURT],
    });
    await pasteRoster(page, compId, ROSTER_9);
    await openParticipants(page, compId);
    await setSeed(page, SEEDED, 1);
    await generateDraw(page, compId);
    await startCompetition(page, compId);

    const pools = await readDrawnPools(page, compId, [3, 3, 3], NAMES_9);
    drafted = pools.find((p) => p.includes(SEEDED));
    expect(drafted, 'the seeded entrant is in one of the pools').toBeTruthy();
    [tied, clean] = pools.filter((p) => p !== drafted);
    record({ journey: JOURNEY_FILL, step: 'draw', action: 'pools', pools, seeded: SEEDED, drafted,
      screenshot: await shot(page, 'pools-drawn') });

    const [A, B, C] = drafted;
    const [D, E, F] = tied;
    const [G, H, I] = clean;
    script(A, B, { marks: { [A]: ['M'] } });
    script(A, C, { marks: { [A]: ['M'] } });
    script(B, C, { marks: { [B]: ['M'], [C]: ['M'] } });
    script(D, E, { marks: { [D]: ['M'] } });
    script(D, F, { marks: { [D]: ['M'] } });
    script(E, F, { marks: { [E]: ['M'], [F]: ['M'] } });
    script(G, H, { marks: { [G]: ['M'] } });
    script(G, I, { marks: { [G]: ['M'] } });
    script(H, I, { marks: { [H]: ['M'] } });
    tb = { a: A, b: B, c: C, d: D, e: E, f: F, g: G, h: H, i: I };
    expect(order(tally[B], tally[C]), 'B and C are level on every criterion').toBe(0);
    expect(order(tally[E], tally[F]), 'E and F are level on every criterion').toBe(0);
  });

  test('play the nine regular bouts on court C', async ({ page }) => {
    await login(page);
    await openShiaijo(page, FILL_COURT);
    for (let n = 1; n <= 9; n += 1) {
      const played = await test.step(`regular bout ${n}`, () => playScriptedBout(page, planFor));
      record({ journey: JOURNEY_FILL, step: `bout ${n}`, action: 'Finish', shiro: played.shiro, aka: played.aka, plan: played.plan });
    }
    await shot(page, 'regular-bouts-done');
  });

  test('the drafted pool\'s level pair is owed a bout; the same tie in an undrafted pool is not', async ({ page, browser, baseURL }) => {
    await login(page);
    const pair = await tieBreakPairing(page);
    record({ journey: JOURNEY_FILL, step: 'tie-break', action: 'on the console of court C', pair, screenshot: await shot(page, 'tie-break-on-console') });

    // The Scores tab: the drafted pool's bout is the one bout left to score,
    // which also says the undrafted pool's level pair was given none.
    await openCompetitionTab(page, compId, 'scores');
    await expect(scoreRows(page).first()).toBeVisible();
    const toScore = scoreRows(page).filter({ has: page.getByRole('button', { name: /^Score$/ }) });
    await expect(toScore, 'the drafted pool\'s tie-break bout is the only bout left to score').toHaveCount(1);
    await expect(toScore.first()).toContainText(tb.b);
    await expect(toScore.first()).toContainText(tb.c);

    const level = (name) => ({ ...tally[name], rank: '=2nd', advancing: false, tied: true });
    const ranked = (list) => (name) => ({
      ...tally[name], rank: ORDINAL[list.indexOf(name)], advancing: list.indexOf(name) < 1, tied: false,
    });
    const expectPools = async (p, where) => {
      await expectTable(p, where, [tb.b, tb.c], level);
      await expectTable(p, where, [tb.e, tb.f], level);
      await expectTable(p, where, [tb.a], ranked([tb.a]));
      await expectTable(p, where, [tb.d], ranked([tb.d]));
      await expectTable(p, where, clean, ranked(clean));
      // The title says whether a bout decides it: only the drafted pool's tie.
      expect(await badgeTitle(p, tb.b), `${where}: the drafted pool's level pair names the bout`).toMatch(/tie-break bout decides the order/);
      expect(await badgeTitle(p, tb.e), `${where}: the undrafted pool's level pair names no bout`).toBe('Level on every criterion');
    };
    await openAdminPools(page, compId);
    await expectPools(page, 'admin Pools tab');
    record({ journey: JOURNEY_FILL, step: 'tie-break', action: 'table before the bout', columns: INDIVIDUAL_FIGURES,
      rows: { b: await playerRowFigures(page, tb.b), e: await playerRowFigures(page, tb.e) },
      screenshot: await shot(page, 'admin-pools-level', { fullPage: true }) });
    const spectator = await browser.newContext({ ...PUBLIC_DEVICE, baseURL });
    try {
      const phone = await spectator.newPage();
      await openViewerPools(phone, compId);
      await expectPools(phone, 'public viewer Pools tab');
      await shot(phone, 'viewer-pools-level', { fullPage: true });
    } finally {
      await spectator.close();
    }

    // The bracket: the two undrafted pools' winners are seated; the drafted
    // pool waits for the bout, so neither of its level pair is seated.
    await openCompetitionTab(page, compId, 'bracket');
    const seated = Object.values(await bracketSlots(page, (slots) => {
      const names = Object.values(slots).map((x) => x.name);
      return names.includes(tb.d) && names.includes(tb.g);
    })).map((x) => x.name);
    record({ journey: JOURNEY_FILL, step: 'tie-break', action: 'bracket before the bout', seated, screenshot: await shot(page, 'admin-bracket-before') });
    expect(seated, 'the undrafted pools are settled: their winners are seated').toEqual(expect.arrayContaining([tb.d, tb.g]));
    for (const name of [tb.b, tb.c]) {
      expect(seated, `${name} is not seated while the tie over the drafted 2nd is open`).not.toContain(name);
    }
  });

  test('score the tie-break bout: the winner takes the drafted place', async ({ page }) => {
    await login(page);
    const pair = await tieBreakPairing(page);
    const running = await ensureRunning(page);
    expect(running, 'the tie-break bout runs on the court').toEqual(pair);
    // Role C wins, one men: the table read them level, so the bout, not the
    // draw order, decides the place.
    const side = pair.shiro === tb.c ? 'shiro' : 'aka';
    tbWinner = pair[side];
    tbLoser = pair[side === 'shiro' ? 'aka' : 'shiro'];
    expect(tbWinner, 'role C wins the tie-break bout').toBe(tb.c);
    const wrote = nextTapWrite(page);
    await awardIppon(page, side, 'M');
    const res = await writeLanded(wrote, 'the tie-break bout\'s first mark');
    const id = writtenMatchId(res);
    expect(id, 'the bout is the pool\'s supplementary bout').toMatch(/^Pool [A-Z]-TB-\d+$/);
    await finishMatch(page);
    await expect(completedRowFor(page, pair)).toBeVisible();
    record({ journey: JOURNEY_FILL, step: 'tie-break', action: 'Finish', id, winner: tbWinner, loser: tbLoser,
      screenshot: await shot(page, 'tie-break-finished') });

    await openAdminPools(page, compId);
    await expectOrdered(page, 'admin Pools tab');
    await shot(page, 'admin-pools-after', { fullPage: true });
  });

  // After the bout: the drafted pool is A, the winner, the loser, with the
  // first two advancing; the undrafted pools are as they were.
  async function expectOrdered(page, where) {
    const first = [tb.a, tbWinner, tbLoser];
    await expectTable(page, where, first, (n) => ({
      rank: ORDINAL[first.indexOf(n)], advancing: first.indexOf(n) < 2, tied: false,
    }));
    await expectTable(page, where, [tb.d], (n) => ({ ...tally[n], rank: '1st', advancing: true, tied: false }));
    await expectTable(page, where, [tb.e, tb.f], (n) => ({ ...tally[n], rank: '=2nd', advancing: false, tied: true }));
    await expectTable(page, where, clean, (n) => ({
      ...tally[n], rank: ORDINAL[clean.indexOf(n)], advancing: clean.indexOf(n) < 1, tied: false,
    }));
  }

  test('the winner, not the loser, is seated in the knockout: admin and public viewer', async ({ page, browser, baseURL }) => {
    await login(page);
    const qualifiers = [tb.a, tbWinner, tb.d, tb.g].sort();
    const seatedIn = async (p) => {
      const slots = await bracketSlots(p, (read) => {
        const names = Object.values(read).map((x) => x.name);
        return qualifiers.every((q) => names.includes(q));
      });
      return Object.values(slots).map((x) => x.name).filter((n) => NAMES_9.includes(n)).sort();
    };
    await openCompetitionTab(page, compId, 'bracket');
    expect(await seatedIn(page), 'the admin bracket seats the four qualifiers').toEqual(qualifiers);
    await shot(page, 'admin-bracket-after');

    const spectator = await browser.newContext({ ...PUBLIC_DEVICE, baseURL });
    try {
      const phone = await spectator.newPage();
      await openViewerPools(phone, compId);
      await expectOrdered(phone, 'public viewer Pools tab');
      await openViewer(phone, compId);
      await phone.getByRole('button', { name: 'Bracket' }).tap();
      expect(await seatedIn(phone), 'the public bracket seats the same four').toEqual(qualifiers);
      await shot(phone, 'viewer-bracket-after');
    } finally {
      await spectator.close();
    }
    expect(qualifiers, 'the tie-break loser is out').not.toContain(tbLoser);
    record({ journey: JOURNEY_FILL, step: 'knockout', action: 'seated', qualifiers, out: [tbLoser, tb.e, tb.f, tb.h, tb.i] });
  });
});

// A pool tie-break bout saved as a DRAW (Mark draw, then Finish). The same pools
// and scripts as the first competition, on court D. A league's tie-breaker bout
// needs a winner, so the editor does not offer a draw there (a draw saved before
// that rule gets the same notice); a Pools + Knockout competition's tie-breaker
// can still be saved as a draw, and the Pools tab then names the bout (Open
// bout, Fight it again). This walk records what the pool table, the knockout
// and the court show once the drawn bout is saved, and asserts that notice.
const JOURNEY_DRAWN = 'pools-tiebreak-drawn';
const DRAWN_COURT = 'D';

test.describe('pools: a tie-break bout saved as a draw', () => {
  let shot;
  let compId;
  const audit = auditLog(JOURNEY_DRAWN);
  const { record } = audit;
  let big;
  let small;
  const { tally, script, planFor } = scripted();
  let tb;

  test.beforeAll(() => {
    shot = journeyShots(JOURNEY_DRAWN);
  });

  test.afterAll(() => audit.flush());

  test('seed: seven entrants, pool size a minimum of 3, on court D', async ({ page }) => {
    await enterTournament(page, { name: 'Pools Tiebreak Cup', courts: CUP_COURTS });
    compId = await createCompetition(page, {
      name: 'Drawn Tiebreak Pools', kind: 'individual', format: 'mixed', poolSizeMode: 'minimum', poolSize: MIN_POOL,
      poolWinners: POOL_WINNERS, courts: [DRAWN_COURT],
    });
    await pasteRoster(page, compId, ROSTER_7);
    await generateDraw(page, compId);
    await startCompetition(page, compId);

    [big, small] = await readDrawnPools(page, compId, minimumRuleSizes(NAMES.length, MIN_POOL));
    const [A, B, C] = small;
    const [P, Q, R, S] = big;
    script(A, B, { marks: { [A]: ['M'] } });
    script(A, C, { marks: { [A]: ['M'] } });
    script(B, C, { marks: { [B]: ['M'], [C]: ['M'] } });
    script(P, Q, { marks: { [P]: ['M'] } });
    script(P, R, { marks: { [P]: ['M', 'K'] } });
    script(P, S, { marks: { [P]: ['M'] } });
    script(Q, S, { marks: { [Q]: ['M'] } });
    script(R, S, { marks: { [R]: ['M'] } });
    script(Q, R, { draw: true });
    tb = { a: A, b: B, c: C };
    expect(order(tally[B], tally[C]), 'B and C are level on every criterion').toBe(0);
  });

  test('play the nine regular bouts on court D', async ({ page }) => {
    await login(page);
    await openShiaijo(page, DRAWN_COURT);
    for (let n = 1; n <= 9; n += 1) {
      const played = await test.step(`regular bout ${n}`, () => playScriptedBout(page, planFor));
      record({ journey: JOURNEY_DRAWN, step: `bout ${n}`, action: 'Finish', shiro: played.shiro, aka: played.aka, plan: played.plan });
    }
  });

  test('the tie-break bout saved as a draw: what the pool, the knockout and the court show', async ({ page, browser, baseURL }) => {
    await login(page);
    const pair = await tieBreakPairingOn(page, DRAWN_COURT, [tb.b, tb.c]);
    const running = await ensureRunning(page);
    expect(running, 'the tie-break bout runs on the court').toEqual(pair);
    const meta = await page.locator('.editor-modal__meta').first().innerText();
    expect(meta, 'a tie-break bout carries no "Match n of m"').not.toMatch(POOL_MATCH_LABEL);
    await markDraw(page);
    await shot(page, 'tie-break-marked-draw');
    await finishMatch(page);
    await expect(completedRowFor(page, pair)).toBeVisible();
    record({ journey: JOURNEY_DRAWN, step: 'drawn tie-break', action: 'Mark draw, Finish', pair, meta,
      screenshot: await shot(page, 'court-after-drawn-tie-break') });

    // The court, once the page has had time to take in the result.
    await openShiaijo(page, DRAWN_COURT);
    await expect(completedRowFor(page, pair)).toBeVisible();
    record({ journey: JOURNEY_DRAWN, step: 'drawn tie-break', action: 'court console', court: await courtState(page),
      screenshot: await shot(page, 'court-reloaded') });

    // The pool table, admin and phone.
    const rowsOf = async (p) => Object.fromEntries(await Promise.all(small.map(async (n) => [n, await playerRowFigures(p, n)])));
    await openAdminPools(page, compId);
    await expect(page.getByTestId('drawn-tiebreak-notice'), 'the Pools tab names the drawn bout').toBeVisible();
    record({ journey: JOURNEY_DRAWN, step: 'drawn tie-break', action: 'admin Pools tab', rows: await rowsOf(page),
      screenshot: await shot(page, 'admin-pools', { fullPage: true }) });
    const spectator = await browser.newContext({ ...PUBLIC_DEVICE, baseURL });
    try {
      const phone = await spectator.newPage();
      await openViewerPools(phone, compId);
      record({ journey: JOURNEY_DRAWN, step: 'drawn tie-break', action: 'public viewer Pools tab', rows: await rowsOf(phone),
        screenshot: await shot(phone, 'viewer-pools', { fullPage: true }) });
    } finally {
      await spectator.close();
    }

    // The knockout: who is seated once the settled pool of 4 is in.
    await openCompetitionTab(page, compId, 'bracket');
    const settled = (slots) => {
      const names = Object.values(slots).map((s) => s.name);
      return names.includes(big[0]) && names.includes(big[1]);
    };
    const seated = Object.values(await bracketSlots(page, settled)).map((s) => s.name);
    record({ journey: JOURNEY_DRAWN, step: 'drawn tie-break', action: 'admin bracket', seated,
      tiedPairSeated: [tb.b, tb.c].filter((n) => seated.includes(n)), screenshot: await shot(page, 'admin-bracket') });

    // Fight it again clears the draw: the notice goes, and the bout is back on its court to be run.
    await openAdminPools(page, compId);
    await page.getByTestId('drawn-tiebreak-notice').getByRole('button', { name: 'Fight it again' }).tap();
    await expect(page.getByTestId('drawn-tiebreak-notice'), 'the reopened bout is no longer a drawn one').toHaveCount(0);
    record({ journey: JOURNEY_DRAWN, step: 'drawn tie-break', action: 'Fight it again',
      screenshot: await shot(page, 'admin-pools-after-fight-it-again', { fullPage: true }) });
  });
});

// A pools + knockout tie-break bout whose two sides both withdrew earlier
// (operator ruling 2026-11-16: "They can continue with tie break matches or do
// lots. We should not be enforcing a path."). Court E. The pool of 4 is scripted
// as in the first competition. In the pool of 3 the FIRST of its bouts the court
// calls is drawn 1-1, and in the two after it the drawn pair each withdraw
// (kiken) against the third, who is 1st. The drawn pair end level for 2nd, the
// one place left that goes through, so the engine adds their tie-break bout,
// which neither can fight. The console lists it with Record as drawn; once it
// is drawn, the Pools tab offers Fight it again on the bout's notice and the
// lots entry at once beside it, and forces neither. This walk enters the lots
// and the knockout is seated from them. Fighting it again instead would take
// the lots off until the bout is drawn again (accepted).
const JOURNEY_BARRED = 'pools-tiebreak-both-barred';
const BARRED_COURT = 'E';

test.describe('pools: a tie-break bout both of whose sides withdrew earlier', () => {
  let shot;
  let compId;
  const audit = auditLog(JOURNEY_BARRED);
  const { record } = audit;
  let big;
  let small;
  const { script, planFor } = scripted();
  // The pool of 3 by the part it plays: the pair the first bout draws, and the
  // third, who wins both bouts against them by their withdrawal.
  let drawn = null;
  let third = null;
  let tbPair;

  test.beforeAll(() => {
    shot = journeyShots(JOURNEY_BARRED);
  });

  test.afterAll(() => audit.flush());

  test('seed: seven entrants, pool size a minimum of 3, on court E', async ({ page }) => {
    await enterTournament(page, { name: 'Pools Tiebreak Cup', courts: CUP_COURTS });
    compId = await createCompetition(page, {
      name: 'Barred Tiebreak Pools', kind: 'individual', format: 'mixed', poolSizeMode: 'minimum', poolSize: MIN_POOL,
      poolWinners: POOL_WINNERS, courts: [BARRED_COURT],
    });
    await pasteRoster(page, compId, ROSTER_7);
    await generateDraw(page, compId);
    await startCompetition(page, compId);

    [big, small] = await readDrawnPools(page, compId, minimumRuleSizes(NAMES.length, MIN_POOL));
    const [P, Q, R, S] = big;
    script(P, Q, { marks: { [P]: ['M'] } });
    script(P, R, { marks: { [P]: ['M', 'K'] } });
    script(P, S, { marks: { [P]: ['M'] } });
    script(Q, S, { marks: { [Q]: ['M'] } });
    script(R, S, { marks: { [R]: ['M'] } });
    script(Q, R, { draw: true });
  });

  test('play the nine regular bouts on court E: the pool of 3 draws its first bout, then the drawn pair each withdraw', async ({ page }) => {
    await login(page);
    await openShiaijo(page, BARRED_COURT);
    for (let n = 1; n <= 9; n += 1) {
      const played = await test.step(`regular bout ${n}`, async () => {
        const pair = await ensureRunning(page);
        expect(pair, 'a bout is running on court E').toBeTruthy();
        if (!(small.includes(pair.shiro) && small.includes(pair.aka))) {
          const plan = planFor(pair);
          if (plan.draw) await markDraw(page);
          for (const side of ['shiro', 'aka']) for (const waza of plan[side] || []) await awardIppon(page, side, waza);
          await finishMatch(page);
          await expect(completedRowFor(page, pair)).toBeVisible();
          return { ...pair, plan };
        }
        if (!drawn) {
          drawn = [pair.shiro, pair.aka];
          third = small.find((x) => !drawn.includes(x));
          await awardIppon(page, 'shiro', 'M');
          await awardIppon(page, 'aka', 'M');
          await finishMatch(page);
          await expect(completedRowFor(page, pair)).toBeVisible();
          return { ...pair, plan: 'drawn 1-1' };
        }
        const side = pair.shiro === third ? 'aka' : 'shiro';
        const kiken = await recordDecision(page, 'kiken-voluntary', { side });
        await expect(completedRowFor(page, pair)).toBeVisible();
        return { ...pair, plan: `${pair[side]} withdraws (kiken)`, ...kiken };
      });
      record({ journey: JOURNEY_BARRED, step: `bout ${n}`, action: 'Finish', ...played });
    }
    expect(drawn, 'the pool of 3 drew its first bout').toBeTruthy();
  });

  test('court: the tie-break bout is listed as one neither can fight, and is recorded as drawn', async ({ page }) => {
    await login(page);
    await openShiaijo(page, BARRED_COURT);
    const row = page.locator('.shiaijo-qrow').filter({ has: page.getByTestId('barred-match-notice') });
    await expect(row, 'the tie-break bout is listed with why it cannot start').toHaveCount(1, { timeout: EXPECT_TIMEOUT_MS });
    tbPair = await sides(row);
    expect([tbPair.shiro, tbPair.aka].sort(), 'the bout is between the drawn pair').toEqual([...drawn].sort());
    const notice = row.getByTestId('barred-match-notice');
    await expect(notice).toContainText(TEXT.bothBarred);
    // The reason line names both ways on and forces neither.
    await expect(row.locator('.shiaijo-qrow__reason')).toContainText(TEXT.barredReason);
    expect(await upNextCard(page).count(), 'a bout neither side can fight is never Next').toBe(0);
    record({ journey: JOURNEY_BARRED, step: 'court', action: 'the console with the barred tie-break bout', pair: tbPair,
      court: await courtState(page), screenshot: await shot(page, 'barred-tiebreak-console-up-next', { fullPage: true }) });
    await notice.scrollIntoViewIfNeeded();
    record({ journey: JOURNEY_BARRED, step: 'court', action: 'before Record as drawn (the bout never runs)',
      screenshot: await shot(page, 'barred-tiebreak-console-before-finish') });
    await notice.getByRole('button', { name: TEXT.recordDrawn }).tap();
    await expect(completedRowFor(page, tbPair)).toBeVisible();
    record({ journey: JOURNEY_BARRED, step: 'court', action: 'after Record as drawn', court: await courtState(page),
      screenshot: await shot(page, 'barred-tiebreak-console-after', { fullPage: true }) });
  });

  test('desk: the drawn bout offers Fight it again and the lots at once; the lots entered seat the knockout', async ({ page }) => {
    await login(page);
    const [P, Q] = big;
    const seatedNow = async (ready) => Object.values(await bracketSlots(page, (slots) => ready(Object.values(slots).map((s) => s.name))))
      .map((s) => s.name).filter((n) => NAMES.includes(n));

    await openAdminPools(page, compId);
    const notice = page.getByTestId('drawn-tiebreak-notice');
    await expect(notice, 'the drawn tie-break bout has its notice').toHaveCount(1, { timeout: EXPECT_TIMEOUT_MS });
    await expect(notice).toContainText(TEXT.barredDrawChoice);
    await expect(notice.getByRole('button', { name: TEXT.fightAgain, exact: true })).toBeVisible();
    await expect(circleNotice(page), 'the lots entry for the tie the drawn bout left').toBeVisible();
    expect(await circleNotice(page).getByRole('button', { name: TEXT.anotherRound }).count(), 'no new round among two who cannot fight').toBe(0);
    record({ journey: JOURNEY_BARRED, step: 'pools', action: 'the notices after the drawn tie-break bout', notices: await drawnBoutNotices(page),
      screenshot: await shot(page, 'barred-tiebreak-desk-banner', { fullPage: true }) });

    // Until the lots or a refight decide it, the pool's knockout places stay empty.
    await openCompetitionTab(page, compId, 'bracket');
    const before = await seatedNow((names) => names.includes(P) && names.includes(Q));
    record({ journey: JOURNEY_BARRED, step: 'knockout', action: 'bracket before the lots', seated: before,
      screenshot: await shot(page, 'barred-tiebreak-desk-bracket-before') });
    for (const name of small) expect(before, `${name} is not seated while the tie is open`).not.toContain(name);

    // The lots: the second of the pair goes through.
    const lots = [drawn[1], drawn[0]];
    await openAdminPools(page, compId);
    const res = await recordLots(page, lots);
    record({ journey: JOURNEY_BARRED, step: 'pools', action: 'lots recorded', order: lots, answer: { status: res.status },
      screenshot: await shot(page, 'barred-tiebreak-desk-table', { fullPage: true }) });

    await openCompetitionTab(page, compId, 'bracket');
    const after = await seatedNow((names) => names.includes(lots[0]));
    record({ journey: JOURNEY_BARRED, step: 'knockout', action: 'bracket after the lots', seated: after,
      screenshot: await shot(page, 'barred-tiebreak-desk-bracket-after') });
    expect([...after].sort(), 'the knockout seats the lots winner with the other qualifiers').toEqual([P, Q, third, lots[0]].sort());
    expect(after, 'the lots loser is out').not.toContain(lots[1]);
  });
});
