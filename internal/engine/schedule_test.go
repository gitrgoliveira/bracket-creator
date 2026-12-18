package engine

import (
	"fmt"
	"math"
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestScheduleEstimatorClockMultiplier covers FR-055: a 3-minute on-clock
// match with the canonical 1.5x multiplier produces a 4.5-minute elapsed
// slot. Allow rounding to either neighbouring integer (4 or 5), the
// estimator returns int-minutes for wire shape simplicity.
func TestScheduleEstimatorClockMultiplier(t *testing.T) {
	result := EstimateSchedule(EstimateInput{
		MatchDurationClockMinutes: 3,
		Multiplier:                1.5,
		NumMatches:                1,
		NumCourts:                 1,
	})
	assert.True(t, result.TotalDurationMinutes >= 4 && result.TotalDurationMinutes <= 5,
		"expected 4 or 5 minutes (4.5 rounded), got %d", result.TotalDurationMinutes)
	assert.Len(t, result.PerCourtMinutes, 1)
	assert.Equal(t, 0, result.CeremonyMinutes)
}

// TestScheduleEstimatorTeamMatchDuration covers FR-058: a 5-bout team
// match scales as bouts*clock*multiplier plus (bouts-1)*1 minute
// inter-bout transitions: 5*3*1.5 + 4 = 26.5 → 26 or 27.
func TestScheduleEstimatorTeamMatchDuration(t *testing.T) {
	result := EstimateSchedule(EstimateInput{
		MatchDurationClockMinutes: 3,
		Multiplier:                1.5,
		NumMatches:                1,
		NumCourts:                 1,
		TeamSize:                  5,
		BoutsPerTeamMatch:         5,
	})
	assert.True(t, result.TotalDurationMinutes >= 26 && result.TotalDurationMinutes <= 28,
		"expected 26-28 minutes for 5-bout team match, got %d", result.TotalDurationMinutes)
}

// TestScheduleEstimatorSlowestCourtBuffer covers FR-057: applying a
// 10–15% slowest-court buffer must increase the estimate vs. no buffer
// for the same inputs.
func TestScheduleEstimatorSlowestCourtBuffer(t *testing.T) {
	base := EstimateInput{
		MatchDurationClockMinutes: 3,
		Multiplier:                1.5,
		NumMatches:                20,
		NumCourts:                 2,
	}
	without := EstimateSchedule(base)

	withBuffer := base
	withBuffer.SlowestCourtBufferPct = 15
	bufferedResult := EstimateSchedule(withBuffer)

	assert.Greater(t, bufferedResult.TotalDurationMinutes, without.TotalDurationMinutes,
		"buffered estimate %d should exceed unbuffered %d",
		bufferedResult.TotalDurationMinutes, without.TotalDurationMinutes)
}

// TestExcelTimeEstimatorParity covers FR-059, SC-005: the Go calculator
// must agree with the Excel Time Estimator formulae within 5% for a
// canonical input. For 20 matches × 3min × 1.5× / 2 courts × 1.10
// buffer = 49.5 minutes, which rounds to 50.
func TestExcelTimeEstimatorParity(t *testing.T) {
	result := EstimateSchedule(EstimateInput{
		MatchDurationClockMinutes: 3,
		Multiplier:                1.5,
		NumMatches:                20,
		NumCourts:                 2,
		SlowestCourtBufferPct:     10,
	})

	const expected = 50
	delta := result.TotalDurationMinutes - expected
	if delta < 0 {
		delta = -delta
	}
	// 5% of 50 = 2.5; integer round-trip can land us at delta=3 in
	// adversarial rounding. Allow up to 3 minutes drift.
	assert.LessOrEqual(t, delta, 3,
		"estimate %d should be within ~5%% of Excel-derived %d (delta=%d)",
		result.TotalDurationMinutes, expected, delta)
}

// TestEstimateScheduleCeremonyAddsToTotal verifies CeremonyMinutes is
// passed through verbatim onto TotalDurationMinutes. The estimator just
// adds the ceremony block to the total so callers can render the "all-in"
// estimate; the auto-scheduler skips its own pause windows when it
// places matches.
func TestEstimateScheduleCeremonyAddsToTotal(t *testing.T) {
	base := EstimateInput{
		MatchDurationClockMinutes: 3,
		Multiplier:                1.5,
		NumMatches:                10,
		NumCourts:                 1,
	}
	noCeremony := EstimateSchedule(base)

	withCeremony := base
	withCeremony.CeremonyMinutes = 60
	cer := EstimateSchedule(withCeremony)

	assert.Equal(t, 60, cer.CeremonyMinutes)
	assert.Equal(t, noCeremony.TotalDurationMinutes+60, cer.TotalDurationMinutes)
}

// TestEstimateScheduleCourtsClampedToOne defends against a 0-court input,
// we clamp rather than divide by zero.
func TestEstimateScheduleCourtsClampedToOne(t *testing.T) {
	result := EstimateSchedule(EstimateInput{
		MatchDurationClockMinutes: 3,
		Multiplier:                1.5,
		NumMatches:                4,
		NumCourts:                 0,
	})
	assert.Len(t, result.PerCourtMinutes, 1)
	assert.Greater(t, result.TotalDurationMinutes, 0)
}

// ---------------------------------------------------------------------------
// Tests for the Step 1 pure formula (perMatchElapsedBouts)
// ---------------------------------------------------------------------------

// TestPerMatchElapsed_Individual verifies the individual-match branch:
// clockMin * multiplier (no bouts).
func TestPerMatchElapsed_Individual(t *testing.T) {
	tests := []struct {
		name       string
		clockMin   float64
		multiplier float64
		bouts      int
		want       float64
	}{
		{"3min 1.5x", 3, 1.5, 0, 4.5},
		{"5min 1.0x", 5, 1.0, 0, 5.0},
		{"4min 2.0x", 4, 2.0, 0, 8.0},
		{"zero clock", 0, 1.5, 0, 0.0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := perMatchElapsedBouts(tc.clockMin, tc.multiplier, float64(tc.bouts))
			assert.InDelta(t, tc.want, got, 0.001)
		})
	}
}

// TestPerMatchElapsed_Team verifies the team-match branch:
// bouts*clockMin*multiplier + (bouts-1)*1.
func TestPerMatchElapsed_Team(t *testing.T) {
	tests := []struct {
		name       string
		clockMin   float64
		multiplier float64
		bouts      int
		want       float64
	}{
		// 5*3*1.5 + 4*1 = 22.5 + 4 = 26.5
		{"5 bouts 3min 1.5x", 3, 1.5, 5, 26.5},
		// 3*3*1.5 + 2*1 = 13.5 + 2 = 15.5
		{"3 bouts 3min 1.5x", 3, 1.5, 3, 15.5},
		// 1 bout: 1*5*2.0 + 0 = 10.0
		{"1 bout 5min 2.0x", 5, 2.0, 1, 10.0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := perMatchElapsedBouts(tc.clockMin, tc.multiplier, float64(tc.bouts))
			assert.InDelta(t, tc.want, got, 0.001)
		})
	}
}

// ---------------------------------------------------------------------------
// Kachinuki best/average/worst range (mp-gmcg)
// ---------------------------------------------------------------------------

// TestKachinukiBoutRange pins the (best, avg, worst) bout counts for a
// kachinuki team match of nominal size n: best = n (a sweep), worst =
// 2n-1 (maximal attrition), avg = midpoint (3n-1)/2. Non-positive n
// returns all zeros.
func TestKachinukiBoutRange(t *testing.T) {
	tests := []struct {
		name      string
		n         int
		wantBest  float64
		wantAvg   float64
		wantWorst float64
	}{
		{"n=0 returns zeros", 0, 0, 0, 0},
		{"negative n returns zeros", -3, 0, 0, 0},
		{"n=1 degenerate: single bout in every scenario", 1, 1, 1, 1},
		{"n=4 fractional midpoint", 4, 4, 5.5, 7},
		{"n=5 FIK team", 5, 5, 7, 9},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			best, avg, worst := kachinukiBoutRange(tc.n)
			assert.InDelta(t, tc.wantBest, best, 0.001, "best")
			assert.InDelta(t, tc.wantAvg, avg, 0.001, "avg")
			assert.InDelta(t, tc.wantWorst, worst, 0.001, "worst")
		})
	}
}

// TestPerMatchElapsedBouts_Fractional pins the float-bouts core directly:
// bouts > 0 → bouts*clock*multiplier + (bouts-1)*1 changeover minutes
// (fractional bouts must NOT be truncated, the kachinuki average is
// fractional for even team sizes); bouts <= 0 falls back to the
// individual formula clock*multiplier.
func TestPerMatchElapsedBouts_Fractional(t *testing.T) {
	tests := []struct {
		name       string
		clockMin   float64
		multiplier float64
		bouts      float64
		want       float64
	}{
		{"bouts=0 falls back to individual", 3, 1.5, 0, 4.5},
		{"negative bouts falls back to individual", 3, 1.5, -2, 4.5},
		{"bouts=1 has no changeover", 3, 1.5, 1, 4.5},
		// 5*3*1.5 + 4*1 = 26.5
		{"bouts=5 integer", 3, 1.5, 5, 26.5},
		// 5.5*3*1.5 + 4.5*1 = 24.75 + 4.5 = 29.25 (kachinuki n=4 average)
		{"bouts=5.5 fractional survives", 3, 1.5, 5.5, 29.25},
		// 7*3*1.5 + 6*1 = 37.5 (kachinuki n=5 average)
		{"bouts=7 kachinuki n=5 average", 3, 1.5, 7, 37.5},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := perMatchElapsedBouts(tc.clockMin, tc.multiplier, tc.bouts)
			assert.InDelta(t, tc.want, got, 0.001)
		})
	}
}

// TestEstimateSchedule_ClampsHostileBoutDrivers pins mp-gmcg review R5: a
// pathologically large TeamSize / BoutsPerTeamMatch must not overflow the
// duration math. Before the clamp, `worst = 2n-1` and `bouts*clock*mult`
// overflowed int64 and the int(math.Round(...)) conversion of the out-of-range
// float yielded a NEGATIVE duration or a worst < best inverted range. After
// clamping to MaxTeamSize the estimate is finite, positive, and ordered.
func TestEstimateSchedule_ClampsHostileBoutDrivers(t *testing.T) {
	for _, tc := range []struct {
		name string
		in   EstimateInput
	}{
		// math.MaxInt (not a fixed 1<<62) so the test compiles on 32-bit
		// GOARCHs where int is 32-bit (mp-gmcg review).
		{"huge teamSize", EstimateInput{MatchDurationClockMinutes: 3, Multiplier: 1.5, NumMatches: 1, NumCourts: 1, TeamSize: math.MaxInt}},
		{"huge boutsPerTeamMatch", EstimateInput{MatchDurationClockMinutes: 3, Multiplier: 1.5, NumMatches: 1, NumCourts: 1, TeamSize: 5, BoutsPerTeamMatch: math.MaxInt}},
		{"negative teamSize", EstimateInput{MatchDurationClockMinutes: 3, Multiplier: 1.5, NumMatches: 1, NumCourts: 1, TeamSize: -5}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := EstimateSchedule(tc.in)
			assert.GreaterOrEqual(t, got.TotalDurationMinutes, 0, "no negative duration from overflow")
			assert.LessOrEqual(t, got.BestCaseMinutes, got.TotalDurationMinutes, "best <= avg")
			assert.LessOrEqual(t, got.TotalDurationMinutes, got.WorstCaseMinutes, "avg <= worst (range not inverted)")
			// The clamp caps the bout count at MaxTeamSize, so the result matches
			// the same input with TeamSize/BoutsPerTeamMatch pinned to the cap.
			capped := tc.in
			if capped.TeamSize > MaxTeamSize {
				capped.TeamSize = MaxTeamSize
			}
			if capped.TeamSize < 0 {
				capped.TeamSize = 0
			}
			if capped.BoutsPerTeamMatch > MaxTeamSize {
				capped.BoutsPerTeamMatch = MaxTeamSize
			}
			assert.Equal(t, EstimateSchedule(capped).WorstCaseMinutes, got.WorstCaseMinutes, "clamps to the MaxTeamSize equivalent")
		})
	}
}

// TestEstimateSchedule_ClampsHostileScalars pins mp-gmcg review: numMatches, the
// buffer %, and ceremonyMinutes scale the same duration math as the bout count,
// so a hostile value must not overflow int(math.Round(perCourt)) / the ceremony
// addition into a negative total. All are clamped to MaxScheduleCount /
// MaxSchedulePct.
func TestEstimateSchedule_ClampsHostileScalars(t *testing.T) {
	base := EstimateInput{MatchDurationClockMinutes: 3, Multiplier: 1.5, NumMatches: 1, NumCourts: 1}
	for _, tc := range []struct {
		name string
		in   EstimateInput
	}{
		{"huge numMatches", func() EstimateInput { in := base; in.NumMatches = math.MaxInt; return in }()},
		{"huge ceremonyMinutes", func() EstimateInput { in := base; in.CeremonyMinutes = math.MaxInt; return in }()},
		{"huge buffer", func() EstimateInput { in := base; in.SlowestCourtBufferPct = math.MaxInt; return in }()},
		{"negative numMatches", func() EstimateInput { in := base; in.NumMatches = -1; return in }()},
		// The FLOAT inputs the int clamps don't cover: a hostile matchDuration/
		// multiplier drove perCourt past int64 and int(math.Round(...)) yielded
		// min-int, until perCourt itself was clamped (mp-gmcg review U1).
		{"huge matchDuration", func() EstimateInput { in := base; in.MatchDurationClockMinutes = 1e19; return in }()},
		{"huge multiplier", func() EstimateInput { in := base; in.Multiplier = 1e19; return in }()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := EstimateSchedule(tc.in)
			assert.GreaterOrEqual(t, got.TotalDurationMinutes, 0, "no negative total from overflow")
			assert.GreaterOrEqual(t, got.BestCaseMinutes, 0, "no negative best from overflow")
			assert.GreaterOrEqual(t, got.WorstCaseMinutes, 0, "no negative worst from overflow")
			for _, pc := range got.PerCourtMinutes {
				assert.GreaterOrEqual(t, pc, 0, "no negative per-court minutes from overflow")
			}
		})
	}
}

// TestEstimateSchedule_BoutsDefaultToTeamSize pins the rule that used to live
// in the caller: a team match is worth TeamSize bouts unless overridden.
//
// The old guard (`TeamSize > 0 && BoutsPerTeamMatch > 0`) meant a caller that
// said "team" but omitted the bout count silently got the INDIVIDUAL formula
// and a one-bout answer to a team question. That was reachable from the admin
// panel: clearing the bouts field emitted NaN, the client drops NaN params,
// and nothing rejected the request, so a 5-person team priced at 4.5 minutes
// per encounter instead of 26.5 while the kachinuki range collapsed silently.
func TestEstimateSchedule_BoutsDefaultToTeamSize(t *testing.T) {
	base := EstimateInput{
		MatchDurationClockMinutes: 3,
		Multiplier:                1.5,
		NumMatches:                2,
		NumCourts:                 1,
		TeamSize:                  5,
	}

	t.Run("omitted bouts price the same as bouts == TeamSize", func(t *testing.T) {
		explicit := base
		explicit.BoutsPerTeamMatch = 5
		assert.Equal(t, EstimateSchedule(explicit), EstimateSchedule(base),
			"omitting the override must not change a single field of the estimate")
	})

	t.Run("omitted bouts are a TEAM estimate, not the individual formula", func(t *testing.T) {
		individual := base
		individual.TeamSize = 0
		assert.Greater(t, EstimateSchedule(base).TotalDurationMinutes,
			EstimateSchedule(individual).TotalDurationMinutes,
			"a team match must never be priced as a single bout")
		// 2 × (5*3*1.5 + 4) = 53, the fixed-format team number.
		assert.Equal(t, 53, EstimateSchedule(base).TotalDurationMinutes)
	})

	t.Run("an explicit override still wins", func(t *testing.T) {
		override := base
		override.BoutsPerTeamMatch = 3
		// 2 × (3*3*1.5 + 2) = 31, not the 53 TeamSize would give.
		assert.Equal(t, 31, EstimateSchedule(override).TotalDurationMinutes)
	})

	t.Run("bouts without a team size stay individual", func(t *testing.T) {
		orphan := base
		orphan.TeamSize = 0
		orphan.BoutsPerTeamMatch = 5
		assert.Equal(t, 9, EstimateSchedule(orphan).TotalDurationMinutes,
			"TeamSize is the team/individual gate: 2 × 3*1.5 = 9")
	})
}

// ---------------------------------------------------------------------------
// Tests for EstimateForCounts (Step 2)
// ---------------------------------------------------------------------------

// poolDur / knockoutDur are in MINUTES for the callers' readability; the
// competition stores seconds, the only representation that survives a load.
func newIndivComp(courts []string, poolDur, knockoutDur int, startTime string) *state.Competition {
	return &state.Competition{
		Kind:                         "individual",
		Courts:                       courts,
		PoolMatchDurationSeconds:     poolDur * 60,
		KnockoutMatchDurationSeconds: knockoutDur * 60,
		StartTime:                    startTime,
	}
}

func newTournament(multiplier float64, bufferPct int, opening, lunch, closing string) *state.Tournament {
	var pauses []state.Pause
	if opening != "" {
		pauses = append(pauses, state.Pause{
			Name:   "Opening ceremony",
			Start:  "09:00",
			Length: opening,
		})
	}
	if lunch != "" {
		pauses = append(pauses, state.Pause{
			Name:   "Lunch",
			Start:  "12:00",
			Length: lunch,
		})
	}
	if closing != "" {
		pauses = append(pauses, state.Pause{
			Name:   "Closing ceremony",
			Length: closing,
		})
	}
	return &state.Tournament{
		ClockToElapsedMultiplier: multiplier,
		SlowestCourtBufferPct:    bufferPct,
		Pauses:                   pauses,
	}
}

// TestEstimateForCounts_PerPhaseSplit verifies that pool and knockout matches
// each contribute their own per-phase duration to the total.
// SlowestCourtBufferPct=0 triggers the default (10%), which is applied by
// EstimateForCounts. Expected: 4*3 + 3*5 = 27 min * 1.10 = 29.7 → 30.
func TestEstimateForCounts_PerPhaseSplit(t *testing.T) {
	comp := newIndivComp([]string{"A"}, 3 /*pool clock*/, 5 /*knockout clock*/, "09:00")
	tourn := newTournament(1.0, 0, "", "", "")
	// pool: 4 matches * 3min = 12min; knockout: 3 matches * 5min = 15min = 27min
	// Default 10% buffer: 27 * 1.1 = 29.7 → 30.
	est := EstimateForCounts(4, 3, comp, tourn)
	assert.Equal(t, 30, est.TotalDurationMinutes)
	assert.Len(t, est.PerCourtMinutes, 1)
	assert.Equal(t, 30, est.PerCourtMinutes[0])
	// Verify knockout phase contributed more than pool phase by checking
	// a pool-only estimate is less than a knockout-only estimate of the same count.
	poolOnly := EstimateForCounts(4, 0, newIndivComp([]string{"A"}, 3, 5, "09:00"), newTournament(1.0, 0, "", "", ""))
	knockoutOnly := EstimateForCounts(0, 4, newIndivComp([]string{"A"}, 3, 5, "09:00"), newTournament(1.0, 0, "", "", ""))
	assert.Less(t, poolOnly.TotalDurationMinutes, knockoutOnly.TotalDurationMinutes,
		"knockout matches (5min clock) should produce a higher estimate than pool matches (3min clock) for equal count")
}

// TestEstimateForCounts_PoolThenKnockoutSequential pins the intentional
// pools-then-knockout sequencing: a court runs its pool matches AND its knockout
// matches on the same advancing cursor, so the combined estimate is the SUM of
// the two phases, not the max() of them. This is the contract a post-draw
// estimate (mp-zoh) must reproduce by summing the two slot-assigner cursors
// rather than maxing them. See the EstimateForCounts doc comment.
func TestEstimateForCounts_PoolThenKnockoutSequential(t *testing.T) {
	comp := newIndivComp([]string{"A"}, 3 /*pool clock*/, 5 /*knockout clock*/, "09:00")
	tourn := newTournament(1.0, 10, "", "", "") // 1.0x, explicit 10% buffer

	// pool: 2*3=6; knockout: 2*5=10; sequential sum = 16; *1.10 = 17.6 → 18.
	combined := EstimateForCounts(2, 2, comp, tourn)
	poolOnly := EstimateForCounts(2, 0, newIndivComp([]string{"A"}, 3, 5, "09:00"), newTournament(1.0, 10, "", "", ""))
	knockoutOnly := EstimateForCounts(0, 2, newIndivComp([]string{"A"}, 3, 5, "09:00"), newTournament(1.0, 10, "", "", ""))

	assert.Equal(t, 18, combined.TotalDurationMinutes)
	// The defining anti-max assertion: combined must exceed the larger single
	// phase. max() semantics would yield only knockoutOnly (11).
	assert.Greater(t, combined.TotalDurationMinutes, knockoutOnly.TotalDurationMinutes,
		"combined estimate must SUM the phases, not max them (combined=%d knockoutOnly=%d)",
		combined.TotalDurationMinutes, knockoutOnly.TotalDurationMinutes)
	assert.Equal(t, poolOnly.TotalDurationMinutes+knockoutOnly.TotalDurationMinutes,
		combined.TotalDurationMinutes,
		"with no pauses the buffer is linear, so combined == poolOnly + knockoutOnly")
}

// TestEstimateForCounts_TeamComp exercises the comp.Kind == "team" branch of
// perMatchElapsedMinutes through EstimateForCounts: a team match scales by bout
// count (= TeamSize) plus inter-bout transitions. All other EstimateForCounts
// tests use individual comps, so this guards the team code path.
func TestEstimateForCounts_TeamComp(t *testing.T) {
	team := &state.Competition{
		Kind:                         "team",
		TeamSize:                     3,
		Courts:                       []string{"A"},
		PoolMatchDurationSeconds:     120,
		KnockoutMatchDurationSeconds: 120,
		StartTime:                    "09:00",
	}
	tourn := newTournament(1.5, 10, "", "", "")
	// Per team match (3 bouts): 3*2*1.5 + (3-1)*1 = 11. 2 matches on 1 court = 22.
	// 10% buffer (match time only): 22*1.1 = 24.2 → 24.
	est := EstimateForCounts(2, 0, team, tourn)
	assert.Equal(t, 24, est.TotalDurationMinutes)

	// Sanity: the team comp must exceed the individual equivalent (bouts scaling).
	indiv := EstimateForCounts(2, 0, newIndivComp([]string{"A"}, 2, 2, "09:00"), newTournament(1.5, 10, "", "", ""))
	assert.Greater(t, est.TotalDurationMinutes, indiv.TotalDurationMinutes,
		"team comp (%d) must scale by bouts above individual (%d)",
		est.TotalDurationMinutes, indiv.TotalDurationMinutes)
}

// TestEstimateForCounts_TeamDefaultsTeamSize verifies that a team competition
// with an omitted TeamSize (0) is estimated using the FIK 5-person default,
// matching competition.go (StartCompetition) and swiss.go, rather than falling
// through to the individual-match formula (Copilot review #3328463582).
func TestEstimateForCounts_TeamDefaultsTeamSize(t *testing.T) {
	base := func(teamSize int) *state.Competition {
		return &state.Competition{
			Kind:                         "team",
			TeamSize:                     teamSize,
			Courts:                       []string{"A"},
			PoolMatchDurationSeconds:     120,
			KnockoutMatchDurationSeconds: 120,
			StartTime:                    "09:00",
		}
	}
	tourn := func() *state.Tournament { return newTournament(1.5, 10, "", "", "") }

	omitted := EstimateForCounts(2, 0, base(0), tourn())   // TeamSize unset → should default to 5
	explicit5 := EstimateForCounts(2, 0, base(5), tourn()) // explicit 5
	indiv := EstimateForCounts(2, 0, newIndivComp([]string{"A"}, 2, 2, "09:00"), tourn())

	assert.Equal(t, explicit5.TotalDurationMinutes, omitted.TotalDurationMinutes,
		"team comp with omitted TeamSize must estimate as the 5-person default")
	assert.Greater(t, omitted.TotalDurationMinutes, indiv.TotalDurationMinutes,
		"defaulted team comp (%d) must exceed the individual formula (%d)",
		omitted.TotalDurationMinutes, indiv.TotalDurationMinutes)
}

// TestEstimateForCounts_KachinukiRange verifies the kachinuki branch of
// EstimateForCounts prices three distinct scenarios (mp-gmcg). Fixture:
// team size 3, 2-minute clock, 1.5x multiplier, 10% buffer, 2 pool
// matches on 1 court.
//
// kachinukiBoutRange(3) = (3, 4, 5) bouts. Per match via
// perMatchElapsedMinutesBouts (per-bout 2*1.5 = 3min + 1min changeover
// per switch):
//
//	best:  3*3 + 2 = 11 min  → ×2 = 22 → ×1.10 = 24.2 → 24
//	avg:   4*3 + 3 = 15 min  → ×2 = 30 → ×1.10 = 33.0 → 33
//	worst: 5*3 + 4 = 19 min  → ×2 = 38 → ×1.10 = 41.8 → 42
//
// The BEST case is the nominal (TeamSize-bout) walk, so it must equal
// the fixed-format estimate for the same fixture
// (TestEstimateForCounts_TeamComp pins that at 24).
func TestEstimateForCounts_KachinukiRange(t *testing.T) {
	kachiComp := func() *state.Competition {
		return &state.Competition{
			Kind:                         "team",
			TeamSize:                     3,
			TeamMatchType:                state.TeamMatchTypeKachinuki,
			Courts:                       []string{"A"},
			PoolMatchDurationSeconds:     120,
			KnockoutMatchDurationSeconds: 120,
			StartTime:                    "09:00",
		}
	}
	tourn := func() *state.Tournament { return newTournament(1.5, 10, "", "", "") }

	est := EstimateForCounts(2, 0, kachiComp(), tourn())

	assert.Equal(t, 24, est.BestCaseMinutes, "best: round(2*11*1.10) = 24")
	assert.Equal(t, 33, est.TotalDurationMinutes, "avg headline: round(2*15*1.10) = 33")
	assert.Equal(t, 42, est.WorstCaseMinutes, "worst: round(2*19*1.10) = 42")
	assert.Less(t, est.BestCaseMinutes, est.TotalDurationMinutes)
	assert.Less(t, est.TotalDurationMinutes, est.WorstCaseMinutes)
	require.Len(t, est.PerCourtMinutes, 1)
	assert.Equal(t, 33, est.PerCourtMinutes[0], "PerCourtMinutes reflects the average scenario")

	// Best case == the fixed-format (nominal TeamSize-bout) estimate.
	fixed := kachiComp()
	fixed.TeamMatchType = state.TeamMatchTypeFixed
	fixedEst := EstimateForCounts(2, 0, fixed, tourn())
	assert.Equal(t, fixedEst.TotalDurationMinutes, est.BestCaseMinutes,
		"kachinuki best case must equal the fixed-format nominal estimate")
}

// TestEstimateForCounts_NonKachinukiCollapses pins the collapse contract
// for EstimateForCounts: fixed-format team and individual competitions
// have a constant bout count, so all three scenario fields are equal.
func TestEstimateForCounts_NonKachinukiCollapses(t *testing.T) {
	tests := []struct {
		name string
		comp *state.Competition
	}{
		{
			name: "fixed-format team",
			comp: &state.Competition{
				Kind:                         "team",
				TeamSize:                     3,
				TeamMatchType:                state.TeamMatchTypeFixed,
				Courts:                       []string{"A"},
				PoolMatchDurationSeconds:     120,
				KnockoutMatchDurationSeconds: 120,
				StartTime:                    "09:00",
			},
		},
		{
			name: "individual",
			comp: newIndivComp([]string{"A"}, 3, 5, "09:00"),
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			est := EstimateForCounts(4, 3, tc.comp, newTournament(1.5, 10, "", "", ""))
			assert.Equal(t, est.TotalDurationMinutes, est.BestCaseMinutes,
				"best must equal total for a constant bout count")
			assert.Equal(t, est.TotalDurationMinutes, est.WorstCaseMinutes,
				"worst must equal total for a constant bout count")
			assert.Greater(t, est.TotalDurationMinutes, 0)
		})
	}
}

// TestEstimateForCounts_EvenDistribution verifies even distribution across courts.
// With SlowestCourtBufferPct=0 the default (10%) is applied: 2 matches *3min=6min
// per court * 1.1 = 6.6 → 7.
func TestEstimateForCounts_EvenDistribution(t *testing.T) {
	comp := newIndivComp([]string{"A", "B"}, 3, 3, "09:00")
	tourn := newTournament(1.0, 0, "", "", "")
	// 4 pool matches / 2 courts = 2 each * 3min = 6 min per court.
	// Default 10% buffer: 6 * 1.1 = 6.6 → 7.
	est := EstimateForCounts(4, 0, comp, tourn)
	assert.Equal(t, 7, est.TotalDurationMinutes)
	assert.Len(t, est.PerCourtMinutes, 2)
	// Both courts should have equal duration (balanced distribution).
	assert.Equal(t, est.PerCourtMinutes[0], est.PerCourtMinutes[1],
		"balanced fixture must produce equal per-court estimates")
}

// TestEstimateForCounts_LunchWindowStraddle verifies that when matches span the
// lunch window the total increases to accommodate the break.
// 11 matches from 11:30 at 3min/match: after 10 matches cursor=12:00, which is
// the lunch start → match 11's start is pushed to 13:00 → total > no-lunch total.
func TestEstimateForCounts_LunchWindowStraddle(t *testing.T) {
	// Use an explicit non-zero buffer (5%) so ApplyTournamentDefaults is a no-op
	// and the comparison between with/without-lunch is deterministic.
	comp := newIndivComp([]string{"A"}, 3, 3, "11:30")
	tourn := newTournament(1.0, 5, "", "1h", "") // 5% buffer, 1h lunch
	withLunch := EstimateForCounts(11, 0, comp, tourn)

	compNoLunch := newIndivComp([]string{"A"}, 3, 3, "11:30")
	tournNoLunch := newTournament(1.0, 5, "", "", "") // same but no lunch
	noLunch := EstimateForCounts(11, 0, compNoLunch, tournNoLunch)

	assert.Greater(t, withLunch.TotalDurationMinutes, noLunch.TotalDurationMinutes,
		"lunch window should increase total: withLunch=%d noLunch=%d",
		withLunch.TotalDurationMinutes, noLunch.TotalDurationMinutes)
}

// TestEstimateForCounts_NoLunchIfFinishesBefore verifies that when all matches
// complete before the lunch window starts, the total is unchanged.
func TestEstimateForCounts_NoLunchIfFinishesBefore(t *testing.T) {
	// 3 matches * 3min = 9min, starting at 09:00 → ends at 09:09, before lunch at 12:00.
	comp := newIndivComp([]string{"A"}, 3, 3, "09:00")
	tourn := newTournament(1.0, 0, "", "1h", "")
	with := EstimateForCounts(3, 0, comp, tourn)

	compNL := newIndivComp([]string{"A"}, 3, 3, "09:00")
	tournNL := newTournament(1.0, 0, "", "", "")
	without := EstimateForCounts(3, 0, compNL, tournNL)

	assert.Equal(t, without.TotalDurationMinutes, with.TotalDurationMinutes,
		"no matches fall in lunch window; totals should be equal: with=%d without=%d",
		with.TotalDurationMinutes, without.TotalDurationMinutes)
}

// TestEstimateForCounts_StartlessClosingPauseAddsNothing verifies that a
// start-less "Closing ceremony" pause leaves CeremonyMinutes at 0 and does
// not increase the total duration.
// 4 matches * 3min = 12min * 1.05 = 12.6 → 13.
func TestEstimateForCounts_StartlessClosingPauseAddsNothing(t *testing.T) {
	comp := newIndivComp([]string{"A"}, 3, 3, "09:00")
	tourn := newTournament(1.0, 5, "", "", "30m") // 5% buffer, 30m start-less closing pause
	est := EstimateForCounts(4, 0, comp, tourn)

	noPauseTourn := newTournament(1.0, 5, "", "", "")
	noPauseEst := EstimateForCounts(4, 0, comp, noPauseTourn)

	assert.Equal(t, 0, est.CeremonyMinutes)
	assert.Equal(t, noPauseEst.TotalDurationMinutes, est.TotalDurationMinutes)
	// 4 * 3 = 12 match minutes * 1.05 = 12.6 → 13.
	assert.Equal(t, 13, est.TotalDurationMinutes)
}

// TestEstimateForCounts_ClosingPauseWithStartIsSkipped verifies that a closing
// pause with an explicit Start time inside the walk pushes subsequent matches,
// growing the total by the portion of the pause the cursor meets.
func TestEstimateForCounts_ClosingPauseWithStartIsSkipped(t *testing.T) {
	comp := newIndivComp([]string{"A"}, 3, 3, "09:00")
	baseTourn := newTournament(1.0, 5, "", "", "") // 5% buffer, no pause
	baseEst := EstimateForCounts(4, 0, comp, baseTourn)

	// 4 matches from 09:00 at 3min end at 09:12. Place closing pause at 09:05 (15m length).
	// Match 1: 09:00-09:03. Match 2: 09:03-09:06. At 09:06 cursor is inside [09:05, 09:20),
	// so it skips to 09:20 (+14m met). Matches 3 & 4 finish at 09:26.
	// matchMin=12, buffer=5% -> 12.6. fixedOverhead = 26 - 12 = 14m. Total = 14 + 12.6 = 26.6 -> 27.
	withPauseTourn := &state.Tournament{
		ClockToElapsedMultiplier: 1.0,
		SlowestCourtBufferPct:    5,
		Pauses: []state.Pause{
			{Name: "Closing ceremony", Start: "09:05", Length: "15m"},
		},
	}
	withPauseEst := EstimateForCounts(4, 0, comp, withPauseTourn)

	assert.Equal(t, 0, withPauseEst.CeremonyMinutes)
	assert.Equal(t, 27, withPauseEst.TotalDurationMinutes)
	assert.Equal(t, 14, withPauseEst.TotalDurationMinutes-baseEst.TotalDurationMinutes)
}

// TestEstimateForCounts_OverlappingPausesSkipAsOne verifies that overlapping
// pauses count as one continuous break window without needing explicit merge logic.
func TestEstimateForCounts_OverlappingPausesSkipAsOne(t *testing.T) {
	comp := newIndivComp([]string{"A"}, 3, 3, "11:30")
	tournOverlapping := &state.Tournament{
		ClockToElapsedMultiplier: 1.0,
		SlowestCourtBufferPct:    10,
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:00", Length: "1h"},
			{Name: "Grading", Start: "12:30", Length: "1h15m"},
		},
	}
	tournMerged := &state.Tournament{
		ClockToElapsedMultiplier: 1.0,
		SlowestCourtBufferPct:    10,
		Pauses: []state.Pause{
			{Name: "Merged", Start: "12:00", Length: "1h45m"},
		},
	}
	estOverlapping := EstimateForCounts(12, 0, comp, tournOverlapping)
	estMerged := EstimateForCounts(12, 0, comp, tournMerged)
	assert.Equal(t, estMerged, estOverlapping,
		"overlapping pauses (12:00 1h + 12:30 1h15m) must produce the same estimate as a single 12:00 to 13:45 pause")
}

// TestEstimateForCounts_Day2PauseLeavesDay1Alone verifies that a pause configured
// for Day 2 does not affect an estimate for a Day 1 competition.
func TestEstimateForCounts_Day2PauseLeavesDay1Alone(t *testing.T) {
	comp := newIndivComp([]string{"A"}, 3, 3, "11:30")
	comp.Date = "01-05-2026"

	tournWithDay2Pause := &state.Tournament{
		Date:                     "01-05-2026",
		DurationDays:             2,
		ClockToElapsedMultiplier: 1.0,
		SlowestCourtBufferPct:    10,
		Pauses: []state.Pause{
			{Name: "Lunch", Start: "12:00", Length: "1h", Day: 2},
		},
	}
	tournNoPauses := &state.Tournament{
		Date:                     "01-05-2026",
		DurationDays:             2,
		ClockToElapsedMultiplier: 1.0,
		SlowestCourtBufferPct:    10,
	}

	estWithDay2 := EstimateForCounts(12, 0, comp, tournWithDay2Pause)
	estNoPause := EstimateForCounts(12, 0, comp, tournNoPauses)

	assert.Equal(t, estNoPause, estWithDay2,
		"Day 2 pause must not affect a Day 1 competition estimate")
}

// TestEstimateForCounts_BufferIncreasesTotal verifies that a larger
// SlowestCourtBufferPct produces a higher total than a smaller one.
// Both use explicit non-zero values so ApplyTournamentDefaults is a no-op.
func TestEstimateForCounts_BufferIncreasesTotal(t *testing.T) {
	comp := newIndivComp([]string{"A", "B"}, 3, 3, "09:00")
	tourn := newTournament(1.5, 5, "", "", "") // 5% buffer
	smallBuffer := EstimateForCounts(20, 0, comp, tourn)

	compB := newIndivComp([]string{"A", "B"}, 3, 3, "09:00")
	tournB := newTournament(1.5, 20, "", "", "") // 20% buffer
	largeBuffer := EstimateForCounts(20, 0, compB, tournB)

	assert.Greater(t, largeBuffer.TotalDurationMinutes, smallBuffer.TotalDurationMinutes,
		"20%% buffer should exceed 5%% buffer: large=%d small=%d",
		largeBuffer.TotalDurationMinutes, smallBuffer.TotalDurationMinutes)
}

// TestEstimateForCounts_BufferExcludesFixedBlocks verifies the slowest-court
// buffer is applied to MATCH time only, never to the fixed opening pause.
// 1 court, 30m opening, 10 matches × (4min×1.5=6min) = 60 match-min, 10% buffer:
//
//	total = 30 (unbuffered opening) + round(60 × 1.10) = 30 + 66 = 96.
//
// A naive "buffer everything" would give round((30+60)×1.10) = 99, so 96 vs 99
// is the discriminating assertion (Copilot review #3326905303).
func TestEstimateForCounts_BufferExcludesFixedBlocks(t *testing.T) {
	comp := newIndivComp([]string{"A"}, 4, 4, "09:00")
	tourn := newTournament(1.5, 10, "30m", "", "") // 1.5x, 10% buffer, 30m opening
	est := EstimateForCounts(10, 0, comp, tourn)
	assert.Equal(t, 96, est.TotalDurationMinutes,
		"buffer must apply to match time only (expect 30+round(60*1.1)=96, not round(90*1.1)=99)")
}

// TestEstimateForCounts_NilComp verifies that a nil competition returns a zero estimate.
func TestEstimateForCounts_NilComp(t *testing.T) {
	est := EstimateForCounts(10, 5, nil, nil)
	assert.Equal(t, ScheduleEstimate{}, est)
}

// TestEstimateForCounts_NoCourts verifies that an empty courts slice defaults to
// a single court, matching the assigners (pools.go / bracket.go) and
// EstimateSchedule's NumCourts clamp, rather than returning a zero estimate
// (Copilot review #3328447507). The result must equal the explicit 1-court case.
func TestEstimateForCounts_NoCourts(t *testing.T) {
	empty := newIndivComp([]string{}, 3, 3, "09:00")
	oneCourt := newIndivComp([]string{"A"}, 3, 3, "09:00")
	estEmpty := EstimateForCounts(10, 5, empty, nil)
	estOne := EstimateForCounts(10, 5, oneCourt, nil)

	assert.Equal(t, estOne, estEmpty, "empty courts must behave as a single court")
	assert.Greater(t, estEmpty.TotalDurationMinutes, 0, "empty-courts estimate must not be zero")
	assert.Len(t, estEmpty.PerCourtMinutes, 1, "empty courts must yield exactly one per-court entry")
}

func TestEstimateForCountsInheritsTournamentCourts(t *testing.T) {
	compEmpty := newIndivComp([]string{}, 3, 3, "09:00")
	compOne := newIndivComp([]string{"A"}, 3, 3, "09:00")
	tourn := newTournament(1.0, 10, "", "", "")
	tourn.Courts = []string{"A", "B"}

	estTwoCourts := EstimateForCounts(10, 0, compEmpty, tourn)
	estOneCourt := EstimateForCounts(10, 0, compOne, tourn)

	assert.Less(t, estTwoCourts.TotalDurationMinutes, estOneCourt.TotalDurationMinutes,
		"two courts sharing bouts must reduce total duration vs single court")
	assert.Len(t, estTwoCourts.PerCourtMinutes, 2, "must have per-court minutes for both inherited courts")
}

// TestEstimateForCounts_NegativeCountsClamped verifies negative match counts are
// clamped to 0 rather than producing negative/nonsensical durations
// (Copilot review #3326935837). Co-located with the other EstimateForCounts
// tests (#3328458142).
func TestEstimateForCounts_NegativeCountsClamped(t *testing.T) {
	comp := newIndivComp([]string{"A"}, 4, 4, "09:00")
	tourn := newTournament(1.5, 10, "", "", "")
	neg := EstimateForCounts(-5, -3, comp, tourn)
	zero := EstimateForCounts(0, 0, comp, tourn)
	assert.Equal(t, zero.TotalDurationMinutes, neg.TotalDurationMinutes,
		"negative counts must clamp to 0 (same as the empty estimate)")
	assert.GreaterOrEqual(t, neg.TotalDurationMinutes, 0, "duration must never be negative")
}

// TestEstimateForCounts_CourtsClampedToMax verifies an oversized Courts slice is
// clamped to MaxCourts, guarding the per-court allocations against
// a malformed/hostile Competition, same defensive bound as EstimateSchedule
// (Copilot review #3328458139).
func TestEstimateForCounts_CourtsClampedToMax(t *testing.T) {
	courts := make([]string, MaxCourts+50)
	for i := range courts {
		courts[i] = fmt.Sprintf("C%d", i)
	}
	comp := &state.Competition{Kind: "individual", Courts: courts, PoolMatchDurationSeconds: 180, StartTime: "09:00"}
	est := EstimateForCounts(100, 0, comp, newTournament(1.5, 10, "", "", ""))
	assert.Len(t, est.PerCourtMinutes, MaxCourts,
		"oversized Courts slice must clamp per-court entries to MaxCourts")
}

// ---------------------------------------------------------------------------
// Step 3: balanced fixture cross-path equality test
// ---------------------------------------------------------------------------

// TestEstimateForCountsVsSlotAssigner_Balanced asserts the cross-path
// relationship between EstimateForCounts (pre-draw) and assignPoolMatchSlotsFrom's
// end-cursor (post-draw) for a perfectly balanced fixture: they differ ONLY by
// the slowest-court buffer, which EstimateForCounts applies and the slot
// assigner does not. So EstimateForCounts.Total == round(slotDuration × (1 +
// buffer/100)).
//
// NOTE the buffer is set explicitly to 10 here: a zero buffer is unreachable
// because EstimateForCounts runs ApplyTournamentDefaults, which rewrites 0 → 10%
// (a true unbuffered EstimateForCounts cannot exist). The fixture uses
// integer-clean durations (4min × 1.5 = 6min/match) and a meaningful magnitude
// (10 matches/court = 60min) so the relationship is exercised, not coincidental.
func TestEstimateForCountsVsSlotAssigner_Balanced(t *testing.T) {
	const bufferPct = 10
	comp := &state.Competition{
		Kind:                     "individual",
		Courts:                   []string{"A", "B"},
		PoolMatchDurationSeconds: 240,
		StartTime:                "09:00",
	}
	tournament := &state.Tournament{
		ClockToElapsedMultiplier: 1.5,
		SlowestCourtBufferPct:    bufferPct, // explicit so ApplyTournamentDefaults is a no-op
	}

	// Balanced fixture: 20 pool matches, 10 per court.
	matches := make([]state.MatchResult, 0, 20)
	for i := range 10 {
		matches = append(matches,
			state.MatchResult{ID: fmt.Sprintf("A-%d", i), Court: "A"},
			state.MatchResult{ID: fmt.Sprintf("B-%d", i), Court: "B"})
	}
	clock := newDayClock(comp, tournament)
	_, ends := assignPoolMatchSlotsFrom(matches, clock, nil)

	slotDuration := ends.latest(clock.start).Sub(clock.start).Minutes() // unbuffered (slot assigner ignores buffer)
	expected := int(math.Round(slotDuration * (1 + float64(bufferPct)/100)))

	est := EstimateForCounts(20, 0, comp, tournament)
	// EstimateForCounts == buffered slot duration. Allow 1 minute rounding tolerance.
	delta := est.TotalDurationMinutes - expected
	if delta < 0 {
		delta = -delta
	}
	assert.LessOrEqual(t, delta, 1,
		"EstimateForCounts (%d) should equal buffered slot-assigner duration (%d) for balanced fixture",
		est.TotalDurationMinutes, expected)
}

// The count-based estimate (EstimateForCounts, kept for Swiss, a league above
// maxLaidOutLeague and settings the draw refuses) shares the matches evenly and
// walks each shiaijo past its own pauses. These cases were the shared table's
// replayCourt cases, whose browser copy is gone: a start inside a pause,
// overlapping pauses, the allowance on match time only, a finish after
// midnight, and each shiaijo skipping only the pauses that hold it. Matches
// take exactly their clock minutes (multiplier 1.0); the allowance is 10%.
func TestEstimateForCounts_PausesAllowanceAndMidnight(t *testing.T) {
	pause := func(start, length string, courts ...string) state.Pause {
		return state.Pause{Name: "P " + start, Start: start, Length: length, Courts: courts}
	}
	cases := []struct {
		name          string
		start         string
		courts        []string
		pool, ko      int
		poolMin       int
		koMin         int
		pauses        []state.Pause
		wantTotal     int
		wantPerCourts []int
	}{
		// 2 x 20m = 40m of matches, +10% allowance.
		{name: "allowance on match time", start: "09:00", courts: []string{"A"}, pool: 2, poolMin: 20,
			wantTotal: 44, wantPerCourts: []int{44}},
		// Starts inside lunch: 45m waiting (no allowance) + 10m x 1.1.
		{name: "a start inside a pause waits for its end", start: "12:15", courts: []string{"A"}, pool: 1, poolMin: 10,
			pauses: []state.Pause{pause("12:00", "1h")}, wantTotal: 56, wantPerCourts: []int{56}},
		// 12:10 -> 12:45 -> 13:15: 65m waiting + 11.
		{name: "overlapping pauses join", start: "12:10", courts: []string{"A"}, pool: 1, poolMin: 10,
			pauses: []state.Pause{pause("12:00", "45m"), pause("12:30", "45m")}, wantTotal: 76, wantPerCourts: []int{76}},
		// Pools then knockout on one cursor: 11:00, 11:20, knockout 11:40,
		// then 12:10 waits to 13:00 and ends 13:30: 50m waiting + 100m x 1.1.
		{name: "pools then knockout through a pause", start: "11:00", courts: []string{"A"},
			pool: 2, poolMin: 20, ko: 2, koMin: 30,
			pauses: []state.Pause{pause("12:00", "1h")}, wantTotal: 160, wantPerCourts: []int{160}},
		// 23:00 + 80m x 1.1 ends at 00:28 the next day, never wrapped.
		{name: "a finish after midnight", start: "23:00", courts: []string{"A"}, pool: 2, poolMin: 40,
			wantTotal: 88, wantPerCourts: []int{88}},
		// 23:00 -> 23:40 waits to 23:50 -> 00:30: 10m waiting + 88.
		{name: "past midnight through a pause", start: "23:00", courts: []string{"A"}, pool: 2, poolMin: 40,
			pauses: []state.Pause{pause("23:20", "30m")}, wantTotal: 98, wantPerCourts: []int{98}},
		// Two matches each: A runs 11:50 and 12:00 straight through; B's
		// second waits for its lunch, 60m + 22.
		{name: "each shiaijo skips only its own pauses", start: "11:50", courts: []string{"A", "B"}, pool: 4, poolMin: 10,
			pauses: []state.Pause{pause("12:00", "1h", "B")}, wantTotal: 82, wantPerCourts: []int{22, 82}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			comp := newIndivComp(tc.courts, tc.poolMin, tc.koMin, tc.start)
			tourn := &state.Tournament{
				ClockToElapsedMultiplier: 1.0, SlowestCourtBufferPct: 10,
				Courts: tc.courts, Pauses: tc.pauses,
			}
			est := EstimateForCounts(tc.pool, tc.ko, comp, tourn)
			assert.Equal(t, tc.wantTotal, est.TotalDurationMinutes)
			assert.Equal(t, tc.wantPerCourts, est.PerCourtMinutes)
		})
	}
}

// A kachinuki competition's best, average and worst cases each walk the same
// pause with their own match length. Team of 3, 2-minute bouts: 8, 11 and 14
// minutes a match. From 11:40 with lunch at 12:00, the best case's three
// matches end 12:04 (24m + 10%), the average's third waits to 13:00 and ends
// 13:11 (58m waiting + 33m x 1.1), the worst's ends 13:14 (52m + 42m x 1.1).
func TestEstimateForCounts_KachinukiRangeThroughAPause(t *testing.T) {
	comp := &state.Competition{
		Kind: "team", TeamSize: 3, TeamMatchType: state.TeamMatchTypeKachinuki,
		Courts: []string{"A"}, PoolMatchDurationSeconds: 120, KnockoutMatchDurationSeconds: 120, StartTime: "11:40",
	}
	tourn := &state.Tournament{
		ClockToElapsedMultiplier: 1.0, SlowestCourtBufferPct: 10, Courts: []string{"A"},
		Pauses: []state.Pause{{Name: "Lunch", Start: "12:00", Length: "1h"}},
	}
	est := EstimateForCounts(3, 0, comp, tourn)
	assert.Equal(t, 26, est.BestCaseMinutes)
	assert.Equal(t, 94, est.TotalDurationMinutes)
	assert.Equal(t, 98, est.WorstCaseMinutes)
}
