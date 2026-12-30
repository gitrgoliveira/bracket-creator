// The public calendar, on the PUBLIC project (a 390x844 phone, no sign-in).
//
// With nothing published and no draw made, the public Schedule page has no
// tabs. The organiser taps Publish calendar and a Schedule page that is already
// open gains Calendar and Every match by itself, staying on the list it was
// showing. A spectator who opens the page now lands on Calendar: a list in time
// order on a phone, the read-only grid on a desktop. Unpublish takes the tabs
// away again, from both open pages.
//
// The test's own `page` is the spectator's phone. The tournament is seeded from
// a SECOND context with the operator's iPad (OPERATOR_DEVICE), through the
// interface, and that page stays on the organiser's calendar.
//
// One day, two shiaijo, no draw at any point:
//   Photos      09:15 to 09:45, shiaijo B only, matches stop
//   Plan Open   shiaijo A and B, starting 10:00, 16 expected
//   Lunch       12:30 to 13:30, matches stop
//   Grading     15:00 to 16:00, matches go on
// The pause for shiaijo B alone is a band over that column only, on the
// organiser's calendar and on the public grid, and the phone's list names its
// shiaijo on a second line, which a pause for every shiaijo does not have.
import { test, expect } from '../fixtures/test.mjs';
import { OPERATOR_DEVICE } from '../fixtures/devices.mjs';
import { journeyShots } from '../fixtures/shots.mjs';
import { createTournament } from '../fixtures/setup.mjs';
import { createCompetition } from '../fixtures/wizard.mjs';
import { toastText } from '../fixtures/roster.mjs';
import { scheduleTab } from '../fixtures/public.mjs';
import { escape } from '../fixtures/text.mjs';
import {
  CALENDAR_VISIBILITY, calendarPublishToggle, calendarPublishedHint, dayBody, expectBandOverColumns, fillPause, openCalendar,
  partPauseBand, pauseBand, pauseBandShowing, press, publicBlock, publicRow,
} from '../fixtures/calendar.mjs';

const DESK = { viewport: { width: 1280, height: 900 }, hasTouch: false, isMobile: false, deviceScaleFactor: 1 };
const CUP = 'Plan Cup';
const COMP = 'Plan Open';
// The pause for one shiaijo: B, the second of the day's two columns.
const PHOTOS = { name: 'Photos', start: '09:15', length: '30m', courts: ['B'] };
const PHOTOS_TIMES = 'Photos 09:15 to 09:45';
const COLUMN_B = 1;

const tabs = (page) => page.getByRole('tablist', { name: 'Schedule' });

async function openSchedule(page) {
  await page.goto('/schedule');
  await expect(page.getByRole('heading', { level: 1, name: 'Schedule' })).toBeVisible();
  await expect(page.locator('.viewer__body')).toBeVisible();
}

async function toggle(op, { from, to, hint, toast }) {
  await expect(calendarPublishToggle(op)).toHaveText(from);
  await calendarPublishToggle(op).tap();
  await expect(calendarPublishToggle(op)).toHaveText(to);
  await expect(calendarPublishedHint(op)).toHaveText(hint);
  expect(await toastText(op, new RegExp(`^${escape(toast)}$`))).toBe(toast);
}

test('Publish calendar gives spectators the plan of the day, and Unpublish takes it back', async ({ page, browser, baseURL }) => {
  const shot = journeyShots('public-calendar');
  const opCtx = await browser.newContext({ ...OPERATOR_DEVICE, baseURL });
  const deskCtx = await browser.newContext({ ...DESK, baseURL });
  try {
    const op = await opCtx.newPage();
    await test.step('the organiser plans a competition and three pauses, one for shiaijo B only, and makes no draw', async () => {
      await createTournament(op, { name: CUP, courts: 2, date: '2026-05-16' });
      await createCompetition(op, { name: COMP, courts: ['A', 'B'], startTime: '10:00', expected: 16 });
      await openCalendar(op);
      for (const p of [PHOTOS, { name: 'Lunch', start: '12:30', length: '1h' }, { name: 'Grading', start: '15:00', length: '1h', matchesGoOn: true }]) {
        await press(op, op.getByRole('button', { name: '+ Add a pause' }));
        await fillPause(op, p);
      }
      // Saved for B alone: one band, over column B only, that says so.
      const day = dayBody(op, 1);
      const photos = partPauseBand(day, PHOTOS_TIMES, 'B');
      await expect(photos).toHaveCount(1);
      await expectBandOverColumns(photos, day, COLUMN_B, COLUMN_B);
      await expectBandOverColumns(pauseBand(day, 'Lunch 12:30 to 13:30'), day, 0, 1);
      await expect(calendarPublishedHint(op)).toHaveText(CALENDAR_VISIBILITY.unpublishedHint);
      await shot(op, 'organiser-unpublished');
    });

    await test.step('not published: the Schedule page has no tabs', async () => {
      await openSchedule(page);
      await expect(tabs(page)).toHaveCount(0);
      await expect(page.locator('.pubcal')).toHaveCount(0);
      await shot(page, 'phone-unpublished');
    });

    await test.step('Publish calendar: the open page gains the tabs and stays on the match list', async () => {
      await toggle(op, {
        from: CALENDAR_VISIBILITY.publish, to: CALENDAR_VISIBILITY.unpublish,
        hint: CALENDAR_VISIBILITY.publishedHint, toast: CALENDAR_VISIBILITY.publishedToast,
      });
      await shot(op, 'organiser-published');
      await expect(tabs(page).getByRole('tab')).toHaveText(['Calendar', 'Every match']);
      await expect(scheduleTab(page, 'Every match')).toHaveAttribute('aria-selected', 'true');
    });

    await test.step('a phone opening the page lands on Calendar, a list in time order', async () => {
      await openSchedule(page);
      await expect(scheduleTab(page, 'Calendar')).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('.pubcal-day')).toHaveCount(1);
      await expect(page.locator('.pubcal-row__time')).toHaveText(['09:15', '10:00', '12:30', '15:00']);
      // No draw yet, so its finish is an estimate and says so.
      await expect(publicRow(page, COMP)).toContainText(/Shiaijo A and B, until \d\d:\d\d$/);
      // The pause for one shiaijo names it on a second line; the lunch for
      // every shiaijo has none.
      await expect(publicRow(page, 'Photos')).toContainText('Photos, until 09:45');
      await expect(publicRow(page, 'Photos').locator('.pubcal-row__sub')).toHaveText('Shiaijo B');
      await expect(publicRow(page, 'Lunch')).toContainText('Lunch, until 13:30');
      await expect(publicRow(page, 'Lunch').locator('.pubcal-row__sub')).toHaveCount(0);
      await expect(publicRow(page, 'Grading')).toContainText('Grading, until 16:00 (matches go on)');
      await expect(page.locator('.cal-grid-frame')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the page scrolls sideways').toBe(true);
      await shot(page, 'phone-calendar', { fullPage: true });
    });

    const desk = await deskCtx.newPage();
    await test.step('a desktop opening the page sees the grid, with nothing on it to press', async () => {
      await openSchedule(desk);
      await expect(scheduleTab(desk, 'Calendar')).toHaveAttribute('aria-selected', 'true');
      const grid = desk.locator('.pubcal .cal-grid-frame');
      await expect(publicBlock(desk, COMP)).toContainText(/10:00 to \d\d:\d\d/);
      await expect(grid).toContainText('Lunch 12:30 to 13:30');
      // The pause for shiaijo B is a band over that column only here too.
      const day = desk.locator('.pubcal').locator('.cal-day-body[data-cal-day="1"]');
      await expect(pauseBandShowing(day, PHOTOS_TIMES)).toHaveCount(1);
      await expectBandOverColumns(pauseBandShowing(day, PHOTOS_TIMES), day, COLUMN_B, COLUMN_B);
      await expectBandOverColumns(pauseBandShowing(day, 'Lunch 12:30 to 13:30'), day, 0, 1);
      await expect(grid).toContainText(/Grading 15:00 to 16:00.*matches go on/);
      await expect(grid.getByRole('button')).toHaveCount(0);
      await expect(desk.locator('.pubcal-list')).toHaveCount(0);
      // Nothing here is drawn, or today: no expected finish on either page
      // (calendar-late.public.spec.mjs).
      await expect(desk.locator('.cal-block__late, .cal-late-tail, .cal-late-key')).toHaveCount(0);
      await expect(page.locator('.pubcal-row__late')).toHaveCount(0);
      await shot(desk, 'desk-calendar', { fullPage: true });
    });

    await test.step('Unpublish: both open pages lose the tabs and the plan', async () => {
      await toggle(op, {
        from: CALENDAR_VISIBILITY.unpublish, to: CALENDAR_VISIBILITY.publish,
        hint: CALENDAR_VISIBILITY.unpublishedHint, toast: CALENDAR_VISIBILITY.unpublishedToast,
      });
      for (const p of [page, desk]) {
        await expect(tabs(p)).toHaveCount(0);
        await expect(p.locator('.pubcal')).toHaveCount(0);
      }
      await shot(page, 'phone-unpublished-again');
    });
  } finally {
    await opCtx.close();
    await deskCtx.close();
  }
});
