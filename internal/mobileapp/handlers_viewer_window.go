package mobileapp

import (
	"time"

	"github.com/gin-gonic/gin"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// GET /api/viewer/window, the public home's slim read (bc-slim): every
// competition in the list's item shape (loadViewerCompetition, payload), so
// the client's serializers read it unchanged, with its matches cut to the
// window engine.ViewerWindow keeps (the one owner of that rule). What the cut
// leaves:
//
//   - poolMatches: the kept pool matches, in their order.
//   - bracket: every round kept, each holding only its kept matches (an
//     empty round stays, so a round's name, which reads the round count,
//     is the one the full bracket gives), and the bronze when kept. The
//     draw order and the repair marks are not carried: nothing on the home
//     reads them.
//   - config.players: the competitors the kept matches name, by id only (a
//     side with no id names no one).
//   - teamMembers: kept whole, exactly as the list stamps it, because the
//     self-run public score sheet opened from a home row reads a team's
//     members from the viewer payload.
//
// Three counts stand in for what the cut takes away, so the competition card
// and pool score sheet read as they do over the full list: matchCounts
// {done, total} over the matches with both sides known (the card's
// hasBothSides, admin_helpers.jsx), poolMatchTotals mapping each pool name to
// its regular round-robin match count (excluding tie-break "-TB-" and
// daihyosen "-DH-" bouts), and playerCount, the whole roster's size. A draft
// whose draw the audience may not see answers as the list answers it (the
// same competition in setup): no match, both matchCounts zero and
// poolMatchTotals empty.
//
// Each match keeps the court-wide queuePosition the list stamps, since the
// queue is numbered before the cut. The mask, the judge and the single-flight
// are the list's.

// viewerWindowNow is the window's clock: the server's, in its local zone, so
// the host's TZ must be the venue's (specs/openapi.yaml says so on the
// window's route). A variable only so a test can fix it; production never
// sets it.
var viewerWindowNow = time.Now

// viewerWindowCounts is a competition's match counts on the window
// (matchCounts): over its matches with both sides known, how many there are
// and how many are completed.
type viewerWindowCounts struct {
	Done  int `json:"done"`
	Total int `json:"total"`
}

// buildViewerWindowPayload is the window's competition list for aud at now,
// in listing order; non-nil even when empty, so it marshals as [].
func buildViewerWindowPayload(store *state.Store, names *publicNames, aud audience, now time.Time) ([]any, error) {
	loaded, err := loadViewerCompetitions(store, "", names, aud)
	if err != nil {
		return nil, err
	}
	tournament := loadTournamentForSlots(store)

	inputs := make([]engine.ViewerWindowCompetition, 0, len(loaded))
	for _, l := range loaded {
		if l != nil && l.inFeed {
			inputs = append(inputs, engine.NewViewerWindowCompetition(l.comp, l.poolMatches, l.bracket, tournament, l.view.drawHidden))
		}
	}
	kept := engine.ViewerWindow(inputs, now)

	comps := make([]any, 0, len(loaded))
	for _, l := range loaded {
		if l == nil || !l.inFeed {
			continue
		}
		// Counted on the loaded matches, before payload masks them in place;
		// a hidden draft is answered with none.
		var counts viewerWindowCounts
		poolTotals := make(map[string]int)
		if !l.view.drawHidden {
			counts = countWindowMatches(l.poolMatches, l.bracket)
			poolTotals = countPoolMatchTotals(l.poolMatches)
		}
		payload := l.payload(tournament)
		cutPayloadToWindow(payload, l.comp, func(id string) bool { return kept.Keeps(l.comp.ID, id) })
		payload["matchCounts"] = counts
		payload["poolMatchTotals"] = poolTotals
		comps = append(comps, payload)
	}
	return comps, nil
}

// countWindowMatches counts a competition's matches with both sides known,
// and the completed ones among them.
func countWindowMatches(poolMatches []state.MatchResult, bracket *state.Bracket) viewerWindowCounts {
	var counts viewerWindowCounts
	count := func(sideA, sideAID, sideB, sideBID string, status state.MatchStatus) {
		if !state.SideResolved(sideA, sideAID) || !state.SideResolved(sideB, sideBID) {
			return
		}
		counts.Total++
		if status == state.MatchStatusCompleted {
			counts.Done++
		}
	}
	for i := range poolMatches {
		m := &poolMatches[i]
		count(m.SideA, m.SideAID, m.SideB, m.SideBID, m.Status)
	}
	forEachBracketMatch(bracket, func(m *state.BracketMatch) {
		count(m.SideA, m.SideAID, m.SideB, m.SideBID, m.Status)
	})
	return counts
}

// countPoolMatchTotals counts the regular round-robin matches of each pool
// over a competition's loaded pool matches, excluding tie-break ("-TB-") and
// daihyosen ("-DH-") bouts. Returns a non-nil map so JSON marshals as {}.
func countPoolMatchTotals(poolMatches []state.MatchResult) map[string]int {
	totals := make(map[string]int)
	for i := range poolMatches {
		id := poolMatches[i].ID
		if state.IsPoolSupplementaryMatchID(id) {
			continue
		}
		if pool, ok := engine.PoolNameFromMatchID(id); ok {
			totals[pool]++
		}
	}
	return totals
}

// forEachBracketMatch calls fn on every match of bracket, the rounds in order
// then the bronze; nothing for a nil bracket.
func forEachBracketMatch(bracket *state.Bracket, fn func(*state.BracketMatch)) {
	if bracket == nil {
		return
	}
	for r := range bracket.Rounds {
		for i := range bracket.Rounds[r] {
			fn(&bracket.Rounds[r][i])
		}
	}
	if bracket.ThirdPlaceMatch != nil {
		fn(bracket.ThirdPlaceMatch)
	}
}

// cutPayloadToWindow cuts a built list item to the matches keeps keeps: its
// poolMatches, its bracket and comp's players (the item's config), and stamps
// playerCount from the roster before the cut.
func cutPayloadToWindow(payload gin.H, comp *state.Competition, keeps func(matchID string) bool) {
	named := make(map[string]bool)
	name := func(ids ...string) {
		for _, id := range ids {
			if id != "" {
				named[id] = true
			}
		}
	}

	if poolMatches, ok := payload["poolMatches"].([]state.MatchResult); ok && poolMatches != nil {
		cut := make([]state.MatchResult, 0, len(poolMatches))
		for i := range poolMatches {
			if keeps(poolMatches[i].ID) {
				cut = append(cut, poolMatches[i])
				name(poolMatches[i].SideAID, poolMatches[i].SideBID)
			}
		}
		payload["poolMatches"] = cut
	}

	if bracket, ok := payload["bracket"].(*state.Bracket); ok && bracket != nil {
		cut := &state.Bracket{Rounds: make([][]state.BracketMatch, len(bracket.Rounds))}
		for r, round := range bracket.Rounds {
			cut.Rounds[r] = make([]state.BracketMatch, 0)
			for i := range round {
				if keeps(round[i].ID) {
					cut.Rounds[r] = append(cut.Rounds[r], round[i])
					name(round[i].SideAID, round[i].SideBID)
				}
			}
		}
		if bronze := bracket.ThirdPlaceMatch; bronze != nil && keeps(bronze.ID) {
			kept := *bronze
			cut.ThirdPlaceMatch = &kept
			name(bronze.SideAID, bronze.SideBID)
		}
		payload["bracket"] = cut
	}

	payload["playerCount"] = len(comp.Players)
	if comp.Players != nil {
		players := make([]domain.Player, 0, len(named))
		for _, p := range comp.Players {
			if named[p.ID] {
				players = append(players, p)
			}
		}
		comp.Players = players
	}
}
