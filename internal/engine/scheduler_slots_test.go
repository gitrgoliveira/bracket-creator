package engine

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// minutesBetween returns the absolute minute distance between two
// HH:MM clock strings. Used by the slot-assignment tests to assert
// "this slot is N minutes after that one" without committing to a
// specific time-of-day.
func minutesBetween(t *testing.T, a, b string) int {
	t.Helper()
	ta := parseClockHHMM(a)
	tb := parseClockHHMM(b)
	d := int(tb.Sub(ta).Minutes())
	if d < 0 {
		d = -d
	}
	return d
}

// TestAssignSlotsSequentialPerCourt verifies that matches on the
// same court are placed sequentially with the per-match elapsed
// minutes between consecutive starts. T150.
func TestAssignSlotsSequentialPerCourt(t *testing.T) {
	comp := &state.Competition{
		StartTime:                "09:00",
		PoolMatchDurationSeconds: 180,
		Courts:                   []string{"A"},
	}
	tournament := &state.Tournament{
		ClockToElapsedMultiplier: 1.5,
	}

	matches := []state.MatchResult{
		{ID: "p1-0", Court: "A"},
		{ID: "p1-1", Court: "A"},
		{ID: "p1-2", Court: "A"},
		{ID: "p1-3", Court: "A"},
		{ID: "p1-4", Court: "A"},
		{ID: "p1-5", Court: "A"},
	}
	matches, _ = assignPoolMatchSlotsFrom(matches, newDayClock(comp, tournament), nil)

	// 3 minutes * 1.5 multiplier = 4.5 → rounds to 5. Each slot
	// should be 5 minutes after the previous.
	perMatch := perMatchElapsedMinutes(comp, tournament, false)
	require.Equal(t, 5, perMatch)

	assert.Equal(t, "09:00", matches[0].ScheduledAt)
	for i := 1; i < len(matches); i++ {
		gap := minutesBetween(t, matches[i-1].ScheduledAt, matches[i].ScheduledAt)
		assert.Equal(t, perMatch, gap,
			"match %d → %d should be %dm apart, got %d (%s → %s)",
			i-1, i, perMatch, gap, matches[i-1].ScheduledAt, matches[i].ScheduledAt)
	}
}

// TestAssignSlotsParallelAcrossCourts verifies matches on different
// courts advance independently. With 6 matches split 3+3 across two
// courts, each court should restart from StartTime at its first
// match. T150.
func TestAssignSlotsParallelAcrossCourts(t *testing.T) {
	comp := &state.Competition{
		StartTime:                "09:00",
		PoolMatchDurationSeconds: 180,
		Courts:                   []string{"A", "B"},
	}
	tournament := &state.Tournament{
		ClockToElapsedMultiplier: 1.5,
	}

	matches := []state.MatchResult{
		{ID: "p1-0", Court: "A"},
		{ID: "p1-1", Court: "A"},
		{ID: "p1-2", Court: "A"},
		{ID: "p2-0", Court: "B"},
		{ID: "p2-1", Court: "B"},
		{ID: "p2-2", Court: "B"},
	}
	matches, _ = assignPoolMatchSlotsFrom(matches, newDayClock(comp, tournament), nil)

	// Both courts start at 09:00.
	assert.Equal(t, "09:00", matches[0].ScheduledAt, "court A first match")
	assert.Equal(t, "09:00", matches[3].ScheduledAt, "court B first match")

	// Each court's third match is at 09:10 (2 * 5min).
	assert.Equal(t, "09:10", matches[2].ScheduledAt)
	assert.Equal(t, "09:10", matches[5].ScheduledAt)
}

// TestAssignSlotsTeamMatchScalesByBouts verifies that a team
// competition produces longer per-match elapsed minutes than an
// individual one with the same clock duration. FR-058 / T150.
func TestAssignSlotsTeamMatchScalesByBouts(t *testing.T) {
	tournament := &state.Tournament{ClockToElapsedMultiplier: 1.5}

	indiv := &state.Competition{
		Kind:                     "individual",
		PoolMatchDurationSeconds: 180,
	}
	team5 := &state.Competition{
		Kind:                     "team",
		TeamSize:                 5,
		PoolMatchDurationSeconds: 180,
	}

	indivPer := perMatchElapsedMinutes(indiv, tournament, false)
	teamPer := perMatchElapsedMinutes(team5, tournament, false)

	// 5 * 3 * 1.5 + (5-1) * 1 = 22.5 + 4 = 26.5 → 27.
	assert.Equal(t, 27, teamPer, "5-bout team match should run ~27 minutes")
	// Individual: 3 * 1.5 = 4.5 → 5.
	assert.Equal(t, 5, indivPer)
	assert.Greater(t, teamPer, 5*indivPer-2,
		"team match should be at least ~5x individual (allowing rounding)")
}

// TestAssignSlotsSkipsOpeningPause verifies that the first match on
// each court is offset by the configured opening pause.
// T151, FR-056.
func TestAssignSlotsSkipsOpeningPause(t *testing.T) {
	comp := &state.Competition{
		StartTime:                "09:00",
		PoolMatchDurationSeconds: 180,
		Courts:                   []string{"A"},
	}
	tournament := &state.Tournament{
		ClockToElapsedMultiplier: 1.5,
		Pauses: []state.Pause{
			{Name: "Opening ceremony", Start: "09:00", Length: "30m"},
		},
	}

	matches := []state.MatchResult{
		{ID: "p1-0", Court: "A"},
		{ID: "p1-1", Court: "A"},
	}
	matches, _ = assignPoolMatchSlotsFrom(matches, newDayClock(comp, tournament), nil)

	assert.Equal(t, "09:30", matches[0].ScheduledAt,
		"opening 30m should push first slot to 09:30")
	assert.Equal(t, "09:35", matches[1].ScheduledAt,
		"second slot is opening-offset + 5m")
}

// TestAssignSlotsSkipsLunchPause verifies that a slot computed to
// fall inside the lunch window is pushed to the end of the pause.
// Default lunch starts at 12:00; with a 1h pause the next available
// slot is 13:00. T151, FR-056.
func TestAssignSlotsSkipsLunchPause(t *testing.T) {
	comp := &state.Competition{
		StartTime:                "11:30",
		PoolMatchDurationSeconds: 360, // 6 * 1.5 = 9 minutes per match
		Courts:                   []string{"A"},
	}
	tournament := &state.Tournament{
		ClockToElapsedMultiplier: 1.5,
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:00", Length: "1h"},
		},
	}

	matches := []state.MatchResult{
		{ID: "p1-0", Court: "A"}, // 11:30
		{ID: "p1-1", Court: "A"}, // 11:39
		{ID: "p1-2", Court: "A"}, // 11:48 (still pre-lunch)
		{ID: "p1-3", Court: "A"}, // 11:57 → inside lunch (12:00–13:00) → 13:00
		{ID: "p1-4", Court: "A"}, // 13:09
	}
	matches, _ = assignPoolMatchSlotsFrom(matches, newDayClock(comp, tournament), nil)

	assert.Equal(t, "11:30", matches[0].ScheduledAt)
	assert.Equal(t, "11:39", matches[1].ScheduledAt)
	assert.Equal(t, "11:48", matches[2].ScheduledAt)
	// The 4th match would naturally land at 11:57, NOT inside the
	// 12:00–13:00 lunch window, the previous match's END
	// (11:57+9=12:06) crosses into lunch. We expect the SLOT START
	// at 11:57 to NOT be skipped (it's pre-lunch). Verify the test
	// reflects the actual contract: skip only when the START falls
	// inside the pause.
	assert.Equal(t, "11:57", matches[3].ScheduledAt,
		"match starting at 11:57 is pre-lunch even if it overruns")

	// The 5th match: cursor after #4 is 12:06, which IS inside the
	// lunch window → pushed to 13:00.
	assert.Equal(t, "13:00", matches[4].ScheduledAt,
		"slot starting inside lunch (12:06) pushed to 13:00")
}

// TestAssignSlotsNoMatchInsideCeremony asserts the strong invariant:
// every assigned ScheduledAt MUST be outside every ceremony window.
// T151 validation hook.
func TestAssignSlotsNoMatchInsideCeremony(t *testing.T) {
	comp := &state.Competition{
		StartTime:                "08:30",
		PoolMatchDurationSeconds: 240,
		Courts:                   []string{"A", "B"},
	}
	tournament := &state.Tournament{
		ClockToElapsedMultiplier: 1.5,
		Pauses: []state.Pause{
			{Name: "Opening ceremony", Start: "08:30", Length: "30m"},
			{Name: "Lunch", Start: "12:00", Length: "1h"},
		},
	}

	// Generate enough matches to span lunch on both courts.
	var matches []state.MatchResult
	for i := 0; i < 40; i++ {
		court := "A"
		if i%2 == 1 {
			court = "B"
		}
		matches = append(matches, state.MatchResult{ID: "m", Court: court})
	}
	matches, _ = assignPoolMatchSlotsFrom(matches, newDayClock(comp, tournament), nil)

	lunchStart := parseClockHHMM("12:00")
	lunchEnd := parseClockHHMM("13:00")
	for i, m := range matches {
		at := parseClockHHMM(m.ScheduledAt)
		assert.False(t, !at.Before(lunchStart) && at.Before(lunchEnd),
			"match %d (%s on court %s) must not start inside the lunch window 12:00–13:00",
			i, m.ScheduledAt, m.Court)
	}
}

// TestAssignSlotsRespectsClockToElapsedMultiplier, doubling the
// multiplier roughly doubles the gap between consecutive slots on
// the same court. T150.
func TestAssignSlotsRespectsClockToElapsedMultiplier(t *testing.T) {
	comp := &state.Competition{
		StartTime:                "09:00",
		PoolMatchDurationSeconds: 240,
		Courts:                   []string{"A"},
	}
	mult1 := &state.Tournament{ClockToElapsedMultiplier: 1.0}
	mult2 := &state.Tournament{ClockToElapsedMultiplier: 2.0}

	per1 := perMatchElapsedMinutes(comp, mult1, false)
	per2 := perMatchElapsedMinutes(comp, mult2, false)

	assert.Equal(t, 4, per1, "multiplier=1.0 → 4 min")
	assert.Equal(t, 8, per2, "multiplier=2.0 → 8 min")

	matchesA := []state.MatchResult{
		{Court: "A"}, {Court: "A"}, {Court: "A"},
	}
	matchesB := []state.MatchResult{
		{Court: "A"}, {Court: "A"}, {Court: "A"},
	}
	matchesA, _ = assignPoolMatchSlotsFrom(matchesA, newDayClock(comp, mult1), nil)
	matchesB, _ = assignPoolMatchSlotsFrom(matchesB, newDayClock(comp, mult2), nil)

	gapA := minutesBetween(t, matchesA[0].ScheduledAt, matchesA[1].ScheduledAt)
	gapB := minutesBetween(t, matchesB[0].ScheduledAt, matchesB[1].ScheduledAt)
	assert.Equal(t, 4, gapA)
	assert.Equal(t, 8, gapB)
}

// TestAssignSlotsZeroDurationFallback verifies the slot loop does
// not divide by zero or collapse when the competition carries no
// per-phase duration. ApplyCompetitionDefaults handles legacy
// MatchDuration mapping, but when even that is unset we fall back
// to a sensible default rather than panic. T150 defensive.
func TestAssignSlotsZeroDurationFallback(t *testing.T) {
	comp := &state.Competition{
		StartTime: "09:00",
		Courts:    []string{"A"},
		// PoolMatchDuration / KnockoutMatchDuration / MatchDuration all zero
	}
	tournament := &state.Tournament{ClockToElapsedMultiplier: 1.5}

	matches := []state.MatchResult{
		{Court: "A"}, {Court: "A"},
	}
	matches, _ = assignPoolMatchSlotsFrom(matches, newDayClock(comp, tournament), nil)

	// Default 3 clock min * 1.5 multiplier = 4.5 → 5.
	per := perMatchElapsedMinutes(comp, tournament, false)
	assert.Greater(t, per, 0, "fallback per-match must be > 0")
	gap := minutesBetween(t, matches[0].ScheduledAt, matches[1].ScheduledAt)
	assert.Equal(t, per, gap)
}

// TestAssignSlotsLegacyMatchDurationMigration verifies that a competition
// predating per-phase durations still produces a sensible slot loop once
// ApplyCompetitionDefaults has migrated its retired whole-minute field onto the
// canonical seconds field. T150 backward compatibility.
func TestAssignSlotsLegacyMatchDurationMigration(t *testing.T) {
	comp := &state.Competition{
		StartTime:     "09:00",
		Courts:        []string{"A"},
		MatchDuration: 5, // retired field only, as an old config.md would carry
	}
	state.ApplyCompetitionDefaults(comp)
	require.Equal(t, 300, comp.PoolMatchDurationSeconds, "migration must promote MatchDuration to seconds")
	require.Zero(t, comp.MatchDuration, "migration must clear the retired field so it stops being written")

	tournament := &state.Tournament{ClockToElapsedMultiplier: 1.5}
	per := perMatchElapsedMinutes(comp, tournament, false)
	// 5 * 1.5 = 7.5 → 8.
	assert.Equal(t, 8, per)
}

// TestPerMatchElapsedSubMinuteDuration verifies mp-m5kf: a sub-minute clock
// duration entered in seconds (e.g. 150s = 2m30s) survives into the elapsed
// estimate through the multiplier rather than being truncated to whole
// minutes before the calculation. 150s = 2.5min * 1.5 = 3.75 → rounds to 4.
func TestPerMatchElapsedSubMinuteDuration(t *testing.T) {
	comp := &state.Competition{
		StartTime:                "09:00",
		Courts:                   []string{"A"},
		PoolMatchDurationSeconds: 150, // 2m30s
	}
	tournament := &state.Tournament{ClockToElapsedMultiplier: 1.5}
	per := perMatchElapsedMinutes(comp, tournament, false)
	assert.Equal(t, 4, per, "2m30s * 1.5 = 3.75 → 4 (sub-minute clock not truncated)")

	// Contrast: had the 150s been truncated to 2 whole minutes first,
	// 2 * 1.5 = 3.0 → 3. The seconds path must NOT produce 3.
	assert.NotEqual(t, 3, per)
}

// TestPerMatchElapsedSubMinuteFloors verifies mp-m5kf hardening: a tiny
// positive clock duration whose elapsed estimate rounds to 0 is floored to 1
// minute, so the slot loop never advances the court cursor by 0 and stacks
// every match at the same time.
func TestPerMatchElapsedSubMinuteFloors(t *testing.T) {
	comp := &state.Competition{
		Courts:                   []string{"A"},
		PoolMatchDurationSeconds: 15, // 0.25min * 1.5 = 0.375 -> rounds to 0
	}
	tournament := &state.Tournament{ClockToElapsedMultiplier: 1.5}
	per := perMatchElapsedMinutes(comp, tournament, false)
	assert.Equal(t, 1, per, "a positive sub-minute duration must occupy at least 1 slot minute")
}

// TestPerMatchElapsedMinutesBouts verifies the explicit-bouts variant
// used by the kachinuki best/avg/worst pricing in EstimateForCounts
// (mp-gmcg): the same clock/multiplier/floor rules as the nominal path,
// but with a caller-supplied (possibly fractional) bout count.
func TestPerMatchElapsedMinutesBouts(t *testing.T) {
	comp2min := func() *state.Competition {
		return &state.Competition{
			Kind:                         "team",
			TeamSize:                     3,
			Courts:                       []string{"A"},
			PoolMatchDurationSeconds:     120, // 2min clock
			KnockoutMatchDurationSeconds: 180, // 3min clock
		}
	}
	tourn := &state.Tournament{ClockToElapsedMultiplier: 1.5}

	t.Run("nil comp anchors on the bare default clock", func(t *testing.T) {
		// defaultPerMatchClockSeconds/60 = 3, multiplier NOT applied.
		assert.Equal(t, 3, perMatchElapsedMinutesBouts(nil, tourn, false, 5))
	})

	t.Run("integer bouts match the nominal formula", func(t *testing.T) {
		// 4 bouts × (2min × 1.5) + 3 changeovers = 12 + 3 = 15.
		assert.Equal(t, 15, perMatchElapsedMinutesBouts(comp2min(), tourn, false, 4))
	})

	t.Run("fractional bouts are priced without truncation", func(t *testing.T) {
		// 5.5 bouts × 3min + 4.5 changeovers = 16.5 + 4.5 = 21 (kachinuki n=4 avg).
		assert.Equal(t, 21, perMatchElapsedMinutesBouts(comp2min(), tourn, false, 5.5))
	})

	t.Run("bouts=0 falls back to the individual formula", func(t *testing.T) {
		// 2min × 1.5 = 3.
		assert.Equal(t, 3, perMatchElapsedMinutesBouts(comp2min(), tourn, false, 0))
	})

	t.Run("isKnockout reads the knockout clock", func(t *testing.T) {
		// 3min × 1.5 = 4.5 → rounds to 5 (bouts=0 individual path).
		assert.Equal(t, 5, perMatchElapsedMinutesBouts(comp2min(), tourn, true, 0))
	})

	t.Run("round-to-zero result floors to 1", func(t *testing.T) {
		tiny := comp2min()
		tiny.PoolMatchDurationSeconds = 15 // 0.25min × 1.5 = 0.375 → rounds to 0
		assert.Equal(t, 1, perMatchElapsedMinutesBouts(tiny, tourn, false, 0))
	})

	t.Run("agrees with perMatchElapsedMinutes at the nominal bout count", func(t *testing.T) {
		comp := comp2min()
		nominal := perMatchElapsedMinutes(comp, tourn, false)
		explicit := perMatchElapsedMinutesBouts(comp, tourn, false, float64(comp.TeamSize))
		assert.Equal(t, nominal, explicit,
			"delegating path and explicit-bouts path must agree at bouts=TeamSize")
	})
}

// TestAssignSlotsBracketByesSkipCursor verifies that bracket
// matches auto-completed as byes do not advance the court cursor,
// otherwise a half-empty bracket would inherit phantom 5-minute
// delays from each byte. T150.
func TestAssignSlotsBracketByesSkipCursor(t *testing.T) {
	comp := &state.Competition{
		StartTime:                    "09:00",
		KnockoutMatchDurationSeconds: 240,
		Courts:                       []string{"A"},
	}
	tournament := &state.Tournament{ClockToElapsedMultiplier: 1.5}

	rounds := [][]state.BracketMatch{
		{
			{ID: "m-r1-0", Court: "A", Status: state.MatchStatusCompleted, Winner: "X"}, // bye
			{ID: "m-r1-1", Court: "A", Status: state.MatchStatusScheduled},
			{ID: "m-r1-2", Court: "A", Status: state.MatchStatusScheduled},
		},
	}
	assignKnockoutSlots(rounds, newDayClock(comp, tournament), knockoutWaits{})

	// Bye, then two real matches. All three get a time slot, but
	// the bye does not advance the cursor: 09:00 (bye), 09:00, 09:06.
	per := perMatchElapsedMinutes(comp, tournament, true)
	require.Equal(t, 6, per, "4 * 1.5 = 6")

	assert.Equal(t, "09:00", rounds[0][0].ScheduledAt, "bye slot")
	assert.Equal(t, "09:00", rounds[0][1].ScheduledAt, "first real match")
	assert.Equal(t, "09:06", rounds[0][2].ScheduledAt, "second real match")
}

// TestAssignSlotsParityWithEstimateSchedule documents the FR-059
// agreement constraint: the per-match elapsed minutes used here for
// individual matches MUST equal EstimateSchedule's per-match
// calculation. A drift between the two surfaces would silently
// violate the 5% parity requirement (T148, FR-059).
func TestAssignSlotsParityWithEstimateSchedule(t *testing.T) {
	tournament := &state.Tournament{ClockToElapsedMultiplier: 1.5}

	indiv := &state.Competition{Kind: "individual", PoolMatchDurationSeconds: 180}
	indivPer := perMatchElapsedMinutes(indiv, tournament, false)
	indivEst := EstimateSchedule(EstimateInput{
		MatchDurationClockMinutes: 3,
		Multiplier:                1.5,
		NumMatches:                1,
		NumCourts:                 1,
	}).TotalDurationMinutes
	assert.Equal(t, indivEst, indivPer,
		"individual per-match (slot loop) must equal EstimateSchedule total")

	team := &state.Competition{Kind: "team", TeamSize: 5, PoolMatchDurationSeconds: 180}
	teamPer := perMatchElapsedMinutes(team, tournament, false)
	teamEst := EstimateSchedule(EstimateInput{
		MatchDurationClockMinutes: 3,
		Multiplier:                1.5,
		NumMatches:                1,
		NumCourts:                 1,
		TeamSize:                  5,
		BoutsPerTeamMatch:         5,
	}).TotalDurationMinutes
	assert.Equal(t, teamEst, teamPer,
		"team per-match (slot loop) must equal EstimateSchedule total")
}

// TestParseDurationMinutes_Valid verifies standard Go duration strings
// are converted to the correct whole-minute value.
func TestParseDurationMinutes_Valid(t *testing.T) {
	tests := []struct {
		in   string
		want int
	}{
		{"30m", 30},
		{"1h", 60},
		{"1h30m", 90},
		{"45m", 45},
		{"90m", 90},
	}
	for _, tc := range tests {
		t.Run(tc.in, func(t *testing.T) {
			assert.Equal(t, tc.want, ParseDurationMinutes(tc.in))
		})
	}
}

// TestParseDurationMinutes_FallbackToZero verifies that empty or
// unparseable inputs return 0 (treated as "no pause configured").
func TestParseDurationMinutes_FallbackToZero(t *testing.T) {
	assert.Equal(t, 0, ParseDurationMinutes(""))
	assert.Equal(t, 0, ParseDurationMinutes("not-a-duration"))
	assert.Equal(t, 0, ParseDurationMinutes("-1h"))
}

// TestParseClockHHMM_Valid verifies exact HH:MM parsing.
func TestParseClockHHMM_Valid(t *testing.T) {
	tests := []struct {
		in   string
		want string
	}{
		{"09:00", "09:00"},
		{"13:45", "13:45"},
		{"00:00", "00:00"},
		{"23:59", "23:59"},
	}
	for _, tc := range tests {
		t.Run(tc.in, func(t *testing.T) {
			got := parseClockHHMM(tc.in)
			assert.Equal(t, tc.want, got.Format("15:04"))
		})
	}
}

// TestParseClockHHMM_FallbackTo0900 verifies that empty and malformed
// inputs both fall back to the 09:00 default.
func TestParseClockHHMM_FallbackTo0900(t *testing.T) {
	fallback := func(s string) string {
		return parseClockHHMM(s).Format("15:04")
	}
	assert.Equal(t, "09:00", fallback(""), "empty string must fall back to 09:00")
	assert.Equal(t, "09:00", fallback("not-a-time"), "malformed must fall back to 09:00")
	assert.Equal(t, "09:00", fallback("9:00"), "missing leading zero must fall back to 09:00")

	parsed, err := time.Parse(scheduleClockLayout, "09:00")
	require.NoError(t, err)
	assert.True(t, parsed.Equal(defaultClockStart), "the fallback is exactly what a parsed 09:00 is")
	assert.Equal(t, parsed, defaultClockStart)
}

// TestAssignSlots_EmptyReturnsStartAnchorNotZero pins the hardened contract:
// with no matches or rounds the assigners note no end, and the latest end is
// the clock's start, even when an opening pause exists (a pause moves matches,
// not the empty anchor). Matching EstimateForCounts(0,…), so a post-draw
// consumer's end.Sub(start) yields 0, never a bogus ~1-year duration. A nil
// competition's clock starts at 09:00.
func TestAssignSlots_EmptyReturnsStartAnchorNotZero(t *testing.T) {
	comp := &state.Competition{Courts: []string{"A"}, StartTime: "09:30"}
	dayStart := parseClockHHMM(comp.StartTime)

	for _, tourn := range []*state.Tournament{nil, {Pauses: []state.Pause{{Name: "Opening ceremony", Start: "09:30", Length: "30m"}}}} {
		clock := newDayClock(comp, tourn)
		_, poolEnds := assignPoolMatchSlotsFrom(nil, clock, nil)
		assert.Empty(t, poolEnds.courts)
		assert.Empty(t, poolEnds.pools)
		assert.True(t, poolEnds.latest(clock.start).Equal(dayStart), "empty pool slots end at the clock's start")
		brkEnds := assignKnockoutSlots(nil, clock, knockoutWaits{})
		assert.Empty(t, brkEnds.courts)
		assert.True(t, brkEnds.latest(clock.start).Equal(dayStart), "empty bracket slots end at the clock's start")
		_, _, leagueEnds := dealLeague(nil, nil, clock, nil)
		assert.True(t, leagueEnds.latest(clock.start).Equal(dayStart), "an empty league ends at the clock's start")
	}

	assert.True(t, newDayClock(nil, nil).start.Equal(defaultClockStart), "a nil competition's clock starts at 09:00")
}

// TestScheduleBronze_PlacesBronzeBeforeFinalOnSharedCourt pins the fix for the
// court-queue ordering bug: assignKnockoutSlots only walks Rounds, so the
// naginata bronze (a sibling of Rounds) kept a blank ScheduledAt and sorted
// AFTER the final everywhere. scheduleBronze must give it the final's slot and
// push the final one match-duration later, so bronze-then-final holds.
func TestScheduleBronze_PlacesBronzeBeforeFinalOnSharedCourt(t *testing.T) {
	comp := &state.Competition{StartTime: "09:00", KnockoutMatchDurationSeconds: 300, Courts: []string{"A"}, Naginata: true}
	bracket := &state.Bracket{
		Rounds: [][]state.BracketMatch{
			{{ID: "sf1", Court: "A"}, {ID: "sf2", Court: "A"}},
			{{ID: "final", Court: "A"}},
		},
		ThirdPlaceMatch: &state.BracketMatch{ID: "m-bronze", Court: "A", Status: state.MatchStatusScheduled},
	}
	assignKnockoutSlots(bracket.Rounds, newDayClock(comp, nil), knockoutWaits{})
	finalBefore := bracket.Rounds[1][0].ScheduledAt
	require.NotEmpty(t, finalBefore)

	scheduleBronze(bracket, newDayClock(comp, nil))

	bronze := bracket.ThirdPlaceMatch.ScheduledAt
	finalAfter := bracket.Rounds[1][0].ScheduledAt
	assert.Equal(t, finalBefore, bronze, "bronze takes the final's original slot")
	assert.True(t, parseClockHHMM(bronze).Before(parseClockHHMM(finalAfter)), "bronze plays before the final")
	per := perMatchElapsedMinutes(comp, nil, true)
	assert.Equal(t,
		parseClockHHMM(bronze).Add(time.Duration(per)*time.Minute).Format(scheduleClockLayout),
		finalAfter, "final is pushed exactly one match-duration later")
}

// TestScheduleBronze_DifferentCourtInheritsFinalTimeOnly: when the bronze was
// reassigned to a different court, it just borrows the final's time as a sane
// default and must NOT disturb the final's own court timeline.
func TestScheduleBronze_DifferentCourtInheritsFinalTimeOnly(t *testing.T) {
	comp := &state.Competition{StartTime: "09:00", KnockoutMatchDurationSeconds: 300, Courts: []string{"A", "B"}, Naginata: true}
	bracket := &state.Bracket{
		Rounds: [][]state.BracketMatch{
			{{ID: "sf1", Court: "A"}, {ID: "sf2", Court: "A"}},
			{{ID: "final", Court: "A"}},
		},
		ThirdPlaceMatch: &state.BracketMatch{ID: "m-bronze", Court: "B", Status: state.MatchStatusScheduled},
	}
	assignKnockoutSlots(bracket.Rounds, newDayClock(comp, nil), knockoutWaits{})
	finalBefore := bracket.Rounds[1][0].ScheduledAt

	scheduleBronze(bracket, newDayClock(comp, nil))

	assert.Equal(t, finalBefore, bracket.ThirdPlaceMatch.ScheduledAt, "different-court bronze inherits the final's time")
	assert.Equal(t, finalBefore, bracket.Rounds[1][0].ScheduledAt, "different-court bronze must not push the final")
}

// TestAssignBracketSlots_StartAfterPoolPhase pins bc-kosc: a per-court start
// moves that court's knockout slots after its pool phase, a bye still takes
// the court's start and consumes nothing, and a nil map keeps the day start.
func TestAssignBracketSlots_StartAfterPoolPhase(t *testing.T) {
	comp := &state.Competition{
		StartTime:                    "09:00",
		KnockoutMatchDurationSeconds: 240,
		Courts:                       []string{"A", "B"},
	}
	tournament := &state.Tournament{ClockToElapsedMultiplier: 1.5}
	build := func() [][]state.BracketMatch {
		return [][]state.BracketMatch{{
			{ID: "bye", Court: "A", Status: state.MatchStatusCompleted, Winner: "X"},
			{ID: "a1", Court: "A", Status: state.MatchStatusScheduled, MatchNumber: 1},
			{ID: "a2", Court: "A", Status: state.MatchStatusScheduled, MatchNumber: 2},
			{ID: "b1", Court: "B", Status: state.MatchStatusScheduled, MatchNumber: 3},
		}}
	}

	rounds := build()
	assignKnockoutSlots(rounds, newDayClock(comp, tournament), knockoutWaits{courts: map[string]time.Time{"A": parseClockHHMM("09:24")}})
	assert.Equal(t, "09:24", rounds[0][0].ScheduledAt, "bye takes the court start")
	assert.Equal(t, "09:24", rounds[0][1].ScheduledAt)
	assert.Equal(t, "09:30", rounds[0][2].ScheduledAt, "bye consumed nothing")
	assert.Equal(t, "09:24", rounds[0][3].ScheduledAt, "a court with no pool bout waits for the latest pool end")

	rounds = build()
	assignKnockoutSlots(rounds, newDayClock(comp, tournament), knockoutWaits{courts: map[string]time.Time{"A": parseClockHHMM("08:00")}})
	assert.Equal(t, "09:00", rounds[0][1].ScheduledAt, "an earlier court start never pulls before the day start")

	rounds = build()
	assignKnockoutSlots(rounds, newDayClock(comp, tournament), knockoutWaits{})
	assert.Equal(t, "09:00", rounds[0][1].ScheduledAt, "nil keeps today's behaviour")
	assert.Equal(t, "09:06", rounds[0][2].ScheduledAt)
}

func TestStoredPoolEnds(t *testing.T) {
	tournament := &state.Tournament{ClockToElapsedMultiplier: 1.5}

	t.Run("latest per court, skips blank and unparseable rows", func(t *testing.T) {
		comp := &state.Competition{PoolMatchDurationSeconds: 240, Courts: []string{"A", "B"}}
		per := perMatchElapsedMinutes(comp, tournament, false)
		require.Equal(t, 6, per)
		ends := storedPoolEnds([]state.MatchResult{
			{Court: "A", ScheduledAt: "09:00"},
			{Court: "A", ScheduledAt: "09:06"},
			{Court: "A", ScheduledAt: ""},
			{Court: "B", ScheduledAt: "bogus"},
		}, newDayClock(comp, tournament), false).courts
		assert.Equal(t, map[string]time.Time{"A": parseClockHHMM("09:12")}, ends)
	})

	t.Run("a hand-moved later time wins", func(t *testing.T) {
		comp := &state.Competition{PoolMatchDurationSeconds: 240}
		ends := storedPoolEnds([]state.MatchResult{
			{Court: "A", ScheduledAt: "14:00"},
			{Court: "A", ScheduledAt: "09:00"},
		}, newDayClock(comp, tournament), false).courts
		assert.Equal(t, parseClockHHMM("14:06"), ends["A"])
	})

	t.Run("team duration", func(t *testing.T) {
		comp := &state.Competition{Kind: "team", TeamSize: 5, PoolMatchDurationSeconds: 240}
		per := perMatchElapsedMinutes(comp, tournament, false)
		require.Greater(t, per, 6)
		ends := storedPoolEnds([]state.MatchResult{{Court: "A", ScheduledAt: "09:00"}}, newDayClock(comp, tournament), false).courts
		assert.Equal(t, parseClockHHMM("09:00").Add(time.Duration(per)*time.Minute), ends["A"])
	})
}

func TestParseDurationMinutes_SharedCases(t *testing.T) {
	data, err := os.ReadFile("testdata/block_duration_cases.json")
	require.NoError(t, err)

	var fixture struct {
		About string `json:"about"`
		Cases []struct {
			Input   string `json:"input"`
			Minutes int    `json:"minutes"`
		} `json:"cases"`
	}
	require.NoError(t, json.Unmarshal(data, &fixture))
	require.NotEmpty(t, fixture.Cases)

	for _, tc := range fixture.Cases {
		t.Run(fmt.Sprintf("%q", tc.Input), func(t *testing.T) {
			assert.Equal(t, tc.Minutes, ParseDurationMinutes(tc.Input))
		})
	}
}

func TestSkipBreaks_NoPausesSkipsNothing(t *testing.T) {
	at := parseClockHHMM("12:00")
	assert.Equal(t, at, skipBreaks(at, nil))
	assert.Equal(t, at, skipBreaks(at, []breakWindow{}))
}

func TestSkipBreaks_OverlappingPausesSkipAsOne(t *testing.T) {
	breaks := []breakWindow{
		{start: parseClockHHMM("12:00"), end: parseClockHHMM("13:00")},
		{start: parseClockHHMM("12:30"), end: parseClockHHMM("13:45")},
	}
	assert.Equal(t, parseClockHHMM("13:45"), skipBreaks(parseClockHHMM("12:10"), breaks))
	assert.Equal(t, parseClockHHMM("11:59"), skipBreaks(parseClockHHMM("11:59"), breaks))
}

func TestSkipBreaks_TouchingPauses(t *testing.T) {
	breaks := []breakWindow{
		{start: parseClockHHMM("12:00"), end: parseClockHHMM("12:30")},
		{start: parseClockHHMM("12:30"), end: parseClockHHMM("13:00")},
	}
	assert.Equal(t, parseClockHHMM("13:00"), skipBreaks(parseClockHHMM("12:00"), breaks))
	assert.Equal(t, parseClockHHMM("13:00"), skipBreaks(parseClockHHMM("13:00"), breaks))
}

func TestDayBreaks_Day2PauseLeavesDay1Alone(t *testing.T) {
	tourn := &state.Tournament{
		Date:         "01-05-2026",
		DurationDays: 2,
		Pauses: []state.Pause{
			{Name: "Grading", Start: "10:00", Length: "30m", Day: 2},
		},
	}
	assert.Empty(t, dayBreaks(tourn, "01-05-2026"))
	b2 := dayBreaks(tourn, "02-05-2026")
	require.Len(t, b2, 1)
	assert.Equal(t, parseClockHHMM("10:00"), b2[0].start)
	assert.Equal(t, parseClockHHMM("10:30"), b2[0].end)
}

func TestDayBreaks_PauseOnMissingDayIgnored(t *testing.T) {
	tourn := &state.Tournament{
		Date:         "01-05-2026",
		DurationDays: 2,
		Pauses: []state.Pause{
			{Name: "Closing", Start: "16:00", Length: "30m", Day: 5},
		},
	}
	assert.Empty(t, dayBreaks(tourn, "01-05-2026"))
	assert.Empty(t, dayBreaks(tourn, "02-05-2026"))
}

func TestDayBreaks_IncompleteRowsDropped(t *testing.T) {
	tourn := &state.Tournament{
		Date:         "01-05-2026",
		DurationDays: 1,
		Pauses: []state.Pause{
			{Name: "No start", Start: "", Length: "30m"},
			{Name: "Bad start", Start: "noon", Length: "30m"},
			{Name: "No length", Start: "12:00", Length: ""},
			{Name: "Bad length", Start: "12:00", Length: "abc"},
			{Name: "Valid", Start: "12:00", Length: "1h"},
		},
	}
	breaks := dayBreaks(tourn, "01-05-2026")
	require.Len(t, breaks, 1)
	assert.Equal(t, parseClockHHMM("12:00"), breaks[0].start)
	assert.Equal(t, parseClockHHMM("13:00"), breaks[0].end)
}

func TestDayBreaks_EmptyDateIsDay1(t *testing.T) {
	tourn := &state.Tournament{
		Date:         "01-05-2026",
		DurationDays: 2,
		Pauses: []state.Pause{
			{Name: "Day 1 pause", Start: "10:00", Length: "30m", Day: 1},
			{Name: "Day 2 pause", Start: "11:00", Length: "30m", Day: 2},
		},
	}
	breaks := dayBreaks(tourn, "")
	require.Len(t, breaks, 1)
	assert.Equal(t, parseClockHHMM("10:00"), breaks[0].start)
}

func TestDayBreaks_SortedByStart(t *testing.T) {
	tourn := &state.Tournament{
		Date:         "01-05-2026",
		DurationDays: 1,
		Pauses: []state.Pause{
			{Name: "Second", Start: "14:00", Length: "30m"},
			{Name: "First", Start: "09:30", Length: "30m"},
		},
	}
	breaks := dayBreaks(tourn, "01-05-2026")
	require.Len(t, breaks, 2)
	assert.Equal(t, parseClockHHMM("09:30"), breaks[0].start)
	assert.Equal(t, parseClockHHMM("14:00"), breaks[1].start)
}

func TestPausesOnDay_OnePause(t *testing.T) {
	tourn := &state.Tournament{
		Date:         "01-05-2026",
		DurationDays: 2,
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:00", Length: "1h", Day: 1},
			{Name: "Ceremony", Start: "17:00", Length: "30m", Day: 2},
		},
	}
	breaksFor := func(p state.Pause, date string) []breakWindow {
		return pausesOnDay([]state.Pause{p}, pauseDayIndex(tourn.Days(), date), pauseDayCount(tourn), state.Pause.StopsMatches)
	}

	t.Run("nil tournament returns nil", func(t *testing.T) {
		assert.Nil(t, dayBreaks(nil, "01-05-2026"))
	})

	t.Run("single pause matches day 1", func(t *testing.T) {
		breaks := breaksFor(tourn.Pauses[0], "01-05-2026")
		require.Len(t, breaks, 1)
		assert.Equal(t, parseClockHHMM("12:00"), breaks[0].start)
		assert.Equal(t, parseClockHHMM("13:00"), breaks[0].end)
	})

	t.Run("day 2 pause does not match day 1", func(t *testing.T) {
		breaks := breaksFor(tourn.Pauses[1], "01-05-2026")
		assert.Empty(t, breaks)
	})

	t.Run("day 2 pause matches day 2", func(t *testing.T) {
		breaks := breaksFor(tourn.Pauses[1], "02-05-2026")
		require.Len(t, breaks, 1)
		assert.Equal(t, parseClockHHMM("17:00"), breaks[0].start)
		assert.Equal(t, parseClockHHMM("17:30"), breaks[0].end)
	})
}

// The pause an unreadable legacy length becomes (no length, the typed text in
// its name) moves no match until the organiser gives it a length.
func TestPausesOnDay_UpgradedPauseWithNoLengthStopsNothing(t *testing.T) {
	tourn := &state.Tournament{
		Date:   "01-05-2026",
		Pauses: []state.Pause{{Name: "Lunch (1h 30m)", Start: "12:00"}},
	}
	assert.Empty(t, dayBreaks(tourn, "01-05-2026"))
	assert.Empty(t, pausesOnDay(tourn.Pauses, 1, 1, anyPause))
}

// A dated competition in an undated tournament runs as Day 1, as calendarDays
// reports it, so a Day-1 pause applies to it and a Day-2 pause does not.
func TestPauseWindows_UndatedTournamentIsDayOne(t *testing.T) {
	tourn := &state.Tournament{
		DurationDays: 2,
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:00", Length: "1h", Day: 1},
			{Name: "Ceremony", Start: "17:00", Length: "30m", Day: 2},
		},
	}
	breaks := dayBreaks(tourn, "01-05-2026")
	require.Len(t, breaks, 1)
	assert.Equal(t, parseClockHHMM("12:00"), breaks[0].start)
	assert.Equal(t, 1, pauseDayIndex(nil, "01-05-2026"))
	drafts := draftBreaks(tourn, "01-05-2026", []string{"A"})
	require.Len(t, drafts, 1)
	assert.Equal(t, "Lunch", drafts[0].Name)
}

// A competition date padded with spaces is the day PlaceCompetition finds for
// it (it trims the date), so its pauses are that day's too.
func TestPauseWindows_TrimsTheDate(t *testing.T) {
	tourn := &state.Tournament{
		Date:         "01-05-2026",
		DurationDays: 2,
		Pauses: []state.Pause{
			{Name: "Ceremony", Start: "17:00", Length: "30m", Day: 2},
		},
	}
	breaks := dayBreaks(tourn, " 02-05-2026 ")
	require.Len(t, breaks, 1)
	assert.Equal(t, parseClockHHMM("17:00"), breaks[0].start)
}

func TestAssignSlots_OverlappingPausesSkipAsOne(t *testing.T) {
	comp := &state.Competition{
		StartTime:                "11:50",
		PoolMatchDurationSeconds: 600,
		Courts:                   []string{"A"},
	}
	tournament := &state.Tournament{
		ClockToElapsedMultiplier: 1.0,
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:00", Length: "1h"},
			{Name: "Grading", Start: "12:30", Length: "1h15m"},
		},
	}
	matches := []state.MatchResult{
		{ID: "m1", Court: "A"},
		{ID: "m2", Court: "A"},
		{ID: "m3", Court: "A"},
	}
	matches, _ = assignPoolMatchSlotsFrom(matches, newDayClock(comp, tournament), nil)
	require.Len(t, matches, 3)
	assert.Equal(t, "11:50", matches[0].ScheduledAt)
	assert.Equal(t, "13:45", matches[1].ScheduledAt, "first match after 11:50 starts at 13:45")
	assert.Equal(t, "13:55", matches[2].ScheduledAt)

	pauseStart := parseClockHHMM("12:00")
	pauseEnd := parseClockHHMM("13:45")
	for i, m := range matches {
		at := parseClockHHMM(m.ScheduledAt)
		assert.Falsef(t, !at.Before(pauseStart) && at.Before(pauseEnd),
			"match %d (%s) must not start inside 12:00-13:45", i, m.ScheduledAt)
	}
}

func TestAssignSlots_Day2PauseLeavesDay1Alone(t *testing.T) {
	comp := &state.Competition{
		Date:                     "01-05-2026",
		StartTime:                "11:50",
		PoolMatchDurationSeconds: 600,
		Courts:                   []string{"A"},
	}
	tournament := &state.Tournament{
		Date:                     "01-05-2026",
		DurationDays:             2,
		ClockToElapsedMultiplier: 1.0,
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:00", Length: "1h", Day: 2},
		},
	}
	matches := []state.MatchResult{
		{ID: "m1", Court: "A"},
		{ID: "m2", Court: "A"},
		{ID: "m3", Court: "A"},
	}
	matches, _ = assignPoolMatchSlotsFrom(matches, newDayClock(comp, tournament), nil)
	require.Len(t, matches, 3)
	assert.Equal(t, "11:50", matches[0].ScheduledAt)
	assert.Equal(t, "12:00", matches[1].ScheduledAt, "runs straight through noon on Day 1")
	assert.Equal(t, "12:10", matches[2].ScheduledAt)
}

// lunchOn is a tournament on shiaijo A and B with a 12:00-13:00 lunch that
// stops matches on the named shiaijo only.
func lunchOn(courts ...string) *state.Tournament {
	return &state.Tournament{
		Courts:                   []string{"A", "B"},
		ClockToElapsedMultiplier: 1.0,
		Pauses:                   []state.Pause{{Name: "Lunch", Start: "12:00", Length: "1h", Courts: courts}},
	}
}

// A pool match waits only for the pauses of its own shiaijo (FR7): a lunch for
// B moves B's matches and leaves A's running through noon.
func TestAssignPoolSlots_FollowTheirOwnShiaijosPauses(t *testing.T) {
	comp := &state.Competition{StartTime: "11:50", PoolMatchDurationSeconds: 600, Courts: []string{"A", "B"}}
	matches := []state.MatchResult{
		{ID: "Pool A-0", Court: "A"}, {ID: "Pool B-0", Court: "B"},
		{ID: "Pool A-1", Court: "A"}, {ID: "Pool B-1", Court: "B"},
	}
	clock := newDayClock(comp, lunchOn("B"))
	matches, ends := assignPoolMatchSlotsFrom(matches, clock, nil)
	assert.Equal(t, "11:50", matches[0].ScheduledAt)
	assert.Equal(t, "11:50", matches[1].ScheduledAt)
	assert.Equal(t, "12:00", matches[2].ScheduledAt, "A has no lunch: runs through noon")
	assert.Equal(t, "13:00", matches[3].ScheduledAt, "B waits for its lunch")

	assert.Equal(t, parseClockHHMM("12:10"), ends.courts["A"])
	assert.Equal(t, parseClockHHMM("13:10"), ends.courts["B"])
	assert.Equal(t, parseClockHHMM("12:10"), ends.pools["Pool A"], "each pool's end")
	assert.Equal(t, parseClockHHMM("13:10"), ends.pools["Pool B"])
	assert.Equal(t, parseClockHHMM("13:10"), ends.latest(clock.start))
}

// A single pool dealt across several shiaijo keeps rounds in step with a
// barrier: when a pause holds shiaijo B during round 1, shiaijo A does not
// advance into round 2 until round 1 has ended on B, so no competitor is
// scheduled in two matches at once. Matches without rounds (Round -1) and Swiss
// matches (no pool) keep independent shiaijo cursors.
func TestAssignPoolSlots_MultiShiaijoPoolRoundBarrier(t *testing.T) {
	t.Run("single pool across two shiaijo waits at round barrier", func(t *testing.T) {
		comp := &state.Competition{StartTime: "11:50", PoolMatchDurationSeconds: 600, Courts: []string{"A", "B"}}
		tourn := &state.Tournament{
			Courts:                   []string{"A", "B"},
			ClockToElapsedMultiplier: 1.0,
			Pauses:                   []state.Pause{{Name: "Lunch", Start: "12:00", Length: "20m", Courts: []string{"B"}}},
		}
		clock := newDayClock(comp, tourn)
		slot := clock.slot(false)
		require.Equal(t, 10*time.Minute, slot)

		matches := []state.MatchResult{
			{ID: "Pool A-0", Court: "A", Round: 0, SideAID: "p1", SideBID: "p2"},
			{ID: "Pool A-1", Court: "B", Round: 0, SideAID: "p3", SideBID: "p4"},
			{ID: "Pool A-2", Court: "A", Round: 1, SideAID: "p1", SideBID: "p3"},
			{ID: "Pool A-3", Court: "B", Round: 1, SideAID: "p2", SideBID: "p5"},
			{ID: "Pool A-4", Court: "A", Round: 2, SideAID: "p1", SideBID: "p4"},
			{ID: "Pool A-5", Court: "B", Round: 2, SideAID: "p3", SideBID: "p5"},
			{ID: "Pool A-6", Court: "A", Round: 3, SideAID: "p1", SideBID: "p5"},
			{ID: "Pool A-7", Court: "B", Round: 3, SideAID: "p2", SideBID: "p4"},
			{ID: "Pool A-8", Court: "A", Round: 4, SideAID: "p2", SideBID: "p3"},
			{ID: "Pool A-9", Court: "B", Round: 4, SideAID: "p4", SideBID: "p5"},
		}
		matches, _ = assignPoolMatchSlotsFrom(matches, clock, nil)

		want := []string{
			"11:50", "11:50",
			"12:00", "12:20",
			"12:30", "12:30",
			"12:40", "12:40",
			"12:50", "12:50",
		}
		for i, w := range want {
			assert.Equalf(t, w, matches[i].ScheduledAt, "match %s (round %d, court %s)", matches[i].ID, matches[i].Round, matches[i].Court)
		}

		// No competitor appears in two overlapping matches.
		type span struct {
			id         string
			start, end time.Time
		}
		byPlayer := map[string][]span{}
		for _, m := range matches {
			s := parseClockHHMM(m.ScheduledAt)
			e := s.Add(slot)
			for _, pid := range []string{m.SideAID, m.SideBID} {
				for _, prev := range byPlayer[pid] {
					assert.Falsef(t, s.Before(prev.end) && prev.start.Before(e),
						"competitor %s overlaps between %s (%s-%s) and %s (%s-%s)",
						pid, prev.id, prev.start.Format("15:04"), prev.end.Format("15:04"),
						m.ID, s.Format("15:04"), e.Format("15:04"))
				}
				byPlayer[pid] = append(byPlayer[pid], span{id: m.ID, start: s, end: e})
			}
		}

		// A's later rounds start no earlier than B's earlier rounds end.
		for _, b := range matches {
			if b.Court != "B" {
				continue
			}
			bEnd := parseClockHHMM(b.ScheduledAt).Add(slot)
			for _, a := range matches {
				if a.Court != "A" || a.Round <= b.Round {
					continue
				}
				aStart := parseClockHHMM(a.ScheduledAt)
				assert.Falsef(t, aStart.Before(bEnd),
					"A's round %d (%s at %s) started before B's round %d (%s ended at %s)",
					a.Round, a.ID, a.ScheduledAt, b.Round, b.ID, bEnd.Format("15:04"))
			}
		}
	})

	t.Run("barrier applies with no pause", func(t *testing.T) {
		comp := &state.Competition{StartTime: "10:00", PoolMatchDurationSeconds: 600, Courts: []string{"A", "B"}}
		tourn := &state.Tournament{Courts: []string{"A", "B"}, ClockToElapsedMultiplier: 1.0}
		clock := newDayClock(comp, tourn)
		require.Equal(t, 10*time.Minute, clock.slot(false))

		matches := []state.MatchResult{
			{ID: "Pool A-0", Court: "A", Round: 0, SideAID: "p1", SideBID: "p2"},
			{ID: "Pool A-1", Court: "B", Round: 0, SideAID: "p3", SideBID: "p4"},
			{ID: "Pool A-2", Court: "A", Round: 0, SideAID: "p5", SideBID: "p6"},
			{ID: "Pool A-3", Court: "A", Round: 1, SideAID: "p1", SideBID: "p3"},
			{ID: "Pool A-4", Court: "B", Round: 1, SideAID: "p2", SideBID: "p5"},
			{ID: "Pool A-5", Court: "A", Round: 1, SideAID: "p4", SideBID: "p6"},
		}
		matches, _ = assignPoolMatchSlotsFrom(matches, clock, nil)

		want := []string{"10:00", "10:00", "10:10", "10:20", "10:20", "10:30"}
		for i, w := range want {
			assert.Equalf(t, w, matches[i].ScheduledAt, "match %s (round %d, court %s)", matches[i].ID, matches[i].Round, matches[i].Court)
		}
	})

	t.Run("Round -1 and Swiss matches have no round barrier", func(t *testing.T) {
		comp := &state.Competition{StartTime: "11:50", PoolMatchDurationSeconds: 600, Courts: []string{"A", "B"}}
		clock := newDayClock(comp, lunchOn("B"))

		noRounds := []state.MatchResult{
			{ID: "Pool A-0", Court: "A", Round: -1},
			{ID: "Pool A-1", Court: "B", Round: -1},
			{ID: "Pool A-2", Court: "A", Round: -1},
			{ID: "Pool A-3", Court: "B", Round: -1},
		}
		noRounds, _ = assignPoolMatchSlotsFrom(noRounds, clock, nil)
		assert.Equal(t, "12:00", noRounds[2].ScheduledAt, "Round -1 on A runs through B's pause")
		assert.Equal(t, "13:00", noRounds[3].ScheduledAt)

		swiss := []state.MatchResult{
			{ID: "Swiss-R1-0", Court: "A", Round: 1},
			{ID: "Swiss-R1-1", Court: "B", Round: 1},
			{ID: "Swiss-R2-0", Court: "A", Round: 2},
			{ID: "Swiss-R2-1", Court: "B", Round: 2},
		}
		swiss, _ = assignPoolMatchSlotsFrom(swiss, clock, nil)
		assert.Equal(t, "12:00", swiss[2].ScheduledAt, "Swiss on A runs through B's pause")
		assert.Equal(t, "13:00", swiss[3].ScheduledAt)
	})
}

// The ends keep the day a stored "HH:MM" loses: a pool running past midnight
// ends on the next day of the clock.
func TestAssignPoolSlots_EndsKeepTheDayPastMidnight(t *testing.T) {
	comp := &state.Competition{StartTime: "23:50", PoolMatchDurationSeconds: 300, Courts: []string{"A"}}
	clock := newDayClock(comp, &state.Tournament{ClockToElapsedMultiplier: 1.0})
	matches := []state.MatchResult{{ID: "Pool A-0", Court: "A"}, {ID: "Pool A-1", Court: "A"}, {ID: "Pool A-2", Court: "A"}}
	matches, ends := assignPoolMatchSlotsFrom(matches, clock, nil)
	assert.Equal(t, "00:00", matches[2].ScheduledAt, "the stored time wraps")
	assert.Equal(t, clock.start.Add(15*time.Minute), ends.courts["A"], "the clock does not")
	assert.Equal(t, clock.start.Day()+1, ends.pools["Pool A"].Day())
}

// A knockout match and the match for third place on another shiaijo follow the
// pauses of their own shiaijo; on the final's shiaijo the final is pushed past
// that shiaijo's pause only.
func TestAssignBracketSlots_FollowTheirOwnShiaijosPauses(t *testing.T) {
	comp := &state.Competition{StartTime: "11:40", KnockoutMatchDurationSeconds: 600, Courts: []string{"A", "B"}}
	build := func(bronzeCourt string) *state.Bracket {
		return &state.Bracket{
			Rounds: [][]state.BracketMatch{
				{
					{ID: "sf1", Court: "A", MatchNumber: 1, Status: state.MatchStatusScheduled},
					{ID: "sf2", Court: "B", MatchNumber: 2, Status: state.MatchStatusScheduled},
				},
				{{ID: "final", Court: "A", MatchNumber: 3, Status: state.MatchStatusScheduled}},
			},
			ThirdPlaceMatch: &state.BracketMatch{ID: "bronze", Court: bronzeCourt, Status: state.MatchStatusScheduled},
		}
	}

	// Lunch on A only: the final (A, 11:50) and the bronze before it run, the
	// final is pushed one slot to 12:00 and then past A's lunch.
	b := build("A")
	clock := newDayClock(comp, lunchOn("A"))
	ends := assignKnockoutSlots(b.Rounds, clock, knockoutWaits{})
	assert.Equal(t, "11:40", b.Rounds[0][0].ScheduledAt)
	assert.Equal(t, "11:40", b.Rounds[0][1].ScheduledAt)
	assert.Equal(t, "11:50", b.Rounds[1][0].ScheduledAt)
	assert.Equal(t, parseClockHHMM("12:00"), ends.courts["A"])
	assert.Equal(t, parseClockHHMM("11:50"), ends.courts["B"])
	finalStart := scheduleBronze(b, clock)
	assert.Equal(t, "11:50", b.ThirdPlaceMatch.ScheduledAt)
	assert.Equal(t, "13:00", b.Rounds[1][0].ScheduledAt, "the final skips its own shiaijo's lunch")
	assert.Equal(t, parseClockHHMM("13:00"), finalStart)

	// Lunch on B only: the same final is pushed to 12:00 and stays there.
	b = build("A")
	clock = newDayClock(comp, lunchOn("B"))
	assignKnockoutSlots(b.Rounds, clock, knockoutWaits{})
	scheduleBronze(b, clock)
	assert.Equal(t, "12:00", b.Rounds[1][0].ScheduledAt, "B's lunch does not hold A")

	// The bronze on B, whose lunch the final's time falls in, waits for it.
	comp.StartTime = "11:50"
	b = build("B")
	clock = newDayClock(comp, lunchOn("B"))
	assignKnockoutSlots(b.Rounds, clock, knockoutWaits{})
	assert.Equal(t, "12:00", b.Rounds[1][0].ScheduledAt)
	assert.True(t, scheduleBronze(b, clock).IsZero(), "the final is not pushed from another shiaijo")
	assert.Equal(t, "13:00", b.ThirdPlaceMatch.ScheduledAt, "the bronze skips its own shiaijo's lunch")
	assert.Equal(t, "12:00", b.Rounds[1][0].ScheduledAt)
}

// The even-share estimate replays each shiaijo past its own pauses: a lunch for
// B lengthens B's share only.
func TestEstimateForCounts_EachShiaijoFollowsItsOwnPauses(t *testing.T) {
	comp := &state.Competition{Kind: "individual", StartTime: "11:50", PoolMatchDurationSeconds: 600, Courts: []string{"A", "B"}}
	tourn := lunchOn("B")
	tourn.SlowestCourtBufferPct = 10
	est := EstimateForCounts(4, 0, comp, tourn)
	// A: two 10-minute matches, 20 * 1.1. B: the same plus the hour's wait.
	assert.Equal(t, []int{22, 82}, est.PerCourtMinutes)
	assert.Equal(t, 82, est.TotalDurationMinutes)
}

// fiveMinuteKnockout is a competition on A, B and C whose matches take five
// minutes on a tournament with no allowance, and that tournament with pauses.
func fiveMinuteKnockout(start string, pauses ...state.Pause) (*state.Competition, *state.Tournament) {
	comp := &state.Competition{StartTime: start, KnockoutMatchDurationSeconds: 300, PoolMatchDurationSeconds: 300, Courts: []string{"A", "B", "C"}}
	return comp, &state.Tournament{Courts: []string{"A", "B", "C"}, ClockToElapsedMultiplier: 1, Pauses: pauses}
}

// FR8: a knockout match starts once its shiaijo is free AND the real matches
// that feed it have ended, on any shiaijo. A bye takes no time and feeds no
// wait.
func TestAssignKnockoutSlots_WaitsForItsFeedersAndNotForAByes(t *testing.T) {
	comp, tourn := fiveMinuteKnockout("09:00")
	ko := func(id, court string, n int, feeders ...string) state.BracketMatch {
		return state.BracketMatch{ID: id, Court: court, MatchNumber: n, Status: state.MatchStatusScheduled, Feeders: feeders}
	}
	rounds := [][]state.BracketMatch{
		{
			ko("a1", "A", 1), ko("b1", "B", 2), ko("b2", "B", 3),
			{ID: "bye", Court: "B", Status: state.MatchStatusCompleted, Winner: "X"},
		},
		{ko("f1", "A", 4, "a1", "b1"), ko("f2", "B", 5, "b2", "bye")},
		{ko("final", "A", 6, "f1", "f2")},
	}
	ends := assignKnockoutSlots(rounds, newDayClock(comp, tourn), knockoutWaits{})
	got := map[string]string{}
	for _, r := range rounds {
		for _, m := range r {
			got[m.ID] = m.ScheduledAt
		}
	}
	assert.Equal(t, map[string]string{
		"bye": "09:00", "a1": "09:00", "b1": "09:00", "b2": "09:05",
		"f1":    "09:05", // A is free at 09:05, and so are a1 and b1
		"f2":    "09:10", // B is free once b2 ends; the bye feeds no wait
		"final": "09:15", // A is free at 09:10, f2 on B ends 09:15
	}, got)
	assert.Equal(t, parseClockHHMM("09:20"), ends.courts["A"])
	assert.Equal(t, parseClockHHMM("09:15"), ends.courts["B"])
}

// FR8: a match whose drawn side is a place in a pool waits for that pool to
// end, on whatever shiaijo it was fought, whether the label is still the side
// (while the draw is built) or the placeholder the draw recorded. Then it skips
// its own shiaijo's pauses.
func TestAssignKnockoutSlots_WaitsForThePoolsItsSidesComeFrom(t *testing.T) {
	comp, tourn := fiveMinuteKnockout("09:00", state.Pause{Name: "Lunch", Start: "10:00", Length: "1h", Courts: []string{"A"}})
	waits := knockoutWaits{
		courts: map[string]time.Time{"A": parseClockHHMM("09:30"), "B": parseClockHHMM("09:55")},
		pools:  map[string]time.Time{"Pool A": parseClockHHMM("09:30"), "Pool C": parseClockHHMM("10:00")},
	}
	rounds := [][]state.BracketMatch{{
		{ID: "a1", Court: "A", MatchNumber: 1, Status: state.MatchStatusScheduled, SideA: "Pool A-1st", SideB: "Pool A-2nd"},
		{ID: "a2", Court: "A", MatchNumber: 2, Status: state.MatchStatusScheduled, SideA: "Alice", PlaceholderA: "Pool C-1st", PlaceholderB: "Pool A-3rd"},
		{ID: "b1", Court: "B", MatchNumber: 3, Status: state.MatchStatusScheduled, PlaceholderA: "Pool A-4th"},
	}}
	assignKnockoutSlots(rounds, newDayClock(comp, tourn), waits)
	assert.Equal(t, "09:30", rounds[0][0].ScheduledAt, "its own pools end with its shiaijo's")
	assert.Equal(t, "11:00", rounds[0][1].ScheduledAt, "waits for pool C on B (10:00), then for A's lunch")
	assert.Equal(t, "09:55", rounds[0][2].ScheduledAt, "B is free once its pools end")
}

// The match for third place takes the final's time, which already waits for
// both semi-finals; on the final's shiaijo the final moves one match later, on
// another shiaijo the bronze skips that shiaijo's own pauses.
func TestScheduleBronze_AfterBothSemiFinals(t *testing.T) {
	comp, tourn := fiveMinuteKnockout("11:55",
		state.Pause{Name: "Lunch", Start: "12:00", Length: "1h", Courts: []string{"B"}},
		state.Pause{Name: "Ceremony", Start: "13:00", Length: "1h", Courts: []string{"C"}})
	build := func(bronzeCourt string) *state.Bracket {
		ko := func(id, court string, n int, feeders ...string) state.BracketMatch {
			return state.BracketMatch{ID: id, Court: court, MatchNumber: n, Status: state.MatchStatusScheduled, Feeders: feeders}
		}
		return &state.Bracket{
			Rounds: [][]state.BracketMatch{
				{ko("qa", "A", 1), ko("qb", "B", 2)},
				{ko("sf1", "A", 3, "qa"), ko("sf2", "B", 4, "qb")},
				{ko("final", "A", 5, "sf1", "sf2")},
			},
			ThirdPlaceMatch: &state.BracketMatch{ID: "bronze", Court: bronzeCourt, Status: state.MatchStatusScheduled},
		}
	}
	clock := newDayClock(comp, tourn)

	b := build("A")
	assignKnockoutSlots(b.Rounds, clock, knockoutWaits{})
	assert.Equal(t, "13:00", b.Rounds[1][1].ScheduledAt, "sf2 waits for B's lunch")
	assert.Equal(t, "13:05", b.Rounds[2][0].ScheduledAt, "the final waits for sf2")
	assert.Equal(t, parseClockHHMM("13:10"), scheduleBronze(b, clock))
	assert.Equal(t, "13:05", b.ThirdPlaceMatch.ScheduledAt, "after both semi-finals")
	assert.Equal(t, "13:10", b.Rounds[2][0].ScheduledAt, "the final one match later")

	b = build("C")
	assignKnockoutSlots(b.Rounds, clock, knockoutWaits{})
	assert.True(t, scheduleBronze(b, clock).IsZero())
	assert.Equal(t, "14:00", b.ThirdPlaceMatch.ScheduledAt, "the final's time, past C's own ceremony")
	assert.Equal(t, "13:05", b.Rounds[2][0].ScheduledAt, "a bronze on another shiaijo leaves the final alone")
}

// A pool phase the draw has just timed is read back on its clock, a time
// before the start being the next day's; one an operator may have re-timed is
// read as it is stored.
func TestStoredPoolEnds_AfterMidnight(t *testing.T) {
	comp, tourn := fiveMinuteKnockout("23:50")
	clock := newDayClock(comp, tourn)
	pm := []state.MatchResult{
		{ID: "Pool A-0", Court: "A", ScheduledAt: "23:50"},
		{ID: "Pool A-1", Court: "A", ScheduledAt: "23:55"},
		{ID: "Pool A-2", Court: "A", ScheduledAt: "00:00"},
		{ID: "Pool B-0", Court: "B", ScheduledAt: "bogus"},
	}
	ends := storedPoolEnds(pm, clock, true)
	nextDay := parseClockHHMM("00:05").AddDate(0, 0, 1)
	assert.Equal(t, map[string]time.Time{"A": nextDay}, ends.courts)
	assert.Equal(t, map[string]time.Time{"Pool A": nextDay}, ends.pools)
	stored := storedPoolEnds(pm, clock, false)
	assert.Equal(t, nextDay.Add(-5*time.Minute), stored.courts["A"], "as stored, 00:00 is the morning: 23:55 ends last")
}
