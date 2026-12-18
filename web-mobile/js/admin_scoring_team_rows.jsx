// The team score sheet's bout rows (useTeamSheetRows): the rows as the server
// holds them (serverSubs) and as the sheet shows them (subs), the fusensho
// snapshots a running match keeps beside its board, the operator's edits of the
// draft and the taps a running match sends for them (points, fouls, fusensho,
// draw, fighter and representative picks), the bout totals and the team result,
// the removal of a recorded withdrawal (useWithdrawalRemoval), the knockout tie
// block and the Finish refusal for bouts with no result.
// Split out of admin_scoring_team.jsx (bc-tsem). It imports no other
// admin_scoring_team_* module but the leaf _bouts.jsx.

const { useState, useLayoutEffect } = React;

import {
  MAX_IPPONS_PER_SIDE,
  isBoutDecided,
  applyFusenshoToggle,
  clearFusensho,
  applyBoutScoreEdit,
  applyFoulIncrement,
  reconcileFoulsAtOpen,
  nextFoulOnDecrement,
  useWithdrawalRemoval,
  withdrawalInForce,
  withdrawnKeyOf,
  shownMarkIds,
} from './admin_scoring_shared.jsx';
import { IPPON_ADD, IPPON_REMOVE, FOUL_ADD, FOUL_REMOVE, BOUT_DECISION, BOUT_FIGHTER, REP_PICK } from './score_events.jsx';
import { GROUP_REP_PICK_A, GROUP_REP_PICK_B, boutGroup } from './match_groups.jsx';
import { decisionWord } from './write_result.jsx';
import { realIppons, hanteiTied, nameOf, DEFAULT_WIN_IPPON } from './result_slot.jsx';
import { creditedSideKey, creditedTotals } from './team_default_credit.jsx';
import { teamResultLabel, isKoTieBlocked, unfinishedTeamBouts, unfinishedTeamBoutsMessage, boutWinnerSide, teamEncounterHasResult, fusenshoSideFromSub, subBoutHasBeenPlayed, reconcileRowsToPositions, pickDaihyosenRepresentative, withoutRepPicks } from './admin_scoring_team_bouts.jsx';
import { DAIHYOSEN_POSITION } from './pool_ids.jsx';

export function useTeamSheetRows({
  claimChanged, daihyosenHantei, daihyosenIdx, dropMemberPicksRef, emitBoutTap, hasDaihyosen,
  isComplete, isKachinuki, isKnockoutPhase, liveBoardRow, m, mHost, pendingWrite, positions,
  recordedDaihyosenSide, setFinishArmed, setFusenshoRefusal, setOperatorEditSeq, sheetRowsRef,
  tapMode, teamSize,
}) {
  const existingSub = m.subResults || [];
  // Reopening a saved bout: SubMatchResult.decision "fusensho" marks a
  // per-bout fusensho, and fusenshoSideFromSub works out which side was
  // awarded it, so the Fusensho button shows as pressed.
  const sideAName = nameOf(m.sideA);
  const sideBName = nameOf(m.sideB);
  // seedSubAt builds the local sub state for one position index from the
  // CURRENT match prop (existingSub is re-derived each render). Used for
  // the one-time initial seed below AND to extend the rows when the server
  // appends a kachinuki bout while the modal is open (the shape
  // reconciliation after the subs state declaration).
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
        // Reconciliation (reconcileRowsToPositions, admin_scoring_team_bouts.jsx)
        // matches on this and never on the index.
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
  useLayoutEffect(() => { sheetRowsRef.current = { subs, serverSubs, setSubs }; }, [subs, serverSubs, setSubs, sheetRowsRef]);
  // The representative bout's row is one group (bout:-1) for the score, the overtime
  // count and the Ht verdict. Taking the count or the verdict from the server agrees with
  // that row, unless this sheet's draft holds an unsaved edit of the row's score (those
  // adopts take no score). The per-row adopt (useTeamSheetSync,
  // admin_scoring_team_sync.jsx) agrees with the row when it takes the row
  // itself. Called from the useAdoptFromServer adopts in admin_scoring_team.jsx,
  // at effect time, when this render's boards are all declared.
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
  // and bump a counter the disarm effect keys on; the adopts (admin_scoring_team.jsx,
  // admin_scoring_team_sync.jsx) and the shape reconciliation above use the bare setSubs. A new operator-driven mutation
  // that reaches for setSubs directly is therefore visibly out of pattern.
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
  // listener (registered by useSideMembers, admin_scoring_team_members.jsx, for
  // the side lists) sees this render's rows.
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
  // made in admin_scoring_team.jsx, beside the effects that disarm it.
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
  // teamWinner itself is left alone (the Finish gates read it, and
  // Finish is refused while a withdrawal is in force anyway).
  //
  // bc-tmfn: IV/PW no longer "stay the bout-derived figures" while a
  // withdrawal is in force -- every bout the withdrawal left with no result
  // of its own is credited to the OTHER side (a fusensho bout's score), as the header's
  // Kiken/Fus. mark and every other surface (the viewer card's summary row,
  // the TV headline, the list rows) already read it. The band
  // (admin_scoring_team_frame.jsx) reads the SAME credited totals: `unscoredBouts`, computed once here, is fed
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
  // score a daihyosen first (the affordance in admin_scoring_team_panels.jsx).
  // Pool draws stay finishable.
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
  // bar moves on, see RecordedWithdrawal, admin_scoring_shared.jsx), so the one thing both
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
  // bc-tmfn: the band's IV/PW (ts.iv/ts.pw in admin_scoring_team_frame.jsx, via teamSides) include the
  // credited bouts while keepsWithdrawal holds. bc-cse: withdrawalInForce
  // now DELEGATES to isTeamDefaultWinDecision (team_default_credit.jsx), so
  // this is no longer narrower than all of kiken, fusenpai and fusensho -- it covers
  // fusensho too, which the team editor CAN reach: BarredMatchNotice
  // (mounted in admin_scoring_team_dock.jsx) records a match-level fusensho for the opponent of a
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
  return {
    addBoutFoul, addBoutPoint, agreeRepBoutIfNotHeld, clearWithdrawalBlock, daihyosenTied,
    decisionNoun, existingSub, finishRefusal, ivA, ivB, keepsWithdrawal, koTieBlocked, koTieTitle,
    pickSub, pwA, pwB, recordedWithdrawal, refuseUnfinishedFinish, removeBoutFoul, removeBoutMark,
    removingWithdrawal, rulingShown, seedSubAt, serverBoutWinner, serverSubs, setDrawFor,
    setFusenshoFor, setSubs, setSubsByOperator, sideAName, sideBName, subTotals, subs,
    teamVerdictText, teamWinner, unscoredBouts, updateSub, withBoardFighters, withdrawalRemoval,
  };
}
