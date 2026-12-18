// The team score sheet's names and labels (teamSheetLabels): each bout's
// fighters (playerNamesForBout), the team-member labels beside them
// (squadLabelFor, historyMemberLabel, slotLabelFor), opening and closing a fought
// kachinuki bout for correction (closeDoneBoutEdit), and the render helpers the
// bout list places between its rows (renderCorrectionWarning, renderLineupNotice,
// renderKachinukiAdvisory, renderReadOnlyBout). A factory, not a hook: it calls no
// hook and holds no state; called once per render, after the tap guards, it
// returns the same closures the sheet built in place before.
// Split out of admin_scoring_team.jsx (bc-tsem). It imports only the family's
// leaf _bouts, never admin_scoring_team.jsx.

import { Icon } from './icon.jsx';
import { sideSlotOrder } from './result_slot.jsx';
import { renderTeamBoutMiddle, SQUAD_MEMBER_LABEL_STYLE, lineupNoticeKey } from './admin_scoring_team_bouts.jsx';
import { resolveBoutSideName, resolveBoutSideMemberId, resolveSquadMember, squadMemberIdForUniqueName, resolveBoutSideDisplayName, POS_KEYS_5 } from './lineup_resolver.jsx';
import { DAIHYOSEN_POSITION } from './pool_ids.jsx';
// bc-pnum: the ONE primitive that composes a squad member's visible label
// ("T10.1"); see its header for why this is never restated inline.
import { squadMemberLabel } from './squad_member_label.jsx';
import { kachinukiAdvisoryModel } from './kachinuki_advisory.jsx';

export function teamSheetLabels({
  daihyosenIdx, editingDoneOriginal, existingSub, isKachinuki, kachinukiBoutMode, kachinukiNoLiveBout,
  kachinukiNoPairing, kachinukiRosterShown, lineupA, lineupB, lineupNotice, m, positions, readOnly,
  setEditingDoneBoutIdx, setEditingDoneOriginal, sideAName, sideBName, squadA, squadB, stampBoutList,
  subTotals, subs, teamSize,
}) {
  // Per-bout competitor names. Single choke point shared by the row
  // renderer and buildPatch (via resolveKachinukiBoutSides) so display and
  // persisted identity can never diverge. Priority is format-aware
  // (resolveBoutSideName): kachinuki numbered bouts are server-bout-log
  // first (the engine's winner-stays pairing is authoritative; the lineup
  // only seeds the bootstrapped bout 1), fixed-format and daihyosen rows
  // are lineup-first as before.
  const playerNamesForBout = (idx) => {
    const isDaihyoRow = idx === daihyosenIdx;
    const pos = isDaihyoRow ? DAIHYOSEN_POSITION : idx + 1;
    const existing = existingSub.find(s => s.position === pos);
    const posKey5 = (teamSize === 5 && idx < 5) ? POS_KEYS_5[idx] : null;
    const posKeyN = String(positions[idx]);
    const pick = (lineup) => {
      if (!lineup?.positions) return "";
      if (posKey5 && lineup.positions[posKey5]) return lineup.positions[posKey5];
      if (lineup.positions[posKeyN]) return lineup.positions[posKeyN];
      return "";
    };
    // bc-pnum: mirrors `pick` above, but for the squad MEMBER ID riding a
    // lineup position, so the id can be paired with the name resolved from
    // the same tier (see resolveBoutSideMemberId below).
    const pickMemberId = (lineup) => {
      if (!lineup?.memberIds) return "";
      if (posKey5 && lineup.memberIds[posKey5]) return lineup.memberIds[posKey5];
      if (lineup.memberIds[posKeyN]) return lineup.memberIds[posKeyN];
      return "";
    };
    // mp-gmcg: a manually-added bout (no server entry, no lineup key) carries
    // the operator's player picks on the local sub state (aName/bName). They
    // take the existing-name slot: for that bout they ARE the authoritative
    // per-bout identity, exactly like a server bout-log entry.
    const override = subs[idx] || {};
    // bc-pnum: the squad member id feeding the row's member label
    // (squadMemberLabel, via resolveSquadMember at the render sites).
    // resolveBoutSideMemberId mirrors resolveBoutSideName's own priority so
    // the id can never label a different fighter than the name shown above.
    // A manually-typed override has no lineup key to resolve an id from, so
    // the mirrored priority cannot answer for it. It is still resolved, just
    // by the only evidence available: the typed name against that team's own
    // squad, and only when exactly one member carries it
    // (squadMemberIdForUniqueName). A name two teammates share resolves to
    // nothing rather than to the first of them.
    //
    // This matters beyond the label. The id written here becomes the bout
    // row's record of who fought, and a row that carries one is immune to a
    // later rename; a row that carries none has to be matched by a name that
    // may by then belong to somebody else. Leaving the typed-name path
    // id-less was the last routine way to create such a row.
    const overrideId = (side) => squadMemberIdForUniqueName(side === "a" ? squadA : squadB,
      side === "a" ? override.aName : override.bName);
    // bc-dnst: ONE rule for both sides, stated once. A squad member PICKED
    // directly on a manual or beyond-teamSize row (pickManual stores its id
    // as `${side}MemberIdOverride`) is that row's identity outright: the
    // name is the picked member's own, EMPTY for a still-blank slot, and the
    // id wins over every lookup below. Neither half may fall back: the
    // name-uniqueness lookup can never resolve an empty name, and taking the
    // server's stored name would pair the OLD fighter's name with the NEW
    // fighter's id on the wire. A typed name (no id) resolves through the
    // name path; an untouched row takes the server's or the lineup's own
    // identity.
    const sideIdentity = (key) => {
      const name = override[`${key}Name`] || "";
      const pickedId = override[`${key}MemberIdOverride`] || "";
      // bc-dhrp: the representative bout's identity is the operator's pick alone.
      // Falling through would hand back the STORED id, or the team name, once the
      // pick was cleared, and the row would show or write it again.
      if (isDaihyoRow) return { name: "", memberId: pickedId };
      if (pickedId) return { name, memberId: pickedId };
      const lineup = key === "a" ? lineupA : lineupB;
      const existingName = key === "a" ? existing?.sideA : existing?.sideB;
      const existingMemberId = key === "a" ? existing?.sideAMemberId : existing?.sideBMemberId;
      return {
        name: resolveBoutSideName({ isKachinuki, isDaihyosen: isDaihyoRow, existingName: name || existingName, lineupName: pick(lineup), teamNameA: sideAName, teamNameB: sideBName }),
        memberId: name
          ? overrideId(key)
          : resolveBoutSideMemberId({ isKachinuki, isDaihyosen: isDaihyoRow, existingMemberId, lineupMemberId: pickMemberId(lineup) }),
      };
    };
    const a = sideIdentity("a");
    const b = sideIdentity("b");
    return { aName: a.name, bName: b.name, aMemberId: a.memberId, bMemberId: b.memberId };
  };

  // bc-pnum: the squad member label beside a bout row's fighter name (the
  // SAME "T10.1" identifier the Lineups page shows --
  // squadMemberLabel, squad_member_label.jsx), shared by the editable row
  // and the read-only (past-bout) row so both resolve identically: squad
  // member id first (resolveSquadMember, lineup_resolver.jsx), falling back
  // to an exact name match only when no id resolved. "a" is AKA/squadA/
  // m.sideA, "b" is SHIRO/squadB/m.sideB, matching this file's side
  // convention throughout (sideTeam et al). Returns "" (never a stray
  // label) when the fighter matches no squad member, or the team carries no
  // competitor number yet.
  const squadLabelFor = (side, memberId, name) => {
    const squad = side === "a" ? squadA : squadB;
    const teamNumber = (side === "a" ? m.sideA : m.sideB)?.number || "";
    const member = resolveSquadMember(squad, memberId, name);
    return member ? squadMemberLabel(teamNumber, member.index) : "";
  };

  // The History disclosure's member resolver (match_history_view.jsx pickText): a
  // representative pick is stored as a member id, and this sheet holds both teams'
  // members, so the history can name the representative. The member's name, else its
  // label (squadMemberLabel, as the rows show); null for an id the side's team does not
  // hold now (a correction seated another team); undefined while the team's members have
  // not been read, when the history says only that the side was picked. "a" is AKA,
  // squadA, m.sideA.
  const historyMemberLabel = (side, memberId) => {
    const squad = side === "a" ? squadA : squadB;
    if (!Array.isArray(squad) || squad.length === 0) return undefined;
    const member = squad.find(mem => mem && mem.id === memberId);
    if (!member) return null;
    return member.name || squadLabelFor(side, memberId);
  };

  // slotLabelFor: the fallback label for a NUMBERED fixed-order position
  // whose fighter has not resolved to a squad member yet (squadLabelFor
  // above returns "" in that case). bc-dnst (operator ruling 2026-09-15):
  // the number belongs to the SQUAD MEMBER, never to the row or the
  // position -- squad.go seeds a fresh team with one blank member per
  // position (an id and an index, no name yet) before any lineup exists,
  // so an unnamed position is really an unnamed MEMBER that already carries
  // a number. This looks that member up by its index and shows its label; a
  // name later typed into the position NAMES that same member
  // (resolveMemberIdsForPositions, admin_lineup.jsx, renames the blank
  // member rather than minting a new one), so the number stays attached to
  // the fighter once named. Kachinuki rows past the first are PAIRINGS, not
  // positions: winner-stays-on means any surviving member can occupy a given
  // row, so they have no seeded member to fall back to and show no number
  // until a fighter is known. Kachinuki bout 1 is position 1 (the caller's
  // defaultSlotRow): with no lineup the server seats member 1 there by member
  // number (bc-kno1), which this label shows before the server's seat lands.
  // It is the one shape where the two can differ: a lineup whose first place
  // is empty while member 1 is placed elsewhere, where the server fields the
  // lowest-numbered member not placed (engine.kachinukiFielded) and this shows
  // no number, until the first write's answer names the fighter. The rule
  // itself is not copied here.
  const slotLabelFor = (side, position) => {
    const squad = side === "a" ? squadA : squadB;
    const teamNumber = (side === "a" ? m.sideA : m.sideB)?.number || "";
    // Named or blank: by default member i fights position i (squad.go's
    // seeded order), so an unplaced position shows its default member's
    // number even when that member already has a name. Picking a different
    // member into the box moves THAT member's number onto the row, and a new
    // name typed here renames the member only while the slot is still blank
    // (resolveMemberIdsForPositions), otherwise it mints a new number; either
    // way the number follows the name, which is the ruling.
    const member = (Array.isArray(squad) ? squad : []).find(mem => mem && mem.index === position);
    if (!member) return "";
    // A default member already placed at ANOTHER position of this lineup is
    // fighting there, so this row has no default left and shows no number
    // (its number would otherwise appear twice on the sheet).
    //
    // ID-ONLY, matching the shared predicate every picker and writer asks.
    // This used to carry a NAME arm beside the id arm, which the owner
    // deliberately does not have: two members of one team may share a display
    // name on a roster predating the uniqueness rule, so the name arm blanked
    // the number on the row whose default fighter is the FREE same-named
    // member, while that same row's picker (id-only) still offered him. The
    // label and the offer must not disagree on one screen, and CLAUDE.md's
    // id-only rule forbids the name arm beside the id lookup regardless.
    const lineup = side === "a" ? lineupA : lineupB;
    const placedElsewhere = Object.values(lineup?.memberIds || {}).includes(member.id);
    return placedElsewhere ? "" : squadMemberLabel(teamNumber, position);
  };

  // mp-gmcg: open a past (already-fought) bout for inline correction. Snapshot
  // its current outcome so renderCorrectionWarning can tell if the operator
  // FLIPS who won (which invalidates the later bouts' fighters).
  const openDoneBoutEdit = (idx) => {
    const t = subTotals[idx];
    setEditingDoneOriginal({ winner: t ? t.winner : null });
    stampBoutList(null);
    setEditingDoneBoutIdx(idx);
  };
  const closeDoneBoutEdit = () => { setEditingDoneOriginal(null); setEditingDoneBoutIdx(-1); };

  // mp-gmcg: the non-destructive warning shown beneath a past bout opened for
  // correction, when the correction has changed who won (the later bouts were
  // fought on the old result). Collapse is the black-triangle caret, so there is
  // no Done button. Rendered as its own element in the bout list so it sits
  // directly beneath the bout being edited without surgery inside the shared
  // editable-bout block.
  const renderCorrectionWarning = (idx) => {
    const orig = editingDoneOriginal;
    const t = subTotals[idx];
    const winnerFlipped = !!orig && !!t && t.winner !== orig.winner;
    if (!winnerFlipped) return null; // nothing to show unless the winner changed
    return (
      <p key={`edit-warn-${idx}`} className="alert alert--warn kachinuki-done-edit-warn" data-testid="kachinuki-done-edit-warn">
        You changed who won bout {idx + 1}. The later bouts were fought based on the old result, so check they still show the right competitors and fix any that are wrong.
      </p>
    );
  };

  // The notice a bout row's name box produced (lineupNotice, keyed by
  // lineupNoticeKey): under that side's name in the editable row, and after the
  // read-only row of a recorded kachinuki bout, since a rename or save that
  // answers after the bout was recorded still has to show somewhere.
  const renderLineupNotice = (key) => (lineupNotice && lineupNotice.key === key ? (
    <div
      className={lineupNotice.tone === "error" ? "alert alert--error" : "alert alert--warn"}
      role={lineupNotice.tone === "error" ? "alert" : "status"}
      data-tone={lineupNotice.tone}
      data-testid="team-editor-lineup-warning">
      {lineupNotice.text}
    </div>
  ) : null);

  // bc-kfnl: the advisory line (see kachinukiRosterReadKey in admin_scoring_team_kachinuki_mode.jsx), placed after
  // the read-only fought rows and immediately before the live bout. The fighters
  // on and the queues behind them are the server's split (KachinukiRoster), and
  // every fighter is named with their team-member number as the rows name them
  // (kachinuki_advisory.jsx). Muted text, no warning colour: it is a guide.
  const renderKachinukiAdvisory = () => {
    if (!kachinukiBoutMode) return null;
    const roster = kachinukiRosterShown;
    // bc-kbrc: no live bout, so the line stands in its place: who has nobody
    // left and that End match finishes the encounter. A guide, like the
    // advisory, in the same muted style. There is no live bout only when the
    // roster named such a side, so the words are always there.
    if (kachinukiNoLiveBout) {
      return kachinukiNoPairing ? (
        <div key="kachinuki-no-pairing" className="kachinuki-advisory" data-testid="kachinuki-no-pairing">
          {kachinukiNoPairing}
        </div>
      ) : null;
    }
    if (!roster) return null;
    const model = kachinukiAdvisoryModel({
      roster,
      squadA, squadB,
      teamNumberA: m.sideA?.number || "",
      teamNumberB: m.sideB?.number || "",
    });
    if (!model) return null;
    return (
      <div key="kachinuki-advisory" className="kachinuki-advisory" data-testid="kachinuki-advisory">
        {model.text}
      </div>
    );
  };

  // mp-gmcg: read-only display of a fought kachinuki bout — the SAME
  // team-sub-match layout as the editable bout row (position, Shiro/Aka names,
  // centred ippon-mark slots, winner) minus the controls. Reuses the
  // bout-scoring component's markup + CSS so past bouts read like a regular team
  // sheet / the TV board rather than a text log. Tapping the row reopens it for
  // inline correction (openDoneBoutEdit) — the only mid-encounter fix path.
  const renderReadOnlyBout = (idx) => {
    const s = subs[idx];
    const t = subTotals[idx];
    const { aName, bName, aMemberId, bMemberId } = playerNamesForBout(idx);
    const aLabel = squadLabelFor("a", aMemberId, aName);
    const bLabel = squadLabelFor("b", bMemberId, bName);
    // bc-dnst: this is a SEPARATE render path from the rowSides-based
    // editable/current row below (renderReadOnlyBout is kachinuki's own
    // already-fought display), so it needs its own displayed-name
    // substitution. aName/bName themselves stay untouched (squadLabelFor
    // above, and the correction-warning path, keep reading the stored/
    // resolved name); only the rendered text swaps in the squad member's
    // current name by id.
    const aDisplayName = resolveBoutSideDisplayName({ squad: squadA, memberId: aMemberId, storedName: aName });
    const bDisplayName = resolveBoutSideDisplayName({ squad: squadB, memberId: bMemberId, storedName: bName });
    const nameCls = (side) => "tsm-name__static" + (t.winner === side ? " tsm-name__static--win" : "");
    const row = (
      <div className={`team-sub-match team-sub-match--readonly${readOnly ? "" : " team-sub-match--editable"}`} data-testid={`kachinuki-done-bout-${idx}`}
        role={readOnly ? undefined : "button"} tabIndex={readOnly ? undefined : 0}
        aria-label={readOnly ? undefined : `Correct bout ${idx + 1}`} aria-expanded={readOnly ? undefined : false}
        onClick={readOnly ? undefined : () => openDoneBoutEdit(idx)}
        onKeyDown={readOnly ? undefined : (e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDoneBoutEdit(idx); } })}>
        {/* Kachinuki: only the bout number (no FIK position handle — the winner
            stays on, so a bout is not "position vs same position"). */}
        <div className="team-sub-match__pos"><Icon name="chevron-right" size={12} className="tsm-caret" /><span className="team-sub-match__pos-num">{idx + 1}</span></div>
        <div className="team-sub-match__row">
          <div className="team-sub-match__side team-sub-match__side--shiro">
            <div className="tsm-name">
              {bLabel && <span className="tsm-member-label" style={SQUAD_MEMBER_LABEL_STYLE} data-testid={`kachinuki-done-bout-${idx}-member-label-b`}>{bLabel}</span>}
              <span className={nameCls("b")}>{bDisplayName || "-"}</span>
            </div>
          </div>
          <div className="team-sub-match__center">
            <div className="tsm-center-marks">
              <div className="tsm-center-pts tsm-center-pts--shiro">
                {s.bFouls >= 1 && <span className="tsm-foul-tri" title="Hansoku: 1 foul">▲</span>}
                {sideSlotOrder("shiro").map(i => <span key={i} className={`editor-side__pt ${s.bPts[i] ? "editor-side__pt--filled" : ""}`}>{s.bPts[i] || "·"}</span>)}
              </div>
              <div className="team-sub-match__score">{renderTeamBoutMiddle(s, t, false)}</div>
              <div className="tsm-center-pts tsm-center-pts--aka">
                {sideSlotOrder("aka").map(i => <span key={i} className={`editor-side__pt ${s.aPts[i] ? "editor-side__pt--filled" : ""}`}>{s.aPts[i] || "·"}</span>)}
                {s.aFouls >= 1 && <span className="tsm-foul-tri" title="Hansoku: 1 foul">▲</span>}
              </div>
            </div>
          </div>
          <div className="team-sub-match__side team-sub-match__side--aka team-sub-match__side--right">
            <div className="tsm-name">
              {aLabel && <span className="tsm-member-label" style={SQUAD_MEMBER_LABEL_STYLE} data-testid={`kachinuki-done-bout-${idx}-member-label-a`}>{aLabel}</span>}
              <span className={nameCls("a")}>{aDisplayName || "-"}</span>
            </div>
          </div>
        </div>
      </div>
    );
    // A role="button" has presentational children, so a notice inside the row
    // would not be announced: it follows the row instead.
    return (
      <React.Fragment key={`ro-${idx}`}>
        {row}
        {renderLineupNotice(lineupNoticeKey("b", idx))}
        {renderLineupNotice(lineupNoticeKey("a", idx))}
      </React.Fragment>
    );
  };
  return {
    playerNamesForBout, squadLabelFor, historyMemberLabel, slotLabelFor, closeDoneBoutEdit,
    renderCorrectionWarning, renderLineupNotice, renderKachinukiAdvisory, renderReadOnlyBout,
  };
}
