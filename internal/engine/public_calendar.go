package engine

import (
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// The public calendar (bc-pcal): what spectators see of the tournament's plan.
// Every field here reaches anyone, so each type lists what it sends rather than
// embedding the organiser's.

// PublicCalendarResult is the answer of GET /api/viewer/calendar.
type PublicCalendarResult struct {
	Available    bool                        `json:"available"`
	Days         []PublicCalendarDay         `json:"days"`
	Courts       []string                    `json:"courts"`
	Competitions []PublicCalendarCompetition `json:"competitions"`
	// Pace is today's matches for the expected finishes (NewCalendarPace),
	// hidden draws left out, set by the caller that loads them.
	Pace *CalendarPace `json:"pace,omitempty"`
}

// PublicCalendarDay is a tournament day and the pauses on it.
type PublicCalendarDay struct {
	Day    int                   `json:"day"`
	Date   string                `json:"date"`
	Breaks []PublicCalendarBreak `json:"breaks"`
}

// PublicCalendarBreak is a CalendarBreak without the pause's place in the
// organiser's list. Courts is the public calendar's columns the pause holds,
// absent when it holds them all; it never names a shiaijo the tournament no
// longer has.
type PublicCalendarBreak struct {
	Name        string   `json:"name"`
	Start       string   `json:"start"`
	End         string   `json:"end"`
	StartMins   int      `json:"startMins"`
	EndMins     int      `json:"endMins"`
	MatchesGoOn bool     `json:"matchesGoOn,omitempty"`
	Courts      []string `json:"courts,omitempty"`
}

// PublicCalendarCompetition is one competition on the public calendar.
type PublicCalendarCompetition struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	Placement PublicPlacement `json:"placement"`
}

// PublicPlacement is a placed CompetitionPlacement cut to what the public
// reads, under the same keys.
type PublicPlacement struct {
	Placed  bool                         `json:"placed"`
	Day     int                          `json:"day"`
	Courts  []string                     `json:"courts"`
	Windows map[string]state.CourtWindow `json:"windows"`
	// LengthSource is "draw", "estimate" or "minimum". An estimate made for the
	// organiser's expected count reads "estimate": whose count it was is theirs.
	// So does a hidden draw's planned length, since that draw is not public yet.
	LengthSource string `json:"lengthSource"`
	PastMidnight bool   `json:"pastMidnight,omitempty"`
}

// publicCalendarEntry is a competition the public calendar holds, and whether
// its draw is hidden from the public.
type publicCalendarEntry struct {
	comp       *state.Competition
	drawHidden bool
}

// publicCalendarCompetitions are the competitions the public calendar holds, in
// listing order, and whether there is a calendar at all. A published calendar
// holds every competition placed on one of the tournament's days; otherwise only
// those whose draw the public may see. readsAsSetup says which those are not:
// on a published calendar each is placed from its draw like any drawn
// competition, the planned times the organiser's calendar shows, and is marked
// so its length reads as an estimate (PublicCalendar).
func (e *Engine) publicCalendarCompetitions(tourn *state.Tournament, readsAsSetup func(*state.Competition) bool) ([]publicCalendarEntry, bool, error) {
	if tourn == nil || len(tourn.Days()) == 0 {
		return nil, false, nil
	}
	comps, _, err := e.loadCalendarCompetitions()
	if err != nil {
		return nil, false, err
	}
	var shown []publicCalendarEntry
	for _, comp := range comps {
		if _, day, reason := placementDay(comp, tourn); reason != "" || day == 0 {
			continue
		}
		hidden := readsAsSetup(comp)
		if hidden && !tourn.CalendarPublished {
			continue
		}
		shown = append(shown, publicCalendarEntry{comp: comp, drawHidden: hidden})
	}
	return shown, tourn.CalendarPublished || len(shown) > 0, nil
}

// HasPublicCalendar reports whether PublicCalendar has a calendar to show, with
// no length estimated.
func (e *Engine) HasPublicCalendar(tourn *state.Tournament, readsAsSetup func(*state.Competition) bool) (bool, error) {
	_, available, err := e.publicCalendarCompetitions(tourn, readsAsSetup)
	return available, err
}

// PublicCalendar is the calendar the public pages show. readsAsSetup reports
// whether the draw of a competition is hidden from the public. Such a
// competition shows only on a published calendar, placed at its draw's planned
// times, and its length reads "estimate" rather than "draw". Nothing of the
// draw's contents is sent, but the times can show a close watcher that there is
// one: they can move when it is made, and only a draw gives each shiaijo its own
// finish (operator decision on bc-pcal).
func (e *Engine) PublicCalendar(readsAsSetup func(*state.Competition) bool) (*PublicCalendarResult, error) {
	out := &PublicCalendarResult{
		Days:         []PublicCalendarDay{},
		Courts:       []string{},
		Competitions: []PublicCalendarCompetition{},
	}
	tourn, err := e.store.LoadTournament()
	if err != nil {
		return nil, err
	}
	comps, available, err := e.publicCalendarCompetitions(tourn, readsAsSetup)
	if err != nil {
		return nil, err
	}
	if !available {
		return out, nil
	}
	out.Available = true

	placements := make([]CompetitionPlacement, 0, len(comps))
	for _, entry := range comps {
		comp := entry.comp
		p := e.PlaceCompetition(comp, tourn)
		if !p.Placed {
			// Its draw could not be read (logged there): nothing to show.
			continue
		}
		placements = append(placements, p)
		source := p.LengthSource
		if source == "expected" || (entry.drawHidden && source == "draw") {
			source = "estimate"
		}
		out.Competitions = append(out.Competitions, PublicCalendarCompetition{
			ID:   comp.ID,
			Name: comp.Name,
			Placement: PublicPlacement{
				Placed: true, Day: p.Day, Courts: p.Courts, Windows: p.Windows,
				LengthSource: source, PastMidnight: p.PastMidnight,
			},
		})
	}
	// The columns come first: each break says which of them it holds.
	out.Courts = calendarLanes(tourn, placements)
	days, _ := calendarDays(tourn, out.Courts)
	for _, d := range days {
		breaks := make([]PublicCalendarBreak, len(d.Breaks))
		for i, b := range d.Breaks {
			breaks[i] = PublicCalendarBreak{
				Name: b.Name, Start: b.Start, End: b.End,
				StartMins: b.StartMins, EndMins: b.EndMins, MatchesGoOn: b.MatchesGoOn,
				Courts: b.Courts,
			}
		}
		out.Days = append(out.Days, PublicCalendarDay{Day: d.Day, Date: d.Date, Breaks: breaks})
	}

	return out, nil
}
