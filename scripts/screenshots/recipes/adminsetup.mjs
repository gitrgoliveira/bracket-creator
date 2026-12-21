// Admin SETUP surfaces: create-competition, participants/seeding, the
// pools-preview draw, the create form's live estimate and the pause editor,
// and the kachinuki schedule-estimate range.
//
// Unlike the `demo` family (admin.mjs), these show a competition still in
// `setup` (or, for the pools-preview shot, `draw-ready`) status: nothing has
// been started or scored. So every fixture here is built straight over the
// HTTP API (tournament, competitions, participants, the draw) - allowed per
// api.mjs's own comment, since none of these captures show a member-number
// chip, a bout row, or a point that could be silently dropped by an HTTP
// write. Only the seed-rank assignment in mobile-participant-setup and the
// unapplied roster paste in mobile-add-participants are driven through the
// real interface, because those two are showing the OPERATOR TYPING, not
// just data that happens to be on screen.

import { cardRecipes } from '../lib/card.mjs';
import { PASSWORD } from '../lib/api.mjs';
import { rasterise } from './branding.mjs';

// Local helpers, kept here rather than in lib/ui.mjs because each has one
// caller; a second recipe file growing the same need is the signal to move it.

// The competition ids the seed creates, at module level so a recipe's `route`
// can name them: run.mjs concatenates `base + route`, so the id has to be
// known when the recipe is declared, not when the fixture is.
const MEN_ID = 'men-individual';
const KNOCKOUT_ID = 'knockout-cup';
const OVERVIEW_ID = 'up-to-2nd-dan';
const DRAW_ID = 'third-dan-and-above';
const KACHINUKI_ID = 'kachinuki-teams';
const EXPECTED_ID = 'expected-individual';

// A start for 8 kachinuki teams on one shiaijo whose average finish falls
// before midnight and whose worst case falls after it: the estimate is about
// 4h 53m, with a range of about 3h 28m to 6h 17m, so 19:00 ends near 23:53.
const KACHINUKI_LATE_START = '19:00';

// The pauses the estimate family's tournament keeps: an opening ceremony with
// its own start time, and lunch. Both apply on every day (day 0).
const ESTIMATE_PAUSES = [
  { name: 'Opening ceremony', start: '09:00', length: '30m', day: 0 },
  { name: 'Lunch', start: '12:30', length: '1h', day: 0 },
];

// Every field on the create-competition form is tied to its visible label
// (htmlFor/id, admin_setup.jsx's AdminCreateCompetition and
// competition_fields.jsx), so a field is found by the label a person reads.
async function fillFieldByLabel(page, label, value) {
  await page.getByLabel(label, { exact: true }).fill(value);
}

// PillGroup renders each option row as a role="group" named by its label,
// and each option as a button carrying aria-pressed
// (competition_fields.jsx's PillGroup and PillButton), so a pill is found
// inside the group it belongs to and the click is checked through aria-pressed.
async function clickPill(page, group, label) {
  const pill = page.getByRole('group', { name: group }).getByRole('button', { name: label, exact: true });
  await pill.click();
  await pill.and(page.locator('[aria-pressed="true"]')).waitFor();
}

// Seed-rank input: aria-label is `Seed rank for ${p.name}`
// (web-mobile/js/admin_participants.jsx:972). StableInput (ui.jsx:149)
// commits on blur immediately (no need to wait out its 200ms debounce), so
// a Tab press after fill is enough to land the PUT.
async function setSeedRank(page, name, rank) {
  const input = page.locator(`input[aria-label="Seed rank for ${name}"]`);
  await input.waitFor({ state: 'visible', timeout: 15000 });
  await input.fill(String(rank));
  await input.press('Tab');
  await page.waitForTimeout(400);
}

const TOURNAMENT_NAME = 'Spring Kendo Taikai 2026';
const TOURNAMENT_DATE = '16-05-2026';

// The 18-name/dojo roster that mobile-draw-preview's committed shot draws
// into 6 pools of 3 (default poolSize). Reused for mobile-participants too,
// so both captures show a plausible, internally-consistent roster.
const ROSTER_18 = [
  ['Daniel Brooks', 'Eikoku Kendo Club'], ['William Hill', 'Thames Kendo Kai'], ['Felix Bauer', 'Berlin Kenyu'],
  ['Sota Yamamoto', 'Seishinkan'], ['Riku Nakamura', 'Musashi Dojo'], ['Erik Lund', 'Nordic Kendo'],
  ['Haruki Tanaka', 'Kenshinkan'], ['Pierre Dubois', 'Paris Kendo Club'], ['Luca Conti', 'Milano Kendo'],
  ['Ren Suzuki', 'Musashi Dojo'], ['Hinata Kato', 'Seishinkan'], ['Antoine Moreau', 'Paris Kendo Club'],
  ['Yuto Watanabe', 'Kenshinkan'], ['Marco Rossi', 'Milano Kendo'], ['Tomas Novak', 'Praha Kendo'],
  ['Oliver Walker', 'Thames Kendo Kai'], ['Jonas Weber', 'Berlin Kenyu'], ['Mikael Berg', 'Nordic Kendo'],
].map(([name, dojo]) => ({ name, dojo }));

const ROSTER_10 = [
  ['Aiko Sato', 'Tokyo'], ['Kenji Mori', 'Osaka'], ['Yuki Sato', 'Kyoto'], ['Hana Ito', 'Tokyo'],
  ['Ren Kato', 'Osaka'], ['Mio Abe', 'Kyoto'], ['Sora Kimura', 'Tokyo'], ['Taro Ono', 'Osaka'],
  ['Yui Endo', 'Kyoto'], ['Sho Fujii', 'Tokyo'],
].map(([name, dojo]) => ({ name, dojo }));

// The two tournament forms (bc-tfrm): the new tournament form an empty server
// shows under /admin, and Edit details, which draws the same sections. The
// new tournament captures run on an EMPTY server (a seed that makes nothing),
// because the form is drawn only for a server that holds no tournament, and
// each family that creates one has a server of its own, since the create
// changes what the next capture would see.
const FORM_SOURCES = [
  'web-mobile/js/tournament_form', 'web-mobile/js/tournament_create', 'web-mobile/js/admin_setup',
  'web-mobile/js/admin_branding', 'web-mobile/js/branding_theme', 'web-mobile/js/admin_sponsors',
  'web-mobile/js/admin_shell', 'web-mobile/js/public_names_fields',
];

const NEW_TOURNAMENT_NAME = 'Northgate Taikai 2026';
const NEW_TOURNAMENT_ISO_DATE = '2026-06-20';

// A club crest and a sponsor strip, drawn in the harness's browser and chosen
// in the form as a file, so no binary sits in the repository.
const CREST_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">
  <circle cx="120" cy="120" r="114" fill="#1f6f4a"/>
  <circle cx="120" cy="120" r="98" fill="none" stroke="#fff" stroke-width="6"/>
  <path d="M120 44 L176 150 H64 Z" fill="#fff"/>
  <path d="M120 84 L150 142 H90 Z" fill="#1f6f4a"/>
</svg>`;
const STRIP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="240" viewBox="0 0 1200 240">
  <rect width="1200" height="240" rx="16" fill="#f6f1e7"/>
  <rect x="60" y="60" width="120" height="120" rx="12" fill="#7a4b24"/>
  <text x="220" y="148" font-family="Georgia, serif" font-size="64" font-weight="700" fill="#3b2614">Northside Bogu Repairs</text>
</svg>`;

const SPONSOR_NAME = 'Northside Bogu Repairs';

// A picture as the file input takes it.
async function pictureFile(page, svg, name) {
  const blob = await rasterise(page.context().browser(), svg);
  return { name, mimeType: 'image/png', buffer: Buffer.from(await blob.arrayBuffer()) };
}

// The main fields of the new tournament form, by the labels a person reads.
async function fillMainFields(page, { password = PASSWORD } = {}) {
  await page.getByLabel('Tournament name', { exact: true }).fill(NEW_TOURNAMENT_NAME);
  await page.getByLabel('Start date (Day 1)', { exact: true }).fill(NEW_TOURNAMENT_ISO_DATE);
  if (password) await page.getByLabel('Admin password', { exact: true }).fill(password);
}

// Open every optional section that is closed, each by its own header.
async function openAllSections(page) {
  const headers = page.locator('.tform-create [data-section] button.disclosure');
  const count = await headers.count();
  for (let i = 0; i < count; i += 1) {
    const header = headers.nth(i);
    if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
    await page.locator(`#${await header.getAttribute('aria-controls')}`).waitFor({ state: 'visible' });
  }
}

export const families = {
  // Covers every recipe except the estimate and kachinuki families': one tournament,
  // one competition per capture, all left in setup (or, for the draw
  // preview, draw-ready) status.
  setup: {
    server: 'mobile',
    // SINCE scoping inputs (lib/scope.mjs): the create form, the participants
    // page and the competition overview/settings/pools pages. The helpers the
    // create form shares with other pages (competition_fields,
    // competition_shape, qualifier_preview, duration) are claimed by no family
    // on purpose: their importers reach captures outside this one, so a change
    // to one of them runs everything.
    sources: [
      'web-mobile/js/admin_setup', 'web-mobile/js/admin_participants',
      'web-mobile/js/admin_competition', 'web-mobile/js/admin_pools',
      'web-mobile/js/admin_draw_review', 'web-mobile/js/admin_draw_swap_check',
    ],
    seed: async ({ api }) => {
      await api.tournament({ name: TOURNAMENT_NAME, date: TOURNAMENT_DATE, durationDays: 1, courts: ['A', 'B'] });

      await api.competition(MEN_ID, "Men's Individual", { date: TOURNAMENT_DATE, courts: ['A', 'B'] });

      await api.competition(KNOCKOUT_ID, 'Knockout Cup', { date: TOURNAMENT_DATE, format: 'knockout', courts: ['A', 'B'] });
      await api.participants(KNOCKOUT_ID, ROSTER_10);

      await api.competition(OVERVIEW_ID, "Men's Individual: up to 2nd dan", { date: TOURNAMENT_DATE, courts: ['A', 'B'] });
      await api.participants(OVERVIEW_ID, ROSTER_18);

      await api.competition(DRAW_ID, "Men's Individual: 3rd dan and above", { date: TOURNAMENT_DATE, format: 'mixed', poolSize: 3, poolWinners: 2, courts: ['A', 'B'] });
      await api.participants(DRAW_ID, ROSTER_18);
      await api.generateDraw(DRAW_ID);
    },
  },

  // The estimate and the pauses it works around: a one-day tournament with an
  // opening ceremony and a lunch, a competition still in setup that carries an
  // expected number (its Overview tile reads "For 24 expected participants"),
  // and the Add competition form the live estimate sits in. The tournament
  // keeps its pauses in the saved tournament, so the form's panel and the
  // Overview strip both name them.
  estimate: {
    server: 'mobile',
    // SINCE scoping inputs (lib/scope.mjs): the create form and its live
    // estimate panel, the pause editor on the tournament setup page, and the
    // competition overview.
    sources: [
      'web-mobile/js/admin_setup', 'web-mobile/js/draft_estimate',
      'web-mobile/js/pause_', 'web-mobile/js/admin_competition',
    ],
    seed: async ({ api }) => {
      await api.tournament({
        name: TOURNAMENT_NAME, date: TOURNAMENT_DATE, durationDays: 1, courts: ['A', 'B'],
        pauses: ESTIMATE_PAUSES,
      });
      await api.competition(EXPECTED_ID, "Men's Individual", {
        date: TOURNAMENT_DATE, courts: ['A', 'B'], startTime: '09:30', expectedParticipants: 24,
      });
    },
  },

  // An empty server: the new tournament form, as the first visit meets it.
  newTournament: {
    server: 'mobile',
    sources: FORM_SOURCES,
    seed: async () => {},
  },

  // An empty server whose tournament the capture creates, with a sponsor
  // picture the server cannot read, so the dashboard's notice has a real
  // refusal to name.
  newTournamentUploads: {
    server: 'mobile',
    sources: FORM_SOURCES,
    seed: async () => {},
  },

  // A tournament with its public information, a logo and a sponsor filled in,
  // for Edit details with every section open.
  editDetails: {
    server: 'mobile',
    sources: FORM_SOURCES,
    seed: async ({ api, browser }) => {
      await api.tournament({
        name: NEW_TOURNAMENT_NAME, date: '20-06-2026', durationDays: 2, venue: 'Northgate Sports Hall',
        courts: ['A', 'B'],
        publicURL: 'https://taikai.example.org',
        venueAddress: '12 Harbour Road, Northgate',
        venueMapURL: 'https://maps.example.org/northgate-sports-hall',
        openingTime: '08:30', closingTime: '18:00',
        websiteURL: 'https://taikai.example.org/info',
        awardsNote: 'Gold, silver and two bronze per competition',
        infoNotes: 'Doors open at 08:30. Bring your own armour.',
        contacts: [{ label: 'Email', value: 'organiser@taikai.example.org' }],
      });
      await api.upload('/api/branding/logo', await rasterise(browser, CREST_SVG));
      await api.upload('/api/sponsors', await rasterise(browser, STRIP_SVG), { name: SPONSOR_NAME });
    },
  },

  // A separate tournament: a 4-team kachinuki knockout, so the schedule
  // estimator's best/average/worst RANGE (variable bout count under
  // kachinuki, admin_schedule_utils.jsx:11-25) has something to compute
  // over. The range itself is a pure function of format/teamSize/roster, not
  // of match progress, so the competition need not be started for the range
  // to render; it is started anyway (and one match closed via a fusensho
  // decision) so the "matches done"/"now"/progress tiles the committed shot
  // shows are real rather than the untouched draw-ready defaults.
  kachinuki: {
    server: 'mobile',
    // SINCE scoping inputs (lib/scope.mjs): the competition overview page. The
    // duration helper it shows an estimate through is shared (see setup above).
    sources: ['web-mobile/js/admin_competition'],
    seed: async ({ api }) => {
      await api.tournament({ name: 'Kachinuki Demo', date: TOURNAMENT_DATE, durationDays: 1, courts: ['A'] });

      const id = KACHINUKI_ID;
      await api.competition(id, 'Kachinuki Teams', {
        date: TOURNAMENT_DATE, format: 'knockout', courts: ['A'],
        teamSize: 5, teamMatchType: 'kachinuki',
      });
      await api.participants(id, [
        { name: 'Team Falcon', dojo: 'London' },
        { name: 'Team Dragon', dojo: 'Osaka' },
        { name: 'Team Tiger', dojo: 'Kyoto' },
        { name: 'Team Phoenix', dojo: 'Tokyo' },
      ]);
      await api.generateDraw(id);
      await api.start(id);

      // Close one of the two first-round matches so the Overview stats strip
      // reads "1/2 matches done" as the committed shot does. A fusensho
      // decision is format-agnostic (it ends the match outright, unlike
      // quick-score, which the server explicitly refuses for kachinuki -
      // "score bouts individually", handlers_match.go). Not best-effort: the
      // capture's subject includes the "1/2" and "50%" tiles, so a fixture
      // that failed to close a match would photograph cleanly and wrong.
      const detail = await api.viewer(id);
      const matchId = detail?.bracket?.rounds?.[0]?.[0]?.id;
      if (!matchId) throw new Error(`${id}: the draw has no first-round match to close`);
      await api.post(`/api/competitions/${id}/matches/${encodeURIComponent(matchId)}/decision`, {
        decision: 'fusensho',
        decisionBy: 'shiro',
      });
    },
  },
};

// The form's Knockout qualifiers table is busy until the server has answered for
// the settings on screen.
const qualifiersAnswered = async (page) => {
  await page.getByTestId('kq-tree').waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('.field.kq[aria-busy="false"]').waitFor({ state: 'visible', timeout: 15000 });
};

export const recipes = [
  {
    name: 'mobile-create-competition',
    family: 'setup',
    viewport: { width: 1600, height: 1000 },
    capture: 'viewport',
    waitFor: 'text=Add competition',
    auth: 'admin',
    route: '/admin/create-competition',
    drive: async ({ page }) => {
      await fillFieldByLabel(page, 'Display name', "Men's Individual");
      // Default format is Knockout only (COMPETITION_DEFAULTS.format,
      // competition_shape.jsx:1202); the committed shot has "Pools +
      // Knockout" selected.
      await clickPill(page, 'Format', 'Pools + Knockout');
      // The Knockout qualifiers table asks the server for its rows.
      await qualifiersAnswered(page);
    },
  },

  {
    // The Knockout qualifiers table with the tree of the picked choice, for the
    // guide's section of that name: 22 people at a minimum of 3, whose knockout
    // of eight fits the tree's box whole.
    name: 'mobile-knockout-qualifiers',
    family: 'setup',
    viewport: { width: 1180, height: 1400 },
    capture: { selector: '.field.kq' },
    waitFor: 'text=Add competition',
    auth: 'admin',
    route: '/admin/create-competition',
    drive: async ({ page }) => {
      await clickPill(page, 'Format', 'Pools + Knockout');
      await clickPill(page, 'Pool size is a', 'minimum');
      await fillFieldByLabel(page, 'Winners per pool', '1');
      await fillFieldByLabel(page, 'Expected participants', '22');
      await qualifiersAnswered(page);
      await page.getByTestId('kq-row-fill-bracket').click();
      await qualifiersAnswered(page);
    },
  },

  {
    // The same form with Team picked, for the landing page's "Rules per
    // competition" card: the team options (team size, team match format)
    // show beside the format and pool settings every competition carries.
    name: 'mobile-create-team-competition',
    family: 'setup',
    viewport: { width: 1600, height: 1000 },
    capture: 'viewport',
    waitFor: 'text=Add competition',
    auth: 'admin',
    route: '/admin/create-competition',
    drive: async ({ page }) => {
      // The Start time is left as the form offers it, as in
      // mobile-create-competition above: 09:00, or the end of the latest
      // window planned on that day and those shiaijo (admin_setup.jsx,
      // calendarStackEnd), here the draw-ready competition's, so it is the
      // same from run to run.
      await fillFieldByLabel(page, 'Display name', "Men's Team");
      await clickPill(page, 'Competition type', 'Team');
      await clickPill(page, 'Format', 'Pools + Knockout');
    },
  },

  {
    name: 'mobile-add-participants',
    family: 'setup',
    viewport: { width: 1600, height: 1000 },
    capture: 'viewport',
    waitFor: 'text=Participant list',
    auth: 'admin',
    route: `/admin/competition/${MEN_ID}/participants`,
    // Types a roster into the paste box WITHOUT clicking "Apply changes":
    // the committed shot shows the "Unsaved changes" state (rosterDirty,
    // admin_participants.jsx:860) with the saved roster still at 0 players.
    drive: async ({ page }) => {
      const lines = [
        // Dojos match ROSTER_18 above: the same person is shown on several
        // captures of this page, and identity is (name, dojo).
        'Haruki Tanaka, Kenshinkan', 'Ren Suzuki, Musashi Dojo', 'Sota Yamamoto, Seishinkan',
        'Yuto Watanabe, Kenshinkan', 'Riku Nakamura, Musashi Dojo', 'Kaito Kobayashi, Seibukan',
        'Daiki Yoshida, Hokushinkan', 'Hinata Kato, Kenshinkan', 'Sora Sasaki, Musashi Dojo',
        'Takumi Ito, Hokushinkan', 'Yuma Saito, Seibukan', 'Aoi Takahashi, Hokushinkan',
      ].join('\n');
      await page.locator('.lined-textarea__area').fill(lines);
    },
  },

  {
    name: 'mobile-participant-setup',
    family: 'setup',
    viewport: { width: 1265, height: 900 },
    capture: 'fullPage',
    waitFor: 'text=Ordering & seeding',
    auth: 'admin',
    route: `/admin/competition/${KNOCKOUT_ID}/participants`,
    // Seeds the first three of the ten already-added participants, matching
    // the committed shot's three highlighted seed rows.
    drive: async ({ page }) => {
      await setSeedRank(page, 'Aiko Sato', 1);
      await setSeedRank(page, 'Kenji Mori', 2);
      await setSeedRank(page, 'Yuki Sato', 3);
    },
  },

  {
    name: 'mobile-participants',
    family: 'setup',
    viewport: { width: 1280, height: 1000 },
    dpr: 2,
    capture: 'viewport',
    waitFor: 'text=Next steps',
    auth: 'admin',
    route: `/admin/competition/${OVERVIEW_ID}/overview`,
  },

  {
    name: 'mobile-draw-preview',
    family: 'setup',
    viewport: { width: 1257, height: 900 },
    dpr: 2,
    capture: 'fullPage',
    waitFor: 'text=Draw ready',
    auth: 'admin',
    route: `/admin/competition/${DRAW_ID}/pools`,
  },

  {
    // The Overview's Draw review card of the same draw-ready competition:
    // Dojo separation first (ROSTER_18 holds nine dojos of two, so the table
    // has a row per pair), then Change the draw with the button to the Swap
    // competitors mode and the suggestions. Both reads land after the page
    // loads, so the
    // capture waits until neither still says it is reading. The viewport is
    // tall enough to hold the whole Overview, so the card is photographed
    // where it stands: scrolled to, its top would sit under the sticky topbar.
    name: 'mobile-draw-review',
    family: 'setup',
    viewport: { width: 1280, height: 2800 },
    dpr: 2,
    capture: { selector: '[data-testid="draw-review"]' },
    waitFor: 'text=Dojo separation',
    auth: 'admin',
    route: `/admin/competition/${DRAW_ID}/overview`,
    drive: async ({ page }) => {
      const card = page.getByTestId('draw-review');
      await card.getByTestId('dojo-separation-row').first().waitFor({ state: 'visible', timeout: 15000 });
      await card.getByText('Looking for swaps', { exact: false }).waitFor({ state: 'detached', timeout: 15000 });
    },
  },

  {
    // The Add competition form with its live estimate. "Expected participants"
    // is typed with fill (fillFieldByLabel), so the panel shows the estimate
    // for 24 expected entries and the pauses of that day. The estimate is
    // fetched after a short debounce, so the capture waits for its headline.
    name: 'mobile-create-estimate',
    family: 'estimate',
    viewport: { width: 1600, height: 1000 },
    capture: 'viewport',
    waitFor: 'text=Add competition',
    auth: 'admin',
    route: '/admin/create-competition',
    drive: async ({ page }) => {
      await fillFieldByLabel(page, 'Display name', "Men's Individual");
      await clickPill(page, 'Format', 'Pools + Knockout');
      await fillFieldByLabel(page, 'Expected participants', '24');
      await page.getByText('Est. duration', { exact: false }).first().waitFor({ state: 'visible', timeout: 15000 });
      // The panel sits below the long form: bring it, with the Expected
      // participants field above it, into the captured viewport.
      await page.locator('.draft-estimate').first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
    },
  },

  {
    // The Overview of a competition in setup that carries an expected number:
    // the Est. duration tile names the count it used, and the strip below
    // lists the per-shiaijo times and the pauses.
    name: 'mobile-overview-estimate',
    family: 'estimate',
    viewport: { width: 1280, height: 1000 },
    capture: 'viewport',
    waitFor: 'text=Schedule estimate',
    auth: 'admin',
    route: `/admin/competition/${EXPECTED_ID}/overview`,
  },

  {
    // The form of a pause on the calendar, opened by a click on its band, with
    // the "On" choice hidden for a one-day tournament. Shiaijo B is unticked,
    // so the form shows a lunch for shiaijo A alone, as the calendar draws it.
    name: 'mobile-pause-editor',
    family: 'estimate',
    viewport: { width: 1280, height: 1000 },
    dpr: 2,
    capture: { selector: '[data-testid="cal-pause-dialog"]' },
    waitFor: 'text=Add a pause',
    auth: 'admin',
    route: '/admin/calendar',
    drive: async ({ page }) => {
      await page.getByRole('button', { name: 'Lunch 12:30 to 13:30' }).click();
      await page.getByTestId('cal-pause-dialog').waitFor();
      // The dialog ignores a tap that lands within the bounce of the one that
      // opened it, so let that pass before ticking.
      await page.waitForTimeout(500);
      await page.getByTestId('cal-pause-dialog').getByLabel('B', { exact: true }).uncheck();
    },
  },

  {
    name: 'kachinuki-estimate-range',
    family: 'kachinuki',
    viewport: { width: 920, height: 900 },
    capture: 'viewport',
    waitFor: 'text=Schedule estimate',
    auth: 'admin',
    route: `/admin/competition/${KACHINUKI_ID}/overview`,
  },

  {
    // The Add competition form's estimate for a late kachinuki competition:
    // the average finish is before midnight, the latest finish in the range
    // after it, so the "Could end" line carries the after-midnight warning.
    name: 'kachinuki-create-past-midnight',
    family: 'kachinuki',
    viewport: { width: 1280, height: 1000 },
    capture: { selector: '.draft-estimate' },
    waitFor: 'text=Add competition',
    auth: 'admin',
    route: '/admin/create-competition',
    drive: async ({ page }) => {
      await fillFieldByLabel(page, 'Display name', 'Late Kachinuki');
      await clickPill(page, 'Competition type', 'Team');
      await clickPill(page, 'Team match format', 'Kachinuki (winner stays on)');
      await fillFieldByLabel(page, 'Start time', KACHINUKI_LATE_START);
      await fillFieldByLabel(page, 'Expected teams', '8');
      await page.getByTestId('draft-estimate-kachinuki').filter({ hasText: 'after midnight' })
        .waitFor({ state: 'visible', timeout: 15000 });
      await page.locator('.draft-estimate').first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
    },
  },

  {
    // The first visit to an empty server: the main fields, then the heading
    // Optional over four closed sections.
    name: 'new-tournament-closed',
    family: 'newTournament',
    viewport: { width: 860, height: 900 },
    capture: 'fullPage',
    route: '/admin',
    waitFor: '#first-run-name',
    drive: async ({ page }) => {
      await fillMainFields(page);
    },
  },

  {
    // Every optional section open, with a Public URL and a venue typed and a
    // logo and a sponsor held until Create tournament.
    name: 'new-tournament-open',
    family: 'newTournament',
    viewport: { width: 860, height: 900 },
    capture: 'fullPage',
    route: '/admin',
    waitFor: '#first-run-name',
    drive: async ({ page }) => {
      await fillMainFields(page);
      await openAllSections(page);
      await page.getByLabel('Public URL', { exact: true }).fill('https://taikai.example.org');
      await page.getByLabel('Venue name', { exact: true }).fill('Northgate Sports Hall');
      await page.locator('#branding-logo-file').setInputFiles(await pictureFile(page, CREST_SVG, 'northgate-crest.png'));
      await page.getByText('uploaded when you create the tournament', { exact: false }).first().waitFor({ state: 'visible' });
      await page.locator('#sponsor-name').fill(SPONSOR_NAME);
      await page.locator('#sponsor-logo').setInputFiles(await pictureFile(page, STRIP_SVG, 'northside-bogu.png'));
      await page.getByRole('button', { name: 'Add sponsor', exact: true }).click();
      await page.getByText('Uploaded when you create the tournament', { exact: true }).waitFor({ state: 'visible' });
      // The form moves the focus to the name box just after the sponsor is
      // added. The runner clears the focus before the shot, so wait for it
      // here: landing later, it left a focus ring in some captures.
      await page.locator('#sponsor-name:focus').waitFor({ state: 'visible' });
    },
  },

  {
    // Create tournament pressed with the name left empty: the box is red and
    // the sentence sits under it. The first card only, where the mistake is.
    name: 'new-tournament-field-error',
    family: 'newTournament',
    viewport: { width: 860, height: 900 },
    capture: { selector: '.tform-create form > .card' },
    route: '/admin',
    waitFor: '#first-run-name',
    drive: async ({ page }) => {
      await page.getByLabel('Start date (Day 1)', { exact: true }).fill(NEW_TOURNAMENT_ISO_DATE);
      await page.getByLabel('Admin password', { exact: true }).fill(PASSWORD);
      await page.getByRole('button', { name: 'Create tournament', exact: true }).click();
      await page.locator('#first-run-name[aria-invalid="true"]').waitFor({ state: 'visible' });
      // The form focuses the refused box just after marking it: wait for that,
      // as new-tournament-open does, or a focus ring lands in some captures.
      await page.locator('#first-run-name:focus').waitFor({ state: 'visible' });
    },
  },

  {
    // The tournament was made, and a sponsor picture the server could not
    // read was not: the dashboard says which and where to add it again.
    name: 'create-images-not-saved',
    family: 'newTournamentUploads',
    viewport: { width: 1100, height: 900 },
    capture: { selector: '[data-testid="create-uploads-failed"]' },
    route: '/admin',
    waitFor: '#first-run-name',
    drive: async ({ page }) => {
      await fillMainFields(page);
      await openAllSections(page);
      await page.locator('#sponsor-name').fill(SPONSOR_NAME);
      // A file that says it is a PNG and holds no picture.
      await page.locator('#sponsor-logo').setInputFiles({
        name: 'northside-bogu.png', mimeType: 'image/png', buffer: Buffer.from('this is not a picture'),
      });
      await page.getByRole('button', { name: 'Add sponsor', exact: true }).click();
      await page.getByRole('button', { name: 'Create tournament', exact: true }).click();
      await page.locator('[data-testid="create-uploads-failed"]').waitFor({ state: 'visible', timeout: 20000 });
    },
  },

  {
    // Edit details: the same main fields, ending with the admin password, and
    // the four optional sections, all open.
    name: 'edit-details-open',
    family: 'editDetails',
    auth: 'admin',
    viewport: { width: 860, height: 900 },
    capture: 'fullPage',
    route: '/admin/edit-tournament',
    waitFor: '#edit-name',
    assert: async ({ page }) => {
      const closed = await page.locator('[data-section] button.disclosure[aria-expanded="false"]').count();
      if (closed) throw new Error(`Edit details opened with ${closed} closed section(s); every one opens`);
    },
  },
];

// The landing page's cards, each the region of a capture above that its card
// shows (lib/card.mjs).
recipes.push(...cardRecipes(recipes, [
  // The Draw step: the first pools of the preview.
  ['mobile-draw-preview', 'card-draw', { x: 248, y: 193, width: 483, height: 388 }],
  // Rules per competition: the type, the format and the team options.
  ['mobile-create-team-competition', 'card-rules', { x: 319, y: 300, width: 571, height: 400 }],
]));
