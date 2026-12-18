// The team score sheet's sync with the server: the board a display of the court
// is handed (teamBoardOf, teamBoardFor), the stamp helpers the match override and
// the representative-bout answers share (subsKey, holdsAnswer, predatesAnswer),
// useMatchOverride (the answer shown until the host catches up), the per-row rule a draft follows the server by (followsServer), and
// useTeamSheetSync: the dirty flag, the kept draft's Save and Discard, the per-row
// re-seed, the groups a running board agrees with and the court display's board.
// Split out of admin_scoring_team.jsx (bc-tsem). A leaf of the family: it imports
// no other admin_scoring_team_* module.

const { useState, useEffect, useRef, useLayoutEffect } = React;

import {
  initialEnchoPeriodsForMatch,
  useAdoptFromServer,
  tapBoardOf,
  shownMarkIds,
  usePublishUnsaved,
} from './admin_scoring_shared.jsx';
import { teamDraftTaps } from './draft_taps.jsx';
import { ENCHO_ADD, ENCHO_REMOVE, REP_PICK } from './score_events.jsx';
import { publishBoardOverlay, keepBoardOverlay, dropKeptBoardOverlay, runningExitQueued } from './court_bridge.jsx';
import { isOlderRunningCopy } from './patch.jsx';
import { GROUP_ENCHO, GROUP_REP_PICK_A, GROUP_REP_PICK_B, boutGroup } from './match_groups.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { realIppons } from './result_slot.jsx';
import { DAIHYOSEN_POSITION } from './pool_ids.jsx';

// teamBoardOf: the board a display of the court is handed, from a tapBoardOf
// result: its bout rows, with teamResult stated null so the display works IV
// and PW out of the rows it is handed, and `unsent` while any tap the board
// shows is still waiting for the server (bc-dfol).
function teamBoardOf(board) {
  return { match: { ...board.match, teamResult: null }, unsent: board.moving.length > 0 };
}

// teamBoardFor: the team sheet's ONE board builder (bc-dfol, decision
// ship-disp-1 D2 (c)), used by its overlay effect and by the board the court
// bridge keeps past the sheet (keepBoardOverlay), so the two can never differ.
// `fold` is the sheet's fold options (team, kachinuki, the bout rows it pads).
// Null once a write leaving running or this court is queued (a finish, a
// decision, a send back or a court move): the board is no longer the match,
// and its running copy would show it running again on the display (stage 3
// review 11, Y1; bc-dfol).
export function teamBoardFor(m, fold) {
  if (runningExitQueued(m)) return null;
  return teamBoardOf(tapBoardOf(m, fold));
}

// subsKey: a bout log by its content, the one comparison the match override
// makes both when the prop moves (the clearing effect) and when a server
// answer is adopted (adoptServerSubs), so the two cannot disagree about
// whether the prop already holds a log.
export function subsKey(subResults) {
  return JSON.stringify(subResults || []);
}

// holdsAnswer: whether a match stamped `stamp` already holds what a stamped
// answer (the representative-bout add and remove, stamped `at`) wrote: a push
// or refetch reached it, or a later write did. The match, not the answer, is
// then what the sheet shows and what an edit owed at unmount is written with.
// An unstamped answer (at 0) is never judged by its stamp.
export function holdsAnswer(stamp, at) {
  return at > 0 && (Number(stamp) || 0) >= at;
}

// predatesAnswer: whether `match` is a running copy read before a stamped
// answer the override holds, which a changed log must not clear: it is the
// match from before that write. It is keepNewerMatches' rule (patch.jsx).
export function predatesAnswer(match, override) {
  return override.at > 0 && !!match && isOlderRunningCopy(match, override.match.status, override.at, override.match.scoreVersion);
}

// useMatchOverride: the bout log a server answer handed back, shown over the host's
// match until the host catches up, with the three effects that clear it and the
// latest `match` ref. Called first in the editor, where these sat, so every effect
// keeps its order.
export function useMatchOverride({ match }) {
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
  return { matchOverride, setMatchOverride, matchRef };
}

// followsServer: does the sheet of a match that is NOT running take the server's copy
// of a bout row (true), or keep the operator's draft of it? It takes it when the
// operator never touched the row: the row shown is the server's previous copy. A
// running match's rows are the board's (the server's copy with this device's pending
// taps), never a draft, so nothing needs following there.
function followsServer(local, prior) {
  if (!local) return true;
  return !!prior && JSON.stringify(local) === JSON.stringify(prior);
}

// The dirty flag, the kept draft's Save and Discard, the per-row re-seed, the
// groups a running board agrees with and the court display's board. Called where
// these sat in the editor, after the writes and before the chrome, so every effect
// keeps its order.
export function useTeamSheetSync({
  claimChanged, daihyosenHanteiRecorded, daihyosenVerdictDirty, discardUnsavedRef, editingDoneBoutIdx, emitBoutTap,
  enchoLocal, hasDaihyosen, hostUnsavedRef, initialEnchoPeriods, kachinukiEncounter, m, mHost, match,
  onDiscardUnsaved, own, positions, recordedDaihyosenSide, removingWithdrawal, resyncDoneOriginal, seedSubAt,
  serverSubs, setDaihyosenHantei, setDaihyosenHanteiArmed, setEnchoPeriodCount, setSubs, subs, tapBoard, tapMode,
  teamFold, unsavedRef, withdrawalRemoval,
}) {
  // Mirrors ScoreEditorModal.isDirty: "has the OPERATOR changed anything",
  // measured against what the SERVER holds — not against a mount-time snapshot,
  // which never re-based and so read dirty forever after the first tap. Used by
  // handleDismiss (admin_scoring_team_frame.jsx) to prompt before discarding
  // multi-sub-match edits, and
  // as the keep-local-edits gate on the re-seed. Team scoring typically has 3–9
  // sub entries; the JSON serialize approach is fine for that size and keeps
  // the comparison robust against array identity drift from setSubs.
  // Encho toggle is included (via daihyosenVerdictDirty) so an operator-only
  // encho change still triggers the discard confirm. A "discard unsaved
  // changes?" prompt on an editor nobody touched would train operators to
  // dismiss the one prompt that protects real work, which is why
  // daihyosenVerdictDirty's server-compare (not mount-time-snapshot) behaviour
  // matters here too.
  // One serialisation, read three times (isDirty, the adopt signature, and the
  // per-row merge below). This editor re-renders on every SSE broadcast for the
  // competition, so serialising the same board once per consumer was pure
  // repetition on the busiest path in the file. isDirty compares the local board
  // with the server board itself, so a representative pick the sheet dropped when its
  // side was given another team (giveSideAnotherTeam) is no unsaved change once the
  // server board no longer holds it.
  const serverSubsSig = JSON.stringify(serverSubs);
  // A running match holds no unsaved scoring: every gesture is a tap already in
  // the outbox (bc-evts stage 5).
  const isDirty = (!tapMode && (JSON.stringify(subs) !== serverSubsSig || daihyosenVerdictDirty))
    // A removed withdrawal is unsaved until Save correction sends it.
    || removingWithdrawal;
  // Set as each render commits, ahead of usePublishUnsaved's own layout effect.
  useLayoutEffect(() => { unsavedRef.current = isDirty; });
  usePublishUnsaved(hostUnsavedRef, unsavedRef, onDiscardUnsaved);
  // D1: what the sheet's draft would tap, as typed over and as held.
  const encounterEnchoOf = (n) => (kachinukiEncounter ? 0 : n);
  // Only while the sheet shows a draft: under its own representative-bout
  // change the sheet shows the board, which is no draft (review 5).
  if (!tapMode) own.note({ rows: serverSubs, encho: encounterEnchoOf(initialEnchoPeriods) }, { rows: subs, encho: encounterEnchoOf(enchoLocal) });
  // Save sends the kept draft as the taps that would have made it
  // (draft_taps.jsx), each through emitBoutTap, in order, a removal naming the
  // board's mark; Discard drops it. Either way the board shows from now on,
  // and the draft starts from the server's copy.
  // From the HOST's copy, never a copy this sheet shows over it (its own
  // Start's or representative-bout change's override, review 5).
  const takeServerDraft = () => {
    setSubs(positions.map((_, idx) => seedSubAt(idx, match.subResults || [])));
    setEnchoPeriodCount(initialEnchoPeriodsForMatch(match));
    setDaihyosenHantei(recordedDaihyosenSide);
    setDaihyosenHanteiArmed(daihyosenHanteiRecorded);
  };
  const leaveKeptDraft = () => {
    takeServerDraft();
    own.release();
  };
  // Discard entries (R1): the sheet takes the server's copy at once, a
  // pending withdrawal removal included, and the owner forgets the draft
  // (stage 5 review 8).
  // Set as each render commits (a layout effect), never during render.
  useLayoutEffect(() => {
    discardUnsavedRef.current = () => {
      if (withdrawalRemoval && withdrawalRemoval.removed) withdrawalRemoval.onUndo();
      takeServerDraft();
      own.release();
      own.discardDraft();
    };
  });
  const saveKeptDraft = () => {
    const board = tapBoardOf(mHost, teamFold).match;
    const shownRows = {};
    for (const r of board.subResults || []) {
      if (!r) continue;
      shownRows[r.position] = {
        a: { letters: realIppons(r.ipponsA || []), ids: shownMarkIds(r, "a") },
        b: { letters: realIppons(r.ipponsB || []), ids: shownMarkIds(r, "b") },
      };
    }
    const evs = teamDraftTaps(own.kept.base,
      { rows: subs, encho: encounterEnchoOf(enchoLocal), enchoPos: hasDaihyosen ? DAIHYOSEN_POSITION : 0 }, shownRows);
    for (const ev of evs) emitBoutTap({ pos: 0, ...ev });
    leaveKeptDraft();
  };
  // RE-SEED the bout rows when the stored result moves, PER ROW.
  //
  // Without this an editor left open kept showing the board it opened with
  // while the viewer, the bracket, the TV board and the export all moved on —
  // and the damage is not only the display. The next write sends the FULL
  // subResults snapshot (buildPatch, admin_scoring_team_writes.jsx), so a stale row rides back out over
  // a newer one recorded elsewhere.
  //
  // PER ROW is the whole point, and it is why this channel does not use the
  // hook's keepLocalEdits gate. A team board is not one value; it is up to nine
  // independent fights. An all-or-nothing gate protects the operator's row by
  // dropping the server's view of every OTHER row, and because the next write
  // is a full snapshot, "dropped" means overwritten: an operator part-way
  // through bout 2 would blank a bout 1 recorded on another device back to a
  // 0-0 hikiwake. Matching each row against the PREVIOUS server value tells
  // touched from untouched, so the operator's own work is kept and every row
  // they never touched follows the server.
  //
  // Scope, stated honestly: this removes the ARTIFICIAL conflict, where an
  // editor writes back a row it was never shown. It does NOT resolve a genuine
  // one — if two people edit the SAME bout, the local edit wins here and
  // server-side timestamp LWW (mp-y3nk) orders the writes, but that is
  // per-MATCH, not per-bout, so it cannot merge two people's rows. That case is
  // theirs to resolve.
  const prevServerSubsRef = useRef(serverSubs);
  // Whether the previous committed render showed the board (tap mode): the
  // per-row adopt compares server rows only between two draft renders.
  const prevTapModeRef = useRef(tapMode);
  useAdoptFromServer({
    signature: serverSubsSig,
    apply: () => {
      // A running match's rows are the board itself: nothing to take. What the
      // sheet agrees with there is worked out from the pending taps (below).
      // A kept draft (D1) takes nothing either: its untouched rows stay what
      // they were typed over, so Save sends only the operator's changes.
      // Nor does a change across the switch from the board to the draft: the
      // board's rows were never the draft's server copy (an own Start the
      // server turned down showed the Start's own rows; the feed leaving
      // running is the owner's reset, own.resetSeq).
      if (tapMode || own.kept || prevTapModeRef.current) return;
      // The previous board is read HERE, not inside the updater: a renderer
      // may run the updater a render later (React does when another adopt has
      // already queued a state change in this commit; the render tests run on
      // React), and by then the effect below has moved the ref on, so every
      // untouched row would read as edited, keep its stale value, and be
      // written back over the server's by the next save.
      const priorByPos = new Map((prevServerSubsRef.current || []).map(s => [s._pos, s]));
      setSubs(prev => {
        const localByPos = new Map(prev.map(s => [s._pos, s]));
        return serverSubs.map(ss => {
          const local = localByPos.get(ss._pos);
          return followsServer(local, priorByPos.get(ss._pos)) ? ss : local;
        });
      });
      // What this sheet took from the server it now agrees with, so an edit that puts it
      // back to what the sheet mounted with is still a change and is named, and an edit
      // of something else does not name it again. What it kept is the operator's draft
      // and stays one, so each row is agreed on its own, the representative bout's picks
      // with its row. Asked of THIS render's board, since an updater may run a render
      // later or twice.
      const shownByPos = new Map(subs.map(s => [s._pos, s]));
      for (const ss of serverSubs) {
        if (!followsServer(shownByPos.get(ss._pos), priorByPos.get(ss._pos))) continue;
        claimChanged.agree(boutGroup(ss._pos));
        if (ss._pos === DAIHYOSEN_POSITION) {
          claimChanged.agree(GROUP_REP_PICK_A);
          claimChanged.agree(GROUP_REP_PICK_B);
        }
      }
      // Keep the correction baseline in step. It snapshots who won the bout
      // being corrected so renderCorrectionWarning can say "you changed who won
      // bout N"; left alone across a re-seed it would compare the SERVER's new
      // winner against the old one and accuse the operator of a change another
      // device made.
      if (editingDoneBoutIdx >= 0) resyncDoneOriginal(editingDoneBoutIdx);
    },
    // No keepLocalEdits: the merge above already keeps the operator's rows, and
    // an outer all-or-nothing gate would only stop it from running at all.
  });
  // On a running match the sheet agrees with every group of the server's copy that
  // no pending tap of this device still moves (a bout, a side's representative pick,
  // the encounter's overtime), as the individual editor agrees its points and
  // overtime: a rule-bound write built from the board then names only what the
  // board says differently, the groups its pending taps change, which its basis
  // covers. The correction baseline of a fought kachinuki bout opened on a running
  // match follows the server's copy of that bout while no tap of this device moves it.
  const hostSubsSig = tapMode ? JSON.stringify(mHost.subResults || []) : "";
  const movingSig = tapMode ? tapBoard.moving.map((e) => e.id).join(",") : "";
  const agreeServerGroupsRef = useLatestRef(() => {
    const moving = tapBoard.moving;
    const movesGroup = (pos, kinds) => moving.some((e) => (e.pos || 0) === pos && (!kinds || kinds.includes(e.kind)));
    for (const row of mHost.subResults || []) {
      if (row && !moving.some((e) => e.kind !== REP_PICK && e.pos === row.position)) claimChanged.agree(boutGroup(row.position));
    }
    if (!moving.some((e) => e.kind === REP_PICK && e.side === "a")) claimChanged.agree(GROUP_REP_PICK_A);
    if (!moving.some((e) => e.kind === REP_PICK && e.side === "b")) claimChanged.agree(GROUP_REP_PICK_B);
    if (!movesGroup(0, [ENCHO_ADD, ENCHO_REMOVE])) claimChanged.agree(GROUP_ENCHO);
    if (editingDoneBoutIdx >= 0 && !movesGroup(editingDoneBoutIdx + 1)) resyncDoneOriginal(editingDoneBoutIdx);
  });
  useEffect(() => {
    if (tapMode) agreeServerGroupsRef.current();
  }, [tapMode, hostSubsSig, movingSig, mHost.encho?.periodCount, agreeServerGroupsRef]);
  // The feed took the match out of running (finished, or sent back to the
  // queue, elsewhere or by this sheet's Finish), or a kept draft was dropped:
  // the draft starts from the server's copy, not from what it held before the
  // match ran (own.resetSeq, the owner's one signal). An own Start the server
  // turned down never ran on the feed, so its fall back keeps the draft it
  // carried.
  const takeServerDraftRef = useLatestRef(takeServerDraft);
  useEffect(() => {
    if (own.resetSeq > 0) takeServerDraftRef.current();
  }, [own.resetSeq, takeServerDraftRef]);
  // Operator S1 a: a display of this court on the SAME device (another tab, the
  // HDMI output) shows exactly this board, pending taps included; it is published
  // on every tap and every outcome (each moves the board). teamResult is stated
  // null so the display works IV and PW out of the bout rows it is handed. While
  // it carries unsent taps it is marked so (the display keeps it over a server
  // copy no newer) and kept by the bridge past this sheet, which rebuilds it
  // from the outbox until the server has answered every tap (bc-dfol, D2 (c)).
  const overlaySig = tapMode ? JSON.stringify([m.subResults, m.encho, m.scoreVersion, m.status, teamBoardOf(tapBoard).unsent]) : "";
  const overlayRef = useLatestRef({ mHost, teamFold });
  useEffect(() => {
    if (!overlaySig) return;
    const { mHost, teamFold } = overlayRef.current;
    const built = teamBoardFor(mHost, teamFold);
    if (!built) return;
    publishBoardOverlay(built.match, { unsent: built.unsent });
    if (built.unsent) keepBoardOverlay(mHost.compId, mHost.id, () => teamBoardFor(mHost, teamFold));
    else dropKeptBoardOverlay(mHost.compId, mHost.id);
  }, [overlaySig, overlayRef]);
  // The server board as of the PREVIOUS committed render, which is what makes
  // "did the operator touch this row?" answerable: local === prior means they
  // did not. Updated AFTER the adopt is registered, so the adopt reads the
  // value from the render BEFORE the change — the same ordering rule the hook
  // uses for its dirty flag. In an effect, never during render, so a discarded
  // render cannot advance the baseline past a board that was never shown.
  useEffect(() => { prevServerSubsRef.current = serverSubs; prevTapModeRef.current = tapMode; });

  return { isDirty, saveKeptDraft, leaveKeptDraft };
}
