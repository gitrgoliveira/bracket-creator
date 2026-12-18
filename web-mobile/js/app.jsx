// Main App: single tournament per app/url. Tournament has multiple Competitions
// (Men's Individual, Women's Individual, Teams, etc.). Auth gates admin mode.

import { applyPatch as patchCompetitionData, checkSeqGap, createPushLedger, keepNewerTournament, keepNewerCompetitions, keepConsoleBoards, releaseConsoleBoards } from './patch.jsx';
import { createRefetchGate } from './refetch_gate.jsx';
import { holdReadSeq, readSeqOf, readRunOf } from './read_seq.jsx';
import { createTimerPool } from './timer_pool.jsx';
import { LS_NOTIFICATIONS_ENABLED } from './notification_keys.jsx';
import { bridge, setSnapshotProvider, setDisplayCourt, getLastBroadcastAt, applyPatchToTree, boardLowersVersion, mergeSnapshotIntoTree, deriveLinkState, freshnessMs } from './court_bridge.jsx';
import { BRANDING_DEFAULTS } from './branding_theme.jsx';
import {
  queuedWritesNoun, supersededAlertText, displacedAlertText, courtDisplacedAlertText,
  tapNotAppliedAlertText, tapNotAppliedText, courtReplacedAlertText,
} from './write_result.jsx';
import { VersionBanner } from './version_banner.jsx';
import { modeCrossesBundle, handCredentialAcross, takeCrossingCredential, crossingSignsIn, askBeforeCrossing } from './bundle_crossing.jsx';
import { PublicHeldWrites, heldElsewhereKeptText } from './held_writes_panel.jsx';
import { useUnsavedInput } from './app_version.jsx';
import { tapWords } from './match_history_view.jsx';
import { useOpenedTapGuard } from './tap_guard.jsx';
import { SELF_RUN_NO_CHECK_IN, tournamentShowsEveryName } from './competition_shape.jsx';
import { pushToast } from './toast_queue.jsx';
import { queueMoveCourts, sharesCourtDay, sharesDay } from './court_queue.jsx';
import { isWithheldMatchEvent } from './draw_visibility.jsx';
import { notePublicCompetitions } from './first_result_confirm.jsx';
import { useCourtPaceLookup, PACE_TICK_MS } from './court_pace.jsx';
import { useLatestRef } from './latest_ref.jsx';
// bc-hnam: which credential the page reads with, keyed by the route.
import {
  readAudienceKey, currentReadAudienceKey, CREDENTIAL_REFUSED, CREDENTIAL_REPLACED, onCredentialRefused, _fetchJson, requestHeaders,
  noteTournamentNamed, fetchViewerWindow,
} from './api_client_requests.jsx';
import { _overlayPendingFields } from './api_client_overlays.jsx';
import {
  createSlimRead, slimListKind, courtOfListKind, isSlimListKind, patchHeldList, readListOfKind, useFullListWanted,
  LIST_AGGREGATE, LIST_WINDOW, WINDOW_REFRESH_MS,
} from './viewer_window.jsx';
import { REQUEST_DEADLINE_MAX_MS } from './request_deadline.jsx';
import { FETCH_TIMEOUT_MS } from './write_result.jsx';
import { setAudienceAndReconnect, seedEventResume, streamResumedByReplay } from './api_client_events.jsx';
import { onRevealKeysChange } from './reveal_key.jsx';
import {
  learnTournamentId, openTournamentId, onTournamentConfirmed, assumeLastTournament, afterTournamentKnown, storedCredential, storeCredential, forgetStoredCredential,
} from './tournament_scope.jsx';
import { RevealPage, takeRevealLink } from './viewer_reveal.jsx';
// bc-dclk: launch mode (a bare `bracket-creator` run) boots behind auth-config.
import { LaunchBoot, StopLaunchButton, useStopOffered } from './launch_folder.jsx';
import { goToFolderPage, launcherApi } from './launch_api.jsx';
import { LaunchNotOpen } from './launch_not_open.jsx';
// bc-dclk: the tray's "Show court address (QR)" opens /admin?show=court-address.
import { CourtAddressModal, takeCourtAddressLink } from './court_address.jsx';

const { useState, useEffect, useLayoutEffect, useRef, useCallback } = React;

// preact-router wrapper from router.jsx (T005). Used for URL → state
// synchronisation. The render path itself still drives off
// `mode` / `viewerScreen` / `viewerCompId` / `adminView` state because
// those carry richer information than path components alone (e.g., the
// admin section sub-tab); the Router only hydrates and updates that
// state from the URL.
const AppRouter = window.AppRouter || null;

// crossingUrl is the URL of the page a crossing (bundle_crossing.jsx) loads: the
// address bar's own when it already shows a page of `mode` (back or forward
// across /admin, which leaves a path the builder would spell differently, so no
// entry is added), else the `built` one for the state the organiser moved to.
export function crossingUrl(mode, here, built) {
  return mode === "display" || parsePath(here).mode === mode ? here : built;
}

// bc-hnam: how long the page waits before reading again when a read as a new
// audience failed (the reload effect in App).
const AUDIENCE_RETRY_MS = 3000;

// What load() answers for a read the page's audience moved away from while it
// was in flight: neither an answer to keep nor an outage to report. The change
// of audience reads again.
const READ_SUPERSEDED = "superseded";

const THEME = {
  "accentColor": "#1d3557",
  "showDojo": true,
  "cardVariant": 1
};

// state.ValidateTheme rejects a malformed colour on the API write path but is
// never run on load, so a hand-edited tournament.md reaches us unvalidated.
// Setting --accent to a non-colour makes every declaration reading it invalid
// at computed-value time, which silently strips the navy hero, the running
// ring and the rest, so each value is checked before it is applied. The check
// is the server's own (state.hexColorRE): a leading hash and six hex digits.
// A hashless "8e24aa" is not a CSS colour either, so admitting it would poison
// --accent exactly the way an arbitrary string does.
const HEX_RE = /^#([0-9a-fA-F]{6})$/;
export function isHexColor(hex) {
  return HEX_RE.test(hex || "");
}

// Mix a #rrggbb hex toward one end of every channel (0 = black, 255 = white),
// keeping `keep` (0..1) of the original. Returns null on malformed input so a
// caller falls back to the CSS default token. The one parse shared by both
// derived accent tokens, so they cannot drift in what they accept.
function mixHex(hex, keep, toward) {
  const m = HEX_RE.exec(hex || "");
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const mix = (c) => Math.round(toward + keep * (c - toward));
  const r = mix((n >> 16) & 255);
  const g = mix((n >> 8) & 255);
  const b = mix(n & 255);
  return "#" + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

// Darken toward black by `amount`: the filled-button hover shade
// (--accent-strong) derived from a runtime Branding accent so the hover tracks
// the configured colour instead of a hard-coded navy (mp-nubo).
function darkenHex(hex, amount) {
  return mixHex(hex, 1 - amount, 0);
}

// Tint toward white keeping `amount` of the colour: --accent-soft derived from
// the Branding accent. 0.08 is the stock pair's ratio (#1d3557 to #e7eaf3),
// which it reproduces only to within 6/255, so it serves a CUSTOM primary and
// never re-derives the stock pair (see applyTheme).
export function tintHex(hex, amount) {
  return mixHex(hex, amount, 255);
}

const sameHex = (a, b) => a.toLowerCase() === b.toLowerCase();

// mp-scf: apply tournament-configured CSS custom properties. Called once
// after tournament load and again on tournament_updated. Removes overrides
// when the theme field is absent so the CSS defaults take over.
//
// normalizeTheme (branding_theme.jsx) fills BOTH colours with the stock defaults
// whenever the operator sets any theme field, so a stored stock value means
// "not chosen", not "chosen to be navy". Without that distinction an operator
// who sets only the primary colour gets a purple accent against 61 rules
// still tinted navy, which is the desync bc-csst exists to close. A stock
// primary is left to :root for the same reason: its hand-tuned companions
// (#e7eaf3, #16263f) are what the derivations only approximate.
export function applyTheme(theme) {
  const root = document.documentElement;
  const chosen = (v, stock) => (isHexColor(v) && !sameHex(v, stock) ? v : null);
  const primary = theme ? chosen(theme.primaryColor, BRANDING_DEFAULTS.primaryColor) : null;
  if (primary) {
    root.style.setProperty("--accent", primary);
    // mp-nubo: keep the button hover shade in sync with the custom accent.
    // primary is already known to parse, so darkenHex cannot fail here.
    root.style.setProperty("--accent-strong", darkenHex(primary, 0.2));
  } else {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--accent-strong");
  }
  // An explicit non-stock soft colour wins; otherwise a custom primary derives
  // its own tint, and no custom primary means no override.
  const explicitSoft = theme ? chosen(theme.accentSoftColor, BRANDING_DEFAULTS.accentSoftColor) : null;
  const soft = explicitSoft || (primary && tintHex(primary, 0.08));
  if (soft) root.style.setProperty("--accent-soft", soft);
  else root.style.removeProperty("--accent-soft");
  document.title = (theme && theme.windowTitle) || "Bracket Creator Mobile";
}
// Expose globally so BrandingManager (loaded as a separate module) can call
// window.applyTheme() for real-time previews without duplicating the logic.
window.applyTheme = applyTheme;

// Pure helper: parse the current pathname into the App's view state.
// Extracted so it remains unit-testable; previously inlined as a
// closure in App() which prevented both reuse and isolated testing.
// decodeURIComponent throws on malformed percent-encoding (e.g. "%E0").
// parsePath runs in the popstate handler with no try/catch, so a crafted
// or truncated URL would otherwise crash back/forward navigation. Fall
// back to the raw segment rather than throwing.
function safeDecode(s) {
    try {
        return decodeURIComponent(s);
    } catch (_e) {
        return s;
    }
}

function parsePath(path) {
    if (path.startsWith("/admin")) {
      const parts = path.split("/").filter(Boolean);
      if (parts.length === 1) return { mode: "admin", admin: { kind: "dashboard" } };
      if (parts[1] === "schedule") return { mode: "admin", admin: { kind: "schedule" } };
      if (parts[1] === "calendar") return { mode: "admin", admin: { kind: "calendar" } };
      if (parts[1] === "score-editor") return { mode: "admin", admin: { kind: "scoreEditor" } };
      if (parts[1] === "import") return { mode: "admin", admin: { kind: "import" } };
      if (parts[1] === "backup") return { mode: "admin", admin: { kind: "backup" } };
      if (parts[1] === "posters") return { mode: "admin", admin: { kind: "posters" } };
      if (parts[1] === "edit-tournament") return { mode: "admin", admin: { kind: "editTournament" } };
      if (parts[1] === "create-competition") return { mode: "admin", admin: { kind: "createComp" } };
      if (parts[1] === "shiaijo" && parts[2]) {
        return { mode: "admin", admin: { kind: "shiaijo", court: safeDecode(parts[2]) } };
      }
      if (parts[1] === "competition" && parts[2]) {
        return { mode: "admin", admin: { kind: "competition", id: parts[2], section: parts[3] || "overview" } };
      }
      return { mode: "admin", admin: { kind: "dashboard" } };
    }
    // T060: `/display` family: public, no-auth, read-only consumer
    // surfaces (TV / lobby / overlay). Surface the mode here so App()
    // can short-circuit the normal viewer/admin render path. Query
    // params (?court=, ?overlay=, ?position=) are read inside
    // DisplayRoute via useQuery(): they intentionally don't shape the
    // mode token because changing query params shouldn't remount the
    // display surfaces (the SSE-driven tournament state stays alive).
    if (path === "/display" || path.startsWith("/display?")) {
      return { mode: "display" };
    }
    if (path.startsWith("/competition/")) {
      const parts = path.split("/").filter(Boolean);
      const id = parts[1];
      // mp-tidg: the 3rd segment encodes the active tab so browser
      // back/forward navigates across tabs. Decode defensively (same
      // safeDecode pattern as the shiaijo court segment above). Normalize
      // the default tab to null: the rest of the app treats "overview" as
      // the nullish default (selectTab/pathFromState), so /competition/:id
      // and /competition/:id/overview must both parse to viewerTab=null and
      // never carry two representations of the same state.
      let tab = parts[2] ? safeDecode(parts[2]) : null;
      if (tab === "overview") tab = null;
      return { mode: "viewer", viewerCompId: id, viewerTab: tab };
    }
    if (path === "/schedule") {
      return { mode: "viewer", viewerScreen: "schedule" };
    }
    if (path === "/results") {
      return { mode: "viewer", viewerScreen: "results" };
    }
    // U1: /glossary: the kendo-term reference page (rendered by
    // GlossaryPage from glossary.jsx). Public, no auth required;
    // linked from viewer home as "Help / Glossary".
    if (path === "/glossary") {
      return { mode: "viewer", viewerScreen: "glossary" };
    }
    // /reset: public password-reset surface backed by
    // POST /api/tournament/reset (handlers_reset.go). Available in
    // file mode; renders an "operator-disabled" message in locked
    // mode (the SPA learns the mode via GET /api/auth-config on App
    // mount and the backing API also 404s defensively).
    if (path === "/reset") {
      return { mode: "viewer", viewerScreen: "reset" };
    }
    if (path.startsWith("/register/")) {
      const compId = path.split("/")[2] || "";
      if (compId) return { mode: "viewer", viewerScreen: "register", viewerCompId: compId };
    }
    // bc-hnam: /reveal/<competition>, a reveal link (its key, in the
    // fragment, is taken before the first render: viewer_reveal.jsx).
    if (path.startsWith("/reveal/")) {
      const compId = safeDecode(path.split("/")[2] || "");
      if (compId) return { mode: "viewer", viewerScreen: "reveal", viewerCompId: compId };
    }
    return { mode: "viewer", viewerScreen: "home" };
}

// Pure helper: render the App's view state back into a URL pathname.
// mp-tidg: `vt` is the viewer competition tab ("overview", "bracket", …).
// overview is the default and is NOT emitted in the URL (clean root path).
// register takes precedence over vcid alone and must NOT get a tab suffix.
function pathFromState(m, vs, vcid, av, vt) {
    if (m === "admin") {
      if (av.kind === "dashboard") return "/admin";
      if (av.kind === "schedule") return "/admin/schedule";
      if (av.kind === "calendar") return "/admin/calendar";
      if (av.kind === "scoreEditor") return "/admin/score-editor";
      if (av.kind === "import") return "/admin/import";
      if (av.kind === "backup") return "/admin/backup";
      if (av.kind === "posters") return "/admin/posters";
      if (av.kind === "editTournament") return "/admin/edit-tournament";
      if (av.kind === "createComp") return "/admin/create-competition";
      if (av.kind === "shiaijo") return av.court ? `/admin/shiaijo/${encodeURIComponent(av.court)}` : "/admin";
      if (av.kind === "competition") {
        let url = `/admin/competition/${av.id}`;
        if (av.section && av.section !== "overview") url += `/${av.section}`;
        return url;
      }
      return "/admin";
    }
    if (vs === "register" && vcid) return `/register/${vcid}`;
    if (vs === "reveal" && vcid) return `/reveal/${encodeURIComponent(vcid)}`;
    if (vcid) {
      // Omit the tab segment for overview (default) so the canonical URL
      // stays clean and parsePath(pathFromState(…)) round-trips correctly.
      // encodeURIComponent mirrors the safeDecode on the parse side (and the
      // shiaijo-court segment above) so the encode/decode round-trip stays
      // symmetric even if a future tab id carries a URL-special character.
      if (vt && vt !== "overview") return `/competition/${vcid}/${encodeURIComponent(vt)}`;
      return `/competition/${vcid}`;
    }
    if (vs === "schedule") return "/schedule";
    if (vs === "glossary") return "/glossary";
    if (vs === "reset") return "/reset";
    if (vs === "results") return "/results";
    return "/";
}

// ErrorBoundary: Preact Components support componentDidCatch via the
// preact/compat layer (window.React above is aliased to preactCompat).
// On caught render exception we render a recoverable banner with a
// reload button instead of letting the whole tree go blank. Per NFR-008.
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  componentDidCatch(error) {
    console.error("App crashed:", error);
    this.setState({ error });
  }
  render() {
    if (this.state.error) {
      return React.createElement('div', { className: 'page', 'data-testid': 'error-boundary-banner', style: { padding: 24 } },
        React.createElement('div', { className: 'card card--pad-lg' },
          React.createElement('h2', null, 'Something went wrong'),
          React.createElement('p', { style: { color: 'var(--ink-3)', marginBottom: 16 } },
            'The app hit an unexpected error. Reload to try again.'),
          React.createElement('pre', {
            style: { background: 'var(--bg-2)', padding: 12, borderRadius: 6, overflow: 'auto', fontSize: 12, marginBottom: 16 }
          }, String(this.state.error?.message || this.state.error)),
          React.createElement('button', {
            className: 'btn btn--primary',
            onClick: () => window.location.reload()
          }, 'Reload')
        )
      );
    }
    return this.props.children;
  }
}

// mp-4fd: Generic notification helper. Guards: Notification API available +
// permission granted + localStorage opt-in on. The document.hidden check is
// intentionally NOT here: callers gate on it when needed (announcements) but
// the match-alert path fires even when the tab is focused (the banner + title
// provide the in-tab surface; the Notification is for backgrounded tabs).
// Exported for unit testing. NOT pure: side-effecting.
export function fireNotification(title, body, { tag } = {}) {
  if (typeof Notification === "undefined") return;
  if (Notification.permission !== "granted") return;
  let enabled = false;
  try {
    enabled = window.localStorage.getItem(LS_NOTIFICATIONS_ENABLED) === "true";
  } catch (_e) { /* storage unavailable */ }
  if (!enabled) return;
  try {
    new Notification(title, {
      tag: tag || "",
      body: body || "",
      icon: "/favicon.jpeg",
    });
  } catch (_e) { /* Notification constructor can throw in some envs */ }
}

// mp-cw1: Fire browser Notification for each newly-added announcement.
// Guards: Notification API available + permission granted + document hidden
// + localStorage toggle on. Uses tag:id to coalesce duplicate fires.
// NOT pure: reads Notification.permission, document.hidden and localStorage,
// and constructs Notification instances. Exported for unit testing (tests stub
// those globals). Callers must treat it as side-effecting.
export function fireBrowserNotifications(additions) {
  if (!document.hidden) return;
  for (const a of additions) {
    if (!a || !a.id) continue;
    fireNotification("Tournament Announcement", a.message || "", { tag: a.id });
  }
}

// mp-cw1: Given a ref holding the seen-ID Set (or null if not yet seeded) and
// a new full-list announcement snapshot, returns the additions that should
// fire a notification and updates the ref's Set in place.
//
// The FIRST call with an unseeded (null) ref is always treated as the SEED:
// every ID is recorded and NO additions are returned. The intended caller flow:
//   1. fetchAnnouncements() HTTP success → first call → seeds from HTTP response.
//   2. SSE snapshots that arrive before the HTTP seed → buffered externally in
//      pendingSseAnnouncements; replayed (second call) AFTER step 1 to detect
//      announcements added in the race window.
//   3. fetchAnnouncements() HTTP failure + buffered SSE → first call → seeds
//      from SSE (no notifications for pre-fetch announcements).
//   4. fetchAnnouncements() HTTP failure + nothing buffered → ref stays null;
//      first subsequent SSE call seeds (original fallback).
// Dismiss/clear snapshots (shrinking lists) never produce additions because
// their remaining IDs are all already seen.
export function diffAnnouncementSnapshot(seenRef, list) {
  const arr = Array.isArray(list) ? list : [];
  if (!seenRef.current) {
    seenRef.current = new Set();
    arr.forEach(a => { if (a && a.id) seenRef.current.add(a.id); });
    return []; // first snapshot is the seed: fire nothing
  }
  const seen = seenRef.current;
  const additions = arr.filter(a => a && a.id && !seen.has(a.id));
  // Mark ALL current IDs as seen (additions + existing) so a later snapshot
  // that still contains the same IDs won't re-fire.
  arr.forEach(a => { if (a && a.id) seen.add(a.id); });
  return additions;
}

// parseCourtFromSearch: read the normalized display court from the URL query
// string ('?court=A' → 'A', 'all' → 'ALL', default 'A'). Used by the display
// consumer so the bridge re-scopes when the court param changes (mp-9ukk).
//
// Delegates the query-string parse to the shared AppRouter.parseSearch (the one
// canonical implementation in router.jsx) rather than re-rolling the loop, via
// the module-level AppRouter binding (same pattern as AppRouter.route() below).
// Both bundles import router.jsx before app.jsx, so window.AppRouter
// is always set by the time this module evaluates; the fallback only guards a
// non-browser/never-rendered context and degrades to the default court.
function parseCourtFromSearch() {
  const s = typeof window !== 'undefined' ? (window.location.search || '') : '';
  const query = AppRouter && AppRouter.parseSearch ? AppRouter.parseSearch(s) : {};
  const raw = query.court || 'A';
  return raw.toLowerCase() === 'all' ? 'ALL' : raw.toUpperCase();
}

// displayShowsOverlay: whether the /display URL asks for the streaming overlay
// (`?overlay=true` or `=1`, as DisplayRoute reads it), which reads the whole
// tournament rather than one shiaijo's court feed (slimListKind).
function displayShowsOverlay() {
  const s = typeof window !== 'undefined' ? (window.location.search || '') : '';
  const query = AppRouter && AppRouter.parseSearch ? AppRouter.parseSearch(s) : {};
  return query.overlay === 'true' || query.overlay === '1';
}

// alertNamedInCompetition: an outbox alert about a match names it by `where`,
// the match's label ("Match 1"), which every competition has. The held-writes
// list names the same write "<competition> · <match>" (heldWriteWhere,
// held_writes_panel.jsx), so the alert is named the same way whenever this
// page holds the competition (the self-run walk's S7). Never by its id: a
// competition the page does not hold leaves the alert as it was, as does an
// alert that names no match. Exported for test.
export function alertNamedInCompetition(alert, competitions) {
  if (!alert || !alert.compID || !alert.matchID || !alert.where) return alert;
  const comp = (competitions || []).find((c) => c && c.id === alert.compID);
  if (!comp || !comp.name) return alert;
  return { ...alert, where: `${comp.name} · ${alert.where}` };
}

// toastQueueAlert: tell one outbox alert as a toast, its match named in the
// competition (alertNamedInCompetition) when `competitions` holds it.
function toastQueueAlert(alert, competitions) {
  const message = queueAlertMessage(alertNamedInCompetition(alert, competitions));
  if (message) pushToast(message, queueAlertToastType(alert), queueAlertToastOptions(alert));
}

// useQueueAlertToasts: the one subscriber that renders the outbox's alerts as
// toasts. An alert replayed on subscribe, raised before the tournament was
// read (`tournament` is undefined until the first answer, a tournament or
// null), waits for that read, so it is named with its competition like the
// later ones; the competitions are read when the alert comes, not when the
// subscription was made. Exported for test.
export function useQueueAlertToasts(tournament) {
  const alertCompetitionsRef = useLatestRef(tournament && tournament.competitions);
  const tournamentReadRef = useLatestRef(tournament !== undefined);
  const waitingAlertsRef = useRef([]);
  useEffect(() => {
    if (typeof window.subscribeQueueAlert !== "function") return;
    return window.subscribeQueueAlert((alert) => {
      if (tournamentReadRef.current) toastQueueAlert(alert, alertCompetitionsRef.current);
      else waitingAlertsRef.current.push(alert);
    });
    // The refs are stable; the toast queue is module-level.
  }, [tournamentReadRef, alertCompetitionsRef]);
  useEffect(() => {
    if (tournament === undefined) return;
    const waiting = waitingAlertsRef.current;
    waitingAlertsRef.current = [];
    waiting.forEach((alert) => toastQueueAlert(alert, tournament && tournament.competitions));
  }, [tournament]);
}

// bc-qttl: turn a queue alert from the outbox (api_client_queue.jsx) into operator-facing prose.
//
// The queue holds writes that have not reached the server. Every alert below but
// one is bad news about finished work, rendered as an ERROR toast (>=8s dwell,
// manual dismiss, protected from being clobbered by a later success toast)
// rather than an informational one. The exception is 'sent' (bc-offl): held
// finished results that have now landed, a success toast (queueAlertToastType).
//
// Counts are reported as FINISHED RESULTS when the alert carries any, falling
// back to changes (or taps) otherwise: an operator counts results, and a queued
// running autosave, a court move or a lineup save is not one (queuedWritesNoun,
// isFinishedResultWrite, write_result.jsx, the one owner of both). Exported for test.
export function queueAlertMessage(alert) {
  if (!alert) return null;
  const { n, one, noun } = queuedWritesNoun(alert.terminalCount, alert.count);
  // The held-write wording: "result", "tap" or "change", never "finished".
  const held = queuedWritesNoun(alert.terminalCount, alert.count, { finished: false, taps: !!alert.taps }).noun;
  if (n <= 0 && alert.kind !== "storage_full") return null;
  const detail = alert.detail ? ` (${alert.detail})` : "";
  switch (alert.kind) {
    case "tap_applied":
      // A tap the board showed as not applied, from a copy behind the
      // server, that the server applied (stage 6 review 8, m12).
      return one
        ? `A tap shown as not applied was applied after all${alert.where ? ` (${alert.where})` : ""}. Check the score.`
        : `${n} taps shown as not applied were applied after all${alert.where ? ` (${alert.where})` : ""}. Check the score.`;
    case "lineup_warning":
      // The server's own sentence: the change was kept, and it names the
      // carried lineup that could not follow it (stage 6 review 8, m7).
      return alert.detail || "The lineup change was kept, but a lineup carried from it could not follow it. Check the team's later lineups.";
    case "unreadable":
      return `${n} queued ${one ? "write" : "writes"} could not be read and ${one ? "was" : "were"} discarded. Check the affected ${one ? "match" : "matches"}.`;
    case "rejected":
      // A refusal that is a whole sentence (`sentence`, _replayRefusal in
      // api_client_requests.jsx) says what to do, so it closes the alert as it is:
      // "Re-enter it." after it could contradict it ("Check the scores and finish again").
      // Any other change (terminalCount 0: a running score write, a court move,
      // a lineup save) is a change, not a result (R5).
      {
        // A settings save made against a copy another device changed since
        // (the document doors, api_client_tournament.jsx and api_client_competitions.jsx): the way out is to open the
        // current copy and save again, never to re-enter it over theirs.
        if (alert.code === "tournament_changed") return "Tournament settings were not saved: they were changed on another device. Open them and save again.";
        if (alert.code === "awards_changed") return "The fighting-spirit awards were not saved: they were changed on another device. Open them and save again.";
        // A match write names its match (`where`, the words the outbox's
        // other alerts name it by), so a refusal told away from the match
        // says which one it is about (decision q-f6-one-message).
        const what = `${Number(alert.terminalCount) > 0 ? "A result" : "A change"}${alert.where ? ` in ${alert.where}` : ""}`;
        if (alert.sentence && alert.detail) return `${what} was refused by the server and cannot be saved. ${alert.detail}`;
        return `${what} was refused by the server${detail} and cannot be saved. Re-enter it.`;
      }
    // bc-lww1. Deliberately NOT folded into "rejected": that message ends in
    // "Re-enter it", which here would tell the operator to overwrite the newer
    // result that just won. A supersede is the one drop where re-entering is the
    // wrong move, so it gets its own wording.
    case "superseded":
      return supersededAlertText(n, one, !!alert.matchClosed);
    // bc-obox C2: a check-in another desk's later tap changed, so the later
    // tap stands; the sentence names the competitor and what they are now.
    case "checkin_superseded":
      return alert.detail || `${n} check-ins were changed on another desk. Check the list.`;
    case "server_error":
      // The outbox sends each match's writes strictly in order (bc-evts F1), so
      // a write the server keeps refusing holds back THAT match's later changes
      // until it lands or is discarded (other matches go on); the editor of the
      // match and the topbar's held-writes list offer to discard it
      // (HeldWriteDiscard, HeldWritesPanel). Taps are named as taps.
      {
        const what = one ? `a queued ${held}` : `${n} queued ${held}`;
        return `The server keeps refusing ${what}${detail}. ${one ? "It is" : "They are"} still being retried, and later changes to that match wait until ${one ? "it lands or is" : "they land or are"} discarded. If ${one ? "it never goes" : "they never go"} through, open that match, discard the held ${held} and enter ${one ? "it" : "them"} again.`;
      }
    case "auth_required":
      return `Sign in again to save ${n} pending ${held}. ${one ? "It is" : "They are"} still queued.`;
    case "storage_full":
      return "Browser storage is full, so unsaved results can no longer be kept safely. Let them sync before reloading this tab.";
    case "discarded":
      return `${n} unsaved ${noun} ${one ? "was" : "were"} discarded because the admin password changed.`;
    case "sent":
      return `${n} ${noun} sent.`;
    // bc-evts stage 3 review 10, N4: a team member the outbox treated as not
    // added (so it changed the writes naming it) was kept by the server after
    // all, or a rename of one was left unsent.
    case "member_kept":
      return "A team member this device treated as not added was kept by the server. Check the team's member names and lineups.";
    case "member_unsent":
      return "A change to a team member's name was not sent, because the member was never added. Add the member again if the name is still needed.";
    // Held finishes that landed and moved a later change (or, for the court's
    // result, a different result recorded on another device) to the match's
    // history. Recorded, so not an error: the history has the moved entry.
    case "displaced":
      return alert.byCourt > 0 && alert.byCourt === alert.count
        ? courtDisplacedAlertText(n, one)
        : displacedAlertText(n, one);
    // bc-sseq FR8: a result this device recorded, applied, that the court
    // running the match's shiaijo replaced with its own later result. Told
    // once per replaced write, as information: the court's result counts and
    // this one is in the match's history, so there is nothing to correct.
    case "court_replaced":
      return courtReplacedAlertText({ court: alert.court || "" }, alert.where || "");
    // bc-evts: taps the server did not apply this pass, one alert a match
    // (decision q-f6-one-message), naming the match; a single one says why in
    // the server's words or the outcome's, and several end on those words
    // when every tap was given the same (`sameReason`). A tap the server
    // turned away after its own answer said it landed (`turnedAway`) is told
    // away from its match, so the alert names the match and the tap.
    case "not_applied":
      return tapNotAppliedAlertText(n, one,
        tapNotAppliedText(alert.outcome, alert.where || "", alert.tap ? tapWords(alert.tap) : ""), alert.where || "",
        alert.sameReason ? tapNotAppliedText(alert.outcome) || "" : "");
    // bc-evts S5 b: a batch of taps the server refused is held, not dropped.
    case "taps_parked":
      return `The server refused ${one ? "a tap" : `${n} taps`}. ${one ? "It is" : "They are"} held and ${one ? "holds" : "hold"} back that match's later changes: open the held writes list to discard ${one ? "it" : "them"}.`;
    default:
      return null;
  }
}

// queueAlertToastType: how the one subscriber below shows a queue alert. Only
// 'sent' is good news, and 'displaced' is information (the result was saved;
// the change it moved aside is in the history), as is 'court_replaced' (the
// court's result counts and this device's is in the history); every other
// kind stays an error. Exported for test.
export function queueAlertToastType(alert) {
  if (alert && (alert.kind === "displaced" || alert.kind === "tap_applied" || alert.kind === "court_replaced")) return "info";
  // The change was kept; a carried lineup could not follow it (F5). A
  // check-in another desk changed later stands as that desk left it: the
  // screen changed under the operator, which they are warned of.
  if (alert && (alert.kind === "lineup_warning" || alert.kind === "checkin_superseded")) return "warning";
  return alert && alert.kind === "sent" ? "success" : "error";
}


// queueAlertToastOptions: the toast queue's identity and latch for a queue
// alert (bc-evts stage 6 review 12). Every kind but "N sent" is told ONCE
// (a tap_applied whose told-tap record was claimed, a displaced result, a
// refusal...), so it is latched: never replaced by a later toast, it waits
// for its dwell or a dismiss. The identity is the alert object itself (the
// outbox builds a fresh one per alert, and the buffered channel replays the
// same object), so one alert is never shown twice and two alerts with the
// same words both show. Exported for test.
const _queueAlertIds = new WeakMap();
let _queueAlertSeq = 0;
export function queueAlertToastOptions(alert) {
  if (!alert || typeof alert !== "object") return { latched: false };
  let id = _queueAlertIds.get(alert);
  if (id === undefined) {
    _queueAlertSeq += 1;
    id = `queue-alert:${alert.kind}:${_queueAlertSeq}`;
    _queueAlertIds.set(alert, id);
  }
  return { id, latched: alert.kind !== "sent" };
}

// App. `launchConfig` is auth-config's answer LaunchBoot read before mounting
// it in launch mode (null for a `mobile-app` page, which reads it itself).
function App({ launchConfig = null } = {}) {
  const [tournament, setTournament] = useState(undefined);
  // The selected competition's latest data, for the SSE handler's
  // cross-competition refetch (sharesCourtDay), which must not read a stale
  // closure.
  const selectedCompDataRef = useRef(null);
  const [loading, setLoading] = useState(true);
  const [announcements, setAnnouncements] = useState([]);
  // Hydrate the route state from the URL synchronously, BEFORE the first
  // render. The post-mount useEffect that previously did this ran AFTER
  // the URL-sync effect, so a direct load of /reset (or any non-`/`
  // path) saw the URL get overwritten back to `/` on first paint
  // because pathFromState() read the default state.
  //
  // The IIFE runs on EVERY render (JavaScript evaluates all arguments
  // eagerly), but React only uses the return value on the FIRST render: 
  // subsequent renders use the current state value and ignore the
  // initial-state argument entirely. So parsePath is called repeatedly
  // but its result is only meaningful once. If this ever becomes a
  // performance concern, convert to the lazy-initializer function form:
  // useState(() => parsePath(window.location.pathname))
  //
  // bc-hnam: a reveal link's key is taken first, before anything reads: the
  // first reads then carry it, and the fragment leaves the address bar.
  const [revealLanding] = useState(() => takeRevealLink());
  // bc-dclk: the tray's deep link (/admin?show=court-address) asks for the
  // Court address dialog. It is taken from the address bar at once and shown
  // once the organiser is signed in: at once for a signed-in page, after the
  // sign-in otherwise (the admin branch below). A sign-in cancelled drops it.
  const [courtAddressAsked, setCourtAddressAsked] = useState(() => takeCourtAddressLink());
  const initialRoute = (() => {
    try {
      return parsePath(window.location.pathname);
    } catch {
      return { mode: "viewer", viewerScreen: "home" };
    }
  })();
  // mode: viewer | admin | display.
  // "display" is the public /display family: read-only TV / lobby /
  // OBS overlay surfaces. We track it here (rather than as a sub-state
  // of viewer) so App() can short-circuit the viewer/admin auth/render
  // logic entirely; the display surfaces require no auth and don't
  // touch viewerCompId / viewerScreen.
  const [mode, setMode] = useState(initialRoute.mode || "viewer");
  // bc-dclk FR15: the tournament this page belongs to, before anything of it
  // is read. A launch names it before the App mounts (launchConfig); a
  // `mobile-app` page learns it from its own auth-config read below, or from
  // the tournament once one is created (tournament_scope.jsx).
  useState(() => learnTournamentId(launchConfig && launchConfig.tournamentId));
  // A password carried across from the other bundle's page signs this one in
  // first (takeCrossingCredential), whatever the stored copy holds or refuses,
  // unless the tournament open is already known to be another than its own.
  const [crossing] = useState(takeCrossingCredential);
  const [crossingPassword] = useState(() => {
    const id = openTournamentId();
    return crossing && (!id || crossingSignsIn(crossing, id, storedCredential().authed)) ? crossing.password : "";
  });
  // The organiser's sign-in is kept per tournament (storedCredential, which
  // reads nothing until the tournament is known and is safe where storage
  // throws): a password saved for another tournament asks for sign-in here,
  // and is left as it is.
  const [authed, setAuthed] = useState(() => (crossingPassword ? true : storedCredential().authed));
  // authedRef mirrors `authed` so the SSE handler: created once per
  // viewerCompId/mode change: observes the current auth state instead
  // of the closure-captured value from when it was attached. Without
  // the ref, a user who lands on `/admin`, signs in, and stays in
  // admin mode would keep the pre-login `authed=false` closure and
  // ignore later password_reset events. authedRef is updated in the
  // localStorage-persist effect below.
  const authedRef = useRef(authed);
  const [password, setPassword] = useState(() => crossingPassword || storedCredential().password);
  // A deep link to /admin without a sign-in opens the AuthModal at once.
  const [authPrompt, setAuthPrompt] = useState(() => initialRoute.mode === "admin" && !authed);
  // bc-hnam: who this page reads as. An admin route signed in reads with the
  // password (every admin read gets the real names); the court boards and the
  // overlay read with nothing, whatever this device holds; every other page
  // reads with the reveal keys the phone holds (api_client_requests.jsx
  // readHeaders). The keys held can change in another tab: revealVersion
  // re-asks.
  const [revealVersion, setRevealVersion] = useState(0);
  useEffect(() => onRevealKeysChange(() => setRevealVersion((v) => v + 1)), []);
  const readKind = mode === "display" ? "display" : (mode === "admin" && authed && password ? "admin" : "viewer");
  const readCredential = readKind === "admin" ? password : "";
  // A self-run tournament shows every name to every audience, so none of the
  // audience keeping below applies there: nothing is read again, no spinner
  // shows and the event stream is not reopened as the route or the sign-in
  // changes, exactly as before names could be hidden.
  const everyName = tournamentShowsEveryName(tournament);
  // The audience the page's data must have been read as (a public page's
  // names the keys held, so a key taken in another tab is a new audience).
  const audienceNow = readAudienceKey(readKind, readCredential, everyName);
  // The audience the competitions held now were read as: the page shows them
  // only while it is audienceNow (see the reload effect below), so names read
  // on an admin route never show on the public page of the same laptop, nor
  // numbers on the admin route the operator saves from.
  const [dataAudience, setDataAudience] = useState(audienceNow);
  const dataReadAsNow = everyName || dataAudience === audienceNow;
  // Whether the last read as audienceNow failed: the spinner then says the
  // page is trying again (the reload effect below).
  const [audienceReadFailed, setAudienceReadFailed] = useState(false);
  // Whether the last list-gate read failed, so a waiting screen (e.g. Schedule
  // before the whole tournament arrives) can explain the stall while offline.
  const [listReadFailed, setListReadFailed] = useState(false);
  // Set before any effect reads (a layout effect runs first), and the event
  // stream reopened with a ticket for it when it changed. Until the first read
  // of the tournament answers (`undefined`), whether it shows every name is not
  // known, so the stream asks no ticket yet (a self-run one gives none).
  const audienceSettled = tournament !== undefined;
  useLayoutEffect(() => {
    setAudienceAndReconnect(readKind, readCredential, everyName, audienceSettled);
  }, [readKind, readCredential, revealVersion, everyName, audienceSettled]);
  const [reauthPrompt, setReauthPrompt] = useState(false);
  const [viewerCompId, setViewerCompId] = useState(initialRoute.viewerCompId || null);
  // mp-tidg: tab is lifted here (not inside ViewerCompetition) so that
  // browser back/forward across tabs works: each tab push/pop is a
  // history entry owned by App, making this the single source of truth.
  const [viewerTab, setViewerTab] = useState(initialRoute.viewerTab || null);
  // When the next state→URL sync should replaceState instead of pushState.
  // A correction (an invalid/non-canonical tab rewritten to its canonical
  // path) must REPLACE the bad entry, otherwise Back returns to the invalid
  // URL which re-corrects and re-pushes: a back/forward trap (PR #307
  // review). It is armed for (a) a non-canonical landing URL: e.g.
  // /competition/:id/overview, which parsePath normalizes to viewerTab=null
  // so the initial sync rewrites to the bare path: and (b) the clamp in
  // ViewerCompetition (via handleTabChange's replace arg). Genuine tab
  // navigations leave it false and push normally. Consumed (reset to false)
  // by the sync effect only when it actually rewrites the URL.
  const replaceNextUrlSyncRef = useRef(
    typeof window !== "undefined" &&
      initialRoute.mode !== "display" &&
      window.location.pathname !==
        pathFromState(
          initialRoute.mode || "viewer",
          initialRoute.viewerScreen || "home",
          initialRoute.viewerCompId || null,
          initialRoute.admin || { kind: "dashboard" },
          initialRoute.viewerTab || null,
        ),
  );
  // Controlled-tab writer for ViewerCompetition. `replace` is true when the
  // change is a correction (clamped invalid/unavailable tab) so the URL sync
  // replaces rather than pushes; tab clicks pass false. Set explicitly on
  // every call so the flag never leaks across navigations.
  const handleTabChange = useCallback((tab, replace = false) => {
    replaceNextUrlSyncRef.current = replace;
    setViewerTab(tab);
  }, []);
  const [viewerScreen, setViewerScreen] = useState(initialRoute.viewerScreen || "home"); // home | schedule | glossary | reset | results
  const [adminView, setAdminView] = useState(initialRoute.admin || { kind: "dashboard" });
  // Mirror adminView into a ref so the long-lived SSE handler (deps
  // [viewerCompId, mode]) can read the CURRENT admin view without being
  // recreated on every navigation. Used to skip the per-event aggregate
  // refetch while the shiaijo operator console is active (mp-9h1f).
  const adminViewRef = useRef(adminView);
  useEffect(() => { adminViewRef.current = adminView; }, [adminView]);
  // T063: SSE connection status, surfaced to display surfaces so the
  // TV / lobby / overlay can render a reconnect indicator during the
  // window between EventSource error and reconnect-onopen. The
  // EventSource itself lives inside subscribeToEvents; the second
  // callback hands status events up here.
  const [sseConnected, setSseConnected] = useState(true);
  // mp-9ukk Phase 2: 3-state link indicator for the TV board.
  // 'connected' = SSE up; 'local' = operator broadcast fresh; 'stale' = no feed.
  // Derived from sseConnected + the bridge's last-broadcast recency in a tick.
  // The boolean sseConnected is kept for LobbyDisplay (unchanged scope).
  const [linkState, setLinkState] = useState('connected');
  // Shared by the display-consumer effect (on mount/court-change and its 5 s
  // ticker) and the sseConnected-sync effect below, all of which re-derive
  // linkState from the same shape. Stable identity (no deps): freshnessMs is
  // a module import, getLastBroadcastAt/setLinkState never change.
  const refreshLinkState = useCallback((connected) => {
    setLinkState(deriveLinkState({
      sseConnected: connected,
      lastBroadcastAt: getLastBroadcastAt(),
      now: Date.now(),
      freshnessMs,
    }));
  }, []);
  // mp-9ukk Phase 2: the display court parsed from ?court=. Tracked as state
  // (updated on popstate) so the display consumer effect re-runs and re-scopes
  // the bridge when the court changes without a full reload.
  const [displayCourt, setDisplayCourtState] = useState(() => parseCourtFromSearch());
  // Ref kept in sync with sseConnected so the 5 s display-mode ticker can
  // read the current value without closing over a stale copy from the effect
  // that has [mode] as its only dep. See the sync effect below.
  const sseConnectedRef = useRef(sseConnected);
  // mp-9ukk Phase 2: holds the latest competitions so the snapshot provider
  // can be registered ONCE (keyed on [mode]) and read current data through the
  // ref, instead of re-registering on every tournament update (which would
  // churn the provider and open a transient unregistered window).
  const compsRef = useRef(null);
  // Each other competition's match as last pushed (status, court, time), so a
  // score tap there does not refetch this competition's queue (queueMoveCourts).
  const foreignQueueSeenRef = useRef(new Map());
  // Per-tab client ID, generated once on mount. Used as the originator
  // identifier on password-reset POSTs so the SSE broadcast can be
  // ignored in the originating tab. Without this, the tab that just
  // submitted /reset receives its own password_reset event and the
  // handler immediately clears the localStorage credential the
  // ResetPasswordForm just wrote: kicking the operator who reset
  // straight back to the AuthModal. Survives only the tab lifetime;
  // each tab gets a fresh ID so two operators resetting from
  // different tabs both see the other's reset and log out as they
  // should.
  const [clientId] = useState(() => ((typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : `c${Date.now()}-${Math.random().toString(36).slice(2, 10)}`));
  // The long-lived SSE handler reads it through this ref.
  const clientIdRef = useRef(clientId);
  // mp-cw1: Unix-ms timestamp of when this viewer session mounted. Used to
  // distinguish pre-existing announcements (sentAt ≤ mount time) from
  // announcements created after the viewer opened the tab (sentAt > mount
  // time). Post-mount IDs are excluded from the HTTP seed so the buffered
  // SSE replay still fires notifications for them. Stored as a number so
  // the filter can use Date.parse() for correct cross-format comparison
  // (Go RFC3339Nano may omit fractional seconds; lexicographic string
  // comparison of "…Z" vs "….500Z" is incorrect: 'Z' > '.' in ASCII).
  const [mountTime] = useState(Date.now);
  const mountTimeRef = useRef(mountTime);
  // Set of announcement IDs already seen by this session. Seeded by the
  // initial HTTP fetchAnnouncements response (pre-mount IDs only) so a
  // page-reload does NOT re-fire for already-active announcements, and an
  // announcement created in the mount→fetch race window still fires.
  const seenAnnouncementIds = useRef(null); // lazily initialised to a Set below
  // Holds the latest SSE announcement snapshot received before the HTTP seed
  // has settled. Full snapshots are idempotent: only the latest matters.
  const pendingSseAnnouncements = useRef(null);

  // Auth-mode discovery (file vs. locked). Fetched once on App mount
  // from GET /api/auth-config. Starts as null ("loading") so that
  // CreateTournament can gate its submit until the mode is known: 
  // a locked-mode deployment would otherwise render as file-mode
  // and omit X-Tournament-Password on the bootstrap POST. The
  // useEffect below always resolves the null state (success or
  // fail-open) within one HTTP round-trip.
  // In launch mode it is LaunchBoot's answer from the start.
  const [authConfig, setAuthConfig] = useState(launchConfig || undefined);
  // `unanswered`: nobody said it (readAuthConfig's file-mode default, or
  // LaunchBoot's OUTAGE_CONFIG), so it stands only until the server is heard
  // from: askServerConfig then reads the server's own.
  const configUnanswered = !!(authConfig && authConfig.unanswered);
  const configAskedRef = useRef(false);
  const authPromptRef = React.useRef(false);

  // The queue, the toast shown and its timers are toast_queue.jsx's, so they
  // survive the admin<->viewer switch that remounts <Toast>. `opts.id` dedupes
  // by identity; `opts.latched` marks a notice told once.
  const showToast = (message, type = 'success', opts) => {
    pushToast(message, type, opts);
  };

  // bc-qttl: the offline write queue has no other way to reach the operator.
  // It is a plain module that runs at load time, so it cannot call showToast
  // (a closure in this component) and there is no global toast bus. It
  // publishes alerts instead, and this is the one subscriber that renders them.
  //
  // The channel BUFFERS alerts raised before any subscriber exists, which is
  // load-bearing here: the queue rehydrates from localStorage at module load,
  // long before App mounts, so the "results were discarded" alert is always
  // raised before this effect can run. Subscribing replays it.
  useQueueAlertToasts(tournament);

  // Sync state to URL whenever it changes. Uses the AppRouter.route()
  // helper (preact-router-backed) which mirrors history.pushState while
  // also notifying any mounted Routers: letting <Router>-driven
  // listeners react to programmatic navigation without a separate
  // popstate dispatch.
  // A mode of the other bundle (modeCrossesBundle) loads its page afresh: the
  // page of the mode's URL, or this one again when the address bar already
  // shows a page of that mode (back or forward across /admin, crossingUrl), carrying the organiser's
  // password with it (handCredentialAcross). The URL sync below stands aside.
  // Writes the load would lose are asked about first (askBeforeCrossing), once
  // while the question is open; Stay goes back to the last mode this bundle
  // showed (ownModeRef; when the first mode already crosses, the other one,
  // which is this bundle's). The answer is judged on what the page holds when
  // it comes (crossingRef), not on what it held when asked.
  const crossingRef = useRef({ mode, viewerScreen, viewerCompId, adminView, viewerTab, authed, password });
  useLayoutEffect(() => {
    crossingRef.current = { mode, viewerScreen, viewerCompId, adminView, viewerTab, authed, password };
  });
  const ownModeRef = useRef(mode === "admin" ? "viewer" : "admin");
  const crossingAskedRef = useRef(false);
  useEffect(() => {
    if (!modeCrossesBundle(mode)) {
      ownModeRef.current = mode;
      return;
    }
    if (crossingAskedRef.current) return;
    crossingAskedRef.current = true;
    askBeforeCrossing().catch(() => false).then((go) => {
      crossingAskedRef.current = false;
      const now = crossingRef.current;
      if (!modeCrossesBundle(now.mode)) return;
      if (!go) {
        // After a back or forward press the address bar still shows the other
        // bundle's page: the URL sync replaces that entry with this page's path,
        // keeping the history ahead of it, rather than pushing a new one.
        if (modeCrossesBundle(parsePath(window.location.pathname).mode)) replaceNextUrlSyncRef.current = true;
        setMode(ownModeRef.current);
        return;
      }
      const here = window.location.pathname;
      const url = crossingUrl(now.mode, here, pathFromState(now.mode, now.viewerScreen, now.viewerCompId, now.adminView, now.viewerTab));
      handCredentialAcross(url, now.authed ? now.password : "", openTournamentId());
      window.location.reload();
    });
  }, [mode, viewerScreen, viewerCompId, adminView, viewerTab, authed, password]);

  useEffect(() => {
    // Display mode doesn't have an internal state machine: the URL is
    // already at /display?... and DisplayRoute reads the query params
    // on its own. Skip URL syncing here to avoid stripping the
    // query string (pathFromState only emits the path, not the query).
    if (mode === "display") return;
    if (modeCrossesBundle(mode)) return;
    const url = pathFromState(mode, viewerScreen, viewerCompId, adminView, viewerTab);
    if (window.location.pathname !== url) {
      // Consume the replace flag only when we actually rewrite, so a no-op
      // pass (e.g. the mount render before a clamp resolves) doesn't drop it.
      const replace = replaceNextUrlSyncRef.current;
      replaceNextUrlSyncRef.current = false;
      if (AppRouter && AppRouter.route) {
        AppRouter.route(url, replace);
      } else if (replace) {
        history.replaceState(null, "", url);
      } else {
        history.pushState(null, "", url);
      }
    }
  }, [mode, viewerScreen, viewerCompId, adminView, viewerTab]);

  // The popstate handler is preserved as a fallback for back/forward
  // navigation. preact-router would also fire its own listeners on
  // history changes, but our App owns the routing-state-of-record so
  // we keep this explicit. (The previous implementation used the same
  // pattern; we did not remove it because the App's state machine is
  // richer than what's encodable in path components.)
  useEffect(() => {
    const handlePop = () => {
      const route = parsePath(window.location.pathname);
      if (route.mode === "admin") {
        setMode("admin");
        if (route.admin) setAdminView(route.admin);
      } else if (route.mode === "display") {
        setMode("display");
        // Re-read the court so an in-place back/forward to a different
        // ?court= re-scopes the bridge (the display effect depends on it).
        setDisplayCourtState(parseCourtFromSearch());
      } else {
        setMode("viewer");
        setViewerCompId(route.viewerCompId || null);
        setViewerTab(route.viewerTab || null);
        setViewerScreen(route.viewerScreen || "home");
      }
    };
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
  }, []);

  useEffect(() => {
    // Guard localStorage writes with try/catch. In private-browsing
    // and storage-denied contexts (Safari ITP, Firefox strict mode,
    // certain enterprise policies) localStorage.setItem throws a
    // SecurityError or QuotaExceededError. Without the guard, a storage
    // failure here would propagate out of the effect and crash the React
    // tree. The credential is lost on page reload in those contexts (a load
    // of the other bundle's page carries it: handCredentialAcross), but
    // the session continues: the user just re-authenticates after
    // closing the tab (same experience as if cookies were blocked).
    // bc-dclk FR15: kept for the open tournament; nothing is written while
    // the page does not yet know it (storeCredential, tournament_scope.jsx).
    storeCredential(authed, password);
    // bc-qttl: a queued write refused with 401 is PARKED, not dropped, and
    // holds the password it was enqueued with, so it can never succeed until it
    // is re-stamped. Hand it the credential just authenticated. A no-op
    // (returns 0, touches nothing) when no write is parked, which is the normal
    // case, so this is safe to run on every auth/password change.
    if (authed && password && window.API && window.API.resumeAfterAuth) {
      window.API.resumeAfterAuth(password);
    }
    // Keep the ref in lockstep so the long-lived SSE handler below
    // can read the current value without being recreated on every
    // sign-in/sign-out.
    authedRef.current = authed;
  }, [authed, password]);

  useEffect(() => { document.documentElement.style.setProperty("--accent", THEME.accentColor); }, []);

  // bc-qttl: the write queue can park on a 401 while `authed` is still true (the
  // credential changed server-side without this tab seeing a password_reset
  // broadcast). The pill then says "Sign in to save" but no sign-in control
  // exists, because AuthModal is gated on !authed. This handle is what the admin
  // chrome and the sync pill call to reach it, so re-authenticating never has to
  // go through sign-out, which would discard the very writes being rescued.
  useEffect(() => {
    window.requestReauth = () => setReauthPrompt(true);
    return () => { delete window.requestReauth; };
  }, []);

  // dropStaleCredential: the organiser's saved password is no longer the
  // server's (another admin reset it, or a read just answered 401 with it).
  // The credential is cleared so the next request does not 401 again, the page
  // leaves the admin audience, and the AuthModal opens so the operator notices
  // at once. bc-qttl: the queued writes are scrubbed of it and PARKED, never
  // destroyed: nobody here chose to discard anything, and the password was the
  // secret, not the results; they resume when the operator signs in again.
  // Asked by the password_reset push and, through onCredentialRefused, by
  // a read or an event-stream ticket the server refused (api_client_requests.jsx
  // noteRefusedCredential), so a stale password is never shown as "no tournament".
  const dropStaleCredential = () => {
    if (!authedRef.current) return;
    setAuthed(false);
    setPassword("");
    if (window.API && window.API.parkQueueForReauth) window.API.parkQueueForReauth();
    // bc-slim FR16: the tournament stored on the tablet goes with the sign-in
    // that read it, here as on sign-out, so a device locked out by a password
    // reset keeps no organiser view (every name, hidden draws). Not waited
    // for: the operator page stays loaded, and the delete never rejects.
    if (window.operatorSnapshot) window.operatorSnapshot.clear();
    // The open tournament's saved sign-in only (safe where storage throws;
    // the in-memory state above is the load-bearing fix anyway).
    forgetStoredCredential();
    if (mode === "admin") {
      // On the operator bundle's page the prompt opens over the viewer home
      // at /admin, as a sign-in deep link does: leaving admin mode would load
      // the viewer page, which would not open it.
      if (!modeCrossesBundle("viewer")) setMode("viewer");
      setAuthPrompt(true);
      authPromptRef.current = true;
    }
  };
  const dropStaleCredentialRef = useLatestRef(dropStaleCredential);
  useEffect(() => onCredentialRefused(() => dropStaleCredentialRef.current()), [dropStaleCredentialRef]);

  // A refreshed tournament never puts a live score back to an older state
  // under a score editor (keepNewerTournament, patch.jsx): the admin's
  // refreshes and this load both feed the Scores tab, and two of them can be
  // in flight at once.
  const updateTournament = useCallback((next) => setTournament((prev) => keepNewerTournament(prev, next)), []);

  // The tournament the snapshot's name mask asks about self-run
  // (court_bridge.jsx), the display's console boards (below) and the first
  // load's stored copy (openStoredList) are read from.
  const tournamentRef = useLatestRef(tournament);

  // The SSE effect's refetch gates (createRefetchGate, refetch_gate.jsx), told of the
  // reads made outside it: listGateRef the tournament's (load below), and
  // detailGateRef the open competition's detail, as { compId, gate }. Null
  // while no SSE effect runs.
  const listGateRef = useRef(null);
  const detailGateRef = useRef(null);
  // What the page already holds, for a gate made after the read (the first
  // load can finish before the SSE effect runs, and a change of competition
  // or mode makes new gates): the seq of the list's last read, and the open
  // competition's as { compId, seq }. A gate seeds itself from them as it is
  // made and hands its applied seq back as it goes, so its first event never
  // fetches what the page holds already.
  const listSeedRef = useRef(0);
  const listReadOwedRef = useRef(false);
  const detailSeedRef = useRef({ compId: null, seq: 0 });

  // bc-dclk: a first read of the list that failed says nothing about whether
  // the folder is empty, so in launch mode it never draws the create form (the
  // render below). Set by a read that failed before any read answered, and
  // cleared by the first that answers.
  const [listUnread, setListUnread] = useState(false);
  // Bracket Creator was stopped from the page that waits (LaunchUnreadWayOut).
  const [launchStopped, setLaunchStopped] = useState(false);
  const listAnsweredRef = useRef(false);

  // bc-slim: which list the page reads (slimListKind, viewer_window.jsx): the
  // public home reads the window, a single-court display its shiaijo's court
  // feed, every other page the whole tournament, each when it opens. fetchList
  // reads the kind current when it is called and the answer names it
  // (`listKind`), so an answer read for another screen is never shown on this
  // one (showList, load) and a change of kind reads again (the effect after the
  // SSE one).
  const fullListWanted = useFullListWanted();
  const listKind = slimListKind({ mode, viewerScreen, viewerCompId, displayCourt, displayOverlay: displayShowsOverlay() });
  const listKindRef = useLatestRef(listKind);
  // The aggregate the home also reads while a screen on it wants it
  // (useWantFullList: the watchlist once a visitor follows someone or opens
  // its picker), beside the window, kept in its own effect and keyed by the
  // audience it was read as so another audience's read is never shown. The
  // SSE effect patches it and asks fullGateRef.current for refetches.
  const [fullRead, setFullRead] = useState(null);
  const fullList = fullRead && fullRead.audience === audienceNow ? fullRead.list : null;
  const fullGateRef = useRef(null);

  // readListFor sends the read of a list kind: the window (with the court and
  // time this device still has queued, as on every other read), a court feed,
  // or the aggregate.
  const readListFor = (kind) => readListOfKind(kind, {
    api: window.API,
    readWindow: () => fetchViewerWindow({ overlay: (c) => _overlayPendingFields(c) }),
  });

  // bc-slim FR16: the operator's stored copy (operator_snapshot.jsx, loaded
  // by the operator bundle alone), on a signed-in admin route only. A public
  // page holds none.
  const operatorCopy = () => (mode === "admin" && authed && window.operatorSnapshot) || null;
  useEffect(() => {
    if (mode === "admin" && authed && window.operatorSnapshot) window.operatorSnapshot.load();
  }, [mode, authed]);

  // openStoredList: a read of the list failed before any answered; show the
  // stored copy read as this audience, if the tablet holds one, and resume the
  // stream and the list gate from the place it holds, so the hub replays what
  // happened since. Answers whether it did. Every such failure asks, not the
  // first alone: a `mobile-app` page can fail its first read before auth-config
  // has told it whose sign-in and copy to open (bc-dclk FR15).
  const openStoredList = async () => {
    const snap = operatorCopy();
    if (!snap || listAnsweredRef.current || tournamentRef.current) return false;
    const readAs = currentReadAudienceKey();
    const stored = await snap.openList(readAs);
    if (!stored) return false;
    if (listAnsweredRef.current || currentReadAudienceKey() !== readAs) {
      // A read landed meanwhile, which is newer, or the page reads as another
      // audience now.
      snap.closeList();
      return false;
    }
    seedEventResume(stored.resume);
    const seed = snap.seedFor(stored);
    if (listGateRef.current) listGateRef.current.seed(seed);
    else listSeedRef.current = seed;
    holdReadSeq(stored.tournament, stored.seq, stored.run);
    applyTheme(stored.tournament.theme);
    setTournament((prev) => prev || stored.tournament);
    // The page waits for data read as this audience (dataReadAsNow): this is.
    setDataAudience(readAs);
    setLoading(false);
    return true;
  };

  // fetchList reads the tournament and its competitions and answers the
  // tournament with its competitions set, or null when no tournament is
  // configured. The answer is covered only up to the lower of the two reads'
  // seqs (bc-sseq FR4), so that is the seq it holds (read_seq.jsx). It shows
  // nothing: showList does, so the list gate can leave an answer unshown. A
  // read that failed REJECTS, after the page's own state is tended, so whoever
  // asked sees the failure and logs it.
  const fetchList = async () => {
    try {
      const t = await window.API.fetchTournament();
      // null = no tournament configured yet: fetchTournament returns null for
      // the bootstrap state (a 200 with a null body on newer servers, or a 404
      // on older ones). Open the create-tournament gate without logging an error.
      if (!t || t.error) return null;
      const kind = listKindRef.current;
      const comps = await readListFor(kind);
      // bc-dclk FR15: another tournament's answer (a read sent before the page
      // held one) is never shown, nor stored as this one's: the page reloads.
      if (noteTournamentNamed(t.id)) return READ_SUPERSEDED;
      t.competitions = comps;
      t.listKind = kind;
      // bc-slim FR17: the two reads' seqs are places in one stream only when
      // they name the same run (a server restarted between them did not), so
      // the joined answer holds a run only then (read_seq.jsx).
      const run = readRunOf(t) === readRunOf(comps) ? readRunOf(t) : "";
      return holdReadSeq(t, Math.min(readSeqOf(t), readSeqOf(comps)), run);
    } catch (e) {
      // The page took another password while the read was out: read with it.
      if (e && e.code === CREDENTIAL_REPLACED) return fetchList();
      // A failed fetch (network, 5xx) says nothing about whether a tournament
      // exists, so it never opens the create-tournament gate over one already
      // shown: a failed RELOAD (every SSE event runs one) keeps the last good
      // data, and the connection indicator reports the outage. Only the FIRST
      // load moves undefined to null here, so the gate opens instead of
      // spinning; only the server's own "no tournament" answer replaces a
      // loaded one.
      // A refused password says nothing about whether a tournament exists
      // either: dropStaleCredential has taken the page off the admin audience,
      // and that change of audience reads again.
      // bc-slim FR16: on an operator's tablet the first load that fails opens
      // the stored copy instead, with its time (operator_snapshot.jsx).
      if (!(e && e.code === CREDENTIAL_REFUSED)) {
        const opened = await openStoredList();
        if (!opened) {
          setTournament((prev) => prev || null);
          if (!listAnsweredRef.current) setListUnread(true);
        }
      }
      setLoading(false);
      throw e;
    }
  };

  // askServerConfig: the server's own auth-config in place of one nobody gave
  // (configUnanswered), asked as a list read answers, "no tournament"
  // included, and by the two effects after the auth-config one.
  const askServerConfig = () => {
    if (!configUnanswered || configAskedRef.current) return;
    configAskedRef.current = true;
    window.API.fetchAuthConfig()
      .then((cfg) => { if (cfg && !cfg.unanswered) setAuthConfig(cfg); })
      .catch(() => { /* a launch that did not answer: asked again later */ })
      .finally(() => { configAskedRef.current = false; });
  };
  const askServerConfigRef = useLatestRef(askServerConfig);

  // showList shows what fetchList answered, read as the audience `readAs`.
  // bc-hnam: an answer read as another audience than the page reads as now
  // (the route changed meanwhile) is dropped: the change of audience reads
  // again. It answers the tournament it showed, true when no tournament is
  // configured, and READ_SUPERSEDED for an answer it dropped.
  const showList = (t, readAs) => {
    setLoading(false);
    if (t === READ_SUPERSEDED || currentReadAudienceKey() !== readAs) return READ_SUPERSEDED;
    // bc-slim: a list read for another screen (the window, a court feed or
    // the whole tournament) is not this one's: the change of kind reads again.
    if (t && t.listKind && t.listKind !== listKindRef.current) return READ_SUPERSEDED;
    setListReadFailed(false);
    listAnsweredRef.current = true;
    setListUnread(false);
    // bc-dclk FR15: the server's own answer names the tournament (one created
    // in a folder that named none, or the one this page had only assumed). The
    // stored copy never does: it is the device's word.
    if (t) learnTournamentId(t.id);
    askServerConfigRef.current();
    if (!t) {
      setTournament(null);
      return true;
    }
    // A display takes the fetch whole (no score editor reads it, and a reload
    // must discard its optimistic broadcast overlay, see below), except a
    // match that follows the court console's unsent taps: it is kept over a
    // running or scheduled copy no newer until its taps are answered or the
    // console's mark expires: no board for freshnessMs (consoleBoardExpired,
    // data.jsx, asked through keepConsoleBoards, patch.jsx; bc-dfol). The
    // release itself waits as well for an unanswered ask (the ticker below).
    if (mode === "display") setTournament((prev) => keepConsoleBoards(prev, t, Date.now(), freshnessMs));
    else updateTournament(t);
    applyTheme(t.theme); // mp-scf: apply custom colors
    // bc-slim FR16: the whole tournament an operator read is stored on the
    // tablet, with the place in the stream it holds.
    const snap = operatorCopy();
    if (snap && t.listKind === LIST_AGGREGATE) snap.keepList(t, { seq: readSeqOf(t), run: readRunOf(t), audience: readAs });
    return t;
  };

  // load is every read of the list the page makes outside the list gate. It
  // fetches and shows the list as the gate's read does, except that a failed
  // read is logged and answers false (the reload effect below waits for a
  // truthy answer, reports false and ignores READ_SUPERSEDED), and an answer
  // older than one the gate already applied is dropped like the gate's own
  // late answer (createRefetchGate, refetch_gate.jsx): shown, it would put older data
  // back while the gate's applied seq stayed above it, so the events up to that
  // seq would read as covered and nothing would heal the screen. It tells the
  // list gate the seq of a read it showed, or keeps it for a gate made later.
  const load = async () => {
    const readAs = currentReadAudienceKey();
    let read;
    try {
      let fetched = await fetchList();
      // A read that was out when the page changed list kind (bc-slim) holds
      // the kind it was sent for, which showList would drop, and nothing else
      // reads again for a page still holding no tournament (the kind effect
      // waits for one) or reloading as another audience: so read the kind now
      // current before showing anything.
      while (fetched && fetched.listKind && fetched.listKind !== listKindRef.current) fetched = await fetchList();
      const gate = listGateRef.current;
      read = gate && gate.late(readSeqOf(fetched)) ? showList(READ_SUPERSEDED, readAs) : showList(fetched, readAs);
    } catch (e) {
      console.error("Failed to load tournament", e);
      return false;
    }
    if (read && typeof read === "object") {
      if (listGateRef.current) listGateRef.current.applied(readSeqOf(read));
      else listSeedRef.current = readSeqOf(read);
    }
    return read;
  };

  // The list gate's two halves (createRefetchGate, refetch_gate.jsx): fetchListRef
  // reads, and takeList, called as the read is sent, answers what shows it
  // (false when it dropped the answer). A refused password is no failure of
  // the read: the audience change that follows reads again, so the gate must
  // not retry it.
  const fetchListRef = useLatestRef(() => fetchList().catch((e) => {
    if (e && e.code === CREDENTIAL_REFUSED) return READ_SUPERSEDED;
    throw e;
  }));
  const showListRef = useLatestRef(showList);
  const takeList = useCallback(() => {
    const sentAs = currentReadAudienceKey();
    return (t) => showListRef.current(t, sentAs) !== READ_SUPERSEDED;
  }, [showListRef]);

  // The effects below run load() as it is now, never re-running for it.
  const loadRef = useLatestRef(load);
  useEffect(() => { loadRef.current(); }, [loadRef]);

  // What the home reads (bc-slim): its board the window, and, while a screen
  // on it wants the whole tournament (fullList), every other part of it the
  // aggregate, as before the window. Memoized so a render that changed
  // neither hands the home the same tournament.
  const homeTournament = React.useMemo(
    () => (tournament && fullList ? { ...tournament, competitions: fullList } : tournament),
    [tournament, fullList]
  );
  const windowCompetitions = tournament && tournament.listKind === LIST_WINDOW ? tournament.competitions : null;

  // Pace projections move on with the clock on the pace tick. The tournament
  // refetch that keeps shared-court pace drift current runs on the same period
  // from the SSE effect below, through its gates and jitter. Built from
  // homeTournament so a watched match outside the home's slim window still
  // gets its projected time in MatchViewerModal.
  const viewerPaceLookup = useCourtPaceLookup(mode === "viewer" ? homeTournament?.competitions : null);
  const paceLookup = mode === "viewer" ? viewerPaceLookup : null;

  // mp-9ukk Phase 2: display-mode BroadcastChannel consumer.
  //
  // When mode === "display" this effect:
  //   1. Opens a bridge and posts a snapshot-req for the display's court so
  //      any open operator tab can reply with the competition data, and an
  //      alive-req, which the court console running the shiaijo in a tab of
  //      this device answers (bc-dkal).
  //   2. Subscribes to broadcast messages:
  //      - 'alive'    : that console is open; re-derive the dot at once.
  //      - 'patch'    : apply the match patch into the in-memory tournament
  //                     tree via the tree-level adapter (applyPatchToTree).
  //      - 'snapshot' : bootstrap tournament.competitions when the display
  //                     loaded offline or before the server fetch resolved.
  //   3. Runs a 5 s interval tick that re-derives linkState from sseConnected
  //      + the bridge's last-broadcast recency, and asks alive-req again (as
  //      does the page being shown again).
  //
  // On reconnect the SSE event effect fires maybeLoad() (a stream reopened
  // after a loss), which replaces the in-memory tree with server truth: the
  // optimistic broadcast overlay is discarded, except a match that follows the
  // court console's unsent taps, kept over a running or scheduled copy no newer
  // (keepConsoleBoards, bc-dfol). The tick below releases such a match back
  // to the server copy it held before (its consoleBase) once the console is
  // gone, no board for freshnessMs and an ask since then unanswered
  // (consoleBoardExpired), and asks for a refetch; so does a board that takes a
  // match back to a lower scoreVersion (boardLowersVersion).
  //
  // Snapshot fallback: the standard load() above already runs on mount
  // and populates tournament. If the server is unreachable on first load,
  // load() catches and sets tournament=null (a failed reload keeps the
  // last good data instead). The snapshot handler below
  // bootstraps from the operator tab's reply instead, using the court
  // slice of competitions. We set a synthetic tournament so the display
  // can render.
  useEffect(() => {
    if (mode !== 'display') return;

    // The display court is tracked as state (parseCourtFromSearch, updated on
    // popstate) and is a dependency of this effect, so the bridge re-scopes
    // when ?court= changes without a full reload.
    const court = displayCourt;

    // Scope the inbound recency clock to this display court so a patch for
    // a different court does not falsely advance the local dot to 'local'.
    // setDisplayCourt resets the recency clock when the court actually changed.
    setDisplayCourt(court);

    // Re-derive linkState immediately (rather than waiting up to 5 s for the
    // ticker below) so switching ?court= does not keep showing the PREVIOUS
    // court's dot state. This reads the recency clock setDisplayCourt just
    // reset above, so a fresh court starts from its own (blank) state.
    refreshLinkState(sseConnectedRef.current);

    // Use the module-level singleton (shared with api_client's publisher in
    // the same tab) so only one BroadcastChannel is opened per tab.
    // Post snapshot-req so any open operator tab can reply with court data.
    bridge.publish('snapshot-req', court, '', null);
    // Ask whether the court console that runs this shiaijo is open on this
    // device (bc-dkal): it answers 'alive' and sends its kept boards again.
    // Asked now, on every tick below and when the page is shown again, so the
    // dot is amber at once after a cold load or a court switch and stays so
    // while the console is open, however quiet its operator is. The display
    // asks rather than the console beating: a browser slows the timers of a
    // covered or background tab, which the console often is on a one-computer
    // court, but not its message handling.
    const askAlive = () => bridge.publish('alive-req', court, '', null);
    askAlive();
    const onVisible = () => {
      if (document.visibilityState === 'visible') askAlive();
    };
    document.addEventListener('visibilitychange', onVisible);

    // A refetch of the list through the SSE effect's gate (or a plain load
    // before that effect runs): the server's word on a match the console's
    // board took back to a lower version, or released.
    const askListRefetch = () => {
      const gate = listGateRef.current;
      if (gate) gate.now();
      else Promise.resolve(loadRef.current()).catch((err) => console.error('Tournament refresh failed:', err));
    };

    const unsub = bridge.onMessage((msg) => {
      if (msg.type === 'alive') {
        // The console answered: the bridge has moved the recency clock, so
        // the dot turns amber now rather than at the next tick.
        if (msg.court === court) refreshLinkState(sseConnectedRef.current);
        return;
      }
      if (msg.type === 'patch') {
        // Strict court match: a message with no court (unscoped) or a
        // different court is dropped, never applied to this court's board.
        if (msg.court !== court) return;
        const lowers = boardLowersVersion(tournamentRef.current, msg);
        setTournament(prev => applyPatchToTree(prev, msg));
        if (lowers) askListRefetch();
        return;
      }
      if (msg.type === 'snapshot' && msg.payload) {
        // Strict court match: a message with no court (unscoped) or a
        // different court is dropped, never applied to this court's board.
        if (msg.court !== court) return;
        // Bootstrap or fill gap from the operator tab's court snapshot.
        // We build a minimal tournament wrapper: the display only reads
        // tournament.name/courts for the header and tournament.competitions
        // for match rendering.
        setTournament(prev => {
          // Pure merge policy lives in court_bridge.mergeSnapshotIntoTree (so it
          // is unit-testable apart from this effect). The try/catch is a backstop
          // so a future malformed snapshot can never crash the display board.
          try {
            return mergeSnapshotIntoTree(prev, msg.payload, { connected: sseConnectedRef.current });
          } catch (e) {
            console.error('court_bridge: snapshot merge failed:', e);
            return prev;
          }
        });
      }
    });

    // Tick: re-derive linkState every 5 s so the dot transitions promptly
    // when the broadcast recency crosses the freshnessMs threshold.
    // The ticker reads sseConnectedRef.current (a ref kept in sync by a
    // dedicated effect) so the interval closure is never stale. sseConnected
    // is intentionally left OUT of this effect's deps so re-opening the bridge
    // does not drop in-flight snapshot replies.
    // The same tick releases a match whose console board stopped coming for
    // freshnessMs after an earlier tick's ask went unanswered (the court
    // console is gone: the dot turns red at the same moment) back to its
    // consoleBase, and asks the server for the match.
    let lastTickAskAt = null;
    const ticker = setInterval(() => {
      refreshLinkState(sseConnectedRef.current);
      const now = Date.now();
      const prevAskAt = lastTickAskAt;
      const held = tournamentRef.current;
      if (held && releaseConsoleBoards(held, now, freshnessMs, prevAskAt) !== held) {
        setTournament(prev => releaseConsoleBoards(prev, now, freshnessMs, prevAskAt));
        askListRefetch();
      }
      // Asked whether the link is up or not: the console's answer also sends
      // its kept boards again, which keeps their followsConsoleAt fresh.
      // Recorded after the expiry check so a throttled tick cannot drop a live
      // console's board before this ask is answered.
      askAlive();
      lastTickAskAt = now;
    }, 5000);

    return () => {
      unsub();
      // Do NOT close the shared bridge here: it is shared with api_client's
      // publisher in the same tab. Only unsubscribe the display listener.
      setDisplayCourt(null);
      clearInterval(ticker);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // mode + displayCourt are in deps so the effect re-runs (re-scoping the
    // bridge: snapshot-req, recency clock, and the inbound court guard) when
    // the user leaves display mode or switches ?court= in place. sseConnected
    // is NOT in deps deliberately: re-opening the bridge on every SSE flip
    // would drop all in-flight snapshot replies.
  }, [mode, displayCourt, refreshLinkState, tournamentRef, loadRef]);

  // mp-9ukk Phase 2: ref sync + linkState re-derivation on every sseConnected
  // or mode change. sseConnectedRef is updated first (before the mode guard)
  // so the ref stays in sync in all modes, not just display mode. The
  // linkState derivation then fires only in display mode: this catches the
  // moment SSE reconnects (sseConnected flips true) so the dot goes green
  // immediately without waiting for the 5 s ticker.
  useEffect(() => {
    sseConnectedRef.current = sseConnected;
    if (mode !== 'display') return;
    refreshLinkState(sseConnected);
  }, [sseConnected, mode, refreshLinkState]);

  // Keep compsRef in sync with the latest competitions so the snapshot
  // provider (registered once below) always answers with current data.
  useEffect(() => { compsRef.current = (tournament && tournament.competitions) || null; }, [tournament]);

  // mp-9ukk Phase 2: operator-tab snapshot provider.
  //
  // When the app is in admin or viewer mode (i.e. NOT display mode) register a
  // snapshot provider so the bridge can auto-reply to display-tab snapshot-req
  // messages. It is registered ONCE per mode and reads the live competitions
  // through compsRef, so a tournament update never transiently unregisters it
  // (which could drop a snapshot-req landing during a re-register window).
  //
  // The provider returns only the competitions for the requested court so the
  // payload is bounded (one court's slice rather than all courts). When there
  // is no data yet, or no court match, it returns null and the bridge stays
  // silent.
  useEffect(() => {
    if (mode === 'display') {
      // Display tabs do not answer snapshot requests.
      setSnapshotProvider(null);
      return;
    }
    setSnapshotProvider((court) => {
      const comps = compsRef.current;
      if (!court || !comps) return null;
      const slice = comps.filter(c => {
        // A competition belongs to a court when ANY of its pool or bracket
        // matches are assigned to that court. Quick check: if the comp
        // exposes a courts[] array use it; otherwise scan poolMatches.
        if (c.courts && Array.isArray(c.courts) && c.courts.includes(court)) return true;
        if (c.poolMatches && c.poolMatches.some(m => m.court === court)) return true;
        if (c.bracket && Array.isArray(c.bracket.rounds)) {
          for (const round of c.bracket.rounds) {
            if (Array.isArray(round) && round.some(m => m.court === court)) return true;
          }
        }
        return false;
      });
      return slice.length > 0 ? slice : null;
    }, () => tournamentRef.current, () => compsRef.current);
    return () => setSnapshotProvider(null);
  }, [mode, tournamentRef]);

  // mp-9h1f: while the shiaijo operator console is active (admin mode + shiaijo
  // view) the SSE handler skips its per-event aggregate refetch: the console
  // keeps itself live via its own court-scoped feed, so the operator's tablet
  // stops re-downloading every court on every score. Catch the aggregate back up
  // whenever we LEAVE that console state, by ANY path: navigating to another
  // admin view (adminView.kind change) OR switching out of admin mode entirely
  // (logout, Public-viewer, popstate to a viewer route: all change `mode` while
  // adminView.kind can stay "shiaijo"). Tracking the combined boolean and
  // depending on both `mode` and `adminView.kind` closes the mode-change gap. It
  // does not fire on mount (was===is on the first run): the unconditional
  // load() above covers initial load.
  const wasAdminShiaijoRef = useRef(mode === "admin" && adminView.kind === "shiaijo");
  useEffect(() => {
    const isAdminShiaijo = mode === "admin" && adminView.kind === "shiaijo";
    const leftConsole = wasAdminShiaijoRef.current && !isAdminShiaijo;
    wasAdminShiaijoRef.current = isAdminShiaijo;
    if (leftConsole) loadRef.current();
  }, [adminView.kind, mode, loadRef]);

  useEffect(() => {
    window.API.fetchAnnouncements()
      .then(list => {
        const active = filterActiveAnnouncements(list || []);
        setAnnouncements(active);
        // mp-cw1: Consume any SSE snapshot buffered before the HTTP seed arrived.
        const buffered = pendingSseAnnouncements.current;
        pendingSseAnnouncements.current = null;

        // Seed strategy depends on whether we have a buffered SSE to replay:
        //
        // • WITH buffered SSE: seed only pre-mount IDs (sentAt ≤ mountMs) so
        //   the replay below can fire notifications for post-mount IDs even
        //   when the HTTP GET happened to capture them. Date.parse() for numeric
        //   comparison: Go's RFC3339Nano may omit fractional seconds, making
        //   lexicographic comparison wrong ('Z' > '.' in ASCII).
        //   Missing/unparseable sentAt → treated as pre-existing (no spam risk).
        //
        // • WITHOUT buffered SSE: seed the full HTTP list. Excluding post-mount
        //   IDs with no SSE to replay would leave them unseeded, causing a later
        //   unrelated SSE snapshot to treat them as new and fire stale
        //   notifications for announcements the viewer already sees on screen.
        let seedList;
        if (buffered !== null) {
          seedList = (list || []).filter(a => {
            if (!a || !a.id) return false;
            if (!a.sentAt) return true;
            const ms = Date.parse(a.sentAt);
            return isNaN(ms) || ms <= mountTimeRef.current;
          });
        } else {
          seedList = list || [];
        }
        diffAnnouncementSnapshot(seenAnnouncementIds, seedList);

        // Replay the buffered SSE (if any) to fire for announcements added in
        // the mount→fetch race window.
        if (buffered !== null) {
          const additions = diffAnnouncementSnapshot(seenAnnouncementIds, buffered);
          if (additions.length > 0) {
            fireBrowserNotifications(additions);
          }
        }
      })
      .catch(err => {
        console.error("Failed to fetch initial announcements:", err);
        // Fall back: if an SSE snapshot was buffered while the HTTP request
        // was in flight, seed from it so the next SSE diff works correctly.
        // If nothing was buffered, leave the ref null so the first subsequent
        // SSE snapshot becomes the seed (original spam-prevention fallback).
        const buffered = pendingSseAnnouncements.current;
        pendingSseAnnouncements.current = null;
        if (buffered !== null && seenAnnouncementIds.current === null) {
          diffAnnouncementSnapshot(seenAnnouncementIds, buffered); // seed, no notifications
        }
      });
  }, []);

  // Fetch the auth-config once on mount. Always resolves the null
  // initial state: success sets the actual config; fail-open
  // (5xx/timeout/parse-error) falls back to file mode so the
  // historical UX is preserved for local deployments where /api/auth-config
  // may be unreachable for a brief moment at startup.
  useEffect(() => {
    if (launchConfig) return;
    const fileDefault = { mode: 'file', resetEnabled: true, unanswered: true };
    window.API.fetchAuthConfig().then((cfg) => {
      // bc-dclk FR15: learned before the config is set, in the same tick, so
      // the sign-in kept for this tournament is in place as the page first
      // draws (the effect below). An auth-config that did not answer names
      // none: the page then takes the one this device had open last, until the
      // server says (assumeLastTournament).
      if (cfg && cfg.unanswered) assumeLastTournament();
      else learnTournamentId(cfg && cfg.tournamentId);
      setAuthConfig((cfg && typeof cfg === 'object') ? cfg : fileDefault);
    }).catch(() => {
      // Fail-open: unknown server errors default to file mode so the
      // recovery-via-/reset path stays accessible and sign-in works.
      assumeLastTournament();
      setAuthConfig(fileDefault);
    });
  }, [launchConfig]);

  // Once the server is heard from (a list read answered, or it named the
  // tournament this page had assumed), a config nobody gave is replaced by its
  // own, so what the page draws from it (the sign-in mode, and on the
  // organiser's own computer "Open another tournament" and Stop) comes back
  // without a reload. The list can have answered before auth-config was given
  // up on, and the read that asks again can fail as the first did: so it is
  // asked at a steady pace too, from the first answer on.
  useEffect(() => onTournamentConfirmed(() => askServerConfigRef.current()), [askServerConfigRef]);
  useEffect(() => {
    if (!configUnanswered) return undefined;
    const ask = () => { if (listAnsweredRef.current) askServerConfigRef.current(); };
    ask();
    const again = setInterval(ask, AUDIENCE_RETRY_MS);
    return () => clearInterval(again);
  }, [configUnanswered, askServerConfigRef]);

  // The page could not ask which tournament is open: its reads of the list may
  // hang as that one did, on a link that drops every packet, and never fail, so
  // the stored copy opens now rather than with the first read that fails.
  // Asked again once the sign-in kept for the assumed tournament is the page's.
  const openStoredListRef = useLatestRef(openStoredList);
  useEffect(() => {
    if (configUnanswered && mode === "admin" && authed) openStoredListRef.current();
  }, [configUnanswered, mode, authed, openStoredListRef]);

  // bc-dclk FR15: once the page knows its tournament (at once for a launch,
  // when auth-config answers otherwise), the sign-in kept for that tournament
  // is the page's, and a deep link to /admin asks for none when there is one.
  // A page signed in already keeps its own sign-in, kept for that tournament
  // from now on: the password a crossing carried (crossingPassword) is all
  // there is where browser storage refuses to hold one. A password carried for
  // another tournament is not this one's sign-in (crossingSignsIn): the page
  // drops it, and asks for a sign-in on an operator page when none is kept.
  useEffect(() => {
    afterTournamentKnown((id) => {
      const now = crossingRef.current;
      const kept = storedCredential();
      const carried = !!crossingPassword && now.password === crossingPassword;
      if (now.authed && (!carried || crossingSignsIn(crossing, id, kept.authed))) {
        storeCredential(true, now.password);
        return;
      }
      setAuthed(kept.authed);
      setPassword(kept.password);
      if (kept.authed || (now.authed && now.mode === "admin")) {
        authPromptRef.current = !kept.authed;
        setAuthPrompt(!kept.authed);
      }
    });
  }, [crossing, crossingPassword]);
  const tournamentId = tournament && tournament.id;
  const tournamentName = tournament && tournament.name;
  // Its name is kept on the device, so the held-writes list can name it once
  // another tournament is open, and offer to send the writes saved before
  // the update to it (API.noteTournamentName, bc-dclk FR15).
  useEffect(() => {
    if (window.API && typeof window.API.noteTournamentName === "function") {
      window.API.noteTournamentName(tournamentId, tournamentName);
    }
  }, [tournamentId, tournamentName]);

  // The open competition's detail. Declared ahead of the SSE effect below,
  // whose handlers write it.
  const [selectedCompData, setSelectedCompData] = useState(null);
  // In a self-run tournament the participants start the matches from the public
  // score sheet, so every public page tells what it holds of who a saved
  // knockout leaves out, for the question before the first knockout match
  // (notePublicCompetitions, first_result_confirm.jsx). The open competition's
  // detail goes first: it can be older than the list when both arrive with the
  // tournament's mode.
  const notesPublic = mode === "viewer" && !!tournament && tournament.mode === "self-run";
  const publicList = homeTournament && homeTournament.competitions;
  useEffect(() => {
    if (!notesPublic || !selectedCompData || !selectedCompData.config) return;
    notePublicCompetitions([{ ...selectedCompData.config, bracket: selectedCompData.bracket }]);
  }, [notesPublic, selectedCompData]);
  useEffect(() => { if (notesPublic) notePublicCompetitions(publicList); }, [notesPublic, publicList]);
  // The audience now, for a detail read still out when it changes (bc-hnam).
  // Its own useRef plus layout effect, as latest_ref.jsx says for a ref an
  // effect with a dependency list reads.
  const audienceRef = useRef(audienceNow);
  useLayoutEffect(() => { audienceRef.current = audienceNow; });
  // The server pushes applied to selectedCompData, for its refetches
  // (push-wins, createPushLedger, patch.jsx).
  const [compPushes] = useState(() => createPushLedger());
  // A match patch the outbox tells this page (subscribeLocalMatchPatch): the
  // stored match a refused write's answer carries (bc-sseq FR6), shown before
  // the self-run score sheet's note, so the note and the sheet agree, and a
  // court or time change. Applied to the open competition only (match ids
  // repeat across competitions), and never through the push ledger: it is
  // not the server's push.
  useEffect(() => {
    if (!window.API || typeof window.API.subscribeLocalMatchPatch !== "function") return undefined;
    return window.API.subscribeLocalMatchPatch((event) => {
      const cid = event && event.data && event.data.competitionId;
      if (!cid) return;
      setSelectedCompData(prev => (prev && prev.config && prev.config.id === cid ? patchCompetitionData(prev, event) : prev));
    });
  }, []);
  // The aggregate the home reads beside its window while a screen wants it
  // (fullRead): kept in its own effect so opening or closing the picker does
  // not tear down the event stream, listGate or detailGate. Its first read
  // is sent at once (nowAtOnce); events, resyncs and restarts reach it
  // through fullGateRef from the SSE effect below.
  useEffect(() => {
    if (listKind !== LIST_WINDOW || !fullListWanted) return undefined;
    const timerPool = createTimerPool();
    const gate = createRefetchGate({
      schedule: timerPool.schedule,
      fetch: () => window.API.fetchCompetitions(),
      take: () => {
        const sentAs = currentReadAudienceKey();
        return (comps) => {
          if (!Array.isArray(comps) || currentReadAudienceKey() !== sentAs) return false;
          setFullRead((prev) => ({
            audience: sentAs,
            list: keepNewerCompetitions(prev && prev.audience === sentAs ? prev.list : null, comps),
          }));
          return true;
        };
      },
      maxDelayMs: 2000,
      random: () => Math.random(),
      onError: (err) => console.error('Tournament refresh failed:', err),
    });
    fullGateRef.current = gate;
    gate.nowAtOnce();
    return () => {
      gate.dispose();
      timerPool.clearAll();
      if (fullGateRef.current === gate) fullGateRef.current = null;
      setFullRead(null);
    };
  }, [listKind, fullListWanted, audienceNow]);
  useEffect(() => {
    // Track every pending jittered timer so the cleanup can cancel them when
    // viewerCompId / mode changes. Without this, a timer queued for
    // viewerCompId="A" fires after the user switches to comp "B",
    // calls setSelectedCompData(data_for_A), and races the new
    // useEffect([viewerCompId]) fetch: whichever resolves last wins.
    // The pool self-prunes fired timers (mp-wng6): this effect can stay
    // mounted for an entire tournament day on a display wall or a parked
    // viewer tab, so retaining fired ids would grow the set by one or two
    // entries per SSE event for the tab's lifetime.
    const timerPool = createTimerPool();
    // The competition page's refetches never put a live score back to an
    // older state (keepNewerDetail, patch.jsx), nor behind a push applied
    // after they were sent (push-wins): a self-run score editor reads this
    // data. The display reads `tournament`, never this. Called as the fetch
    // is sent; it answers what takes the fetch's answer. An answer read as
    // another audience than the page's now (the organiser signed out while it
    // was out) is dropped, never shown (the function answers false, so the
    // gate does not count its seq as applied): its names were not the public's.
    const takeCompDetail = () => {
        const keep = compPushes.detail();
        const sentAs = audienceRef.current;
        return (data) => {
            if (audienceRef.current !== sentAs) return false;
            setSelectedCompData((prev) => keep(prev, data));
            return true;
        };
    };

    // maybeLoad gates the full-aggregate refetch. While the shiaijo operator
    // console is the active admin view, skip it: the console sources its
    // cross-competition court view from its own GET /api/viewer/court/:court/matches
    // feed and refreshes itself, so re-pulling the whole-tournament aggregate
    // here would re-download every other court on the operator's tablet on every
    // score for no benefit (mp-9h1f). `mode` is fresh (effect dep); the active
    // admin view is read from the ref so this closure need not be recreated on
    // navigation. Every other mode/view loads exactly as before.
    const listLoadSkipped = () => mode === "admin" && adminViewRef.current && adminViewRef.current.kind === "shiaijo";
    const maybeLoad = () => (listLoadSkipped() ? undefined : loadRef.current());

    // bc-sseq FR4: one refetch per burst. Every event that used to schedule
    // its own fetch asks a gate instead (createRefetchGate, refetch_gate.jsx), which
    // sends one per burst and none for an event the applied answer already
    // holds (its X-Event-Seq, read_seq.jsx). Each fetch waits a delay drawn
    // from HELD_PUSH_WAIT_MS to the top of the page's window, so the many
    // open tabs do not all ask at the same moment:
    //   listGate: the tournament and its competitions (maybeLoad), up to
    //     2,000 ms, which staggers 1,000+ display walls;
    //   detailGate: the open competition's detail, up to 500 ms.
    // A load made outside the gate reports its seq from load itself
    // (listGateRef), and the detail's first read from its own effect below
    // (detailGateRef). The list gate's fetch answers the read it made, or
    // nothing when the load was skipped (it covers no event, and takeList is
    // not asked), and rejects when the read failed, so the gate asks for it
    // again; the gate, not the fetch, shows what was read (takeList). While
    // the load is skipped an event asks the gate for nothing: its fetch would
    // cover no seq, so every event would still cost a flight and its deadline.
    // bc-slim: a slim list (the home's window, a display's court feed) is read
    // through its owner (createSlimRead, viewer_window.jsx): the same gate,
    // plus what a push does to it (slimEvent below) and, for the window, the
    // refresh after WINDOW_REFRESH_MS with no answer.
    const listGateOptions = {
        schedule: timerPool.schedule,
        fetch: () => (listLoadSkipped() ? null : fetchListRef.current()),
        take: () => (listLoadSkipped() ? undefined : takeList()),
        maxDelayMs: 2000,
        // Read at each schedule, so a test's Math.random stub reaches it.
        random: () => Math.random(),
        onError: (err) => {
            console.error('Tournament refresh failed:', err);
            setListReadFailed(true);
        },
    };
    const listIsSlim = isSlimListKind(listKind);
    const listGate = listIsSlim
        ? createSlimRead({
            ...listGateOptions,
            court: courtOfListKind(listKind),
            refreshMs: listKind === LIST_WINDOW ? WINDOW_REFRESH_MS : null,
        })
        : createRefetchGate(listGateOptions);
    const detailGate = viewerCompId ? createRefetchGate({
        schedule: timerPool.schedule,
        fetch: () => window.API.fetchCompetitionDetails(viewerCompId),
        take: takeCompDetail,
        maxDelayMs: 500,
        random: () => Math.random(),
        onError: (err) => console.error('Competition refresh failed:', err),
    }) : null;
    listGateRef.current = listGate;
    detailGateRef.current = detailGate ? { compId: viewerCompId, gate: detailGate } : null;
    listGate.seed(listSeedRef.current);
    // A list read the last effect still owed (out or waiting when the viewer
    // moved on) is asked for again here: the list does not depend on the
    // competition shown, so its read must not be lost to a navigation.
    if (listReadOwedRef.current) {
        listReadOwedRef.current = false;
        listGate.now();
    }
    if (detailGate && detailSeedRef.current.compId === viewerCompId) detailGate.seed(detailSeedRef.current.seq);

    // The pace tick's refetch: on a competition page the tournament list is
    // refetched every PACE_TICK_MS so shared-court pace drift stays current.
    // It goes through maybeLoad like every other refetch here, waits while the
    // sign-in prompt is open, skips a hidden tab (onVisibilityChange resyncs
    // it when the page is shown again), and lands after a random delay so the
    // open tabs do not all ask at the same moment.
    const paceRefetch = setInterval(() => {
        if (mode !== "viewer" || !viewerCompId || document.hidden || authPromptRef.current) return;
        // No event names it: the pace moves on with the clock.
        listGate.now();
    }, PACE_TICK_MS);

    // F6b: per-subscription seq tracker. Allocated once per effect run so
    // it resets on viewerCompId/mode changes alongside the SSE reconnect.
    const sseSeq = { lastSeq: 0 };

    // Refresh data so the UI is current whatever the seqs say: the tournament
    // (at once, or through its gate's window) and the competition page's
    // detail. Defined inside the effect so the closure captures the gates.
    const resync = (loadNow) => {
        if (loadNow) maybeLoad();
        else listGate.now();
        if (detailGate) detailGate.now();
        if (fullGateRef.current) fullGateRef.current.now();
    };

    // restartReads is what a new stream asks of the page (resync_required, a
    // stream that reopened): no answer held counts as applied, the gates
    // included, and each sends ONE refetch, however many of these arrive in a
    // row (a reconnect and then resync_required would otherwise read the list
    // twice). The seqs the page kept for a gate made later need no reset: a
    // seeded gate lets its first answer replace the seed (seed(), refetch_gate.jsx).
    const restartReads = () => {
        listGate.restart();
        if (detailGate) detailGate.restart();
        if (fullGateRef.current) fullGateRef.current.restart();
    };

    // catchUpReads is what a stream that reopened as a resume asks instead
    // (bc-slim FR17, streamResumedByReplay): the hub replays every event the
    // page missed, so nothing is read again for them; only a gate still behind
    // the last event the page saw (its read failed while the link was down)
    // reads, once. Before any event was seen there is nothing to be behind.
    const catchUpReads = () => {
        const seen = sseSeq.lastSeq;
        if (!(seen > 0)) return;
        if (!listLoadSkipped()) listGate.event(seen);
        if (detailGate) detailGate.event(seen);
        if (fullGateRef.current) fullGateRef.current.event(seen);
    };

    // F8: resync on tab resume. When the tab becomes visible again after
    // being backgrounded, reconnect SSE (clears any stale connection) and
    // refresh at once. A resume after the stream was lost refreshes once
    // instead, when the stream reopens (below), which is also when the device
    // is known to fetch again. Removed in the effect cleanup alongside unsub()
    // to avoid duplicate handlers across re-renders.
    const onVisibilityChange = () => {
        if (document.hidden) return;
        window.API.reconnectEvents();
        if (!streamLost) resync(true);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    // A stream that reopens after it was lost reloads. The hub replays the
    // events this page missed (api_client sends the last id it saw), but not
    // one it received whose load then failed because the device could not
    // fetch: nothing retried that load, so the page stayed behind until the
    // next event, and a score sheet still showed a representative bout
    // another device had removed. Coming back online counts as lost: the
    // stream can outlive the outage, so api_client_events.jsx, which owns
    // reopening it on `online`, reopens it, and its reopen does the one load.
    // The load is jittered: the wifi returning reconnects every device in the
    // venue at once.
    let streamLost = false;
    const onOnline = () => {
        streamLost = true;
    };
    window.addEventListener('online', onOnline);

    // bc-slim FR16, FR17: the operator's stored copy hears the stream: its
    // hello (whether it resumed in the copy's run), each frame (the time what
    // is shown was last current), a resync, and each event (another
    // competition's is marked stale; the one open is updated as below). Read
    // per event, so a sign-in on this route reaches it (authedRef).
    const unsub = window.API.subscribeToEvents((event) => {
        const storedCopy = mode === "admin" && authedRef.current ? window.operatorSnapshot : null;
        if (storedCopy) {
            if (event.type === 'heartbeat' && event.hello) storedCopy.streamOpened(event.run);
            else storedCopy.heard();
            if (event.type === 'resync_required') storedCopy.resyncRequired();
            else if (event.type !== 'heartbeat') {
                const view = adminViewRef.current;
                storedCopy.noteEvent(event, view && view.kind === "competition" ? view.id : null);
            }
        }
        // F6b: heartbeat: liveness only, do not patch or advance seq.
        if (event.type === 'heartbeat') return;

        // F6b: resync_required: server restarted or replay was unsatisfiable.
        // Reset our seq counter to the server's head and do a full refetch.
        if (event.type === 'resync_required') {
            sseSeq.lastSeq = (typeof event.seq === 'number') ? event.seq : 0;
            // Every held copy may be wrong: no push outranks the refetch,
            // and no answer held counts as applied (a new stream).
            compPushes.clear();
            restartReads();
            return;
        }

        // F6b: gap detection: run on every event so the seq counter advances
        // accurately even for events that don't patch state (e.g. lineup_updated,
        // announcement). On a gap, trigger the same scoped refetch the per-type
        // branches below use, so we converge without waiting for the next event.
        const seqResult = checkSeqGap(sseSeq, event.seq, () => resync(false));
        if (seqResult.duplicate) return;

        // P1/P4 (mp-9afd): two windows, the gates' (above).
        //   detailGate: tight (300-500ms) for per-competition detail fetches
        //     that target a single competition. Each event targets one comp,
        //     and each viewer does O(1) work when it's viewing that comp.
        //   listGate: wider (300-2000ms) for full-list fetches (display mode
        //     and genuine list-level transitions, e.g. competition_started,
        //     draw_generated, schedule_updated, participants_updated, etc.).
        //     These are infrequent and the wider window staggers 1000+ display
        //     walls so they don't simultaneously storm GET /api/viewer/competitions.
        // Each asks its gate, which sends one fetch per burst (bc-sseq FR4).
        const refetchDetail = () => { if (detailGate) detailGate.event(event.seq); };
        const refetchList = () => {
            if (!listLoadSkipped()) listGate.event(event.seq);
            if (fullGateRef.current) fullGateRef.current.event(event.seq);
        };
        // bc-slim: a push to a slim list (the home's window, a display's court
        // feed) is judged by its owner (createSlimRead's onEvent,
        // viewer_window.jsx): applied in place through patch.jsx when it names a
        // match the list holds, and fetched again (one fetch per burst) only
        // when it moves a stage or names a match the list should gain.
        const slimEvent = () => {
            if (listLoadSkipped()) return;
            const held = tournamentRef.current && tournamentRef.current.competitions;
            const action = listGate.onEvent(event, held);
            if (!action.apply) return;
            setTournament((prev) => {
                if (!prev || !Array.isArray(prev.competitions)) return prev;
                const comps = patchHeldList(prev.competitions, event);
                return comps === prev.competitions ? prev : { ...prev, competitions: comps };
            });
        };
        // The aggregate beside the home's window keeps the list's handling
        // from before the window: every push patches it, and it is fetched
        // again as the list was.
        const followFullList = () => {
            const fullGate = fullGateRef.current;
            if (!fullGate) return;
            if (event.type === "match_updated") {
                setFullRead((prev) => {
                    if (!prev || prev.audience !== audienceRef.current) return prev;
                    const next = patchHeldList(prev.list, event, { full: true });
                    return next === prev.list ? prev : { audience: prev.audience, list: next };
                });
            }
            fullGate.event(event.seq);
        };
        // another competition's event: refetch the open competition only when the two share a day (and, when `courts` is given, a court on that day)
        const refetchIfSharesDay = (event, courts) => {
            const otherDate = (compsRef.current || []).find(c => c.id === event.data?.competitionId)?.date || "";
            const shares = courts
                ? sharesCourtDay(selectedCompDataRef.current, otherDate, courts)
                : sharesDay(selectedCompDataRef.current, otherDate);
            if (shares) refetchDetail();
        };
        if (event.type === "tournament_updated") {
            compPushes.clear();
            if (!authPromptRef.current) refetchList();
        } else if (event.type === "password_reset") {
            // The admin password was rotated by someone hitting
            // POST /api/tournament/reset. Any logged-in admin's
            // localStorage credential is now stale: clear it so the
            // next request doesn't silently 401, and re-show
            // AuthModal so they notice immediately. The viewer flow
            // doesn't need to react: it never sends the header.
            //
            // Originator suppression: the tab that just submitted /reset
            // also receives this broadcast. If we react in that tab we'd
            // immediately clobber the new credential ResetPasswordForm
            // just wrote to localStorage. The form passes its clientId
            // as `originatorId`, the server echoes it on the event
            // payload, and we ignore matches here.
            if (event.data && event.data.originatorId && event.data.originatorId === clientIdRef.current) {
                return;
            }
            //
            // Read via authedRef instead of the closure-captured
            // `authed` so we see the CURRENT auth state. This effect's
            // deps are [viewerCompId, mode]; an `/admin` deep-link
            // where the user signs in without mode changing would
            // otherwise leave the handler holding `authed=false` and
            // miss the reset event entirely.
            dropStaleCredentialRef.current();
        } else if (event.type === "competitor_status_updated") {
            // T099: viewer doesn't need to mutate selectedCompData itself: 
            // the eligibility change feeds back through the full
            // fetchCompetitionDetails refetch below. Route through
            // patchCompetitionData so the window-level CustomEvent fires
            // for any view that caches its own derived state.
            if (viewerCompId === event.data?.competitionId) {
                setSelectedCompData(prev => patchCompetitionData(prev, event));
                refetchDetail();
            } else if (viewerCompId && event.data?.competitionId !== viewerCompId) {
                refetchIfSharesDay(event);
            }
            // competitor_status_updated is a list-level event (eligibility
            // badges on the lobby): always refresh the full list.
            refetchList();
        } else if (event.type === "competition_started" || event.type === "match_updated" || event.type === "competition_completed") {
            // Display mode (T060) reads the full tournament tree
            // (every competition's poolMatches + bracket) and needs a
            // refresh on every match update: without this, the TV
            // would stay frozen on the initial snapshot. We piggy-back
            // on the existing load() which re-fetches both /tournament
            // and /competitions, so the display sees the new match
            // state on the next render. The jittered refresh avoids
            // thundering the server when many displays are mounted on
            // the same venue LAN.
            if (mode === "display") {
                if (listIsSlim) slimEvent();
                else refetchList();
            } else if (isWithheldMatchEvent(event)) {
                // bc-drpb: a hidden draft's match moved (its court, time or
                // status), sent with no data. Its matches still take their
                // places on a shared court, so the open competition's queue
                // positions may have moved: refetch it (the detail gate sends
                // one per burst, bc-sseq FR4). The home screen's list refetch
                // below covers a page with no competition open.
                refetchDetail();
            } else if (viewerCompId === event.data?.competitionId) {
                // Apply partial update immediately (match_updated only: 
                // competition_completed has no per-match payload)
                if (event.type === "match_updated") {
                    setSelectedCompData(prev => compPushes.push(prev, viewerCompId, event));
                }
                // Refresh current competition detail (jittered): the backend
                // has already persisted the new status before broadcasting, so
                // this fetch deterministically picks up the transition.
                refetchDetail();
            } else if (event.type === "match_updated" && viewerCompId && event.data?.competitionId !== viewerCompId) {
                // bc-pubq: queuePosition is court-wide, so another
                // competition's match moving on a court and day this one
                // shares changes this one's positions: refetch them. Only a
                // change of status, court or time moves a place; a score tap
                // does not, so it refetches nothing.
                const eventResults = event.data?.results || (event.data?.result ? [event.data.result] : []);
                const courts = queueMoveCourts(foreignQueueSeenRef.current, event.data?.competitionId, eventResults);
                if (courts.length > 0) refetchIfSharesDay(event, courts);
            }
            // P1 (mp-9afd): fire a full-list refetch for list-level
            // transitions (competition_started / competition_completed change
            // status badges), AND for match_updated when the viewer is on
            // the home/schedule screen (viewerCompId is null). Home-screen
            // widgets (running-match counters, progress bars, watchlist, followed-player
            // matches) derive from tournament.competitions and need the
            // updated match state. Viewers inside a specific competition
            // skip the list refetch for match_updated only (the per-comp
            // detail fetch above covers it): that skip is the dominant
            // scaling win. competition_started/completed still fire a list
            // refetch for all non-display viewers so status badges update.
            // Display mode is excluded because it already fires load() in the
            // `mode === "display"` block earlier in this same event handler.
            // bc-slim: the home's window takes the push through its owner
            // (slimEvent), so a score tap fetches nothing.
            if (mode !== "display" && (event.type === "competition_started" || event.type === "competition_completed" || (event.type === "match_updated" && !viewerCompId))) {
                if (listIsSlim) {
                    slimEvent();
                    followFullList();
                } else refetchList();
            }
        } else if (event.type === "schedule_updated") {
            // Court/time move: no competitionId in payload, so refresh the
            // currently selected competition (if any) and the tournament list.
            if (viewerCompId) {
                refetchDetail();
            }
            refetchList();
        } else if (event.type === "draw_generated" || event.type === "draw_discarded") {
            // Draw generated/discarded: refresh the selected competition's
            // details (new pools/bracket data or cleared state) and the
            // tournament list so status badges update.
            if (viewerCompId === event.data?.competitionId) {
                refetchDetail();
            } else if (viewerCompId && event.data?.competitionId !== viewerCompId) {
                refetchIfSharesDay(event);
            }
            refetchList();
        } else if (event.type === "draw_visibility_changed") {
            // bc-drpb: a draft's draw was published or hidden again. Refetch
            // that competition when it is open (its tabs come or go) and the
            // list (the status badges). Visibility moves no match, so no other
            // competition sharing the day is refetched.
            if (viewerCompId && viewerCompId === event.data?.competitionId) {
                refetchDetail();
            }
            refetchList();
        } else if (event.type === "swiss_round_generated") {
            // T192 (US13: FR-050d): a new Swiss round's matches have been
            // generated. The payload carries competitionId + swissCurrentRound
            // (see handlers_swiss.go) but the viewer needs the freshly-saved
            // poolMatches + the updated comp.swissCurrentRound on the
            // tournament list, so we refetch both. Mirrors the draw_generated
            // / participants_updated pattern: no separate display-mode branch
            // needed because the unconditional load() at the end covers it.
            if (viewerCompId === event.data?.competitionId) {
                refetchDetail();
            } else if (viewerCompId && event.data?.competitionId !== viewerCompId) {
                refetchIfSharesDay(event);
            }
            // swiss_round_generated updates the tournament list (swissCurrentRound
            // counter): always do one list refresh: covers display mode, home-
            // screen viewers, and per-comp viewers alike.
            refetchList();
        } else if (event.type === "participants_updated") {
            // Check-in toggle: viewer-side badges (checked-in indicator) need
            // the updated player list. Refetch the selected competition when the
            // event targets it; also refresh the tournament list so participant
            // counts stay accurate.
            if (viewerCompId === event.data?.competitionId) {
                refetchDetail();
            }
            refetchList();
        } else if (event.type === "lineup_updated") {
            // A team lineup was saved or deleted by an operator. The lineup data
            // is not part of the competition object, so patchCompetitionData /
            // setSelectedCompData won't help: instead we dispatch a window
            // CustomEvent that useTeamLineups hooks subscribe to directly (same
            // pattern as competitor-status-updated in patch.jsx).
            window.dispatchEvent(new CustomEvent("lineup-updated", { detail: event.data }));
            // The refresh below is for a DIFFERENT writer of this same event.
            // RenameTeamMember / ClearTeamMemberName (handlers_squad.go) fire
            // lineup_updated too, and those DO change the competition object:
            // the aggregate carries the team-members map resolveBoutSideDisplayName
            // reads to name an ALREADY-FOUGHT kachinuki bout row. Of the branches
            // carrying such a change this was the only one that never refreshed,
            // so the map kept the spelling the first load captured and the TV
            // board and OBS overlay showed the pre-rename name (squadsSig in
            // match_scoreboard.jsx exists to follow it, and can only fire once
            // something refetches). Fixed-order rows never showed the bug: their
            // names come from the lineup the CustomEvent already refreshes, which
            // is exactly what makes this line look redundant -- it is not.
            //
            // NOT PINNED BY ANY TEST, deliberately recorded: deleting this line
            // reddens nothing. A test that pins it would mount App the way
            // app_competition_refetch_keeps_newer.render.test.jsx does, with a
            // stub API and a probe in place of the page. Extracting it into a
            // helper was tried (f901b891 + 0ae7ed25) and reverted -- the
            // helper's own test passed while the CALL SITE stayed mutable to a
            // no-op, so it bought indirection and a swallowed-TypeError path,
            // not coverage.
            refetchList();
        } else if (event.type === "announcement") {
            // Payload is now the full list snapshot.
            const list = Array.isArray(event.data) ? event.data : [];
            setAnnouncements(filterActiveAnnouncements(list));

            // mp-cw1: diff against seen IDs to fire browser notifications ONLY
            // for genuinely new announcements.
            // If the HTTP seed hasn't arrived yet, buffer this snapshot and let
            // fetchAnnouncements replay it: so an announcement added in the
            // mount→fetch race window still fires a notification (the HTTP seed
            // records only pre-existing IDs; the replay surfaces the new one).
            if (seenAnnouncementIds.current === null) {
              pendingSseAnnouncements.current = list; // keep latest; seed pending
            } else {
              const additions = diffAnnouncementSnapshot(seenAnnouncementIds, list);
              if (additions.length > 0) {
                fireBrowserNotifications(additions);
              }
            }
        }
    }, (status) => {
        // T063: track SSE connection status so /display surfaces can
        // render a reconnect indicator during disconnects.
        setSseConnected(status === 'open');
        if (status !== 'open') {
            streamLost = true;
        } else if (streamLost) {
            streamLost = false;
            // A stream reopened as a resume in a known run is replayed what
            // the page missed, or told resync_required (bc-slim FR17). Any
            // other may be a restarted server's (its seqs begin again): no
            // answer held counts as applied, and one refetch follows.
            if (streamResumedByReplay()) catchUpReads();
            else restartReads();
        }
    });
    return () => {
        unsub();
        clearInterval(paceRefetch);
        timerPool.clearAll();
        listSeedRef.current = listGate.appliedSeq();
        if (detailGate) detailSeedRef.current = { compId: viewerCompId, seq: detailGate.appliedSeq() };
        // A fetch still out must not show its answer, or send another, once
        // this effect is over (the competition may have changed).
        listReadOwedRef.current = listGate.pending();
        listGate.dispose();
        if (detailGate) detailGate.dispose();
        if (listGateRef.current === listGate) listGateRef.current = null;
        if (detailGateRef.current && detailGateRef.current.gate === detailGate) detailGateRef.current = null;
        document.removeEventListener('visibilitychange', onVisibilityChange);
        window.removeEventListener('online', onOnline);
    };
  }, [viewerCompId, mode, listKind, loadRef, fetchListRef, takeList, compPushes, dropStaleCredentialRef, tournamentRef]);

  // bc-slim: a page whose list kind changed (the home's window, a court feed,
  // the whole tournament) reads the new one when it opens, through the gate
  // the SSE effect above just made for it, and at once: the visitor asked for
  // the page. Not on the first render (the first load reads it), nor while no
  // tournament is held (the first load is out, or the server said there is
  // none), nor while the page reads again as another audience, which reads the
  // kind current as it does.
  const holdsTournament = !!tournament;
  const heldListKind = tournament ? tournament.listKind : undefined;
  const listKindSettledRef = useRef(false);
  useEffect(() => {
    if (!listKindSettledRef.current) {
      listKindSettledRef.current = true;
      return;
    }
    if (!holdsTournament || !dataReadAsNow || heldListKind === listKind) return;
    const gate = listGateRef.current;
    if (gate) gate.nowAtOnce();
    else Promise.resolve(loadRef.current()).catch((err) => console.error('Tournament refresh failed:', err));
  }, [listKind, heldListKind, holdsTournament, dataReadAsNow, loadRef]);

  useEffect(() => { selectedCompDataRef.current = selectedCompData; }, [selectedCompData]);

  useEffect(() => {
    if (viewerCompId && viewerScreen !== "register") {
      let cancelled = false;
      setLoading(true);
      const keep = compPushes.detail();
      window.API.fetchCompetitionDetails(viewerCompId)
        .then(data => {
          if (cancelled) return;
          // The detail gate counts the events this read holds (bc-sseq FR4),
          // read off the fetched value, since the merged one carries no seq. An
          // answer older than one the gate applied is dropped, as the gate's
          // own are (late, patch.jsx).
          const held = detailGateRef.current;
          if (held && held.compId === viewerCompId && held.gate.late(readSeqOf(data))) { setLoading(false); return; }
          setSelectedCompData((prev) => keep(prev, data));
          if (held && held.compId === viewerCompId) held.gate.applied(readSeqOf(data));
          else detailSeedRef.current = { compId: viewerCompId, seq: readSeqOf(data) };
          setLoading(false);
        })
        .catch(err => {
          if (cancelled) return;
          console.error(err);
          setLoading(false);
        });
      return () => { cancelled = true; };
    } else {
      setSelectedCompData(null);
      setLoading(false);
    }
    // audienceNow: a read made as another audience is read again as this one
    // (bc-hnam).
  }, [viewerCompId, viewerScreen, compPushes, audienceNow]);

  // bc-hnam: the competitions held were read as another audience (the page
  // moved between an admin route and a public one, the organiser signed in
  // or out, the phone took a reveal key). They are dropped, never shown, and
  // read again; the page shows the spinner meanwhile (the gate below). A read
  // that fails (the venue Wi-Fi drops) keeps the spinner, says so, and reads
  // again every AUDIENCE_RETRY_MS, so the page never shows the emptied
  // tournament as if its competitions were gone.
  useEffect(() => {
    if (dataReadAsNow) return undefined;
    let cancelled = false;
    let retry = null;
    setTournament((prev) => (prev && Array.isArray(prev.competitions) ? { ...prev, competitions: [] } : prev));
    setSelectedCompData(null);
    const readAgain = () => {
      Promise.resolve(loadRef.current()).then((read) => {
        if (cancelled || read === READ_SUPERSEDED) return;
        if (read) {
          setAudienceReadFailed(false);
          setDataAudience(audienceNow);
          return;
        }
        setAudienceReadFailed(true);
        retry = setTimeout(readAgain, AUDIENCE_RETRY_MS);
      });
    };
    readAgain();
    return () => { cancelled = true; clearTimeout(retry); };
  }, [audienceNow, dataAudience, dataReadAsNow, loadRef]);

  const requestAdmin = () => {
    if (authed) {
      setMode("admin");
    } else {
      authPromptRef.current = true;
      setAuthPrompt(true);
    }
  };
  const onLogout = async () => {
    // bc-qttl: signing out clears the offline write queue, because the stored
    // plaintext password must not outlive the session. That makes sign-out a
    // DESTRUCTIVE action whenever writes are still queued: those are finished
    // results that never reached the server, and nothing else would tell the
    // operator they were about to be thrown away.
    //
    // So the queue is consulted, not assumed. With an empty queue (the normal
    // case) this is silent and sign-out behaves exactly as before. The prompt
    // is a confirmation rather than a hard block on purpose: at a venue with a
    // dead backend the writes may never drain, and refusing to sign out would
    // strand the operator on a tablet they need to hand over.
    const unsent = (window.API && window.API.unsentWrites)
      ? window.API.unsentWrites()
      : { total: 0, terminal: 0, authBlocked: 0 };
    if (unsent.total > 0) {
      // Worded by the one owner (queuedWritesNoun): finished results when any
      // are held (unsentWrites().terminal counts only those), else changes.
      const { n, one, noun } = queuedWritesNoun(unsent.terminal, unsent.total);
      let message = `${n} ${noun} ${one ? "has" : "have"} not reached the server yet. Signing out discards ${one ? "it" : "them"} permanently. Stay signed in until the sync indicator shows everything saved.`;
      if (unsent.authBlocked > 0) {
        message += ` Use "Sign in to save" instead to keep them and save them with the current password.`;
      }
      // bc-dclk FR15: a sign-out discards the open tournament's writes only;
      // the question names what it keeps for the others.
      const kept = heldElsewhereKeptText(unsent.others);
      if (kept) message += ` ${kept}`;
      // DialogHost is mounted unconditionally beside App, so the themed dialog is
      // there in the real app. Fall back to the native confirm rather than
      // proceeding when it is missing: the whole point is that this discard is
      // never silent, and an environment without the host is no reason to drop
      // the operator's results without asking.
      const ok = (typeof window.confirmDialog === "function")
        ? await window.confirmDialog({
            message,
            confirmLabel: "Sign out and discard",
            cancelLabel: "Stay signed in",
            danger: true,
          })
        : window.confirm(message);
      if (!ok) return;
    }
    // Security: clear the offline write queue so the stale plaintext password
    // and any pending writes don't survive logout in localStorage. The stored
    // credential goes first, before the wait below, so a page reloaded during
    // that wait opens signed out.
    if (window.API && window.API.clearQueue) window.API.clearQueue();
    forgetStoredCredential();
    // bc-slim FR16: the tournament stored on the tablet goes with the
    // sign-in that read it. Waited for before the mode changes, since the
    // switch reloads the page into the viewer bundle, which never loads the
    // owner and so could not delete the copy a reload cut short.
    if (window.operatorSnapshot) await window.operatorSnapshot.clear();
    // The page stayed signed in during that wait, so a write tapped then was
    // queued with the password: the queue is cleared again before it goes.
    if (window.API && window.API.clearQueue) window.API.clearQueue();
    setAuthed(false);
    setMode("viewer");
    setPassword("");
  };

  // Stable dismiss callback: wrapping in useCallback prevents the
  // AnnouncementBanner countdown useEffect from re-running on every
  // parent render (the effect lists onDismiss as a dependency, so an
  // inline arrow function would reset the interval on every re-render).
  // Must be declared before any conditional returns to satisfy Rules of Hooks.
  // Viewer-side dismiss: hides announcement locally without calling server.
  const handleDismissAnnouncement = useCallback((id) => {
    try {
      sessionStorage.setItem(`bc_dismissed_announcement_${id}`, "true");
    } catch (_e) {
      // private-browsing modes can throw
    }
    setAnnouncements(prev => prev.filter(a => a.id !== id));
  }, []);

  // A mode of the other bundle is on its way (the full load above).
  if (modeCrossesBundle(mode)) return <window.LoadingSpinner text="Loading..." />;
  if (loading && !selectedCompData) return <window.LoadingSpinner text="Loading..." />;
  // bc-hnam: data read as another audience is never shown; it is being read
  // again as this one (the reload effect above).
  if (!dataReadAsNow) {
    return <window.LoadingSpinner text={audienceReadFailed ? "Connection interrupted. Trying again…" : "Loading..."} />;
  }

  // Gate ALL rendering on the initial data load. The spinner stays visible
  // until both fetchTournament and fetchAuthConfig have resolved (setting
  // their respective state variables from undefined to their loaded values).
  if (tournament === undefined || authConfig === undefined) {
    return <window.LoadingSpinner text="Loading..." />;
  }

  // T060: /display family: public, read-only TV / lobby / overlay
  // surfaces. Short-circuit BEFORE the CreateTournament null-check and
  // before viewer/admin so no auth prompt is shown, no admin chrome leaks
  // in, and a public TV never falls through to the admin create-tournament
  // form during an outage. The DisplayRoute owns its own query-param
  // routing (court=, overlay=, position=). `connected` is the SSE-status
  // boolean from T063 (for LobbyDisplay). `linkState` is the 3-state dot
  // value for TvDisplay (mp-9ukk Phase 2): 'connected' | 'local' | 'stale'.
  if (mode === "display") {
    const DisplayRoute = window.DisplayRoute;
    if (!DisplayRoute) {
      // Defensive: display.js bundle is part of the standard build, so
      // this should never fire in production. Render a minimal message
      // rather than a blank screen if it does.
      return <div className="loading" style={{ background: 'var(--black)', color: 'var(--accent-fg)', padding: 40 }}>Display module not loaded.</div>;
    }
    // tournament is null when the initial fetch failed (outage). Pass a safe
    // empty wrapper so the board renders its own loading/empty state instead
    // of the admin create form; the snapshot bootstrap may still populate it
    // from an operator tab, and load() replaces it on reconnect.
    const displayTournament = tournament || { name: '', competitions: [] };
    return (
      <DisplayRoute
        tournament={displayTournament}
        competitions={displayTournament.competitions || []}
        connected={sseConnected}
        linkState={linkState}
        // bc-slim: the court feed answered (an empty one is a shiaijo with
        // nothing on it, not a board still loading).
        feedAnswered={!!tournament && courtOfListKind(tournament.listKind) !== null}
      />
    );
  }

  // bc-dclk: in launch mode the create form is drawn only for the computer
  // running Bracket Creator (auth-config's canChooseFolder: the launcher lets
  // no other device create the tournament) and only for a folder the server
  // said is empty. Any other device, and a first read that failed, sees the
  // "not open yet" page, which reads again by itself until there is a
  // tournament. A `mobile-app` page keeps its boot as it was.
  const launchBlock = authConfig && authConfig.launch;
  if (tournament === null && launchBlock && (listUnread || launchBlock.canChooseFolder !== true)) {
    return (
      <LaunchNotOpen
        reason={listUnread ? "unread" : "notCreated"}
        onTick={() => loadRef.current()}
        stopped={launchStopped}
      >
        {listUnread && launchBlock.canChooseFolder === true && (
          <LaunchUnreadWayOut launch={launchBlock} stopped={launchStopped} onStopped={() => setLaunchStopped(true)} />
        )}
      </LaunchNotOpen>
    );
  }

  if (tournament === null) {
    return (
      <CreateTournament
        authConfig={authConfig}
        onCreated={(t, p) => {
          // Learned first: the sign-in below is kept for the tournament just
          // made, and learning it later runs the stored-credential step the
          // mount effect holds, which would sign the organiser straight out.
          learnTournamentId(t.id);
          setTournament(t);
          setAuthed(true);
          setMode("admin");
          setPassword(p);
        }}
      />
    );
  }

  if (mode === "admin" && authed) {
    return (
      <>
        <window.AdminApp
          tournament={tournament}
          onUpdate={updateTournament}
          onLogout={onLogout}
          onViewerMode={() => setMode("viewer")}
          onPasswordChange={setPassword}
          tweaks={THEME}
          password={password}
          view={adminView}
          setView={setAdminView}
          showToast={showToast}
          authConfig={authConfig}
        />
        {courtAddressAsked && (
          <CourtAddressModal
            showToast={showToast}
            onClose={() => setCourtAddressAsked(false)}
          />
        )}
        {reauthPrompt && (
          <AuthModal
            reauth
            // No "Forgot password?" here on purpose: a reset revokes the
            // credential and re-parks the queue, which is the state the
            // operator is trying to escape. The sign-out -> sign-in path
            // still offers it.
            onClose={() => setReauthPrompt(false)}
            onSuccess={(pw) => {
              setReauthPrompt(false);
              setPassword(pw);
              // Call resumeAfterAuth directly as well as via the
              // [authed, password] effect: if the operator re-enters the
              // SAME password (a spurious or since-reverted 401) `password`
              // does not change, the effect never fires, and the queue
              // would stay parked. resumeAfterAuth is idempotent -- the
              // second call finds nothing parked and returns 0.
              if (window.API && window.API.resumeAfterAuth) window.API.resumeAfterAuth(pw);
            }}
          />
        )}
        <window.Toast />
      </>
    );
  }

  // viewer mode
  // bc-slim: whether the list held is the whole tournament (not the home's
  // window): the screens that list everything wait for it.
  const listShowsWhole = tournament.listKind !== LIST_WINDOW;
  return (
    <>
      <PublicHeldWrites competitions={tournament && tournament.competitions} />
      {announcements.length > 0 && window.AnnouncementBanner && (
        <window.AnnouncementBanner
          announcements={announcements}
          onDismiss={handleDismissAnnouncement}
        />
      )}
      {viewerScreen === "reveal" && viewerCompId ? (
        // bc-hnam: a reveal link. The key was taken before the first render
        // (takeRevealLink); the page reads the competition with it, follows a
        // per-person link's competitor, and opens the competition in place of
        // the link (a replace, so Back does not land on the link again).
        <RevealPage
          compId={viewerCompId}
          landing={revealLanding}
          competition={selectedCompData}
          onOpen={(compId) => {
            replaceNextUrlSyncRef.current = true;
            setViewerCompId(compId);
            setViewerTab(null);
            setViewerScreen("home");
          }}
          onHome={() => {
            replaceNextUrlSyncRef.current = true;
            setViewerCompId(null);
            setViewerTab(null);
            setViewerScreen("home");
          }}
        />
      ) : selectedCompData && viewerScreen !== "register" ? (
        <window.ViewerCompetition
          // key on the competition id so switching comps remounts the
          // component and resets its internal per-comp UI state (open match
          // modal, bracket scroll target). The active tab is NOT reset by the
          // remount: it is controlled App state (viewerTab); the onBack /
          // onSelectCompetition handlers clear it explicitly.
          key={selectedCompData.config.id}
          tournament={tournament}
          competition={selectedCompData.config}
          pools={selectedCompData.pools}
          poolMatches={selectedCompData.poolMatches}
          standings={selectedCompData.standings}
          bracket={selectedCompData.bracket}
          onBack={() => { setViewerCompId(null); setViewerTab(null); }}
          onAdminClick={requestAdmin}
          authed={authed}
          onEditCompetition={(id) => { setMode("admin"); setAdminView({ kind: "competition", id, section: "settings" }); }}
          tweaks={THEME}
          activeTab={viewerTab || "overview"}
          onTabChange={handleTabChange}
          paceLookup={paceLookup}
        />
      ) : viewerScreen === "schedule" ? (
        // bc-slim: the schedule lists every match, so it waits for the whole
        // tournament it reads when it opens, never showing the home's window.
        <window.ViewerSchedule
          tournament={tournament}
          onBack={() => setViewerScreen("home")}
          tweaks={THEME}
          paceLookup={paceLookup}
          waiting={!listShowsWhole}
          readFailed={listReadFailed}
          sseConnected={sseConnected}
        />
      ) : viewerScreen === "glossary" ? (
        // U1 /glossary: the kendo-term reference page. Lives in
        // glossary.jsx; we mount it through window.GlossaryPage so
        // the app.jsx render tree doesn't need a static import.
        window.GlossaryPage
          ? <window.GlossaryPage onBack={() => setViewerScreen("home")} />
          : <window.LoadingSpinner text="Loading glossary…" />
      ) : viewerScreen === "reset" ? (
        // Password reset surface. Lives in reset.jsx; mounted through
        // window.ResetPasswordForm following the per-screen-file
        // convention. On success the user is auto-logged-in with the
        // new password (the form persists bc_password/bc_authed) and
        // we navigate to admin.
        window.ResetPasswordForm
          ? <window.ResetPasswordForm
              authConfig={authConfig}
              originatorId={clientId}
              onBack={() => setViewerScreen("home")}
              onSuccess={(pw) => {
                setAuthed(true);
                setPassword(pw);
                setViewerScreen("home");
                setMode("admin");
              }}
            />
          : <window.LoadingSpinner text="Loading…" />
      ) : viewerScreen === "register" ? (
        window.RegistrationForm
          ? <window.RegistrationForm
              compId={viewerCompId}
              onBack={() => {
                setViewerScreen("home");
                setViewerCompId(null);
                setViewerTab(null);
              }}
            />
          : <window.LoadingSpinner text="Loading…" />
      ) : viewerScreen === "results" ? (
        // mp-koqh: public results summary: all competition placings. It reads
        // the whole tournament, read when it opens (bc-slim).
        window.AllWinnersView && listShowsWhole
          ? <window.AllWinnersView
              tournament={tournament}
              onBack={() => setViewerScreen("home")}
              tweaks={THEME}
            />
          : <window.LoadingSpinner text="Loading…" />
      ) : (
        <window.ViewerHome
          tournament={homeTournament}
          windowCompetitions={windowCompetitions}
          onSelectCompetition={(compId) => { setViewerCompId(compId); setViewerTab(null); }}
          onOpenSchedule={() => setViewerScreen("schedule")}
          onAdminClick={requestAdmin}
          onRegister={(compId) => {
            setViewerCompId(compId);
            setViewerTab(null);
            setViewerScreen("register");
          }}
          onOpenResults={() => setViewerScreen("results")}
          sseConnected={sseConnected}
          paceLookup={paceLookup}
        />
      )}
      {authPrompt && (
        <AuthModal
          // Treat null (authConfig still loading) as "reset not yet
          // confirmed enabled": show the link only after the server
          // explicitly says resetEnabled === true. Defaulting to true
          // would briefly expose the "Forgot password?" link on a
          // locked deployment on a direct /admin deep-link, before
          // /api/auth-config resolves; clicking through to /reset
          // would then 404 on submit. fetchAuthConfig is fail-open to
          // {resetEnabled: true} on any transport error, so this only
          // adds a sub-second delay before the link appears on
          // genuinely file-mode deployments.
          resetEnabled={authConfig?.resetEnabled === true}
          onForgotPassword={() => {
            authPromptRef.current = false;
            setAuthPrompt(false);
            // Drop out of admin mode (we're heading to a public route)
            // and navigate to /reset via the same state-machine path
            // any other viewer route uses.
            if (mode === "admin") setMode("viewer");
            setViewerCompId(null);
            setViewerTab(null);
            setViewerScreen("reset");
          }}
          onClose={() => {
            authPromptRef.current = false;
            setAuthPrompt(false);
            setCourtAddressAsked(false);
            if (mode === "admin") setMode("viewer");
          }}
          onSuccess={(pw) => {
            setAuthed(true);
            authPromptRef.current = false;
            setAuthPrompt(false);
            setMode("admin");
            setPassword(pw);
          }}
        />
      )}
      <window.Toast />
    </>
  );
}

// What sign-in says on a slow link (bc-sgnl): while it waits past the usual
// deadline, and when the server has not answered within the longest wait.
export const SIGN_IN_SLOW_MESSAGE = "The connection is slow. Still checking, for up to 2 minutes.";
export const SIGN_IN_TIMED_OUT_MESSAGE = "The server did not answer within 2 minutes: the connection is too slow. Please try again.";

function AuthModal({ onClose, onSuccess, onForgotPassword, resetEnabled, reauth }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [checking, setChecking] = useState(false);
  // A sign-in still unanswered past the usual deadline says the connection is
  // slow while it keeps waiting (bc-sgnl).
  const [slow, setSlow] = useState(false);
  window.useEscapeToClose(onClose);
  // AuthModal can be dismissed by backdrop click / Escape during the
  // in-flight fetch (the input/submit are disabled while checking but
  // the dismissal paths aren't). Without this guard the post-await
  // setErr / setChecking would fire on a torn-down modal. Same shape
  // as the admin-side mountedRef pattern.
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);
  // bc-cfbd: the bounce of the tap that opened the modal must not reach its
  // backdrop or its buttons.
  const { openedRef, onClickCapture } = useOpenedTapGuard();

  const submit = async (e) => {
    e.preventDefault();
    if (pw === "") { setErr("Enter a password."); return; }
    setChecking(true);
    setSlow(false);
    setErr("");
    const slowTimer = setTimeout(() => { if (mountedRef.current) setSlow(true); }, FETCH_TIMEOUT_MS);
    try {
      // Bounded (bc-ofln): the status check and the body read share one
      // deadline, so a hung connection or a 5xx whose body stalls cannot
      // leave the button on "Checking…" until the browser gives up. The
      // deadline is the longest any request is waited on, never the page's
      // learned one (bc-sgnl, operator decision 2026-11-30): sign-in is one
      // deliberate tap, and a page that learned a fast link gave up on a
      // slow one after 12 s while the server was only slow to answer.
      const { res, body } = await _fetchJson('/api/tournament', {
        headers: requestHeaders({ password: pw, always: true })
      }, REQUEST_DEADLINE_MAX_MS);
      if (!mountedRef.current) return;
      if (res.ok) {
        onSuccess(pw);
      } else if (res.status === 401) {
        setErr("Invalid password. Please try again.");
      } else {
        setErr(body.error || "Authentication failed. Please try again.");
      }
    } catch (e) {
      if (mountedRef.current) setErr(e && e.timedOut ? SIGN_IN_TIMED_OUT_MESSAGE : "Could not reach server. Please try again.");
    } finally {
      clearTimeout(slowTimer);
      if (mountedRef.current) { setChecking(false); setSlow(false); }
    }
  };
  return (
    // zIndex 1000 matches MatchViewerModal's modal layer (the shared
    // .modal-backdrop default of 100 sits below viewer chrome at 200/500 and
    // below the mp-udb announcement overlay at 900); without this the sign-in
    // dialog could be obscured by chrome or by announcement cards.
    <div className="modal-backdrop" ref={openedRef} onClick={onClose} onClickCapture={onClickCapture} style={{ zIndex: 1000 }}>
      <div className="modal auth" onClick={(e) => e.stopPropagation()}>
        <img src="/api/branding/logo" onError={(e) => { e.target.onerror = null; e.target.src = "/logo.jpeg"; }} alt="Tournament logo" className="auth__logo" decoding="async" />
        <div className="auth__title">{reauth ? "Sign in to save" : "Admin sign in"}</div>
        <div className="auth__sub">
          {reauth
            ? "Results saved on this device have not reached the server because the admin password changed. Enter the current password to save them."
            : "Enter the admin password to manage brackets, schedules and results."}
        </div>
        <form onSubmit={submit}>
          <div className="field">
            <label className="field__label" htmlFor="admin-password">Password</label>
            <input
              autoFocus
              className="input"
              type="password"
              id="admin-password"
              name="password"
              value={pw}
              onChange={(e) => { setPw(e.target.value); setErr(""); }}
              placeholder="••••••••"
              disabled={checking}
            />
            {err && <div className="auth__error">{err}</div>}
            {checking && slow && <div className="auth__sub" role="status">{SIGN_IN_SLOW_MESSAGE}</div>}
          </div>
          <button type="submit" className="btn btn--primary btn--lg btn--full" disabled={checking}>{checking ? "Checking…" : "Sign in"}</button>
        </form>
        {resetEnabled && onForgotPassword && (
          <div style={{ marginTop: 16, textAlign: 'center' }}>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={async () => {
                // Confirm intent: reset is global (everyone's
                // re-authenticated): see resetPassword's tournament
                // broadcast. Cheaper to ask twice than to surprise an
                // operator who clicked the wrong link.
                if (await window.confirmDialog({ message: "Reset the admin password? This will sign out all other admins.", confirmLabel: "Reset password", danger: true })) {
                  onForgotPassword();
                }
              }}
              disabled={checking}
            >
              Forgot password?
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// validateCreateTournament: pure validation for the CreateTournament form.
// Returns "" when all fields are valid, or the first error message string.
// Extracted so it can be unit-tested without mounting the full component.
export function validateCreateTournament({ name, pass, date, durationDays, courts, maxCourts }) {
  const trimmedName = typeof name === "string" ? name.trim() : "";
  if (!trimmedName) return "Tournament Name is required.";
  if (!pass) return "Admin Password is required.";
  if (!date || (typeof window.dmyToIso === "function" && !window.dmyToIso(date))) {
    return "Date is required.";
  }
  const daysError = window.tournamentDaysError(durationDays);
  if (daysError) return daysError;
  if (!Number.isInteger(courts) || courts < 1 || courts > (maxCourts || window.MAX_COURTS)) {
    return `Number of courts must be a whole number between 1 and ${maxCourts || window.MAX_COURTS}.`;
  }
  return "";
}

// LaunchUnreadWayOut: under the "Waiting for the tournament" page of the
// organiser's own computer, where a folder that can never be read would
// otherwise leave no next step: the open folder, the way back to the folder
// page and, where no tray icon can show, Stop. Once stopped, only the Stop
// button's own word that Bracket Creator has stopped is left.
function LaunchUnreadWayOut({ launch, stopped, onStopped }) {
  const stopOffered = useStopOffered(true);
  // The Stop button's requests, telling this page when the stop went through.
  const onStoppedRef = useRef(onStopped);
  useEffect(() => { onStoppedRef.current = onStopped; });
  const stopApi = React.useMemo(() => ({
    ...launcherApi,
    stop: async (running) => {
      const answer = await launcherApi.stop(running);
      onStoppedRef.current();
      return answer;
    },
  }), []);
  return (
    <div className="create-away" data-testid="launch-unread-away">
      {!stopped && (
        <>
          <div className="field__hint">
            {typeof launch.folder === "string" && launch.folder
              ? <>The open folder is <span className="folder-where__path">{launch.folder}</span>. Not the folder you meant?</>
              : "Not the folder you meant?"}
          </div>
          <button type="button" className="btn" onClick={goToFolderPage}>Open another tournament</button>
        </>
      )}
      {stopOffered && <StopLaunchButton api={stopApi} />}
    </div>
  );
}

function CreateTournament({ onCreated, authConfig }) {
  // In locked mode the server requires X-Tournament-Password on the
  // bootstrap POST and discards the body's `password` field. The form's
  // single password input is repurposed: in file mode it's the new
  // admin password to set; in locked mode it's the env-var password
  // the operator already supplied via TOURNAMENT_PASSWORD_HASH (now
  // the live admin credential). After a successful bootstrap we cache
  // that same value as the localStorage admin password: in locked
  // mode the cached value IS what subsequent admin requests use to
  // authenticate against the bcrypt hash. Pre-fix the form sent no
  // header, the server discarded the typed password, and the SPA
  // immediately tried to authenticate with a value the env-var hash
  // didn't match → instant 401.
  // authConfig starts as null ("loading") and resolves after the first
  // fetchAuthConfig round-trip. While null, treat as unlocked (file mode
  // rendering): the submit button is disabled until null resolves so
  // the operator can't accidentally omit X-Tournament-Password.
  const locked = authConfig?.mode === "locked";
  const [name, setName] = useState("");
  // Initialize date in canonical DD-MM-YYYY format, not ISO YYYY-MM-DD.
  // toISOString() emits ISO; without this conversion the picker boundary
  // (dmyToIso below) reads it as malformed and renders empty, AND the
  // submit body would send ISO to POST /api/tournament: which now
  // rejects non-DMY dates with 400 "date must be DD-MM-YYYY".
  const [date, setDate] = useState(() => {
    const today = new Date();
    return `${String(today.getDate()).padStart(2, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${today.getFullYear()}`;
  });
  const [durationDays, setDurationDays] = useState(1);
  const [venue, setVenue] = useState("");
  const [courts, setCourts] = useState(2);
  const [pass, setPass] = useState("");
  // Tournament mode (mp-7h7): "officiated" (default) or "self-run".
  // Chosen once at creation; read-only after that. Default officiated
  // means existing deployments are unaffected.
  const [mode, setMode] = useState("officiated");
  // A tournament being created is unsaved input: it holds a new build's
  // automatic reload (app_version.jsx).
  useUnsavedInput(name.trim() !== "" || venue.trim() !== "" || pass !== "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // submit's catch sets setSaving(false) post-await; on success the
  // parent calls onCreated which unmounts CreateTournament. The catch
  // branch only fires on error, so the unmount race is narrow but real
  // (parent navigates away on a different signal during the in-flight
  // fetch). Gate via mountedRef for symmetry with the admin sweep.
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  const isSelfRun = mode === "self-run";

  // bc-dclk: on the computer running a launch, an empty folder shows this form
  // and nothing else, so the way back to the folder page (and, where no tray
  // icon can show, the Stop button) is offered here as on the dashboard.
  const launch = authConfig && authConfig.launch;
  const canOpenAnother = !!(launch && launch.canChooseFolder === true);
  const stopOffered = useStopOffered(canOpenAnother);

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    // Trim before the empty-check so whitespace-only ("   ") doesn't
    // pass the truthy gate. The backend POST /tournament now trims too
    // (handlers_tournament.go), but trimming here avoids the
    // "  My Tournament  " round-trip producing a canonical name that
    // diverges from what the user just typed.
    const trimmedName = name.trim();
    const trimmedVenue = venue.trim();
    // Explicit validation now that noValidate disables native HTML5
    // browser blocking. validateCreateTournament covers name, password,
    // date, number of days and courts range in one pass.
    const validationErr = validateCreateTournament({ name, pass, date, durationDays, courts, maxCourts: window.MAX_COURTS });
    if (validationErr) {
      setError(validationErr);
      return;
    }
    setSaving(true);
    try {
      const config = {
        name: trimmedName, date, durationDays, venue: trimmedVenue,
        password: pass,
        courts: Array.from({ length: courts }, (_, i) => String.fromCharCode(65 + i)),
        mode,
      };
      // In locked mode, the typed password IS the env-var admin
      // credential: pass it as authPassword so api_client sends
      // X-Tournament-Password. In file mode authPassword is undefined
      // and the header is omitted (the bootstrap branch in middleware
      // lets it through unauthenticated).
      const t = await window.API.createTournament(config, locked ? pass : undefined);
      if (!mountedRef.current) return;
      onCreated(t, pass);
    } catch (err) {
      if (mountedRef.current) {
        setError(err.message || "Failed to create tournament");
        setSaving(false);
      }
    }
  };

  // Same render-NaN-as-"" pattern as admin_setup.jsx so clearing the
  // courts input doesn't trigger React's "Received NaN for the value
  // attribute" warning. decideNumericUpdate lives in admin_helpers.jsx,
  // which loads before app.js per index.html.
  const decideNumericUpdate = window.decideNumericUpdate;

  if (saving) {
    return <window.LoadingSpinner text="Creating tournament..." />;
  }

  return (
    <div className="page" style={{ maxWidth: 600, marginTop: 40 }}>
      <div className="card card--pad-lg">
        <h2 style={{ marginBottom: 8 }}>Welcome to Bracket Creator</h2>
        <p style={{ color: "var(--ink-3)", marginBottom: 24 }}>Set up your new tournament to get started.</p>
        <form onSubmit={submit} noValidate>
          <div className="field">
            <label className="field__label" htmlFor="first-run-name">Tournament Name</label>
            {/* The form is noValidate (inline banner reports errors instead of
                native tooltips); `required` stays for assistive-tech semantics. */}
            <input id="first-run-name" className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. London Cup 2026" required />
          </div>
          <div className="row">
            <div className="field"><label className="field__label" htmlFor="first-run-date">Start date (Day 1)</label>
              {/* Picker bounds mirror admin_setup.jsx + admin_competition.jsx. */}
              {/* validateAndNormalizeDate enforces MIN_YEAR–MAX_YEAR; without */}
              {/* these bounds the user could pick 1850 and only learn on submit. */}
              <input id="first-run-date" className="input" type="date" min={`${window.MIN_YEAR}-01-01`} max={`${window.MAX_YEAR}-12-31`} value={window.dmyToIso(date)} onChange={(e) => setDate(window.isoToDmy(e.target.value))} required />
              <div className="field__hint">{window.TOURNAMENT_START_HINT}</div>
            </div>
            <div className="field">
              <label className="field__label" htmlFor="first-run-days">Number of days</label>
              <input
                id="first-run-days"
                className="input"
                type="number"
                min="1"
                max={window.MAX_TOURNAMENT_DURATION_DAYS}
                step="1"
                value={Number.isFinite(durationDays) ? durationDays : ""}
                onChange={(e) => setDurationDays(decideNumericUpdate(e.target.value, 1).value)}
                style={{ maxWidth: 100 }}
                required
              />
              <div className="field__hint">{window.TOURNAMENT_DAYS_HINT}</div>
            </div>
          </div>
          <div className="field"><label className="field__label" htmlFor="first-run-venue">Venue</label><input id="first-run-venue" className="input" value={venue} onChange={(e) => setVenue(e.target.value)} /></div>
          <div className="field">
            <label className="field__label" htmlFor="first-run-courts">Number of Shiaijo (courts)</label>
            <input
              id="first-run-courts"
              className="input"
              type="number"
              min="1"
              max={window.MAX_COURTS}
              step="1"
              value={Number.isFinite(courts) ? courts : ""}
              onChange={(e) => setCourts(decideNumericUpdate(e.target.value, 1).value)}
              required
            />
            <div className="field__hint">{`Enter a number (1-${window.MAX_COURTS}). Courts will be automatically labeled A, B, C, etc.`}</div>
            {/* Same standing note as the edit-tournament form: this is where a
                shiaijo count is typed for the very first time, and it used to
                say nothing about the per-competition count rule. See
                shiaijoVenueHint (admin_helpers.jsx). */}
            <div className="field__hint" data-testid="venue-shiaijo-hint">{window.shiaijoVenueHint(courts)}</div>
          </div>
          {/* Tournament mode selector (mp-7h7). Chosen once at creation;
              immutable after that. Default is officiated (existing behaviour). */}
          <div className="field">
            <label className="field__label" id="first-run-mode-label">Tournament type</label>
            <div role="group" aria-labelledby="first-run-mode-label" style={{ display: "flex", gap: 8, marginTop: 4 }}>
              <button
                type="button"
                className={`btn${mode === "officiated" ? " btn--primary" : ""}`}
                aria-pressed={mode === "officiated"}
                onClick={() => setMode("officiated")}
                style={{ flex: 1 }}
              >
                Officiated
              </button>
              <button
                type="button"
                className={`btn${mode === "self-run" ? " btn--primary" : ""}`}
                aria-pressed={mode === "self-run"}
                onClick={() => setMode("self-run")}
                style={{ flex: 1 }}
              >
                Self-run
              </button>
            </div>
            <div className="field__hint" style={{ marginTop: 6 }}>
              {mode === "officiated"
                ? "An operator manages scoring and bracket progression. All admin actions require the admin password. This is the standard setup."
                : `No dedicated operator. Participants self-report scores. Scoring is public, and so are starting and completing a competition. Anyone can add and edit participants. ${SELF_RUN_NO_CHECK_IN} Organiser setup, corrections and destructive actions such as deleting and importing need the admin password, and deleting a competition asks for it again. Cannot be changed after creation.`}
            </div>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="first-run-password">{locked ? "Admin Password (from TOURNAMENT_PASSWORD_HASH)" : "Admin Password"}</label>
            <input
              id="first-run-password"
              className="input"
              type="password"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              placeholder={locked ? "Enter the env-var password" : "Choose a password"}
              required
            />
            <div className="field__hint">
              {locked && isSelfRun
                ? "This server is in locked mode. Enter the password whose bcrypt hash is in TOURNAMENT_PASSWORD_HASH: it authorises this bootstrap and every organiser action afterwards."
                : locked
                  ? "This server is running in locked mode. Enter the password whose bcrypt hash is in TOURNAMENT_PASSWORD_HASH: it's used both to authorize this bootstrap and as your admin credential afterwards."
                  : isSelfRun
                    ? "Used to authorise tournament setup. In self-run mode, scoring is public so participants don't need this."
                    : "This password will be required to manage the tournament."}
            </div>
          </div>
          {error && (
            <div
              data-testid="create-tournament-error"
              role="alert"
              className="alert alert--error"
              style={{ marginBottom: 8, marginTop: 12 }}
            >
              {error}
            </div>
          )}
          <button type="submit" className="btn btn--primary btn--lg btn--full" style={{ marginTop: 8 }}>
            Create Tournament
          </button>
        </form>
      </div>
      {canOpenAnother && (
        <div className="create-away" data-testid="create-tournament-away">
          <div className="field__hint">
            {typeof launch.folder === "string" && launch.folder
              ? <>This tournament will be kept in <span className="folder-where__path">{launch.folder}</span>. Not the folder you meant?</>
              : "Not the folder you meant?"}
          </div>
          <button type="button" className="btn" onClick={goToFolderPage}>Open another tournament</button>
          {stopOffered && <StopLaunchButton />}
        </div>
      )}
      <VersionFooter />
    </div>
  );
}


// fetchVersionOnce: the one fetch of the build's version for the page, shared by
// every VersionFooter mounted while it is out.
function fetchVersionOnce() {
  if (!window.versionPromise) {
    window.versionPromise = window.API.fetchVersion().then((res) => {
      // `false` = fetch done, no data; distinguishes from `undefined` = not yet fetched.
      window.appVersionInfo = res ?? false;
      return res ?? false;
    });
  }
  return window.versionPromise;
}

export function VersionFooter() {
  const [info, setInfo] = React.useState(window.appVersionInfo || null);

  React.useEffect(() => {
    // window.appVersionInfo is either:
    //   undefined: fetch not yet started/completed
    //   false     : fetch done, no data (null result or network error)
    //   object    : fetch done with version data
    // Already fetched: the initial state read it, and this re-reads it in
    // case it landed between that render and this effect. It is set from a
    // callback, as the fetched value is, never synchronously in the effect.
    if (window.appVersionInfo === undefined && !window.API?.fetchVersion) return;
    const source = window.appVersionInfo !== undefined
      ? Promise.resolve(window.appVersionInfo)
      : fetchVersionOnce();

    let cancelled = false;
    source.then((res) => {
      if (!cancelled) setInfo(res || null);
    });
    return () => { cancelled = true; };
  }, []);

  if (!info || !info.version) return null;
  const versionStr = info.version;
  const isSemver = /^v?\d+\.\d+\.\d+/.test(versionStr);
  const commitShort = info.gitCommit ? info.gitCommit.slice(0, 7) : '';
  const parts = [];
  if (commitShort) parts.push(commitShort);
  if (info.buildDate) parts.push(info.buildDate);

  const versionText = isSemver ? versionStr : parts.join(', ');
  // A version and the link are two parts and keep their one middle dot; a
  // commit and a date make three, and those are joined by commas.
  const linkSep = isSemver || parts.length < 2 ? " · " : ", ";

  return (
    <div className="app-version-footer" data-testid="app-version-footer">
      {versionText}
      {linkSep}
      <a href="https://github.com/gitrgoliveira/bracket-creator" target="_blank" rel="noopener noreferrer" className="app-version-link">
        <svg aria-hidden="true" focusable="false" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
          <path d="M9 18c-4.51 2-5-2-7-2" />
        </svg>
        GitHub
      </a>
    </div>
  );
}

if (typeof window !== 'undefined') {
  window.VersionFooter = VersionFooter;
}

window.App = App;
window.ErrorBoundary = ErrorBoundary;
window.parsePath = parsePath;
window.pathFromState = pathFromState;
// mp-4fd: expose generic notification helper for viewer.jsx (separate bundle).
window.fireNotification = fireNotification;

// The page's boot: LaunchBoot (launch_folder.jsx) mounts the App at once on a
// `mobile-app` page, and in launch mode only once a tournament folder is open,
// handing it auth-config's answer (bc-dclk FR4, FR5).
function renderLaunchedApp(cfg) {
  return <App launchConfig={cfg} />;
}

// Mount the App inside an ErrorBoundary so any uncaught render exception
// renders a recoverable banner instead of a blank screen. Per NFR-008.
ReactDOM.createRoot(document.getElementById("root")).render(
  <ErrorBoundary>
    <LaunchBoot renderApp={renderLaunchedApp} />
    {/* bc-evts S2: the one new-build banner, for the app and the displays. */}
    <VersionBanner />
    {/* Single host for confirmDialog()/promptDialog(): sibling to App so it
        is always mounted exactly once, on every screen (incl. the pre-auth
        login screen's "Forgot password?" confirm). */}
    <window.DialogHost />
  </ErrorBoundary>
);

// Pure helper: returns true when a single announcement should be shown.
// `dismissedKey` is the sessionStorage value for this id (truthy = dismissed).
// `now` defaults to new Date() and can be overridden in tests for determinism.
function isAnnouncementActive(ann, dismissedKey, now) {
  if (!ann || dismissedKey) return false;
  return (now || new Date()) < new Date(ann.expiresAt);
}

function filterActiveAnnouncements(list, now) {
  return list.filter(ann => {
    let dismissedKey = null;
    try {
      dismissedKey = sessionStorage.getItem(`bc_dismissed_announcement_${ann.id}`);
    } catch (_e) {
      // private-browsing modes can throw
    }
    return isAnnouncementActive(ann, dismissedKey, now);
  });
}

export { parsePath, pathFromState, ErrorBoundary, isAnnouncementActive, filterActiveAnnouncements };
