package engine

import (
	"log"
	"sort"
	"strings"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// ReplayRecipe provides the court replay data needed to simulate match scheduling.
// Before the draw, Runs, BestRuns, WorstRuns, BufferPct and FloorMinutes describe the rounds.
// After the draw, SlotLengths contains each match slot's duration in minutes in chronological order.
type ReplayRecipe struct {
	Runs         []ReplayRun `json:"runs,omitempty"`
	BestRuns     []ReplayRun `json:"bestRuns,omitempty"`
	WorstRuns    []ReplayRun `json:"worstRuns,omitempty"`
	BufferPct    int         `json:"bufferPct,omitempty"`
	FloorMinutes int         `json:"floorMinutes,omitempty"`
	SlotLengths  []int       `json:"slotLengths,omitempty"`
}

// CompetitionPlacement describes how a competition is placed on the tournament schedule.
type CompetitionPlacement struct {
	Placed          bool                         `json:"placed"`
	NotPlacedReason string                       `json:"notPlacedReason,omitempty"`
	Day             int                          `json:"day,omitempty"` // 1-based day index in Tournament.Days(), or 0 if tournament has no date
	Courts          []string                     `json:"courts,omitempty"`
	Windows         map[string]state.CourtWindow `json:"windows,omitempty"`
	LengthSource    string                       `json:"lengthSource,omitempty"` // "estimate", "expected", "draw", "minimum"
	LengthReason    string                       `json:"lengthReason,omitempty"` // e.g. "no_participants", "estimate_failed"
	BestEnd         string                       `json:"bestEnd,omitempty"`      // kachinuki best end
	WorstEnd        string                       `json:"worstEnd,omitempty"`     // kachinuki worst end
	ReplayRecipes   map[string]ReplayRecipe      `json:"replayRecipes,omitempty"`
	PastMidnight    bool                         `json:"pastMidnight,omitempty"`
	Minutes         int                          `json:"minutes,omitempty"`
}

// TakesPartInClashes reports whether the placement is compared for schedule clashes: a placed competition, or one whose date falls outside the tournament (it still holds its courts on that date).
func (p CompetitionPlacement) TakesPartInClashes() bool {
	return p.Placed || p.NotPlacedReason == "date_outside_tournament"
}

// CalendarBreak describes a scheduled pause window during a tournament day.
type CalendarBreak struct {
	// Index is the pause's place in the tournament's list, so the calendar can
	// open it.
	Index     int    `json:"index"`
	Name      string `json:"name"`
	Start     string `json:"start"`
	End       string `json:"end"`
	StartMins int    `json:"startMins"`
	EndMins   int    `json:"endMins"`
	// MatchesGoOn marks a pause drawn on its day that moves no match (its
	// "Matches stop for this pause" box is unticked).
	MatchesGoOn bool `json:"matchesGoOn,omitempty"`
	// Courts is the tournament's shiaijo the pause holds (PauseHolds), in the
	// tournament's order, so the calendar's drag and slot snapping skip only
	// those. Absent means every shiaijo; an empty list (kept by omitzero) holds
	// none, for a pause naming only shiaijo the tournament no longer has.
	Courts []string `json:"courts,omitzero"`
}

// heldCourts is CalendarBreak.Courts for pause p: nil for a pause with no list
// (every shiaijo), otherwise the tournament's shiaijo that p holds, never nil.
func heldCourts(t *state.Tournament, p state.Pause) []string {
	if len(p.Courts) == 0 {
		return nil
	}
	held := []string{}
	for _, court := range t.Courts {
		if t.PauseHolds(p, court) {
			held = append(held, court)
		}
	}
	return held
}

// CalendarDay describes a tournament day and its scheduled pauses.
type CalendarDay struct {
	Day    int             `json:"day"`
	Date   string          `json:"date"`
	Breaks []CalendarBreak `json:"breaks"`
}

// UnusedPause describes a configured pause that is dropped from the schedule.
type UnusedPause struct {
	Index  int    `json:"index"`
	Name   string `json:"name"`
	Reason string `json:"reason"`
}

// CalendarCompetition describes a single competition on the tournament calendar.
type CalendarCompetition struct {
	ID            string                  `json:"id"`
	Name          string                  `json:"name"`
	Kind          string                  `json:"kind"`
	Status        state.CompetitionStatus `json:"status"`
	ConfigVersion string                  `json:"configVersion,omitempty"`
	// Date is the competition's own DD-MM-YYYY date, the one the clash rule
	// compares (a placement's Day is 0 for every date outside the tournament).
	Date string `json:"date,omitempty"`
	// ExpectedParticipants is the organiser's expected entry count, the
	// count a placement whose LengthSource is "expected" was estimated for.
	ExpectedParticipants int                  `json:"expectedParticipants,omitempty"`
	Placement            CompetitionPlacement `json:"placement"`
	ClashPartners        []string             `json:"clashPartners"`
}

// TournamentCalendarResult represents the complete tournament calendar response.
type TournamentCalendarResult struct {
	Days         []CalendarDay         `json:"days"`
	Courts       []string              `json:"courts"`
	UnusedPauses []UnusedPause         `json:"unusedPauses"`
	Competitions []CalendarCompetition `json:"competitions"`
	// Unreadable lists the ids of competitions whose settings could not be
	// read, so the page can say they are missing rather than drop them.
	Unreadable []string `json:"unreadableCompetitions"`
	// CalendarPublished is state.Tournament.CalendarPublished, for the page's
	// Publish calendar button.
	CalendarPublished bool `json:"calendarPublished"`
}

// pastMidnight reports whether endMins is after midnight (greater than 24*60).
// An end at exactly 24:00 finishes at midnight, not after it (CourtFloor's >=
// is about a floor, a START at midnight, which is a different question).
func pastMidnight(endMins int) bool {
	return endMins > 24*60
}

// Overlaps reports whether two half-open windows [Start, End) overlap.
// Touching windows (e.g. a.End == b.Start) do not overlap.
func Overlaps(a, b state.CourtWindow) bool {
	if a.Start >= a.End || b.Start >= b.End {
		return false
	}
	return a.Start < b.End && b.Start < a.End
}

// ClashingCourts returns, sorted, the shiaijo on which two competitions'
// placements clash: both take part in clashes, their dates are the same day
// (state.SameDate) and a shiaijo they share has overlapping windows. It is the
// one spelling of the clash rule, asked by the calendar, its move preview and
// the clash warning.
func ClashingCourts(dateA string, a CompetitionPlacement, dateB string, b CompetitionPlacement) []string {
	if !a.TakesPartInClashes() || !b.TakesPartInClashes() || !state.SameDate(dateA, dateB) {
		return nil
	}
	var courts []string
	for c, wA := range a.Windows {
		if wB, ok := b.Windows[c]; ok && Overlaps(wA, wB) {
			courts = append(courts, c)
		}
	}
	sort.Strings(courts)
	return courts
}

func minimumPlacement(dayIdx int, courts []string, startMins int, reason string, bufferPct int) CompetitionPlacement {
	footprint := MinClashFootprintMinutes
	endMins := startMins + footprint
	windows := make(map[string]state.CourtWindow, len(courts))
	recipes := make(map[string]ReplayRecipe, len(courts))
	for _, c := range courts {
		windows[c] = state.CourtWindow{Start: startMins, End: endMins}
		recipes[c] = ReplayRecipe{
			BufferPct:    bufferPct,
			FloorMinutes: MinClashFootprintMinutes,
		}
	}
	return CompetitionPlacement{
		Placed:        true,
		Day:           dayIdx,
		Courts:        courts,
		Windows:       windows,
		LengthSource:  "minimum",
		LengthReason:  reason,
		ReplayRecipes: recipes,
		PastMidnight:  pastMidnight(endMins),
		Minutes:       footprint,
	}
}

// placementDay is the one rule for where a competition's own settings put it:
// its start in minutes, its 1-based day in Tournament.Days() and the reason it
// cannot be placed there ("no_start_time", "no_date" or
// "date_outside_tournament"; "" when it can). The day is 0 for a date outside
// the tournament, and for every date of a tournament with no date of its own,
// where a competition is still placed so the clash check works.
func placementDay(comp *state.Competition, tournament *state.Tournament) (startMins, day int, notPlacedReason string) {
	if comp == nil {
		return 0, 0, "no_start_time"
	}
	startMins, ok := state.ParseClockMinutes(comp.StartTime)
	if !ok {
		return 0, 0, "no_start_time"
	}
	date := strings.TrimSpace(comp.Date)
	if date == "" {
		return startMins, 0, "no_date"
	}
	var days []string
	if tournament != nil {
		days = tournament.Days()
	}
	if len(days) == 0 {
		return startMins, 0, ""
	}
	for i, d := range days {
		if d == date {
			return startMins, i + 1, ""
		}
	}
	return startMins, 0, "date_outside_tournament"
}

// PlaceCompetition computes the schedule placement for comp within tournament.
func (e *Engine) PlaceCompetition(comp *state.Competition, tournament *state.Tournament) CompetitionPlacement {
	startMins, dayIdx, notPlacedReason := placementDay(comp, tournament)
	if notPlacedReason == "no_start_time" || notPlacedReason == "no_date" {
		return CompetitionPlacement{Placed: false, NotPlacedReason: notPlacedReason}
	}

	outsideDays := func(p CompetitionPlacement) CompetitionPlacement {
		if notPlacedReason != "" {
			p.Placed = false
			p.NotPlacedReason = notPlacedReason
		}
		return p
	}

	courts := append([]string(nil), InheritedDrawCourts(comp.Courts, tournament)...)

	// Drawn rule: exactly CourtFloor's: comp.Status != state.CompStatusSetup
	// AND CourtWindows returned at least one court.
	if comp.Status != state.CompStatusSetup {
		drawWindows, err := e.store.CourtWindows(comp.ID, slotMinutesFor(tournament))
		if err != nil {
			log.Printf("engine: place competition %s: court windows: %v", comp.ID, err)
			return CompetitionPlacement{Placed: false, NotPlacedReason: "draw_unreadable"}
		}
		if len(drawWindows) > 0 {
			courtSet := make(map[string]bool, len(courts))
			for _, c := range courts {
				courtSet[c] = true
			}
			for c := range drawWindows {
				if !courtSet[c] {
					courts = append(courts, c)
					courtSet[c] = true
				}
			}
			sortCourtLabels(courts)

			recipes := make(map[string]ReplayRecipe, len(drawWindows))
			pastMid := false
			maxSpan := 0
			for c, w := range drawWindows {
				recipes[c] = ReplayRecipe{SlotLengths: w.SlotLengths}
				if pastMidnight(w.End) {
					pastMid = true
				}
				if span := w.End - w.Start; span > maxSpan {
					maxSpan = span
				}
			}
			return outsideDays(CompetitionPlacement{
				Placed:        true,
				Day:           dayIdx,
				Courts:        courts,
				Windows:       drawWindows,
				LengthSource:  "draw",
				ReplayRecipes: recipes,
				PastMidnight:  pastMid,
				Minutes:       maxSpan,
			})
		}
	}

	// Before the draw:
	normComp, normTourn := normalizedEstimateInputs(comp, tournament)
	scenarios := estimateScenarios(normComp, normTourn)
	n := estimateCourtCount(comp, tournament)

	playerCount, source, seedRanks, countErr := e.estimateParticipantCount(comp, tournament)
	if countErr != nil || playerCount == 0 {
		reason := "no_participants"
		if countErr != nil {
			reason = "estimate_failed"
		}
		return outsideDays(minimumPlacement(dayIdx, courts, startMins, reason, normTourn.SlowestCourtBufferPct))
	}

	est, poolCount, knockoutCount, estErr := estimateForPlayers(comp, tournament, playerCount, seedRanks)
	if estErr != nil {
		return outsideDays(minimumPlacement(dayIdx, courts, startMins, "estimate_failed", normTourn.SlowestCourtBufferPct))
	}

	footprint := est.TotalDurationMinutes
	if footprint < MinClashFootprintMinutes {
		footprint = MinClashFootprintMinutes
	}
	endMins := startMins + footprint
	windows := make(map[string]state.CourtWindow, len(courts))
	for _, c := range courts {
		windows[c] = state.CourtWindow{Start: startMins, End: endMins}
	}

	lengthSource := "estimate"
	if source == ParticipantsSourceExpected {
		lengthSource = "expected"
	}

	var bestEnd, worstEnd string
	pastMid := pastMidnight(endMins)
	if normComp.IsKachinuki() {
		bestEnd = state.FormatClockHHMM(startMins + est.BestCaseMinutes)
		worstEnd = state.FormatClockHHMM(startMins + est.WorstCaseMinutes)
		// A kachinuki range whose latest finish is after midnight is
		// flagged, even when the average finish is not.
		pastMid = pastMid || pastMidnight(startMins+est.WorstCaseMinutes)
	}

	recipes := make(map[string]ReplayRecipe, len(courts))
	for ci, c := range courts {
		if ci >= n {
			recipes[c] = ReplayRecipe{
				BufferPct:    normTourn.SlowestCourtBufferPct,
				FloorMinutes: MinClashFootprintMinutes,
			}
			continue
		}
		buildRuns := func(sc schedScenario) []ReplayRun {
			var runs []ReplayRun
			pCount := courtShare(poolCount, n, ci)
			if pCount > 0 {
				runs = append(runs, ReplayRun{Count: pCount, Minutes: sc.poolPerMatch})
			}
			koCount := courtShare(knockoutCount, n, ci)
			if koCount > 0 {
				runs = append(runs, ReplayRun{Count: koCount, Minutes: sc.knockoutPerMatch})
			}
			return runs
		}

		if normComp.IsKachinuki() {
			recipes[c] = ReplayRecipe{
				Runs:         buildRuns(scenarios[1]), // avg
				BestRuns:     buildRuns(scenarios[0]), // best
				WorstRuns:    buildRuns(scenarios[2]), // worst
				BufferPct:    normTourn.SlowestCourtBufferPct,
				FloorMinutes: MinClashFootprintMinutes,
			}
		} else {
			recipes[c] = ReplayRecipe{
				Runs:         buildRuns(scenarios[0]),
				BufferPct:    normTourn.SlowestCourtBufferPct,
				FloorMinutes: MinClashFootprintMinutes,
			}
		}
	}

	return outsideDays(CompetitionPlacement{
		Placed:        true,
		Day:           dayIdx,
		Courts:        courts,
		Windows:       windows,
		LengthSource:  lengthSource,
		BestEnd:       bestEnd,
		WorstEnd:      worstEnd,
		ReplayRecipes: recipes,
		PastMidnight:  pastMid,
		Minutes:       footprint,
	})
}

// calendarDays builds the CalendarDay slice and UnusedPause slice for tournament t.
// pauseWindows remains the single owner of where a pause falls; a pause matches
// go on through is drawn with MatchesGoOn set.
func calendarDays(t *state.Tournament) ([]CalendarDay, []UnusedPause) {
	if t == nil {
		return []CalendarDay{}, []UnusedPause{}
	}
	dates := t.Days()
	if dates == nil {
		dates = []string{}
	}
	days := make([]CalendarDay, len(dates))
	for i, d := range dates {
		days[i] = CalendarDay{
			Day:    i + 1,
			Date:   d,
			Breaks: []CalendarBreak{},
		}
	}

	refMidnight := time.Date(0, 1, 1, 0, 0, 0, 0, time.UTC)
	unused := []UnusedPause{}
	// dates is t.Days(), so the day of dates[di] is di+1 (pauseDayIndex).
	dayCount := pauseDayCount(t)

	for pi, p := range t.Pauses {
		one := []state.Pause{p}
		// An undated tournament has no day to draw a pause on, but its
		// schedule still runs as Day 1 (dayBreaks reads no date that way),
		// so a pause it applies there is in use, not unused.
		pUsed := len(dates) == 0 && len(pausesOnDay(one, 1, dayCount, anyPause)) > 0

		for di := range dates {
			windows := pausesOnDay(one, di+1, dayCount, anyPause)
			for _, w := range windows {
				pUsed = true
				startMins := int(w.start.Sub(refMidnight).Minutes())
				endMins := int(w.end.Sub(refMidnight).Minutes())
				days[di].Breaks = append(days[di].Breaks, CalendarBreak{
					Index:       pi,
					Name:        p.Name,
					Start:       state.FormatClockHHMM(startMins),
					End:         state.FormatClockHHMM(endMins),
					StartMins:   startMins,
					EndMins:     endMins,
					MatchesGoOn: !p.StopsMatches(),
					Courts:      heldCourts(t, p),
				})
			}
		}

		if !pUsed {
			reason := unusedPauseReason(p, t)
			unused = append(unused, UnusedPause{Index: pi, Name: p.Name, Reason: reason})
		}
	}

	for i := range days {
		if days[i].Breaks == nil {
			days[i].Breaks = []CalendarBreak{}
		}
		sort.SliceStable(days[i].Breaks, func(a, b int) bool {
			return days[i].Breaks[a].StartMins < days[i].Breaks[b].StartMins
		})
	}

	if days == nil {
		days = []CalendarDay{}
	}
	if unused == nil {
		unused = []UnusedPause{}
	}

	return days, unused
}

// unusedPauseReason explains why the schedule skips a configured pause.
func unusedPauseReason(p state.Pause, t *state.Tournament) string {
	if strings.TrimSpace(p.Start) == "" {
		return "no_start_time"
	}
	durDays := t.DurationDays
	if durDays < 1 {
		durDays = 1
	}
	if p.Day < 0 || p.Day > durDays {
		return "day_not_in_tournament"
	}
	if ParseDurationMinutes(p.Length) <= 0 {
		return "no_length"
	}
	if _, err := ParseClockTime(p.Start); err != nil {
		return "unreadable_start_time"
	}
	// The pause itself is sound, so what drops it is a later day of an
	// undated tournament, whose schedule runs as Day 1 only.
	return "no_tournament_date"
}

// calendarLanes is the calendar's shiaijo, sorted: the tournament's, and any
// other a placed competition holds.
func calendarLanes(tourn *state.Tournament, placements []CompetitionPlacement) []string {
	courtSeen := make(map[string]bool)
	if tourn != nil {
		for _, c := range tourn.Courts {
			c = strings.TrimSpace(c)
			if c != "" {
				courtSeen[c] = true
			}
		}
	}
	for _, p := range placements {
		if !p.Placed {
			continue
		}
		for _, c := range p.Courts {
			c = strings.TrimSpace(c)
			if c != "" {
				courtSeen[c] = true
			}
		}
		for c := range p.Windows {
			c = strings.TrimSpace(c)
			if c != "" {
				courtSeen[c] = true
			}
		}
	}
	lanes := make([]string, 0, len(courtSeen))
	for c := range courtSeen {
		lanes = append(lanes, c)
	}
	sortCourtLabels(lanes)
	return lanes
}

// TournamentCalendar produces the complete schedule calendar for the active tournament.
func (e *Engine) TournamentCalendar() (*TournamentCalendarResult, error) {
	tourn, err := e.store.LoadTournament()
	if err != nil {
		return nil, err
	}

	days, unused := calendarDays(tourn)

	comps, unreadable, err := e.loadCalendarCompetitions()
	if err != nil {
		return nil, err
	}

	placements := make([]CompetitionPlacement, len(comps))
	for i, comp := range comps {
		placements[i] = e.PlaceCompetition(comp, tourn)
	}

	lanes := calendarLanes(tourn, placements)

	clashMap := make(map[string][]string, len(comps))
	for i := 0; i < len(comps); i++ {
		for j := i + 1; j < len(comps); j++ {
			if len(ClashingCourts(comps[i].Date, placements[i], comps[j].Date, placements[j])) > 0 {
				clashMap[comps[i].ID] = append(clashMap[comps[i].ID], comps[j].ID)
				clashMap[comps[j].ID] = append(clashMap[comps[j].ID], comps[i].ID)
			}
		}
	}

	calComps := make([]CalendarCompetition, len(comps))
	for i, comp := range comps {
		partners := clashMap[comp.ID]
		if partners == nil {
			partners = []string{}
		} else {
			sort.Strings(partners)
		}
		calComps[i] = CalendarCompetition{
			ID:                   comp.ID,
			Name:                 comp.Name,
			Kind:                 comp.Kind,
			Status:               comp.Status,
			ConfigVersion:        state.ConfigVersion(comp),
			Date:                 comp.Date,
			ExpectedParticipants: comp.ExpectedParticipants,
			Placement:            placements[i],
			ClashPartners:        partners,
		}
	}

	return &TournamentCalendarResult{
		Days:              days,
		Courts:            lanes,
		UnusedPauses:      unused,
		Competitions:      calComps,
		Unreadable:        unreadable,
		CalendarPublished: tourn != nil && tourn.CalendarPublished,
	}, nil
}

// loadCalendarCompetitions loads every competition of the tournament, with the
// ids of those whose settings could not be read (logged and left out).
func (e *Engine) loadCalendarCompetitions() ([]*state.Competition, []string, error) {
	ids, err := e.store.ListCompetitions()
	if err != nil {
		return nil, nil, err
	}

	comps := make([]*state.Competition, 0, len(ids))
	unreadable := []string{}
	for _, id := range ids {
		c, err := e.store.LoadCompetition(id)
		if err != nil {
			// The organiser is told on the page: a competition missing from
			// the calendar with no word would look like one that was never made.
			log.Printf("engine: tournament calendar: load competition %s: %v", id, err)
			unreadable = append(unreadable, id)
			continue
		}
		if c == nil {
			// Deleted between the listing and the read: nothing to show.
			continue
		}
		comps = append(comps, c)
	}
	return comps, unreadable, nil
}

// PlacementsOnDate places, as TournamentCalendar does, every competition but
// excludeID whose date is the same day as date (state.SameDate): the only ones
// ClashingCourts can find a clash with on that date. A competition whose
// settings cannot be read is logged and left out. ClashPartners is not filled.
func (e *Engine) PlacementsOnDate(tourn *state.Tournament, date, excludeID string) ([]CalendarCompetition, error) {
	comps, _, err := e.loadCalendarCompetitions()
	if err != nil {
		return nil, err
	}
	out := make([]CalendarCompetition, 0, len(comps))
	for _, comp := range comps {
		if comp.ID == excludeID || !state.SameDate(comp.Date, date) {
			continue
		}
		out = append(out, CalendarCompetition{
			ID:                   comp.ID,
			Name:                 comp.Name,
			Kind:                 comp.Kind,
			Status:               comp.Status,
			ConfigVersion:        state.ConfigVersion(comp),
			Date:                 comp.Date,
			ExpectedParticipants: comp.ExpectedParticipants,
			Placement:            e.PlaceCompetition(comp, tourn),
		})
	}
	return out, nil
}

func sortCourtLabels(courts []string) {
	sort.SliceStable(courts, func(i, j int) bool {
		a, b := courts[i], courts[j]
		if len(a) != len(b) {
			return len(a) < len(b)
		}
		return a < b
	})
}
