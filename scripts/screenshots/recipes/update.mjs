// The notice that a newer release exists, and the warning that the running
// release was withdrawn, both on the organiser's Dashboard.
//
// Every server the harness starts has the update check off (lib/server.mjs), so
// this group starts its own with the check on, asking a fake releases server on
// this computer (lib/fake_releases.mjs) and never GitHub. Each capture needs a
// server of its own: the app asks once, a few seconds after it starts, and then
// keeps that answer for a day.
//
// The server the runner starts for the group is not captured. The seed uses it
// to check that the check really is off by default; if it were on, every
// organiser capture could carry the notice and would depend on the internet.
import { start } from '../lib/server.mjs';
import { client } from '../lib/api.mjs';
import { startFakeReleases } from '../lib/fake_releases.mjs';

const DATE = '20-06-2026';
// The reason as release notes give it after the mark. The warning shows its
// first sentence.
const WITHDRAWN = 'it can leave pool winners out of the knockout. Use the next release instead.';
const SHOWN_REASON = 'It can leave pool winners out of the knockout.';

// The first check leaves 5 seconds after the server starts.
const ANSWER_TIMEOUT_MS = 30000;

async function seedTournament(api) {
  await api.tournament({ name: 'Northgate Taikai 2026', date: DATE, venue: 'Northgate Sports Hall', courts: ['A', 'B'] });
  await api.competition('mens-individual', "Men's Individual", { date: DATE, courts: ['A'] });
  await api.participants('mens-individual', [
    { name: 'Daniel Brooks', dojo: 'Northgate Kendo Club' }, { name: 'Sota Yamamoto', dojo: 'Seishinkan' },
    { name: 'Felix Bauer', dojo: 'Berlin Kenyu' }, { name: 'Riku Nakamura', dojo: 'Musashi Dojo' },
    { name: 'Pierre Dubois', dojo: 'Paris Kendo Club' }, { name: 'Erik Lund', dojo: 'Nordic Kendo' },
  ]);
  await api.competition('womens-individual', "Women's Individual", { date: DATE, courts: ['B'], startTime: '10:30' });
  await api.participants('womens-individual', [
    { name: 'Aiko Sato', dojo: 'Northgate Kendo Club' }, { name: 'Hana Ito', dojo: 'Seishinkan' },
    { name: 'Mio Abe', dojo: 'Musashi Dojo' }, { name: 'Yui Endo', dojo: 'Nordic Kendo' },
  ]);
}

// Wait until the app holds the fake server's answer, and return it.
async function updateAnswer(api) {
  const deadline = Date.now() + ANSWER_TIMEOUT_MS;
  for (;;) {
    const status = await api.get('/api/update');
    if (status.latest) return status;
    if (Date.now() > deadline) {
      throw new Error(`the update check had no answer after ${ANSWER_TIMEOUT_MS / 1000}s for version "${status.running}" `
        + '- only a build stamped with a release asks, so run this through make docs/screenshots');
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

// One app server with the update check on, and the releases server it asks.
// Whatever it starts goes on `started`, newest last, for stopAll.
async function checkedServer(started, releasesOptions) {
  const releases = await startFakeReleases(releasesOptions);
  started.push(releases);
  const server = await start('mobile', { env: { NO_UPDATE_CHECK: 'false', UPDATE_CHECK_URL: releases.url } });
  started.push(server);
  const api = client(server.base);
  await seedTournament(api);
  return { base: server.base, status: await updateAnswer(api) };
}

async function stopAll(started) {
  for (const s of [...started].reverse()) await s.stop();
}

// Open the Dashboard of one of the group's own servers (so the recipes name no
// `route`, which the runner opens on its own server).
async function openDashboard(page, { base }, testId) {
  await page.goto(`${base}/admin`, { waitUntil: 'domcontentloaded' });
  await page.getByText('Admin console').first().waitFor({ state: 'visible', timeout: 20000 });
  await page.getByTestId(testId).waitFor({ state: 'visible', timeout: 20000 });
}

// The notice `testId` says every one of `words`, and `other` is not beside it.
async function assertNotice(page, testId, words, other) {
  const text = (await page.getByTestId(testId).innerText()).replace(/\s+/g, ' ');
  for (const w of words) {
    if (!text.includes(w)) throw new Error(`${testId} does not say "${w}": ${text}`);
  }
  if (await page.getByTestId(other).count()) throw new Error(`${other} shows beside ${testId}`);
}

// A release tag as the page shows it.
const shown = (tag) => tag.replace(/^v/, '');

export const families = {
  update: {
    server: 'mobile',
    // SINCE scoping inputs (lib/scope.mjs): the notice, the Dashboard that
    // holds it, and the check that answers it.
    sources: [
      'web-mobile/js/admin_update_notice', 'web-mobile/js/admin_shell',
      'internal/update/', 'internal/mobileapp/handlers_update', 'cmd/update_check',
    ],
    seed: async ({ api }) => {
      await seedTournament(api);
      if ((await api.get('/api/update')).checkEnabled) {
        throw new Error('a harness server started with the update check on; lib/server.mjs must switch it off');
      }
      const started = [];
      try {
        const newer = await checkedServer(started);
        const withdrawn = await checkedServer(started, { withdrawn: WITHDRAWN });
        return { newer, withdrawn, started };
      } catch (err) {
        // The runner calls teardown only for a seed that returned.
        await stopAll(started);
        throw err;
      }
    },
    teardown: ({ started }) => stopAll(started),
  },
};

export const recipes = [
  {
    // A newer release is out: the plain notice.
    name: 'update-notice',
    family: 'update',
    viewport: { width: 1180, height: 820 },
    dpr: 2,
    capture: 'viewport',
    auth: 'admin',
    drive: ({ page, fixture }) => openDashboard(page, fixture.newer, 'update-notice'),
    assert: ({ page, fixture: { newer: { status } } }) => assertNotice(page, 'update-notice',
      [`Bracket Creator ${shown(status.latest)} is available.`, shown(status.running)], 'update-warning'),
  },
  {
    // The running release was withdrawn: the warning, with the reason its
    // notes give.
    name: 'update-warning',
    family: 'update',
    viewport: { width: 1180, height: 820 },
    dpr: 2,
    capture: 'viewport',
    auth: 'admin',
    drive: ({ page, fixture }) => openDashboard(page, fixture.withdrawn, 'update-warning'),
    assert: ({ page, fixture: { withdrawn: { status } } }) => assertNotice(page, 'update-warning',
      [`This version (${shown(status.running)}) was withdrawn.`, SHOWN_REASON, `Install ${shown(status.latest)}.`], 'update-notice'),
  },
];
