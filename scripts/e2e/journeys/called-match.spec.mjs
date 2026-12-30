// A match called to court, on every screen that shows it.
//
// The operator taps Call to court and the match is CALLED: the mark is stored on
// the match, not kept by the console that called it, so every screen shows it
// until the match starts, moves or has its call undone. The screens here are the
// venue's: two operator tablets on shiaijo A (one runs it, one watches), the TV
// board of A (a pool) and of B (a team match that fills the board), the lobby
// screen, and a spectator's phone on the home page and on the Schedule page.
//
//   1. a double tap on Call to court calls ONCE, and every screen shows it
//   2. the call outlives a dismissed banner, a reload and a server restart
//   3. another console undoes it: it goes from every screen
//   4. a call made offline shows on its own console at once, on the others once
//      the link is back
//   5. a called team match fills the TV board of B with the mark on its top line
//   6. starting a called match ends the call everywhere
//   7. a match called while another runs, then started by Finish + Start Next, all
//      offline: the call and the start arrive in that order, and nothing stays
//      called
//
// The TV board never writes the word on a listed match: its row is boxed
// (.tvd-called). Every other screen writes Called.
//
// Serial, one set of devices opened once and never reloaded unless a test says
// so: a screen that changes did so by itself.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect, serverOptionsFor } from '../fixtures/test.mjs';
import { BIN } from '../../screenshots/lib/server.mjs';
import { auditLog } from '../fixtures/audit.mjs';
import { doubleTap } from '../fixtures/clumsy.mjs';
import { controlState, takeControl } from '../fixtures/court-control.mjs';
import { OPERATOR_DEVICE, PUBLIC_DEVICE } from '../fixtures/devices.mjs';
import { homeNowRow, openMatchList, openTvBoard, scheduleRow, showMatchList, tvBoard } from '../fixtures/public.mjs';
import { armFinish, awardIppon, settled, unsentCount } from '../fixtures/scoring.mjs';
import { createTournament, login } from '../fixtures/setup.mjs';
import { markPage, pageMark, seedCompetitions } from '../fixtures/shared-court.mjs';
import {
  callButton, calledMark, callLabel, callRequests, inlineEditor, openShiaijo, queuePlace, sides, startUpNext, undoCallButton,
  upNextCard, waitingRows,
} from '../fixtures/shiaijo.mjs';
import { journeyShots } from '../fixtures/shots.mjs';
import { startUpNextTeam } from '../fixtures/team.mjs';

const JOURNEY = 'called-match';
const HALL_SCREEN = { width: 1280, height: 720 };
const ROSTER = [
  ['Akira Tanaka', 'Gyokusen'], ['Ben Carter', 'Thames'], ['Chie Mori', 'Musashi'],
  ['Dan Evans', 'Seishinkan'], ['Eri Kato', 'Gyokusen'], ['Finn Hale', 'Thames'],
  ['Goro Abe', 'Musashi'], ['Hana Ito', 'Seishinkan'],
];
const TEAMS = [['Team Ume', 'Kita Dojo'], ['Team Sakura', 'Minami Dojo']];

// ---------------------------------------------------------- the restart --
//
// The harness's stop() also removes the folder it made, so this file's server
// runs on a folder of its own, which outlives the stop, and the restart starts
// the same program on the same port over it: every open page finds its server
// again, as it does when the organiser's computer comes back.
let dataDir = null;
let restarted = null; // the child process that took over
const dropRestarted = () => {
  if (restarted && restarted.exitCode === null && restarted.signalCode === null) restarted.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
};
serverOptionsFor(fileURLToPath(import.meta.url), () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-called-'));
  process.on('exit', dropRestarted);
  return { env: { TOURNAMENT_DATA_DIR: dataDir } };
});

async function restartServer(server) {
  await server.stop();
  restarted = spawn(BIN, ['mobile-app'], {
    env: { ...process.env, PORT: new URL(server.base).port, TOURNAMENT_DATA_DIR: dataDir, NO_UPDATE_CHECK: '1' },
    stdio: 'ignore',
  });
  await expect.poll(async () => {
    expect(restarted.exitCode, 'the restarted server is still running').toBeNull();
    return fetch(`${server.base}/health`).then((r) => r.ok, () => false);
  }, { message: 'the server answers again after the restart' }).toBe(true);
}

test.describe.configure({ mode: 'serial' });

test.describe('a match called to court', () => {
  let shot;
  const audit = auditLog(JOURNEY);
  let base;
  const ids = {};
  const contexts = {};
  // The pages, by what they are: `first` and `second` are the two tablets.
  const at = {};
  let sent; // what the first tablet puts on the wire

  // The match `pair` on each screen, and what says it is called there.
  const onTv = (pair) => tvBoard(at.tvA).locator('.tvd-called').filter({ hasText: pair.shiro }).filter({ hasText: pair.aka });
  const onLobby = (pair) => at.lobby.locator('.lobby-cell').filter({ hasText: pair.shiro }).filter({ hasText: pair.aka });
  const onHome = (pair) => homeNowRow(at.home).filter({ hasText: pair.shiro }).filter({ hasText: pair.aka });
  const places = (pair) => ({
    'the first tablet': queuePlace(at.first, pair),
    'the second tablet': queuePlace(at.second, pair),
    'the lobby screen': onLobby(pair),
    'the home page': onHome(pair),
    'the Schedule page': scheduleRow(at.schedule, pair),
  });

  // Every screen shows `pair` as called.
  async function shownCalled(pair) {
    for (const [where, place] of Object.entries(places(pair))) {
      await expect(calledMark(place.first()), `${where} shows ${pair.shiro} and ${pair.aka} as called`).toHaveText('Called');
    }
    await expect(onTv(pair).first(), 'the TV board boxes the called match').toBeVisible();
    await expect(calledMark(at.tvA), 'and does not write the word on a listed match').toHaveCount(0);
  }

  // No screen of shiaijo A shows any match as called.
  const SCREENS_OF_A = ['first', 'second', 'lobby', 'home', 'schedule', 'tvA'];
  async function nothingCalled(screens = SCREENS_OF_A) {
    for (const name of screens) await expect(calledMark(at[name]), `no match is called on ${name}`).toHaveCount(0);
    if (screens.includes('tvA')) await expect(at.tvA.locator('.tvd-called'), 'nothing is boxed on the TV board').toHaveCount(0);
  }

  // The banner every public page shows for a call.
  const banner = (page, pair) => page.locator('.announcement-banner').filter({ hasText: `Now calling ${pair.shiro} and ${pair.aka} to Shiaijo A.` });

  test.beforeAll(async ({ browser, serverForFile }, testInfo) => {
    test.setTimeout(300_000);
    shot = journeyShots(JOURNEY);
    base = (await serverForFile(testInfo.file)).base;
    const device = async (key, options) => {
      contexts[key] = await browser.newContext({ ...options, baseURL: base });
      return contexts[key].newPage();
    };
    at.first = await device('first', OPERATOR_DEVICE);
    await createTournament(at.first, { name: 'Called Cup', courts: 2 });
    Object.assign(ids, (await seedCompetitions(at.first, [
      { key: 'individual', opts: { name: 'Men Individual', kind: 'individual', format: 'mixed', courts: ['A'], numberPrefix: 'C' }, roster: ROSTER },
      { key: 'team', opts: { name: 'Team Open', kind: 'team', format: 'knockout', teamSize: 3, teamMatchType: 'fixed', courts: ['B'], numberPrefix: 'T' }, roster: TEAMS },
    ])).ids);
    sent = callRequests(contexts.first);

    at.second = await device('second', OPERATOR_DEVICE);
    await login(at.second);
    at.tvA = await device('hall', { viewport: HALL_SCREEN });
    at.tvB = await contexts.hall.newPage();
    at.lobby = await contexts.hall.newPage();
    at.home = await device('phone', PUBLIC_DEVICE);
    at.schedule = await contexts.phone.newPage();

    expect((await openShiaijo(at.first, 'A')).state, 'the first tablet runs shiaijo A').toBe('holds');
    expect((await openShiaijo(at.second, 'A', { take: false })).state, 'the second one watches').toBe('other');
    await openTvBoard(at.tvA, 'A');
    await openTvBoard(at.tvB, 'B');
    await at.lobby.goto('/display?court=all');
    await expect(at.lobby.getByTestId('lobby-root')).toBeVisible();
    await at.home.goto('/');
    await openMatchList(at.schedule);
  });

  test.afterAll(async () => {
    for (const ctx of Object.values(contexts)) await ctx.close();
    audit.flush();
    process.off('exit', dropRestarted);
    dropRestarted();
  });

  test('a double tap on Call to court calls once, and every screen shows it', async ({}, testInfo) => {
    const pair = await sides(upNextCard(at.first));
    // Each screen lists the match, and none calls it yet.
    for (const [where, place] of Object.entries(places(pair))) await expect(place.first(), `${where} lists the next match`).toBeVisible();
    await nothingCalled();
    await expect(callLabel(upNextCard(at.first))).toHaveText('Call to court');
    await expect(at.first.locator('.shiaijo-upnext')).toContainText('Call to court announces the match to spectators (optional).');
    for (const page of Object.values(at)) await markPage(page, testInfo.title);

    const tapped = await doubleTap(callButton(upNextCard(at.first)));
    // The second tap is the bounce of the first: it neither calls again nor
    // lands on Undo call, which now stands on the card.
    await expect(callLabel(upNextCard(at.first))).toHaveText('Call again');
    await expect(undoCallButton(upNextCard(at.first))).toBeVisible();
    await expect(at.first.locator('.shiaijo-upnext')).toContainText('Announced to spectators. Start the match when both are at the line.');
    await settled(at.first);
    audit.record({ variant: 'V2 doubleTap', action: 'Call to court', ...tapped, ...Object.fromEntries(Object.entries(sent).map(([k, v]) => [k, v.length])) });
    expect(sent.announced, 'one announcement').toHaveLength(1);
    expect(sent.marked, 'one mark').toHaveLength(1);
    expect(sent.unmarked, 'and no undo').toHaveLength(0);

    await shownCalled(pair);
    // The tablet that watches sees the call and cannot undo it.
    await expect(undoCallButton(queuePlace(at.second, pair))).toHaveCount(0);
    await expect(banner(at.home, pair)).toBeVisible();
    for (const [name, page] of Object.entries(at)) expect(await pageMark(page), `${name} was not reloaded`).toBe(testInfo.title);
    await shot(at.first, 'called-first-tablet');
    await shot(at.second, 'called-second-tablet');
    await shot(at.tvA, 'called-tv-board');
    await shot(at.lobby, 'called-lobby');
    await shot(at.home, 'called-home');
    await shot(at.schedule, 'called-schedule');
  });

  test('the call outlives a dismissed banner, a reload and a server restart', async ({ server }) => {
    const pair = await sides(upNextCard(at.first));
    await banner(at.home, pair).getByRole('button', { name: 'Dismiss announcement' }).tap();
    await expect(banner(at.home, pair)).toHaveCount(0);
    await expect(calledMark(onHome(pair).first()), 'dismissing the banner does not end the call').toBeVisible();

    await at.first.reload();
    await expect(calledMark(queuePlace(at.first, pair))).toBeVisible();
    await expect(callLabel(upNextCard(at.first))).toHaveText('Call again');
    await expect(undoCallButton(upNextCard(at.first))).toBeVisible();
    // This page no longer knows the announcement it made, so the card says what
    // is still true.
    await expect(at.first.locator('.shiaijo-upnext')).toContainText('Start the match when both are at the line. Call again if they have not come.');
    await shot(at.first, 'after-reload');

    // Every device loses the server for the length of the restart.
    for (const ctx of Object.values(contexts)) await ctx.setOffline(true);
    try {
      await restartServer(server);
    } finally {
      for (const ctx of Object.values(contexts)) await ctx.setOffline(false);
    }
    await shownCalled(pair);
    // And not because the pages were already open: each asks the new server.
    for (const page of [at.first, at.tvA, at.lobby, at.home, at.schedule]) await page.reload();
    await showMatchList(at.schedule); // the Schedule page opens on its calendar
    await shownCalled(pair);
    await expect.poll(() => controlState(at.first), { message: 'the first tablet still runs shiaijo A' }).toBe('holds');
    await shot(at.first, 'after-restart');
  });

  test('another console undoes the call: it goes from every screen, and can be made again', async () => {
    const pair = await sides(upNextCard(at.first));
    await takeControl(at.second);
    // The control moved, and Undo call with it.
    await expect(undoCallButton(queuePlace(at.first, pair))).toHaveCount(0);
    const undone = callRequests(contexts.second);
    await doubleTap(undoCallButton(upNextCard(at.second)));
    await expect(callLabel(upNextCard(at.second)), 'the bounce of Undo call does not call again').toHaveText('Call to court');
    await settled(at.second);
    expect(undone.unmarked, 'one undo').toHaveLength(1);
    expect(undone.withdrawn, 'one withdrawal, of the first tablet\'s announcement').toEqual(sent.announced);
    expect(undone.marked).toHaveLength(0);
    await nothingCalled();
    await shot(at.second, 'undone');

    await callButton(upNextCard(at.second)).tap();
    await shownCalled(pair);
    await expect(banner(at.home, pair)).toBeVisible();
    await undoCallButton(upNextCard(at.second)).tap();
    await nothingCalled();
    await expect(banner(at.home, pair), 'the announcement comes down with the call').toHaveCount(0);
  });

  test('a call made offline shows at once on its own console, and everywhere once the link is back', async () => {
    const pair = await sides(upNextCard(at.second));
    await contexts.second.setOffline(true);
    try {
      await callButton(upNextCard(at.second)).tap();
      await expect(calledMark(upNextCard(at.second))).toBeVisible();
      expect(await unsentCount(at.second), 'the announcement and the mark wait for the link').toBe(2);
      await shot(at.second, 'called-offline');
      await nothingCalled(['first', 'lobby', 'home', 'schedule', 'tvA']);
    } finally {
      await contexts.second.setOffline(false);
    }
    await settled(at.second);
    await shownCalled(pair);
    await expect(banner(at.home, pair)).toBeVisible();
  });

  test('a called team match fills the TV board with the mark on its top line', async () => {
    at.consoleB = await contexts.first.newPage();
    await openShiaijo(at.consoleB, 'B');
    const pair = await sides(upNextCard(at.consoleB));
    await expect(tvBoard(at.tvB)).toContainText(pair.shiro);
    await expect(calledMark(at.tvB)).toHaveCount(0);
    await callButton(upNextCard(at.consoleB)).tap();
    await expect(calledMark(at.tvB), 'one mark, on the line above the teams').toHaveCount(1);
    await expect(at.tvB.locator('.called-mark--tv')).toHaveText('Called');
    await expect(calledMark(onLobby(pair).first())).toBeVisible();
    await shot(at.tvB, 'team-called-tv-board');
    await startUpNextTeam(at.consoleB);
    await expect(calledMark(at.tvB), 'the mark goes as the match starts').toHaveCount(0);
    await expect(calledMark(onLobby(pair))).toHaveCount(0);
    await shot(at.tvB, 'team-running-tv-board');
  });

  test('starting a called match ends the call on every screen', async () => {
    const pair = await sides(upNextCard(at.second));
    await expect(calledMark(upNextCard(at.second)), 'still called since the link came back').toBeVisible();
    const started = callRequests(contexts.second);
    await startUpNext(at.second);
    await settled(at.second);
    await nothingCalled();
    await expect(banner(at.home, pair)).toHaveCount(0);
    await expect(onHome(pair).first(), 'the home page shows it running').toBeVisible();
    expect(started.unmarked, 'the start ends the call: no undo is sent').toHaveLength(0);
    await shot(at.second, 'started');
    await shot(at.tvA, 'started-tv-board');
  });

  test('called while another match runs, then started by Finish + Start Next, all offline', async () => {
    const running = await sides(inlineEditor(at.second));
    const next = await sides(upNextCard(at.second));
    await awardIppon(at.second, 'shiro', 'M');
    await contexts.second.setOffline(true);
    try {
      await callButton(upNextCard(at.second)).tap();
      await expect(calledMark(upNextCard(at.second))).toBeVisible();
      await (await armFinish(at.second)).tap();
      await expect(inlineEditor(at.second).locator('.sb-side--shiro')).toContainText(next.shiro);
      await expect(calledMark(at.second), 'the start took the call off its own console').toHaveCount(0);
    } finally {
      await contexts.second.setOffline(false);
    }
    await settled(at.second);
    // The link is back and everything has landed: the other screens show the
    // next match running, and never as called.
    await expect(queuePlace(at.first, next), 'the match left the queue of the watching tablet').toHaveCount(0);
    await expect(inlineEditor(at.first).locator('.sb-side--shiro')).toContainText(next.shiro);
    await nothingCalled();
    await expect(at.home.locator('.announcement-banner')).toHaveCount(0);
    await expect(waitingRows(at.first).filter({ hasText: running.shiro }).filter({ hasText: running.aka })).toHaveCount(0);
    await shot(at.first, 'finished-and-started-offline');
    await shot(at.tvA, 'next-running-tv-board');
  });
});
