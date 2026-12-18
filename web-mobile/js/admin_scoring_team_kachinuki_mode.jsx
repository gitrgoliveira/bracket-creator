// The team score sheet's kachinuki bout mode (useKachinukiBoutMode): whether the
// sheet is in bout mode, the roster read behind the advisory line (and its
// once-per-match warning toast), the current bout and what closes it, the bouts
// already fought, Encho and Undo encho on the current bout, the bouts an operator
// adds by hand and the removal's resize, the rows to render (visiblePositions),
// and the effect that disarms every two-step confirm on an operator edit.
// Split out of admin_scoring_team.jsx (bc-tsem). It imports no other
// admin_scoring_team_* module but the leaves _bouts.jsx and _kachinuki.jsx.

const { useState, useEffect, useRef } = React;

import { isBoutDecided } from './admin_scoring_shared.jsx';
import { ENCHO_ADD, ENCHO_REMOVE } from './score_events.jsx';
import { useLatestRef } from './latest_ref.jsx';
import { subBoutHasBeenPlayed, REPRESENTATIVE_KEY } from './admin_scoring_team_bouts.jsx';
import { isKachinukiBoutMode, isKachinukiBoutRemovable, buildKachinukiEndEntries, deriveKachinukiEndOutcome, kachinukiEnchoAvailable, kachinukiVisiblePositions } from './admin_scoring_team_kachinuki.jsx';
import { kachinukiNoPairingText, kachinukiRosterKey, kachinukiMembersKey, lastNumberedBout, storedBoutRecorded } from './kachinuki_advisory.jsx';
import { pushToast } from './toast_queue.jsx';

export function useKachinukiBoutMode({
  addBoutPoint, daihyosenHantei, daihyosenIdx, editingDoneBoutIdx, emitBoutTap,
  hasDaihyosen, isComplete, isKachinuki, isKnockoutPhase, kachinukiMaxBouts,
  lineupsSettled, m, mFeed, manualBouts, manualMaxPos, maxSubPos, operatorEditSeq,
  positions, servedLineupsKey, serverSubs, setEndArmed, setFinishArmed, setManualBouts,
  setReasonPromptKind, setSubsByOperator, squadA, squadB, subTotals, subs, tapMode,
  updateSub,
}) {
  // While a kachinuki match is being fought, the primary actions record
  // the current BOUT (running write + kachinukiBoutFinal flag) or END the
  // match (operator-led, mp-gmcg): completion is never inferred from
  // roster exhaustion, so a running match: including one that carries a
  // "kachinuki-exhaustion" sub decision after a reopen: is always in bout
  // mode. koTieBlocked does NOT apply to a bout submit (a bout hikiwake is
  // legitimate; the match is not being completed); End match has its own
  // knockout-tie gate via deriveKachinukiEndOutcome.
  const kachinukiBoutMode = isKachinukiBoutMode({ isKachinuki, isComplete, hasDaihyosen });
  // Rows to render: kachinuki shows only bouts that exist in the server log
  // (kachinukiVisiblePositions handles the bout-1 bootstrap, the running
  // current-bout selection, the correction show-all branch, and the
  // always-visible daihyosen slot); fixed-format matches keep all positions.
  // Computed once here and shared by the Record-bout guard and the sheet's
  // render (admin_scoring_team.jsx).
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
  // reads it, and the End confirm, endArmed, is made with finishArmed in
  // admin_scoring_team.jsx, beside the effects that disarm it.)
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
      // reconciliation (reconcileRowsToPositions, admin_scoring_team_bouts.jsx)
      // and would be dropped back to the server seed.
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
  // floor), reconcileRowsToPositions (admin_scoring_team_bouts.jsx) patches the
  // gap every render without ever committing, updateSub(idx) then silently
  // misses the regrown rows, and the effects keyed on subs there see a fresh
  // identity each render (mp-gmcg review F1). Resize to exactly the
  // post-removal positionCount, via the SAME clampPositionCount that sizes
  // positionCount (admin_scoring_team.jsx) — trailing rows the floor still
  // shows are re-seeded from the server baseline.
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
  useEffect(() => { setFinishArmed(false); setEndArmed(false); setReasonPromptKind(""); }, [operatorEditSeq, daihyosenHantei, setFinishArmed, setEndArmed, setReasonPromptKind]);
  return {
    addManualBout, anyMarkScored, applyKachinukiEncho, kachinukiBoutMode,
    kachinukiBoutRemovable, kachinukiCurBoutIdx, kachinukiCurBoutPos,
    kachinukiCurBoutRecorded, kachinukiCurrentBoutPlayed, kachinukiDoneBoutIdxs,
    kachinukiEnchoOffered, kachinukiEnchoUndoable, kachinukiEndOutcome,
    kachinukiLiveBoutAwaitsScore, kachinukiNextManualPos, kachinukiNoLiveBout,
    kachinukiNoPairing, kachinukiRosterShown, resizeSubsTo, scoreCurrentBoutWaza,
    undoKachinukiEncho, visiblePositions,
  };
}
