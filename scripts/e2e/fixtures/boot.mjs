// Shared harness for the boot-every-surface journeys (operator and public).
// Watches console errors, uncaught errors, 4xx/5xx /dist and /api responses,
// page loads and which bundle the page ran, and holds each opened URL to the
// one-load, one-bundle boot rule.
import { expect } from '@playwright/test';

export const BOOT_ROSTER = [
  ['Akira Tanaka', 'Gyokusen'], ['Ben Carter', 'Thames'], ['Chie Mori', 'Musashi'],
  ['Dan Evans', 'Seishinkan'], ['Eri Kato', 'Gyokusen'], ['Finn Hale', 'Thames'],
  ['Goro Abe', 'Musashi'], ['Hana Ito', 'Seishinkan'],
];

// How long a page is watched after its screen has shown: the errors a boot
// logs late (a first fetch, the live stream's connection) arrive after the
// first paint. Short, and a bound rather than a wait for anything.
export const SETTLE_MS = 750;

// The bundle files, by the name the page asks for them under (the server
// serves them from /dist/<build hash>/).
const BUNDLE = /\/dist\/(?:[0-9a-f]+\/)?(bundle_viewer|bundle_operator)\.js$/;

const BUNDLE_NAMES = {
  bundle_operator: { own: 'operator', other: 'viewer' },
  bundle_viewer: { own: 'viewer', other: 'operator' },
};

// Everything one page does wrong while it boots, and what it loaded. The
// console policy of fixtures/test.mjs listens too, but lets its allowlist
// through; a boot has nothing to allow, so this list is strict.
export function watch(page) {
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

// Open `url` with a full page load, wait for `ready` (a function of the page
// returning the locator, or an array of them, that shows the screen), and hold
// the page to the boot rule for `bundle` ('bundle_operator' or
// 'bundle_viewer'). `attached` waits for the screen to be in the page rather
// than showing: the streaming overlay draws nothing until a match runs.
export async function boots(page, url, ready, { bundle, attached = false } = {}) {
  const names = BUNDLE_NAMES[bundle];
  if (!names) throw new Error(`boot: unknown bundle ${bundle}`);
  const seen = watch(page);
  try {
    await page.goto(url);
    for (const where of [].concat(ready(page))) {
      const shown = expect(where, `${url} shows its screen`);
      await (attached ? shown.toBeAttached() : shown.toBeVisible());
    }
    await expect(page.getByText('Loading...'), `${url} is past its loading spinner`).toHaveCount(0);
    await page.waitForTimeout(SETTLE_MS);
  } finally {
    seen.stop();
  }
  expect(seen.problems, `${url} booted without errors`).toEqual([]);
  expect(seen.loads, `${url} loaded once, with no reload`).toBe(1);
  expect(seen.bundles, `${url} ran the ${names.own} bundle and never the ${names.other}'s`).toEqual([bundle]);
}
