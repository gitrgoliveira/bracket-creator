// The public calendar on a day that runs late (bc-late), on the PUBLIC project
// (a 390x844 phone, no sign-in) and on a desktop, on the real clock in a time
// zone where it is around midday (recipes/midday.mjs).
//
// Seeded through the interface from the organiser's iPad, times from now:
//
//   Shiaijo A   Open Individual, begun 20 minutes after its plan. Lunch, held
//               by A and B, is planned 5 minutes after its last match; Women's
//               Individual follows Lunch, its draw published, and Kyu Grades
//               follows that, its draw hidden until the organiser publishes it.
//   Shiaijo D   Seniors around a Ceremony of D's own, already under way when
//               the match before it ends: late, until the operator starts the
//               next match and so ends the Ceremony early.
//
// The phone and the desktop open the calendar once and are never reloaded: what
// they show afterwards arrived by itself. What it must be is worked out here
// from the taps' own times and the plan, never by the app's rule.
import { fileURLToPath } from 'node:url';
import { test, expect, serverOptionsFor } from '../fixtures/test.mjs';
import { journeyShots } from '../fixtures/shots.mjs';
import { auditLog } from '../fixtures/audit.mjs';
import { enterTournament } from '../fixtures/setup.mjs';
import { createCompetition } from '../fixtures/wizard.mjs';
import { generateDraw, pasteRoster, publishDraw, startCompetition } from '../fixtures/competition.mjs';
import { saveSettings } from '../fixtures/league.mjs';
import {
  CALENDAR_VISIBILITY, block, calendarPublishToggle, clockY, fillPause, openCalendar, press, publicBlock, publicRow,
} from '../fixtures/calendar.mjs';
import { scheduleTab } from '../fixtures/public.mjs';
import { openShiaijo, startUpNext, upNextCard } from '../fixtures/shiaijo.mjs';
import { finishMatch, ipponButton, settled } from '../fixtures/scoring.mjs';
import { EXPECT_TIMEOUT_MS } from '../fixtures/devices.mjs';
import { answerPauseQuestion, estimateIn, markPage, operatorDevice, pageMark } from '../fixtures/shared-court.mjs';
import { hhmm, middayZone, minutesIn } from '../../screenshots/recipes/midday.mjs';

// One zone for the server and every browser of this file.
const ZONE = middayZone();
const IN_ZONE = { timezoneId: ZONE };
test.use(IN_ZONE);
serverOptionsFor(fileURLToPath(import.meta.url), { env: { TZ: ZONE } });

const JOURNEY = 'calendar-late-public';
const audit = auditLog(JOURNEY);
const DESK = { viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false, deviceScaleFactor: 1 };
const PAUSE_MINUTES = 60;
const COURTS = ['A', 'B', 'C', 'D'];
// A public page reads the day's results once a minute, at a second of its own.
const RESULTS_READ_MS = 90_000;

const FIRST_NAMES = ['Aoi', 'Ben', 'Chie', 'Dan', 'Eri', 'Finn', 'Goro', 'Hana'];
const DOJOS = ['Gyokusen', 'Thames', 'Musashi', 'Seishinkan', 'Mumeishi', 'Hizen', 'Nordic', 'Berlin'];

// Each a knockout of eight, seven matches of 10 minutes (a 6:40 duration, times
// the tournament's 1.5), planned to start `from` minutes from now.
const SLOT = 10;
const DURATION = '6:40';
const MATCHES = 7;
const COMPS = {
  open: { name: 'Open Individual', court: 'A', surname: 'Kato', from: -20, stage: 'started' },
  women: { name: "Women's Individual", court: 'A', surname: 'Mori', from: 115, stage: 'published' },
  kyu: { name: 'Kyu Grades', court: 'A', surname: 'Sato', from: 185, stage: 'hidden' },
  seniors: { name: 'Seniors', court: 'D', surname: 'Hara', from: -7, stage: 'started' },
};
const LUNCH = { name: 'Lunch', courts: ['A', 'B'], from: 55 };
const CEREMONY = { name: 'Ceremony', courts: ['D'], from: -6 };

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

async function openPublicCalendar(page) {
  await page.goto('/schedule');
  await expect(scheduleTab(page, 'Calendar')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.pubcal')).toBeVisible();
}

test('spectators see when a late competition is now expected to finish', async ({ page, browser, baseURL }) => {
  test.setTimeout(480_000);
  const shot = journeyShots(JOURNEY);
  const op = await operatorDevice(browser, baseURL, IN_ZONE);
  const deskCtx = await browser.newContext({ ...DESK, ...IN_ZONE, baseURL });
  const desk = await deskCtx.newPage();

  const lateRow = (key) => publicRow(page, COMPS[key].name).locator('.pubcal-row__late');
  const lateBlock = (key) => publicBlock(desk, COMPS[key].name).locator('.cal-block__late');
  const tails = desk.locator('.pubcal .cal-late-tail');

  // Both open pages say `key` is expected to finish within `window`, beside the
  // plan they keep. Returns that finish in minutes of the day.
  async function expectFinish(key, window, timeout = EXPECT_TIMEOUT_MS) {
    const comp = COMPS[key];
    const accepted = clocks(window).map((t) => `~${t}`);
    const shown = {};
    await expect(async () => {
      for (const [where, line] of [['phone', lateRow(key)], ['desktop', lateBlock(key)]]) {
        shown[where] = await estimateIn(line);
        expect(accepted, `on the ${where}, ${comp.name} is expected to finish at ${shown[where] || 'its planned time'}`).toContain(shown[where]);
      }
    }).toPass({ timeout, intervals: [250, 500, 1000] });
    expect(shown.desktop, 'the two pages agree').toBe(shown.phone);
    await expect(lateRow(key)).toHaveText(new RegExp(`^Now expected to finish ${shown.phone}`));
    await expect(lateBlock(key)).toHaveText(new RegExp(`^Now (expected to finish )?${shown.phone}`));
    await expect(publicBlock(desk, comp.name).locator(':scope > .sr-only')).toHaveText(
      new RegExp(`Shiaijo ${comp.court}, ${hhmm(comp.start)} to ${hhmm(comp.end)}\\. Now expected to finish about ${shown.phone.slice(1)}\\.$`),
    );
    await keepsPlan(key);
    audit.record({ journey: JOURNEY, step: 'expected finish', competition: comp.name, planned: hhmm(comp.end), shown: shown.phone });
    return Number(shown.phone.slice(1, 3)) * 60 + Number(shown.phone.slice(4));
  }
  async function keepsPlan(key) {
    const comp = COMPS[key];
    await expect(publicRow(page, comp.name).locator('.pubcal-row__time')).toHaveText(hhmm(comp.start));
    await expect(publicRow(page, comp.name).locator('.pubcal-row__sub').first()).toHaveText(`Shiaijo ${comp.court}, until ${hhmm(comp.end)}`);
    await expect(publicBlock(desk, comp.name)).toContainText(`${hhmm(comp.start)} to ${hhmm(comp.end)}`);
  }
  // Whether a tail runs from the planned finish of `key` to `finish`.
  async function hasTailTo(key, finish) {
    const top = await clockY(desk, COMPS[key].end);
    const bottom = await clockY(desk, finish);
    const boxes = await tails.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
    const frame = await publicBlock(desk, COMPS[key].name).boundingBox();
    return boxes.some((t) => Math.abs(t.top - top) <= 3 && Math.abs(t.bottom - bottom) <= 3 && t.left >= frame.x - 2 && t.right <= frame.x + frame.width + 2);
  }

  try {
    let plan;
    await test.step('seed the day through the interface, and publish the calendar', async () => {
      await enterTournament(op, { name: 'Late Cup', courts: COURTS.length });
      const seeded = Math.floor(nowHere());
      await openCalendar(op);
      for (const p of [LUNCH, CEREMONY]) {
        await press(op, op.getByRole('button', { name: '+ Add a pause' }));
        await fillPause(op, { name: p.name, start: hhmm(seeded + p.from), length: '1h', courts: p.courts });
      }
      await calendarPublishToggle(op).tap();
      await expect(calendarPublishToggle(op)).toHaveText(CALENDAR_VISIBILITY.unpublish);
      for (const comp of Object.values(COMPS)) {
        comp.id = await createCompetition(op, {
          name: comp.name, kind: 'individual', format: 'knockout', courts: [comp.court], startTime: hhmm(seeded + comp.from),
        });
        await op.goto(`/admin/competition/${encodeURIComponent(comp.id)}/settings`);
        await op.getByLabel('Knockout match duration').fill(DURATION);
        await saveSettings(op, comp.id);
      }
      for (const comp of Object.values(COMPS)) {
        await pasteRoster(op, comp.id, FIRST_NAMES.map((first, i) => [`${first} ${comp.surname}`, DOJOS[i]]));
        await generateDraw(op, comp.id);
        if (comp.stage === 'started') await startCompetition(op, comp.id);
        if (comp.stage === 'published') await publishDraw(op, comp.id);
      }
      plan = await storedPlan(op);
      for (const comp of Object.values(COMPS)) {
        const times = Object.entries(plan.times).filter(([k]) => k.startsWith(`${comp.id} `)).map(([, t]) => t).sort();
        expect(times, `${comp.name} is planned in ${MATCHES} matches`).toHaveLength(MATCHES);
        const last = times.at(-1);
        comp.start = seeded + comp.from;
        comp.end = Number(last.slice(0, 2)) * 60 + Number(last.slice(3)) + SLOT;
        audit.record({ journey: JOURNEY, step: 'plan', zone: ZONE, seeded: hhmm(seeded), competition: comp.name, times });
      }
      // The finishes worked out below stand on this order of the plan.
      expect([COMPS.open.end, COMPS.women.end, COMPS.kyu.end]).toEqual([seeded + 50, seeded + 185, seeded + 255]);
      expect(COMPS.seniors.end).toBe(seeded + CEREMONY.from + PAUSE_MINUTES + 6 * SLOT);
    });

    let ceremonyFrom;
    let opened;
    await test.step('the operators play: D late into its Ceremony, A late', async () => {
      await openShiaijo(op, 'D');
      await startUpNext(op);
      await ipponButton(op, 'shiro', 'M').tap();
      await settled(op);
      let from = nowHere();
      await finishMatch(op);
      ceremonyFrom = { from, to: nowHere() };
      await answerPauseQuestion(op, 'End Ceremony on Shiaijo D?', 'Not yet');
      await openShiaijo(op, 'A');
      from = nowHere();
      await startUpNext(op);
      opened = { from, to: nowHere() };
    });

    // All seven of the Open's matches are still to be played from their start;
    // Lunch waits for them and lasts its hour; then the women's seven.
    const openEnd = after(opened, MATCHES * SLOT);
    const womenEnd = after(openEnd, PAUSE_MINUTES + MATCHES * SLOT);
    const said = {};
    await test.step('a phone and a desktop opening the calendar see each expected finish beside the plan', async () => {
      await openPublicCalendar(page);
      await openPublicCalendar(desk);
      await markPage(page, 'the phone');
      await markPage(desk, 'the desktop');
      said.open = await expectFinish('open', openEnd);
      said.women = await expectFinish('women', womenEnd);
      // The Ceremony's full hour from the finish before it, then six matches.
      said.seniors = await expectFinish('seniors', after(ceremonyFrom, PAUSE_MINUTES + 6 * SLOT));
      for (const key of ['open', 'women', 'seniors']) {
        expect(said[key], `${COMPS[key].name} is expected after its plan`).toBeGreaterThan(COMPS[key].end);
      }
    });

    await test.step('the timetable marks a late finish with a tail and its key, and nothing on it can be pressed', async () => {
      await expect.poll(() => hasTailTo('open', said.open), 'the tail of Open Individual').toBe(true);
      await expect.poll(() => hasTailTo('seniors', said.seniors), 'the tail of Seniors').toBe(true);
      await expect(desk.locator('.pubcal .cal-late-key')).toHaveText('Expected to finish late');
      await expect(desk.locator('.pubcal .cal-grid-frame').getByRole('button')).toHaveCount(0);
      // The phone's list says it in words alone.
      await expect(page.locator('.cal-late-tail, .cal-late-key')).toHaveCount(0);
      for (const p of [page, desk]) {
        expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the page scrolls sideways').toBe(true);
      }
    });

    await test.step('a hidden draw shows spectators its plan alone, while the organiser sees its delay', async () => {
      await openCalendar(op);
      const organiserLine = block(op, COMPS.kyu.name).locator('.cal-block__late');
      const accepted = clocks(after(womenEnd, MATCHES * SLOT)).map((t) => `~${t}`);
      await expect.poll(async () => accepted.includes(await estimateIn(organiserLine)), 'the organiser sees Kyu Grades late').toBe(true);
      await keepsPlan('kyu');
      await expect(lateRow('kyu')).toHaveCount(0);
      await expect(lateBlock('kyu')).toHaveCount(0);
      await expect(publicBlock(desk, COMPS.kyu.name).locator(':scope > .sr-only')).not.toContainText('expected');
      await shot(op, 'organiser-hidden-draw', { fullPage: true });
      await shot(page, 'phone', { fullPage: true });
      await shot(desk, 'desktop', { fullPage: true });
    });

    await test.step('publishing that draw brings its expected finish to the open pages', async () => {
      await publishDraw(op, COMPS.kyu.id);
      said.kyu = await expectFinish('kyu', after(womenEnd, MATCHES * SLOT));
    });

    await test.step('a match started during a pause brings the expected finish forward on the open pages', async () => {
      const title = 'End Ceremony on Shiaijo D?';
      await openShiaijo(op, 'D');
      await upNextCard(op).getByRole('button', { name: 'Start match' }).tap();
      const from = nowHere();
      await answerPauseQuestion(op, title, 'End Ceremony and start');
      await expect(ipponButton(op, 'shiro', 'M')).toBeVisible();
      const started = { from, to: nowHere() };
      // Six matches from that start: ahead of the plan, so its tail goes.
      const forward = await expectFinish('seniors', after(started, 6 * SLOT), RESULTS_READ_MS);
      expect(forward, 'the expected finish came forward, to before the plan').toBeLessThan(COMPS.seniors.end);
      await expect.poll(() => hasTailTo('seniors', said.seniors), 'the tail of Seniors is gone').toBe(false);
      // The Ceremony was D's alone: shiaijo A is where it was.
      for (const key of ['open', 'women', 'kyu']) await expectFinish(key, { from: said[key], to: said[key] });
      await shot(page, 'phone-pause-ended-early', { fullPage: true });
      await shot(desk, 'desktop-pause-ended-early', { fullPage: true });
    });

    expect([await pageMark(page), await pageMark(desk)], 'neither page was reloaded').toEqual(['the phone', 'the desktop']);
    expect(await storedPlan(op), 'the plan and the pauses are as the organiser left them').toEqual(plan);
  } finally {
    audit.flush();
    await op.context().close();
    await deskCtx.close();
  }
});
