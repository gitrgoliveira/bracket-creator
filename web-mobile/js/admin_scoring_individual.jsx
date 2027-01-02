// Individual match score editor (ScoreEditorModal).
// For team matches, ScoreEditorModal routes internally to TeamScoreEditorModal
// (imported from admin_scoring_team.jsx).
// Extracted from admin_scoring_modal.jsx (mp-zac3).

const { useState, useEffect, useRef, useMemo } = React;

// Leaf module (no side effects): safe to ES-import. The DH label is
// daihyosen-specific; the rep pickers below stay gated on m.repIsTeam (a "-TB-"
// tiebreaker is also a rep bout, just not a daihyosen).
import { isPoolDaihyosenBout, isSupplementaryBout } from './pool_ids.jsx';
import { SideLabel, sideWithColour } from './side_cell.jsx';
import { Icon } from './icon.jsx';
import { realIppons, hanteiTied, hanteiSlot, hanteiWinnerKey, sideSlotOrder, struckIppons } from './result_slot.jsx';
import { sameCompetitor } from './competitor_identity.jsx';
// Imported from the leaf, not read off `window`: this editor is ES-imported by
// its host and by unit tests that never load api_client, and write_result.jsx
// is import-only so it can be reached directly (see its header).
import { notLandedBanner, terminalFailureBanner, notSavedText, writeWasRefused, writeRetryable, decisionWord } from './write_result.jsx';
import { useArmedConfirm, useOpenedTapGuard, acceptTap, clearTap } from './tap_guard.jsx';
// bc-evts stage 3: a running match is scored by tap events (the outbox's
// recordTap); the board is the server's copy with this device's pending taps
// folded on (tapBoardOf, admin_scoring_shared.jsx, which the engi editor
// shares).
import {
  makeEvent, IPPON_ADD, IPPON_REMOVE, FOUL_ADD, FOUL_REMOVE, ENCHO_ADD, ENCHO_REMOVE, POOL_REP,
} from './score_events.jsx';
import { publishBoardOverlay, keepBoardOverlay, dropKeptBoardOverlay, runningExitQueued } from './court_bridge.jsx';

import {
  MAX_IPPONS_PER_SIDE,
  isBoutDecided,
  getIpponButtons,
  getValidPointKeys,
  IpponLegend,
  ScoringShortcutHint,
  applyFoulIncrement,
  reconcileFoulsAtOpen,
  TermAS,
  GlossaryHintAS,
  makeSubmitDecision,
  decideDrawToggle,
  shouldBlockScoringKeys,
  EnchoControl,
  DecisionPrompt,
  FoulCounter,
  ReasonPrompt,
  CORRECTION_PRESETS,
  useAdoptFromServer,
  sideColorName,
  useMatchReopen,
  usePublishUnsaved,
  useWithdrawalRemoval,
  ReopenFeedback,
  RecordedWithdrawal,
  withdrawalInForce,
  withdrawnKeyOf,
  WithdrawalMarkedName,
  BarredMatchNotice,
  HeldWriteDiscard,
  HeldWriteNotice,
  useClearPendingWhenNothingHeld,
  useTapOutcomeNote,
  tapBoardOf,
  useTapBoard,
  shownMarkIds,
  useOwnStatus,
  OWN_START,
  DraftKeptNotice,
  DraftDroppedNotice,
  ownStartRefusalText,
  StartRefusedNotice,
  confirmDiscardUnsaved,
  LEAVE_MATCH_ANYWAY,
  finishButtonLabel,
  armedFinishLabel,
  editorMetaText,
  confirmFirstResultFor,
  pauseEndFor,
} from './admin_scoring_shared.jsx';
import { firstResultAsks } from './first_result_confirm.jsx';
import { individualDraftTaps, rebaseIndividualDraft } from './draft_taps.jsx';
// bc-cse: a SCHEDULED match a competitor is barred from must never offer a
// Start the server would refuse; isBarredMatch (ineligible_match.jsx) is the
// one owner of that question.
import { isBarredMatch } from './ineligible_match.jsx';

import { useChangedGroups, useKeptInHistoryNote, KeptInHistoryNote } from './admin_scoring_autosave.jsx';
import { MatchHistoryDisclosure } from './match_history_view.jsx';
import { GROUP_POINTS, GROUP_RESULT, GROUP_ENCHO, GROUP_REP } from './match_groups.jsx';

// isKoTieBlocked: import-only, from the team editor's shared module. bc-rawm
// reuses it here for the SAME tie rule (a knockout match cannot finish with
// no winner), never a re-derivation of it; see canFinish below.
import { TeamScoreEditorModal } from './admin_scoring_team.jsx';
import { isKoTieBlocked } from './admin_scoring_team_bouts.jsx';
import { EngiScoreEditorModal } from './admin_scoring_engi.jsx';
import { useLatestRef } from './latest_ref.jsx';

// A representative pick the operator made that the server does not hold (yet). An empty
// pick never counts: the server keeps a stored name over "", so it would read unsaved
// forever. The pick adopts below and the claimed change group both ask this.
const repPickHeld = (pick, served) => pick !== "" && pick !== (served || "");


// seedBoard: the board a match's stored score reads as (the points each side
// holds, the outstanding fouls, the overtime count). Pool and bracket matches
// share one wire shape (ipponsA/ipponsB), so every match arrives with its
// ippon arrays already populated when it has recorded points. The
// score.type === "ippon" branch is the LAST resort: it serves the quick-score
// paths that set only score.ippons, and must stay reachable when neither
// array yields a point, so emptiness is tested explicitly rather than with ||
// (an empty array is truthy and would swallow it).
//
// realIppons, not a local copy: the pts must hold only REAL points, because
// the slot grid indexes them directly for display while resultSlot picks the
// mark's slot from them. A placeholder or empty cell would desynchronise those
// two (a placeholder in cell 0 pushes the mark to cell 1, where it renders
// OVER a recorded letter, hiding a struck point).
// bc-pnum: sameCompetitor, never a bare `winner?.id === side?.id` -- with
// both sides id-less the naked equality made BOTH conditions true and seeded
// the SAME score.ippons onto both sides at once (the 4d602de2 regression).
// reconcileFoulsAtOpen turns a legacy cumulative raw foul count into the
// "outstanding fouls" semantics AND tops up the opponent's pts with any
// missing discharged H (hansokuA >= 2 without matching H's in ipponsB would
// otherwise silently lose points on resubmit). A's fouls discharge into B's
// pts; B's into A's. ?? not ||, so an explicit 0 is not "unset".
function seedBoard(src) {
  const cleanA = realIppons(src.ipponsA || []);
  const cleanB = realIppons(src.ipponsB || []);
  const seedAPts = cleanA.length ? cleanA : (src.score?.type === "ippon" && sameCompetitor(src.winner, src.sideA) ? realIppons(src.score.ippons) : []);
  const seedBPts = cleanB.length ? cleanB : (src.score?.type === "ippon" && sameCompetitor(src.winner, src.sideB) ? realIppons(src.score.ippons) : []);
  const reconA = reconcileFoulsAtOpen(src.hansokuA ?? src.score?.fouls?.a ?? 0, seedBPts);
  const reconB = reconcileFoulsAtOpen(src.hansokuB ?? src.score?.fouls?.b ?? 0, seedAPts);
  return {
    aPts: reconB.opponentPts,
    bPts: reconA.opponentPts,
    aFouls: reconA.outstandingFouls,
    bFouls: reconB.outstandingFouls,
    // FR-033: the overtime count rides alongside the score.
    encho: src.encho?.periodCount || 0,
  };
}



// The pick a side's last pending pool.rep names, else undefined. The replay
// port leaves pool.rep to the server (a team competition's rep bout), so the
// board shows this device's pick until the server holds it.
function pendingRepPick(pending, side) {
  let name;
  for (const e of pending) if (e.kind === POOL_REP && e.side === side) name = e.name || "";
  return name;
}

// individualBoardOf: the board a display of the court is handed, from a
// tapBoardOf result for running match `m`: the board, with this device's
// pending rep picks when the representative is a team member (pool.rep taps
// replay as not allowed, so they are not in `moving`), and `unsent` while any
// tap the board shows is still waiting for the server (bc-dfol).
function individualBoardOf(m, board) {
  const pickA = pendingRepPick(board.pending, "a");
  const pickB = pendingRepPick(board.pending, "b");
  const match = m.repIsTeam
    ? { ...board.match, repPlayerA: pickA ?? (board.base.repPlayerA || ""), repPlayerB: pickB ?? (board.base.repPlayerB || "") }
    : board.match;
  const unsent = board.moving.length > 0 || (!!m.repIsTeam && (pickA !== undefined || pickB !== undefined));
  return { match, unsent };
}

// individualBoardFor: the individual editor's ONE board builder (bc-dfol,
// decision ship-disp-1 D2 (c)), used by its overlay effect and by the board
// the court bridge keeps past the editor (keepBoardOverlay), so the two can
// never differ. Null once a write leaving running or this court is queued (a
// finish, a decision, a send back or a court move): the board is no longer
// the match, and its running copy would show it running again on the display
// (stage 3 review 11, Y1; bc-dfol).
export function individualBoardFor(m) {
  if (runningExitQueued(m)) return null;
  return individualBoardOf(m, tapBoardOf(m));
}


// startedScore: the score a Start patch carried (a pre-match edit rides on
// it), which the board shows until the feed holds the start.
function startedScore(patch) {
  return {
    ipponsA: patch.ipponsA || [], ipponsB: patch.ipponsB || [],
    hansokuA: patch.hansokuA || 0, hansokuB: patch.hansokuB || 0,
    encho: patch.encho || null,
  };
}

export function ScoreEditorModal({ match, onClose, onSubmit: onSubmitProp, onSubmitAndNext: onSubmitAndNextProp, startsNext = true, onAfterDecision, started = false, prevMatch, nextMatch, onPrev, onNext, password, selfReport, teamMembers, variant = "modal", canClose = true, hostUnsavedRef = null, allowCourtForce = false, readOnly = false, headChip = null }) {
  // bc-strt: a match whose start has landed is RUNNING, even while the host's
  // list still says scheduled (it refetches a moment after each save). The
  // editors send a point only for a match they see as running, so a point
  // struck in that moment stayed on this board alone, and every other screen
  // showed 0-0 until the next save. `started` is the host's (the court
  // console's Up next card), part of the feed this editor follows. This
  // editor's own Start, and every other status write of its own, is the ONE
  // owner's (own_status.jsx through useOwnStatus, stage 5 review 4): an own
  // Start shows the match running with the score it carried until the feed
  // holds the start or the server turns it down, the refusal is said beside
  // the board, and a draft another device's change overtakes is kept with a
  // note (operator decision D1 (a)).
  const hostMatch = useMemo(
    () => (match.status === "scheduled" && started ? { ...match, status: "running" } : match),
    [match, started],
  );
  const own = useOwnStatus(hostMatch);
  const m = useMemo(
    () => (own.override ? { ...hostMatch, ...own.override, status: "running" } : hostMatch),
    [hostMatch, own.override],
  );
  // bc-mrgc: names the groups each write changes, against the match this
  // editor renders from (see useChangedGroups).
  // Against the FEED's copy, never the own Start's override: an adopt there
  // would agree with the draft the Start carried, and a retry after it was
  // turned down would name nothing of it (stage 5 review 5).
  const claimChanged = useChangedGroups(hostMatch);
  // Every write built through claim is watched: one that does not land
  // (refused, held or discarded) is forgotten, so the next build of the same
  // value names its groups again (stage 5 review 5).
  const onSubmit = onSubmitProp && ((patch, opts) => claimChanged.watch(onSubmitProp(patch, opts), patch));
  const onSubmitAndNext = onSubmitAndNextProp && ((patch) => claimChanged.watch(onSubmitAndNextProp(patch), patch));
  const isComplete = m.status === "completed";
  // Canonical team check (matches admin_pools.jsx and the lineup panel):
  // compKind OR a positive teamSize. A team competition created with only
  // teamSize set (compKind empty) must still route to TeamScoreEditorModal,
  // and pool-daihyosen rows (compMatches forces compKind="" AND teamSize=0)
  // correctly stay on the individual editor.
  const isTeam = m.compKind === "team" || m.teamSize > 0;
  const teamSize = m.teamSize || 5;
  // Engi competitions use flag-count scoring; dispatched to EngiScoreEditorModal.
  // Derived synchronously from m.compEngi (stamped at enrichment time by
  // compMatches / enrichPoolMatchWithComp / scoringMatch): eliminates the
  // async-fetch flash where the kendo editor briefly shows before switching
  // to the engi editor once the competition-config fetch lands.
  const isEngi = !!m.compEngi;

  // bc-evts stage 3 (S6): a RUNNING individual match is scored by tap events.
  // Every scoring control hands one to the outbox (API.recordTap) and the
  // board is the server's copy with this device's pending taps folded on
  // (tapBoardOf); nothing else is written while the match runs. A match that
  // is not running (pre-match, or a correction of a finished one) keeps its
  // edits local, sent by Start or Save as before.
  // Operator decision D1 (a): a draft this editor holds when ANOTHER device
  // moves the match to running is kept on screen (own.kept), with Save and
  // Discard, until the operator picks one: the editor stays a draft editor
  // over it meanwhile.
  const tapMode = m.status === "running" && !isTeam && !isEngi && !own.kept;
  const tapBoard = useTapBoard(m, tapMode);
  // The adopts of a match that is NOT running keep an unsaved local edit
  // until Start or Save sends it; a running match holds no local scoring edit
  // to keep (its taps are in the outbox and on the board).
  const keepUnsavedEdits = !tapMode;

  // The server's board (the seeds every local edit starts from and is
  // compared against), and the one the editor shows while running.
  const served = seedBoard(m);
  const shown = tapMode ? seedBoard(tapBoard.match) : null;
  const initialAPts = served.aPts;
  const initialBPts = served.bPts;
  const initialAFouls = served.aFouls;
  const initialBFouls = served.bFouls;
  const initialEnchoPeriods = served.encho;
  const [aPtsLocal, setAPts] = useState(initialAPts);
  const [bPtsLocal, setBPts] = useState(initialBPts);
  const [aFoulsLocal, setAFouls] = useState(initialAFouls);
  const [bFoulsLocal, setBFouls] = useState(initialBFouls);
  const [enchoLocal, setEnchoPeriodCount] = useState(initialEnchoPeriods);
  const aPts = tapMode ? shown.aPts : aPtsLocal;
  const bPts = tapMode ? shown.bPts : bPtsLocal;
  const aFouls = tapMode ? shown.aFouls : aFoulsLocal;
  const bFouls = tapMode ? shown.bFouls : bFoulsLocal;
  const enchoPeriodCount = tapMode ? shown.encho : enchoLocal;
  // The points group (the ippons and the outstanding fouls) as this editor holds it
  // against as the server does. An adopt that does not take the points agrees them
  // only while this is false (see the hantei adopt below).
  // While running, the points are edited by taps: they are this device's
  // only while a pending tap of the points group still moves the board.
  const pointsEdited = tapMode
    ? tapBoard.moving.some((e) => e.kind === IPPON_ADD || e.kind === IPPON_REMOVE || e.kind === FOUL_ADD || e.kind === FOUL_REMOVE)
    : !window.arraysEqual(aPts, initialAPts) ||
      !window.arraysEqual(bPts, initialBPts) ||
      aFouls !== initialAFouls ||
      bFouls !== initialBFouls;
  // The verdict the SERVER holds right now. A match has ONE result and every
  // surface asking for it must show the same one, and this editor is such a
  // surface: while it is open, the viewer card, the bracket, the TV board and
  // the Excel export are all already showing whatever this says.
  const hanteiRecorded = !!m.decidedByHantei;
  // FIK Art. 7-5 / 29-6: an encho match that remains tied is decided by
  // referee hantei. Persisting this on MatchResult so the UI / Excel can
  // mark it distinctly (vs an ippon-derived win).
  const [decidedByHantei, setDecidedByHantei] = useState(hanteiRecorded);
  // ADOPT a verdict recorded on another device, so this editor cannot sit
  // showing "Decide by hantei…" while every other surface shows the Ht. The
  // policy (unconditional, because keying on the VALUE already leaves a local
  // arm or cancel standing) lives in useAdoptFromServer; see that comment. It
  // touches the verdict only: aPts/bPts and the fouls are untouched, so an edit
  // in progress survives.
  //
  // The alternative — freeze at mount and stay silent about what you never saw
  // — trades the erase for a divergence, and a result that reads differently
  // depending on which screen you look at is the worse failure. Adopting means
  // an explicit `false` below is always the operator ruling on something in
  // front of them.
  // bc-htsd: the side picked for the verdict is adopted with it, keyed on the
  // two VALUES (never on m), so a local pick stands until the server changes.
  const recordedHtKey = hanteiRecorded ? hanteiWinnerKey(m) : "";
  const [hanteiPick, setHanteiPick] = useState(recordedHtKey);
  useAdoptFromServer({
    signature: JSON.stringify([hanteiRecorded, recordedHtKey]),
    apply: () => {
      setDecidedByHantei(hanteiRecorded);
      setHanteiPick(recordedHtKey);
      // The verdict rides in the ippons (the Ht mark on the winner's side) and in the
      // result (the winner), so adopting it is agreeing with both groups: cancelling
      // it here must then be named, and the points are not re-sent as they stood. The
      // adopt takes the verdict and not the points, so it agrees the points only while
      // the editor holds the server's: with a point of ours still being saved, agreeing
      // would put both baselines on a scoreline without it, and taking it back after
      // its save landed would read as unchanged.
      if (!pointsEdited) claimChanged.agree(GROUP_POINTS);
      claimChanged.agree(GROUP_RESULT);
    },
  });
  // Which side ("a"/"b"/"") holds a RECORDED hantei verdict, for the display
  // chip in the slot grid. Gated on the SERVER's verdict — not the local armed
  // state: arming a hantei on a reopened match must not resolve the stale
  // m.winner and pre-mark the previous winner before the operator has picked a
  // side. Empty when the winner is unattributable (same-name pair: mirror the
  // scoreboard, mark neither).
  // The tie gate is applied at the render site against the CURRENT pts.
  const [submitting, setSubmitting] = useState(false);
  // F5: pending-write state: set when a terminal submit resolves { queued:true }
  // (offline / transient failure). While pending the modal stays open and shows a
  // sticky "Not sent yet" banner (queuedNotice: it holds the queued answer, which
  // says whether the browser could store the write; `true` when only known to be
  // pending). Cleared when the queue drains for this match
  // (subscribeSyncStatus + hasPendingTerminalWrite). pendingFn holds the last
  // terminal submit closure so "Retry now" can re-invoke it directly.
  const [pendingWrite, setPendingWrite] = useState(false);
  const [pendingFn, setPendingFn] = useState(null);
  // F5: set when a queued terminal write is PERMANENTLY rejected (non-retryable
  // 4xx on retry): the write never landed, so we must show an explicit "not
  // saved" failure state rather than let the pending banner clear to "saved".
  const [writeFailed, setWriteFailed] = useState(null); // { reason, advice? } | null
  // Naginata competitions add an extra "S" (Sune) ippon button.
  // Fetched from the competition config on open.
  const [isNaginata, setIsNaginata] = useState(false);
  // T093–T098: decision (kiken/fusenpai) prompt state. promptKind is
  // "" | "kiken-voluntary" | "kiken-injury" | "fusenpai"; when non-empty the inline prompt replaces the
  // bottom controls.
  const [decisionPromptKind, setDecisionPromptKind] = useState("");
  const [decisionSubmitting, setDecisionSubmitting] = useState(false);
  const [decisionErr, setDecisionErr] = useState("");
  // Audit reason collected when correcting a completed match. correctionPrompt
  // is the open ReasonPrompt (null when closed); correctionReason carries the
  // confirmed string. The prompt confirms the one correction write,
  // buildPatch("completed") (a hantei verdict included, bc-htsd).
  const [correctionReason, setCorrectionReason] = useState("");
  const [correctionPrompt, setCorrectionPrompt] = useState(null);
  const askCorrectionReason = () => setCorrectionPrompt(true);
  // mp-62vr: for a team daihyosen/tiebreaker rep bout the sides are TEAM names;
  // the operator picks which player each team fields from its roster. repPlayerA
  // = Aka (sideA), repPlayerB = Shiro (sideB). Only rendered when m.repIsTeam.
  const [repPlayerA, setRepPlayerA] = useState(m.repPlayerA || "");
  const [repPlayerB, setRepPlayerB] = useState(m.repPlayerB || "");
  // The two picks are ONE change group (GROUP_REP), and claim.agree moves both
  // baselines to the server's value, so a side's adopt agrees the group only when BOTH
  // sides then hold what the server holds: a pick of ours still being saved on the
  // other side must stay a change, or its save landing would make putting it back look
  // unchanged and the server would keep the other value. `repAfterRef` is each side's
  // pick as this commit's adopts leave it: the render's own picks (refreshed by the
  // effect below, which runs before the adopts), then the served pick of each side
  // whose adopt has run, so the second adopt of one update sees the first.
  const repAfterRef = useRef({ a: "", b: "" });
  useEffect(() => { repAfterRef.current = { a: repPlayerA, b: repPlayerB }; });
  const adoptRepPick = (side, served) => {
    repAfterRef.current[side] = served;
    if (!repPickHeld(repAfterRef.current.a, m.repPlayerA) && !repPickHeld(repAfterRef.current.b, m.repPlayerB)) claimChanged.agree(GROUP_REP);
  };
  // Follow a pick made on another device, same rule as every other channel.
  //
  // The narrow reading first, because it bounds what this is worth: an UNSET
  // dropdown was never the danger. repBlock rides every write, but the server
  // preserves these on empty (backfillMatchIdentity, engine/scoring.go), so an
  // editor that mounted before anyone picked sends "" and wipes nothing. What
  // it does NOT protect is a mount-time value that has since been CHANGED
  // elsewhere: "an explicit value in result always wins", so this editor would
  // put its stale name back. That is the case this closes.
  //
  // bc-evts stage 3: on a running match a pick is a pool.rep tap, shown from
  // the board (this device's pending pick, else the server's) and never held
  // against the server. The local picks are a match that is not running,
  // whose edits wait for Start or Save (keepUnsavedEdits): a pick made there
  // stands until then, one side at a time. An empty pick never counts as
  // unsaved: the server keeps a name over "", so it would read unsaved forever.
  useAdoptFromServer({
    signature: m.repPlayerA || "",
    apply: () => { setRepPlayerA(m.repPlayerA || ""); adoptRepPick("a", m.repPlayerA || ""); },
    keepLocalEdits: keepUnsavedEdits,
    isDirty: repPickHeld(repPlayerA, m.repPlayerA),
  });
  useAdoptFromServer({
    signature: m.repPlayerB || "",
    apply: () => { setRepPlayerB(m.repPlayerB || ""); adoptRepPick("b", m.repPlayerB || ""); },
    keepLocalEdits: keepUnsavedEdits,
    isDirty: repPickHeld(repPlayerB, m.repPlayerB),
  });
  const repShownA = tapMode ? (pendingRepPick(tapBoard.pending, "a") ?? (tapBoard.base.repPlayerA || "")) : repPlayerA;
  const repShownB = tapMode ? (pendingRepPick(tapBoard.pending, "b") ?? (tapBoard.base.repPlayerB || "")) : repPlayerB;
  // A pick from a picker: while running, a pool.rep tap; else a local pick.
  const changeRepPick = (side, name) => {
    if (tapMode) emitTap({ kind: POOL_REP, side, name });
    else (side === "a" ? setRepPlayerA : setRepPlayerB)(name);
  };
  // doSubmit's setSubmitting(false) in finally fires post-await; if the
  // parent unmounts the modal during the in-flight save (e.g.
  // AdminScoreEditor unmounts), gate the setState. handleDismiss
  // already no-ops UI dismissal while submitting=true, so this covers
  // only external/parent-driven unmount.
  const mountedRef = useRef(true);
  // isDirty, worked out further down, for the actions that ask before they
  // replace unsaved entries (R1: a reopen, a requeue, a decision).
  const unsavedRef = useRef(false);
  // What Discard entries does here (R1, stage 5 review 8): the draft goes at
  // once, a kept one through its owner as its own Discard does, so the
  // editor's own write is never followed by a note that another device
  // dropped it (set below, once the editor's setters exist).
  const discardUnsavedRef = useRef(() => {});
  const onDiscardUnsaved = () => discardUnsavedRef.current();
  useEffect(() => () => { mountedRef.current = false; }, []);

  // bc-mrgc: what a write applied only in part kept in the match's history.
  const keptInHistory = useKeptInHistoryNote();
  // bc-evts stage 3: a tap of this match the server did not apply (the quiet
  // note), and a tap refused because the server holds the match as not
  // running (the server's sentence, next to the board).
  const tapNote = useTapOutcomeNote(m.compId, m.id);
  // emitTap hands one event to the outbox, made against the board's base (the
  // match whose stamp floors the tap's). The public self-run sheet passes the
  // empty password. Nothing waits on it: the board shows the tap at once.
  const emitTap = (ev) => {
    tapNote.clear();
    window.API.recordTap(m.compId, m.id, makeEvent({ pos: 0, ...ev }), password, tapBoardOf(m).base);
  };

  useEffect(() => {
    if (!m.compId) return;
    let cancelled = false;
    window.API.fetchCompetitionDetails(m.compId).then(d => {
      if (!cancelled) {
        setIsNaginata(!!d?.config?.naginata);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [m.compId]);

  // T093/T094: shared decision-submit path for kiken & fusenpai.
  // - decisionBy is "shiro" or "aka" per the server contract.
  // - encho rides along when the operator has marked overtime so the server
  //   can attach the periodCount metadata to the resulting MatchResult.
  // - On success we close the modal (matching the Save button contract),
  //   unless the host provides onAfterDecision and this isn't a correction,
  //   in which case we advance to the next match instead (item 7). Kiken
  //   follows this exact rule too now (operator ruling 2026-09-26):
  //   recording a withdrawal changes only the match it was recorded on.
  // - Recording the withdrawal on the other side of a recorded one applies
  //   with no confirm: it changes only this match.
  // Shared factory (admin_scoring_shared.jsx): the individual + team modals had
  // byte-identical copies.
  // Item 7: a decision (fusenpai, kiken, or any future non-points decision)
  // routes through onAfterDecision when the host page provides it (and this
  // isn't a correction) so the court advances to the next match: mirroring
  // the Finish + Start Next flow. A hantei is committed by Finish (bc-htsd).
  // Built when a decision is submitted, from this render's values (the form
  // that submits it is this render's), so no ref is handed out during render.
  const submitDecision = (kind, opts) => makeSubmitDecision({
    match: m, enchoPeriodCount, password, mountedRef,
    // The server copy the board showed (m1): the score-events answer's when
    // the board took it.
    seenScoreVersion: tapMode ? tapBoard.base.scoreVersion : undefined,
    setDecisionSubmitting, setDecisionErr, setDecisionPromptKind,
    onClose, onAfterDecision, isComplete,
    // F5: thread pending-write handles so the factory can show the sticky banner
    // when the decision write is only queued (offline / transient failure).
    // The factory hands the retry closure over through a ref's `current`;
    // this editor keeps it in pendingFn, which "Retry now" renders from.
    setPendingWrite,
    pendingFnRef: { set current(fn) { setPendingFn(() => fn); } },
    unsaved: unsavedRef,
    onDiscard: onDiscardUnsaved,
    // On a running match the overtime is a tap, already the board's.
    serverEnchoPeriodCount: tapMode ? enchoPeriodCount : initialEnchoPeriods,
  })(kind, opts);
  // bc-tmfn: Clear withdrawal and reopen, the same door and component the team
  // editor uses (RecordedWithdrawal / useMatchReopen, admin_scoring_shared.jsx).
  // A plain correction here keeps a recorded withdrawal (it has no way to
  // state a decision). Removing one recorded by mistake is either Remove
  // withdrawal (below: one save, the match stays finished) or a reopen: the
  // match goes back to running with the letters the withdrawing side struck,
  // for a match that still has fighting left in it. On a reopen the editor
  // STAYS OPEN and follows the match to running in place, so
  // the operator scores the rest here, as the consequence text tells them,
  // and the ReopenFeedback in the footer can still show what else the reopen
  // reopened. Called unconditionally (rules of hooks: the team and engi
  // dispatch below returns after every hook).
  const recordedWithdrawal = withdrawalInForce(m);
  // bc-adna: forward allowCourtForce to useMatchReopen
  const reopenCtl = useMatchReopen({ match: m, password, isComplete, own, unsaved: unsavedRef, onDiscard: onDiscardUnsaved, allowCourtForce });
  // While that withdrawal is in force, the WINNER's side holds the default-win
  // maru, which is the ruling itself: Save correction keeps it whatever is
  // sent (engine keptWithdrawalScoreline) and only the withdrawing side's
  // letters are the operator's to correct. So the winner's slots are
  // read-only (lockedKey) and the decided state is the withdrawer's alone,
  // capped one short of a decided bout: a side with two points has won the
  // bout, so it cannot be the side that withdrew (and the server refuses the
  // 2-2 that two letters against two maru would make). "" when no withdrawal
  // is in force, or the ruling does not say who withdrew.
  //
  // Remove withdrawal (operator ruling 2026-10-03: a fix must leave the match
  // resolved) lifts all of that in THIS editor: the ruling is no longer kept,
  // so both sides take ordinary entry and Save correction sends the real
  // result with clearWithdrawal, which replaces the ruling on the server.
  // Nothing is sent until then. recordedLockedKey is the SERVER's ruling and
  // is what the re-seed below watches; lockedKey is what the board obeys.
  // The removal itself, and when it ends, is useWithdrawalRemoval's: Remove
  // takes the winner's default-win maru off (struckIppons keeps whatever
  // either side actually struck, the withdrawer's letters included) and the
  // board takes ordinary entry; Undo, or the ruling moving under a pending
  // removal, puts the recorded result back, ruling, maru and locks alike.
  const {
    removing: removingWithdrawal, rulingShown, removal: withdrawalRemoval,
    patchBlock: clearWithdrawalBlock,
  } = useWithdrawalRemoval({
    match: m,
    enabled: true,
    held: pendingWrite,
    onRemove: () => { setAPts((p) => struckIppons(p)); setBPts((p) => struckIppons(p)); },
    // The recorded verdict comes back too: a hantei armed during the removal
    // would otherwise outlive the tie it was armed on (the circles return,
    // the hantei row and its Cancel go, and every control stays disabled).
    onUndo: () => { applyServerScore(); setDecidedByHantei(hanteiRecorded); setHanteiPick(recordedHtKey); },
  });
  const recordedWithdrawnKey = recordedWithdrawal ? withdrawnKeyOf(m) : "";
  const recordedLockedKey = recordedWithdrawnKey === "a" ? "b" : recordedWithdrawnKey === "b" ? "a" : "";
  const withdrawnKey = rulingShown ? recordedWithdrawnKey : "";
  const lockedKey = rulingShown ? recordedLockedKey : "";
  const sideCap = (side) => (side === lockedKey ? 0 : lockedKey ? MAX_IPPONS_PER_SIDE - 1 : MAX_IPPONS_PER_SIDE);

  // Hansoku Hs are now physically present in the opponent's pts array
  // (folded in at the 2-foul boundary by applyFoulIncrement). The counter
  // is "outstanding fouls": no derived addends needed.
  // Counted through the shared realIppons filter (drops empties AND the "•"
  // placeholder): the raw score.ippons seed path can inject either, and no
  // entry path ever adds "" as a point, so every consumer of these totals -
  // the hantei gates, winner derivation, buildPatch - reads the same rule as
  // the scoreboard's hanteiTied.
  const aTotal = realIppons(aPts).length;
  const bTotal = realIppons(bPts).length;

  // bc-dtip: a bouncing thumb recorded M M from one tap. The ippon BUTTONS
  // ignore a repeat pointer tap on the same side within TAP_BOUNCE_MS (two
  // real ippon calls can never arrive that close); the guard sits at the
  // button, not in addPt, so the keyboard shortcuts stay direct. Keyed by
  // side: a bounce can land on the same side's neighbouring letter, while the
  // other side's button is a different action.
  const ipponTapRef = useRef(null);
  const tapIppon = (ev, side, letter) => {
    if (!acceptTap(ipponTapRef, ev, side)) return;
    // A tapped point exits draw mode first, as a point key does: a point kept
    // under the draw would be dropped by buildPatch, which saves a hikiwake.
    if (isDrawToggled) setIsDrawToggled(false);
    addPt(side, letter);
  };
  const addPt = (side, letter) => {
    // No-op when the side is already at the 2-ippon max: nothing is sent for a
    // tap that changes nothing.
    // sideCap: 2 normally; under a recorded withdrawal 0 for the winner's
    // read-only maru and 1 for the withdrawer (see lockedKey above). The
    // keyboard path reaches here without the render's disabled buttons.
    const cap = sideCap(side);
    if (tapMode) {
      // The cap is the board's, read afresh (the outbox's pending taps, not
      // this render's), so two calls before a re-render cannot pass it twice.
      const fresh = seedBoard(tapBoardOf(m).match);
      if ((side === "a" ? fresh.aPts : fresh.bPts).length >= cap) return;
      emitTap({ kind: IPPON_ADD, side, letter });
      return;
    }
    const cur = side === "a" ? aPts : bPts;
    if (cur.length >= cap) return; // fast no-op path: a tap that changes nothing
    // The functional updater re-checks the cap against the AUTHORITATIVE current
    // state (p), not the render-closure cur: so the 2-ippon invariant holds even
    // if addPt is called twice before a re-render (React batching / rapid taps).
    if (side === "a") setAPts((p) => p.length < cap ? [...p, letter] : p);
    else setBPts((p) => p.length < cap ? [...p, letter] : p);
  };
  const removePt = (side, idx) => {
    // Mirror of addPt's no-op guard above, for the same reason. An UNFILLED slot
    // is still an ENABLED button -- the grid disables only on decidedByHantei, and the
    // slot's own aria-label announces it as "empty" -- so a stray tap there
    // must send nothing (it once sent a whole running write stamped NOW, which
    // could beat another device's older queued result).
    const cur = side === "a" ? aPts : bPts;
    if (cur[idx] === undefined) return; // fast no-op path: a tap that changes nothing
    if (side === lockedKey) return; // the recorded decision's maru is not the operator's to remove
    if (tapMode) {
      // ippon.remove names the mark by its id; a mark the board holds no id
      // for cannot be named, so the tap sends nothing, and a maru (a
      // decision's) is never removable.
      const board = tapBoardOf(m).match;
      const letterAt = seedBoard(board)[side === "a" ? "aPts" : "bPts"][idx];
      const target = shownMarkIds(board, side)[idx];
      if (!target || letterAt === "○") return;
      clearTap(ipponTapRef, side);
      emitTap({ kind: IPPON_REMOVE, side, target });
      return;
    }
    // Taking a mark back off, then tapping the right letter, is never a bounce.
    clearTap(ipponTapRef, side);
    if (side === "a") setAPts((p) => p.filter((_, i) => i !== idx));
    else setBPts((p) => p.filter((_, i) => i !== idx));
  };

  // FR-033: when the operator has marked overtime, attach the encho block
  // to non-"reset" patches. periodCount=0 means "no overtime"; emitting the
  // field as undefined keeps the wire payload clean (omitempty server-side).
  const enchoBlock = () => enchoPeriodCount > 0 ? { encho: { periodCount: enchoPeriodCount } } : {};
  // An operator change to the overtime count: the value (a number, or the
  // updater EnchoControl's stepper hands over). While running it is one
  // encho.add or encho.remove tap per period it moves. The count adopted from
  // the server does not come through here.
  const changeEnchoPeriodCount = (v) => {
    if (!tapMode) { setEnchoPeriodCount(v); return; }
    const cur = seedBoard(tapBoardOf(m).match).encho;
    const next = Math.max(0, typeof v === "function" ? v(cur) : Number(v) || 0);
    for (let i = cur; i < next; i++) emitTap({ kind: ENCHO_ADD });
    for (let i = cur; i > next; i--) emitTap({ kind: ENCHO_REMOVE });
  };
  // The draw toggle (decideDrawToggle's answer): a local result in every
  // mode, sent by Finish (D7). Entering it at 0-0 clears no tap.
  const applyDrawToggle = (r) => {
    if (r.action === "cancel") setIsDrawToggled(false);
    else if (r.action === "enter") {
      setIsDrawToggled(true);
      if (!tapMode) { setAPts([]); setBPts([]); }
    }
  };
  // decidedByHantei rides only a completed buildPatch with a picked side
  // (bc-htsd). A re-edit without hantei armed
  // explicitly clears the flag (sends false) when the match was previously
  // hantei-decided, so a re-edit via the normal flow removes the stale Ht
  // marker rather than preserving it on the server.
  //
  // "The server holds a verdict and this editor is showing none" — which, given
  // the adopt effect above, means the operator pressed Cancel on a verdict that
  // was on screen. An explicit false is an authoritative "there is no verdict",
  // and that is exactly who should be allowed to say it. There is no
  // mounted-before-the-verdict blind spot to guard any more: the editor adopts
  // what the server holds, so it can never rule on something it did not show.
  const hanteiClear = hanteiRecorded && !decidedByHantei ? { decidedByHantei: false } : {};

  // mp-62vr: carry the rep-player names on every write for a team rep bout so
  // the per-court display can show who fought. backfillMatchIdentity preserves
  // them on empty server-side, so an unset dropdown won't wipe a prior pick.
  const repBlock = m.repIsTeam ? { repPlayerA: repShownA, repPlayerB: repShownB } : {};

  // bc-mrgc: every patch this editor hands its host names the groups it
  // changes (useChangedGroups), and `extra` (a correction reason given at
  // the prompt) is part of the write those groups are worked out from.
  // `seenScoreVersion` (request-only, never sent): the server copy the board
  // showed, the score-events answer's when the board took it (tapBoardOf), so
  // the write's basis claims what this screen showed and nothing more (m1).
  const boardSeen = tapMode ? { seenScoreVersion: Number(tapBoard.base.scoreVersion) || 0 } : {};
  const buildPatch = (targetStatus, extra) => claimChanged({ ...buildPatchFields(targetStatus), ...boardSeen, ...extra });
  const buildPatchFields = (targetStatus) => {
    const fouls = { a: aFouls, b: bFouls };
    if (targetStatus === "scheduled") return { winner: null, status: "scheduled", score: null, ipponsA: [], ipponsB: [], hansokuA: 0, hansokuB: 0, ...hanteiClear, ...repBlock };
    if (targetStatus === "running") return {
      status: "running", winner: null,
      ipponsA: realIppons(aPts), ipponsB: realIppons(bPts),
      hansokuA: aFouls, hansokuB: bFouls,
      score: { type: "ippon", winnerPts: aTotal, loserPts: bTotal, ippons: aPts, fouls, live: true, corrected: isComplete },
      ...enchoBlock(), ...hanteiClear, ...repBlock,
    };
    const correctionBlock = isComplete && correctionReason ? { correctionReason } : {};
    // What every completed shape below ends with, built once so a new shape
    // cannot leave part of it out. clearWithdrawalBlock rides only here: the
    // running and scheduled shapes never carry it (the server reads it on a
    // completed correction alone).
    const completedTail = { ...enchoBlock(), ...hanteiClear, ...correctionBlock, ...clearWithdrawalBlock, ...repBlock };
    // bc-htsd: a hantei verdict is committed by Finish, never by the side
    // buttons (which only pick). Only a completed target carries the flag, so
    // the running (Start) body never does. The entered ippons stay (a 1-1
    // score stays visible beside the Ht mark).
    if (decidedByHantei && hanteiPick) {
      return {
        winner: hanteiPick === "a" ? m.sideA : m.sideB,
        ipponsA: realIppons(aPts).slice(0, MAX_IPPONS_PER_SIDE),
        ipponsB: realIppons(bPts).slice(0, MAX_IPPONS_PER_SIDE),
        hansokuA: aFouls, hansokuB: bFouls, status: "completed",
        ...completedTail, decidedByHantei: true,
      };
    }
    if (isDrawToggled) return { winner: null, ipponsA: [], ipponsB: [], hansokuA: aFouls, hansokuB: bFouls, status: "completed", score: { type: "hikiwake", winnerPts: 0, loserPts: 0, fouls, corrected: isComplete }, ...completedTail };
    // ippon. Hansoku Hs are already physically present in the pts arrays
    // (folded in by applyFoulIncrement at the 2-foul boundary), so no
    // additional H fold is needed here.
    const aLetters = realIppons(aPts);
    const bLetters = realIppons(bPts);
    const aFinal = aLetters.slice(0, MAX_IPPONS_PER_SIDE);
    const bFinal = bLetters.slice(0, MAX_IPPONS_PER_SIDE);
    const winnerSide = aFinal.length > bFinal.length ? "a" : bFinal.length > aFinal.length ? "b" : null;
    if (!winnerSide) return { winner: null, ipponsA: aFinal, ipponsB: bFinal, hansokuA: aFouls, hansokuB: bFouls, status: "completed", score: { type: "hikiwake", winnerPts: 0, loserPts: 0, fouls, corrected: isComplete }, ...completedTail };
    const winner = winnerSide === "a" ? m.sideA : m.sideB;
    const ippons = winnerSide === "a" ? aFinal : bFinal;
    return { winner, ipponsA: aFinal, ipponsB: bFinal, hansokuA: aFouls, hansokuB: bFouls, status: "completed", score: { type: "ippon", winnerPts: ippons.length, loserPts: (winnerSide === "a" ? bFinal : aFinal).length, ippons, fouls, corrected: isComplete }, ...completedTail };
  };
  // The Finish guard (see below), declared ahead of doSubmit, which disarms it.
  const { armed: finishArmed, setArmed: setFinishArmed, confirm: confirmFinish } = useArmedConfirm();
  const doSubmit = async (fn) => {
    setSubmitting(true);
    // Clear any prior pending/failed state when the operator explicitly retries.
    if (mountedRef.current) { setPendingWrite(false); setWriteFailed(null); }
    let res;
    try {
      res = await fn();
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
    keptInHistory.noteFromWrite(res);
    // A refused write disarms Finish (writeWasRefused): left armed, one tap
    // re-sent the write just refused. A queued one stays armed.
    if (writeWasRefused(res) && mountedRef.current) setFinishArmed(false);
    // F5: if the terminal write was only queued (offline / transient), do NOT
    // close or advance. Instead enter pending-write mode: show the sticky banner
    // and remember the submit closure so "Retry now" can re-invoke it. Only a
    // queued write is worth re-sending (writeRetryable).
    if (writeRetryable(res)) {
      if (mountedRef.current) {
        setPendingWrite(res);
        setPendingFn(() => fn);
      }
    }
    return res;
  };

  // F5 (re-open hydration): if a terminal write for THIS match is still queued
  // (operator finished offline, closed the editor, then reopened before the
  // queue drained), surface the pending banner on mount. The submit closure
  // can't be recovered from the serialized queue, so "Retry now" stays disabled
  // until the operator re-submits; the queue keeps auto-retrying meanwhile.
  useEffect(() => {
    if (!m.compId || !m.id) return;
    if (window.API && typeof window.API.hasPendingTerminalWrite === 'function'
        && window.API.hasPendingTerminalWrite(m.compId, m.id)) {
      setPendingWrite(true);
    }
  }, [m.compId, m.id]);

  // F5: the pending-write banner goes once this device holds no write for the
  // match: landed, or discarded here or from the topbar's list.
  // bc-cse (operator ruling 2026-10-05): a discarded held write disarms the
  // two-tap commit too, so a discarded result is not one tap from being sent
  // again. The same function serves the editor's own Discard and the hook's
  // edge for a discard made elsewhere.
  const dropHeldWrite = () => {
    setPendingWrite(false);
    setPendingFn(null);
    setFinishArmed(false);
  };
  useClearPendingWhenNothingHeld(m.compId, m.id, pendingWrite, dropHeldWrite);

  // F5: surface a PERMANENT terminal-write failure (non-retryable 4xx on a queued
  // retry) as an explicit "not saved" state: otherwise the write is silently
  // dropped and the pending banner clears to look saved. Guarded like above.
  useEffect(() => {
    if (!m.compId || !m.id) return;
    if (typeof window.subscribeTerminalWriteFailed !== 'function') return;
    const unsub = window.subscribeTerminalWriteFailed((info) => {
      if (!mountedRef.current) return;
      if (!info || info.compID !== m.compId || info.matchID !== m.id) return;
      setWriteFailed(terminalFailureBanner(info));
      setPendingWrite(false); // the queued write is gone: it failed, not pending
      // DISARM the finish confirmation. The submit that just failed left the
      // button in its "Tap again to finish" state, so the operator was one tap
      // from re-sending -- which for a superseded write is the one thing the
      // banner tells them not to do, and which would WIN, because a re-submit
      // carries a fresh stamp and beats the newer result it overwrites.
      // Re-arming has to be deliberate.
      setFinishArmed(false);
      // Taken: this editor, mounted on the match, shows the refusal in its
      // not-saved banner, so the outbox raises no alert saying it again.
      return true;
    });
    return unsub;
  }, [m.compId, m.id, setFinishArmed]);

  // Draw detection: check both the score.type (when present) and the
  // top-level decision string. Either being "hikiwake" means draw.
  const initialIsDrawToggled = window.isHikiwake(m.score?.type) || window.isHikiwake(m.decision);
  const [isDrawToggled, setIsDrawToggled] = useState(initialIsDrawToggled);

  // RE-SEED the whole scoring state when the stored result moves and the
  // operator has nothing unsaved — the score half of the same rule the verdict
  // adopt effect implements. Every ippon slot, foul counter and overtime count
  // above is local state seeded at MOUNT, so without this an editor left open
  // kept showing the scoreline it opened with while the list behind it, the
  // viewer, the board and the export all moved on. A verdict adopted onto a
  // stale scoreline is worse than either alone: the Ht lands in the slot the
  // OLD score left free, so the editor showed `Ht` at 0-0 against a stored 1-1.
  //
  // Keyed on a signature of the SERVER's result, so it fires when that changes
  // and not on every SSE re-render. The keep-local-edits policy and the
  // previous-render dirty read both live in useAdoptFromServer now; the call
  // site is below isDirty, which is what it needs.
  //
  // Be precise about what happens if they then save over a newer result.
  // The server's merge (bc-mrgc, engine.mergeMatchWrite) covers EVERY match,
  // pool and knockout alike: a change stamped older than the stored change to
  // the same thing is not applied but kept in the match's history, so an
  // editor that sat through an outage cannot bury a result recorded
  // meanwhile. That is a floor, not a resolution protocol. Concurrent editors
  // still order by stamp per group, and a lower Rev from the SAME session is
  // held in the history as an older revision of that board.
  //
  // So this re-seed is still doing the load-bearing work: it removes the
  // ARTIFICIAL conflicts, where an editor holding a mount-time snapshot wrote
  // back state it was never showing. What remains is a genuine disagreement
  // between two people who both typed something, which is theirs to resolve.
  // The signature is the tuple the effect WRITES, not the `m` fields it reads.
  // Those two lists had already drifted apart: `m.status` fed no setter (so a
  // status-only broadcast triggered a no-op re-seed), while the bracket-match
  // fallbacks `m.ipponsA`/`m.ipponsB`, `m.score.ippons`,
  // `m.score.fouls` and `m.winner?.id` all feed one and were absent — so a
  // bracket match whose score moved elsewhere did not re-seed at all. Keying on
  // the seeds themselves cannot drift: whatever the derivation above starts
  // reading is automatically part of the key.
  const serverScoreSig = JSON.stringify([
    initialAPts, initialBPts, initialAFouls, initialBFouls,
    initialEnchoPeriods, initialIsDrawToggled,
  ]);
  const applyServerScore = () => {
    setAPts(initialAPts);
    setBPts(initialBPts);
    setAFouls(initialAFouls);
    setBFouls(initialBFouls);
    setEnchoPeriodCount(initialEnchoPeriods);
    setIsDrawToggled(initialIsDrawToggled);
    // The scoreline, the overtime count and the draw (the result's hikiwake) are taken
    // from the server together, so the editor agrees with all three groups.
    claimChanged.agree(GROUP_POINTS);
    claimChanged.agree(GROUP_ENCHO);
    claimChanged.agree(GROUP_RESULT);
  };

  // Arranged as [left, right]: left is always SHIRO (White), right is always AKA (Red).
  // onIncrement applies the FIK 2-foul auto-award rule via applyFoulIncrement:
  // every 2nd foul on this side discharges into a hansoku ippon ("H") for
  // the OPPONENT and resets this side's counter to 0.
  // slotButtons: one side's two ippon slots. Display parity with the shared
  // scoreboard and the team editor: a RECORDED hantei shows Ht in the winner's
  // free slot via the same hanteiSlot the team editor uses (delegating to
  // resultSlot, the one owner of which-slot). Gated on the LIVE decidedByHantei
  // too, so cancelling the recorded verdict clears the chip with it, and on the
  // shared tie rule (aTotal/bTotal count through realIppons, like the
  // scoreboard's hanteiTied): a drifted decidedByHantei on an untied line
  // shows letters plainly here too. Display only: the slots are disabled while
  // the hantei stands.
  const slotButtons = (s) => {
    // resultSlot gets the SAME array the render loop below indexes. Passing a
    // filtered view instead desynchronises them: on pts ["•","M"] the filter
    // yields ["M"] → slot 1, and cell 1 then renders "Ht" OVER the recorded
    // men. pts is kept clean at the seed instead (seedAPts/seedBPts run both
    // the primary cells AND the score.ippons fallback through realIppons), so
    // raw and filtered agree here and the mark lands in a genuinely free cell.
    const htSlot = hanteiSlot(
      decidedByHantei && hanteiTied(aPts, bPts) && hanteiPick === s.key, s.pts);
    // sideSlotOrder: the same visual mirror the read-only scoreboard and the
    // team editor apply, so DOM order is visual order and no CSS mirror is
    // needed here any more (result_slot.jsx owns the rule).
    // The winner's slots while a recorded withdrawal is in force: the maru
    // shows, read-only (see lockedKey).
    const locked = s.key === lockedKey;
    // bc-cse: names the recorded decision -- "default win" does not exist
    // in kendo and must never appear here (operator ruling 2026-10-04).
    const decisionNoun = decisionWord(m.decision) || "decision";
    return sideSlotOrder(s.color).map((i, ordinal) => {
      const isHt = htSlot === i;
      // The spoken ordinal counts in READING order (ordinal), not by the
      // array index (i). Those differ on Aka, whose slots are mirrored:
      // labelling by index made Aka announce "slot 2" then "slot 1" while
      // Shiro announced "slot 1" then "slot 2", so the two sides counted
      // opposite ways through the same control. `i` stays the identity for
      // key/removePt, and "slot 0 = outer" remains the convention in code
      // comments and tests -- this is the user-facing number only.
      return (
        <button
          key={i}
          className={`sb-slot ${(isHt || s.pts[i]) ? "sb-slot--filled" : ""}`}
          onClick={() => removePt(s.key, i)}
          disabled={decidedByHantei || locked}
          title={locked ? `${decisionNoun.charAt(0).toUpperCase()}${decisionNoun.slice(1)} recorded` : decidedByHantei ? (hanteiRecorded ? "Locked: hantei already recorded" : "Hantei armed: choose a winner above, or cancel") : "Click to remove"}
          aria-label={`${sideColorName(s.color)} slot ${ordinal + 1}: ${isHt ? "Ht" : (s.pts[i] ? (locked ? `${s.pts[i]}, ${decisionNoun}` : `remove ${s.pts[i]}`) : "empty")}`}
        >
          {isHt ? "Ht" : (s.pts[i] || "\u00b7")}
        </button>
      );
    });
  };

  // A foul counter set to `v` (its − button): while running, one foul.remove
  // tap per foul it takes off; otherwise the local count.
  const changeFouls = (side, v) => {
    if (!tapMode) { (side === "a" ? setAFouls : setBFouls)(v); return; }
    const fresh = seedBoard(tapBoardOf(m).match);
    for (let i = side === "a" ? fresh.aFouls : fresh.bFouls; i > v; i--) emitTap({ kind: FOUL_REMOVE, side });
  };
  const sides = [
    {
      key: "b", name: m.sideB?.name, dojo: m.sideB?.dojo, number: m.sideB?.number, pts: bPts, fouls: bFouls,
      setFouls: (v) => changeFouls("b", v),
      onIncrement: () => {
        if (tapMode) { emitTap({ kind: FOUL_ADD, side: "b" }); return; }
        const r = applyFoulIncrement(bFouls, aPts, bPts);
        setBFouls(r.fouls);
        setAPts(r.opponentPts);
      },
      color: "shiro",
    },
    {
      key: "a", name: m.sideA?.name, dojo: m.sideA?.dojo, number: m.sideA?.number, pts: aPts, fouls: aFouls,
      setFouls: (v) => changeFouls("a", v),
      onIncrement: () => {
        if (tapMode) { emitTap({ kind: FOUL_ADD, side: "a" }); return; }
        const r = applyFoulIncrement(aFouls, bPts, aPts);
        setAFouls(r.fouls);
        setBPts(r.opponentPts);
      },
      color: "aka",
    },
  ];

  // Bout is decided once either side reaches 2 ippons: disable add-ippon
  // buttons on BOTH sides (mirrors validateIppons on the server). Under a
  // recorded withdrawal the winner's maru does not count: only the
  // withdrawer's letters are editable, up to their cap (sideCap, lockedKey).
  const withdrawerPts = lockedKey === "a" ? bPts : lockedKey === "b" ? aPts : null;
  const boutDecided = withdrawerPts
    ? withdrawerPts.length >= sideCap(withdrawnKey)
    : isBoutDecided(aPts, bPts);
  // Marks a tap can clear: under a recorded withdrawal, the withdrawer's only.
  const clearableMarks = withdrawerPts ? realIppons(withdrawerPts).length : aTotal + bTotal;

  // While hantei is armed the SHIRO / AKA buttons only PICK a side and
  // Finish/Enter commit it (canFinish needs the pick); the scoring grid is
  // locked so the patch can't mark an ippon-decided match as hantei-decided.
  // A knockout match can't end in a draw (it's decided by encho then hantei),
  // so the hikiwake toggle is suppressed in the bracket phase: m.phase ===
  // "bracket" is the in-modal KO signal (see TeamScoreEditorModal).
  const isKnockoutPhase = m.phase === "bracket";
  // A league tie-breaker (-TB-) or daihyosen (-DH-) bout is decided the same
  // way: a drawn one decides nothing, so it needs a winner (encho, then
  // hantei). A mixed competition's pool tie-breaker is NOT included here (it
  // can still be saved drawn); compFormat is stamped by every host that opens
  // the editor on such a bout (enrichPoolMatchWithComp).
  const isLeagueSupplementary = m.compFormat === "league" && isSupplementaryBout(m.id);
  const needsWinner = isKnockoutPhase || isLeagueSupplementary;
  // bc-rawm: a tied individual knockout bout (0 encho periods or several,
  // 1-1 or any other equal score) has no winner, and the server refuses it
  // outright -- validateBracketCompletion runs on a Finish AND on a later
  // Save correction alike -- so this must block BOTH, not just the first
  // Finish. That is why isComplete is always passed false below, unlike the
  // team editor's own isKoTieBlocked call: a team tie is broken by an
  // appended daihyosen bout, so a COMPLETED team encounter never carries a
  // null teamWinner and isKoTieBlocked's isComplete exemption is safe there;
  // an individual bout has no daihyosen, so the identical tie can recur
  // under a correction (the operator removes a point and the score is tied
  // again) and must stay blocked there too. A recorded withdrawal
  // (lockedKey) already has a winner regardless of the scoreline, so it is
  // exempt from the tie check, exactly as hantei is (decidedByHantei already
  // disables Finish below; guarded out of koTieBlocked too so the button's
  // label/title do not claim "needs a winner" while the hantei picker, the
  // actual remedy, is on screen).
  const individualWinner = lockedKey || (aTotal === bTotal ? null : (aTotal > bTotal ? "a" : "b"));
  // bc-cse: hasPointsOrDraw gates koTieBlocked too, not just canFinish -- at
  // a pristine 0-0 (or a still-SCHEDULED match, which reads 0-0 the same
  // way) aTotal===bTotal is true by construction, so without this the
  // button read "Needs a winner" on every knockout bout before anything was
  // struck, including a scheduled barred match nobody has opened yet. The
  // button was already disabled there via canFinish; only the WORDING was
  // wrong, claiming a tie that never happened.
  const hasPointsOrDraw = isDrawToggled || aTotal > 0 || bTotal > 0;
  const koTieBlocked = !decidedByHantei && m.status !== "scheduled" && hasPointsOrDraw &&
    isKoTieBlocked({ isKnockoutPhase: needsWinner, teamWinner: individualWinner, isComplete: false });
  // A participant on the public self-run page cannot record a hantei (see the
  // decision place below), so it points them at the organizer instead.
  const KO_TIE_REASON = selfReport
    ? "Needs a winner: fight encho, then ask the organizer for a hantei if still tied."
    : "Needs a winner: fight encho, then record hantei if still tied.";
  const hanteiWay = selfReport ? "ask the organizer for a hantei" : "decide by hantei";
  const DRAW_BLOCKED_REASON = isLeagueSupplementary
    ? `A tie-breaker needs a winner: fight encho, then ${hanteiWay}`
    : `Knockout matches can't draw: fight encho, then ${hanteiWay}`;
  // bc-htsd: hantei is valid at 0-0, so the picked side stands in for points.
  // It needs the tied scoreline the hantei row is shown on: a recorded hantei
  // on an untied line (legacy data) cannot be finished, as before.
  // A kept draft (D1) is saved or discarded first: no finish over it.
  const canFinish = !own.kept && (decidedByHantei ? (!!hanteiPick && aTotal === bTotal) : (!koTieBlocked && hasPointsOrDraw));
  // Why Finish is off while hantei is armed: no winner picked yet, or a
  // recorded hantei on an untied scoreline (legacy data). Shown under the
  // hantei row, since a title never shows on a touchscreen.
  const hanteiFinishBlock = !decidedByHantei ? "" : !hanteiPick
    ? "Pick the hantei winner, then finish."
    : aTotal !== bTotal ? "Hantei needs a tied score: cancel hantei, then correct the score." : "";

  // Finish guard (see TeamScoreEditorModal): one tap ARMS the button — its label
  // becomes an explicit "Tap again to finish" INSTRUCTION (not a verdict), so the
  // two-tap requirement is stated rather than inferred from a colour flip — and a
  // second tap commits. Disarms on any score change so a stale result can't be
  // confirmed. Keyboard Enter stays direct (deliberate, not an accidental tablet
  // brush). The result itself is verified from the score slots above, not the
  // button; a lossy "SHIRO WIN 1–0" caption is not a check.
  // bc-dtfn: the arm-then-confirm guard with a dwell, so the bounce of the
  // arming tap cannot commit (tap_guard.jsx). useArmedConfirm itself is
  // called above doSubmit, which disarms it.
  useEffect(() => { setFinishArmed(false); }, [aTotal, bTotal, isDrawToggled, hanteiPick, decidedByHantei, setFinishArmed]);

  // "Has the OPERATOR changed anything", which gates the discard prompt — so
  // the verdict term compares against what the SERVER holds, not against a
  // mount-time snapshot. Adopting a verdict recorded elsewhere moves both sides
  // of that comparison together and is therefore not dirty, which is right: it
  // is not an unsaved change of theirs, and prompting "discard unsaved scoring
  // changes?" on an editor nobody touched trains operators to dismiss the one
  // prompt that protects real work.
  // While running, the scoreline and the overtime count are not the editor's
  // to hold (every change is a tap already in the outbox): only the draw,
  // the hantei side pick and a removed withdrawal are local (D7). The hantei
  // ARM alone is a mode there, dropped with no write, so it is no unsaved
  // entry: Close, Prev/Next and every host exit read this one value
  // (stage 6 review 1, "Only one behaviour allowed").
  const isDirty =
    (!tapMode && (pointsEdited || enchoPeriodCount !== initialEnchoPeriods || decidedByHantei !== hanteiRecorded)) ||
    isDrawToggled !== initialIsDrawToggled ||
    hanteiPick !== recordedHtKey ||
    // A removed withdrawal is unsaved until Save correction sends it.
    removingWithdrawal;
  React.useLayoutEffect(() => { unsavedRef.current = isDirty; });
  // The host asks it before it leaves or swaps this editor (R1); the team and
  // engi editors this one hands a match to publish their own.
  usePublishUnsaved(isTeam || isEngi ? null : hostUnsavedRef, unsavedRef, onDiscardUnsaved);
  // The scoreline half of the same rule, declared HERE because the hook needs
  // isDirty: it reads the value from the render BEFORE the server change (see
  // useAdoptFromServer). It self-corrects: a re-seed makes the next render's
  // isDirty false again.
  // A running match's board IS the server's (plus this device's taps), so it
  // takes nothing here; it only agrees with the server's points and overtime,
  // each while no tap of that group is pending (a pending tap is a change the
  // server does not hold yet). The local board of a match that is not running
  // follows the server unless it holds an unsaved edit (keepUnsavedEdits).
  const adoptServerScore = () => {
    if (!tapMode) { applyServerScore(); return; }
    if (!pointsEdited) claimChanged.agree(GROUP_POINTS);
    if (!tapBoard.moving.some((e) => e.kind === ENCHO_ADD || e.kind === ENCHO_REMOVE)) claimChanged.agree(GROUP_ENCHO);
  };
  // D1: what a draft would tap, as typed over and as held, for the keeper.
  if (!isTeam && !isEngi) {
    own.note(
      { aPts: initialAPts, bPts: initialBPts, aFouls: initialAFouls, bFouls: initialBFouls, encho: initialEnchoPeriods, repA: m.repPlayerA || "", repB: m.repPlayerB || "" },
      { aPts: aPtsLocal, bPts: bPtsLocal, aFouls: aFoulsLocal, bFouls: bFoulsLocal, encho: enchoLocal, repA: repPlayerA, repB: repPlayerB },
    );
  }
  // Save sends the kept draft as the taps that would have made it
  // (draft_taps.jsx), each through emitTap, in order; a removal names the
  // board's mark. Discard drops it. Either way the board shows from now on,
  // and the local board starts from the server's copy.
  const takeServerDraft = () => {
    applyServerScore();
    setRepPlayerA(m.repPlayerA || "");
    setRepPlayerB(m.repPlayerB || "");
  };
  const leaveKeptDraft = () => {
    takeServerDraft();
    own.release();
  };
  // Discard entries (R1): the board takes the server's copy at once, its
  // local verdicts and a pending withdrawal removal included, and the owner
  // forgets the draft, so a write turned down later never brings it back as
  // kept or says it was dropped (stage 5 review 8).
  React.useLayoutEffect(() => {
    discardUnsavedRef.current = () => {
      if (withdrawalRemoval && withdrawalRemoval.removed) withdrawalRemoval.onUndo();
      takeServerDraft();
      setDecidedByHantei(hanteiRecorded);
      setHanteiPick(recordedHtKey);
      setIsDrawToggled(initialIsDrawToggled);
      setEnchoPeriodCount(initialEnchoPeriods);
      own.release();
      own.discardDraft();
    };
  });
  const saveKeptDraft = () => {
    const board = tapBoardOf(m).match;
    const seen = seedBoard(board);
    const evs = individualDraftTaps(own.kept.base,
      { aPts: aPtsLocal, bPts: bPtsLocal, aFouls: aFoulsLocal, bFouls: bFoulsLocal, encho: enchoLocal, repA: repPlayerA, repB: repPlayerB },
      { a: { letters: seen.aPts, ids: shownMarkIds(board, "a") }, b: { letters: seen.bPts, ids: shownMarkIds(board, "b") } });
    for (const ev of evs) emitTap(ev);
    leaveKeptDraft();
  };
  useAdoptFromServer({
    signature: serverScoreSig,
    apply: adoptServerScore,
    keepLocalEdits: keepUnsavedEdits,
    isDirty,
  });
  // The feed took the match out of running (finished, or sent back to the
  // queue, elsewhere or by this editor's Finish), or a kept draft was dropped:
  // the local board starts from the server's copy, not from what it held
  // before the match ran (own.resetSeq, the owner's one signal). An own Start
  // the server turned down never ran on the feed, so its fall back keeps the
  // draft it carried.
  const takeServerDraftRef = useLatestRef(takeServerDraft);
  useEffect(() => {
    if (own.resetSeq > 0) takeServerDraftRef.current();
  }, [own.resetSeq, takeServerDraftRef]);
  // Operator S1 a: a display of this court on the SAME device (another tab,
  // the HDMI output) shows exactly this board, pending taps included; it is
  // published on every tap and every outcome (each moves the board). While it
  // carries unsent taps it is marked so (the display keeps it over a server
  // copy no newer) and kept by the bridge past this editor, which rebuilds it
  // from the outbox until the server has answered every tap (bc-dfol, D2 (c)).
  const overlaySig = tapMode ? JSON.stringify([
    tapBoard.match.ipponsA, tapBoard.match.ipponsB, tapBoard.match.hansokuA, tapBoard.match.hansokuB,
    tapBoard.match.encho, tapBoard.match.markIds, tapBoard.match.scoreVersion, repShownA, repShownB,
    individualBoardOf(m, tapBoard).unsent,
  ]) : "";
  const overlayRef = useLatestRef(m);
  useEffect(() => {
    if (!overlaySig) return;
    const m = overlayRef.current;
    const built = individualBoardFor(m);
    if (!built) return;
    publishBoardOverlay(built.match, { unsent: built.unsent });
    if (built.unsent) keepBoardOverlay(m.compId, m.id, () => individualBoardFor(m));
    else dropKeptBoardOverlay(m.compId, m.id);
  }, [overlaySig, overlayRef]);
  // The local board re-seeds, unsaved edits or not, when the RULING moves
  // under it (lockedKey changes): a
  // cleared withdrawal (Clear withdrawal and reopen, which keeps this editor
  // open) or one moved to the other side. Unsaved taps were made against the
  // old ruling, and keeping them would keep the default-win maru on a side
  // that is no longer locked: tappable, and sent as two points by the next
  // save onto a match with no withdrawal left to explain them. This is
  // not the peer disagreement keepLocalEdits protects; the operator's own
  // reopen moved the server, so the board re-seeds from it.
  // Keyed on the SERVER's ruling (recordedLockedKey), never on the board's
  // lockedKey: Remove withdrawal unlocks the board locally, and re-seeding on
  // that would put the default-win maru straight back. A ruling that moves
  // under the board also ends a removal made against the old one, through
  // useWithdrawalRemoval's own reset (above).
  const lockedKeyRef = useRef(recordedLockedKey);
  const reseedForRulingRef = useLatestRef(() => {
    // A draft kept because ANOTHER device reopened the match (D1) keeps the
    // operator's own changes: its note says the entries are still here, and
    // Save sends only those changes (draft_taps), so the old ruling's maru is
    // never sent as points (stage 5 review 8). The board shows exactly that:
    // the reopened copy with the draft's own changes over it, never the old
    // ruling's maru beside them, and the kept draft's base moves to that copy
    // (stage 5 review 9, m2).
    if (own.kept) {
      const server = { aPts: initialAPts, bPts: initialBPts, aFouls: initialAFouls, bFouls: initialBFouls, encho: initialEnchoPeriods, repA: m.repPlayerA || "", repB: m.repPlayerB || "" };
      const next = rebaseIndividualDraft(own.kept.base,
        { aPts: aPtsLocal, bPts: bPtsLocal, aFouls: aFoulsLocal, bFouls: bFoulsLocal, encho: enchoLocal, repA: repPlayerA, repB: repPlayerB }, server);
      setAPts(next.aPts);
      setBPts(next.bPts);
      setAFouls(next.aFouls);
      setBFouls(next.bFouls);
      setEnchoPeriodCount(next.encho);
      setRepPlayerA(next.repA);
      setRepPlayerB(next.repB);
      own.rebaseKept(server);
      return;
    }
    applyServerScore();
  });
  useEffect(() => {
    if (lockedKeyRef.current === recordedLockedKey) return;
    lockedKeyRef.current = recordedLockedKey;
    reseedForRulingRef.current();
  }, [recordedLockedKey, reseedForRulingRef]);
  // leaveEditor: every way out of the editor that is not a write, Close and
  // Prev/Next alike (operator ruling 2026-09-27: Prev/Next ask as Close does).
  const leaveEditor = async (go) => {
    // Don't leave while any save/decision request is in flight: letting
    // the modal unmount would orphan the pending fetch and lose the
    // setState landing.
    if (submitting || decisionSubmitting) return;
    // It asks exactly when a host exit does: isDirty, the one value the editor
    // publishes (bc-evts stage 3: on a RUNNING match every scoring edit is a
    // tap already in the outbox, so only the hikiwake toggle and the hantei
    // side pick, committed by Finish alone, are lost by leaving).
    // The one warning (R1, unsaved_entries.jsx): Discard entries drops them at
    // once, as every other own action and host exit does, then leaves.
    // With nothing unsaved it leaves in the same tick (no await).
    if (isDirty && !(await confirmDiscardUnsaved(isDirty, LEAVE_MATCH_ANYWAY, onDiscardUnsaved))) return;
    go();
  };
  // bc-dscn: a host that cannot close (the inline court console) has nothing
  // to discard INTO, so it never prompts either.
  const handleDismiss = () => (canClose ? leaveEditor(onClose) : undefined);
  // bc-cfbd: the bounce of the tap that opened the overlay must not dismiss it.
  const { openedRef, onClickCapture } = useOpenedTapGuard({ backdropOnly: true });
  const goPrev = () => leaveEditor(onPrev);
  const goNext = () => leaveEditor(onNext);

  // Keyboard shortcuts:
  //   Shift+M/K/D/T/H  → award point to AKA (red, sideA)
  //   m/k/d/t/h        → award point to SHIRO (white, sideB)
  //   Shift+S / s      → award Sune to AKA / SHIRO (naginata competitions only)
  //   x / X            → toggle hikiwake (draw)
  //   ←/→              → previous / next match (skipped inside text-entry elements)
  //   Enter            → finish (or finish + start next when available)
  //   Esc              → close the modal (respects dirty-state confirm) where the host
  //                      can close; a running match saves and closes without asking
  // Scoring shortcuts (Enter/M/K/D/T/H/X, plus S in Naginata) are skipped when any interactive
  // element (input, button, link, …) has focus so native activation still works.
  const kbRef = React.useRef(null);
  React.useLayoutEffect(() => {
    kbRef.current = { delegated: isTeam || isEngi, submitting, readOnly, canFinish, isDrawToggled, needsWinner, aTotal, bTotal, handleDismiss, canClose, onPrev, onNext, goPrev, goNext, prevMatch, nextMatch, onSubmit, onSubmitAndNext, buildPatch, addPt, doSubmit, isNaginata, decidedByHantei, isComplete, correctionReason, askCorrectionReason, applyDrawToggle };
  });

  useEffect(() => {
    const onKeyDown = (ev) => {
      const s = kbRef.current;
      // A team or engi match renders its own editor below, which owns the
      // keyboard. This listener is registered anyway (hooks run before the
      // dispatch), and acting here too closed a team or engi editor on Esc past
      // its own discard prompt, and turned a point key on a team match into a
      // phantom individual-shaped running write (match-level ippons, no
      // subResults).
      if (s.delegated) return;
      if (s.submitting) return;
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;

      // Esc routes through handleDismiss so the dirty-state confirm still fires.
      // bc-dscn: only where the host can close. On the inline court console
      // Esc belongs to whatever has focus (e.g. an open fighter list), so it
      // is left unhandled and not prevented.
      if (ev.key === "Escape") { if (!s.canClose) return; ev.preventDefault(); s.handleDismiss(); return; }

      // Navigation blocked only inside text-entry elements (preserves cursor movement)
      if (!window.isTextEntry(ev.target)) {
        // Keyed on the neighbour match as well as the callback: the Scores tab
        // wires onPrev/onNext unconditionally, and with no neighbour they
        // call scoreKeyOf(null), which throws. Same condition as the nav
        // buttons and the shortcut hint's hasNav.
        if (ev.key === "ArrowLeft" && s.onPrev && s.prevMatch) { ev.preventDefault(); s.goPrev(); return; }
        if (ev.key === "ArrowRight" && s.onNext && s.nextMatch) { ev.preventDefault(); s.goNext(); return; }
      }

      if (s.readOnly) return;

      // Scoring shortcuts blocked when any interactive element has focus
      if (window.isInteractiveTarget(ev.target)) return;

      if (ev.key === "Enter" && s.canFinish) {
        ev.preventDefault();
        if (s.isComplete && !s.correctionReason) {
          s.askCorrectionReason();
          return;
        }
        const patch = s.buildPatch("completed");
        // A correction (completed match) saves the current match only: never
        // auto-advance / start-next, even when onSubmitAndNext is wired.
        if (s.onSubmitAndNext && !s.isComplete) s.doSubmit(() => s.onSubmitAndNext(patch));
        else s.doSubmit(() => s.onSubmit(patch));
        return;
      }

      // Scoring shortcuts (point keys + draw toggle) blocked while hantei is armed
      // (backend requires a tied scoreline; any score mutation would produce a 400).
      // Enter and arrow keys are handled above/before this guard and are unaffected.
      if (shouldBlockScoringKeys(s)) return;

      const k = ev.key;
      const upper = k.toUpperCase();
      const validKeys = getValidPointKeys(s.isNaginata);
      if (validKeys.includes(upper) && k.length === 1) {
        ev.preventDefault();
        // Pressing a point key exits draw mode first
        if (s.isDrawToggled) setIsDrawToggled(false);
        // Shift held → AKA (red); no Shift → SHIRO (white). ev.shiftKey is used
        // instead of uppercase detection to avoid Caps Lock misrouting.
        s.addPt(ev.shiftKey ? "a" : "b", upper);
        return;
      }
      if (k === "x" || k === "X") {
        ev.preventDefault();
        // No hikiwake in a knockout match or a league tie-breaker: leave the key inert there.
        if (s.needsWinner && !s.isDrawToggled) return;
        const r = decideDrawToggle({ isDrawToggled: s.isDrawToggled, aTotal: s.aTotal, bTotal: s.bTotal });
        s.applyDrawToggle(r);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []); // listener registered once; reads fresh state via kbRef

  // Engi competition: delegate to the flag-count editor. This check runs after
  // all hooks so React's rules-of-hooks are satisfied. isEngi is derived
  // synchronously from m.compEngi (stamped at enrichment time), so the engi
  // editor is shown from the first render with no kendo-editor flash.
  // The team check is skipped for engi (engi is never a team).
  if (isEngi) {
    return <EngiScoreEditorModal match={m} onClose={onClose} onSubmit={onSubmitProp} onSubmitAndNext={onSubmitAndNextProp} startsNext={startsNext} prevMatch={prevMatch} nextMatch={nextMatch} onPrev={onPrev} onNext={onNext} variant={variant} canClose={canClose} password={password} selfReport={selfReport} hostUnsavedRef={hostUnsavedRef} readOnly={readOnly} headChip={headChip} />;
  }
  // Team routing: forward to TeamScoreEditorModal.
  if (isTeam) {
    return <TeamScoreEditorModal match={m} teamSize={teamSize} onClose={onClose} onSubmit={onSubmitProp} onSubmitAndNext={onSubmitAndNextProp} startsNext={startsNext} onAfterDecision={onAfterDecision}  prevMatch={prevMatch} nextMatch={nextMatch} onPrev={onPrev} onNext={onNext} password={password} selfReport={selfReport} teamMembers={teamMembers} variant={variant} canClose={canClose} hostUnsavedRef={hostUnsavedRef} allowCourtForce={allowCourtForce} readOnly={readOnly} headChip={headChip} />;
  }

  // a11y: label the dialog with the match/court context so screen readers
  // announce who is fighting and on which shiaijo when the modal opens.
  const dialogLabel = `Score editor: ${m.sideB?.name || "Shiro"} vs ${m.sideA?.name || "Aka"}${m.court ? ` · Shiaijo ${m.court}` : ""}`;

  const inner = (
    <>
        <div className="editor-modal__head">
          <div style={{ flex: 1 }}>
            <div className="editor-modal__title" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span><TermAS name="shiaijo">Shiaijo</TermAS> {m.court} · {m.scheduledAt || "Now"}</span>
              {headChip}
            </div>
            <div className="editor-modal__meta">
              {editorMetaText(m)}
              {enchoPeriodCount > 0 && <span className="editor-modal__meta-encho">{editorMetaText(m) ? ", " : ""}(E) Overtime ×{enchoPeriodCount}</span>}
              {isPoolDaihyosenBout(m.id) && (
                <span className="tag-badge" style={{ marginLeft: 6 }}>
                  {window.Term ? React.createElement(window.Term, { name: "daihyosen" }, "DH") : "DH"}
                </span>
              )}
            </div>
            {isPoolDaihyosenBout(m.id) && (
              <div style={{ fontSize: 11, color: "var(--ink-2)", marginTop: 2 }}>
                {window.Term
                  ? <>{React.createElement(window.Term, { name: "daihyosen" }, "Daihyosen")} · representative tie-break bout</>
                  : "Daihyosen · representative tie-break bout"}
              </div>
            )}
          </div>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
            {(isComplete || m.status !== "running") && (
              <div className="editor-head-pill" style={{ fontSize: 10, fontWeight: 700 }}>
                {isComplete ? "Correction" : "Pre-match"}
              </div>
            )}
            {canClose && <button className="btn btn--ghost btn--sm" onClick={handleDismiss} disabled={submitting} style={{ padding: "2px 8px" }}><Icon name="x" size={14} />Close</button>}
          </div>
        </div>

        <div className="editor-modal__body">
          <fieldset className="shiaijo-control-scope" disabled={readOnly}>
          {/* mp-62vr: rep-player pickers for a team daihyosen/tiebreaker rep
              bout. The sides are TEAM names; the operator records which player
              each team fields, picked from that team's roster. Shiro = sideB,
              Aka = sideA, matching the scoreboard's colour assignment. A pick
              rides every running write (repBlock), so it is saved like a
              point, not held until the next one. */}
          {m.repIsTeam && (
            <div data-testid="rep-bout-picker" className="rep-bout-picker" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 700, color: "var(--ink-2)" }}>
                <span>Shiro rep: {m.sideB?.name || ""}</span>
                <select
                  data-testid="rep-shiro-select"
                  className="input"
                  value={repShownB}
                  disabled={submitting}
                  onChange={(e) => changeRepPick("b", e.target.value)}
                  style={{ padding: "6px 8px", fontSize: 14 }}
                >
                  <option value="">Select player</option>
                  {(m.repRosterB || []).map(nm => <option key={nm} value={nm}>{nm}</option>)}
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 12, fontWeight: 700, color: "var(--red)" }}>
                <span>Aka rep: {m.sideA?.name || ""}</span>
                <select
                  data-testid="rep-aka-select"
                  className="input"
                  value={repShownA}
                  disabled={submitting}
                  onChange={(e) => changeRepPick("a", e.target.value)}
                  style={{ padding: "6px 8px", fontSize: 14 }}
                >
                  <option value="">Select player</option>
                  {(m.repRosterA || []).map(nm => <option key={nm} value={nm}>{nm}</option>)}
                </select>
              </label>
            </div>
          )}
          <div className="scoring-board">
              {/* Score slots + point buttons */}
              <div className="sb-match">
                {sides.map((s, idx) => (
                  <React.Fragment key={s.key}>
                    <div className={`sb-side sb-side--${s.color}`}>
                      {/* No SHIRO/AKA pill: the half is TINTED, and a tinted
                          surface does not need the badge as well (operator
                          ruling 2026-09-20, bc-sccl). This SUPERSEDES the
                          bc-dnst rule that the board names the side once in
                          text by this header badge; the tint plus the Shiro
                          hatch now carry it, exactly as the bout rows and foul
                          counters below already did. The sr-only label keeps
                          the side in text for a screen reader, which is what
                          DESIGN.md §4 requires when colour would otherwise be
                          the only signal. */}
                      <SideLabel side={s.color} />
                      {/* Competitor number chip: owned by numbered_name.jsx
                          (the outer-side rule lives there). A recorded
                          withdrawal's Kiken/Fus. rides beside the withdrawn
                          competitor (WithdrawalMarkedName, bc-kcsh). */}
                      <div className="sb-name">
                        <WithdrawalMarkedName match={m} sideKey={s.key} side={s.color} name={s.name} number={s.number} rulingShown={rulingShown} />
                      </div>
                      <div className="sb-points-grid">
                        {getIpponButtons(isNaginata).map((cc) => (
                          <button key={cc} className={`ipt-btn ${cc === "H" ? "ipt-btn--h" : ""}`} onClick={(ev) => tapIppon(ev, s.key, cc)} disabled={readOnly || boutDecided || decidedByHantei || s.key === lockedKey}>{cc}</button>
                        ))}
                      </div>
                    </div>
                    {idx === 0 && (
                      <div className="sb-center">
                        {/* Middle mark is "VS" only — individual ippons are WAZA
                            LETTERS in the slots, never a numeric count (numbers
                            belong to pool/team summaries or engi). Entry-zone
                            separator, exempt from the boutMiddle contract per the
                            SCOPE note in bracket.jsx (the master statement; change
                            it there first). mp-42g demoted the vs/X that used to
                            live here (it was the draw-toggle button itself,
                            undiscoverable as such) to a plain separator; the
                            special middles have dedicated controls — tie via the
                            draw toggle below (seeded from the persisted decision
                            via initialIsDrawToggled), encho via the ", (E)
                            Overtime ×N" meta line + EnchoControl pill, daihyosen via
                            the DH badge on the meta line. Don't "restore" X/(E)/(DH) here.
                            The scored ippon sit HERE, flanking the VS, as on the
                            team bout rows (operator ruling): Shiro's pair on the
                            left, Aka's on the right, each filling outside-in. */}
                        <div className="sb-center__marks">
                          <div className="sb-slots sb-slots--shiro">{slotButtons(sides[0])}</div>
                          <div className={`sb-vs${isDrawToggled ? " sb-vs--quiet" : ""}`} aria-hidden={isDrawToggled}>VS</div>
                          <div className="sb-slots sb-slots--aka">{slotButtons(sides[1])}</div>
                        </div>
                        {/* Clearing a mark is a tap on the mark itself, which
                            nothing else on the board says (a mouse tooltip
                            never reaches a tablet), so one hint line names it
                            while any mark is scored (operator decision
                            2026-09-15, bc-dnst: the cells stay as they are, no
                            corner badge, no undo). Hidden under hantei, where
                            the cells are locked. */}
                        {(clearableMarks > 0 && !decidedByHantei) && (
                          <div className="sb-hint" data-testid="scoring-modal-clear-hint">Tap a scored mark to clear it</div>
                        )}
                        <button
                          className={`sb-draw-toggle btn${isDrawToggled ? " sb-draw-toggle--active" : ""}`}
                          data-testid="scoring-modal-mark-draw"
                          onClick={() => {
                            applyDrawToggle(decideDrawToggle({ isDrawToggled, aTotal, bTotal }));
                          }}
                          disabled={decidedByHantei || (!isDrawToggled && (aTotal > 0 || bTotal > 0)) || (!isDrawToggled && needsWinner)}
                          title={decidedByHantei ? (hanteiRecorded ? "Locked: hantei already recorded" : "Hantei armed: choose a winner above, or cancel") : (!isDrawToggled && needsWinner ? DRAW_BLOCKED_REASON : (!isDrawToggled && (aTotal > 0 || bTotal > 0) ? "Clear scores before marking a draw" : (isDrawToggled ? "Cancel draw" : "Mark as draw (hikiwake)")))}
                          aria-label={isDrawToggled ? "Cancel draw (hikiwake)" : "Mark as draw (hikiwake)"}
                        >{isDrawToggled ? "Cancel draw" : "Mark draw"}</button>
                        {/* The reason Mark draw is off, in view: a title never
                            shows on a touchscreen. */}
                        {!isDrawToggled && !decidedByHantei && needsWinner && (
                          <div className="sb-blocked-reason" data-testid="scoring-modal-draw-blocked-reason">{DRAW_BLOCKED_REASON}</div>
                        )}
                      </div>
                    )}
                  </React.Fragment>
                ))}
              </div>

              {/* Independent foul counters */}
              <div className="sb-fouls">
                {sides.map((s) => (
                  <FoulCounter
                    key={s.key}
                    fouls={s.fouls}
                    setFouls={s.setFouls}
                    onIncrement={s.onIncrement}
                    color={s.color}
                    // Stays off under a recorded withdrawal, as it was before
                    // the withdrawer's letters became editable: a foul
                    // discharges its hansoku into the OTHER side's slots, and
                    // for the withdrawer that is the read-only maru.
                    disabled={boutDecided || decidedByHantei || !!lockedKey}
                  />
                ))}
              </div>
              {/* Operator S7 a: a tap refused because the server holds the
                  match as not running, in the server's own sentence. */}
              {tapNote.refusal && (
                <div className="sb-hint" role="status" data-testid="tap-refusal">{tapNote.refusal}</div>
              )}
          </div>

          {/* FR-033 encho toggle: collapses to a small "⏱ Overtime" pill
              when no overtime is active. Click the pill (or set the
              counter through the existing flow) to mount the full
              counter UI. Saves ~32px of vertical space pre-overtime.
              Centered below the scoring board so the score + foul boxes
              stay the operator's first focus; overtime is a follow-up. */}
          <div className="encho-center">
            <EnchoControl
              enchoPeriodCount={enchoPeriodCount}
              setEnchoPeriodCount={changeEnchoPeriodCount}
            />
          </div>
          </fieldset>

          {/* Ippon-type letter legend: discoverable "?" affordance mapping
              M/K/D/T/H (+S in naginata) to their kendo meaning, so operators
              don't depend on the viewer-only glossary. */}
          <IpponLegend isNaginata={isNaginata} />

          {/* T093–T098: decision place. The judges'-decision (hantei) affordance
              forms the TOP row whenever the scoreline is tied; the withdrawal/
              forfeit controls (kiken/fusenpai/fusensho) form the BOTTOM row.
              Neither row is offered in self-report mode: a hantei and a
              withdrawal stay the organiser's, and the server refuses both from
              a participant (bc-dhas).
              Sits between the scoring board and the footer so the flow is: enter
              score OR record a decision, either way the modal closes or
              advances, same as any other decision. */}
          {!selfReport && (aTotal === bTotal || !decisionPromptKind) && (
            <div className="decision-controls decision-controls--stacked" style={{ marginTop: 12, fontSize: 12 }}>
              <span className="decision-controls__label" style={{ color: "var(--ink-3)", fontWeight: 600 }}>Decision:</span>
              {/* A tied match may be decided by referee hantei. The winner is
                  recorded with the hantei flag, distinguishable from an
                  ippon-derived win for stats, audit, and Excel. */}
              {/* Kept while armed on an untied scoreline (a legacy record),
                  so its Cancel stays reachable: the grid is locked while armed. */}
              {(aTotal === bTotal || decidedByHantei) && (
                <div className="hantei-row" data-testid="scoring-modal-hantei-row" style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", padding: "6px 8px", background: "var(--neutral-50)", borderRadius: 6 }}>
                  <span style={{ fontWeight: 600, color: "var(--ink-2)" }}>Hantei</span>
                  <span style={{ color: "var(--ink-3)" }}>(judges&apos; decision)</span>
                  {!decidedByHantei && (
                    <button
                      type="button"
                      className="btn btn--sm"
                      data-testid="scoring-modal-hantei-arm"
                      onClick={() => setDecidedByHantei(true)}
                      // Hantei declares a winner from a genuinely tied bout. Disable
                      // the arm button when totals are unequal (an ippon-derived win
                      // is already decided), when the bout is already decided by
                      // ippons (boutDecided), or when a draw is already toggled.
                      // (0-0 is still a valid tied state. Encho is NOT required.)
                      disabled={readOnly || submitting || decisionSubmitting || aTotal !== bTotal || boutDecided || isDrawToggled}
                      title={
                        submitting || decisionSubmitting
                          ? "Saving…"
                          : isDrawToggled
                            ? "Cancel the draw toggle before using hantei"
                            : aTotal !== bTotal || boutDecided
                              ? "Hantei applies only to a tied scoreline"
                              : "Record a judges' decision"
                      }
                      style={{ marginLeft: "auto" }}
                    >
                      Decide by hantei…
                    </button>
                  )}
                  {decidedByHantei && (
                    <div style={{ marginLeft: "auto", display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {/* Each button names its side's colour and competitor
                          (sideWithColour), so an operator who does not know
                          SHIRO and AKA can still tell them apart.
                          The recorded side renders primary, like the team
                          panel: this row is the verdict's second channel, so
                          it must SHOW the verdict, not just offer buttons —
                          on a drifted 2-2 the dropped loose mark makes this
                          highlight the only place the side is visible. */}
                      <button
                        type="button"
                        className={`btn btn--sm ${hanteiPick === "b" ? "btn--primary" : ""}`}
                        data-testid="scoring-modal-hantei-shiro"
                        aria-pressed={hanteiPick === "b"}
                        onClick={() => setHanteiPick("b")}
                        disabled={readOnly || submitting || decisionSubmitting}
                      >
                        {sideWithColour("shiro")} wins{m.sideB?.name ? `: ${m.sideB.name}` : ""}
                      </button>
                      <button
                        type="button"
                        className={`btn btn--sm ${hanteiPick === "a" ? "btn--primary" : ""}`}
                        data-testid="scoring-modal-hantei-aka"
                        aria-pressed={hanteiPick === "a"}
                        onClick={() => setHanteiPick("a")}
                        disabled={readOnly || submitting || decisionSubmitting}
                      >
                        {sideWithColour("aka")} wins{m.sideA?.name ? `: ${m.sideA.name}` : ""}
                      </button>
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm"
                        data-testid="scoring-modal-hantei-cancel"
                        onClick={() => { setDecidedByHantei(false); setHanteiPick(recordedHtKey); }}
                        disabled={submitting || decisionSubmitting || (readOnly && hanteiRecorded)}
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                  {hanteiFinishBlock && (
                    <div data-testid="scoring-modal-hantei-hint" aria-live="polite" style={{ flexBasis: "100%", fontSize: 12, color: "var(--ink-3)" }}>
                      {hanteiFinishBlock}
                    </div>
                  )}
                </div>
              )}
              {!decisionPromptKind && (
                <div className="decision-controls__group">
                  <div className="decision-btn-group">
                    <button data-testid="scoring-modal-kiken-voluntary-button" type="button" className="btn btn--sm" onClick={() => { setDecisionErr(""); setDecisionPromptKind("kiken-voluntary"); }} disabled={readOnly || submitting || decisionSubmitting}>
                      Kiken (voluntary)
                    </button>
                    <GlossaryHintAS name="kiken-voluntary" />
                  </div>
                  <div className="decision-btn-group">
                    <button data-testid="scoring-modal-kiken-injury-button" type="button" className="btn btn--sm" onClick={() => { setDecisionErr(""); setDecisionPromptKind("kiken-injury"); }} disabled={readOnly || submitting || decisionSubmitting}>
                      Kiken (injury)
                    </button>
                    <GlossaryHintAS name="kiken-injury" />
                  </div>
                  <div className="decision-btn-group">
                    <button data-testid="scoring-modal-fusenpai-button" type="button" className="btn btn--sm" onClick={() => { setDecisionErr(""); setDecisionPromptKind("fusenpai"); }} disabled={readOnly || submitting || decisionSubmitting}>
                      Fusenpai
                    </button>
                    <GlossaryHintAS name="fusenpai" />
                  </div>
                  {/* Per-bout fusensho is a sub-match concept: implemented inside
                      TeamScoreEditorModal. This placeholder explains the affordance
                      to operators who open the individual-match editor. */}
                  <div className="decision-btn-group">
                    <button type="button" className="btn btn--sm" disabled title="Fusensho is recorded per-bout inside the team-match editor">
                      Fusensho (team only)
                    </button>
                    <GlossaryHintAS name="fusensho" />
                  </div>
                </div>
              )}
            </div>
          )}
          {/* Correcting a match a withdrawal ended: what is recorded, and the
              way to remove it when it was a wrong entry. */}
          {recordedWithdrawal && !decisionPromptKind && !selfReport && (
            <RecordedWithdrawal
              match={m} ctl={reopenCtl} disabled={submitting || decisionSubmitting} singleBout
              removal={withdrawalRemoval} readOnly={readOnly}
            />
          )}
          {decisionErr && (
            <div style={{ color: "var(--danger)", fontSize: 12, marginTop: 6 }}>{decisionErr}</div>
          )}
          {decisionPromptKind && (
            <DecisionPrompt
              kind={decisionPromptKind}
              sideA={m.sideA}
              sideB={m.sideB}
              askReason={window.isKikenDecision(decisionPromptKind)}
              submitting={decisionSubmitting}
              readOnly={readOnly}
              onCancel={() => { setDecisionPromptKind(""); setDecisionErr(""); }}
              onSubmit={({ decisionBy, decisionReason }) => submitDecision(decisionPromptKind, { decisionBy, decisionReason })}
            />
          )}
        </div>

        {/* Sticky navigation + action footer */}
        <div className="editor-modal__foot editor-modal__foot--nav">
          {/* Audit reason prompt: shown when correcting a completed match.
              Operator must confirm a reason before the patch is submitted. */}
          {isComplete && correctionPrompt && (
            <ReasonPrompt
              label="Reason for correction"
              presets={CORRECTION_PRESETS}
              submitting={submitting}
              readOnly={readOnly}
              onConfirm={(r) => {
                setCorrectionReason(r);
                setCorrectionPrompt(null);
                // Re-trigger submit with the now-populated reason.
                // buildPatch reads correctionReason from state, but state
                // updates are async: pass r inline via a local override
                // so the patch is correct on the very first submit.
                const patch = buildPatch("completed", { correctionReason: r });
                doSubmit(() => onSubmit(patch));
              }}
              onCancel={() => setCorrectionPrompt(null)}
            />
          )}
          {/* What Clear withdrawal and reopen came back with: the notice
              naming a later match it also reopened, its error, and the
              court-busy remedy. Here in the footer, not inside
              RecordedWithdrawal, which unmounts the moment the match is
              running again (the team editor places its copy the same way). */}
          <ReopenFeedback ctl={reopenCtl} testIdPrefix="withdrawal-reopen" readOnly={readOnly} />
          {/* F5: PERMANENT-failure banner: the write was refused (superseded,
              refused for the clock, or a 4xx on a queued replay), so it never
              saved. Non-dismissible danger state. No Retry (writeRetryable
              says why); the banner says what to do instead. Takes precedence over the
              (now-cleared) pending banner. */}
          {writeFailed && (
            <div className="pending-write-banner pending-write-banner--failed" role="alert" aria-live="assertive">
              <span>{notSavedText(writeFailed)}</span>
            </div>
          )}
          <KeptInHistoryNote note={keptInHistory.note} />
          {/* bc-evts stage 3: a tap the server did not apply, said quietly
              (tapNotAppliedText); the server kept it in the match's history. */}
          {tapNote.note && (
            <div className="sb-hint" role="status" data-testid="tap-not-applied-note">{tapNote.note}</div>
          )}
          {/* bc-mrgc: every write that reached this match, kept or applied.
              The organiser's view, so not on a self-run participant's sheet. */}
          <MatchHistoryDisclosure match={m} password={password} hidden={!!selfReport} />
          {/* F5: pending-write banner: shown when a terminal submit was only queued
              (offline / transient failure). The write is durable in localStorage
              and will be retried automatically. Operator may still dismiss. */}
          {pendingWrite && !writeFailed && (
            <div className="pending-write-banner" role="status" aria-live="polite">
              <HeldWriteNotice compId={m.compId} matchId={m.id} match={m} res={pendingWrite} />
              {/* Only show Retry when we hold the submit closure. On a hydrated
                  re-open it can't be restored from the serialized queue: but the
                  queue still auto-retries in the background, so no button is fine. */}
              {pendingFn && (
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  disabled={submitting || readOnly}
                  onClick={() => doSubmit(pendingFn)}
                >
                  Retry now
                </button>
              )}
              <HeldWriteDiscard
                compId={m.compId}
                matchId={m.id}
                disabled={submitting}
                onDiscarded={dropHeldWrite}
              />
            </div>
          )}
          {/* bc-cse: a barred match cannot be started as scheduled -- the
              server would just refuse it -- so the ONE component that shows
              why and offers the default-win/reinstate resolution
              (BarredMatchNotice, admin_scoring_shared.jsx) stands where
              Start would be. Lifted ABOVE .score-nav__actions (a centred
              wrapping flex row of small buttons): the notice's own note text
              plus its action buttons were squeezed into one flex item there
              instead of reading as the full-width block it is everywhere
              else this component renders. */}
          <fieldset className="shiaijo-control-scope" disabled={readOnly}>
          {m.status === "scheduled" && isBarredMatch(m) && (
            <BarredMatchNotice match={m} password={password} unsaved={unsavedRef} onDiscard={onDiscardUnsaved} />
          )}
          </fieldset>
          {own.kept && <DraftKeptNotice from={own.kept.from} onSave={saveKeptDraft} onDiscard={leaveKeptDraft} disabled={submitting} readOnly={readOnly} />}
          <StartRefusedNotice text={own.refusal ? ownStartRefusalText(m, own.refusal) : ""} />
          {own.droppedShown && <DraftDroppedNotice />}
          {/* While the correction prompt is open it owns the only Cancel/commit
              row: hide the footer's own nav+actions so the operator never sees
              two Cancels and two commit buttons at the highest-stakes moment
              (amending a recorded result). Mirrored in EngiScoreEditorModal. */}
          {/* Why Finish reads "Needs a winner", in view (a title never shows on a
              touchscreen). */}
          {koTieBlocked && !(isComplete && correctionPrompt) && (
            <div className="sb-blocked-reason" data-testid="scoring-modal-ko-tie-reason">{KO_TIE_REASON}</div>
          )}
          {!(isComplete && correctionPrompt) && (
          <div className="score-nav">
            {prevMatch ? (
              <button className="btn btn--sm score-nav__prev" onClick={goPrev} disabled={submitting} title={prevMatch.sideA?.name + " vs " + prevMatch.sideB?.name}>Prev</button>
            ) : <span />}

            <div className="score-nav__actions">
              {m.status === "scheduled" && own.startOffered && !isBarredMatch(m) && (
                <button className="btn btn--sm" onClick={async () => {
                  // F5: this submits status:"running", the one shape
                  // _notifyScoreSuperseded (api_client_status.jsx) deliberately stays
                  // silent for -- a debounced autosave being superseded is
                  // routine noise there, but Start match is an explicit
                  // operator tap: silence here would just re-enable the
                  // button having saved nothing. Check the awaited result
                  // directly instead of relying on the broadcast.
                  // bc-drev D4 b: the first result of a drawn competition asks
                  // BEFORE the owner shows the start, so a Not yet leaves the
                  // board as it was (Start still offered, the match scheduled)
                  // and nothing is begun. Only when it asks is anything awaited.
                  if (firstResultAsks(m.compId, m.id) && !(await confirmFirstResultFor(m, true))) return;
                  // bc-late: then whether it ends a pause, in the same way.
                  let pause = pauseEndFor(m);
                  if (pause.ask) pause = await pause.ask();
                  if (!pause.start) return;
                  const startPatch = buildPatch("running", { endsPause: pause.endsPause });
                  // The owner shows the start at once, with the score it
                  // carries (the draft), and reads its answer as it comes.
                  const token = own.begin(OWN_START, startedScore(startPatch));
                  // Its refusal is said here (StartRefusedNotice), so it is
                  // claimed from the outbox: no second alert with the same
                  // sentence.
                  // bc-adna: an admin host's Start anyway resends the start
                  // after the outbox brought its court_busy refusal back; the
                  // resent write is an own Start of its own, read as it comes,
                  // so the match it starts is never read as another device's.
                  const forcedStart = (f) => own.settle(own.begin(OWN_START, startedScore(startPatch)), f);
                  const res = await doSubmit(() => onSubmit(startPatch, { onRefusal: own.claimRefusal(token), onForced: forcedStart }));
                  // bc-cse: a direct refusal's not-saved banner, if any (the
                  // clock-vs-supersede ordering lives in notLandedBanner).
                  const banner = res && notLandedBanner(res);
                  if (banner) setWriteFailed(banner);
                  own.settle(token, res);
                }} disabled={submitting || readOnly}>
                  Start match
                </button>
              )}
              {canClose && <button className="btn" onClick={handleDismiss} disabled={submitting}>Cancel</button>}
              {own.kept ? null : (
                <button className={`btn btn--primary holds-label ${finishArmed && !isComplete ? "btn--confirm" : ""}`} onClick={(ev) => {
                  if (isComplete && !correctionReason) { askCorrectionReason(); return; }
                  if (!isComplete && !confirmFinish(ev)) return;
                  doSubmit(() => (isComplete || !onSubmitAndNext ? onSubmit : onSubmitAndNext)(buildPatch("completed")));
                }} disabled={submitting || !canFinish || readOnly}
                  title={koTieBlocked ? KO_TIE_REASON : hanteiFinishBlock || undefined}
                  // Holds its place while armed (.holds-label): the armed label
                  // is longer, and a button that grew or wrapped would move
                  // under the finger before the second tap.
                  data-reserve={isComplete ? undefined : armedFinishLabel(!!onSubmitAndNext && startsNext)}>
                  <span className="holds-label__text">{submitting ? "Saving…" : koTieBlocked ? "Needs a winner" : isComplete ? "Save correction" : finishArmed ? armedFinishLabel(!!onSubmitAndNext && startsNext) : finishButtonLabel(!!onSubmitAndNext && startsNext)}</span>
                </button>
              )}
            </div>

            {nextMatch ? (
              <button className="btn btn--sm score-nav__next" onClick={goNext} disabled={submitting} title={nextMatch.sideA?.name + " vs " + nextMatch.sideB?.name}>Next</button>
            ) : <span />}
          </div>
          )}
          {/* Quiet keyboard-shortcut reminder. It lists only keys that act on
              this host (the same conditions the keydown handler checks). */}
          <ScoringShortcutHint pointKeys={readOnly ? "" : getValidPointKeys(isNaginata)} hasNav={!!((prevMatch && onPrev) || (nextMatch && onNext))} canClose={canClose} />
        </div>
    </>
  );

  // Inline variant (shiaijo operator view): no backdrop / overlay / aria-modal:
  // the panel lives in the page. The shiaijo page passes no prevMatch/
  // nextMatch (queue drives navigation) so the foot's prev/next render as
  // empty spans; Cancel/Close still call onClose to deselect.
  // bc-dnst: the inline panel takes the same compact density as the overlay.
  // Two hosts mount variant="inline": the shiaijo console (admin_shiaijo.jsx)
  // and the Competition > Bracket running-match panel
  // (admin_competition_bracket.jsx). Both are surfaces operators actually
  // score on, so neither may miss the density pass.
  if (variant === "inline") {
    return <div className="scoring-panel editor-modal--compact" aria-label={dialogLabel}>{inner}</div>;
  }

  return (
    <div className="modal-backdrop" data-testid="scoring-modal-root" ref={openedRef} onClickCapture={onClickCapture} onClick={handleDismiss}>
      <div className="editor-modal editor-modal--lg editor-modal--compact" role="dialog" aria-modal="true" aria-label={dialogLabel} onClick={(e) => e.stopPropagation()}>
        {inner}
      </div>
    </div>
  );
}
