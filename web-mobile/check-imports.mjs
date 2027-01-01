#!/usr/bin/env node
// Static cross-module import/export checker for the web-mobile js/ modules.
//
// Validates that every named import (and every named re-export) from a sibling
// module is actually exported by that module. Catches the ESM blind spot:
// esbuild transpile-only and vitest do NOT fail on a missing named export,
// only native browser ESM does. This script gives the same check
// deterministically in CI.
//
// What it checks, and what it prints apart:
//   1. Import errors: EVERY top-level js/*.jsx module (found by reading the
//      folder, listed or not) has each of its named imports and re-exports
//      resolved against the module it names.
//   2. List drift: CHECK_MODULES below is the declared set of modules, the
//      folder is the observed set, and any difference fails the run, naming
//      the module. A new module must be added to the list by hand, so it
//      cannot slip in unnoticed; a listed module that vanished is a bad
//      rename or move.
//   3. Bundles: the two bundle entries (js/bundle_viewer.jsx and
//      js/bundle_operator.jsx) and index.html's one app script against the
//      rules of checkBundles: no operator code in the viewer bundle, the two
//      entries in one order, and the page naming the viewer bundle.
//
// Import and export statements are read only where one begins a line, from the
// source with its comments blanked out, so a header comment that quotes
// "import { X } from './y.jsx'" is never mistaken for an import.
//
// No npm dependencies, uses Node.js built-ins only.
//
// Usage:   node web-mobile/check-imports.mjs
// Exit 0   all imports resolved, the list matches the folder
// Exit 1   a named import is missing from its source module, the list and the
//          folder differ, or a bundle rule is broken
//
// The functions of the bundle check are exported for its test
// (js/__tests__/bundle_contents.test.jsx); importing this file runs nothing.

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments, isMainModule } from './check-helpers.mjs';

const JS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'js');

// The modules this checker verifies: every top-level js/*.jsx, kept as a
// hand-written list so that adding or removing a module is a visible edit.
// The first entries carry the reason each was put on the list; the block after
// them is the rest of the folder, sorted. A new module goes into that block,
// and the drift check tells you when it is missing.
//
// admin_setup.jsx and admin_competition_settings.jsx were added by bc-symm:
// both now import a shared set of LABEL_*/*_OPTIONS constants and coupling
// functions from competition_shape.jsx (and qualifier_preview.jsx), and a
// typo'd or renamed export in that shared module would otherwise pass both
// esbuild transpile-only and vitest silently (see the file header above) --
// exactly the drift class this checker exists to catch, and exactly the two
// surfaces the bc-symm operator ruling requires to stay in lockstep.
//
// admin_scoring_shared.jsx and bracket.jsx were added by bc-fsnp/bc-dtfn: the
// scoring editors' shared helpers now import struckIppons from result_slot.jsx
// and defaultWinMaru from bracket.jsx, and the editors import the tap_guard.jsx leaf.
// match_scoreboard.jsx likewise: enchoOn and defaultWinMaru moved into the
// result_slot.jsx leaf, and the scoreboard imports defaultWinMaru from there.
const CHECK_MODULES = [
  'admin_scoring_modal.jsx',
  'admin_scoring_individual.jsx',
  'admin_scoring_team.jsx',
  'admin_scoring_shared.jsx',
  'admin_scoring_autosave.jsx',
  // The one owner of how a match start is judged (both the court console and
  // the Scores tab import it).
  'start_match.jsx',
  'bracket.jsx',
  'match_scoreboard.jsx',
  'admin_setup.jsx',
  'admin_competition_settings.jsx',
  // bc-offl: the topbar's held-writes indicator imports its copy from
  // write_result.jsx, the shell's one ES import.
  'admin_shell.jsx',
  // bc-mrgc: the engi editor imports the change-group hook, and the History
  // disclosure reads its words from four owners (bracket.jsx, result_slot.jsx,
  // admin_scoring_shared.jsx, match_groups.jsx).
  'admin_scoring_engi.jsx',
  'match_history_view.jsx',
  // bc-lpfb: both lineup editors import the helpers they share from
  // lineup_resolver.jsx (the source wording moved there from the panel) and
  // pool_ids.jsx.
  'admin_lineup.jsx',
  'admin_schedule_lineup.jsx',
  // bc-lnul: both lineup editors import the form hook, the source line, the read
  // problem and the draft notice from lineup_draft.jsx, which imports the lineup
  // read, the position diff and the wording from lineup_resolver.jsx.
  'lineup_draft.jsx',
  // lineup_resolver.jsx words a lineup read nobody answered through
  // noAnswerSentence, the one owner of that sentence in write_result.jsx.
  'lineup_resolver.jsx',
  // bc-cfbd: the layers a tap opens keep the bounce of that tap off their
  // backdrop through the tap_guard.jsx leaf: the participant Edit dialog, the
  // public match card, the admin sign-in dialog, the shiaijo console's confirm
  // and ui.jsx's confirm and Modal each import useOpenedTapGuard.
  'admin_participants.jsx',
  'viewer_match.jsx',
  'app.jsx',
  // bc-evts: the outbox imports the reload rule (app_version.jsx), the tap
  // outcome codes (score_events.jsx) and its words (write_result.jsx); the
  // one new-build banner imports app_version.jsx.
  'api_client.jsx',
  'version_banner.jsx',
  'ui.jsx',
  'admin_shiaijo.jsx',
  // The result-mark placement leaf (sideMarks, placeMarks, winnerSideLR,
  // teamMatchMarks): bracket.jsx, admin_shiaijo_queue.jsx and the Scores tab import it
  // by name, so a renamed export would otherwise pass transpile-only.
  'side_marks.jsx',
  // The Scores tab imports from start_match.jsx, write_result.jsx, pool_ids.jsx
  // and side_marks.jsx; a typo'd or renamed export in any of them would fail
  // only in a native browser.
  'admin_schedule_score_editor.jsx',
  // bc-lbla: the shared competition-config controls import useStableId from
  // the stable_id.jsx leaf, which the glossary's <Term> imports too.
  'competition_fields.jsx',
  'glossary.jsx',
  // PR #467: the announcement form imports useStableId too; the bracket
  // helpers import BRONZE_MATCH_ID from write_result.jsx and bronzeFeederSemis
  // from the bronze_feeders.jsx leaf; the kachinuki advisory line imports the
  // squad-member label and the lineup resolver (and the draw test from
  // api_serializers.jsx).
  'admin_announcement.jsx',
  'admin_helpers.jsx',
  'kachinuki_advisory.jsx',
  // The rest of the folder, sorted.
  'admin.jsx',
  'admin_backup.jsx',
  'admin_branding.jsx',
  'admin_calendar.jsx',
  'admin_competition.jsx',
  'admin_competition_bracket.jsx',
  'admin_competition_overview.jsx',
  'admin_competition_swiss.jsx',
  'admin_draw_review.jsx',
  'admin_draw_swap_check.jsx',
  'admin_pools.jsx',
  'admin_posters.jsx',
  'admin_registration_desk.jsx',
  'admin_schedule.jsx',
  'admin_schedule_export.jsx',
  'admin_schedule_pacing.jsx',
  'admin_schedule_page.jsx',
  'admin_schedule_utils.jsx',
  'admin_scoring_team_bout_row.jsx',
  'admin_scoring_team_bouts.jsx',
  'admin_scoring_team_dock.jsx',
  'admin_scoring_team_frame.jsx',
  'admin_scoring_team_kachinuki.jsx',
  'admin_scoring_team_kachinuki_mode.jsx',
  'admin_scoring_team_labels.jsx',
  'admin_scoring_team_lineups.jsx',
  'admin_scoring_team_members.jsx',
  'admin_scoring_team_panels.jsx',
  'admin_scoring_team_rows.jsx',
  'admin_scoring_team_sync.jsx',
  'admin_scoring_team_taps.jsx',
  'admin_scoring_team_writes.jsx',
  'admin_shiaijo_calls.jsx',
  'admin_shiaijo_control.jsx',
  'admin_shiaijo_context.jsx',
  'admin_shiaijo_feed.jsx',
  'admin_shiaijo_moves.jsx',
  'admin_shiaijo_queue.jsx',
  'admin_shiaijo_start.jsx',
  'admin_sponsors.jsx',
  'admin_swap_candidates.jsx',
  'admin_update_notice.jsx',
  'api_client_clock.jsx',
  'api_client_competitions.jsx',
  'api_client_enqueue.jsx',
  'api_client_events.jsx',
  'api_client_flush.jsx',
  'api_client_ids.jsx',
  'api_client_matches.jsx',
  'api_client_members.jsx',
  'api_client_outbox.jsx',
  'api_client_overlays.jsx',
  'api_client_queue.jsx',
  'api_client_requests.jsx',
  'api_client_status.jsx',
  'api_client_store.jsx',
  'api_client_taps.jsx',
  'api_client_teams.jsx',
  'api_client_tournament.jsx',
  'api_serializers.jsx',
  'app_version.jsx',
  'barred_chip.jsx',
  'barred_match_notice.jsx',
  'base_sender_lease.jsx',
  'blob_download.jsx',
  'branding_theme.jsx',
  'bronze_feeders.jsx',
  'bundle_crossing.jsx',
  'bundle_operator.jsx',
  'bundle_viewer.jsx',
  'calendar_grid.jsx',
  'calendar_layout.jsx',
  'calendar_move.jsx',
  'calendar_pace.jsx',
  'calendar_rules.jsx',
  'competition_put_body.jsx',
  'competition_shape.jsx',
  'competitor_identity.jsx',
  'competitor_search.jsx',
  // bc-dclk: the Court address dialog (admin_shell.jsx imports it).
  'court_address.jsx',
  'court_bridge.jsx',
  'court_control.jsx',
  'court_move.jsx',
  'court_pace.jsx',
  'court_queue.jsx',
  'data.jsx',
  'data_integrity.jsx',
  'date_order.jsx',
  'debounced_request.jsx',
  'dialog_focus.jsx',
  'display.jsx',
  'display_helpers.jsx',
  'display_lobby.jsx',
  'display_scoreboard.jsx',
  'document_versions.jsx',
  'draft_estimate.jsx',
  'draft_taps.jsx',
  'draw_visibility.jsx',
  'duration.jsx',
  'engi_entry.jsx',
  'first_result_confirm.jsx',
  'held_writes_panel.jsx',
  'icon.jsx',
  'ineligible_match.jsx',
  'knockout_qualifiers.jsx',
  'landed_taps.jsx',
  'latest_ref.jsx',
  'launch_api.jsx',
  'launch_folder.jsx',
  'launch_not_open.jsx',
  'lineup_rename.jsx',
  'lineup_save.jsx',
  'link_status.jsx',
  'list_phrase.jsx',
  'match_groups.jsx',
  'match_shows_score.jsx',
  'minted_members.jsx',
  'notification_keys.jsx',
  'numbered_name.jsx',
  'offline_banner.jsx',
  'operator_snapshot.jsx',
  'own_status.jsx',
  'patch.jsx',
  'pause_dialog.jsx',
  'pause_end_confirm.jsx',
  'pause_rules.jsx',
  'pool_ids.jsx',
  'poster_layout.jsx',
  'posters_model.jsx',
  'public_names_fields.jsx',
  'published_height.jsx',
  'qr.jsx',
  'qr_address.jsx',
  'qualifier_preview.jsx',
  'queued_writes_wait.jsx',
  'read_seq.jsx',
  'refetch_gate.jsx',
  'recorded_result.jsx',
  'registration.jsx',
  'request_deadline.jsx',
  'reset.jsx',
  'result_recency.jsx',
  'result_slot.jsx',
  'retime_warning.jsx',
  'reveal_key.jsx',
  'router.jsx',
  'score_events.jsx',
  'server_clock.jsx',
  'side_cell.jsx',
  'sponsor_strip.jsx',
  'squad_member_label.jsx',
  'stable_id.jsx',
  'streaming_overlay.jsx',
  'swap_mode_request.jsx',
  'tap_guard.jsx',
  'team_default_credit.jsx',
  'timer_pool.jsx',
  'toast_queue.jsx',
  'told_taps.jsx',
  // bc-tfrm: the new tournament form, and the sections it shares with Edit details.
  'tournament_create.jsx',
  'tournament_days.jsx',
  'tournament_form.jsx',
  'tournament_logo.jsx',
  // bc-dclk FR15: the one owner of the per-tournament storage keys.
  'tournament_scope.jsx',
  'unsaved_entries.jsx',
  'unseated_confirm.jsx',
  'viewer.jsx',
  'viewer_alerts.jsx',
  'viewer_awards.jsx',
  'viewer_calendar.jsx',
  'viewer_competition.jsx',
  'viewer_home.jsx',
  'viewer_notifications.jsx',
  'viewer_reveal.jsx',
  'viewer_schedule.jsx',
  'viewer_standings.jsx',
  'viewer_utils.jsx',
  'viewer_watchlist.jsx',
  'viewer_watchlist_core.jsx',
  'viewer_window.jsx',
  'watchlist_link.jsx',
  'write_result.jsx',
];

// ---------------------------------------------------------------------------
// Export and import extraction
// ---------------------------------------------------------------------------
// Both read the comment-free source and take a statement only where it begins
// a line. Handles:
//   export { a, b, localC as exportedD }            (also `... } from './x.jsx'`)
//   export function Foo / export async function Foo
//   export const / export let / export var / export class
//   import { a, b as c } from './x.jsx'
// Does NOT handle `export default` or `export * from` (not used in these modules).

// 'local as exported' -> exported is what importers see; for an import the
// first name is what the source module must export.
function braceNames(body, takeExported) {
  const names = [];
  for (const item of body.split(',')) {
    const parts = item.trim().match(/^(\w+)(?:\s+as\s+(\w+))?$/);
    if (parts) names.push(takeExported ? (parts[2] ?? parts[1]) : parts[1]);
  }
  return names;
}

function extractExports(code) {
  const names = new Set();
  for (const m of code.matchAll(/^export\s*\{([^}]*)\}/gm)) {
    for (const name of braceNames(m[1], true)) names.add(name);
  }
  for (const m of code.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+(\w+)/gm)) {
    names.add(m[1]);
  }
  return names;
}

// Returns an array of { importedNames: string[], fromPath: string } for every
// `import { … } from './…'` and `export { … } from './…'` (relative paths only).
function extractSiblingImports(code) {
  const results = [];
  for (const m of code.matchAll(/^(?:import|export)\s*\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/gm)) {
    const names = braceNames(m[1], false);
    if (names.length > 0) results.push({ importedNames: names, fromPath: m[2] });
  }
  return results;
}

// ---------------------------------------------------------------------------
// Main check loop
// ---------------------------------------------------------------------------

const exportCache = new Map();

function getCachedExports(absPath) {
  if (!exportCache.has(absPath)) {
    exportCache.set(
      absPath,
      existsSync(absPath) ? extractExports(stripComments(readFileSync(absPath, 'utf8'))) : null,
    );
  }
  return exportCache.get(absPath);
}

// ---------------------------------------------------------------------------
// Phase 2: the two bundles (bc-slim FR1, FR3)
// ---------------------------------------------------------------------------
//
// The page runs ONE app script: js/bundle_viewer.jsx on every public page,
// js/bundle_operator.jsx under /admin (make frontend/build bundles each; the
// server names one by path, serveIndexHTML). A bundle evaluates each module
// once, in its entry's import order, so the double evaluation the script tags
// once risked cannot happen. What can go wrong instead:
//   - the viewer bundle growing the operator's code: a public module that
//     imports an operator screen (or anything only the operator needs) puts it
//     on every phone. An operator screen is an import of the operator entry
//     that the viewer entry does not make; an admin_* module in the viewer
//     bundle must be one the public pages reach on purpose
//     (VIEWER_ADMIN_MODULES).
//   - the two entries loading their shared modules in different orders: a
//     window.* global one module sets and another reads as it loads would be
//     there on one page and missing on the other. The viewer entry's imports
//     must appear in the operator entry in the same order.
//   - an entry that reads anything: an entry only lists modules to load, and
//     app.jsx, which mounts the page as it loads, comes last in both.
//   - a module importing an entry, which would run a whole bundle inside the
//     other.
//   - index.html naming anything but the viewer bundle as its one app script.
export const VIEWER_ENTRY = 'bundle_viewer.jsx';
export const OPERATOR_ENTRY = 'bundle_operator.jsx';
export const LAST_IMPORT = 'app.jsx';

// The admin_* modules the public pages reach on purpose: the helpers the
// viewer reads through window.* (hasBothSides, the date helpers), the score
// editor family the self-run public score sheet opens (ScoreEditorModal and
// the editors and helpers it imports, with the lineup helpers its team editor
// resolves members through, window.AdminLineupHelpers). The branding
// defaults app.jsx imports live in the branding_theme leaf, so the branding
// form (admin_branding.jsx) is not here. Any other admin_* module in the
// viewer bundle fails the check.
export const VIEWER_ADMIN_MODULES = new Set([
  'admin_helpers.jsx',
  'admin_lineup.jsx',
  'admin_scoring_autosave.jsx',
  'admin_scoring_engi.jsx',
  'admin_scoring_individual.jsx',
  'admin_scoring_modal.jsx',
  'admin_scoring_shared.jsx',
  'admin_scoring_team.jsx',
  'admin_scoring_team_bout_row.jsx',
  'admin_scoring_team_bouts.jsx',
  'admin_scoring_team_dock.jsx',
  'admin_scoring_team_frame.jsx',
  'admin_scoring_team_kachinuki.jsx',
  'admin_scoring_team_kachinuki_mode.jsx',
  'admin_scoring_team_labels.jsx',
  'admin_scoring_team_lineups.jsx',
  'admin_scoring_team_members.jsx',
  'admin_scoring_team_panels.jsx',
  'admin_scoring_team_rows.jsx',
  'admin_scoring_team_sync.jsx',
  'admin_scoring_team_taps.jsx',
  'admin_scoring_team_writes.jsx',
]);

// relativeImports: every sibling module a module's comment-free source loads,
// in source order: static imports and re-exports (`from './x'`), side-effect
// imports (`import './x'`) and dynamic ones (`import('./x')`), each as the file
// name ('x.jsx'). \b so an identifier ENDING in "import" (myImport('./x')) does
// not read as the keyword.
export function relativeImports(code) {
  const out = [];
  for (const m of code.matchAll(/\b(?:from|import)\s*\(?\s*['"]\.\/([^'"]+)['"]/g)) out.push(m[1]);
  return out;
}

// entryImports: an entry's imports, in order, and whether each is a bare
// side-effect import (`import './x.jsx';` on a line of its own, reading
// nothing).
export function entryImports(code) {
  const all = relativeImports(code);
  const bare = [...code.matchAll(/^import\s+['"]\.\/([^'"]+)['"];?\s*$/gm)].map((m) => m[1]);
  return { all, bare };
}

// bundleClosure: every module an entry's bundle holds, the entry excluded,
// following relativeImports from the entry. `read(file)` gives a module's
// comment-free source, or null when there is no such module.
export function bundleClosure(entry, read) {
  const seen = new Set();
  const stack = [...relativeImports(read(entry) ?? '')];
  while (stack.length > 0) {
    const file = stack.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const src = read(file);
    if (src !== null) stack.push(...relativeImports(src));
  }
  return seen;
}

// isSubsequence: whether every item of `part` appears in `whole`, in order.
function isSubsequence(part, whole) {
  let i = 0;
  for (const item of whole) if (i < part.length && item === part[i]) i++;
  return i === part.length;
}

// checkBundles: the rules above over a set of modules and the page, as error
// sentences. `read(file)` gives a module's comment-free source (null when there
// is none), `files` names every module of the folder, `html` is index.html.
export function checkBundles({ read, files, html }) {
  const errors = [];
  const entries = {};
  for (const entry of [VIEWER_ENTRY, OPERATOR_ENTRY]) {
    const src = read(entry);
    if (src === null) {
      errors.push(`${entry}: the bundle entry is missing`);
      continue;
    }
    const { all, bare } = entryImports(src);
    entries[entry] = all;
    if (all.length === 0) errors.push(`${entry}: imports nothing`);
    if (all.length !== bare.length || all.some((f, i) => f !== bare[i])) {
      errors.push(`${entry}: an entry only lists modules to load, one bare \`import './x.jsx';\` per line, reading nothing`);
    }
    if (all.length > 0 && all[all.length - 1] !== LAST_IMPORT) {
      errors.push(`${entry}: ${LAST_IMPORT} must be its last import (it mounts the page as it loads), not ${all[all.length - 1]}`);
    }
    for (const f of all) {
      if (read(f) === null) errors.push(`${entry}: imports ${f}, which does not exist`);
    }
  }
  const viewer = entries[VIEWER_ENTRY];
  const operator = entries[OPERATOR_ENTRY];
  if (viewer && operator) {
    if (!isSubsequence(viewer, operator)) {
      errors.push(`${VIEWER_ENTRY}: its imports must appear in ${OPERATOR_ENTRY} in the same order, so a window.* global is set before its readers on every page`);
    }
    const closure = bundleClosure(VIEWER_ENTRY, read);
    const viewerImports = new Set(viewer);
    for (const screen of operator) {
      if (!viewerImports.has(screen) && closure.has(screen)) {
        errors.push(`${screen}: an operator screen (${OPERATOR_ENTRY} imports it, ${VIEWER_ENTRY} does not) is in the viewer bundle; a public module imports it`);
      }
    }
    const screens = new Set(operator.filter((f) => !viewerImports.has(f)));
    for (const file of [...closure].sort()) {
      if (file.startsWith('admin_') && !VIEWER_ADMIN_MODULES.has(file) && !screens.has(file)) {
        errors.push(`${file}: an admin module in the viewer bundle that is not on VIEWER_ADMIN_MODULES (check-imports.mjs); a public page would download it`);
      }
    }
  }
  for (const file of [...files].sort()) {
    if (file === VIEWER_ENTRY || file === OPERATOR_ENTRY) continue;
    for (const f of relativeImports(read(file) ?? '')) {
      if (f === VIEWER_ENTRY || f === OPERATOR_ENTRY) errors.push(`${file}: imports the bundle entry ${f}, which would run a whole bundle inside the other`);
    }
  }
  errors.push(...checkPage(html));
  return errors;
}

// checkPage: index.html names one app script, the viewer bundle's built file,
// as a module, with the reload handler on it; the server swaps it for the
// operator bundle under /admin. Only HTML comments are stripped (repeatedly,
// so nested markers cannot leave a live "<!--" behind): the JS comment
// stripper would delete from any "//" in a src to the end of the line.
export function checkPage(html) {
  let live = html;
  for (let prev = null; prev !== live; ) {
    prev = live;
    live = live.replace(/<!--[\s\S]*?-->/g, '');
  }
  const errors = [];
  const modules = [...live.matchAll(/<script\b[^>]*\btype="module"[^>]*>/g)].map((m) => m[0]);
  const want = `src="/dist/${VIEWER_ENTRY.replace(/\.jsx$/, '.js')}"`;
  if (modules.length !== 1 || !modules[0].includes(want)) {
    errors.push(`index.html: must name exactly one module script, ${want} (found ${modules.length}: ${modules.join(' ') || 'none'})`);
  } else if (!modules[0].includes('onerror="bcModuleFailed(this)"')) {
    errors.push('index.html: the app script must carry onerror="bcModuleFailed(this)", the one reload of a stale tab');
  }
  for (const m of live.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) {
    if (!m[1].startsWith('/dist/')) errors.push(`index.html: the script ${m[1]} is outside /dist/, so it is not under the build's directory`);
  }
  return errors;
}

function checkBundlesHere(folderModules) {
  const sources = new Map();
  const read = (file) => {
    if (!sources.has(file)) {
      const abs = resolve(JS_DIR, file);
      sources.set(file, existsSync(abs) ? stripComments(readFileSync(abs, 'utf8')) : null);
    }
    return sources.get(file);
  };
  const html = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'index.html'), 'utf8');
  return checkBundles({ read, files: folderModules, html });
}

function main() {
  const folderModules = readdirSync(JS_DIR).filter((f) => f.endsWith('.jsx')).sort();
  const listed = new Set(CHECK_MODULES);

  // Import errors: every module in the folder, listed or not.
  const importErrors = [];
  for (const modName of folderModules) {
    const code = stripComments(readFileSync(resolve(JS_DIR, modName), 'utf8'));
    for (const { importedNames, fromPath } of extractSiblingImports(code)) {
      const sibPath = resolve(JS_DIR, fromPath);
      const sibName = fromPath.replace(/^\.\//, '');
      // Containment guard: a `from` path that resolves outside js/ (e.g. a
      // committed `../../etc/...` traversal) must fail the check, not silently
      // read an arbitrary file. JS_DIR is computed from import.meta.url, so the
      // separator is platform-correct.
      if (sibPath !== JS_DIR && !sibPath.startsWith(JS_DIR + sep)) {
        importErrors.push(`${modName}: import path escapes js/ directory: ${fromPath}`);
        continue;
      }
      const exported = getCachedExports(sibPath);
      if (exported === null) {
        importErrors.push(`${modName}: imports from "${sibName}", which does not exist`);
        continue;
      }
      for (const name of importedNames) {
        if (!exported.has(name)) {
          importErrors.push(`${modName}: imports "${name}" from "${sibName}", not exported by "${sibName}"`);
        }
      }
    }
  }

  console.log(`Checking named imports of ${folderModules.length} modules...`);
  if (importErrors.length === 0) {
    console.log(`  ✓ every named import and re-export resolves`);
  } else {
    for (const e of importErrors) console.error(`  ✗ ${e}`);
  }

  // List drift: the declared set (CHECK_MODULES) against the observed set (the
  // folder). Printed apart from the import errors so a task can tell its own
  // broken imports from list entries it still has to add.
  console.log('\nChecking CHECK_MODULES against the folder...');
  const driftErrors = [];
  for (const modName of folderModules) {
    if (!listed.has(modName)) {
      driftErrors.push(`${modName}: not on CHECK_MODULES, add it to the rest-of-the-folder block in web-mobile/check-imports.mjs`);
    }
  }
  for (const modName of CHECK_MODULES) {
    if (!existsSync(resolve(JS_DIR, modName))) {
      // A listed module that has vanished almost always means a bad rename/move:
      // failing the check is correct, not a soft skip, otherwise js/validate
      // would go green on a broken refactor.
      driftErrors.push(`${modName}: listed in CHECK_MODULES but file not found, bad rename/move?`);
    }
  }
  const listedTwice = CHECK_MODULES.filter((m, i) => CHECK_MODULES.indexOf(m) !== i);
  for (const modName of listedTwice) driftErrors.push(`${modName}: listed twice in CHECK_MODULES`);
  if (driftErrors.length === 0) {
    console.log(`  ✓ the list names exactly the ${folderModules.length} modules in the folder`);
  } else {
    for (const e of driftErrors) console.error(`  ✗ ${e}`);
  }

  console.log('\nChecking the two bundles...');
  const bundleErrors = checkBundlesHere(folderModules);
  if (bundleErrors.length === 0) {
    console.log(`  ✓ the viewer bundle holds no operator code, both entries load in one order, the page names the viewer bundle`);
  } else {
    for (const e of bundleErrors) console.error(`  ✗ ${e}`);
  }

  const failed = importErrors.length + driftErrors.length + bundleErrors.length;
  if (importErrors.length > 0) {
    console.error(`\n${importErrors.length} import mismatch(es), fix exports or imports before merging.`);
  }
  if (driftErrors.length > 0) {
    console.error(`\n${driftErrors.length} difference(s) between CHECK_MODULES and the folder, fix the list before merging.`);
  }
  if (bundleErrors.length > 0) {
    console.error(`\n${bundleErrors.length} bundle rule(s) broken, fix the entries, the import or index.html before merging.`);
  }
  if (failed > 0) process.exit(1);

  console.log('\nAll sibling imports OK.');
}

if (isMainModule(import.meta.url)) main();
