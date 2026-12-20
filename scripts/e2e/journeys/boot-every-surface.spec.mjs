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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '../fixtures/test.mjs';
import { BOOT_ROSTER, SETTLE_MS, watch, boots as bootsOn } from '../fixtures/boot.mjs';
import { createTournament } from '../fixtures/setup.mjs';
import { loadedImage, pngBytes } from '../fixtures/organiser.mjs';
import { PUBLIC_NAMES, createCompetition, publicNamesGroup } from '../fixtures/wizard.mjs';
import { PUBLIC_DEVICE } from '../fixtures/devices.mjs';
import { generateDraw, pasteRoster, startCompetition } from '../fixtures/competition.mjs';
import { openShiaijo } from '../fixtures/shiaijo.mjs';

const CUP = 'Boot Cup';
const SPONSOR = 'Boot Sponsor';
const PUBLIC_URL = 'https://boot-cup.example.org';
const VENUE = 'Test Hall';
const CONTACT = { label: 'Email', value: 'desk@boot-cup.example.org' };
const NAMES = 'person';
const COLOUR = '#2a6f97';
const boots = (page, url, ready) => bootsOn(page, url, ready, { bundle: 'bundle_operator' });

const h1 = (name) => (page) => page.getByRole('heading', { level: 1, name });

// The two PNGs the new tournament form holds, written at run time into a
// throwaway folder; nothing binary is committed.
let work;
test.beforeAll(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-e2e-boot-'));
  fs.writeFileSync(path.join(work, 'logo.png'), pngBytes(3, 2));
  fs.writeFileSync(path.join(work, 'sponsor.png'), pngBytes(5, 4, [20, 90, 200]));
});
test.afterAll(() => {
  if (work) fs.rmSync(work, { recursive: true, force: true });
});

// One test, one signed-in page: a sign-in lives in the page's own context, so
// the steps below share it by sharing the test.
test('every operator surface boots on the operator bundle', async ({ page, browser, baseURL }) => {
  const ids = {};
  const logo = path.join(work, 'logo.png');
  const sponsor = path.join(work, 'sponsor.png');

  await test.step('the empty server crosses to the operator bundle for the new tournament form, in one more load', async () => {
    // The new tournament form is on the operator page: the public page of a
    // server with no tournament loads /admin for it (the one extra load), and
    // creating the tournament there loads nothing more. The Public URL, the
    // venue, a contact, the names choice, a colour, the logo and the sponsor
    // are filled under Optional, and Create tournament is pressed twice in
    // quick succession, as a hurried organiser does: one tournament is made.
    const seen = watch(page);
    try {
      await createTournament(page, {
        name: CUP, courts: 2, publicURL: PUBLIC_URL, venue: VENUE, contact: CONTACT,
        publicNames: NAMES, primaryColor: COLOUR, logo, sponsor: { name: SPONSOR, file: sponsor }, doublePress: true,
      });
      await page.waitForTimeout(SETTLE_MS);
    } finally {
      seen.stop();
    }
    expect(seen.problems, 'the crossing and the create logged nothing wrong').toEqual([]);
    expect(seen.loads, 'the viewer page, then the operator page: two loads').toBe(2);
    expect(seen.bundles, 'the viewer bundle first, the operator bundle after it').toEqual(['bundle_viewer', 'bundle_operator']);
  });

  await test.step('the organiser finds everything filled under Optional on Edit details', async () => {
    // Nothing failed to save, so the dashboard carries no notice about it.
    await expect(page.getByText(/not saved/)).toHaveCount(0);
    expect(await loadedImage(page.locator('.topbar__logo').first())).toMatchObject({ w: 3, h: 2 });
    await boots(page, '/admin/edit-tournament', h1('Edit tournament details'));
    await expect(page.locator('#edit-public-url')).toHaveValue(PUBLIC_URL);
    await expect(page.locator('#edit-venue')).toHaveValue(VENUE);
    // The second press saved nothing more: one sponsor and one contact.
    await expect(page.locator(`img[alt="${SPONSOR}"]`)).toHaveCount(1);
    await expect(page.locator(`img[alt="${SPONSOR}"]`)).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Contact 2 label' })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Contact 1 label' })).toHaveValue(CONTACT.label);
    await expect(page.getByRole('textbox', { name: 'Contact 1 value' })).toHaveValue(CONTACT.value);
    await expect(page.locator('#branding-primary-color')).toHaveValue(COLOUR);
    await expect(publicNamesGroup(page).getByRole('button', { name: PUBLIC_NAMES[NAMES], exact: true }))
      .toHaveAttribute('aria-pressed', 'true');
  });

  await test.step("a spectator's phone shows the venue, the contact and the colour", async () => {
    const spectator = await browser.newContext({ ...PUBLIC_DEVICE, baseURL });
    try {
      const phone = await spectator.newPage();
      await phone.goto('/');
      await expect(phone.getByRole('heading', { level: 1, name: CUP })).toBeVisible();
      await expect(phone.locator('.viewer__sub')).toContainText(VENUE);
      await expect(phone.locator('.tournament-info__contact')).toContainText(`${CONTACT.label}:`);
      await expect(phone.getByRole('link', { name: CONTACT.value })).toBeVisible();
      await expect.poll(() => phone.evaluate(() => document.documentElement.style.getPropertyValue('--accent').trim()))
        .toBe(COLOUR);
    } finally {
      await spectator.close();
    }
  });

  await test.step('seed the competitions every section is opened on', async () => {
    ids.individual = await createCompetition(page, {
      name: 'Men Individual', kind: 'individual', format: 'mixed', courts: ['A', 'B'], numberPrefix: 'E',
    });
    await pasteRoster(page, ids.individual, BOOT_ROSTER);
    await generateDraw(page, ids.individual);
    await startCompetition(page, ids.individual);
    // The names choice made on the new tournament form is where a new
    // competition starts.
    await page.goto(`/admin/competition/${encodeURIComponent(ids.individual)}/settings`);
    await expect(publicNamesGroup(page).getByRole('button', { name: PUBLIC_NAMES[NAMES], exact: true }))
      .toHaveAttribute('aria-pressed', 'true');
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
