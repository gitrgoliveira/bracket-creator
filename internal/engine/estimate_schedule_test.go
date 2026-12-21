package engine

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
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

// TestEstimateScheduleForCompetition_NoCountNoParticipantsKeys pins that a
// competition with nobody to count, whose settings the default count cannot be
// estimated for, answers the zero estimate with neither participants key on the
// wire, and that EstimateForCounts never carries them, so the golden record
// (schedule_golden.json) is unchanged.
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
	assert.Zero(t, est.TotalDurationMinutes)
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
	_, pool, knockout, err = (&Engine{}).estimateForPlayers(comp, tourn, n, seedRanks)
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
	_, _, _, err := (&Engine{}).estimateForPlayers(comp, nil, 3, nil)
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

// TestEstimate_FitWithoutSeedsIsTheDrawsOwn: a mixed competition that fits its
// knockout is estimated from the pools the draw would make with the seeds it
// has, here none.
func TestEstimate_FitWithoutSeedsIsTheDrawsOwn(t *testing.T) {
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

	names := make([]string, 17)
	for i := range names {
		names[i] = fmt.Sprintf("P%02d", i+1)
	}
	saveTestParticipants(t, store, compID, names)

	est, err := eng.EstimateScheduleForCompetition(compID)
	require.NoError(t, err)
	assert.Equal(t, 17, est.Participants)

	tourn, err := store.LoadTournament()
	require.NoError(t, err)

	// One pool of five and three of four, and four winners: the draw's own
	// matches, not a seeded draw's.
	assert.Equal(t, EstimateForCounts(28, 3, comp, tourn).TotalDurationMinutes, est.TotalDurationMinutes)

	placement := eng.PlaceCompetition(comp, tourn)
	assert.True(t, placement.Placed)
	assert.Equal(t, "estimate", placement.LengthSource)
}

// TestEstimateForPlayers_CountsMatchesOnTheInheritedShiaijo: a competition with
// no shiaijo of its own draws on the tournament's, so Fit the knockout with 2
// winners per pool and seeds is counted for those, not for one shiaijo.
func TestEstimateForPlayers_CountsMatchesOnTheInheritedShiaijo(t *testing.T) {
	comp := func(courts []string) *state.Competition {
		return &state.Competition{
			Format:                       state.CompFormatMixed,
			Kind:                         "individual",
			PoolSize:                     3,
			PoolSizeMode:                 "min",
			PoolWinners:                  2,
			ExtraQualifiers:              state.ExtraQualifiersFillBracket,
			RoundRobin:                   true,
			Courts:                       courts,
			PoolMatchDurationSeconds:     180,
			KnockoutMatchDurationSeconds: 300,
		}
	}
	tourn := &state.Tournament{Courts: []string{"A", "B", "C", "D"}}
	seedRanks := []int{1, 2, 3, 4}

	_, inheritedPool, inheritedKO, err := (&Engine{}).estimateForPlayers(comp(nil), tourn, 18, seedRanks)
	require.NoError(t, err)
	_, ownPool, ownKO, err := (&Engine{}).estimateForPlayers(comp([]string{"A", "B", "C", "D"}), tourn, 18, seedRanks)
	require.NoError(t, err)
	_, onePool, oneKO, err := (&Engine{}).estimateForPlayers(comp([]string{"A"}), tourn, 18, seedRanks)
	require.NoError(t, err)

	assert.Equal(t, ownPool, inheritedPool)
	assert.Equal(t, ownKO, inheritedKO)
	require.NotEqual(t, []int{onePool, oneKO}, []int{inheritedPool, inheritedKO},
		"the shiaijo count must change the counts for this test to mean anything")
}

// ---------------------------------------------------------------------------
// The estimate is the draw's own timing (FR11, task 3.1)
// ---------------------------------------------------------------------------

// drawnCourtMinutes is each of courts' minutes as the stored draw of comp
// takes them, counted the way an estimate counts them: the end of its last
// match (a pool match, a played knockout match or the match for third place)
// less the start, plus the slowest-court allowance on its match minutes. A
// stored time before the start is the next day's.
func drawnCourtMinutes(t *testing.T, store *state.Store, comp *state.Competition, tourn *state.Tournament, courts []string) []int {
	t.Helper()
	poolMin, koMin := SlotMinutes(comp, tourn)
	start := parseClockHHMM(comp.StartTime)
	at := func(s string) time.Time {
		v := parseClockHHMM(s)
		require.False(t, v.IsZero(), "a stored time %q", s)
		if v.Before(start) {
			v = v.AddDate(0, 0, 1)
		}
		return v
	}
	ends := map[string]time.Time{}
	matchMin := map[string]int{}
	note := func(court, scheduledAt string, minutes int) {
		end := at(scheduledAt).Add(time.Duration(minutes) * time.Minute)
		if cur, ok := ends[court]; !ok || end.After(cur) {
			ends[court] = end
		}
		matchMin[court] += minutes
	}
	pm, err := store.LoadPoolMatches(comp.ID)
	require.NoError(t, err)
	for _, m := range pm {
		note(m.Court, m.ScheduledAt, poolMin)
	}
	if comp.EffectiveFormat() != state.CompFormatLeague {
		b, err := store.LoadBracket(comp.ID)
		require.NoError(t, err)
		if b != nil {
			for _, round := range b.Rounds {
				for _, m := range round {
					if m.Status != state.MatchStatusCompleted {
						note(m.Court, m.ScheduledAt, koMin)
					}
				}
			}
			if m := b.ThirdPlaceMatch; m != nil {
				note(m.Court, m.ScheduledAt, koMin)
			}
		}
	}
	buffer := tournamentAllowancePct(tourn)
	out := make([]int, len(courts))
	for ci, c := range courts {
		end, ok := ends[c]
		if !ok {
			continue
		}
		out[ci] = int(math.Round(end.Sub(start).Minutes() + float64(matchMin[c]*buffer)/100))
	}
	return out
}

// estimateShape is one competition the estimate is compared with its draw on.
type estimateShape struct {
	name     string
	format   string
	poolSize int
	n        int
	seeds    int
	opts     func(*state.Competition)
}

func estimateShapes() []estimateShape {
	fit := func(winners int) func(*state.Competition) {
		return func(c *state.Competition) {
			c.ExtraQualifiers, c.PoolWinners = state.ExtraQualifiersFillBracket, winners
		}
	}
	oversized := func(winners int) func(*state.Competition) {
		return func(c *state.Competition) {
			c.ExtraQualifiers, c.PoolWinners = state.ExtraQualifiersLargerPools, winners
		}
	}
	one := func(c *state.Competition) { c.PoolWinners = 1 }
	return []estimateShape{
		{name: "knockout 5", format: state.CompFormatKnockout, n: 5},
		{name: "knockout 13", format: state.CompFormatKnockout, n: 13},
		{name: "knockout 32", format: state.CompFormatKnockout, n: 32},
		{name: "pools 12, two winners", format: state.CompFormatMixed, poolSize: 3, n: 12},
		{name: "pools 21, one winner", format: state.CompFormatMixed, poolSize: 3, n: 21, opts: one},
		{name: "pools 33, seeded", format: state.CompFormatMixed, poolSize: 3, n: 33, seeds: 4},
		{name: "fit 22, one winner", format: state.CompFormatMixed, poolSize: 3, n: 22, opts: fit(1)},
		{name: "fit 26, two winners", format: state.CompFormatMixed, poolSize: 3, n: 26, opts: fit(2)},
		{name: "oversized 23, one winner", format: state.CompFormatMixed, poolSize: 3, n: 23, opts: oversized(1)},
		{name: "oversized 29, two winners, seeded", format: state.CompFormatMixed, poolSize: 4, n: 29, seeds: 3, opts: oversized(2)},
		{name: "league 4", format: state.CompFormatLeague, n: 4},
		{name: "league 7", format: state.CompFormatLeague, n: 7},
		{name: "league 10", format: state.CompFormatLeague, n: 10},
	}
}

// Every estimate before a draw is the draw: over formats, sizes, one to four
// shiaijo, and no pause, a pause for every shiaijo and a pause for one, each
// shiaijo's minutes and the headline equal the stored draw's, counted the same
// way. A seeded roster is laid out with its seed ranks.
func TestEstimate_IsTheDrawsOwnTiming(t *testing.T) {
	const date = "01-07-2026"
	pauses := map[string][]state.Pause{
		"no pause":        nil,
		"pause for all":   {{Name: "Lunch", Start: "09:40", Length: "45m"}},
		"pause for one":   {{Name: "Lunch B", Start: "09:40", Length: "45m", Courts: []string{"B"}}},
		"staggered lunch": {{Name: "Lunch A", Start: "09:30", Length: "30m", Courts: []string{"A", "C"}}, {Name: "Lunch B", Start: "10:00", Length: "30m", Courts: []string{"B", "D"}}},
	}
	courtSets := [][]string{{"A"}, {"A", "B"}, {"A", "B", "C"}, {"A", "B", "C", "D"}}
	for _, sh := range estimateShapes() {
		for _, courts := range courtSets {
			if sh.format == state.CompFormatMixed && len(courts) == 3 {
				continue // the draw takes no pools + knockout on 3 shiaijo (ValidateShiaijoCount)
			}
			for pname, ps := range pauses {
				name := fmt.Sprintf("%s on %d, %s", sh.name, len(courts), pname)
				t.Run(name, func(t *testing.T) {
					eng, store, _ := setupTestEngine(t)
					tourn := &state.Tournament{Date: date, Courts: []string{"A", "B", "C", "D"}, Pauses: ps}
					require.NoError(t, store.SaveTournament(tourn))
					createTestCompetition(t, store, "c", sh.format, sh.poolSize, func(c *state.Competition) {
						c.Courts, c.Date, c.StartTime = courts, date, "09:00"
						c.PoolMatchDurationSeconds, c.KnockoutMatchDurationSeconds = 180, 240
						if sh.opts != nil {
							sh.opts(c)
						}
					})
					roster := drawnRoster(sh.n)
					require.NoError(t, store.SaveParticipants("c", roster))
					if sh.seeds > 0 {
						loaded, err := store.LoadParticipants("c", false)
						require.NoError(t, err)
						var seeds []domain.SeedAssignment
						for i := range sh.seeds {
							seeds = append(seeds, domain.SeedAssignment{ID: loaded[i].ID, Name: loaded[i].Name, Dojo: loaded[i].Dojo, SeedRank: i + 1})
						}
						require.NoError(t, store.SaveSeeds("c", seeds))
					}

					est, err := eng.EstimateScheduleForCompetition("c")
					require.NoError(t, err)
					setup, err := store.LoadCompetition("c")
					require.NoError(t, err)
					if drawErr := eng.GenerateDraw("c"); drawErr != nil {
						// Settings the draw refuses are shared evenly.
						_, ok := eng.laidOutEstimate(setup, tourn, sh.n, nil)
						assert.False(t, ok, "the draw refused (%v), so the estimate must not be laid out", drawErr)
						return
					}

					comp, err := store.LoadCompetition("c")
					require.NoError(t, err)
					stored, err := store.LoadTournament()
					require.NoError(t, err)
					drawn := drawnCourtMinutes(t, store, comp, stored, courts)
					assert.Equal(t, drawn, est.PerCourtMinutes, "each shiaijo's minutes")
					assert.Equal(t, slices.Max(drawn), est.TotalDurationMinutes, "the headline")
					assert.Equal(t, est.TotalDurationMinutes, est.BestCaseMinutes)
					assert.Equal(t, est.TotalDurationMinutes, est.WorstCaseMinutes)

					// Drawn, and finished, the estimate is the same: one way to
					// estimate, whatever the status.
					after, err := eng.EstimateScheduleForCompetition("c")
					require.NoError(t, err)
					assert.Equal(t, est.PerCourtMinutes, after.PerCourtMinutes, "drawn")
					comp.Status = state.CompStatusComplete
					require.NoError(t, store.SaveCompetition(comp))
					finished, err := eng.EstimateScheduleForCompetition("c")
					require.NoError(t, err)
					assert.Equal(t, est.PerCourtMinutes, finished.PerCourtMinutes, "finished")
				})
			}
		}
	}
}

// layOutCounts is the pool and knockout matches of a blank draw of n places:
// the pool matches, and the knockout's played matches with the match for
// third place. ok is false when the draw refuses the settings.
func layOutCounts(t *testing.T, comp *state.Competition, n int) (pool, knockout int, ok bool) {
	t.Helper()
	norm, tourn := normalizedEstimateInputs(comp, nil)
	layout, err := blankDraw(norm, tourn, comp.Courts, n, nil, nil, nil)
	if err != nil {
		return 0, 0, false
	}
	pool = len(layout.poolMatches)
	if layout.knockout != nil {
		b, err := (&Engine{}).buildBracketFromDraw(layout.comp, layout.knockout, nil, nil, nil)
		require.NoError(t, err)
		for _, round := range b.Rounds {
			for _, m := range round {
				if m.Status != state.MatchStatusCompleted {
					knockout++
				}
			}
		}
		if b.ThirdPlaceMatch != nil {
			knockout++
		}
	}
	return pool, knockout, true
}

// The match counts shown beside an estimate (helper.EstimateMatchCounts) are
// the laid-out draw's, over every format, many sizes and every knockout
// qualifiers choice, wherever the draw accepts the settings. There is no check
// at run time, so this is what keeps the two together.
func TestEstimate_MatchCountsAreTheLaidOutDraws(t *testing.T) {
	courtSets := [][]string{{"A"}, {"A", "B"}, {"A", "B", "C", "D"}}
	compared := 0
	check := func(comp *state.Competition, n int) {
		t.Helper()
		pool, ko, ok := layOutCounts(t, comp, n)
		if !ok {
			return
		}
		wantPool, wantKO, err := estimateMatchCounts(comp, nil, n, nil)
		require.NoError(t, err, "%s %d on %v (%s, %d)", comp.Format, n, comp.Courts, comp.ExtraQualifiers, comp.PoolWinners)
		assert.Equal(t, wantPool, pool, "pool matches: %s %d on %v (%s, size %d, winners %d)", comp.Format, n, comp.Courts, comp.ExtraQualifiers, comp.PoolSize, comp.PoolWinners)
		assert.Equal(t, wantKO, ko, "knockout matches: %s %d on %v (%s, size %d, winners %d)", comp.Format, n, comp.Courts, comp.ExtraQualifiers, comp.PoolSize, comp.PoolWinners)
		compared++
	}
	for _, courts := range courtSets {
		for n := 2; n <= 64; n++ {
			check(&state.Competition{Format: state.CompFormatKnockout, Courts: courts, StartTime: "09:00"}, n)
		}
		for n := 3; n <= maxLaidOutLeague; n++ {
			check(&state.Competition{Format: state.CompFormatLeague, Courts: courts, StartTime: "09:00"}, n)
		}
		for _, extra := range []string{state.ExtraQualifiersNone, state.ExtraQualifiersLargerPools, state.ExtraQualifiersFillBracket} {
			for winners := 1; winners <= 2; winners++ {
				for size := 3; size <= 5; size++ {
					for n := 6; n <= 72; n++ {
						check(&state.Competition{
							Format: state.CompFormatMixed, Courts: courts, StartTime: "09:00",
							PoolSize: size, PoolSizeMode: "min", PoolWinners: winners, RoundRobin: true, ExtraQualifiers: extra,
						}, n)
					}
				}
			}
		}
	}
	assert.Greater(t, compared, 2000, "the draw must accept most of these")
}

// fiveMinuteLeague is a league of n on courts whose matches take 5 minutes.
func fiveMinuteLeague(n int, courts []string) (*state.Competition, *state.Tournament) {
	return &state.Competition{
		Format: state.CompFormatLeague, Courts: courts, StartTime: "09:00", PoolMatchDurationSeconds: 300, KnockoutMatchDurationSeconds: 300,
	}, &state.Tournament{
		Courts: []string{"A", "B", "C", "D"}, ClockToElapsedMultiplier: 1,
	}
}

// The figures the operator was shown (plan, Decisions): small leagues on
// several shiaijo, before the allowance, against the even share, and a league
// of 3 or 4 on one shiaijo, 10 minutes later because the draw rests a person
// between two matches.
func TestEstimate_TheDecisionFigures(t *testing.T) {
	cases := []struct {
		n             int
		courts        []string
		even, laidOut int
	}{
		{7, []string{"A", "B"}, 55, 85},
		{9, []string{"A", "B", "C"}, 60, 95},
		{10, []string{"A", "B", "C", "D"}, 60, 105},
		{3, []string{"A"}, 15, 25},
		{4, []string{"A"}, 30, 40},
	}
	for _, tc := range cases {
		t.Run(fmt.Sprintf("league %d on %d", tc.n, len(tc.courts)), func(t *testing.T) {
			comp, tourn := fiveMinuteLeague(tc.n, tc.courts)
			norm, normTourn := normalizedEstimateInputs(comp, tourn)
			layout, err := blankDraw(norm, normTourn, tc.courts, tc.n, nil, nil, nil)
			require.NoError(t, err)
			raw, err := (&Engine{}).timeBlankLayout(layout, tc.courts, 0)
			require.NoError(t, err)
			assert.Equal(t, float64(tc.laidOut), slices.Max(raw), "laid out, before the allowance")

			pool, _, err := estimateMatchCounts(comp, tourn, tc.n, nil)
			require.NoError(t, err)
			assert.Equal(t, tc.even, (pool+len(tc.courts)-1)/len(tc.courts)*5, "the even share it replaces")
		})
	}
}

// A competition on one shiaijo with no pause takes as long laid out as shared
// evenly (every match one after another), except a league of 3 or 4.
func TestEstimate_OneShiaijoIsUnchanged(t *testing.T) {
	tourn := &state.Tournament{Courts: []string{"A"}}
	for _, comp := range []*state.Competition{
		{Format: state.CompFormatKnockout, Courts: []string{"A"}, StartTime: "09:00"},
		{Format: state.CompFormatMixed, Courts: []string{"A"}, StartTime: "09:00", PoolSize: 3, PoolSizeMode: "min", PoolWinners: 2, RoundRobin: true},
		{Format: state.CompFormatLeague, Courts: []string{"A"}, StartTime: "09:00"},
	} {
		for n := 5; n <= 30; n++ {
			if comp.Format == state.CompFormatLeague && n > 12 {
				break
			}
			laid, pool, ko, err := (&Engine{}).estimateForPlayers(comp, tourn, n, nil)
			require.NoError(t, err)
			even := EstimateForCounts(pool, ko, comp, tourn)
			assert.Equal(t, even.TotalDurationMinutes, laid.TotalDurationMinutes, "%s of %d", comp.Format, n)
		}
	}
}

// The three kinds an estimate shares evenly: a Swiss competition (never laid
// out as a knockout), a league above 32, and settings the draw refuses (pools
// + knockout on 3 shiaijo).
func TestEstimate_TheKindsThatShareEvenly(t *testing.T) {
	tourn := &state.Tournament{Courts: []string{"A", "B", "C", "D"}}
	cases := []struct {
		name string
		comp *state.Competition
		n    int
	}{
		{"swiss", &state.Competition{Format: state.CompFormatSwiss, SwissRounds: 4, Courts: []string{"A", "B"}, StartTime: "09:00"}, 16},
		{"league of 33", &state.Competition{Format: state.CompFormatLeague, Courts: []string{"A", "B"}, StartTime: "09:00"}, 33},
		{"pools on 3", &state.Competition{Format: state.CompFormatMixed, Courts: []string{"A", "B", "C"}, StartTime: "09:00", PoolSize: 3, PoolSizeMode: "min", PoolWinners: 2, RoundRobin: true}, 18},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, ok := (&Engine{}).laidOutEstimate(tc.comp, tourn, tc.n, nil)
			assert.False(t, ok, "not laid out")
			est, pool, ko, err := (&Engine{}).estimateForPlayers(tc.comp, tourn, tc.n, nil)
			require.NoError(t, err)
			want := EstimateForCounts(pool, ko, tc.comp, tourn)
			want.Participants = tc.n
			assert.Equal(t, want, est)
		})
	}
	// A league of 32 is still laid out.
	_, ok := (&Engine{}).laidOutEstimate(&state.Competition{Format: state.CompFormatLeague, Courts: []string{"A", "B"}, StartTime: "09:00"}, tourn, 32, nil)
	assert.True(t, ok)
}

// A finish after midnight is laid out too: the end is read from the clock,
// which keeps the day, so a late start takes as long as a morning one.
func TestEstimate_AFinishAfterMidnight(t *testing.T) {
	tourn := &state.Tournament{Courts: []string{"A", "B"}}
	at := func(start string) ScheduleEstimate {
		comp := &state.Competition{Format: state.CompFormatMixed, Courts: []string{"A", "B"}, StartTime: start, PoolSize: 3, PoolSizeMode: "min", PoolWinners: 2, RoundRobin: true}
		est, _, _, err := (&Engine{}).estimateForPlayers(comp, tourn, 60, nil)
		require.NoError(t, err)
		return est
	}
	morning, late := at("09:00"), at("22:30")
	assert.Greater(t, late.TotalDurationMinutes, 90, "the fixture must run past midnight")
	assert.Equal(t, morning, late)
}

// A kachinuki estimate lays the draw out once per case, each timed with its
// own match length: the best case is the draw's own timing (the draw times a
// team match at its team size), and best <= average <= worst on every shiaijo.
func TestEstimate_KachinukiRange(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{Courts: []string{"A", "B"}}))
	createTestCompetition(t, store, "k", state.CompFormatKnockout, 0, func(c *state.Competition) {
		c.Kind, c.TeamSize, c.TeamMatchType = "team", 3, state.TeamMatchTypeKachinuki
		c.Courts = []string{"A", "B"}
	})
	require.NoError(t, store.SaveParticipants("k", drawnRoster(11)))
	est, err := eng.EstimateScheduleForCompetition("k")
	require.NoError(t, err)
	assert.Less(t, est.BestCaseMinutes, est.TotalDurationMinutes)
	assert.Less(t, est.TotalDurationMinutes, est.WorstCaseMinutes)

	require.NoError(t, eng.GenerateDraw("k"))
	comp, err := store.LoadCompetition("k")
	require.NoError(t, err)
	stored, err := store.LoadTournament()
	require.NoError(t, err)
	drawn := drawnCourtMinutes(t, store, comp, stored, comp.Courts)
	assert.Equal(t, slices.Max(drawn), est.BestCaseMinutes, "the best case is the draw's timing")
}

// A standalone knockout's estimate does not depend on who is seeded: its byes
// fall on the same leaves, so the same shiaijo play the same matches.
func TestEstimate_AKnockoutsByesDoNotFollowItsSeeds(t *testing.T) {
	tourn := &state.Tournament{Courts: []string{"A", "B"}}
	comp := &state.Competition{Format: state.CompFormatKnockout, Courts: []string{"A", "B"}, StartTime: "09:00"}
	for n := 5; n <= 40; n++ {
		plain, ok := (&Engine{}).laidOutEstimate(comp, tourn, n, nil)
		require.True(t, ok)
		seeded, ok := (&Engine{}).laidOutEstimate(comp, tourn, n, []int{1, 2, 3, 4})
		require.True(t, ok)
		assert.Equal(t, plain, seeded, "knockout of %d", n)
	}
}

// A calendar of 20 competitions, four of them leagues of 32 on one shiaijo, is
// read in under 100 ms: every competition's estimate is laid out.
func TestEstimate_ACalendarOfTwentyIsFast(t *testing.T) {
	if raceEnabled {
		t.Skip("the race detector slows the layout about ten times")
	}
	eng, store, _ := setupTestEngine(t)
	const date = "01-07-2026"
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Date: date, Courts: []string{"A", "B", "C", "D"},
		Pauses: []state.Pause{{Name: "Lunch A", Start: "12:00", Length: "45m", Courts: []string{"A", "B"}}},
	}))
	for i := range 20 {
		id := fmt.Sprintf("c%02d", i)
		format, courts, expected := state.CompFormatMixed, []string{"A", "B"}, 48
		switch {
		case i < 4:
			format, courts, expected = state.CompFormatLeague, []string{string(rune('A' + i))}, 32
		case i < 10:
			format, courts, expected = state.CompFormatKnockout, []string{"C", "D"}, 40
		}
		createTestCompetition(t, store, id, format, 3, func(c *state.Competition) {
			c.Courts, c.Date, c.ExpectedParticipants = courts, date, expected
		})
	}
	best := time.Hour
	for range 5 {
		began := time.Now()
		cal, err := eng.TournamentCalendar()
		best = min(best, time.Since(began))
		require.NoError(t, err)
		require.NotNil(t, cal)
	}
	assert.Less(t, best, 100*time.Millisecond)
}
