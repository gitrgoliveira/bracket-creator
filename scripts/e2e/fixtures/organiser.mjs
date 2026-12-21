// The organiser's own pages: the Excel download on a competition's Export
// section, the folder import, the forgotten-password reset page, the
// branding and sponsor uploads on Edit tournament details, and the Backup and
// restore page. Every selector for
// those lives here, with the runtime file makers they need (a PNG, an
// import bundle) and the reader that looks inside a workbook (archive.mjs
// holds the zip and CSV helpers).
import { expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { readZip } from './archive.mjs';
import { dwell } from './pace.mjs';
import { EXPECT_TIMEOUT_MS } from './devices.mjs';

// ------------------------------------------------------------- run files --

// A valid PNG of w x h in one flat colour, built here at run time: the
// journeys commit no binaries. A size nothing else in the app has (3 x 2) is
// what lets a journey tell an uploaded image from the bundled default.
export function pngBytes(w, h, [r, g, b] = [200, 30, 30]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.writeUInt8(8, 8); // bit depth
  head.writeUInt8(2, 9); // colour type: RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------- workbook --

// One pass, so a decoded '&' is never decoded again ("&amp;lt;" reads "&lt;").
// Character references too: a formula's quotes are written as &#34; and &#39;.
const XML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const xmlText = (s) => s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, e) => (
  e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : XML_ENTITIES[e]));

// A shared or inline string's text: its <t> runs joined (a rich-text string
// splits it across several), read rather than left over from stripping tags.
const runText = (s) => [...s.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join('');

// What a downloaded workbook holds: its sheet names, in order, and all of its
// cell text (shared strings and inline strings, joined), unescaped.
export function readWorkbook(buf) {
  const zip = readZip(buf);
  const xml = (name) => (zip.get(name) ? zip.get(name).toString('utf8') : '');
  if (!zip.has('xl/workbook.xml')) throw new Error(`not a workbook: parts are ${[...zip.keys()].join(', ')}`);
  const sheets = [...xml('xl/workbook.xml').matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => xmlText(m[1]));
  const parts = [...zip.keys()].filter((k) => k === 'xl/sharedStrings.xml' || /^xl\/worksheets\/[^/]+\.xml$/.test(k));
  const text = xmlText(parts.map((k) => xml(k).replace(/<[^>]+>/g, ' ')).join(' '));
  return { sheets, text, parts: [...zip.keys()] };
}

// One sheet's XML part, found through the workbook's relationships, and the
// shared strings its cells index into.
function sheetPart(zip, sheetName, caller) {
  const xml = (name) => (zip.get(name) ? zip.get(name).toString('utf8') : '');
  const shared = [...xml('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => runText(m[1]));
  // Each <sheet> tag's attributes are read one by one, so their order does not matter.
  const entry = [...xml('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)]
    .map((m) => ({ name: /\bname="([^"]*)"/.exec(m[0]), rid: /\br:id="([^"]*)"/.exec(m[0]) }))
    .find((s) => s.name && s.rid && xmlText(s.name[1]) === sheetName);
  if (!entry) throw new Error(`${caller}: no sheet named ${sheetName}`);
  const rel = [...xml('xl/_rels/workbook.xml.rels').matchAll(/Id="([^"]*)"[^>]*Target="([^"]*)"|Target="([^"]*)"[^>]*Id="([^"]*)"/g)]
    .map((m) => ({ id: m[1] || m[4], target: m[2] || m[3] })).find((r) => r.id === entry.rid[1]);
  if (!rel) throw new Error(`${caller}: no part for ${sheetName}`);
  return { part: xml(`xl/${rel.target.replace(/^\/?(xl\/)?/, '')}`), shared };
}

// Every non-empty cell of one sheet, as { "F4": "M", ... }: shared and inline
// strings resolved, numbers as written. A cell's place is what tells a played
// bout's mark from the same letter in a heading, which the flat text of
// readWorkbook cannot.
export function sheetCells(buf, sheetName) {
  const { part, shared } = sheetPart(readZip(buf), sheetName, 'sheetCells');
  const out = {};
  for (const m of part.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const ref = /\br="([A-Z]+\d+)"/.exec(m[1]);
    if (!ref || !m[2]) continue;
    const type = /\bt="(\w+)"/.exec(m[1]);
    const v = /<v>([\s\S]*?)<\/v>/.exec(m[2]);
    const inline = /<is>([\s\S]*?)<\/is>/.exec(m[2]);
    let text = null;
    if (inline) text = runText(inline[1]);
    else if (v) text = type && type[1] === 's' ? shared[Number(v[1])] : xmlText(v[1]);
    if (text !== null && text !== '') out[ref[1]] = text;
  }
  return out;
}

// Pool name -> the names in it, in order, as the "Pool Draw" sheet shows them
// in a spreadsheet: the sheet holds no text of its own, only formulas into the
// "data" sheet (a pool's heading is ='data'!$A$<r>, each competitor is
// =data!$D$<r>&" "&data!$B$<r>, number then name, or "<n>. " & data!$B$<r> for
// a competition with no numbers), which no download carries a
// cached value for. Each formula is resolved here against the data sheet's
// cells, and a competitor belongs to the nearest heading above it in its
// column. The same shape as roster.mjs's poolMembers, so the two compare as
// they are.
export function poolDrawMembers(buf) {
  const zip = readZip(buf);
  const data = sheetCells(buf, 'data');
  const { part } = sheetPart(zip, 'Pool Draw', 'poolDrawMembers');
  const headings = [];
  const players = [];
  for (const m of part.matchAll(/<c\b([^>]*?)>([\s\S]*?)<\/c>/g)) {
    const ref = /\br="([A-Z]+)(\d+)"/.exec(m[1]);
    const f = /<f>([\s\S]*?)<\/f>/.exec(m[2]);
    if (!ref || !f) continue;
    const formula = xmlText(f[1]);
    const at = { col: ref[1], row: Number(ref[2]) };
    const heading = /^'?data'?!\$A\$(\d+)$/.exec(formula);
    const player = /^(?:'?data'?!\$D\$\d+&" "&|"\d+\. " & )'?data'?!\$B\$(\d+)$/.exec(formula);
    if (heading) headings.push({ ...at, pool: data[`A${heading[1]}`] });
    else if (player) players.push({ ...at, name: data[`B${player[1]}`] });
  }
  if (!headings.length) throw new Error('poolDrawMembers: the Pool Draw sheet names no pool');
  const pools = {};
  for (const h of headings) pools[h.pool] = [];
  for (const p of players.sort((a, b) => a.row - b.row)) {
    const above = headings.filter((h) => h.col === p.col && h.row < p.row).sort((a, b) => b.row - a.row)[0];
    if (!above) throw new Error(`poolDrawMembers: ${p.col}${p.row} (${p.name}) sits under no pool heading`);
    pools[above.pool].push(p.name);
  }
  return pools;
}

// Open a competition's Export section and download its results workbook.
// Resolves to { file, name, bytes } once Playwright's download event has fired.
export async function downloadResultsWorkbook(page, id) {
  await page.goto(`/admin/competition/${id}/export`);
  const button = page.getByRole('button', { name: 'Download results (.xlsx)' });
  await expect(button).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), button.tap()]);
  const file = await download.path();
  if (!file) throw new Error(`the download failed: ${await download.failure()}`);
  return { file, name: download.suggestedFilename(), bytes: fs.readFileSync(file) };
}

// The one route a blank template comes from: the competition's export
// (GET /api/competitions/:id/export), its stored draw or, before the draw, the
// blank layout. A request to the CLI's /create is still listed, so a template
// that took it would show up in `routes`.
const TEMPLATE_ROUTE = /^\/(create|api\/competitions\/[^/]+\/export)$/;

// Open a competition's Export section and download its blank template.
// Resolves to { file, name, bytes, routes } once Playwright's download event
// has fired; `routes` lists "METHOD /path" for every template request the
// tap made, so a journey can say which door the workbook came through.
export async function downloadTemplateWorkbook(page, id) {
  await page.goto(`/admin/competition/${id}/export`);
  const button = page.getByRole('button', { name: 'Download blank template (.xlsx)' });
  await expect(button).toBeVisible();
  const routes = [];
  const seen = (req) => {
    const { pathname } = new URL(req.url());
    if (TEMPLATE_ROUTE.test(pathname)) routes.push(`${req.method()} ${pathname}`);
  };
  page.on('request', seen);
  try {
    const [download] = await Promise.all([page.waitForEvent('download'), button.tap()]);
    const file = await download.path();
    if (!file) throw new Error(`the download failed: ${await download.failure()}`);
    return { file, name: download.suggestedFilename(), bytes: fs.readFileSync(file), routes };
  } finally {
    page.off('request', seen);
  }
}

// ------------------------------------------------------------------ import --

// Write an import bundle to `dir`: manifest.yaml plus one participants CSV per
// competition. `comps` is [{ id, name, kind, format, date, roster: [[name, dojo]] }]
// (`date` is DD-MM-YYYY and may be left out).
// The app has no exporter that writes a manifest, so a bundle is assembled by
// hand, as the import page describes ("a folder containing manifest.yaml and
// participant CSV files"). Returns the file paths, manifest first.
export function writeImportBundle(dir, comps) {
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  const lines = ['competitions:'];
  for (const c of comps) {
    const csv = `${c.id}.csv`;
    fs.writeFileSync(path.join(dir, csv), c.roster.map((r) => r.join(', ')).join('\n') + '\n');
    lines.push(`  - id: ${c.id}`, `    name: ${c.name}`, `    kind: ${c.kind || 'individual'}`,
      `    format: ${c.format || 'mixed'}`, `    participants: ${csv}`);
    if (c.date) lines.push(`    date: ${c.date}`);
    files.push(path.join(dir, csv));
  }
  const manifest = path.join(dir, 'manifest.yaml');
  fs.writeFileSync(manifest, lines.join('\n') + '\n');
  return [manifest, ...files];
}

// Pick `files` on the import page ("Select files individually" opens the
// browser's file chooser), tap Import, answer the confirm, and return once the
// results list is up.
export async function importFiles(page, files) {
  await page.goto('/admin/import');
  await expect(page.getByRole('heading', { level: 1, name: 'Import competitions' })).toBeVisible();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Select files individually' }).tap(),
  ]);
  await chooser.setFiles(files);
  await expect(page.getByText('manifest found: manifest.yaml')).toBeVisible();
  await page.getByRole('button', { name: 'Import', exact: true }).tap();
  const dialog = page.locator('.modal[role="dialog"]').filter({ has: page.locator('.modal__foot') }).last();
  await dialog.waitFor({ state: 'visible' });
  await dwell(page, Date.now());
  await dialog.getByRole('button', { name: 'Import competitions' }).tap();
  await expect(page.getByText('Import results')).toBeVisible();
}

export const importResultRows = (page) => page.getByTestId('import-result-row');

// ------------------------------------------------------------------- reset --

// Choose a new admin password on the /reset page (file mode, from the machine
// running the server). The page signs the browser straight in on success.
export async function resetPassword(page, password) {
  await page.getByLabel('New password', { exact: true }).fill(password);
  await page.getByLabel('Confirm new password').fill(password);
  await page.getByRole('button', { name: 'Reset password', exact: true }).tap();
}

// ------------------------------------------------------- backup, restore --

export async function openBackupPage(page) {
  await page.goto('/admin/backup');
  await expect(page.getByRole('heading', { level: 1, name: 'Backup and restore' })).toBeVisible();
}

// Tap "Back up the whole tournament" and save the download into `dir`.
// Returns the saved file's path.
export async function backUpTournament(page, dir) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Back up the whole tournament' }).tap(),
  ]);
  const file = path.join(dir, download.suggestedFilename());
  await download.saveAs(file);
  await expect(page.getByText('Tournament backup downloaded')).toBeVisible();
  return file;
}

// Pick a backup with "Choose a backup file" and return once its plan is up.
export async function chooseBackup(page, file) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Choose a backup file' }).tap(),
  ]);
  await chooser.setFiles(file);
  await expect(page.locator('.backup-plan__title')).toBeVisible();
}

// A restore plan row, by the backup's name for the competition.
export const planRow = (page, name) => page.locator('.backup-row--plan')
  .filter({ has: page.locator('.backup-row__name', { hasText: new RegExp(`^${name}$`) }) });

// The plan's Restore button, which names the next open choice until every
// row is answered.
export const restoreButton = (page) => page.locator('.backup-plan-end .btn--primary');

// The names under "Back up individual competitions": the tournament's
// competitions as they are now.
export const backupListNames = (page) => page.locator('.card')
  .filter({ has: page.getByRole('heading', { name: 'Back up tournament' }) })
  .locator('.backup-row__name').allTextContents();

// Answer the password prompt a restore, an undo or a delete opens, and
// return once it has closed.
export async function confirmWithPassword(page, title, confirmLabel, password) {
  const dialog = page.getByRole('dialog', { name: title });
  await expect(dialog).toBeVisible();
  const shown = Date.now();
  await dialog.locator('.dialog-prompt-input').fill(password);
  // The dialog ignores a tap inside the bounce window of its opening.
  await dwell(page, shown);
  await dialog.getByRole('button', { name: confirmLabel, exact: true }).tap();
  await expect(dialog).toHaveCount(0);
}

// ------------------------------------------------------ branding, sponsors --

export async function openEditTournament(page) {
  await page.goto('/admin/edit-tournament');
  await expect(page.getByRole('heading', { level: 1, name: 'Edit tournament details' })).toBeVisible();
}

// Upload the tournament logo from `file` (a path). Returns once the page shows
// the logo as the current one (its Remove button is there).
export async function uploadLogo(page, file) {
  await page.locator('#branding-logo-file').setInputFiles(file);
  await page.getByRole('button', { name: 'Upload logo', exact: true }).tap();
  await expect(page.getByRole('button', { name: 'Remove' }).first()).toBeVisible();
}

// Add a sponsor by name and image. Returns once the sponsor is listed.
export async function addSponsor(page, { name, file }) {
  await page.locator('#sponsor-name').fill(name);
  await page.locator('#sponsor-logo').setInputFiles(file);
  await page.getByRole('button', { name: 'Add sponsor' }).tap();
  await expect(page.locator(`img[alt="${name}"]`)).toBeVisible();
}

// What an <img> really holds once loaded: its size in pixels and the request
// URL it was fetched from. The tournament logo <img> falls back to the bundled
// /logo.jpeg when none is uploaded, so "an image is on screen" proves nothing;
// the uploaded image's own size does.
export async function loadedImage(locator) {
  await expect.poll(() => locator.evaluate((i) => i.complete && i.naturalWidth > 0), { timeout: EXPECT_TIMEOUT_MS }).toBe(true);
  return locator.evaluate((i) => ({ w: i.naturalWidth, h: i.naturalHeight, src: i.getAttribute('src') }));
}

// Today as the manifest's DD-MM-YYYY date (the machine's own day, which is the
// day the new tournament form offers the tournament).
export function todayDMY(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()}`;
}

// The day `days` from now, as the date input's YYYY-MM-DD and as the
// manifest's DD-MM-YYYY: a tournament day that is not today.
export function dayFromNow(days, now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const pad = (n) => String(n).padStart(2, '0');
  const [y, m, dd] = [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())];
  return { iso: `${y}-${m}-${dd}`, dmy: `${dd}-${m}-${y}` };
}
