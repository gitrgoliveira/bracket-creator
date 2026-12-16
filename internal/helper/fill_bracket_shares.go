package helper

import (
	"math/bits"
	"slices"
)

// How a fill-bracket ("Fit the knockout") draw shares its pools over the
// shiaijo, and which of them hold the spare competitors.
//
// A drafted 2nd crosses to the half its own pool's winner is not in, so each
// half must hold as many pools with a 2nd to give as the other half has places.
// The usual shares (AssignPoolsToCourts, the first shiaijo taking the leftover
// pools) and the usual spare competitors (realTargetSizes) mostly see to that by
// themselves. Where they do not, in this order, each step only where the one
// before is not enough:
//
//   - the spare competitors go to pools in the half that is short of a 2nd
//     (placeSpareCompetitors);
//   - the leftover pools are shared evenly between the halves (dealEven), as
//     the 34th EKC Ladies Individual sheet runs its 34 pools as 9/8/8/9;
//   - the pools are cut to the next count FillBracketPoolCount's rule allows
//     (seatableFillBracketCount), for seeds that all stand in one half.
//
// Every draw the usual shares can make is left exactly as it was.

// poolDeal is where the leftover pools go once every shiaijo has its equal
// share.
type poolDeal int

const (
	dealUsual     poolDeal = iota // the first shiaijo, one each
	dealEven                      // from the outside in, one per half and one per quarter
	dealEvenOther                 // the same, starting from the other half
)

// leftoverCourts is the shiaijo of each leftover pool in turn under dealEven: A,
// D, B, C on four. numCourts is a power of two (R9).
func leftoverCourts(numCourts int) []int {
	half := max(numCourts/2, 1)
	order := make([]int, 0, 2*half)
	for i := range half {
		c := int(bits.Reverse8(uint8(i))) * half >> 8
		order = append(order, c, numCourts-1-c)
	}
	return order
}

// dealtCourts is the shiaijo of each pool in the order the pools are formed,
// before reorderPoolsForCourts puts each shiaijo's together: pool i goes to
// shiaijo i%numCourts, a leftover pool where deal says.
func dealtCourts(numPools, numCourts int, deal poolDeal) []int {
	courts := make([]int, numPools)
	for i := range courts {
		courts[i] = i % numCourts
	}
	if deal == dealUsual {
		return courts
	}
	leftover := leftoverCourts(numCourts)
	for i := range numPools % numCourts {
		c := leftover[i]
		if deal == dealEvenOther {
			c = numCourts - 1 - c
		}
		courts[numPools-numPools%numCourts+i] = c
	}
	return courts
}

// drawnCourts is dealtCourts once reorderPoolsForCourts has put each shiaijo's
// pools together.
func drawnCourts(numPools, numCourts int, deal poolDeal) []int {
	courts := dealtCourts(numPools, numCourts, deal)
	slices.Sort(courts)
	return courts
}

// FillBracketPoolCourts is the shiaijo of each pool of a fill-bracket draw, for
// pools in draw order. It is worked out from the pools alone, so the pool
// schedule, the sheets and the knockout agree without any of them storing it.
func FillBracketPoolCourts(pools []Pool, minSize, numCourts int) []int {
	courts := EffectiveDrawCourts(len(pools), numCourts)
	var players []Player
	for _, p := range pools {
		players = append(players, p.Players...)
	}
	deal, _ := fillBracketDeal(players, len(pools), minSize, courts)
	return drawnCourts(len(pools), courts, deal)
}

// FillBracketCourtNames is FillBracketPoolCourts as the pool sheets take it: the
// name of the shiaijo each pool was drawn on (PoolsByCourt's courtOfPool).
func FillBracketCourtNames(pools []Pool, minSize int, courts []string) map[string]string {
	names := make(map[string]string, len(pools))
	for i, c := range FillBracketPoolCourts(pools, minSize, len(courts)) {
		names[pools[i].PoolName] = courtNameAt(courts, c)
	}
	return names
}

// fillBracketDeal is the first deal under which each half can have a 2nd for
// every place the other half has left, however many pools hold a spare
// competitor; ok is false when none does. It asks where the seeds are dealt, not
// where the pools stand, so it answers the same while the pools are being formed
// and once they are drawn.
func fillBracketDeal(players []Player, numPools, minSize, courts int) (deal poolDeal, ok bool) {
	if courts < 2 {
		return dealUsual, true // singleShiaijoHalves deals the halves itself
	}
	seeded, _ := partitionSeeded(players)
	givesWithoutSpare := map[int]bool{}
	if minSize >= 2 {
		for _, idx := range placeSeedIndices(seeded, numPools, courts, len(players)) {
			if idx >= 0 {
				givesWithoutSpare[idx%numPools] = true
			}
		}
	}
	spare := min(len(players)-minSize*numPools, numPools)
	for _, deal := range []poolDeal{dealUsual, dealEven, dealEvenOther} {
		dealt := dealtCourts(numPools, courts, deal)
		short := fillBracketShortfall(dealt, courts)
		for pool := range givesWithoutSpare {
			short[2*dealt[pool]/courts]--
		}
		if max(short[0], 0)+max(short[1], 0) <= spare {
			return deal, true
		}
	}
	return dealUsual, false
}

// seatableFillBracketCount is the first of counts (fillBracketPoolCounts) whose
// drafts can cross on this many shiaijo. That is the first of them unless the
// seeds it relies on stand too many in one half (seeds 1 and 3 alone, say); a
// lower count has more spare competitors.
func seatableFillBracketCount(counts []int, players []Player, minSize, numCourts int) int {
	for _, p := range counts {
		if _, ok := fillBracketDeal(players, p, minSize, EffectiveDrawCourts(p, numCourts)); ok {
			return p
		}
	}
	return counts[0]
}

// fillBracketShortfall is how many 2nds each half must give: the places the
// other half has left once its own winners are in.
func fillBracketShortfall(poolCourt []int, courts int) [2]int {
	half := NextPow2(len(poolCourt)) / 2
	short := [2]int{half, half}
	for _, c := range poolCourt {
		short[1-2*c/courts]--
	}
	return short
}

// placeSpareCompetitors is the pool sizes of a fill-bracket draw: sizes as given
// where each half already has a 2nd for every place the other half has left, and
// otherwise the spare competitors (one over minSize) moved so that it does.
// courts is each pool's shiaijo, of numCourts, and the pools hold their seeds.
func placeSpareCompetitors(sizes []int, pools []Pool, minSize int, courts []int, numCourts int) []int {
	if numCourts < 2 {
		return sizes
	}
	short := fillBracketShortfall(courts, numCourts)
	asGiven := short
	spare := 0
	for i, size := range sizes {
		half := 2 * courts[i] / numCourts
		spare += size - minSize
		seeded := poolIsSeeded(pools[i]) && minSize >= 2
		if seeded {
			short[half]--
		}
		if seeded || size > minSize {
			asGiven[half]--
		}
	}
	if asGiven[0] <= 0 && asGiven[1] <= 0 {
		return sizes
	}
	placed := slices.Repeat([]int{minSize}, len(sizes))
	give := func(wanted func(i int) bool) {
		// A pool that had a spare competitor is asked first.
		for _, had := range []bool{true, false} {
			for i := range placed {
				if spare > 0 && placed[i] == minSize && (sizes[i] > minSize) == had && wanted(i) {
					placed[i]++
					spare--
				}
			}
		}
	}
	give(func(i int) bool {
		half := 2 * courts[i] / numCourts
		if poolIsSeeded(pools[i]) || short[half] <= 0 {
			return false
		}
		short[half]--
		return true
	})
	give(func(int) bool { return true })
	return placed
}
