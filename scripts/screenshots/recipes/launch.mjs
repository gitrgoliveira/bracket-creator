// Launch mode: the folder page the organiser's computer shows when Bracket
// Creator is opened with no command (a double-click, the Start menu, the Mac
// app), the page a device in the hall shows before a tournament is open, and
// the Court address window the organiser shows the courts.
//
// The launch server (lib/server.mjs, kind 'launch') runs headless with the
// throwaway data dir as its home folder, so nothing opens on the screen of the
// person running the harness and nothing is read from or written to their own
// remembered folders. Two answers are made the same on every machine before
// they reach the page, because the picture would otherwise differ on every
// computer and every day, and would publish the capturing computer's details:
//
// - the folder page's GET /api/launcher/state names this computer's home
//   folder (the throwaway dir) and today's date in the suggested new folder;
//   both are replaced with a fixed example (DISPLAY_HOME, SUGGESTED_DATE).
//   Everything else in it is the launcher's own answer: the recent folders it
//   read from launcher.json, which ones exist, whether Browse is offered.
// - the Court address window's GET /api/network/addresses lists this
//   computer's real network addresses; it is answered with the address the
//   docs use as their example (EXAMPLE_ADDRESS).
import fs from 'node:fs';
import path from 'node:path';
import { hallBase } from '../lib/net.mjs';

// The recent tournaments the folder page lists, newest first, as launcher.json
// records them. Their folders are made empty: the page reads only whether a
// folder is there.
const RECENT = [
  ['Northgate Taikai 2026', '2026-06-13T17:40:00Z'],
  ['Club Championship 2025', '2025-11-22T16:05:00Z'],
  ['Spring Open 2025', '2025-04-05T15:30:00Z'],
];

// What the folder page shows in place of the capture's home folder and today's
// date (suggest.go names a new folder "Tournament <day> <month> <year>").
const DISPLAY_HOME = '/Users/organiser';
const SUGGESTED_DATE = '20 Jun 2026';
const SUGGESTED_DATE_RE = /Tournament \d{1,2} [A-Z][a-z]{2} \d{4}/g;

// The address the Court address window shows: the example the docs use.
const EXAMPLE_ADDRESS = { ip: '192.168.1.10', port: 8080, interface: 'en0' };

// Where launch mode keeps its remembered folders under a home folder: Go's
// os.UserConfigDir() joined with bracket-creator/launcher.json
// (internal/launcher/paths.go), with XDG_CONFIG_HOME unset (lib/server.mjs).
function recentFile(home) {
  switch (process.platform) {
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', 'bracket-creator', 'launcher.json');
    case 'linux':
      return path.join(home, '.config', 'bracket-creator', 'launcher.json');
    default:
      throw new Error(`the launch captures know where launcher.json lives on macOS and Linux only, not ${process.platform}`);
  }
}

// Every spelling of the capture's home folder the launcher may answer with:
// the path as given, and its real path (macOS's /var is a link to /private/var).
function homeSpellings(home) {
  const real = fs.realpathSync(home);
  return [...new Set([home, real])].sort((a, b) => b.length - a.length);
}

// Replace the home folder and today's date in every string of an answer.
function rewrite(value, homes) {
  if (typeof value === 'string') {
    let s = value;
    for (const h of homes) s = s.split(h).join(DISPLAY_HOME);
    return s.replace(SUGGESTED_DATE_RE, `Tournament ${SUGGESTED_DATE}`);
  }
  if (Array.isArray(value)) return value.map((v) => rewrite(v, homes));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, rewrite(v, homes)]));
  }
  return value;
}

// Answer the folder page's GET /api/launcher/state with the launcher's own
// answer, rewritten as above, saying whether the Stop button is offered. The
// launch server runs headless, so it always offers it (no tray icon can
// show); the shot of an ordinary folder page, a copy with the icon, says it
// does not.
async function routeState(page, fixture, { stopOffered }) {
  await page.route('**/api/launcher/state', async (route) => {
    const response = await route.fetch();
    const json = rewrite(await response.json(), fixture.homes);
    json.stopOffered = stopOffered;
    if (!stopOffered) {
      delete json.runningMatches;
      delete json.stopWarning;
    }
    await route.fulfill({ response, json });
  });
}

export const families = {
  launch: {
    server: 'launch',
    // SINCE scoping inputs (lib/scope.mjs): the folder page, the not-open
    // page and their client, and the launcher that answers them.
    sources: ['web-mobile/js/launch_', 'internal/launcher/', 'cmd/launch'],
    seed: async ({ dataDir }) => {
      const parent = path.join(dataDir, 'Documents', 'Bracket Creator');
      const folders = RECENT.map(([name, lastOpened]) => {
        const folder = path.join(parent, name);
        fs.mkdirSync(folder, { recursive: true });
        return { path: folder, lastOpened };
      });
      const file = recentFile(dataDir);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ folders }, null, 2));
      return { homes: homeSpellings(dataDir) };
    },
  },
  courtAddress: {
    server: 'mobile',
    sources: ['web-mobile/js/court_address', 'internal/mobileapp/handlers_network'],
    seed: async ({ api }) => {
      await api.tournament({ name: 'Northgate Taikai 2026', date: '20-06-2026', venue: 'Northgate Sports Hall', courts: ['A', 'B'] });
      await api.competition('mens-individual', "Men's Individual", { date: '20-06-2026', courts: ['A'] });
    },
  },
};

export const recipes = [
  {
    // The folder page on a returning organiser's computer: three recent
    // tournaments, the newest preselected. No `route`: the drive installs the
    // state rewrite before the page's first request.
    name: 'launch-folder-page',
    family: 'launch',
    viewport: { width: 760, height: 900 },
    dpr: 2,
    capture: 'fullPage',
    drive: async ({ page, base, fixture }) => {
      await routeState(page, fixture, { stopOffered: false });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.getByText('Recent tournaments').first().waitFor({ state: 'visible', timeout: 20000 });
    },
    assert: async ({ page, fixture }) => {
      const text = await page.locator('body').innerText();
      for (const [name] of RECENT) {
        if (!text.includes(name)) throw new Error(`the folder page does not list ${name}`);
      }
      for (const h of fixture.homes) {
        if (text.includes(h)) throw new Error('the folder page shows the capture\'s own home folder');
      }
      if (await page.getByTestId('launch-stop').count()) {
        throw new Error('the folder page of a copy with an icon shows the Stop button');
      }
    },
  },
  {
    // The folder page of a copy that cannot show the icon (the launch server
    // here, which runs headless, is one): Stop Bracket Creator at the bottom.
    name: 'launch-stop-button',
    family: 'launch',
    viewport: { width: 760, height: 1000 },
    dpr: 2,
    capture: 'fullPage',
    drive: async ({ page, base, fixture }) => {
      await routeState(page, fixture, { stopOffered: true });
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('launch-stop').waitFor({ state: 'visible', timeout: 20000 });
    },
    assert: async ({ page }) => {
      if (!(await page.getByRole('button', { name: 'Stop Bracket Creator' }).count())) {
        throw new Error('the folder page shows no Stop Bracket Creator button');
      }
    },
  },
  {
    // A phone in the hall that opens the address before the organiser has
    // opened a tournament. It reaches the server by the hall name, so the
    // server answers it as a device that may not choose the folder.
    name: 'launch-not-open',
    family: 'launch',
    viewport: { width: 390, height: 420 },
    dpr: 2,
    drive: async ({ page, base }) => {
      await page.goto(`${hallBase(base)}/`, { waitUntil: 'domcontentloaded' });
      await page.getByTestId('launch-not-open').waitFor({ state: 'visible', timeout: 20000 });
    },
    assert: async ({ page }) => {
      if (await page.getByText('Open a tournament').count()) {
        throw new Error('the hall device was shown the folder page');
      }
    },
  },
  {
    // The Court address window, opened from the organiser page's head row.
    name: 'court-address',
    family: 'courtAddress',
    route: '/admin',
    viewport: { width: 1280, height: 900 },
    dpr: 2,
    auth: 'admin',
    capture: { selector: '.modal.court-address' },
    waitFor: 'button:has-text("Court address")',
    drive: async ({ page }) => {
      const { ip, port, interface: iface } = EXAMPLE_ADDRESS;
      await page.route('**/api/network/addresses', (route) => route.fulfill({
        json: { port, localhostOnly: false, addresses: [{ ip, url: `http://${ip}:${port}`, interface: iface }] },
      }));
      await page.getByRole('button', { name: 'Court address' }).first().click();
      await page.locator('.modal.court-address canvas').waitFor({ state: 'visible', timeout: 10000 });
    },
    assert: async ({ page }) => {
      const url = await page.getByTestId('share-link-url').innerText();
      if (url.trim() !== `http://${EXAMPLE_ADDRESS.ip}:${EXAMPLE_ADDRESS.port}`) {
        throw new Error(`the Court address window shows ${url}`);
      }
    },
  },
];
