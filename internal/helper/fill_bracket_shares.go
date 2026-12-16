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
//   - the pools are cut to the next count FillBracketPoolCount's rule allows,
//     for seeds that all stand in one half.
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
	seeded, _ := partitionSeeded(players)
	deal, _ := fillBracketDeal(len(players), seeded, len(pools), minSize, courts)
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
// competitor; where none does, it is the deal that leaves the fewest places
// empty, and byes is how many. It asks where the seeds are dealt, not where the
// pools stand, so it answers the same while the pools are being formed and once
// they are drawn. seeded is the seeds of a roster of n, in rank order
// (partitionSeeded).
func fillBracketDeal(n int, seeded []Player, numPools, minSize, courts int) (deal poolDeal, byes int) {
	pools := make([]Pool, numPools)
	for i, idx := range placeSeedIndices(seeded, numPools, courts, n) {
		if idx >= 0 {
			pool := &pools[idx%numPools]
			pool.Players = append(pool.Players, seeded[i])
		}
	}
	byes = numPools
	for _, try := range []poolDeal{dealUsual, dealEven, dealEvenOther} {
		halves := poolHalves(pools, dealtCourts(numPools, courts, try), courts)
		short := fillBracketShortfall(halves)
		for i, half := range halves {
			if poolIsSeeded(pools[i]) && minSize >= 2 {
				short[half]--
			}
		}
		spare := min(n-minSize*numPools, numPools)
		if empty := max(max(short[0], 0)+max(short[1], 0)-spare, 0); empty < byes {
			deal, byes = try, empty
		}
	}
	return deal, byes
}

// poolHalves is the half of the draw each pool's winner stands in. courts is
// each pool's shiaijo, of numCourts; a single shiaijo has both halves.
func poolHalves(pools []Pool, courts []int, numCourts int) []int {
	if numCourts < 2 {
		return singleShiaijoHalves(pools)
	}
	halves := make([]int, len(courts))
	for i, c := range courts {
		halves[i] = 2 * c / numCourts
	}
	return halves
}

// fillBracketShortfall is how many 2nds each half must give: the places the
// other half has left once its own winners are in.
func fillBracketShortfall(halves []int) [2]int {
	places := NextPow2(len(halves)) / 2
	short := [2]int{places, places}
	for _, half := range halves {
		short[1-half]--
	}
	return short
}

// placeSpareCompetitors is the pool sizes of a fill-bracket draw: sizes as given
// where each half already has a 2nd for every place the other half has left, as
// it has wherever every pool is over minSize, and otherwise the spare
// competitors (one over minSize) moved so that as many places as possible are
// filled. courts is each pool's shiaijo, of numCourts, and the pools hold their
// seeds.
func placeSpareCompetitors(sizes []int, pools []Pool, minSize int, courts []int, numCourts int) []int {
	halves := poolHalves(pools, courts, numCourts)
	short := fillBracketShortfall(halves)
	asGiven := short
	spare := 0
	for i, size := range sizes {
		spare += size - minSize
		seeded := poolIsSeeded(pools[i]) && minSize >= 2
		if seeded {
			short[halves[i]]--
		}
		if seeded || size > minSize {
			asGiven[halves[i]]--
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
	// With too few to fill every place, the top seed's half gives first, so that
	// the places left empty, its byes, are its own (R6).
	top := 0
	for i := range pools {
		if poolSeedRank(pools[i]) < poolSeedRank(pools[top]) {
			top = i
		}
	}
	for _, half := range []int{halves[top], 1 - halves[top]} {
		give(func(i int) bool {
			if halves[i] != half || poolIsSeeded(pools[i]) || short[half] <= 0 {
				return false
			}
			short[half]--
			return true
		})
	}
	give(func(int) bool { return true })
	return placed
}
