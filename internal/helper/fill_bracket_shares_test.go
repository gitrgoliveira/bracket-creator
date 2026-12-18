package helper

import (
	"fmt"
	"slices"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestLeftoverCourts(t *testing.T) {
	assert.Equal(t, []int{0, 1}, leftoverCourts(2))
	assert.Equal(t, []int{0, 3, 1, 2}, leftoverCourts(4), "two leftover pools make 9/8/8/9, as the 34th EKC Ladies Individual sheet has it")
	assert.Equal(t, []int{0, 7, 2, 5, 1, 6, 3, 4}, leftoverCourts(8))
	sixteen := leftoverCourts(16)
	assert.Equal(t, []int{0, 15, 4, 11, 2, 13, 6, 9}, sixteen[:8])
	slices.Sort(sixteen)
	for i, c := range sixteen {
		assert.Equal(t, i, c)
	}
}

// fitPools is a drawn pool phase of n entrants, the first of them holding ranks.
func fitPools(t *testing.T, n, minSize, courts int, ranks ...int) ([]Pool, int) {
	t.Helper()
	players := makeUniquePlayers(n)
	for i, r := range ranks {
		players[i].Seed = r
	}
	pools, drawCourts, err := BuildPoolPhaseFillBracket(players, minSize, courts, 1)
	require.NoError(t, err)
	return pools, drawCourts
}

func poolSizes(pools []Pool) []int {
	sizes := make([]int, len(pools))
	for i, p := range pools {
		sizes[i] = len(p.Players)
	}
	return sizes
}

// TestFitMovesOnlyTheSpareCompetitorsWhenThatIsEnough: 18 entrants on four
// shiaijo make five pools and need three drafts, two of them from the half with
// two of the three spare competitors' places.
func TestFitMovesOnlyTheSpareCompetitorsWhenThatIsEnough(t *testing.T) {
	pools, courts := fitPools(t, 18, 3, 4)
	assert.Equal(t, []int{2, 1, 1, 1}, poolsPerCourt(FillBracketPoolCourts(pools, 3, courts), courts), "the usual shares")
	spare := [2]int{}
	for i, c := range FillBracketPoolCourts(pools, 3, courts) {
		if len(pools[i].Players) == 4 {
			spare[2*c/courts]++
		}
	}
	assert.Equal(t, [2]int{2, 1}, spare, "the second half has two places left, the first has one")
}

// TestFitSharesPoolsEvenlyBetweenTheHalves: 36 entrants with four seeds make 12
// pools of three and need four drafts, so only the seeded pools can supply them,
// two from each half. The usual shares put eight pools in the first half.
func TestFitSharesPoolsEvenlyBetweenTheHalves(t *testing.T) {
	for _, courts := range []int{8, 16} {
		pools, drawCourts := fitPools(t, 36, 3, courts, 1, 2, 3, 4)
		require.Equal(t, 8, drawCourts)
		poolCourt := FillBracketPoolCourts(pools, 3, drawCourts)
		assert.Equal(t, []int{2, 1, 2, 1, 1, 2, 1, 2}, poolsPerCourt(poolCourt, drawCourts))

		drafts, err := SelectFillBracketDraftIndices(pools, 3, drawCourts)
		require.NoError(t, err)
		draw := BuildKnockoutDrawFillBracket(pools, 3, drafts, drawCourts)
		require.NotNil(t, draw)
		assert.Equal(t, poolCourt, draw.PoolCourt(len(pools)))
		assert.Empty(t, SeedPlacementWarnings(draw, pools))

		names := FillBracketCourtNames(pools, 3, CourtLabels(drawCourts))
		assert.Equal(t, "B", names["Pool C"])
		assert.Equal(t, "H", names["Pool L"])
	}
}

func poolsPerCourt(poolCourt []int, courts int) []int {
	per := make([]int, courts)
	for _, c := range poolCourt {
		per[c]++
	}
	return per
}

// TestFitPoolSizes: the sizes are the ones the pool count leaves, whoever gets
// the spare places; where no count keeps every pool to one over the minimum they
// are Standard's, and where no such count can fill the bracket there is one pool
// fewer.
func TestFitPoolSizes(t *testing.T) {
	for _, tc := range []struct {
		n, minSize int
		want       []int
	}{
		{11, 4, []int{6, 5}},
		{13, 5, []int{7, 6}},
		{14, 5, []int{7, 7}},
		{19, 5, []int{7, 6, 6}},
		{17, 6, []int{9, 8}},
		{29, 10, []int{15, 14}},
		// The leftover makes as few pools as can be two over the minimum.
		{33, 3, []int{5, 4, 4, 4, 4, 4, 4, 4}},
		{42, 4, []int{6, 6, 5, 5, 5, 5, 5, 5}},
		{31, 5, []int{7, 6, 6, 6, 6}},
	} {
		for _, courts := range []int{1, 2, 4, 8, 16} {
			pools, _ := fitPools(t, tc.n, tc.minSize, courts)
			sizes := poolSizes(pools)
			slices.Sort(sizes)
			slices.Reverse(sizes)
			assert.Equal(t, tc.want, sizes, "%d entrants, %d shiaijo", tc.n, courts)
			if len(tc.want) != tc.n/tc.minSize {
				continue
			}
			standard, _, err := BuildPoolPhase(makeUniquePlayers(tc.n), tc.minSize, false, courts)
			require.NoError(t, err)
			assert.Equal(t, tc.want, poolSizes(standard), "Standard, %d entrants, %d shiaijo", tc.n, courts)
		}
	}
	for n := 6; n <= 300; n++ {
		count, _, err := FillBracketPoolCount(n, 3, 1, nil, 1)
		require.NoError(t, err)
		for _, courts := range []int{1, 4, 8, 16} {
			pools, _ := fitPools(t, n, 3, courts)
			sizes := poolSizes(pools)
			slices.Sort(sizes)
			want := slices.Repeat([]int{3}, count)
			for i := range n - 3*count {
				want[count-1-i%count]++
			}
			require.Equal(t, want, sizes, "%d entrants, %d shiaijo", n, courts)
		}
	}
}

// TestFitTakesAnotherPoolCountWhenTheSeedsStandInOneHalf: seeds 1 and 3 alone,
// after 2 and 4 did not check in, both stand in the first half. On two shiaijo
// 14 pools of three (two drafts, one from each half) cannot be drawn and 12 can;
// on more the first half has eight pools, so both drafts are its own.
func TestFitTakesAnotherPoolCountWhenTheSeedsStandInOneHalf(t *testing.T) {
	for _, courts := range []int{2, 4, 8, 16} {
		pools, drawCourts := fitPools(t, 42, 3, courts, 1, 3)
		if courts == 2 {
			assert.Len(t, pools, 12)
		} else {
			assert.Len(t, pools, 14)
		}
		drafts, err := SelectFillBracketDraftIndices(pools, 3, drawCourts)
		require.NoError(t, err)
		draw := BuildKnockoutDrawFillBracket(pools, 3, drafts, drawCourts)
		require.NotNil(t, draw)
		assert.NotContains(t, SlotArray(draw.Root), "")
	}
	pools, _ := fitPools(t, 42, 3, 1, 1, 3)
	assert.Len(t, pools, 14, "one shiaijo deals the seeds to the halves in turn")
}

// TestFitTreePagesOverlayTheirOwnPools: each tree page prints the rosters of the
// pools its own shiaijo runs, under the even shares too.
func TestFitTreePagesOverlayTheirOwnPools(t *testing.T) {
	pools, courts := fitPools(t, 36, 3, 8, 1, 2, 3, 4)
	drafts, err := SelectFillBracketDraftIndices(pools, 3, courts)
	require.NoError(t, err)
	want := make([][]string, courts)
	for i, c := range FillBracketPoolCourts(pools, 3, courts) {
		want[c] = append(want[c], pools[i].PoolName)
	}
	pages := renderedDrawPageViews(t, pools, BuildKnockoutDrawFillBracket(pools, 3, drafts, courts))
	require.Len(t, pages, courts)
	for c, page := range pages {
		assert.Equal(t, CourtLabel(c), page.courtLabel)
		assert.Equal(t, want[c], page.claimedPools, "shiaijo %s", page.courtLabel)
	}
}

// TestFitGivesTheOddPoolToTheHalfWithMoreSeeds: 55 entrants with five seeds make
// 11 pools of five, and the seeds are the only 2nds for five places. Three of the
// seeds stand in the second half of eight shiaijo, so that half takes the sixth
// pool.
func TestFitGivesTheOddPoolToTheHalfWithMoreSeeds(t *testing.T) {
	pools, courts := fitPools(t, 55, 5, 8, 1, 2, 3, 4, 5)
	require.Len(t, pools, 11)
	assert.Equal(t, []int{2, 1, 1, 1, 1, 2, 1, 2}, poolsPerCourt(FillBracketPoolCourts(pools, 5, courts), courts))
	_, err := SelectFillBracketDraftIndices(pools, 5, courts)
	require.NoError(t, err)
}

// TestFitMakesOnePoolBiggerWhenItsOwnCountsCannotFillTheKnockout: 33 entrants
// without seeds have too few 2nds at nine, ten and eleven pools; 36 at a minimum
// of six with seeds 1 and 3 on two shiaijo would make six pools of six, whose
// only 2nds to give both stand in the first half.
func TestFitMakesOnePoolBiggerWhenItsOwnCountsCannotFillTheKnockout(t *testing.T) {
	for _, courts := range []int{1, 2, 4, 8, 16} {
		pools, drawCourts := fitPools(t, 33, 3, courts)
		leaves := requireFitDraw(t, pools, 3, drawCourts, fmt.Sprintf("%d shiaijo", courts))
		assert.Len(t, leaves, 8)
		assert.NotContains(t, leaves, "")
	}
	for _, tc := range []struct {
		n, minSize, courts int
		ranks              []int
		pools              int
	}{
		{36, 6, 2, []int{1, 3}, 5},
		{36, 6, 1, []int{1, 3}, 6},             // one shiaijo deals them to the two halves
		{50, 5, 8, []int{1, 2, 3, 4, 5, 6}, 8}, // four of the six in one half
	} {
		what := fmt.Sprintf("%d entrants at %d, seeds %v, %d shiaijo", tc.n, tc.minSize, tc.ranks, tc.courts)
		pools, drawCourts := fitPools(t, tc.n, tc.minSize, tc.courts, tc.ranks...)
		assert.Len(t, pools, tc.pools, what)
		leaves := requireFitDraw(t, pools, tc.minSize, drawCourts, what)
		assert.NotContains(t, leaves, "", what)
	}
}

// TestFitGivesOneByeWhereNoPoolCountFillsTheKnockout: 15 entrants at a minimum
// of five make three pools of five, since two would be of eight and seven.
func TestFitGivesOneByeWhereNoPoolCountFillsTheKnockout(t *testing.T) {
	for _, courts := range []int{1, 2, 4} {
		pools, drawCourts := fitPools(t, 15, 5, courts)
		assert.Equal(t, []int{5, 5, 5}, poolSizes(pools))
		leaves := requireFitDraw(t, pools, 5, drawCourts, fmt.Sprintf("%d shiaijo", courts))
		assert.Len(t, leaves, 4)
		assert.Equal(t, 1, countByes(leaves))
	}
}

// TestFitRefusesPoolsWithNoKnockout: no organiser can draw these.
func TestFitRefusesPoolsWithNoKnockout(t *testing.T) {
	_, err := SelectFillBracketDraftIndices(poolsWithOversizedAt(1, 5, nil, nil), 3, 2)
	assert.ErrorContains(t, err, "it takes at least 2 pools")
	_, err = SelectFillBracketDraftIndices(poolsWithOversizedAt(6, 3, nil, nil), 3, 3)
	assert.ErrorContains(t, err, "1, 2, 4, 8 or 16 shiaijo")
}

// TestFillBracketPoolCourtsReadsTheDrawnPools: the sheets and the schedule ask
// about pools that are already drawn, in any order of their members.
func TestFillBracketPoolCourtsReadsTheDrawnPools(t *testing.T) {
	for _, n := range []int{36, 37, 84, 85, 180, 181, 34, 66, 130} {
		for _, courts := range []int{2, 4, 8, 16} {
			t.Run(fmt.Sprintf("%d entrants on %d shiaijo", n, courts), func(t *testing.T) {
				pools, drawCourts := fitPools(t, n, 3, courts, 1, 2, 3, 4)
				want := FillBracketPoolCourts(pools, 3, drawCourts)
				assert.True(t, slices.IsSorted(want), "each shiaijo's pools stand together")
				for i := range pools {
					slices.Reverse(pools[i].Players)
				}
				assert.Equal(t, want, FillBracketPoolCourts(pools, 3, courts), "given the courts the competition has, not the ones the draw uses")
			})
		}
	}
}
