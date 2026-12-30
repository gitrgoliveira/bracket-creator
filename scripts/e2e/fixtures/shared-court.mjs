// Two competitions on one shiaijo (bc-shcr) and a match moved between two
// courts (bc-mvsj): the seeding both journeys share, and the court console's
// cross-competition surfaces (the competition picker, the Next card's From
// line, the "Also waiting here" line, the "Another bout is running" alert, the
// done state) as one readable state.
//
// Seeding is UI-only, as every journey's is (README "Seeding goes through the
// interface"): the first-run form, the create wizard for EVERY competition
// before any roster is pasted (the realistic set-up order, and the one that
// decides each competition's default start time), then the roster paste box,
// Generate draw and Start for each. What the draw produced is read back from
// the Scores tab, never assumed.
import { expect } from '@playwright/test';
import { createCompetition } from './wizard.mjs';
import { generateDraw, pasteRoster, startCompetition } from './competition.mjs';
import { correctCompleted } from './individual.mjs';
import { EXPECT_TIMEOUT_MS, OPERATOR_DEVICE, PUBLIC_DEVICE } from './devices.mjs';
import { rendered, settled } from './pace.mjs';
import { ensureCoarse } from './pointer.mjs';
import { INLINE_EDITOR } from './scoring.mjs';
import { UP_NEXT, WAITING_ROWS, inlineEditor, sides, waitingRows } from './shiaijo.mjs';
import * as T from './team.mjs';

// A device of its own: an operator iPad (pointer verified coarse, as the
// `page` fixture does for the test's own page) or a spectator phone, on this
// file's server. Each is a separate browser context, so two of them are two
// devices: separate storage, separate event streams. The caller closes
// `page.context()`. `options` are context options of the caller's own, such as
// the timezoneId of a journey that runs in another time zone.
export async function operatorDevice(browser, base, options = {}) {
  const ctx = await browser.newContext({ ...OPERATOR_DEVICE, ...options, baseURL: base });
  const page = await ctx.newPage();
  await ensureCoarse(page);
  return page;
}
export async function publicDevice(browser, base, options = {}) {
  const ctx = await browser.newContext({ ...PUBLIC_DEVICE, ...options, baseURL: base });
  return ctx.newPage();
}

// A mark left on a page's window, read back later: still there means the page
// was never reloaded or navigated away in between.
export const markPage = (page, mark) => page.evaluate((m) => { window.__e2eMark = m; }, mark);
export const pageMark = (page) => page.evaluate(() => window.__e2eMark || null);

// What the create wizard offers before a competition is created: its default
// Start time (stacked after the latest planned end among the same-day
// competitions sharing a chosen shiaijo, admin_setup.jsx) and the hint under
// the shiaijo choice. Read on the wizard page itself, the one
// createCompetition then fills.
//
// The stacked default comes from GET /api/schedule/calendar, which the wizard
// reads whenever its date is set (it starts on the tournament's date): the
// start is the latest planned end among the same-day competitions sharing a
// chosen shiaijo, or 09:00 when there is none (calendarStackEnd). So the read
// does not guess from timing: the calendar response is awaited (registered
// before the page loads, so it cannot be missed), the page is given two
// animation frames to render the value the answer set, and the input is then
// read once two reads agree (a competitions refresh can re-read the calendar;
// the earlier request is aborted and the later one wins).
export async function wizardDefaults(page) {
  const isCalendar = (r) => new URL(r.url()).pathname === '/api/schedule/calendar';
  const answered = page.waitForResponse((r) => isCalendar(r.request()) && r.ok(), { timeout: EXPECT_TIMEOUT_MS });
  await page.goto('/admin/create-competition');
  await expect(page.getByRole('heading', { level: 1, name: 'Add competition' })).toBeVisible();
  const input = page.locator('#create-start-time');
  await expect(input).toBeVisible();
  const res = await answered;
  await res.finished();
  await rendered(page);
  let prev = null;
  await expect.poll(async () => {
    const v = await input.inputValue();
    const settled = v === prev;
    prev = v;
    return settled;
  }, { intervals: [100], timeout: 5_000 }).toBe(true);
  const hint = await page.locator('.field__hint', { hasText: 'Different competitions can share' }).first()
    .innerText().then((t) => t.trim(), () => null);
  return { startTime: await input.inputValue(), sharedCourtHint: hint };
}

// Create every competition first, then paste each roster, generate its draw and
// start it. `specs` is [{ key, opts, roster }] (opts as createCompetition takes
// them). Returns { ids: {key: id}, defaults: {key: wizardDefaults()} }.
export async function seedCompetitions(page, specs) {
  const ids = {};
  const defaults = {};
  for (const s of specs) {
    defaults[s.key] = await wizardDefaults(page);
    ids[s.key] = await createCompetition(page, s.opts);
  }
  for (const s of specs) {
    await pasteRoster(page, ids[s.key], s.roster);
    await generateDraw(page, ids[s.key]);
    await startCompetition(page, ids[s.key]);
  }
  return { ids, defaults };
}

// The estimate a match shows inside `loc`, as a person sees it ("~13:20"), or
// '' when it shows its planned time alone. Every screen draws it alike
// (PaceTime, court_pace.jsx).
export async function estimateIn(loc) {
  const shown = await loc.locator('.pace-projected > [aria-hidden="true"]').allInnerTexts();
  return (shown[0] || '').trim();
}

// Every row of a competition's Scores tab as the operator reads it: the planned
// time, the estimate beside it ('' when none), match label, court, both names
// and the button it offers. The pairings and courts the draw produced come from
// here.
export async function readScoresTab(page, id) {
  await page.goto(`/admin/competition/${encodeURIComponent(id)}/scores`);
  return readScoresRows(page);
}

// The same rows of a Scores tab the page is already on (no navigation), for a
// poll that waits on what the page shows as the app follows the server.
export async function readScoresRows(page) {
  await expect(page.locator('.score-edit-row').first()).toBeVisible();
  return page.locator('.score-edit-row').evaluateAll((rows) => rows.map((r) => {
    const txt = (sel) => {
      const el = r.querySelector(sel);
      return el ? el.textContent.replace(/\s+/g, ' ').trim() : '';
    };
    const names = [...r.querySelectorAll('.numbered-name__text')].map((n) => n.textContent.trim());
    const btn = [...r.querySelectorAll('button')].map((b) => b.textContent.trim()).find((t) => t === 'Score' || t === 'Correct') || '';
    return {
      time: txt('.score-edit-row__time'),
      estimate: txt('.score-edit-row__times .pace-projected > [aria-hidden="true"]'),
      label: txt('.score-edit-row__matchno'),
      court: txt('.score-edit-row__court'),
      shiro: names[0] || '',
      aka: names[1] || '',
      status: r.classList.contains('score-edit-row--running') ? 'running' : (r.classList.contains('score-edit-row--complete') ? 'completed' : 'scheduled'),
      button: btn,
    };
  }));
}

// The knockout slots a competition's Bracket tab prints on its cards ("M5
// Shiaijo A 09:40"), including the matches still waiting on a feeder, which
// the Scores tab does not list.
export async function bracketSlots(page, id) {
  await page.goto(`/admin/competition/${encodeURIComponent(id)}/bracket`);
  // The card's meta line is several spans, so the rendered text (innerText)
  // is what is read, its whitespace squashed.
  const read = async () => (await page.locator('.page').first().innerText()).replace(/\s+/g, ' ');
  await expect.poll(read).toMatch(/M\d+ Shiaijo \S+ \d\d:\d\d/);
  const text = await read();
  return [...text.matchAll(/M(\d+) Shiaijo (\S+) (\d\d:\d\d)/g)].map((m) => ({ match: `M${m[1]}`, court: m[2], time: m[3] }));
}

// ---------------------------------------------------------------- court console

// The competition picker. It renders only while the court hosts more than one
// competition; with one, the officiating name is a plain heading.
export const competitionPicker = (page) => page.getByRole('combobox', { name: 'Select competition to officiate' });
export const officiatingName = async (page) => (await page.locator('.shiaijo-officiating__name').first().innerText()).trim();

// Pick a competition with the picker (a native select: chosen, not tapped, as
// the iPad's own picker wheel does it).
export async function pickCompetition(page, name) {
  await competitionPicker(page).selectOption({ label: name });
  await expect.poll(() => officiatingName(page)).toBe(name);
}

// The court's queue is court-wide (FR15): every competition's waiting matches
// are listed in court order, so the console no longer nudges toward another
// competition. Two quiet lines remain. The "Also waiting here" line (data-testid
// shiaijo-also) names only competitions the queue does not list (a later day),
// and the Next card's From line (data-testid shiaijo-next-other) says that the
// court's Next belongs to another competition and that its Start switches the
// console first. Each reader answers the line's text, or null when absent.
export const alsoWaitingLine = (page) => page.getByTestId('shiaijo-also');
export const nextFromLine = (page) => page.getByTestId('shiaijo-next-other');
const lineText = async (loc) => ((await loc.count()) ? (await loc.first().innerText()).replace(/\s+/g, ' ').trim() : null);
export const alsoWaitingText = (page) => lineText(alsoWaitingLine(page));
export const nextFromText = (page) => lineText(nextFromLine(page));

// Everything the console says about what this court is doing, in one record
// for an audit row: the competition shown and the picker's choices, Next (with
// its From line), the queue, the live bout in the editor, the "Also waiting
// here" line, the "Another bout is running" alert and the done state. A queue
// row's `head` is its line without the estimate, which moves with the clock;
// `estimate` is that estimate ('' when none).
export async function courtState(page) {
  return page.evaluate(({ UP_NEXT, WAITING_ROWS, INLINE_EDITOR }) => {
    const text = (el) => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
    const names = (el) => (el ? [...el.querySelectorAll('.numbered-name__text')].map((n) => n.textContent.trim()) : []);
    const picker = document.querySelector('select[aria-label="Select competition to officiate"]');
    const card = document.querySelector(UP_NEXT);
    const ed = document.querySelector(INLINE_EDITOR);
    const rowHead = (r) => {
      const line = r.querySelector('.shiaijo-qrow__time')?.cloneNode(true);
      line?.querySelectorAll('.pace-projected').forEach((e) => e.remove());
      return line ? text(line).replace(' ,', ',') : null;
    };
    const rows = (sel) => [...document.querySelectorAll(sel)].map((r) => ({
      head: rowHead(r), estimate: text(r.querySelector('.shiaijo-qrow__time .pace-projected > [aria-hidden="true"]')) || '', names: names(r),
    }));
    const alsoRunning = document.querySelector('.shiaijo-also-running');
    const empty = document.querySelector('.shiaijo__main > .empty:not(.shiaijo__placeholder)');
    return {
      officiating: text(document.querySelector('.shiaijo-officiating__name'))?.trim() || null,
      pickerOptions: picker ? [...picker.options].map((o) => o.textContent.trim()) : null,
      upNext: card ? { head: text(card.querySelector('.shiaijo-upnext__time')), names: names(card) } : null,
      upcoming: rows(WAITING_ROWS),
      later: rows('.shiaijo-pending .shiaijo-qrow'),
      completed: rows('.shiaijo-completed .shiaijo-qrow').length,
      editor: ed ? {
        meta: text(ed.querySelector('.editor-modal__meta')),
        court: ((ed.querySelector('.editor-modal__title') || {}).innerText || '').match(/Shiaijo\s+([A-Z]+)\b/i)?.[1] || null,
        title: ((ed.querySelector('.editor-modal__title') || {}).innerText || '').replace(/\s+/g, ' ').trim(),
        pill: text(ed.querySelector('.editor-head-pill')),
        names: names(ed).slice(0, 2),
      } : null,
      nextFrom: text(document.querySelector('[data-testid="shiaijo-next-other"]')),
      alsoWaiting: text(document.querySelector('[data-testid="shiaijo-also"]')),
      alsoRunning: alsoRunning ? text(alsoRunning) : null,
      done: empty ? text(empty) : null,
      idle: !!document.querySelector('.shiaijo__placeholder'),
    };
  }, { UP_NEXT, WAITING_ROWS, INLINE_EDITOR });
}

// The bout running in the console's editor, individual or team alike (the
// individual board's own side wrappers are not on the team sheet): its meta line,
// court and pairing, or null when the editor holds no running bout.
export async function liveBout(page) {
  const s = await courtState(page);
  if (!s.editor || s.editor.pill || s.editor.names.length < 2) return null;
  return { meta: s.editor.meta, court: s.editor.court, shiro: s.editor.names[0], aka: s.editor.names[1] };
}

// Start the first waiting bout of competition `comp` on the court console, from
// its own place in the queue (the Next card or its Upcoming row, whichever
// holds it first), and return its pairing once it runs; a bout already running
// is returned as it is. The queue is court-wide (FR15): the Next card holds the
// court's next match whichever competition it belongs to, so starting "the Next
// card" can start another competition's match. A row names its competition in
// its head ("10:28, Shared Individual, Match 3 of 3"); a barred row's Start is
// off and is passed over. Null when no `comp` bout is waiting with a Start on.
export async function startWaitingOf(page, comp) {
  const live = await liveBout(page);
  if (live) return { shiro: live.shiro, aka: live.aka };
  const row = page.locator(`${UP_NEXT}, ${WAITING_ROWS}`).filter({ hasText: `${comp}, Match` })
    .filter({ has: page.getByRole('button', { name: 'Start match', disabled: false }) }).first();
  if (!(await row.count())) return null;
  const pair = await sides(row);
  await row.getByRole('button', { name: 'Start match' }).tap();
  await expect.poll(async () => {
    const l = await liveBout(page);
    return !!l && l.shiro === pair.shiro && l.aka === pair.aka;
  }, { timeout: EXPECT_TIMEOUT_MS }).toBe(true);
  return pair;
}

// Correct a completed bout on the court console while a bout of EITHER
// competition is live there: individual.mjs correctCompleted, reading the live
// bout with liveBout, since the default reader sees the individual board only.
export const correctAcross = (page, pair) => correctCompleted(page, pair, { readLive: liveBout });

// The question a start asks before it ends a pause on its shiaijo
// (pause_end_confirm.jsx), by its title ("End Lunch on Shiaijo A?", "Is Lunch
// over on Shiaijo A?"). Waits for it and returns its message and its buttons'
// labels, leaving it open for the caller to answer.
export async function pauseQuestion(page, title) {
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog).toBeVisible();
  return {
    message: (await dialog.locator('.dialog-msg').innerText()).trim(),
    buttons: (await dialog.locator('.modal__foot button').allInnerTexts()).map((t) => t.trim()),
  };
}

// Answer that question with the button labelled `label`, once the bounce
// window of its opening has passed (fixtures/pace.mjs).
export async function answerPauseQuestion(page, title, label) {
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await settled(dialog);
  await dialog.getByRole('button', { name: label, exact: true }).tap();
  await expect(dialog).toHaveCount(0);
}

// A waiting row of the queue (Upcoming, not the Next card) naming both
// competitors of a pairing.
export const upcomingRow = (page, { shiro, aka }) => waitingRows(page)
  .filter({ hasText: shiro }).filter({ hasText: aka }).first();

// Open a row's court control (CourtPicker: "A" and a chevron) and choose `court`. On the
// court console that opens the move confirm, left open for the caller; on the
// Scores tab and the schedule page the move is made at once.
export async function chooseCourt(row, court) {
  await row.locator('button[aria-haspopup="listbox"]').first().tap();
  const list = row.page().getByRole('listbox', { name: 'Choose shiaijo' });
  await expect(list).toBeVisible();
  await list.getByRole('option', { name: court, exact: true }).tap();
}

// The matches the tournament-wide Score editor lists as running ("Now") on
// `court`, from a page that may be anywhere (it is navigated there): the head
// table's count of what is being fought, independent of the court console.
export async function runningOnCourt(page, court) {
  await page.goto('/admin/score-editor');
  await expect(page.getByRole('heading', { level: 1, name: 'Score editor' })).toBeVisible();
  const now = page.getByRole('group', { name: 'Match status' }).getByRole('button', { name: 'Now' });
  await now.tap();
  await expect(now).toHaveAttribute('aria-pressed', 'true');
  // Wait for the list to have settled on a row or on its empty state, then for two
  // consecutive reads to agree: a read straight after the tap could see the list
  // before the tournament loaded and make a zero-length assertion pass vacuously.
  await expect(page.locator('.score-edit-row').first().or(page.getByText('No matches', { exact: true }))).toBeVisible();
  const read = () => page.locator('.score-edit-row').evaluateAll((els) => els.map((r) => {
    const names = [...r.querySelectorAll('.numbered-name__text')].map((n) => n.textContent.trim());
    const ct = r.querySelector('.score-edit-row__court');
    const comp = r.querySelector(':scope > div:first-child > div:last-child');
    return {
      court: ct ? ct.textContent.trim() : '',
      comp: comp ? comp.textContent.trim() : '',
      label: (r.querySelector('.score-edit-row__matchno') || {}).textContent || '',
      shiro: names[0] || '', aka: names[1] || '',
      status: r.classList.contains('score-edit-row--running') ? 'running' : 'other',
    };
  }));
  let rows = await read();
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(250);
    const again = await read();
    const same = JSON.stringify(again) === JSON.stringify(rows);
    rows = again;
    if (same) break;
  }
  return rows.filter((r) => r.court === court && r.status === 'running');
}

// ---------------------------------------------------------------- team match

// Play the running TEAM match on the court console for its Shiro team (one men
// on every numbered bout) and Finish (+ Start Next) through the two-tap guard.
// Starts the Next team match first when the court is idle. Returns the
// pairing played.
export async function playTeamMatch(page, { teamSize = 3 } = {}) {
  const ed = inlineEditor(page);
  if (!(await T.boutRow(ed, 1).isVisible().catch(() => false)) || (await ed.locator('.editor-head-pill').count()) > 0) {
    await T.startUpNextTeam(page);
  }
  const names = await ed.locator('.numbered-name__text').allInnerTexts();
  const pair = { shiro: names[0].trim(), aka: names[1].trim() };
  for (let n = 1; n <= teamSize; n += 1) {
    const row = T.boutRow(ed, n);
    if ((await T.rowSlots(row, 'shiro').count()) === 0 && (await T.rowSlots(row, 'aka').count()) === 0) {
      await T.boutIppon(ed, n, 'shiro', 'M');
    }
  }
  await T.finishTeam(ed);
  return pair;
}
