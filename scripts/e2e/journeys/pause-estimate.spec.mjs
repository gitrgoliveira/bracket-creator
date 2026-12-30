// Estimated times around a pause (bc-late), walked on real screens on the real
// clock, in a time zone where it is around midday (recipes/midday.mjs), so a
// pause around now never meets midnight.
//
// Seeded through the interface: a knockout on each shiaijo, its first match
// planned a minute before the pause and the rest straight after it.
//
//   1. A late shiaijo. Lunch holds A and B, not C, and began a few minutes ago.
//      A and B then finish their one morning match late, so Lunch is expected
//      from that finish, for its full hour. Every screen shows the same time
//      for A's matches after it; the three operators' lists show it beside the
//      unchanged plan. A's operator ends Lunch early by starting the next match
//      ("Not yet" first, which changes nothing), a kiken in that match does not
//      bring Lunch back, and neither does sending the next one back to the
//      queue. B keeps its Lunch, C is never touched, and the plan and the pause
//      the organiser saved are the same at the end as at the start.
//   2. A leftover morning match, on a shiaijo that has stood empty for more
//      than 15 minutes of its pause: once answered "over" (on D), once "comes
//      after" (on E), and once "over" with the tablet offline (on F).
//
// What a screen must show is worked out here from the taps' own times and the
// plan, never by the app's rule: a pause that begins late starts at the finish
// before it and lasts its full length, and a match that ends one early pushes
// the next by its own length.
import { fileURLToPath } from 'node:url';
import { test, expect, serverOptionsFor } from '../fixtures/test.mjs';
import { journeyShots } from '../fixtures/shots.mjs';
import { auditLog } from '../fixtures/audit.mjs';
import { enterTournament, login } from '../fixtures/setup.mjs';
import { fillPause, openCalendar, partPauseBand, press } from '../fixtures/calendar.mjs';
import { openShiaijo, upNextCard, startUpNext, sides, inlineEditor } from '../fixtures/shiaijo.mjs';
import { finishMatch, held, ipponButton, notHeld, settled } from '../fixtures/scoring.mjs';
import { awaitSentBack, recordDecision } from '../fixtures/individual.mjs';
import { doubleTap, hastyShiaijoConfirm } from '../fixtures/clumsy.mjs';
import { EXPECT_TIMEOUT_MS } from '../fixtures/devices.mjs';
import { openMatchList, scheduleRow } from '../fixtures/public.mjs';
import {
  answerPauseQuestion, bracketSlots, estimateIn, liveBout, markPage, operatorDevice, pageMark, pauseQuestion, publicDevice,
  readScoresRows, readScoresTab, seedCompetitions, upcomingRow,
} from '../fixtures/shared-court.mjs';
import { hhmm, middayZone, minutesIn } from '../../screenshots/recipes/midday.mjs';

// One zone for the server and every browser of this file.
const ZONE = middayZone();
const IN_ZONE = { timezoneId: ZONE };
test.use(IN_ZONE);
serverOptionsFor(fileURLToPath(import.meta.url), { env: { TZ: ZONE } });

const JOURNEY = 'pause-estimate';
const audit = auditLog(JOURNEY);
const TV_VIEWPORT = { viewport: { width: 1280, height: 720 } };
const COURTS = 6;
const PAUSE_MINUTES = 60;

const FIRST_NAMES = ['Aoi', 'Ben', 'Chie', 'Dan', 'Eri', 'Finn', 'Goro', 'Hana'];
const DOJOS = ['Gyokusen', 'Thames', 'Musashi', 'Seishinkan', 'Mumeishi', 'Hizen', 'Nordic', 'Berlin'];
// `n` entrants who share a surname, one surname per shiaijo, so a name says
// where its match is.
const rosterFor = (surname, n) => FIRST_NAMES.slice(0, n).map((name, i) => [`${name} ${surname}`, DOJOS[i]]);
const knockoutOn = (court, surname, n, startTime) => ({
  key: court,
  opts: { name: `${surname} Cup`, kind: 'individual', format: 'knockout', courts: [court], startTime },
  roster: rosterFor(surname, n),
});

const nowHere = () => minutesIn(ZONE);
const minutesOf = (clock) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
const same = (a, b) => !!a && !!b && a.shiro === b.shiro && a.aka === b.aka;
const named = (rows, { shiro, aka }) => rows.filter({ hasText: shiro }).filter({ hasText: aka });

// What a match may show when it is expected `plus` minutes after something that
// happened between `from` and `to` (minutes of the day): "~HH:MM", rounded to
// the nearest minute, so one text or two next to each other.
function estimates(from, to, plus) {
  const out = [];
  for (let m = Math.floor(from + plus); m <= Math.ceil(to + plus); m += 1) out.push(`~${hhmm(m)}`);
  return out;
}
const later = (estimate, minutes) => `~${hhmm(minutesOf(estimate.slice(1)) + minutes)}`;

// What the row, or the first of the rows, `loc` shows as its estimate: "~HH:MM",
// '' for its planned time alone, null when there is no such row.
const shownIn = async (loc) => ((await loc.count()) ? estimateIn(loc.first()) : null);

// Wait until `read` answers one of `accepted` (a list, or a function for a time
// that moves on with the clock) and return what it answered.
async function shows(where, read, accepted) {
  let got;
  await expect(async () => {
    got = await read();
    const ok = typeof accepted === 'function' ? accepted() : accepted;
    expect(ok, `${where} shows ${got === null ? 'no such match' : got || 'the plan alone'}`).toContain(got);
  }).toPass({ timeout: EXPECT_TIMEOUT_MS, intervals: [100, 250, 500] });
  return got;
}
const PLAN_ALONE = [''];

// Add a pause on the calendar page, as the organiser does.
async function addPause(page, pause) {
  await openCalendar(page);
  await press(page, page.getByRole('button', { name: '+ Add a pause' }));
  await fillPause(page, { ...pause, length: '1h' });
}
const pauseShown = (page, { name, start, courtNames }) => partPauseBand(
  page, `${name} ${start} to ${hhmm(minutesOf(start) + PAUSE_MINUTES)}`, courtNames,
).first();

// What the server holds of the plan: every match's planned time, by competition
// and match, and the tournament's pauses.
const storedPlan = (page) => page.evaluate(async () => {
  const [comps, tournament] = await Promise.all([window.API.fetchCompetitions(), window.API.fetchTournament()]);
  const times = {};
  for (const c of comps) {
    for (const m of [...(c.poolMatches || []), ...(c.bracket?.rounds || []).flat()]) times[`${c.id} ${m.id}`] = m.scheduledAt;
  }
  return { times, pauses: tournament.pauses };
});

// One match as the server holds it, by its competitors' names.
const storedMatch = (page, compId, pair) => page.evaluate(async ({ compId, pair }) => {
  const comp = (await window.API.fetchCompetitions()).find((c) => c.id === compId);
  const name = (side) => (side && typeof side === 'object' ? side.name : side) || '';
  const m = (comp.bracket?.rounds || []).flat().find((x) => [name(x.sideA), name(x.sideB)].sort().join() === [pair.shiro, pair.aka].sort().join());
  return m ? { status: m.status, startedAt: m.startedAt || 0, endedPause: m.endedPause === true } : null;
}, { compId, pair });

// A competition's matches with both competitors known, in planned order.
async function readDraw(page, id) {
  const rows = await readScoresTab(page, id);
  return rows.sort((a, b) => minutesOf(a.time) - minutesOf(b.time))
    .map(({ shiro, aka, time }) => ({ shiro, aka, time }));
}

// Every /score write `page` sends from here on, as its body.
function scoreWrites(page) {
  const sent = [];
  page.on('request', (r) => {
    if (r.method() === 'PUT' && /\/matches\/[^/]+\/score$/.test(new URL(r.url()).pathname)) sent.push(r.postDataJSON());
  });
  return sent;
}

// Score the console's running match for Shiro and finish it. Returns when
// (minutes of the day, before and after): the finish stamp lies between.
async function finishRunning(page) {
  await ipponButton(page, 'shiro', 'M').tap();
  await settled(page);
  const from = nowHere();
  await finishMatch(page);
  return { from, to: nowHere() };
}

// The court console's own estimates: its Next card and an Upcoming row.
const onNextCard = (page) => shownIn(upNextCard(page));
const onUpcoming = (page, match) => shownIn(upcomingRow(page, match).locator('.shiaijo-qrow__time'));
const startButton = (page) => upNextCard(page).getByRole('button', { name: 'Start match' });

// A match on the public home's card of its shiaijo.
const onHome = (page, court, match) => shownIn(named(page.getByTestId(`home-court-${court}`).locator('button.court-slot'), match));

let shot;
test.beforeAll(() => {
  shot = journeyShots(JOURNEY);
});
test.afterAll(() => audit.flush());

test.describe('a late shiaijo and its Lunch', () => {
  test.describe.configure({ mode: 'serial' });

  let C; // shiaijo A's console: the operator's iPad
  let H; // the head table, left on the Tournament schedule
  let S; // the head table's second tab: the Scores tabs
  let P; // a spectator's phone, left on the public home
  let L; // the lobby screen
  let B; // shiaijo A's scoreboard
  let ids;
  let lunch; // { name, start, courts, courtNames }
  let plan; // what the server held before any match was played
  let slot; // one match's planned length
  const draw = {}; // each shiaijo's matches, in planned order
  let onB; // the estimate of B's first match after Lunch

  test.afterAll(async () => {
    for (const p of [C, H, P, L, B]) if (p) await p.context().close();
  });

  // Every place that shows shiaijo A's match `m`, beyond the console: the pages
  // stay open throughout, so what they show arrived without a reload.
  const scheduleOf = (m) => named(H.locator('.tw-match'), m);
  const scoresRowOf = async (m) => (await readScoresRows(S)).find((r) => same(r, m));
  const onLobby = async (m) => {
    // Shiaijo A and B share the lobby's first page; the screen turns pages by itself.
    await L.getByTestId('lobby-page-dot-0').tap();
    return shownIn(named(L.locator('.lobby-cell'), m));
  };
  // The scoreboard gives a time only on its Next line, which names the match.
  const onScoreboard = async (m) => {
    const line = named(B.locator('div').filter({ has: B.getByTestId('tvd-next-time') }), m).last();
    return shownIn(line);
  };
  const paceCard = (court) => H.getByTestId('court-pace-panel').getByText(`Shiaijo ${court}`, { exact: true }).locator('..');

  // `match` reads `accepted` on every one of those screens, and its planned
  // time is still the one the operators' lists show and edit.
  async function everywhere(match, accepted, { scoreboard = false } = {}) {
    await shows('the public home', () => onHome(P, 'A', match), accepted);
    await shows('the lobby screen', () => onLobby(match), accepted);
    if (scoreboard) await shows('the scoreboard', () => onScoreboard(match), accepted);
    await shows('the Tournament schedule', () => shownIn(scheduleOf(match)), accepted);
    await expect(scheduleOf(match).locator('.tw-match__time--editable'), 'the Tournament schedule keeps the plan').toHaveText(match.time);
    await shows('the Scores tab', async () => (await scoresRowOf(match))?.estimate ?? null, accepted);
    expect((await scoresRowOf(match)).time, 'the Scores tab keeps the plan').toBe(match.time);
  }
  // Shiaijo B's Lunch goes on, and C has none: nothing that happens on A moves them.
  async function othersUnmoved() {
    await shows("B's match after Lunch on the public home", () => onHome(P, 'B', draw.B[1]), [onB]);
    await shows('B on the Court pace panel', () => shownIn(paceCard('B')), [onB]);
    for (const m of draw.C.slice(0, 3)) {
      await shows(`C's ${m.time} match on the public home`, () => onHome(P, 'C', m), PLAN_ALONE);
      await shows(`C's ${m.time} match on the Tournament schedule`, () => shownIn(scheduleOf(m)), PLAN_ALONE);
    }
    await expect(paceCard('C')).toContainText('On track');
  }

  test('Lunch waits for the late morning, and every screen says so', async ({ browser, serverForFile }, testInfo) => {
    test.setTimeout(420_000);
    const { base } = await serverForFile(testInfo.file);
    C = await operatorDevice(browser, base, IN_ZONE);
    await enterTournament(C, { name: 'Midday Cup', courts: COURTS });
    // Lunch began 7 minutes ago: long enough for a finish now to be late enough
    // to show, and short enough that starting the morning match asks nothing.
    const start = Math.floor(nowHere()) - 7;
    lunch = { name: 'Lunch', start: hhmm(start), courts: ['A', 'B'], courtNames: 'A and B' };
    await addPause(C, lunch);
    await expect(pauseShown(C, lunch)).toBeVisible();
    ({ ids } = await seedCompetitions(C, [
      knockoutOn('A', 'Kato', 8, hhmm(start - 1)),
      knockoutOn('B', 'Mori', 8, hhmm(start - 1)),
      // C plays through the hour A and B rest, and is not due yet.
      knockoutOn('C', 'Sato', 8, hhmm(start + 30)),
    ]));
    for (const court of ['A', 'B', 'C']) draw[court] = await readDraw(C, ids[court]);
    slot = minutesOf(draw.A[2].time) - minutesOf(draw.A[1].time);
    for (const court of ['A', 'B']) {
      expect(draw[court].map((m) => m.time), `the plan of shiaijo ${court}`)
        .toEqual([start - 1, start + 60, start + 60 + slot, start + 60 + 2 * slot].map(hhmm));
    }
    expect(draw.C[0].time, "shiaijo C's plan runs through A's Lunch").toBe(hhmm(start + 30));
    plan = await storedPlan(C);

    // Shiaijo B's morning, from the head table: its operator then goes to Lunch.
    H = await operatorDevice(browser, base, IN_ZONE);
    await login(H);
    await openShiaijo(H, 'B');
    expect(same(await startUpNext(H), draw.B[0])).toBe(true);
    const doneB = await finishRunning(H);
    await pauseQuestion(H, 'End Lunch on Shiaijo B?');
    await answerPauseQuestion(H, 'End Lunch on Shiaijo B?', 'Not yet');
    onB = await shows("B's console, the Next card", () => onNextCard(H), estimates(doneB.from, doneB.to, PAUSE_MINUTES));

    // Shiaijo A's morning. The finish would start the next match by itself, so
    // it asks; "Not yet" keeps the result and begins Lunch.
    await openShiaijo(C, 'A');
    expect(same(await startUpNext(C), draw.A[0])).toBe(true);
    const done = await finishRunning(C);
    const asked = await pauseQuestion(C, 'End Lunch on Shiaijo A?');
    expect(asked.buttons).toEqual(['Not yet', 'End Lunch and start']);
    await shot(C, 'finish-asks-to-end-lunch');
    await answerPauseQuestion(C, 'End Lunch on Shiaijo A?', 'Not yet');
    expect(await liveBout(C), 'nothing was started').toBeNull();
    expect(await storedMatch(C, ids.A, draw.A[0])).toMatchObject({ status: 'completed' });
    expect(same(await sides(upNextCard(C)), draw.A[1])).toBe(true);

    // The other screens, opened once and left open.
    await H.goto('/admin/schedule');
    await H.getByTestId('court-pace-panel').getByRole('button', { name: 'Court pace' }).tap();
    S = await H.context().newPage();
    await S.goto(`/admin/competition/${encodeURIComponent(ids.A)}/scores`);
    P = await publicDevice(browser, base, IN_ZONE);
    await P.goto('/');
    L = await publicDevice(browser, base, { ...IN_ZONE, ...TV_VIEWPORT });
    await L.goto('/display?court=all');
    await expect(L.getByTestId('lobby-display-grid')).toBeVisible();
    B = await publicDevice(browser, base, { ...IN_ZONE, ...TV_VIEWPORT });
    await B.goto('/display?court=A');
    for (const [name, p] of Object.entries({ C, H, S, P, L, B })) await markPage(p, name);

    // Lunch is expected from the finish, for its full hour.
    const [, first, second, third] = draw.A;
    const next = await shows("A's console, the Next card", () => onNextCard(C), estimates(done.from, done.to, PAUSE_MINUTES));
    await everywhere(first, [next]);
    await everywhere(second, [later(next, slot)], { scoreboard: true });
    await everywhere(third, [later(next, 2 * slot)]);
    // The console's Upcoming shows both times, the plan first.
    for (const [m, plus] of [[second, slot], [third, 2 * slot]]) {
      await shows('Upcoming on the console', () => onUpcoming(C, m), [later(next, plus)]);
      await expect(upcomingRow(C, m).locator('.shiaijo-qrow__time')).toContainText(new RegExp(`^${m.time} ${later(next, plus)}`));
    }
    // The Court pace panel's delay is the one its time shows.
    await shows('the Court pace panel', () => shownIn(paceCard('A')), [next]);
    await expect(paceCard('A')).toContainText(`${minutesOf(next.slice(1)) - minutesOf(first.time)}m behind`);
    await othersUnmoved();
    // The planned time is the one that opens for editing.
    await scheduleOf(second).locator('.tw-match__time--editable').tap();
    await expect(H.locator('.tw-match input[type="time"]')).toHaveValue(second.time);
    // Left unchanged, it closes and sends nothing.
    await H.locator('.tw-match input[type="time"]').focus();
    await H.locator('.tw-match input[type="time"]').blur();
    await expect(H.locator('.tw-match input[type="time"]')).toHaveCount(0);

    await shot(C, 'console-lunch-expected');
    await shot(H, 'schedule-both-times');
    await shot(S, 'scores-both-times');
    await shot(P, 'home-lunch-expected', { fullPage: true });
    await shot(L, 'lobby-lunch-expected');
    await shot(B, 'scoreboard-lunch-expected');
    audit.record({ journey: JOURNEY, step: 'late lunch', variant: 'asserted', zone: ZONE, lunch, slot, plan: draw.A.map((m) => m.time), finished: hhmm(done.to), next, onB });
  });

  test('starting the next match asks, and ends Lunch on that shiaijo alone', async () => {
    test.setTimeout(300_000);
    const [, first, second, third] = draw.A;
    const title = 'End Lunch on Shiaijo A?';
    const before = await onNextCard(C);
    const writes = scoreWrites(C);

    // A double tap on Start match opens the question and does not answer it.
    // Centred first: a double tap goes to the button's place on the screen, and
    // the pinned bars cover the top of it.
    await startButton(C).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await doubleTap(startButton(C));
    const asked = await pauseQuestion(C, title);
    expect(asked.buttons).toEqual(['Not yet', 'End Lunch and start']);
    expect(asked.message).toContain(`Lunch is expected until about ${before.slice(1)} here.`);
    expect(asked.message).toContain('ends it now on Shiaijo A');
    expect(asked.message).toContain(first.shiro);
    expect(asked.message).toContain('Other shiaijo keep their Lunch.');
    await answerPauseQuestion(C, title, 'Not yet');
    expect(await liveBout(C)).toBeNull();
    expect(await onNextCard(C)).toBe(before);
    await everywhere(first, [before]);
    expect(await storedMatch(C, ids.A, first)).toMatchObject({ status: 'scheduled', startedAt: 0 });
    expect(writes, 'Not yet sends nothing').toEqual([]);

    await startButton(C).tap();
    await pauseQuestion(C, title);
    const from = nowHere();
    await answerPauseQuestion(C, title, 'End Lunch and start');
    await expect.poll(async () => same(await liveBout(C), first)).toBe(true);
    const to = nowHere();
    await settled(C);
    expect(writes.map((w) => w.status), 'one start is sent').toEqual(['running']);

    // The matches after it follow it at once, on every screen.
    const next = await shows("A's console, the Next card", () => onNextCard(C), estimates(from, to, slot));
    await shows('Upcoming on the console', () => onUpcoming(C, third), [later(next, slot)]);
    await everywhere(second, [next], { scoreboard: true });
    await everywhere(third, [later(next, slot)]);
    await shows('the Court pace panel', () => shownIn(paceCard('A')), [next]);
    await expect(paceCard('A')).toContainText(/\d+m ahead/);
    await othersUnmoved();
    await shot(C, 'console-lunch-ended');
    await shot(P, 'home-lunch-ended', { fullPage: true });
    audit.record({ journey: JOURNEY, step: 'lunch ended early', variant: 'asserted', message: asked.message, before, started: hhmm(from), next });
  });

  test('a kiken in that match does not bring Lunch back', async () => {
    test.setTimeout(300_000);
    const [, first, second, third] = draw.A;
    const from = nowHere();
    await recordDecision(C, 'kiken-voluntary', { side: 'aka' });
    // Nothing is asked: the console starts the next match by itself.
    await expect.poll(async () => same(await liveBout(C), second)).toBe(true);
    const to = nowHere();
    await settled(C);
    expect(await storedMatch(C, ids.A, first)).toMatchObject({ status: 'completed' });
    const next = await shows("A's console, the Next card", () => onNextCard(C), estimates(from, to, slot));
    await everywhere(third, [next], { scoreboard: true });

    // The match it started goes back to the queue, so the one that ended by
    // kiken is all that says the shiaijo is working again. The next match is
    // then due now, a time that moves on with the clock.
    await C.getByRole('button', { name: 'Send back to queue' }).tap();
    await hastyShiaijoConfirm(C);
    await awaitSentBack(C);
    await settled(C);
    const dueNow = () => estimates(nowHere() - 1, nowHere(), 0);
    await shows("A's console, the Next card", () => onNextCard(C), dueNow);
    await everywhere(second, dueNow);
    await othersUnmoved();
    audit.record({ journey: JOURNEY, step: 'kiken after lunch ended', variant: 'asserted', next, sentBack: await onNextCard(C) });
  });

  test('the plan and the saved pause never changed, and no screen was reloaded', async () => {
    for (const [name, p] of Object.entries({ C, H, S, P, L, B })) expect(await pageMark(p), `${name} was never reloaded`).toBe(name);
    // A public schedule row shows the estimate alone.
    await openMatchList(P);
    await shows("B's match on the public schedule", () => shownIn(scheduleRow(P, draw.B[1])), [onB]);
    await expect(scheduleRow(P, draw.B[1])).not.toContainText(draw.B[1].time);
    expect(await storedPlan(C)).toEqual(plan);
    for (const court of ['A', 'B', 'C']) {
      const rows = await readScoresTab(S, ids[court]);
      for (const m of draw[court]) expect(rows.find((r) => same(r, m))?.time, `${m.shiro} vs ${m.aka}`).toBe(m.time);
    }
    await openCalendar(H);
    await expect(pauseShown(H, lunch), 'the calendar still draws Lunch where it was saved').toBeVisible();
    await shot(H, 'calendar-lunch-unchanged');
  });
});

test.describe('a morning match left over after 15 empty minutes', () => {
  test.describe.configure({ mode: 'serial' });

  // A pause can be called anything, and the question uses its name.
  const PAUSE = 'Tea break';
  const COURT_NAMES = ['D', 'E', 'F'];
  let O; // the operator's iPad
  let S; // its second tab: the Scores tabs
  let P; // a spectator's phone, left on the public home
  let ids;
  let plan;
  let slot; // one match's planned length
  const draw = {};

  test.afterAll(async () => {
    for (const p of [O, P]) if (p) await p.context().close();
  });

  const titleOn = (court) => `Is ${PAUSE} over on Shiaijo ${court}?`;
  const ANSWERS = ['Not yet', `Start, ${PAUSE} comes after`, `${PAUSE} is over, start`];
  const onScores = async (match) => (await readScoresRows(S)).find((r) => same(r, match))?.estimate ?? null;
  // Open a shiaijo's console, its leftover match on the Next card, and the
  // Scores tab of its competition. The match after the pause then waits for the
  // leftover one and for the whole pause.
  async function openLeftover(court) {
    await openShiaijo(O, court);
    const [left, after] = draw[court];
    await expect.poll(async () => same(await sides(upNextCard(O)), left)).toBe(true);
    await S.goto(`/admin/competition/${encodeURIComponent(ids[court])}/scores`);
    const waits = () => estimates(nowHere() - 1, nowHere(), slot + PAUSE_MINUTES);
    await shows(`the match after ${PAUSE}, Upcoming`, () => onUpcoming(O, after), waits);
    return { left, after };
  }
  // The question, once "Not yet" and then once with `answer`. "Not yet" starts
  // nothing. Returns when the match was started.
  async function askedThen(court, left, answer) {
    await startButton(O).tap();
    const asked = await pauseQuestion(O, titleOn(court));
    expect(asked.buttons.slice().sort()).toEqual(ANSWERS.slice().sort());
    const empty = Number(/has been empty for (\d+) minutes/.exec(asked.message)?.[1]);
    expect(empty, asked.message).toBeGreaterThanOrEqual(15);
    expect(asked.message).toContain(`was planned before ${PAUSE}`);
    await shot(O, `leftover-question-${court}`);
    await answerPauseQuestion(O, titleOn(court), 'Not yet');
    expect(await liveBout(O)).toBeNull();
    expect(same(await sides(upNextCard(O)), left)).toBe(true);

    await startButton(O).tap();
    await pauseQuestion(O, titleOn(court));
    const from = nowHere();
    await answerPauseQuestion(O, titleOn(court), answer);
    await expect.poll(async () => same(await liveBout(O), left)).toBe(true);
    return { from, to: nowHere() };
  }

  test('seed three shiaijo that went to their pause with a match left over', async ({ browser, serverForFile }, testInfo) => {
    test.setTimeout(420_000);
    const { base } = await serverForFile(testInfo.file);
    O = await operatorDevice(browser, base, IN_ZONE);
    await enterTournament(O, { name: 'Midday Cup', courts: COURTS });
    const start = Math.floor(nowHere()) - 20;
    await addPause(O, { name: PAUSE, start: hhmm(start), courts: COURT_NAMES });
    ({ ids } = await seedCompetitions(O, [
      knockoutOn('D', 'Abe', 4, hhmm(start - 1)),
      knockoutOn('E', 'Endo', 4, hhmm(start - 1)),
      knockoutOn('F', 'Goto', 4, hhmm(start - 1)),
    ]));
    for (const court of COURT_NAMES) {
      draw[court] = await readDraw(O, ids[court]);
      expect(draw[court].map((m) => m.time), `the plan of shiaijo ${court}`).toEqual([start - 1, start + PAUSE_MINUTES].map(hhmm));
    }
    // The final is planned one match after the match that follows the pause.
    const final = (await bracketSlots(O, ids.D)).find((m) => !draw.D.some((d) => d.time === m.time));
    slot = minutesOf(final.time) - (start + PAUSE_MINUTES);
    plan = await storedPlan(O);
    S = await O.context().newPage();
    P = await publicDevice(browser, base, IN_ZONE);
    await P.goto('/');
  });

  test('answered that the pause is over: the match after it keeps its plan', async () => {
    test.setTimeout(240_000);
    const { left, after } = await openLeftover('D');
    await askedThen('D', left, `${PAUSE} is over, start`);
    const planAlone = async () => {
      await shows('the console', async () => (same(await sides(upNextCard(O)), after) ? onNextCard(O) : null), PLAN_ALONE);
      await shows('the Scores tab', () => onScores(after), PLAN_ALONE);
      await shows('the public home', () => onHome(P, 'D', after), PLAN_ALONE);
    };
    await planAlone();
    await settled(O);
    expect(await storedMatch(O, ids.D, left)).toMatchObject({ status: 'running', endedPause: true });
    await shot(O, 'leftover-pause-over');

    // Finished, with the pause over: the console starts the next match without
    // asking. Sent back, that one keeps its plan: the leftover match was no delay.
    await finishRunning(O);
    await expect.poll(async () => same(await liveBout(O), after)).toBe(true);
    await expect(O.getByRole('dialog')).toHaveCount(0);
    await O.getByRole('button', { name: 'Send back to queue' }).tap();
    await hastyShiaijoConfirm(O);
    await awaitSentBack(O);
    await settled(O);
    await planAlone();
  });

  test('answered that the pause comes after: the whole pause follows that match', async () => {
    test.setTimeout(240_000);
    const { left, after } = await openLeftover('E');
    const { from, to } = await askedThen('E', left, `Start, ${PAUSE} comes after`);
    // While it runs, with nothing finished before it, the pause follows that
    // match's start plus its length, so it no longer moves on by the minute.
    await shows('the console', () => onNextCard(O), estimates(from, to, slot + PAUSE_MINUTES));
    await settled(O);
    expect(await storedMatch(O, ids.E, left)).toMatchObject({ status: 'running', endedPause: false });

    // Once it is done the pause runs from there, and ending it asks again.
    const done = await finishRunning(O);
    await pauseQuestion(O, `End ${PAUSE} on Shiaijo E?`);
    await answerPauseQuestion(O, `End ${PAUSE} on Shiaijo E?`, 'Not yet');
    const next = await shows('the console', () => onNextCard(O), estimates(done.from, done.to, PAUSE_MINUTES));
    await shows('the Scores tab', () => onScores(after), [next]);
    await shows('the public home', () => onHome(P, 'E', after), [next]);
    await shot(O, 'leftover-pause-comes-after');
  });

  test('answered offline: the console follows at once, the others once it is sent', async () => {
    test.setTimeout(240_000);
    const { left, after } = await openLeftover('F');
    const onPhone = await onHome(P, 'F', after);
    expect(onPhone).toMatch(/^~/);
    await O.context().setOffline(true);
    let started;
    try {
      started = await askedThen('F', left, `${PAUSE} is over, start`);
      await held(O);
      await shows('the console, offline', async () => (same(await sides(upNextCard(O)), after) ? onNextCard(O) : null), PLAN_ALONE);
      expect(await onHome(P, 'F', after), 'the phone has not heard of the start').toMatch(/^~/);
      expect(await storedMatch(P, ids.F, left)).toMatchObject({ status: 'scheduled', startedAt: 0 });
      await shot(O, 'leftover-offline');
    } finally {
      await O.context().setOffline(false);
    }
    await notHeld(O);
    await shows('the public home', () => onHome(P, 'F', after), PLAN_ALONE);
    await shows('the Scores tab', () => onScores(after), PLAN_ALONE);
    const stored = await storedMatch(P, ids.F, left);
    expect(stored).toMatchObject({ status: 'running', endedPause: true });
    // The start is kept at its tap, not at the moment it was sent.
    const startedAt = minutesIn(ZONE, stored.startedAt);
    expect(startedAt).toBeGreaterThanOrEqual(started.from - 0.1);
    expect(startedAt).toBeLessThanOrEqual(started.to + 0.1);

    // The plan and the saved pause are as they were.
    expect(await storedPlan(P)).toEqual(plan);
    await expect(inlineEditor(O)).toBeVisible();
  });
});
