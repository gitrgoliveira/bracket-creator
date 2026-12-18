package engine

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestCalendar_BeforeDrawParityWithClashes(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A", "B"},
	}))

	emptyComp(t, store, "a", "Alpha", "01-07-2026", "09:00", []string{"A"})
	emptyComp(t, store, "b", "Bravo", "01-07-2026", "09:15", []string{"A"})

	clashes, err := eng.DetectClashesForCompetition("a")
	require.NoError(t, err)
	require.Len(t, clashes, 1)
	assert.Equal(t, "b", clashes[0].OtherCompID)
	assert.Equal(t, "09:15", clashes[0].OverlapStart)
	assert.Equal(t, "09:30", clashes[0].OverlapEnd)

	cal, err := eng.TournamentCalendar()
	require.NoError(t, err)
	require.Len(t, cal.Competitions, 2)

	var compA, compB *CalendarCompetition
	for i := range cal.Competitions {
		if cal.Competitions[i].ID == "a" {
			compA = &cal.Competitions[i]
		}
		if cal.Competitions[i].ID == "b" {
			compB = &cal.Competitions[i]
		}
	}
	require.NotNil(t, compA)
	require.NotNil(t, compB)
	assert.Equal(t, []string{"b"}, compA.ClashPartners)
	assert.Equal(t, []string{"a"}, compB.ClashPartners)
}

// PlacementsOnDate places only the other competitions on the same day, each as
// the calendar places it.
func TestPlacementsOnDate_SameDayOthersOnly(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{Name: "Tourn", Date: "01-07-2026", DurationDays: 2, Courts: []string{"A", "B"}}
	require.NoError(t, store.SaveTournament(tourn))

	emptyComp(t, store, "a", "Alpha", "01-07-2026", "09:00", []string{"A"})
	emptyComp(t, store, "b", "Bravo", "01-07-2026", "09:15", []string{"B"})
	emptyComp(t, store, "c", "Charlie", "02-07-2026", "09:00", []string{"A"})

	got, err := eng.PlacementsOnDate(tourn, " 01-07-2026 ", "a")
	require.NoError(t, err)
	require.Len(t, got, 1)
	assert.Equal(t, "b", got[0].ID)

	cal, err := eng.TournamentCalendar()
	require.NoError(t, err)
	for _, cc := range cal.Competitions {
		if cc.ID == "b" {
			assert.Equal(t, cc.Placement, got[0].Placement)
		}
	}
}

func TestCalendar_DrawnCompPushedByCourtFloorNoLongerClashes(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}))

	// comp1: drawn, runs 09:00 to 10:00 on Court A
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:        "c1",
		Name:      "Early",
		Date:      "01-07-2026",
		StartTime: "09:00",
		Courts:    []string{"A"},
		Status:    state.CompStatusDrawReady,
	}))
	require.NoError(t, store.SavePoolMatches("c1", []state.MatchResult{
		{ID: "m1", Court: "A", ScheduledAt: "09:00", Status: state.MatchStatusScheduled}, // 09:00 to 10:00
	}))

	// comp2: drawn, starts nominally at 09:00, but its slots were scheduled at 10:00
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:        "c2",
		Name:      "Pushed",
		Date:      "01-07-2026",
		StartTime: "09:00",
		Courts:    []string{"A"},
		Status:    state.CompStatusDrawReady,
	}))
	require.NoError(t, store.SavePoolMatches("c2", []state.MatchResult{
		{ID: "m2", Court: "A", ScheduledAt: "10:00", Status: state.MatchStatusScheduled}, // 10:00 to 11:00
	}))

	clashes, err := eng.DetectClashesForCompetition("c1")
	require.NoError(t, err)
	assert.Empty(t, clashes, "pushed competition does not clash with earlier one")

	cal, err := eng.TournamentCalendar()
	require.NoError(t, err)
	for _, c := range cal.Competitions {
		assert.Empty(t, c.ClashPartners)
	}
}

func TestCalendar_SetupCompWithLeftoverSlotsPlacedByStartTime(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}))

	// Competition in setup with leftover slots from a failed draw at 15:00
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:        "leftover",
		Name:      "Leftover",
		Date:      "01-07-2026",
		StartTime: "09:00",
		Courts:    []string{"A"},
		Status:    state.CompStatusSetup,
	}))
	saveTestParticipants(t, store, "leftover", []string{"P1", "P2"})
	require.NoError(t, store.SavePoolMatches("leftover", []state.MatchResult{
		{ID: "old-slot", Court: "A", ScheduledAt: "15:00", Status: state.MatchStatusScheduled},
	}))

	tourn, _ := store.LoadTournament()
	comp, _ := store.LoadCompetition("leftover")
	place := eng.PlaceCompetition(comp, tourn)

	require.True(t, place.Placed)
	assert.Equal(t, "estimate", place.LengthSource)
	// Must be placed starting at 09:00 (540m), NOT at 15:00
	assert.Equal(t, 9*60, place.Windows["A"].Start)
}

func TestCalendar_NotPlacedReasons(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}))
	tourn, _ := store.LoadTournament()

	t.Run("no start time", func(t *testing.T) {
		comp := &state.Competition{
			ID:     "no-start",
			Date:   "01-07-2026",
			Status: state.CompStatusSetup,
		}
		place := eng.PlaceCompetition(comp, tourn)
		assert.False(t, place.Placed)
		assert.Equal(t, "no_start_time", place.NotPlacedReason)
	})

	t.Run("no date", func(t *testing.T) {
		comp := &state.Competition{
			ID:        "no-date",
			StartTime: "09:00",
			Status:    state.CompStatusSetup,
		}
		place := eng.PlaceCompetition(comp, tourn)
		assert.False(t, place.Placed)
		assert.Equal(t, "no_date", place.NotPlacedReason)
	})

	t.Run("date outside tournament", func(t *testing.T) {
		comp := &state.Competition{
			ID:        "wrong-date",
			Date:      "05-07-2026",
			StartTime: "09:00",
			Status:    state.CompStatusSetup,
		}
		place := eng.PlaceCompetition(comp, tourn)
		assert.False(t, place.Placed)
		assert.Equal(t, "date_outside_tournament", place.NotPlacedReason)
	})
}

func TestCalendar_DateOutsideTournamentAfterDayCountShrinks(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 2,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:        "day2",
		Date:      "02-07-2026",
		StartTime: "09:00",
		Status:    state.CompStatusSetup,
	}
	require.NoError(t, store.SaveCompetition(comp))

	// Day 2 exists when DurationDays is 2
	place := eng.PlaceCompetition(comp, tourn)
	assert.True(t, place.Placed)
	assert.Equal(t, 2, place.Day)

	// Shrink duration to 1 day
	tourn.DurationDays = 1
	require.NoError(t, store.SaveTournament(tourn))

	placeAfter := eng.PlaceCompetition(comp, tourn)
	assert.False(t, placeAfter.Placed)
	assert.Equal(t, "date_outside_tournament", placeAfter.NotPlacedReason)
}

func TestCalendar_PastMidnight(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:        "late",
		Date:      "01-07-2026",
		StartTime: "23:45",
		Courts:    []string{"A"},
		Status:    state.CompStatusSetup,
	}
	require.NoError(t, store.SaveCompetition(comp))
	saveTestParticipants(t, store, "late", []string{"P1", "P2"})

	place := eng.PlaceCompetition(comp, tourn)
	require.True(t, place.Placed)
	assert.True(t, place.PastMidnight)
	// 23:45 (1425m) + 30m min footprint = 1455m (24:15)
	assert.Equal(t, 1425, place.Windows["A"].Start)
	assert.Equal(t, 1455, place.Windows["A"].End)
}

func TestCalendar_EstimateFailurePlacedAtMinimum(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	// Invalid format configuration causing estimate failure
	comp := &state.Competition{
		ID:        "bad-format",
		Date:      "01-07-2026",
		StartTime: "09:00",
		Format:    "invalid_format",
		Courts:    []string{"A"},
		Status:    state.CompStatusSetup,
	}
	require.NoError(t, store.SaveCompetition(comp))
	saveTestParticipants(t, store, "bad-format", []string{"P1", "P2"})

	place := eng.PlaceCompetition(comp, tourn)
	require.True(t, place.Placed)
	assert.Equal(t, "minimum", place.LengthSource)
	assert.Equal(t, "estimate_failed", place.LengthReason)
	assert.Equal(t, 9*60+MinClashFootprintMinutes, place.Windows["A"].End)
}

// With nobody registered and no expected count, a competition is as long as one
// that expects 10, and reads as an ordinary estimate. A set number or the first
// registration replaces the 10.
func TestCalendar_NobodyRegisteredIsEstimatedForTen(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	place := func(id string, expected int, names ...string) CompetitionPlacement {
		t.Helper()
		comp := &state.Competition{
			ID:                   id,
			Date:                 "01-07-2026",
			StartTime:            "09:00",
			Format:               state.CompFormatLeague,
			Courts:               []string{"A"},
			ExpectedParticipants: expected,
			Status:               state.CompStatusSetup,
		}
		require.NoError(t, store.SaveCompetition(comp))
		if len(names) > 0 {
			saveTestParticipants(t, store, id, names)
		}
		p := eng.PlaceCompetition(comp, tourn)
		require.True(t, p.Placed)
		return p
	}

	empty := place("empty", 0)
	assert.Equal(t, "estimate", empty.LengthSource)
	assert.Empty(t, empty.LengthReason)
	assert.Equal(t, place("ten", 10).Windows, empty.Windows)

	assert.Less(t, place("expects-4", 4).Windows["A"].End, empty.Windows["A"].End)
	assert.Less(t, place("three-in", 0, "P1", "P2", "P3").Windows["A"].End, empty.Windows["A"].End)
}

// Pools of 12 cannot be drawn for 10, so the length stays unknown rather than
// reading as a fault in the settings.
func TestCalendar_NobodyRegisteredAndPoolsOfMoreThanTenAtMinimum(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:          "empty",
		Date:        "01-07-2026",
		StartTime:   "09:00",
		Format:      state.CompFormatMixed,
		PoolSize:    12,
		PoolWinners: 2,
		Courts:      []string{"A"},
		Status:      state.CompStatusSetup,
	}
	require.NoError(t, store.SaveCompetition(comp))

	place := eng.PlaceCompetition(comp, tourn)
	require.True(t, place.Placed)
	assert.Equal(t, "minimum", place.LengthSource)
	assert.Equal(t, "no_participants", place.LengthReason)
	assert.Equal(t, 9*60+MinClashFootprintMinutes, place.Windows["A"].End)

	est, err := eng.EstimateScheduleForCompetition("empty")
	require.NoError(t, err)
	assert.Zero(t, est.TotalDurationMinutes)
}

func TestPlaceCompetition_PastSetupEmptyRosterWithExpectedIsNoParticipantsMinimum(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:                   "past-setup-empty",
		Date:                 "01-07-2026",
		StartTime:            "09:00",
		Courts:               []string{"A"},
		ExpectedParticipants: 16,
		Status:               state.CompStatusDrawReady,
	}
	require.NoError(t, store.SaveCompetition(comp))

	place := eng.PlaceCompetition(comp, tourn)
	require.True(t, place.Placed)
	assert.Equal(t, "minimum", place.LengthSource)
	assert.Equal(t, "no_participants", place.LengthReason)
	assert.Equal(t, 1, place.Day)
	assert.Equal(t, []string{"A"}, place.Courts)
	assert.Equal(t, 9*60, place.Windows["A"].Start)
	assert.Equal(t, 9*60+MinClashFootprintMinutes, place.Windows["A"].End)
	assert.Equal(t, MinClashFootprintMinutes, place.Minutes)
}

func TestCalendar_ExpectedParticipantsCountWithNoRoster(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:                           "expected-comp",
		Date:                         "01-07-2026",
		StartTime:                    "09:00",
		Format:                       state.CompFormatKnockout,
		Courts:                       []string{"A"},
		ExpectedParticipants:         24,
		PoolMatchDurationSeconds:     180,
		KnockoutMatchDurationSeconds: 180,
		Status:                       state.CompStatusSetup,
	}
	require.NoError(t, store.SaveCompetition(comp))

	place := eng.PlaceCompetition(comp, tourn)
	require.True(t, place.Placed)
	assert.Equal(t, "expected", place.LengthSource)
	assert.Greater(t, place.Windows["A"].End-place.Windows["A"].Start, MinClashFootprintMinutes)
}

func TestPlaceCompetitionInheritsTournamentCourts(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A", "B"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:                           "setup-comp",
		Date:                         "01-07-2026",
		StartTime:                    "09:00",
		Format:                       state.CompFormatKnockout,
		Courts:                       []string{},
		ExpectedParticipants:         24,
		PoolMatchDurationSeconds:     180,
		KnockoutMatchDurationSeconds: 180,
		Status:                       state.CompStatusSetup,
	}
	require.NoError(t, store.SaveCompetition(comp))

	place := eng.PlaceCompetition(comp, tourn)
	require.True(t, place.Placed)
	assert.Equal(t, []string{"A", "B"}, place.Courts)
	assert.Len(t, place.Windows, 2)
	assert.Contains(t, place.Windows, "A")
	assert.Contains(t, place.Windows, "B")
}

func TestCalendar_BreaksAndUnusedPauses(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 2,
		Courts:       []string{"A", "B"},
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:00", Length: "1h", Day: 0},
			{Name: "Grading", Start: "15:00", Length: "30m", Day: 1},
			{Name: "Future Day", Start: "10:00", Length: "1h", Day: 5}, // Day 5 > 2
			{Name: "No Length", Start: "10:00", Length: "", Day: 1},
			{Name: "No Start", Start: "", Length: "30m", Day: 1},
		},
	}
	require.NoError(t, store.SaveTournament(tourn))

	cal, err := eng.TournamentCalendar()
	require.NoError(t, err)

	require.Len(t, cal.Days, 2)
	require.Len(t, cal.Days[0].Breaks, 2, "Day 1 has Lunch and Grading")
	assert.Equal(t, "Lunch", cal.Days[0].Breaks[0].Name)
	assert.Equal(t, "Grading", cal.Days[0].Breaks[1].Name)

	require.Len(t, cal.Days[1].Breaks, 1, "Day 2 has Lunch only")
	assert.Equal(t, "Lunch", cal.Days[1].Breaks[0].Name)

	unusedReasons := make(map[string]string)
	for _, u := range cal.UnusedPauses {
		unusedReasons[u.Name] = u.Reason
	}
	assert.Equal(t, "day_not_in_tournament", unusedReasons["Future Day"])
	assert.Equal(t, "no_length", unusedReasons["No Length"])
	assert.Equal(t, "no_start_time", unusedReasons["No Start"])
}

// A break carries the calendar's columns its pause holds, so the bands, the
// drag and the slot snapping stop only those: absent when it holds every
// column, the columns it holds in column order otherwise, never a shiaijo the
// tournament no longer has, and no break at all for a pause that holds none.
func TestCalendar_BreaksCarryTheColumnsTheirPauseHolds(t *testing.T) {
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A", "B", "C"},
		Pauses: []state.Pause{
			{Name: "Everyone", Start: "10:00", Length: "30m"},
			{Name: "Some", Start: "11:00", Length: "30m", Courts: []string{"C", "A", "Z"}},
			{Name: "Gone", Start: "12:00", Length: "30m", Courts: []string{"Z"}},
			{Name: "All three", Start: "13:00", Length: "30m", Courts: []string{"B", "C", "A"}},
		},
	}
	days, unused := calendarDays(tourn, []string{"A", "B", "C"})
	require.Len(t, days, 1)
	require.Len(t, days[0].Breaks, 3, "the pause that holds no column has no break")

	raw, err := json.Marshal(days[0].Breaks)
	require.NoError(t, err)
	var wire []map[string]any
	require.NoError(t, json.Unmarshal(raw, &wire))

	assert.Equal(t, "Everyone", wire[0]["name"])
	assert.NotContains(t, wire[0], "courts", "a pause with no list holds every column")
	assert.Equal(t, "Some", wire[1]["name"])
	assert.Equal(t, []any{"A", "C"}, wire[1]["courts"], "the columns it holds, never the missing Z")
	assert.Equal(t, "All three", wire[2]["name"])
	assert.NotContains(t, wire[2], "courts", "a list naming every column is left out")

	assert.Equal(t, []UnusedPause{
		{Index: 1, Name: "Some", Reason: "shiaijo_not_in_tournament", Courts: []string{"Z"}, AppliesElsewhere: true, Start: "11:00", End: "11:30"},
		{Index: 2, Name: "Gone", Reason: "shiaijo_not_in_tournament", Courts: []string{"Z"}, Start: "12:00", End: "12:30"},
	}, unused)
}

// The columns can hold more than the tournament's shiaijo: a drawn competition
// keeps a shiaijo the tournament no longer has. A pause for every shiaijo
// covers that column too, while one naming all of the tournament's does not.
func TestCalendar_BreakCourtsAreJudgedAgainstTheColumns(t *testing.T) {
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A", "B"},
		Pauses: []state.Pause{
			{Name: "Everyone", Start: "10:00", Length: "30m"},
			{Name: "A and B", Start: "12:00", Length: "30m", Courts: []string{"A", "B"}},
		},
	}
	days, unused := calendarDays(tourn, []string{"A", "B", "C"})
	require.Len(t, days[0].Breaks, 2)
	assert.Nil(t, days[0].Breaks[0].Courts)
	assert.Equal(t, []string{"A", "B"}, days[0].Breaks[1].Courts)
	assert.Empty(t, unused)
}

// Another reason a pause cannot be placed comes before a missing shiaijo, and
// the pause is listed once.
func TestCalendar_AMissingShiaijoComesAfterAnyOtherReason(t *testing.T) {
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
		Pauses: []state.Pause{
			{Name: "No start", Length: "30m", Courts: []string{"D"}},
			{Name: "No length", Start: "12:00", Courts: []string{"A", "D"}},
			{Name: "Day three", Day: 3, Start: "12:00", Length: "30m", Courts: []string{"D"}},
		},
	}
	_, unused := calendarDays(tourn, []string{"A"})
	assert.Equal(t, []UnusedPause{
		{Index: 0, Name: "No start", Reason: "no_start_time"},
		{Index: 1, Name: "No length", Reason: "no_length"},
		{Index: 2, Name: "Day three", Reason: "day_not_in_tournament"},
	}, unused)
}

// Both calendars work their columns out before their days: a pause for every
// shiaijo the tournament has does not cover the column a drawn competition
// keeps for a shiaijo the tournament no longer has, on the organiser's
// calendar and the public one alike, and the public one never names the
// missing shiaijo.
func TestCalendar_BothCalendarsJudgeBreaksAgainstTheirColumns(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:              "Tourn",
		Date:              "01-07-2026",
		DurationDays:      1,
		Courts:            []string{"A"},
		CalendarPublished: true,
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:00", Length: "30m", Courts: []string{"A", "D"}},
		},
	}
	require.NoError(t, store.SaveTournament(tourn))
	comp := &state.Competition{
		ID: "drawn", Name: "Drawn", Date: "01-07-2026", StartTime: "09:00",
		Courts: []string{"A"}, PoolMatchDurationSeconds: 180, KnockoutMatchDurationSeconds: 180,
		Status: state.CompStatusDrawReady,
	}
	require.NoError(t, store.SaveCompetition(comp))
	require.NoError(t, store.SavePoolMatches("drawn", []state.MatchResult{
		{ID: "m1", Court: "A", ScheduledAt: "09:00", Status: state.MatchStatusScheduled},
		{ID: "m2", Court: "C", ScheduledAt: "09:00", Status: state.MatchStatusScheduled},
	}))

	cal, err := eng.TournamentCalendar()
	require.NoError(t, err)
	assert.Equal(t, []string{"A", "C"}, cal.Courts)
	require.Len(t, cal.Days[0].Breaks, 1)
	assert.Equal(t, []string{"A"}, cal.Days[0].Breaks[0].Courts)
	assert.Equal(t, []UnusedPause{
		{Index: 0, Name: "Lunch", Reason: "shiaijo_not_in_tournament", Courts: []string{"D"}, AppliesElsewhere: true, Start: "12:00", End: "12:30"},
	}, cal.UnusedPauses)

	pub, err := eng.PublicCalendar(func(*state.Competition) bool { return false })
	require.NoError(t, err)
	require.True(t, pub.Available)
	assert.Equal(t, []string{"A", "C"}, pub.Courts)
	require.Len(t, pub.Days[0].Breaks, 1)
	assert.Equal(t, []string{"A"}, pub.Days[0].Breaks[0].Courts)
}

func TestCalendar_NoTournamentDatePlacedWithDayZero(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:   "No Date Tourn",
		Courts: []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:        "comp-nodate",
		Date:      "01-07-2026",
		StartTime: "09:00",
		Courts:    []string{"A"},
		Status:    state.CompStatusSetup,
	}
	require.NoError(t, store.SaveCompetition(comp))

	place := eng.PlaceCompetition(comp, tourn)
	require.True(t, place.Placed)
	assert.Equal(t, 0, place.Day)
}

func TestCalendar_KachinukiTeamBeforeDraw(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:                           "kachinuki-comp",
		Name:                         "Kachinuki Comp",
		Date:                         "01-07-2026",
		StartTime:                    "09:00",
		Kind:                         "team",
		TeamSize:                     5,
		TeamMatchType:                state.TeamMatchTypeKachinuki,
		Courts:                       []string{"A"},
		ExpectedParticipants:         8,
		PoolMatchDurationSeconds:     180,
		KnockoutMatchDurationSeconds: 180,
		Status:                       state.CompStatusSetup,
	}
	require.NoError(t, store.SaveCompetition(comp))

	place := eng.PlaceCompetition(comp, tourn)
	require.True(t, place.Placed)
	assert.NotEmpty(t, place.BestEnd)
	assert.NotEmpty(t, place.WorstEnd)
	assert.Less(t, place.BestEnd, place.WorstEnd)
}

func TestCalendar_KachinukiWorstCasePastMidnightIsFlagged(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:                           "kachinuki-late",
		Name:                         "Kachinuki Late",
		Date:                         "01-07-2026",
		StartTime:                    "09:00",
		Kind:                         "team",
		TeamSize:                     5,
		TeamMatchType:                state.TeamMatchTypeKachinuki,
		Courts:                       []string{"A"},
		ExpectedParticipants:         8,
		PoolMatchDurationSeconds:     180,
		KnockoutMatchDurationSeconds: 180,
		Status:                       state.CompStatusSetup,
	}
	require.NoError(t, store.SaveCompetition(comp))

	early := eng.PlaceCompetition(comp, tourn)
	require.True(t, early.Placed)
	worstMins, ok := state.ParseClockMinutes(early.WorstEnd)
	require.True(t, ok)
	require.Greater(t, worstMins-9*60, early.Minutes, "the worst case must outrun the average")

	// Start so the average ends exactly at midnight and the worst case after it.
	comp.StartTime = state.FormatClockHHMM(24*60 - early.Minutes)
	late := eng.PlaceCompetition(comp, tourn)
	require.True(t, late.Placed)
	assert.Equal(t, 24*60, late.Windows["A"].End, "the average finish is not past midnight")
	assert.True(t, late.PastMidnight, "a worst case after midnight is flagged")
}

func TestCalendar_DrawnCompetitionWindowFromItsMatches(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:                           "drawn-comp",
		Date:                         "01-07-2026",
		StartTime:                    "09:00",
		Courts:                       []string{"A"},
		PoolMatchDurationSeconds:     180,
		KnockoutMatchDurationSeconds: 240,
		Status:                       state.CompStatusDrawReady,
	}
	require.NoError(t, store.SaveCompetition(comp))

	// Save matches in non-chronological order: 09:20 before 09:00
	require.NoError(t, store.SavePoolMatches("drawn-comp", []state.MatchResult{
		{ID: "m2", Court: "A", ScheduledAt: "09:20", Status: state.MatchStatusScheduled},
		{ID: "m1", Court: "A", ScheduledAt: "09:00", Status: state.MatchStatusScheduled},
	}))

	place := eng.PlaceCompetition(comp, tourn)
	require.True(t, place.Placed)
	assert.Equal(t, "draw", place.LengthSource)

	// A pool match of 180s (3min) with the 1.5x multiplier takes 5m, so the
	// window runs from the earliest start to the latest end, whatever order
	// the matches are stored in.
	assert.Equal(t, 9*60, place.Windows["A"].Start)
	assert.Equal(t, 9*60+25, place.Windows["A"].End)
	assert.Equal(t, 25, place.Minutes)
}

func TestCalendar_DrawnCompetitionHoldingUnlistedCourtShowsInLanes(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:        "extra-court-comp",
		Date:      "01-07-2026",
		StartTime: "09:00",
		Courts:    []string{"A"}, // Only "A" listed
		Status:    state.CompStatusDrawReady,
	}
	require.NoError(t, store.SaveCompetition(comp))

	// Has match on court "B" (not listed in comp.Courts)
	require.NoError(t, store.SavePoolMatches("extra-court-comp", []state.MatchResult{
		{ID: "m1", Court: "B", ScheduledAt: "09:00", Status: state.MatchStatusScheduled},
	}))

	cal, err := eng.TournamentCalendar()
	require.NoError(t, err)
	assert.Contains(t, cal.Courts, "B", "unlisted court held by drawn competition must appear in lanes")
}

func TestCalendar_ClashPartnersUseWindowKeys(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A", "B"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	// Drawn competition with Courts ["A", "B"], but slots only on Court "B"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:        "drawn-on-b",
		Name:      "Drawn on B",
		Date:      "01-07-2026",
		StartTime: "09:00",
		Courts:    []string{"A", "B"},
		Status:    state.CompStatusDrawReady,
	}))
	require.NoError(t, store.SavePoolMatches("drawn-on-b", []state.MatchResult{
		{ID: "mb1", Court: "B", ScheduledAt: "09:00", Status: state.MatchStatusScheduled},
	}))

	// Setup competition on Court "A" at the same time
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:        "setup-on-a",
		Name:      "Setup on A",
		Date:      "01-07-2026",
		StartTime: "09:00",
		Courts:    []string{"A"},
		Status:    state.CompStatusSetup,
	}))

	cal, err := eng.TournamentCalendar()
	require.NoError(t, err)

	var compDrawn, compSetup *CalendarCompetition
	for i := range cal.Competitions {
		if cal.Competitions[i].ID == "drawn-on-b" {
			compDrawn = &cal.Competitions[i]
		}
		if cal.Competitions[i].ID == "setup-on-a" {
			compSetup = &cal.Competitions[i]
		}
	}
	require.NotNil(t, compDrawn)
	require.NotNil(t, compSetup)
	assert.Empty(t, compDrawn.ClashPartners, "drawn comp with slots on B only should not clash with setup comp on A")
	assert.Empty(t, compSetup.ClashPartners, "setup comp on A should not clash with drawn comp with slots on B only")
}

func TestCalendar_PlaceCompetitionDoesNotMutateCallerCourts(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"X", "Y"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:        "drawn-mut",
		Date:      "01-07-2026",
		StartTime: "09:00",
		Courts:    []string{"B", "A"},
		Status:    state.CompStatusDrawReady,
	}
	require.NoError(t, store.SaveCompetition(comp))
	require.NoError(t, store.SavePoolMatches("drawn-mut", []state.MatchResult{
		{ID: "m1", Court: "B", ScheduledAt: "09:00", Status: state.MatchStatusScheduled},
		{ID: "m2", Court: "C", ScheduledAt: "09:20", Status: state.MatchStatusScheduled},
	}))

	place := eng.PlaceCompetition(comp, tourn)
	require.True(t, place.Placed)
	assert.Equal(t, []string{"A", "B", "C"}, place.Courts)
	assert.Equal(t, []string{"B", "A"}, comp.Courts, "comp.Courts must not be mutated or reordered")
	assert.Equal(t, []string{"X", "Y"}, tourn.Courts, "tourn.Courts must not be mutated")
}

func TestCalendar_DrawnCompWithUnreadableWindowsNotPlaced(t *testing.T) {
	eng, store, dir := setupTestEngine(t)
	tourn := &state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}
	require.NoError(t, store.SaveTournament(tourn))

	comp := &state.Competition{
		ID:        "unreadable-comp",
		Date:      "01-07-2026",
		StartTime: "09:00",
		Courts:    []string{"A"},
		Status:    state.CompStatusDrawReady,
	}
	require.NoError(t, store.SaveCompetition(comp))

	// Make pool-matches.csv unreadable by creating a directory where it belongs
	path := filepath.Join(dir, "competitions", "unreadable-comp", "pool-matches.csv")
	require.NoError(t, os.MkdirAll(path, 0o755))

	var logBuf bytes.Buffer
	origOutput := log.Writer()
	log.SetOutput(&logBuf)
	defer log.SetOutput(origOutput)

	place := eng.PlaceCompetition(comp, tourn)
	assert.False(t, place.Placed)
	assert.Equal(t, "draw_unreadable", place.NotPlacedReason)
	assert.Contains(t, logBuf.String(), "unreadable-comp")
}

func TestTournamentCalendar_EmptySlicesAreNeverNil(t *testing.T) {
	t.Run("store with tournament and no competitions", func(t *testing.T) {
		eng, store, _ := setupTestEngine(t)
		require.NoError(t, store.SaveTournament(&state.Tournament{
			Name:         "Tourn",
			Date:         "01-07-2026",
			DurationDays: 1,
			Courts:       []string{"A"},
		}))

		cal, err := eng.TournamentCalendar()
		require.NoError(t, err)

		assert.NotNil(t, cal.Days)
		for _, d := range cal.Days {
			assert.NotNil(t, d.Breaks)
		}
		assert.NotNil(t, cal.Courts)
		assert.NotNil(t, cal.UnusedPauses)
		assert.NotNil(t, cal.Competitions)
		for _, c := range cal.Competitions {
			assert.NotNil(t, c.ClashPartners)
		}
	})

	t.Run("store with one competition that clashes with nothing", func(t *testing.T) {
		eng, store, _ := setupTestEngine(t)
		require.NoError(t, store.SaveTournament(&state.Tournament{
			Name:         "Tourn",
			Date:         "01-07-2026",
			DurationDays: 1,
			Courts:       []string{"A"},
		}))

		require.NoError(t, store.SaveCompetition(&state.Competition{
			ID:                   "c1",
			Name:                 "Solo Comp",
			Date:                 "01-07-2026",
			StartTime:            "09:00",
			Courts:               []string{"A"},
			Format:               state.CompFormatKnockout,
			ExpectedParticipants: 8,
			Status:               state.CompStatusSetup,
		}))

		cal, err := eng.TournamentCalendar()
		require.NoError(t, err)

		assert.NotNil(t, cal.Days)
		for _, d := range cal.Days {
			assert.NotNil(t, d.Breaks)
		}
		assert.NotNil(t, cal.Courts)
		assert.NotNil(t, cal.UnusedPauses)
		assert.NotNil(t, cal.Competitions)
		require.Len(t, cal.Competitions, 1)
		for _, c := range cal.Competitions {
			assert.NotNil(t, c.ClashPartners)
			assert.Empty(t, c.ClashPartners)
		}
	})
}

// An undated tournament still runs its schedule as Day 1, so an every-day or
// Day 1 pause is in use there; only a later day's pause is reported unused.
func TestCalendar_UndatedTournamentPausesTheScheduleAppliesAreNotUnused(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name:         "No Date Tourn",
		DurationDays: 2,
		Courts:       []string{"A"},
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:00", Length: "1h", Day: 0},
			{Name: "Grading", Start: "15:00", Length: "30m", Day: 1},
			{Name: "Day two", Start: "10:00", Length: "1h", Day: 2},
		},
	}))

	cal, err := eng.TournamentCalendar()
	require.NoError(t, err)

	require.Len(t, cal.UnusedPauses, 1)
	assert.Equal(t, UnusedPause{Index: 2, Name: "Day two", Reason: "no_tournament_date"}, cal.UnusedPauses[0])
}

// A competition whose settings cannot be read is named in the calendar's
// answer instead of vanishing from it.
func TestTournamentCalendar_NamesAnUnreadableCompetition(t *testing.T) {
	eng, store, dir := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Date: "01-07-2026", Courts: []string{"A"}}))
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: "fine", Name: "Fine", Status: state.CompStatusSetup}))
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: "broken", Name: "Broken", Status: state.CompStatusSetup}))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "competitions", "broken", "config.md"), []byte("not front matter at all"), 0o600))

	cal, err := eng.TournamentCalendar()
	require.NoError(t, err)

	assert.Equal(t, []string{"broken"}, cal.Unreadable)
	require.Len(t, cal.Competitions, 1)
	assert.Equal(t, "fine", cal.Competitions[0].ID)
}

// A placement estimated for the expected count carries that count, so the
// page can say which number the estimate is for.
func TestTournamentCalendar_CarriesTheExpectedCount(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Date: "01-07-2026", Courts: []string{"A"}}))
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: "exp", Name: "Expected", Status: state.CompStatusSetup, Format: state.CompFormatKnockout,
		Date: "01-07-2026", StartTime: "09:00", Courts: []string{"A"}, ExpectedParticipants: 18,
	}))

	cal, err := eng.TournamentCalendar()
	require.NoError(t, err)

	require.Len(t, cal.Competitions, 1)
	assert.Equal(t, "expected", cal.Competitions[0].Placement.LengthSource)
	assert.Equal(t, 18, cal.Competitions[0].ExpectedParticipants)
}

func BenchmarkTournamentCalendar(b *testing.B) {
	dir := b.TempDir()
	store, err := state.NewStore(dir)
	require.NoError(b, err)
	eng := New(store)

	tourn := &state.Tournament{
		Name:         "Benchmark Tournament",
		Date:         "01-07-2026",
		DurationDays: 3,
		Courts:       []string{"A", "B", "C", "D"},
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:30", Length: "1h", Day: 0},
		},
	}
	require.NoError(b, store.SaveTournament(tourn))

	// Create 30 competitions with expensive formats (mixed and league with large rosters)
	for i := 0; i < 30; i++ {
		compID := fmt.Sprintf("bench-comp-%d", i)
		format := state.CompFormatMixed
		if i%2 == 1 {
			format = state.CompFormatLeague
		}
		comp := &state.Competition{
			ID:                           compID,
			Name:                         fmt.Sprintf("Competition %d", i),
			Date:                         "01-07-2026",
			StartTime:                    fmt.Sprintf("%02d:00", 9+(i%6)),
			Format:                       format,
			Courts:                       []string{"A", "B"},
			PoolSize:                     3,
			PoolWinners:                  1,
			PoolMatchDurationSeconds:     180,
			KnockoutMatchDurationSeconds: 240,
			Status:                       state.CompStatusSetup,
		}
		require.NoError(b, store.SaveCompetition(comp))
		players := make([]domain.Player, 128)
		for j := range players {
			players[j] = domain.Player{
				Name: fmt.Sprintf("Player %d-%d", i, j),
				Dojo: fmt.Sprintf("Dojo%c", rune('A'+j%5)),
			}
		}
		require.NoError(b, store.SaveParticipants(compID, players))
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		cal, err := eng.TournamentCalendar()
		if err != nil {
			b.Fatalf("TournamentCalendar failed: %v", err)
		}
		if len(cal.Competitions) != 30 {
			b.Fatalf("expected 30 competitions, got %d", len(cal.Competitions))
		}
	}
}

func TestCalendar_SaysWhetherItIsPublished(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	published := func() bool {
		t.Helper()
		cal, err := eng.TournamentCalendar()
		require.NoError(t, err)
		return cal.CalendarPublished
	}
	assert.False(t, published(), "no tournament yet")

	tourn := &state.Tournament{Name: "Tourn", Date: "01-07-2026", DurationDays: 1, Courts: []string{"A"}}
	require.NoError(t, store.SaveTournament(tourn))
	assert.False(t, published())

	tourn.CalendarPublished = true
	require.NoError(t, store.SaveTournament(tourn))
	assert.True(t, published())
}
