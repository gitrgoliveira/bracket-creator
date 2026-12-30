// The organiser's calendar on a day that runs late (bc-late), on the real clock
// in a time zone where it is around midday (recipes/midday.mjs), so nothing
// planned around now meets midnight.
//
// Seeded through the interface, one knockout after another, times from now:
//
//   Shiaijo A   Men's Individual, begun 20 minutes after its plan. Lunch, held
//               by A and B, is planned 5 minutes after its last match; Women's
//               Individual follows Lunch, and Kyu Grades, which has its
//               competitors and no draw yet, overlaps its end.
//   Shiaijo C   Juniors, whose first match is over well before its planned end.
//   Shiaijo D   Seniors around a Ceremony of D's own, already under way when
//               the match before it ends: late, until the operator starts the
//               next match and so ends the Ceremony early.
//
// Women's Individual is drawn, neither published nor started: the organiser
// sees where the delay leaves it all the same.
//
// What the calendar must say is worked out here from the taps' own times and
// the plan, never by the app's rule. The calendar is opened before the first
// match and never reloaded.
import { fileURLToPath } from 'node:url';
import { test, expect, serverOptionsFor } from '../fixtures/test.mjs';
import { journeyShots } from '../fixtures/shots.mjs';
import { auditLog } from '../fixtures/audit.mjs';
import { enterTournament, login } from '../fixtures/setup.mjs';
import { createCompetition } from '../fixtures/wizard.mjs';
import { generateDraw, pasteRoster, startCompetition } from '../fixtures/competition.mjs';
import { saveSettings } from '../fixtures/league.mjs';
import {
  block, blockOpen, blockTimes, clockY, dayBody, fillPause, intersects, openCalendar, partPauseBand, press, pressInLayer,
} from '../fixtures/calendar.mjs';
import { openShiaijo, startUpNext, upNextCard } from '../fixtures/shiaijo.mjs';
import { finishMatch, ipponButton, settled } from '../fixtures/scoring.mjs';
import { EXPECT_TIMEOUT_MS } from '../fixtures/devices.mjs';
import { answerPauseQuestion, estimateIn, markPage, operatorDevice, pageMark, pauseQuestion } from '../fixtures/shared-court.mjs';
import { hhmm, middayZone, minutesIn } from '../../screenshots/recipes/midday.mjs';

// One zone for the server and every browser of this file.
const ZONE = middayZone();
const IN_ZONE = { timezoneId: ZONE };
test.use(IN_ZONE);
serverOptionsFor(fileURLToPath(import.meta.url), { env: { TZ: ZONE } });

const JOURNEY = 'calendar-late';
const audit = auditLog(JOURNEY);
const DESK = { viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false, deviceScaleFactor: 1 };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 };
const PAUSE_MINUTES = 60;
const COURTS = ['A', 'B', 'C', 'D'];

const FIRST_NAMES = ['Aoi', 'Ben', 'Chie', 'Dan', 'Eri', 'Finn', 'Goro', 'Hana'];
const DOJOS = ['Gyokusen', 'Thames', 'Musashi', 'Seishinkan', 'Mumeishi', 'Hizen', 'Nordic', 'Berlin'];

// Each competition: its shiaijo, entrants, one match's planned minutes, its
// planned start in minutes from now, and how far it is taken ('started',
// 'drawn', or no draw at all). The match duration a competition is given is two
// thirds of `slot`: the tournament's time multiplier is 1.5.
const COMPS = {
  men: { name: "Men's Individual", court: 'A', surname: 'Kato', entrants: 8, slot: 10, duration: '6:40', from: -20, stage: 'started' },
  women: { name: "Women's Individual", court: 'A', surname: 'Mori', entrants: 8, slot: 20, duration: '13:20', from: 115, stage: 'drawn' },
  kyu: { name: 'Kyu Grades', court: 'A', surname: 'Sato', entrants: 8, slot: 10, duration: '6:40', from: 235 },
  juniors: { name: 'Juniors', court: 'C', surname: 'Endo', entrants: 4, slot: 25, duration: '16:40', from: -5, stage: 'started' },
  seniors: { name: 'Seniors', court: 'D', surname: 'Hara', entrants: 8, slot: 10, duration: '6:40', from: -7, stage: 'started' },
};
const LUNCH = { name: 'Lunch', courts: ['A', 'B'], courtNames: 'A and B', from: 55 };
const CEREMONY = { name: 'Ceremony', courts: ['D'], courtNames: 'D', from: -6 };
const matchesOf = (key) => COMPS[key].entrants - 1;
const DRAWN = Object.keys(COMPS).filter((key) => COMPS[key].stage);

const nowHere = () => minutesIn(ZONE);
// Minutes after something that happened between two readings of the clock.
const after = ({ from, to }, plus) => ({ from: from + plus, to: to + plus });
// What a time in that window may read as, rounded to the nearest minute.
function clocks({ from, to }) {
  const out = [];
  for (let m = Math.floor(from); m <= Math.ceil(to); m += 1) out.push(hhmm(m));
  return out;
}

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

// Award Shiro a men and finish the console's running match. Returns when (the
// clock before and after): the finish lies between.
async function finishRunning(page) {
  await ipponButton(page, 'shiro', 'M').tap();
  await settled(page);
  const from = nowHere();
  await finishMatch(page);
  return { from, to: nowHere() };
}
// Start the console's next match, and when.
async function startNext(page) {
  const from = nowHere();
  await startUpNext(page);
  return { from, to: nowHere() };
}

// -------------------------------------------------------------- the calendar

const body = (page) => dayBody(page, 1);
const tails = (page) => body(page).locator('.cal-late-tail');
const lateLine = (page, key) => block(body(page), COMPS[key].name).locator('.cal-block__late');
const lateKey = (page) => page.locator('.cal-late-key');

// A competition's block says it is expected to finish within `window`, in its
// line and to a screen reader, beside the plan it keeps. Returns that finish in
// minutes of the day.
async function expectFinish(page, key, window) {
  const accepted = clocks(window);
  let shown;
  await expect(async () => {
    shown = await estimateIn(lateLine(page, key));
    expect(accepted.map((t) => `~${t}`), `${COMPS[key].name} is expected to finish at ${shown || 'its planned time'}`).toContain(shown);
  }).toPass({ timeout: EXPECT_TIMEOUT_MS, intervals: [100, 250, 500] });
  await expect(lateLine(page, key)).toHaveText(new RegExp(`^Now (expected to finish )?${shown}`));
  const { start, end, label } = await blockTimes(body(page), COMPS[key].name);
  const { planned } = COMPS[key];
  expect([start, end], `${COMPS[key].name} keeps its planned times`).toEqual([planned.start, planned.end]);
  expect(label).toContain(`Now expected to finish about ${shown.slice(1)}.`);
  const at = Number(shown.slice(1, 3)) * 60 + Number(shown.slice(4));
  audit.record({ journey: JOURNEY, step: 'expected finish', competition: COMPS[key].name, planned: hhmm(planned.end), shown, label });
  return at;
}

// The tail under a competition's block, as its box and whether something
// stopped it, or null: it starts at the planned finish, in the block's lane.
async function tailOf(page, key) {
  const frame = await block(body(page), COMPS[key].name).boundingBox();
  const all = await tails(page).evaluateAll((els) => els.map((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height, cut: el.classList.contains('cal-late-tail--cut') };
  }));
  return all.find((t) => Math.abs(t.y - (frame.y + frame.height)) <= 3 && t.x >= frame.x - 2 && t.x + t.width <= frame.x + frame.width + 2) || null;
}

// A competition's tail runs from its planned finish to `finish`, on the clock
// column's own scale.
async function expectTailTo(page, key, finish) {
  const name = COMPS[key].name;
  await expect.poll(() => tailOf(page, key), `${name} has a tail`).not.toBeNull();
  const tail = await tailOf(page, key);
  expect(tail.cut, `nothing stops the tail of ${name}`).toBe(false);
  expect(Math.abs(tail.y - await clockY(page, COMPS[key].planned.end)), `the tail of ${name} starts at its planned finish`).toBeLessThanOrEqual(3);
  expect(Math.abs(tail.y + tail.height - await clockY(page, finish)), `the tail of ${name} ends at its expected finish`).toBeLessThanOrEqual(3);
  return tail;
}
const expectNoTail = (page, key) => expect.poll(() => tailOf(page, key), `${COMPS[key].name} has no tail`).toBeNull();

let shot;
test.beforeAll(() => {
  shot = journeyShots(JOURNEY);
});
// The whole page, from the top: its pinned bar is drawn where the page is scrolled to.
async function shotOfPage(page, step) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, step, { fullPage: true });
}
test.afterAll(() => audit.flush());

test.describe("the organiser's calendar on a late day", () => {
  test.describe.configure({ mode: 'serial' });

  let C; // the court consoles: the operator's iPad
  let H; // the head table's iPad, left on the calendar throughout
  let base;
  let plan; // what the server held before any match was played
  let seeded; // the minute everything is planned around
  let lunchBand;
  const said = {}; // each competition's expected finish, as the calendar gave it

  test.afterAll(async () => {
    for (const p of [C, H]) if (p) await p.context().close();
  });

  test('a late competition, what follows it, and an early one', async ({ browser, serverForFile }, testInfo) => {
    test.setTimeout(420_000);
    ({ base } = await serverForFile(testInfo.file));
    C = await operatorDevice(browser, base, IN_ZONE);

    await test.step('seed the day through the interface', async () => {
      await enterTournament(C, { name: 'Late Cup', courts: COURTS.length });
      seeded = Math.floor(nowHere());
      await openCalendar(C);
      for (const p of [LUNCH, CEREMONY]) {
        await press(C, C.getByRole('button', { name: '+ Add a pause' }));
        await fillPause(C, { name: p.name, start: hhmm(seeded + p.from), length: '1h', courts: p.courts });
      }
      for (const comp of Object.values(COMPS)) {
        comp.id = await createCompetition(C, {
          name: comp.name, kind: 'individual', format: 'knockout', courts: [comp.court], startTime: hhmm(seeded + comp.from),
        });
        await C.goto(`/admin/competition/${encodeURIComponent(comp.id)}/settings`);
        await C.getByLabel('Knockout match duration').fill(comp.duration);
        await saveSettings(C, comp.id);
      }
      for (const comp of Object.values(COMPS)) {
        await pasteRoster(C, comp.id, FIRST_NAMES.slice(0, comp.entrants).map((first, i) => [`${first} ${comp.surname}`, DOJOS[i]]));
        if (comp.stage) await generateDraw(C, comp.id);
        if (comp.stage === 'started') await startCompetition(C, comp.id);
      }
      plan = await storedPlan(C);
      for (const key of DRAWN) {
        const comp = COMPS[key];
        const times = Object.entries(plan.times).filter(([k]) => k.startsWith(`${comp.id} `)).map(([, t]) => t).sort();
        expect(times, `${comp.name} is planned in ${matchesOf(key)} matches`).toHaveLength(matchesOf(key));
        const last = times.at(-1);
        comp.planned = { start: seeded + comp.from, end: Number(last.slice(0, 2)) * 60 + Number(last.slice(3)) + comp.slot };
        audit.record({ journey: JOURNEY, step: 'plan', zone: ZONE, seeded: hhmm(seeded), competition: comp.name, times });
      }
      // Lunch falls after the men's last match and the Ceremony after the
      // seniors' first, or the finishes worked out below mean something else.
      expect(COMPS.men.planned.end).toBe(seeded + 50);
      expect(COMPS.seniors.planned.end).toBe(seeded + CEREMONY.from + PAUSE_MINUTES + 6 * COMPS.seniors.slot);
    });

    H = await operatorDevice(browser, base, IN_ZONE);
    await login(H);
    await openCalendar(H);
    await markPage(H, 'the calendar');
    lunchBand = partPauseBand(H, `Lunch ${hhmm(seeded + LUNCH.from)} to ${hhmm(seeded + LUNCH.from + PAUSE_MINUTES)}`, LUNCH.courtNames);
    await expect(lunchBand.first()).toBeVisible();

    let ceremonyFrom;
    let juniors;
    let men;
    await test.step('the operators play: D late into its Ceremony, C ahead, A late', async () => {
      await openShiaijo(C, 'D');
      await startNext(C);
      ceremonyFrom = await finishRunning(C);
      await answerPauseQuestion(C, 'End Ceremony on Shiaijo D?', 'Not yet');
      await openShiaijo(C, 'C');
      await startNext(C);
      juniors = await finishRunning(C);
      await openShiaijo(C, 'A');
      men = await startNext(C);
    });

    await test.step('the calendar, left open, says when each is now expected to finish', async () => {
      // All seven of the men's matches are still to be played from their start.
      const menEnd = after(men, 7 * COMPS.men.slot);
      said.men = await expectFinish(H, 'men', menEnd);
      // Lunch waits for them and lasts its hour, then the women's seven.
      said.women = await expectFinish(H, 'women', after(menEnd, PAUSE_MINUTES + 7 * COMPS.women.slot));
      // Juniors: two matches of 25 minutes after the one that ended early.
      said.juniors = await expectFinish(H, 'juniors', after(juniors, 2 * COMPS.juniors.slot));
      // Seniors: the Ceremony's full hour from the finish before it, then six matches.
      said.seniors = await expectFinish(H, 'seniors', after(ceremonyFrom, PAUSE_MINUTES + 6 * COMPS.seniors.slot));

      expect(said.juniors, 'Juniors is expected before its plan').toBeLessThan(COMPS.juniors.planned.end);
      for (const key of ['men', 'women', 'seniors']) {
        expect(said[key], `${COMPS[key].name} is expected after its plan`).toBeGreaterThan(COMPS[key].planned.end);
      }
      // Nothing is drawn of Kyu Grades, so nothing is expected of it yet.
      await expect(lateLine(H, 'kyu')).toHaveCount(0);
    });

    await shotOfPage(H, 'tablet');

    await test.step('a late one has a tail as far as its shiaijo is free, an early one has none', async () => {
      await expectTailTo(H, 'men', said.men);
      await expectTailTo(H, 'seniors', said.seniors);
      await expectNoTail(H, 'juniors');
      // Kyu Grades has shiaijo A by the time the women are planned to finish.
      await expectNoTail(H, 'women');
      await expect(lateKey(H)).toHaveText('Expected to finish late');
    });

    await test.step('an overlap keeps its warning beside the delay, on a line of its own', async () => {
      const warning = (key) => block(body(H), COMPS[key].name).locator('.cal-block__warn-line');
      await expect(warning('women')).toBeVisible();
      await expect(warning('kyu')).toBeVisible();
      expect(intersects(await warning('women').boundingBox(), await lateLine(H, 'women').boundingBox()), 'the two lines share room').toBe(false);
    });
    expect(await storedPlan(C), 'nothing the organiser planned has moved').toEqual(plan);
  });

  test('a pause under a tail still opens on a tap', async () => {
    const tail = await expectTailTo(H, 'men', said.men);
    // A point of Lunch's band that the tail covers, brought clear of the page's
    // bars and read again there.
    await tails(H).first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const at = await tailOf(H, 'men');
    expect(at.height).toBe(tail.height);
    const lunchTop = await clockY(H, seeded + LUNCH.from);
    const point = { x: at.x + at.width / 2, y: (lunchTop + at.y + at.height) / 2 };
    expect(point.y, 'the tail runs into Lunch').toBeGreaterThan(lunchTop + 2);
    await H.touchscreen.tap(point.x, point.y);
    const form = H.getByTestId('cal-pause-dialog');
    await expect(form.getByLabel('Pause name')).toHaveValue('Lunch');
    const shown = Date.now();
    await settled(form);
    await shot(H, 'pause-opened-through-the-tail');
    await pressInLayer(H, form.getByRole('button', { name: 'Cancel' }), shown);
    await expect(form).toHaveCount(0);
  });

  test('on a desktop and on a phone', async ({ browser }) => {
    for (const [name, device] of [['desktop', DESK], ['phone', PHONE]]) {
      const ctx = await browser.newContext({ ...device, ...IN_ZONE, baseURL: base });
      try {
        const page = await ctx.newPage();
        await login(page);
        await openCalendar(page);
        for (const key of DRAWN) {
          // On a phone the shiaijo are on pages; what is not on this one is not looked for.
          if (name === 'phone' && !(await blockOpen(body(page), COMPS[key].name).count())) continue;
          await expect(blockOpen(body(page), COMPS[key].name)).toHaveAttribute('aria-label', new RegExp(`Now expected to finish about ${hhmm(said[key])}\\.`));
        }
        await expect(lateKey(page)).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the page scrolls sideways').toBe(true);
        await shotOfPage(page, name);
      } finally {
        await ctx.close();
      }
    }
  });

  test('a match started during a pause brings the expected finish forward', async () => {
    const title = 'End Ceremony on Shiaijo D?';
    await openShiaijo(C, 'D');
    await upNextCard(C).getByRole('button', { name: 'Start match' }).tap();
    expect((await pauseQuestion(C, title)).buttons).toEqual(['Not yet', 'End Ceremony and start']);
    const from = nowHere();
    await answerPauseQuestion(C, title, 'End Ceremony and start');
    await expect(ipponButton(C, 'shiro', 'M')).toBeVisible();
    const started = { from, to: nowHere() };

    // Six matches from that start: now ahead of the plan, so no tail either.
    const forward = await expectFinish(H, 'seniors', after(started, 6 * COMPS.seniors.slot));
    expect(forward, 'the expected finish came forward').toBeLessThan(said.seniors);
    expect(forward, 'to before the plan').toBeLessThan(COMPS.seniors.planned.end);
    await expectNoTail(H, 'seniors');
    // The Ceremony was D's alone: no other shiaijo moved.
    for (const key of ['men', 'women', 'juniors']) {
      await expectFinish(H, key, { from: said[key], to: said[key] });
    }
    await shotOfPage(H, 'tablet-pause-ended-early');

    expect(await pageMark(H), 'the calendar was never reloaded').toBe('the calendar');
    expect(await storedPlan(C), 'the plan and the pauses are as the organiser left them').toEqual(plan);
  });
});
