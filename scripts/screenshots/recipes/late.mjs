// A day that runs late around a pause: both calendars with a competition now
// expected to finish late, the Tournament schedule with both times beside a
// pause, and the question a start asks before a pause ends.
//
// All of it follows the clock: the app says when a match or a competition is
// expected from the time it is now, and the server keeps the time each result
// was recorded. So these captures run on the real clock, with every time
// planned from now, and their pictures differ on every run: copy one only when
// the page it shows has changed. A pause around now must not meet midnight,
// whatever hour the run is made at, so the server and the pages are put in the
// time zone where it is around midday (recipes/midday.mjs).
//
// The runner starts a group's server in the time zone of this computer, so each
// group here starts one of its own in the seed, as the update group does; the
// recipes therefore name no `route`, which the runner opens on its own server.
import { start } from '../lib/server.mjs';
import { client } from '../lib/api.mjs';
import { VIEWER_SOURCES } from '../lib/scope.mjs';
import { CONTEXT_DEFAULTS, courtConsoleRuns, settle, withAdminPage } from '../lib/ui.mjs';
import { INLINE_EDITOR, TAP_DWELL_MS, finishBtn, scoreWriteAnswered, tapIppon } from '../lib/editor.mjs';
import { hhmm, middayZone, minutesIn } from './midday.mjs';

const TOURNAMENT = { name: 'Northgate Taikai', venue: 'Northgate Sports Hall', courts: ['A', 'B'] };
const PAUSE = 'Lunch';
const PAUSE_MINUTES = 60;

const DOJOS = ['Kenshinkan', 'Musashi Dojo', 'Seishinkan', 'Seibukan', 'Hokushinkan', 'Nordic Kendo', 'Berlin Kenyu', 'Paris Kendo Club'];
const roster = (names) => names.map((name, i) => ({ name, dojo: DOJOS[i] }));

// One match's planned length, and the clock time that gives it: the server
// plans a match at 1.5 times its duration on the clock.
const minutesPerMatch = (minutes) => ({ knockoutMatchDurationSeconds: minutes * 40 });

// Every one a knockout of eight, so seven matches one after another on its
// shiaijo; `from` is its planned start in minutes from now.
//
//   A   Men's Individual is 20 minutes behind: its second match starts now, 20
//       minutes after its plan. Lunch waits for it, and so does Women's
//       Individual, planned straight after Lunch.
//   B   Veterans Individual starts now, as planned, and Juniors Individual
//       follows Lunch: nothing there is late.
const COMPS = [
  {
    id: 'mens-individual', name: "Men's Individual", court: 'A', from: -35, slot: 15, late: true, started: true,
    names: ['Haruki Tanaka', 'Ren Suzuki', 'Sota Yamamoto', 'Yuto Watanabe', 'Riku Nakamura', 'Erik Lund', 'Felix Bauer', 'Pierre Dubois'],
  },
  {
    id: 'womens-individual', name: "Women's Individual", court: 'A', from: 130, slot: 10, late: true,
    names: ['Aiko Sato', 'Hana Ito', 'Mio Abe', 'Yui Endo', 'Elena Rossi', 'Karin Lind', 'Lena Vogel', 'Sophie Martin'],
  },
  {
    id: 'veterans-individual', name: 'Veterans Individual', court: 'B', from: 0, slot: 10, started: true,
    names: ['Kenji Mori', 'Taro Ono', 'Shigeru Kato', 'Isamu Hayashi', 'Osamu Fujii', 'Lars Holm', 'Jonas Weber', 'Marc Lefevre'],
  },
  {
    id: 'juniors-individual', name: 'Juniors Individual', court: 'B', from: 130, slot: 10,
    names: ['Sora Kimura', 'Kaito Saito', 'Daiki Yoshida', 'Aoi Takahashi', 'Yuma Sasaki', 'Nils Berg', 'Emil Koch', 'Louis Moreau'],
  },
];
// Straight after the last morning match of both shiaijo.
const LUNCH_FROM = 70;
const LATE = COMPS.filter((c) => c.late);
const ON_TIME = COMPS.filter((c) => !c.late);

// The question's own day: Lunch began 20 minutes ago with one morning match
// left over, so shiaijo A has stood empty for 15 minutes or more.
const LEFTOVER = {
  id: 'mens-individual', name: "Men's Individual", court: 'A', from: -30, slot: 10, names: COMPS[0].names,
};
const LEFTOVER_LUNCH_FROM = -20;

// Start a server of this group's own around midday, seed it, and return the
// fixture its recipes and teardown read. `now` is the plan's own "now", in
// minutes of the day: the nearest five minutes, so the planned times read as an
// organiser's do. Until the teardown, every page the harness opens is in that
// zone too: the runner reads CONTEXT_DEFAULTS for each capture's context, as
// withAdminPage does for a seed's, and runs one group at a time.
async function aroundMidday(seed) {
  const zone = middayZone();
  const usual = CONTEXT_DEFAULTS.timezoneId;
  const server = await start('mobile', { env: { TZ: zone } });
  const stop = async () => {
    CONTEXT_DEFAULTS.timezoneId = usual;
    await server.stop();
  };
  CONTEXT_DEFAULTS.timezoneId = zone;
  try {
    const now = Math.round(minutesIn(zone) / 5) * 5;
    const date = new Intl.DateTimeFormat('en-GB', { timeZone: zone }).format(new Date()).replaceAll('/', '-');
    const fixture = { base: server.base, now, stop };
    await seed({ api: client(server.base), base: server.base, now, date });
    return fixture;
  } catch (err) {
    // The runner calls teardown only for a seed that returned.
    await stop();
    throw err;
  }
}

const lunchAt = (minutes) => [{ name: PAUSE, start: hhmm(minutes), length: '1h', day: 0 }];

async function drawn(api, comp, { now, date }) {
  await api.competition(comp.id, comp.name, {
    date, format: 'knockout', courts: [comp.court], startTime: hhmm(now + comp.from), ...minutesPerMatch(comp.slot),
  });
  await api.participants(comp.id, roster(comp.names));
  await api.generateDraw(comp.id);
}

// The court console, once it runs its shiaijo.
async function openConsole(page, base, court) {
  await page.goto(`${base}/admin/shiaijo/${court}`, { waitUntil: 'domcontentloaded' });
  await courtConsoleRuns(page);
}
const startButton = (page) => page.locator('.shiaijo-upnext__card').getByRole('button', { name: 'Start match' });

async function startNext(page) {
  const started = scoreWriteAnswered(page, 'running');
  await startButton(page).click();
  await started;
}

// Score the console's running match for Aka and finish it; the console starts
// the next one by itself.
async function finishRunning(page) {
  const editor = page.locator(INLINE_EDITOR).first();
  await tapIppon(page, 'aka', 'M');
  await tapIppon(page, 'aka', 'K');
  await finishBtn(editor).click();
  await editor.getByRole('button', { name: /^Tap again to finish/ }).waitFor({ state: 'visible', timeout: 3000 });
  await page.waitForTimeout(TAP_DWELL_MS);
  const landed = Promise.all([scoreWriteAnswered(page, 'completed'), scoreWriteAnswered(page, 'running')]);
  await finishBtn(editor).click();
  await landed;
}

const seedLateDay = (browser) => async ({ api, base, now, date }) => {
  await api.tournament({ ...TOURNAMENT, date, pauses: lunchAt(now + LUNCH_FROM) });
  for (const comp of COMPS) {
    await drawn(api, comp, { now, date });
    if (comp.started) await api.start(comp.id);
    else await api.publishDraw(comp.id);
  }
  await api.publishCalendar();
  // The results go through the court console: the times the pages work out hang
  // on when each match was started and finished there.
  await withAdminPage(browser, { width: 1180, height: 820 }, async (page) => {
    await openConsole(page, base, 'B');
    await startNext(page);
    await openConsole(page, base, 'A');
    await startNext(page);
    await finishRunning(page);
  });
};

async function seedLeftoverMatch({ api, now, date }) {
  await api.tournament({ ...TOURNAMENT, date, pauses: lunchAt(now + LEFTOVER_LUNCH_FROM) });
  await drawn(api, LEFTOVER, { now, date });
  await api.start(LEFTOVER.id);
}

// The estimate shown inside `loc`, in minutes of the day, or null for none.
async function estimateIn(loc) {
  const [shown] = await loc.locator('.pace-projected > [aria-hidden="true"]').allInnerTexts();
  const m = /^~(\d\d):(\d\d)$/.exec((shown || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// Both calendars mark the late competitions, each with an expected finish after
// its planned one, and no other. `entry` finds a competition's block or row.
async function assertExpectedFinishes(entry, now) {
  for (const comp of LATE) {
    const planned = now + comp.from + 7 * comp.slot;
    const shown = await estimateIn(entry(comp.name));
    if (shown === null || shown <= planned) {
      throw new Error(`${comp.name} is not shown as finishing after ${hhmm(planned)}: ${shown === null ? 'no expected finish' : hhmm(shown)}`);
    }
  }
  for (const comp of ON_TIME) {
    if (await estimateIn(entry(comp.name)) !== null) throw new Error(`${comp.name} runs to its plan but shows an expected finish`);
  }
}
const blocks = (page) => (name) => page.getByTestId('cal-block').filter({ hasText: name });
async function assertLateGrid({ page, fixture }) {
  await assertExpectedFinishes(blocks(page), fixture.now);
  await page.locator('.cal-late-key').waitFor({ state: 'visible', timeout: 5000 });
  if (!(await page.locator('.cal-late-tail').count())) throw new Error('no late competition has a tail');
}

async function open({ page, fixture }, route, waitFor) {
  await page.goto(fixture.base + route, { waitUntil: 'domcontentloaded' });
  await page.locator(waitFor).first().waitFor({ state: 'visible', timeout: 20000 });
}

export const families = {
  late: {
    server: 'mobile',
    // SINCE scoping inputs (lib/scope.mjs): both calendars and the pauses. The
    // estimate itself (court_pace.jsx) and the schedule page are claimed by
    // nobody, so a change there runs every group, this one included.
    sources: [...VIEWER_SOURCES, 'web-mobile/js/admin_calendar', 'web-mobile/js/calendar_', 'web-mobile/js/pause_'],
    assets: ['midday.mjs'],
    seed: ({ browser }) => aroundMidday(seedLateDay(browser)),
    teardown: ({ stop }) => stop(),
  },
  late_question: {
    server: 'mobile',
    sources: ['web-mobile/js/admin_shiaijo', 'web-mobile/js/calendar_', 'web-mobile/js/pause_'],
    assets: ['midday.mjs'],
    seed: () => aroundMidday(seedLeftoverMatch),
    teardown: ({ stop }) => stop(),
  },
};

export const recipes = [
  {
    // The organiser's calendar: Men's Individual with its expected finish and
    // the striped tail into Lunch, Women's Individual late after it, and
    // shiaijo B to its plan. Tall enough for the last tail at any
    // minute of the hour.
    name: 'mobile-calendar-late',
    family: 'late',
    viewport: { width: 1280, height: 1000 },
    capture: 'viewport',
    auth: 'admin',
    drive: (args) => open(args, '/admin/calendar', '.cal-block__late'),
    assert: assertLateGrid,
  },
  {
    // The same day on a spectator's computer, never signed in.
    name: 'public-calendar-late',
    family: 'late',
    viewport: { width: 1280, height: 860 },
    capture: 'viewport',
    drive: (args) => open(args, '/schedule', '.pubcal .cal-block__late'),
    assert: assertLateGrid,
  },
  {
    // And on a spectator's phone, where the list says it in words alone.
    name: 'public-calendar-late-phone',
    family: 'late',
    viewport: { width: 390, height: 660 },
    dpr: 2,
    touch: true,
    capture: 'viewport',
    drive: (args) => open(args, '/schedule', '.pubcal-row__late'),
    assert: ({ page, fixture }) => assertExpectedFinishes(
      (name) => page.locator('.pubcal-row').filter({ hasText: name }), fixture.now,
    ),
  },
  {
    // The Tournament schedule from the Court pace panel down: shiaijo A's
    // matches before and after Lunch with both times, B's with the plan alone.
    name: 'projected-times-pause',
    family: 'late',
    viewport: { width: 1280, height: 1060 },
    capture: 'viewport',
    auth: 'admin',
    drive: async (args) => {
      await open(args, '/admin/schedule', '.tw-match .pace-projected');
      const panel = args.page.getByTestId('court-pace-panel');
      await panel.getByRole('button', { name: 'Court pace' }).click();
      await panel.getByText('behind').first().waitFor({ state: 'visible', timeout: 5000 });
      // Clear of the bars that stay at the top of the page.
      await panel.evaluate((el) => window.scrollBy(0, el.getBoundingClientRect().top - 112));
      await settle(args.page);
    },
    assert: async ({ page, fixture: { now } }) => {
      const first = (comp) => page.locator('.tw-match').filter({ hasText: comp.name }).filter({ hasText: hhmm(now + comp.from) });
      const [, women] = COMPS;
      const shown = await estimateIn(first(women));
      if (shown === null || shown < now + LUNCH_FROM + PAUSE_MINUTES + 5) {
        throw new Error(`the first match after ${PAUSE} does not show a later time: ${shown === null ? 'none' : hhmm(shown)}`);
      }
      for (const comp of ON_TIME) {
        if (await estimateIn(page.locator('.tw-match').filter({ hasText: comp.name })) !== null) {
          throw new Error(`${comp.name} runs to its plan but its matches show an estimate`);
        }
      }
    },
  },
  {
    // The court console asking whether Lunch is over, before it starts the
    // morning match that was left over.
    name: 'end-pause-question',
    family: 'late_question',
    viewport: { width: 1180, height: 820 },
    capture: 'viewport',
    auth: 'admin',
    drive: async ({ page, fixture }) => {
      await openConsole(page, fixture.base, LEFTOVER.court);
      await startButton(page).click();
      await page.getByRole('dialog', { name: `Is ${PAUSE} over on Shiaijo ${LEFTOVER.court}?`, exact: true })
        .waitFor({ state: 'visible', timeout: 15000 });
      await settle(page);
    },
    assert: async ({ page }) => {
      const labels = (await page.getByRole('dialog').locator('.modal__foot button').allInnerTexts()).map((t) => t.trim());
      for (const want of ['Not yet', `Start, ${PAUSE} comes after`, `${PAUSE} is over, start`]) {
        if (!labels.includes(want)) throw new Error(`the question has no "${want}" button: ${labels.join(', ')}`);
      }
    },
  },
];
