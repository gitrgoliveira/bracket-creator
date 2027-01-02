package engine

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	vwToday     = "05-12-2026"
	vwTomorrow  = "06-12-2026"
	vwYesterday = "04-12-2026"
)

// vwAt reads "DD-MM-YYYY" and "HH:MM" or "HH:MM:SS" as a time in time.Local,
// the server's zone the window reads now in.
func vwAt(t *testing.T, date, clock string) time.Time {
	t.Helper()
	layout := "02-01-2006 15:04"
	if len(clock) == len("15:04:05") {
		layout = "02-01-2006 15:04:05"
	}
	at, err := time.ParseInLocation(layout, date+" "+clock, time.Local)
	require.NoError(t, err)
	return at
}

func vwMatch(id, court string, status state.MatchStatus, scheduledAt string) state.MatchResult {
	return state.MatchResult{ID: id, Court: court, Status: status, ScheduledAt: scheduledAt, SideA: "A", SideAID: "a", SideB: "B", SideBID: "b"}
}

func vwBarred(m state.MatchResult) state.MatchResult {
	m.IneligibleSides = &state.IneligibleSidesAnnotation{A: "kiken"}
	return m
}

func vwComp(id, date, startTime string, matches ...state.MatchResult) ViewerWindowCompetition {
	return ViewerWindowCompetition{
		Comp:                &state.Competition{ID: id, Date: date, StartTime: startTime, Status: state.CompStatusPools},
		PoolMatches:         matches,
		PoolSlotMinutes:     10,
		KnockoutSlotMinutes: 10,
	}
}

// vwKept lists the ids the window keeps of one competition, sorted.
func vwKept(w ViewerWindowMatches, compID string) []string {
	ids := []string{}
	for id, ok := range w[compID] {
		if ok {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return ids
}

func TestViewerWindow_ThirtyMinuteEdge(t *testing.T) {
	now := vwAt(t, vwToday, "10:00")
	w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
		vwMatch("r", "A", state.MatchStatusRunning, "09:50"),
		vwMatch("w1", "A", state.MatchStatusScheduled, "10:10"),
		vwMatch("w2", "A", state.MatchStatusScheduled, "10:20"),
		vwMatch("w3", "A", state.MatchStatusScheduled, "10:25"),
		vwMatch("m29", "A", state.MatchStatusScheduled, "10:29"),
		vwMatch("m30", "A", state.MatchStatusScheduled, "10:30"),
		vwMatch("m31", "A", state.MatchStatusScheduled, "10:31"),
	)}, now)
	assert.Equal(t, []string{"m29", "m30", "r", "w1", "w2", "w3"}, vwKept(w, "c1"),
		"29 and 30 minutes are in, 31 out")

	t.Run("seconds on the clock do not move the edge", func(t *testing.T) {
		// A court-less match takes no court's count, so only the edge keeps it.
		w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
			vwMatch("m30", "", state.MatchStatusScheduled, "10:30"),
			vwMatch("m31", "", state.MatchStatusScheduled, "10:31"),
		)}, vwAt(t, vwToday, "10:00:59"))
		assert.Equal(t, []string{"m30"}, vwKept(w, "c1"))
	})

	t.Run("an overdue waiting match is in", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
			vwMatch("late", "", state.MatchStatusScheduled, "08:00"),
		)}, now)
		assert.True(t, w.Keeps("c1", "late"), "a court-less match enters by the edge alone")
	})
}

func TestViewerWindow_LateCourtKeepsRunningAndNextThree(t *testing.T) {
	now := vwAt(t, vwToday, "10:00")
	w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
		vwMatch("b0", "B", state.MatchStatusCompleted, "09:00"),
		vwMatch("b1", "B", state.MatchStatusRunning, "10:50"),
		vwMatch("b2", "B", state.MatchStatusScheduled, "11:00"),
		vwMatch("b3", "B", state.MatchStatusScheduled, "11:10"),
		vwMatch("b4", "B", state.MatchStatusScheduled, "11:20"),
		vwMatch("b5", "B", state.MatchStatusScheduled, "11:30"),
		vwMatch("b6", "B", state.MatchStatusScheduled, "11:40"),
	)}, now)
	assert.Equal(t, []string{"b0", "b1", "b2", "b3", "b4"}, vwKept(w, "c1"),
		"the running match and the next three, whatever their time; b0 is kept for the estimate")
}

func TestViewerWindow_BarredMatchIsSkipped(t *testing.T) {
	now := vwAt(t, vwToday, "10:00")
	w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
		vwBarred(vwMatch("w1", "A", state.MatchStatusScheduled, "12:00")),
		vwMatch("w2", "A", state.MatchStatusScheduled, "12:10"),
		vwMatch("w3", "A", state.MatchStatusScheduled, "12:20"),
		vwMatch("w4", "A", state.MatchStatusScheduled, "12:30"),
		vwMatch("w5", "A", state.MatchStatusScheduled, "12:40"),
	)}, now)
	assert.Equal(t, []string{"w2", "w3", "w4"}, vwKept(w, "c1"))

	t.Run("a barred match within the edge is still in", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
			vwBarred(vwMatch("w1", "A", state.MatchStatusScheduled, "10:05")),
			vwMatch("w2", "A", state.MatchStatusScheduled, "12:10"),
			vwMatch("w3", "A", state.MatchStatusScheduled, "12:20"),
			vwMatch("w4", "A", state.MatchStatusScheduled, "12:30"),
			vwMatch("w5", "A", state.MatchStatusScheduled, "12:40"),
		)}, now)
		assert.Equal(t, []string{"w1", "w2", "w3", "w4"}, vwKept(w, "c1"))
	})
}

func TestViewerWindow_TwoCompetitionsShareACourt(t *testing.T) {
	now := vwAt(t, vwToday, "10:00")
	w := ViewerWindow([]ViewerWindowCompetition{
		vwComp("c1", vwToday, "09:00",
			vwMatch("a1", "A", state.MatchStatusScheduled, "12:00"),
			vwMatch("a2", "A", state.MatchStatusScheduled, "12:10"),
			vwMatch("a3", "A", state.MatchStatusScheduled, "12:20"),
		),
		vwComp("c2", vwToday, "08:30",
			vwMatch("b1", "A", state.MatchStatusScheduled, "12:10"),
			vwMatch("b2", "A", state.MatchStatusScheduled, "12:15"),
		),
	}, now)
	// Court A's queue: a1 12:00, b1 12:10 (c2 starts earlier), a2 12:10, b2, a3.
	assert.Equal(t, []string{"a1", "a2"}, vwKept(w, "c1"))
	assert.Equal(t, []string{"b1"}, vwKept(w, "c2"))
}

func TestViewerWindow_DayKey(t *testing.T) {
	now := vwAt(t, vwToday, "10:00")

	t.Run("tomorrow's matches stay out while today holds one", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("today", vwToday, "09:00",
				vwMatch("t0", "A", state.MatchStatusCompleted, "09:00"),
				vwMatch("t1", "A", state.MatchStatusScheduled, "15:00"),
			),
			vwComp("tomorrow", vwTomorrow, "09:00",
				vwMatch("n1", "A", state.MatchStatusScheduled, "09:00"),
				vwMatch("n2", "A", state.MatchStatusScheduled, "10:10"),
			),
		}, now)
		assert.Equal(t, []string{"t0", "t1"}, vwKept(w, "today"))
		assert.Empty(t, vwKept(w, "tomorrow"), "the edge reads only today's matches, the count only the window's day")
	})

	t.Run("when today is done, tomorrow's first matches are in and today's finished ones out", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("today", vwToday, "09:00",
				vwMatch("t0", "A", state.MatchStatusCompleted, "09:00"),
			),
			vwComp("tomorrow", vwTomorrow, "09:00",
				vwMatch("n1", "A", state.MatchStatusScheduled, "09:00"),
				vwMatch("n2", "A", state.MatchStatusScheduled, "09:10"),
				vwMatch("n3", "A", state.MatchStatusScheduled, "09:20"),
				vwMatch("n4", "A", state.MatchStatusScheduled, "09:30"),
			),
		}, now)
		assert.Empty(t, vwKept(w, "today"))
		assert.Equal(t, []string{"n1", "n2", "n3"}, vwKept(w, "tomorrow"))
	})

	t.Run("a match left waiting on an earlier day does not take today's place", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("yesterday", vwYesterday, "09:00",
				vwMatch("y0", "A", state.MatchStatusCompleted, "09:00"),
				vwMatch("y1", "A", state.MatchStatusScheduled, "17:00"),
			),
			vwComp("today", vwToday, "09:00",
				vwMatch("t1", "A", state.MatchStatusScheduled, "15:00"),
			),
		}, now)
		assert.Empty(t, vwKept(w, "yesterday"))
		assert.Equal(t, []string{"t1"}, vwKept(w, "today"))
	})

	t.Run("an undated competition is always in the window's day", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("undated", "", "09:00",
				vwMatch("u0", "A", state.MatchStatusCompleted, "09:00"),
				vwMatch("u1", "A", state.MatchStatusScheduled, "15:00"),
			),
			vwComp("today", vwToday, "09:00",
				vwMatch("t1", "A", state.MatchStatusScheduled, "15:00"),
			),
		}, now)
		assert.Equal(t, []string{"u0", "u1"}, vwKept(w, "undated"))
		assert.Equal(t, []string{"t1"}, vwKept(w, "today"))
	})

	t.Run("a running match is in whatever its day", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("today", vwToday, "09:00", vwMatch("t1", "A", state.MatchStatusScheduled, "15:00")),
			vwComp("tomorrow", vwTomorrow, "09:00", vwMatch("n1", "B", state.MatchStatusRunning, "09:00")),
		}, now)
		assert.Equal(t, []string{"n1"}, vwKept(w, "tomorrow"))
	})

	t.Run("today's only waiting match barred lets tomorrow's queue through", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("today", vwToday, "09:00", vwBarred(vwMatch("t1", "A", state.MatchStatusScheduled, "15:00"))),
			vwComp("tomorrow", vwTomorrow, "09:00",
				vwMatch("n1", "A", state.MatchStatusScheduled, "09:00"),
				vwMatch("n2", "A", state.MatchStatusScheduled, "09:10"),
				vwMatch("n3", "A", state.MatchStatusScheduled, "09:20"),
				vwMatch("n4", "A", state.MatchStatusScheduled, "09:30"),
			),
		}, now)
		assert.Empty(t, vwKept(w, "today"))
		assert.Equal(t, []string{"n1", "n2", "n3"}, vwKept(w, "tomorrow"))
	})

	t.Run("a running barred match still counts its day", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("today", vwToday, "09:00", vwBarred(vwMatch("t1", "A", state.MatchStatusRunning, "10:00"))),
			vwComp("tomorrow", vwTomorrow, "09:00",
				vwMatch("n1", "A", state.MatchStatusScheduled, "09:00"),
				vwMatch("n2", "A", state.MatchStatusScheduled, "09:10"),
			),
		}, now)
		assert.Equal(t, []string{"t1"}, vwKept(w, "today"))
		assert.Empty(t, vwKept(w, "tomorrow"))
	})

	t.Run("an unresolved placeholder waiting match does not hold the day", func(t *testing.T) {
		placeholder := vwMatch("t1", "A", state.MatchStatusScheduled, "15:00")
		placeholder.SideA, placeholder.SideAID = "Winner of r1-m0", ""
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("today", vwToday, "09:00", placeholder),
			vwComp("tomorrow", vwTomorrow, "09:00",
				vwMatch("n1", "A", state.MatchStatusScheduled, "09:00"),
				vwMatch("n2", "A", state.MatchStatusScheduled, "09:10"),
				vwMatch("n3", "A", state.MatchStatusScheduled, "09:20"),
			),
		}, now)
		assert.Empty(t, vwKept(w, "today"))
		assert.Equal(t, []string{"n1", "n2", "n3"}, vwKept(w, "tomorrow"))
	})

	t.Run("when the last match of the day finishes, the pace rule still keeps its finished matches", func(t *testing.T) {
		f1 := vwMatch("f1", "A", state.MatchStatusCompleted, "09:00")
		f1.ModifiedAt = vwAt(t, vwToday, "09:11").UnixMilli()
		f2 := vwMatch("f2", "A", state.MatchStatusCompleted, "09:10")
		f2.ModifiedAt = vwAt(t, vwToday, "09:22").UnixMilli()
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("today", vwToday, "09:00", f1, f2),
		}, now)
		assert.Equal(t, []string{"f2"}, vwKept(w, "today"))
	})

	t.Run("day 1 all completed rolls over to day 2's listable waiting match", func(t *testing.T) {
		f1 := vwMatch("f1", "A", state.MatchStatusCompleted, "09:00")
		f1.ModifiedAt = vwAt(t, vwToday, "09:11").UnixMilli()
		f2 := vwMatch("f2", "A", state.MatchStatusCompleted, "09:10")
		f2.ModifiedAt = vwAt(t, vwToday, "09:22").UnixMilli()
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("day1", vwToday, "09:00", f1, f2),
			vwComp("day2", vwTomorrow, "09:00", vwMatch("n1", "A", state.MatchStatusScheduled, "09:00")),
		}, now)
		assert.Empty(t, vwKept(w, "day1"))
		assert.Equal(t, []string{"n1"}, vwKept(w, "day2"))
	})

	t.Run("a later day's draw-ready byes do not take the window from today's finished matches", func(t *testing.T) {
		f1 := vwMatch("f1", "A", state.MatchStatusCompleted, "09:00")
		f1.ModifiedAt = vwAt(t, vwToday, "09:11").UnixMilli()
		f2 := vwMatch("f2", "A", state.MatchStatusCompleted, "09:10")
		f2.ModifiedAt = vwAt(t, vwToday, "09:22").UnixMilli()
		tomorrow := vwComp("tomorrow", vwTomorrow, "09:00",
			vwMatch("bye1", "A", state.MatchStatusCompleted, "09:00"),
			vwMatch("n1", "A", state.MatchStatusScheduled, "09:10"),
		)
		tomorrow.Comp.Status = state.CompStatusDrawReady
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("today", vwToday, "09:00", f1, f2),
			tomorrow,
		}, now)
		assert.Equal(t, []string{"f2"}, vwKept(w, "today"))
		assert.Empty(t, vwKept(w, "tomorrow"))
	})

	t.Run("an earlier day's left-over waiting match does not take today's finished matches", func(t *testing.T) {
		f1 := vwMatch("f1", "A", state.MatchStatusCompleted, "09:00")
		f1.ModifiedAt = vwAt(t, vwToday, "09:11").UnixMilli()
		f2 := vwMatch("f2", "A", state.MatchStatusCompleted, "09:10")
		f2.ModifiedAt = vwAt(t, vwToday, "09:22").UnixMilli()
		w := ViewerWindow([]ViewerWindowCompetition{
			vwComp("yesterday", vwYesterday, "09:00",
				vwMatch("y0", "A", state.MatchStatusCompleted, "09:00"),
				vwMatch("y1", "A", state.MatchStatusScheduled, "17:00"),
			),
			vwComp("today", vwToday, "09:00", f1, f2),
		}, now)
		assert.Equal(t, []string{"f2"}, vwKept(w, "today"))
		assert.Empty(t, vwKept(w, "yesterday"))
	})
}

func TestViewerWindow_UntimedWaitingMatch(t *testing.T) {
	now := vwAt(t, vwToday, "10:00")
	w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
		vwMatch("u1", "A", state.MatchStatusScheduled, ""),
		vwMatch("u2", "A", state.MatchStatusScheduled, ""),
		vwMatch("u3", "A", state.MatchStatusScheduled, ""),
		vwMatch("t1", "A", state.MatchStatusScheduled, "12:00"),
	)}, now)
	assert.Equal(t, []string{"t1", "u1", "u2"}, vwKept(w, "c1"),
		"an untimed match counts in its queue place, after the timed ones")

	t.Run("never by the edge", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
			vwMatch("t1", "A", state.MatchStatusScheduled, "12:00"),
			vwMatch("t2", "A", state.MatchStatusScheduled, "12:10"),
			vwMatch("t3", "A", state.MatchStatusScheduled, "12:20"),
			vwMatch("u1", "A", state.MatchStatusScheduled, ""),
			vwMatch("u2", "", state.MatchStatusScheduled, ""),
		)}, now)
		assert.Equal(t, []string{"t1", "t2", "t3"}, vwKept(w, "c1"))
	})
}

func TestViewerWindow_HiddenDraw(t *testing.T) {
	now := vwAt(t, vwToday, "10:00")
	hidden := vwComp("hidden", vwToday, "08:00",
		vwMatch("h1", "A", state.MatchStatusScheduled, "10:05"),
		vwMatch("h2", "A", state.MatchStatusScheduled, "10:10"),
	)
	hidden.Hidden = true
	w := ViewerWindow([]ViewerWindowCompetition{
		hidden,
		vwComp("c1", vwToday, "09:00",
			vwMatch("a1", "A", state.MatchStatusScheduled, "12:00"),
			vwMatch("a2", "A", state.MatchStatusScheduled, "12:10"),
			vwMatch("a3", "A", state.MatchStatusScheduled, "12:20"),
			vwMatch("a4", "A", state.MatchStatusScheduled, "12:30"),
		),
	}, now)
	assert.Empty(t, vwKept(w, "hidden"))
	assert.Equal(t, []string{"a1", "a2", "a3"}, vwKept(w, "c1"), "a hidden draw takes no place in the count")

	t.Run("a hidden draw does not set the day", func(t *testing.T) {
		hidden := vwComp("hidden", vwToday, "08:00", vwMatch("h1", "A", state.MatchStatusScheduled, "15:00"))
		hidden.Hidden = true
		w := ViewerWindow([]ViewerWindowCompetition{
			hidden,
			vwComp("tomorrow", vwTomorrow, "09:00", vwMatch("n1", "A", state.MatchStatusScheduled, "09:00")),
		}, now)
		assert.Equal(t, []string{"n1"}, vwKept(w, "tomorrow"))
	})

	t.Run("a competition in setup holds nothing", func(t *testing.T) {
		setup := vwComp("setup", vwToday, "09:00", vwMatch("s1", "A", state.MatchStatusScheduled, "10:05"))
		setup.Comp.Status = state.CompStatusSetup
		w := ViewerWindow([]ViewerWindowCompetition{setup}, now)
		assert.Empty(t, w)
	})
}

// vwKnockout is an eight-competitor knockout with a bronze: quarterfinals
// q0-q3, semifinals s0 (fed by q0, q1) and s1 (q2, q3), the final f.
func vwKnockout(q, s [4]state.MatchStatus, final state.MatchStatus) ViewerWindowCompetition {
	bm := func(id, court string, status state.MatchStatus, at string, feeders ...string) state.BracketMatch {
		return state.BracketMatch{ID: id, Court: court, Status: status, ScheduledAt: at, Feeders: feeders}
	}
	c := vwComp("ko", vwToday, "09:00")
	c.Comp.Status = state.CompStatusKnockout
	c.Bracket = &state.Bracket{
		Rounds: [][]state.BracketMatch{
			{
				bm("q0", "A", q[0], "09:00", "", ""),
				bm("q1", "A", q[1], "09:10", "", ""),
				bm("q2", "A", q[2], "09:20", "", ""),
				bm("q3", "A", q[3], "09:30", "", ""),
			},
			{
				bm("s0", "B", s[0], "14:00", "q0", "q1"),
				bm("s1", "B", s[1], "14:10", "q2", "q3"),
			},
			{bm("f", "B", final, "15:00", "s0", "s1")},
		},
		ThirdPlaceMatch: &state.BracketMatch{ID: "bronze", Court: "B", Status: state.MatchStatusScheduled, ScheduledAt: "14:50"},
	}
	return c
}

func TestViewerWindow_BracketFeeders(t *testing.T) {
	now := vwAt(t, vwToday, "10:00")
	// Court B's own count is spent on three earlier pool matches, so a
	// bracket match there is in only as a fed match.
	fillB := vwComp("pools", vwToday, "08:00",
		vwMatch("p1", "B", state.MatchStatusScheduled, "11:00"),
		vwMatch("p2", "B", state.MatchStatusScheduled, "11:10"),
		vwMatch("p3", "B", state.MatchStatusScheduled, "11:20"),
	)
	done, sched, run := state.MatchStatusCompleted, state.MatchStatusScheduled, state.MatchStatusRunning

	t.Run("the next round of a kept match, and only it", func(t *testing.T) {
		ko := vwKnockout([4]state.MatchStatus{run, sched, done, done}, [4]state.MatchStatus{sched, sched}, sched)
		w := ViewerWindow([]ViewerWindowCompetition{fillB, ko}, now)
		// q0 running and q1 waiting are kept and feed s0; s1's feeders are
		// finished (q2 and q3 are kept only for the estimate, unstamped), and
		// the final and the bronze are further down the tree.
		assert.Equal(t, []string{"q0", "q1", "q2", "q3", "s0"}, vwKept(w, "ko"))
	})

	t.Run("a kept semifinal feeds the final and the bronze", func(t *testing.T) {
		ko := vwKnockout([4]state.MatchStatus{done, done, done, done}, [4]state.MatchStatus{run, sched}, sched)
		w := ViewerWindow([]ViewerWindowCompetition{fillB, ko}, now)
		// s1 waits behind court B's three pool matches; the quarterfinals are
		// kept only for the estimate.
		assert.Equal(t, []string{"bronze", "f", "q0", "q1", "q2", "q3", "s0"}, vwKept(w, "ko"))
	})

	t.Run("a hidden bracket match is never fed", func(t *testing.T) {
		ko := vwKnockout([4]state.MatchStatus{run, sched, done, done}, [4]state.MatchStatus{sched, sched}, sched)
		ko.Bracket.Rounds[1][0].Hidden = true
		w := ViewerWindow([]ViewerWindowCompetition{fillB, ko}, now)
		assert.False(t, w.Keeps("ko", "s0"))
	})
}

func TestViewerWindow_EmptyAndKeepsOnNil(t *testing.T) {
	assert.Empty(t, ViewerWindow(nil, time.Now()))
	var w ViewerWindowMatches
	assert.False(t, w.Keeps("c", "m"))
}

func TestNewViewerWindowCompetition_SlotsFromSlotMinutes(t *testing.T) {
	comp := &state.Competition{ID: "c1", PoolMatchDurationSeconds: 120, KnockoutMatchDurationSeconds: 300}
	c := NewViewerWindowCompetition(comp, nil, nil, nil, true)
	pool, knockout := SlotMinutes(comp, nil)
	assert.Equal(t, pool, c.PoolSlotMinutes)
	assert.Equal(t, knockout, c.KnockoutSlotMinutes)
	assert.Positive(t, c.PoolSlotMinutes)
	assert.True(t, c.Hidden)
	assert.Same(t, comp, c.Comp)
}

// paceFinishedCases is testdata/pace_finished_cases.json, which the JS test
// pace_finished_cases.test.jsx reads too.
type paceFinishedCases struct {
	Date  string `json:"date"`
	Court string `json:"court"`
	Cases []struct {
		Name         string `json:"name"`
		Now          string `json:"now"`
		Competitions []struct {
			ID          string `json:"id"`
			StartTime   string `json:"startTime"`
			SlotMinutes int    `json:"slotMinutes"`
		} `json:"competitions"`
		Matches []struct {
			ID            string            `json:"id"`
			CompetitionID string            `json:"competitionId"`
			Status        state.MatchStatus `json:"status"`
			ScheduledAt   string            `json:"scheduledAt"`
			StartedAt     *string           `json:"startedAt"`
			FinishedAt    *string           `json:"finishedAt"`
			Decision      string            `json:"decision"`
			EndedPause    bool              `json:"endedPause"`
		} `json:"matches"`
		Kept []string `json:"kept"`
	} `json:"cases"`
}

func TestViewerWindow_PaceFinishedCases(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "pace_finished_cases.json"))
	require.NoError(t, err)
	var table paceFinishedCases
	require.NoError(t, json.Unmarshal(raw, &table))
	require.NotEmpty(t, table.Cases)

	for _, tc := range table.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			comps := make([]ViewerWindowCompetition, 0, len(tc.Competitions))
			index := map[string]int{}
			for _, c := range tc.Competitions {
				index[c.ID] = len(comps)
				comps = append(comps, ViewerWindowCompetition{
					Comp:                &state.Competition{ID: c.ID, Date: table.Date, StartTime: c.StartTime, Status: state.CompStatusPools},
					PoolSlotMinutes:     c.SlotMinutes,
					KnockoutSlotMinutes: c.SlotMinutes,
				})
			}
			finished := map[string]bool{}
			for _, m := range tc.Matches {
				i, ok := index[m.CompetitionID]
				require.True(t, ok, "match %s names an unknown competition", m.ID)
				mr := vwMatch(m.ID, table.Court, m.Status, m.ScheduledAt)
				if m.FinishedAt != nil {
					mr.ModifiedAt = vwAt(t, table.Date, *m.FinishedAt).UnixMilli()
				}
				if m.StartedAt != nil {
					mr.StartedAt = vwAt(t, table.Date, *m.StartedAt).UnixMilli()
				}
				mr.Decision, mr.EndedPause = m.Decision, m.EndedPause
				if m.Status != state.MatchStatusRunning && m.Status != state.MatchStatusScheduled {
					finished[m.CompetitionID+"/"+m.ID] = true
				}
				comps[i].PoolMatches = append(comps[i].PoolMatches, mr)
			}

			w := ViewerWindow(comps, vwAt(t, table.Date, tc.Now))
			got := []string{}
			for key := range finished {
				for compID, ids := range w {
					for id := range ids {
						if compID+"/"+id == key {
							got = append(got, id)
						}
					}
				}
			}
			sort.Strings(got)
			want := append([]string{}, tc.Kept...)
			sort.Strings(want)
			assert.Equal(t, want, got)
		})
	}
}

// A court is keyed as stored (state.CourtQueues, courtQueueKey in the
// browser), so "A" and "A " are two pace groups: each keeps back to its own
// last finished match the pace estimate reads.
func TestViewerWindow_PaceGroupsKeyTheCourtAsStored(t *testing.T) {
	finished := func(id, court, plannedAt, finishedAt string) state.MatchResult {
		m := vwMatch(id, court, state.MatchStatusCompleted, plannedAt)
		m.ModifiedAt = vwAt(t, vwToday, finishedAt).UnixMilli()
		return m
	}
	comp := vwComp("c1", vwToday, "09:00",
		finished("a1", "A", "09:00", "09:12"),
		finished("a2", "A", "09:10", "09:22"),
		finished("b1", "A ", "09:20", "09:32"),
		// A waiting match gives the window its day.
		vwMatch("w1", "B", state.MatchStatusScheduled, "15:00"),
	)

	w := ViewerWindow([]ViewerWindowCompetition{comp}, vwAt(t, vwToday, "12:00"))

	assert.Equal(t, []string{"a2", "b1", "w1"}, vwKept(w, "c1"))
}

// Rule 3 counts only matches the board can list: both sides known, and the
// competition's matches called. A placeholder among a court's first waiting
// matches must not take one of the three places.
func TestViewerWindow_NextThreeCountOnlyListableMatches(t *testing.T) {
	now := vwAt(t, vwToday, "10:00")
	placeholder := vwMatch("b2", "B", state.MatchStatusScheduled, "11:00")
	placeholder.SideA, placeholder.SideAID = "Pool A-1st", ""
	w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
		vwMatch("b1", "B", state.MatchStatusRunning, "10:50"),
		placeholder,
		vwMatch("b3", "B", state.MatchStatusScheduled, "11:10"),
		vwMatch("b4", "B", state.MatchStatusScheduled, "11:20"),
		vwMatch("b5", "B", state.MatchStatusScheduled, "11:30"),
		vwMatch("b6", "B", state.MatchStatusScheduled, "11:40"),
	)}, now)
	assert.Equal(t, []string{"b1", "b2", "b3", "b4", "b5"}, vwKept(w, "c1"),
		"the placeholder match is not one of the next three; the fourth listable one is, and the placeholder stays for the estimate")

	waiting := vwComp("c2", vwToday, "09:00",
		vwMatch("d1", "D", state.MatchStatusScheduled, "11:00"))
	for name, tc := range map[string]struct {
		status  state.CompetitionStatus
		selfRun bool
		kept    bool
	}{
		"setup":                  {state.CompStatusSetup, false, false},
		"draw-ready, officiated": {state.CompStatusDrawReady, false, false},
		"draw-ready, self-run":   {state.CompStatusDrawReady, true, true},
		"under way":              {state.CompStatusPools, false, true},
	} {
		t.Run(name, func(t *testing.T) {
			c := waiting
			comp := *waiting.Comp
			comp.Status = tc.status
			c.Comp, c.SelfRun = &comp, tc.selfRun
			got := vwKept(ViewerWindow([]ViewerWindowCompetition{c}, now), "c2")
			if tc.kept {
				assert.Equal(t, []string{"d1"}, got)
			} else {
				assert.Empty(t, got)
			}
		})
	}
}

// vwPlaceholder is a waiting match on court whose Aka side is still to come.
func vwPlaceholder(id, court, scheduledAt string) state.MatchResult {
	m := vwMatch(id, court, state.MatchStatusScheduled, scheduledAt)
	m.SideA, m.SideAID = "Winner of r1-m0", ""
	return m
}

// The estimate walks a court's waiting matches in queue order, each starting
// no sooner than the one before it ends, so a match the board cannot list but
// that comes before one it does is kept too (rule 3).
func TestViewerWindow_KeepsTheMatchesSteppedOverForTheEstimate(t *testing.T) {
	now := vwAt(t, vwToday, "10:00")

	t.Run("every timed one before the third listed match, and none after it", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
			vwPlaceholder("p1", "A", "11:00"),
			vwPlaceholder("p2", "A", "11:10"),
			vwMatch("w1", "A", state.MatchStatusScheduled, "11:20"),
			vwPlaceholder("p3", "A", "11:30"),
			vwMatch("w2", "A", state.MatchStatusScheduled, "11:40"),
			vwMatch("w3", "A", state.MatchStatusScheduled, "11:50"),
			vwPlaceholder("p4", "A", "12:00"),
			vwMatch("w4", "A", state.MatchStatusScheduled, "12:10"),
		)}, now)
		assert.Equal(t, []string{"p1", "p2", "p3", "w1", "w2", "w3"}, vwKept(w, "c1"))
	})

	t.Run("one after the last listed match moves nothing the home shows", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
			vwMatch("w1", "A", state.MatchStatusScheduled, "11:00"),
			vwPlaceholder("p1", "A", "11:10"),
		)}, now)
		assert.Equal(t, []string{"w1"}, vwKept(w, "c1"))
	})

	t.Run("a barred or an untimed one takes no time on the court", func(t *testing.T) {
		w := ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00",
			vwBarred(vwPlaceholder("barred", "A", "11:00")),
			vwMatch("w1", "A", state.MatchStatusScheduled, "11:10"),
			vwPlaceholder("untimed", "A", ""),
			vwMatch("w2", "A", state.MatchStatusScheduled, ""),
		)}, now)
		assert.Equal(t, []string{"w1", "w2"}, vwKept(w, "c1"))
	})

	t.Run("one of a competition whose matches are not called yet", func(t *testing.T) {
		ready := vwComp("ready", vwToday, "09:00", vwMatch("d1", "A", state.MatchStatusScheduled, "11:00"))
		ready.Comp.Status = state.CompStatusDrawReady
		w := ViewerWindow([]ViewerWindowCompetition{
			ready,
			vwComp("c1", vwToday, "09:00", vwMatch("w1", "A", state.MatchStatusScheduled, "11:10")),
		}, now)
		assert.Equal(t, []string{"d1"}, vwKept(w, "ready"))
		assert.Equal(t, []string{"w1"}, vwKept(w, "c1"))
	})

	t.Run("a stepped over match brings in no next round of its own", func(t *testing.T) {
		done, sched := state.MatchStatusCompleted, state.MatchStatusScheduled
		ko := vwKnockout([4]state.MatchStatus{done, done, done, done}, [4]state.MatchStatus{sched, sched}, sched)
		w := ViewerWindow([]ViewerWindowCompetition{
			ko,
			vwComp("pools", vwToday, "08:00", vwMatch("w1", "B", state.MatchStatusScheduled, "14:20")),
		}, now)
		assert.True(t, w.Keeps("ko", "s0"))
		assert.True(t, w.Keeps("ko", "s1"))
		assert.False(t, w.Keeps("ko", "f"), "only a match the home can show brings in the round after it")
		assert.False(t, w.Keeps("ko", "bronze"))
	})
}

// Rule 5's two reasons to keep more than the last finish the pace reads, with
// the exact cut: a kiken, fusenpai or fusensho recorded with no bout never
// ends the walk back, and a match that ended a pause is always kept.
func TestViewerWindow_FinishedMatchesThatSayWhetherThePauseIsOver(t *testing.T) {
	finished := func(id, plannedAt, finishedAt string, with ...func(*state.MatchResult)) state.MatchResult {
		m := vwMatch(id, "A", state.MatchStatusCompleted, plannedAt)
		m.ModifiedAt = vwAt(t, vwToday, finishedAt).UnixMilli()
		for _, f := range with {
			f(&m)
		}
		return m
	}
	decided := func(d domain.Decision) func(*state.MatchResult) {
		return func(m *state.MatchResult) { m.Decision = string(d) }
	}
	started := func(m *state.MatchResult) { m.StartedAt = vwAt(t, vwToday, "11:55").UnixMilli() }
	endedPause := func(m *state.MatchResult) { started(m); m.EndedPause = true }
	keptOf := func(matches ...state.MatchResult) []string {
		matches = append(matches, vwMatch("w1", "A", state.MatchStatusScheduled, "15:00"))
		return vwKept(ViewerWindow([]ViewerWindowCompetition{vwComp("c1", vwToday, "09:00", matches...)}, vwAt(t, vwToday, "13:00")), "c1")
	}

	for _, d := range []domain.Decision{
		domain.DecisionKiken, domain.DecisionKikenVoluntary, domain.DecisionKikenInjury, domain.DecisionFusenpai, domain.DecisionFusensho,
	} {
		t.Run(string(d)+" never started: the walk goes on to the last bout", func(t *testing.T) {
			assert.Equal(t, []string{"f2", "f3", "f4", "w1"}, keptOf(
				finished("f1", "11:30", "11:41"),
				finished("f2", "11:40", "11:52"),
				finished("f3", "11:50", "12:10", decided(d)),
				finished("f4", "12:00", "12:11", decided(d)),
			))
		})
		t.Run(string(d)+" of a started match ends the walk", func(t *testing.T) {
			assert.Equal(t, []string{"f2", "w1"}, keptOf(
				finished("f1", "11:30", "11:41"),
				finished("f2", "11:40", "12:00", started, decided(d)),
			))
		})
	}

	t.Run("a bout entered without a start ends the walk", func(t *testing.T) {
		assert.Equal(t, []string{"f2", "w1"}, keptOf(
			finished("f1", "11:30", "11:41"),
			finished("f2", "11:40", "11:52", decided(domain.DecisionFought)),
		))
	})

	t.Run("a match that ended a pause is kept however many finished after it", func(t *testing.T) {
		assert.Equal(t, []string{"f1", "f4", "w1"}, keptOf(
			finished("f0", "11:20", "11:31"),
			finished("f1", "11:30", "12:05", endedPause),
			finished("f2", "12:00", "12:15"),
			finished("f3", "12:10", "12:25"),
			finished("f4", "12:20", "12:35"),
		))
	})

	t.Run("a knockout match is judged the same way", func(t *testing.T) {
		done, sched := state.MatchStatusCompleted, state.MatchStatusScheduled
		ko := vwKnockout([4]state.MatchStatus{done, done, done, done}, [4]state.MatchStatus{sched, sched}, sched)
		q := ko.Bracket.Rounds[0]
		for i, at := range []string{"09:40", "09:50", "10:00", "10:10"} {
			q[i].ModifiedAt = vwAt(t, vwToday, at).UnixMilli()
		}
		q[0].EndedPause, q[0].StartedAt = true, q[0].ModifiedAt
		q[3].Decision = string(domain.DecisionFusensho)
		w := ViewerWindow([]ViewerWindowCompetition{
			ko,
			vwComp("pools", vwToday, "08:00", vwMatch("w1", "A", state.MatchStatusScheduled, "14:00")),
		}, vwAt(t, vwToday, "10:30"))
		assert.True(t, w.Keeps("ko", "q0"), "it ended a pause")
		assert.False(t, w.Keeps("ko", "q1"))
		assert.True(t, w.Keeps("ko", "q2"), "the last bout")
		assert.True(t, w.Keeps("ko", "q3"))
	})
}

// competitionUnderWayCases is testdata/competition_under_way_cases.json, which
// the JS test competition_under_way_cases.test.jsx reads too.
type competitionUnderWayCases struct {
	Cases []struct {
		Name           string                  `json:"name"`
		Status         state.CompetitionStatus `json:"status"`
		TournamentMode string                  `json:"tournamentMode"`
		UnderWay       bool                    `json:"underWay"`
	} `json:"cases"`
}

func TestViewerWindow_CompetitionUnderWayCases(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "competition_under_way_cases.json"))
	require.NoError(t, err)
	var table competitionUnderWayCases
	require.NoError(t, json.Unmarshal(raw, &table))
	require.NotEmpty(t, table.Cases)

	for _, tc := range table.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			c := ViewerWindowCompetition{
				Comp:    &state.Competition{Status: tc.Status},
				SelfRun: tc.TournamentMode == "self-run",
			}
			assert.Equal(t, tc.UnderWay, c.matchesCalled())
		})
	}
}
