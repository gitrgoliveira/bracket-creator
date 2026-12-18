package engine

import (
	"errors"
	"fmt"
	"log"
	"maps"
	"slices"
	"sort"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// A swapped team takes its lineups with it (bc-drev FR6, decision D3 (b)):
// each lineup saved for one of the team's matches moves to the match the team
// plays in the same playing order at its new place, the k-th team match of
// the old place to the k-th of the new one, in match order (state.TeamMatches:
// a pool's bout order, a knockout's first match). A lineup whose playing order
// has no match at the new place (a move to a smaller pool) is removed and
// counted. Opponents' lineups, round lineups and starting lineups stay.

// lineupSlotWrite is one lineup slot (a team's own lineup of one match) as the
// swap leaves it: every record of it, the live one and the removed ones, or
// none when the slot is emptied.
type lineupSlotWrite struct {
	teamID, matchID string
	records         []domain.TeamLineup
}

// lineupMoves is what happens to the teams' lineups when a drawn match they
// play changes (a swap, or a knockout rebuilt over the same pools): the slots
// it writes, the competition's RoundLineupsGiven after it (given, set when
// givenChanged), the teams whose lineups moved, whose carried lineups are
// worked out again once the slots are written, and how many live lineups moved
// and how many were removed.
type lineupMoves struct {
	slots          []lineupSlotWrite
	given          map[string][]string
	givenChanged   bool
	teams          []string
	moved, removed int
}

// teamMatchMap maps each of a team's matches at its old place (old, in match
// order) to the match it plays in the same playing order at its new place
// (new, in match order), "" when there is none. A match the team plays both
// before and after (a swap inside one pool, or of two knockout opponents,
// where one match holds both teams) keeps its lineup where it is and is left
// out of the map, and so out of the pairing: the remaining matches pair up in
// order, so a swap inside one pool only reorders the bouts around it.
func teamMatchMap(old, new []string) map[string]string {
	plays := map[string]bool{}
	for _, id := range new {
		plays[id] = true
	}
	played := map[string]bool{}
	for _, id := range old {
		played[id] = true
	}
	var to []string
	for _, id := range new {
		if !played[id] {
			to = append(to, id)
		}
	}
	out := map[string]string{}
	k := 0
	for _, id := range old {
		if plays[id] {
			continue
		}
		out[id] = ""
		if k < len(to) {
			out[id] = to[k]
		}
		k++
	}
	return out
}

// seatedMatches lists the ids of the matches of matches that seat teamID, in
// the order given.
func seatedMatches(matches []state.TeamMatch, teamID string) []string {
	var out []string
	for _, m := range matches {
		if m.Seats(teamID) {
			out = append(out, m.ID)
		}
	}
	return out
}

// moveLineups fills the plan's lineup part for a swap of the teams a and b,
// from the draw before (snap) and after (the plan's own pools, pool matches
// and bracket, so it runs after exchangePlaces). It is pure, like
// the rest of the plan: the dry run answers the same counts.
func (p *swapPlan) moveLineups(snap swapSnapshot, a, b string) {
	p.lineups = planLineupMoves(snap.comp, snap.lineups,
		state.DrawMatchesFrom(snap.poolMatches, snap.bracket),
		state.DrawMatchesFrom(p.poolMatches, p.bracket), []string{a, b})
	p.answer.LineupsMoved, p.answer.LineupsRemoved = p.lineups.moved, p.lineups.removed
}

// planLineupMoves works out, for each of teams, where the lineups saved for its
// matches go when the draw changes from drawBefore to drawAfter. Nothing for an
// individual competition.
func planLineupMoves(comp *state.Competition, lineups map[string]domain.TeamLineup, drawBefore, drawAfter []state.DrawMatch, teams []string) lineupMoves {
	var out lineupMoves
	if !comp.IsTeam() {
		return out
	}
	knockout := comp.IsKnockoutEnabled()
	before := state.TeamMatches(drawBefore, knockout)
	after := state.TeamMatches(drawAfter, knockout)

	// The records of each slot, sorted by storage order so the plan is the
	// same on every run.
	slotRecords := map[[2]string][]domain.TeamLineup{}
	keys := slices.Sorted(maps.Keys(lineups))
	for _, k := range keys {
		l := lineups[k]
		if l.MatchID != "" && slices.Contains(teams, l.TeamID) {
			slot := [2]string{l.TeamID, l.MatchID}
			slotRecords[slot] = append(slotRecords[slot], l)
		}
	}

	given := comp.RoundLineupsGiven
	var nextGiven map[string][]string
	for _, team := range teams {
		moves := teamMatchMap(seatedMatches(before, team), seatedMatches(after, team))
		moved := false
		for _, from := range slices.Sorted(maps.Keys(moves)) {
			records := slotRecords[[2]string{team, from}]
			if len(records) == 0 {
				continue
			}
			moved = true
			to := moves[from]
			live := slices.ContainsFunc(records, func(l domain.TeamLineup) bool { return !l.IsRemoved() })
			out.slots = append(out.slots, lineupSlotWrite{teamID: team, matchID: from})
			if to == "" {
				if live {
					out.removed++
				}
				continue
			}
			if live {
				out.moved++
			}
			moving := make([]domain.TeamLineup, 0, len(records))
			for _, l := range records {
				l = l.Clone()
				l.MatchID = to
				// A carried lineup names the team's earlier match it carries
				// from; that match moves with the team too.
				if mapped, ok := moves[l.CopiedFrom]; ok && l.CopiedFrom != "" {
					l.CopiedFrom = mapped
				}
				if mapped, ok := moves[l.StartedFrom]; ok && l.StartedFrom != "" {
					l.StartedFrom = mapped
				}
				moving = append(moving, l)
			}
			out.slots = append(out.slots, lineupSlotWrite{teamID: team, matchID: to, records: moving})
		}
		if moved {
			out.teams = append(out.teams, team)
		}

		// The round-lineup settlement's settled pairs move the same way, so it
		// neither gives the team a lineup twice nor withholds one: a pair whose
		// match has no counterpart goes, and a match of the new place with no
		// counterpart is settled at commit like any newly seated one.
		pairs, ok := given[team]
		if !ok {
			continue
		}
		remapped := make([]string, 0, len(pairs))
		for _, id := range pairs {
			to, mapped := moves[id]
			switch {
			case !mapped:
				remapped = append(remapped, id)
			case to != "":
				remapped = append(remapped, to)
			}
		}
		sort.Strings(remapped)
		remapped = slices.Compact(remapped)
		if slices.Equal(remapped, pairs) {
			continue
		}
		if nextGiven == nil {
			nextGiven = make(map[string][]string, len(given))
			for k, v := range given {
				nextGiven[k] = slices.Clone(v)
			}
		}
		if len(remapped) == 0 {
			delete(nextGiven, team)
		} else {
			nextGiven[team] = remapped
		}
	}
	if nextGiven != nil {
		out.given, out.givenChanged = nextGiven, true
	}
	return out
}

// save stages the moves in tx, after the draw files: the slots, then the
// competition's settled pairs, then each moved team's carried lineups worked
// out again over the new match order (FollowLineupSave), so a carried lineup
// reads the lineup in force where the team now plays. A carried lineup the
// domain refuses as worked out stays as stored and is logged; any other failure
// fails the write, so every lineup stays where it was.
func (l lineupMoves) save(e *Engine, tx state.StoreTx, comp *state.Competition) error {
	for _, w := range l.slots {
		if err := tx.ReplaceTeamLineupSlot(comp.ID, w.teamID, w.matchID, 0, w.records, comp.TeamSize); err != nil {
			return fmt.Errorf("moving team %s's lineup of %s: %w", w.teamID, w.matchID, err)
		}
	}
	if l.givenChanged {
		next := *comp
		next.RoundLineupsGiven = l.given
		if err := tx.SaveCompetition(&next); err != nil {
			return fmt.Errorf("saving the settled round-lineup pairs: %w", err)
		}
	}
	for _, team := range l.teams {
		if _, err := e.FollowLineupSave(tx, comp, domain.TeamLineup{TeamID: team}, nil); err != nil {
			var derived *DerivedLineupError
			if !errors.As(err, &derived) {
				return err
			}
			log.Printf("WARN engine: competition %s: after its draw changed: %v", comp.ID, err)
		}
	}
	return nil
}
