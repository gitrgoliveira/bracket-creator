package engine

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// ---------------------------------------------------------------------------
// Unit tests for EstimateScheduleForCompetition
// ---------------------------------------------------------------------------

// TestEstimateScheduleForCompetition_UnknownComp verifies that a missing
// competition returns *NotFoundError (HTTP 404 sentinel).
func TestEstimateScheduleForCompetition_UnknownComp(t *testing.T) {
	eng, _, _ := setupTestEngine(t)

	_, err := eng.EstimateScheduleForCompetition("no-such-comp")
	require.Error(t, err)
	var nfe *NotFoundError
	assert.ErrorAs(t, err, &nfe, "unknown compID must return NotFoundError")
}

// TestEstimateScheduleForCompetition_KnockoutOnly verifies a knockout-only
// competition: no pool matches, bracket over all players.
func TestEstimateScheduleForCompetition_KnockoutOnly(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "est-knockout"

	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:                           compID,
		Format:                       state.CompFormatKnockout,
		Kind:                         "individual",
		Courts:                       []string{"A"},
		StartTime:                    "09:00",
		PoolMatchDurationSeconds:     180,
		KnockoutMatchDurationSeconds: 300,
		Status:                       state.CompStatusSetup,
	}))
	// 8 players → NextPow2(8)=8, bracket matches = 8-1 = 7.
	saveTestParticipants(t, store, compID, []string{"P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"})

	est, err := eng.EstimateScheduleForCompetition(compID)
	require.NoError(t, err)
	// Must be non-zero (7 knockout matches × some duration > 0).
	assert.Greater(t, est.TotalDurationMinutes, 0)
	assert.Len(t, est.PerCourtMinutes, 1)

	// Cross-check: direct call with derived counts must match.
	comp, _ := store.LoadCompetition(compID)
	tourn, _ := store.LoadTournament()
	direct := EstimateForCounts(0, 7, comp, tourn)
	assert.Equal(t, direct.TotalDurationMinutes, est.TotalDurationMinutes,
		"EstimateScheduleForCompetition must agree with direct EstimateForCounts(0,7)")
}

// TestEstimateScheduleForCompetition_Mixed verifies a mixed (Pools + Knockout)
// competition: pool AND knockout matches contribute.
func TestEstimateScheduleForCompetition_Mixed(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "est-mixed"

	// 9 players, poolSize 3 min-mode, RR, 2 winners → 3 pools of 3,
	// pool matches = 3*C(3,2)=9, bracket = bracketMatchCount(6)=5
	// (pow2=8, byes=2 distributed to top seeds, mp-sess, so real=N-1=5).
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:                           compID,
		Format:                       state.CompFormatMixed,
		Kind:                         "individual",
		PoolSize:                     3,
		PoolSizeMode:                 "min",
		PoolWinners:                  2,
		RoundRobin:                   true,
		Courts:                       []string{"A"},
		StartTime:                    "09:00",
		PoolMatchDurationSeconds:     180,
		KnockoutMatchDurationSeconds: 300,
		Status:                       state.CompStatusSetup,
	}))
	saveTestParticipants(t, store, compID, []string{
		"Alice", "Bob", "Charlie", "Dave", "Eve", "Frank", "Grace", "Hank", "Ivy",
	})

	est, err := eng.EstimateScheduleForCompetition(compID)
	require.NoError(t, err)
	assert.Greater(t, est.TotalDurationMinutes, 0)

	// Cross-check: direct call with expected counts must match.
	// 3 pools × 2 winners = 6 finalists; bracketMatchCount(6) = 5
	// (pow2=8, byes=2 distributed to top seeds, mp-sess, so real=N-1=5).
	comp, _ := store.LoadCompetition(compID)
	tourn, _ := store.LoadTournament()
	direct := EstimateForCounts(9, 5, comp, tourn)
	assert.Equal(t, direct.TotalDurationMinutes, est.TotalDurationMinutes,
		"EstimateScheduleForCompetition must agree with direct EstimateForCounts(9,5)")
}

// TestEstimateScheduleForCompetition_League verifies a league-format
// competition: all participants in one pool, no knockout.
func TestEstimateScheduleForCompetition_League(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "est-league"

	// 5 players → C(5,2)=10 pool matches, 0 knockout.
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:                       compID,
		Format:                   state.CompFormatLeague,
		Kind:                     "individual",
		Courts:                   []string{"A"},
		StartTime:                "09:00",
		PoolMatchDurationSeconds: 180,
		Status:                   state.CompStatusSetup,
	}))
	saveTestParticipants(t, store, compID, []string{"A", "B", "C", "D", "E"})

	est, err := eng.EstimateScheduleForCompetition(compID)
	require.NoError(t, err)
	assert.Greater(t, est.TotalDurationMinutes, 0)

	comp, _ := store.LoadCompetition(compID)
	tourn, _ := store.LoadTournament()
	direct := EstimateForCounts(10, 0, comp, tourn)
	assert.Equal(t, direct.TotalDurationMinutes, est.TotalDurationMinutes,
		"EstimateScheduleForCompetition must agree with direct EstimateForCounts(10,0)")
}

// TestEstimateScheduleForCompetition_Swiss verifies a Swiss-format competition:
// swissRounds * ceil(n/2) pool matches, no knockout.
func TestEstimateScheduleForCompetition_Swiss(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "est-swiss"

	// 8 players, 3 rounds → 3 * 4 = 12 pool matches.
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:                       compID,
		Format:                   state.CompFormatSwiss,
		Kind:                     "individual",
		SwissRounds:              3,
		Courts:                   []string{"A"},
		StartTime:                "09:00",
		PoolMatchDurationSeconds: 180,
		Status:                   state.CompStatusSetup,
	}))
	saveTestParticipants(t, store, compID, []string{"P1", "P2", "P3", "P4", "P5", "P6", "P7", "P8"})

	est, err := eng.EstimateScheduleForCompetition(compID)
	require.NoError(t, err)
	assert.Greater(t, est.TotalDurationMinutes, 0)

	comp, _ := store.LoadCompetition(compID)
	tourn, _ := store.LoadTournament()
	direct := EstimateForCounts(12, 0, comp, tourn)
	assert.Equal(t, direct.TotalDurationMinutes, est.TotalDurationMinutes,
		"EstimateScheduleForCompetition must agree with direct EstimateForCounts(12,0)")
}

// TestEstimateScheduleForCompetition_ZeroParticipants verifies that a
// competition with no participants returns a zero estimate (not an error).
func TestEstimateScheduleForCompetition_ZeroParticipants(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "est-empty"

	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:     compID,
		Format: state.CompFormatMixed,
		Courts: []string{"A"},
		Status: state.CompStatusSetup,
	}))
	// Deliberately no participants saved.

	est, err := eng.EstimateScheduleForCompetition(compID)
	require.NoError(t, err)
	// Zero participants → zero matches → opening-block-only or zero duration.
	// The important contract is: no error returned.
	assert.GreaterOrEqual(t, est.TotalDurationMinutes, 0)
}

// ---------------------------------------------------------------------------
// Finding 1: check-in filter applied in estimateParticipantCount
// ---------------------------------------------------------------------------

// TestEstimateParticipantCount_CheckInFilter verifies that when CheckInEnabled is
// true and at least one player is checked in, estimateParticipantCount returns
// only the checked-in count, mirroring filterCheckedIn (competition.go:387).
//
// Opt-in semantics: if nobody is checked in, the full roster is returned.
//
// Player counts chosen to be powers-of-2 so bracketMatchCount is the same
// regardless of Finding 3's fix (players-1 == NextPow2(players)-1 for
// power-of-2 inputs), keeping this test independent of that finding.
func TestEstimateParticipantCount_CheckInFilter(t *testing.T) {
	t.Run("some checked in: estimate uses filtered count", func(t *testing.T) {
		eng, store, _ := setupTestEngine(t)
		compID := "est-checkin-some"

		require.NoError(t, store.SaveCompetition(&state.Competition{
			ID:                           compID,
			Format:                       state.CompFormatKnockout,
			Kind:                         "individual",
			Courts:                       []string{"A"},
			StartTime:                    "09:00",
			KnockoutMatchDurationSeconds: 300,
			Status:                       state.CompStatusSetup,
			CheckInEnabled:               true,
		}))
		// 8 registered, only 4 checked in.
		// 4 → bracketMatchCount(4) = 3 (power-of-2, same under any formula).
		// 8 → bracketMatchCount(8) = 7 (power-of-2, same under any formula).
		// The buggy (unfixed) code uses 8 players → 7 bouts; the fix uses 4 → 3.
		saveParticipantsWithCheckIn(t, store, compID,
			[]string{"Alice", "Bob", "Charlie", "Dave", "Eve", "Frank", "Grace", "Hank"},
			map[string]bool{"Alice": true, "Bob": true, "Charlie": true, "Dave": true},
		)

		est, err := eng.EstimateScheduleForCompetition(compID)
		require.NoError(t, err)

		// Cross-check: estimate must equal direct call with 4 players (3 bouts).
		comp, _ := store.LoadCompetition(compID)
		tourn, _ := store.LoadTournament()
		direct4 := EstimateForCounts(0, 3, comp, tourn)
		direct8 := EstimateForCounts(0, 7, comp, tourn)
		assert.Equal(t, direct4.TotalDurationMinutes, est.TotalDurationMinutes,
			"with 4 checked-in players the estimate must use filtered count (4, 3 bouts), not full roster (8, 7 bouts)")
		assert.NotEqual(t, direct8.TotalDurationMinutes, est.TotalDurationMinutes,
			"estimate must NOT match the unfiltered 8-player count")
	})

	t.Run("nobody checked in: full roster used (opt-in fallback)", func(t *testing.T) {
		eng, store, _ := setupTestEngine(t)
		compID := "est-checkin-none"

		require.NoError(t, store.SaveCompetition(&state.Competition{
			ID:                           compID,
			Format:                       state.CompFormatKnockout,
			Kind:                         "individual",
			Courts:                       []string{"A"},
			StartTime:                    "09:00",
			KnockoutMatchDurationSeconds: 300,
			Status:                       state.CompStatusSetup,
			CheckInEnabled:               true,
		}))
		// 8 players, none checked in → opt-in fallback returns all 8.
		// bracketMatchCount(8)=7 under any formula (power-of-2).
		saveParticipantsWithCheckIn(t, store, compID,
			[]string{"Alice", "Bob", "Charlie", "Dave", "Eve", "Frank", "Grace", "Hank"},
			map[string]bool{},
		)

		est, err := eng.EstimateScheduleForCompetition(compID)
		require.NoError(t, err)

		// 8 players knockout: bracketMatchCount(8) = 7 (power-of-2, any formula).
		comp, _ := store.LoadCompetition(compID)
		tourn, _ := store.LoadTournament()
		direct := EstimateForCounts(0, 7, comp, tourn)
		assert.Equal(t, direct.TotalDurationMinutes, est.TotalDurationMinutes,
			"with nobody checked in, full roster of 8 must be used")
	})

	t.Run("check-in disabled: full roster always used", func(t *testing.T) {
		eng, store, _ := setupTestEngine(t)
		compID := "est-checkin-disabled"

		require.NoError(t, store.SaveCompetition(&state.Competition{
			ID:                           compID,
			Format:                       state.CompFormatKnockout,
			Kind:                         "individual",
			Courts:                       []string{"A"},
			StartTime:                    "09:00",
			KnockoutMatchDurationSeconds: 300,
			Status:                       state.CompStatusSetup,
			CheckInEnabled:               false, // disabled
		}))
		// 4 checked in of 8, but CheckInEnabled=false → all 8 used.
		saveParticipantsWithCheckIn(t, store, compID,
			[]string{"Alice", "Bob", "Charlie", "Dave", "Eve", "Frank", "Grace", "Hank"},
			map[string]bool{"Alice": true, "Bob": true, "Charlie": true, "Dave": true},
		)

		est, err := eng.EstimateScheduleForCompetition(compID)
		require.NoError(t, err)

		// bracketMatchCount(8) = 7 (power-of-2, any formula).
		comp, _ := store.LoadCompetition(compID)
		tourn, _ := store.LoadTournament()
		direct := EstimateForCounts(0, 7, comp, tourn)
		assert.Equal(t, direct.TotalDurationMinutes, est.TotalDurationMinutes,
			"with CheckInEnabled=false, all 8 participants must be used")
	})
}

// ---------------------------------------------------------------------------
// Integration cross-check: bracket count vs real draw pipeline
// ---------------------------------------------------------------------------

// TestEstimateMatchCounts_vs_RealKnockoutDraw validates that
// helper.EstimateMatchCounts' bracket count equals the number of REAL (non-bye)
// bracket matches generated by generateKnockout (the real draw engine).
//
// bracketMatchCount returns the count of court-time-consuming bracket matches
// (those NOT auto-marked Completed at generation time), not NextPow2(players)-1
// (total slot count). Since mp-5ng7 the draw uses StandardSeeding +
// CreateBalancedTree + TreeToLeafArray, clustering structural byes where the
// tree is asymmetric. This produces "" vs "" double-bye slots and later-round
// "" vs "Winner of…" latent byes, all auto-completed at generation time so
// they do not consume court time. The real count remains the N-1 identity.
//
// The test runs the REAL draw pipeline via eng.StartCompetition, counts the
// non-auto-resolved matches (Status != Completed at generation time), and
// asserts it equals the estimator's count.
func TestEstimateMatchCounts_vs_RealKnockoutDraw(t *testing.T) {
	tests := []struct {
		name        string
		compID      string // alphanumeric/hyphen only, no spaces or parens
		playerCount int
		wantBracket int // real court-time matches = N-1 (distributed byes)
	}{
		// Power-of-2: no byes → all N-1 slots are real.
		{"4 players (power-of-2, no byes)", "knockout-4p", 4, 3},
		{"8 players (power-of-2, no byes)", "knockout-8p", 8, 7},
		{"16 players (power-of-2)", "knockout-16p", 16, 15},
		// Non-power-of-2: byes are distributed to top seeds, never paired, so the
		// court-time count is N-1.
		// N=5: pow2=8, byes=3 distributed → real=N-1=4.
		{"5 players (byes to top seeds, 4 real)", "knockout-5p", 5, 4},
		// N=12: pow2=16, byes=4 distributed → real=N-1=11.
		{"12 players (needs byes, pads to 16)", "knockout-12p", 12, 11},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			eng, store, _ := setupTestEngine(t)
			compID := tc.compID

			require.NoError(t, store.SaveCompetition(&state.Competition{
				ID:        compID,
				Format:    state.CompFormatKnockout,
				Kind:      "individual",
				Courts:    []string{"A"},
				StartTime: "09:00",
				Status:    state.CompStatusSetup,
			}))

			names := make([]string, tc.playerCount)
			for i := range names {
				names[i] = "Player" + string(rune('A'+i%26))
			}
			saveTestParticipants(t, store, compID, names)

			require.NoError(t, eng.StartCompetition(compID))

			bracket, err := store.LoadBracket(compID)
			require.NoError(t, err)
			require.NotNil(t, bracket)

			// Count only non-auto-resolved (real court-time-consuming) matches.
			// Auto-resolved byes have Status==Completed at generation time
			// (bracket.go:102-111) and do NOT advance the court cursor
			// (scheduler_slots.go:286-291). The estimator must only count real bouts.
			realPlayableCount := 0
			for _, round := range bracket.Rounds {
				for _, m := range round {
					if m.Status != state.MatchStatusCompleted {
						realPlayableCount++
					}
				}
			}

			// Verify the estimator formula matches the real draw.
			assert.Equal(t, tc.wantBracket, realPlayableCount,
				"real non-bye bracket match count for %d players should be %d",
				tc.playerCount, tc.wantBracket)

			// Verify EstimateMatchCounts agrees with real playable count.
			poolCount, knockoutCount, err := helper.EstimateMatchCounts(helper.EstimateMatchCountsInput{
				Format:      state.CompFormatKnockout,
				PlayerCount: tc.playerCount,
			})
			require.NoError(t, err)
			assert.Equal(t, 0, poolCount, "knockout-only must have 0 pool matches")
			assert.Equal(t, realPlayableCount, knockoutCount,
				"EstimateMatchCounts bracket count must match real non-bye match count for %d players", tc.playerCount)
		})
	}
}

// TestEstimateMatchCounts_vs_RealMixedDraw validates that
// helper.EstimateMatchCounts' pool AND bracket counts match the real draw
// pipeline for a mixed (Pools + Knockout) competition with full round-robin.
//
// This is the full mixed-format residual-risk guard: both the pool count
// formula and the bracket count formula are exercised against real code.
//
// wantBracket is the count of court-time-consuming bracket matches (Status !=
// Completed at generation time). For power-of-2 finalist counts this equals
// players-1 (no byes); for non-power-of-2 counts with paired byes it differs.
func TestEstimateMatchCounts_vs_RealMixedDraw(t *testing.T) {
	tests := []struct {
		name         string
		compID       string // alphanumeric/hyphen only, no spaces or parens
		playerCount  int
		poolSize     int
		poolSizeMode string
		poolWinners  int
		roundRobin   bool
		wantPools    int // expected pool match count from estimator
		wantBracket  int // court-time-consuming bracket matches (excl. auto-resolved byes)
	}{
		{
			// 6 players, poolSize 3 min-mode, RR, 2 winners.
			// 2 pools of 3 → pool matches: 2*C(3,2)=6; finalists=4, bracketMatchCount(4)=3.
			name: "6p size3 min rr winners2", compID: "mixed-6p-s3",
			playerCount: 6, poolSize: 3, poolSizeMode: "min", poolWinners: 2, roundRobin: true,
			wantPools: 6, wantBracket: 3,
		},
		{
			// 9 players, poolSize 3 min-mode, RR, 2 winners.
			// 3 pools of 3 → pool matches: 3*C(3,2)=9; finalists=6, bracketMatchCount(6)=5.
			// (pow2=8, byes=2 distributed to top seeds, mp-sess, so real=N-1=5)
			name: "9p size3 min rr winners2", compID: "mixed-9p-s3",
			playerCount: 9, poolSize: 3, poolSizeMode: "min", poolWinners: 2, roundRobin: true,
			wantPools: 9, wantBracket: 5,
		},
		{
			// 12 players, poolSize 4 min-mode, RR, 2 winners.
			// 3 pools of 4 → pool matches: 3*C(4,2)=18; finalists=6, bracketMatchCount(6)=5.
			name: "12p size4 min rr winners2", compID: "mixed-12p-s4",
			playerCount: 12, poolSize: 4, poolSizeMode: "min", poolWinners: 2, roundRobin: true,
			wantPools: 18, wantBracket: 5,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			eng, store, _ := setupTestEngine(t)
			compID := tc.compID

			require.NoError(t, store.SaveCompetition(&state.Competition{
				ID:           compID,
				Format:       state.CompFormatMixed,
				Kind:         "individual",
				PoolSize:     tc.poolSize,
				PoolSizeMode: tc.poolSizeMode,
				PoolWinners:  tc.poolWinners,
				RoundRobin:   tc.roundRobin,
				Courts:       []string{"A"},
				StartTime:    "09:00",
				Status:       state.CompStatusSetup,
			}))

			names := make([]string, tc.playerCount)
			for i := range names {
				names[i] = "Player" + string(rune('A'+i%26))
			}
			saveTestParticipants(t, store, compID, names)

			require.NoError(t, eng.StartCompetition(compID))

			// Count real pool matches.
			poolMatches, err := store.LoadPoolMatches(compID)
			require.NoError(t, err)
			realPoolCount := len(poolMatches)

			poolCount, knockoutCount, err := helper.EstimateMatchCounts(helper.EstimateMatchCountsInput{
				Format:       state.CompFormatMixed,
				PlayerCount:  tc.playerCount,
				PoolSize:     tc.poolSize,
				PoolSizeMode: tc.poolSizeMode,
				PoolWinners:  tc.poolWinners,
				RoundRobin:   tc.roundRobin,
			})
			require.NoError(t, err)

			assert.Equal(t, realPoolCount, poolCount,
				"estimator pool count must match pool-matches.csv length for %s", tc.name)
			assert.Equal(t, tc.wantPools, poolCount,
				"pool count should be %d for %s", tc.wantPools, tc.name)
			assert.Equal(t, tc.wantBracket, knockoutCount,
				"bracket count should be %d for %s", tc.wantBracket, tc.name)

			// Complete all pool matches and start the knockout to validate the
			// bracket count against the real bracket.
			for i := range poolMatches {
				poolMatches[i].Status = state.MatchStatusCompleted
				poolMatches[i].Winner = poolMatches[i].SideA
			}
			require.NoError(t, store.SavePoolMatches(compID, poolMatches))

			var numPools int
			if tc.poolSizeMode == "max" {
				numPools = (tc.playerCount + tc.poolSize - 1) / tc.poolSize
			} else {
				numPools = tc.playerCount / tc.poolSize
			}
			finalists := numPools * tc.poolWinners

			eng2, store2, _ := setupTestEngine(t)
			bracketCompID := "bracket-" + tc.compID
			require.NoError(t, store2.SaveCompetition(&state.Competition{
				ID:        bracketCompID,
				Format:    state.CompFormatKnockout,
				Kind:      "individual",
				Courts:    []string{"A"},
				StartTime: "09:00",
				Status:    state.CompStatusSetup,
			}))
			finalistNames := make([]string, finalists)
			for i := range finalistNames {
				finalistNames[i] = "Finalist" + string(rune('A'+i%26))
			}
			saveTestParticipants(t, store2, bracketCompID, finalistNames)
			require.NoError(t, eng2.StartCompetition(bracketCompID))

			bracket, err := store2.LoadBracket(bracketCompID)
			require.NoError(t, err)
			require.NotNil(t, bracket)

			// Count only non-auto-resolved (real) matches, same as
			// TestEstimateMatchCounts_vs_RealKnockoutDraw (Finding 3).
			realPlayableCount := 0
			for _, round := range bracket.Rounds {
				for _, m := range round {
					if m.Status != state.MatchStatusCompleted {
						realPlayableCount++
					}
				}
			}

			assert.Equal(t, tc.wantBracket, realPlayableCount,
				"real non-bye bracket match count for %d finalists should be %d (case %s)",
				finalists, tc.wantBracket, tc.name)
			assert.Equal(t, knockoutCount, realPlayableCount,
				"EstimateMatchCounts bracket count must match real non-bye match count for %d finalists",
				finalists)
		})
	}
}

// TestEstimateForCounts_KachinukiRange_Golden pins EstimateForCounts's
// kachinuki best/avg/worst output for a fixed config, so the F7 one-pass walk
// refactor is proven bit-identical: the numbers below were captured from the
// three-separate-walks implementation and must not move (mp-gmcg review F7).
func TestEstimateForCounts_KachinukiRange_Golden(t *testing.T) {
	comp := &state.Competition{
		ID:                           "est-kachinuki",
		Format:                       state.CompFormatMixed,
		Kind:                         "team",
		TeamMatchType:                state.TeamMatchTypeKachinuki,
		TeamSize:                     5,
		Courts:                       []string{"A", "B"},
		StartTime:                    "09:00",
		PoolMatchDurationSeconds:     180,
		KnockoutMatchDurationSeconds: 300,
		Status:                       state.CompStatusSetup,
	}
	tourn := &state.Tournament{}
	state.ApplyTournamentDefaults(tourn)

	got := EstimateForCounts(9, 5, comp, tourn)

	// Strict ordering is the load-bearing invariant of the three scenarios.
	assert.Less(t, got.BestCaseMinutes, got.TotalDurationMinutes, "best < avg")
	assert.Less(t, got.TotalDurationMinutes, got.WorstCaseMinutes, "avg < worst")
	// Golden values, captured from the three-separate-walks implementation.
	assert.Equal(t, 287, got.BestCaseMinutes)
	assert.Equal(t, 404, got.TotalDurationMinutes)
	assert.Equal(t, 520, got.WorstCaseMinutes)
	assert.Equal(t, []int{404, 297}, got.PerCourtMinutes)
}

// TestCountForEstimate pins the one count rule: the larger of the expected
// count and the counted roster, "expected" only while the expected count is
// the larger (an equal count is the roster's).
func TestCountForEstimate(t *testing.T) {
	cases := []struct {
		expected, counted int
		wantN             int
		wantSource        string
	}{
		{0, 0, 0, ParticipantsSourceRoster},
		{40, 0, 40, ParticipantsSourceExpected},
		{40, 12, 40, ParticipantsSourceExpected},
		{40, 50, 50, ParticipantsSourceRoster},
		{40, 40, 40, ParticipantsSourceRoster},
		{0, 9, 9, ParticipantsSourceRoster},
	}
	for _, tc := range cases {
		n, source := countForEstimate(tc.expected, tc.counted)
		assert.Equal(t, tc.wantN, n, "expected=%d counted=%d", tc.expected, tc.counted)
		assert.Equal(t, tc.wantSource, source, "expected=%d counted=%d", tc.expected, tc.counted)
	}
}

// estimateForPlayerCount is the estimate EstimateScheduleForCompetition must
// give for n entries: the match counts for n, then EstimateForCounts.
func estimateForPlayerCount(t *testing.T, comp *state.Competition, tourn *state.Tournament, n int) ScheduleEstimate {
	t.Helper()
	poolCount, knockoutCount, err := helper.EstimateMatchCounts(helper.EstimateMatchCountsInput{
		Format:           comp.Format,
		PlayerCount:      n,
		PoolSize:         comp.PoolSize,
		PoolSizeMode:     comp.PoolSizeMode,
		PoolWinners:      comp.EffectivePoolWinners(),
		RoundRobin:       comp.RoundRobin,
		SwissRounds:      comp.SwissRounds,
		ExtraQualifiers:  comp.ExtraQualifiers,
		SingleThirdPlace: comp.RequiresSingleThirdPlace(),
		Draft:            comp == nil || comp.Status == state.CompStatusSetup || comp.Status == "",
	})
	require.NoError(t, err)
	return EstimateForCounts(poolCount, knockoutCount, comp, tourn)
}

// TestEstimateScheduleForCompetition_ExpectedParticipants drives the stored
// expected count through the per-competition estimate: it is weighed against
// the counted roster (checked in, when check-in applies) only in setup, and the
// answer says which count it used.
func TestEstimateScheduleForCompetition_ExpectedParticipants(t *testing.T) {
	cases := []struct {
		name       string
		status     state.CompetitionStatus
		kind       string
		teamSize   int
		checkIn    bool
		expected   int
		registered int
		checkedIn  int
		wantN      int
		wantSource string
	}{
		{name: "expected 40, nobody registered", status: state.CompStatusSetup, expected: 40, wantN: 40, wantSource: "expected"},
		{name: "12 registered of 40 expected", status: state.CompStatusSetup, expected: 40, registered: 12, wantN: 40, wantSource: "expected"},
		{name: "50 registered past 40 expected", status: state.CompStatusSetup, expected: 40, registered: 50, wantN: 50, wantSource: "roster"},
		{name: "check-in on, nobody checked in, 40 expected", status: state.CompStatusSetup, checkIn: true, expected: 40, registered: 12, wantN: 40, wantSource: "expected"},
		{name: "check-in on, 5 of 50 checked in, 40 expected", status: state.CompStatusSetup, checkIn: true, expected: 40, registered: 50, checkedIn: 5, wantN: 40, wantSource: "expected"},
		{name: "draw ready: 30 drawn, 40 expected", status: state.CompStatusDrawReady, expected: 40, registered: 30, wantN: 30, wantSource: "roster"},
		{name: "no expected count, 10 registered", status: state.CompStatusSetup, registered: 10, wantN: 10, wantSource: "roster"},
		{name: "team competition: 6 teams expected, 2 entered", status: state.CompStatusSetup, kind: "team", teamSize: 3, expected: 6, registered: 2, wantN: 6, wantSource: "expected"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			eng, store, _ := setupTestEngine(t)
			const compID = "est-expected"
			kind := tc.kind
			if kind == "" {
				kind = "individual"
			}
			require.NoError(t, store.SaveCompetition(&state.Competition{
				ID:                           compID,
				Format:                       state.CompFormatKnockout,
				Kind:                         kind,
				TeamSize:                     tc.teamSize,
				Courts:                       []string{"A"},
				StartTime:                    "09:00",
				KnockoutMatchDurationSeconds: 300,
				Status:                       tc.status,
				CheckInEnabled:               tc.checkIn,
				ExpectedParticipants:         tc.expected,
			}))
			names := make([]string, tc.registered)
			checked := map[string]bool{}
			for i := range names {
				names[i] = fmt.Sprintf("P%02d", i+1)
				if i < tc.checkedIn {
					checked[names[i]] = true
				}
			}
			if tc.registered > 0 {
				saveParticipantsWithCheckIn(t, store, compID, names, checked)
			}

			est, err := eng.EstimateScheduleForCompetition(compID)
			require.NoError(t, err)
			assert.Equal(t, tc.wantN, est.Participants)
			assert.Equal(t, tc.wantSource, est.ParticipantsSource)

			comp, err := store.LoadCompetition(compID)
			require.NoError(t, err)
			tourn, err := store.LoadTournament()
			require.NoError(t, err)
			want := estimateForPlayerCount(t, comp, tourn, tc.wantN)
			want.Participants = tc.wantN
			want.ParticipantsSource = tc.wantSource
			assert.Equal(t, want, est, "the estimate must be the one for %d entries", tc.wantN)
		})
	}
}

// TestEstimateScheduleForCompetition_NoCountNoParticipantsKeys pins that a
// competition with no roster and no expected count answers the zero estimate
// with neither participants key on the wire, and that EstimateForCounts never
// carries them, so the golden record (schedule_golden.json) is unchanged.
// Nobody registered and no expected count: the estimate is for 10 and says the
// count is the default's, so no screen reads it as the organiser's or the roster's.
func TestEstimateScheduleForCompetition_NobodyRegisteredUsesDefault(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: "est-default", Format: state.CompFormatKnockout, Courts: []string{"A"}, Status: state.CompStatusSetup,
	}))
	est, err := eng.EstimateScheduleForCompetition("est-default")
	require.NoError(t, err)
	assert.Equal(t, 10, est.Participants)
	assert.Equal(t, ParticipantsSourceDefault, est.ParticipantsSource)
	assert.Positive(t, est.TotalDurationMinutes)
}

func TestEstimateScheduleForCompetition_NoCountNoParticipantsKeys(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	const compID = "est-no-count"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:                           compID,
		Format:                       state.CompFormatMixed,
		PoolSize:                     12, // more than the default count can draw
		Kind:                         "individual",
		Courts:                       []string{"A"},
		StartTime:                    "09:00",
		KnockoutMatchDurationSeconds: 300,
		Status:                       state.CompStatusSetup,
	}))
	est, err := eng.EstimateScheduleForCompetition(compID)
	require.NoError(t, err)
	assert.Zero(t, est.Participants)
	assert.Empty(t, est.ParticipantsSource)

	comp, err := store.LoadCompetition(compID)
	require.NoError(t, err)
	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	for _, e := range []ScheduleEstimate{est, EstimateForCounts(0, 7, comp, tourn)} {
		raw, err := json.Marshal(e)
		require.NoError(t, err)
		assert.NotContains(t, string(raw), `"participants"`)
		assert.NotContains(t, string(raw), `"participantsSource"`)
	}
}

// drawCounts runs the real draw for compID and counts what it schedules:
// every pool match, every bracket match the draw does not resolve itself (a
// bye is Completed at generation time and takes no court time), and the
// bronze bout when the bracket carries one.
func drawCounts(t *testing.T, eng *Engine, store *state.Store, compID string) (pool, knockout int) {
	t.Helper()
	require.NoError(t, eng.GenerateDraw(compID))
	poolMatches, err := store.LoadPoolMatches(compID)
	require.NoError(t, err)
	bracket, err := store.LoadBracket(compID)
	require.NoError(t, err)
	require.NotNil(t, bracket, "the draw writes the bracket")
	for _, round := range bracket.Rounds {
		for _, m := range round {
			if m.Status != state.MatchStatusCompleted {
				knockout++
			}
		}
	}
	if bracket.ThirdPlaceMatch != nil {
		knockout++
	}
	return len(poolMatches), knockout
}

// storedCounts is what the stored estimate counts for compID: the entry count
// and the counted roster's seed ranks from estimateParticipantCount, then the
// match counts from estimateForPlayers.
func storedCounts(t *testing.T, eng *Engine, store *state.Store, compID string) (pool, knockout int, seedRanks []int) {
	t.Helper()
	comp, err := store.LoadCompetition(compID)
	require.NoError(t, err)
	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	n, _, seedRanks, err := eng.estimateParticipantCount(comp, tourn)
	require.NoError(t, err)
	_, pool, knockout, err = estimateForPlayers(comp, tourn, n, seedRanks, false)
	require.NoError(t, err)
	return pool, knockout, seedRanks
}

// realDrawShape is one competition shape the estimate is checked against the
// real draw for.
type realDrawShape struct {
	format    string
	n         int
	poolSize  int
	mode      string
	winners   int
	extra     string
	seeds     int // the first `seeds` participants are seeded 1..seeds
	dropRank  int // the participant seeded at this rank is not checked in (0: none)
	single3rd bool
	courts    []string
	expected  int // ExpectedParticipants
}

// saveRealDrawShape stores a setup competition of shape s with a roster of
// s.n participants and their seeds.
func saveRealDrawShape(t *testing.T, store *state.Store, compID string, s realDrawShape) {
	t.Helper()
	twoThirdPlaces := !s.single3rd
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:                           compID,
		Name:                         compID,
		Kind:                         "individual",
		Format:                       s.format,
		PoolSize:                     s.poolSize,
		PoolSizeMode:                 s.mode,
		PoolWinners:                  s.winners,
		ExtraQualifiers:              s.extra,
		RoundRobin:                   true,
		Courts:                       s.courts,
		StartTime:                    "09:00",
		PoolMatchDurationSeconds:     180,
		KnockoutMatchDurationSeconds: 300,
		Status:                       state.CompStatusSetup,
		TwoThirdPlaces:               &twoThirdPlaces,
		CheckInEnabled:               s.dropRank > 0,
		ExpectedParticipants:         s.expected,
	}))

	names := make([]string, s.n)
	checkedIn := make(map[string]bool, s.n)
	for i := range names {
		names[i] = fmt.Sprintf("P%02d", i+1)
		checkedIn[names[i]] = true
	}
	if s.dropRank > 0 {
		checkedIn[names[s.dropRank-1]] = false
		saveParticipantsWithCheckIn(t, store, compID, names, checkedIn)
	} else {
		saveTestParticipants(t, store, compID, names)
	}

	if s.seeds == 0 {
		return
	}
	loaded, err := store.LoadParticipants(compID, false)
	require.NoError(t, err)
	rank := make(map[string]int, s.seeds)
	for i := 0; i < s.seeds; i++ {
		rank[names[i]] = i + 1
	}
	var assignments []domain.SeedAssignment
	for _, p := range loaded {
		if r, ok := rank[p.Name]; ok {
			assignments = append(assignments, domain.SeedAssignment{ID: p.ID, Name: p.Name, Dojo: p.Dojo, SeedRank: r})
		}
	}
	require.Len(t, assignments, s.seeds)
	require.NoError(t, store.SaveSeeds(compID, assignments))
}

// TestEstimateCounts_vs_RealDraw is the parity of the stored estimate's
// counts with the real draw (GenerateDraw, which runs
// BuildPoolPhaseTreeAwareWithMode or BuildPoolPhaseFillBracket and builds the
// bracket) over pool size, through-per-pool, sizing mode, extra qualifiers,
// seeds (one dropped by check-in), the bronze bout and the shiaijo count.
func TestEstimateCounts_vs_RealDraw(t *testing.T) {
	one := []string{"A"}
	four := []string{"A", "B", "C", "D"}
	mixed := state.CompFormatMixed
	cases := []struct {
		name  string
		shape realDrawShape
	}{
		{"mixed 12 pools of 3, two through", realDrawShape{format: mixed, n: 12, poolSize: 3, mode: "min", winners: 2, courts: one}},
		{"mixed 12 pools of 3, two through, bronze, 4 shiaijo", realDrawShape{format: mixed, n: 12, poolSize: 3, mode: "min", winners: 2, single3rd: true, courts: four}},
		{"mixed 33 max 4, two through, seeds, bronze", realDrawShape{format: mixed, n: 33, poolSize: 4, mode: "max", winners: 2, seeds: 2, single3rd: true, courts: []string{"A", "B"}}},
		{"mixed 9 min 3, seed dropped by check-in", realDrawShape{format: mixed, n: 9, poolSize: 3, mode: "min", winners: 2, seeds: 2, dropRank: 2, courts: one}},
		{"larger-pools 17 min 4, seeds, bronze", realDrawShape{format: mixed, n: 17, poolSize: 4, mode: "min", winners: 1, extra: state.ExtraQualifiersLargerPools, seeds: 2, single3rd: true, courts: one}},
		{"larger-pools 23 min 4, 4 shiaijo", realDrawShape{format: mixed, n: 23, poolSize: 4, mode: "min", winners: 1, extra: state.ExtraQualifiersLargerPools, courts: four}},
		{"fill-bracket 20 min 3, seeds", realDrawShape{format: mixed, n: 20, poolSize: 3, mode: "min", winners: 1, extra: state.ExtraQualifiersFillBracket, seeds: 2, courts: one}},
		{"fill-bracket 20 min 3, seeds, bronze, 4 shiaijo", realDrawShape{format: mixed, n: 20, poolSize: 3, mode: "min", winners: 1, extra: state.ExtraQualifiersFillBracket, seeds: 2, single3rd: true, courts: four}},
		{"fill-bracket 18 min 3, seeds change the pool cut", realDrawShape{format: mixed, n: 18, poolSize: 3, mode: "min", winners: 1, extra: state.ExtraQualifiersFillBracket, seeds: 2, courts: one}},
		{"fill-bracket 22 min 3, seed 2 of 3 dropped by check-in (ranks 1 and 3), bronze", realDrawShape{format: mixed, n: 22, poolSize: 3, mode: "min", winners: 1, extra: state.ExtraQualifiersFillBracket, seeds: 3, dropRank: 2, single3rd: true, courts: one}},
		{"knockout 6, bronze", realDrawShape{format: state.CompFormatKnockout, n: 6, single3rd: true, courts: one}},
		{"knockout 2, bronze asked, no semifinal", realDrawShape{format: state.CompFormatKnockout, n: 2, single3rd: true, courts: one}},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			eng, store, _ := setupTestEngine(t)
			compID := fmt.Sprintf("real-draw-%d", i)
			saveRealDrawShape(t, store, compID, tc.shape)

			estPool, estKnockout, seedRanks := storedCounts(t, eng, store, compID)
			if tc.shape.dropRank > 0 {
				assert.Len(t, seedRanks, tc.shape.seeds-1, "the seed of a competitor not checked in is not counted")
			} else {
				assert.Len(t, seedRanks, tc.shape.seeds)
			}

			realPool, realKnockout := drawCounts(t, eng, store, compID)
			assert.Equal(t, realPool, estPool, "pool matches")
			assert.Equal(t, realKnockout, estKnockout, "knockout matches")
		})
	}
}

// TestEstimateCounts_SameAtOneAndFourShiaijo pins that the shiaijo count
// never changes the counts: only the time per court does.
func TestEstimateCounts_SameAtOneAndFourShiaijo(t *testing.T) {
	for _, s := range []realDrawShape{
		{format: state.CompFormatMixed, n: 20, poolSize: 3, mode: "min", winners: 1, extra: state.ExtraQualifiersFillBracket, seeds: 2, single3rd: true},
		{format: state.CompFormatMixed, n: 17, poolSize: 4, mode: "min", winners: 1, extra: state.ExtraQualifiersLargerPools, single3rd: true},
		{format: state.CompFormatMixed, n: 33, poolSize: 4, mode: "max", winners: 2},
	} {
		eng, store, _ := setupTestEngine(t)
		s.courts = []string{"A"}
		saveRealDrawShape(t, store, "one-court", s)
		s.courts = []string{"A", "B", "C", "D"}
		saveRealDrawShape(t, store, "four-courts", s)

		p1, k1, _ := storedCounts(t, eng, store, "one-court")
		p4, k4, _ := storedCounts(t, eng, store, "four-courts")
		assert.Equal(t, p1, p4, "pool matches, %d entrants %s", s.n, s.extra)
		assert.Equal(t, k1, k4, "knockout matches, %d entrants %s", s.n, s.extra)
	}
}

// TestEstimateScheduleForCompetition_ExpectedCountAboveRosterSeeds pins that
// an expected count above the roster counts the roster's seeds and unseeded
// entries for the rest: 5 registered (2 seeded) with 9 expected counts what
// the real draw of 9 entrants with those 2 seeds plays.
func TestEstimateScheduleForCompetition_ExpectedCountAboveRosterSeeds(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	shape := realDrawShape{format: state.CompFormatMixed, poolSize: 3, mode: "min", winners: 1, extra: state.ExtraQualifiersFillBracket, seeds: 2, courts: []string{"A"}}

	planned := shape
	planned.n, planned.expected = 5, 9
	saveRealDrawShape(t, store, "planned", planned)
	est, err := eng.EstimateScheduleForCompetition("planned")
	require.NoError(t, err)
	assert.Equal(t, 9, est.Participants)
	assert.Equal(t, ParticipantsSourceExpected, est.ParticipantsSource)
	estPool, estKnockout, seedRanks := storedCounts(t, eng, store, "planned")
	assert.ElementsMatch(t, []int{1, 2}, seedRanks)

	full := shape
	full.n = 9
	saveRealDrawShape(t, store, "full", full)
	realPool, realKnockout := drawCounts(t, eng, store, "full")
	assert.Equal(t, realPool, estPool, "pool matches")
	assert.Equal(t, realKnockout, estKnockout, "knockout matches")
}

// TestEstimateForPlayers_TypedError verifies that count errors from helper are
// preserved as typed errors through estimateForPlayers.
func TestEstimateForPlayers_TypedError(t *testing.T) {
	comp := &state.Competition{
		ID:           "test-err",
		Format:       state.CompFormatMixed,
		PoolSize:     5,
		PoolSizeMode: "min",
	}
	// 3 players < poolSize 5 in min mode
	_, _, _, err := estimateForPlayers(comp, nil, 3, nil, false)
	require.Error(t, err)

	var valErr *ValidationError
	require.ErrorAs(t, err, &valErr, "must be a ValidationError for HTTP 400")

	var countErr *helper.EstimateCountError
	require.ErrorAs(t, err, &countErr, "must wrap helper.EstimateCountError")
	assert.Contains(t, err.Error(), "cannot create pools: player count (3) is less than pool size (5)")
}

// TestEstimateDraft_MaxParticipantsCost times one EstimateDraft at
// MaxEstimateParticipants in each pool mode, since every call builds the real
// pool draw over synthetic entrants. The bound is 2 seconds a call.
//
// Measured on 2026-11-04 (8-core Linux, 1024 entrants, pool size 3, three
// runs): standard about 28 ms, larger-pools about 21 ms, fill-bracket about
// 17 ms. Standard is the most expensive, so the cap of 1024 is cheap.
func TestEstimateDraft_MaxParticipantsCost(t *testing.T) {
	eng, _, _ := setupTestEngine(t)
	for _, extra := range []string{state.ExtraQualifiersNone, state.ExtraQualifiersLargerPools, state.ExtraQualifiersFillBracket} {
		comp := &state.Competition{
			ID:                           "cost-test",
			Format:                       state.CompFormatMixed,
			Kind:                         "individual",
			PoolSize:                     3,
			PoolSizeMode:                 "min",
			PoolWinners:                  1,
			ExtraQualifiers:              extra,
			RoundRobin:                   true,
			Courts:                       []string{"A", "B"},
			StartTime:                    "09:00",
			PoolMatchDurationSeconds:     180,
			KnockoutMatchDurationSeconds: 300,
		}

		start := time.Now()
		est, err := eng.EstimateDraft(comp, nil, MaxEstimateParticipants)
		elapsed := time.Since(start)
		t.Logf("extra qualifiers %q: %s", extra, elapsed)

		require.NoError(t, err)
		assert.Greater(t, est.PoolMatches, 0)
		assert.Greater(t, est.KnockoutMatches, 0)
		assert.Less(t, elapsed, 2*time.Second, "one call must take less than 2 seconds, took %s", elapsed)
	}
}

func TestEstimateScheduleForCompetition_SeedsOnlyReadForMixed(t *testing.T) {
	t.Run("knockout competition ignores invalid seeds", func(t *testing.T) {
		eng, store, dir := setupTestEngine(t)
		compID := "est-ko-invalid-seeds"

		require.NoError(t, store.SaveCompetition(&state.Competition{
			ID:                           compID,
			Format:                       state.CompFormatKnockout,
			Kind:                         "individual",
			Courts:                       []string{"A"},
			StartTime:                    "09:00",
			KnockoutMatchDurationSeconds: 300,
			Status:                       state.CompStatusSetup,
		}))
		saveTestParticipants(t, store, compID, []string{"P1", "P2", "P3", "P4"})

		seedsPath := filepath.Join(dir, "competitions", compID, "seeds.csv")
		require.NoError(t, os.WriteFile(seedsPath, []byte("Rank,Name,Dojo,ID\n1,P1,Wakaba,\n1,P2,Wakaba,\n"), 0600))

		est, err := eng.EstimateScheduleForCompetition(compID)
		require.NoError(t, err)
		assert.Greater(t, est.TotalDurationMinutes, 0)
	})

	t.Run("mixed competition fails on invalid seeds", func(t *testing.T) {
		eng, store, dir := setupTestEngine(t)
		compID := "est-mixed-invalid-seeds"

		require.NoError(t, store.SaveCompetition(&state.Competition{
			ID:                           compID,
			Format:                       state.CompFormatMixed,
			Kind:                         "individual",
			PoolSize:                     3,
			PoolSizeMode:                 "min",
			PoolWinners:                  2,
			RoundRobin:                   true,
			Courts:                       []string{"A"},
			StartTime:                    "09:00",
			PoolMatchDurationSeconds:     180,
			KnockoutMatchDurationSeconds: 300,
			Status:                       state.CompStatusSetup,
		}))
		saveTestParticipants(t, store, compID, []string{"P1", "P2", "P3", "P4", "P5", "P6"})

		seedsPath := filepath.Join(dir, "competitions", compID, "seeds.csv")
		require.NoError(t, os.WriteFile(seedsPath, []byte("Rank,Name,Dojo,ID\n1,P1,Wakaba,\n1,P2,Wakaba,\n"), 0600))

		_, err := eng.EstimateScheduleForCompetition(compID)
		require.Error(t, err)
		var valErr *ValidationError
		require.ErrorAs(t, err, &valErr, "must return ValidationError for HTTP 400")
		assert.ErrorIs(t, err, domain.ErrInvalidSeedAssignments)
	})
}

// TestEstimate_SavedSetupFillBracketUnseededGivesANumber tests that a saved
// mixed competition still in setup with fill-bracket qualifiers and no seeds
// succeeds with a positive duration, while past setup keeps today's refusal.
func TestEstimate_SavedSetupFillBracketUnseededGivesANumber(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	const compID = "setup-fill-bracket-unseeded"

	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name:         "Tourn",
		Date:         "01-07-2026",
		DurationDays: 1,
		Courts:       []string{"A"},
	}))

	comp := &state.Competition{
		ID:                           compID,
		Name:                         "Fill Bracket Setup",
		Format:                       state.CompFormatMixed,
		Kind:                         "individual",
		PoolSize:                     3,
		PoolSizeMode:                 "min",
		PoolWinners:                  1,
		ExtraQualifiers:              state.ExtraQualifiersFillBracket,
		RoundRobin:                   true,
		Courts:                       []string{"A"},
		StartTime:                    "09:00",
		Date:                         "01-07-2026",
		PoolMatchDurationSeconds:     180,
		KnockoutMatchDurationSeconds: 300,
		Status:                       state.CompStatusSetup,
	}
	require.NoError(t, store.SaveCompetition(comp))

	// 17 entrants in pools of at least 3 need seeded pools to supply drafted
	// 2nd places under fill-bracket.
	names := make([]string, 17)
	for i := range names {
		names[i] = fmt.Sprintf("P%02d", i+1)
	}
	saveTestParticipants(t, store, compID, names)

	// 1. In setup: estimate succeeds with positive duration.
	est, err := eng.EstimateScheduleForCompetition(compID)
	require.NoError(t, err)
	assert.Greater(t, est.TotalDurationMinutes, 0)
	assert.Equal(t, 17, est.Participants)

	tourn, err := store.LoadTournament()
	require.NoError(t, err)

	placement := eng.PlaceCompetition(comp, tourn)
	assert.True(t, placement.Placed)
	assert.Equal(t, "estimate", placement.LengthSource)
	assert.NotEqual(t, "estimate_failed", placement.LengthReason)

	// 2. Past setup (e.g. DrawReady): keeps today's behaviour and refuses unseeded draw.
	comp.Status = state.CompStatusDrawReady
	require.NoError(t, store.SaveCompetition(comp))

	_, err = eng.EstimateScheduleForCompetition(compID)
	require.Error(t, err)
	var valErr *ValidationError
	require.ErrorAs(t, err, &valErr)
	var countErr *helper.EstimateCountError
	require.ErrorAs(t, err, &countErr)
	assert.Contains(t, err.Error(), "seed more pools")

	placementPast := eng.PlaceCompetition(comp, tourn)
	assert.Equal(t, "minimum", placementPast.LengthSource)
	assert.Equal(t, "estimate_failed", placementPast.LengthReason)
}
