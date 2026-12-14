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
}

// PublicCalendarDay is a tournament day and the pauses on it.
type PublicCalendarDay struct {
	Day    int                   `json:"day"`
	Date   string                `json:"date"`
	Breaks []PublicCalendarBreak `json:"breaks"`
}

// PublicCalendarBreak is a CalendarBreak without the pause's place in the
// organiser's list.
type PublicCalendarBreak struct {
	Name        string `json:"name"`
	Start       string `json:"start"`
	End         string `json:"end"`
	StartMins   int    `json:"startMins"`
	EndMins     int    `json:"endMins"`
	MatchesGoOn bool   `json:"matchesGoOn,omitempty"`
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
	LengthSource string `json:"lengthSource"`
	PastMidnight bool   `json:"pastMidnight,omitempty"`
}

// publicCalendarCompetitions are the competitions the public calendar holds, in
// listing order, and whether there is a calendar at all. A published calendar
// holds every competition placed on one of the tournament's days; otherwise only
// those whose draw the public may see. readsAsSetup says which those are not:
// each is kept as a copy in setup, so whatever reads it next cannot reach the
// draw it hides.
func (e *Engine) publicCalendarCompetitions(tourn *state.Tournament, readsAsSetup func(*state.Competition) bool) ([]*state.Competition, bool, error) {
	if tourn == nil || len(tourn.Days()) == 0 {
		return nil, false, nil
	}
	comps, _, err := e.loadCalendarCompetitions()
	if err != nil {
		return nil, false, err
	}
	var shown []*state.Competition
	for _, comp := range comps {
		if _, day, reason := placementDay(comp, tourn); reason != "" || day == 0 {
			continue
		}
		if readsAsSetup(comp) {
			if !tourn.CalendarPublished {
				continue
			}
			undrawn := *comp
			undrawn.Status = state.CompStatusSetup
			comp = &undrawn
		}
		shown = append(shown, comp)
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
// whether the public must read a competition as one in setup, with no draw.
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

	days, _ := calendarDays(tourn)
	for _, d := range days {
		breaks := make([]PublicCalendarBreak, len(d.Breaks))
		for i, b := range d.Breaks {
			breaks[i] = PublicCalendarBreak{
				Name: b.Name, Start: b.Start, End: b.End,
				StartMins: b.StartMins, EndMins: b.EndMins, MatchesGoOn: b.MatchesGoOn,
			}
		}
		out.Days = append(out.Days, PublicCalendarDay{Day: d.Day, Date: d.Date, Breaks: breaks})
	}

	placements := make([]CompetitionPlacement, 0, len(comps))
	for _, comp := range comps {
		p := e.PlaceCompetition(comp, tourn)
		if !p.Placed {
			// Its draw could not be read (logged there): nothing to show.
			continue
		}
		placements = append(placements, p)
		source := p.LengthSource
		if source == "expected" {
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
	out.Courts = calendarLanes(tourn, placements)
	return out, nil
}
