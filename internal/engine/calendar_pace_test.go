package engine

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// calendarPaceMatch is one input match of testdata/calendar_pace_rows.json, its
// stamps written HH:MM.
type calendarPaceMatch struct {
	ID          string            `json:"id"`
	SideA       string            `json:"sideA"`
	SideB       string            `json:"sideB"`
	Court       string            `json:"court"`
	Status      state.MatchStatus `json:"status"`
	ScheduledAt string            `json:"scheduledAt"`
	ModifiedAt  string            `json:"modifiedAt"`
	StartedAt   string            `json:"startedAt"`
	EndedPause  bool              `json:"endedPause"`
	Decision    string            `json:"decision"`
	Barred      bool              `json:"barred"`
}

// calendarPaceCases is testdata/calendar_pace_rows.json, which the browser test
// of the expected finishes reads too.
type calendarPaceCases struct {
	Date  string `json:"date"`
	Cases []struct {
		Name         string `json:"name"`
		Now          string `json:"now"`
		Competitions []struct {
			ID                  string                  `json:"id"`
			Date                string                  `json:"date"`
			StartTime           string                  `json:"startTime"`
			Status              state.CompetitionStatus `json:"status"`
			Hidden              bool                    `json:"hidden"`
			SlotMinutes         int                     `json:"slotMinutes"`
			KnockoutSlotMinutes int                     `json:"knockoutSlotMinutes"`
			PoolMatches         []calendarPaceMatch     `json:"poolMatches"`
			Bracket             *struct {
				Preview         bool                  `json:"preview"`
				Rounds          [][]calendarPaceMatch `json:"rounds"`
				ThirdPlaceMatch *calendarPaceMatch    `json:"thirdPlaceMatch"`
			} `json:"bracket"`
		} `json:"competitions"`
		Rows []map[string]any `json:"rows"`
	} `json:"cases"`
}

func TestNewCalendarPace_SharedCases(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "calendar_pace_rows.json"))
	require.NoError(t, err)
	var table calendarPaceCases
	require.NoError(t, json.Unmarshal(raw, &table))
	require.NotEmpty(t, table.Cases)

	stamp := func(t *testing.T, clock string) int64 {
		if clock == "" {
			return 0
		}
		return vwAt(t, table.Date, clock).UnixMilli()
	}
	barred := func(m calendarPaceMatch) *state.IneligibleSidesAnnotation {
		if !m.Barred {
			return nil
		}
		return &state.IneligibleSidesAnnotation{A: "kiken"}
	}
	bracketMatch := func(t *testing.T, m calendarPaceMatch) state.BracketMatch {
		return state.BracketMatch{
			ID: m.ID, SideA: m.SideA, SideB: m.SideB, Court: m.Court, Status: m.Status, ScheduledAt: m.ScheduledAt,
			ModifiedAt: stamp(t, m.ModifiedAt), StartedAt: stamp(t, m.StartedAt),
			EndedPause: m.EndedPause, Decision: m.Decision, IneligibleSides: barred(m),
		}
	}

	seen := map[string]bool{}
	for _, tc := range table.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			var comps []ViewerWindowCompetition
			for _, c := range tc.Competitions {
				comp := ViewerWindowCompetition{
					Comp:                &state.Competition{ID: c.ID, Date: c.Date, StartTime: c.StartTime, Status: c.Status},
					Hidden:              c.Hidden,
					PoolSlotMinutes:     c.SlotMinutes,
					KnockoutSlotMinutes: c.KnockoutSlotMinutes,
				}
				for _, m := range c.PoolMatches {
					comp.PoolMatches = append(comp.PoolMatches, state.MatchResult{
						ID: m.ID, SideA: m.SideA, SideB: m.SideB, Court: m.Court, Status: m.Status, ScheduledAt: m.ScheduledAt,
						ModifiedAt: stamp(t, m.ModifiedAt), StartedAt: stamp(t, m.StartedAt),
						EndedPause: m.EndedPause, Decision: m.Decision, IneligibleSides: barred(m),
					})
				}
				if c.Bracket != nil {
					comp.Bracket = &state.Bracket{Preview: c.Bracket.Preview}
					for _, round := range c.Bracket.Rounds {
						var matches []state.BracketMatch
						for _, m := range round {
							matches = append(matches, bracketMatch(t, m))
						}
						comp.Bracket.Rounds = append(comp.Bracket.Rounds, matches)
					}
					if c.Bracket.ThirdPlaceMatch != nil {
						bronze := bracketMatch(t, *c.Bracket.ThirdPlaceMatch)
						comp.Bracket.ThirdPlaceMatch = &bronze
					}
				}
				comps = append(comps, comp)
			}

			want := make([]any, 0, len(tc.Rows))
			for _, row := range tc.Rows {
				for key, value := range row {
					seen[key] = true
					if key == "modifiedAt" || key == "startedAt" {
						row[key] = float64(stamp(t, value.(string)))
					}
				}
				want = append(want, row)
			}

			// Compared as sent, so a key the file does not name (a match id, a
			// side) fails here.
			sent, err := json.Marshal(NewCalendarPace(comps, vwAt(t, table.Date, tc.Now)))
			require.NoError(t, err)
			var got map[string]any
			require.NoError(t, json.Unmarshal(sent, &got))
			assert.Equal(t, map[string]any{"date": table.Date, "rows": want}, got)
		})
	}

	for _, key := range []string{
		"competitionId", "competitionStartTime", "drawIndex", "court", "scheduledAt", "status", "barred",
		"slotMinutes", "modifiedAt", "startedAt", "endedPause", "noBout", "preview",
	} {
		assert.True(t, seen[key], "no row of the file carries %q, so nothing pins it", key)
	}
}

// The viewer window moves on to the next day once today is played out; the
// calendars' rows stay on the server's today.
func TestNewCalendarPace_DayIsTheServersToday(t *testing.T) {
	comps := []ViewerWindowCompetition{vwComp("c1", vwTomorrow, "09:00",
		vwMatch("w1", "A", state.MatchStatusScheduled, "09:00"))}
	now := vwAt(t, vwToday, "23:59:59")
	require.True(t, ViewerWindow(comps, now).Keeps("c1", "w1"), "the window has moved to tomorrow")

	pace := NewCalendarPace(comps, now)
	assert.Equal(t, vwToday, pace.Date)
	assert.Empty(t, pace.Rows)

	pace = NewCalendarPace(comps, vwAt(t, vwTomorrow, "00:00"))
	assert.Equal(t, vwTomorrow, pace.Date)
	assert.Len(t, pace.Rows, 1)
}

// A match is left out as a bye only when nothing at all says it was played.
func TestNewCalendarPace_AFinishedMatchThatWasStartedIsKept(t *testing.T) {
	m := vwMatch("f1", "A", state.MatchStatusCompleted, "09:00")
	m.StartedAt = vwAt(t, vwToday, "09:02").UnixMilli()
	pace := NewCalendarPace([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00", m)}, vwAt(t, vwToday, "10:00"))
	require.Len(t, pace.Rows, 1)
	assert.Equal(t, m.StartedAt, pace.Rows[0].StartedAt)
}

func TestCalendarResults_PaceIsOptional(t *testing.T) {
	pace := NewCalendarPace(nil, vwAt(t, vwToday, "10:00"))
	for name, results := range map[string][2]any{
		"organiser": {TournamentCalendarResult{}, TournamentCalendarResult{Pace: pace}},
		"public":    {PublicCalendarResult{}, PublicCalendarResult{Pace: pace}},
	} {
		without, err := json.Marshal(results[0])
		require.NoError(t, err)
		assert.NotContains(t, string(without), `"pace"`, name)
		with, err := json.Marshal(results[1])
		require.NoError(t, err)
		assert.Contains(t, string(with), `"pace":{"date":"05-12-2026","rows":[]}`, name)
	}
}
