// The court console's keyboard shortcuts, on a computer with a mouse and keys.
//
// N and P move a highlight along the queue, C calls the highlighted match to
// court and R starts it (admin_shiaijo_keys.jsx). The operator scores with the
// mouse and moves on with the keys, so the journey does what goes wrong there:
// keys pressed with a match running, with a button still selected after a click,
// inside a question, while typing a reason, held down, and with Ctrl or Cmd.
//
//   1. nothing runs: the highlight walks the queue and stops at its ends, C calls
//      the highlighted match once, R starts it without a question
//   2. a match runs with a point on it: N, P and C leave the score editor alone,
//      and R asks before it sends that match back
//   3. the keys are quiet while a button is selected, a question is open or a
//      reason is being typed
//   4. a tablet that only watches shiaijo A: N and P move its own highlight, C and R
//      do nothing
//
// The device under test is NOT one of the harness's two (fixtures/devices.mjs):
// the shortcuts are drawn for a fine pointer, so it opens a desktop context of
// its own and clicks. The project's iPad seeds the tournament, then watches.
import { test, expect, isCoarse } from '../fixtures/test.mjs';
import { decisionButton, decisionPrompt } from '../fixtures/individual.mjs';
import { settled as layerSettled } from '../fixtures/pace.mjs';
import { filledSlots, ipponButton, settled } from '../fixtures/scoring.mjs';
import { createTournament, login } from '../fixtures/setup.mjs';
import { seedCompetitions } from '../fixtures/shared-court.mjs';
import {
  UP_NEXT, WAITING_ROWS, calledMark, callRequests, courtIdle, editorIdentity, inlineEditor, keyTarget, openShiaijo,
  queuePlace, shortcutHint, sides, startAsk, upNextCard,
} from '../fixtures/shiaijo.mjs';
import { journeyShots } from '../fixtures/shots.mjs';

// A new context inherits the project's options, touch included, so both are off here.
const DESKTOP = { viewport: { width: 1280, height: 900 }, hasTouch: false, isMobile: false };
const ROSTER = [
  ['Akira Tanaka', 'Gyokusen'], ['Ben Carter', 'Thames'], ['Chie Mori', 'Musashi'],
  ['Dan Evans', 'Seishinkan'], ['Eri Kato', 'Gyokusen'], ['Finn Hale', 'Thames'],
  ['Goro Abe', 'Musashi'], ['Hana Ito', 'Seishinkan'],
];
const KEYS_OFF = 'Keys are off while a button or field is selected. Click an empty part of the page to use them.';

test('N, P, C and R run the queue from the keyboard, and never the score', async ({ page: tablet, browser, baseURL }) => {
  const shot = journeyShots('console-shortcuts');
  await test.step('seed a started competition through the interface', async () => {
    await createTournament(tablet, { name: 'Shortcut Cup', courts: 1 });
    await seedCompetitions(tablet, [{
      key: 'individual', roster: ROSTER,
      opts: { name: 'Men Individual', kind: 'individual', format: 'mixed', courts: ['A'], numberPrefix: 'S' },
    }]);
  });

  const desk = await browser.newContext({ ...DESKTOP, baseURL });
  try {
    const page = await desk.newPage();
    await login(page);
    expect(await isCoarse(page), 'the desk has a mouse').toBe(false);
    expect((await openShiaijo(page, 'A')).state).toBe('holds');
    const sent = callRequests(desk);

    // The queue in the order it is drawn: the Next card, then Upcoming.
    const queue = async (p = page) => {
      const places = p.locator(`${UP_NEXT}, ${WAITING_ROWS}`);
      return Promise.all(Array.from({ length: await places.count() }, (_, i) => sides(places.nth(i))));
    };
    const highlighted = async (pair, message, p = page) => {
      await expect(keyTarget(p), message).toHaveCount(1);
      await expect.poll(() => sides(keyTarget(p)), { message }).toEqual(pair);
    };
    // Which match the editor holds and the marks Shiro has in it.
    const board = async () => ({ match: (await editorIdentity(page)).key, shiro: await filledSlots(page, 'shiro').count() });
    // A place on the page that is no button, link or field.
    const clickEmptyPart = () => page.locator('.shiaijo-officiating__name').first().click();
    const press = (key) => page.keyboard.press(key);

    await test.step('the highlight starts on Next, walks the queue and stops at its ends', async () => {
      const list = await queue();
      expect(list.length, 'enough matches wait to walk along').toBeGreaterThan(3);
      await highlighted(list[0], 'the highlight starts on the Next card');
      await expect(shortcutHint(page)).toHaveText(/next\/previous match;.*call;.*start/);
      await shot(page, 'highlight-on-next');
      await press('p');
      await highlighted(list[0], 'P at the first match stays there');
      await press('n');
      await highlighted(list[1], 'N moves to the first Upcoming row');
      await press('N');
      await highlighted(list[2], 'a capital N does the same');
      await press('p');
      await highlighted(list[1], 'P goes back');
      for (let i = 0; i < list.length + 2; i += 1) await press('n');
      await highlighted(list[list.length - 1], 'N stops at the last match');
      await expect(keyTarget(page), 'which is scrolled into view').toBeInViewport();
      for (let i = 0; i < list.length + 2; i += 1) await press('p');
      await highlighted(list[0], 'and P at the first');
    });

    await test.step('C calls the highlighted match once, held down or not, and never with Ctrl or Cmd', async () => {
      const [next, second] = await queue();
      await press('n');
      await highlighted(second, 'the second match is highlighted');
      await press('Control+c');
      await press('Meta+c');
      await press('Alt+c');
      await expect(calledMark(page), 'copying the page calls nobody').toHaveCount(0);
      await page.keyboard.down('c');
      await page.keyboard.down('c'); // the key repeating
      await page.keyboard.down('c');
      await page.keyboard.up('c');
      await expect(calledMark(queuePlace(page, second))).toHaveText('Called');
      await settled(page);
      expect(sent.announced, 'one announcement').toHaveLength(1);
      expect(sent.marked, 'one mark').toHaveLength(1);
      expect(sent.unmarked).toHaveLength(0);
      await expect(calledMark(queuePlace(page, next)), 'the Next match was not called').toHaveCount(0);
      await shot(page, 'called-from-the-keyboard');
    });

    let running;
    await test.step('R with nothing running starts the highlighted match and asks nothing', async () => {
      const [, second] = await queue();
      await highlighted(second, 'the called match is still highlighted');
      await expect(courtIdle(page)).toBeVisible();
      await press('r');
      await expect(inlineEditor(page).locator('.sb-side--shiro')).toContainText(second.shiro);
      await expect(inlineEditor(page).locator('.sb-side--aka')).toContainText(second.aka);
      await expect(startAsk(page)).toHaveCount(0);
      await settled(page);
      await expect(calledMark(page), 'the start ends the call').toHaveCount(0);
      running = second;
      await highlighted((await queue())[0], 'the highlight goes back to Next once its match has started');
    });

    await test.step('a point is scored with the mouse: the button keeps the focus, so the keys are off and say so', async () => {
      await ipponButton(page, 'shiro', 'M').click();
      await expect(filledSlots(page, 'shiro')).toHaveCount(1);
      await expect(shortcutHint(page)).toHaveText(KEYS_OFF);
      const before = await board();
      const [next] = await queue();
      for (const key of ['n', 'c', 'r']) await press(key);
      await expect(startAsk(page)).toHaveCount(0);
      await expect(calledMark(page)).toHaveCount(0);
      await highlighted(next, 'the highlight did not move');
      expect(await board()).toEqual(before);
      await shot(page, 'keys-off');
      await clickEmptyPart();
      await expect(shortcutHint(page)).toHaveText(/next\/previous match/);
    });

    await test.step('N, P and C beside a running match change neither the match in the editor nor its score', async () => {
      const before = await board();
      const list = await queue();
      await press('n');
      await highlighted(list[1], 'N moves the highlight');
      await press('c');
      await expect(calledMark(queuePlace(page, list[1]))).toBeVisible();
      await press('p');
      await highlighted(list[0], 'P moves it back');
      expect(await board(), 'the editor still holds the running match and its point').toEqual(before);
      await shot(page, 'beside-a-running-match');
    });

    await test.step('R with a match running asks, naming both; Keep it running and Escape change nothing', async () => {
      const before = await board();
      const list = await queue();
      await press('r');
      const ask = startAsk(page);
      await expect(ask).toBeVisible();
      const heading = ask.getByRole('heading');
      for (const name of [list[0].shiro, list[0].aka]) await expect(heading, 'the title names the match to start').toContainText(name);
      for (const name of [running.shiro, running.aka]) await expect(ask, 'the question names the running match').toContainText(name);
      await expect(ask).toContainText('Send it back to the queue');
      await shot(page, 'start-question');
      // The question is open, so the keys are quiet: R does not answer it.
      for (const key of ['r', 'n', 'c']) await press(key);
      await expect(ask).toBeVisible();
      await expect(shortcutHint(page)).toHaveCount(0);
      await layerSettled(ask);
      await ask.getByRole('button', { name: 'Keep it running' }).click();
      await expect(ask).toHaveCount(0);
      expect(await board()).toEqual(before);
      expect(await queue(), 'the queue is as it was').toEqual(list);
      await highlighted(list[0], 'the highlight too');

      await clickEmptyPart();
      await press('r');
      await expect(ask).toBeVisible();
      await press('Escape');
      await expect(ask).toHaveCount(0);
      expect(await board()).toEqual(before);
      expect(await queue()).toEqual(list);
    });

    await test.step('Send back and start: the running match waits again with its point, and starts again with it', async () => {
      const [next] = await queue();
      await clickEmptyPart();
      await press('r');
      await layerSettled(startAsk(page));
      await startAsk(page).getByRole('button', { name: 'Send back and start' }).click();
      await expect(inlineEditor(page).locator('.sb-side--shiro')).toContainText(next.shiro);
      await expect(inlineEditor(page).locator('.sb-side--aka')).toContainText(next.aka);
      await expect(filledSlots(page, 'shiro'), 'the match now running has no point').toHaveCount(0);
      await expect(queuePlace(page, running), 'the other one waits in the queue').toHaveCount(1);
      await settled(page);

      // Walk to it and start it again.
      await clickEmptyPart();
      const at = (await queue()).findIndex((p) => p.shiro === running.shiro && p.aka === running.aka);
      for (let i = 0; i < at; i += 1) await press('n');
      await highlighted(running, 'the match sent back is highlighted');
      await press('r');
      await layerSettled(startAsk(page));
      await startAsk(page).getByRole('button', { name: 'Send back and start' }).click();
      await expect(inlineEditor(page).locator('.sb-side--shiro')).toContainText(running.shiro);
      await expect(inlineEditor(page).locator('.sb-side--aka')).toContainText(running.aka);
      await expect(filledSlots(page, 'shiro'), 'it carries on from its point').toHaveCount(1);
      await settled(page);
      await shot(page, 'started-again-with-its-point');
    });

    await test.step('a reason typed in the withdrawal question is text, never a shortcut', async () => {
      const list = await queue();
      const before = await board();
      const called = await calledMark(page).count();
      await decisionButton(page, 'kiken-injury').click();
      const prompt = decisionPrompt(page);
      await expect(prompt).toBeVisible();
      const reason = prompt.getByTestId('decision-reason');
      await reason.click();
      await page.keyboard.type('cannot run, crampons');
      await expect(reason).toHaveValue('cannot run, crampons');
      await expect(startAsk(page)).toHaveCount(0);
      await expect(calledMark(page)).toHaveCount(called);
      expect(await queue()).toEqual(list);
      await shot(page, 'typing-a-reason');
      await prompt.getByRole('button', { name: 'Cancel' }).click();
      await expect(prompt).toHaveCount(0);
      expect(await board()).toEqual(before);
    });

    await test.step('a tablet that only watches: N and P move its own highlight, C and R do nothing', async () => {
      const list = await queue();
      const before = await board();
      expect((await openShiaijo(tablet, 'A', { take: false })).state).toBe('other');
      const wire = callRequests(tablet.context());
      await expect(queuePlace(tablet, list[0])).toHaveCount(1);
      await expect(keyTarget(tablet), 'a touch screen shows no highlight until a key is used').toHaveCount(0);
      await expect(shortcutHint(tablet), 'and never lists the keys').toBeHidden();
      await tablet.keyboard.press('n');
      await highlighted(list[1], 'N shows it, one match on', tablet);
      await tablet.keyboard.press('p');
      await highlighted(list[0], 'P moves it back', tablet);
      await tablet.keyboard.press('c');
      await tablet.keyboard.press('r');
      await expect(startAsk(tablet)).toHaveCount(0);
      await settled(tablet);
      expect(wire, 'nothing was sent').toEqual({ announced: [], marked: [], unmarked: [], withdrawn: [] });
      expect(await board(), 'the match runs on').toEqual(before);
      await highlighted((await queue())[0], 'and the desk keeps its own highlight');
      await expect(upNextCard(page)).toBeVisible();
      await shot(tablet, 'watching-tablet');
    });
  } finally {
    await desk.close();
  }
});
