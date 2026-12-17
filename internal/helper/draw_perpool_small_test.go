package helper

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Small-field larger-pools shapes (bc-qual LP-3d).
//
// LP-3a built the "oversized send +1" crossing from the EKC individual
// sheets, whose courts hold eight to thirteen pools each, and refused
// everything it could not read off those sheets. The refusals were correct as
// scope discipline and wrong as a product: the operator ruling is that the
// mode must work for the fields clubs actually run, so this file pins the
// three shapes that used to be refused. Rule 3 is what constrains the
// extension -- crossed 2nds take the round-1 places first -- and every test here
// asserts it directly rather than trusting the layout. Since the operator ruling
// of 2026-12-16 no size is refused: where a block has more extras than round-1
// places, those left over start one round later, with the pool winners.
//
// The evidenced sheet replays (draw_ekc_2026_individual_test.go,
// draw_ekc_senior_test.go) are the regression guard for the other direction:
// they must keep printing exactly what they printed before, which is why the
// new path is a FALLBACK reached only where the old one returned nil.

// perPoolSmallDraw runs perPoolSeededDraw on an unseeded roster.
func perPoolSmallDraw(t *testing.T, entrants, minSize, numCourts int) (pools []Pool, oversized []Pool, draw *KnockoutDraw) {
	t.Helper()
	return perPoolSeededDraw(t, entrants, minSize, numCourts, 0)
}

// perPoolSeededDraw runs the real pool phase with the first seeds entrants
// seeded 1..seeds and marks every oversized pool as sending one extra
// qualifier, exactly as DrawPoolKnockout does for a live
// competition. It returns the oversized pools it identified so no caller has
// to restate the rule -- poolIsOversized (fill_bracket.go) is the package's
// owner of it.
func perPoolSeededDraw(t *testing.T, entrants, minSize, numCourts, seeds int) (pools []Pool, oversized []Pool, draw *KnockoutDraw) {
	t.Helper()
	players := makeUniquePlayers(entrants)
	for i := 0; i < seeds && i < len(players); i++ {
		players[i].Seed = i + 1
	}
	pools, _, err := BuildPoolPhase(players, minSize, false, numCourts)
	require.NoError(t, err)
	overrides := map[int]int{}
	for i, p := range pools {
		if poolIsOversized(p, minSize) {
			overrides[i] = 2
			oversized = append(oversized, p)
		}
	}
	require.NotEmpty(t, oversized, "fixture must have at least one oversized pool")
	return pools, oversized, BuildKnockoutDrawPerPool(pools, 1, overrides, numCourts)
}

// assertExtrasFightFirst is rule 3 for a block of any size, counted from the
// wins each competitor needs. A block of q in 2^k slots has 2q-2^k places in
// round 1; the extra qualifiers fill them before any pool winner does, so only
// the extras beyond that number start later, and no extra ever needs fewer wins
// than a pool winner.
func assertExtrasFightFirst(t *testing.T, draw *KnockoutDraw, msg string) (late int) {
	t.Helper()
	for b, block := range draw.blocks {
		wins := winsToTop(block)
		_, most := winsRange(wins)
		extras, lateHere, fewestExtra, mostWinner := 0, 0, most, 0
		for label, w := range wins {
			if !strings.HasSuffix(label, "-2nd") {
				mostWinner = max(mostWinner, w)
				continue
			}
			extras++
			fewestExtra = min(fewestExtra, w)
			if w < most {
				lateHere++
			}
		}
		if extras == 0 {
			continue
		}
		places := 2*len(wins) - NextPow2(len(wins))
		assert.Equalf(t, max(0, extras-places), lateHere, "%s, block %d: extras outside round 1, of %d with %d places", msg, b, extras, places)
		assert.GreaterOrEqualf(t, fewestExtra, mostWinner, "%s, block %d: an extra needs fewer wins than a pool winner", msg, b)
		late += lateHere
	}
	return late
}

// assertEveryExtraFightsInRoundOne sweeps a draw with room for all its extras:
// every "-2nd" must fight in round 1 of its own shiaijo's block.
func assertEveryExtraFightsInRoundOne(t *testing.T, draw *KnockoutDraw) {
	t.Helper()
	for _, region := range draw.Regions {
		rounds := regionRounds(region)
		for _, label := range TreeLeafLabels(region) {
			if strings.HasSuffix(label, "-2nd") {
				assertFightsInRoundOne(t, rounds, label)
			}
		}
	}
}

// assertFightsInRoundOne is rule 3 made executable: label must appear in a
// round-1 bout with a real opponent on the other side, never as a bye and
// never rising from a later round.
//
// rounds comes from regionRounds, whose bouts read "left v right" with "W"
// for a winner slot. Deliberately an INDEPENDENT oracle of production's
// roundOneSlots, which seats the extra, rather than a call to it -- a rule that
// validates itself pins nothing.
func assertFightsInRoundOne(t *testing.T, rounds [][]string, label string) {
	t.Helper()
	require.NotEmpty(t, rounds, "region has no rounds")
	for _, bout := range rounds[0] {
		left, right, ok := strings.Cut(bout, " v ")
		if !ok || (left != label && right != label) {
			continue
		}
		other := right
		if right == label {
			other = left
		}
		assert.NotEmptyf(t, other, "%s must have a real round-1 opponent", label)
		assert.NotEqualf(t, "W", other, "%s must fight in round 1, not a riser", label)
		return
	}
	t.Fatalf("rule 3: %s never appears in a round-1 bout; rounds=%v", label, rounds)
}

// TestPerPoolSingleShiaijoSeatsTheExtraQualifier is the shape a club event
// actually runs: one shiaijo, ten entrants, three pools of which one is
// oversized. There is no neighbouring court to cross to, so the extra
// qualifier stays in the only block there is -- seated in the OPPOSITE HALF
// from its own pool's winner, which is the same separation "Fit the knockout"
// applies at one shiaijo, and the reason the two can never meet before the
// final.
func TestPerPoolSingleShiaijoSeatsTheExtraQualifier(t *testing.T) {
	t.Parallel()
	pools, oversized, draw := perPoolSmallDraw(t, 10, 3, 1)
	require.NotNil(t, draw, "a single-shiaijo oversized field must produce a draw")
	require.Len(t, oversized, 1, "10 entrants at minimum 3 forms exactly one oversized pool")

	first, second := oversized[0].PoolName+"-1st", oversized[0].PoolName+"-2nd"

	all := TreeLeafLabels(draw.Root)
	assert.Contains(t, all, second, "the oversized pool's 2nd must be seated")
	assert.Len(t, all, len(pools)+1, "every pool's 1st plus the one extra qualifier")

	assertEveryExtraFightsInRoundOne(t, draw)

	left, right := TreeLeafLabels(draw.Root.Left), TreeLeafLabels(draw.Root.Right)
	assert.Truef(t,
		(slices.Contains(left, first) && slices.Contains(right, second)) ||
			(slices.Contains(right, first) && slices.Contains(left, second)),
		"the extra qualifier must sit in the opposite half from its own pool's winner; left=%v right=%v", left, right)
}

// TestPerPoolSmallReceivingCourtSeatsTheExtraQualifier covers the court that
// RECEIVES a crossing while holding only one or two pools of its own: the
// role tables LP-3a transcribed from the sheets start at three occupants in
// the crossed portion, so every field this size was refused even though rule
// 3 is satisfiable -- with one home pool the crossed 2nd simply fights it.
func TestPerPoolSmallReceivingCourtSeatsTheExtraQualifier(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name             string
		entrants, courts int
	}{
		{"one pool per court", 13, 4},
		{"two pools per court", 25, 4},
		{"three pools, two courts", 10, 2},
	} {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			pools, oversized, draw := perPoolSmallDraw(t, tc.entrants, 3, tc.courts)
			require.NotNilf(t, draw, "%d entrants on %d shiaijo must produce a draw", tc.entrants, tc.courts)

			seated := TreeLeafLabels(draw.Root)
			for _, p := range oversized {
				assert.Containsf(t, seated, p.PoolName+"-2nd", "%s is oversized and must send its 2nd", p.PoolName)
			}
			assert.Len(t, seated, len(pools)+len(oversized))
			assertEveryExtraFightsInRoundOne(t, draw)
		})
	}
}

// TestSeatCrossedTakesRoundOneFirst pins where rule 3 is kept: the crossed extra
// 2nds take the slots fought in round 1, and only the ones left over start a
// round later. Those are the extras R6 ranks first, and they go against a pool
// winner who starts in that round too, so the byes stay with the pool winners.
func TestSeatCrossedTakesRoundOneFirst(t *testing.T) {
	t.Parallel()

	// Five occupants are [0 . 1 2 | 3 4 . .]: 1 v 2 is the only bout of round 1,
	// and 3 v 4 starts a round later.
	roles := evenBlockRoles(5, 8)
	seated := func(extras, seeded, lo, hi int, fromTop bool) string {
		crossed := make([]drawOccupant, extras)
		for i := range crossed {
			crossed[i] = drawOccupant{label: fmt.Sprint(i + 1), pool: i, rank: 2, seed: noSeed}
			if i == seeded {
				crossed[i].seed = 1
			}
		}
		slots := make([]drawOccupant, 8)
		seatCrossed(slots, roles, crossed, lo, hi, fromTop)
		out := ""
		for i, o := range slots {
			switch {
			case o.label != "":
				out += o.label
			case roles[i] >= 0:
				out += "_"
			default:
				out += "."
			}
		}
		return out
	}

	assert.Equal(t, "_._1__..", seated(1, -1, 0, 8, true), "one extra takes the second side of the round-1 bout")
	assert.Equal(t, "_.21__..", seated(2, -1, 0, 8, false), "two extras take both sides of it")
	assert.Equal(t, "_.32_1..", seated(3, -1, 0, 8, true), "the third waits, against a pool winner who waits too")
	assert.Equal(t, "_.21_3..", seated(3, 2, 0, 8, true), "a seeded pool's extra is the one that waits")
	assert.Equal(t, "_.4321..", seated(4, -1, 0, 8, true))
	assert.Equal(t, "_.___1..", seated(1, -1, 4, 8, true), "a half without a round-1 bout")

	// Four in eight slots stand one to a pair: 0 v 1 and 2 v 3 start a round late.
	roles = evenBlockRoles(9, 16)[:8]
	assert.Equal(t, "_.1._.2.", seated(2, -1, 0, 8, true), "each against a pool winner, not against each other")
}

// TestPerPoolCrossingMapOnlyAnswersLegalShiaijoCounts guards the boundary of
// LP-3d's widening.
//
// A COMPETITION's shiaijo allocation is always a power of two (R9,
// ValidateShiaijoCount): a venue may have 3 or 5 shiaijo, but it gives one
// competition 1, 2 or 4 of them and never all 3. So the crossing map only has
// to answer for 1, 2, 4, 8 and 16, and at every one of those court^1 is a
// real court.
//
// This test exists because the first cut of LP-3d invented an answer for odd
// counts above one (the unpaired last court crossing downwards). That was
// dead code for a shape a competition cannot hold, and inventing a neighbour
// for an illegal allocation would draw it as though it were legal instead of
// refusing. An out-of-range index is the correct answer: buildPerPoolDraw
// treats it as out of scope.
func TestPerPoolCrossingMapOnlyAnswersLegalShiaijoCounts(t *testing.T) {
	t.Parallel()

	for _, courts := range validShiaijoCounts {
		for court := 0; court < courts; court++ {
			dest := crossNeighbourCourt(court, courts)
			require.GreaterOrEqualf(t, dest, 0, "%d shiaijo, court %d: every legal allocation has a destination", courts, court)
			require.Lessf(t, dest, courts, "%d shiaijo, court %d: the destination must be a real court", courts, court)
			if courts == 1 {
				assert.Equal(t, 0, dest, "a single shiaijo crosses into its own block, separated by half")
			} else {
				assert.Equal(t, court^1, dest, "%d shiaijo: the evidenced same-half neighbour", courts)
				assert.NotEqual(t, court, dest, "a multi-shiaijo crossing must leave its own court")
			}
		}
	}

	// An ILLEGAL allocation (3 is a legal venue but never one competition's
	// share) must not be answered with an invented neighbour: the index falls
	// outside the court range, which the builder refuses.
	assert.GreaterOrEqual(t, crossNeighbourCourt(2, 3), 3,
		"an out-of-range index is what makes buildPerPoolDraw decline an illegal allocation")
}

// TestPerPoolTwoOversizedPoolsSharingACourt pins the third refusal: both
// oversized pools live on the same shiaijo, so both extra qualifiers cross to
// the same destination. LP-3a allowed one crossed occupant per destination
// because one is all the sheets show; two is not ambiguous, only unwitnessed,
// and refusing it stranded every field of this shape.
func TestPerPoolTwoOversizedPoolsSharingACourt(t *testing.T) {
	t.Parallel()
	_, oversized, draw := perPoolSmallDraw(t, 11, 3, 2)
	require.NotNil(t, draw, "two oversized pools on one shiaijo must still produce a draw")

	seated := TreeLeafLabels(draw.Root)
	for _, p := range oversized {
		assert.Contains(t, seated, p.PoolName+"-2nd")
	}
	assertEveryExtraFightsInRoundOne(t, draw)
}

// TestPerPoolSeatsEveryQualifierExactlyOnce is the property every draw owes the
// competitors: each pool's winner, and the 2nd of each oversized pool, has one
// place in the knockout. It sweeps the real pool phase, because the fault it
// was written for hid in single sizes: a shiaijo with 16 pools of its own and
// one crossed 2nd (49 entrants, minimum 3, one shiaijo) lost nine pool winners,
// while 48 and 50 entrants drew right. The sweep covers every shiaijo count to
// 16 and a seeded roster as well as an unseeded one, because seeds move pools
// between the halves of a single shiaijo.
func TestPerPoolSeatsEveryQualifierExactlyOnce(t *testing.T) {
	t.Parallel()
	courtCaps := []struct {
		courts, maxPools int
	}{
		{1, 40},
		{2, 40},
		{4, 70},
		{8, 132},
		{16, 132},
	}
	minSizes, seedCounts := []int{3, 4, 5, 6}, []int{0, 2, 4}
	if raceEnabled {
		minSizes, seedCounts = []int{3, 5}, []int{0, 4}
	}
	for _, minSize := range minSizes {
		for _, cc := range courtCaps {
			for _, seeds := range seedCounts {
				t.Run(fmt.Sprintf("minimum %d on %d shiaijo with %d seeds", minSize, cc.courts, seeds), func(t *testing.T) {
					t.Parallel()
					for _, entrants := range sweepSizes(2*minSize, (cc.maxPools+1)*minSize-1) {
						if entrants%minSize == 0 {
							continue // no oversized pool, so no extra qualifier
						}
						pools, oversized, draw := perPoolSeededDraw(t, entrants, minSize, cc.courts, seeds)
						require.NotNilf(t, draw, "%d entrants in %d pools", entrants, len(pools))

						want := make([]string, 0, len(pools)+len(oversized))
						for _, p := range pools {
							want = append(want, p.PoolName+"-1st")
						}
						for _, p := range oversized {
							want = append(want, p.PoolName+"-2nd")
						}
						assert.ElementsMatchf(t, want, TreeLeafLabels(draw.Root), "%d entrants in %d pools", entrants, len(pools))
						assertExtrasFightFirst(t, draw, fmt.Sprintf("%d entrants", entrants))
					}
				})
			}
		}
	}
}

// TestPerPoolDrawsEverySize holds "Oversized send +1" to the operator ruling of
// 2026-12-16: every size results in a draw. It sweeps minimum pool sizes 2 to 10,
// every legal shiaijo count and up to 300 entrants, at every seed count on one
// shiaijo, where the seeds decide the halves. Under -race it visits a sample of
// the entrant counts, the minimums and the seed counts (sweepSizes).
func TestPerPoolDrawsEverySize(t *testing.T) {
	t.Parallel()
	minSizes := []int{2, 3, 4, 5, 6, 7, 8, 9, 10}
	if raceEnabled {
		minSizes = []int{2, 3, 5, 7, 10}
	}
	for _, minSize := range minSizes {
		for _, courts := range evenLayoutCourts {
			t.Run(fmt.Sprintf("minimum %d on %d shiaijo", minSize, courts), func(t *testing.T) {
				t.Parallel()
				seedCounts := []int{0, 4, 8}
				if courts == 1 {
					seedCounts = []int{0, 1, 2, 3, 4, 5, 6, 7, 8}
					if raceEnabled {
						seedCounts = []int{0, 3, 4, 8}
					}
				}
				late := map[int]bool{}
				for _, seeds := range seedCounts {
					for _, entrants := range sweepSizes(minSize+1, 300, 7*minSize+6) {
						if entrants%minSize == 0 {
							continue // no oversized pool, so no extra qualifier
						}
						pools, oversized, draw := perPoolSeededDraw(t, entrants, minSize, courts, seeds)
						msg := fmt.Sprintf("%d entrants in %d pools with %d seeds", entrants, len(pools), seeds)
						require.NotNil(t, draw, msg)
						require.Len(t, TreeLeafLabels(draw.Root), len(pools)+len(oversized), msg)
						if courts == 1 && len(pools) == 7 && len(oversized) == 6 && seeds == 3 {
							// The one place R6 gives way. Seed 3's is the only pool
							// with no extra, and then its half has 7 competitors
							// and one late start, which seed 1 has (D6 puts the two
							// in one half). Seed 3 fights round 1.
							assertBlockIsEven(t, draw.Root, msg)
							wins := winsToTop(draw.Root)
							for _, p := range pools {
								if rank := poolSeedRank(p); rank != noSeed {
									assert.Equal(t, map[int]int{1: 3, 2: 3, 3: 4}[rank], wins[p.PoolName+"-1st"], "%s: wins seed %d needs", msg, rank)
								}
							}
						} else {
							assertEvenDraw(t, draw, pools, msg)
						}
						if assertExtrasFightFirst(t, draw, msg) > 0 {
							late[entrants] = true
						}
					}
				}
				// A sample of the sizes can miss the few late ones, so under -race
				// only a late size is held to the minimum that allows it.
				if !raceEnabled || len(late) > 0 {
					assert.Equal(t, minSize >= lateStartsFromMinimum[courts], len(late) > 0,
						"some size has more extras than round-1 places: %v", late)
				}
			})
		}
	}
}

// lateStartsFromMinimum is the smallest minimum pool size, of those swept, at
// which a shiaijo can receive more extras than it has round-1 places. A pool
// phase sends at most minimum-1 extras, so small minimums never do.
var lateStartsFromMinimum = map[int]int{1: 4, 2: 6, 4: 10, 8: 11, 16: 11}

// TestPerPoolOneOrTwoShiaijoKeepAPoolsQualifiersInOppositeHalves sweeps the
// 2026-08-20 ruling on crossNeighbourCourt: on one shiaijo the extra qualifier
// sits in the opposite half from its own pool's winner, and on two the
// neighbouring shiaijo is the opposite half, so on either count the two can
// only meet in the final. It does not hold on four or more shiaijo, where
// neighbouring shiaijo share a half, so do not sweep those. The sheet layouts
// know nothing of it, since on a sheet the winner is always on another shiaijo;
// with 22 entrants they paired Pool A's winner and 2nd in round 1.
func TestPerPoolOneOrTwoShiaijoKeepAPoolsQualifiersInOppositeHalves(t *testing.T) {
	t.Parallel()
	for minSize := 3; minSize <= 8; minSize++ {
		for _, courts := range []int{1, 2} {
			for _, seeds := range []int{0, 2, 4} {
				t.Run(fmt.Sprintf("minimum %d on %d shiaijo with %d seeds", minSize, courts, seeds), func(t *testing.T) {
					t.Parallel()
					for entrants := 2 * minSize; entrants < 41*minSize; entrants++ {
						if entrants%minSize == 0 {
							continue // no oversized pool, so no extra qualifier
						}
						_, oversized, draw := perPoolSeededDraw(t, entrants, minSize, courts, seeds)
						require.NotNil(t, draw)
						left := TreeLeafLabels(draw.Root.Left)
						for _, p := range oversized {
							assert.NotEqualf(t, slices.Contains(left, p.PoolName+"-1st"), slices.Contains(left, p.PoolName+"-2nd"),
								"%d entrants: both qualifiers of %s are in one half", entrants, p.PoolName)
						}
					}
				})
			}
		}
	}
}
