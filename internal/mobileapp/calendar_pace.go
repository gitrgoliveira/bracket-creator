package mobileapp

import (
	"log"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// loadCalendarPace reads today's matches for a calendar's expected finishes
// (engine.NewCalendarPace, which owns what a row holds), today being now's day.
// hides reports a competition whose draw the calendar's readers may not see: it
// has no rows and none of its matches are read. A competition that cannot be
// read in full is logged and left out, since half its matches would give it a
// finish that is too early. Nothing is stored.
func loadCalendarPace(store CalendarStore, hides func(*state.Competition) bool, now time.Time) (*engine.CalendarPace, error) {
	ids, err := store.ListCompetitions()
	if err != nil {
		return nil, err
	}
	tournament := loadTournamentForSlots(store)
	today := engine.CalendarPaceDay(now)

	var comps []engine.ViewerWindowCompetition
	for _, id := range ids {
		comp, err := store.LoadCompetition(id)
		if err != nil {
			log.Printf("mobileapp: calendar pace %s: load competition: %v", id, err)
			continue
		}
		if comp == nil || state.CanGenerateDraw(comp.Status) || !state.SameQueueDay(comp.Date, today) || hides(comp) {
			continue
		}
		poolMatches, err := store.LoadPoolMatches(id)
		if err != nil {
			log.Printf("mobileapp: calendar pace %s: load pool matches: %v", id, err)
			continue
		}
		bracket, err := store.LoadBracket(id)
		if err != nil {
			log.Printf("mobileapp: calendar pace %s: load bracket: %v", id, err)
			continue
		}
		// A preview bracket stays, unlike in the match lists: its rows are the
		// knockout matches still waiting for the pools.
		stampEligibility(store, id, poolMatches, bracket)
		comps = append(comps, engine.NewViewerWindowCompetition(comp, poolMatches, bracket, tournament, false))
	}
	return engine.NewCalendarPace(comps, now), nil
}
