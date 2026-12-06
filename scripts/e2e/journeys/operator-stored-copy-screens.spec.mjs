// Every operator screen opens from the stored copy (bc-slim FR16).
//
// operator-stored-copy.spec.mjs drives the copy's storage and its resume on the
// dashboard. This journey is the other half of FR16: with the page's reads
// failing, EVERY operator screen opens from what the tablet stored, and each
// says it is the tablet's copy with the time it was taken (the top bar's pill
// reads "Offline, as of 13:52", link_status.jsx).
//
// The tournament is seeded as boot-every-surface.spec.mjs seeds it, and every
// screen is opened once while the reads answer, because the copy holds a
// competition's detail and a court's feed only once the page has read them.
// Then every read the app makes is refused (what a venue link that is down
// does) and each screen is opened afresh with a full page load.
//
// The calendar is the server's computation (a replay of every competition's
// matches over the courts and the day), so the tablet keeps the last answer it
// read: offline it draws that, with a line saying it is the tablet's copy and
// no Move button.
import { test, expect } from '../fixtures/test.mjs';
import { BOOT_ROSTER } from '../fixtures/boot.mjs';
import { createTournament } from '../fixtures/setup.mjs';
import { createCompetition } from '../fixtures/wizard.mjs';
import { generateDraw, pasteRoster, startCompetition } from '../fixtures/competition.mjs';

const CUP = 'Stored Screens Cup';

const h1 = (name) => (page) => page.getByRole('heading', { level: 1, name });
// The section's own button in the competition page's side menu is marked
// active only when the page's router parsed the section from the address.
const section = (label) => (p) => [
  p.getByRole('heading', { level: 1 }).first(),
  p.locator('button.is-active').filter({ hasText: label }).first(),
];

// Every read the app makes: what a link that is down refuses. A write is left
// to the outbox, so only GETs are refused.
const isRead = (route) => route.request().method() === 'GET';
const REFUSED = (url) => /^\/api\//.test(url.pathname);

// Take what the console policy has heard off its list and hold it to what the
// refused reads make on purpose: each refused request, and the app's own line
// for a read it could not make (each of its lines names the browser's "Failed
// to fetch").
async function expectOnlyRefusedReads(consoleCollector, where) {
  const errors = (await consoleCollector.drain()).filter((e) => e.type === 'error');
  for (const e of errors) {
    const refusedRequest = /^Failed to load resource: net::ERR_FAILED$/.test(e.text) && e.url && REFUSED(new URL(e.url));
    const failedRead = /Failed to fetch/.test(e.text);
    expect(refusedRequest || failedRead, `${where}: unexpected console error: ${e.text} (${e.url})`).toBe(true);
  }
}

test('with the reads failing, every operator screen opens from the stored copy with its time', async ({ page, consoleCollector }) => {
  const ids = {};
  const screens = [];
  const screen = (url, ready, offline = ready) => screens.push({ url, ready, offline });

  await test.step('seed the competitions every section is opened on', async () => {
    await createTournament(page, { name: CUP, courts: 2 });
    ids.individual = await createCompetition(page, {
      name: 'Men Individual', kind: 'individual', format: 'mixed', courts: ['A', 'B'], numberPrefix: 'E',
    });
    await pasteRoster(page, ids.individual, BOOT_ROSTER);
    await generateDraw(page, ids.individual);
    await startCompetition(page, ids.individual);
    ids.team = await createCompetition(page, {
      name: 'Team Open', kind: 'team', format: 'knockout', teamSize: 3, courts: ['A', 'B'],
    });
    ids.swiss = await createCompetition(page, {
      name: 'Swiss Open', kind: 'individual', format: 'swiss', courts: ['A', 'B'],
    });
  });

  const indiv = `/admin/competition/${encodeURIComponent(ids.individual)}`;
  screen('/admin', h1(CUP));
  screen('/admin/schedule', h1('Tournament schedule'));
  screen('/admin/calendar', (p) => p.locator('.cal-grid-frame'), (p) => [p.locator('.cal-grid-frame'), p.getByTestId('cal-stored-line')]);
  screen('/admin/score-editor', h1('Score editor'));
  screen('/admin/import', h1('Import competitions'));
  screen('/admin/backup', h1('Backup and restore'));
  screen('/admin/posters', h1('Posters'));
  screen('/admin/edit-tournament', h1('Edit tournament details'));
  screen('/admin/create-competition', h1('Add competition'));
  screen('/admin/shiaijo/A', h1('Shiaijo A'));
  screen(indiv, h1('Men Individual'));
  screen(`${indiv}/participants`, (p) => [...section('Participants & seeds')(p), p.locator('.lined-textarea__area')]);
  screen(`${indiv}/settings`, section('Settings'));
  screen(`${indiv}/awards`, section('Fighting Spirit'));
  screen(`${indiv}/pools`, section('Pools'));
  screen(`${indiv}/bracket`, section('Bracket'));
  screen(`${indiv}/scores`, (p) => [...section('Scores')(p), p.locator('.score-edit-row').first()]);
  screen(`${indiv}/export`, section('Export & print'));
  screen(`/admin/competition/${encodeURIComponent(ids.team)}/lineups`, section('Lineups'));
  screen(`/admin/competition/${encodeURIComponent(ids.swiss)}/swiss`, section('Swiss rounds'));

  const open = async ({ url }, ready) => {
    await page.goto(url);
    for (const where of [].concat(ready(page))) await expect(where, `${url} shows its screen`).toBeVisible();
    await expect(page.getByText('Loading...'), `${url} is past its loading spinner`).toHaveCount(0);
  };

  await test.step('every screen is opened once while the reads answer, so its detail is stored', async () => {
    for (const s of screens) await open(s, s.ready);
  });

  await test.step('with the reads failing, every screen opens from the stored copy, with its time', async () => {
    await page.route((url) => REFUSED(url), (route) => (isRead(route) ? route.abort() : route.continue()));
    await consoleCollector.drain();
    for (const s of screens) {
      await open(s, s.offline);
      await expect(page.locator('.topbar__conn .topbar__label'), `${s.url} says it is the copy, with its time`)
        .toHaveText(/as of \d{1,2}:\d{2}/);
      await expectOnlyRefusedReads(consoleCollector, s.url);
    }
    // The last page's stream tries again after its screen showed: leave it
    // before the refused tries it made are counted.
    await page.goto('about:blank');
    await expectOnlyRefusedReads(consoleCollector, 'the last screen');
    await page.unroute((url) => REFUSED(url));
  });
});
