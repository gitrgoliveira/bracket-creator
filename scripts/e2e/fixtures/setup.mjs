// The first-run tournament form, the admin sign-in form, Sign out, and the
// sign-in-or-create step the journeys start from. Every selector for those
// lives here.
import { expect } from '@playwright/test';
import { dwell } from './pace.mjs';
import { isCoarse } from './pointer.mjs';

const PASSWORD = 'e2e-operator';

// A form field by its visible label (each label is tied to its input with
// htmlFor, tournament_form.jsx). Anchored at the start: "Number of Shiaijo
// (courts)" and a locked server's "Admin Password (from ...)" carry more than
// the words. A label that is also the start of another ("Venue", "Venue
// address": the closed Public information section stays mounted) is matched
// whole instead.
const field = (page, label) => page.getByLabel(new RegExp(`^${label}`));

// The first-run "Welcome to Bracket Creator" form (tournament_create.jsx), shown on a
// server with no tournament yet. Creating one signs this page in, so a
// journey that wants the login form next calls signOut() then login().
export async function createTournament(page, {
  name = 'E2E Cup', venue = 'Test Hall', courts = 2, mode = 'Officiated', password = PASSWORD, date, days,
} = {}) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome to Bracket Creator' })).toBeVisible();
  await field(page, 'Tournament Name').fill(name);
  await page.getByLabel('Venue', { exact: true }).fill(venue);
  // The form offers today; `date` (YYYY-MM-DD) sets another day.
  if (date) await page.locator('#first-run-date').fill(date);
  if (days) await field(page, 'Number of days').fill(String(days));
  await field(page, 'Number of Shiaijo').fill(String(courts));
  await page.getByRole('group', { name: 'Tournament type' }).getByRole('button', { name: mode }).tap();
  await field(page, 'Admin Password').fill(password);
  await page.getByRole('button', { name: 'Create Tournament' }).tap();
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
  // The first-run form, or the public home of a tournament that exists:
  // whichever the first paint shows, however long it takes.
  const welcome = page.getByRole('heading', { name: 'Welcome to Bracket Creator' });
  const home = page.locator('.viewer__body');
  await welcome.or(home).first().waitFor({ state: 'visible' });
  if (await welcome.isVisible()) {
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
