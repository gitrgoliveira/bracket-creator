package engine

import (
	"errors"
	"fmt"
	"log"
	"maps"
	"slices"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// Releases 2.0.0 to 2.8.0 could save an Oversized send +1 knockout with pool
// winners missing, and updating the app does not change a saved bracket.json.
// This file finds who a saved knockout leaves out and lays it out again.

// UnseatedPlace is a pool place the saved knockout has no match for. Name, Dojo
// and ID are set once the pool is decided, and say who was left out.
type UnseatedPlace struct {
	Pool  string `json:"pool"`
	Rank  int    `json:"rank"`
	Place string `json:"place"`
	Name  string `json:"name,omitempty"`
	Dojo  string `json:"dojo,omitempty"`
	ID    string `json:"id,omitempty"`
}

// UnseatedReport is who a saved knockout leaves out, and whether it can be
// rebuilt: only while none of its matches has been fought.
type UnseatedReport struct {
	Missing    []UnseatedPlace `json:"missing"`
	CanRebuild bool            `json:"canRebuild"`
}

// UnseatedSummary is an UnseatedReport as a count: how many are left out,
// whether every one of them is a pool's winner, and whether the knockout can
// still be rebuilt. It names nobody.
type UnseatedSummary struct {
	Count      int  `json:"count"`
	Winners    bool `json:"winners"`
	CanRebuild bool `json:"canRebuild"`
}

// RebuiltKnockout says what RebuildKnockout did: the name the old bracket.json
// is kept under, and whether any team's lineup moved or was removed.
type RebuiltKnockout struct {
	KeptAs         string
	LineupsChanged bool
}

// The refusals of RebuildKnockout.
var (
	ErrNobodyUnseated = errors.New("everyone who qualified already has a place in this knockout")
	ErrKnockoutFought = errors.New("a knockout match has already started, so the knockout can no longer be rebuilt")
)

// UnseatedQualifiers reports who the saved knockout of a competition leaves
// out. Empty for every competition without a drawn pool-fed knockout.
func (e *Engine) UnseatedQualifiers(compID string) (*UnseatedReport, error) {
	comp, err := e.store.LoadCompetition(compID)
	if err != nil {
		return nil, err
	}
	if comp == nil {
		return nil, notFoundErrorf("competition %s not found", compID)
	}
	return e.unseatedIn(e.store, comp)
}

// SummariseUnseated counts who the saved knockout of a competition leaves out,
// nil when it leaves out nobody. bracket and pools are the ones the caller
// already holds, and while they hold every pool's winner nothing else is read:
// the viewer answers ask this of every competition, on every read.
func SummariseUnseated(store *state.Store, comp *state.Competition, bracket *state.Bracket, pools []helper.Pool) (*UnseatedSummary, error) {
	if !leavesAWinnerOut(comp, bracket, pools) {
		return nil, nil
	}
	report, err := New(store).UnseatedQualifiers(comp.ID)
	if err != nil {
		return nil, err
	}
	return report.summary(), nil
}

// summary counts the report, nil when nobody is missing.
func (r *UnseatedReport) summary() *UnseatedSummary {
	if len(r.Missing) == 0 {
		return nil
	}
	return &UnseatedSummary{
		Count:      len(r.Missing),
		Winners:    !slices.ContainsFunc(r.Missing, func(p UnseatedPlace) bool { return p.Rank != 1 }),
		CanRebuild: r.CanRebuild,
	}
}

// leavesAWinnerOut reports whether a drawn, pool-fed knockout has no place for
// some pool's winner. Every draw releases 2.0.0 to 2.8.0 got wrong lost at least
// one, and a winner is due whatever the settings say. So while every winner is
// in, nobody was left out, although the settings may now ask for more 2nd places
// than the draw has: before 2.6.0 they could be edited after the draw.
func leavesAWinnerOut(comp *state.Competition, bracket *state.Bracket, pools []helper.Pool) bool {
	// No labels: no draw, or one made before 2.0.0, when every pool sent the
	// same number and nobody was left out.
	if !CompetitionRebuildableFromPools(comp.Format) || comp.Status == state.CompStatusSetup || !bracketHasDrawPlaceholders(bracket) {
		return false
	}
	held := drawnLabels(bracket)
	return slices.ContainsFunc(pools, func(p helper.Pool) bool { return !held[helper.QualifierLabel(p.PoolName, 1)] })
}

// drawnLabels is every place the bracket was drawn with.
func drawnLabels(b *state.Bracket) map[string]bool {
	held := map[string]bool{}
	for _, s := range firstBouts(b, drawnSides) {
		held[s.name] = true
	}
	return held
}

func (e *Engine) unseatedIn(h state.StoreTx, comp *state.Competition) (*UnseatedReport, error) {
	report := &UnseatedReport{Missing: []UnseatedPlace{}}
	if !CompetitionRebuildableFromPools(comp.Format) || comp.Status == state.CompStatusSetup {
		return report, nil
	}
	bracket, err := h.LoadBracket(comp.ID)
	if err != nil {
		return nil, fmt.Errorf("loading the bracket for %s: %w", comp.ID, err)
	}
	pools, err := h.LoadPools(comp.ID)
	if err != nil {
		return nil, fmt.Errorf("loading the pools for %s: %w", comp.ID, err)
	}
	if !leavesAWinnerOut(comp, bracket, pools) {
		return report, nil
	}

	held := drawnLabels(bracket)
	finishers, err := e.decidedPlaces(h, comp, pools)
	if err != nil {
		return nil, err
	}
	seated := map[string]bool{}
	for _, s := range firstBouts(bracket, currentSides) {
		seated[s.name], seated[s.id] = true, true
	}
	for _, p := range pools {
		// For Fit the knockout this is the places every pool sends, without the
		// drafted one: no rule of one pool says which pools give it, and releases
		// have picked them differently.
		for rank := 1; rank <= comp.QualifiersForPool(p); rank++ {
			label := helper.QualifierLabel(p.PoolName, rank)
			place := UnseatedPlace{Pool: p.PoolName, Rank: rank, Place: helper.GetOrdinal(rank)}
			switch f, decided := finishers[label]; {
			// The place waits in the knockout for its pool.
			case seated[label]:
				continue
			// Once the pool is decided the question is whether the finisher is
			// in, whatever place they were seated for: a pool corrected after
			// its knockout match was fought keeps the old finisher there.
			case decided && f.ID != "":
				if seated[f.ID] {
					continue
				}
				place.Name, place.Dojo, place.ID = f.Name, f.Dojo, f.ID
			case held[label]:
				continue
			case decided:
				place.Name, place.Dojo = f.Name, f.Dojo
			}
			report.Missing = append(report.Missing, place)
		}
	}
	report.CanRebuild = len(report.Missing) > 0 && !knockoutFought(bracket)
	return report, nil
}

// decidedPlaces is who holds each place of the decided pools, by the place's
// label. A place still level and owed a tie-break is left out.
func (e *Engine) decidedPlaces(h state.StoreTx, comp *state.Competition, pools []helper.Pool) (map[string]domain.Player, error) {
	standings, err := e.computeStandingsFrom(h, comp.ID)
	if err != nil {
		return nil, err
	}
	completed, err := e.poolCompletion(h, comp.ID, comp, func() (map[string][]state.PlayerStanding, error) { return standings, nil })
	if err != nil {
		return nil, err
	}
	bracket, err := h.LoadBracket(comp.ID)
	if err != nil {
		return nil, err
	}
	ranks := comp.MatchWinnerRanksNeeded()
	out := map[string]domain.Player{}
	for _, p := range pools {
		if !completed[p.PoolName] {
			continue
		}
		tied, err := e.tiedQualifyingLabels(h, comp.ID, comp, p.PoolName, poolTieBreakCut(comp, pools, bracket, p.PoolName), standings[p.PoolName], ranks)
		if err != nil {
			return nil, err
		}
		for i, s := range standings[p.PoolName] {
			if label := helper.QualifierLabel(p.PoolName, i+1); i < ranks && !tied[label] {
				out[label] = s.Player
			}
		}
	}
	return out, nil
}

// knockoutFought reports whether any knockout match, the 3rd place match
// included, is running or holds anything recorded. A bye the draw resolved
// itself does not count.
func knockoutFought(b *state.Bracket) bool {
	fought := func(m state.BracketMatch) bool { return m.ResultRecorded() || m.HoldsScore() }
	return slices.ContainsFunc(slices.Concat(b.Rounds...), fought) ||
		(b.ThirdPlaceMatch != nil && fought(*b.ThirdPlaceMatch))
}

// RebuildKnockout lays a saved knockout that leaves people out again, from its
// pools, with the builder that draws it, and puts the finishers of the decided
// pools back in. It refuses when nobody is missing (ErrNobodyUnseated) and when
// a knockout match has been fought (ErrKnockoutFought), both judged in the
// transaction that writes. The pools and their results are not touched.
//
// The old bracket.json is kept aside (SetBracketAside, which also clears its
// matches' histories and score logs, since the ids are used again). Each team's
// knockout lineup follows it to the match it now plays. Matches get new times
// and shiaijo, starting on no shiaijo earlier than the old knockout did.
func (e *Engine) RebuildKnockout(compID string) (*RebuiltKnockout, error) {
	result := &RebuiltKnockout{}
	// The pauses each shiaijo's matches are timed around. tournament.md is no
	// competition file, so it is read before the transaction.
	tournament, err := e.store.LoadTournament()
	if err != nil {
		return nil, err
	}
	err = e.store.WithTransaction(compID, func(tx state.StoreTx) error {
		comp, err := tx.LoadCompetition(compID)
		if err != nil {
			return err
		}
		if comp == nil {
			return notFoundErrorf("competition %s not found", compID)
		}
		report, err := e.unseatedIn(tx, comp)
		if err != nil {
			return err
		}
		if len(report.Missing) == 0 {
			return wrapValidationErrorf(ErrNobodyUnseated, "%s", ErrNobodyUnseated)
		}
		if !report.CanRebuild {
			return wrapValidationErrorf(ErrKnockoutFought, "%s", ErrKnockoutFought)
		}
		old, err := tx.LoadBracket(compID)
		if err != nil {
			return err
		}
		poolMatches, err := tx.LoadPoolMatches(compID)
		if err != nil {
			return err
		}
		if result.KeptAs, err = tx.SetBracketAside(compID); err != nil {
			return fmt.Errorf("keeping the old bracket of %s: %w", compID, err)
		}
		// No shiaijo starts earlier than the old knockout did there, and each
		// match then waits for the matches and pools that feed it (FR8), read
		// off the stored pool times, which may have been set by hand.
		poolEnds := storedPoolEnds(poolMatches, newDayClock(comp, tournament), false)
		if err := e.generatePoolPreviewBracket(tx, comp, tournament, knockoutWaitsFrom(poolEnds, comp, knockoutStarts(old))); err != nil {
			return err
		}
		pools, err := tx.LoadPools(compID)
		if err != nil {
			return err
		}
		finishers, err := e.decidedPlaces(tx, comp, pools)
		if err != nil {
			return err
		}
		resolver := make(map[string]resolvedFinisher, len(finishers))
		for label, p := range finishers {
			resolver[label] = resolvedFinisher{Name: p.Name, ID: p.ID}
		}
		rebuilt, err := tx.LoadBracket(compID)
		if err != nil {
			return err
		}
		if e.resolveSlots(rebuilt, resolver) > 0 {
			rebuilt.Preview = false
		}
		rebuilt.CarryEndedCalls(old, time.UnixMilli(serverNowMs()))
		if err := tx.SaveBracket(compID, rebuilt); err != nil {
			return err
		}
		if !comp.IsTeam() {
			return nil
		}
		lineups, err := tx.LoadTeamLineupsWithRemoved(compID)
		if err != nil {
			return err
		}
		teams := map[string]bool{}
		for _, s := range firstBouts(old, currentSides) {
			if s.id != "" {
				teams[s.id] = true
			}
		}
		moves := planLineupMoves(comp, lineups,
			state.DrawMatchesFrom(poolMatches, old), state.DrawMatchesFrom(poolMatches, rebuilt), slices.Sorted(maps.Keys(teams)))
		result.LineupsChanged = len(moves.slots) > 0
		return moves.save(e, tx, comp)
	})
	if err != nil {
		return nil, err
	}
	// A place the old knockout did not hold may be level in a decided pool and
	// now need a tie-break. The knockout is saved, so a failure here is logged:
	// the next pool result asks again.
	if _, _, err := e.ResolveQualifiedPools(compID); err != nil {
		log.Printf("engine: competition %s: after its knockout was rebuilt: %v", compID, err)
	}
	return result, nil
}

// knockoutStarts is the earliest time the bracket plans a match at on each
// shiaijo.
func knockoutStarts(b *state.Bracket) map[string]time.Time {
	starts := map[string]time.Time{}
	for _, m := range slices.Concat(b.Rounds...) {
		if m.ScheduledAt == "" {
			continue
		}
		at := parseClockHHMM(m.ScheduledAt)
		if cur, ok := starts[m.Court]; !ok || at.Before(cur) {
			starts[m.Court] = at
		}
	}
	return starts
}
