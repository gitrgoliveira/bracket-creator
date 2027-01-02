// The team score sheet's writes (useTeamSheetWrites): the patch a save sends
// (buildPatch), the submit and its answer (doSubmit, adoptRecordBoutAnswer), the
// representative bout's add and remove (runRepBoutChange), the kachinuki bout
// removal (removeCurrentBout), the typed representative (submitRepresentative) and
// the match-level decision (submitDecision). Called once per render, after the
// labels, it returns the same closures the sheet built in place before. It calls
// no hook and holds no state; it is named as a hook only because the sheet hands
// it refs during render, which the lint (react(refs)) allows a hook alone.
// Split out of admin_scoring_team.jsx (bc-tsem). It imports only the family's
// leaves (_bouts, _kachinuki, _sync), never admin_scoring_team.jsx.

import {
  MAX_IPPONS_PER_SIDE,
  resolveDecisionPassword,
  makeSubmitDecision,
  initialEnchoPeriodsForMatch,
  daihyosenEnchoFields,
  tapBoardOf,
  OWN_START,
  OWN_REP,
  holdsUnsaved, confirmDiscardUnsaved,
  OWN_REFUSED,
  confirmFirstResultFor,
  pauseEndFor,
} from './admin_scoring_shared.jsx';
import { firstResultAsks } from './first_result_confirm.jsx';
import { REP_PICK } from './score_events.jsx';
// Imported from the leaf, not read off `window`: write_result.jsx is import-only.
import { notLandedBanner, writeDidNotLand, writeWasRefused, writeRetryable, writePending } from './write_result.jsx';
import { nameOf } from './result_slot.jsx';
import { preserveStoredDaihyosenVerdict, subBoutHasBeenPlayed, pickDaihyosenRepresentative, withoutRepPicks, REPRESENTATIVE_KEY } from './admin_scoring_team_bouts.jsx';
import { resolveKachinukiBoutSides } from './admin_scoring_team_kachinuki.jsx';
import { subsKey, holdsAnswer } from './admin_scoring_team_sync.jsx';
import { resolveTypedMemberName, memberRefusalNote } from './lineup_resolver.jsx';
import { membersNotReadNotice } from './lineup_draft.jsx';
import { DAIHYOSEN_POSITION } from './pool_ids.jsx';

export function useTeamSheetWrites({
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
  sideChangedGuard, sideSeen, squadUnavailable, subTotals, subs, tapBoard, tapMode, teamFold, teamWinner, unsavedRef,
  wroteSideMembers,
}) {
  // The representative typed on a daihyosen row (bc-dhrp). The name goes through the
  // SAME resolver a numbered row's typed name goes through (resolveTypedMemberName,
  // lineup_resolver.jsx: a name the team already has, else the blank member the pick
  // holds, else a new member), under the guards submitInlineLineup keeps: the members
  // are read first (membersWaitRef), a side given another team is not written for, the
  // members the resolver answers are shown, and a members list that could not be read
  // is warned about in the row. No lineup is written: the REPRESENTATIVE_KEY slot is no
  // lineup position. Only the resulting member id is stored on the row.
  const resolveRepresentative = async ({ side, noticeKey, idx, value, priorId, seq }) => {
    const notify = lineupNotifier(noticeKey);
    const sideChanged = sideChangedGuard(side, noticeKey);
    // A newer pick on this side (a list pick, a clear or another typed name) makes this one
    // stale: it applies nothing and says nothing (the newer pick wins). The members the
    // resolver wrote on the server are still merged, since they exist whatever pick follows.
    const superseded = () => repPickSeqRef.current[side] !== seq;
    // Judged for this side: its wait can fail beside a side that was listed, which
    // raises no sheet-wide warning (squadUnavailable).
    const membersUnavailable = squadUnavailable || !membersWaitRef.current[side].listed;
    // Nothing waits for the members (bc-evts stage 3 review 2, R1): while their read
    // is out a typed representative is refused at once, since the pick needs the
    // member's id and against no list the name would be minted again; once a read has
    // failed it goes on without them, as it always did, and says so below.
    // A wait a typed bout fighter ended at its own deadline (`expired`) is no read that
    // is over: the representative is refused as while the read is out (operator
    // decision V3 keeps this path as it was).
    if (!membersWaitRef.current[side].ended || membersWaitRef.current[side].expired) {
      notify("error", membersNotReadNotice(value));
      return;
    }
    if (!mountedRef.current || sideChanged() || superseded()) return;
    const teamId = sideSeen.current[side].team;
    // A member write the server refuses later puts the member back as it was and
    // is said in the row (claimed), while the sheet shows the side.
    const onMemberRefusal = (failure, err) => {
      if (!mountedRef.current || sideChanged()) return false;
      if (err && err.revertMember) wroteSideMembers(side, [err.revertMember]);
      notify("error", `"${value}" was not added as a team member. ${memberRefusalNote({ code: failure?.code, reason: failure?.reason }, "Pick one from the list instead.")}`);
      return true;
    };
    const typed = await resolveTypedMemberName(m.compId, teamId, REPRESENTATIVE_KEY, value, membersShownRef.current[side], password, { [REPRESENTATIVE_KEY]: priorId }, { onMemberRefusal });
    if (!mountedRef.current || sideChanged()) return;
    if (typed.resolverMissing) {
      if (!superseded()) notify("error", `"${value}" could not be named: the team members are not loaded. Try again in a moment.`);
      return;
    }
    wroteSideMembers(side, typed.squad);
    if (superseded()) return;
    if (!typed.memberId) {
      const failure = typed.failures[0];
      notify("error", `"${value}" was not picked as the representative. ${memberRefusalNote({ code: failure?.code, reason: failure?.reason }, "Pick one from the list instead.")}`);
      return;
    }
    const member = typed.squad.find(mem => mem && mem.id === typed.memberId) || { id: typed.memberId };
    pickDaihyosenRepresentative({ idx, side, updateSub: pickSub }, member);
    // No lineup is saved here, so the lineup's own warning ("Lineup saved, but...")
    // would be false: say what an unread member list can actually have done.
    if (membersUnavailable) notify("warn", `"${value}" was picked, but the team member list could not be read first, so they may have been added as a new team member. ${selfReport ? "Ask the tournament organizer to check the team." : "Check the team on the Lineups page."}`);
  };
  // A typed representative is named by resolveRepresentative, counted in namesResolving for as
  // long as it is out (Finish, Save and Close wait on it: see namesResolving in admin_scoring_team_members.jsx).
  const submitRepresentative = async (pick) => {
    setNamesResolving(n => n + 1);
    try {
      await resolveRepresentative(pick);
    } finally {
      if (mountedRef.current) setNamesResolving(n => n - 1);
    }
  };

  // Shared factory (admin_scoring_shared.jsx): same handler as ScoreEditorModal.
  // Item 7: fusenpai routes through onAfterDecision (host-supplied) to advance
  // the court, same as ScoreEditorModal. Kiken follows the same rule now too
  // (operator ruling 2026-09-26): recording a withdrawal changes only the
  // match it was recorded on. The submit is made at the tap, from this render's
  // values, rather than during render, since the refs it is handed are read then.
  const submitDecision = (kind, fields) => makeSubmitDecision({
    match: m, enchoPeriodCount: encounterEnchoCount, password, mountedRef,
    // The server copy the board showed (stage 3 m1): the score-events answer's
    // when the board took it.
    seenScoreVersion: tapMode ? tapBoard.base.scoreVersion : undefined,
    setDecisionSubmitting, setDecisionErr, setDecisionPromptKind,
    onClose, onAfterDecision, isComplete,
    unsaved: unsavedRef,
    onDiscard: onDiscardUnsaved,
    // The server's overtime for the encounter (a kachinuki encounter has none).
    // On a running match the overtime is a tap, already the board's.
    serverEnchoPeriodCount: tapMode ? encounterEnchoCount : (kachinukiEncounter ? 0 : initialEnchoPeriods),
  })(kind, fields);

  const removeCurrentBout = () => {
    if (!kachinukiBoutRemovable || kachinukiCurBoutPos <= 0) return;
    const pos = kachinukiCurBoutPos;
    // A manual bout the operator added on a match that is not running (position
    // beyond maxSubPos, the server log's high-water mark) is purely local: pop it,
    // no round-trip. A [Record bout] append IS persisted (pos <= maxSubPos), and so
    // is a pairing added by hand on a running match, so it is stripped server-side.
    if (pos > maxSubPos && !tapMode) {
      const remaining = manualBouts.filter(p => p !== pos);
      setManualBouts(remaining);
      const target = clampPositionCount(maxSubPos, remaining.length ? Math.max(...remaining) : 0);
      setSubsByOperator(prev => resizeSubsTo(prev, target));
      dropNoticesFromRow(pos - 1);
      setEndArmed(false);
      setFinishArmed(false);
      setRemoveBoutErr("");
      return;
    }
    setRemoveBoutErr("");
    // bc-evts (the governing rule): the removal is the outbox's, after
    // whatever this device queued for the match; nothing waits for it. The
    // sheet drops the bout at once (the server strips exactly the trailing
    // bout at `pos`, so the new log ceiling is pos-1; the teamSize floor
    // stays, clampPositionCount) and adopts the server's log when the answer
    // comes, unless another removal has been made since (the token). A
    // refusal puts the server's sheet back and says why.
    const token = ++removeBoutTokenRef.current;
    const current = () => mountedRef.current && removeBoutTokenRef.current === token;
    let sent;
    try {
      // Its refusal is said beside the bout, claimed so the queue's
      // own alerts do not say it again, while this sheet can say it (R2).
      sent = window.API.removeKachinukiBout(m.compId, m.id, resolveDecisionPassword(password), { onRefusal: () => current(), seen: m.scoreVersion });
    } catch (e) {
      setRemoveBoutErr(String(e?.message || "Could not remove that bout"));
      return;
    }
    // From the server's copy, never the board, whose pending taps would be shown
    // twice once folded again. A pairing added by hand on a running match was
    // written when it was added, so it is removed here too, and the board stops
    // showing it.
    const boardBase = tapBoardOf(mHost, teamFold).base;
    adoptServerSubs((boardBase.subResults || []).filter(s => s.position !== pos), null, boardBase);
    if (manualBouts.includes(pos)) setManualBouts(prev => prev.filter(p => p !== pos));
    setSubsByOperator(prev => resizeSubsTo(prev, clampPositionCount(pos - 1, manualMaxPos)));
    dropNoticesFromRow(pos - 1);
    setEndArmed(false);
    setFinishArmed(false);
    Promise.resolve(sent).then((res) => (writePending(res) ? res.settled : res)).then((updated) => {
      if (!current()) return;
      if (updated && updated.discarded === true) { setMatchOverride(null); return; }
      if (updated && Array.isArray(updated.subResults)) adoptServerSubs(updated.subResults, updated);
    }, (e) => {
      if (!current()) return;
      // The bout is still there: the server's log, and its row, come back.
      setMatchOverride(null);
      const kept = (matchRef.current?.subResults || []).reduce((mx, s) => (s.position > mx ? s.position : mx), 0);
      setSubsByOperator(prev => resizeSubsTo(prev, clampPositionCount(kept, manualMaxPos)));
      setRemoveBoutErr(String(e?.message || "Could not remove that bout"));
    });
  };

  // opts.kachinukiBoutFinal: attach the transient bout-final flag ONLY for
  // the explicit "Record bout" action (never for autosave, Start, Finish or
  // corrections). The server advances the kachinuki sequence only on
  // flagged writes (mobileapp scoreRequestBody).
  // bc-kclr: which kachinuki rows a patch carries. The patch leaves unplayed
  // rows out (untouched trailing positions must never reach the wire), but the
  // server merge (mergeKachinukiSubResults) keeps any stored row a payload
  // omits, so a bout the operator CLEARED back to 0-0 kept the point it was
  // cleared of: it came back on reload, on every other surface, and under End
  // match. So a row goes out, played or not, when it is:
  //   - the bout being fought (kachinukiCurBoutIdx) or the earlier bout being
  //     corrected in place (editingDoneBoutIdx): the rows an operator edits.
  //     This cannot ask what the server holds, because the court feed lags
  //     the editor: a point autosaved a moment ago is stored while this board's
  //     copy of the server row (serverSubs) still reads 0-0, and a clear made
  //     then would read as "nothing to clear". An unscored pairing row is also
  //     a shape the server already holds after every append, so storing the
  //     current bout early changes nothing else;
  //   - any other row whose stored copy still carries a result this board no
  //     longer shows.
  const kachinukiRowSent = (idx) =>
    subBoutHasBeenPlayed(subs[idx]) || idx === kachinukiCurBoutIdx || idx === editingDoneBoutIdx
    || subBoutHasBeenPlayed(serverSubs[idx]);
  // bc-mrgc: every patch this editor hands its host names the groups it
  // changes (useChangedGroups), worked out with the correction reason given at
  // the prompt (opts.correctionReason) as part of the write.
  // `seenScoreVersion` (request-only, never sent): on a running match the server
  // copy the board showed, the score-events answer's when the board took it
  // (tapBoardOf), so the write's basis claims what this screen showed (stage 3,
  // m1); the outbox adds this device's pending taps to it (`own`).
  const boardSeen = tapMode ? { seenScoreVersion: Number(tapBoard.base.scoreVersion) || 0 } : {};
  const buildPatch = (targetStatus, opts = {}) => {
    const fields = buildPatchFields(targetStatus, opts);
    return claimChanged({ ...(opts.correctionReason ? { ...fields, correctionReason: opts.correctionReason } : fields), ...boardSeen });
  };
  const buildPatchFields = (targetStatus, opts = {}) => {
    if (targetStatus === "scheduled") return { winner: null, status: "scheduled", score: null, ipponsA: [], ipponsB: [], subResults: [] };
    // ONE preserve verdict for this save: the sub-row overlay and the
    // match-level winner below must agree by construction.
    const dhKeep = preserveStoredDaihyosenVerdict({ armed: daihyosenHanteiArmed, pickedSide: daihyosenHantei, tied: daihyosenTied, existingDaihyosen });
    // daihyosenSilent: the genuine-silence discriminator preserveSubHantei
    // (engine) relies on. That function tells a genuinely silent
    // writer (nil ipponsA/B - restore the stored verdict) apart from a
    // deliberate 0-0 withdrawal (explicit [] - let it withdraw) by nil-ness
    // alone, but this editor used to send explicit [] unconditionally for
    // EVERY daihyosen row, silent or not - so a stale editor that never
    // adopted a verdict recorded elsewhere (an SSE gap, or an offline-queue
    // replay saving an unrelated bout) erased that verdict on its next save,
    // indistinguishable on the wire from an operator actually cancelling it.
    // A row is genuinely silent only when BOTH halves hold: the operator has
    // not moved its SCORE part away from what the SERVER holds (the row
    // without the two representative picks, `withoutRepPicks`, plus the hantei
    // arm/pick and the daihyosen encho counter) AND nothing about it is known
    // locally either (no recorded verdict, no scored points/fouls/draw, no
    // overtime). A representative pick is not part of that score part: it is
    // its own change group (repPickA / repPickB, ordered by the server apart
    // from the bout), so a pick on a bout nobody has scored must leave the
    // scoreline unstated, or the write would stamp the bout and a device that
    // had not yet seen a point struck elsewhere would erase it. An editor that
    // mounted AFTER a verdict/score existed is not silent even if untouched -
    // it is re-stating what it was shown, which is
    // the existing, correct behaviour (daihyosenEnchoFields below re-derives
    // and re-sends it). The first half compares against the live server
    // baseline, not a mount-time snapshot, so it now agrees with
    // daihyosenVerdictDirty beside it rather than answering from a different
    // clock: adopting a row recorded elsewhere is not this operator touching
    // it, and re-sending what we just adopted is exactly what we want.
    // Scope: the restore this omission enables only protects a stored
    // HANTEI verdict - preserveSubHantei bails when the stored row's
    // `HanteiDecided()` is false, so a rep bout settled by a real strike is
    // still blanked by a stale silent save. That is unchanged from the
    // pre-gate explicit-[] behaviour (not a regression this change
    // introduces), not a gap this gate closes.
    // On a running match the row is the board's, so a change of it shows as a tap
    // of this device's still pending on it (the score, the overtime or the
    // verdict, a pick being its own group): the row is then the operator's, and
    // stated, never left for the server to restore over the change.
    const repBoutTapPending = tapMode && tapBoard.moving.some((e) => e.pos === DAIHYOSEN_POSITION && e.kind !== REP_PICK);
    const daihyosenTouched = hasDaihyosen && (
      withoutRepPicks(subs[daihyosenIdx]) !== withoutRepPicks(serverSubs[daihyosenIdx]) ||
      daihyosenVerdictDirty || repBoutTapPending
    );
    const daihyosenKnownLocally = hasDaihyosen && (
      daihyosenHanteiRecorded ||
      subBoutHasBeenPlayed(subs[daihyosenIdx]) ||
      enchoPeriodCount > 0
    );
    const daihyosenSilent = hasDaihyosen && !daihyosenTouched && !daihyosenKnownLocally;
    let subResults = subs.map((s, idx) => {
      const t = subTotals[idx];
      const isDaihyo = idx === daihyosenIdx;
      // Hansoku Hs already in pts arrays via applyFoulIncrement: no fold.
      const aAll = s.aPts.slice(0, MAX_IPPONS_PER_SIDE);
      const bAll = s.bPts.slice(0, MAX_IPPONS_PER_SIDE);
      // t.winner already carries the hantei verdict for the daihyosen row
      // (boutWinnerSide's hanteiSide input), so no per-row overlay is needed.
      const wKey = t.winner;
      const w = wKey === "a" ? m.sideA : wKey === "b" ? m.sideB : null;
      // A per-bout fusensho is written as decision "fusensho", ahead of the
      // hikiwake/fought mapping. The daihyosen always carries decision="daihyosen".
      // A bout nobody has fought yet stays decision "": it is not a hikiwake,
      // and writing one made an untouched row indistinguishable from an
      // operator-marked Tie on the server and on the next open, which is
      // what let a team match finish with bouts unfought (bc-tmfn).
      let decision = "";
      if (isDaihyo) decision = "daihyosen";
      else if (s.fusensho) decision = "fusensho";
      else if (t.winner === null && subBoutHasBeenPlayed(s)) decision = "hikiwake";
      const teamWinnerName = nameOf(w);
      // Competition-type-aware sub-bout identity: a kachinuki bout is consumed
      // per-competitor (advancement + bout-log export), so persist player-name
      // sides + winner; a fixed-position or daihyosen bout settles at the match
      // level. It records NO fighter name (bc-dnst): standings match the
      // match-level side first via isWinForSide, so the row needs none.
      let sideA, sideB, winner;
      // bc-pnum: the winner's squad MEMBER ID, stamped from wKey -- the SIDE
      // the operator picked -- and never from the winner's name. It is the
      // only channel that survives two opposing fighters sharing a display
      // name: the server's fallback derivation (ResolveMemberWinnerID) reads
      // the row's names and rightly refuses that case, so without this the
      // bout is attributed by a name comparison that cannot tell the two
      // apart. Consumed by state.SubBoutWinnerSide for IV. Empty when the
      // row's own id is unknown (a typed-name override, or a bout the server
      // has not paired yet), which leaves the server's name derivation to
      // answer exactly as before. Kachinuki and the representative bout only: a
      // fixed-format bout row names the TEAMS, which are unique by rule.
      let winnerMemberId = "", sideAMemberId = "", sideBMemberId = "";
      // playerNamesForBout is a pure lookup, read once for the two rows that carry
      // fighters: a kachinuki bout's fighters, and the representative's own pick.
      const fighters = isKachinuki || isDaihyo ? playerNamesForBout(idx) : null;
      if (isKachinuki && !isDaihyo) {
        ({ sideA, sideB, winner } = resolveKachinukiBoutSides({ aName: fighters.aName, bName: fighters.bName, wKey, teamWinnerName }));
      } else {
        // A fixed-order (or daihyosen) bout settles at the MATCH level, so the
        // row records no per-fighter identity: the winner is the team, and the
        // side names stay EMPTY rather than repeating the team's own name.
        //
        // They used to hold the team name, and that value was never a
        // fighter's: every display then had to know it was not a person, and
        // one that did not (the score sheet, the overlay) showed the team's
        // name where the competitor goes as soon as a lineup was missing. The
        // storage is the source of truth, so the row is simply honest about
        // what it knows (operator ruling 2026-09-17, bc-dnst).
        //
        // Nothing needed the copy. Attribution reads the MATCH-level name
        // first (state.SubBoutWinnerSide: `sub.Winner == sideAName`, with the
        // `sub.SideA` arm guarded against ""==""), and the JS IV fallback
        // mirrors it. The server's own quick-score path already writes this
        // exact shape for the same reason (handlers_match.go).
        //
        // The DAIHYOSEN row is the exception and keeps the team names: the
        // hantei mark is placed on the WINNER's side, and the serializer
        // decides which side that is by comparing the winner to this row's
        // own sideA/sideB (placeHt, api_serializers.jsx). Blanking them there
        // dropped the Ht from the wire, which a test caught. A rep bout is
        // won by a team, so naming the teams on that row is honest anyway.
        sideA = isDaihyo ? sideAName : "";
        sideB = isDaihyo ? sideBName : "";
        winner = teamWinnerName;
      }
      // The two SIDE ids travel with the winner's, because the winner id
      // alone settles nothing: every consumer compares it against these two,
      // so a row carrying one and not the others is read exactly like a row
      // carrying none. The server stamps them when IT appends a pairing,
      // but the first bout of an encounter is built here, and a browser run
      // on a real same-name pairing is what showed that gap -- the unit
      // fixtures had hand-written all three. On the representative row they
      // are the operator's picks (bc-dhrp), beside the team names above.
      if (fighters) {
        sideAMemberId = fighters.aMemberId || "";
        sideBMemberId = fighters.bMemberId || "";
        if (winner) winnerMemberId = (wKey === "a" ? fighters.aMemberId : wKey === "b" ? fighters.bMemberId : "") || "";
      }
      const entry = {
        position: isDaihyo ? DAIHYOSEN_POSITION : idx + 1,
        sideA,
        sideB,
        ipponsA: aAll,
        ipponsB: bAll,
        hansokuA: s.aFouls,
        hansokuB: s.bFouls,
        winner,
        decision,
      };
      // Omitted, not stated empty. On a numbered row an absent key leaves the
      // stored id and the server's own derivation untouched, which is what "this
      // writer knows no id" has to mean. On the representative row an absent id
      // is how a CLEARED pick is sent, by naming that side's pick group: the write
      // carries that row, so statedGroups adds repPickA and repPickB
      // (match_groups.jsx) and groupKey reads an absent id as empty. The server
      // copies the bout row WITHOUT the picks (CopyGroup keeps the destination's)
      // and moves each side's pick as its own group, so an id left off the row
      // clears the stored one only when that side's group is named. A typed-name
      // override resolves to no id at all (playerNamesForBout short-circuits it), so
      // a substitution never sends the replaced fighter's id under the new name.
      if (sideAMemberId) entry.sideAMemberId = sideAMemberId;
      if (sideBMemberId) entry.sideBMemberId = sideBMemberId;
      if (winnerMemberId) entry.winnerMemberId = winnerMemberId;
      // bc-kfnl: a row never carries the kachinuki `recorded` mark. The server
      // is its only writer (the "recorded" merge group, which no client write
      // names) and ignores it on the wire, so the sheet does not send it.
      // mp-4pc: encho + hantei are valid ONLY on the daihyosen
      // (validation.go validateSubBout). daihyosenEnchoFields emits the two
      // independently: encho is optional for a hantei decision.
      if (isDaihyo && daihyosenSilent) {
        // Genuine silence (see daihyosenSilent above): omit the scoreline
        // entirely rather than stating an explicit []. Must NOT set
        // decidedByHantei at all, not even false: toBackendMatchResult
        // (api_serializers.jsx) only forwards ipponsA/ipponsB UNTOUCHED when
        // decidedByHantei is absent (its `typeof !== "boolean"` early
        // return) - setting the flag to anything, including false, routes
        // the row through stripHt(), which maps a missing array back to []
        // and reintroduces the exact erasure this branch exists to avoid.
        delete entry.ipponsA;
        delete entry.ipponsB;
      } else if (isDaihyo) {
        // The verdict is always stated, never omitted: the editor adopts what
        // the server holds, so it is never ruling on something it did not show.
        // (There used to be a hanteiKnown guard for exactly that blind spot —
        // an editor mounted before the verdict existed went silent rather than
        // erase it. Adoption removes the blind spot, so the guard went too.)
        // ORDER MATTERS below: daihyosenEnchoFields writes the field first and
        // dhKeep restores a preserved `true` over it. Swapping the two lines
        // re-opens the regression they exist to prevent (fixing an unrelated
        // bout score silently flipping a hantei win into a hikiwake). Note the
        // limit of that restoration: dhKeep puts the BOOLEAN back, and the
        // serializer turns a boolean into a mark only when the winner names a
        // side. For an UNATTRIBUTABLE stored verdict (a winner matching
        // neither side, i.e. rename-drifted or hand-edited data) there is no
        // side to mark, so the row goes out markless - CLAUDE.md's accepted
        // no-mark class (ii), and the only shape the server takes, since
        // validateHanteiMarkPlacement rejects a mark it cannot attribute.
        // That markless row is also why this protection is one save deep,
        // not permanent, for the unattributable case: see
        // preserveStoredDaihyosenVerdict's doc comment (admin_scoring_team_bouts.jsx) for the decay.
        Object.assign(entry, daihyosenEnchoFields({ enchoPeriodCount, daihyosenTied, daihyosenHantei }));
        if (dhKeep) Object.assign(entry, dhKeep);
      } else if (isKachinuki && s.encho > 0) {
        // mp-gmcg: numbered-bout encho is the KACHINUKI knockout-tie
        // resolution (same pair keeps fighting the same bout; daihyosen
        // does not exist in kachinuki). validateSubBout relaxes the
        // daihyosen-only encho gate for kachinuki competitions. Hantei
        // stays daihyosen-only: never emitted here.
        entry.encho = { periodCount: s.encho };
      }
      return entry;
    });
    // Kachinuki appends bouts dynamically, so the all-positions map above leaves
    // untouched trailing positions. Drop them, keeping the daihyosen and every
    // row kachinukiRowSent names above (see subBoutHasBeenPlayed). Team matches
    // keep every position; an unplayed one carries decision "" and Finish
    // refuses until it has a result.
    if (isKachinuki) {
      subResults = subResults.filter((_entry, idx) => idx === daihyosenIdx || kachinukiRowSent(idx));
    }
    // While an unattributable stored verdict is being preserved (armed,
    // unpicked), the MATCH-level result must survive too: deriving winner
    // null + hikiwake here while the sub row keeps its verdict silently
    // flipped a pool encounter's W/L/T to a draw (knockout saves bounced off
    // "cannot mark completed with no winner").
    // A correction that keeps a recorded withdrawal (keepsWithdrawal) keeps its
    // winner too: the server stores the ruling's winner whatever the bouts
    // say, so this write names it rather than the bouts' leader, and the
    // shiaijo page's local bracket advance (maybeAdvanceLocal) cannot move the
    // team that withdrew into the next round.
    const winner = keepsWithdrawal ? (m.winner || null)
      : teamWinner === "a" ? m.sideA : teamWinner === "b" ? m.sideB : (dhKeep ? (m.winner || null) : null);
    // correctionReason rides a correction to a completed match.
    const correctionBlock = isComplete && correctionReason ? { correctionReason } : {};
    // When transitioning to "running" (▶ Start), teamWinner is typically
    // null (0–0). Don't emit score.type: "hikiwake": toBackendMatchResult
    // maps score.type to decision, which would persist a draw decision on
    // a running match. Send score.live: true with no completed-state semantics
    // so the backend leaves decision empty until the match actually finishes.
    if (targetStatus === "running") {
      return {
        winner: null,
        status: "running",
        ipponsA: [],
        ipponsB: [],
        score: { type: "ippon", winnerPts: 0, loserPts: 0, fouls: { a: 0, b: 0 }, live: true, corrected: isComplete },
        subResults,
        ...enchoBlock(),
        ...(opts.kachinukiBoutFinal ? { kachinukiBoutFinal: true } : {}),
        // The answer about a pause a start carries (pauseEndFor).
        ...(opts.endsPause === undefined ? {} : { endsPause: opts.endsPause }),
      };
    }
    // mp-gmcg: [End match] carries a context-derived outcome
    // (deriveKachinukiEndOutcome). The winner is the LAST SCORED BOUT's
    // team, NOT the IV/PW leader: kachinuki is decided by exhaustion or
    // the taisho-defeated rule, both of which the last bout expresses and
    // both of which record decision "kachinuki-exhaustion". A tied last
    // bout in pools/league ends the encounter as a drawn match
    // ("hikiwake"); a knockout tie never reaches here (End is blocked).
    if (opts.endOutcome) {
      const eo = opts.endOutcome;
      const endWinnerSide = eo.kind === "win" ? eo.winnerSide : null;
      return {
        winner: endWinnerSide === "a" ? m.sideA : endWinnerSide === "b" ? m.sideB : null,
        status: "completed",
        ipponsA: [],
        ipponsB: [],
        decision: eo.kind === "win" ? "kachinuki-exhaustion" : "hikiwake",
        score: {
          type: endWinnerSide ? "ippon" : "hikiwake",
          winnerPts: endWinnerSide === "a" ? ivA : ivB,
          loserPts: endWinnerSide === "a" ? ivB : ivA,
          fouls: { a: 0, b: 0 },
          corrected: isComplete,
        },
        subResults,
        // A kachinuki encounter never sends a match-level (E) (operator ruling
        // 2026-09-24, bc-kheb): enchoBlock reads encounterEnchoCount, which is
        // 0 here. Each bout that actually went to overtime records its own
        // `encho` on its SubMatchResult (entry.encho above), so no overtime is
        // lost. The DRAWN-end gate stays as it was (mp-gmcg review): a match
        // that went to encho cannot end tied, so the two never ride together.
        ...(endWinnerSide ? enchoBlock() : {}),
        ...correctionBlock,
      };
    }
    const [winnerPts, loserPts] =
      teamWinner === "a" ? [ivA, ivB] :
      teamWinner === "b" ? [ivB, ivA] :
      [Math.max(ivA, ivB), Math.min(ivA, ivB)];
    return {
      winner,
      status: "completed",
      ipponsA: [],
      ipponsB: [],
      // ONE swap, not two mirrored ternaries that had to agree by eye - the
      // failure the third branch below exists to document already happened once.
      // That branch is the dhKeep case: a PRESERVED but unattributable
      // verdict forces type "ippon" while teamWinner stays null, and the old
      // two-way ternary then fell through to the SHIRO figures for both
      // slots - labelling the loser's IV as the winner's whenever the two
      // differ. max/min cannot name the side either, but it can never invert
      // them, and in every reachable daihyosen IV is tied so both agree.
      score: { type: (teamWinner || dhKeep || keepsWithdrawal) ? "ippon" : "hikiwake", winnerPts, loserPts, fouls: { a: 0, b: 0 }, corrected: isComplete },
      subResults,
      ...enchoBlock(),
      ...correctionBlock,
      // After Remove withdrawal this result replaces the recorded ruling.
      ...clearWithdrawalBlock,
    };
  };

  // adoptRecordBoutAnswer: what Record bout does with the server's answer to
  // its running write (the settled answer of the outbox's entry, bc-evts).
  const adoptRecordBoutAnswer = (res) => {
    // mp-gmcg review C1: if a prior [Remove this bout] left
    // matchOverride shadowing the `match` prop, adopt THIS
    // write's own fresh subResults into the override directly
    // rather than waiting for the prop to change (it can
    // return to exactly its pre-removal length, which the
    // id+length effect of the match override can never observe — see
    // that effect's comment). A failed write resolves with no
    // subResults (the host's onSubmit swallows the error), so
    // this is a no-op then and the still-correct override is
    // left untouched.
    if (mountedRef.current && res && Array.isArray(res.subResults)) {
      // With the stamp the advance gave the match (bc-hlck):
      // the sheet's next tap on the new bout is floored by
      // the match it shows, and the override is what it
      // shows until the prop catches up; and the floor of the next tap (bc-cse),
      // held apart from the override for the common case with none.
      const stamp = Number(res.modifiedAt) || 0;
      const held = recordBoutStampRef.current;
      if (stamp > 0) recordBoutStampRef.current = { id: mHost.id, at: Math.max(held.id === mHost.id ? held.at : 0, stamp) };
      setMatchOverride(prev => prev ? {
        ...prev,
        match: { ...prev.match, subResults: res.subResults, ...(stamp > 0 ? { modifiedAt: stamp } : {}) },
      } : prev);
    }
    // F5: same reasoning as Start match (the dock) -- Record bout
    // also submits status:"running" and is also an explicit
    // operator tap, not the debounced autosave
    // _notifyScoreSuperseded stays silent for. Check directly
    // rather than relying on the broadcast.
    // bc-cse: which not-saved banner, if any. Same one owner
    // as Start match; see write_result.jsx.
    if (mountedRef.current) {
      const banner = notLandedBanner(res);
      if (banner) setWriteFailed(banner);
    }
  };

  const doSubmit = async (fn) => {
    setSubmitting(true);
    // Clear any prior failure banner when the operator explicitly submits
    // again: mirrors ScoreEditorModal.doSubmit.
    if (mountedRef.current) setWriteFailed(null);
    // Return the awaited result (rather than discarding it, as before) so
    // call sites that submit with status:"running" -- the ones
    // _notifyScoreSuperseded deliberately stays silent for -- can check
    // writeWasSuperseded themselves. See writeFailed's declaration (admin_scoring_team.jsx). A
    // wrapper passed to doSubmit must return the write's result, or the pending
    // banner and the refusal disarm below both lose it.
    let res;
    try {
      res = await fn();
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
    // The server's answer: a pending one's (the outbox has the write) when it
    // comes, read through a callback, never waited for.
    const judge = (answer) => {
      keptInHistory.noteFromWrite(answer);
      // A refused write disarms the two-tap commits (writeWasRefused): left
      // armed, one tap re-sent the write just refused. A queued one stays armed.
      if (writeWasRefused(answer) && mountedRef.current) {
        setFinishArmed(false);
        setEndArmed(false);
      }
    };
    if (writePending(res)) res.settled.then(judge, () => judge(undefined));
    else judge(res);
    // A queued write has NOT reached the server. Flag it so the dock's banner
    // says so; the sync subscription clears it once the queue drains, and the
    // terminal-fail subscription replaces it with the not-saved banner if the
    // write is ultimately refused.
    if (mountedRef.current && writeRetryable(res)) setPendingWrite(res);
    return res;
  };

  // Raw server rows are safe to adopt directly: the only per-sub field the
  // client derives is decidedByHantei, which none of these responses carry.
  // `answer` is the stamped match a representative-bout add or remove answers
  // with; the kachinuki bout removal passes none, its answer being unstamped.
  // Returns the match the editor shows from now on, or null when there was no
  // log to adopt.
  // `from` is the server copy the change was made over (the board's base, a
  // score-events answer newer than the prop included): the sheet shows the
  // change over it, so the board is made from the change and not from that
  // newer answer (stage 5 review 1, J1).
  const adoptServerSubs = (subResults, answer, from) => {
    if (!Array.isArray(subResults)) return null;
    // From the LATEST prop, not the `match` this closure captured: the parent
    // may have re-rendered while the request was out (an SSE push racing it),
    // and every field but subResults would revert to its click-time value.
    const latest = matchRef.current;
    const at = Number(answer?.modifiedAt) || 0;
    // No override when the prop already holds the answer: the override only
    // bridges the gap until the parent catches up, and one that shadows a
    // current prop is never cleared.
    if (holdsAnswer(latest?.modifiedAt, at)) {
      setMatchOverride(null);
      return latest;
    }
    // Unstamped, the log alone decides, and a prop that carries it already
    // needs no override. An earlier adopt's override goes too: after Add then
    // Remove with no prop refresh between them, the prop holds the log Remove
    // returned, and the Add's override would otherwise keep the removed row on
    // the sheet.
    if (at === 0 && subsKey(latest?.subResults) === subsKey(subResults)) {
      setMatchOverride(null);
      return latest;
    }
    // A newer stamped answer is the match as that write left it, so besides
    // the log the sheet takes its status (an add or remove leaves the match
    // running, a finished one included, so the next point autosaves) and the
    // team match's overtime (a remove clears it), or the next save would write
    // the prop's back. Winner and decision stay the prop's: the client shapes
    // them (normalizeMatch), and the answer carries them raw.
    // The answer's score version and sessions go with it, so a score-events
    // answer older than it is not what the board is made from.
    const shown = at > 0
      ? {
        ...latest, subResults, encho: answer.encho, ...(answer.status ? { status: answer.status } : {}),
        ...(answer.scoreVersion != null ? { scoreVersion: answer.scoreVersion } : {}),
        ...(answer.eventSeqs ? { eventSeqs: answer.eventSeqs } : {}),
      }
      : { ...latest, ...from, subResults };
    setMatchOverride({ match: shown, at });
    return shown;
  };

  // Start the match first (a scheduled sheet, its draft with it) before an add
  // changes the bout log, so the add is judged on a running match and a queued
  // match starts through the score path's court and eligibility checks. Handed
  // to the outbox in this tick, ahead of the add, so it is sent first; nothing
  // waits for it (bc-evts). `endsPause` is the answer about a pause it carries.
  const saveRunningSheet = (endsPause) => {
    const startPatch = buildPatch("running", { endsPause });
    // An own Start like the Start button's (stage 5 review 7): the owner shows
    // it with the bouts it carries and reads its answer, so the move to
    // running it makes is never read as another device's, whatever the add
    // after it is answered.
    const ownStart = own.begin(OWN_START, { subResults: startPatch.subResults || [], encho: startPatch.encho || null });
    // bc-adna: an admin host's Start anyway is an own Start of its own.
    const forcedStart = (f) => own.settle(own.begin(OWN_START, { subResults: startPatch.subResults || [], encho: startPatch.encho || null }), f);
    const sent = doSubmit(() => onSubmit(startPatch, { onRefusal: own.claimRefusal(ownStart), onForced: forcedStart }));
    Promise.resolve(sent).then((res) => own.settle(ownStart, res), () => own.answer(ownStart, OWN_REFUSED));
    // A save the server turns away says so beside the change, when its answer
    // comes (a callback, never a wait).
    Promise.resolve(sent).then((res) => (writePending(res) ? res.settled : res)).then((body) => {
      const banner = mountedRef.current && notLandedBanner(body);
      if (banner) setWriteFailed(banner);
    }, () => {});
    // What it carried, for the change made after it.
    return startPatch;
  };

  // runRepBoutChange: the representative-bout add and remove, one sequence
  // (bc-dhas). Each passes only what differs: whether to save the sheet first
  // (preSave), the request (send), the sheet it leaves (optimistic), its
  // refusals by code, and what it leaves undone (notDone, also the words for
  // an error that says nothing). Nothing waits on the network (bc-evts): a
  // tap made meanwhile is autosaved after the change in the outbox's order,
  // and a mounted editor adopts the server's bout log when the answer comes
  // and stays open (operator decision 2026-09-27).
  const runRepBoutChange = (change) => {
    const { preSave, send, optimistic, clearsEncho, refusals, notDone } = change;
    // R1: a change the sheet does not save first is made from the server's
    // copy (below), so over unsaved entries it asks first; with none, or once
    // the operator chose to discard them, it goes on as it always did.
    if (!preSave && !change.discardConfirmed && holdsUnsaved(unsavedRef)) {
      if (repDiscardAskingRef.current) return;
      repDiscardAskingRef.current = true;
      confirmDiscardUnsaved(unsavedRef, change.question, onDiscardUnsaved).then((go) => {
        repDiscardAskingRef.current = false;
        if (go && mountedRef.current) runRepBoutChange({ ...change, discardConfirmed: true });
      }, () => { repDiscardAskingRef.current = false; });
      return;
    }
    // bc-drev D4 b: a change that saves the sheet first starts a queued match,
    // the first result of a drawn competition. Asked BEFORE anything below is
    // shown or queued, so a Not yet adds nothing and starts nothing, and an
    // add never reaches the outbox ahead of an answer the operator has not
    // given. Only when it asks is anything awaited.
    if (preSave && !change.firstResultAsked && firstResultAsks(m.compId, m.id)) {
      if (repFirstResultAskingRef.current) return;
      repFirstResultAskingRef.current = true;
      confirmFirstResultFor(m, true).then((go) => {
        repFirstResultAskingRef.current = false;
        if (go && mountedRef.current) runRepBoutChange({ ...change, firstResultAsked: true });
      }, () => { repFirstResultAskingRef.current = false; });
      return;
    }
    // bc-late: then whether that start ends a pause, in the same way (the same
    // ref: one question about this start is open at a time).
    let { endsPause } = change;
    if (preSave && endsPause === undefined) {
      const pause = pauseEndFor(m);
      if (pause.ask) {
        if (repFirstResultAskingRef.current) return;
        repFirstResultAskingRef.current = true;
        pause.ask().then((answer) => {
          repFirstResultAskingRef.current = false;
          if (answer.start && mountedRef.current) runRepBoutChange({ ...change, endsPause: answer.endsPause });
        }, () => { repFirstResultAskingRef.current = false; });
        return;
      }
      ({ endsPause } = pause);
    }
    setEditorErr("");
    // The change puts a finished match back to running on this sheet: its own
    // status write, so no draft is kept as if another device had reopened it.
    // On a running match it moves no status, and the owner records none
    // (stage 5 review 6).
    const ownToken = own.begin(OWN_REP);
    // A typed representative still being named answers for the row this change moves: its
    // answer must land nothing on whatever row is then the daihyosen. Both sides' picks are
    // superseded here (the newer pick wins). Add and Remove are disabled while one is out
    // (namesTyping), so this is the backstop, not the usual path.
    newRepPick("a");
    newRepPick("b");
    // bc-evts (the governing rule): nothing here waits. The pre-save, the add or
    // remove, and every autosave after them are entries of this match in the
    // outbox, sent strictly in that order, so the server judges the change on
    // the bouts as saved and no later save overtakes it. The sheet shows the
    // change at once; the server's answer is adopted when it comes, unless a
    // later change has been made since (the token), and a refusal puts the
    // server's sheet back.
    const presaved = preSave ? saveRunningSheet(endsPause) : null;
    const token = ++repChangeTokenRef.current;
    const current = () => mountedRef.current && repChangeTokenRef.current === token;
    const refused = (msg) => {
      if (!current()) return;
      setMatchOverride(null);
      setEditorErr(msg);
    };
    // A refusal is said here, beside the change (the `settled` rejection
    // below), and claimed so the queue's own alerts do not say it again; but
    // only while this sheet can say it (R2): unmounted, or outdated by a later
    // change, it is not claimed and the outbox raises its alert.
    const claim = () => current();
    let sent;
    try {
      sent = send(claim);
    } catch (e) {
      own.answer(ownToken, OWN_REFUSED);
      refused(refusals.get(String(e?.message || "")) || String(e?.message || "") || notDone);
      return;
    }
    // Its answer, as it comes, to the owner of this sheet's own status writes.
    Promise.resolve(sent).then((res) => own.settle(ownToken, res), () => own.answer(ownToken, OWN_REFUSED));
    // The change as the sheet shows it until the answer comes: the row added
    // or taken off, and the match running (the server leaves it so either way,
    // a finished one included, so the next point autosaves); a remove clears
    // the team match's overtime too, as the server's does, so no save after it
    // writes the cleared overtime back.
    const latest = matchRef.current;
    // From the server's copy, never the board: the board's pending taps are
    // folded on again over whatever the sheet shows. That copy is the one the
    // board is made from (its base), a score-events answer newer than the
    // prop included, whose score version the override takes with it, or the
    // board would go on being made from that answer and never show the change
    // (stage 5 review 1, J1).
    // A queued sheet's change goes after its pre-save Start, so it is made
    // over the rows that Start carries, the draft on the board, never over
    // the host's queued copy, which would hide them (stage 5 review 7).
    const base = tapBoardOf(mHost, teamFold).base;
    const rows = presaved ? (presaved.subResults || []) : (base.subResults || []);
    const shown = { ...latest, ...base, subResults: optimistic(rows), status: "running", ...(clearsEncho ? { encho: undefined } : {}) };
    setMatchOverride({ match: shown, at: 0 });
    setEnchoPeriodCount(initialEnchoPeriodsForMatch(shown));
    Promise.resolve(sent).then((res) => {
      if (!writePending(res)) return res;
      return res.settled;
    }).then((res) => {
      if (!current()) return;
      // Discarded from the held-writes list: the server's sheet stands.
      if (res && res.discarded === true) { setMatchOverride(null); return; }
      if (writeDidNotLand(res)) {
        setMatchOverride(null);
        setWriteFailed(notLandedBanner(res));
        return;
      }
      const adopted = adoptServerSubs(res && res.subResults, res);
      // The one overtime counter moves with the row, between the rep bout's
      // and the team match's, re-seeded from the match the sheet now shows.
      if (adopted) setEnchoPeriodCount(initialEnchoPeriodsForMatch(adopted));
    }, (e) => {
      const msg = String(e?.message || "");
      refused(refusals.get(msg) || msg || notDone);
    });
  };

  return { adoptRecordBoutAnswer, buildPatch, doSubmit, removeCurrentBout, runRepBoutChange, submitDecision, submitRepresentative };
}
