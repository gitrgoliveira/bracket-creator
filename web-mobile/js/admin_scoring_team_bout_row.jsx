// One numbered bout row of the team score sheet (or its representative bout row):
// the position label, each side's fighter (a name box, a member pick or the
// representative pick), the ippon and foul buttons, the point slots, fusensho and
// the tie toggle. Split out of admin_scoring_team.jsx (bc-tsem). A part: it holds
// no state, and every value it shows or calls is the editor's, named one by one
// below. The bout list keeps the ready-made rows it passes through (the kachinuki
// banner, a recorded bout, a correction warning, the advisory); only a position
// becomes a TeamBoutRow.

import { LineupNameInput, getIpponButtons, isBoutDecided, fusenshoAllowed } from './admin_scoring_shared.jsx';
import { hanteiSlot, sideSlotOrder } from './result_slot.jsx';
import { clearTap } from './tap_guard.jsx';
import { Icon } from './icon.jsx';
import { DAIHYOSEN_POSITION } from './pool_ids.jsx';
import { POS_KEYS_5, boutPositionName, pickManualBoutName, resolveBoutSideDisplayName, rosterWithoutPlacedElsewhere, memberRefusalNote } from './lineup_resolver.jsx';
import { renderTeamBoutMiddle, FUSENSHO_PRESSED_LABEL, SQUAD_MEMBER_LABEL_STYLE, pickDaihyosenRepresentative, lineupNoticeKey } from './admin_scoring_team_bouts.jsx';

// Human-friendly position label for the team-match scoring
// modal. A team size that names its positions (5: the FIK names, 3: Senpo,
// Chuken, Taisho) reads the name, from boutPositionName in lineup_resolver.jsx,
// the single source of truth; other sizes use the position number.
function positionLabelFor(teamSize, index, sub) {
  if (sub && sub.position && typeof sub.position === "string" && sub.position.length > 0 && /[a-z]/i.test(sub.position)) {
    // Backend may emit a name string in Position for non-5 sizes once
    // domain.Position is wire-stable. Use it verbatim when present.
    return sub.position;
  }
  return boutPositionName(teamSize, index) || `Match ${index + 1}`;
}

// fusenshoButtonTitle: what a sub-bout's Fusensho button for side `rs` will
// do. `rs` and `other` are the row's two rowSides entries (key "a"/"b", label
// "AKA"/"SHIRO"). The other side keeps its struck points
// (applyFusenshoToggle), and a refused fusensho (fusenshoAllowed) names the
// side that already won the bout. That win can sit under the winner's own
// fusensho, whose circles are not tapped away, so its undo is named first.
function fusenshoButtonTitle(sub, rs, other) {
  if (sub.fusensho === rs.key) {
    return sub._preFusensho
      ? "Click to undo fusensho: restores the previous score"
      : "Click to undo fusensho: removes the fusensho circles; points already scored stay";
  }
  if (!fusenshoAllowed(sub, rs.key)) {
    return sub.fusensho === other.key
      ? `${other.label} already won this bout: undo their fusensho, then clear their points`
      : `${other.label} already won this bout: clear their points first`;
  }
  return `Mark bout as fusensho: awards fusensho to ${rs.label}; points already scored stay`;
}

export function TeamBoutRow({
  pos,
  addBoutFoul, addBoutPoint, clearHantei, closeDoneBoutEdit, daihyosenHantei, daihyosenIdx,
  daihyosenTied, decisionSubmitting, editingDoneBoutIdx, fusenshoRefusal, ipponTapRef, isKachinuki,
  isNaginataTeam, lineupA, lineupB, lineupFailedA, lineupFailedB, m, manualBouts, mountedRef,
  newRepPick, password, pickSub, playerNamesForBout, positions, readOnly, removeBoutFoul,
  removeBoutMark, renderLineupNotice, repBoutDecidedForParticipant, rosterForSide, selfReport,
  setDrawFor, setFusenshoFor, setFusenshoRefusal, setLineupNotice, sideAName, sideBName,
  sideChangedGuard, slotLabelFor, squadA, squadB, squadLabelFor, stampBoutList, subTotals,
  submitInlineLineup, submitRepresentative, submitting, subs, tapFoulIncrement, tapIppon, tapMode,
  teamAId, teamBId, teamSize, withBoardFighters, wroteSideMembers,
}) {
  const idx = positions.indexOf(pos);
  const s = subs[idx];
  const t = subTotals[idx];
  // Pull the per-side player + position label. existingSub
  // (from the match) and lineup data are both consulted so the
  // bout cell shows e.g. "Match 1 (Senpo): A. Tanaka vs B. Sato".
  const isDaihyoRow = idx === daihyosenIdx;
  const existingSubAtIdx = (m.subResults || []).find(sr => sr.position === (isDaihyoRow ? DAIHYOSEN_POSITION : idx + 1));
  const posLabel = isDaihyoRow ? "Daihyosen" : positionLabelFor(teamSize, idx, existingSubAtIdx);
  // No FIK position handle (Senpo/Jiho/...) for the daihyosen rep bout,
  // nor for kachinuki: with winner-stays-on a bout is the previous
  // winner vs the NEXT team's fighter, not "Jiho vs Jiho", so the label
  // misleads. This is the single home for the rule (the read-only rows
  // simply never render it).
  // Resolve the player name occupying this position on each
  // side: lineup data first (canonical when present), then the
  // SubMatchResult.SideA/SideB strings from a prior score.
  //
  // 5-person teams use named position keys (senpo, jiho, ...);
  // other sizes use the numeric string "1".."N". Try both
  // shapes so this stays size-agnostic.
  const posKey5 = (teamSize === 5 && idx < 5) ? POS_KEYS_5[idx] : null;
  const posKeyN = String(positions[idx]);
  // Same lineup→competitor resolution buildPatch uses (DRY).
  const { aName: playerAName, bName: playerBName, aMemberId: playerAMemberId, bMemberId: playerBMemberId } = playerNamesForBout(idx);
  // bc-pnum: the squad member label riding beside each side's name
  // (squadLabelFor, defined in admin_scoring_team_labels.jsx and passed in as a prop). bc-dnst: on
  // a fixed-order numbered position with no resolved fighter yet,
  // fall back to the seeded BLANK MEMBER's own label (slotLabelFor)
  // -- the number belongs to that member, not to the row, so an
  // unnamed position shows the number of the member a typed name
  // will attach to. The daihyosen row has no such seeded per-row
  // member, so it gets no fallback label. Under kachinuki only the
  // FIRST bout is position-bound (senpo vs senpo, so row 1 is slot
  // 1 on both sides); every later row's fighter follows the
  // results, so an unresolved later row has no default to show.
  const defaultSlotRow = !isDaihyoRow && (isKachinuki ? idx === 0 : idx + 1 <= teamSize);
  const playerALabel = squadLabelFor("a", playerAMemberId, playerAName) || (defaultSlotRow ? slotLabelFor("a", idx + 1) : "");
  const playerBLabel = squadLabelFor("b", playerBMemberId, playerBName) || (defaultSlotRow ? slotLabelFor("b", idx + 1) : "");

  // Feature 2 / layout: each player's name select lives WITH that
  // side's score controls (grouped, and aligned down the sheet),
  // not in the position column. Compute the per-side name props here
  // so they can ride on the rowSides entries below.
  const lineupPosKey = posKey5 || posKeyN;
  // A fixed-order lineup fields each fighter once, so a member already
  // placed at ANOTHER position of this side's lineup is not offered
  // for this row (bc-dnst click test: the list offered a fighter twice
  // and let him be placed on two rows). Kachinuki rows are pairings,
  // not positions, and legitimately repeat the fighter who stays on.
  //
  // bc-dnst: roster entries are now a mix of squad-member objects
  // and plain legacy-name strings (rosterForSide, defined in
  // admin_scoring_team_members.jsx and passed in as a prop). An entry
  // is dropped when its id appears in lineup.memberIds at another
  // position, or its name matches a NON-BLANK name at another
  // position; a blank-named object entry is compared by id only
  // -- every blank slot shares the same empty name, so matching
  // on name would hide every other blank slot the moment one of
  // them is placed.
  // Scoped exactly like the write: a kachinuki row past the first
  // is a pairing, not a position, and legitimately repeats the
  // fighter who stayed on, so its list is unfiltered and its pick
  // never reaches the lineup guard (manualPath below); a row that
  // DOES write a lineup position gets the filtered list.
  const withoutPlacedElsewhere = (roster, lineup) => (
    (isKachinuki && idx > 0) ? roster : rosterWithoutPlacedElsewhere(roster, lineup, lineupPosKey)
  );
  const rosterB = withoutPlacedElsewhere(rosterForSide(m.sideB, lineupB, squadB), lineupB);
  const rosterA = withoutPlacedElsewhere(rosterForSide(m.sideA, lineupA, squadA), lineupA);
  // Where this row's pick on each side files its notice, and where the
  // row looks for it (rowSides below).
  const noticeKeyB = lineupNoticeKey("b", idx);
  const noticeKeyA = lineupNoticeKey("a", idx);
  // member (LineupNameInput's second onSelect argument) is the
  // picked squad-member object when the operator chose one of the
  // row's numbered entries; it is undefined for a typed/"+ Add"
  // name, exactly like buildInlineLineupWrite's own optional arg.
  const pickPlayer = (side, noticeKey) => (value, member) => {
    submitInlineLineup({ side, noticeKey, posKey: lineupPosKey, value, member });
  };
  // mp-gmcg: a manually-added bout has no lineup key (positions
  // beyond teamSize are not valid lineup keys) and no server
  // entry, so its player picks are stored on the local sub state
  // (aName/bName) and ride the subResult itself. The picker is
  // forced to render even with an empty roster so a free-typed
  // name ("+ Add …") is always possible.
  //
  // bc-dnst: pickManual also takes the picked squad-member object
  // (LineupNameInput's second onSelect argument) and stores its id
  // on the sub as `${sideKey}MemberIdOverride`, alongside the name.
  // playerNamesForBout (defined in admin_scoring_team_labels.jsx, passed in as a prop)
  // reads it ahead of the name-based
  // overrideId lookup, which cannot resolve a BLANK squad slot (an
  // empty name matches nothing uniquely) -- storing the id directly
  // is what lets the row's member-number label follow a picked
  // blank slot the same way it does for a within-teamSize pick.
  const isManualRow = isKachinuki && !isDaihyoRow && manualBouts.includes(idx + 1);
  // The write itself (pickManualBoutName, imported from lineup_resolver.jsx) is
  // hoisted out of this row closure; this factory just binds it to
  // the row's own sub/index and this side's key, mirroring
  // pickPlayer above.
  const pickManual = (side, noticeKey, squad, teamId) => (value, member) => {
    setLineupNotice(null);
    // A rename waits on the server, and the side can be given another team
    // meanwhile: the member it names is then the old team's, which is not put in
    // the new team's list nor reported in its row (submitInlineLineup's rule).
    const sideChangedNotice = sideChangedGuard(side, noticeKey);
    return pickManualBoutName({
      sub: tapMode ? withBoardFighters(idx) : s, idx, sideKey: `${side}Name`, memberIdKey: `${side}MemberIdOverride`, squad, teamId,
      compId: m.compId, password, updateSub: pickSub,
      onRenamed: (written) => { if (!sideChangedNotice()) wroteSideMembers(side, written); },
      // A self-run competitor cannot open the Lineups page, so they are
      // pointed at the organizer, as the server's own refusals do.
      onRenameFailed: (typed, e) => {
        if (!mountedRef.current || sideChangedNotice()) return false;
        setLineupNotice({
          key: noticeKey,
          tone: "warn",
          text: `"${typed}" was used for this bout, but the team member could not be renamed. ${memberRefusalNote({ code: e && e.code, reason: e && e.message }, selfReport ? "Ask the tournament organizer to rename them." : "Rename them on the Lineups page.")}`,
        });
        return true;
      },
    }, value, member);
  };
  // mp-gmcg: a kachinuki side with NO resolved name AND no lineup
  // route gets a free-typed name input riding the sub (like a
  // manual row). This covers the one-sided WALKOVER SLOT the engine
  // appends when a hikiwake empties one advisory roster (spec 006
  // decision 2): the operator can fill the empty side to keep
  // fighting (taisho rule / a fighter the app has never seen)
  // instead of taking the walkover fusensho. Scoped tightly: for
  // positions 1..teamSize with a roster present, name picks keep
  // routing through the INLINE LINEUP submit (the existing flow);
  // the free path applies only where that route cannot work —
  // position beyond teamSize (not a valid lineup key, the PUT
  // would 4xx) or no roster to pick from.
  const freeNameA = isKachinuki && !isDaihyoRow && !playerAName
    && (idx + 1 > teamSize || !(rosterA && rosterA.length));
  const freeNameB = isKachinuki && !isDaihyoRow && !playerBName
    && (idx + 1 > teamSize || !(rosterB && rosterB.length));
  // bc-dnst: under kachinuki only the FIRST row is a lineup position
  // (senpo vs senpo); every later row's fighter follows the results
  // (kachinukiHidesLineupPosition states the same rule for display),
  // and a row beyond teamSize has no valid lineup key at all (the
  // server only accepts "1".."teamSize", or the five FIK names). A
  // pick on any such row is a correction of THAT BOUT's fighter, so
  // it rides the sub (pickManual) and never becomes a lineup PUT:
  // routed by row index it 400'd on "6" for a 5-person team, and
  // for rows 2..N it rewrote the roster ORDER while the list, which
  // rightly offers the fighter who stayed on, tripped the one-
  // position-per-member refusal on a pick the app itself offered.
  // Must NOT depend on whether a name already resolved, or a pick
  // made after the bout log named the row would route differently.
  const kachinukiPastFirst = isKachinuki && !isDaihyoRow && idx > 0;
  // Whether a side's picker takes the manual path (the pick rides
  // the sub, no lineup write), computed once per side so the box's
  // visibility (`forceInput`) and its handler (`onSelectName`) can
  // never disagree on it.
  // bc-evts stage 5: on a running match a bout's fighter is a bout.fighter
  // tap, which only a bout past the first takes (the first bout's fighters
  // are the lineup's). bc-kno1: the server seats bout 1 from the match's
  // lineup on every write, whatever the match's status
  // (ReseatKachinukiOpenersTx), so a fighter named on bout 1 any other way
  // is overruled by the seat. So the FIRST row's pick goes through the
  // lineup, running or not, a free name included, as a roster pick does
  // (a manual row is numbered from bout 2, so it is never the first).
  // Positional: the box still renders there with an empty roster, since
  // bout 1 is a lineup slot (lineupSlot below).
  // One exception, a kachinuki side whose lineup read FAILED (not one still
  // out, which is refused and read again): its bout 1 is named by hand, on
  // the row like a later bout, since there is no lineup to go through. The
  // server seats nobody on bout 1 while it cannot read the lineup, and
  // seats the lineup's fighter once it can (the hand name stays only when
  // it is that fighter).
  const firstRowIsLineup = !isDaihyoRow && idx === 0;
  const handNamedFirstB = isKachinuki && firstRowIsLineup && lineupFailedB;
  const handNamedFirstA = isKachinuki && firstRowIsLineup && lineupFailedA;
  const manualPathB = handNamedFirstB || (!firstRowIsLineup && (isManualRow || kachinukiPastFirst || freeNameB));
  const manualPathA = handNamedFirstA || (!firstRowIsLineup && (isManualRow || kachinukiPastFirst || freeNameA));
  // bc-dhrp: the representative bout's picker (submitRepresentative). It is
  // offered whenever the row is open to this viewer: a participant's sheet
  // (selfReport) offers it only while the match runs, and the judges'
  // decision on the row locks it (repBoutDecidedForParticipant). Its roster
  // is the team's whole squad: a representative is usually fielded at a
  // numbered position already, so the placed-elsewhere filter does not apply.
  const repPickable = isDaihyoRow && !repBoutDecidedForParticipant && (!selfReport || m.status === "running");
  const repRosterFor = (side, lineup, squad) => (repPickable ? rosterForSide(side, lineup, squad) : []);
  // A list pick is the member itself; a typed name is resolved (submitRepresentative);
  // a box cleared empties the pick. Nothing here writes a lineup.
  const pickRepresentative = (side, noticeKey, priorId) => (value, member) => {
    setLineupNotice(null);
    const seq = newRepPick(side);
    if (member && member.id) { pickDaihyosenRepresentative({ idx, side, updateSub: pickSub }, member); return; }
    if (!value) { pickDaihyosenRepresentative({ idx, side, updateSub: pickSub }, null); return; }
    submitRepresentative({ side, noticeKey, idx, value, priorId, seq });
  };

  // One picker per side: the representative row's (bc-dhrp: the team's whole squad,
  // and a pick writes the representative's id) or the bout row's (lineup, manual
  // or free name). Its roster, box visibility and handler are derived together, so
  // they cannot disagree on which path a side takes.
  // The handler is held apart from the roster and visibility (sideActions below)
  // but takes the same branches, side by side.
  const pickerB = isDaihyoRow
    ? { roster: repRosterFor(m.sideB, lineupB, squadB), forceInput: repPickable }
    : { roster: rosterB, forceInput: manualPathB };
  const onSelectNameB = isDaihyoRow
    ? pickRepresentative("b", noticeKeyB, s.bMemberIdOverride)
    : (manualPathB ? pickManual("b", noticeKeyB, squadB, teamBId) : pickPlayer("b", noticeKeyB));
  const pickerA = isDaihyoRow
    ? { roster: repRosterFor(m.sideA, lineupA, squadA), forceInput: repPickable }
    : { roster: rosterA, forceInput: manualPathA };
  const onSelectNameA = isDaihyoRow
    ? pickRepresentative("a", noticeKeyA, s.aMemberIdOverride)
    : (manualPathA ? pickManual("a", noticeKeyA, squadA, teamAId) : pickPlayer("a", noticeKeyA));

  // The read-only representative row (no picker: repPickable is false, as a
  // participant's sheet is once decided or not running) names an unpicked side by
  // its team, as the read-only scoreboards do (resolveBoutSideName's daihyosen rule).
  // A pickable box keeps its "Representative" placeholder, and a picked side shows
  // its representative. Display only: buildPatch sends what it always has.
  const repTeamWhenUnpicked = (memberId, teamName) => (isDaihyoRow && !repPickable && !memberId ? teamName : "");
  // Each row: [left side, center score, right side]: left=SHIRO, right=AKA
  // A manual points or fouls edit ends the per-bout fusensho
  // (updateSubScore: the maru marks go, struck points stay,
  // the _preFusensho snapshot is discarded) so the bout becomes a
  // regular fought score once the operator intervenes. Taking a mark
  // off the side the fusensho went against is a correction and keeps
  // it (applyBoutScoreEdit). Re-applying via the Fusensho button
  // captures a fresh snapshot from the current state.
  // onIncrement applies the FIK 2-foul rule via applyFoulIncrement:
  // the 2nd foul auto-awards an H to the OPPONENT and resets this
  // side's foul counter; it ends a fusensho the same way.
  // bc-dnst (operator ruling 2026-09-15): every numbered bout
  // position (not the daihyosen rep bout) shows a typeable name
  // box even when the team has no roster metadata to offer -- a
  // fixed-order team registered without members used to fall back
  // to a static dash there. `lineupSlot` marks that a row IS such
  // a position, and is added to the render gate below regardless
  // of roster/forceInput so the box always renders for it.
  const rowSides = [
    {
      key: "b", tapKey: `${idx}:b`, pts: s.bPts, fouls: s.bFouls,
      color: "shiro", label: "Shiro",
      // The daihyosen is a representative bout, not a lineup position:
      // "daihyosen" is not a valid lineup key (domain/team_lineup.go
      // accepts only senpo/… or "1".."N"), so a name pick there would
      // 4xx, so the picker here writes the representative's member id
      // instead (submitRepresentative).
      // bc-dnst: playerName is the DISPLAYED name only -- a rename
      // reaches a bout already fought via resolveBoutSideDisplayName
      // (id-first against the current squad), while playerBName
      // itself (used by squadLabelFor and by buildPatch's own
      // playerNamesForBout on the wire) stays the stored/resolved
      // name untouched. This covers both the live LineupNameInput's
      // `value` and the read-only static row, which both render
      // from this same prop.
      playerName: resolveBoutSideDisplayName({ squad: squadB, memberId: playerBMemberId, storedName: playerBName }) || repTeamWhenUnpicked(playerBMemberId, sideBName),
      memberId: playerBMemberId,
      memberLabel: playerBLabel, ...pickerB,
      noticeKey: noticeKeyB,
      lineupSlot: !isDaihyoRow && idx + 1 <= teamSize,
    },
    {
      key: "a", tapKey: `${idx}:a`, pts: s.aPts, fouls: s.aFouls,
      color: "aka", label: "Aka",
      // See SHIRO note above.
      // bc-dnst: displayed name only, see the SHIRO note above.
      playerName: resolveBoutSideDisplayName({ squad: squadA, memberId: playerAMemberId, storedName: playerAName }) || repTeamWhenUnpicked(playerAMemberId, sideAName),
      memberId: playerAMemberId,
      memberLabel: playerALabel, ...pickerA,
      noticeKey: noticeKeyA,
      lineupSlot: !isDaihyoRow && idx + 1 <= teamSize,
    },
  ];
  // What each side's controls do, by side key. Kept out of rowSides, which
  // the row hands to functions as it renders, and reached only from a
  // handler or a handler prop, since these read refs when they run.
  const sideActions = {
    b: {
      addPt: (cc) => addBoutPoint(idx, "b", cc),
      removePt: (slot) => removeBoutMark(idx, "b", slot),
      decFoul: () => removeBoutFoul(idx, "b"),
      onIncrement: () => addBoutFoul(idx, "b"),
      onSelectName: onSelectNameB,
    },
    a: {
      addPt: (cc) => addBoutPoint(idx, "a", cc),
      removePt: (slot) => removeBoutMark(idx, "a", slot),
      decFoul: () => removeBoutFoul(idx, "a"),
      onIncrement: () => addBoutFoul(idx, "a"),
      onSelectName: onSelectNameA,
    },
  };

  // Sub-bout is decided once either side reaches 2 ippons.
  const subBoutDecided = isBoutDecided(s.aPts, s.bPts);
  // The representative bout the judges decided, on the public page:
  // shown, not offered (see repBoutDecidedForParticipant).
  const rowLocked = isDaihyoRow && repBoutDecidedForParticipant;

  // The side key ("a"/"b") that won the hantei on this row, else "".
  const dhHantei = isDaihyoRow && daihyosenTied ? daihyosenHantei : "";
  // One shape for both sides. Everything that differs is derived from
  // the side itself rather than passed in, so a caller cannot pair a
  // side with the other side's slot index or testid: aka renders its
  // pair reversed (so each side's first ippon stays on its name side),
  // and only the hantei winner carries an Ht.
  const ptSlots = (rs) => {
    const htSlot = hanteiSlot(dhHantei === rs.key, rs.pts);
    // sideSlotOrder: the same visual mirror the read-only scoreboard
    // applies, so the editor and the board can never disagree about
    // which cell is a side's outer (name-side) one.
    const order = sideSlotOrder(rs.color);
    // A fusensho's maru circles are not the operator's to remove one by
    // one: the pressed Fusensho button is their undo (bc-emsl).
    const defaultWin = s.fusensho === rs.key;
    return order.map(i => {
      const isHt = htSlot === i;
      const mark = rs.pts[i];
      return (
        <button key={i} className={`editor-side__pt ${(isHt || mark) ? "editor-side__pt--filled" : ""}`}
          data-testid={isHt ? `team-daihyosen-ht-${rs.color}` : undefined}
          // The Ht chip mutates the hantei verdict, so it obeys the
          // same submit-time freeze as the arm/pick/Cancel controls;
          // an un-guarded click mid-save would clear the local
          // verdict while the in-flight patch records it. On the
          // public self-run page it only shows the organiser's
          // verdict: a participant cannot undo a hantei, nor take
          // a mark off the bout it decided (bc-dhas).
          disabled={readOnly || rowLocked || (isHt && (selfReport || submitting || decisionSubmitting))}
          onClick={() => {
            if (isHt) { clearHantei(); return; }
            // bc-emsl: a tap on an EMPTY slot, or on a fusensho's
            // maru circle, clears nothing, so it must write nothing. setPts
            // ends a Tie or a Fusensho and autosaves, which silently
            // un-tied a bout. Same rule as the individual editor's
            // removePt; the slot stays enabled, the tap is inert.
            if (mark === undefined || defaultWin) return;
            // Taking a mark back off, then tapping the right letter,
            // is never a bounce (bc-dtip).
            clearTap(ipponTapRef, rs.tapKey);
            sideActions[rs.key].removePt(i);
          }}
          title={isHt ? (selfReport ? "Hantei winner (judges' decision)" : "Hantei winner: click to undo") : (!mark || rowLocked) ? undefined : defaultWin ? "Awarded by fusensho: use Fusensho to undo" : "Click to remove"}>
          {isHt ? "Ht" : (mark || "·")}
        </button>
      );
    });
  };

  // The centre carries the SINGLE-SOURCE boutMiddle projection only
  // (vs/X/(E)/(DH)) — never restated here, and never a result mark or
  // a numeric bout score (CLAUDE.md). A hantei winner already reaches
  // t.winner via boutWinnerSide, so no extra argument is needed.
  const scoreDisplay = renderTeamBoutMiddle(s, t, isDaihyoRow);

  return (
    <div className={"team-sub-match" + (idx === editingDoneBoutIdx ? " team-sub-match--correcting" : "")}>
      <div className="team-sub-match__pos" title={posLabel}>
        {/* mp-gmcg: a bout opened for correction gets the same black
            triangle as its collapsed row, now pointing down (rotated
            via --open) and clickable to collapse it back. Only the
            corrected past bout carries it; the live current bout does
            not (it is never collapsible). */}
        {idx === editingDoneBoutIdx && (
          <button type="button" className="tsm-caret-btn" data-testid={`kachinuki-done-collapse-${idx}`}
            aria-label={`Collapse bout ${idx + 1}`} aria-expanded={true} onClick={closeDoneBoutEdit}>
            {/* bc-tp44: only the glyph rotates. Rotating the button
                itself made its 44x36 tap box hit-test as 36x44. */}
            <Icon name="chevron-right" size={12} className="tsm-caret tsm-caret--open" />
          </button>
        )}
        {/* Bout number only: the FIK position abbreviations
            (Sen/Ji/Chu/Fuk/Tai) that used to ride under it were
            removed on operator ruling 2026-09-15 (bc-dnst); the
            number is the size-agnostic anchor and the full position
            name stays in the row's title. Daihyosen (the rep bout)
            shows "DH". */}
        <span className="team-sub-match__pos-num">{isDaihyoRow ? "DH" : idx + 1}</span>
      </div>
      <div className="team-sub-match__row">
        {rowSides.map((rs, rsIdx) => (
          <React.Fragment key={rs.key}>
            <div className={`team-sub-match__side team-sub-match__side--${rs.color} ${rsIdx === 1 ? "team-sub-match__side--right" : ""}`}>
              {/* Name picker grouped with this side's score controls:
                  a typeable picker (filter the roster as you type, or
                  write a name) so operators can set the order live.
                  Lineups are always editable. bc-dnst (operator
                  ruling 2026-09-15): every numbered position
                  (rs.lineupSlot) gets this box even with no roster
                  metadata at all, so a fixed-order team registered
                  without members can still name its fighters bout by
                  bout; the static fallback remains only for the
                  daihyosen row a participant cannot pick on (see
                  repPickable), and for a row beyond teamSize that is
                  not a kachinuki free/manual bout. No side chip here:
                  the header badge names the side once and the tinted
                  box carries it down the sheet. */}
              <div className="tsm-name">
                {rs.memberLabel && <span className="tsm-member-label" style={SQUAD_MEMBER_LABEL_STYLE} data-testid={`team-sub-match-member-label-${rs.color}`}>{rs.memberLabel}</span>}
                {rs.lineupSlot || (rs.roster && rs.roster.length > 0) || rs.forceInput ? (
                  <LineupNameInput
                    value={rs.playerName || ""}
                    roster={rs.roster}
                    color={rs.color}
                    disabled={readOnly}
                    // A slot picked by NUMBER and not yet named is a
                    // real placement with an empty name, so the clear
                    // control's `value || clearable` gate is false and
                    // the row had no way out but picking someone else.
                    // The Up Next panel passes this for exactly that
                    // case; only this host was missed (bc-dnst).
                    clearable={!!rs.memberId}
                    placeholder={isDaihyoRow ? "Representative" : undefined}
                    ariaLabel={`${posLabel} ${rs.label} player`}
                    // A pick from the list closes it, and the list
                    // drops over this side's ippon buttons, so a double
                    // tap's second tap would score the ippon it
                    // uncovered (bc-flst). Only that pick stamps the
                    // bout list's bounce ref, as opening a fought bout
                    // does (bc-kbrw), over the list's own box alone (a
                    // tap on another bout counts, S3): a typed name
                    // committed by tapping an ippon button lands on a
                    // visible target, and that tap must score.
                    onListPick={stampBoutList}
                    onSelect={sideActions[rs.key].onSelectName}
                  />
                ) : (
                  /* The read-only branch: a daihyosen row offers no
                     picker on a participant's sheet once the judges
                     decided it or while the match is not running
                     (repPickable). It shows the picked representative,
                     else the side's team name (repTeamWhenUnpicked), and
                     "-" only where a row names no one. It never gets
                     LineupNameInput's `<position> <side> player`
                     aria-label. Removing the visible SHIRO/AKA chip
                     (operator ruling: the side is named once, by the
                     header badge) therefore left this one row with no
                     side in text at all, only tint and position. The
                     ruling explicitly allows aria-labels to name the
                     side, so the label moves here rather than the
                     chip coming back (bc-dnst). */
                  rs.playerName
                    ? <span className="tsm-name__static" aria-label={`${posLabel} ${rs.label}: ${rs.playerName}`}>{rs.playerName}</span>
                    : <span className="tsm-name__static tsm-name__static--empty" aria-label={`${posLabel} ${rs.label}: no player named`}>-</span>
                )}
              </div>
              {renderLineupNotice(rs.noticeKey)}
              {/* Row 1: the ippon mark buttons and the per-bout
                  Fusensho button (layout: the .tsm-row-1 compact rules
                  in styles.css). Fusensho awards the bout 2-0
                  to this side as maru; the other side keeps what it
                  struck. Re-clicking the active side undoes it; manual
                  pts/fouls edits while active end it, except taking a
                  mark off the other side (updateSubScore). */}
              <div className="tsm-row-1">
                {/* Buttons only: the scored ippon letters show in the
                    centre column (between the two competitors), like an
                    individual bout. H (hansoku point) renders as △ there. */}
                <div className="team-sub-match__btns">
                  {getIpponButtons(isNaginataTeam).map(cc => (
                    <button key={cc} className={`ipt-btn ipt-btn--sm ${cc === "H" ? "ipt-btn--h" : ""}`}
                      onClick={(ev) => tapIppon(ev, rs.tapKey, () => sideActions[rs.key].addPt(cc))}
                      disabled={readOnly || subBoutDecided || rowLocked}>{cc}</button>
                  ))}
                </div>
                <div className="tsm-fusensho">
                  <button
                    data-testid="scoring-modal-fusensho-button"
                    type="button"
                    className={`btn btn--sm holds-label ${s.fusensho === rs.key ? "btn--primary" : ""}`}
                    onClick={() => (fusenshoAllowed(s, rs.key) ? setFusenshoFor(idx, rs.key) : setFusenshoRefusal(rs.tapKey))}
                    disabled={readOnly || rowLocked}
                    aria-disabled={fusenshoAllowed(s, rs.key) ? undefined : "true"}
                    title={fusenshoButtonTitle(s, rs, rowSides[1 - rsIdx])}
                    // Holds its place (operator decision F1, 2026-10-19,
                    // as Encho / Undo encho do): the button keeps room
                    // for its longer label in both states (.holds-label,
                    // data-reserve), so pressing it never moves it or
                    // wraps it onto another line, and a quick second
                    // tap lands on it again, never on H beside it.
                    data-reserve={FUSENSHO_PRESSED_LABEL}
                  >
                    <span className="holds-label__text">{s.fusensho === rs.key ? FUSENSHO_PRESSED_LABEL : "Fusensho"}</span>
                  </button>
                </div>
              </div>
              {fusenshoRefusal === rs.tapKey && !fusenshoAllowed(s, rs.key) && (
                <div className="tsm-fusensho-why" role="status" data-testid="scoring-modal-fusensho-refused">
                  {fusenshoButtonTitle(s, rs, rowSides[1 - rsIdx])}
                </div>
              )}
              {/* The independent foul stepper. The `+` button
                  calls onIncrement which applies the FIK 2-foul rule
                  via applyFoulIncrement (auto-award H to opponent,
                  reset counter to 0). The discharged H is physically in
                  the opponent's pts array: no derived display. */}
              <div className="tsm-fouls" data-testid={`scoring-modal-hansoku-${rs.color}`}>
                <span className="tsm-fouls__label">Fouls</span>
                <div className="tsm-fouls__controls">
                  <button className="tsm-fouls__btn" aria-label={`Remove a ${rs.label} foul`} onClick={() => sideActions[rs.key].decFoul()} disabled={readOnly || rs.fouls === 0 || rowLocked}>−</button>
                  <span className={`tsm-fouls__count ${rs.fouls >= 1 ? "tsm-fouls__count--warn" : ""}`}>{rs.fouls}</span>
                  <button className="tsm-fouls__btn" aria-label={`Add a ${rs.label} foul`} onClick={(ev) => tapFoulIncrement(ev, rs.tapKey, sideActions[rs.key].onIncrement)} disabled={readOnly || subBoutDecided || rowLocked}>+</button>
                </div>
              </div>
            </div>
            {rsIdx === 0 && (
              <div className="team-sub-match__center">
                <div className="tsm-center-marks">
                <div className="tsm-center-pts tsm-center-pts--shiro">
                  {/* Outstanding hansoku → red ▲ between the competitor's
                      name and that side's ippon slots, so rendered before
                      the slots. A 2nd foul discharges to an H ippon for the
                      opponent and clears this. (FIK Table 2, p.16 Taisho
                      row; running_a_kendo_tournament.md: ▲ next to name.) */}
                  {rowSides[0].fouls >= 1 && <span className="tsm-foul-tri" title="Hansoku: 1 foul">▲</span>}
                  {ptSlots(rowSides[0])}
                </div>
                <div className={`team-sub-match__score ${scoreDisplay && t.winner === "b" ? "team-sub-match__score--a-win" : scoreDisplay && t.winner === "a" ? "team-sub-match__score--b-win" : ""}`}>
                  {scoreDisplay}
                </div>
                <div className="tsm-center-pts tsm-center-pts--aka">
                  {/* Aka fills outside-in: its first ippon sits in the
                      outer (right) one of its OWN two slots, nearest the
                      Aka name, so render the slots in reverse (pts[1] then
                      pts[0]). The pair itself stays inside, flanking the
                      centre score (FIK Table 2, p.16). */}
                  {ptSlots(rowSides[1])}
                  {/* Outstanding hansoku → red ▲ between the Aka name and
                      that side's ippon slots, so after the reversed slots. */}
                  {rowSides[1].fouls >= 1 && <span className="tsm-foul-tri" title="Hansoku: 1 foul">▲</span>}
                </div>
                </div>
                {/* Per-bout tie toggle, directly beneath the centre
                    marks: pressing it puts an X on the centre line
                    (hikiwake). Hidden once a side has decided the bout,
                    and on the daihyosen (its own hantei flow). */}
                {!isDaihyoRow && !subBoutDecided && (
                  <div className="team-sub-match__tie">
                    <button
                      type="button"
                      data-testid="scoring-modal-tie-button"
                      className={`btn btn--sm ${s.draw ? "btn--primary" : ""}`}
                      onClick={() => setDrawFor(idx)}
                      disabled={readOnly}
                      title={s.draw ? "Undo tie" : "Mark this bout a draw (hikiwake)"}
                    >
                      {s.draw ? "✓ Tie (hikiwake)" : "Tie (hikiwake)"}
                    </button>
                  </div>
                )}
              </div>
            )}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}
