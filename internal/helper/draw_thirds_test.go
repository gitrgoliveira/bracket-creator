package helper

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// poolPhaseFor forms the pools of either setting as both production callers do.
func poolPhaseFor(players []Player, minSize, courts, winners int, mode string) ([]Pool, int, error) {
	if mode == QualifierModeFillBracket {
		return BuildPoolPhaseFillBracket(players, minSize, courts, winners)
	}
	return BuildPoolPhaseTreeAwareWithMode(players, minSize, false, courts, winners, mode)
}

func playersSeeded(n int, ranks []int) []Player {
	players := makeUniquePlayers(n)
	for i, r := range ranks {
		players[i].Seed = r
	}
	return players
}

// TestTwoPerPoolDrawsTheApprovedTrees: the operator approved two winners per pool
// for Oversized send +1 and Fit the knockout from these drawn trees
// (2026-12-16). A leaf with nobody opposite starts in the second round.
func TestTwoPerPoolDrawsTheApprovedTrees(t *testing.T) {
	raw, err := os.ReadFile("testdata/two_per_pool_trees.json")
	require.NoError(t, err)
	var trees []struct {
		Name          string
		People        int
		MinSize       int
		Mode          string
		Shiaijo       int
		PoolSizes     []int
		Leaves        []string
		ShiaijoOfBout []string
	}
	require.NoError(t, json.Unmarshal(raw, &trees))
	require.NotEmpty(t, trees)
	for _, tc := range trees {
		t.Run(tc.Name, func(t *testing.T) {
			pools, courts, err := poolPhaseFor(makeUniquePlayers(tc.People), tc.MinSize, tc.Shiaijo, 2, tc.Mode)
			require.NoError(t, err)
			assert.Equal(t, tc.PoolSizes, poolSizesOf(pools))
			draw, _, err := DrawPoolKnockout(pools, tc.MinSize, 2, tc.Mode, courts)
			require.NoError(t, err)
			require.NotNil(t, draw)
			assert.Equal(t, tc.Leaves, roundOneLeaves(draw.Root))

			require.Len(t, draw.Regions, tc.Shiaijo)
			per := len(tc.ShiaijoOfBout) / len(draw.Regions)
			for i, region := range draw.Regions {
				leaves := roundOneLeaves(region)
				require.Equal(t, 2*per, len(leaves))
				assert.Equal(t, tc.Leaves[2*per*i:2*per*(i+1)], leaves, "shiaijo %s", CourtLabel(i))
				for _, c := range tc.ShiaijoOfBout[per*i : per*(i+1)] {
					assert.Equal(t, CourtLabel(i), c)
				}
			}
		})
	}
}

// twoPerPoolStep is the step of the two-per-pool sweeps over the number of people:
// one size in seven, or every size with TWO_PER_POOL_FULL=1.
func twoPerPoolStep() int {
	if os.Getenv("TWO_PER_POOL_FULL") != "" {
		return 1
	}
	return 7
}

// roundOneLeaves is the knockout as its whole first round: whoever starts a round
// late stands beside an empty slot, so slots 2i and 2i+1 are a bout exactly when
// both are filled.
func roundOneLeaves(root *Node) []string {
	var depth func(n *Node) int
	depth = func(n *Node) int {
		if n.LeafNode {
			return 0
		}
		return 1 + max(depth(n.Left), depth(n.Right))
	}
	slots := make([]string, 1<<depth(root))
	var walk func(n *Node, at, width int)
	walk = func(n *Node, at, width int) {
		if n.LeafNode {
			slots[at] = n.LeafVal
			return
		}
		walk(n.Left, at, width/2)
		walk(n.Right, at+width/2, width/2)
	}
	walk(root, 0, len(slots))
	return slots
}

func poolSizesOf(pools []Pool) []int {
	sizes := make([]int, len(pools))
	for i, p := range pools {
		sizes[i] = len(p.Players)
	}
	return sizes
}

// TestTwoPerPoolDrawsEverySize: every field with at least two pools draws, with
// everyone who qualifies in it once, in the smallest knockout that holds them,
// and nobody meets a pool-mate before a semifinal where there are four quarters.
func TestTwoPerPoolDrawsEverySize(t *testing.T) {
	seedSets := [][]int{nil, {1, 2}, {1, 2, 3, 4}, {1, 2, 3, 4, 5, 6, 7, 8}, {1}, {1, 2, 3}, {1, 3}, {2, 4}, {1, 2, 3, 4, 5}, {1, 2, 13, 14}}
	// Every size without seeds, one in step with them; TWO_PER_POOL_FULL=1 runs
	// them all.
	step := twoPerPoolStep()
	for minSize := 2; minSize <= 8; minSize++ {
		for _, mode := range []string{QualifierModeLargerPools, QualifierModeFillBracket} {
			t.Run(fmt.Sprintf("%s min %d", mode, minSize), func(t *testing.T) {
				t.Parallel()
				draws, byes := 0, 0
				for _, n := range sweepSizes(2*minSize, 160) {
					for s, ranks := range seedSets {
						if len(ranks) > n || s > 0 && (n+s)%step != 0 {
							continue
						}
						for _, courts := range []int{1, 2, 4, 8, 16} {
							msg := fmt.Sprintf("%s: %d people, min %d, %d shiaijo, seeds %v", mode, n, minSize, courts, ranks)
							draws++
							byes += checkTwoPerPool(t, playersSeeded(n, ranks), minSize, courts, mode, msg)
						}
					}
				}
				t.Logf("%d draws, %d byes", draws, byes)
			})
		}
	}
}

func checkTwoPerPool(t *testing.T, players []Player, minSize, courts int, mode, msg string) (byes int) {
	t.Helper()
	pools, drawCourts, err := poolPhaseFor(players, minSize, courts, 2, mode)
	require.NoError(t, err, msg)
	draw, sends, err := DrawPoolKnockout(pools, minSize, 2, mode, drawCourts)
	require.NoError(t, err, msg)
	require.NotNil(t, draw, msg)
	due := QualifierLabels(pools, sends)
	require.NoError(t, CheckEveryoneSeated(due, TreeLeafLabels(draw.Root)), msg)
	for i, p := range pools {
		require.GreaterOrEqual(t, len(p.Players), minSize, msg)
		require.GreaterOrEqual(t, len(p.Players), sends[i], msg)
		require.Contains(t, []int{2, 3}, sends[i], msg)
		if mode == QualifierModeLargerPools {
			require.Equal(t, len(p.Players) > minSize, sends[i] == 3, msg)
		}
	}

	leaves := roundOneLeaves(draw.Root)
	require.Len(t, leaves, NextPow2(len(due)), "%s: the knockout is bigger than it has to be", msg)
	byes = len(leaves) - len(due)
	if mode == QualifierModeFillBracket {
		var ranks []int
		for _, p := range players {
			if p.Seed > 0 {
				ranks = append(ranks, p.Seed)
			}
		}
		count, thirds, err := FillBracketPoolCount(len(players), minSize, 2, ranks, courts)
		require.NoError(t, err, msg)
		require.Len(t, pools, count, msg)
		require.Equal(t, 2*count+thirds, len(due), "%s: the count promised other 3rds", msg)
		if byes > 0 {
			require.LessOrEqual(t, len(players), (minSize+fillBracketMostOver)*len(pools), msg)
		}
	}

	if len(due) < 8 {
		return byes
	}
	quarter := make(map[string]int, len(due))
	for i, l := range leaves {
		if l != "" {
			quarter[l] = i * 4 / len(leaves)
		}
	}
	for i, p := range pools {
		var in []int
		for rank := 1; rank <= sends[i]; rank++ {
			q := quarter[QualifierLabel(p.PoolName, rank)]
			require.NotContains(t, in, q, "%s: two of %s in one quarter", msg, p.PoolName)
			in = append(in, q)
		}
		require.NotEqual(t, in[0]/2, in[1]/2, "%s: 1st and 2nd of %s in one half", msg, p.PoolName)
	}
	return byes
}

// TestFitTwoPerPoolCount: the knockout is filled by pools within one of the
// minimum where they can, then by pools two over, and by nothing bigger: past
// that the places are byes, as few as can be.
func TestFitTwoPerPoolCount(t *testing.T) {
	for _, tc := range []struct {
		n, minSize    int
		seeds         []int
		pools, thirds int
		why           string
	}{
		{26, 3, nil, 8, 0, "eight pools fill 16 with their 1sts and 2nds"},
		{50, 3, nil, 16, 0, "the same at 32"},
		{34, 3, nil, 8, 0, "pools of 4 and 5 leave no bye; 11 pools would leave 9"},
		{41, 3, nil, 11, 8, "eight pools would be three over, so two byes it is"},
		{41, 3, []int{1, 2, 3, 4}, 13, 6, "a seeded pool gives its 3rd without being over the minimum"},
		{11, 4, nil, 2, 0, "two pools, of 5 and 6"},
		{10, 3, nil, 2, 0, "three pools would leave a bye"},
		{23, 8, nil, 2, 0, "two pools are all there can be, four over or not"},
		{9, 3, nil, 2, 0, "three pools would leave two byes"},
	} {
		t.Run(fmt.Sprintf("%d at %d, seeds %v", tc.n, tc.minSize, tc.seeds), func(t *testing.T) {
			pools, thirds, err := FillBracketPoolCount(tc.n, tc.minSize, 2, tc.seeds, 2)
			require.NoError(t, err)
			assert.Equal(t, []int{tc.pools, tc.thirds}, []int{pools, thirds}, tc.why)
		})
	}
	_, _, err := FillBracketPoolCount(7, 4, 2, nil, 2)
	require.ErrorContains(t, err, "a knockout needs at least 2 pools")
}

// TestDrawPoolKnockoutRefusesThreeWinnersWithAnExtra: no layout exists for it, and
// a builder that drew nothing would say nothing.
func TestDrawPoolKnockoutRefusesThreeWinnersWithAnExtra(t *testing.T) {
	pools := poolsWithOversizedAt(6, 3, map[int]bool{0: true}, nil)
	for _, mode := range []string{QualifierModeLargerPools, QualifierModeFillBracket} {
		draw, sends, err := DrawPoolKnockout(pools, 3, 3, mode, 2)
		require.ErrorContains(t, err, "3 winners per pool")
		assert.Nil(t, draw)
		assert.Nil(t, sends)
	}
	draw, sends, err := DrawPoolKnockout(pools, 3, 3, QualifierModeStandard, 2)
	require.NoError(t, err)
	assert.NotNil(t, draw)
	assert.Equal(t, slices.Repeat([]int{3}, 6), sends)
}

// TestDrawPoolKnockoutAtOneWinner: the one call the app and the command line make
// is each setting's own builder at one winner per pool.
func TestDrawPoolKnockoutAtOneWinner(t *testing.T) {
	players := playersSeeded(45, []int{1, 2, 3, 4})
	pools, courts, err := poolPhaseFor(players, 3, 4, 1, QualifierModeFillBracket)
	require.NoError(t, err)
	draft, err := SelectFillBracketDraftIndices(pools, 3, courts)
	require.NoError(t, err)
	draw, sends, err := DrawPoolKnockout(pools, 3, 1, QualifierModeFillBracket, courts)
	require.NoError(t, err)
	assert.Equal(t, BuildKnockoutDrawFillBracket(pools, 3, draft, courts), draw)
	for i, n := range sends {
		assert.Equal(t, slices.Contains(draft, i), n == 2)
	}

	pools, courts, err = poolPhaseFor(players[:44], 3, 4, 1, QualifierModeLargerPools)
	require.NoError(t, err)
	draw, sends, err = DrawPoolKnockout(pools, 3, 1, QualifierModeLargerPools, courts)
	require.NoError(t, err)
	assert.Equal(t, BuildKnockoutDrawPerPool(pools, 1, extraQualifierOverridesFromSizes(poolSizesOf(pools), 3, 1), courts), draw)
	require.NoError(t, CheckEveryoneSeated(QualifierLabels(pools, sends), TreeLeafLabels(draw.Root)))
}
