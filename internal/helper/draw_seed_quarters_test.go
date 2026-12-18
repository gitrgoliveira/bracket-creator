package helper

import (
	"fmt"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// seedsMeetingEarly lists the pairs among seeds 1 to 4 whose pool winners can
// meet too soon: seeds 1 and 2 before the final, any other two before a
// semi-final (D6, D7). Two seeds sharing a pool are left out, since there are
// then fewer pools than seeds and the pool draw has already warned of it.
func seedsMeetingEarly(root *Node, pools []Pool) string {
	paths := drawLeafPaths(root)
	var poolOf [maxSeedRanks + 1]string
	for _, p := range pools {
		for _, pl := range p.Players {
			if pl.Seed > 0 && pl.Seed <= maxSeedRanks {
				poolOf[pl.Seed] = p.PoolName
			}
		}
	}
	var early []string
	for a := 1; a < maxSeedRanks; a++ {
		for b := a + 1; b <= maxSeedRanks; b++ {
			if poolOf[a] == "" || poolOf[b] == "" || poolOf[a] == poolOf[b] {
				continue
			}
			depth := 2 // a quarter of their own
			if a == 1 && b == 2 {
				depth = 1 // a half of their own
			}
			if sameBranch(paths[poolOf[a]+"-1st"], paths[poolOf[b]+"-1st"], depth) {
				early = append(early, fmt.Sprintf("%dv%d", a, b))
			}
		}
	}
	return strings.Join(early, " ")
}

// assertTopSeeds checks who among seeds 1 to 4 can meet too soon, and that the
// organiser is warned exactly when D6 was relaxed. With more seeds than pools, or
// more than four seeds, other warnings apply and only the meetings are checked.
func assertTopSeeds(t *testing.T, draw *KnockoutDraw, pools []Pool, seeds int, wantEarly string, relaxed bool, msg string) {
	t.Helper()
	assert.Equalf(t, wantEarly, seedsMeetingEarly(draw.Root, pools), "%s in %d pools: seeds that can meet too soon", msg, len(pools))
	if seeds <= min(maxSeedRanks, len(pools)) {
		assert.Equalf(t, relaxed, len(SeedPlacementWarnings(draw, pools)) > 0, "%s in %d pools: the organiser is warned", msg, len(pools))
	}
}

func seededPlayers(entrants, seeds int) []Player {
	players := makeUniquePlayers(entrants)
	for i := 0; i < seeds && i < entrants; i++ {
		players[i].Seed = i + 1
	}
	return players
}

// TestTopFourSeedsMeetNoEarlierThanTheyShould sweeps the real pool phase of
// every mode: seeds 1 and 2 can only meet in the final, and no two of seeds 1 to
// 4 before a semi-final.
//
// Seeds 5 to 8 are in the sweep because they must not disturb the first four,
// but nothing is asserted of them: D6 gives places to four seeds, and the pool
// draw deals the rest round the shiaijo (seedCourtOrder), so on 8 shiaijo seeds
// 3 and 7 share an eighth of the draw whatever the layout does.
//
// With up to four seeds it also holds the draw to the whole of D6 (1 and 3 in one
// half, 2 and 4 in the other, a quarter each, shiaijo of their own where there are
// enough): the only draws the organiser is warned about are the exceptions here.
// Two of those let seeds meet early. Each is pinned to its exact sizes below.
func TestTopFourSeedsMeetNoEarlierThanTheyShould(t *testing.T) {
	t.Parallel()
	seedCounts := []int{2, 3, 4, 8}
	if raceEnabled {
		seedCounts = []int{3, 4}
	}
	for _, courts := range evenLayoutCourts {
		for _, seeds := range seedCounts {
			t.Run(fmt.Sprintf("standard with %d seeds on %d shiaijo", seeds, courts), func(t *testing.T) {
				t.Parallel()
				for _, numPools := range sweepSizes(max(2, courts), 70, 3, 5) {
					for winners := 1; winners <= 3; winners++ {
						pools, drawCourts, err := BuildPoolPhaseTreeAwareWithMode(seededPlayers(3*numPools+2, seeds), 3, false, courts, winners, QualifierModeStandard)
						require.NoError(t, err)

						// The pool draw puts seed 4 in the second quarter of the
						// pools and seed 1 in the first pool. With an odd number
						// of pools those fall in the same one of the four blocks
						// a single shiaijo is cut into (R4e), so the layout never
						// has them apart: D7's worked example, and the operator is
						// warned (SeedPlacementWarnings).
						want := ""
						if courts == 1 && winners > 1 && seeds >= 4 && numPools%2 == 1 && numPools > 3 {
							want = "1v4"
						}
						// With 3 or 5 pools and one qualifier the better seeds
						// start later (R6) and that fixes the halves. Of 3, seed 1
						// waits while 2 and 3 fight. Of 5, split 3 and 2, seed 1
						// has the only late start in its half, so 2 and 3 have the
						// two in the other. Seed 3 meets 2, not 1, before the final.
						relaxed := want != "" || (courts == 1 && winners == 1 && seeds >= 3 && (numPools == 3 || numPools == 5))
						draw := BuildKnockoutDraw(pools, winners, drawCourts)
						assertTopSeeds(t, draw, pools, seeds, want, relaxed, fmt.Sprintf("%d pools, %d qualifiers", numPools, winners))
					}
				}
			})

			for _, minSize := range []int{3, 4, 5} {
				t.Run(fmt.Sprintf("fit, minimum %d with %d seeds on %d shiaijo", minSize, seeds, courts), func(t *testing.T) {
					t.Parallel()
					for _, entrants := range sweepSizes(2*minSize, 66*minSize) {
						pools, drawCourts, err := BuildPoolPhaseFillBracket(seededPlayers(entrants, seeds), minSize, courts, 1)
						require.NoError(t, err)
						drafts, err := SelectFillBracketDraftIndices(pools, minSize, drawCourts)
						require.NoError(t, err)
						draw := BuildKnockoutDrawFillBracket(pools, minSize, drafts, drawCourts)
						require.NotNil(t, draw)
						assertTopSeeds(t, draw, pools, seeds, "", false, fmt.Sprintf("%d entrants", entrants))
					}
				})

				t.Run(fmt.Sprintf("oversized, minimum %d with %d seeds on %d shiaijo", minSize, seeds, courts), func(t *testing.T) {
					t.Parallel()
					for _, entrants := range sweepSizes(max(2, courts)*minSize, 71*minSize-1, 3*minSize+2, 7*minSize+2) {
						if entrants%minSize == 0 {
							continue // no oversized pool: the standard draw
						}
						pools, drawCourts, err := BuildPoolPhaseTreeAwareWithMode(seededPlayers(entrants, seeds), minSize, false, courts, 1, QualifierModeLargerPools)
						require.NoError(t, err)
						overrides := map[int]int{}
						for i, p := range pools {
							if poolIsOversized(p, minSize) {
								overrides[i] = 2
							}
						}
						draw := BuildKnockoutDrawPerPool(pools, 1, overrides, drawCourts)
						require.NotNil(t, draw)
						want := oversizedSeedsForcedTogether(entrants, minSize, courts)
						assertTopSeeds(t, draw, pools, seeds, want, want != "", fmt.Sprintf("%d entrants", entrants))
					}
				})

				// Two winners per pool: the 1sts stand where Standard puts them,
				// so Standard's one exception is the only one here too.
				for _, mode := range []string{QualifierModeLargerPools, QualifierModeFillBracket} {
					t.Run(fmt.Sprintf("%s at two per pool, minimum %d with %d seeds on %d shiaijo", mode, minSize, seeds, courts), func(t *testing.T) {
						t.Parallel()
						for entrants := max(2, courts) * minSize; entrants < 71*minSize; entrants += twoPerPoolStep() {
							pools, drawCourts, err := poolPhaseFor(seededPlayers(entrants, seeds), minSize, courts, 2, mode)
							require.NoError(t, err)
							draw, _, err := DrawPoolKnockout(pools, minSize, 2, mode, drawCourts)
							require.NoError(t, err)
							want := ""
							if courts == 1 && seeds >= 4 && len(pools)%2 == 1 && len(pools) > 3 {
								want = "1v4"
							}
							assertTopSeeds(t, draw, pools, seeds, want, want != "", fmt.Sprintf("%d entrants", entrants))
						}
					})
				}
			}
		}
	}
}

// oversizedSeedsForcedTogether is the second exception: a single shiaijo whose
// 2^k-1 pools send 2 extra qualifiers, both from the pools of seeds 1 and 2 (11,
// 23, 47, 95 and 191 entrants at minimum 3). Those 2^k+1 competitors have one
// bout in round 1, which both extras must fight, so they are in one half and
// both their winners in the other. No draw keeps the two seeds apart; it used to
// be refused, and D7 says a seed's place is never a reason to refuse. Seeds 3
// and 4 take the quarters of the other half.
func oversizedSeedsForcedTogether(entrants, minSize, courts int) string {
	numPools := entrants / minSize
	if courts == 1 && entrants%minSize == 2 && NextPow2(numPools) == numPools+1 {
		return "1v2"
	}
	return ""
}
