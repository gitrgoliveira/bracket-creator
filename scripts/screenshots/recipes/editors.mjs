// Score-editor captures: the individual board, and the kachinuki bout board
// through a whole encounter (score, correct, tie, reopen, end again).
//
// Every one of these has a drive(): the subject IS a procedure, and the state
// each shot needs only exists a few clicks into the real editor. They therefore
// run IN ORDER against ONE seeded fixture and each inherits the previous
// shot's state - a running match stays running, a completed one stays
// completed. Each drive() checks the precondition it needs and throws rather
// than photograph the wrong moment.
import { courtConsoleRuns, settle, withAdminPage } from '../lib/ui.mjs';
import { roster } from '../lib/api.mjs';
import { EDITOR, TAP_DWELL_MS, finishMatch, startMatch } from '../lib/editor.mjs';
import { assertBoutPoints, assertLineupIds } from '../lib/fixture.mjs';
import { SCORE_EDITOR_SOURCES } from '../lib/scope.mjs';

// Why the viewports below are so tall: the kachinuki editor is ALWAYS the
// compact, internally-scrolled layout (`useCompact` in admin_scoring_team.jsx -
// `useCompact = teamSize <= 5 || isKachinuki`), so its bout list is capped
// against the viewport and a crop of the whole modal shows a scrollbar instead
// of the board. Each viewport is therefore sized so the modal fits inside it
// uncapped. Do not reach for injected CSS instead: every recipe here navigates
// inside drive(), which discards an injected style sheet.

const IND = 'individual-cup';
const TEAMS = 'kachinuki-teams';
const KO = 'kachinuki-knockout';

// ---------------------------------------------------------------- seeding --

async function teamIds(api, compId) {
  const parts = await api.get(`/api/competitions/${compId}/participants`);
  return parts.map((p) => ({ id: p.id, name: p.name }));
}

export const families = {
  // A single competition on court A, scored end to end, so the court console
  // has nothing left to start. Deliberately separate from the demo tournament,
  // which keeps a category mid-run on every court.
  driedCourt: {
    server: 'mobile',
    // SINCE scoping inputs (lib/scope.mjs): the court console it captures, plus
    // the score editor its seed drives to run the court dry.
    sources: ['web-mobile/js/admin_shiaijo', ...SCORE_EDITOR_SOURCES],
    seed: async ({ api, base, browser }) => {
      await api.tournament({ courts: ['A'] });
      const id = await api.competition('sixth-dan-and-up', '6D and up', {
        format: 'knockout', courts: ['A'], numberPrefix: 'D',
      });
      await api.participants(id, [
        { name: 'Akira Sato', dojo: 'Mumeishi' },
        { name: 'Bea Lindqvist', dojo: 'Nenriki' },
        { name: 'Chen Wei', dojo: 'Kenshinkan' },
        { name: 'Dai Fujita', dojo: 'Sanshukan' },
      ]);
      await api.generateDraw(id);
      await api.start(id);

      // Score every match through the editor, so the queue drains the way the
      // application drains it. Driving this from the score-editor list rather
      // than the court console on purpose: the console only offers "Start
      // match" when nothing is open, so a loop keyed on that button stops as
      // soon as it has started one and the bracket never finishes.
      await withAdminPage(browser, { width: 1180, height: 820 }, async (page) => {
        for (let guard = 0; guard < 16; guard += 1) {
          await page.goto(`${base}/admin/score-editor`, { waitUntil: 'domcontentloaded' });
          // The list has loaded once it shows a row: a court run dry still
          // lists its completed matches, each offering "Correct".
          await page.locator('.score-edit-row').first().waitFor({ state: 'visible', timeout: 15000 });
          const score = page.locator('button').filter({ hasText: /^Score$/ }).first();
          if (!(await score.count())) break;
          await score.click();
          await page.locator(EDITOR).waitFor({ state: 'visible', timeout: 15000 });
          await startMatch(page);
          for (let i = 0; i < 2; i += 1) {
            // Same side twice: the second tap waits out the bounce window
            // (lib/editor.mjs).
            if (i > 0) await page.waitForTimeout(TAP_DWELL_MS);
            await page.locator('.sb-side--shiro .ipt-btn').filter({ hasText: /^M$/ }).first().click();
          }
          await page.waitForTimeout(250);
          await finishMatch(page);
        }
      });
      return { compId: id };
    },
  },

  // A shiaijo another device runs (court_control.jsx, one tab runs each
  // shiaijo): one competition on court A, started, so the court console has a
  // queue, and court A claimed through the control door by a tablet that is
  // not the capture's (lib/ui.mjs CAPTURE_COURT_TAB). The console then draws
  // its slate View only bar with Take control and greys out every control that
  // writes, each disabled group with its reason beside it.
  otherDeviceCourt: {
    server: 'mobile',
    // SINCE scoping inputs (lib/scope.mjs): the court console and its control
    // bar.
    sources: ['web-mobile/js/admin_shiaijo', 'web-mobile/js/court_control'],
    seed: async ({ api }) => {
      await api.tournament({ courts: ['A'] });
      const id = await api.competition('sixth-dan-and-up', '6D and up', {
        format: 'knockout', courts: ['A'], numberPrefix: 'D',
      });
      await api.participants(id, [
        { name: 'Akira Sato', dojo: 'Mumeishi' },
        { name: 'Bea Lindqvist', dojo: 'Nenriki' },
        { name: 'Chen Wei', dojo: 'Kenshinkan' },
        { name: 'Dai Fujita', dojo: 'Sanshukan' },
      ]);
      await api.generateDraw(id);
      await api.start(id);
      // The other tablet's claim: ids of its own (lowercase UUID v4s, unlike
      // CAPTURE_COURT_TAB's), named an iPad.
      await api.put('/api/courts/A/control', {
        tabId: '0b7e0b7e-0000-4000-8000-00000000000a',
        pageId: '0b7e0b7e-0000-4000-8000-00000000000b',
        deviceId: '0b7e0b7e-0000-4000-8000-00000000000d',
        device: 'ipad',
      });
      return { compId: id };
    },
  },

  editors: {
    server: 'mobile',
    // SINCE scoping inputs (lib/scope.mjs): the score editors and the schedule
    // page that hosts them (admin_schedule_score_editor.jsx).
    sources: SCORE_EDITOR_SOURCES,
    seed: async ({ api }) => {
      // Three courts, one per competition. Court locks are cross-competition,
      // so two competitions sharing a court cannot both hold a running match,
      // which is exactly what these captures need.
      await api.tournament({
        name: 'London Cup Demo', date: '10-05-2026', venue: 'London',
        durationDays: 2, courts: ['A', 'B', 'C'],
      });

      // Individual: 6 entrants over 2 pools of 3, so pool A reads
      // "MATCH 1 OF 3" and the editor's Next/Finish+Start-Next chain has
      // somewhere to go.
      await api.competition(IND, 'Individual Cup', {
        format: 'mixed', poolSize: 3, poolWinners: 2, courts: ['B'],
        numberPrefix: 'I', startTime: '10:00', date: '10-05-2026',
      });
      await api.participants(IND, [
        ...roster(['Baba', 'Goto'], 'Kita Dojo'),
        ...roster(['Doi', 'Endo'], 'Minami Dojo'),
        ...roster(['Chiba', 'Fujii'], 'Higashi Dojo'),
      ]);
      await api.generateDraw(IND);
      await api.start(IND);

      // Kachinuki pool: 3 teams in one pool -> "POOL A - MATCH 1 OF 3".
      await api.competition(TEAMS, 'Kachinuki Teams', {
        teamSize: 5, teamMatchType: 'kachinuki',
        format: 'mixed', poolSize: 3, poolWinners: 2, courts: ['A'],
        numberPrefix: 'K', startTime: '09:00', date: '10-05-2026',
      });
      // Six teams, not three: a mixed competition needs at least two pools
      // (the draw refuses one), and two pools of three give pool A its
      // "MATCH 1 OF 3".
      await api.participants(TEAMS, [
        { name: 'Team Daito', dojo: 'Kita Dojo' },
        { name: 'Team Hagi', dojo: 'Minami Dojo' },
        { name: 'Team Kiri', dojo: 'Higashi Dojo' },
        { name: 'Team Sakura', dojo: 'Kita Dojo' },
        { name: 'Team Tsubaki', dojo: 'Minami Dojo' },
        { name: 'Team Ume', dojo: 'Higashi Dojo' },
      ]);
      await api.generateDraw(TEAMS);
      await api.start(TEAMS);

      // Kachinuki knockout: 2 teams -> a single FINAL.
      await api.competition(KO, 'Kachinuki Knockout', {
        teamSize: 5, teamMatchType: 'kachinuki',
        format: 'knockout', roundRobin: false, courts: ['C'],
        numberPrefix: 'T', startTime: '11:00', date: '10-05-2026',
      });
      await api.participants(KO, [
        { name: 'Team Ryu', dojo: 'Kita Dojo' },
        { name: 'Team Tora', dojo: 'Minami Dojo' },
      ]);
      await api.generateDraw(KO);
      await api.start(KO);

      const memberNames = {
        'Team Daito': ['Hoshino', 'Fujita', 'Ueda', 'Sakai', 'Nomura'],
        'Team Kiri': ['Yamada', 'Ogawa', 'Kubo', 'Maeda', 'Ito'],
        'Team Hagi': ['Arai', 'Shiba', 'Tada', 'Oda', 'Nishi'],
        'Team Sakura': ['Inoue', 'Koga', 'Taniguchi', 'Yano', 'Ozaki'],
        'Team Tsubaki': ['Fukuda', 'Matsui', 'Sugita', 'Wada', 'Horie'],
        'Team Ume': ['Kawai', 'Nagai', 'Segawa', 'Tomita', 'Uchida'],
        'Team Ryu': ['Ishida', 'Kono', 'Sano', 'Hara', 'Abe'],
        'Team Tora': ['Mori', 'Ueno', 'Kimura', 'Aoki', 'Saito'],
      };
      for (const comp of [TEAMS, KO]) {
        for (const t of await teamIds(api, comp)) {
          await api.lineup(comp, t.id, await api.nameMembers(comp, t.id, memberNames[t.name]));
        }
      }

      // Hand each recipe the sides of the match it opens. Who lands where is
      // the draw's business (the tree-aware distributor places entrants, and
      // the numbers follow the draw positions), so read it back rather than
      // assume the roster order survived.
      const firstPool = async (id) => {
        const v = await api.viewer(id);
        const m = v.poolMatches.find((x) => x.id === 'Pool A-0');
        return { a: m.sideA, b: m.sideB };
      };
      const koFinal = await api.viewer(KO);
      const final = koFinal.bracket.rounds.at(-1)[0];
      return {
        ind: await firstPool(IND),
        teams: await firstPool(TEAMS),
        ko: { a: final.sideA, b: final.sideB },
      };
    },
  },
};

// ------------------------------------------------------------- local ui ----
// The team editor's drivers, local for the reason lib/ui.mjs gives in its
// header.

async function openScoreEditorRow(page, base, a, b) {
  await page.goto(base + '/admin/score-editor', { waitUntil: 'domcontentloaded' });
  const row = page.locator('.score-edit-row', { hasText: a }).filter({ hasText: b }).first();
  await row.waitFor({ state: 'visible', timeout: 20000 });
  // admin_schedule_score_editor.jsx:243 (.score-edit-row); the per-row button
  // reads "Score" while the match is scheduled or running and "Correct" once
  // it is complete.
  await row.locator('button').filter({ hasText: /^(Score|Correct)$/ }).first().click();
  await page.locator(EDITOR).waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(600);
}

// Score one ippon on the CURRENT kachinuki bout through the editor's own key
// handler (the window keydown effect in admin_scoring_team_frame.jsx: plain key = Shiro/sideB,
// Shift = Aka/sideA). The handler ignores a key pressed while an interactive
// element has focus, which after a click is always the case, so blur first.
async function boutIppon(page, side, waza = 'M') {
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.keyboard.press(side === 'aka' ? `Shift+Key${waza}` : `Key${waza}`);
  await page.waitForTimeout(700);
}

const teamBtn = (page, testid) => page.locator(`[data-testid="${testid}"]`).first();

const recordBoutBtn = (page) =>
  page.locator(EDITOR).locator('button').filter({ hasText: /^Record bout$/ }).first();

// Score the current bout only if nothing is on it yet. Record bout is disabled
// until the bout has been played (`!kachinukiCurrentBoutPlayed`,
// in admin_scoring_team_kachinuki_mode.jsx), which makes the button the board's own answer
// to "is this bout still blank" - and these recipes run in sequence, so the
// one before may already have scored it.
async function scoreCurrentBout(page, side = 'shiro') {
  if (await recordBoutBtn(page).isDisabled()) await boutIppon(page, side);
}

async function recordBout(page) {
  const before = await fought(page);
  await recordBoutBtn(page).click();
  // Wait for the bout to actually become a read-only row, rather than sleeping
  // a fixed interval and hoping. Recording a bout is a round trip - the server
  // appends the next pairing and the SPA re-renders - and a fixed wait that is
  // USUALLY long enough is precisely how this family ended up capturing a
  // different number of bouts from one run to the next, which in turn made the
  // "what changed" comparison report three captures as changed every run.
  await page.waitForFunction(
    (n) => document.querySelectorAll('.team-sub-match--readonly').length > n,
    before,
    { timeout: 15000 },
  );
  await settle(page);
}

// End match is the same deliberate two-tap guard the individual editor uses
// (admin_scoring_team_dock.jsx, data-testid kachinuki-end-match-button).
async function endMatchTwice(page) {
  const b = teamBtn(page, 'kachinuki-end-match-button');
  await b.click();
  await page.waitForTimeout(600);
  await b.click();
  await page.waitForTimeout(1200);
}

// How many bouts the encounter has already recorded: one read-only row each
// (the `team-sub-match--readonly` row in admin_scoring_team_labels.jsx). Counted by CLASS, not by the row's test id:
// that id is a prefix of the row's two member-label ids as well
// (the `-member-label-a` and `-member-label-b` spans), so a prefix match returns three elements per bout.
const fought = (page) => page.locator('.team-sub-match--readonly').count();

// Put every fought bout back in its collapsed read-only form, so the board
// shows the current bout and nothing else expanded
// (the `kachinuki-done-collapse-` caret in admin_scoring_team_bout_row.jsx, on an opened row).
async function collapseDoneBouts(page) {
  for (const caret of await page.locator('[data-testid^="kachinuki-done-collapse-"]').all()) {
    await caret.click();
    await page.waitForTimeout(250);
  }
}

// Both individual shots want the same board state, and an ippon tap autosaves
// while the match is running (admin_scoring_individual.jsx:279), so the second
// recipe would double the score if it tapped blindly. Tap only what is missing.
async function ensureOneIpponEachSide(page) {
  for (const side of ['shiro', 'aka']) {
    // admin_scoring_individual.jsx:553 + :866 - a scored slot carries
    // .sb-slot--filled inside .sb-slots--<color>.
    if (await page.locator(`.sb-slots--${side} .sb-slot--filled`).count()) continue;
    // admin_scoring_individual.jsx:824 + :841 - the waza buttons live in
    // .sb-side--<color> > .sb-points-grid > .ipt-btn.
    await page.locator(`.sb-side--${side} .sb-points-grid .ipt-btn`, { hasText: 'M' }).first().click();
    await page.waitForTimeout(700);
  }
}

// Open the overtime counter and wind it to `periods`. Collapsed to a pill
// until asked for (EnchoControl, admin_scoring_shared.jsx:573-622).
async function setEncho(page, periods) {
  // The pill's text is plain (bc-otpl): a tap anywhere on it opens the counter.
  // The icon is just the stable handle.
  const pill = page.locator('.encho-pill__icon');
  if (await pill.count()) {
    await pill.first().click();
    await page.waitForTimeout(400);
  }
  const box = page.locator('[data-testid="scoring-modal-encho-checkbox"]');
  if (!(await box.isChecked())) {
    await box.check();
    await page.waitForTimeout(400);
  }
  const plus = page.locator('.encho-row button[aria-label="Increase overtime period count"]');
  for (let i = 0; i < 8; i++) {
    if ((await page.locator('.encho-row__count').innerText()).trim() === `×${periods}`) return;
    await plus.click();
    await page.waitForTimeout(250);
  }
  throw new Error('encho counter never reached the requested period count');
}

// ------------------------------------------------------------- recipes -----
//
// ORDER IS THE FLOW. These run against one fixture on one server and each
// inherits the last one's state, so the kachinuki encounter is scored,
// completed, reopened and re-ended down the list.

export const recipes = [
  {
    // The individual board mid-fight: one ippon each side, the match running,
    // the clear hint under the slots.
    name: 'mobile-score-editor',
    family: 'editors',
    // 1181, not 1180: the backdrop centres the 560px modal, so an even
    // viewport puts it on a whole pixel and the crop comes out 560 wide
    // against the committed 561. One pixel of viewport moves the modal half a
    // pixel and changes nothing else.
    viewport: { width: 1181, height: 820 },
    capture: { selector: EDITOR },
    auth: 'admin',
    drive: async ({ page, base, fixture }) => {
      await openScoreEditorRow(page, base, fixture.ind.a, fixture.ind.b);
      await startMatch(page);
      await ensureOneIpponEachSide(page);
    },
  },
  {
    // The same fight in overtime: the encho row expanded at x2, which the
    // meta line under the title echoes as "(E) Overtime ×2".
    name: 'mobile-encho-overtime',
    family: 'editors',
    viewport: { width: 921, height: 892 },
    capture: 'viewport',
    auth: 'admin',
    drive: async ({ page, base, fixture }) => {
      await openScoreEditorRow(page, base, fixture.ind.a, fixture.ind.b);
      await startMatch(page);
      await ensureOneIpponEachSide(page);
      await setEncho(page, 2);
    },
  },
  {
    // The encounter two bouts in: bout 2 recorded, so the server appended
    // bout 3, still unscored. That is the state both captions describe: the
    // "× Remove this bout" undo appears only on a bout with no score yet, and
    // the footer explains what Record bout and End match will do. It runs
    // BEFORE kachinuki-correct-bout, which carries the same encounter past
    // this point, so a family run and a NAME= run take the same picture.
    name: 'kachinuki-scoring-buttons',
    family: 'editors',
    viewport: { width: 520, height: 1250 },
    capture: { selector: EDITOR },
    auth: 'admin',
    drive: async ({ page, base, fixture }) => {
      await openScoreEditorRow(page, base, fixture.teams.a, fixture.teams.b);
      await startMatch(page);
      while (await fought(page) < 2) {
        await scoreCurrentBout(page);
        await recordBout(page);
      }
      if (await fought(page) !== 2) {
        throw new Error(`expected exactly two recorded bouts, found ${await fought(page)}`);
      }
      await collapseDoneBouts(page);
    },
    assert: async ({ api, dataDir }) => {
      await assertLineupIds(api, TEAMS);
      assertBoutPoints(dataDir, TEAMS);
    },
  },
  {
    // Kachinuki mid-encounter, carried on from kachinuki-scoring-buttons, with
    // a fought bout opened for correction. The
    // MIDDLE of three recorded bouts is the one reopened, so a read-only row
    // sits above it AND below it. That is what the caption on
    // team-tournaments.md describes, and what the paragraph above it needs to
    // be legible: it explains that the triangle "points right when the bout is
    // collapsed and down when it is open", which an image containing only an
    // open bout cannot show. Reopening the FIRST bout, as this did, left no
    // collapsed row in shot at all.
    name: 'kachinuki-correct-bout',
    family: 'editors',
    viewport: { width: 520, height: 1700 },
    capture: { selector: EDITOR },
    auth: 'admin',
    drive: async ({ page, base, fixture }) => {
      await openScoreEditorRow(page, base, fixture.teams.a, fixture.teams.b);
      await startMatch(page);
      while (await fought(page) < 3) {
        await scoreCurrentBout(page);
        await recordBout(page);
      }
      if (await fought(page) !== 3) {
        throw new Error(`expected exactly three recorded bouts, found ${await fought(page)}`);
      }
      await scoreCurrentBout(page);
      // A recorded bout collapses to a read-only row; clicking it reopens it
      // for correction (the `kachinuki-done-bout-` row in admin_scoring_team_labels.jsx). Bout index 1 is the
      // middle of the three, so bouts 0 and 2 stay collapsed either side of it.
      await page.locator('[data-testid="kachinuki-done-bout-1"]').click();
      await page.waitForTimeout(500);
    },
    assert: async ({ api, dataDir }) => {
      await assertLineupIds(api, TEAMS);
      assertBoutPoints(dataDir, TEAMS);
    },
  },
  {
    // A knockout can't end level, so a tied bout offers Encho instead of End
    // match - the footer says so and End match is disabled.
    name: 'kachinuki-knockout-tie-encho',
    family: 'editors',
    viewport: { width: 520, height: 1250 },
    capture: { selector: EDITOR },
    auth: 'admin',
    drive: async ({ page, base, fixture }) => {
      await openScoreEditorRow(page, base, fixture.ko.a, fixture.ko.b);
      await startMatch(page);
      // admin_scoring_team_bout_row.jsx, `scoring-modal-tie-button` - the bout's own "Tie (hikiwake)" toggle.
      const tie = page.locator('[data-testid="scoring-modal-tie-button"]').first();
      if ((await tie.getAttribute('class') || '').indexOf('btn--primary') === -1) {
        await tie.click();
        await page.waitForTimeout(900);
      }
    },
  },
  {
    // The finished encounter, opened again from a completed row: the summary
    // band carries the verdict and the footer offers Reopen match.
    name: 'kachinuki-reopen',
    family: 'editors',
    viewport: { width: 800, height: 1100 },
    capture: { selector: EDITOR },
    auth: 'admin',
    drive: async ({ page, base, fixture }) => {
      await openScoreEditorRow(page, base, fixture.teams.a, fixture.teams.b);
      if (await page.locator('[data-testid="kachinuki-end-match-button"]').count()) {
        await endMatchTwice(page);
        await page.waitForTimeout(800);
        await openScoreEditorRow(page, base, fixture.teams.a, fixture.teams.b);
      }
      await page.locator('[data-testid="kachinuki-reopen-button"]').waitFor({ state: 'visible', timeout: 15000 });
    },
  },
  {
    // The court console after a court has run dry: every match in the queue is
    // complete and each offers Correct.
    //
    // This gets its OWN family rather than riding the demo tournament. The
    // console is cross-competition (admin_shiaijo.jsx: "All competitions that
    // have at least one match on this court"), every demo category is created
    // on courts A and B, and lib/seed.mjs now deliberately leaves the Teams
    // category mid-run - so court A there shows a live UP NEXT queue with
    // Start match, which is the opposite of this shot's subject. It did
    // exactly that, and only the size check ran, so it passed.
    name: 'console-correct-completed',
    family: 'driedCourt',
    viewport: { width: 1180, height: 820 },
    capture: 'viewport',
    auth: 'admin',
    route: '/admin/shiaijo/A',
    waitFor: 'text=Shiaijo A',
    drive: async ({ page }) => {
      await courtConsoleRuns(page);
      await page.waitForTimeout(800);
    },
    // The subject is the ABSENCE of pending work. Assert it: a court with
    // anything left to play offers "Start match", and this shot must not.
    assert: async ({ page }) => {
      const pending = await page.locator('button', { hasText: /^Start match$/ }).count();
      if (pending) {
        throw new Error(`court A still offers "Start match" (${pending}x), so it has not run ` +
          'dry and this capture would show a live queue instead of completed matches');
      }
      const correct = await page.locator('button', { hasText: /^Correct$/ }).count();
      if (!correct) {
        throw new Error('court A shows no "Correct" button, so there are no completed ' +
          'matches to photograph');
      }
    },
  },
  {
    // The court console on a shiaijo another tablet runs: the slate View only
    // bar naming it, with Take control, over a queue whose controls are greyed
    // out with the reason beside them.
    name: 'console-run-from-another-device',
    family: 'otherDeviceCourt',
    viewport: { width: 1180, height: 820 },
    capture: 'viewport',
    auth: 'admin',
    route: '/admin/shiaijo/A',
    waitFor: 'text=Shiaijo A',
    drive: async ({ page }) => {
      await page.locator('[data-testid="court-control"][data-state="other"]')
        .waitFor({ state: 'visible', timeout: 15000 });
      await page.waitForTimeout(800);
    },
    assert: async ({ page }) => {
      const bar = page.locator('[data-testid="court-control"]');
      const text = await bar.innerText();
      if (!/^View only\b/.test(text) || !/ runs shiaijo A\./.test(text) || !/Take control/.test(text)) {
        throw new Error(`the control bar reads "${text}", not the other-device bar with Take control`);
      }
    },
  },
];
