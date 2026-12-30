// Two tabs of one browser share one stored outbox (the operator's console and a
// second tab of the same device), and only the tab that holds a base's lease
// sends it (web-mobile/js/base_sender_lease.jsx: Web Locks, which Chromium has,
// with a timed note in storage for a browser without them). The journey counts what the
// browser puts on the wire: a court call is ONE announce POST and ONE called PUT
// (the Called mark on the match), though a second tab of the device holds both
// writes too. The start itself ends the call, so no PUT follows it.
//
// The announcement's withdrawal is not one of those: EVERY court console that
// showed the match as called takes the announcement down once the match leaves the
// queue (admin_shiaijo_calls.jsx), so it cannot stay up because the console that
// called closed. The two tabs therefore send one DELETE each at most, both naming
// the one call; the later one finds it gone, which the app reads as done.
//
// The two tabs are ONE tablet (pages of one browser context share
// localStorage, where court_control.jsx keeps the tablet id), and one tab runs
// each shiaijo (FR9): the first tab to open shiaijo A shows the green bar and
// runs it; the second shows the slate "View only: another tab on this device" bar and is
// view only until Take control. The journey pins both bars, so the calls below come
// from the tab that runs the shiaijo.
import { test, expect } from '../fixtures/test.mjs';
import { createTournament } from '../fixtures/setup.mjs';
import { createCompetition } from '../fixtures/wizard.mjs';
import { generateDraw, pasteRoster, startCompetition } from '../fixtures/competition.mjs';
import {
  calledMark, callRequests, openShiaijo, startUpNext, undoCallButton, upNextCard,
} from '../fixtures/shiaijo.mjs';
import { settled } from '../fixtures/scoring.mjs';
import { HOLDS_TEXT, SAME_TABLET_TEXT, controlState, controlText } from '../fixtures/court-control.mjs';

const ROSTER = [
  ['Akira Tanaka', 'Gyokusen'], ['Ben Carter', 'Thames'], ['Chie Mori', 'Musashi'],
  ['Dan Evans', 'Seishinkan'], ['Eri Kato', 'Gyokusen'], ['Finn Hale', 'Thames'],
  ['Goro Abe', 'Musashi'], ['Hana Ito', 'Seishinkan'],
];

test('a court call is sent once with a second tab open, and the start withdraws it', async ({ page, context }) => {
  const sent = callRequests(context);

  let compId;
  await test.step('seed a started competition through the interface', async () => {
    await createTournament(page, { name: 'Two Tabs Cup', courts: 1 });
    compId = await createCompetition(page, {
      name: 'Men Individual', kind: 'individual', format: 'mixed', courts: ['A'], numberPrefix: 'T',
    });
    await pasteRoster(page, compId, ROSTER);
    await generateDraw(page, compId);
    await startCompetition(page, compId);
  });

  const second = await context.newPage();
  await test.step('open shiaijo A in both tabs: the first runs it, the second watches', async () => {
    expect((await openShiaijo(page, 'A')).state, 'the first tab takes the free shiaijo at once').toBe('holds');
    const opened = await openShiaijo(second, 'A', { take: false });
    expect(opened.state, 'the second tab does not take it by itself').toBe('other');
    await expect(upNextCard(second)).toBeVisible();
    expect(await controlText(page), 'the first tab shows the green bar').toBe(HOLDS_TEXT('A'));
    expect(await controlText(second), 'the second tab names another tab of this device').toMatch(SAME_TABLET_TEXT('A'));
    await expect(second.getByTestId('court-control').getByRole('button', { name: 'Take control' })).toBeVisible();
    // View only: the second tab's queue cannot call or start the match.
    await expect(upNextCard(second).getByRole('button', { name: 'Call to court' })).toBeDisabled();
    await expect(upNextCard(second).getByRole('button', { name: 'Start match' })).toBeDisabled();
  });

  await test.step('call the match to court from the first tab', async () => {
    await upNextCard(page).getByRole('button', { name: 'Call to court' }).click();
    await settled(page);
    await settled(second);
    expect(sent.announced, 'the court call is announced once').toHaveLength(1);
    expect(sent.marked, 'and marks the match once').toHaveLength(1);
    // Both tabs show the mark; only the tab that runs the shiaijo can undo it.
    await expect(calledMark(upNextCard(page))).toBeVisible();
    await expect(undoCallButton(upNextCard(page))).toBeVisible();
    await expect(calledMark(upNextCard(second))).toBeVisible();
    await expect(undoCallButton(upNextCard(second))).toHaveCount(0);
  });

  await test.step('start the match: the call is withdrawn', async () => {
    await startUpNext(page);
    await settled(page);
    await settled(second);
    await expect.poll(() => sent.withdrawn.length, { message: 'the call is withdrawn' }).toBeGreaterThan(0);
    expect(sent.announced, 'and no call was sent again').toHaveLength(1);
    expect(sent.marked, 'nor the mark').toHaveLength(1);
    expect(sent.unmarked, 'the start ends the call, so no undo is sent').toHaveLength(0);
    await expect(calledMark(page), 'no match is called in the first tab').toHaveCount(0);
    await expect(calledMark(second), 'nor in the second').toHaveCount(0);
    // Read last: both tabs have shown the start by now, so each has withdrawn.
    await settled(page);
    await settled(second);
    expect([...new Set(sent.withdrawn)], 'every withdrawal names the call that was made').toEqual(sent.announced);
    expect(sent.withdrawn.length, 'and no tab withdraws it twice').toBeLessThanOrEqual(2);
    // Neither tab's bar moved: the first still runs the shiaijo.
    expect(await controlState(page)).toBe('holds');
    expect(await controlState(second)).toBe('other');
  });
});
