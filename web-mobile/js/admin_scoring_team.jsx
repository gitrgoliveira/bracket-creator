// Team-match helpers and TeamScoreEditorModal.
// Private to the scoring module; ScoreEditorModal routes here for team matches.
// Extracted from admin_scoring_modal.jsx (mp-zac3).

const { useState, useEffect, useRef, useLayoutEffect } = React;

import {
  MAX_IPPONS_PER_SIDE,
  isBoutDecided,
  IpponLegend,
  applyFusenshoToggle,
  clearFusensho,
  applyBoutScoreEdit,
  applyFoulIncrement,
  reconcileFoulsAtOpen,
  nextFoulOnDecrement,
  TermAS,
  resolveDecisionPassword,
  initialEnchoPeriodsForMatch,
  useAdoptFromServer,
  useMatchReopen,
  useWithdrawalRemoval,
  withdrawalInForce,
  withdrawnKeyOf,
  useClearPendingWhenNothingHeld,
  useTapOutcomeNote,
  tapBoardOf,
  useTapBoard,
  shownMarkIds,
  useOwnStatus,
  REMOVE_REP_BOUT_ANYWAY,
} from './admin_scoring_shared.jsx';
// bc-evts stage 5: a running team match is scored by tap events, one per
// scoring gesture, handed to the outbox (API.recordTap).
import {
  makeEvent, IPPON_ADD, IPPON_REMOVE, FOUL_ADD, FOUL_REMOVE, ENCHO_ADD, ENCHO_REMOVE,
  BOUT_DECISION, BOUT_FIGHTER, REP_PICK, DAIHYOSEN_VERDICT,
} from './score_events.jsx';

import { useChangedGroups, useKeptInHistoryNote } from './admin_scoring_autosave.jsx';
import { GROUP_ENCHO, GROUP_RESULT, GROUP_REP_PICK_A, GROUP_REP_PICK_B, boutGroup } from './match_groups.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { sideWithColour } from './side_cell.jsx';

// Imported from the leaf, not read off `window`, for the same reason
// admin_scoring_shared.jsx does it: write_result.jsx is import-only, and this
// editor is ES-imported by hosts and tests that never load api_client.
import { useMatchHeldWrite } from './held_writes_panel.jsx';
import { terminalFailureBanner, writePending, writeHeldOnDeviceOnly, queuedNotice, REP_BOUT_NOT_REMOVED, decisionWord, FETCH_TIMEOUT_MS, TIMED_OUT, withinDeadline } from './write_result.jsx';

import { realIppons, hanteiTied, hanteiWinnerKey, nameOf, DEFAULT_WIN_IPPON, hanteiDecided } from './result_slot.jsx';
import { creditedSideKey, creditedTotals } from './team_default_credit.jsx';
// bc-dtfn: the one owner of "is this tap the bounce of the previous one".
import { useArmedConfirm } from './tap_guard.jsx';
// The team editor's pure bout, result and kachinuki rules, split out of this file.
import { teamResultLabel, isKoTieBlocked, unfinishedTeamBouts, unfinishedTeamBoutsMessage, boutWinnerSide, teamEncounterHasResult, teamEncounterIsLevel, fusenshoSideFromSub, subBoutHasBeenPlayed, reconcileRowsToPositions, pickDaihyosenRepresentative, withoutRepPicks, lineupNoticeRow, REPRESENTATIVE_KEY } from './admin_scoring_team_bouts.jsx';
import { isKachinukiBoutMode, isKachinukiBoutRemovable, buildKachinukiEndEntries, deriveKachinukiEndOutcome, kachinukiEnchoAvailable, kachinukiVisiblePositions } from './admin_scoring_team_kachinuki.jsx';
// The sheet's footer (the dock), split out of this file.
import { TeamSheetDock } from './admin_scoring_team_dock.jsx';
// The kachinuki bout-list actions, the representative bout and the decision
// controls, split out of this file.
import { KachinukiBoutControls, RepBoutSection, TeamDecisionPanel } from './admin_scoring_team_panels.jsx';
// One bout row of the sheet, split out of this file.
import { TeamBoutRow } from './admin_scoring_team_bout_row.jsx';
// The sheet's ways out, keyboard and pinned bars, and its head and pinned band.
import { useTeamSheetChrome, TeamSheetHead, TeamSheetPin } from './admin_scoring_team_frame.jsx';
// The sheet's sync with the server, and the stamp helpers its override and writes share.
import { useTeamSheetSync, subsKey, holdsAnswer, predatesAnswer } from './admin_scoring_team_sync.jsx';
// The sheet's writes: the patch, the submit, the representative bout and the decision.
import { useTeamSheetWrites } from './admin_scoring_team_writes.jsx';
// The sheet's tap guards, and its per-bout names, labels and render helpers.
import { useTeamTapGuards } from './admin_scoring_team_taps.jsx';
import { teamSheetLabels } from './admin_scoring_team_labels.jsx';

// mp-bkg / mp-13y: resolveMatchLineup and resolveLineupTeamId are now shared
// across all consumer surfaces (admin scoring modal, viewer, TvDisplay,
// StreamingOverlay). The implementations live in lineup_resolver.jsx and are
// imported from there by every consumer.
import { resolveMatchLineup, resolveLineupTeamId, squadRosterEntries, buildInlineLineupWrite, withLineupPosition, alreadyPlacedNote, lineupPositionLabel } from './lineup_resolver.jsx';
// The one owner of what a lineup save carries: the one position a name-box pick changes.
import { changedLineupSave } from './lineup_save.jsx';
// The one owner of what a list of team members that arrives does to the members
// shown, and of keeping a member this sheet named or added over a list that predates it.
import { mergeMembers, newMembersWait, renewedMembersWait, waitForMembers } from './lineup_draft.jsx';
import { DAIHYOSEN_POSITION } from './pool_ids.jsx';
// The shared owner of what an operator is told about unreadable data; the
// editor gets the repair-oriented wording, the pool surfaces get theirs.
import { matchDataUnreadable, UnreadableEditorNote } from './data_integrity.jsx';
import { sideLookupKey } from './competitor_identity.jsx';
import { kachinukiNoPairingText, kachinukiRosterKey, kachinukiMembersKey, lastNumberedBout, storedBoutRecorded } from './kachinuki_advisory.jsx';
import { pushToast } from './toast_queue.jsx';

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

// What a pick is answered with when its side's lineup was never read and the
// pick's own read fails: with no lineup held, the pick could be neither checked
// (one member at one position) nor shown on the row.
const LINEUP_NOT_READ_NOTICE = "The lineup has not been read, so this name was not saved. It is being read again: enter the name once the lineup shows.";

// What a pick is answered with when another team was really seated on its side while
// the pick was out (the feeding match corrected on another device): the name was typed
// for the team that played the side then, and the members and lineup it would write are
// theirs.
const SIDE_TEAM_CHANGED_NOTICE = "Nothing was saved because another team is now on this side. Type the name again.";

// Whether a save of this match's lineup for the team is still waiting in the
// outbox, whichever surface queued it. The server's copy lacks that edit, so a
// read of it is not shown over the lineup held here (useMatchLineups). The lineup
// held here has the edits made on this sheet only: the at-court lineup panel or the
// Lineups page may have saved since.
function matchLineupSaveQueued(compId, teamId, matchId) {
  const api = window.API;
  if (!api || typeof api.queuedLineupSave !== "function") return false;
  return !!api.queuedLineupSave(compId, teamId, { matchId });
}

const LINEUP_SIDES = ["a", "b"];
const NO_LINEUPS = { a: null, b: null };
const NO_FAILED_LINEUPS = { a: false, b: false };

// The lineup each team fields in this match, as the server holds it. A name
// picked on the sheet saves the one position it names and the server puts it on
// the lineup it holds (operator decision 2026-10-07, "Only changed positions");
// the lineup held here is what the pick is checked against (one member at one
// position) and what the rows show, so a pick on a lineup that was not read is
// refused. A side ("a" Aka/sideA, "b" Shiro/sideB) whose first read has not landed
// refuses the pick at once and is read again in the background by it (nothing waits
// on the network, bc-evts stage 3 review 2, R1); such a side is also read again when
// the connection returns.
// null is a successful read of "nothing in force".
//
// One sync per match: a read begun for another match, or after the sheet
// closed, never lands, and of two reads of a side the later-begun wins, a write
// of the side (sent or queued) counting as the latest read, so a read still out
// from before it cannot put the old lineup back. A read that fails leaves the
// side as it was. A change announced for this competition is followed, except
// for a side this sheet is writing (that side is read once its write settles)
// or whose lineup has a save still queued (the server's copy lacks that edit,
// so the lineup held stays).
//
// A side given another team (dropLineup) holds no lineup until the new team's is
// read: the old team's goes, and no read or write still out for it lands on the
// side, whenever it answers. The side then reads as never read, so a pick on it
// is refused when the new team's read fails, never checked against or shown on
// the old team's lineup.
const NO_SERVED_LINEUPS = { a: "", b: "" };
// A lineup as the stored-lineup readers compare it: the positions and their member ids.
const servedLineupKey = (lineup) => JSON.stringify([lineup?.positions || null, lineup?.memberIds || null]);

function useMatchLineups(compId, matchId) {
  const [lineups, setLineups] = useState(NO_LINEUPS);
  // Whether the first read of both sides has settled (landed, read nothing, or
  // failed), for a reader that should wait for the lineups rather than read
  // once without them and again with them (the kachinuki advisory line). A
  // side given another team clears it until the new team's read has settled.
  const [settled, setSettled] = useState(false);
  // Each side's lineup as the SERVER last answered it (a read, or a save that
  // landed), as a comparable string: what a reader of the stored lineups (the
  // kachinuki advisory line) keys on. A save that only reached the outbox does
  // not move it; the read made once that save lands and is announced does.
  const [served, setServed] = useState(NO_SERVED_LINEUPS);
  // Each side whose lineup was asked for and could not be read, and has not been read
  // since: told apart from a read still out, since the operator may name bout 1 by hand
  // only for the first (a damaged file or a lost connection alike; the read is made
  // again when the connection returns, and a lineup that lands replaces the hand name).
  const [failed, setFailed] = useState(NO_FAILED_LINEUPS);
  const syncRef = useRef(null);

  useEffect(() => {
    const sync = {
      alive: true,
      teamIds: { a: "", b: "" },
      began: { a: 0, b: 0 },
      landed: { a: 0, b: 0 },
      // Raised when a side is given another team: what began before it is for the old one.
      epoch: { a: 0, b: 0 },
      writing: { a: 0, b: 0 },
      announced: { a: false, b: false },
      held: { a: null, b: null },
      // The newest server answer taken into `served`, per side (a read's or a write's seq).
      servedSeq: { a: 0, b: 0 },
      // Raised by every start and every drop: only the latest start settles the reads.
      startGen: 0,
    };
    syncRef.current = sync;
    setLineups(NO_LINEUPS);
    setServed(NO_SERVED_LINEUPS);
    setFailed(NO_FAILED_LINEUPS);
    setSettled(false);

    const isRead = (side) => sync.landed[side] > 0;
    const serve = (side, seq, lineup) => {
      if (seq < sync.servedSeq[side]) return;
      sync.servedSeq[side] = seq;
      const key = servedLineupKey(lineup);
      setServed(prev => (prev[side] === key ? prev : { ...prev, [side]: key }));
    };
    const markFailed = (side, value) => setFailed(prev => (prev[side] === value ? prev : { ...prev, [side]: value }));
    // Rejects when the lineup cannot be read: each caller decides what that means.
    const read = async (side, teamId) => {
      const seq = ++sync.began[side];
      const epoch = sync.epoch[side];
      let lineup;
      try {
        lineup = await resolveMatchLineup(compId, teamId, matchId, window.API, { throwOnError: true });
      } catch (e) {
        if (sync.alive && epoch === sync.epoch[side] && !isRead(side)) markFailed(side, true);
        throw e;
      }
      if (sync.alive && epoch === sync.epoch[side]) serve(side, seq, lineup);
      const keepsHeld = isRead(side) && matchLineupSaveQueued(compId, teamId, matchId);
      if (sync.alive && epoch === sync.epoch[side] && seq >= sync.landed[side] && !keepsHeld) {
        sync.landed[side] = seq;
        sync.held[side] = lineup;
        markFailed(side, false);
        setLineups(prev => ({ ...prev, [side]: lineup }));
      }
      return lineup;
    };
    // A read nobody waits on; when it fails, the next pick on the side reads again.
    const refresh = (side) => (
      sync.alive && sync.teamIds[side] ? read(side, sync.teamIds[side]).catch(() => {}) : Promise.resolve()
    );
    sync.start = (teamIds) => {
      sync.teamIds = teamIds;
      const gen = ++sync.startGen;
      // refresh never rejects, so this settles once both first reads have.
      return Promise.all(LINEUP_SIDES.map(side => refresh(side))).then(() => {
        if (sync.alive && gen === sync.startGen) setSettled(true);
      });
    };
    // The side is given another team: nothing of the old team's lineup stays on it, and
    // no read or write still out for the old team lands, whenever it answers. No team
    // is read for the side until start names the new one, and until its lineup lands
    // the side reads as never read, and the reads are not settled.
    sync.drop = (side) => {
      sync.epoch[side] += 1;
      sync.landed[side] = 0;
      sync.held[side] = null;
      sync.teamIds[side] = "";
      sync.startGen += 1;
      markFailed(side, false);
      setLineups(prev => ({ ...prev, [side]: null }));
      setSettled(false);
    };
    // Asks whether the side was given another team since now: the one counter that says
    // so, which a pick (or a rename) that waits on the server checks when it answers.
    sync.watchSide = (side) => {
      const epoch = sync.epoch[side];
      return () => epoch !== sync.epoch[side];
    };
    // One write of one side's lineup, bound to this match.
    sync.beginWrite = (side) => {
      sync.writing[side] += 1;
      const epoch = sync.epoch[side];
      return {
        isRead: () => isRead(side),
        read: (teamId) => read(side, teamId),
        held: () => sync.held[side],
        // fromServer: the lineup is the server's answer to a save that landed,
        // not the pick shown on the lineup held while the save is queued.
        set: (lineup, { fromServer = false } = {}) => {
          if (!sync.alive || epoch !== sync.epoch[side]) return;
          // A read still out began before this write: it must not put the old lineup back.
          sync.landed[side] = ++sync.began[side];
          sync.held[side] = lineup;
          markFailed(side, false);
          if (fromServer) serve(side, sync.landed[side], lineup);
          setLineups(prev => ({ ...prev, [side]: lineup }));
        },
        end: () => {
          sync.writing[side] -= 1;
          if (sync.writing[side] === 0 && sync.announced[side]) {
            sync.announced[side] = false;
            refresh(side);
          }
        },
      };
    };

    const onLineupUpdated = (e) => {
      if (e.detail && e.detail.competitionId !== compId) return;
      // The announcement names the team it changed: only the side that has that team
      // is read again. One that names none is read for both, as before.
      const teamId = e.detail && e.detail.teamId;
      for (const side of LINEUP_SIDES) {
        if (teamId && sync.teamIds[side] !== teamId) continue;
        if (sync.writing[side] > 0) sync.announced[side] = true;
        else refresh(side);
      }
    };
    // A side never read is read again once the connection is back.
    const onOnline = () => {
      for (const side of LINEUP_SIDES) {
        if (!isRead(side)) refresh(side);
      }
    };
    // A member whose add never landed (stage 3 review 3, F2) leaves the lineup held
    // for its side: the position keeps its name and loses the id, as the server
    // stores it, so no row names a member that never was.
    const onMemberDropped = (e) => {
      const d = (e && e.detail) || {};
      if (!d.memberId || d.competitionId !== compId) return;
      for (const side of LINEUP_SIDES) {
        if (!sync.teamIds[side] || sync.teamIds[side] !== d.teamId) continue;
        const lineup = sync.held[side];
        const ids = lineup && lineup.memberIds;
        if (!ids || !Object.values(ids).includes(d.memberId)) continue;
        const kept = { ...lineup, memberIds: Object.fromEntries(Object.entries(ids).filter(([, v]) => v !== d.memberId)) };
        sync.held[side] = kept;
        serve(side, sync.servedSeq[side], kept);
      }
    };
    window.addEventListener("lineup-updated", onLineupUpdated);
    window.addEventListener("online", onOnline);
    window.addEventListener("team-member-dropped", onMemberDropped);
    return () => {
      sync.alive = false;
      window.removeEventListener("lineup-updated", onLineupUpdated);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("team-member-dropped", onMemberDropped);
    };
  }, [compId, matchId]);

  return {
    lineupA: lineups.a,
    lineupB: lineups.b,
    // Each side's lineup read failed and none has landed since (see failed above).
    lineupFailedA: failed.a,
    lineupFailedB: failed.b,
    // Both sides' first reads have settled (see settled above).
    lineupsSettled: settled,
    // Both sides' lineups as the server last answered them (see served above).
    servedLineupsKey: `${served.a}#${served.b}`,
    // Reads both sides at once, once the competition has said which teams they are.
    startLineupReads: (teamIds) => syncRef.current.start(teamIds),
    beginLineupWrite: (side) => syncRef.current.beginWrite(side),
    // Whether the side was given another team since now (see sync.watchSide).
    watchLineupSide: (side) => syncRef.current.watchSide(side),
    // A side given another team: its lineup goes until the new team's is read.
    dropLineup: (side) => syncRef.current.drop(side),
  };
}

export function TeamScoreEditorModal({ match, teamSize, onClose, onSubmit: onSubmitProp, onSubmitAndNext: onSubmitAndNextProp, startsNext = true, onAfterDecision, prevMatch, nextMatch, onPrev, onNext, password, selfReport, teamMembers, variant = "modal", canClose = true, hostUnsavedRef = null, allowCourtForce = false, readOnly = false, headChip = null }) {
  // mp-gmcg: a successful [× Remove this bout] shrinks the SERVER bout log, and
  // the parent may not have caught up when this render runs. matchOverride
  // shadows the prop so the removed bout disappears at once, and is cleared
  // whenever the parent passes a genuinely new match object (the next Record /
  // prev / next), after which the prop is authoritative again.
  //
  // The original justification said the parent never refreshes this prop at all
  // ("SSE refreshes the LIST, not this prop"). That stopped being true in
  // f3ca05bd, which made all four mount sites hold a key and resolve the match
  // from live data every render; the override is now a latency shim, not a
  // substitute for a refresh that never comes.
  //
  // It is { match, at }: the match the sheet shows, and the stamp of the
  // answer it came from (0 for an unstamped one), kept together so the two
  // cannot drift apart.
  const [matchOverride, setMatchOverride] = useState(null);
  // Clear the override once the prop actually MOVES off the pre-removal state.
  // Keyed on the bout log's CONTENT, which is the only version of this that is
  // both quiet enough and complete:
  //   - `[match]` (object identity) cleared on every same-content SSE reload,
  //     so the removed bout flashed back (mp-gmcg review F4).
  //   - `[match?.id]` alone never cleared on a same-id Record-bout, so a stale
  //     shorter override shadowed the freshly-grown log.
  //   - bout-log LENGTH cleared on both of those but not on a same-length edit
  //     from another device — and since the override shadows the LIVE prop, that
  //     left the editor showing, and then re-sending, a scoreline the server had
  //     already moved past. Exactly the divergence bc-tsub exists to remove,
  //     surviving on the one path that opts out of the live prop.
  // Content-keying is quiet for a same-content reload (identical string) and
  // fires for every real change, including that last one. A stamped answer's
  // override survives a change from a running copy older than it
  // (predatesAnswer): a push or refetch that read the match before the add or
  // remove committed, whose log the next autosave would otherwise write back.
  // The LATEST `match` prop, refreshed as each render commits (a layout effect,
  // before any handler or awaited request resumes), so adoptServerSubs, resuming
  // after an awaited request, reads the prop of the latest render rather than of
  // the one that created its closure. The override effects below read it too.
  const matchRef = useLatestRef(match);
  const matchSubsKey = subsKey(match?.subResults);
  useEffect(() => {
    const match = matchRef.current;
    setMatchOverride(prev => (prev && prev.match.id === match?.id && predatesAnswer(match, prev) ? prev : null));
  }, [match?.id, matchSubsKey, matchRef]);
  // A stamped answer's override also goes once the prop is at least as new as
  // that answer, whatever its log reads. The log can read as it did before the
  // add (another device removed the row before this page refetched), which the
  // content key cannot tell from no change at all, and the override would then
  // keep a row the match no longer has. An override from an unstamped answer
  // (a kachinuki bout removal, `at` 0) is cleared by content alone: its answer
  // carries the stamp the match had before it.
  const matchModifiedAt = Number(match?.modifiedAt) || 0;
  useEffect(() => {
    setMatchOverride(prev => (prev && holdsAnswer(matchModifiedAt, prev.at) ? null : prev));
  }, [matchModifiedAt]);
  // And once the prop's status moves while its log is already the answer's
  // own. A send-back, requeue or reopen keeps the bout log and is stamped by
  // the server's clock, which can read older than a device-stamped answer, so
  // neither rule above sees it: the log did not change and the stamp is below
  // `at`. Reached when the answer put back the log the prop still holds (Add,
  // then Remove before the add reached the prop), and the sheet then kept
  // showing a sent-back match as running. With the log equal, letting the prop
  // through cannot drop an added row or bring back a removed one, which is all
  // the override guards; an older running copy is still held back
  // (predatesAnswer), since its overtime can predate the answer. Keyed on the
  // status alone: every server-stamped change that clears a verdict moves it,
  // and the winner is an object rebuilt on every refetch.
  const matchStatus = match?.status;
  useEffect(() => {
    const match = matchRef.current;
    setMatchOverride(prev => (prev && prev.match.id === match?.id && subsKey(prev.match.subResults) === subsKey(match?.subResults)
      && !predatesAnswer(match, prev) ? null : prev));
  }, [matchStatus, matchRef]);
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
  // pending taps (the agreement effect below).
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
  // Lineup data so each bout cell can show the assigned player
  // name + canonical position label. Falls back gracefully when the
  // lineup hasn't been submitted yet (saved: false -> null, bc-k404).
  const { lineupA, lineupB, lineupFailedA, lineupFailedB, lineupsSettled, servedLineupsKey, startLineupReads, beginLineupWrite, watchLineupSide, dropLineup } = useMatchLineups(m.compId, m.id);
  // bc-pnum gap closure: each side's squad, so the inline lineup picker
  // below (submitInlineLineup / buildInlineLineupWrite) can resolve a
  // name typed or picked in THIS modal to its squad member id -- this is
  // the THIRD lineup-writing surface (the Lineups page, which sets a team's
  // starting lineup or one match's own lineup, and the at-court
  // MatchLineupPanel were converted in earlier passes), and the
  // one most likely to matter for kachinuki retirement: a substitution
  // made here, mid-encounter, is exactly when a slot's occupant changes.
  const [squadA, setSquadA] = useState([]);
  const [squadB, setSquadB] = useState([]);
  // bc-cse gap closure: did the shared fetchSquads call below (both sides,
  // one request) fail this session? Fed into memberIdentityWarning so an
  // inline lineup save reports the real root cause instead of a list of
  // positions the resolver could only ever "fail" to match against an
  // empty local squad.
  const [squadUnavailable, setSquadUnavailable] = useState(false);
  // The members each side shows are held on a ref too, so that a list merges with
  // the one shown even before the render that shows it. Every list reaches the
  // sheet through one of the two doors below, and is merged by the stamp each member
  // carries (mergeMembers): of a member both hold, the copy with the larger stamp
  // stands, whichever list brought it and whichever read began first.
  const membersShownRef = useRef({ a: [], b: [] });
  // And whether each side has been shown the first list of its team's members
  // (newMembersWait): a bout fighter's name typed before one arrives waits for it
  // (waitForMembers, operator decision V1), and is never resolved against none (where a
  // new name would be minted on the member's seeded slot, and the name of a member the
  // team has refused as a second one): a read that failed or was not answered leaves it
  // by name only. A typed representative is refused while the read is out (V3). A side
  // takes a list only once its team is known, so for a side the roster has not named
  // yet it stays unlisted.
  const membersWaitRef = useRef(null);
  // Per side, the typed names on their way to a save (submitInlineLineup), by position:
  // a server answer another pick takes keeps showing them until their own save is set.
  const waitingNamesRef = useRef({ a: new Map(), b: new Map() });
  const newSideWait = () => newMembersWait();
  if (membersWaitRef.current === null) membersWaitRef.current = { a: newSideWait(), b: newSideWait() };
  // The key and team each side was last seen with (see the effect that notices a side
  // given another team). A pick writes for the team the side has when it goes on, and
  // stops when the side was given another team since it began (watchLineupSide).
  const sideSeen = React.useRef(null);
  // The number of each side's latest representative pick (a list pick, a clear, or a
  // typed name). A typed name still resolving when a newer pick is made on its side lands
  // nothing (submitRepresentative), whichever answers first: the newer pick wins.
  const repPickSeqRef = useRef({ a: 0, b: 0 });
  const newRepPick = (side) => ++repPickSeqRef.current[side];
  // The representative bout leaving the sheet supersedes every pick typed on it, whichever
  // device removed it (this one's own remove bumps both sides too: runRepBoutChange). A name
  // still being resolved then lands nothing: no pick, no dirty mark, no autosave, and no row
  // rebuilt by the updateSub of the render the name was typed in, which a bout added again
  // would adopt over the server's fresh row. A layout effect, so the bump is in place at the
  // commit that drops the row, before any answer resumed after it. Only the true-to-false
  // edge counts: an added bout, or none on mount, supersedes nothing.
  const hadDaihyosenRef = useRef(hasDaihyosen);
  useLayoutEffect(() => {
    if (hadDaihyosenRef.current && !hasDaihyosen) { newRepPick("a"); newRepPick("b"); }
    hadDaihyosenRef.current = hasDaihyosen;
  }, [hasDaihyosen]);
  // How many typed names are still being named: a typed representative
  // (submitRepresentative), resolved by a member POST that may already have created the
  // member when it answers, whose pick lands only while the sheet is mounted; and a typed
  // bout fighter that waited for the team's members, until its save is queued
  // (submitInlineLineup, operator decision
  // V1). Finish, kachinuki's Record bout and End match, Close, Cancel, Prev, Next and the
  // representative bout's Add and Remove wait for them. A counter, because the two sides
  // (and two names on one side) can overlap.
  const [namesResolving, setNamesResolving] = useState(0);
  const namesTyping = namesResolving > 0;
  const showMembers = (side, list) => {
    membersShownRef.current[side] = list;
    (side === "a" ? setSquadA : setSquadB)(list);
  };
  // A list of a side's members arrives: a read's answer, or the host's copy. It is
  // merged with the one shown, by stamp, and it is a list that was read, which ends the
  // side's wait for its first.
  const takeSideMembers = (side, arriving) => {
    showMembers(side, mergeMembers(membersShownRef.current[side], arriving));
    membersWaitRef.current[side].show();
  };
  // A side is given another team: the list shown and the wait for its first list belong
  // to the old team, and neither is carried over. The new team's list would be merged
  // into the old team's members, which would then be offered and refused by the server
  // (team_member_not_in_team). A pick still waiting for the old team's members is let
  // go at once: it finds the side given another team and writes nothing
  // (submitInlineLineup).
  const dropSideMembers = (side) => {
    membersWaitRef.current[side].fail();
    membersWaitRef.current[side] = newSideWait();
    showMembers(side, []);
  };
  // The members a write of this sheet named or added, handed over as the server
  // answered them once it holds them, with the stamp it gave them. A list that
  // predates the write (a read begun before it, or the host's copy, which the sheet
  // cannot sequence) does not undo it, since the stamp of the write is the larger,
  // and a rename another device makes after it shows over it. A copy built from the
  // name typed carries no stamp and would lose to every list.
  const wroteSideMembers = (side, written) => {
    showMembers(side, mergeMembers(membersShownRef.current[side], written));
  };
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
  // isDirty, worked out further down, for the actions that ask before they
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
  // one (stage 3 review 3, F6), and the banner below says so, though no submit
  // of this sheet queued it.
  const { held: matchHeld } = useMatchHeldWrite(m.compId, m.id);

  // Which team plays each side, and whether the sheet knows it yet. The teams'
  // roster comes from compMeta.players. rosterFor expects the team object (with
  // metadata array); resolveLineupTeamId matches by name.
  //
  // bc-pnum: sideKey below (sideLookupKey, competitor_identity.jsx) prefers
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
  // as the sibling sideAKey/sideBKey composite below.
  const allPlayers =
    (compMeta?.players?.length ? compMeta.players : null)
    || (compMeta?.config?.players)
    || [];
  // The team on a side: its id as far as the sheet can tell, and whether the
  // team is KNOWN: the side carries an id, or the roster named a participant for
  // it. A side that carries only a name resolves to the name until the roster
  // arrives, and then to the participant's id.
  const sideTeam = (side) => {
    const sideKey = sideLookupKey(side);
    // Same guard as rosterForSide below: "" must never match a roster
    // entry whose own id/ID/name/Name are all absent.
    if (!sideKey) return { id: "", known: false };
    const teamObj = allPlayers.find(p => {
      const pid = p?.id || p?.ID || p?.name || p?.Name || "";
      const pname = p?.name || p?.Name || "";
      return pid === sideKey || pname === sideKey;
    });
    return {
      id: teamObj ? (teamObj.id || teamObj.ID || teamObj.name || teamObj.Name || sideKey) : sideKey,
      known: !!side?.id || !!teamObj,
    };
  };
  const sideAKey = sideLookupKey(m.sideA);
  const sideBKey = sideLookupKey(m.sideB);
  const { id: teamAId, known: teamAKnown } = sideTeam(m.sideA);
  const { id: teamBId, known: teamBKnown } = sideTeam(m.sideB);
  // The sheet's rows as the last render committed them (set beside `subs`
  // below), for giveSideAnotherTeam, which is declared above them.
  const sheetRowsRef = useRef(null);
  // A side given another team (a knockout feeder corrected elsewhere seats another
  // one) drops what it held of the old team before a list of the new one is taken:
  // its list, the names written for it and its lineup, and a pick still out for it is
  // stopped (dropping the lineup raises the side's epoch, which a pick asks). This
  // effect is declared ahead of the ones that read the lineups and the members, so the
  // old team's lineup and members are dropped before the new team's are read whatever
  // those await. A side is given another team only when its own key in the match
  // (sideLookupKey) AND the team it resolves to both change. A side that carries only
  // a name resolves to the name until the competition arrives with the roster, and
  // then to the team's id, and the match can start to carry the id of the team it
  // named: the key or the team moves, not both, and it is the same team.
  const giveSideAnotherTeam = (side) => {
    dropSideMembers(side);
    dropLineup(side);
    newRepPick(side);
    // The representative the side picked is a member of the team it no longer has, so the
    // pick is dropped and the sheet stops sending that member's id. Only a pick the row
    // holds is dropped, and it is dropped the server-following way (setSubs, not
    // updateSub): no operator-edit stamp, no dirty mark, no autosave, and an armed Finish
    // stays armed, since the operator changed nothing. A pick the server holds arrives
    // cleared by the push that seats the new team, in the same update, so the board
    // already agrees. A pick made HERE on a match that is not running is a draft the
    // server never received and cannot clear, so this is the only place it goes. On a
    // running match a pick is a rep.pick tap: one still queued names the old team's
    // member, and the server refuses it (team_member_not_in_team), said by the tap note.
    // The rows are declared further down; this runs only from the effect below,
    // after the commit's layout effects, so sheetRowsRef holds this render's.
    const { subs, serverSubs, setSubs } = sheetRowsRef.current;
    if (!tapMode && daihyosenIdx >= 0 && subs[daihyosenIdx]?.[`${side}MemberIdOverride`]) {
      const memberKey = `${side}MemberIdOverride`;
      setSubs(prev => reconcileRowsToPositions(prev, serverSubs).map((s, i) => i === daihyosenIdx ? { ...s, [memberKey]: "" } : s));
    }
  };
  const giveSideAnotherTeamRef = useLatestRef(giveSideAnotherTeam);
  useEffect(() => {
    const was = sideSeen.current;
    sideSeen.current = { a: { key: sideAKey, team: teamAId }, b: { key: sideBKey, team: teamBId } };
    if (!was) return;
    if (was.a.key !== sideAKey && was.a.team !== teamAId) giveSideAnotherTeamRef.current("a");
    if (was.b.key !== sideBKey && was.b.team !== teamBId) giveSideAnotherTeamRef.current("b");
  }, [sideAKey, sideBKey, teamAId, teamBId, giveSideAnotherTeamRef]);

  // Fetch lineup + competition data on mount, and again when a side is
  // given another team (the feeding match of a knockout corrected on
  // another device), so the side shows the new team's lineup and not the
  // old team's beside the new team's members. Both endpoints are
  // read-only and idempotent; failures degrade gracefully (the modal
  // still functions, just without position labels / kachinuki mode, and a
  // side whose lineup was not read saves no lineup: see submitInlineLineup).
  //
  // sideLookupKey (competitor_identity.jsx) prefers m.sideA.id over
  // m.sideA.name -- a real id decides, since a UUID never coincidentally
  // equals another team's display name. resolveLineupTeamId's bare-string
  // branch then either confirms it against the roster by name or, finding
  // nothing, returns it unchanged. Deliberately a STRING, not the side
  // object: resolveSide (api_serializers.jsx) never invents an id from
  // the name -- a side with no real id at all (the player map lookup
  // misses entirely) carries id "" -- so the object form's id-decides
  // branch would stop at that empty id and never fall through to the name
  // lookup this string form still performs.
  const startLineupReadsRef = useLatestRef(startLineupReads);
  useEffect(() => {
    let cancelled = false;
    if (!m.compId) return;
    (async () => {
      // Competition detail for teamMatchType + format AND the participant
      // list used to map the name-keyed sides to their real lineup ids.
      // fetchCompetitionDetails already exists and is cheap.
      let detail = null;
      try {
        detail = await window.API.fetchCompetitionDetails(m.compId);
        if (cancelled) return;
        setCompMeta(detail || null);
      } catch (e) {
        // Soft-fail: kachinuki/daihyosen UI just won't render.
        console.warn("Competition fetch for team modal failed:", e);
      }
      // The lineup each team fields in this match (GET lineup-in-force:
      // the match's own, else the one it carries from its previous match or
      // round). Map the name-keyed side to the participant id the lineup is
      // stored under first: otherwise every GET reads nothing saved.
      // The detail payload carries participants under config.players; the
      // top-level players array is often an empty (but truthy) [] in this
      // shape, so prefer whichever list is non-empty.
      const players =
        (detail && detail.players && detail.players.length ? detail.players : null)
        || (detail && detail.config && detail.config.players)
        || [];
      if (cancelled) return;
      await startLineupReadsRef.current({
        a: resolveLineupTeamId(sideAKey, players),
        b: resolveLineupTeamId(sideBKey, players),
      });
    })();
    return () => { cancelled = true; };
  }, [m.compId, m.id, sideAKey, sideBKey, startLineupReadsRef]);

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

  // lineup is this side's already-assigned positions; mergeRosterWithAssigned
  // folds any operator-added substitute (a "+ Add …" free name not in
  // team.metadata) back into the autocomplete so it reappears for the team's
  // other positions instead of vanishing after a single entry.
  //
  // bc-dnst (operator ruling 2026-09-15): the squad store (squadA/squadB,
  // `{id, index, name}` per member, seeded to team size + 2 reserves,
  // state.squadFloor) is the team's actual roster of record, so EVERY
  // member -- blank ones included -- comes first, in index order, as an
  // OBJECT `{id, index, name, label}` (LineupNameInput's object-entry
  // shape): the row's list must offer every numbered slot the team can
  // field, not just the named ones, so a blank slot can be picked by its
  // number and then named. The legacy team.metadata list (via
  // AdminLineupHelpers.rosterFor) and the lineup's already-assigned free
  // names (mergeRosterWithAssigned) are kept only as a plain-string
  // fallback for a name that matches no squad member -- a team that
  // predates the squad store, or an operator-added substitute -- appended
  // after and de-duplicated case-insensitively against the squad names.
  // Either way a pick still resolves to a member id (an object entry
  // carries its own; a plain string resolves through
  // resolveMemberIdsForPositions), so the row's number follows whichever
  // member is chosen here.
  const rosterForSide = (side, lineup, squad) => {
    const sideKey = sideLookupKey(side);
    // sideLookupKey returns "" (not undefined) for an id-less, name-less
    // side. Bail before the find() below: a roster entry whose own
    // id/ID/name/Name are ALL absent also falls through its `|| ""` chain
    // to "", and pid === "" would otherwise match this id-less side to
    // that equally-unresolvable entry (resolveLineupTeamId guards the same
    // way).
    if (!sideKey) return [];
    const teamObj = allPlayers.find(p => {
      const pid = p?.id || p?.ID || p?.name || p?.Name || "";
      const pname = p?.name || p?.Name || "";
      return pid === sideKey || pname === sideKey;
    });
    // `side` is the side OBJECT here (m.sideA / m.sideB), so its number is
    // read directly; a letter comparison labelled both lists with the Shiro
    // team's number (caught by the click test).
    const teamNumber = side?.number || "";
    const legacyNames = window.AdminLineupHelpers?.rosterFor
      ? window.AdminLineupHelpers.rosterFor(teamObj || null)
      : [];
    // The list itself is built by the shared owner (lineup_resolver.jsx),
    // the same one the Up Next "Enter lineup" panel uses.
    return squadRosterEntries({ teamNumber, squad, legacyNames, lineup });
  };

  // bc-pnum gap closure: load each side's squad once compMeta (and
  // therefore allPlayers / sideTeam) has resolved, so submitInlineLineup
  // below can resolve a name typed or picked in this modal to its squad
  // member id. Keyed on compMeta and on the two sides' teams rather than
  // the raw sideA/sideB keys, so this re-runs once the real team ids are known
  // and again when a side is given another team; a failed read of the team
  // members must not block scoring, so it never blocks here either (a name
  // typed before the list arrives waits for it, bounded; one that finds the
  // read failed or unanswered is saved by name only, and no member is added,
  // operator decision V1). bc-cse: `squadUnavailable` records that this
  // happened, for the typed representative's warning (resolveRepresentative).
  //
  // A side takes its list only once its team is known (sideTeam): the members
  // route answers by participant id, so for the name of a side the roster has
  // not named yet it has none, and the empty list taken for it would end the
  // side's wait and be what a name typed meanwhile is resolved against. Until
  // then the side's wait stays open, bounded as ever.
  //
  // A host that already holds the team members passes them as teamMembers
  // and nothing is fetched: the public self-run page reads them from the
  // viewer payload, because the team-members route needs the organiser
  // password there. Keyed on the two sides' lists by content, so a refetch
  // that brings them the same members changes nothing, whatever it brings
  // the competition's other teams. Either way a list is merged with the members
  // shown, never put in their place (takeSideMembers).
  const teamMembersKey = teamMembers
    ? JSON.stringify([teamMembers[teamAId] || [], teamMembers[teamBId] || []])
    : "";
  const teamMembersRef = useLatestRef(teamMembers);
  useEffect(() => {
    let cancelled = false;
    if (!m.compId || (!teamAId && !teamBId)) return;
    const teamMembers = teamMembersRef.current;
    if (teamMembers) {
      if (teamAKnown) takeSideMembers("a", teamMembers[teamAId] || []);
      if (teamBKnown) takeSideMembers("b", teamMembers[teamBId] || []);
      setSquadUnavailable(false);
      return;
    }
    // A read of the members, made as this effect opens and again for every lineup
    // change announced for the competition (the event the server sends for a rename,
    // a cleared name and every lineup save), so a member renamed, cleared or added on
    // another device shows without reopening the sheet. Answers need no order: each list
    // is merged by the stamp its members carry (takeSideMembers), so an older answer
    // arriving after a newer one undoes nothing, and one that is not answered, or fails,
    // shows nothing. A later read that fails says nothing: only the read made as the
    // effect opens says the members could not be read, and not when a list has been
    // shown by then.
    const take = (squads) => {
      if (cancelled) return;
      if (teamAKnown) takeSideMembers("a", (squads && squads[teamAId]) || []);
      if (teamBKnown) takeSideMembers("b", (squads && squads[teamBId]) || []);
      setSquadUnavailable(false);
    };
    // The opening read is bounded by the deadline of any request (stage 3 review 3,
    // F1): one that is never answered ends the wait as a failure does, so a name
    // waiting for it goes on by name only, and says so. Its list, if it comes later,
    // is still taken, and a name typed after it is resolved against it.
    const read = async (opening) => {
      try {
        // Inside the try: a host with no members door at all fails the read here.
        const reading = Promise.resolve(window.API.fetchSquads(m.compId, password));
        const squads = await (opening ? withinDeadline(reading, FETCH_TIMEOUT_MS) : reading);
        if (squads !== TIMED_OUT) {
          take(squads);
          return;
        }
        reading.then(take, () => {});
      } catch (_e) {
        // fall through: the read failed
      }
      // The warning speaks for the members as they are shown: the opening read failing
      // after a list already showed the members is stale news, and says nothing.
      if (opening && !cancelled) {
        if (!membersWaitRef.current.a.listed && !membersWaitRef.current.b.listed) setSquadUnavailable(true);
        // Each side's wait ends on its own: one side listed by an earlier read leaves the
        // other's wait open for good otherwise (its typed representative still refused).
        if (!membersWaitRef.current.a.listed) membersWaitRef.current.a.fail();
        if (!membersWaitRef.current.b.listed) membersWaitRef.current.b.fail();
      }
    };
    // An opening read made again (the password changed after a sign-in) is waited for
    // afresh by a known side whose earlier read ended with no list.
    if (teamAKnown) membersWaitRef.current.a = renewedMembersWait(membersWaitRef.current.a);
    if (teamBKnown) membersWaitRef.current.b = renewedMembersWait(membersWaitRef.current.b);
    read(true);
    const onLineupUpdated = (e) => {
      if (e.detail && e.detail.competitionId !== m.compId) return;
      // The announcement names the team it changed: this sheet reads the members again
      // only for its own two. One that names none is read, as before.
      const teamId = e.detail && e.detail.teamId;
      if (teamId && teamId !== teamAId && teamId !== teamBId) return;
      read(false);
    };
    window.addEventListener("lineup-updated", onLineupUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener("lineup-updated", onLineupUpdated);
    };
    // `password` is a DEPENDENCY, not just a closure read, and the success
    // path CLEARS squadUnavailable. Same rule as the Lineups page's copy of
    // this effect, which carries the full rationale: requestReauth renders
    // the re-auth modal as a SIBLING of the admin app, so a 401 here unmounts
    // nothing and neither m.compId nor compMeta ever changes. Without both
    // halves one 401 strands the editor for the whole encounter: every bout
    // row's picker offers nothing, every row loses the squad number this
    // ruling put on it, and every typed name is written with no member id.
  }, [m.compId, compMeta, password, teamMembersKey, teamAId, teamBId, teamAKnown, teamBKnown, teamMembersRef]);

  // Set every render below, beside updateSub (the rows' picks of a dropped member).
  const dropMemberPicksRef = useRef(null);
  // A member whose add never landed (refused, or discarded by an operator; stage 3
  // review 3, F2) was shown under the id this device minted. The outbox says so
  // (team-member-dropped) and the side's list loses it, so it is never offered
  // again; a row naming it keeps the name, as the server stores it. The lists
  // otherwise only grow (mergeMembers): this is the one way out, for a member no
  // server ever held.
  useEffect(() => {
    const onDropped = (e) => {
      const d = (e && e.detail) || {};
      if (!d.memberId || d.competitionId !== m.compId) return;
      [["a", teamAId], ["b", teamBId]].forEach(([side, teamId]) => {
        if (!teamId || teamId !== d.teamId) return;
        const list = membersShownRef.current[side];
        if (list.some((x) => x.id === d.memberId)) showMembers(side, list.filter((x) => x.id !== d.memberId));
      });
      if (typeof dropMemberPicksRef.current === "function") dropMemberPicksRef.current(d.memberId);
    };
    window.addEventListener("team-member-dropped", onDropped);
    return () => window.removeEventListener("team-member-dropped", onDropped);
  }, [m.compId, teamAId, teamBId]);

  // Posts a lineup notice under one bout row's key (lineupNoticeKey), unless the sheet
  // has closed. Every pick path that reports into a row goes through it.
  const lineupNotifier = (noticeKey) => (tone, text) => {
    if (mountedRef.current) setLineupNotice({ key: noticeKey, tone, text });
  };
  // Asked where a pick waits on the server, as it began: true, with SIDE_TEAM_CHANGED_NOTICE
  // posted under the row, once the side has been given another team since (watchLineupSide).
  // Nothing is written for a team the side no longer carries.
  const sideChangedGuard = (side, noticeKey) => {
    const sideChanged = watchLineupSide(side);
    const notify = lineupNotifier(noticeKey);
    return () => {
      if (!sideChanged()) return false;
      notify("error", SIDE_TEAM_CHANGED_NOTICE);
      return true;
    };
  };

  // Submit an inline position change: resolves/mints that position's member id
  // (see buildInlineLineupWrite), checks the lineup held for the side is not given
  // the member twice, then PUTs the one position it changes, named in `changed`
  // (lineup_save.jsx). Lineups are always editable; no force/reason needed.
  //
  // member is the squad-member object LineupNameInput hands back when the
  // operator picked one of the row's numbered entries (bc-dnst); it is
  // undefined for a typed/"+ Add" name, and buildInlineLineupWrite writes
  // by id rather than resolving by name when it is present.
  const submitInlineLineup = async ({ side, noticeKey, posKey, value, member }) => {
    const notify = lineupNotifier(noticeKey);
    setLineupNotice(null);
    // The name is typed for the team that plays this side as the pick begins.
    const write = beginLineupWrite(side);
    // True, with SIDE_TEAM_CHANGED_NOTICE under the row, once the side has been given
    // another team since the pick began: nothing more is written for it.
    const sideChangedNotice = sideChangedGuard(side, noticeKey);
    let putBack = () => {};
    // Whether this pick counts in namesResolving, and the name it shows while it waits
    // (an object, so a later pick at the same position is told apart).
    let counted = false;
    let waitingName = null;
    try {
      // bc-evts stage 3 review 2, R1 (the operator's rule: "ALL goes to the outbox
      // ... but never blocks the UI"): nothing here waits on the network but a typed
      // name's wait for the team's members (V1, below), and the name box is never
      // disabled. A side whose lineup this sheet never read is
      // refused at once (its rows would show empty positions that may not be, and
      // the operator would fill over fighters they cannot see) and read again in
      // the background, so the next pick can go.
      const teamId = sideSeen.current[side].team;
      if (!write.isRead()) {
        write.read(teamId).catch(() => {});
        notify("error", LINEUP_NOT_READ_NOTICE);
        return;
      }
      let current = write.held();
      // A pick at a position takes the place of a name still waiting there (a clear, a
      // retype, a member picked from the list): the waiting pick, once its wait is
      // over, writes nothing. A name typed again keeps what the position held before
      // the first, since the first was only ever shown.
      const superseded = waitingNamesRef.current[side].get(posKey);
      waitingNamesRef.current[side].delete(posKey);
      // A pick that takes a waiting name's place and is then not saved puts the position
      // back as it was before that name, which was only ever shown; a pick that waits
      // itself sets its own below.
      if (superseded) {
        putBack = () => {
          const now = write.held();
          if ((now?.positions?.[posKey] || "") === superseded.value && !now?.memberIds?.[posKey]) write.set(withLineupPosition(now, posKey, superseded.before));
        };
      }
      // A typed name is resolved against the side's members, so it waits for their read
      // (membersWaitRef, operator decision V1), bounded by the read's deadline: against
      // no list, a new name would be minted where the position's seeded slot is free,
      // and the name of a member the team has would be refused as a second one. While
      // it waits the row shows the name (on the lineup held, as a pick is shown while
      // its save is queued) and Finish, Record bout, End match, Close, Cancel, Prev and
      // Next wait for it, until its save is queued (namesResolving, as for a typed
      // representative). Without a list (the read failed or was not
      // answered, whatever the cause, the file the server cannot read included) the
      // name is placed by name only and no member is added; the note after the save
      // says so (U2). A member picked from the list needs no wait.
      const typed = !(member && member.id) && !!value;
      let listed = true;
      if (typed && !membersWaitRef.current[side].ended) {
        // The row shows the name while it waits: this position alone, over the lineup
        // held, so a name typed on another position meanwhile stays.
        const before = superseded ? superseded.before : current;
        waitingName = { value, before };
        write.set(withLineupPosition(current, posKey, { positions: { [posKey]: value }, memberIds: {} }));
        // A name shown while it waited that is then not saved (a refusal below) puts
        // this position back as it was, unless it has been changed again since; the
        // other positions stay as they are held then.
        putBack = () => {
          const now = write.held();
          if ((now?.positions?.[posKey] || "") === value && !now?.memberIds?.[posKey]) write.set(withLineupPosition(now, posKey, before));
        };
        // Counted until the save is queued (the finally below), not only for the wait:
        // a Finish or a Record bout tapped before that would go ahead of the save.
        setNamesResolving(n => n + 1);
        counted = true;
        // Shown over a server answer another pick on the side takes meanwhile (below).
        waitingNamesRef.current[side].set(posKey, waitingName);
        listed = await waitForMembers(membersWaitRef.current[side]);
        // Another pick has taken the position meanwhile: it is the one that stands, so
        // this one adds no member, saves nothing and says nothing (not even that the side
        // was given another team: the later pick says that).
        if (!mountedRef.current || waitingNamesRef.current[side].get(posKey) !== waitingName) return;
        if (sideChangedNotice()) return;
        // The lineup as it is held now, with this position as it was before the wait:
        // another name typed on the side meanwhile is in it, and this one is resolved
        // over the member the position held (a blank member picked by number is named).
        current = withLineupPosition(write.held(), posKey, before);
      } else if (typed) {
        listed = membersWaitRef.current[side].listed;
      }
      const byNameOnly = typed && !listed;
      // The list shown now, not the one this pick closed over: it can be older.
      const squad = membersShownRef.current[side];
      // A member write the server refuses later is said in this row (claimed), with
      // the member put back as it was (revertMember), while the sheet shows the side.
      const sideChanged = watchLineupSide(side);
      const onMemberRefusal = (failure, err) => {
        if (!mountedRef.current || sideChanged()) return false;
        if (err && err.revertMember) wroteSideMembers(side, [err.revertMember]);
        const composer = window.AdminLineupHelpers?.memberIdentityWarning;
        const warning = typeof composer === "function" ? composer([failure], false, teamSize) : "";
        notify("warn", warning || (err && err.message) || "");
        return true;
      };
      const built = await buildInlineLineupWrite(m.compId, teamId, current, squad, posKey, value, password, member,
        { resolve: listed, onMemberRefusal });
      // The member writes are the outbox's and answer at once, but the side can still be
      // given another team before they do: the lineup is then one the side no longer
      // carries, and nothing is written for it.
      if (sideChangedNotice()) return;
      // bc-dnst duplicate guard: buildInlineLineupWrite refuses entirely
      // (no write attempted) rather than doubling a member up across two
      // positions. Tell the operator which position already holds them and
      // leave the box exactly as it was.
      if (built.refused) {
        putBack();
        notify("error", alreadyPlacedNote(built.refused.name, lineupPositionLabel(built.refused.position, teamSize)));
        return;
      }
      const { positions: shown, memberIds: shownIds, changed, squad: nextSquad, failures } = built;
      // What the resolver named or added, as this device shows it now, stamped: the
      // list it was given can be older than the one shown by now, and the stamps
      // decide which copy of each member stands.
      wroteSideMembers(side, nextSquad);
      const body = changedLineupSave(shown, shownIds, changed);
      const hasMemberIds = Object.keys(body.memberIds).length > 0;
      // bc-evts M5: the save is an entry of the match's outbox, answered at once
      // (pending), queued after the member writes it names (putMatchLineup's
      // `after`). A refusal comes later: it is said in the row and the side is
      // read again, so the pick the sheet showed goes (claimed, so the outbox does
      // not say it a second time).
      const answer = await window.API.putMatchLineup(m.compId, teamId, m.id, body.positions, password, hasMemberIds ? body.memberIds : undefined, body.changed, {
        onRefusal: (err) => {
          // Claimed only when said here (R2): a sheet that has closed, or a side
          // given another team, says nothing, so the outbox raises its alert.
          if (!mountedRef.current || sideChanged()) return false;
          notify("error", err?.message || "Failed to update lineup");
          write.read(teamId).catch(() => {});
          return true;
        },
      });
      if (!mountedRef.current) return;
      // A write that landed answers the whole lineup the server holds now, shown as
      // it is. One handed to the outbox answers none: the pick is shown on the
      // lineup held, until the server's own announcement of the save is read (a read
      // never puts the old lineup back while the save is in the outbox).
      // The pick goes on the lineup held now, this position alone: another pick on the
      // side that resumed meanwhile (two names typed while the members were read) is
      // in it and stays.
      // The server's whole lineup, when the write landed, keeps the name of every other
      // pick on the side still on its way (its own save is not in it yet).
      const held = !!answer && (answer.queued || writePending(answer));
      let landed = answer;
      if (!held) {
        waitingNamesRef.current[side].forEach((shownName, key) => {
          if (key !== posKey) landed = withLineupPosition(landed, key, { positions: { [key]: shownName.value }, memberIds: {} });
        });
      }
      write.set(
        held ? withLineupPosition(write.held(), posKey, { positions: shown, memberIds: shownIds }) : landed,
        { fromServer: !held },
      );
      // A lineup the browser could not store, or one an older door queued, is held
      // on this device, not saved: say so in the row, the way every held write is
      // worded, and leave out the warning below, which begins "Lineup saved".
      if (answer && (answer.queued || writeHeldOnDeviceOnly(answer))) {
        notify("warn", queuedNotice(answer));
        return;
      }
      // bc-cse gap closure: the save is done, only its squad-member identity
      // attachment fell short, so this is the non-blocking warning tone, never
      // the error one. Said once the save has landed: it begins "Lineup saved".
      const warnIdentity = () => {
        const composer = window.AdminLineupHelpers?.memberIdentityWarning;
        if (typeof composer !== "function" || !mountedRef.current) return;
        const warning = composer(failures || [], byNameOnly, teamSize);
        if (warning) notify("warn", warning);
      };
      if (writePending(answer)) {
        answer.settled.then((stored) => { if (stored && !stored.discarded) warnIdentity(); }, () => {});
      } else {
        warnIdentity();
      }
    } catch (e) {
      putBack();
      notify("error", e?.message || "Failed to update lineup");
    } finally {
      if (waitingName && waitingNamesRef.current[side].get(posKey) === waitingName) waitingNamesRef.current[side].delete(posKey);
      if (counted && mountedRef.current) setNamesResolving(n => n - 1);
      write.end();
    }
  };

  const existingSub = m.subResults || [];
  // Reopening a saved bout: SubMatchResult.decision "fusensho" marks a
  // per-bout fusensho, and fusenshoSideFromSub works out which side was
  // awarded it, so the Fusensho button shows as pressed.
  const sideAName = nameOf(m.sideA);
  const sideBName = nameOf(m.sideB);
  // seedSubAt builds the local sub state for one position index from the
  // CURRENT match prop (existingSub is re-derived each render). Used for
  // the one-time initial seed below AND to extend the rows when the server
  // appends a kachinuki bout while the modal is open (growth effect after
  // the subs state declaration).
  const seedSubAt = (idx, rows = existingSub) => {
      const pos = idx === daihyosenIdx ? DAIHYOSEN_POSITION : idx + 1;
      const existing = rows.find(s => s.position === pos);
      const fusensho = fusenshoSideFromSub(existing);
      // reconcileFoulsAtOpen mirrors ScoreEditorModal: pre-fix builds
      // stored the cumulative raw foul count alongside the already-awarded
      // H in the opponent's ippon array. The counter now means "outstanding
      // fouls not yet discharged" and any missing discharged H's in the
      // opponent's pts are topped up (defensive against legacy/imported data).
      const rawAFouls = existing ? existing.hansokuA || 0 : 0;
      const rawBFouls = existing ? existing.hansokuB || 0 : 0;
      const seedAPts = existing ? realIppons(existing.ipponsA) : [];
      const seedBPts = existing ? realIppons(existing.ipponsB) : [];
      const reconA = reconcileFoulsAtOpen(rawAFouls, seedBPts);
      const reconB = reconcileFoulsAtOpen(rawBFouls, seedAPts);
      return {
        // The row's POSITION, carried on the row itself. Everything else here
        // is scoring state; this is identity, and it exists because `positions`
        // can change SHAPE under a mounted editor (a kachinuki append, a
        // daihyosen added or deleted on another device, a late teamSize). Index
        // alignment survives none of those on its own — the daihyosen sits at
        // the tail, so a tail change silently re-points a row at a different
        // position — and buildPatch derives `position` from the index, so a
        // mis-aligned row is not a display glitch but a wrong row on the wire.
        // Reconciliation below matches on this and never on the index.
        // Stripped from the wire: buildPatch names every field it sends.
        _pos: pos,
        aPts: reconB.opponentPts,
        bPts: reconA.opponentPts,
        aFouls: reconA.outstandingFouls,
        bFouls: reconB.outstandingFouls,
        fusensho,
        // Operator-marked hikiwake. Seed from the persisted decision: a
        // kachinuki bout recorded as a 0-0 hikiwake carries decision
        // "hikiwake" with no points, and seeding false here made it look
        // UNPLAYED to subBoutHasBeenPlayed, so the modal re-selected it
        // as the current bout and the next autosave rewrote the server
        // log (UAT: a recorded draw was lost and the appended placeholder
        // dropped). A fresh/unrecorded bout stays false.
        draw: existing?.decision === "hikiwake",
        // mp-gmcg: per-bout encho count for a KACHINUKI numbered bout (a
        // knockout tie on the final pairing goes to overtime on that same
        // bout; daihyosen does not exist in kachinuki). Seeded from the
        // persisted sub so re-opens keep the overtime marker. The daihyosen
        // row's encho is handled separately (daihyosenEnchoFields).
        encho: idx === daihyosenIdx ? 0 : (existing?.encho?.periodCount || 0),
        // bc-dhrp: the representative bout's picks start from the stored row, so a
        // saved pick is the editor's own value and round-trips. Numbered rows carry
        // no such keys.
        ...(idx === daihyosenIdx ? {
          aMemberIdOverride: existing?.sideAMemberId || "",
          bMemberIdOverride: existing?.sideBMemberId || "",
        } : {}),
      };
  };
  // The LIVE baseline: what the SERVER currently holds for every visible
  // position, re-derived each render. This used to be a ref frozen at mount,
  // which made isDirty mean "differs from what this editor opened with" — and
  // since nothing ever re-based it, a single tap left the editor dirty FOREVER,
  // even after its own autosave landed and the server agreed. Any re-seed gated
  // on "operator has nothing unsaved" was therefore dead from the operator's
  // first tap onward, which is exactly when another device's result arrives
  // (bc-tsub). Derived, it cannot go stale, and isDirty now means what the
  // individual editor's has always meant: local state differs from the server
  // NOW. It also removes a ref that was mutated during render.
  const serverSubs = positions.map((_, idx) => seedSubAt(idx));
  const [subsRaw, setSubs] = useState(serverSubs);
  // `positions` can change SHAPE under a mounted editor, in BOTH directions,
  // so the local board is reconciled against it (reconcileRowsToPositions).
  // RENDER-SYNCHRONOUS because this very render already indexes subs for the
  // new positions — an effect would run after the crash.
  // While running the rows ARE the board's (serverSubs is seeded from it): a
  // gesture is a tap, never a local edit of a row. The one thing the board's row
  // cannot say is the score a per-bout fusensho set aside (the server's replay
  // keeps it, a copy of the match does not): a fusensho tapped here keeps it
  // beside the row (fusenshoSnaps) while the row still holds that fusensho, so
  // the other side's Fusensho is refused and explains itself as it did before
  // taps (fusenshoAllowed, fusenshoButtonTitle). The losing side's points follow
  // the row, as a mark taken off them moves the snapshot (applyBoutScoreEdit).
  // State, since the render reads it: each change is set beside the tap that
  // moves the board, in the same handler, so it lands in the same render.
  const [fusenshoSnaps, setFusenshoSnaps] = useState(() => new Map());
  const withFusenshoSnapshots = (rows) => rows.map((row) => {
    const snap = fusenshoSnaps.get(`${mHost.id}\u0000${row._pos}`);
    if (!snap || !row.fusensho || row.fusensho !== snap.side) return row;
    const lost = snap.side === "a" ? "bPts" : "aPts";
    return { ...row, _preFusensho: { ...snap.pre, [lost]: row[lost] } };
  });
  const subs = tapMode ? withFusenshoSnapshots(serverSubs) : reconcileRowsToPositions(subsRaw, serverSubs);
  useLayoutEffect(() => { sheetRowsRef.current = { subs, serverSubs, setSubs }; }, [subs, serverSubs, setSubs]);
  // The representative bout's row is one group (bout:-1) for the score, the overtime
  // count and the Ht verdict. Taking the count or the verdict from the server agrees with
  // that row, unless this sheet's draft holds an unsaved edit of the row's score (those
  // adopts take no score). The per-row adopt below agrees with the row when it takes
  // the row itself. Called from the adopts
  // declared above, at effect time, when this render's boards are all declared.
  const agreeRepBoutIfNotHeld = () => {
    if (daihyosenIdx < 0) return;
    const shown = subs[daihyosenIdx];
    const served = serverSubs[daihyosenIdx];
    if (shown && served && withoutRepPicks(shown) === withoutRepPicks(served)) claimChanged.agree(boutGroup(DAIHYOSEN_POSITION));
  };
  // Two kinds of write reach `subs`, and one arming rule has to tell them
  // apart: the OPERATOR editing (which disarms Finish/End and closes an open
  // reason prompt, because what they were about to confirm has changed under
  // them), and this editor FOLLOWING the server (which must not, or a bout
  // recorded on another court would silently discard a half-typed audit note).
  // Array identity cannot distinguish them, so operator writes go through here
  // and bump a counter the disarm effect keys on; the adopt and the shape
  // reconciliation above use the bare setSubs. A new operator-driven mutation
  // that reaches for setSubs directly is therefore visibly out of pattern.
  const [operatorEditSeq, setOperatorEditSeq] = useState(0);
  const setSubsByOperator = (updater) => { setSubs(updater); setOperatorEditSeq(n => n + 1); };
  // updateSub is the single choke-point for every edit of the local draft of a
  // match that is NOT running (pts add/remove, fouls, fusensho, draw, picks).
  // A running match's gestures are taps (emitBoutTap) and never reach it.
  // Reconcile INSIDE the write, not in a separate commit effect. `idx` indexes
  // the board the operator is looking at, so the write has to land on the same
  // one the render produced; against a stale `prev` an append lands nowhere and
  // the tap is silently lost. Doing it here means the operator can never edit a
  // row that is not theirs to edit, without a second mechanism racing the
  // render to commit the shape first.
  // The same edit ends a refused Fusensho's explanation (fusenshoRefusal): it
  // shows from the refused tap until the operator next edits any bout row, so
  // re-entering the points that caused the refusal does not bring it back
  // untapped. The server re-seed never comes through here (it uses setSubs).
  const updateSub = (idx, fn) => {
    setSubsByOperator(prev => {
      const rows = reconcileRowsToPositions(prev, serverSubs);
      return rows.map((s, i) => i === idx ? fn(s) : s);
    });
    setFusenshoRefusal("");
  };
  // pickSub: the edit a fighter or representative pick makes (pickManualBoutName,
  // pickDaihyosenRepresentative, which take it as their `updateSub`). On a running
  // match it is a tap: the row the pick leaves, read against the row it was made on,
  // is a rep.pick for a representative pick (`opts.repPickSide`) or a bout.fighter
  // for a kachinuki bout's fighter. Off running it edits the draft.
  const pickSub = (idx, fn, opts) => {
    if (!tapMode) { updateSub(idx, fn); return; }
    const prev = withBoardFighters(idx);
    const next = fn(prev);
    const pos = prev._pos;
    if (opts?.repPickSide) {
      const side = opts.repPickSide;
      emitBoutTap({ kind: REP_PICK, pos: DAIHYOSEN_POSITION, side, memberId: next[`${side}MemberIdOverride`] || "" });
      return;
    }
    for (const side of ["a", "b"]) {
      const name = next[`${side}Name`] || "";
      const memberId = next[`${side}MemberIdOverride`] || "";
      if (name === (prev[`${side}Name`] || "") && memberId === (prev[`${side}MemberIdOverride`] || "")) continue;
      emitBoutTap({ kind: BOUT_FIGHTER, pos, side, name, memberId });
    }
  };
  // The board's row at idx with its fighters in the draft's keys (aName and
  // aMemberIdOverride), the shape the pick helpers read and write: a rename of a
  // blank member picked on the row starts from the member the server's row holds.
  const withBoardFighters = (idx) => {
    const s = subs[idx];
    if (idx === daihyosenIdx) return s;
    const row = existingSub.find((r) => r && r.position === s._pos) || {};
    return { ...s, aName: row.sideA || "", bName: row.sideB || "", aMemberIdOverride: row.sideAMemberId || "", bMemberIdOverride: row.sideBMemberId || "" };
  };

  // updateSubScore: a scoring edit on a bout row (points, fouls, a keyboard
  // waza). applyBoutScoreEdit decides what it leaves: a fought score ends the
  // row's fusensho and its draw, except taking a mark off the side the
  // fusensho went against, a correction that keeps it.
  const updateSubScore = (idx, fn) => updateSub(idx, prev => applyBoutScoreEdit(prev, fn(prev)));

  // A member whose add never landed (team-member-dropped, stage 3 review 4, G1)
  // is taken off every row that picked it here: a representative pick is
  // cleared, a numbered row keeps its fighter's name and loses the id, as the
  // outbox takes it off the queued score writes. Read through a ref, so the
  // listener (registered above, for the side lists) sees this render's rows.
  // On a running match the picks are taps: the outbox takes the id off a queued
  // one itself (mintedStrip), so the sheet has nothing of its own to drop.
  // Set as each render commits (a layout effect), never during render.
  useLayoutEffect(() => {
    dropMemberPicksRef.current = (memberId) => {
      if (tapMode) return;
      subs.forEach((row, idx) => {
        if (!row) return;
        for (const side of ["a", "b"]) {
          if (row[`${side}MemberIdOverride`] !== memberId) continue;
          if (idx === daihyosenIdx) pickDaihyosenRepresentative({ idx, side, updateSub }, null);
          else updateSub(idx, prev => ({ ...prev, [`${side}MemberIdOverride`]: "" }));
        }
      });
    };
  });

  // Per-bout Fusensho: the present side is awarded the bout 2-0 as maru
  // marks; the other side keeps what it had struck (applyFusenshoToggle).
  // Re-clicking the active side undoes the fusensho and restores the score
  // that existed before fusensho was applied (the operator's intent on the
  // active button is "undo this"). Clicking the OTHER side while fusensho
  // is active is a side-switch; the original pre-fusensho snapshot is
  // preserved so a later untoggle still restores the genuine prior state.
  // A refused fusensho (the other side already won the bout) never gets here:
  // its button stays tappable (aria-disabled, fusenshoAllowed), and the tap
  // shows the reason under that side instead (fusenshoRefusal) until the next
  // bout-row edit clears it (updateSub).
  // On a running match the toggle is one bout.decision tap: a fusensho for the side,
  // or "clear" on the side already pressed (the undo).
  const setFusenshoFor = (idx, side) => {
    if (tapMode) {
      const s = subs[idx];
      const key = `${mHost.id}\u0000${s._pos}`;
      if (s.fusensho === side) {
        setFusenshoSnaps((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
        emitBoutTap({ kind: BOUT_DECISION, pos: s._pos, value: "clear" });
        return;
      }
      // The score this fusensho sets aside, as applyFusenshoToggle takes it.
      const pre = applyFusenshoToggle(s, side)._preFusensho;
      if (pre) setFusenshoSnaps((prev) => new Map(prev).set(key, { side, pre }));
      emitBoutTap({ kind: BOUT_DECISION, pos: s._pos, side, value: "fusensho" });
      return;
    }
    updateSub(idx, prev => applyFusenshoToggle(prev, side));
  };

  // Toggle an operator-marked hikiwake (draw) for a sub-bout. Marking a draw
  // clears any fusensho; editing scores/fouls later clears the draw flag (see
  // rowSides setters), mirroring how fusensho behaves. On a running match it is a
  // bout.decision tap: "hikiwake" on a bout that is not a tie, "clear" on one the
  // tie alone makes played. A level bout with points, fouls or overtime is a
  // hikiwake by its score (the server derives it, so the toggle reads pressed), and
  // a clear would change nothing there, so nothing is sent.
  const setDrawFor = (idx) => {
    if (tapMode) {
      const s = subs[idx];
      if (!s.draw) { emitBoutTap({ kind: BOUT_DECISION, pos: s._pos, value: "hikiwake" }); return; }
      if (!subBoutHasBeenPlayed({ ...s, draw: false })) emitBoutTap({ kind: BOUT_DECISION, pos: s._pos, value: "clear" });
      return;
    }
    updateSub(idx, prev => ({ ...clearFusensho(prev), draw: !prev.draw }));
  };

  // The scoring gestures on a bout row. On a running match each is one tap, read
  // against the live board (liveBoardRow), so a gesture past the cap or with
  // nothing to take sends nothing; off running each edits the draft.
  const addBoutPoint = (idx, side, letter) => {
    const s = subs[idx];
    if (tapMode) {
      const row = liveBoardRow(s._pos);
      if (!row) return;
      const a = realIppons(row.ipponsA || []);
      const b = realIppons(row.ipponsB || []);
      if ((side === "a" ? a : b).length >= MAX_IPPONS_PER_SIDE || isBoutDecided(a, b)) return;
      emitBoutTap({ kind: IPPON_ADD, pos: s._pos, side, letter });
      return;
    }
    const key = side === "a" ? "aPts" : "bPts";
    updateSubScore(idx, prev => (prev[key].length >= MAX_IPPONS_PER_SIDE ? prev : { ...prev, [key]: [...prev[key], letter] }));
  };
  const removeBoutMark = (idx, side, slot) => {
    const s = subs[idx];
    if (tapMode) {
      // ippon.remove names the mark by its id; a mark the board holds no id for
      // cannot be named, so the tap sends nothing, and a maru (a fusensho's) is
      // never removable this way.
      const row = liveBoardRow(s._pos);
      if (!row) return;
      const shown = realIppons((side === "a" ? row.ipponsA : row.ipponsB) || []);
      const target = shownMarkIds(row, side)[slot];
      if (!target || shown[slot] === DEFAULT_WIN_IPPON) return;
      emitBoutTap({ kind: IPPON_REMOVE, pos: s._pos, side, target });
      return;
    }
    const key = side === "a" ? "aPts" : "bPts";
    updateSubScore(idx, prev => ({ ...prev, [key]: prev[key].filter((_, j) => j !== slot) }));
  };
  const addBoutFoul = (idx, side) => {
    const s = subs[idx];
    if (tapMode) { emitBoutTap({ kind: FOUL_ADD, pos: s._pos, side }); return; }
    updateSubScore(idx, prev => {
      const own = side === "a" ? "aFouls" : "bFouls";
      const opp = side === "a" ? "bPts" : "aPts";
      const r = applyFoulIncrement(prev[own], prev[opp], prev[side === "a" ? "aPts" : "bPts"]);
      return { ...prev, [own]: r.fouls, [opp]: r.opponentPts };
    });
  };
  const removeBoutFoul = (idx, side) => {
    const s = subs[idx];
    const own = side === "a" ? "aFouls" : "bFouls";
    if (tapMode) {
      if ((s[own] || 0) > 0) emitBoutTap({ kind: FOUL_REMOVE, pos: s._pos, side });
      return;
    }
    updateSubScore(idx, prev => ({ ...prev, [own]: nextFoulOnDecrement(prev[own]) }));
  };

  // Hansoku Hs are already in the pts arrays (folded in by
  // applyFoulIncrement at the 2-foul boundary), so totals are just the
  // pts length. No separate hansoku tally is needed in the live view.
  // A bout the operator marked as a draw has no winner, so it counts as a
  // hikiwake for IV/PW and serialises with decision="hikiwake". The winner
  // itself comes from boutWinnerSide — the one winner rule, shared with the
  // kachinuki band and End-match derivation.
  const subTotals = subs.map((s, i) => {
    // Counted through the shared realIppons filter, like the individual editor's
    // totals, the scoreboard's hanteiTied and Go's countScoringIppons. Raw
    // .length disagreed with all three on a row holding a placeholder or empty
    // cell: the editor read 2-1 (hantei panel hidden, verdict dropped by
    // boutWinnerSide) while the scoreboard read 1-1 and rendered the Ht for the
    // very same bout.
    const aT = realIppons(s.aPts).length;
    const bT = realIppons(s.bPts).length;
    // The daihyosen row is the only bout that can carry a hantei verdict;
    // boutWinnerSide itself enforces the tied-scoreline gate.
    const winner = boutWinnerSide({
      aCount: aT, bCount: bT, draw: s.draw, fusenshoSide: s.fusensho,
      hanteiSide: i === daihyosenIdx ? daihyosenHantei : "",
    });
    return { aTotal: aT, bTotal: bT, winner, draw: !!s.draw };
  });

  // Who the SERVER says won a bout, through the same one winner rule as
  // subTotals above (the local-state answer). Only the re-seed needs this, to
  // re-baseline an open correction against the row it is about to adopt; the
  // hantei input is the RECORDED side for the same reason.
  const serverBoutWinner = (idx) => {
    const s = serverSubs[idx];
    if (!s) return null;
    return boutWinnerSide({
      aCount: realIppons(s.aPts).length,
      bCount: realIppons(s.bPts).length,
      draw: s.draw,
      fusenshoSide: s.fusensho,
      hanteiSide: idx === daihyosenIdx ? recordedDaihyosenSide : "",
    });
  };

  // mp-4pc: the daihyosen row (when present) is excluded from IV/PW: it
  // is a tiebreaker, not an individual victory. Its own winner (hantei
  // side first, then score) decides the encounter.
  let ivA = 0, ivB = 0, pwA = 0, pwB = 0;
  subTotals.forEach((s, i) => {
    if (i === daihyosenIdx) return;
    if (s.winner === "a") ivA++;
    else if (s.winner === "b") ivB++;
    pwA += s.aTotal;
    pwB += s.bTotal;
  });
  // Hantei applies only to a tied daihyosen scoreline (FIK 7-5 / 29-6);
  // otherwise the bout is decided by ippons like any other. Through the shared
  // hanteiTied so this gate, the scoreboard's and Go's cannot answer differently.
  const daihyosenTied = hasDaihyosen && hanteiTied(subs[daihyosenIdx].aPts, subs[daihyosenIdx].bPts);
  // The hantei verdict is already folded into the winner by boutWinnerSide
  // (hanteiSide input): subTotals[daihyosenIdx].winner IS the daihyosen
  // verdict, so no overlay variable exists to re-attach one to.
  const teamWinner = hasDaihyosen
    ? (subTotals[daihyosenIdx].winner || null)
    : (ivA > ivB ? "a" : ivB > ivA ? "b" : pwA > pwB ? "a" : pwB > pwA ? "b" : null);

  // Finish guard: recording a team result is the highest-stakes action here, so
  // it gets the same deliberate gate Cancel already has (the dirty-discard
  // confirm). One tap arms and surfaces the computed verdict on the button; a
  // second tap commits. Any score change disarms so the operator can never
  // confirm a stale verdict. Keyboard Enter is left direct: it's deliberate,
  // unlike an accidental brush on a tablet. (a-vs-b is AKA-vs-SHIRO; the band
  // and this label read SHIRO–AKA to match the sheet's left-right order.)
  // bc-dtfn: the arm-then-confirm guards dwell, so the bounce of the arming
  // tap cannot commit (tap_guard.jsx). The confirm itself (finishArmed) is
  // declared above, before the effects that disarm it.
  // A knockout encounter cannot end in a draw: a tie is resolved by a
  // representative bout (daihyosen), not recorded as hikiwake. So in a KO phase
  // a null teamWinner is never "DRAW": it's "DAIHYOSEN" once there's a scored
  // tie to break, or simply pending ("-") before any bout lands. Only pool
  // matches read a null winner as a true draw.
  // A drawn (hikiwake) sub-bout produces no IV or PW but is still a landed
  // result, so a KO encounter tied solely on 0–0 draws must read "DAIHYOSEN",
  // not pending ("-"). teamEncounterHasResult folds those draws in.
  const teamHasAnyScore = teamEncounterHasResult({ ivA, ivB, pwA, pwB, subTotals, daihyosenIdx });
  // bc-kcsh: a match a recorded withdrawal (kiken/fusenpai) ended was decided
  // by that ruling, not by its bouts, which stopped when it was recorded, so
  // reading the band off them said DRAW over a won match. While the withdrawal
  // is in force the band states the RECORDED result instead: the side the
  // ruling leaves as the winner (the other side from withdrawnKeyOf, the same
  // answer as the Recorded line and the header's Kiken/Fus. mark) in the
  // band's own wording, and the decision under it (withdrawalLabel). That is
  // also the result Save correction keeps (keepsWithdrawal writes m.winner).
  // teamWinner itself is left alone (the Finish gates below read it, and
  // Finish is refused while a withdrawal is in force anyway).
  //
  // bc-tmfn: IV/PW no longer "stay the bout-derived figures" while a
  // withdrawal is in force -- every bout the withdrawal left with no result
  // of its own is credited to the OTHER side (a fusensho bout's score), as the header's
  // Kiken/Fus. mark and every other surface (the viewer card's summary row,
  // the TV headline, the list rows) already read it. The band below reads
  // the SAME credited totals: `unscoredBouts`, computed once here, is fed
  // to unfinishedTeamBoutsMessage's Finish-refusal gate below (which STILL
  // never fires while a withdrawal is in force -- keepsWithdrawal blanks
  // `unfinishedBouts`, not `unscoredBouts`) and to creditedTotals (the ONE
  // owner of "what a credited bout is worth", team_default_credit.jsx),
  // which awards the OTHER side from decisionBy, IV+1/PW+2 per bout.
  const unscoredBouts = unfinishedTeamBouts({ subs, teamSize });
  const recordedWithdrawal = withdrawalInForce(m);
  // Remove withdrawal (operator ruling 2026-10-03: a fix must leave the match
  // resolved): the operator takes the recorded ruling off in this editor and
  // Save correction sends the bouts' own result with clearWithdrawal, which
  // replaces the ruling on the server. Nothing is sent before that save.
  // Kachinuki is never offered it: a finished kachinuki encounter has no Save
  // correction (its result is the last bout's, through End match), so it
  // keeps Clear withdrawal and reopen alone (enabled: !isKachinuki, stated
  // once here). The removal, and when it ends, is useWithdrawalRemoval's;
  // rulingShown is the one answer every read site below asks ("is the
  // recorded ruling still what this editor shows"). Undo, or the ruling
  // moving under a pending removal, puts the recorded result back, bouts
  // included.
  const {
    removing: removingWithdrawal, rulingShown, removal: withdrawalRemoval,
    patchBlock: clearWithdrawalBlock,
  } = useWithdrawalRemoval({
    match: m,
    enabled: !isKachinuki,
    held: pendingWrite,
    onUndo: () => {
      setSubs(serverSubs);
      setFinishRefused(false);
      // The whole board is the server's again, so the editor agrees with every row
      // and with both representative picks, which ride the board as their own
      // groups: left unagreed, a pick built into an earlier write that has not
      // echoed back would still be what the next build is compared against, and
      // that build would name the group again under a newer stamp.
      for (const ss of serverSubs) claimChanged.agree(boutGroup(ss._pos));
      claimChanged.agree(GROUP_REP_PICK_A);
      claimChanged.agree(GROUP_REP_PICK_B);
    },
    onReset: () => setFinishRefused(false),
  });
  const withdrawalWinner = rulingShown ? ({ a: "b", b: "a" }[withdrawnKeyOf(m)] || null) : null;
  const teamVerdictText = withdrawalWinner
    ? teamResultLabel({ teamWinner: withdrawalWinner })
    : teamResultLabel({ teamWinner, isKnockoutPhase, hasAnyScore: teamHasAnyScore, isKachinuki });
  // Block Finish while a KO encounter has no winner: the operator must add and
  // score a daihyosen first (the affordance below). Pool draws stay finishable.
  // saveEndsTheMatch is the one input the block and the button's label both
  // read: a running match's Finish ends it, a correction of a finished one
  // does not (its result is already on record), EXCEPT a removed withdrawal,
  // whose save hands the result to the bouts, which can tie. That save is
  // still a correction (Save correction, with its reason) but must not end a
  // knockout tied, so the label says "Needs a winner" whenever the block
  // holds, before it says "Save correction", in the order the individual
  // editor's label already reads them.
  const saveEndsTheMatch = !isComplete || removingWithdrawal;
  const koTieBlocked = isKoTieBlocked({ isKnockoutPhase, teamWinner, isComplete: !saveEndsTheMatch });
  // A representative bout is fought on the court, and the server judges a
  // tie on the STORED match, which still holds the withdrawal until this
  // save, so the add is refused during a removal. A tied knockout is "more
  // fighting left": it is fixed by Clear <decision> (named through
  // decisionWord, bc-cse: "withdrawal" is never the operator's word for a
  // recorded kiken/fusenpai/fusensho), and both the block's title and the
  // representative-bout panel say so. Neither promises "and reopen" or
  // "back on the court": the server may return the match to the queue
  // instead of straight to running (a fusensho, or a chained fusenpai whose
  // bar moves on, see RecordedWithdrawal above), so the one thing both
  // sentences can truthfully say is that the button fights the tie, not
  // where it lands first.
  const decisionNoun = decisionWord(m.decision) || "withdrawal";
  const koTieTitle = removingWithdrawal
    ? `A knockout match can't be a draw: undo, then use Clear ${decisionNoun} to fight a representative bout`
    : "A knockout match can't be a draw: add and score a daihyosen to decide a winner";
  // bc-tmfn: Finish (and Save correction: corrections are not exempt) refuses
  // while a numbered bout has no result. Kachinuki ends on End match instead.
  // The refusal is shown once the operator taps Finish, and then follows the
  // board live: it names fewer bouts as they are scored and goes away when
  // none remain. The server refuses the same write with the same words.
  // A correction to a match a withdrawal ended is not refused: that write
  // keeps the recorded kiken/fusenpai (operator ruling 2026-09-24, "Save
  // correction should just save what the operator enters"), so the bouts
  // nobody fought after it are not a finish (engine.KeepsWithdrawalRuling).
  // Removing a withdrawal recorded by mistake is either Remove withdrawal
  // (removingWithdrawal: the same Save correction, now with every bout
  // needing a result like any finish) or Clear withdrawal and reopen
  // (RecordedWithdrawal), after which the match is running. A kachinuki
  // encounter a withdrawal decided gets the same line and control, in place
  // of its plain Reopen (canReopenKachinukiMatch), but no Save correction, so
  // keepsWithdrawal (which shapes that save) stays off for it.
  // Remove withdrawal ends it: the bouts nobody fought are rows to fill
  // again (the server's team finish gate applies to that save), with no
  // credit and no kept winner.
  const keepsWithdrawal = rulingShown && !isKachinuki;
  // bc-tmfn: the band's IV/PW (ts.iv/ts.pw below, via teamSides) include the
  // credited bouts while keepsWithdrawal holds. bc-cse: withdrawalInForce
  // now DELEGATES to isTeamDefaultWinDecision (team_default_credit.jsx), so
  // this is no longer narrower than all of kiken, fusenpai and fusensho -- it covers
  // fusensho too, which the team editor CAN reach: BarredMatchNotice
  // (mounted below) records a match-level fusensho for the opponent of a
  // competitor already barred elsewhere. keepsWithdrawal stays !isKachinuki
  // because that credit never applies to kachinuki (team_default_credit.jsx's
  // own exclusion); it reuses the SAME condition that already governs the
  // header's Kiken/Fus. mark (WithdrawalMarkedName) and the Recorded line
  // (RecordedWithdrawal) here.
  if (keepsWithdrawal) {
    const credit = creditedTotals(unscoredBouts.length, creditedSideKey(m));
    ivA += credit.ivA; ivB += credit.ivB; pwA += credit.pwA; pwB += credit.pwB;
  }
  const unfinishedBouts = (isKachinuki || keepsWithdrawal) ? [] : unscoredBouts;
  const [finishRefused, setFinishRefused] = useState(false);
  const finishRefusal = finishRefused && unfinishedBouts.length > 0
    ? unfinishedTeamBoutsMessage(teamSize, unfinishedBouts)
    : "";
  // Returns true when Finish must not proceed, and surfaces why.
  const refuseUnfinishedFinish = () => {
    if (unfinishedBouts.length === 0) return false;
    setFinishRefused(true);
    setFinishArmed(false);
    return true;
  };
  // While a kachinuki match is being fought, the primary actions record
  // the current BOUT (running write + kachinukiBoutFinal flag) or END the
  // match (operator-led, mp-gmcg): completion is never inferred from
  // roster exhaustion, so a running match: including one that carries a
  // "kachinuki-exhaustion" sub decision after a reopen: is always in bout
  // mode. koTieBlocked does NOT apply to a bout submit (a bout hikiwake is
  // legitimate; the match is not being completed); End match has its own
  // knockout-tie gate via deriveKachinukiEndOutcome.
  const kachinukiBoutMode = isKachinukiBoutMode({ isKachinuki, isComplete, hasDaihyosen });
  // The audit prompt that can take over the footer (a correction's reason),
  // from the reasonPromptKind selector. It also hides the footer's own
  // nav+actions below. isComplete is the state that makes it meaningful at
  // all, so a stale kind closes itself rather than hanging over a footer it no
  // longer belongs to. Ending a REOPENED match asks for no reason (operator
  // ruling 2026-09-25: a match can be reopened without any reason, and nothing
  // is gated on that), so there is no second prompt for it.
  const correctionPromptOpen = reasonPromptKind === "correction" && isComplete;
  // Rows to render: kachinuki shows only bouts that exist in the server log
  // (kachinukiVisiblePositions handles the bout-1 bootstrap, the running
  // current-bout selection, the correction show-all branch, and the
  // always-visible daihyosen slot); fixed-format matches keep all positions.
  // Computed once here and shared by the Record-bout guard below and the
  // render body.
  // bc-kfnl (operator ruling 2026-09-24): the advisory line above the live bout,
  // each side's fighter on, fighters left and who is next. The queue is read from
  // the server (engine.KachinukiRoster, the same call that appends the next
  // pairing, which also picks out each side's fighter on) and keyed on a VALUE,
  // never on `m`, which every broadcast re-creates: the match id, the bout
  // log's fighters and recorded marks, and the result of every bout the server
  // reads one from, i.e. not the live bout's until Record bout records it
  // (kachinukiRosterKey: the server keeps both fighters of the bout being
  // fought on whatever its score, so a live point reads nothing, and Record
  // bout, which marks the bout recorded even when a side has nobody left and
  // nothing is appended, re-reads once), and the two lineups AS THE SERVER LAST
  // ANSWERED THEM (servedLineupsKey: the roster is read from the stored
  // lineups, so a save that only reached the outbox reads nothing until it
  // lands, and then once). The first read waits until both lineup reads have
  // settled (lineupsSettled, which a side given another team clears until its
  // new team's lineup is read), so a mount reads once rather than once before
  // and once after its lineups land. A roster read for another key is not shown, so the
  // line never lags a recorded bout. The key is the SERVER's copy (mFeed), never
  // the board: an own Start shows bout 1's fighters before the server holds
  // them, and a read keyed on that copy was answered "nobody on" with nothing
  // after it to read again, since the server's copy then carried the same
  // fighters. A failed read is null
  // (fetchKachinukiRoster never throws) and shows no line; it keeps the last
  // answer for the closing below. It feeds no verdict
  // and does not arm End match. Its one other reader is the closing of a
  // recorded last bout (bc-kbrc, coordinator decision 2026-10-11): only when
  // this read says a side's lineup has nobody left does the bout Record bout
  // recorded turn read-only, with the line naming that side (a team with no
  // saved lineup fights in member number order, so its queue counts as a
  // lineup's, bc-kno1); under a read's `warning`, or before the read lands, the
  // bout stays live exactly as before.
  // The key also folds in both teams' members as this sheet holds them (id,
  // number and name, as a value): with no lineup, or a lineup with empty
  // places, the server fields members by member number (bc-kno1), so a member
  // added or named since the last read changes the answer.
  const kachinukiRosterReadKey = kachinukiBoutMode && m.compId && m.id && lineupsSettled
    ? `${kachinukiRosterKey(mFeed.id, mFeed.subResults)}#${servedLineupsKey}#${kachinukiMembersKey(squadA)}#${kachinukiMembersKey(squadB)}`
    : "";
  // The stored log's last numbered bout when Record bout has recorded it, as
  // `${matchId}|${position}`, else "": the bout a kept roster answer may close.
  const kachinukiRecordedLastKey = (() => {
    const last = lastNumberedBout(m.subResults);
    return last && last.recorded === true ? `${m.compId || ""}|${m.id || ""}|${last.position}` : "";
  })();
  const [kachinukiRoster, setKachinukiRoster] = useState(null);
  const recordedLastKeyRef = useLatestRef(kachinukiRecordedLastKey);
  // The roster warnings already shown, by `${compId}|${matchId}|${warning}`, for
  // the life of the sheet. The read's answer carries a `warning` when
  // team-members.yaml or lineups.yaml could not be read (operator decisions Q5
  // and L1, bc-kno1); it is shown as a warning toast ONCE per match per
  // sentence. The toast's id dedupes only while it is shown or queued, and the
  // roster is read again after every Record bout, so the sheet remembers what
  // it has shown and does not push it again once the operator has dismissed it.
  const rosterWarningsShownRef = useRef(new Set());
  useEffect(() => {
    const api = window.API;
    // No read to make (not in bout mode, the lineups not settled): the last
    // answer is kept, it is only shown for the key it was read for and only
    // closes a bout of the match it was read for (below).
    if (!kachinukiRosterReadKey || !api || typeof api.fetchKachinukiRoster !== "function") {
      return undefined;
    }
    let live = true;
    const key = kachinukiRosterReadKey;
    const closesKey = recordedLastKeyRef.current;
    Promise.resolve()
      .then(() => api.fetchKachinukiRoster(m.compId, m.id))
      .then(
        // A failed read (null, or a rejection) keeps the previous answer.
        (roster) => {
          if (!live || !roster) return;
          setKachinukiRoster({ key, closesKey, roster });
          const warning = typeof roster.warning === "string" ? roster.warning.trim() : "";
          const shownKey = `${m.compId}|${m.id}|${warning}`;
          if (!warning || rosterWarningsShownRef.current.has(shownKey)) return;
          rosterWarningsShownRef.current.add(shownKey);
          pushToast(warning, "warning", { id: `kachinuki-roster-warning:${m.compId}:${m.id}:${warning}` });
        },
        () => {},
      );
    return () => { live = false; };
  }, [kachinukiRosterReadKey, m.compId, m.id, recordedLastKeyRef]);
  // The roster read for the bout log on screen, or null (none, failed, or a
  // read for another key still out). The advisory line shows only this one, so
  // it never lags a recorded bout.
  const kachinukiRosterShown = kachinukiRoster && kachinukiRoster.key === kachinukiRosterReadKey
    ? kachinukiRoster.roster : null;
  // bc-kbrc, review round 3: what closes a recorded last bout is the last
  // answer that LANDED for that same recorded bout of this match, kept while a
  // newer read is out or after one fails (stale-while-revalidate), so a lineup
  // re-read never reopens the bout under the operator's finger. Only a read
  // that lands with another answer changes it. The stored log decides first,
  // at once: an answer is kept only for the recorded last bout it was read
  // for, so a bout un-recorded or removed, another match, or a new live row is
  // decided from the stored data whatever the kept answer said.
  const kachinukiRosterForClose = kachinukiRosterShown
    || (kachinukiRoster && kachinukiRecordedLastKey && kachinukiRoster.closesKey === kachinukiRecordedLastKey
      ? kachinukiRoster.roster : null);
  // bc-kbrc: the words of the no-pairing line, or null when the roster does not
  // say a side's lineup has nobody left.
  const kachinukiNoPairing = kachinukiNoPairingText(kachinukiRosterForClose);
  //
  // mp-gmcg: [End match] outcome, derived from LOCAL bout state so an
  // unsaved just-scored bout counts (the operator scores the final bout and
  // taps End without a Record in between). buildKachinukiEndEntries keeps
  // exactly the bouts subBoutHasBeenPlayed admits, so End derivation, the
  // wire filter, and the encho target below all agree on which bout is the
  // last one. Computed before the rows because a recorded last bout closes
  // only while End can finish the encounter (bc-kbrc, below).
  const kachinukiEndOutcome = kachinukiBoutMode
    ? deriveKachinukiEndOutcome({
        subResults: buildKachinukiEndEntries(subs, daihyosenIdx),
        isKnockoutPhase,
      })
    : null;
  const visiblePositions = isKachinuki
    ? kachinukiVisiblePositions({
        // bc-kbrc: Record bout recorded the last bout as a WIN and appended no
        // pairing, and the roster read says a side's lineup has nobody left:
        // that bout renders read-only like every other recorded bout. Not
        // without that read (a read carrying a warning, which never says so,
        // or the read not landed yet: the bout
        // stays live as it always did, so nothing closes and reopens under the
        // operator's finger), never on a recorded draw, in any phase (Encho on
        // that bout is the operator's call; kachinukiVisiblePositions asks
        // kachinukiRecordedBoutCloses), and not when End match cannot finish
        // the encounter.
        closeRecordedLast: kachinukiEndOutcome?.kind !== "blocked" && !!kachinukiNoPairing,
        positions, daihyosenIdx,
        // Client-added manual bouts (mp-gmcg) are not in the server log yet;
        // fold them in as placeholder entries so the new row renders.
        subResults: manualBouts.length
          ? [...(m.subResults || []), ...manualBouts.map(p => ({ position: p }))]
          : m.subResults,
        isComplete,
        isPlayedAt: (idx) => subBoutHasBeenPlayed(subs[idx]),
      })
    : positions;
  // mp-gmcg: keyboard ippon entry for the CURRENT kachinuki bout (critique P2).
  // Team scoring is many bouts in general (an ambiguous key target — the reason
  // the handler below only bound Esc/arrows), but a RUNNING kachinuki encounter
  // shows exactly ONE current bout, so M/K/D/T/H (Shift = Aka) is unambiguous
  // here — mirroring the individual editor. Wired only in kachinukiBoutMode;
  // fixed-format multi-bout scoring stays tap-only. This is THE single
  // "current visible bout" derivation (the daihyosen-skip lives here only);
  // kachinukiCurrentBoutPlayed and kachinukiCurBoutPos below are pure
  // functions of it.
  const kachinukiCurBoutIdx = kachinukiBoutMode
    ? (() => { const cur = visiblePositions.find(p => p !== REPRESENTATIVE_KEY); return cur != null ? positions.indexOf(cur) : -1; })()
    : -1;
  // UX guard: Record bout with nothing entered for the current bout would
  // submit a silent no-op (known quirk Q4: the glossary term inside the
  // Tie button swallows taps, and that chain used to end in a silent 200).
  // Disable the button until the CURRENT visible bout carries operator
  // input (points, fouls, fusensho, or an explicit draw).
  // bc-kbrc: no live bout. Record bout recorded the last bout and no pairing
  // followed (kachinukiVisiblePositions), so every bout renders read-only, the
  // footer names who has nobody left and that End match finishes the
  // encounter, Record bout stays disabled (it would record the same bout
  // again) and "+ Add next bout manually" is open.
  const kachinukiNoLiveBout = kachinukiBoutMode && kachinukiCurBoutIdx < 0;
  // Review rounds 8 and 9: the live bout is stored as recorded and the
  // server's own Record bout decision says no pairing would follow it
  // (roster `nextPairing` false: a tie recorded with both sides out stays live,
  // Encho offered). Record bout would write nothing, so it is disabled until a
  // change of the bout's result or an encho takes the mark off (the server's
  // merge, mergeHold.unrecordReopenedBouts), or a lineup saved since makes a
  // pairing possible. It never disables an unrecorded bout, so the first tap
  // always records. Review round 10: only an answer read for the CURRENT key
  // (kachinukiRosterShown) disables it. The closing above keeps a stale answer
  // while a newer read is out or after it fails (stale-while-revalidate); the
  // disabling must not, or a lineup saved since, whose re-read failed, would
  // leave Record bout disabled on a `nextPairing: false` read before that save.
  // Without a current read it stays enabled, and so it does while the read
  // carries a `warning` (team-members.yaml or lineups.yaml could not be read,
  // operator decision L1, bc-kno1): the server then works out no next fighter,
  // so its `nextPairing` says nothing about the bout. A repeat tap writes
  // nothing, and "+ Add next bout manually" adds the pairing by hand.
  const kachinukiCurBoutRecorded = kachinukiBoutMode && kachinukiCurBoutIdx >= 0
    && storedBoutRecorded(m, Number(positions[kachinukiCurBoutIdx]))
    && !!kachinukiRosterShown && !kachinukiRosterShown.warning
    && kachinukiRosterShown.nextPairing === false;
  const kachinukiCurrentBoutPlayed = kachinukiBoutMode
    ? kachinukiCurBoutIdx >= 0 && subBoutHasBeenPlayed(subs[kachinukiCurBoutIdx])
    : true;
  // Record bout does not wait for a named fighter (operator decision Q6 (b),
  // bc-kno1): with no lineup the server seats bout 1 by member number, a
  // nameless member is a fighter (known by id), and the advance appends the
  // next member against the winner, so a gate on a typed name held back a tap
  // the server answers.
  // mp-gmcg: the bouts already fought (everything played except the current
  // bout). They render as READ-ONLY team-sub-match rows above the current
  // editable bout, so the operator sees the whole encounter like a regular team
  // sheet — reusing the bout-scoring component in a display mode (this replaces
  // the earlier plain-text "bout log").
  const kachinukiDoneBoutIdxs = kachinukiBoutMode
    ? positions.map((_, i) => i).filter(i => i !== daihyosenIdx && i !== kachinukiCurBoutIdx && subBoutHasBeenPlayed(subs[i]))
    : [];
  // Does any bout carry a mark the operator could TAP AWAY? Read off subTotals
  // rather than re-filtering the rows, so the hint and the score agree by
  // construction. Counted through realIppons like everything else, which drops
  // the hantei mark: that one names a verdict, carries its own "click to undo"
  // title, and is not what this sentence is about.
  //
  // Read-only rows are excluded, and that is the point of computing it here
  // rather than beside subTotals. Under kachinuki the bouts already fought
  // render above the current one as read-only (kachinukiDoneBoutIdxs), where a
  // mark is a span rather than a button and a tap opens the whole bout for
  // correction instead of clearing anything. Counting them made the hint
  // promise something the surface does not do, on exactly the encounters that
  // carry the most scored rows. The one done bout opened for correction is
  // editable again, so it counts.
  const anyMarkScored = subTotals.some((t, i) => (
    t.aTotal + t.bTotal > 0
    && (i === editingDoneBoutIdx || !kachinukiDoneBoutIdxs.includes(i))
  ));

  const scoreCurrentBoutWaza = (side, waza) => {
    if (kachinukiCurBoutIdx < 0) return;
    const cur = subs[kachinukiCurBoutIdx];
    // Match the ippon buttons' guards so the keyboard can't record a score the
    // taps forbid: the buttons are disabled once the bout is decided
    // (subBoutDecided — a side reached 2 ippons, so scoring on could push an
    // impossible 2-2), and never append past MAX_IPPONS_PER_SIDE per side.
    if (isBoutDecided(cur.aPts, cur.bPts)) return;
    // A fresh strike ends a pending fusensho/draw, as a tapped one does; on a
    // running match it is the same ippon.add tap a button makes.
    addBoutPoint(kachinukiCurBoutIdx, side, waza);
  };

  // mp-gmcg: [End match] outcome, derived from LOCAL bout state so an
  // unsaved just-scored bout counts (the operator scores the final bout and
  // taps End without a Record in between). buildKachinukiEndEntries keeps
  // exactly the bouts subBoutHasBeenPlayed admits, so End derivation, the
  // wire filter, and the encho target below all agree on which bout is the
  // last one.
  // (kachinukiEndOutcome itself is computed above visiblePositions, which
  // reads it, and the End confirm, endArmed, is declared with finishArmed,
  // before the effects that disarm it.)
  // Last LOCALLY-played numbered bout: the encho target (the tied final
  // pairing keeps fighting on that same bout). Same subBoutHasBeenPlayed
  // primitive as the End derivation above, so Encho always lands on the
  // bout End would judge.
  const kachinukiLastScoredIdx = (() => {
    let li = -1;
    subs.forEach((s, i) => { if (i !== daihyosenIdx && subBoutHasBeenPlayed(s)) li = i; });
    return li;
  })();
  // Encho is offered ONLY while the bout End would judge (the last SCORED bout)
  // is the bout being edited (the current visible slot). They diverge the
  // moment Record bout is tapped on a tie: the server appends the next pairing,
  // kachinukiCurBoutIdx moves to that fresh unplayed slot, but the End outcome
  // still reflects the tied bout N — so without this gate the Encho button
  // stays on screen and applyKachinukiEncho would write overtime onto bout N,
  // now rendered READ-ONLY, while the appended bout N+1 hangs unscored
  // (mp-gmcg review). Overtime means "the SAME pair keeps fighting THIS bout",
  // meaningful only before the encounter has moved on.
  const kachinukiEnchoOffered = kachinukiBoutMode
    && kachinukiEnchoAvailable(kachinukiEndOutcome)
    && kachinukiLastScoredIdx === kachinukiCurBoutIdx;
  // bc-ktih: the footer's End hint is worked out from the bout End would judge,
  // the last SCORED bout, so it may speak about that bout only while it IS the
  // live one. Once Record bout has appended the next pairing, the live bout is
  // unscored and the footer is about scoring it, whatever the bout before it
  // ended as: a recorded tie must never make the fresh pairing read "Tied bout".
  // With nothing scored at all (no-bouts) the End hint keeps its own sentence.
  const kachinukiLiveBoutAwaitsScore = kachinukiBoutMode
    && kachinukiCurBoutIdx >= 0
    && !kachinukiCurrentBoutPlayed
    && (kachinukiEndOutcome?.kind === "win" || kachinukiEnchoAvailable(kachinukiEndOutcome));
  // Encho on the tied current kachinuki bout: bump THAT bout's overtime count
  // only, then clear the tied outcome so the SAME pair keeps scoring that
  // bout. The encounter is not in overtime (operator ruling 2026-09-24,
  // bc-kheb): (E) belongs on the bout's own row, so the match-level count is
  // left alone. The guard mirrors kachinukiEnchoOffered so the
  // keyboard/programmatic path can never target a bout the encounter has
  // already advanced past.
  // On a running match it is one encho.add tap on that bout (left unguarded
  // against a double tap, as ruled: a bounce adds one period too many, shown as
  // (E) on that bout, and Undo encho takes it back).
  const applyKachinukiEncho = () => {
    if (!kachinukiEnchoOffered) return;
    if (tapMode) emitBoutTap({ kind: ENCHO_ADD, pos: subs[kachinukiLastScoredIdx]._pos });
    else updateSub(kachinukiLastScoredIdx, prev => ({ ...prev, encho: (prev.encho || 0) + 1, draw: false, _preFusensho: undefined }));
    setEndArmed(false);
  };
  // bc-kenu (operator ruling 2026-09-26: every mistake undoable in one step):
  // bout mode hides the overtime stepper, so an Encho tapped by mistake (or
  // twice) had no way back while the bout was fought. Undo takes back one
  // period, offered while the bout is still level (nothing decided in encho).
  // Taking back the last period restores the tie: Encho is only ever offered
  // on a tied bout, and applying it cleared the Tie toggle.
  // Level is counted through subTotals (realIppons), the file's one count.
  const kachinukiEnchoUndoable = kachinukiCurBoutIdx >= 0 && (subs[kachinukiCurBoutIdx].encho || 0) > 0
    && subTotals[kachinukiCurBoutIdx].aTotal === subTotals[kachinukiCurBoutIdx].bTotal;
  const undoKachinukiEncho = () => {
    if (!kachinukiEnchoUndoable) return;
    if (tapMode) {
      emitBoutTap({ kind: ENCHO_REMOVE, pos: subs[kachinukiCurBoutIdx]._pos });
      setEndArmed(false);
      return;
    }
    updateSub(kachinukiCurBoutIdx, prev => {
      const encho = (prev.encho || 0) - 1;
      return encho > 0 ? { ...prev, encho } : { ...prev, encho: 0, draw: true };
    });
    setEndArmed(false);
  };
  // Manual next bout (mp-gmcg): the server auto-append can only pair
  // fighters it knows (lineups + bout log) and team sizes are unregulated,
  // so the operator can append the next pairing locally. The row becomes a
  // regular subResult on the next write (position = last + 1); an untouched
  // manual row is dropped by the subBoutHasBeenPlayed filter and never
  // reaches the wire.
  //
  // One past the furthest bout anyone knows about, reusing the values already
  // in scope rather than re-scanning: maxSubPos (the server log) and
  // manualMaxPos (rows this operator added) — the same two that size the grid
  // via positionCount — plus kachinukiLastScoredIdx (the last locally-played
  // bout, from the one subBoutHasBeenPlayed primitive), which is -1 when
  // nothing is played and so cannot raise the floor. Floor 1 because bout 1
  // always exists (the bootstrap slot). Position is the merge key the server
  // keys off (mergeKachinukiSubResults), so a private re-derivation here
  // would silently mis-number a bout the grid has already numbered.
  const kachinukiNextManualPos = Math.max(1, maxSubPos, manualMaxPos, kachinukiLastScoredIdx + 1) + 1;
  const addManualBout = () => {
    const nextPos = kachinukiNextManualPos;
    if (nextPos > kachinukiMaxBouts) return;
    // The pairing is written by nothing ahead of its taps: on a running match
    // the server makes its row at the first event on it (createsMissingRow),
    // so two devices adding the same pairing both count; the board shows the
    // row from here meanwhile.
    setManualBouts(prev => [...prev, nextPos]);
    setSubsByOperator(prev => {
      const out = [...prev];
      // _pos, like every other row: a manual bout is always NUMBERED (the
      // daihyosen is never added this way), so its position is its 1-based
      // index. Without it the row has no identity for the position-keyed
      // reconciliation above and would be dropped back to the server seed.
      while (out.length < nextPos) {
        out.push({ _pos: out.length + 1, aPts: [], bPts: [], aFouls: 0, bFouls: 0, fusensho: "", draw: false, encho: 0 });
      }
      return out;
    });
    setFinishArmed(false);
    setEndArmed(false);
  };
  // Remove-this-bout (mp-gmcg): the explicit undo for a pairing appended by
  // mistake. Removable ONLY when the current bout is unscored AND a prior bout
  // was already scored (kachinukiLastScoredIdx >= 0) — i.e. it is an appended
  // EXTRA, never the bootstrap bout 1. This is exactly the row the End-match
  // strip would drop; surfacing it as a button makes that implicit behaviour
  // explicit and reversible on the spot.
  const kachinukiBoutRemovable = isKachinukiBoutRemovable({
    boutMode: kachinukiBoutMode,
    currentBoutPlayed: kachinukiCurrentBoutPlayed,
    lastScoredIdx: kachinukiLastScoredIdx,
    hasLiveBout: !kachinukiNoLiveBout,
  });
  // Position of the current (trailing) visible bout, the removal target
  // (derived from kachinukiCurBoutIdx; only read when kachinukiBoutRemovable,
  // which itself requires bout mode).
  const kachinukiCurBoutPos = kachinukiCurBoutIdx < 0 ? 0 : kachinukiCurBoutIdx + 1;
  // A removal lowers maxSubPos or manualMaxPos, but positionCount is floored at
  // teamSize, so subsRaw must never be trimmed BELOW the new positionCount:
  // otherwise the state array falls short of positions.length (pinned by the
  // floor), the render-only extension (above) patches the gap every render
  // without ever committing, updateSub(idx) then silently misses the regrown
  // rows, and the [subs] disarm effect thrashes on a fresh identity each render
  // (mp-gmcg review F1). Resize to exactly the post-removal positionCount, via
  // the SAME clampPositionCount that sizes positionCount above — trailing rows
  // the floor still shows are re-seeded from the server baseline.
  const resizeSubsTo = (prev, target) => {
    const kept = prev.slice(0, target);
    return kept.length >= target ? kept : [...kept, ...serverSubs.slice(kept.length, target)];
  };
  // Any edit disarms every two-step confirm so a stale verdict can never be
  // committed (subs identity changes only through updateSub/addManualBout;
  // daihyosenHantei flips the verdict without touching subs). The audit
  // prompt is dismissed here too (mp-gmcg): its Confirm IS a commit, and the
  // End-match prompt commits the verdict shown when it opened — an operator
  // who scores another point while the prompt is up must not have the stale
  // verdict confirmed out from under them.
  // Disarm on an OPERATOR edit, not on any change to `subs`. Arming means "you
  // are one tap from confirming THIS board", so their own edit must revoke it —
  // but a bout recorded on another court must not, and since the editor started
  // following the server that is a change to `subs` too. Keyed on the object it
  // would also close an open reason prompt (ReasonPrompt holds the half-typed
  // note in its own state, so the note goes with it) on every remote score.
  // operatorEditSeq moves only for writes made through setSubsByOperator.
  useEffect(() => { setFinishArmed(false); setEndArmed(false); setReasonPromptKind(""); }, [operatorEditSeq, daihyosenHantei, setFinishArmed, setEndArmed]);

  // mp-gmcg: reopen a completed kachinuki match (POST .../reopen): status
  // back to running, winner/decision cleared, bout log kept; and (bc-tmfn)
  // the same door for Clear withdrawal and reopen (RecordedWithdrawal below).
  // This POST is a direct API call, NOT a score write, so it does NOT flow
  // through the host's onEditScore channel. Neither door closes the editor:
  // the hosts resolve the open match from live data (the Scores tab, the
  // pools page, the bracket page, the court console), so the server's
  // match_updated broadcast follows it to running in place, where the
  // operator carries on (the kachinuki Reopen) or scores the rest and
  // finishes it (Clear withdrawal and reopen), and where the ReopenFeedback
  // below can still show what else the reopen reopened. Closing the kachinuki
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
              kachinukiVisiblePositions above). The server appends new bouts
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
              INSIDE the add-daihyosen block above, which returns null for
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

