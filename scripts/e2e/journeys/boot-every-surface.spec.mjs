// Boot every operator surface (bc-slim FR1, P1.3): the release check that the
// operator bundle really carries every screen the operator can open.
//
// The front end ships as two bundles: the viewer's, which every public page
// runs, and the operator's, which the server names on every page under /admin
// (make frontend/build, serveIndexHTML). A screen left out of the operator
// bundle, a window global that no longer gets set, or a module that cannot be
// evaluated on its own shows up here and nowhere else: the unit tests import
// the modules one by one, so none of them ever runs the built bundle.
//
// One tournament is seeded through the interface (an individual competition
// that is drawn and started, a team competition and a Swiss one still in
// setup, so every section of a competition has something to open). Then every
// operator page is opened with a FULL page load, one after the other, and each
// must: show its own screen, load exactly once, fetch the operator bundle and
// never the viewer one, and say nothing wrong (no console error, no uncaught
// error, no /dist or /api answer of 400 or more). A page that boots with a
// broken screen fails the build, not the first organiser who opens it.
//
// The public pages are the other half (boot-every-surface.public.spec.mjs); a
// stale tab's one reload is stale-build-reload.spec.mjs.
import { test, expect } from '../fixtures/test.mjs';
import { createTournament } from '../fixtures/setup.mjs';
import { createCompetition } from '../fixtures/wizard.mjs';
import { generateDraw, pasteRoster, startCompetition } from '../fixtures/competition.mjs';
import { openShiaijo } from '../fixtures/shiaijo.mjs';

const CUP = 'Boot Cup';
const ROSTER = [
  ['Akira Tanaka', 'Gyokusen'], ['Ben Carter', 'Thames'], ['Chie Mori', 'Musashi'],
  ['Dan Evans', 'Seishinkan'], ['Eri Kato', 'Gyokusen'], ['Finn Hale', 'Thames'],
  ['Goro Abe', 'Musashi'], ['Hana Ito', 'Seishinkan'],
];

// How long a page is watched after its screen has shown: the errors a boot
// logs late (a first fetch, the live stream's connection) arrive after the
// first paint. Short, and a bound rather than a wait for anything.
const SETTLE_MS = 750;

// The bundle files, by the name the page asks for them under (the server
// serves them from /dist/<build hash>/).
const BUNDLE = /\/dist\/(?:[0-9a-f]+\/)?(bundle_viewer|bundle_operator)\.js$/;

// Everything one page does wrong while it boots, and what it loaded. The
// console policy of fixtures/test.mjs listens too, but lets its allowlist
// through; a boot has nothing to allow, so this list is strict.
function watch(page) {
  const seen = { problems: [], loads: 0, bundles: [] };
  const onConsole = (m) => {
    if (m.type() === 'error') seen.problems.push(`console error: ${m.text()} (${m.location().url || 'no url'})`);
  };
  const onPageError = (e) => seen.problems.push(`uncaught error: ${e.message}`);
  const onResponse = (r) => {
    const { pathname } = new URL(r.url());
    const bundle = BUNDLE.exec(pathname);
    if (bundle) seen.bundles.push(bundle[1]);
    if (r.status() >= 400 && /^\/(dist|api)\//.test(pathname)) seen.problems.push(`${r.status()} for ${pathname}`);
  };
  const onLoad = () => { seen.loads += 1; };
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  page.on('response', onResponse);
  page.on('load', onLoad);
  seen.stop = () => {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    page.off('response', onResponse);
    page.off('load', onLoad);
  };
  return seen;
}

// Open `url` with a full page load, wait for `ready`, and hold the page to the
// boot rule above. `ready` is a function of the page that returns the locator
// (or an array of them) that shows the screen.
async function boots(page, url, ready) {
  const seen = watch(page);
  try {
    await page.goto(url);
    for (const where of [].concat(ready(page))) await expect(where, `${url} shows its screen`).toBeVisible();
    await expect(page.getByText('Loading...'), `${url} is past its loading spinner`).toHaveCount(0);
    await page.waitForTimeout(SETTLE_MS);
  } finally {
    seen.stop();
  }
  expect(seen.problems, `${url} booted without errors`).toEqual([]);
  expect(seen.loads, `${url} loaded once, with no reload`).toBe(1);
  expect(seen.bundles, `${url} ran the operator bundle and never the viewer's`).toEqual(['bundle_operator']);
}

const h1 = (name) => (page) => page.getByRole('heading', { level: 1, name });

// One test, one signed-in page: a sign-in lives in the page's own context, so
// the steps below share it by sharing the test.
test('every operator surface boots on the operator bundle', async ({ page }) => {
  const ids = {};

  await test.step('the first sign-in crosses to the operator bundle in one more load', async () => {
    // The first-run form is a public page (viewer bundle); creating the
    // tournament sends the browser to /admin, which runs the operator bundle.
    const seen = watch(page);
    try {
      await createTournament(page, { name: CUP, courts: 2 });
      await page.waitForTimeout(SETTLE_MS);
    } finally {
      seen.stop();
    }
    expect(seen.problems, 'the sign-in crossing logged nothing wrong').toEqual([]);
    expect(seen.loads, 'the viewer page, then the operator page: two loads').toBe(2);
    expect(seen.bundles, 'the viewer bundle first, the operator bundle after it').toEqual(['bundle_viewer', 'bundle_operator']);
  });

  await test.step('seed the competitions every section is opened on', async () => {
    ids.individual = await createCompetition(page, {
      name: 'Men Individual', kind: 'individual', format: 'mixed', courts: ['A', 'B'], numberPrefix: 'E',
    });
    await pasteRoster(page, ids.individual, ROSTER);
    await generateDraw(page, ids.individual);
    await startCompetition(page, ids.individual);
    ids.team = await createCompetition(page, {
      name: 'Team Open', kind: 'team', format: 'knockout', teamSize: 3, courts: ['A', 'B'],
    });
    ids.swiss = await createCompetition(page, {
      name: 'Swiss Open', kind: 'individual', format: 'swiss', courts: ['A', 'B'],
    });
  });

  await test.step('the dashboard and every tournament page boot', async () => {
    await boots(page, '/admin', h1(CUP));
    await boots(page, '/admin/schedule', h1('Tournament schedule'));
    await boots(page, '/admin/calendar', (p) => p.locator('.cal-grid-frame'));
    await boots(page, '/admin/score-editor', h1('Score editor'));
    await boots(page, '/admin/import', h1('Import competitions'));
    await boots(page, '/admin/backup', h1('Backup and restore'));
    await boots(page, '/admin/posters', h1('Posters'));
    await boots(page, '/admin/edit-tournament', h1('Edit tournament details'));
    await boots(page, '/admin/create-competition', h1('Add competition'));
  });

  await test.step('the court console boots', async () => {
    const seen = watch(page);
    try {
      await openShiaijo(page, 'A', { take: false });
      await page.waitForTimeout(SETTLE_MS);
    } finally {
      seen.stop();
    }
    expect(seen.problems, 'the court console booted without errors').toEqual([]);
    expect(seen.loads, 'the court console loaded once').toBe(1);
    expect(seen.bundles, 'the court console ran the operator bundle alone').toEqual(['bundle_operator']);
  });

  // The section's own button in the competition page's side menu is marked
  // active only when the page's router parsed the section from the address.
  const section = (label) => (p) => [
    p.getByRole('heading', { level: 1 }).first(),
    p.locator('button.is-active').filter({ hasText: label }).first(),
  ];

  await test.step('every section of a started individual competition boots', async () => {
    const base = `/admin/competition/${encodeURIComponent(ids.individual)}`;
    await boots(page, base, h1('Men Individual'));
    await boots(page, `${base}/participants`, (p) => [...section('Participants & seeds')(p), p.locator('.lined-textarea__area')]);
    await boots(page, `${base}/settings`, section('Settings'));
    await boots(page, `${base}/awards`, section('Fighting Spirit'));
    await boots(page, `${base}/pools`, section('Pools'));
    await boots(page, `${base}/bracket`, section('Bracket'));
    await boots(page, `${base}/scores`, (p) => [...section('Scores')(p), p.locator('.score-edit-row').first()]);
    await boots(page, `${base}/export`, section('Export & print'));
  });

  await test.step('the team and Swiss sections boot', async () => {
    await boots(page, `/admin/competition/${encodeURIComponent(ids.team)}/lineups`, section('Lineups'));
    await boots(page, `/admin/competition/${encodeURIComponent(ids.swiss)}/swiss`, section('Swiss rounds'));
  });
});
