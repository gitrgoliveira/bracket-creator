package engine

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type calendarRuleCasesFile struct {
	About         string                  `json:"about"`
	DayBreaks     []dayBreaksTestCase     `json:"dayBreaks"`
	ShiaijoPauses []shiaijoPausesTestCase `json:"shiaijoPauses"`
	CourtStops    []courtStopsTestCase    `json:"courtStops"`
	PastMidnight  []pastMidnightTestCase  `json:"pastMidnight"`
	Overlaps      []overlapsTestCase      `json:"overlaps"`
}

type dayBreaksTestCase struct {
	Name     string        `json:"name"`
	Days     []string      `json:"days"`
	Date     string        `json:"date"`
	Pauses   []state.Pause `json:"pauses"`
	Expected []struct {
		Name  string `json:"name"`
		Start string `json:"start"`
		End   string `json:"end"`
	} `json:"expected"`
}

// shiaijoPausesTestCase is one tournament's shiaijo and pauses, with the
// shiaijo each pause holds (holds, in pause order), and where the day's clock
// takes a time on one shiaijo (skip) and on a group of them (firstOpen).
type shiaijoPausesTestCase struct {
	Name   string        `json:"name"`
	Courts []string      `json:"courts"`
	Pauses []state.Pause `json:"pauses"`
	Holds  [][]string    `json:"holds"`
	Skip   []struct {
		Court    string `json:"court"`
		At       string `json:"at"`
		Expected string `json:"expected"`
	} `json:"skip"`
	FirstOpen []struct {
		Courts   []string `json:"courts"`
		At       string   `json:"at"`
		Expected string   `json:"expected"`
	} `json:"firstOpen"`
}

// courtStopsTestCase is one tournament and, for each shiaijo asked about, when
// it stands still on the day dated Date: pauses that overlap or touch are one
// stop. The names are the browser's alone (tournamentStops).
type courtStopsTestCase struct {
	Name       string           `json:"name"`
	Tournament state.Tournament `json:"tournament"`
	Date       string           `json:"date"`
	Stops      []struct {
		Court    string `json:"court"`
		Expected []struct {
			Start string `json:"start"`
			End   string `json:"end"`
		} `json:"expected"`
	} `json:"stops"`
}

type pastMidnightTestCase struct {
	Name     string `json:"name"`
	EndMins  int    `json:"endMins"`
	Expected bool   `json:"expected"`
}

type overlapsTestCase struct {
	Name     string            `json:"name"`
	A        state.CourtWindow `json:"a"`
	B        state.CourtWindow `json:"b"`
	Expected bool              `json:"expected"`
}

func loadCalendarRuleCases(t *testing.T) calendarRuleCasesFile {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "calendar_rule_cases.json"))
	require.NoError(t, err)
	var cf calendarRuleCasesFile
	require.NoError(t, json.Unmarshal(data, &cf))
	return cf
}

func TestCalendarRules_DayBreaks(t *testing.T) {
	cf := loadCalendarRuleCases(t)
	refMidnight := time.Date(0, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, tc := range cf.DayBreaks {
		t.Run(tc.Name, func(t *testing.T) {
			firstDate := ""
			if len(tc.Days) > 0 {
				firstDate = tc.Days[0]
			}
			tourn := state.Tournament{
				Date:         firstDate,
				DurationDays: len(tc.Days),
				Pauses:       tc.Pauses,
			}
			windows := dayBreaks(&tourn, tc.Date)
			require.Len(t, windows, len(tc.Expected))
			for i, exp := range tc.Expected {
				startMins := int(windows[i].start.Sub(refMidnight).Minutes())
				endMins := int(windows[i].end.Sub(refMidnight).Minutes())
				assert.Equal(t, exp.Start, state.FormatClockHHMM(startMins))
				assert.Equal(t, exp.End, state.FormatClockHHMM(endMins))
			}
		})
	}
}

// The shiaijo a pause holds (Tournament.PauseHolds) and the day's clock built on
// it, against the cases the browser's pauseCourts, skipBreaks, firstOpen and
// snapStart are pinned to.
func TestCalendarRules_ShiaijoPauses(t *testing.T) {
	cf := loadCalendarRuleCases(t)
	require.NotEmpty(t, cf.ShiaijoPauses)
	for _, tc := range cf.ShiaijoPauses {
		t.Run(tc.Name, func(t *testing.T) {
			tourn := &state.Tournament{DurationDays: 1, Courts: tc.Courts, Pauses: tc.Pauses}
			require.Len(t, tc.Holds, len(tc.Pauses))
			for i, p := range tc.Pauses {
				held := []string{}
				for _, court := range tc.Courts {
					if tourn.PauseHolds(p, court) {
						held = append(held, court)
					}
				}
				assert.Equal(t, tc.Holds[i], held, "pause %q", p.Name)
			}
			clock := newDayClock(&state.Competition{Courts: tc.Courts, StartTime: "09:00"}, tourn)
			for _, sk := range tc.Skip {
				assert.Equal(t, sk.Expected, clock.skip(sk.Court, parseClockHHMM(sk.At)).Format(scheduleClockLayout),
					"skip %s at %s", sk.Court, sk.At)
			}
			for _, fo := range tc.FirstOpen {
				assert.Equal(t, fo.Expected, clock.firstOpen(fo.Courts, parseClockHHMM(fo.At)).Format(scheduleClockLayout),
					"firstOpen %v at %s", fo.Courts, fo.At)
			}
		})
	}
}

// The stops the browser's tournamentStops lists, against the day's clock: a
// time inside a stop moves to its end, and every other minute of the day, the
// one before a stop included, stays where it is.
func TestCalendarRules_CourtStops(t *testing.T) {
	cf := loadCalendarRuleCases(t)
	require.NotEmpty(t, cf.CourtStops)
	for _, tc := range cf.CourtStops {
		t.Run(tc.Name, func(t *testing.T) {
			clock := newDayClock(&state.Competition{Date: tc.Date, StartTime: "09:00"}, &tc.Tournament)
			midnight := parseClockHHMM("00:00")
			require.NotEmpty(t, tc.Stops)
			for _, row := range tc.Stops {
				for at := 0; at < 24*60; at++ {
					clockAt := state.FormatClockHHMM(at)
					want := clockAt
					for _, stop := range row.Expected {
						// "HH:MM" compares as text, "24:30" included.
						if stop.Start <= clockAt && clockAt < stop.End {
							want = stop.End
						}
					}
					open := clock.skip(row.Court, midnight.Add(time.Duration(at)*time.Minute))
					got := state.FormatClockHHMM(int(open.Sub(midnight).Minutes()))
					require.Equal(t, want, got, "shiaijo %s at %s", row.Court, clockAt)
				}
			}
		})
	}
}

func TestCalendarRules_PastMidnight(t *testing.T) {
	cf := loadCalendarRuleCases(t)
	for _, tc := range cf.PastMidnight {
		t.Run(tc.Name, func(t *testing.T) {
			actual := pastMidnight(tc.EndMins)
			assert.Equal(t, tc.Expected, actual)
		})
	}
}

func TestCalendarRules_Overlaps(t *testing.T) {
	cf := loadCalendarRuleCases(t)
	for _, tc := range cf.Overlaps {
		t.Run(tc.Name, func(t *testing.T) {
			actual := Overlaps(tc.A, tc.B)
			assert.Equal(t, tc.Expected, actual)
		})
	}
}
