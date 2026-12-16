// Boot every public surface (bc-slim FR1, P1.3): the release check that the
// viewer bundle, the one every public page runs, carries every screen a
// spectator or a competitor can open, and not the operator's.
//
// The front end ships as two bundles (make frontend/build): the viewer's on
// every page outside /admin, the operator's, which holds the viewer code too,
// under /admin. This journey runs on a spectator's phone and opens each public
// page with a FULL page load: the home, the schedule, the results and the
// glossary, the lobby display, one court's display and its streaming overlay,
// a competition's Overview, Pools and Bracket, and the home's watchlist. Then,
// on a SELF-RUN tournament, a competitor opens a match card and the public
// score sheet from the schedule. Each page must show its own screen, load
// exactly once, fetch the viewer bundle and never the operator one, and say
// nothing wrong (no console error, no uncaught error, no /dist or /api answer
// of 400 or more). The public pages are never signed in.
//
// The operator's pages are boot-every-surface.spec.mjs; a stale tab's one
// reload is stale-build-reload.spec.mjs.
import { test, expect } from '../fixtures/test.mjs';
import { BOOT_ROSTER, SETTLE_MS, watch, boots as bootsOn } from '../fixtures/boot.mjs';
import { OPERATOR_DEVICE } from '../fixtures/devices.mjs';
import { settled } from '../fixtures/pace.mjs';
import { createTournament } from '../fixtures/setup.mjs';
import { generateDraw, pasteRoster } from '../fixtures/competition.mjs';
import { createCompetition } from '../fixtures/wizard.mjs';
import { competitionTab, openMatchList, pickerOption, scheduleRows, tvBoard, watchHero, watchInput } from '../fixtures/public.mjs';
import {
  SELF_RUN_MODE, matchCard, publicEditor, reportResultButton,
} from '../fixtures/self-run.mjs';

const CUP = 'Boot Public Cup';
const boots = (page, url, ready, { attached = false } = {}) => bootsOn(page, url, ready, { bundle: 'bundle_viewer', attached });

test.describe('boot every public surface', () => {
  let opCtx;
  let compId;

  // The organiser's iPad seeds a self-run tournament through the interface:
  // one competition, drawn but not started, so every public page has matches
  // to show and a competitor can report a result on the first of them.
  test.beforeAll(async ({ browser, serverForFile }, testInfo) => {
    const server = await serverForFile(testInfo.file);
    opCtx = await browser.newContext({ ...OPERATOR_DEVICE, baseURL: server.base });
    const op = await opCtx.newPage();
    await createTournament(op, { name: CUP, courts: 2, mode: SELF_RUN_MODE });
    compId = await createCompetition(op, {
      name: 'Boot Open', kind: 'individual', format: 'mixed', courts: ['A', 'B'], numberPrefix: 'B',
    });
    await pasteRoster(op, compId, BOOT_ROSTER);
    await generateDraw(op, compId);
  });

  test.afterAll(async () => {
    await opCtx?.close();
  });

  test('every public page boots on the viewer bundle', async ({ page }) => {
    await test.step('the home, the schedule, the results and the glossary', async () => {
      await boots(page, '/', (p) => p.locator('.viewer__title').filter({ hasText: CUP }));
      await boots(page, '/schedule', (p) => p.locator('.pubcal-list').first());
      await boots(page, '/results', (p) => p.locator('.viewer__body'));
      await boots(page, '/glossary', (p) => p.locator('.viewer__body'));
    });

    await test.step('the lobby display, one court\'s display and its streaming overlay', async () => {
      await boots(page, '/display?court=all', (p) => p.getByTestId('lobby-root'));
      await boots(page, '/display?court=A', (p) => tvBoard(p).filter({ hasText: 'Shiaijo A' }));
      await boots(page, '/display?court=A&overlay=1', (p) => p.getByTestId('streaming-overlay-root'), { attached: true });
    });

    await test.step('a competition\'s Overview, Pools and Bracket, each opened by its own address', async () => {
      const base = `/competition/${encodeURIComponent(compId)}`;
      await boots(page, base, (p) => [p.locator('.viewer__title').filter({ hasText: 'Boot Open' }), competitionTab(p, 'Overview')]);
      await boots(page, `${base}/pools`, (p) => [competitionTab(p, 'Pools'), p.locator('button.pool-match-numbered-row').first()]);
      await boots(page, `${base}/bracket`, (p) => [competitionTab(p, 'Bracket'), p.locator('button.bc-match').first()]);
    });

    // The rest happens inside one page: a tap changes the screen and never the
    // document, so these steps hold the page to ONE load in all.
    const inPage = watch(page);
    try {
      await test.step('the home, then a competition and its tabs by tapping', async () => {
        await page.goto('/');
        await page.locator('.vlist-item--comp', { hasText: 'Boot Open' }).tap();
        await expect(page).toHaveURL(new RegExp(`/competition/${encodeURIComponent(compId)}$`));
        for (const tab of ['Pools', 'Bracket', 'Overview']) {
          await competitionTab(page, tab).tap();
          await expect(competitionTab(page, tab)).toHaveClass(/is-active/);
        }
      });

      await test.step('the watchlist follows a competitor on the home', async () => {
        await page.goto('/');
        await watchInput(page).fill('akira');
        await pickerOption(page, 'Akira Tanaka').first().tap();
        await expect(watchHero(page)).toContainText('Akira Tanaka');
      });

      await test.step('the schedule opens a match card and a competitor\'s public score sheet', async () => {
        await openMatchList(page);
        await scheduleRows(page).first().tap();
        // The card ignores a tap inside the bounce window of its opening.
        await settled(matchCard(page));
        await reportResultButton(page).tap();
        await expect(publicEditor(page), 'the self-run score sheet opens for a competitor').toBeVisible();
        await page.waitForTimeout(SETTLE_MS);
      });
    } finally {
      inPage.stop();
    }
    // Three page loads: each `page.goto` above; the taps added none.
    expect(inPage.problems, 'the in-page steps logged nothing wrong').toEqual([]);
    expect(inPage.loads, 'only the three goto calls loaded a document: the taps loaded none').toBe(3);
    expect(inPage.bundles, 'every one of those loads ran the viewer bundle').toEqual(['bundle_viewer', 'bundle_viewer', 'bundle_viewer']);
  });
});
