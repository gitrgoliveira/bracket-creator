package helper

import (
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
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
// (operator ruling 2026-12-17). The seeds can leave no even
// spread at all, mostly with few dojos; none of these rosters is such a one, and
// TestNoOtherFillHasFewerDojoMatesSharing covers those that are.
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

// TestNoOtherFillHasFewerDojoMatesSharing compares each draw with every way to
// put the unseeded competitors into its pools, so a pair that shares a pool had
// to. Trading two competitors at a time is not enough for that: with
// sharingRing taken out, some of these rosters keep a pair too many.
func TestNoOtherFillHasFewerDojoMatesSharing(t *testing.T) {
	for _, setting := range []string{QualifierModeStandard, QualifierModeLargerPools, QualifierModeFillBracket} {
		for _, seeds := range []int{0, 2, 3} {
			t.Run(fmt.Sprintf("%q/seeds=%d", setting, seeds), func(t *testing.T) {
				for _, roster := range sweepSizes(1, 1500) {
					rng := rand.New(rand.NewPCG(uint64(roster), uint64(seeds)))
					players := seededRoster(9+rng.IntN(6), seeds)
					dojos := 3 + rng.IntN(4)
					for i := range players {
						players[i].Dojo = fmt.Sprintf("Dojo%d", rng.IntN(dojos))
					}
					pools, _ := filledPools(t, players, 3, 1+rng.IntN(2), setting, 1)
					require.Equal(t, fewestSharingPairs(pools), sharingPairsIn(pools), "roster %d: %v", roster, pools)
				}
			})
		}
	}
}

// TestSwapsMoveNoSeedAndStopOnlyWhenDone runs the swaps on the same kind of
// rosters, where some need three or more competitors to move round: every seed
// keeps its place, and running them again finds nothing more to do.
func TestSwapsMoveNoSeedAndStopOnlyWhenDone(t *testing.T) {
	for _, seeds := range []int{2, 3} {
		t.Run(fmt.Sprintf("seeds=%d", seeds), func(t *testing.T) {
			for _, roster := range sweepSizes(1, 12000) {
				rng := rand.New(rand.NewPCG(uint64(roster), uint64(seeds)))
				players := seededRoster(9+rng.IntN(16), seeds)
				dojos := 3 + rng.IntN(5)
				for i := range players {
					players[i].Dojo = fmt.Sprintf("Dojo%d", rng.IntN(dojos))
				}
				numPools, sizes, err := poolTargetSizes(len(players), 3, false)
				require.NoError(t, err)
				pools, _, places := buildPreRepairPoolsForTest(t, players, numPools, sizes, 1, 1+rng.IntN(2))
				ids, _ := newDojoIDCacheFor(players)

				swapped := clonePools(pools)
				improveDojoMeetings(swapped, places, ids)
				for i := range pools {
					for k, p := range pools[i].Players {
						if p.Seed > 0 {
							require.Equal(t, p.Name, swapped[i].Players[k].Name, "roster %d: a seed moved", roster)
						}
					}
				}

				again := clonePools(swapped)
				improveDojoMeetings(again, places, ids)
				require.Equal(t, swapped, again, "roster %d: the swaps stopped early", roster)
			}
		})
	}
}

// sharingPairsIn counts the pairs of dojo-mates who are in one pool.
func sharingPairsIn(pools []Pool) int {
	pairs := 0
	for _, pool := range pools {
		for i, p := range pool.Players {
			for _, q := range pool.Players[:i] {
				if p.Dojo == q.Dojo {
					pairs++
				}
			}
		}
	}
	return pairs
}

// fewestSharingPairs tries every way to fill the pools around their seeds,
// each pool keeping its size, and returns the fewest pairs of dojo-mates any
// of them leaves in one pool.
func fewestSharingPairs(pools []Pool) int {
	var dojos []string
	unseeded := map[string]int{}
	seeded := make([]map[string]int, len(pools))
	places := make([]int, len(pools))
	for i, pool := range pools {
		seeded[i] = map[string]int{}
		for _, p := range pool.Players {
			if !slices.Contains(dojos, p.Dojo) {
				dojos = append(dojos, p.Dojo)
			}
			if p.Seed > 0 {
				seeded[i][p.Dojo]++
			} else {
				unseeded[p.Dojo]++
				places[i]++
			}
		}
	}

	known := map[string]int{}
	var fill func(dojo, pool, left int) int
	fill = func(dojo, pool, left int) int {
		if pool == len(pools) {
			if left > 0 {
				return math.MaxInt32
			}
			if dojo+1 == len(dojos) {
				return 0
			}
			return fill(dojo+1, 0, unseeded[dojos[dojo+1]])
		}
		state := fmt.Sprint(dojo, pool, left, places)
		if fewest, ok := known[state]; ok {
			return fewest
		}
		fewest := math.MaxInt32
		for n := 0; n <= min(left, places[pool]); n++ {
			places[pool] -= n
			members := seeded[pool][dojos[dojo]] + n
			fewest = min(fewest, members*(members-1)/2+fill(dojo, pool+1, left-n))
			places[pool] += n
		}
		known[state] = fewest
		return fewest
	}
	return fill(0, 0, unseeded[dojos[0]])
}
