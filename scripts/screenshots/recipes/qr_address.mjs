// The printed QR address safety states: the paper warning on Edit details for
// a local Public URL, the moved-network banner on the dashboard, the reprint
// list, the phone test with its badge, and the "Print QR codes on the tags"
// tick box in the Export PDFs dialog, ticked and unticked.
//
// Two things on these surfaces come from the machine the capture runs on, not
// from the tournament, and both are pinned here so a run on any machine, on
// any network, gives the same pictures (scripts/screenshots/README.md, "Why
// the run is reproducible"):
//
// - The computer's network addresses. The server reads its own interfaces,
//   which is the build machine's LAN address, so the address status answer is
//   rewritten as the page receives it: `addresses` becomes PINNED (the
//   addresses this computer is taken to have), `held` is judged against that
//   list, and a stored phone-test pass or confirmation carries that list too
//   (it was stored with the build machine's own). The judgements themselves
//   (moved, tested, confirmed, the reprint list) are the page's, made from the
//   pinned facts as they would be from real ones.
// - The phone test's code, 128 random bits made fresh on every open. The
//   check-codes answer is rewritten to PINNED_CODE, so the test QR is drawn
//   from the same text on every run. The real code is kept (`minted`), and a
//   capture that shows a passed test opens it as the phone would.
//
// The stored times (when a printout was made, when the phone test passed)
// are the real clock's, so the answer pins them too: the reprint list then
// always reads "3 Dec" and the pass "18:42", in this year so no year is shown.
//
// Everything else is the organiser's setup over the calls the app makes
// (tournament, competition, roster, draw, a posters print, a tags workbook
// export, a Public URL change): no bout row or point is involved.
//
// The captures:
//   qr-edit-details-local   Edit details, Public URL field, with a local address
//   qr-dashboard-moved      the dashboard's "moved to another network" banner
//   qr-reprint-list         Posters: "Printed with another address"
//   qr-posters-phone-test   Posters: the address line and the phone test, Tested
//   qr-export-pdfs          Export PDFs: the rows' address and "QR codes on tags"
//   qr-export-pdfs-off      the same with "Print QR codes on the tags" unticked
import { PASSWORD } from '../lib/api.mjs';
import { TAP_DWELL_MS } from '../lib/editor.mjs';

// The addresses the capture's computer is taken to hold. HOME is the network
// the Public URL was set on; VENUE is the one the computer moved to.
const HOME = '192.168.1.40';
const VENUE = '10.0.0.23';
const HOME_URL = `http://${HOME}:8080`;
const VENUE_URL = `http://${VENUE}:8080`;

// A code in the shape the server makes (128 bits, base64url, 22 characters).
export const PINNED_CODE = 'Qm7xT2vLb9KpR4nWc8dZqA';

// 3 December, 18:42, this year. London is on UTC in December, and the capture
// contexts run in Europe/London (lib/ui.mjs CONTEXT_DEFAULTS).
const pinnedAt = () => Date.UTC(new Date().getUTCFullYear(), 11, 3, 18, 42);

const STATUS_ROUTE = /\/api\/tournament\/(address-status|address-confirm)(\?|$)/;
const CODES_ROUTE = /\/api\/tournament\/check-codes(\?|$)/;

// The address status as this computer would answer it with `addresses`.
function pinStatus(body, addresses) {
  const at = pinnedAt();
  return {
    ...body,
    addresses: [...addresses],
    held: !!body.hostIsIP && addresses.includes(body.host),
    records: (body.records || []).map((r) => ({ ...r, at })),
    pass: body.pass ? { ...body.pass, addresses: [...addresses], at } : body.pass,
    confirmation: body.confirmation ? { ...body.confirmation, addresses: [...addresses] } : body.confirmation,
  };
}

// Pin a page's address answers before it is opened: every address status it
// reads, and every phone-test code it is given. Answers `minted`, the real
// codes the server made, newest last.
export async function pinAddresses(page, addresses = [HOME]) {
  const minted = [];
  await page.route(STATUS_ROUTE, async (route) => {
    const res = await route.fetch();
    if (!res.ok()) return route.fulfill({ response: res });
    return route.fulfill({ response: res, json: pinStatus(await res.json(), addresses) });
  });
  await page.route(CODES_ROUTE, async (route) => {
    const res = await route.fetch();
    if (!res.ok()) return route.fulfill({ response: res });
    const body = await res.json();
    minted.push(body.code);
    return route.fulfill({ response: res, json: { ...body, code: PINNED_CODE } });
  });
  return minted;
}

// Open `path` with its address answers pinned, and wait for `waitFor`. The
// recipes that use it name no `route`: the runner would open the page before
// the drive could pin anything.
export async function openPinned(page, base, path, { addresses, waitFor } = {}) {
  const minted = await pinAddresses(page, addresses);
  await page.goto(base + path, { waitUntil: 'domcontentloaded' });
  if (waitFor) await page.locator(waitFor).first().waitFor({ state: 'visible', timeout: 20000 });
  return minted;
}

// Wait for the phone test's QR, drawn from the pinned code.
export async function testCodeDrawn(page) {
  await page.locator(`[data-testid="qr-test-code"][data-text$="/check/${PINNED_CODE}"]`).first()
    .waitFor({ state: 'visible', timeout: 20000 });
}

const TOURNAMENT = {
  name: 'Northgate Taikai 2026',
  date: '20-06-2026',
  venue: 'Northgate Sports Hall',
  courts: ['A', 'B'],
};
const COMP_ID = 'mens-individual';
const ROSTER = [
  { name: 'Daniel Brooks', dojo: 'Northgate Kendo Club' }, { name: 'Sota Yamamoto', dojo: 'Seishinkan' },
  { name: 'Felix Bauer', dojo: 'Berlin Kenyu' }, { name: 'Riku Nakamura', dojo: 'Musashi Dojo' },
  { name: 'Tom Harding', dojo: 'Northgate Kendo Club' }, { name: 'Kenji Mori', dojo: 'Seishinkan' },
];

// One numbered competition with its draw made, so its tags can carry codes.
async function drawnCompetition(api) {
  await api.competition(COMP_ID, "Men's Individual", { date: TOURNAMENT.date, courts: ['A'], numberPrefix: 'M' });
  await api.participants(COMP_ID, ROSTER);
  await api.generateDraw(COMP_ID);
}

// The Public URL saved as Edit details saves it.
async function savePublicURL(api, publicURL) {
  const current = await api.get('/api/tournament');
  await api.put('/api/tournament', { ...current, password: '', publicURL });
}

// The sources these captures render (lib/scope.mjs); a Go change selects
// every family anyway.
const SOURCES = [
  'web-mobile/js/qr_address', 'web-mobile/js/qr', 'web-mobile/js/admin_setup', 'web-mobile/js/tournament_form', 'web-mobile/js/admin_shell',
  'web-mobile/js/admin_posters', 'web-mobile/js/viewer_utils', 'web-mobile/css/posters.css',
];

export const families = {
  // A Public URL on the computer's own home network, which it still holds.
  qrLocal: {
    server: 'mobile',
    sources: SOURCES,
    seed: async ({ api }) => {
      await api.tournament({ ...TOURNAMENT, publicURL: HOME_URL });
      await drawnCompetition(api);
    },
  },
  // The same, for the phone test that passes: its pass is stored, so it has a
  // server of its own and the Export PDFs captures stay Not tested.
  qrTested: {
    server: 'mobile',
    sources: SOURCES,
    seed: async ({ api }) => {
      await api.tournament({ ...TOURNAMENT, publicURL: HOME_URL });
    },
  },
  // The Public URL still names the home address; the computer is at the venue.
  qrMoved: {
    server: 'mobile',
    sources: SOURCES,
    seed: async ({ api }) => {
      await api.tournament({ ...TOURNAMENT, publicURL: HOME_URL });
      await drawnCompetition(api);
    },
  },
  // Posters and tags printed at home, then the Public URL updated at the venue.
  qrReprint: {
    server: 'mobile',
    sources: SOURCES,
    seed: async ({ api, base }) => {
      await api.tournament({ ...TOURNAMENT, publicURL: HOME_URL });
      await drawnCompetition(api);
      // The Posters page's Print records the posters' address first.
      await api.post('/api/tournament/print-records', { kind: 'posters', address: HOME_URL });
      // A tags workbook export records the address its codes carry.
      const res = await fetch(`${base}/api/competitions/${COMP_ID}/export`, {
        headers: { 'X-Tournament-Password': PASSWORD },
      });
      if (!res.ok) throw new Error(`GET export -> ${res.status} ${(await res.text()).slice(0, 200)}`);
      await res.arrayBuffer();
      const { records } = await api.get('/api/tournament/address-status');
      if (!records.some((r) => r.kind !== 'posters')) {
        throw new Error('the tags export recorded no printout; the reprint list would show posters only');
      }
      await savePublicURL(api, VENUE_URL);
    },
  },
};

// The dashboard's Export PDFs dialog, opened from its button. Answers when
// the opening tap was made.
async function openExportPdfs(page, base) {
  await openPinned(page, base, '/admin', { waitFor: 'text=Admin console' });
  await page.getByRole('button', { name: 'Export PDFs' }).click();
  const openedAt = Date.now();
  await page.locator('[data-testid="qr-tags-group"]').waitFor({ state: 'visible', timeout: 20000 });
  return openedAt;
}

const EXPORT_PDFS = '.modal[aria-label="Export PDFs"]';

export const recipes = [
  {
    // The Public URL field with a local address: the paper warning under it.
    // Edit details opens every section, so the field is on screen as the page
    // opens; `.field:has(#edit-public-url)` is the field inside Public
    // information, whichever form draws it.
    name: 'qr-edit-details-local',
    family: 'qrLocal',
    auth: 'admin',
    viewport: { width: 1100, height: 1000 },
    capture: { selector: '.field:has(#edit-public-url)' },
    drive: async ({ page, base }) => {
      await openPinned(page, base, '/admin/edit-tournament', { waitFor: '[data-testid="qr-paper-warning"]' });
    },
  },
  {
    // The banner: the Public URL names the home address, the computer is on
    // the venue's network, and nothing vouches for the old address.
    name: 'qr-dashboard-moved',
    family: 'qrMoved',
    auth: 'admin',
    viewport: { width: 1100, height: 900 },
    capture: { selector: '[data-testid="qr-moved-banner"]' },
    drive: async ({ page, base }) => {
      await openPinned(page, base, '/admin', { addresses: [VENUE], waitFor: '[data-testid="qr-moved-banner"]' });
    },
  },
  {
    // The posters and tags printed with the home address, listed once the
    // Public URL names the venue's.
    name: 'qr-reprint-list',
    family: 'qrReprint',
    auth: 'admin',
    viewport: { width: 1100, height: 900 },
    capture: { selector: '[data-testid="qr-reprint-list"]' },
    drive: async ({ page, base }) => {
      await openPinned(page, base, '/admin/posters', { addresses: [VENUE], waitFor: '[data-testid="qr-reprint-list"]' });
      await testCodeDrawn(page);
    },
  },
  {
    // The posters' address and the phone test, after a phone on the network
    // opened the test code: the badge reads Tested.
    name: 'qr-posters-phone-test',
    family: 'qrTested',
    auth: 'admin',
    viewport: { width: 1100, height: 900 },
    capture: { selector: '[data-testid="qr-posters-group"]' },
    drive: async ({ page, base }) => {
      const minted = await openPinned(page, base, '/admin/posters', { waitFor: '[data-testid="qr-posters-group"]' });
      await testCodeDrawn(page);
      // The phone: it opens the code the server made, and lands on the viewer.
      const res = await fetch(`${base}/check/${minted[minted.length - 1]}`, { redirect: 'manual' });
      if (res.status !== 303) throw new Error(`GET /check/<code> -> ${res.status}, expected 303`);
      await page.locator('[data-testid="qr-posters-group"] .badge--tested').waitFor({ state: 'visible', timeout: 20000 });
    },
  },
  {
    // Export PDFs with a numbered, drawn competition: the Tags and All rows
    // name the address, and "QR codes on tags" holds the address line, the
    // phone test (Not tested) and the tick box.
    name: 'qr-export-pdfs',
    family: 'qrLocal',
    auth: 'admin',
    viewport: { width: 1100, height: 1500 },
    capture: { selector: EXPORT_PDFS },
    drive: async ({ page, base }) => {
      await openExportPdfs(page, base);
      await testCodeDrawn(page);
    },
  },
  {
    // The same dialog with "Print QR codes on the tags" unticked.
    name: 'qr-export-pdfs-off',
    family: 'qrLocal',
    auth: 'admin',
    viewport: { width: 1100, height: 1500 },
    capture: { selector: EXPORT_PDFS },
    drive: async ({ page, base }) => {
      const openedAt = await openExportPdfs(page, base);
      await testCodeDrawn(page);
      // The dialog swallows the bounce of the tap that opened it.
      await page.waitForTimeout(Math.max(0, TAP_DWELL_MS - (Date.now() - openedAt)));
      await page.locator('[data-testid="qr-on-switch"]').uncheck();
      // The visible paragraph, not the screen-reader status that repeats it.
      await page.locator('[data-testid="qr-tags-group"] p.qr-address')
        .getByText('The tags will print without QR codes.').waitFor({ state: 'visible', timeout: 5000 });
      // While the pointer stays on the tick box the dialog holds its height, so
      // the box keeps its place; moving away lets it close up, as a reader sees it.
      await page.mouse.move(1, 1);
      await page.waitForFunction(() => !document.querySelector('[data-testid="qr-tags-group"]').style.marginTop);
    },
  },
];
