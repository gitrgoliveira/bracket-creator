// Admin side: single tournament. Tournament has multiple Competitions.
// Top-level: Tournament dashboard (all competitions), per-competition pages.

import { applyPatch as patchCompetitionData, applyPatchToCompetitions, checkSeqGap, createPushLedger, matchInComp } from './patch.jsx';
import { createRefetchGate, makeReconnectRefetcher } from './refetch_gate.jsx';
import { readSeqOf, readRunOf } from './read_seq.jsx';
import { createTimerPool } from './timer_pool.jsx';
// Imported from the leaf, not read off `window`: write_result.jsx is
// import-only (see its header) and every consumer ES-imports it directly.
import {
  DOWNSTREAM_KNOCKOUT_PLAYED_CANCELLED,
  LEAGUE_FINISHED_CORRECTION_CANCELLED,
  LOTS_REPLACED_CANCELLED,
  attemptScoreWrite,
  downstreamKnockoutReopenedNotice,
  writeKeepsEditorOpen,
  writePending,
  markToasted,
} from './write_result.jsx';
import { keptInHistoryNote } from './match_groups.jsx';
import { normalizeCompetitionDetail } from './api_serializers.jsx';
import { confirmMatchLabel, confirmRunningCourtMove } from './court_move.jsx';
import { holdsUnsaved, discardUnsaved } from './unsaved_entries.jsx';
import { scoreRowMatchLabel, scoreRowMatchName } from './pool_ids.jsx';
import { mergeSavedCompetition } from './competition_put_body.jsx';
import { AdminCalendarPage } from './admin_calendar.jsx';
import { AdminPostersPage } from './admin_posters.jsx';
import { useWaitForQueuedWrites, QueuedWritesWait, queuedWritesNounFor } from './queued_writes_wait.jsx';
import { checkInApplies } from './competition_shape.jsx';
import { serverHeldCheckIns, NO_CHECK_IN_HELD_SENTENCE } from './qualifier_preview.jsx';
import { isOffline, savedOfflineSentence } from './write_result.jsx';
import { dismissToastById } from './toast_queue.jsx';
import { onDocumentSettled } from './document_versions.jsx';
import { PUBLIC_NAMES_APPLY_CONFIRM, confirmPublicNamesApply } from './public_names_fields.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { noteFirstResultCompetitions } from './first_result_confirm.jsx';
import { notePauseEndTournament } from './pause_end_confirm.jsx';
import { withOwnTimes, readOwnMove } from './admin_shiaijo_feed.jsx';
import { startAllHiddenDrawsNote, DRAW_PUBLISHED_TOAST, DRAW_UNPUBLISHED_TOAST } from './draw_visibility.jsx';
// bc-slim FR16, FR17: the tournament stored on the tablet, and the stream's
// place that a read belongs to.
import { operatorSnapshot, IDLE_FETCH_MS } from './operator_snapshot.jsx';
import { streamResumedByReplay } from './api_client_events.jsx';
import { currentReadAudienceKey } from './api_client_requests.jsx';

const { useState, useEffect, useLayoutEffect, useRef, useCallback } = React;

// closingHistoryToast (bc-mrgc): the toast editMatchScore shows for a write
// that landed but kept something in the match's history (part of it held, or
// a later change it moved there, worded by the reason the answer gives, if
// any), through keptInHistoryNote. Only when
// the write closes the editor: an editor that stays open says so itself
// (useKeptInHistoryNote). A write that did not land keeps its editor open
// too (writeKeepsEditorOpen), where its own banner reports it. null when
// there is nothing to say. Exported for test.
export function closingHistoryToast(result, saveRes) {
  if (!saveRes || writeKeepsEditorOpen(result, saveRes)) return null;
  return keptInHistoryNote(saveRes);
}

const REFRESHABLE_EVENTS = new Set([
  "competition_started",
  "competition_completed",
  "match_updated",
  "tournament_updated",
  // T099: competitor_status_updated fires when a participant's eligibility
  // changes (kiken/fusenpai/fusensho/recovery). Treat it like match_updated
  // for the purposes of refetching this competition's data; the change
  // affects who's eligible for downstream matches and the kachinuki
  // line-up, both of which the schedule/score-editor reads from the
  // competition-details payload. patch.jsx re-broadcasts the event as a
  // window-level CustomEvent for views that maintain their own cache.
  "competitor_status_updated",
  // schedule_updated fires when an operator moves a match to a different
  // court or changes its scheduled time. It carries no competitionId (the
  // relevance check at the subscription site treats any nil-data event as
  // tournament-wide and always triggers the fetchCompetitionDetails refresh).
  "schedule_updated",
  // T191/T192 (US13; FR-050d): swiss_round_generated fires when a new
  // Swiss round's matches are persisted. Carries competitionId +
  // swissCurrentRound + matchCount; the admin section refetches comp
  // detail so the round counter, match list, and "Generate next round"
  // button enable-state all reconcile.
  "swiss_round_generated",
  // participants_updated fires when a participant is checked in or out.
  "participants_updated",
  // bc-drev FR13: draw_generated fires when a draw is made and when two
  // competitors are swapped in it (POST .../draw/swap), draw_discarded when it
  // is discarded. Another organiser device then shows the draw as stored (the
  // Overview's Draw review card, Pools (preview), Bracket (preview)) without a
  // reload; the court console and the calendar already listened for both.
  "draw_generated",
  "draw_discarded",
  // bc-drpb: draw_visibility_changed fires when a draft's draw is published
  // or hidden again (from this tab or another). Carries competitionId +
  // hidden; the open competition refetches so its header's Publish draw /
  // Unpublish and hint line match what the public sees. The dashboard's card
  // line follows the list refetch app.jsx makes on the same event.
  "draw_visibility_changed",
]);

// Page components rendered by AdminApp's view switch (produced by sibling
// admin_*.jsx files, all loaded before this one (see web-mobile/admin_split_plan.md).
const AdminDashboard = window.AdminDashboard;
const AdminCompetition = window.AdminCompetition;
const AdminEditTournament = window.AdminEditTournament;
const AdminCreateCompetition = window.AdminCreateCompetition;
const AdminImportPage = window.AdminImportPage;
const AdminBackupPage = window.AdminBackupPage;
const AdminSchedulePage = window.AdminSchedulePage;
const AdminScoreEditorPage = window.AdminScoreEditorPage;
const AdminShiaijoPage = window.AdminShiaijoPage;
const Modal = window.Modal;

// storeDetailRead: bc-slim FR16: a competition's detail read is stored on the
// tablet as the audience it was sent as, with the place in the stream it
// answered with (operator_snapshot.jsx keepDetail).
function storeDetailRead(compId, data, audience) {
  return operatorSnapshot.keepDetail(compId, data, { seq: readSeqOf(data), run: readRunOf(data), audience });
}

// Pure helper for the "merge an updated competition into the latest
// tournament state" pattern used by AdminApp's async handlers. Takes
// the freshest tournament (from a ref, not the closure-captured prop)
// plus a competitions-array mutator, and returns the new tournament
// to pass to onUpdate.
//
// Bug shape this fixes: AdminApp's handlers (updateCompetition,
// moveMatchCourt, editMatchScore, addCompetition, startCompetition,
// startAllCompetitions, the import onImported callback)
// all do `await window.API.X(...)` then
// `onUpdate({ ...t, competitions: comps })`. The closure-captured `t`
// is the tournament at handler-definition time; if SSE fires during
// the in-flight await and updates the tournament (another comp's
// match completes, a comp starts, etc.), the post-await onUpdate
// clobbers the SSE update with stale state. The tRef / onUpdateRef
// pair (declared in AdminApp at the top of the function and kept
// fresh via useEffect) exists for exactly this purpose, but the
// handlers weren't using it. Extracted as a pure helper so the merge
// logic can be unit-tested in isolation of React state.
function mergeCompetitionsIntoTournament(currentT, mutator) {
  return { ...currentT, competitions: mutator(currentT.competitions || []) };
}

// bc-kcdg: attemptScoreWrite (imported from write_result.jsx, the shared
// confirm+retry loop for a 409 downstream_knockout_played refusal) is the
// single place editMatchScore below -- and therefore every score-editor host
// and both editor bodies -- gets this behaviour; see write_result.jsx's doc
// comment for why the shared loop lives there rather than being defined
// once per host.

// Pure helper for the "merge a tournament-level patch onto the latest
// tournament state" pattern used by AdminApp.updateTournament. Same
// bug-shape rationale as mergeCompetitionsIntoTournament above, but for
// top-level fields (name/date/venue/password) rather than the
// competitions array.
//
// Session-password restore (file mode only): the viewer API strips
// tournament.password from server responses, so a tournament loaded via
// the viewer endpoint has password="" locally even when the session
// still holds the real password. When the patch doesn't carry a new
// password, we restore the session password to the merged result so a
// subsequent re-save (or the API body we build from it) doesn't silently
// wipe the on-disk password.
//
// Locked mode: the backend now rejects PUT /api/tournament with a
// non-empty password (the env-var bcrypt hash is authoritative; the
// on-disk Password is irrelevant). Restoring the session password here
// would cause every locked-mode admin edit (name/venue/courts) to
// 400. When `locked` is true we explicitly send an empty password:
// the backend's locked-mode transform preserves whatever's on disk
// regardless.
function mergeTournamentPatch(currentT, patch, sessionPassword, locked) {
  const next = { ...currentT, ...patch };
  if (locked) {
    next.password = "";
    return next;
  }
  if (!patch.password) next.password = sessionPassword;
  return next;
}

// tournamentFromConflict is the tournament after a save was refused as stale
// (tournament_changed): the 409's copy replaces ours whole, not as a patch on
// top of it, because the server leaves an emptied optional field out of its
// copy, and a patch would keep our stale value for it (and the reloaded form
// would show and re-save it). What the copy does not hold carries over from
// ours: the competitions list and, through mergeTournamentPatch, the password.
function tournamentFromConflict(currentT, copy, sessionPassword, locked) {
  return mergeTournamentPatch({ competitions: currentT.competitions }, copy, sessionPassword, locked);
}

// tournamentPasswordChanged: does this settings body CHANGE the password (the
// auth door, which stays direct)? A body carrying the session password, or none
// (locked mode), only keeps it, and goes through the outbox like any other save.
function tournamentPasswordChanged(body, sessionPassword) {
  return typeof body.password === "string" && body.password !== "" && body.password !== sessionPassword;
}

// The outbox kind of a tournament settings save (API.updateTournament), which
// belongs to no competition (`''`): what a password change waits for, since it
// is sent direct and a settings save still queued here would land after it.
const TOURNAMENT_WRITE_KINDS = Object.freeze(["tournament"]);

// The id of the toast a settings save made with no connection shows, so a late
// refusal the Edit Tournament form says in its banner can take it down.
const SETTINGS_SAVED_OFFLINE_TOAST = "tournament-settings-saved-offline";

function AdminApp({ tournament, onUpdate, onLogout, onViewerMode, onPasswordChange, tweaks, password, view: propView, setView: propSetView, showToast, authConfig, createUploadFailures, onDismissCreateUploadFailures }) {
  const [internalView, setInternalView] = useState({ kind: "dashboard" });
  const view = propView || internalView;
  const setView = propSetView || setInternalView;
  // Hooks must be declared unconditionally before any conditional returns.
  const [adminCompData, setAdminCompData] = useState(null);
  // What the competition view shows now, for a read that failed: the stored
  // copy opens only where the page holds none of its own (bc-slim FR16).
  const adminCompDataRef = useLatestRef(adminCompData);
  // The server pushes applied to adminCompData, for its refetches (push-wins,
  // createPushLedger, patch.jsx): every refetch of it takes its answer through
  // a keeper made as it is sent (pushes.detail()).
  const [pushes] = useState(() => createPushLedger());
  // The competition view's refetch gates (createRefetchGate, refetch_gate.jsx; the
  // SSE effect below makes them), told of the reads made outside it (bc-sseq
  // FR4): detailGateRef the shown competition's detail, as { compId, gate },
  // listGateRef the competitions list, and settingsGateRef the tournament
  // settings. Null while no competition is shown. A read reports the seq of
  // the value its fetcher returned (readSeqOf), before any merge.
  const detailGateRef = useRef(null);
  const listGateRef = useRef(null);
  const settingsGateRef = useRef(null);
  // What the view already holds, for a gate made after the read (a detail or
  // list read can land before the SSE effect makes its gates, and each
  // competition opened makes new ones): the seq of the list's last read, and
  // the shown competition's as { compId, seq }. A gate seeds itself from them
  // as it is made and hands its applied seq back as it goes, so its first
  // event never fetches what the view holds already.
  const listSeedRef = useRef(0);
  const detailSeedRef = useRef({ compId: null, seq: 0 });
  // A list or settings read the last effect still owed (out or waiting when
  // the organiser opened another competition): neither depends on the
  // competition shown, so the next effect's gates ask for it again. The
  // detail read is dropped with its competition.
  const readsOwedRef = useRef({ list: false, settings: false });
  const reportDetailRead = (compId, data) => {
    const held = detailGateRef.current;
    if (held && held.compId === compId) held.gate.applied(readSeqOf(data));
    else if (!held) detailSeedRef.current = { compId, seq: readSeqOf(data) };
  };
  const reportListRead = (comps) => {
    if (listGateRef.current) listGateRef.current.applied(readSeqOf(comps));
    else listSeedRef.current = readSeqOf(comps);
  };
  // An answer read outside a gate that is older than one the gate already
  // applied is dropped before it is shown (createRefetchGate.late, refetch_gate.jsx):
  // shown, it would put older data back while the gate's applied seq stayed
  // above it, so events up to that seq would read as covered and nothing would
  // heal the page.
  const lateDetailRead = (compId, data) => {
    const held = detailGateRef.current;
    return !!(held && held.compId === compId && held.gate.late(readSeqOf(data)));
  };
  const lateListRead = (comps) => !!(listGateRef.current && listGateRef.current.late(readSeqOf(comps)));
  const lateSettingsRead = (tourney) => !!(settingsGateRef.current && settingsGateRef.current.late(readSeqOf(tourney)));
  // Bumped by the Edit Tournament page's Reload, which remounts it from the
  // current settings after a save was refused as stale (tournament_changed).
  const [settingsReloads, setSettingsReloads] = useState(0);
  const [detailSettledId, setDetailSettledId] = useState(null);
  // mp-djc: dashboard "Announce" button opens the broadcast composer
  // in a modal. State lives here (alongside other AdminApp UI state); the
  // modal is rendered only in the dashboard branch below, since that's the
  // sole screen exposing the Announce button. (Other screens reach the
  // composer via the Edit-details page.)
  const [announceOpen, setAnnounceOpen] = useState(false);
  // mp: "Start all" is a high-blast-radius action (it starts every eligible
  // setup competition at once), so it runs through an explicit modal instead
  // of a one-click red button + transient toast. State machine:
  //   phase: "confirm" → operator sees the affected comps and confirms
  //          "running" → Promise.allSettled in flight, inline progress
  //          "result"  → persistent summary; NAMES failures, offers retry
  // `comps` is the working set for the current phase (the comps we will/did
  // start); `failed` is the subset whose start rejected (kept so "Retry
  // failed" can re-run only those). Closed by setting startAll to null.
  const [startAll, setStartAll] = useState(null);

  // Expose a navigation helper used by AdminTopbar's running-strip chips,
  // avoiding prop-drilling through every screen. Set once per mount.
  useEffect(() => {
    window.__adminNavigateToScore = (compId) => setView({ kind: "competition", id: compId, section: "scores" });
    return () => { delete window.__adminNavigateToScore; };
  }, [setView]);

  const t = tournament;
  // Refs so the SSE subscription can read the latest tournament/onUpdate
  // without being torn down every time the tournament object is replaced.
  const tRef = useRef(t);
  const onUpdateRef = useRef(onUpdate);
  // Refs are read by the SSE subscription (which has narrower deps to avoid
  // teardown); refresh them only when the underlying props change.
  useEffect(() => { tRef.current = t; onUpdateRef.current = onUpdate; }, [t, onUpdate]);
  // bc-drev D4 b: what the console shows is what the first-result question
  // judges (first_result_confirm.jsx). Every admin host (the Scores tab and
  // page, Pools and Bracket, their previews included) writes through
  // editMatchScore and so attemptScoreWrite, which asks before the first result
  // of a drawn competition; it can ask only about a competition noted here.
  // The tournament's competitions carry their poolMatches and bracket; the open
  // competition's detail, when loaded, is noted after them, as it is the
  // fresher copy of that one competition.
  const tournamentCompetitions = t && t.competitions;
  // tRef (advanced by the effect above, which runs first) tells a self-run
  // tournament's always-public draws; the notes still follow the competitions
  // alone, so a settings change never re-notes over the fresher detail below.
  useEffect(() => { noteFirstResultCompetitions(tournamentCompetitions, tRef.current); }, [tournamentCompetitions]);
  useEffect(() => {
    const cfg = adminCompData && adminCompData.config;
    if (!cfg || !cfg.id) return;
    noteFirstResultCompetitions([{ ...cfg, poolMatches: adminCompData.poolMatches, bracket: adminCompData.bracket }], tRef.current);
  }, [adminCompData]);
  // bc-late: the question before a start ends a pause (pause_end_confirm.jsx)
  // is judged on the whole tournament this page shows, the open competition's
  // matches read from its detail, as its page draws them, plus this device's
  // queued starts and finishes (withOwnTimes). The court console notes its own
  // court, with what was done there, so nothing is noted over it. Leaving the
  // admin pages forgets the note: a participant is never asked.
  const openDetail = view.kind === "competition" && adminCompData?.config?.id === view.id ? adminCompData : null;
  const consoleShown = view.kind === "shiaijo";
  useEffect(() => {
    if (consoleShown) return;
    const comps = openDetail
      ? (tournamentCompetitions || []).map((c) => (c.id === openDetail.config.id
        ? { ...c, poolMatches: openDetail.poolMatches, bracket: openDetail.bracket } : c))
      : tournamentCompetitions;
    const note = () => notePauseEndTournament(t, withOwnTimes(comps, {}, readOwnMove));
    note();
    return window.API && typeof window.API.subscribeOwnStatusMoves === "function"
      ? window.API.subscribeOwnStatusMoves(note)
      : undefined;
  }, [t, tournamentCompetitions, openDetail, consoleShown]);
  useEffect(() => () => notePauseEndTournament(null), []);
  // Advance tRef alongside onUpdate so two updates in the same tick (before
  // the post-render effect runs) both stand instead of the second spreading a
  // stale tRef.current.
  const applyTournament = useCallback((next) => {
    tRef.current = next;
    onUpdateRef.current(next);
  }, []);
  // AdminApp unmounts on logout / viewer-mode switch. Several async
  // handlers below (updateCompetition's fetchCompetitionDetails,
  // startAllCompetitions) setAdminCompData / setDetailSettledId
  // / setView post-await. Narrow window but real. Gate via mountedRef.
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);
  // A settings save is refused after its form has closed (it was kept and sent
  // later): the Edit Tournament form, if it is open then, shows the refusal
  // with what was typed kept. `lateRefusal` is what it is handed; the view kind
  // is read through a ref because the refusal arrives long after the tap.
  const viewKindRef = useLatestRef(view.kind);
  const [lateRefusal, setLateRefusal] = useState(null);
  useEffect(() => { if (view.kind !== "editTournament") setLateRefusal(null); }, [view.kind]);
  // A screen opens at its top. The page otherwise keeps the scroll position of
  // the screen before it, which left the warnings a save raises on the
  // dashboard above the viewport. A layout effect, so a screen that scrolls to
  // one of its own fields as it opens (Edit details) still does, after this.
  const viewKey = `${view.kind}/${view.id || view.court || ""}`;
  const shownViewKeyRef = useRef(viewKey);
  useLayoutEffect(() => {
    if (shownViewKeyRef.current === viewKey) return;
    shownViewKeyRef.current = viewKey;
    window.scrollTo(0, 0);
  }, [viewKey]);
  // Edit details opens at the Public URL when an address warning sent the
  // organiser there (EDIT_PUBLIC_URL in qr_address.jsx). A button that hands
  // over its click event asks for nothing.
  const openEditTournament = (opts) => setView({ kind: "editTournament", focusPublicURL: !!opts && opts.focus === "publicURL" });
  // A password change waits for this device's queued settings saves
  // (useWaitForQueuedWrites, the one owner of that wait): the screen says what
  // it waits for, with Change the password now and Cancel. The form awaits the
  // save, so a Cancel answers it (`passwordWaitRef` holds that answer).
  const settingsWait = useWaitForQueuedWrites("", TOURNAMENT_WRITE_KINDS);
  // bc-obox C1: Start all draws every offered competition not yet drawn, so it
  // waits for the check-ins this device still has queued for those, as
  // Generate draw and a competition's own Start do (the same owner, over the
  // list). A drawn competition, or one check-in does not apply to, waits for
  // nothing.
  const startAllDraws = ((startAll && startAll.comps) || [])
    .filter((c) => c.status !== "draw-ready" && checkInApplies(t, c.checkInEnabled));
  const startAllWait = useWaitForQueuedWrites(startAllDraws.map((c) => c.id),
    startAllDraws.length > 0 ? window.API.CHECK_IN_WRITE_KINDS : []);
  const passwordWaitRef = useRef(null);
  const cancelPasswordWait = () => {
    settingsWait.cancel();
    const answer = passwordWaitRef.current;
    passwordWaitRef.current = null;
    if (answer) answer(false);
  };
  // "Change the password now": the queued settings saves would land after the
  // password change, so the operator is told what that leaves out, as Start
  // all's "Start now anyway" does. Cancel keeps waiting; the session password
  // switches only once the change is sent (updateTournament, after runNow).
  const changePasswordNowAnyway = async () => {
    const n = settingsWait.count;
    const ok = await window.confirmDialog({
      message:
        `Changing the password now leaves out ${queuedWritesNounFor("settings", n)} made on this device that ${n === 1 ? "has" : "have"} not reached the server yet: ` +
        `${n === 1 ? "it would arrive" : "they would arrive"} after the password change.\n\n` +
        `Change the password now anyway?`,
      confirmLabel: "Change now",
      danger: true,
    });
    if (ok) settingsWait.runNow();
  };

  // R4 (bc-evts stage 3 review 2): a court move or time change this device
  // makes shows at once, as a push would, and a refusal puts the old value back
  // (both told by the outbox, subscribeLocalMatchPatch). Applied to the
  // competition the admin shows and to the tournament every admin page reads.
  // tRef moves with each patch, so two in one tick (a swap) both stand.
  useEffect(() => {
    if (!window.API || typeof window.API.subscribeLocalMatchPatch !== "function") return undefined;
    return window.API.subscribeLocalMatchPatch((event) => {
      const cid = event && event.data && event.data.competitionId;
      if (!cid) return;
      setAdminCompData((prev) => (prev && prev.config && prev.config.id === cid ? patchCompetitionData(prev, event) : prev));
      if (!tRef.current) return;
      // The tournament holds every competition, so a court move re-stamps the
      // court-wide queue numbers rather than shifting one competition's own.
      applyTournament(mergeCompetitionsIntoTournament(tRef.current,
        (comps) => applyPatchToCompetitions(comps, cid, event)));
    });
  }, [applyTournament]);

  // Best-effort post-mutation refresh. Several mutation handlers below
  // (moveMatchCourt, editMatchScore, addCompetition,
  // startCompetition) used to wrap the mutation AND the follow-up
  // fetchCompetitions in the same try/catch. So a transient refresh
  // failure (server slow, network blip) surfaced as a mutation failure,
  // even though the action was already persisted on disk. That misled
  // operators into retrying score saves / start-competition / create-knockout
  // ops that had already succeeded, sometimes producing "already started"
  // or duplicate-ID errors on the second attempt. Separating the refresh
  // into this helper makes the contract explicit: mutation errors throw,
  // refresh errors log + toast a "reload to see latest" hint.
  //
  // Bounded (fetchCompetitions' `bounded`): a score editor waits on this after
  // every write it makes, a representative-bout add's save included, so a
  // refresh that never answers would hold that editor. One given up on is
  // logged and toasts nothing (refreshFailureToast).
  const refreshCompsBestEffort = async (actionLabel) => {
    try {
      const comps = await window.API.fetchCompetitions({ bounded: true });
      if (!mountedRef.current || lateListRead(comps)) return;
      applyTournament(mergeCompetitionsIntoTournament(tRef.current, () => comps));
      reportListRead(comps);
    } catch (e) {
      console.warn(`refresh after ${actionLabel} failed (action did succeed):`, e);
      const toast = refreshFailureToast(actionLabel, e);
      // One notice for a refresh still failing: the toast queue shows each
      // error in turn, so a repeat of the same hint joins the one waiting.
      if (toast && mountedRef.current) showToast(toast, "error", { id: `refresh-failed:${actionLabel}` });
    }
  };

  // Specialised variant for CREATE flows (addCompetition).
  // On refresh failure, merge the just-created record into local state so
  // the caller's immediate navigation to `view.kind="competition", id:
  // created.id` finds the comp in `t.competitions`. Pre-fix, the caller
  // would render the "Competition not found" branch until the next
  // refresh succeeded. Confusing for the user who just clicked "Create".
  // Skips the merge if a (possibly newer) record with the same ID
  // already exists locally; otherwise appends.
  //
  // Defensive normalization: the create-response from the Go server can
  // ship `players: null` (Go nil slice → JSON null) when the handler
  // didn't populate Players before sending. Render paths read
  // `c.players.length`, which crashes on null. Server-side fixes
  // (handlers_competition.go) populate Players for the response, but
  // client-side defense ensures the fallback works even against an
  // older server that still ships null. See normalizeCreatedRecord at
  // the bottom of this file for the pure helper.
  const refreshCompsAfterCreate = async (created, actionLabel) => {
    try {
      const comps = await window.API.fetchCompetitions();
      if (!mountedRef.current || lateListRead(comps)) return;
      applyTournament(mergeCompetitionsIntoTournament(tRef.current, () => comps));
      reportListRead(comps);
    } catch (e) {
      console.warn(`refresh after ${actionLabel} failed (action did succeed):`, e);
      if (mountedRef.current) {
        const normalized = normalizeCreatedRecord(created);
        applyTournament(mergeCompetitionsIntoTournament(tRef.current,
          comps => comps.some(c => c.id === normalized.id) ? comps : [...comps, normalized]));
        showToast(`${actionLabel} succeeded; refresh failed. Reload to see latest`, "error");
      }
    }
  };

  // Re-throws after surfacing the error toast so callers can branch on
  // success vs failure. Pre-fix the catch swallowed the rejection, so
  // every caller that chained .then / .catch (or expected to await this)
  // saw a resolved Promise even when the underlying PUT failed.
  // producing UX like "Saved!" + "Save failed" toasts in quick
  // succession (AdminParticipants.apply) or a "Last saved 13:45:22"
  // stamp on a failed save (AdminSettings.saveNow).
  const updateCompetition = async (cid, next) => {
    let updated;
    try {
      updated = await window.API.updateCompetition(cid, next, password);
    } catch (e) {
      // A roster PUT refused because the roster changed on another desk is
      // not a failure to tell: the page shows the roster as it stands at once
      // (the refusal carries it), and the Participants page lays its change
      // on it and sends it again, or, for a pasted list, says so itself
      // (stage 6 review 12, C1).
      if (e && e.code === "roster_changed") {
        const current = { players: e.players, rosterVersion: e.rosterVersion };
        applyTournament(mergeCompetitionsIntoTournament(tRef.current,
          comps => comps.map(c => c.id === cid ? { ...c, ...current } : c)));
        if (mountedRef.current) setAdminCompData((prev) => storedCompetitionInDetail(prev, cid, current));
        throw e;
      }
      if (e && e.code === "config_changed") {
        const current = (e.competition && typeof e.competition === "object") ? e.competition : {};
        applyTournament(mergeCompetitionsIntoTournament(tRef.current,
          comps => comps.map(c => c.id === cid ? { ...c, ...current } : c)));
        if (mountedRef.current) setAdminCompData((prev) => storedCompetitionInDetail(prev, cid, current));
        throw e;
      }
      showToast(e.message, "error");
      throw e;
    }
    // The roster-PUT response carries a transient `warnings` array (server-
    // authoritative near-duplicate detection). Strip it before merging so it
    // never leaks into competition state (and back onto the next PUT); return
    // it so callers (AdminParticipants.apply) can surface the post-save banner.
    const { warnings: nearDupWarnings, ...updatedComp } = updated || {};
    // Merge PUT response into the LATEST tournament state. tRef.current
    // (not the closure-captured `t`). See mergeCompetitionsIntoTournament
    // at the top of this file for why: SSE may have updated `t` during
    // the await above, and using the closure-captured `t` would clobber
    // those updates with stale state. Same reasoning applies to
    // onUpdateRef.current vs the closure-captured onUpdate.
    applyTournament(mergeCompetitionsIntoTournament(tRef.current,
      comps => comps.map(c => c.id === cid ? mergeSavedCompetition(c, updatedComp, next) : c)));
    // The competition page shows what was stored at once, from the PUT's own
    // answer (stage 6 review 10, m10): the refetch below can fail, and the
    // page then showed the old value (a seed box its old seed) until a push.
    if (updated && mountedRef.current) {
      setAdminCompData((prev) => storedCompetitionInDetail(prev, cid, updatedComp, next));
    }
    // Best-effort detail refresh. Isolated from the rethrow above.
    // a transient failure fetching details after a successful save
    // should not make callers (AdminSettings.saveNow, AdminParticipants.apply)
    // treat the save as failed. Log and move on; SSE will catch up.
    if (view.kind === "competition" && view.id === cid) {
      try {
        const keep = pushes.detail();
        const details = await window.API.fetchCompetitionDetails(cid);
        if (mountedRef.current && !lateDetailRead(cid, details)) {
          setAdminCompData((prev) => keep(prev, details));
          reportDetailRead(cid, details);
        }
      } catch (e) {
        console.error("Failed to refresh competition details after save:", e);
      }
    }
    // The version of the roster the save stored rides on the answer (not
    // enumerable, so the warnings array reads as it always did): a roster
    // write made before the page shows this one is built on it.
    const answer = nearDupWarnings || [];
    Object.defineProperty(answer, "rosterVersion", { value: updatedComp.rosterVersion || "", enumerable: false });
    Object.defineProperty(answer, "configVersion", { value: updatedComp.configVersion || "", enumerable: false });
    // The roster that version names: what the server read back after the
    // write, which can hold another desk's later change, so a roster write
    // made before the page shows this one is built on these players and never
    // on the list that was sent (stage 6 review 13, m3).
    Object.defineProperty(answer, "rosterPlayers", { value: Array.isArray(updatedComp.players) ? updatedComp.players : null, enumerable: false });
    return answer;
  };

  // Mutation handlers split into two phases:
  //   1. Server mutation. Failure shows the error toast and rethrows
  //      (or returns, depending on caller contract) so caller sees the
  //      real outcome.
  //   2. Post-mutation refresh: best-effort via refreshCompsBestEffort.
  //      A refresh failure cannot make the mutation "look failed."
  // bc-evts M5: the move is an entry of the match's outbox, handed over at once:
  // this resolves at once with `{ landed }`, a promise that answers true when
  // the move lands and false when the server refuses it (the refusal is toasted
  // here and triggers a refresh), it is cancelled or a same-court no-op, or it is
  // discarded, so a caller can tell the two apart without waiting on the network.
  // `opts.shown` is the match as the calling door shows it (falls back to the
  // host's tournament copy when omitted); `opts.confirmed` skips the running-match
  // confirm when the caller already asked; `opts.hostUnsavedRef` warns about and
  // discards unsaved inline-editor entries on confirm.
  const moveMatchCourt = async (compId, matchId, newCourt, opts = {}) => {
    // The court and status the door shows; put the old court back if refused (R4).
    const shown = opts.shown || matchInComp((tRef.current?.competitions || []).find((c) => c.id === compId), matchId);
    if (shown && (shown.court || "") === (newCourt || "")) {
      return { landed: Promise.resolve(false) };
    }
    // A running match whose confirmed move is still queued is stopped by that
    // move, so this one finds it waiting on the server and puts it last: it is
    // a waiting match's move (the copy shown overlays only the court, Q5).
    const running = !!(shown && shown.status === "running")
      && !window.API.stoppingCourtMoveQueued(compId, matchId);
    if (running && !opts.confirmed) {
      const unsaved = holdsUnsaved(opts.hostUnsavedRef);
      const ok = await confirmRunningCourtMove({
        label: confirmMatchLabel(shown),
        from: shown.court,
        to: newCourt,
        unsaved,
      });
      if (!ok) return { landed: Promise.resolve(false) };
      if (unsaved) discardUnsaved(opts.hostUnsavedRef);
    }
    let answer;
    try {
      answer = await window.API.moveMatchCourt(compId, matchId, newCourt, password, {
        onRefusal: (e) => { showToast(e.message, "error"); refreshCompsBestEffort("Move"); return true; },
        ...(shown ? { was: { court: shown.court || "" } } : {}),
        ...(running ? { stopsRunning: true, match: shown } : {}),
      });
    } catch (e) {
      showToast(e.message, "error");
      return { landed: Promise.resolve(false) };
    }
    const landed = writePending(answer)
      ? answer.settled.then((v) => !(v && v.discarded), () => false)
      : Promise.resolve(true);
    landed.then((ok) => { if (ok) refreshCompsBestEffort("Move"); });
    return { landed };
  };

  // bc-kcdg: THE single chokepoint every score-editor host (the bracket
  // panel, pools, the schedule score editor, per-court shiaijo) routes a
  // score write through via onEditScore, for both the individual and team
  // editor bodies. attemptScoreWrite above owns the downstream-knockout
  // confirm+retry loop; wiring it here means every host and both editors
  // get it for free.
  const editMatchScore = async (compId, matchId, result, match, opts = {}) => {
    // bc-kcdg: say what the confirmation actually did. The operator agreed to
    // reopen specific later matches; without this the only evidence is the
    // board. The forced write's server answer names what it reopened
    // (attemptScoreWrite hands it here when it comes, the outbox's answer).
    const toastReopened = (ids) => {
      const notice = downstreamKnockoutReopenedNotice(ids);
      if (notice) showToast(notice);
    };
    let saveRes;
    try {
      saveRes = await attemptScoreWrite({
        recordScore: window.API.recordScore,
        confirmDialog: window.confirmDialog,
        compId, matchId, result, password, match,
        // The Start anyway confirm names the bout it would start the way the
        // operator's rows do, never by its raw id.
        label: match ? scoreRowMatchLabel(match) : '',
        // The first-result question names it the same way every other door
        // does (confirmFirstResultFor): the label with the pairing.
        matchName: match ? scoreRowMatchName(match) : '',
        onRefusal: opts && opts.onRefusal,
        onDownstreamReopened: toastReopened,
        // bc-adna: only an admin host's options turn the court_busy warning
        // on (the court console never sends it); a write resent after the
        // outbox brought the refusal back is handed to the editor (onForced).
        allowCourtForce: !!(opts && opts.allowCourtForce),
        onForced: opts && opts.onForced,
      });
    } catch (e) {
      // Every error toasted here is marked, so a host that catches it to show
      // the same sentence on a card or a row does not toast it a second time
      // (markToasted, write_result.jsx).
      if (e.downstreamKnockoutPlayedCancelled) {
        // Declining the override leaves everything as it was: neither this
        // match nor the later one it depends on was written.
        showToast(DOWNSTREAM_KNOCKOUT_PLAYED_CANCELLED);
        throw markToasted(e);
      }
      // Declining the finished-league warning leaves the result as it was.
      if (e.leagueFinishedCancelled) {
        showToast(LEAGUE_FINISHED_CORRECTION_CANCELLED);
        throw markToasted(e);
      }
      // Declining the lots warning leaves the bout and the lots as they were.
      if (e.lotsReplacedCancelled) {
        showToast(LOTS_REPLACED_CANCELLED);
        throw markToasted(e);
      }
      // bc-adna: if the operator cancelled forcing court, toast nothing and mark toasted
      if (e.courtForceCancelled) {
        throw markToasted(e);
      }
      // bc-drev D4 b: the operator answered Not yet to "Start <competition>?",
      // or Don't start to the question about pool winners the knockout leaves
      // out (first_result_confirm.jsx), or Not yet to the one about a pause
      // (pause_end_confirm.jsx). Nothing was sent; it is their choice, not a
      // failure, so the toast is not an error.
      if (e.firstResultCancelled || e.pauseEndCancelled) {
        showToast(e.message);
        throw markToasted(e);
      }
      showToast(e.message, "error");
      throw markToasted(e);
    }
    // A collaborator that still answers directly attaches the ids itself.
    if (saveRes && saveRes.downstreamReopened) toastReopened(saveRes.downstreamReopened);
    // bc-evts: the outbox has the write. Nothing is on the server yet, so the
    // editor gets the pending answer at once (never held behind a refetch),
    // and what the server answered is read when it comes: the kept-in-history
    // note, then the refresh, as for a write that answered directly.
    if (writePending(saveRes)) {
      saveRes.settled.then((body) => {
        if (!body || body.discarded) return;
        const late = closingHistoryToast(result, body);
        if (late) showToast(late);
        refreshCompsBestEffort("Score");
      }, () => {});
      return saveRes;
    }
    const keptNote = closingHistoryToast(result, saveRes);
    if (keptNote) showToast(keptNote);
    // F5: when the write was only queued (offline/transient), skip the
    // best-effort refresh. There is nothing new on the server yet.
    // Return saveRes so callers (onSubmit/onSubmitAndNext props) can
    // propagate the { queued: true } signal up to the score editor.
    if (saveRes && saveRes.queued) return saveRes;
    await refreshCompsBestEffort("Score");
    // No {stale:true} answer exists any more (bc-mrgc phase 3): a write the
    // server does not apply is kept in the match's history and answered
    // superseded (applied:false, heldGroups), which the editor reports itself
    // (notLandedBanner) and the refresh above resyncs.
    return saveRes;
  };

  const addCompetition = async (c) => {
    let created;
    try {
      created = await window.API.createCompetition(c, password);
    } catch (e) {
      showToast(e.message, "error");
      throw e;
    }
    // Use the create-flow refresh: on refresh failure, merge `created`
    // into local state so the caller's immediate navigation to the new
    // comp's view doesn't render "Competition not found". Pre-fix the
    // generic refreshCompsBestEffort left local state stale, breaking
    // the post-create navigation.
    await refreshCompsAfterCreate(created, "Create");
    return created;
  };

  // Opens the confirm modal (does NOT start anything). The dashboard's
  // "Start all" button calls this; confirmation happens inside the modal.
  //
  // A competition whose shiaijo allocation the draw cannot split is SPLIT OUT
  // rather than offered: the server refuses its start with a 400, so batching
  // it in produced a guaranteed entry in the "failed" list and a raw API
  // message. Same derived value as the competition header and the dashboard
  // card (competitionDrawBlockedReason, admin_helpers.jsx). They are listed in
  // the modal with their reason instead of being silently dropped, so "start
  // all" never quietly means "start most".
  const startAllCompetitions = () => {
    const { startable, blocked } = window.partitionStartableCompetitions(t.competitions, t.courts);
    // Nothing to say at all: no eligible competitions.
    if (startable.length === 0 && blocked.length === 0) return;
    // When EVERY eligible competition is blocked, still open the modal.
    // Returning early would leave the dashboard's "Start all" button dead on
    // click with no explanation anywhere.
    setStartAll({ phase: "confirm", comps: startable, blocked, failed: [] });
  };

  // Runs the actual start for a given set of competitions. Used both for the
  // initial confirm and for "Retry failed" (which passes only the failures).
  // Keeps the tRef/onUpdateRef/mountedRef discipline of the other handlers.
  const runStartAll = async (comps) => {
    setStartAll({ phase: "running", comps, failed: [] });

    const results = await Promise.allSettled(comps.map(c => window.API.startCompetition(c.id, password)));

    const failed = [];
    results.forEach((r, i) => {
      if (r.status === "rejected") {
        console.error(`Failed to start ${comps[i].name}:`, r.reason);
        failed.push({ comp: comps[i], reason: (r.reason && r.reason.message) || String(r.reason) });
      }
    });

    // Best-effort refresh. A refresh failure must not mask which comps
    // actually started (the result summary below is authoritative).
    try {
      const fresh = await window.API.fetchCompetitions();
      if (mountedRef.current && !lateListRead(fresh)) {
        applyTournament(mergeCompetitionsIntoTournament(tRef.current, () => fresh));
        reportListRead(fresh);
      }
    } catch (e) {
      console.error("startAllCompetitions: post-start refresh failed", e);
      if (mountedRef.current) showToast("Failed to refresh after start. Try reloading.", "error");
    }

    if (!mountedRef.current) return;
    // Persistent result: does NOT auto-dismiss. Operator closes it.
    setStartAll({ phase: "result", comps, failed, succeeded: comps.length - failed.length });
  };
  const runStartAllRef = useLatestRef(runStartAll);
  const startAllAfterCheckIns = (comps) => startAllWait.run(() => runStartAllRef.current(comps));
  // "Start now anyway": the draws are made from the check-ins the server
  // holds, so the operator is told who that leaves out. A competition the wait
  // is for whose server holds no check-in draws everyone (the opt-in rule), so
  // the confirm says that for it instead (serverHeldCheckIns).
  const startAllNowAnyway = async () => {
    const n = startAllWait.count;
    const waitedFor = startAllDraws.filter((c) => window.API.queuedWritesOf(c.id, window.API.CHECK_IN_WRITE_KINDS) > 0);
    const noneHeld = waitedFor.filter((c) => serverHeldCheckIns(c.players, window.API.queuedCheckInsWere(c.id)) === 0);
    // Names the competitions whose server holds no check-in; a wait for one
    // competition alone says NO_CHECK_IN_HELD_SENTENCE instead.
    const noneHeldSentence = () =>
      `The server holds no check-in for ${noneHeld.map((c) => c.name).join(", ")}, so ${noneHeld.length === 1 ? "its draw includes" : "their draws include"} every competitor.`;
    let cost = waitedFor.length > 1 && noneHeld.length === waitedFor.length ? noneHeldSentence() : NO_CHECK_IN_HELD_SENTENCE;
    if (noneHeld.length < waitedFor.length) {
      cost = `A draw made now uses only the check-ins the server holds: a competitor whose check-in has not arrived is left out of the draw.`;
      if (noneHeld.length > 0) cost += ` ${noneHeldSentence()}`;
    }
    const ok = await window.confirmDialog({
      message:
        `${queuedWritesNounFor("checkin", n)} made on this device ${n === 1 ? "has" : "have"} not reached the server yet. ` +
        `${cost}\n\n` +
        `Start now anyway?`,
      confirmLabel: "Start now",
      danger: true,
    });
    if (ok) startAllWait.runNow();
  };

  const startCompetition = async (cid) => {
    const c = (t.competitions || []).find(cc => cc.id === cid);
    if (!c) return;
    showToast(`Starting ${c.name}…`);
    try {
      await window.API.startCompetition(cid, password);
    } catch (e) {
      showToast(e.message, "error");
      return;
    }
    await refreshCompsBestEffort("Start");
    showToast(`${c.name} started`);
  };

  // Publish draw / Unpublish from a dashboard card (bc-drpb): the same writes
  // and toasts as the draw preview header's, then the refetch brings the card
  // its new state. A refusal (the draft was started or discarded elsewhere
  // meanwhile) says the server's sentence and refetches, as the header does.
  const setDrawVisibility = async (cid, publish) => {
    const action = publish ? "Publish draw" : "Unpublish";
    try {
      if (publish) await window.API.publishDraw(cid, password);
      else await window.API.unpublishDraw(cid, password);
    } catch (e) {
      showToast(e.message, "error");
      if (e.code) await refreshCompsBestEffort(action);
      return;
    }
    await refreshCompsBestEffort(action);
    showToast(publish ? DRAW_PUBLISHED_TOAST : DRAW_UNPUBLISHED_TOAST);
  };

  // Re-throws after surfacing the error toast, exactly like updateCompetition
  // and addCompetition above, so the Edit-details form can put the server's
  // reason in its own banner. It used to swallow the rejection into a `false`
  // return, which left an 8-second toast as the only trace of, say, the
  // orphaned-shiaijo refusal — long gone by the time the operator scrolled
  // back to the Save button. `false` still means "component unmounted mid-PUT"
  // (nothing to report to), which is why the boolean survives.
  // bc-obox G4b: a save goes to the outbox and is answered at once ({ pending,
  // settled }), so the form closes on that answer and the app shows the
  // operator's settings straight away; the server's answer arrives later, as
  // `settled`. A save refused as stale (tournament_changed) or on its merits
  // takes the current copy back, and says so in the Edit Tournament form when it
  // is open then (the typed values stay until its Reload), else the outbox's
  // alert does. A password change is the auth door and stays direct: it waits
  // for the settings saves still queued, then answers as it always did.
  //
  // `opts`, for a page that saves one part of the settings and says itself how
  // the save went (the Posters page, bc-qrps); the Edit tournament form passes
  // none, so its behaviour is the one above:
  //   quiet       no "Tournament updated", no saved-offline toast and no
  //               error toast for a save that throws: the page shows its own
  //               status line;
  //   onRefusal   the page's claim on a refusal (tournament_changed, a 400),
  //               asked before the Edit tournament form's, so a refusal made on
  //               that page reaches it and never the outbox's alert; a page no
  //               longer shown answers false and the alert tells it;
  //   onSettled   called with the server's answer once the save lands (its
  //               tournamentVersion is the version the page sends next), or with
  //               null when the save was discarded from the held writes.
  const updateTournament = async (patch, opts = {}) => {
    const quiet = !!opts.quiet;
    // Treat an unknown (null) authConfig conservatively; same as locked.
    // If the mode hasn't resolved yet, sending the session password in the
    // PUT body would trigger a 400 "password rotation is disabled" on a
    // locked-mode server. In file mode an empty body password is safe:
    // the backend preserves the on-disk value rather than clearing it.
    const locked = authConfig === null || authConfig.mode === "locked";
    try {
      // Use tRef.current (not the closure-captured `t`) for BOTH the API
      // body and the local-state updates. Same closure-capture bug shape that
      // mergeCompetitionsIntoTournament's docstring describes for the other
      // async handlers: an SSE update during the save would be clobbered by
      // pre-save state until the next refresh.
      const sendBody = mergeTournamentPatch(tRef.current, patch, password, locked);
      // What local state keeps of the patch: confirmPublicNames is request-only
      // (the server never stores it), and a copy kept here would ride every
      // later save and confirm a public-names change nobody was asked about.
      const { confirmPublicNames: _confirmed, ...stored } = patch;
      // sendBody carries the patch's tournamentVersion: the settings the Edit
      // Tournament form was filled from, not tRef.current's freshest copy. A
      // save made after another device's is then refused (tournament_changed)
      // instead of writing the form's old values over theirs.
      if (tournamentPasswordChanged(sendBody, password)) {
        // Goes on at once when nothing is queued; else once the queued saves
        // have arrived, or when the operator chooses to go on. Cancel answers
        // false: nothing is sent and the form stays open as it was.
        const go = await new Promise((resolve) => {
          passwordWaitRef.current = resolve;
          settingsWait.run(() => { passwordWaitRef.current = null; resolve(true); });
        });
        if (!go || !mountedRef.current) return false;
        // Surface the new password to the parent BEFORE the API call so the
        // session/store updates even if the request errors after.
        if (onPasswordChange) onPasswordChange(patch.password);
        let saved;
        try {
          saved = await window.API.updateTournamentPassword(sendBody, password);
        } catch (e) {
          // The server's own list of competitions the changed default would set
          // differs from the form's: ask about it, then send the save confirmed.
          if (!e || e.code !== PUBLIC_NAMES_APPLY_CONFIRM) throw e;
          // Refused before anything was stored: the session goes back to the
          // password the server still holds while the question is open, so a No
          // leaves it signed in, and takes the new one again for the resend.
          if (onPasswordChange) onPasswordChange(password);
          if (!(await confirmPublicNamesApply(e.competitions, sendBody.defaultPublicNames))) return false;
          if (onPasswordChange) onPasswordChange(patch.password);
          saved = await window.API.updateTournamentPassword({ ...sendBody, confirmPublicNames: true }, password);
        }
        // Bail if the admin navigated away during the in-flight PUT.
        if (!mountedRef.current) return false;
        // Re-read tRef.current AFTER the await: the patch just persisted is
        // applied on top of the freshest snapshot, with the version the save
        // answered, so the next save is made from the settings just stored.
        applyTournament({ ...mergeTournamentPatch(tRef.current, stored, password, locked), tournamentVersion: saved.tournamentVersion });
        if (!quiet) showToast("Tournament updated");
        if (opts.onSettled) opts.onSettled(saved);
        return true;
      }
      // What the form has not closed over yet: the refusal handlers below read
      // these at the time the answer comes.
      const takeCurrentCopy = async (e) => {
        let copy = e && e.code === "tournament_changed" ? e.tournament : null;
        if (!copy) {
          // Refused on its merits: the settings shown are not what is stored,
          // so the stored ones come back (best effort; the next refetch does it
          // too).
          try { copy = await window.API.fetchTournament(); } catch (_e) { copy = null; }
        }
        if (copy && !copy.error && !lateSettingsRead(copy)) {
          applyTournament(tournamentFromConflict(tRef.current, copy, password, locked));
          if (settingsGateRef.current) settingsGateRef.current.applied(readSeqOf(copy));
        }
      };
      // bc-hnam: the server judged the changed default against the competitions
      // it holds, and its list differs from the one the form asked about (one
      // was added or changed on another device). The form is closed by now, so
      // the question is asked here, about the server's list; Yes sends the same
      // save confirmed, No leaves the stored settings (takeCurrentCopy brought
      // them back as the refusal settled).
      const askApplyThenResend = async (e, body) => {
        if (!(await confirmPublicNamesApply(e.competitions, body.defaultPublicNames))) return;
        try {
          await queueSave({ ...body, confirmPublicNames: true });
        } catch (err) {
          showToast(err.message, "error");
        }
      };
      const queueSave = async (body) => {
        const res = await window.API.updateTournament(body, password, {
          onRefusal: (e) => {
            // The save was not made: the "saved, goes out once the connection is
            // back" toast is no longer true, whoever tells the refusal (shown or
            // still queued behind another toast).
            dismissToastById(SETTINGS_SAVED_OFFLINE_TOAST);
            if (e && e.code === PUBLIC_NAMES_APPLY_CONFIRM) {
              askApplyThenResend(e, body);
              return true;
            }
            // The page that made the save claims it first, when it is still there.
            // A save the page made is never the Edit tournament form's: when the
            // page is gone, the outbox's alert tells it.
            if (opts.onRefusal) return !!opts.onRefusal(e);
            // The form, when open now, says it itself (with what was typed kept);
            // else the outbox's alert does.
            if (!mountedRef.current || viewKindRef.current !== "editTournament") return false;
            setLateRefusal({ code: e && e.code, message: e && e.message });
            return true;
          },
        });
        // The settings the operator just saved show at once (the freshest
        // snapshot with the patch on top, as before); the version they were
        // saved at comes with the server's answer.
        applyTournament(mergeTournamentPatch(tRef.current, stored, password, locked));
        // Kept on this device and sent when the link allows: a save made with no
        // connection says so now, not when it lands (the same line the court-call
        // composer gives).
        if (isOffline() && !quiet) showToast(savedOfflineSentence("Tournament settings"), "success", { id: SETTINGS_SAVED_OFFLINE_TOAST });
        onDocumentSettled(res.settled, (saved) => {
          // Discarded from the held-writes list (or sent by another tab, whose
          // answer this one does not hold): nothing of it is known here, so the
          // stored settings come back.
          if (!saved || saved.discarded) {
            takeCurrentCopy(null);
            if (opts.onSettled) opts.onSettled(null);
            return;
          }
          // Only the version: tRef.current already holds the patch, and a later
          // save of the operator's, queued behind this one, must not be undone.
          applyTournament({ ...tRef.current, tournamentVersion: saved.tournamentVersion });
          if (mountedRef.current && !quiet) showToast("Tournament updated");
          if (opts.onSettled) opts.onSettled(saved);
        }, takeCurrentCopy);
      };
      await queueSave(sendBody);
      return true;
    } catch (e) {
      if (!mountedRef.current) return false;
      // The settings changed on another device: the app takes the current copy
      // (the Edit form keeps what was typed until its Reload remounts it from
      // this copy, so a stale save stays refused until then).
      if (e && e.code === "tournament_changed" && e.tournament) {
        applyTournament(tournamentFromConflict(tRef.current, e.tournament, password, locked));
      } else if (!quiet) {
        // A quiet page shows the failure in its own status line, so the
        // operator is told once.
        showToast(e.message, "error");
      }
      throw e;
    }
  };

  useEffect(() => {
    if (view.kind !== "competition") {
      setAdminCompData(null);
      setDetailSettledId(null);
      return;
    }
    let cancelled = false;
    // Clear stale data from the previously-viewed competition so the
    // header/modal don't briefly render with another comp's identity.
    setAdminCompData(prev => (prev && prev.config && prev.config.id === view.id) ? prev : null);
    setDetailSettledId(null);
    const keep = pushes.detail();
    const compId = view.id;
    // bc-slim FR16: the audience the read is sent as (storeDetailRead).
    const audience = currentReadAudienceKey();
    window.API.fetchCompetitionDetails(compId)
      .then(data => {
        if (cancelled) return;
        if (lateDetailRead(compId, data)) { setDetailSettledId(compId); return; }
        setAdminCompData((prev) => keep(prev, data));
        reportDetailRead(compId, data);
        storeDetailRead(compId, data, audience);
        setDetailSettledId(compId);
      })
      .catch(async (err) => {
        if (cancelled) return;
        console.error(err);
        // bc-slim FR16: a read that failed opens the competition from the
        // tablet's stored copy, shown with its time, when this page holds
        // none of its own; it is read again when the link comes back.
        const onScreen = adminCompDataRef.current;
        const stored = onScreen && onScreen.config && onScreen.config.id === compId
          ? null
          : await operatorSnapshot.openDetail(compId, audience);
        if (cancelled) return;
        if (stored) {
          setAdminCompData((prev) => (prev && prev.config && prev.config.id === compId ? prev : stored.data));
          if (!detailGateRef.current) detailSeedRef.current = { compId, seq: operatorSnapshot.seedFor(stored) };
        }
        setDetailSettledId(compId);
      });
    return () => { cancelled = true; };
  }, [view.id, view.kind, pushes, adminCompDataRef]);

  // bc-slim FR17: once the stream has brought no event for IDLE_FETCH_MS, the
  // competitions an event marked stale (or never read) are read one at a time
  // and stored on the tablet, so it holds the whole tournament current for the
  // next outage. A competition whose read failed waits a minute before it is
  // asked for again, and nothing is read while the tab is hidden or the
  // device is offline.
  useEffect(() => {
    let inFlight = false;
    let stopped = false;
    const failedAt = new Map();
    const tick = () => {
      if (inFlight || document.hidden || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
      const nowMs = Date.now();
      const id = operatorSnapshot.idleFetches().find((cid) => !(nowMs - (failedAt.get(cid) || 0) < 60000));
      if (!id) return;
      inFlight = true;
      const audience = currentReadAudienceKey();
      window.API.fetchCompetitionDetails(id)
        .then((data) => {
          if (!stopped) storeDetailRead(id, data, audience);
        }, () => { failedAt.set(id, Date.now()); })
        .finally(() => { inFlight = false; });
    };
    const timer = setInterval(tick, IDLE_FETCH_MS / 2);
    return () => { stopped = true; clearInterval(timer); };
  }, []);

  useEffect(() => {
    if (view.kind === "competition") {
      // `cancelled` is the master gate: cleanup flips it true, and every
      // async resolution paths through it before calling state setters.
      // This is what makes navigation-during-in-flight-fetch safe.
      let cancelled = false;
      const compId = view.id;
      const timerPool = createTimerPool();
      // bc-sseq FR4: one refetch per burst. Every event that used to schedule
      // its own fetch asks a gate (createRefetchGate, refetch_gate.jsx), which sends
      // one per burst and none for an event the applied answer already holds
      // (its X-Event-Seq, read_seq.jsx).
      // detailGate: the competition shown, 300 to 500 ms after the event; its
      // answer goes through a keeper made as it is sent (push-wins,
      // createPushLedger).
      const detailGate = createRefetchGate({
        schedule: timerPool.schedule,
        fetch: () => window.API.fetchCompetitionDetails(compId),
        take: () => {
          if (cancelled) return undefined;
          const keep = pushes.detail();
          const audience = currentReadAudienceKey();
          return (data) => {
            // Cancelled flag is the primary navigation guard. The id check is
            // belt-and-braces in case a fetch comes back with unexpected data
            // shape.
            if (cancelled || data?.config?.id !== compId) return false;
            setAdminCompData((prev) => keep(prev, data));
            storeDetailRead(compId, data, audience);
            return true;
          };
        },
        maxDelayMs: 500,
        // Read at each schedule, so a test's Math.random stub reaches it.
        random: () => Math.random(),
        onError: (err) => console.error("Failed to refresh competition details", err),
      });
      // listGate: tournament-wide refreshes, coalesced across all events so
      // the topbar's running-strip stays current without firing one
      // fetchCompetitions() per match update, 300 to 1,500 ms after the
      // event. Only one is out at a time (the gate), so an event arriving
      // while it is out can't kick off a second concurrent fetch that might
      // resolve out-of-order and clobber fresher data.
      // Each gate holds ONE kind of read, so its applied seq covers one kind
      // of payload: a competitions read (out-of-gate ones included, see
      // reportListRead) says nothing of the tournament settings, so the
      // settings (name/date/venue/courts, announced by tournament_updated)
      // have a gate of their own. tRef moves with each apply, so the two
      // answers landing in one tick both stand.
      const listGate = createRefetchGate({
        schedule: timerPool.schedule,
        fetch: () => window.API.fetchCompetitions(),
        // The gate shows what it read, so it can leave an older answer than a
        // read the page already shows unshown.
        take: () => (comps) => {
          applyTournament({ ...tRef.current, competitions: comps });
        },
        maxDelayMs: 1500,
        random: () => Math.random(),
        onError: (err) => console.error("Failed to refresh competitions", err),
      });
      const settingsGate = createRefetchGate({
        schedule: timerPool.schedule,
        fetch: () => window.API.fetchTournament(),
        take: () => (tourney) => {
          // No tournament configured (null): nothing to show.
          if (!tourney) return;
          applyTournament({ ...tourney, competitions: (tRef.current && tRef.current.competitions) || [] });
        },
        maxDelayMs: 1500,
        random: () => Math.random(),
        onError: (err) => console.error("Failed to refresh tournament settings", err),
      });
      detailGateRef.current = { compId, gate: detailGate };
      listGateRef.current = listGate;
      settingsGateRef.current = settingsGate;
      listGate.seed(listSeedRef.current);
      if (detailSeedRef.current.compId === compId) detailGate.seed(detailSeedRef.current.seq);
      if (readsOwedRef.current.list) listGate.now();
      if (readsOwedRef.current.settings) settingsGate.now();
      readsOwedRef.current = { list: false, settings: false };
      const refetchDetail = (seq) => detailGate.event(seq);
      const scheduleTournamentRefresh = (needsTournament, seq) => {
        if (needsTournament) settingsGate.event(seq);
        listGate.event(seq);
      };
      // F6b: per-subscription seq tracker, reset on each effect run.
      const sseSeq = { lastSeq: 0 };

      // F8: resync on tab resume. When the tab becomes visible, reconnect
      // SSE and refresh competition + tournament data so the admin console
      // is current after the tab was backgrounded. Removed in cleanup.
      const onVisibilityChange = () => {
        if (document.hidden || cancelled) return;
        window.API.reconnectEvents();
        detailGate.now();
        listGate.now();
        settingsGate.now();
      };
      document.addEventListener('visibilitychange', onVisibilityChange);

      const unsub = window.API.subscribeToEvents((event) => {
        if (cancelled) return;

        // F6b: heartbeat. Liveness only, no patch, no seq advance.
        if (event.type === 'heartbeat') return;

        // F6b: resync_required. Server restarted / replay unsatisfiable.
        // Reset seq to the server's head and trigger a full refresh.
        if (event.type === 'resync_required') {
          sseSeq.lastSeq = (typeof event.seq === 'number') ? event.seq : 0;
          // Every held copy may be wrong: no push outranks the refetch,
          // and no answer held counts as applied (a new stream).
          pushes.clear();
          detailGate.restart();
          listGate.restart();
          settingsGate.restart();
          return;
        }

        // F6b: gap detection. Run on every event so the seq counter
        // advances even for events with no match payload. On a gap,
        // trigger the same scoped refetch the per-type branches use.
        const seqResult = checkSeqGap(sseSeq, event.seq, () => {
          detailGate.now();
          listGate.now();
          settingsGate.now();
        });
        if (seqResult.duplicate) return;

        if (REFRESHABLE_EVENTS.has(event.type)) {
          // tournament_updated carries null data (tournament-wide change). Always
          // relevant.  match_updated / competition_started / competition_completed
          // carry competitionId. Skip if they belong to a different competition.
          const relevant = event.type === "tournament_updated"
            || !event.data?.competitionId
            || event.data.competitionId === compId;
          if (relevant) {
            // Apply partial update immediately for responsive UI.
            // T099: competitor_status_updated also routes through applyPatch
            // so the window-level CustomEvent fires for downstream listeners;
            // applyPatch returns `prev` unchanged for this event type, so
            // the setAdminCompData call is identity-preserving (no
            // gratuitous re-render).
            if (event.type === "match_updated" || event.type === "competitor_status_updated") {
              setAdminCompData(prev => pushes.push(prev, prev && prev.config && prev.config.id, event));
            } else if (event.type === "tournament_updated"
                || event.type === "draw_generated" || event.type === "draw_discarded") {
              // A new or changed draw names other sides in the same match
              // ids: no pushed copy outranks the refetch.
              pushes.clear();
            }
            // Still trigger full refresh (jittered, once per burst) to
            // reconcile standings/propagation
            refetchDetail(event.seq);
          }
          // Any of these may change the topbar running-strip (matches becoming
          // running/done in *other* competitions, a comp starting, a dependent
          // knockout unblocking, …). Coalesced so a burst is one fetch.
          // tournament_updated also needs the tournament config itself.
          if (event.type === "match_updated"
              || event.type === "competition_started"
              || event.type === "competition_completed"
              || event.type === "competitor_status_updated"
              || event.type === "swiss_round_generated"
              || event.type === "draw_generated"
              || event.type === "draw_discarded") {
            scheduleTournamentRefresh(false, event.seq);
          } else if (event.type === "tournament_updated") {
            scheduleTournamentRefresh(true, event.seq);
          }
        }
      // A stream that reopens after an error may be a restarted server's
      // (its seqs begin again): no answer held counts as applied, and one
      // refetch of each follows. One reopened as a resume in a known run
      // (bc-slim FR17) is replayed what it missed, or told resync_required:
      // only a gate behind the last event seen (its read failed while the
      // link was down) reads, and the competition shown when it is stale on
      // the tablet's copy (shown from it, an event no replay brings back).
      }, makeReconnectRefetcher(() => {
        if (cancelled) return;
        if (streamResumedByReplay()) {
          const seen = sseSeq.lastSeq;
          if (operatorSnapshot.needsFetch(compId)) detailGate.now();
          else if (seen > 0) detailGate.event(seen);
          if (seen > 0) {
            listGate.event(seen);
            settingsGate.event(seen);
          }
          return;
        }
        detailGate.restart();
        listGate.restart();
        settingsGate.restart();
      }));
      return () => {
        cancelled = true;
        timerPool.clearAll();
        listSeedRef.current = listGate.appliedSeq();
        detailSeedRef.current = { compId, seq: detailGate.appliedSeq() };
        readsOwedRef.current = { list: listGate.pending(), settings: settingsGate.pending() };
        detailGate.dispose();
        listGate.dispose();
        settingsGate.dispose();
        if (detailGateRef.current && detailGateRef.current.gate === detailGate) detailGateRef.current = null;
        if (listGateRef.current === listGate) listGateRef.current = null;
        if (settingsGateRef.current === settingsGate) settingsGateRef.current = null;
        document.removeEventListener('visibilitychange', onVisibilityChange);
        unsub();
      };
    }
  }, [view.id, view.kind, pushes, applyTournament]); // t and onUpdate accessed via refs to avoid churn; pushes and applyTournament never change

  if (view.kind === "dashboard") {
    return <>
      <AdminDashboard
        tournament={t}
        password={password}
        onOpenCompetition={(id, section) => setView({ kind: "competition", id, section: section || "overview" })}
        onCreateCompetition={() => setView({ kind: "createComp" })}
        onEditTournament={openEditTournament}
        onAnnounce={() => setAnnounceOpen(true)}
        onOpenSchedule={() => setView({ kind: "schedule" })}
        onOpenCalendar={() => setView({ kind: "calendar" })}
        onOpenScoreEditor={() => setView({ kind: "scoreEditor" })}
        onOpenRegistration={() => setView({ kind: "registrationDesk" })}
        onOpenImport={() => setView({ kind: "import" })}
        onOpenBackup={() => setView({ kind: "backup" })}
        onOpenPosters={() => setView({ kind: "posters" })}
        onOpenShiaijo={(court) => setView({ kind: "shiaijo", court })}
        onStartAll={startAllCompetitions}
        onStartCompetition={startCompetition}
        onSetDrawVisibility={setDrawVisibility}
        onLogout={onLogout}
        onViewerMode={onViewerMode}
        onUpdate={onUpdate}
        showToast={showToast}
        authConfig={authConfig}
        createUploadFailures={createUploadFailures}
        onDismissCreateUploadFailures={onDismissCreateUploadFailures}
      />
      {announceOpen && <window.AnnouncementModal
        password={password}
        showToast={showToast}
        onClose={() => setAnnounceOpen(false)}
      />}
      {startAll && <StartAllModal
        state={startAll}
        tournament={t}
        onConfirm={() => startAllAfterCheckIns(startAll.comps)}
        onRetry={() => startAllAfterCheckIns(startAll.failed.map(f => f.comp))}
        onClose={() => setStartAll(null)}
      />}
      <QueuedWritesWait
        wait={startAllWait}
        comps={startAllDraws}
        what="checkin"
        title="Waiting before the start"
        outcome="The draws are made and the competitions start"
        nowLabel="Start now anyway"
        onNow={startAllNowAnyway}
      />
    </>;
  }

  if (view.kind === "createComp") {
    // Opened from the calendar, it goes back there, so the next competition can
    // be placed beside the one just added.
    const fromCalendar = !!view.fromCalendar;
    const backToCalendar = () => setView({ kind: "calendar", date: view.initial?.date });
    return <AdminCreateCompetition
      tournament={t}
      initial={view.initial}
      onDashboard={() => setView({ kind: "dashboard" })}
      onCalendar={fromCalendar ? backToCalendar : undefined}
      onCancel={fromCalendar ? backToCalendar : () => setView({ kind: "dashboard" })}
      onCreate={async (c) => {
        // Deliberately NOT wrapped in try/catch: addCompetition already
        // toasts the failure, and the rejection must reach
        // AdminCreateCompetition so the form can put the server's reason in
        // its own error banner. Swallowing it here left the operator with a
        // button that did nothing visible once the toast expired.
        const created = await addCompetition(c);
        // Non-blocking court-clash check: warn if the new competition lands
        // on a shiaijo already in use at the same time. The create still
        // proceeds; the operator can adjust its start time / courts after.
        try {
          const clashes = await window.API.getScheduleClashes(created.id, password);
          if (Array.isArray(clashes) && clashes.length > 0) {
            const names = clashes.map((w) => w.otherCompName).join(", ");
            showToast(`Heads up: court clash with ${names}. Adjust start time or courts in Settings`, "error");
          }
        } catch { /* clash check is best-effort; never block creation */ }
        setView(fromCalendar
          ? { kind: "calendar", date: created?.date || view.initial?.date }
          : { kind: "competition", id: created.id, section: "participants" });
      }}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      password={password}
    />;
  }

  if (view.kind === "editTournament") {
    return <>
    <AdminEditTournament
      key={settingsReloads}
      tournament={t}
      focusPublicURL={!!view.focusPublicURL}
      onCancel={() => setView({ kind: "dashboard" })}
      onReload={() => { setLateRefusal(null); setSettingsReloads((n) => n + 1); }}
      refusal={lateRefusal}
      onSave={async (patch) => { const ok = await updateTournament(patch); if (ok && mountedRef.current) setView({ kind: "dashboard" }); return ok; }}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      authConfig={authConfig}
      password={password}
      showToast={showToast}
    />
    <QueuedWritesWait
      wait={{ ...settingsWait, cancel: cancelPasswordWait }}
      comp={null}
      what="settings"
      outcome="The password is changed"
      nowLabel="Change the password now"
      onNow={changePasswordNowAnyway}
      title="Waiting for earlier settings changes"
    />
    </>;
  }

  if (view.kind === "schedule") {
    return <AdminSchedulePage
      tournament={t}
      onBack={() => setView({ kind: "dashboard" })}
      onMoveCourt={moveMatchCourt}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      password={password}
    />;
  }

  if (view.kind === "calendar") {
    return <AdminCalendarPage
      tournament={t}
      password={password}
      initialDate={view.date}
      onBack={() => setView({ kind: "dashboard" })}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      onOpenCompetition={(id, section) => setView({ kind: "competition", id, section: section || "overview" })}
      onCreateCompetition={(initial) => setView({ kind: "createComp", initial, fromCalendar: true })}
      onEditTournament={openEditTournament}
      onSaveSettings={(patch, opts) => updateTournament(patch, { ...opts, quiet: true })}
    />;
  }

  if (view.kind === "scoreEditor") {
    return <AdminScoreEditorPage
      tournament={t}
      onBack={() => setView({ kind: "dashboard" })}
      onEditScore={editMatchScore}
      onMoveCourt={moveMatchCourt}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      password={password}
      showToast={showToast}
    />;
  }

  if (view.kind === "shiaijo") {
    return <AdminShiaijoPage
      key={view.court}
      tournament={t}
      court={view.court}
      onBack={() => setView({ kind: "dashboard" })}
      onEditScore={editMatchScore}
      onMoveCourt={moveMatchCourt}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      password={password}
      showToast={showToast}
      tweaks={tweaks}
      onSwitchCourt={(court) => setView({ kind: "shiaijo", court })}
    />;
  }

  if (view.kind === "registrationDesk") {
    return <window.AdminRegistrationDeskPage
      tournament={t}
      onBack={() => setView({ kind: "dashboard" })}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      onUpdate={onUpdate}
      password={password}
      showToast={showToast}
    />;
  }

  if (view.kind === "import") {
    return <AdminImportPage
      tournament={t}
      onBack={() => setView({ kind: "dashboard" })}
      onImported={async () => {
        const comps = await window.API.fetchCompetitions();
        // tRef/onUpdateRef so SSE updates during the in-flight import
        // are preserved (see mergeCompetitionsIntoTournament docstring).
        if (!lateListRead(comps)) {
          applyTournament(mergeCompetitionsIntoTournament(tRef.current, () => comps));
          reportListRead(comps);
        }
        setView({ kind: "dashboard" });
      }}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      password={password}
    />;
  }

  if (view.kind === "backup") {
    return <AdminBackupPage
      tournament={t}
      onBack={() => setView({ kind: "dashboard" })}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      password={password}
      showToast={showToast}
    />;
  }

  if (view.kind === "posters") {
    return <AdminPostersPage
      tournament={t}
      onSave={(patch, opts) => updateTournament(patch, { ...opts, quiet: true })}
      onBack={() => setView({ kind: "dashboard" })}
      onEditTournament={openEditTournament}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      password={password}
    />;
  }

  if (view.kind === "competition") {
    // t.competitions is absent on a tournament that has never had one (the
    // record the setup wizard just created), and this view can be reached
    // on such a tournament by a stale deep link: guard, and let the
    // "not available" branch below handle it rather than throwing.
    const c = (t.competitions || []).find((cc) => cc.id === view.id);
    if (!c) return (
      <div className="page">
        <div className="comp-shell-actions">
          <button type="button" className="btn btn--ghost" onClick={() => setView({ kind: "dashboard" })}>Back to dashboard</button>
        </div>
        <div className="empty">
          <h3>Competition not available</h3>
          {/* Two indistinguishable causes for the operator: the comp was
              deleted, OR this view is briefly ahead of the server while SSE
              catches up. Word it so going back / reloading is clearly safe. */}
          <p className="comp-shell-msg">
            This competition may have been removed, or your view is briefly out of
            sync while real-time updates catch up. Going back to the dashboard or
            reloading the page is safe. If it still exists, it will reappear.
          </p>
        </div>
      </div>
    );
    // Only use adminCompData when it matches the current view; otherwise it's stale.
    const detail = adminCompData && adminCompData.config && adminCompData.config.id === view.id ? adminCompData : null;
    if (detailSettledId !== view.id && !detail) return (
      <div className="page">
        <div className="comp-shell-actions">
          <button type="button" className="btn btn--ghost" onClick={() => setView({ kind: "dashboard" })}>Back to dashboard</button>
        </div>
        <window.LoadingSpinner text="Loading details..." />
      </div>
    );

    return <AdminCompetition
      tournament={t}
      competition={detail?.config || c}
      pools={detail?.pools}
      poolMatches={detail?.poolMatches}
      standings={detail?.standings}
      bracket={detail?.bracket}
      section={view.section}
      onSection={(section) => setView({ ...view, section })}
      onBack={() => setView({ kind: "dashboard" })}
      onOpenCompetition={(id, section) => setView({ kind: "competition", id, section: section || "overview" })}
      onCreateCompetition={() => setView({ kind: "createComp" })}
      onEditTournament={openEditTournament}
      onUpdate={(next) => updateCompetition(c.id, next)}
      // Answers { ok } so a caller that shows the outcome (the data-issue
      // banner's Reload) can say a failed request, never only the console;
      // `status` is set when the server answered, absent when it was not reached.
      onRefreshCompetition={() => { const keep = pushes.detail(); return window.API.fetchCompetitionDetails(c.id)
        .then((data) => {
          if (!lateDetailRead(c.id, data)) {
            setAdminCompData((prev) => keep(prev, data));
            reportDetailRead(c.id, data);
          }
          return { ok: true };
        })
        .catch((err) => { console.error("refresh failed:", err); return { ok: false, message: err && err.message, status: err && err.status }; }); }}
      onMoveCourt={moveMatchCourt}
      onEditScore={editMatchScore}
      onLogout={onLogout}
      onViewerMode={onViewerMode}
      tweaks={tweaks}
      password={password}
      showToast={showToast}
    />;
  }
}

// Pure helper for the "refresh-failure fallback merges raw server
// response" guard. The Go server can ship `players: null` (Go nil
// slice → JSON null) on CREATE-shape responses; if that lands in
// local state, render paths reading `c.players.length` crash.
// Defense-in-depth alongside the server-side fix.
function normalizeCreatedRecord(created) {
  return { ...created, players: created.players ?? [] };
}

// storedCompetitionInDetail lays a competition PUT's answer (the competition
// as stored, in the server's shape) on the detail the competition page shows,
// normalized as a fetched detail is, so the page shows what was stored even
// when the refetch after the save fails (stage 6 review 10, m10). A detail of
// another competition, or none, is left as it is.
function storedCompetitionInDetail(prev, cid, stored, sent) {
  if (!prev || !prev.config || prev.config.id !== cid || !stored) return prev;
  const { config } = normalizeCompetitionDetail({
    config: mergeSavedCompetition(prev.config, stored, sent),
    // Siblings of config on the wire that a PUT's answer does not carry: the
    // detail's own stay, or the awards panel loses its version and the
    // data-issues notice vanishes until a refetch.
    dataIssues: prev.config.dataIssues,
    awardsVersion: prev.config.awardsVersion,
    unseated: prev.config.unseated,
  });
  // A competitor's number is composed when the competition is read, never
  // stored, so the PUT's answer carries none: the number shown stays, by id,
  // composed again under the prefix the save stored (stage 6 review 11,
  // minor 10: a changed prefix showed the old one while the refetch failed;
  // a cleared one numbers nobody). The prefix is trimmed as Go's
  // EffectiveNumberPrefix trims it. The prefix IS editable after the draw
  // (it is outside the draw-ready refusal), and every PUT then renumbers
  // (engine.RenumberCompetitors), composing each number as prefix + the
  // draw position (helper.CompetitorNumber), the same integer the old number
  // carried after its prefix; so the number composed here is the one the
  // refetch will show (stage 6 review 12, m8; pinned in
  // admin_stored_detail_numbers.test.jsx).
  const trimmed = (v) => (v == null ? "" : String(v).trim());
  const oldPrefix = trimmed(prev.config.numberPrefix);
  const newPrefix = trimmed(config.numberPrefix);
  const renumber = (n) => {
    if (oldPrefix === newPrefix) return n;
    if (!newPrefix || !oldPrefix || !n.startsWith(oldPrefix)) return "";
    return newPrefix + n.slice(oldPrefix.length);
  };
  const numbers = new Map((prev.config.players || [])
    .filter((p) => p && p.id && p.number)
    .map((p) => [p.id, renumber(String(p.number))])
    .filter(([, n]) => n));
  if (numbers.size && Array.isArray(config.players)) {
    config.players = config.players.map((p) => (p && !p.number && numbers.has(p.id) ? { ...p, number: numbers.get(p.id) } : p));
  }
  return { ...prev, config };
}

// refreshFailureToast: what the operator is told when the refresh after an
// action fails (the action itself did succeed): the hint to reload, or nothing
// for a refresh given up on at its deadline (the bounded request's
// `timedOut`). The score editors refresh after every autosave, so on a large
// tournament over slow venue wifi a timed-out refresh would toast every few
// taps, while the write reaches this page by push anyway and Reload would
// fetch the same slow aggregate again.
function refreshFailureToast(actionLabel, e) {
  if (e && e.timedOut) return null;
  return `${actionLabel} succeeded; refresh failed. Reload to see latest`;
}

// StartAllModal: three-phase dialog for the dashboard "Start all" action.
// Follows the shared .modal-backdrop / .modal pattern (mirrors
// AnnouncementModal). The confirm and result phases are dismissable (backdrop
// click + Escape); the running phase is NOT. Closing mid-start would orphan
// in-flight requests with no feedback, so the close affordances are withheld
// while phase === "running".
function StartAllModal({ state, tournament, onConfirm, onRetry, onClose }) {
  const dismissable = state.phase !== "running";
  // `blocked` is [{ comp, reason }] for competitions this action must NOT
  // offer: a shiaijo allocation the draw cannot split, or a seeding that is
  // not yet complete, either of which the server would refuse the start over.
  // They are named with their reason instead of dropped, so the count in the
  // button and the competitions on the dashboard still add up for the operator.
  // Each reason arrives with its own remedy attached.
  const { phase, comps = [], failed = [], blocked = [] } = state;
  const hiddenDrawsNote = phase === "confirm" ? startAllHiddenDrawsNote(tournament, comps) : null;

  let title = "Start all competitions";
  if (phase === "running") title = "Starting competitions…";
  else if (phase === "result") title = failed.length === 0 ? "All competitions started" : "Some competitions failed";

  const footer = <>
    {phase === "confirm" && <>
      <button type="button" className="btn btn--ghost" onClick={onClose}>Cancel</button>
      <button type="button" className="btn btn--primary" onClick={onConfirm} disabled={comps.length === 0}>Start {window.pluralize(comps.length, "competition")}</button>
    </>}
    {phase === "result" && <>
      {failed.length > 0 && <button type="button" className="btn btn--primary" onClick={onRetry}>Retry failed</button>}
      <button type="button" className="btn" onClick={onClose}>Close</button>
    </>}
  </>;

  return (
    <Modal title={title} onClose={onClose} dismissable={dismissable} footer={footer}>
      {phase === "confirm" && <>
        <p className="start-all__lead">
          {comps.length === 0
            ? "Nothing can be started yet."
            : <>This will start {window.pluralize(comps.length, "competition")} now. Once a
              competition starts, its pools and bracket are generated (if they are not
              already) and scoring opens.</>}
        </p>
        <ul className="start-all__list">
          {comps.map(c => <li key={c.id}>{c.name}</li>)}
        </ul>
        {/* bc-drpb: a start makes a hidden draft's draw visible to the
            public, so the competitions it would do that to are named under the list
            (draw_visibility.jsx owns the rule and the words). */}
        {hiddenDrawsNote && (
          <p className="start-all__lead start-all__hidden-note" data-testid="start-all-hidden-draws">{hiddenDrawsNote}</p>
        )}
        {blocked.length > 0 && (
          <div data-testid="start-all-blocked">
            <p className="start-all__lead">
              {window.pluralize(blocked.length, "competition")} will NOT be started:
            </p>
            <ul className="start-all__list start-all__list--failed">
              {blocked.map(b => (
                <li key={b.comp.id}>
                  <span className="start-all__failed-name">{b.comp.name}</span>
                  {/* b.reason already carries its own remedy: the list can hold
                      several competitions blocked for DIFFERENT reasons, so a
                      single tail written here would be wrong for some of them. */}
                  <span className="start-all__failed-reason">{b.reason}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </>}
      {phase === "running" && (
        <div className="start-all__running">
          <span className="spinner" aria-hidden="true"></span>
          <span aria-live="polite">Starting {window.pluralize(comps.length, "competition")}…</span>
        </div>
      )}
      {phase === "result" && <>
        <p className="start-all__lead" aria-live="polite">
          Started {state.succeeded} of {comps.length}.
          {failed.length > 0 && ` ${window.pluralize(failed.length, "competition")} failed to start.`}
        </p>
        {failed.length > 0 && (
          <ul className="start-all__list start-all__list--failed">
            {failed.map(f => (
              <li key={f.comp.id}>
                <span className="start-all__failed-name">{f.comp.name}</span>
                {f.reason && <span className="start-all__failed-reason">{f.reason}</span>}
              </li>
            ))}
          </ul>
        )}
      </>}
    </Modal>
  );
}

window.AdminApp = AdminApp;
window.mergeCompetitionsIntoTournament = mergeCompetitionsIntoTournament;
window.mergeTournamentPatch = mergeTournamentPatch;
window.normalizeCreatedRecord = normalizeCreatedRecord;
window.mergeSavedCompetition = mergeSavedCompetition;

// StartAllModal is exported for the render suite only: it is a module-internal
// component with no window binding, and its confirm phase now carries the
// "will NOT be started" list, which is the surface that stops "Start all"
// offering a competition the server would refuse.
export { mergeCompetitionsIntoTournament, mergeTournamentPatch, tournamentFromConflict, normalizeCreatedRecord, refreshFailureToast, StartAllModal, attemptScoreWrite, storedCompetitionInDetail, mergeSavedCompetition };
