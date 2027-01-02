// The competition calendar (/admin/calendar, admin_calendar.jsx): its Publish
// calendar button and the public calendar it shows (viewer_calendar.jsx), its pauses,
// its blocks, its clock rows, the Move dialog, the "Moved ... just now" line and its Undo. Every selector
// for those lives here.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect } from '@playwright/test';
import { hhmm } from '../../screenshots/recipes/midday.mjs';
import { isCoarse } from './pointer.mjs';
import { dwell } from './pace.mjs';
import { escape } from './text.mjs';

// A touch screen taps, a mouse clicks: the calendar is walked on both.
export const press = async (page, loc) => ((await isCoarse(page)) ? loc.tap() : loc.click());

// Presses a button of a layer that was seen opening at `shown`: the layer
// ignores a tap inside the bounce window of its opening.
export async function pressInLayer(page, loc, shown) {
  await dwell(page, shown);
  await press(page, loc);
}

// Fills in the pause form that is open and saves it, then waits for its band.
// p: { name, day (0 for every day), start, length, matchesGoOn, courts }.
// courts lists the shiaijo the pause is for, by letter; left out, every box
// stays as the form opened it (a new pause is for every shiaijo).
export async function fillPause(page, p) {
  const form = page.getByTestId('cal-pause-dialog');
  await expect(form).toBeVisible();
  const shown = Date.now();
  await form.getByLabel('Pause name').fill(p.name);
  if (p.day !== undefined) await form.getByLabel('On', { exact: true }).selectOption(String(p.day));
  await form.getByLabel('Starts at').fill(p.start);
  await form.getByLabel('Length').fill(p.length);
  if (p.courts) await tickPauseCourts(page, form, p.courts, shown);
  if (p.matchesGoOn) await pressInLayer(page, form.getByLabel('Matches stop for this pause'), shown);
  await pressInLayer(page, form.getByRole('button', { name: 'Save pause' }), shown);
  await expect(form).toHaveCount(0);
}

// Ticks exactly the shiaijo `courts` in the open pause form's Shiaijo boxes
// (each box's label is its letter, beside All), one press on the label of each
// box to change.
async function tickPauseCourts(page, form, courts, shown) {
  const labels = form.getByRole('group', { name: 'Shiaijo' }).locator('label');
  const count = await labels.count();
  for (let i = 0; i < count; i += 1) {
    const label = labels.nth(i);
    const name = (await label.innerText()).trim();
    if (name === 'All') continue;
    const box = label.getByRole('checkbox');
    const want = courts.includes(name);
    if ((await box.isChecked()) !== want) await pressInLayer(page, label, shown);
    await expect(box, `the box of Shiaijo ${name}`).toBeChecked({ checked: want });
  }
}

// A pause's band, named by the text it shows ("Lunch 12:30 to 13:30").
export const pauseBand = (scope, label) => scope.getByRole('button', { name: label, exact: true });

// The band of a pause for some shiaijo: its name adds them after the text it
// shows, from a part only a screen reader reads ("Photos 09:15 to 09:45, Shiaijo
// B"), which the name computation may set off with a space.
export const partPauseBand = (scope, label, shiaijo) => scope.getByRole('button', {
  name: new RegExp(`^${escape(label)}\\s*, Shiaijo ${escape(shiaijo)}$`),
});

// A pause's band by the text it shows, where it is not a button (the public
// grid, which nothing on can be pressed).
export const pauseBandShowing = (scope, text) => scope.locator('.cal-pause-band').filter({ hasText: text });

// Checks that `band` covers the shiaijo columns `first` to `last` (0-based, in
// the calendar's column order) of `day` (a day's body), and no other.
export async function expectBandOverColumns(band, day, first, last) {
  const lanes = day.locator('.cal-lane-col');
  const b = await band.boundingBox();
  const from = await lanes.nth(first).boundingBox();
  const to = await lanes.nth(last).boundingBox();
  const slack = 2; // a border and sub-pixel rounding
  expect(Math.abs(b.x - from.x), `the band starts at ${b.x}, its first column at ${from.x}`).toBeLessThanOrEqual(slack);
  expect(Math.abs(b.x + b.width - (to.x + to.width)), `the band ends at ${b.x + b.width}, its last column at ${to.x + to.width}`)
    .toBeLessThanOrEqual(slack);
}

// The lines above the organiser's calendar that name a pause the competitions
// hide, each with its Change it button.
export const coveredPauseLine = (page, text) => page.getByTestId('cal-covered-pauses').locator('.cal-unused-pause').filter({ hasText: text });

export async function openCalendar(page) {
  await page.goto('/admin/calendar');
  await expect(page.locator('.cal-grid-frame')).toBeVisible();
}

// Who sees the calendar (admin_calendar.jsx): the button's two labels, the line
// under the heading in each state, and the toasts a tap leaves.
export const CALENDAR_VISIBILITY = {
  publish: 'Publish calendar',
  unpublish: 'Unpublish',
  unpublishedHint: 'Not published. Spectators see only competitions whose draw is published or that have started.',
  publishedHint: 'Published. Spectators can see this calendar on the Schedule page. Changes you make show there at once. Open the Schedule page',
  publishedToast: 'Calendar published. Spectators can see it now.',
  unpublishedToast: 'Calendar unpublished. Anyone who looked still has what they saw.',
};
export const calendarPublishToggle = (page) => page.getByTestId('cal-publish-toggle');
export const calendarPublishedHint = (page) => page.getByTestId('cal-published-hint');

// The public Schedule page's Calendar tab: a row of a day's list on a phone, a
// block of the read-only grid on anything wider.
export const publicRow = (page, text) => page.locator('.pubcal-row').filter({ hasText: text });
export const publicBlock = (page, name) => page.locator('.pubcal [data-testid="cal-block"]').filter({ hasText: name });

// A block's open control, named by its accessible label, which starts
// "<name>, HH:MM to [about ]HH:MM." (`within` narrows it to one day's body).
export const blockOpen = (scope, name) => scope.getByRole('button', { name: new RegExp(`^${escape(name)}, `) });

// The block frame around that control (it also holds the Move button). The
// `has` locator is matched inside each frame, so it is built from the page,
// not from `scope` (a day's body would then be looked for inside the block).
const pageOf = (scope) => (typeof scope.page === 'function' ? scope.page() : scope);
export const block = (scope, name) => scope.locator('[data-testid="cal-block"]').filter({ has: blockOpen(pageOf(scope), name) });

// One day's body: the blocks placed on tournament day `day` (1-based).
export const dayBody = (page, day) => page.locator(`.cal-day-body[data-cal-day="${day}"]`);

export const moveButton = (scope, name) => scope.getByRole('button', { name: `Move ${name}`, exact: true });

// "<name>, 10:00 to about 11:45." -> { start: 600, end: 705 } (minutes).
export async function blockTimes(scope, name) {
  const label = await blockOpen(scope, name).getAttribute('aria-label');
  const m = /^.+?, (\d\d):(\d\d) to (?:about )?(\d\d):(\d\d)\./.exec(label || '');
  if (!m) throw new Error(`blockTimes: no time range in "${label}"`);
  return { start: Number(m[1]) * 60 + Number(m[2]), end: Number(m[3]) * 60 + Number(m[4]), label };
}

// Where the clock column puts minute `mins` of the day, in page pixels, from
// the clock's own hour rows (so the scale is read off the page, not assumed).
export async function clockY(page, mins) {
  const cells = page.locator('.cal-clock-cell');
  const texts = await cells.allInnerTexts();
  const hour = Math.floor(mins / 60);
  const at = texts.findIndex((t) => t.trim() === `${String(hour).padStart(2, '0')}:00`);
  if (at < 0 || at + 1 >= texts.length) throw new Error(`clockY: no ${hour}:00 row and the next`);
  const a = await cells.nth(at).boundingBox();
  const b = await cells.nth(at + 1).boundingBox();
  return a.y + ((b.y - a.y) * (mins - hour * 60)) / 60;
}

// Open a block's Move dialog, set its day (an option whose label holds
// `dayText`) and start, and move it. Returns once the "Moved ... just now"
// line shows.
export async function moveBlock(page, name, { dayText, start }) {
  // A mouse sees a block's Move button only while it points at the block.
  if (!(await isCoarse(page))) await blockOpen(page, name).hover({ position: { x: 8, y: 8 } });
  await press(page, moveButton(page, name));
  const dlg = page.getByTestId('cal-move-dialog');
  await expect(dlg.locator('#cal-move-day')).toBeVisible();
  const shown = Date.now();
  if (dayText) {
    const sel = dlg.locator('#cal-move-day');
    const label = (await sel.locator('option').allInnerTexts()).find((t) => t.includes(dayText));
    if (!label) throw new Error(`moveBlock: no day option holds "${dayText}"`);
    await sel.selectOption({ label });
  }
  if (start) await dlg.locator('#cal-move-start').fill(start);
  const go = dlg.getByRole('button', { name: 'Move', exact: true });
  await expect(go).toBeEnabled();
  await pressInLayer(page, go, shown);
  await expect(dlg).toHaveCount(0);
  await expect(movedLine(page)).toContainText(`Moved ${name} just now`);
}

export const movedLine = (page) => page.getByTestId('cal-moved-line');

export async function undoMove(page) {
  await press(page, movedLine(page).getByRole('button', { name: 'Undo' }));
  await expect(movedLine(page)).toHaveCount(0);
}

// The line boxes of the text a block shows: one rect per rendered line of
// every text node, kept to the part inside the block (a line the block clips
// is not shown) and dropped when it has no area.
export function lineBoxes(frame) {
  return frame.evaluate((el) => {
    const outer = el.getBoundingClientRect();
    const out = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim()) continue;
      if (n.parentElement.closest('button')) continue; // the Move button's own text
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        const left = Math.max(r.left, outer.left);
        const right = Math.min(r.right, outer.right);
        const top = Math.max(r.top, outer.top);
        const bottom = Math.min(r.bottom, outer.bottom);
        if (right - left > 0.5 && bottom - top > 0.5) {
          out.push({ x: left, y: top, width: right - left, height: bottom - top, text: n.textContent.trim() });
        }
      }
    }
    return out;
  });
}

// Do two boxes ({ x, y, width, height }) share any area?
export const intersects = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// Is the point at the centre of `loc` inside `frame` (the element a tap there
// would reach belongs to it)?
export function ownsItsCentre(frame) {
  return frame.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit);
  });
}

// The calendar's long press, read from its one source as pace.mjs reads the
// tap guard's window: a guessed hold would drift from the app unnoticed.
const LONG_PRESS_MS = (() => {
  const file = fileURLToPath(new URL('../../../web-mobile/js/calendar_move.jsx', import.meta.url));
  const m = /export const LONG_PRESS_MS = (\d+);/.exec(fs.readFileSync(file, 'utf8'));
  if (!m) throw new Error(`calendar: no LONG_PRESS_MS found in ${file}`);
  return Number(m[1]);
})();

// Press and hold `loc` with one finger past the calendar's long press, drag it
// `dy` pixels down in small steps, and let go: the touch screen's drag. Sent
// as raw touch events over CDP, which Chromium turns into the pointer events
// the calendar listens for (Playwright's touchscreen only taps).
export async function holdAndDrag(page, loc, { dy, steps = 12 }) {
  await loc.scrollIntoViewIfNeeded();
  const box = await loc.boundingBox();
  const x = Math.round(box.x + Math.min(12, box.width / 2));
  const y = Math.round(box.y + Math.min(10, box.height / 2));
  const cdp = await page.context().newCDPSession(page);
  try {
    const touch = (type, py) => cdp.send('Input.dispatchTouchEvent', {
      type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: py, id: 1 }],
    });
    await touch('touchStart', y);
    // The press has to be held, not waited for: nothing on the page says the
    // long press has fired until the drag shows its ghost.
    await page.waitForTimeout(LONG_PRESS_MS + 250);
    for (let i = 1; i <= steps; i += 1) await touch('touchMove', Math.round(y + (dy * i) / steps));
    await touch('touchEnd');
  } finally {
    await cdp.detach();
  }
}

// Standard 8-competitor names and dojos shared by the live-pace journeys.
export const FIRST_NAMES = ['Aoi', 'Ben', 'Chie', 'Dan', 'Eri', 'Finn', 'Goro', 'Hana'];
export const DOJOS = ['Gyokusen', 'Thames', 'Musashi', 'Seishinkan', 'Mumeishi', 'Hizen', 'Nordic', 'Berlin'];

// Minutes after something that happened between two readings of the clock.
export const after = ({ from, to }, plus) => ({ from: from + plus, to: to + plus });

// What a time in that window may read as, rounded to the nearest minute.
export function clocks({ from, to }) {
  const out = [];
  for (let m = Math.floor(from); m <= Math.ceil(to); m += 1) out.push(hhmm(m));
  return out;
}

// What the server holds of the plan: every match's planned time, by competition
// and match, and the tournament's pauses.
export const storedPlan = (page) => page.evaluate(async () => {
  const [comps, tournament] = await Promise.all([window.API.fetchCompetitions(), window.API.fetchTournament()]);
  const times = {};
  for (const c of comps) {
    for (const m of [...(c.poolMatches || []), ...(c.bracket?.rounds || []).flat()]) times[`${c.id} ${m.id}`] = m.scheduledAt;
  }
  return { times, pauses: tournament.pauses };
});
