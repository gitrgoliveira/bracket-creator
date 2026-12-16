package helper

import (
	"slices"
	"sort"
)

// Per-pool qualifier counts (bead bc-qual, phase LP-3a).
//
// BuildKnockoutDraw and BuildKnockoutDrawFromAssignment take ONE poolWinners
// for the whole competition (see draw.go), which cannot express the 34th EKC
// 2026 Ladies/Men Individual sheets: every pool sends its 1st, but a handful
// of OVERSIZED (4-person) pools also send a 2nd, and that 2nd does not follow
// R4's team-event partner-court crossing (A<->C, B<->D) -- it crosses to the
// SAME-HALF NEIGHBOUR court instead (operator ruling 2: B->A, C->D, witnessed
// on both 2026 sheets; the symmetric involution A->B, D->C is EXTRAPOLATED,
// no sheet shows a court A or D oversized pool). BuildKnockoutDrawPerPool is
// the entry point that expresses this without touching BuildKnockoutDraw's
// signature or any of its callers (cmd/, engine/): every existing call site
// keeps using the uniform builder untouched.
//
// Scope is deliberately narrow, matching what the two 2026 sheets evidence
// and nothing more (fixtures win; see draw_ekc_2026_individual_test.go):
//
//   - defaultWinners is 1 for both real sheets (R4d: "at one qualifier
//     nothing crosses" already holds for every pool's home 1st); a pool
//     mapped to defaultWinners+1 sends exactly ONE extra qualifier, which
//     crosses. A pool mapped to anything else (more than one extra) is out of
//     scope and fails the whole build rather than guessing a placement no
//     sheet corroborates. state.ValidateExtraQualifiers keeps it unreachable.
//   - On the sheets at most ONE crossed-in occupant lands on any one court.
//     Several oversized pools sharing a court and so a destination is LP-3d's
//     extrapolation (seatCrossed).
//   - The crossing map is the fixed 4-court adjacency (court^1: 0<->1,
//     2<->3), which is what "same-half neighbour" means at the only court
//     count either sheet uses; crossNeighbourCourt says what it is at others.
//   - Every size draws (operator ruling 2026-12-16): the extras take the
//     round-1 places first and any left over start one round later.
//
// Where it IS in scope, the pipeline reuses as much of the uniform machinery
// as the shape allows rather than re-deriving it: pool-to-court allocation is
// still AssignPoolsToCourts, a court's home-only block (no crossed occupant,
// e.g. Men court B, whose oversized pool 22 keeps its own winner home while
// its 2nd leaves) still goes through buildBlock unchanged (operator ruling 4:
// a pool sending an extra qualifier earns that qualifier no priority for its
// OWN winner), and the block-to-root assembly (halves, D2, the semifinal and
// final wiring) still goes through drawPlan.combine -- at defaultWinners=1,
// planBlocks already returns one block per court with no subdivision (R4d),
// so block index and court index coincide and combine's ordinary half/quarter
// logic is exactly what both 2026 sheets print (semis on the inner courts,
// final on the first half's inner court). Only the two things per-pool
// changes -- which court a pool's extra qualifier lands on, and where a
// crossed-hosting court seats it -- are new code, in this file; the shape of
// that court's block is the one every other block has (evenBlockRoles).

// BuildKnockoutDrawPerPool builds a court-first knockout draw where most
// pools send defaultWinners qualifiers but a handful send one extra, per
// overrides.
//
// overrides maps a pool's zero-based index (matching pools' own order, the
// same index poolCourt uses everywhere else in this package) to that pool's
// qualifier count. A pool absent from overrides, or mapped to <= 0, sends
// defaultWinners. Values other than defaultWinners+1 are out of scope (see
// the file-level comment) and fail the whole build.
//
// Returns nil when there is nothing to draw, or for an override or a shiaijo
// count no competition can hold. Never fall back to BuildKnockoutDraw: it would
// drop the extra qualifiers.
func BuildKnockoutDrawPerPool(pools []Pool, defaultWinners int, overrides map[int]int, numCourts int) *KnockoutDraw {
	if len(pools) == 0 || defaultWinners <= 0 {
		return nil
	}
	courts := EffectiveDrawCourts(len(pools), numCourts)
	poolCourt := AssignPoolsToCourts(len(pools), courts)
	return buildPerPoolDraw(pools, defaultWinners, overrides, poolCourt, courts)
}

// BuildKnockoutDrawPerPoolFromAssignment is BuildKnockoutDrawPerPool with the
// pool-to-court allocation supplied explicitly, mirroring
// BuildKnockoutDrawFromAssignment's reason for existing: AssignPoolsToCourts
// front-loads its remainder (e.g. 34 pools over 4 courts gives 9/9/8/8), but
// the 34th EKC Ladies Individual sheet runs a SYMMETRIC 9/8/8/9, so replaying
// that reference draw against the draw itself needs the real allocation fed
// in rather than derived.
func BuildKnockoutDrawPerPoolFromAssignment(pools []Pool, defaultWinners int, overrides map[int]int, poolCourt []int, numCourts int) *KnockoutDraw {
	if len(pools) == 0 || defaultWinners <= 0 || len(poolCourt) != len(pools) {
		return nil
	}
	return buildPerPoolDraw(pools, defaultWinners, overrides, poolCourt, clampCourts(numCourts))
}

// perPoolWinners resolves pool pi's qualifier count from overrides, falling
// back to defaultWinners exactly as the file-level comment states.
func perPoolWinners(overrides map[int]int, pi, defaultWinners int) int {
	if overrides != nil {
		if w, ok := overrides[pi]; ok && w > 0 {
			return w
		}
	}
	return defaultWinners
}

// crossNeighbourCourt is the LP-3a crossing map (operator ruling 2): a
// court's same-half neighbour under the fixed 4-court adjacency (0<->1,
// 2<->3). B->A and C->D are witnessed on both 2026 sheets; the involution
// (A->B, D->C) is its unwitnessed symmetric extrapolation, needed only so the
// map is total.
//
// LP-3d adds the ONE court count the sheets never use but clubs constantly
// run: a single shiaijo. There is no other court to cross to, so the extra
// qualifier stays in the only block there is and the separation becomes a
// HALF one -- the crossed 2nd is seated in the opposite half from its own
// pool's winner, which is the same INVARIANT "Fit the knockout" holds for a
// drafted 2nd at one shiaijo (BuildKnockoutDrawFillBracket), though by its
// own split policy rather than this one; see layOutSelfCrossedBlock. Rule
// 3's purpose (the two qualifiers of one pool must not meet before they have
// to) is what survives; "neighbouring court" is the multi-court expression of
// it, not the rule itself.
//
// That reading is an OPERATOR RULING (2026-08-20, amendment to bc-qual
// ruling 3, recorded on the bead): "uniform crossing, no small-draw special
// case" fixes the DESTINATION wherever a neighbour court exists -- it
// rejects the 2025 Junior Individual Female sheet's team-map deviation
// (TestEKC2025JuniorIndividualFemaleCrossesToTheFarShiaijo) -- and at one
// shiaijo, where the map has no referent, the opposite-half seating IS the
// uniform rule at its degenerate size (on 2 shiaijo, "cross to the
// neighbour" and "opposite half of the whole bracket" are the same move).
// The literal alternative, refusing wherever the map has no referent, was
// put to the operator with both layouts drawn out and REJECTED; do not
// re-propose it as a ruling-3 violation.
//
// Nothing else needs adding, because a COMPETITION's shiaijo allocation is
// always a power of two -- 1, 2, 4, 8 or 16, enforced by
// ValidateShiaijoCount (R9) at every entry point and clamped by
// EffectiveDrawCourts. A venue may well have 3 or 5 shiaijo, but it gives a
// single competition 1, 2 or 4 of them and never all 3, so court^1 is always
// a real court here and an odd count above one is not a shape this map has
// to answer for. Passing one anyway returns an out-of-range index, which the
// caller refuses rather than papering over with an invented neighbour.
func crossNeighbourCourt(court, numCourts int) int {
	if numCourts <= 0 || court < 0 || court >= numCourts {
		return -1
	}
	if numCourts == 1 {
		return 0 // self: the separation is by half, see layOutSelfCrossedBlock
	}
	return court ^ 1
}

// buildPerPoolDraw is BuildKnockoutDrawPerPool with the pool-to-court
// allocation supplied explicitly, split out so it can be unit tested against
// a hand-fed allocation the way BuildKnockoutDrawFromAssignment is.
func buildPerPoolDraw(pools []Pool, defaultWinners int, overrides map[int]int, poolCourt []int, numCourts int) *KnockoutDraw {
	if numCourts < 1 || len(poolCourt) != len(pools) {
		return nil
	}

	// An oversized pool's extra qualifier is its compensation, so its size earns
	// its winner no claim to a shorter path here (operator ruling 4, bc-qual).
	occupant := func(pi, rank int) drawOccupant {
		o := newDrawOccupant(pools, pi, rank)
		o.load = 0
		return o
	}

	// Every pool's home ranks (1..defaultWinners) go straight to its own
	// court (R4a/R4d); at most one further "extra" rank (defaultWinners+1)
	// is tracked per pool and routed below.
	homeByCourt := make([][]drawOccupant, numCourts)
	extraPool := make([]int, 0, 4) // pool indices sending the extra qualifier
	for pi := range pools {
		c := poolCourt[pi]
		if c < 0 || c >= numCourts {
			c = 0
		}
		winners := perPoolWinners(overrides, pi, defaultWinners)
		if winners > defaultWinners+1 {
			// More than one extra qualifier: no sheet evidences the further
			// crossing this would need (R4c/D3's rotation ladder is a
			// different rule for a different draw shape). Refuse rather than
			// guess.
			return nil
		}
		for rank := 1; rank <= defaultWinners; rank++ {
			homeByCourt[c] = append(homeByCourt[c], occupant(pi, rank))
		}
		if winners == defaultWinners+1 {
			extraPool = append(extraPool, pi)
		}
	}

	// A court may receive MORE than one crossed occupant (LP-3d): with few
	// courts, several oversized pools share a home court and therefore share
	// a destination.
	crossedByCourt := make([][]drawOccupant, numCourts)
	for _, pi := range extraPool {
		home := poolCourt[pi]
		if home < 0 || home >= numCourts {
			home = 0
		}
		dest := crossNeighbourCourt(home, numCourts)
		if dest < 0 || dest >= numCourts {
			return nil
		}
		crossedByCourt[dest] = append(crossedByCourt[dest], occupant(pi, defaultWinners+1))
	}

	regions := make([]*Node, numCourts)
	for c := 0; c < numCourts; c++ {
		regions[c] = buildPerPoolCourtBlock(homeByCourt[c], crossedByCourt[c], c, numCourts)
	}

	// At defaultWinners, planBlocks(len(pools), defaultWinners, numCourts)
	// must return one block per court (R4d: nothing crosses at 1 qualifier,
	// so there is nothing for planBlocks to subdivide towards). That is what
	// makes block index and court index coincide, which is what lets
	// plan.combine assemble OUR per-court regions directly instead of
	// per-pool needing its own halves/quarters/semifinal logic.
	plan := newDrawPlan(pools, poolCourt, defaultWinners, numCourts)
	if plan.numBlocks != numCourts {
		return nil
	}
	root, courtRegions := plan.combine(regions)
	if root == nil {
		return nil
	}
	return &KnockoutDraw{
		Root:      root,
		Regions:   courtRegions,
		blocks:    regions,
		poolCourt: append([]int(nil), poolCourt...),
	}
}

// buildPerPoolCourtBlock builds one court's block. Home occupants alone go
// through buildBlock unchanged, so a pool sending an extra qualifier elsewhere
// never disturbs its own court's layout (Men court B hosts oversized pool 22's
// winner, never its crossed-out 2nd). A court with a crossed-in occupant is laid
// out below, in the same even shape.
func buildPerPoolCourtBlock(home, crossed []drawOccupant, court, numCourts int) *Node {
	if len(crossed) == 0 {
		return buildBlock(home, false)
	}
	if numCourts == 1 {
		return slotTree(layOutSelfCrossedBlock(home, crossed))
	}
	return slotTree(layOutCrossedBlock(home, crossed, crossedHalfIsTop(court, numCourts)))
}

// layOutCrossedBlock seats a court's home 1sts, in pool order, around the
// crossed-in occupants, in the same even shape a home-only block of that size
// gets: Ladies court A, 9 home 1sts and one crossed 2nd, is split 5/5 exactly
// like the 2025 sheet's court A of 10 home 1sts.
func layOutCrossedBlock(home, crossed []drawOccupant, fromTop bool) []drawOccupant {
	total := len(home) + len(crossed)
	slots := make([]drawOccupant, NextPow2(total))
	roles := evenBlockRoles(total, len(slots))
	seatCrossed(slots, roles, crossed, 0, len(slots), fromTop)
	fillSeats(slots, roles, home)
	grantShorterPaths(slots, outranks)
	return slots
}

// layOutSelfCrossedBlock seats the single-shiaijo draw, where the crossed
// occupants share the block with their own pools' winners because there is no
// other court to cross to. A pool's two qualifiers go in opposite halves, which
// is the separation "crossing" buys on a multi-court draw.
//
// (BuildKnockoutDrawFillBracket reaches the same INVARIANT for a drafted 2nd
// at one shiaijo, but by a different route: it deals the pools to two halves
// (singleShiaijoHalves) and runs its ordinary two-court pipeline.)
//
// The halves are as even as the numbers allow, and the home winners are dealt to
// them in turn, seeds first, so seeds 1 and 3 face seeds 2 and 4 (D6). Where
// that has a seeded winner fight round 1 while an unseeded one does not, or two
// of the four seeds in one quarter, the next most even split is tried; when none
// avoids both, two seeds in one quarter are accepted first.
//
// The seeds' halves are never the reason for a refusal (D7). Where no split seats
// everybody with seeds 1 and 2 apart they share a half, and seeds 3 and 4 take
// the other. That is 2^k-1 pools of which only those of seeds 1 and 2 send an
// extra: 2^k+1 competitors have one bout in round 1, both extras must fight it,
// so they share a half and both their winners are in the other.
func layOutSelfCrossedBlock(home, crossed []drawOccupant) []drawOccupant {
	home = sortBySeedThenPoolOrder(home)
	sendsExtra := make([]bool, len(home))
	topSeeds := 0
	for i, o := range home {
		sendsExtra[i] = slices.ContainsFunc(crossed, func(c drawOccupant) bool { return c.pool == o.pool })
		if o.seed <= maxSeedRanks {
			topSeeds++
		}
	}
	splits := halfSplits(sendsExtra)

	for _, seedHalves := range [][maxSeedRanks]int{{0, 1, 0, 1}, {0, 0, 1, 1}} {
		var seated []drawOccupant
		for _, split := range splits {
			for shift := range 2 {
				homes, ok := split.deal(home, sendsExtra, seedHalves[:topSeeds], shift)
				if !ok {
					break
				}
				slots := layOutCrossedHalves(homes, crossed)
				fair := !seedPassedOver(slots)
				if fair && seedsApart(slots) {
					return slots
				}
				if seated == nil || (fair && seedPassedOver(seated)) {
					seated = slots
				}
			}
		}
		if seated != nil {
			return seated
		}
	}
	return nil
}

// halfSplit says how many pool winners a single shiaijo's two halves take, the
// winners whose pool sends an extra qualifier counted apart from the others.
type halfSplit struct{ plain, sending [2]int }

// halfSplits lists every split of a single shiaijo's draw that keeps the block
// even and rule 3, the most even first and, among equals, the one nearest to
// dealing the winners in turn.
//
// An extra qualifier sits in the half its own winner does not, so the split
// fixes how many extras each half takes. A half of q in a half-width of m slots,
// m/2 <= q <= m, is fought by 2q-m competitors in round 1. The whole block has
// the same number of those places however it is split; a split is listed when no
// more extras are left over than the block as a whole cannot place, so that no
// winner fights in round 1 while an extra starts later. There is always one.
func halfSplits(sendsExtra []bool) []halfSplit {
	winners, extras := len(sendsExtra), 0
	var inTurn halfSplit
	for i, sends := range sendsExtra {
		if sends {
			extras++
			inTurn.sending[i%2]++
		} else {
			inTurn.plain[i%2]++
		}
	}
	mid := NextPow2(winners+extras) / 2
	leftOver := max(0, extras-2*(winners+extras-mid))
	abs := func(n int) int { return max(n, -n) }

	type ranked struct {
		halfSplit
		uneven, moved int
	}
	var fits []ranked
	for sending := 0; sending <= extras; sending++ {
		for plain := 0; plain <= winners-extras; plain++ {
			s := halfSplit{[2]int{plain, winners - extras - plain}, [2]int{sending, extras - sending}}
			top := plain + extras // its own winners, and the extras of the others
			bottom := winners - plain
			if 2*min(top, bottom) < mid || max(top, bottom) > mid ||
				max(0, s.sending[1]-(2*top-mid))+max(0, s.sending[0]-(2*bottom-mid)) > leftOver {
				continue
			}
			fits = append(fits, ranked{s, abs(top - bottom), abs(plain-inTurn.plain[0]) + abs(sending-inTurn.sending[0])})
		}
	}
	sort.SliceStable(fits, func(i, j int) bool {
		if fits[i].uneven != fits[j].uneven {
			return fits[i].uneven < fits[j].uneven
		}
		return fits[i].moved < fits[j].moved
	})
	out := make([]halfSplit, len(fits))
	for i, f := range fits {
		out[i] = f.halfSplit
	}
	return out
}

// deal gives the winners to the two halves in turn until a half has all this
// split allows it. The first of them, the top seeds, go to the halves named in
// seedHalves; the turns of the others move on by shift. ok is false when the
// split has no room for one of the seeds in its half.
func (s halfSplit) deal(home []drawOccupant, sendsExtra []bool, seedHalves []int, shift int) (homes [2][]drawOccupant, ok bool) {
	for i, o := range home {
		room := &s.plain
		if sendsExtra[i] {
			room = &s.sending
		}
		h := (i + shift) % 2
		if i < len(seedHalves) {
			h = seedHalves[i]
			if room[h] == 0 {
				return homes, false
			}
		} else if room[h] == 0 {
			h = 1 - h
		}
		room[h]--
		homes[h] = append(homes[h], o)
	}
	return homes, true
}

// layOutCrossedHalves lays out a single shiaijo's two halves, from a deal that
// halfSplits found room for. In a half the winners stand in pool order, and each
// crossed occupant goes to the half that does NOT hold its own winner.
func layOutCrossedHalves(homes [2][]drawOccupant, crossed []drawOccupant) []drawOccupant {
	var extras [2][]drawOccupant
	for _, c := range crossed {
		h := 0
		if slices.ContainsFunc(homes[0], func(o drawOccupant) bool { return o.pool == c.pool }) {
			h = 1
		}
		extras[h] = append(extras[h], c)
	}
	top, bottom := len(homes[0])+len(extras[0]), len(homes[1])+len(extras[1])
	slots := make([]drawOccupant, NextPow2(top+bottom))
	mid := len(slots) / 2
	roles := splitBlockRoles(top, bottom, len(slots))
	seatCrossed(slots, roles, extras[0], 0, mid, false)
	seatCrossed(slots, roles, extras[1], mid, len(slots), true)
	for h, r := range [2][2]int{{0, mid}, {mid, len(slots)}} {
		sort.SliceStable(homes[h], func(i, j int) bool { return homes[h][i].pool < homes[h][j].pool })
		half := slots[r[0]:r[1]]
		fillSeats(half, roles[r[0]:r[1]], homes[h])
		grantShorterPaths(half, outranks)
		separateSeeds(half)
	}
	return slots
}

// seedsApart reports whether the four seeds D6 places each have a quarter of
// the block to themselves.
func seedsApart(slots []drawOccupant) bool {
	quarters := map[int]bool{}
	for i, o := range slots {
		if o.label == "" || o.rank != 1 || o.seed > maxSeedRanks || len(slots) < 4 {
			continue
		}
		if q := i / (len(slots) / 4); quarters[q] {
			return false
		} else {
			quarters[q] = true
		}
	}
	return true
}

// seedPassedOver reports whether a seeded pool's winner fights round 1 of the
// block while an unseeded one's does not.
func seedPassedOver(slots []drawOccupant) bool {
	roundOne := roundOneSlots(len(slots), func(i int) bool { return slots[i].label != "" })
	for i, a := range slots {
		for j, b := range slots {
			if roundOne[i] && !roundOne[j] && b.seed == noSeed && seedOutranks(a, b) && b.label != "" {
				return true
			}
		}
	}
	return false
}

// seatCrossed gives the crossed occupants the slots fought in round 1 between lo
// and hi before any pool winner is seated (rule 3, bc-qual).
//
// Each takes the second (Aka) slot of a bout, starting from the end of the
// block fromTop names. All six observations on the 2025 and 2026 sheets are
// that one move: Ladies court A, P7 v P16-2nd; Ladies court D, P28 v P19-2nd;
// Men court A, P11 v P22-2nd; Men court D, P36 v P25-2nd; and, on the 2025
// Junior Individual Male, court A P5 v P8-2nd and court D P15 v P11-2nd (court A
// prints that bout's sides the other way round; side order carries no seeding
// meaning). More crossed occupants than bouts take first slots too, and so meet
// each other.
//
// Every size must be drawn (operator ruling, 2026-12-16), so crossed occupants
// beyond the round-1 slots start one round later, as the pool winners do. No
// sheet shows one. They are the first in bye precedence (R6), and they take
// their places the same way: in a pair that starts in that round, so the named
// byes stay with the pool winners, and the byes only after those.
func seatCrossed(slots []drawOccupant, roles []int, crossed []drawOccupant, lo, hi int, fromTop bool) {
	filled := func(i int) bool { return roles[i] >= 0 }
	roundOne := roundOneSlots(len(roles), filled)
	take := func(open, second func(i int) bool) (free []int) {
		for _, side := range []bool{true, false} {
			for n := lo; n < hi; n++ {
				i := n
				if !fromTop {
					i = lo + hi - 1 - n
				}
				if filled(i) && open(i) && second(i) == side {
					free = append(free, i)
				}
			}
		}
		return free
	}
	aka := func(i int) bool { return i%2 == 1 }
	// Outside round 1 a competitor waits for the winner of the bout beside it (a
	// named bye) or stands against another who starts there too, printed next to
	// it or one pair of slots away.
	bye := func(i int) bool { return filled(i^2) && filled(i^3) }
	pairAka := func(i int) bool { return aka(i) || (!filled(i^1) && i&2 != 0) }
	first := take(func(i int) bool { return roundOne[i] }, aka)
	later := append(
		take(func(i int) bool { return !roundOne[i] && !bye(i) }, pairAka),
		take(func(i int) bool { return !roundOne[i] && bye(i) }, aka)...)

	waiting := map[int]bool{}
	for len(crossed)-len(waiting) > len(first) {
		best := -1
		for i := range crossed {
			if !waiting[i] && (best < 0 || byePrecedenceLess(crossed[i], crossed[best])) {
				best = i
			}
		}
		waiting[best] = true
	}
	for i, o := range crossed {
		free := &first
		if waiting[i] {
			free = &later
		}
		slots[(*free)[0]], *free = o, (*free)[1:]
	}
}

// sortBySeedThenPoolOrder orders home 1sts seeds first, then by pool.
func sortBySeedThenPoolOrder(occ []drawOccupant) []drawOccupant {
	sorted := append([]drawOccupant{}, occ...)
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].seed != sorted[j].seed {
			return sorted[i].seed < sorted[j].seed
		}
		return sorted[i].pool < sorted[j].pool
	})
	return sorted
}

// crossedHalfIsTop reports whether the INBOARD end of a crossed-hosting court's
// block -- the end nearer the draw's centre line, which is where rule 3
// (bc-qual) seats the crossed occupant -- is the block's TOP rather than its
// bottom.
//
// Witnessed at the two ends of a 4-court draw only: court A (index 0, the
// FIRST court) is bottom-inboard, court D (the LAST court) is top-inboard,
// and all four 2026 observations plus both 2025 junior ones agree (file
// comment, draw_ekc_2026_individual_test.go). Generalised here by the same
// "nearer the centre" reading -- a court in the first half of the row points
// its inboard side towards the later courts (down/bottom), a court in the
// second half points it towards the earlier courts (up/top) -- which is an
// EXTRAPOLATION for any court besides the two ends of a 4-court draw.
func crossedHalfIsTop(court, numCourts int) bool {
	return court >= numCourts/2
}
