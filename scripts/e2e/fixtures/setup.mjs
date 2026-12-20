// The new tournament form, the admin sign-in form, Sign out, and the
// sign-in-or-create step the journeys start from. Every selector for those
// lives here.
import { expect } from '@playwright/test';
import { dwell } from './pace.mjs';
import { isCoarse } from './pointer.mjs';
import { choosePublicNames } from './wizard.mjs';

const PASSWORD = 'e2e-operator';

// A form field by its visible label (each label is tied to its input with
// htmlFor, tournament_form.jsx). Anchored at the start: "Number of shiaijo
// (courts)" and a locked server's "Admin password (from ...)" carry more than
// the words.
const field = (page, label) => page.getByLabel(new RegExp(`^${label}`));

// A section of the new tournament form, by its card's data-section ("public",
// "names", "branding", "sponsors"). Every optional section starts closed there
// and every one starts open on Edit details, so a section is opened only when
// its header says it is closed: a tap on an open one would close it.
export async function openSection(page, id) {
  const header = page.locator(`[data-section="${id}"] button.disclosure`);
  await expect(header).toBeVisible();
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.tap();
  await expect(header).toHaveAttribute('aria-expanded', 'true');
}

// Open the root of an empty server and wait for the new tournament form. The
// public page crosses to /admin (the form is in the operator bundle) with a
// full page load, so the form is only there once the address reads /admin and
// its first field has painted: a field filled before that is lost to the
// reload.
export async function waitForCreateForm(page) {
  await page.goto('/');
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.locator('#first-run-name')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Welcome to Bracket Creator' })).toBeVisible();
}

// The new tournament form (tournament_create.jsx, under /admin), shown on a
// server with no tournament yet. Creating one signs this page in, so a
// journey that wants the login form next calls signOut() then login().
//
// `publicURL`, `venue`, `contact` ({ label, value }), `publicNames` (a key of
// wizard.mjs's PUBLIC_NAMES), `primaryColor` ('#rrggbb'), `logo` (a file path)
// and `sponsor` ({ name, file }) fill the closed Optional sections, which are
// opened first; the logo and the sponsor are held by the form and uploaded
// once Create tournament is pressed. `doublePress` presses Create tournament
// twice in quick succession, as a hurried organiser does.
export async function createTournament(page, {
  name = 'E2E Cup', courts = 2, mode = 'Officiated', password = PASSWORD, date, days,
  publicURL, venue, contact, publicNames, primaryColor, logo, sponsor, doublePress = false,
} = {}) {
  await waitForCreateForm(page);
  await field(page, 'Tournament name').fill(name);
  // The form offers today; `date` (YYYY-MM-DD) sets another day.
  if (date) await page.locator('#first-run-date').fill(date);
  if (days) await field(page, 'Duration in days').fill(String(days));
  await field(page, 'Number of shiaijo').fill(String(courts));
  await page.getByRole('group', { name: 'Tournament type' }).getByRole('button', { name: mode }).tap();
  await field(page, 'Admin password').fill(password);
  if (publicURL) {
    await openSection(page, 'public');
    await field(page, 'Public URL').fill(publicURL);
  }
  if (venue) {
    await openSection(page, 'public');
    await field(page, 'Venue name').fill(venue);
  }
  if (contact) {
    await openSection(page, 'public');
    await page.getByRole('button', { name: '+ Add contact' }).tap();
    await page.getByRole('textbox', { name: 'Contact 1 label' }).fill(contact.label);
    await page.getByRole('textbox', { name: 'Contact 1 value' }).fill(contact.value);
  }
  if (publicNames !== undefined) {
    await openSection(page, 'names');
    await choosePublicNames(page, publicNames);
  }
  if (primaryColor) {
    await openSection(page, 'branding');
    await page.locator('#branding-primary-color').fill(primaryColor);
  }
  if (logo) {
    await openSection(page, 'branding');
    await page.locator('#branding-logo-file').setInputFiles(logo);
    await expect(page.getByRole('img', { name: 'Chosen logo' })).toBeVisible();
  }
  if (sponsor) {
    await openSection(page, 'sponsors');
    await page.locator('#sponsor-name').fill(sponsor.name);
    await page.locator('#sponsor-logo').setInputFiles(sponsor.file);
    await page.getByRole('button', { name: 'Add sponsor' }).tap();
    await expect(page.getByRole('img', { name: `${sponsor.name} logo` })).toBeVisible();
  }
  const create = page.getByRole('button', { name: 'Create tournament' });
  // dblclick presses twice, faster than a thumb. The first press hides the
  // form, so the second meets the "Creating tournament..." screen.
  if (doublePress) await create.dblclick(); else await create.tap();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

// Sign in, creating the tournament first when this file's server has none yet.
// Every test in a file can call it, whichever runs first or in which worker.
// Returns { created } so a caller can tell the first run from a later one.
// `mode` is the "Tournament type" pill's label ('Officiated', the default, or
// 'Self-run'); it counts only when this call creates the tournament, since the
// type cannot be changed afterwards and a file's server holds just one.
export async function enterTournament(page, { name = 'E2E Cup', courts = 2, date, mode } = {}) {
  await page.goto('/');
  // The new tournament form (the public page crosses to /admin for it), or
  // the public home of a tournament that exists: whichever shows first,
  // however long it takes.
  const welcome = page.getByRole('heading', { name: 'Welcome to Bracket Creator' });
  const home = page.locator('.viewer__body');
  await welcome.or(home).first().waitFor({ state: 'visible' });
  if (await welcome.isVisible()) {
    await expect(page).toHaveURL(/\/admin$/);
    await createTournament(page, { name, courts, date, ...(mode ? { mode } : {}) });
    return { created: true };
  }
  await login(page);
  return { created: false };
}

// Sign out lands on the public home: on the operator bundle's page that is a
// reload into the viewer bundle (app.jsx crossing), still to come when the
// button goes, so wait for the viewer page itself. A navigation made before
// then (goto('/admin') to sign in again) would be overtaken by that reload.
export async function signOut(page) {
  await page.getByRole('button', { name: 'Sign out' }).tap();
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
  await expect(page.locator('.viewer__body')).toBeVisible();
}

// Sign in through the real form: /admin on a signed-out page opens the
// "Admin sign in" dialog (app.jsx). Never the localStorage shortcut
// scripts/screenshots uses: the form is part of what a journey walks. A page
// with a mouse (a desktop context a journey opens itself) clicks where a
// touch screen taps.
export async function login(page, password = PASSWORD) {
  const press = async (loc) => ((await isCoarse(page)) ? loc.tap() : loc.click());
  await page.goto('/admin');
  const form = page.locator('.modal.auth');
  await expect(form.getByText('Admin sign in')).toBeVisible();
  const shown = Date.now();
  await form.locator('#admin-password').fill(password);
  // The dialog ignores a tap inside the bounce window of its opening.
  await dwell(page, shown);
  await press(form.getByRole('button', { name: 'Sign in' }));
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}
