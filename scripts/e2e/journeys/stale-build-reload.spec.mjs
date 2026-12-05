// A stale tab reloads exactly once (bc-slim FR5, P1.3).
//
// The server names every file of the front end under the build's own directory,
// /dist/<content hash>/, and serves only the directory of the build it runs
// (index_meta.go withAssetPrefix, server.go staticCacheControlScoped). A tab
// that was loaded before an upgrade still names the old directory, so its next
// file request answers 404, and web-mobile/index.html's bcModuleFailed reloads
// the page once per build directory per tab (sessionStorage), so the tab comes
// back on the new build and a tab that can never load never loops.
//
// A stale tab is made here by answering the page's own document with its HTML
// rewritten to name a directory the server never had, which is exactly what an
// old tab's HTML says after an upgrade. Three journeys:
//   - the public page: one reload, then the home is there;
//   - the operator page: one reload, then the dashboard is there;
//   - a page that stays stale (every document names the old directory): one
//     reload, and then it is left alone, with no loop.
// The stale directory's 404s are the one console noise this makes on purpose;
// they are taken off the console policy's list here and each must be exactly
// that, a 404 for a file under the stale directory. Anything else still fails.
import { test, expect } from '../fixtures/test.mjs';
import { createTournament } from '../fixtures/setup.mjs';

const CUP = 'Stale Cup';

// How long a page that stays stale is watched for a second reload. A bound for
// a thing that must NOT happen, so it cannot be waited for any other way.
const NO_LOOP_MS = 2_500;

// The sessionStorage key bcModuleFailed notes a reload under, for a build
// directory (the script's address with its file name cut off).
const reloadKey = (origin, hash) => `bc_module_reload_for:${origin}/dist/${hash}/`;

// Serve `pathname`'s document with its HTML naming the build directory `hash`,
// for the next `times` loads of it (Infinity: every one), and the real page
// after that. Returns what was served.
async function serveStale(page, pathname, hash, times) {
  const served = { count: 0 };
  await page.route((url) => url.pathname === pathname, async (route) => {
    if (route.request().resourceType() !== 'document' || served.count >= times) {
      await route.continue();
      return;
    }
    served.count += 1;
    const res = await route.fetch();
    const html = (await res.text()).replace(/\/dist\/[0-9a-f]+\//g, `/dist/${hash}/`);
    // The body is replaced, so its length and encoding are no longer the
    // original answer's.
    const headers = { ...res.headers() };
    delete headers['content-length'];
    delete headers['content-encoding'];
    await route.fulfill({ status: res.status(), headers, body: html });
  });
  return served;
}

// Count the document requests the page makes for `pathname`: the stale one and
// every reload after it.
function countDocuments(page, pathname) {
  const seen = { count: 0 };
  page.on('request', (req) => {
    if (req.resourceType() === 'document' && new URL(req.url()).pathname === pathname) seen.count += 1;
  });
  return seen;
}

// Take what the console policy has heard off its list and hold it to what this
// journey makes on purpose: a 404 for a file under /dist/<hash>/. A page that
// stays stale (`deadPage`) also never gets its Preact (vendor.js is one of the
// 404s), so the inline script that sets up createRoot on it throws once; that
// uncaught error is the page without its runtime and is allowed there alone.
async function expectOnlyStale404s(consoleCollector, hash, { deadPage = false } = {}) {
  const errors = (await consoleCollector.drain()).filter((e) => e.type === 'error');
  const notFound = errors.filter((e) => e.kind === 'console');
  expect(notFound.length, `the stale directory ${hash} answered 404 to its files`).toBeGreaterThan(0);
  for (const e of errors) {
    if (deadPage && e.kind === 'pageerror') {
      expect(e.text, 'the page without its Preact').toBe("Cannot set properties of undefined (setting 'createRoot')");
      continue;
    }
    expect(e.text, `error from ${e.url}`).toMatch(/^Failed to load resource: the server responded with a status of 404\b/);
    expect(e.url, 'the 404 is for a file of the stale directory').toContain(`/dist/${hash}/`);
  }
}

test.describe.configure({ mode: 'serial' });

test.describe('stale build reload', () => {
  test('a stale tab reloads once and comes back on the build the server runs', async ({ page, consoleCollector }) => {
    await createTournament(page, { name: CUP, courts: 2 });
    // The tournament's own creation is not under test: start from a clean list.
    await consoleCollector.drain();

    await test.step('the public page', async () => {
      const hash = 'aaaa0000bbbb1111';
      const stale = await serveStale(page, '/', hash, 1);
      const documents = countDocuments(page, '/');
      const loads = [];
      page.on('response', (r) => {
        if (/\/bundle_viewer\.js$/.test(new URL(r.url()).pathname)) loads.push({ url: r.url(), status: r.status() });
      });

      await page.goto('/');
      await expect(page.locator('.viewer__title').filter({ hasText: CUP }), 'the reloaded page is the home').toBeVisible();

      expect(stale.count, 'the stale document was served once').toBe(1);
      expect(documents.count, 'the stale document, then exactly one reload').toBe(2);
      const origin = new URL(page.url()).origin;
      expect(await page.evaluate((k) => window.sessionStorage.getItem(k), reloadKey(origin, hash)),
        'the tab noted that it reloaded for the stale directory').toBe('1');
      const good = loads.filter((l) => l.status === 200);
      expect(good.length, 'the reloaded page fetched the viewer bundle').toBe(1);
      expect(good[0].url, 'from the build the server runs').not.toContain(`/dist/${hash}/`);
      await expectOnlyStale404s(consoleCollector, hash);
    });

    await test.step('the operator page', async () => {
      const hash = 'cccc2222dddd3333';
      const stale = await serveStale(page, '/admin', hash, 1);
      const documents = countDocuments(page, '/admin');
      const loads = [];
      page.on('response', (r) => {
        if (/\/bundle_operator\.js$/.test(new URL(r.url()).pathname)) loads.push({ url: r.url(), status: r.status() });
      });

      await page.goto('/admin');
      await expect(page.getByRole('heading', { level: 1, name: CUP }), 'the reloaded page is the dashboard').toBeVisible();

      expect(stale.count, 'the stale document was served once').toBe(1);
      expect(documents.count, 'the stale document, then exactly one reload').toBe(2);
      const good = loads.filter((l) => l.status === 200);
      expect(good.length, 'the reloaded page fetched the operator bundle').toBe(1);
      expect(good[0].url, 'from the build the server runs').not.toContain(`/dist/${hash}/`);
      await expectOnlyStale404s(consoleCollector, hash);
    });

    await test.step('a page that stays stale reloads once and is then left alone', async () => {
      const hash = 'eeee4444ffff5555';
      const stale = await serveStale(page, '/schedule', hash, Infinity);
      const documents = countDocuments(page, '/schedule');

      await page.goto('/schedule');
      // The one reload: a second document request for the same address.
      await expect.poll(() => documents.count, { message: 'the stale page reloads' }).toBe(2);
      await page.waitForTimeout(NO_LOOP_MS);

      expect(documents.count, 'no second reload: the stale directory is noted once per tab').toBe(2);
      expect(stale.count, 'both documents named the stale directory').toBe(2);
      await expect(page.locator('.viewer__body'), 'the page that cannot load its files shows no app').toHaveCount(0);
      await expectOnlyStale404s(consoleCollector, hash, { deadPage: true });
    });
  });
});
