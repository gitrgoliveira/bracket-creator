package helper

import (
	"fmt"
	"math/bits"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The EKC and WKC sheets split a shiaijo's block into two halves as even as its
// count allows, and each half again, so nobody in a block needs more than one
// win more than anyone else in it (D4). The sheets print blocks of up to 13;
// these tests hold every block the draw can build to the same property.

// evenLayoutCourts are the shiaijo counts a competition may hold (R9).
var evenLayoutCourts = []int{1, 2, 4, 8, 16}

// winsToTop is how many bouts each competitor under n has to win to come out of
// it, keyed by label.
func winsToTop(n *Node) map[string]int {
	wins := map[string]int{}
	var walk func(n *Node, depth int)
	walk = func(n *Node, depth int) {
		if n == nil {
			return
		}
		if n.LeafNode {
			wins[n.LeafVal] = depth
			return
		}
		walk(n.Left, depth+1)
		walk(n.Right, depth+1)
	}
	walk(n, 0)
	return wins
}

func winsRange(wins map[string]int) (fewest, most int) {
	first := true
	for _, w := range wins {
		if first {
			fewest, most, first = w, w, false
			continue
		}
		fewest, most = min(fewest, w), max(most, w)
	}
	return fewest, most
}

// assertBlockIsEven states D4 for a block of q competitors in 2^k slots: the
// 2^k-q empty slots are shared out one each, so that many competitors need k-1
// wins and all the others k.
func assertBlockIsEven(t *testing.T, block *Node, msg string) {
	t.Helper()
	wins := winsToTop(block)
	slots := NextPow2(len(wins))
	most := bits.Len(uint(slots)) - 1
	count := map[int]int{}
	for _, w := range wins {
		count[w]++
	}
	want := map[int]int{most: 2*len(wins) - slots}
	if spare := slots - len(wins); spare > 0 {
		want[most-1] = spare
	}
	assert.Equalf(t, want, count, "%s: competitors by wins needed, in a block of %d", msg, len(wins))
}

// assertSeedsAreNotPassedOver checks that no seeded pool's winner needs more
// wins than an unseeded pool's winner in the same block.
func assertSeedsAreNotPassedOver(t *testing.T, block *Node, pools []Pool, msg string) {
	t.Helper()
	wins := winsToTop(block)
	fewest, by := -1, ""
	for _, p := range pools {
		if w, here := wins[p.PoolName+"-1st"]; here && !poolIsSeeded(p) && (fewest < 0 || w < fewest) {
			fewest, by = w, p.PoolName
		}
	}
	for _, p := range pools {
		if w, here := wins[p.PoolName+"-1st"]; here && poolIsSeeded(p) && fewest >= 0 {
			assert.LessOrEqualf(t, w, fewest, "%s: seeded %s needs more wins than unseeded %s", msg, p.PoolName, by)
		}
	}
}

// wholeTreeGapFromBlockSizes is the difference between the most and the fewest
// wins the title can take when every block is even: a block of q adds at least
// floor(log2 q) and at most ceil(log2 q) to the bouts that join the blocks.
func wholeTreeGapFromBlockSizes(draw *KnockoutDraw) int {
	fewest, most := -1, 0
	for _, b := range draw.blocks {
		q := uint(len(TreeLeafLabels(b)))
		if lo := bits.Len(q) - 1; fewest < 0 || lo < fewest {
			fewest = lo
		}
		most = max(most, bits.Len(q-1))
	}
	return most - fewest
}

func assertEvenDraw(t *testing.T, draw *KnockoutDraw, pools []Pool, msg string) (wholeTreeGap int) {
	t.Helper()
	for b, block := range draw.blocks {
		where := fmt.Sprintf("%s, block %d", msg, b)
		assertBlockIsEven(t, block, where)
		assertSeedsAreNotPassedOver(t, block, pools, where)
	}
	fewest, most := winsRange(winsToTop(draw.Root))
	assert.Equalf(t, wholeTreeGapFromBlockSizes(draw), most-fewest,
		"%s: the whole draw is as even as its blocks' sizes allow", msg)
	return most - fewest
}

// TestStandardDrawIsEven sweeps the Standard mode at 1 to 4 qualifiers, from 2
// to 70 pools, on every legal shiaijo count, over bare pools and over the real
// pool phase with and without seeds.
//
// The whole draw can still hold a gap of two wins where the shiaijo themselves
// hold unequal numbers, because 4 shiaijo of 5, 4, 3 and 4 are each even and the
// 5 and the 3 are a round apart on either side. The crossing decides those
// numbers (D3), not the layout. Those sizes are pinned: 3 qualifiers per pool on
// 8 or 16 shiaijo, and no other.
func TestStandardDrawIsEven(t *testing.T) {
	t.Parallel()
	type key struct{ courts, winners int }
	wantUneven := map[key][]int{
		{8, 3}:  {11, 21, 43},
		{16, 3}: {21, 22, 23, 41, 42, 43},
	}

	for _, courts := range evenLayoutCourts {
		for winners := 1; winners <= 4; winners++ {
			t.Run(fmt.Sprintf("%d qualifiers on %d shiaijo", winners, courts), func(t *testing.T) {
				t.Parallel()
				var uneven []int
				for numPools := max(2, courts); numPools <= 70; numPools++ {
					pools, _ := makePools(numPools)
					draw := BuildKnockoutDraw(pools, winners, courts)
					require.NotNil(t, draw)
					if assertEvenDraw(t, draw, pools, fmt.Sprintf("%d pools", numPools)) > 1 {
						uneven = append(uneven, numPools)
					}
				}
				assert.Equal(t, wantUneven[key{courts, winners}], uneven, "the pool counts whose shiaijo are a round apart")
			})
		}
		for _, seeds := range []int{0, 1, 2, 3, 4, 8} {
			t.Run(fmt.Sprintf("real pools with %d seeds on %d shiaijo", seeds, courts), func(t *testing.T) {
				t.Parallel()
				for numPools := max(2, courts); numPools <= 70; numPools++ {
					// Two pools of four among the threes, so that R6's second
					// criterion is at work too.
					players := makeUniquePlayers(3*numPools + 2)
					for i := range seeds {
						players[i].Seed = i + 1
					}
					pools, _, err := BuildPoolPhase(players, 3, false, courts)
					require.NoError(t, err)
					for winners := 1; winners <= 3; winners++ {
						draw := BuildKnockoutDraw(pools, winners, courts)
						require.NotNil(t, draw)
						assertEvenDraw(t, draw, pools, fmt.Sprintf("%d pools, %d qualifiers", numPools, winners))
					}
				}
			})
		}
	}
}

// TestOversizedDrawIsEven is the same sweep for "Oversized send +1", up to 70
// pools.
//
// Here the whole draw holds a gap of two wins more often, always because of the
// uniform crossing ruling (bc-qual ruling 3): the extra 2nds go to the
// neighbouring shiaijo, whatever it holds, so 5 pools on 4 shiaijo with both
// extras from shiaijo A seat 2, 3, 1 and 1. The entrant counts are pinned
// per minimum and shiaijo count; multiples of the minimum send no extra and are
// not swept. One and two shiaijo have none.
func TestOversizedDrawIsEven(t *testing.T) {
	t.Parallel()
	type key struct{ minSize, courts int }
	wantUneven := map[key]string{
		{3, 4}:  "17-22 41-46 89-94 185-190",
		{3, 8}:  "29-46 77-94 173-190",
		{3, 16}: "53-94 149-190",
		{4, 4}:  "22-29 43 54-61 107 118-125 235 246-253",
		{4, 8}:  "38-61 75 102-125 203 230-253",
		{4, 16}: "70-125 139 198-253",
		{5, 4}:  "27-36 53-54 59 67-76 133-134 139 147-156 293-294 299 307-316",
		{5, 8}:  "47-76 93-94 99 127-156 253-254 259 287-316",
		{5, 16}: "87-156 173-174 179 247-316",
	}

	// The pinned counts hold at every seed count. Under -race, two of the seven
	// seed counts are swept, none and the most that D6 places, and a sample of
	// the sizes (sweepSizes), each held to the pin.
	seedCounts := []int{0, 1, 2, 3, 4, 5, 8}
	if raceEnabled {
		seedCounts = []int{0, 4}
	}
	for _, minSize := range []int{3, 4, 5} {
		for _, courts := range evenLayoutCourts {
			for _, seeds := range seedCounts {
				t.Run(fmt.Sprintf("minimum %d on %d shiaijo with %d seeds", minSize, courts, seeds), func(t *testing.T) {
					t.Parallel()
					var uneven, want []int
					for _, entrants := range sweepSizes(max(2, courts)*minSize, 71*minSize-1) {
						if entrants%minSize == 0 {
							continue
						}
						pools, _, draw := perPoolSeededDraw(t, entrants, minSize, courts, seeds)
						require.NotNil(t, draw)
						if assertEvenDraw(t, draw, pools, fmt.Sprintf("%d entrants", entrants)) > 1 {
							uneven = append(uneven, entrants)
						}
						if inRanges(wantUneven[key{minSize, courts}], entrants) {
							want = append(want, entrants)
						}
					}
					assert.Equal(t, want, uneven, "the entrant counts whose shiaijo are a round apart: %s, pinned %s",
						countRanges(uneven, minSize), wantUneven[key{minSize, courts}])
				})
			}
		}
	}
}

// inRanges is whether n lies in one of the ranges countRanges writes.
func inRanges(ranges string, n int) bool {
	for _, r := range strings.Fields(ranges) {
		lo, hi, isRange := strings.Cut(r, "-")
		from, _ := strconv.Atoi(lo)
		to := from
		if isRange {
			to, _ = strconv.Atoi(hi)
		}
		if from <= n && n <= to {
			return true
		}
	}
	return false
}

// countRanges writes sorted entrant counts as ranges, stepping over the
// multiples of minSize that the sweep leaves out.
func countRanges(counts []int, minSize int) string {
	var out []string
	for i := 0; i < len(counts); {
		j := i
		for j+1 < len(counts) && (counts[j+1] == counts[j]+1 || (counts[j+1] == counts[j]+2 && (counts[j]+1)%minSize == 0)) {
			j++
		}
		if i == j {
			out = append(out, fmt.Sprint(counts[i]))
		} else {
			out = append(out, fmt.Sprintf("%d-%d", counts[i], counts[j]))
		}
		i = j + 1
	}
	return strings.Join(out, " ")
}

func TestInRangesReadsWhatCountRangesWrites(t *testing.T) {
	counts := []int{22, 23, 25, 26, 29, 43, 54}
	ranges := countRanges(counts, 3)
	assert.Equal(t, "22-26 29 43 54", ranges, "24, a multiple of the minimum, is stepped over")
	for n := 20; n <= 56; n++ {
		if n%3 != 0 {
			assert.Equal(t, slices.Contains(counts, n), inRanges(ranges, n), "%d in %q", n, ranges)
		}
	}
	assert.False(t, inRanges("", 5))
}

// nestedDraw writes a tree as nested brackets, a pool's 2nd as "B2".
func nestedDraw(n *Node) string {
	if n.LeafNode {
		return strings.NewReplacer("Pool ", "", "-1st", "", "-2nd", "2").Replace(n.LeafVal)
	}
	return "(" + nestedDraw(n.Left) + " " + nestedDraw(n.Right) + ")"
}

// TestEvenLayoutWorkedExamples writes out whole draws of the sizes that used to
// come out uneven: in the first, Pools P and Q needed 2 wins for the title while
// most needed 5.
func TestEvenLayoutWorkedExamples(t *testing.T) {
	t.Parallel()

	seventeen, _ := makePools(17)
	assert.Equal(t, "((((A B) (C D)) ((E F) (G H))) (((I J) (K L)) ((M (N O)) (P Q))))",
		nestedDraw(BuildKnockoutDraw(seventeen, 1, 1).Root))

	six, _ := makePools(6)
	assert.Equal(t, "((A (B C)) (D (E F)))", nestedDraw(BuildKnockoutDraw(six, 1, 1).Root))

	_, _, oversized := perPoolSeededDraw(t, 49, 3, 1, 0)
	assert.Equal(t, "((((A C) (E G)) ((I K) (M O))) (((B D) (F H)) ((J (L A2)) (N P))))", nestedDraw(oversized.Root))
}
