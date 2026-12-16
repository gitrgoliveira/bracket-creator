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
// extension -- a crossed 2nd takes a round-1 FIGHTING slot, never a bye --
// and every test here asserts it directly rather than trusting the layout.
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
// qualifier, exactly as the engine's extraQualifierOverrides does for a live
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

// assertEveryExtraFightsInRoundOne sweeps a whole draw for rule 3: every
// seated extra qualifier ("-2nd") must fight in round 1 of its own shiaijo's
// block.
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

// TestSeatCrossedGivesOnlyRoundOneSlots pins rule 3 where it is kept: a crossed
// extra 2nd takes a slot fought in round 1, never a bye and never a pair that
// starts a round late, and a block with too few such slots is refused rather
// than byeing one.
func TestSeatCrossedGivesOnlyRoundOneSlots(t *testing.T) {
	t.Parallel()

	crossed := func(n int) []drawOccupant {
		out := make([]drawOccupant, n)
		for i := range out {
			out[i] = drawOccupant{label: fmt.Sprintf("Pool %d-2nd", i+1), pool: i, rank: 2}
		}
		return out
	}
	seated := func(slots []drawOccupant) []int {
		var at []int
		for i, o := range slots {
			if o.label != "" {
				at = append(at, i)
			}
		}
		return at
	}

	// Five occupants are [0 . 1 2 | 3 4 . .]: 1 v 2 is the only bout of round 1.
	roles := evenBlockRoles(5, 8)

	slots := make([]drawOccupant, 8)
	assert.True(t, seatCrossed(slots, roles, crossed(1), 0, 8, true))
	assert.Equal(t, []int{3}, seated(slots), "one extra takes the second side of the round-1 bout")

	slots = make([]drawOccupant, 8)
	assert.True(t, seatCrossed(slots, roles, crossed(2), 0, 8, false))
	assert.Equal(t, []int{2, 3}, seated(slots), "two extras take both sides of it")

	assert.False(t, seatCrossed(make([]drawOccupant, 8), roles, crossed(3), 0, 8, true),
		"a third would have to bye or start a round late, so the block is refused")
	assert.False(t, seatCrossed(make([]drawOccupant, 8), roles, crossed(1), 4, 8, true),
		"the lower half holds no round-1 bout, so an extra confined to it is refused")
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
// between the halves of a single shiaijo. Seeds never cause a refusal (D7), so
// the refused sizes are the same at every seed count.
//
// They are pinned, since a refusal is the organiser-visible fallback and a size
// that starts being refused is a draw lost. TestPerPoolRefusesOnlyWhatCannotBeDrawn
// shows that none of them can be drawn.
func TestPerPoolSeatsEveryQualifierExactlyOnce(t *testing.T) {
	t.Parallel()
	type sweepKey struct {
		minSize, courts int
	}
	wantRefused := map[sweepKey][]int{
		{4, 1}: {27, 59, 123},
		{5, 1}: {29, 33, 69, 73, 149, 153},
		{6, 1}: {34, 35, 39, 77, 82, 83, 87, 173, 178, 179, 183},
		{6, 2}: {35, 77, 83, 173, 179},
	}
	courtCaps := []struct {
		courts, maxPools int
	}{
		{1, 40},
		{2, 40},
		{4, 70},
		{8, 132},
		{16, 132},
	}
	for _, minSize := range []int{3, 4, 5, 6} {
		for _, cc := range courtCaps {
			for _, seeds := range []int{0, 2, 4} {
				t.Run(fmt.Sprintf("minimum %d on %d shiaijo with %d seeds", minSize, cc.courts, seeds), func(t *testing.T) {
					t.Parallel()
					var refused []int
					for entrants := 2 * minSize; entrants < (cc.maxPools+1)*minSize; entrants++ {
						if entrants%minSize == 0 {
							continue // no oversized pool, so no extra qualifier
						}
						pools, oversized, draw := perPoolSeededDraw(t, entrants, minSize, cc.courts, seeds)
						if draw == nil {
							refused = append(refused, entrants)
							continue
						}

						want := make([]string, 0, len(pools)+len(oversized))
						for _, p := range pools {
							want = append(want, p.PoolName+"-1st")
						}
						for _, p := range oversized {
							want = append(want, p.PoolName+"-2nd")
						}
						assert.ElementsMatchf(t, want, TreeLeafLabels(draw.Root), "%d entrants in %d pools", entrants, len(pools))
						assertEveryExtraFightsInRoundOne(t, draw)
					}
					want := wantRefused[sweepKey{minSize, cc.courts}]
					assert.Equal(t, want, refused, "the entrant counts that are refused")
				})
			}
		}
	}
}

// TestPerPoolRefusesOnlyWhatCannotBeDrawn counts, for every size up to 250
// entrants, whether "Oversized send +1" can be drawn on one or two shiaijo, and
// holds the draw to the answer in both directions.
//
// When a block of q is even in w slots (w/2 < q <= w), 2q-w of its competitors
// fight in round 1, so it can take at most that many extra qualifiers, each of
// whom must. On two shiaijo the crossing fixes both blocks. On one, the same
// count applies to each half of the block, and an extra sits in the half its own
// pool's winner does not, so every way of sharing out the winners is counted.
func TestPerPoolRefusesOnlyWhatCannotBeDrawn(t *testing.T) {
	t.Parallel()
	takes := func(competitors, extras, slots int) bool {
		return competitors <= slots && 2*competitors >= slots && extras <= 2*competitors-slots
	}
	canBeDrawn := func(winners, sending [2]int, courts int) bool {
		if courts == 2 {
			for c := range 2 {
				extras := sending[1-c]
				if q := winners[c] + extras; extras > 0 && !takes(q, extras, NextPow2(q)) {
					return false
				}
			}
			return true
		}
		pools, extras := winners[0], sending[0]
		half := NextPow2(pools+extras) / 2
		for top := 0; top <= pools; top++ {
			for topSending := max(0, extras-(pools-top)); topSending <= min(top, extras); topSending++ {
				if takes(top+extras-topSending, extras-topSending, half) && takes(pools-top+topSending, topSending, half) {
					return true
				}
			}
		}
		return false
	}

	for minSize := 3; minSize <= 8; minSize++ {
		for _, courts := range []int{1, 2} {
			for _, seeds := range []int{0, 4} {
				t.Run(fmt.Sprintf("minimum %d on %d shiaijo with %d seeds", minSize, courts, seeds), func(t *testing.T) {
					t.Parallel()
					for entrants := 2 * minSize; entrants <= 250; entrants++ {
						if entrants%minSize == 0 {
							continue // no oversized pool, so no extra qualifier
						}
						pools, _, draw := perPoolSeededDraw(t, entrants, minSize, courts, seeds)
						var winners, sending [2]int
						for i, c := range AssignPoolsToCourts(len(pools), courts) {
							winners[c]++
							if poolIsOversized(pools[i], minSize) {
								sending[c]++
							}
						}
						assert.Equalf(t, canBeDrawn(winners, sending, courts), draw != nil, "%d entrants in %d pools", entrants, len(pools))
					}
				})
			}
		}
	}
}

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
	for _, minSize := range []int{3, 4, 5} {
		for _, courts := range []int{1, 2} {
			for _, seeds := range []int{0, 2, 4} {
				t.Run(fmt.Sprintf("minimum %d on %d shiaijo with %d seeds", minSize, courts, seeds), func(t *testing.T) {
					t.Parallel()
					for entrants := 2 * minSize; entrants < 41*minSize; entrants++ {
						if entrants%minSize == 0 {
							continue // no oversized pool, so no extra qualifier
						}
						_, oversized, draw := perPoolSeededDraw(t, entrants, minSize, courts, seeds)
						if draw == nil {
							continue // refused, pinned by TestPerPoolSeatsEveryQualifierExactlyOnce
						}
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
