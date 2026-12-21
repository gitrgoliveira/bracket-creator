package engine

import (
	"log"
	"slices"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// seatBracketSide is the ONE writer of a knockout match's side name and id
// once the match exists: every re-seat of a side after the draw (a winner
// propagated into the next round, a semifinal loser into the 3rd-place match,
// a slot cleared back to its "Winner of ..." placeholder, a pool qualifier
// painted over a placeholder) goes through it. It owns the one consequence a
// plain assignment misses: the representative a team match's rep bout holds
// for a side is a member of the team that was seated there
// (SubMatchResult.SideAMemberID/SideBMemberID, the state.GroupRepPickA and
// state.GroupRepPickB groups), so a side given ANOTHER team takes its pick away.
//
// ReplaceParticipantInDrawTx, which renames a team while the competition is
// draw-ready, writes a side through here when the side carries the team's id
// (the same id under a new name: the same team, so no pick is cleared). A
// representative bout CAN exist in a draw-ready competition: the add commits
// the running match in its own transaction and starts the competition after
// it, and a failed start is only logged. A side with no id (a legacy row) is
// renamed there directly, and only the row's name follows it (nameRepBoutRow),
// since this function would read an id-less old name to a new one as another
// team. The match's Winner is written directly in both cases; it is not a side.
//
// INVARIANT: after every call -- a winner propagated, a slot cleared back to
// "" or a "Winner of ..." placeholder, a pool qualifier painted, a rename
// re-propagated -- the representative bout row's SideA/SideB for THIS side
// EQUALS the match's SideA/SideB for that side, whatever the string is (a
// placeholder or empty included: one rule, no special case). The hantei mark
// is placed on the winner's side by comparing the winner against that row's
// names (placeHt), so a row still naming the team that was taken out would
// attribute the verdict to nobody. The name is written on EVERY call, before
// anything is judged, so it follows a rename as well as a re-seat; it dates
// nothing on its own (no group stamp, no ModifiedAt: a name write is not a
// change of the bout, which is what lets a draw-time caller produce exactly
// the bracket it always did). A side that kept its team and only has a new name
// takes the row's Winner along when it named the side by the old name, the
// row's own or the match's (nameRepBoutRow). A match with no row has nothing to
// write.
//
// Whether the side was given ANOTHER team is judged by id when both the side as
// stored and the incoming one carry an id, and by name otherwise
// (seatedAnotherTeam):
//
//   - Both ids set: another team exactly when they differ. A rename (the same
//     id under a new name), or a correction that stores the winner already
//     recorded and so re-propagates the same team, is not one: the name is
//     written and the pick stays.
//   - Either id empty: another team exactly when the names differ. That covers
//     a slot going back to a placeholder or to "" (the name differs from any
//     team's), a placeholder resolved to a team, and legacy id-less data,
//     where the client resolves an id-less side's team by name and so a pick
//     CAN sit on it. The same name with an id arriving (the side that carried
//     only its team's name gaining the team's id) is the same team, and so is
//     a writer that does not know the id (an incoming "" beside the name
//     already seated): neither clears the pick, and the stored id is never
//     thrown away for a writer that did not know it.
//
// This mirrors the client's rule (admin_scoring_team_members.jsx: a side is given
// another team only when BOTH its lookup key and the team it resolves to
// change; "a side that carried only its team's name gaining that team's id is
// not one") and the carve-out BracketMatch has in CLAUDE.md (resolve by id when
// present, fall back to the name only for an empty slot, an unresolved feeder
// or a legacy row a repair has not reached).
//
// When the side was given another team, name and id are written, and a pick
// held for THAT side is cleared. The other side's pick is never touched. With
// no pick on that side, or no rep bout row at all, nothing else moves.
//
// The cleared pick is dated max(now, its previous stamp + 1, the match's
// ModifiedAt) through StampGroups, which never lowers, and ONLY that side's
// group is dated: the other side's pick keeps its date, so a pick made for it
// on another device is still ordered by its own write. The date is strictly
// above the date the pick held, so a replay of the write that made it is kept
// in the match's history instead of seating the old team's member on the new
// team's side, and never below the match. It is NOT the stamp of the correction
// that caused the re-seat: that is a client stamp made against a different
// match, and a pick written after the correction but before it arrived would
// keep a stamp at or above it.
//
// It runs inside UpdateBracket callbacks, which hold no store handle, so it
// writes the match in place and records no history line of its own (a played
// downstream match gets one for its reopen, which names the group
// (markRepPicksCleared, from the door's snapshot diff in bracket_seat_audit.go);
// a scheduled one is logged here).
func seatBracketSide(bm *state.BracketMatch, side domain.MatchSide, name, id string) {
	var nameField, idField *string
	switch side {
	case domain.MatchSideA:
		nameField, idField = &bm.SideA, &bm.SideAID
	case domain.MatchSideB:
		nameField, idField = &bm.SideB, &bm.SideBID
	default:
		log.Printf("engine: BUG: bracket match %s: seatBracketSide called with side %q; nothing written", bm.ID, side)
		return
	}
	another := seatedAnotherTeam(*nameField, *idField, name, id)
	matchOld := *nameField
	*nameField = name
	// An incoming "" beside the name already seated is a writer that did not
	// know the id, not a removal: the id a repair resolved stays.
	if id != "" || another {
		*idField = id
	}

	row := state.DaihyosenSubIndex(bm.SubResults)
	if row < 0 {
		return
	}
	// The row's name follows the match's on every call, a rename included, and
	// dates nothing (the invariant in the doc comment).
	nameRepBoutRow(bm, row, side, name, matchOld, another)
	if !another {
		return
	}
	pickA, pickB := bm.RepPicks()
	held := pickA
	if side == domain.MatchSideB {
		held = pickB
	}
	if held == "" {
		return
	}
	bm.SetRepPick(side, "")
	// The bout's winner id is derived from the picks and the winner's name, so
	// it follows the pick that went.
	bm.SubResults[row].ReconcileWinnerMemberID()
	log.Printf("engine: bracket match %s: side %s was given another team, so its representative pick %q is cleared", bm.ID, side, held)
	g := state.RepPickGroup(side)
	bm.StampGroups(max(serverNowMs(), bm.GroupStamp(g)+1, bm.ModifiedAt), g)
}

// seatedAnotherTeam reports whether re-seating a side that is stored as
// (storedName, storedID) to (name, id) gives it another team: by id when both
// carry one, by name otherwise (the rule in seatBracketSide's doc comment).
func seatedAnotherTeam(storedName, storedID, name, id string) bool {
	if storedID != "" && id != "" {
		return storedID != id
	}
	return storedName != name
}

// nameRepBoutRow writes name as side's name on the rep bout row at index row.
// The list is replaced, never edited in place, so a row another copy of the
// match shares is never written through (state.withRepPick does the same for a
// pick); a name the row already has writes nothing and copies nothing, unless
// its Winner still names the side by matchOld (the carry below). another
// says the side was given another team: a side that kept its team (a rename)
// also takes the row's Winner along when it names the side by the old name,
// whether that is the row's own old side name or matchOld, the match's name for
// the side before the rename. The match's counts because a row's side name can
// be blank or stale while its Winner still reads as the match's: AddDaihyosen
// stamps the names and adoptCurrentSideName only rewrites a row carrying the old
// name, never fills a blank, but the merge lands a payload row's names as sent,
// so a writer that does not restate them (rows written before the names rule,
// the ones resolveBoutSideName's filter exists for; hand-edited data) leaves
// them blank, and the rename would otherwise leave the Winner on the old team
// name and the hantei credited to nobody.
func nameRepBoutRow(bm *state.BracketMatch, row int, side domain.MatchSide, name, matchOld string, another bool) {
	field := func(r *state.SubMatchResult) *string {
		if side == domain.MatchSideA {
			return &r.SideA
		}
		return &r.SideB
	}
	old := *field(&bm.SubResults[row])
	// A side that kept its team and only has a new name keeps what the row
	// decided: the row's Winner names that team by the name it was recorded
	// under (the row's, or the match's), and the mark is placed by comparing
	// the two. A side given another team leaves the Winner as it was, the
	// decision of the team that left. It is worked out before the row's own
	// name is compared with the new one, because a row can already read the new
	// name while its Winner still reads the old (a writer that restated the
	// rename on the row alone).
	w := bm.SubResults[row].Winner
	carry := !another && w != "" && w != name && (w == old || w == matchOld)
	if old == name && !carry {
		return
	}
	subs := slices.Clone(bm.SubResults)
	*field(&subs[row]) = name
	if carry {
		subs[row].Winner = name
	}
	bm.SubResults = subs
}

// feedsSide is the side of the next match (and of the 3rd-place match, for a
// semifinal loser) that the match at index mIdx of its round feeds: the
// round's even matches feed side A, the odd ones side B.
func feedsSide(mIdx int) domain.MatchSide {
	if mIdx%2 == 0 {
		return domain.MatchSideA
	}
	return domain.MatchSideB
}
