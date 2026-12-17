package helper

import (
	"fmt"
	"math/rand/v2"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// seededRoster is n competitors, each from a dojo of their own, the first seeds
// of them seeded 1, 2, 3 and so on.
func seededRoster(n, seeds int) []Player {
	players := make([]Player, n)
	for i := range players {
		players[i] = Player{Name: fmt.Sprintf("P%03d", i+1), Dojo: fmt.Sprintf("Dojo%03d", i+1)}
		if i < seeds {
			players[i].Seed = i + 1
		}
	}
	return players
}

// filledPools is the pools the app forms for a setting: Fit the knockout picks
// its own number of them.
func filledPools(t *testing.T, players []Player, minSize, poolWinners int, setting string, courts int) ([]Pool, int) {
	t.Helper()
	var pools []Pool
	var drawCourts int
	var err error
	if setting == QualifierModeFillBracket {
		pools, drawCourts, err = BuildPoolPhaseFillBracket(players, minSize, courts, poolWinners)
	} else {
		pools, drawCourts, err = BuildPoolPhaseTreeAwareWithMode(players, minSize, false, courts, poolWinners, setting)
	}
	require.NoError(t, err, "%d entrants", len(players))
	return pools, drawCourts
}

// knockoutPlaces is each pool's places in the knockout drawn from pools.
func knockoutPlaces(t *testing.T, pools []Pool, minSize, poolWinners int, setting string, courts int) [][]int {
	t.Helper()
	draw, sends, err := DrawPoolKnockout(pools, minSize, poolWinners, setting, courts)
	require.NoError(t, err)
	return qualifierSlotsFromLeaves(draw, pools, func(i int) int { return sends[i] })
}

// TestPoolsAreFilledForTheKnockoutThatIsDrawn: dojo-mates are kept apart by
// where each pool stands in the knockout, worked out before the pools are
// filled, so that place must be the one the pool really gets. Seeds decide who
// gets a block's byes, so a place worked out without them is another pool's.
func TestPoolsAreFilledForTheKnockoutThatIsDrawn(t *testing.T) {
	const minSize = 3
	for _, setting := range []string{QualifierModeStandard, QualifierModeLargerPools, QualifierModeFillBracket} {
		for _, poolWinners := range []int{1, 2} {
			for _, courts := range []int{1, 2, 4, 8} {
				for _, seeds := range []int{0, 1, 2, 4, 8} {
					t.Run(fmt.Sprintf("%q/winners=%d/courts=%d/seeds=%d", setting, poolWinners, courts, seeds), func(t *testing.T) {
						for _, n := range sweepSizes(max(24, courts*6), 130) {
							players := seededRoster(n, seeds)
							pools, drawCourts := filledPools(t, players, minSize, poolWinners, setting, courts)

							mode := qualifierMode{ExtraQualifiers: setting, MinPoolSize: minSize, SeedPoolIndex: map[int]int{}}
							if setting == QualifierModeFillBracket && poolWinners == 1 {
								seeded, _ := partitionSeeded(players)
								mode.Deal, _ = fillBracketDeal(n, seeded, len(pools), minSize, drawCourts)
							}
							order := reorderPositions(len(pools), drawCourts, mode.Deal)
							sizes := make([]int, len(pools))
							for before, after := range order {
								sizes[before] = len(pools[after].Players)
								for _, p := range pools[after].Players {
									if p.Seed > 0 {
										mode.SeedPoolIndex[p.Seed] = before
									}
								}
							}

							workedOut := treeAwareQualifierSlots(sizes, poolWinners, drawCourts, mode)
							real := knockoutPlaces(t, pools, minSize, poolWinners, setting, drawCourts)
							require.Len(t, workedOut, len(pools))
							for before, after := range order {
								require.Equal(t, real[after], workedOut[before], "%d entrants, %s", n, pools[after].PoolName)
							}
						}
					})
				}
			}
		}
	}
}

// TestSeededDrawKeepsTwoDojoMatesOutOfTheFirstRound is what the organiser sees
// of the test above: two members of one dojo, whether or not one of them is
// seeded, do not meet in the first round, and keeping them apart moves no seed.
func TestSeededDrawKeepsTwoDojoMatesOutOfTheFirstRound(t *testing.T) {
	const minSize, seeds = 3, 4
	for _, setting := range []string{QualifierModeStandard, QualifierModeLargerPools, QualifierModeFillBracket} {
		for _, courts := range []int{1, 2, 4} {
			for _, first := range []int{0, seeds} {
				t.Run(fmt.Sprintf("%q/courts=%d/first=%d", setting, courts, first+1), func(t *testing.T) {
					for _, n := range sweepSizes(max(15, courts*6), 96, 15) {
						withoutMates, _ := filledPools(t, seededRoster(n, seeds), minSize, 1, setting, courts)
						// Not the last of the list: they take the last seat left,
						// whoever is already in that pool.
						for second := seeds + 1; second < n-1; second += 7 {
							players := seededRoster(n, seeds)
							players[second].Dojo = players[first].Dojo
							pools, drawCourts := filledPools(t, players, minSize, 1, setting, courts)

							places := knockoutPlaces(t, pools, minSize, 1, setting, drawCourts)
							a, b := findPlayerPool(pools, players[first].Name), findPlayerPool(pools, players[second].Name)
							require.NotEqual(t, a, b, "%d entrants: dojo-mates share a pool", n)
							assert.Greater(t, dojoMeetRound(places[a][0], places[b][0]), 1,
								"%d entrants: dojo-mates in %s and %s meet in the first round", n, pools[a].PoolName, pools[b].PoolName)
							assert.Equal(t, seedPoolByName(withoutMates), seedPoolByName(pools), "%d entrants: a seed moved", n)
						}
					}
				})
			}
		}
	}
}

// TestDojoMatesShareAPoolOnlyWhenTheyMust: a dojo is spread over the pools as
// evenly as it can be, even where that lets its members meet earlier in the
// knockout, since a pool match between them is certain and a knockout one is not
// (operator ruling 2026-12-17). The swaps are pairwise, so in rare seeded draws
// one pair too many is left; none of these rosters is one.
func TestDojoMatesShareAPoolOnlyWhenTheyMust(t *testing.T) {
	for _, setting := range []string{QualifierModeStandard, QualifierModeLargerPools, QualifierModeFillBracket} {
		for _, minSize := range []int{3, 4} {
			for _, winners := range []int{1, 2} {
				for _, seeds := range []int{0, 4} {
					for _, dojos := range []int{8, 16, 30} {
						t.Run(fmt.Sprintf("%q/min=%d/winners=%d/seeds=%d/dojos=%d", setting, minSize, winners, seeds, dojos), func(t *testing.T) {
							for _, n := range sweepSizes(5*minSize, 100, 5*minSize) {
								rng := rand.New(rand.NewPCG(uint64(n), uint64(dojos)))
								players := seededRoster(n, seeds)
								members := map[string]int{}
								for i := range players {
									players[i].Dojo = fmt.Sprintf("Dojo%02d", rng.IntN(dojos))
									members[players[i].Dojo]++
								}
								pools, _ := filledPools(t, players, minSize, winners, setting, 1)
								for _, pool := range pools {
									sharing := map[string]int{}
									for _, p := range pool.Players {
										sharing[p.Dojo]++
									}
									for dojo, total := range members {
										fewest, most := total/len(pools), (total+len(pools)-1)/len(pools)
										assert.True(t, sharing[dojo] >= fewest && sharing[dojo] <= most, "%d entrants: %s holds %d of %s, which has %d members over %d pools", n, pool.PoolName, sharing[dojo], dojo, total, len(pools))
									}
								}
							}
						})
					}
				}
			}
		}
	}
}
