package helper

import (
	"slices"
	"sort"
)

// Oversized send +1 and Fit the knockout at TWO winners per pool (approved by
// the operator on 2026-12-16 from the drawn trees, which
// testdata/two_per_pool_trees.json pins).
//
// 1sts and 2nds stand exactly where Standard puts them (drawPlan.route: the 1st
// in its own block, the 2nd in the partner block, opposite halves). Only the
// 3rds are new. A draw at two per pool is four quarters of whole blocks, and a
// pool's 1st and 2nd use two of them, so its 3rd goes to one of the other two:
// it can meet neither of them before a semifinal. In round 1 a 3rd faces a pool
// winner where there is one to face, else a 2nd; in a rare large draw none is
// left and two 3rds meet.
//
// The two settings share this layout and differ in which pools send a 3rd
// (extraQualifierPools) and in how many pools are cut (poolTargetSizes,
// FillBracketPoolCount). At one winner per pool each has its own builder
// (draw_perpool.go, fill_bracket.go), which nothing here touches.

// thirdsPlan is the block plan of a draw where some pools send a 3rd.
// Subdivision counts everyone who qualifies (R4(e)'s occupant limit), so three
// pools sending eight are cut in quarters although their six 1sts and 2nds
// alone would not be.
func thirdsPlan(pools []Pool, thirds, courts int) *drawPlan {
	winners := 2
	if 2*len(pools) < 8 && 2*len(pools)+thirds >= 8 {
		winners = 3
	}
	return newDrawPlan(pools, AssignPoolsToCourts(len(pools), courts), winners, courts)
}

// group says which of the two pairs of partner quarters a block stands in. A
// pool's 1st and 2nd are both in its own group, its 3rd in the other.
func (p *drawPlan) group(b int) int { return p.quarterOf[b] % 2 }

// room is how many 3rds each group can take in a knockout of size slots.
func (p *drawPlan) room(size int) (room [2]int) {
	if p.numBlocks < 4 {
		return room
	}
	perBlock := size / p.numBlocks
	base := make([]int, p.numBlocks)
	for _, b := range p.poolBlock {
		base[b]++
		base[p.partnerBlock(b)]++
	}
	for b, n := range base {
		room[p.group(b)] += perBlock - n
	}
	return room
}

// buildThirdsDraw draws every pool's 1st and 2nd, and the 3rd of each pool in
// thirds. The pools stand on the usual shiaijo (AssignPoolsToCourts).
func buildThirdsDraw(pools []Pool, thirds []int, numCourts int) *KnockoutDraw {
	if len(pools) == 0 {
		return nil
	}
	courts := EffectiveDrawCourts(len(pools), numCourts)
	plan := thirdsPlan(pools, len(thirds), courts)
	occ := plan.route(pools, 2)
	plan.seatThirds(pools, thirds, occ)

	blocks := make([]*Node, plan.numBlocks)
	for b := range blocks {
		for i := range occ[b] {
			occ[b][i].load = 0 // the 3rd place is the larger pool's compensation (bc-qual ruling 4)
		}
		// The Men Team template gives its spare bye to the weakest who crossed
		// in, which would be the 3rd; it stays for the blocks the sheets print.
		var slots []drawOccupant
		if !slices.ContainsFunc(occ[b], func(o drawOccupant) bool { return o.rank == 3 }) {
			slots = templateSlots(occ[b], plan.mirroredBlock(b))
		}
		if slots == nil {
			slots = layOutBlock(occ[b])
		}
		thirdsMeetWinners(slots)
		blocks[b] = slotTree(slots)
	}
	root, regions := plan.combine(blocks)
	if root == nil {
		return nil
	}
	return &KnockoutDraw{Root: root, Regions: regions, blocks: blocks, poolCourt: AssignPoolsToCourts(len(pools), courts)}
}

// seatThirds adds the 3rds to the blocks: each to the least full block of the
// two quarters its pool is not in; between equally full ones, to the half its
// own winner is not in (D3), so that it meets that winner only in the final.
func (p *drawPlan) seatThirds(pools []Pool, thirds []int, occ [][]drawOccupant) {
	type seat struct{ pool, block int }
	var seats []seat
	for _, pi := range thirds {
		home := p.poolBlock[pi]
		best, cost := -1, [3]int{}
		for b := range occ {
			if p.numBlocks >= 4 && p.group(b) == p.group(home) {
				continue
			}
			sameHalf := 0
			if p.halfOf(b) == p.halfOf(home) {
				sameHalf = 1
			}
			if p.numBlocks < 4 {
				sameHalf = 1 - sameHalf // two blocks: beside its winner, who has the bye
			}
			c := [3]int{len(occ[b]), sameHalf, b}
			if best < 0 || c[0] < cost[0] || (c[0] == cost[0] && (c[1] < cost[1] || (c[1] == cost[1] && c[2] < cost[2]))) {
				best, cost = b, c
			}
		}
		occ[best] = append(occ[best], newDrawOccupant(pools, pi, 3))
		seats = append(seats, seat{pi, best})
	}
	if p.numBlocks < 4 {
		return
	}
	// Two 3rds that each got the half of their own winner trade places.
	wrong := func(s seat) bool { return p.halfOf(s.block) == p.halfOf(p.poolBlock[s.pool]) }
	for i := range seats {
		for j := i + 1; j < len(seats) && wrong(seats[i]); j++ {
			a, b := &seats[i], &seats[j]
			if !wrong(*b) || p.halfOf(a.block) == p.halfOf(b.block) || p.group(a.block) != p.group(b.block) {
				continue
			}
			at := func(s seat) *drawOccupant {
				for k := range occ[s.block] {
					if o := &occ[s.block][k]; o.pool == s.pool && o.rank == 3 {
						return o
					}
				}
				return nil
			}
			x, y := at(*a), at(*b)
			*x, *y = *y, *x
			a.block, b.block = b.block, a.block
		}
	}
}

// thirdsMeetWinners re-pairs the bouts fought in the block's first round so that
// a 3rd meets a pool winner where there is one, else a 2nd. Only 2nds and 3rds
// trade places, so no path changes length.
func thirdsMeetWinners(slots []drawOccupant) {
	roundOne := roundOneSlots(len(slots), func(i int) bool { return slots[i].label != "" })
	// worth is how good a pairing is for a 3rd in it: 3 v 3 worst, then 3 v 2.
	worth := func(a, b drawOccupant) int {
		w := 0
		if a.pool == b.pool {
			w -= 100
		}
		switch {
		case a.rank == 3 && b.rank == 3:
			w -= 10
		case a.rank+b.rank == 5: // 3 v 2
			w--
		}
		return w
	}
	half := func(i int) int { return i * 2 / len(slots) }
	// together counts pool-mates in one half of the block (two or three pools only).
	together := func() (n int) {
		for i, a := range slots {
			for j := i + 1; j < len(slots); j++ {
				if b := slots[j]; a.label != "" && b.label != "" && a.pool == b.pool && half(i) == half(j) {
					n++
				}
			}
		}
		return n
	}
	for improved := true; improved; {
		improved = false
		for i := range slots {
			for j := i + 1; j < len(slots); j++ {
				if !roundOne[i] || !roundOne[j] || i^1 == j || slots[i].rank == slots[j].rank || slots[i].rank == 1 || slots[j].rank == 1 {
					continue
				}
				before, mates := worth(slots[i], slots[i^1])+worth(slots[j], slots[j^1]), together()
				slots[i], slots[j] = slots[j], slots[i]
				if t := together(); t < mates || (t == mates && worth(slots[i], slots[i^1])+worth(slots[j], slots[j^1]) > before) {
					improved = true
					continue
				}
				slots[i], slots[j] = slots[j], slots[i]
			}
		}
	}
}

// fitThirds is which pools' 3rds are drafted under Fit the knockout, the order
// they are seated in: as many as the knockout has places left, or every one that
// can be given where that is fewer. Seeded pools first, in seed order, then pools
// over the minimum in pool order, as a drafted 2nd is chosen at one per pool.
func fitThirds(pools []Pool, minSize, numCourts int) []int {
	size := NextPow2(2 * len(pools))
	need := size - 2*len(pools)
	if need == 0 {
		return nil
	}
	var cands []int
	for i, p := range pools {
		if givesFitThird(p, len(p.Players), minSize) {
			cands = append(cands, i)
		}
	}
	sort.SliceStable(cands, func(a, b int) bool { return poolSeedRank(pools[cands[a]]) < poolSeedRank(pools[cands[b]]) })
	plan := thirdsPlan(pools, need, EffectiveDrawCourts(len(pools), numCourts))
	room := plan.room(size)
	if plan.numBlocks < 4 {
		room = [2]int{need, need}
	}
	var out []int
	for _, pi := range cands {
		to := 1 - plan.group(plan.poolBlock[pi])
		if len(out) < need && room[to] > 0 {
			room[to]--
			out = append(out, pi)
		}
	}
	return out
}

// givesFitThird reports whether a pool of size competitors, holding p's seeds,
// has a 3rd that Fit the knockout may draft.
func givesFitThird(p Pool, size, minSize int) bool {
	return size >= 3 && (poolIsSeeded(p) || size > minSize)
}

// fitThirdsGiven is how many 3rds n competitors in numPools pools can give under
// Fit the knockout, wherever the spare competitors (over the minimum) have to go
// for it (placeThirds). Each pair of quarters gives what the other has room for:
// first from its seeded pools, then from pools with a spare competitor. seeded is
// the roster's seeds in rank order (partitionSeeded).
func fitThirdsGiven(n, minSize int, seeded []Player, numPools, courts int) int {
	pools := make([]Pool, numPools)
	for i, idx := range placeSeedIndices(seeded, numPools, courts, n) {
		if idx >= 0 {
			pool := &pools[idx%numPools]
			pool.Players = append(pool.Players, seeded[i])
		}
	}
	inOrder := make([]Pool, numPools)
	for pre, at := range reorderPositions(numPools, courts, dealUsual) {
		inOrder[at] = pools[pre]
	}
	size := NextPow2(2 * numPools)
	need := size - 2*numPools
	plan := thirdsPlan(inOrder, need, courts)
	wanted := [2]int{need, 0}
	group := func(int) int { return 0 }
	if plan.numBlocks >= 4 {
		room := plan.room(size)
		wanted = [2]int{room[1], room[0]}
		group = func(pi int) int { return plan.group(plan.poolBlock[pi]) }
	}
	var bySeed, others [2]int
	for pi, p := range inOrder {
		if givesFitThird(p, minSize, minSize) {
			bySeed[group(pi)]++
		} else {
			others[group(pi)]++
		}
	}
	given, spare := 0, n-minSize*numPools
	for g := range 2 {
		seeds := min(bySeed[g], wanted[g])
		spared := min(others[g], wanted[g]-seeds, spare)
		given += seeds + spared
		spare -= spared
	}
	return given
}

// placeThirds changes WHICH pools are one over the minimum, never how many, so
// that the 3rds have somewhere to go: a pool's 3rd crosses to the other pair of
// quarters, and one pair may have no room for all it would be sent. It moves
// nothing where Standard's own pools already work. pools hold their seeds, in the
// order they are formed, and post is where reorderPoolsForCourts will put each.
func placeThirds(sizes []int, pools []Pool, post []int, minSize, courts int, fit bool) {
	inOrder := make([]Pool, len(pools))
	for pre, at := range post {
		inOrder[at] = pools[pre]
	}
	thirds := 0
	for _, s := range sizes {
		if s > minSize {
			thirds++
		}
	}
	size := NextPow2(2*len(pools) + thirds)
	if fit {
		size = NextPow2(2 * len(pools))
		thirds = size - 2*len(pools)
	}
	plan := thirdsPlan(inOrder, thirds, courts)
	if plan.numBlocks < 4 {
		return
	}
	room := plan.room(size)
	groupOf := func(pre int) int { return plan.group(plan.poolBlock[post[pre]]) }
	// seeded pools give their 3rd without a spare competitor.
	seeded := func(pre int) bool { return fit && givesFitThird(pools[pre], minSize, minSize) }
	// move takes one spare competitor to group g where that seats another 3rd, or
	// keeps one in the smallest knockout that holds everybody.
	move := func(g int) bool {
		var n [2]int
		for pre, s := range sizes {
			if s > minSize || seeded(pre) {
				n[groupOf(pre)]++
			}
		}
		surplus := n[1-g] > room[g]
		if fit && n[g] >= room[1-g] || !fit && !surplus {
			return false
		}
		from, to := -1, -1
		for pre, s := range sizes {
			if surplus && groupOf(pre) == 1-g && s > minSize && !seeded(pre) {
				from = pre
			}
			if to < 0 && groupOf(pre) == g && s == minSize && !seeded(pre) {
				to = pre
			}
		}
		// A seeded pool's spare goes first: it gives its 3rd without one.
		for pre, s := range sizes {
			if s > minSize && seeded(pre) {
				from = pre
			}
		}
		if from < 0 || to < 0 {
			return false
		}
		sizes[from]--
		sizes[to]++
		return true
	}
	for range sizes {
		if !move(0) && !move(1) {
			return
		}
	}
}
