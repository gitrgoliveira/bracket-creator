// Team-match helpers and TeamScoreEditorModal.
// Private to the scoring module; ScoreEditorModal routes here for team matches.
// Extracted from admin_scoring_modal.jsx (mp-zac3).

const { useState, useEffect, useRef } = React;

import {
  IpponLegend,
  TermAS,
  resolveDecisionPassword,
  initialEnchoPeriodsForMatch,
  useAdoptFromServer,
  useMatchReopen,
  useClearPendingWhenNothingHeld,
  useTapOutcomeNote,
  tapBoardOf,
  useTapBoard,
  useOwnStatus,
  REMOVE_REP_BOUT_ANYWAY,
} from './admin_scoring_shared.jsx';
// bc-evts stage 5: a running team match is scored by tap events, one per
// scoring gesture, handed to the outbox (API.recordTap).
import {
  makeEvent, ENCHO_ADD, ENCHO_REMOVE, DAIHYOSEN_VERDICT,
} from './score_events.jsx';

import { useChangedGroups, useKeptInHistoryNote } from './admin_scoring_autosave.jsx';
import { GROUP_ENCHO, GROUP_RESULT } from './match_groups.jsx';
import { sideWithColour } from './side_cell.jsx';

// Imported from the leaf, not read off `window`, for the same reason
// admin_scoring_shared.jsx does it: write_result.jsx is import-only, and this
// editor is ES-imported by hosts and tests that never load api_client.
import { useMatchHeldWrite } from './held_writes_panel.jsx';
import { terminalFailureBanner, REP_BOUT_NOT_REMOVED } from './write_result.jsx';

import { hanteiWinnerKey, nameOf, hanteiDecided } from './result_slot.jsx';
// bc-dtfn: the one owner of "is this tap the bounce of the previous one".
import { useArmedConfirm } from './tap_guard.jsx';
// The team editor's pure bout, result and kachinuki rules, split out of this file.
import { teamEncounterIsLevel, lineupNoticeRow, REPRESENTATIVE_KEY } from './admin_scoring_team_bouts.jsx';
// The sheet's footer (the dock), split out of this file.
import { TeamSheetDock } from './admin_scoring_team_dock.jsx';
// The kachinuki bout-list actions, the representative bout and the decision
// controls, split out of this file.
import { KachinukiBoutControls, RepBoutSection, TeamDecisionPanel } from './admin_scoring_team_panels.jsx';
// One bout row of the sheet, split out of this file.
import { TeamBoutRow } from './admin_scoring_team_bout_row.jsx';
// The sheet's ways out, keyboard and pinned bars, and its head and pinned band.
import { useTeamSheetChrome, TeamSheetHead, TeamSheetPin } from './admin_scoring_team_frame.jsx';
// The sheet's match override, and its sync with the server.
import { useMatchOverride, useTeamSheetSync } from './admin_scoring_team_sync.jsx';
// The sheet's writes: the patch, the submit, the representative bout and the decision.
import { useTeamSheetWrites } from './admin_scoring_team_writes.jsx';
// The sheet's tap guards, and its per-bout names, labels and render helpers.
import { useTeamTapGuards } from './admin_scoring_team_taps.jsx';
import { teamSheetLabels } from './admin_scoring_team_labels.jsx';
// The sheet's kachinuki bout mode: the roster read, the current bout, Encho, the bouts added by hand.
import { useKachinukiBoutMode } from './admin_scoring_team_kachinuki_mode.jsx';
// The sheet's bout rows, scoring gestures, team result and withdrawal removal.
import { useTeamSheetRows } from './admin_scoring_team_rows.jsx';
// The sheet's lineups, and each side's team and its members.
import { useLineupSides } from './admin_scoring_team_lineups.jsx';
import { useSideMembers } from './admin_scoring_team_members.jsx';

import { DAIHYOSEN_POSITION } from './pool_ids.jsx';
// The shared owner of what an operator is told about unreadable data; the
// editor gets the repair-oriented wording, the pool surfaces get theirs.
import { matchDataUnreadable, UnreadableEditorNote } from './data_integrity.jsx';

// recordedDaihyosenSideOf resolves which SIDE a stored daihyosen hantei names:
// "" (none, or unattributable), "a" (AKA) or "b" (SHIRO).
//
// EXCLUSIVE-match only. The old `: "b"` fallback attributed any mismatch (a
// renamed team, a same-name pair) to SHIRO, and since the verdict folds into
// boutWinnerSide -> t.winner -> buildPatch, that silently FLIPPED the stored
// winner to the losing side on the next save. Unattributable returns "": the
// panel then opens ARMED with no side picked, so the operator re-states the
// verdict rather than the editor guessing it.
//
// Module scope, not an inline IIFE in the component: it is a pure function of
// the stored bout plus the match's two sides, which keeps the attribution rule
// directly testable instead of only reachable through the DOM.
function recordedDaihyosenSideOf(existingDaihyosen, m) {
  if (!existingDaihyosen?.decidedByHantei || !existingDaihyosen.winner) return "";
  // The exclusive-attribution rule is hanteiWinnerKey (shared with the
  // individual editor's chip), not restated here.
  const key = hanteiWinnerKey({ winner: existingDaihyosen.winner, sideA: m.sideA, sideB: m.sideB });
  if (key) return key;
  if (existingDaihyosen.winner === nameOf(m.sideA) && existingDaihyosen.winner === nameOf(m.sideB)) {
    // A winner naming BOTH sides is INVALID data (team names are unique by
    // rule) handled defensively: the NAME round-trips identically either
    // way, but the match-level winner ID does not - buildPatch serializes
    // winner as the seeded side's object and toBackendMatchResult stamps
    // its uuid, so defaulting to "a" when team B holds the stored WinnerID
    // would flip the persisted identity on a correction save. Prefer the
    // side the match-level winner id names; only with no usable id default
    // to "a" (Go's own side-A-first order).
    const wid = m.winner?.id || "";
    if (wid && wid === (m.sideB?.id || null)) return "b";
    return "a";
  }
  return "";
}

// padBoutRows: the board's base with the numbered bout rows at `positions` that the
// server's copy does not hold yet, empty, so a tap on such a row folds at once. The
// server makes the row at the first event on it (createsMissingRow), so nothing is
// written ahead of those taps.
function padBoutRows(base, positions) {
  const rows = base.subResults || [];
  const missing = positions.filter((p) => !rows.some((r) => r && r.position === p));
  if (missing.length === 0) return base;
  const added = missing.map((p) => ({ position: p, sideA: "", sideB: "", ipponsA: [], ipponsB: [], hansokuA: 0, hansokuB: 0, winner: "", decision: "" }));
  return { ...base, subResults: [...rows, ...added].sort((x, y) => (x.position < 0 ? 1e9 : x.position) - (y.position < 0 ? 1e9 : y.position)) };
}

// boardWithVerdicts: the board as the sheet reads it, each bout row's hantei verdict
// derived from its Ht mark, as normalizeMatch derives it for a copy the host hands
// over (the fold writes the mark and leaves the flag to the reader).
function boardWithVerdicts(board) {
  if (!Array.isArray(board.subResults)) return board;
  return { ...board, subResults: board.subResults.map((s) => (s && hanteiDecided(s) ? { ...s, decidedByHantei: true } : s)) };
}

// What a representative-bout remove is refused with, by the server's code, in the
// operator's words. Any other message (a server sentence, such as a finished
// match's) is shown as it is.
const REP_BOUT_REMOVE_REFUSALS = new Map([
  ["daihyosen_scored", "Clear the daihyosen score before removing it"],
  ["no_daihyosen", "No daihyosen to remove"],
]);

export function TeamScoreEditorModal({ match, teamSize, onClose, onSubmit: onSubmitProp, onSubmitAndNext: onSubmitAndNextProp, startsNext = true, onAfterDecision, prevMatch, nextMatch, onPrev, onNext, password, selfReport, teamMembers, variant = "modal", canClose = true, hostUnsavedRef = null, allowCourtForce = false, readOnly = false, headChip = null }) {
  // The match override (mp-gmcg), its clearing effects and the latest `match` ref,
  // in admin_scoring_team_sync.jsx.
  const { matchOverride, setMatchOverride, matchRef } = useMatchOverride({ match });
  // The server's copy as this sheet holds it: the host's match, or the answer of a
  // bout change shown until the host catches up (the feed of this sheet's ONE
  // owner of its own status writes, own_status.jsx through useOwnStatus,
  // stage 5 review 4), with an own Start shown running, with the bouts it
  // carried, until the feed holds it or the server turns it down.
  const mFeed = matchOverride?.match || match;
  // The owner follows the HOST's copy: the sheet's own representative-bout
  // override is its own write (OWN_REP), shown running until the answer, and
  // its clearing after a refusal is no move of the feed (review 5).
  const own = useOwnStatus(match);
  const mHost = own.override ? { ...mFeed, ...own.override, status: "running" } : mFeed;
  // bc-mrgc: names the groups each write changes, against the server's copy of
  // the match (see useChangedGroups).
  // Against the FEED's copy, never the own Start's override (review 5).
  const claimChanged = useChangedGroups(mFeed);
  // Every write built through claim is watched: one that does not land
  // (refused, held or discarded) is forgotten, so the next build of the same
  // value names its groups again (stage 5 review 5).
  const onSubmit = onSubmitProp && ((patch, opts) => claimChanged.watch(onSubmitProp(patch, opts), patch));
  const onSubmitAndNext = onSubmitAndNextProp && ((patch) => claimChanged.watch(onSubmitAndNextProp(patch), patch));
  // Competition lookup so we can branch on teamMatchType
  // ("kachinuki" vs "fixed") and gate the daihyosen affordance on the
  // knockout-format precondition. Falls back to compKind/teamSize when
  // the fetch fails so the existing fixed-grid flow still works.
  const [compMeta, setCompMeta] = useState(null);
  // Kachinuki branch. Match-level teamMatchType (added by
  // viewer.compMatches in a sibling slice) is preferred; competition
  // fetch is the fallback. Default "fixed" preserves the legacy N×1
  // grid behaviour.
  const teamMatchType = mHost.teamMatchType || compMeta?.config?.teamMatchType || "fixed";
  const isKachinuki = teamMatchType === "kachinuki";
  // mp-gmcg: bout positions the OPERATOR added client-side ("Add next bout
  // manually", kachinuki only). The server auto-append can only pair fighters
  // it knows from lineups + the bout log, and team sizes are unregulated, so
  // the operator can append the next pairing. On a running match the row is
  // written at once (addManualBout); until the server's copy holds it, the
  // board shows it from here.
  const [manualBouts, setManualBouts] = useState([]);
  // bc-evts stage 5: a RUNNING team match is scored by tap events. Every scoring
  // gesture hands one to the outbox (API.recordTap, emitBoutTap below) in the tick
  // it is made, and the sheet shows the BOARD: the server's copy with this device's
  // pending taps folded on (tapBoardOf, shared with the individual and engi
  // editors), with nothing held locally but modes (the hantei arm, an open
  // correction of a fought kachinuki bout). A match that is not running (pre-match,
  // or a correction of a finished one) keeps a local draft, sent once by Start or
  // Save correction.
  // Operator decision D1 (a): a draft this sheet holds when ANOTHER device
  // moves the match to running is kept on screen with Save and Discard
  // (own.kept); the sheet stays a draft meanwhile.
  const tapMode = mHost.status === "running" && !own.kept;
  // The numbered bouts the board holds even where the server's copy has no row
  // for them yet: a fixed-order match's team positions, a kachinuki encounter's
  // first bout, and the pairings added by hand. The server makes each row at
  // the first event on it (createsMissingRow), so nothing writes a row ahead of
  // a tap; the board shows the row from here meanwhile.
  const padPositions = isKachinuki
    ? [1, ...manualBouts]
    : [...Array.from({ length: teamSize || 0 }, (_, i) => i + 1), ...manualBouts];
  const teamFold = {
    team: true,
    kachinuki: isKachinuki,
    // A tap on a numbered fixed-order bout makes its row (createsMissingRow).
    teamSize: Number(teamSize) || 0,
    prepare: (base) => padBoutRows(base, padPositions),
  };
  const tapBoard = useTapBoard(mHost, tapMode, teamFold);
  // The match the sheet reads everywhere: the board while running, else the
  // server's copy. A write that builds a new server copy (a bout change's shown
  // answer) builds it from mHost, never from the board, or the pending taps would
  // be folded in twice.
  const m = tapMode ? boardWithVerdicts(tapBoard.match) : mHost;
  const isComplete = m.status === "completed";
  // A tap the server did not apply, said beside the board (tapNotAppliedText).
  const tapNote = useTapOutcomeNote(mHost.compId, mHost.id);
  // The latest Record-bout answer's own stamp for this match (adoptRecordBoutAnswer),
  // held apart from matchOverride: with no prior [Remove this bout] there is no
  // override to adopt it into, and the next tap must still be floored by it.
  const recordBoutStampRef = useRef({ id: null, at: 0 });
  // emitBoutTap hands one event to the outbox, made against the board's base
  // (the match whose stamp floors the tap's); the public self-run sheet passes
  // the empty password. Nothing waits on it: the board shows the tap at once. It
  // is an operator edit, so it disarms the two-tap commits (operatorEditSeq).
  const emitBoutTap = (ev) => {
    tapNote.clear();
    // The tap is floored by the match it was made against (bc-hlck), and never
    // below the stamp a Record bout answer gave the match (bc-cse): a tap on the
    // pairing the advance appended, stamped before it, would be older than the
    // row it lands on.
    const base = tapBoardOf(mHost, teamFold).base;
    const floor = recordBoutStampRef.current;
    const seen = floor.id === mHost.id && floor.at > (Number(base.modifiedAt) || 0) ? { ...base, modifiedAt: floor.at } : base;
    window.API.recordTap(mHost.compId, mHost.id, makeEvent(ev), password, seen);
    setOperatorEditSeq((n) => n + 1);
    setFusenshoRefusal("");
  };
  // The live board's row at `pos`, read afresh (the outbox's pending taps, not this
  // render's), so two gestures before a re-render judge the board as it is.
  const liveBoardRow = (pos) => ((tapBoardOf(mHost, teamFold).match.subResults || []).find((r) => r && r.position === pos) || null);
  // Kachinuki appends bouts beyond teamSize (engine assigns Position =
  // len(SubResults)+1, up to 2*roster-1 bouts), so size the grid to cover every
  // persisted bout position: otherwise reopening a kachinuki match hides (and
  // can't score) the later bouts. A fixed-position match never persists a
  // position past teamSize, so it is unaffected. Capped at the theoretical
  // kachinuki maximum (2*MAX_TEAM_SIZE-1) as a guard against malformed data.
  const maxSubPos = (m.subResults || []).reduce((mx, s) => (s.position > 0 && s.position > mx ? s.position : mx), 0);
  const kachinukiMaxBouts = 2 * window.MAX_TEAM_SIZE - 1;
  const manualMaxPos = manualBouts.length ? Math.max(...manualBouts) : 0;
  // The ONE clamp defining how many bout slots the grid covers: teamSize is
  // the floor, the highest known position (server log or a manually-added
  // row) extends it, kachinukiMaxBouts is the theoretical ceiling. Reused by
  // removeCurrentBout (admin_scoring_team_writes.jsx) to size subsRaw back down after a removal — the
  // two must never drift, since a mismatch is exactly the F1 freeze bug
  // (review: this and the removal-time clamp used to be two independent
  // copies of the same formula).
  const clampPositionCount = (maxSub, manualMax) => Math.min(Math.max(teamSize, maxSub, manualMax), kachinukiMaxBouts);
  const positionCount = clampPositionCount(maxSubPos, manualMaxPos);
  const numberedPositions = Array.from({ length: positionCount }, (_, i) => String(i + 1));
  // mp-4pc: a persisted daihyosen (representative bout) lives in
  // SubResults at wire position DAIHYOSEN_POSITION. It is scored "like any other
  // sub-match" (handlers_daihyosen.go) but is NOT an individual victory: 
  // it breaks an IV/PW tie. Render it as a trailing scoreable row,
  // exclude it from the IV/PW tally, and let its winner decide the
  // encounter. The REPRESENTATIVE_KEY slot maps to DAIHYOSEN_POSITION in
  // buildPatch. It is the ONLY team sub-bout that may carry encho/hantei
  // (validation.go validateSubBout).
  const existingDaihyosen = (m.subResults || []).find(s => s.position === DAIHYOSEN_POSITION);
  const hasDaihyosen = !!existingDaihyosen;
  const positions = hasDaihyosen ? [...numberedPositions, REPRESENTATIVE_KEY] : numberedPositions;
  const daihyosenIdx = hasDaihyosen ? numberedPositions.length : -1;
  // Encho counter for team matches (overtime period count rides
  // alongside the score on the wire: same shape as ScoreEditorModal).
  // mp-4pc: derive from the daihyosen sub when present: see
  // initialEnchoPeriodsForMatch for why. Captured in a const so isDirty
  // can compare against the initial value (the function is not idempotent
  // across re-renders because m may mutate).
  const initialEnchoPeriods = initialEnchoPeriodsForMatch(m);
  const [enchoLocal, setEnchoPeriodCount] = useState(initialEnchoPeriods);
  // While running the count is the board's (its taps are in the outbox); the
  // local count is a draft of a match that is not running.
  const enchoPeriodCount = tapMode ? initialEnchoPeriods : enchoLocal;
  // The third verdict channel, and the one that was missing. It is a server-live
  // baseline (initialEnchoPeriods re-derives from m) feeding daihyosenVerdictDirty
  // below, so without an adopt an overtime count recorded on another device left
  // this editor showing the old one AND permanently dirty — which fires the
  // discard prompt on an editor nobody touched, and would have held the re-seed
  // gate shut for the rest of the session. An untouched editor (its count equals
  // the server's) still follows the server, which covers both. It keeps a count
  // the operator changed on a match that is not running, until Start or Save
  // correction sends it. A running match's count is the board's (bc-evts stage 5),
  // so it holds nothing to keep, and what it agrees with is worked out from the
  // pending taps (the agreement effect in useTeamSheetSync, admin_scoring_team_sync.jsx).
  useAdoptFromServer({
    signature: initialEnchoPeriods,
    apply: () => {
      setEnchoPeriodCount(initialEnchoPeriods);
      if (tapMode) return;
      claimChanged.agree(GROUP_ENCHO);
      // With a representative bout the count is read off its row and written on it, so
      // taking the count is agreeing with that row too.
      agreeRepBoutIfNotHeld();
    },
    keepLocalEdits: !tapMode,
    isDirty: enchoPeriodCount !== initialEnchoPeriods,
  });
  const [submitting, setSubmitting] = useState(false);
  // F5 (mirrors ScoreEditorModal): explicit "not saved" state for THIS match.
  // Set either by the subscribeTerminalWriteFailed broadcast (a queued write
  // permanently rejected) or, at the three explicit-tap call sites that submit
  // with status:"running" (Start match, kachinuki Record bout), directly from
  // the awaited result when it comes back LWW-superseded -- recordScore
  // deliberately stays silent on that broadcast for running writes (a 300ms
  // debounced autosave being superseded is routine noise), so those taps have
  // to check the result themselves rather than rely on the subscription. This
  // component has no pending-write/retry-queue tracking of its own (unlike the
  // individual editor): it exists only so the operator sees an explanation
  // instead of a button that silently re-enables having saved nothing.
  const [writeFailed, setWriteFailed] = useState(null); // { reason, advice? } | null
  // An explicit tap (Start match, Record bout, Finish/End) whose write was
  // only queued rather than confirmed. Without this a team result entered
  // on a flaky connection
  // sat on screen looking saved with no indication it had not reached the
  // server -- the one moment the operator is most likely to walk away from
  // the court. Mirrors ScoreEditorModal's pendingWrite, minus its Retry
  // affordance: that replays a stored submit closure this editor does not keep.
  // Holds the queued answer (queuedNotice words the banner from it).
  const [pendingWrite, setPendingWrite] = useState(false);
  // State of the match-level decision prompt (kiken, fusenpai, fusensho): the
  // same shape as the individual editor's; see ScoreEditorModal for the contract.
  const [decisionPromptKind, setDecisionPromptKind] = useState("");
  const [decisionSubmitting, setDecisionSubmitting] = useState(false);
  const [decisionErr, setDecisionErr] = useState("");
  // Audit reason collected when correcting a completed team match: mirrors
  // the ScoreEditorModal correction flow (same ReasonPrompt), and rides the
  // completing write as correctionReason.
  const [correctionReason, setCorrectionReason] = useState("");
  // Whether the correction's audit prompt owns the footer: "" | "correction".
  // The prompt IS the confirm step of a high-stakes write.
  const [reasonPromptKind, setReasonPromptKind] = useState("");
  // mp-gmcg: [Reopen match] on a completed kachinuki match, and (bc-tmfn)
  // Clear withdrawal and reopen on a completed match a withdrawal decided:
  // both run through useMatchReopen (reopenCtl, below), which owns the busy
  // flag, the inline error, the court-busy remedy and the downstream confirm.
  // The kachinuki bout removal made last (removeCurrentBout): its answer is
  // adopted only while no later one has been made.
  const removeBoutTokenRef = useRef(0);
  // mp-gmcg: [Remove this bout] error, kept separate from the reopen
  // channel above (that one is the completed-match flow; this is a running-
  // match empty-bout undo).
  const [removeBoutErr, setRemoveBoutErr] = useState("");
  // mp-gmcg: full inline edit of a bout ALREADY fought during a RUNNING
  // kachinuki encounter. Tapping a read-only past bout reopens it in the same
  // scoring controls as the current bout; the debounced autosave persists the
  // change as an unflagged running write the server merges BY POSITION (no
  // advancement, no truncation — the bout log is the source of truth and every
  // bout/participant stays recorded). editingDoneBoutIdx is the canonical index
  // of the past bout being corrected, or -1. editingDoneOriginal snapshots
  // that bout's outcome on open so a correction that FLIPS who won can warn the
  // operator that the later bouts (fought on the old result) need re-checking —
  // the app never restacks them itself, because only the courtside operator
  // knows the real later results. It is state, not a ref, because the warning
  // renders from it.
  const [editingDoneBoutIdx, setEditingDoneBoutIdx] = useState(-1);
  const [editingDoneOriginal, setEditingDoneOriginal] = useState(null);
  // The snapshot moves on to the server's winner of the bout being corrected
  // (a re-seed, or another device's change), keeping its identity when the
  // winner is the one it already holds.
  const resyncDoneOriginal = (idx) => {
    const winner = serverBoutWinner(idx);
    setEditingDoneOriginal((o) => (!o || o.winner === winner ? o : { winner }));
  };
  // mp-gmcg: never carry an open past-bout correction across a match SWITCH,
  // but DO survive a same-match reload. Autosave persists each correction as a
  // running write, which round-trips back over SSE as a fresh `match` object
  // (same id); keying on match?.id — not the object ref — keeps the editor open
  // across that reload instead of collapsing it after every ippon change.
  // Declared after the state and ref it resets, which no hook above reaches.
  useEffect(() => { setEditingDoneBoutIdx(-1); setEditingDoneOriginal(null); }, [match?.id]);
  // The lineup each side fields in this match, and the representative picks the
  // sheet numbers, live in admin_scoring_team_lineups.jsx.
  const {
    lineupA, lineupB, lineupFailedA, lineupFailedB, lineupsSettled, servedLineupsKey,
    startLineupReads, beginLineupWrite, watchLineupSide, dropLineup, newRepPick, repPickSeqRef,
  } = useLineupSides({ m, hasDaihyosen });
  // Error banner mapping for the daihyosen POST. Server returns
  // 400 not_tied / 400 pool_match / 409 insufficient_eligibility: see
  // handlers_daihyosen.go for the canonical strings.
  const [editorErr, setEditorErr] = useState(""); // inline error surface: daihyosen add/remove
  // What a bout row's name box produced, drawn inside that row so the operator
  // sees it beside what they typed: { key, tone, text } with key
  // lineupNoticeKey(side, idx). tone "error": nothing was written (a refusal,
  // an unread lineup or a failed save). tone "warn" (bc-cse gap closure): the
  // save succeeded and only the squad-member identity attachment fell short.
  // The two never share a look.
  const [lineupNotice, setLineupNotice] = useState(null);
  // The bout at row idx was removed (and none comes after it): a notice filed for it
  // must not wait for a bout added at the same place, where it would read as being
  // about that pairing.
  const dropNoticesFromRow = (idx) => setLineupNotice((n) => (n && lineupNoticeRow(n.key) >= idx ? null : n));
  // The bout side (rowSides tapKey) whose refused Fusensho was last tapped:
  // its reason shows under that row (bc-fsnp). A title alone never shows on a
  // touchscreen, so the button stays tappable and explains itself instead.
  const [fusenshoRefusal, setFusenshoRefusal] = useState("");
  // The representative-bout add or remove made last (runRepBoutChange): an
  // answer adopts the server's sheet only while no later one has been made.
  const repChangeTokenRef = useRef(0);
  // mp-4pc: the daihyosen is the only team sub-bout that may be decided
  // by hantei (judges' decision on a tied bout, FIK 7-5 / 29-6: encho
  // optional). Mirrors the individual ScoreEditorModal hantei flow but scoped to the
  // position DAIHYOSEN_POSITION row. "" = score-decided; "a"/"b" = hantei winner side.
  // The seed is EXCLUSIVE-match only: the stored winner must equal exactly one
  // current side name. The old `: "b"` fallback attributed any mismatch
  // (renamed team, same-name pair) to SHIRO, and since the verdict now folds
  // into boutWinnerSide -> t.winner -> buildPatch, that would silently FLIP
  // the stored winner to the losing side on the next save. Unattributable
  // seeds "": the panel opens ARMED with no side picked, so the operator
  // re-states the verdict rather than the editor guessing it.
  // Computed LIVE from the m prop, not frozen at mount: this pair is what the
  // server currently holds, and the editor follows it (see the adopt effect
  // below). A match has ONE result and every surface asking for it shows the
  // same one; this editor is such a surface.
  const daihyosenHanteiRecorded = !!existingDaihyosen?.decidedByHantei;
  const recordedDaihyosenSide = recordedDaihyosenSideOf(existingDaihyosen, m);
  // bc-dhas: on the public self-run page a representative bout the judges
  // decided is the organiser's. The server does not let a participant change
  // it, so the row is shown with its verdict, not offered for scoring (no
  // control on it, and it has no fighter picker to lock), and every save sends
  // the verdict back as it is.
  const repBoutDecidedForParticipant = !!selfReport && daihyosenHanteiRecorded;
  // A participant adds or removes the representative bout only while the match
  // is being fought: the server refuses either on a match that is not running
  // (409; result_finalized once it has finished), so the page does not offer
  // what would be refused. The organiser, with the password, keeps both.
  const repBoutAddRemoveOpen = !selfReport || m.status === "running";
  const [hanteiLocal, setDaihyosenHantei] = useState(recordedDaihyosenSide);
  // Armed follows the RECORDED flag, not the resolved side, so an
  // unattributable stored verdict still opens the panel for re-picking
  // instead of silently reading as "no hantei".
  const [armedLocal, setDaihyosenHanteiArmed] = useState(daihyosenHanteiRecorded);
  // While running the verdict is the board's (a pick is a daihyosen.verdict tap);
  // the arm with no side picked stays a local mode. The local pair is the draft of
  // a match that is not running.
  const daihyosenHantei = tapMode ? recordedDaihyosenSide : hanteiLocal;
  const daihyosenHanteiArmed = tapMode ? (armedLocal || daihyosenHanteiRecorded) : armedLocal;
  // ADOPT a verdict recorded on another device, so this editor cannot sit
  // showing an un-armed hantei panel while the viewer, the bracket, the TV
  // board and the export all show the Ht. It touches the verdict only, so the
  // bout scores being edited are untouched.
  //
  // This replaces a pair of mount-frozen baselines. Freezing stopped the
  // erase, but by making the editor show something other than the stored
  // result — and a result that reads differently depending on which screen you
  // look at is the worse failure. Because the editor now always shows the
  // stored verdict, an explicit `false` from it is always the operator ruling
  // on something in front of them, which is what let buildPatch's hanteiKnown
  // guard go away entirely.
  //
  // On a match that is not running it keeps a side the operator picked until
  // Save correction sends it. While running the verdict is the board's, a tap of
  // its own (pickDaihyosenHantei), so nothing is held. An arm with no side is
  // a mode, not an edit, and does not hold the verdict back.
  useAdoptFromServer({
    signature: JSON.stringify([daihyosenHanteiRecorded, recordedDaihyosenSide]),
    apply: () => {
      setDaihyosenHanteiArmed(daihyosenHanteiRecorded);
      setDaihyosenHantei(recordedDaihyosenSide);
      if (tapMode) return;
      // The verdict is the Ht mark on the representative bout's row and the winner the
      // match gets from it, so adopting it is agreeing with both groups.
      agreeRepBoutIfNotHeld();
      claimChanged.agree(GROUP_RESULT);
    },
    keepLocalEdits: !tapMode,
    isDirty: daihyosenHantei !== recordedDaihyosenSide,
  });
  // Shared by daihyosenTouched (buildPatch) and isDirty: whether the operator
  // has moved the daihyosen VERDICT (encho count, hantei pick, or hantei arm)
  // away from what the SERVER currently holds. The verdict terms compare
  // against the server's value, not a mount-time snapshot: adopting a
  // verdict recorded on another device moves both sides together and so is
  // not "dirty" here either, which is right - it is not an unsaved change of
  // this operator's.
  //
  // These two callers must never drift: daihyosenTouched feeds
  // daihyosenSilent, which decides whether buildPatch OMITS the daihyosen
  // row's ippon arrays - and an omitted (nil) array tells the server's
  // engine.preserveSubHantei to RESTORE the stored verdict over whatever the
  // patch would otherwise write. If a future verdict-state control were added
  // to isDirty but forgotten here, an operator's real edit to that control
  // would read as untouched, the arrays would be omitted, and the server
  // would silently restore the OLD verdict over the operator's change while
  // returning 200 - the exact inversion daihyosenSilent exists to prevent,
  // and invisible on the wire. Hoisting the shared terms into this one const
  // makes that impossible: both callers see the same verdict-dirty answer by
  // construction.
  //
  // Only the VERDICT terms are shared. The two ROW halves differ on purpose:
  // isDirty compares the whole board, so an unsaved representative pick is
  // still unsaved work, while daihyosenTouched compares the row's score part
  // through withoutRepPicks. A pick is its own change group (repPickA /
  // repPickB, ordered by the server apart from the bout), so it must never
  // un-silence the bout's scoreline.
  const daihyosenVerdictDirty =
    enchoPeriodCount !== initialEnchoPeriods ||
    daihyosenHantei !== recordedDaihyosenSide ||
    daihyosenHanteiArmed !== daihyosenHanteiRecorded;
  // The daihyosen verdict is a tap like a point (bc-evts stage 5, Q11): on a
  // running match picking a side is one daihyosen.verdict event for that side,
  // and withdrawing it (clearHantei, the ONE undo, shared by the Ht chip and the
  // panel Cancel so the two paths cannot drift) one with value "clear", each in
  // the outbox at once, so the TV board shows it at once. The ARM alone is a mode
  // and sends nothing. A match that is not running keeps the verdict as a draft:
  // it rides Save correction.
  const pickDaihyosenHantei = (side) => {
    if (tapMode) { emitBoutTap({ kind: DAIHYOSEN_VERDICT, pos: DAIHYOSEN_POSITION, side }); return; }
    setDaihyosenHantei(side);
  };
  const clearHantei = () => {
    setDaihyosenHanteiArmed(false);
    if (tapMode) {
      if (daihyosenHanteiRecorded) emitBoutTap({ kind: DAIHYOSEN_VERDICT, pos: DAIHYOSEN_POSITION, value: "clear" });
      return;
    }
    setDaihyosenHantei("");
  };
  // Same teardown-race guard as ScoreEditorModal: covers external/
  // parent-driven unmount during in-flight save.
  const mountedRef = useRef(true);
  // isDirty, worked out by useTeamSheetSync (admin_scoring_team_sync.jsx), for the actions that ask before they
  // replace unsaved entries (R1: a reopen, a requeue, a decision, a
  // representative-bout change the sheet does not save first).
  const unsavedRef = useRef(false);
  const repDiscardAskingRef = useRef(false);
  // The first-result question a representative-bout add that starts the match asks.
  const repFirstResultAskingRef = useRef(false);
  // What Discard entries does here (R1, stage 5 review 8): the draft goes at
  // once, a kept one through its owner as its own Discard does.
  const discardUnsavedRef = useRef(() => {});
  const onDiscardUnsaved = () => discardUnsavedRef.current();

  // bc-mrgc: what a write applied only in part kept in the match's history.
  const keptInHistory = useKeptInHistoryNote();
  // Remove an unscored daihyosen placeholder. Defined at component
  // level so both the hantei row and any other affordance can call it.
  const onRemoveDaihyosen = () => {
    return runRepBoutChange({
      // Nothing is saved first: a running sheet's taps are already ahead of the
      // remove in the outbox (bc-evts stage 5), and a sheet that is not running
      // holds no edit the remove could race.
      preSave: false,
      question: REMOVE_REP_BOUT_ANYWAY,
      // bc-evts: the remove is the outbox's, queued after the taps; the
      // sheet drops the row at once and adopts the answer when it comes.
      send: (claim) => window.API.removeDaihyosen(m.compId, m.id, resolveDecisionPassword(password), m.modifiedAt || 0, { onRefusal: claim, seen: m.scoreVersion }),
      optimistic: (subs) => subs.filter((s) => s.position !== DAIHYOSEN_POSITION),
      clearsEncho: true,
      refusals: REP_BOUT_REMOVE_REFUSALS,
      notDone: REP_BOUT_NOT_REMOVED,
    });
  };
  useEffect(() => () => { mountedRef.current = false; }, []);

  // The Finish and End match confirms (bc-dtfn, tap_guard.jsx), declared ahead
  // of the effects and handlers below that disarm them; each is described where
  // its button's verdict is worked out.
  const { armed: finishArmed, setArmed: setFinishArmed, confirm: confirmFinish } = useArmedConfirm();
  const { armed: endArmed, setArmed: setEndArmed, confirm: confirmEnd } = useArmedConfirm();

  // F5: subscribe to the same terminal-write-failed channel the individual
  // editor listens on, so a queued write for THIS match that is later
  // permanently rejected (non-retryable 4xx) still surfaces here instead of
  // going silent. Guarded like every other window-global read in this file:
  // absent in unit/render tests and during boot ordering.
  useEffect(() => {
    if (!m.compId || !m.id) return;
    if (typeof window.subscribeTerminalWriteFailed !== 'function') return;
    const unsub = window.subscribeTerminalWriteFailed((info) => {
      if (!mountedRef.current) return;
      if (!info || info.compID !== m.compId || info.matchID !== m.id) return;
      setWriteFailed(terminalFailureBanner(info));
      // Disarm the finish confirmation for the same reason the individual
      // editor does: the failed submit left the button on "Tap again to
      // finish", one tap from re-sending the very write the banner is telling
      // the operator not to re-send -- and a re-submit carries a fresh stamp,
      // so it would overwrite the newer result rather than lose to it.
      setFinishArmed(false);
      setPendingWrite(false); // the queued write is gone: it failed, not pending
      // Taken: this sheet, mounted on the match, shows the refusal in its
      // not-saved banner, so the outbox raises no alert saying it again.
      return true;
    });
    return unsub;
  }, [m.compId, m.id, setFinishArmed]);

  // The pending banner goes once this device holds no write for the match:
  // landed, or discarded here or from the topbar's list.
  // bc-cse (operator ruling 2026-10-05): a discarded held write disarms the
  // two-tap commits too (Finish and the kachinuki End match, which share this
  // one pendingWrite), so a discarded result is not one tap from being sent
  // again. The same function serves the editor's own Discard and the hook's
  // edge for a discard made elsewhere.
  const dropHeldWrite = () => {
    setPendingWrite(false);
    setFinishArmed(false);
    setEndArmed(false);
  };
  useClearPendingWhenNothingHeld(m.compId, m.id, pendingWrite, dropHeldWrite);
  // Any write this device holds for the match, the sheet's own or not: a lineup
  // save from a name box waiting on a member add the server keeps refusing is
  // one (stage 3 review 3, F6), and the pending banner (admin_scoring_team_dock.jsx) says so, though no submit
  // of this sheet queued it.
  const { held: matchHeld } = useMatchHeldWrite(m.compId, m.id);

  // Which team plays each side, and whether the sheet knows it yet. The teams'
  // roster comes from compMeta.players. rosterFor expects the team object (with
  // metadata array); resolveLineupTeamId matches by name.
  //
  // bc-pnum (the lookup itself is sideTeam in admin_scoring_team_members.jsx):
  // sideKey (sideLookupKey, competitor_identity.jsx) prefers
  // side.id over side.name -- a real id decides, since a UUID never
  // coincidentally equals another team's display name. `pid` mirrors that
  // same id-else-name preference for each
  // CANDIDATE team, so `pid === sideKey || pname === sideKey` matches by id
  // whenever BOTH `side` and the candidate carry one. The name clause is
  // unreachable ONLY when `side` itself carries a real id (sideKey is then
  // a UUID, which a display name never coincidentally equals) -- it is NOT
  // blocked merely because the CANDIDATE has an id: when `side` has none
  // (sideKey falls back to its name, since resolveSide never invents one --
  // an unresolved side's id is simply ""), `pname === sideKey` can still
  // match a DIFFERENT team that only shares that display name, even though
  // that candidate carries a real id of its own. This is accepted, not a
  // new gap: it is the same documented (name, dojo) collision an id-less
  // side already risks anywhere it falls back to a name lookup, and the
  // name path must stay reachable for an id-less `side` to recover via
  // that lookup at all. This is left as a string compare rather than
  // switched to the id-decides-then-stop object form for the same reason
  // as the sibling sideAKey/sideBKey composite in that module.
  const allPlayers =
    (compMeta?.players?.length ? compMeta.players : null)
    || (compMeta?.config?.players)
    || [];
  // Each side's team and its members, a side given another team, the reads of the
  // competition, the lineups and the members, and the name box's lineup write live
  // in admin_scoring_team_members.jsx.
  const {
    dropMemberPicksRef, lineupNotifier, membersShownRef, membersWaitRef, namesTyping, rosterForSide,
    setNamesResolving, sheetRowsRef, sideChangedGuard, sideSeen, squadA, squadB, squadUnavailable,
    submitInlineLineup, teamAId, teamBId, wroteSideMembers,
  } = useSideMembers({
    allPlayers, beginLineupWrite, compMeta, daihyosenIdx, dropLineup, m, mountedRef, newRepPick,
    password, setCompMeta, setLineupNotice, startLineupReads, tapMode, teamMembers, teamSize,
    watchLineupSide,
  });

  // bc-kheb (operator ruling 2026-09-24): a kachinuki encounter never carries
  // a match-level overtime. One bout fought on in encho does not put the
  // encounter in overtime, so (E) lives on that bout's own row only. The
  // count seeded from a legacy stored m.encho stays local: the meta line,
  // enchoBlock and /decision read this derived count, never the raw one. A
  // legacy kachinuki daihyosen row keeps its encho, as the stepper does.
  const kachinukiEncounter = isKachinuki && !hasDaihyosen;
  const encounterEnchoCount = kachinukiEncounter ? 0 : enchoPeriodCount;
  // Compact "Instrument Panel" mode is the tighter bout-row layout for
  // ≤5-person teams. It does NOT fit one viewport at the operator's iPad
  // size: the team header and result band (.team-sheet-pin) and the
  // footer actions are pinned, and the bout rows scroll between them.
  // Kachinuki renders only the current bout while
  // running (see kachinukiVisiblePositions), so it stays short even
  // with a 9-person roster. A team of six or more outside kachinuki keeps
  // the roomier layout. Both layouts scroll the same way: the bout rows
  // move with the body, under the pinned team header and result band and
  // above the pinned footer, in every host, and .team-bouts-scroll only
  // scopes the rows' layout rules.
  // bc-dnst: BOTH inline hosts read this one condition, the shiaijo console
  // (admin_shiaijo.jsx) and the Competition > Bracket running-match panel
  // (admin_competition_bracket.jsx), same as the overlay, so a team never
  // changes layout by which one it is opened in.
  const useCompact = teamSize <= 5 || isKachinuki;
  // Daihyosen is knockout-only: pool matches resolve ties via
  // the standings tiebreak, not a representative bout. Format comes
  // from match-level compFormat (when set by compMatches) or the comp
  // fetch fallback. Phase === "bracket" is the in-modal signal.
  const compFormat = m.compFormat || compMeta?.config?.format || "";
  const isNaginataTeam = !!compMeta?.config?.naginata;
  // Knockout phase = a bracket match. A POOL match is never knockout, even in a
  // mixed/knockout competition: pool team matches may legitimately draw
  // (hikiwake) and resolve ties via the auto-injected pool daihyosen, NOT an
  // in-match representative bout. The compFormat clause is only a fallback for
  // bracket/unknown-phase matches in KO-bearing formats: it must exclude
  // explicit pool matches, or a drawn pool match becomes unfinishable and the
  // in-match daihyosen affordance wrongly appears (the comment above this line
  // already states daihyosen is knockout-only).
  const isKnockoutPhase = m.phase === "bracket"
    || ((compFormat === "knockout" || compFormat === "mixed") && m.phase !== "pool");

  // The bout rows, their server copy, the scoring gestures, the team result, the
  // removal of a recorded withdrawal and the Finish refusal live in
  // admin_scoring_team_rows.jsx.
  const [operatorEditSeq, setOperatorEditSeq] = useState(0);
  const {
    addBoutFoul, addBoutPoint, agreeRepBoutIfNotHeld, clearWithdrawalBlock, daihyosenTied,
    decisionNoun, existingSub, finishRefusal, ivA, ivB, keepsWithdrawal, koTieBlocked, koTieTitle,
    pickSub, pwA, pwB, recordedWithdrawal, refuseUnfinishedFinish, removeBoutFoul, removeBoutMark,
    removingWithdrawal, rulingShown, seedSubAt, serverBoutWinner, serverSubs, setDrawFor,
    setFusenshoFor, setSubs, setSubsByOperator, sideAName, sideBName, subTotals, subs,
    teamVerdictText, teamWinner, unscoredBouts, updateSub, withBoardFighters, withdrawalRemoval,
  } = useTeamSheetRows({
    claimChanged, daihyosenHantei, daihyosenIdx, dropMemberPicksRef, emitBoutTap, hasDaihyosen,
    isComplete, isKachinuki, isKnockoutPhase, liveBoardRow, m, mHost, pendingWrite, positions,
    recordedDaihyosenSide, setFinishArmed, setFusenshoRefusal, setOperatorEditSeq, sheetRowsRef,
    tapMode, teamSize,
  });
  // The audit prompt that can take over the footer (a correction's reason),
  // from the reasonPromptKind selector. It also hides the footer's own
  // nav+actions (admin_scoring_team_dock.jsx). isComplete is the state that makes it meaningful at
  // all, so a stale kind closes itself rather than hanging over a footer it no
  // longer belongs to. Ending a REOPENED match asks for no reason (operator
  // ruling 2026-09-25: a match can be reopened without any reason, and nothing
  // is gated on that), so there is no second prompt for it.
  const correctionPromptOpen = reasonPromptKind === "correction" && isComplete;
  // Kachinuki bout mode, its roster read and current bout, Encho and the bouts
  // added by hand live in admin_scoring_team_kachinuki_mode.jsx.
  const {
    addManualBout, anyMarkScored, applyKachinukiEncho, kachinukiBoutMode,
    kachinukiBoutRemovable, kachinukiCurBoutIdx, kachinukiCurBoutPos,
    kachinukiCurBoutRecorded, kachinukiCurrentBoutPlayed, kachinukiDoneBoutIdxs,
    kachinukiEnchoOffered, kachinukiEnchoUndoable, kachinukiEndOutcome,
    kachinukiLiveBoutAwaitsScore, kachinukiNextManualPos, kachinukiNoLiveBout,
    kachinukiNoPairing, kachinukiRosterShown, resizeSubsTo, scoreCurrentBoutWaza,
    undoKachinukiEncho, visiblePositions,
  } = useKachinukiBoutMode({
    addBoutPoint, daihyosenHantei, daihyosenIdx, editingDoneBoutIdx, emitBoutTap,
    hasDaihyosen, isComplete, isKachinuki, isKnockoutPhase, kachinukiMaxBouts,
    lineupsSettled, m, mFeed, manualBouts, manualMaxPos, maxSubPos, operatorEditSeq,
    positions, servedLineupsKey, serverSubs, setEndArmed, setFinishArmed,
    setManualBouts, setReasonPromptKind, setSubsByOperator, squadA, squadB, subTotals,
    subs, tapMode, updateSub,
  });

  // mp-gmcg: reopen a completed kachinuki match (POST .../reopen): status
  // back to running, winner/decision cleared, bout log kept; and (bc-tmfn)
  // the same door for Clear withdrawal and reopen (RecordedWithdrawal, admin_scoring_team_panels.jsx).
  // This POST is a direct API call, NOT a score write, so it does NOT flow
  // through the host's onEditScore channel. Neither door closes the editor:
  // the hosts resolve the open match from live data (the Scores tab, the
  // pools page, the bracket page, the court console), so the server's
  // match_updated broadcast follows it to running in place, where the
  // operator carries on (the kachinuki Reopen) or scores the rest and
  // finishes it (Clear withdrawal and reopen), and where the ReopenFeedback
  // (admin_scoring_team_dock.jsx) can still show what else the reopen reopened. Closing the kachinuki
  // editor on success, as it used to, hid that notice at the moment it had
  // something to say. useMatchReopen (admin_scoring_shared.jsx) owns the
  // rest: the server's 409s surface inline verbatim, the court-busy one with
  // its remedy panel, and a later knockout match with its own result is
  // confirmed with the operator before it is reopened too.
  //
  // The kachinuki Reopen asks for NO REASON (operator ruling): the tap posts,
  // and ending the encounter again asks for none either. Note the asymmetry that makes the court-busy
  // remedy mandatory: a plain correction bypasses the court gate entirely, so
  // kachinuki operators, for whom reopen is the ONLY way to fix a bout log,
  // would otherwise be the one group with no way out of a busy court.
  // bc-adna: forward allowCourtForce to useMatchReopen
  const reopenCtl = useMatchReopen({ match: m, password, isComplete, own, unsaved: unsavedRef, onDiscard: onDiscardUnsaved, allowCourtForce });

  // mp-4pc: when a daihyosen exists the encho counter belongs to that
  // sub-bout (attached per-sub in buildPatch), so suppress the top-level
  // encho to avoid duplicate/ambiguous semantics on the team match. A
  // kachinuki encounter sends none at all (encounterEnchoCount, bc-kheb).
  const enchoBlock = () => (encounterEnchoCount > 0 && !hasDaihyosen) ? { encho: { periodCount: encounterEnchoCount } } : {};
  // An operator change to the overtime count from EnchoControl: the value (a
  // number, or the updater its stepper hands over). While running it is one
  // encho.add or encho.remove tap per period it moves, on the encounter (pos 0)
  // or, once a daihyosen exists, on that bout (pos -1); the count is read off
  // the live board, so two steps before a re-render each move one period. Off
  // running it is the draft, sent as the match's (enchoBlock) or that bout's
  // (daihyosenEnchoFields). The count adopted from the server does not come
  // through here. The kachinuki Encho/Undo encho never touch this count:
  // they change the bout's own encho.
  const changeEnchoPeriodCount = (v) => {
    if (!tapMode) { setEnchoPeriodCount(v); return; }
    const cur = initialEnchoPeriodsForMatch(tapBoardOf(mHost, teamFold).match);
    const next = Math.max(0, typeof v === "function" ? v(cur) : Number(v) || 0);
    const pos = hasDaihyosen ? DAIHYOSEN_POSITION : 0;
    for (let i = cur; i < next; i++) emitBoutTap({ kind: ENCHO_ADD, pos });
    for (let i = cur; i > next; i--) emitBoutTap({ kind: ENCHO_REMOVE, pos });
  };

  // The tap guards (the bout list, the ippon and foul taps per bout side, the
  // bout changes keyed by place) live in admin_scoring_team_taps.jsx.
  const { stampBoutList, swallowBoutListBounce, ipponTapRef, tapIppon, tapFoulIncrement, boutChangeTap } = useTeamTapGuards();

  // Each bout's fighters, the team-member labels beside them, a fought kachinuki
  // bout opened for correction, and the render helpers the bout list places
  // between its rows live in admin_scoring_team_labels.jsx.
  const {
    playerNamesForBout, squadLabelFor, historyMemberLabel, slotLabelFor, closeDoneBoutEdit,
    renderCorrectionWarning, renderLineupNotice, renderKachinukiAdvisory, renderReadOnlyBout,
  } = teamSheetLabels({
    daihyosenIdx, editingDoneOriginal, existingSub, isKachinuki, kachinukiBoutMode, kachinukiNoLiveBout,
    kachinukiNoPairing, kachinukiRosterShown, lineupA, lineupB, lineupNotice, m, positions, readOnly,
    setEditingDoneBoutIdx, setEditingDoneOriginal, sideAName, sideBName, squadA, squadB, stampBoutList,
    subTotals, subs, teamSize,
  });

  // The patch a save sends, the submit, the representative bout's add and remove,
  // the kachinuki bout removal, the typed representative and the decision live in
  // admin_scoring_team_writes.jsx.
  const { adoptRecordBoutAnswer, buildPatch, doSubmit, removeCurrentBout, runRepBoutChange, submitDecision, submitRepresentative } = useTeamSheetWrites({
    claimChanged, clampPositionCount, clearWithdrawalBlock, correctionReason, daihyosenHantei, daihyosenHanteiArmed,
    daihyosenHanteiRecorded, daihyosenIdx, daihyosenTied, daihyosenVerdictDirty, dropNoticesFromRow,
    editingDoneBoutIdx, enchoBlock, enchoPeriodCount, encounterEnchoCount, existingDaihyosen, hasDaihyosen,
    initialEnchoPeriods, isComplete, isKachinuki, ivA, ivB, kachinukiBoutRemovable, kachinukiCurBoutIdx,
    kachinukiCurBoutPos, kachinukiEncounter, keepsWithdrawal, keptInHistory, lineupNotifier, m, mHost, manualBouts,
    manualMaxPos, matchRef, maxSubPos, membersShownRef, membersWaitRef, mountedRef, newRepPick, onAfterDecision,
    onClose, onDiscardUnsaved, onSubmit, own, password, pickSub, playerNamesForBout, recordBoutStampRef,
    removeBoutTokenRef, repChangeTokenRef, repDiscardAskingRef, repFirstResultAskingRef, repPickSeqRef, resizeSubsTo,
    selfReport, serverSubs, setDecisionErr, setDecisionPromptKind, setDecisionSubmitting, setEditorErr,
    setEnchoPeriodCount, setEndArmed, setFinishArmed, setManualBouts, setMatchOverride, setNamesResolving,
    setPendingWrite, setRemoveBoutErr, setSubmitting, setSubsByOperator, setWriteFailed, sideAName, sideBName,
    sideChangedGuard, sideSeen, squadUnavailable, subTotals, subs, tapBoard, tapMode, teamFold, teamWinner,
    unsavedRef, wroteSideMembers,
  });

  // The dirty flag, the kept draft's Save and Discard, the per-row re-seed, the
  // groups a running board agrees with and the court display's board live in
  // admin_scoring_team_sync.jsx.
  const { isDirty, saveKeptDraft, leaveKeptDraft } = useTeamSheetSync({
    claimChanged, daihyosenHanteiRecorded, daihyosenVerdictDirty, discardUnsavedRef, editingDoneBoutIdx, emitBoutTap,
    enchoLocal, hasDaihyosen, hostUnsavedRef, initialEnchoPeriods, kachinukiEncounter, m, mHost, match,
    onDiscardUnsaved, own, positions, recordedDaihyosenSide, removingWithdrawal, resyncDoneOriginal, seedSubAt,
    serverSubs, setDaihyosenHantei, setDaihyosenHanteiArmed, setEnchoPeriodCount, setSubs, subs, tapBoard, tapMode,
    teamFold, unsavedRef, withdrawalRemoval,
  });

  // The ways out, the keyboard and the pinned bars' heights live in
  // admin_scoring_team_frame.jsx.
  const isInline = variant === "inline";
  const { bodyRef, dockRef, pinRef, openedRef, onClickCapture, goNext, goPrev, handleDismiss } = useTeamSheetChrome({
    canClose, decisionSubmitting, isDirty, isInline, isNaginataTeam, kachinukiBoutMode, namesTyping, nextMatch,
    onClose, onDiscardUnsaved, onNext, onPrev, prevMatch, readOnly, scoreCurrentBoutWaza, submitting, tapMode,
  });

  // left = SHIRO (White), right = AKA (Red)
  const teamSides = [
    { key: "b", name: m.sideB?.name || m.sideB, number: m.sideB?.number, label: sideWithColour("shiro"), color: "shiro", iv: ivB, pw: pwB },
    { key: "a", name: m.sideA?.name || m.sideA, number: m.sideA?.number, label: sideWithColour("aka"), color: "aka", iv: ivA, pw: pwA },
  ];

  // a11y: label the dialog with the match/court context (mirrors the
  // individual ScoreEditorModal).
  const dialogLabel = `Team score editor: ${m.sideB?.name || m.sideB || "Shiro"} vs ${m.sideA?.name || m.sideA || "Aka"}${m.court ? ` · Shiaijo ${m.court}` : ""}`;

  const inner = (
    <>
        <TeamSheetHead
          canClose={canClose} encounterEnchoCount={encounterEnchoCount} handleDismiss={handleDismiss} headChip={headChip}
          isComplete={isComplete} m={m} namesTyping={namesTyping} submitting={submitting}
        />

        <div className="editor-modal__body" ref={bodyRef}>
          {/* Inside `inner`, so the wide overlay and the narrow shiaijo inline
              panel get it from ONE placement and cannot diverge. */}
          {matchDataUnreadable(m) ? <UnreadableEditorNote /> : null}
          {/* Team header and result band, pinned together (bc-tmfd): the
              running total and the match identity stay in view while the
              bout rows scroll under them. */}
          <TeamSheetPin
            anyMarkScored={anyMarkScored} daihyosenIdx={daihyosenIdx} hasDaihyosen={hasDaihyosen} isComplete={isComplete}
            isKachinuki={isKachinuki} kachinukiBoutMode={kachinukiBoutMode} m={m} pinRef={pinRef}
            playerNamesForBout={playerNamesForBout} rulingShown={rulingShown} subs={subs} teamSides={teamSides}
            teamVerdictText={teamVerdictText} visiblePositions={visiblePositions}
          />

          {/* Individual match rows. In kachinuki mode only the
              current bout is rendered (see visiblePositions /
              kachinukiVisiblePositions, admin_scoring_team_kachinuki.jsx). The server appends new bouts
              via engine.MaybeAdvanceKachinuki after each score record, so
              the operator re-opens the modal to score the next bout.
              The .team-bouts-scroll wrapper scopes the bout rows' layout
              rules and is not a scroll region: the rows scroll with the
              body, under the team header and result band (.team-sheet-pin)
              and above the footer, which are pinned in every host and both
              layouts. */}
          <div className="team-bouts-scroll" onClickCapture={swallowBoutListBounce}>
          {[
            // mp-gmcg: operator-led completion. The banner reads "ended"
            // ONLY for a completed match (correction view): a running
            // match is always live bout-by-bout scoring, even when a
            // sub-result carries a kachinuki-exhaustion decision (roster
            // data is advisory; the operator decides when it's over).
            // bc-dnst: one line, not a boxed callout. The full walk-through
            // lives in the court-operator guide (scoring-a-match.md); the row
            // here only has to name the format and the two buttons.
            isKachinuki && (
              <div key="kachinuki-banner" className="kachinuki-note">
                <span className="kachinuki-note__term"><TermAS name="kachinuki">Kachinuki</TermAS> (winner stays on):</span>
                <span>
                  {isComplete
                    ? "Match ended."
                    : "Record bout continues, End match finishes."}
                </span>
              </div>
            ),
            // mp-gmcg: the bouts already fought render as read-only rows above
            // the current editable bout (pre-rendered elements pass through the
            // isValidElement gate below, like the banner). kachinukiDoneBoutIdxs
            // is already [] outside kachinuki bout mode, so no guard is needed.
            // The one done bout opened for correction (editingDoneBoutIdx) emits
            // its POSITION instead — falling through to the shared editable-bout
            // block below, in its own chronological slot — followed by a footer
            // (Done + winner-flip warning). positions holds unique 1..N values,
            // so positions.indexOf round-trips the index cleanly.
            ...kachinukiDoneBoutIdxs.flatMap(idx => (
              idx === editingDoneBoutIdx
                ? [positions[idx], renderCorrectionWarning(idx)]
                : [renderReadOnlyBout(idx)]
            )),
            // bc-kfnl: fighters left and who is next, a guide only.
            renderKachinukiAdvisory(),
            ...visiblePositions,
          ].filter(Boolean).map((pos, _displayIdx) => {
            // Kachinuki returns a banner element as the first item; pass
            // it through unchanged. Other items are position strings: 
            // map them back to their canonical index in `positions`.
            if (React.isValidElement(pos)) return pos;
            return (
              <TeamBoutRow
                key={positions.indexOf(pos)} pos={pos}
                addBoutFoul={addBoutFoul} addBoutPoint={addBoutPoint} clearHantei={clearHantei}
                closeDoneBoutEdit={closeDoneBoutEdit} daihyosenHantei={daihyosenHantei}
                daihyosenIdx={daihyosenIdx} daihyosenTied={daihyosenTied}
                decisionSubmitting={decisionSubmitting} editingDoneBoutIdx={editingDoneBoutIdx}
                fusenshoRefusal={fusenshoRefusal} ipponTapRef={ipponTapRef} isKachinuki={isKachinuki}
                isNaginataTeam={isNaginataTeam} lineupA={lineupA} lineupB={lineupB}
                lineupFailedA={lineupFailedA} lineupFailedB={lineupFailedB} m={m}
                manualBouts={manualBouts} mountedRef={mountedRef} newRepPick={newRepPick}
                password={password} pickSub={pickSub} playerNamesForBout={playerNamesForBout}
                positions={positions} readOnly={readOnly} removeBoutFoul={removeBoutFoul}
                removeBoutMark={removeBoutMark} renderLineupNotice={renderLineupNotice}
                repBoutDecidedForParticipant={repBoutDecidedForParticipant}
                rosterForSide={rosterForSide} selfReport={selfReport} setDrawFor={setDrawFor}
                setFusenshoFor={setFusenshoFor} setFusenshoRefusal={setFusenshoRefusal}
                setLineupNotice={setLineupNotice} sideAName={sideAName} sideBName={sideBName}
                sideChangedGuard={sideChangedGuard} slotLabelFor={slotLabelFor} squadA={squadA}
                squadB={squadB} squadLabelFor={squadLabelFor} stampBoutList={stampBoutList}
                subTotals={subTotals} submitInlineLineup={submitInlineLineup}
                submitRepresentative={submitRepresentative} submitting={submitting} subs={subs}
                tapFoulIncrement={tapFoulIncrement} tapIppon={tapIppon} tapMode={tapMode}
                teamAId={teamAId} teamBId={teamBId} teamSize={teamSize}
                withBoardFighters={withBoardFighters} wroteSideMembers={wroteSideMembers}
              />
            );
          })}
          </div>

          <KachinukiBoutControls
            kachinukiBoutMode={kachinukiBoutMode} kachinukiBoutRemovable={kachinukiBoutRemovable}
            kachinukiCurrentBoutPlayed={kachinukiCurrentBoutPlayed} kachinukiNoLiveBout={kachinukiNoLiveBout}
            kachinukiNextManualPos={kachinukiNextManualPos} kachinukiMaxBouts={kachinukiMaxBouts}
            addManualBout={addManualBout} removeCurrentBout={removeCurrentBout} removeBoutErr={removeBoutErr}
            boutChangeTap={boutChangeTap} readOnly={readOnly} submitting={submitting}
          />

          <RepBoutSection
            m={m} password={password} selfReport={selfReport} readOnly={readOnly} submitting={submitting}
            decisionSubmitting={decisionSubmitting} namesTyping={namesTyping} hasDaihyosen={hasDaihyosen}
            daihyosenIdx={daihyosenIdx} subTotals={subTotals} ivA={ivA} ivB={ivB} pwA={pwA} pwB={pwB}
            isKnockoutPhase={isKnockoutPhase} isKachinuki={isKachinuki} repBoutAddRemoveOpen={repBoutAddRemoveOpen}
            repBoutDecidedForParticipant={repBoutDecidedForParticipant} daihyosenHantei={daihyosenHantei}
            daihyosenHanteiArmed={daihyosenHanteiArmed} setDaihyosenHanteiArmed={setDaihyosenHanteiArmed}
            daihyosenHanteiRecorded={daihyosenHanteiRecorded} pickDaihyosenHantei={pickDaihyosenHantei}
            clearHantei={clearHantei} onRemoveDaihyosen={onRemoveDaihyosen} runRepBoutChange={runRepBoutChange}
            removingWithdrawal={removingWithdrawal} decisionNoun={decisionNoun} boutChangeTap={boutChangeTap}
          />

          {/* A league encounter may end level, so the sheet offers no
              representative bout there. Without this line the operator sees
              the control a knockout sheet shows go missing and cannot tell
              why. It says what a level result is and what to do next.
              Shown only while the encounter IS level, so
              it never nags a scoring operator mid-bout. Kachinuki is left
              out: its tie is fought on, never read from IV and PW alone. */}
          {compFormat === "league" && !isKnockoutPhase && !isKachinuki && !hasDaihyosen
            && teamEncounterIsLevel({ ivA, ivB, pwA, pwB, subTotals }) && (
            <div className="daihyosen-controls__level-hint" data-testid="league-level-hint">
              Level: a draw in a league, so there is no representative bout. Finish the encounter to record the draw.
            </div>
          )}

          {/* The daihyosen add/remove POSTs report here. It used to live
              INSIDE the add-daihyosen block (admin_scoring_team_panels.jsx), which returns null for
              kachinuki / pool / already-has-a-daihyosen matches, so a failure
              there set a message the operator never saw. Rendered here, a
              sibling of decisionErr, it shows wherever it is set. A bout
              row's name box reports in its own row instead (lineupNotice). */}
          {editorErr && (
            <div data-testid="team-editor-error" className="daihyosen-controls__err" style={{ marginTop: 6 }}>{editorErr}</div>
          )}

          {/* Ippon-type letter legend: same affordance as the individual
              editor; the per-bout buttons use the same M/K/D/T/H letters. */}
          <IpponLegend isNaginata={isNaginataTeam} />

          <TeamDecisionPanel
            m={m} readOnly={readOnly} selfReport={selfReport} submitting={submitting}
            decisionSubmitting={decisionSubmitting} isKachinuki={isKachinuki} kachinukiBoutMode={kachinukiBoutMode}
            kachinukiEncounter={kachinukiEncounter} recordedWithdrawal={recordedWithdrawal} reopenCtl={reopenCtl}
            withdrawalRemoval={withdrawalRemoval} decisionPromptKind={decisionPromptKind}
            setDecisionPromptKind={setDecisionPromptKind} decisionErr={decisionErr} setDecisionErr={setDecisionErr}
            submitDecision={submitDecision} unscoredBouts={unscoredBouts} enchoPeriodCount={enchoPeriodCount}
            changeEnchoPeriodCount={changeEnchoPeriodCount} repBoutDecidedForParticipant={repBoutDecidedForParticipant}
          />

        </div>

        <TeamSheetDock
          dockRef={dockRef} m={m} readOnly={readOnly} submitting={submitting} password={password}
          selfReport={selfReport} correctionPromptOpen={correctionPromptOpen}
          correctionReason={correctionReason} setCorrectionReason={setCorrectionReason}
          setReasonPromptKind={setReasonPromptKind} buildPatch={buildPatch} doSubmit={doSubmit}
          onSubmit={onSubmit} onSubmitAndNext={onSubmitAndNext} startsNext={startsNext}
          isKachinuki={isKachinuki} isComplete={isComplete} isNaginataTeam={isNaginataTeam}
          kachinukiBoutMode={kachinukiBoutMode} kachinukiEndOutcome={kachinukiEndOutcome}
          kachinukiLiveBoutAwaitsScore={kachinukiLiveBoutAwaitsScore}
          kachinukiNoLiveBout={kachinukiNoLiveBout} kachinukiEnchoOffered={kachinukiEnchoOffered}
          kachinukiEnchoUndoable={kachinukiEnchoUndoable} kachinukiCurBoutIdx={kachinukiCurBoutIdx}
          kachinukiCurBoutRecorded={kachinukiCurBoutRecorded}
          kachinukiCurrentBoutPlayed={kachinukiCurrentBoutPlayed}
          kachinukiRosterShown={kachinukiRosterShown} applyKachinukiEncho={applyKachinukiEncho}
          undoKachinukiEncho={undoKachinukiEncho} adoptRecordBoutAnswer={adoptRecordBoutAnswer}
          playerNamesForBout={playerNamesForBout} finishRefusal={finishRefusal}
          refuseUnfinishedFinish={refuseUnfinishedFinish} koTieBlocked={koTieBlocked}
          koTieTitle={koTieTitle} reopenCtl={reopenCtl} recordedWithdrawal={recordedWithdrawal}
          decisionSubmitting={decisionSubmitting} writeFailed={writeFailed}
          setWriteFailed={setWriteFailed} pendingWrite={pendingWrite} matchHeld={matchHeld}
          dropHeldWrite={dropHeldWrite} keptInHistory={keptInHistory} tapNote={tapNote}
          historyMemberLabel={historyMemberLabel} unsavedRef={unsavedRef}
          onDiscardUnsaved={onDiscardUnsaved} own={own} saveKeptDraft={saveKeptDraft}
          leaveKeptDraft={leaveKeptDraft} namesTyping={namesTyping} boutChangeTap={boutChangeTap}
          endArmed={endArmed} setEndArmed={setEndArmed} confirmEnd={confirmEnd} finishArmed={finishArmed}
          setFinishArmed={setFinishArmed} confirmFinish={confirmFinish} canClose={canClose}
          handleDismiss={handleDismiss} prevMatch={prevMatch} nextMatch={nextMatch} goPrev={goPrev}
          goNext={goNext} onPrev={onPrev} onNext={onNext}
        />
    </>
  );

  if (variant === "inline") {
    return <div className={`scoring-panel scoring-panel--team${useCompact ? " editor-modal--compact" : ""}`} aria-label={dialogLabel}>{inner}</div>;
  }

  return (
    <div className="modal-backdrop" data-testid="scoring-modal-root" ref={openedRef} onClickCapture={onClickCapture} onClick={handleDismiss}>
      <div className={`editor-modal editor-modal--team ${useCompact ? "editor-modal--compact" : ""}`} role="dialog" aria-modal="true" aria-label={dialogLabel} onClick={(e) => e.stopPropagation()}>
        {inner}
      </div>
    </div>
  );
}

