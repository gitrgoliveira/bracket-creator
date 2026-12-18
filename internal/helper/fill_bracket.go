package helper

import (
	"fmt"
	"slices"
	"sort"
)

// The "fill-bracket" qualifier mode (bead bc-qual, phase LP-4: "Fit the
// knockout exactly"). Successor to LP-3a/LP-3c's ExtraQualifiersLargerPools,
// decoded from the WKC combination tables rather than the EKC sheets --
// originally the 19WKC 2024 (Milan) events, then re-derived 2026-08-19 the
// moment the 17WKC 2018 (Incheon) tables were added: the 17WKC Women's Team
// sheet is the one event whose drafts DISCRIMINATE between candidate rules,
// and it overturned the first cut's "oversized pools supply the drafts"
// reading (draw_wkc_test.go holds the sheet-by-sheet evidence).
//
// Where larger-pools cuts pools EXACTLY as standard mode and lets an
// oversized pool send one extra qualifier (leaving the shortfall as byes
// unless the extra fills one), fill-bracket changes how pools are CUT in
// the first place: FillBracketPoolCount picks the pool count so that pool
// winners, plus a handful of DRAFTED 2nd places, exactly fill a power-of-two
// knockout bracket with no byes, or with the fewest at the few small sizes no
// count can fill. SelectFillBracketDrafts chooses which
// pools' 2nds are drafted -- SEEDED pools in seed order, exactly as both WKC
// sheets footnote and fill their draft slots, with oversized pools as this
// package's fallback for a roster without enough seeds;
// BuildKnockoutDrawFillBracket places them.
//
// Placement (rule 3, bc-qual): a drafted 2nd crosses to the OPPOSITE HALF
// of the draw from its own pool's winner -- team-style separation
// (drawPlan.partnerBlock's own R4b crossing rule), NOT larger-pools'
// same-half-neighbour rule (draw_perpool.go's crossNeighbourCourt). Six
// independent observations across the two championships show it (2 on the
// 19WKC women's team sheet at slots 5 and 12 of a flat 16-leaf bracket, 4 on
// the 17WKC one at slots 4, 5, 12 and 13) -- WKC's own outer-edge seed
// geometry stays explicitly OUT OF SCOPE (spec D6 records it as future
// work). This package's court-region machinery is what stays: blocks per
// shiaijo, halves, semis on the middle court. The exact WITHIN-half slot a
// draft lands in beyond "opposite half, round-1 fighting slot, never a bye"
// is this file's own EXTRAPOLATION, driven by the existing block
// layout (buildBlock/interleaveByRank) rather than a replication of WKC's
// specific seating -- labelled on BuildKnockoutDrawFillBracket's own doc
// comment.
//
// SELECTION is CAPACITY-AWARE (second review rework): strict
// seed-then-pool-order drafting can pick two pools that both sit in the SAME
// half of the draw, leaving places in that half that another pool's 2nd could
// have filled.
// SelectFillBracketDrafts now takes the per-half draft CAPACITY
// (FillBracketDraftCapacity, computed from pool/draft COUNTS alone, before
// any pool is chosen) and skips a candidate whose destination half is
// already full rather than taking it and stranding the build -- see
// SelectFillBracketDrafts' own doc comment for the mechanism and the
// 19WKC sheet verification.

// FillBracketPoolCount implements the fill-bracket pool-formation
// objective, which is WKC's own (decoded 2026-08-19 from the 19WKC 2024 and
// 17WKC 2018 combination tables -- all six events that filled a bracket, four
// team and two individual, reproduce under this rule):
//
//  1. P must use every entrant in pools of size minSize or minSize+1
//     ("oversized"): ceil(n/(minSize+1)) <= P <= floor(n/minSize). Where no P
//     does (11 entrants at minSize 4), P is floor(n/minSize), Standard's own
//     count, and some pools are two or more over: 6 and 5.
//  2. The bracket is the SMALLEST power of two any such P can reach,
//     B = NextPow2(ceil(n/(minSize+1))) -- never a bracket a round bigger
//     than the field forces.
//  3. Within that bracket, P is the LARGEST count whose draft requirement
//     D = B - P is EVEN, falling back to an odd-D count only when no even-D
//     count is supplied (rule 4 below).
//
// The evenness preference is not curve-fitting: both sheets that drafted at
// all placed their draft slots mirror-symmetrically, one per half (19WKC
// Women's Team, D=2) or two per half (17WKC Women's Team, D=4), so each half
// of the draw sends exactly as many 2nds as it receives. An odd D cannot do
// that. It stays a PREFERENCE rather than a hard rule so that a range with
// only one legal P (e.g. 11 entrants at minSize 3 -> P=3, D=1) still forms
// rather than refusing a field the builder handles fine -- the asymmetric
// D=1 shape is this package's own extension, no sheet witnesses it.
//
// The six verified events, all at minSize 3:
//
//   - 60  (19WKC Men's Team)         -> P=16, D=0
//   - 49  (17WKC Men's Team)         -> P=16, D=0
//   - 45  (19WKC Women's Team)       -> P=14, D=2. P=15 also uses every
//     entrant, but D=1 is odd; 14 is the largest even-D count, and 14 is
//     what the sheet cut.
//   - 38  (17WKC Women's Team)       -> P=12, D=4.
//   - 203 (19WKC Women's Individual) -> P=64, D=0
//   - 242 (19WKC Men's Individual)   -> P=64, D=0
//
// The rule above says nothing about WHERE the D drafted 2nds come from --
// that is SelectFillBracketDrafts' job (seeded pools first, then oversized).
// But formation cannot IGNORE supply either: the largest even-D count can
// demand more drafts than the roster can deliver (a field just past a
// bracket boundary, say 70 teams -> 22 pools wanting 10 drafts, with 4
// oversized pools -- deliverable only by a roster seeded that deep), and
// every draft short is a bye. The WKC sheets never face this -- their entrant
// counts sit close enough to their brackets that <=4 seeds always cover the
// shortfall -- so what formation does beyond them is this package's own
// extension:
//
//  4. seedRanks is the roster's seed ranks. Only ranks AT MOST P are
//     guaranteed their own pool at pool count P: PoolSeeding places rank r
//     in its own pool for r <= P (R2), while a rank past the pool count
//     wraps into row 1 of an already-seeded pool (seedPoolRank's i%numPools
//     fallback) -- reachable whenever check-in no-shows leave a gapped
//     survivor set (engine.dropSeedAssignments keeps raw ranks) or the
//     operator simply seeds more players than pools form. A candidate P is
//     therefore SUPPLIED when D fits max(|{r in seedRanks : r <= P}|,
//     n - minSize*P) -- the max, not the sum, because a seeded pool can
//     also be the oversized one and must not be counted twice; and the seed
//     term is zero when minSize < 2, since a minimum-size pool of one has
//     no 2nd place to draft. Preference: the largest SUPPLIED even-D count,
//     then the largest SUPPLIED odd-D count, then rule 5.
//
//     (An earlier cut took a scalar seeded-player COUNT and capped it at P.
//     That over-promised on gapped rank sets: {1,2,13,14} on 38 entrants
//     counted 4 while only ranks 1 and 2 land distinct pools at P=12. Pinned
//     by the shared table's gapped rows and the wrapped-rank sweep regime.)
//
// The 45-team sheet pins that preference ORDER, not just the arithmetic:
// P=15 (D=1, odd) is supplied there too -- oversized pools at P=15 would be
// zero, but the sheet's four contiguous seeds cover one draft -- yet the
// sheet cut 14, so even-D must outrank largest-P. An unseeded roster
// degrades gracefully:
// supply is then oversized pools alone, which slides P down toward the
// fatter-pool shapes the first cut of this function produced (e.g. 38
// unseeded -> 10 pools, 6 drafts from 8 oversized).
//
//  5. Where rule 4 supplies no count, or the seeds it counts on stand too many
//     in one half to cross (which is why numCourts is asked), P is one below
//     ceil(n/(minSize+1)). Every pool is then over the minimum, so every pool
//     has a 2nd to give and the bracket fills; as few pools as can be are TWO
//     over: 33 entrants at minSize 3 make 8 pools, seven of 4 and one of 5.
//     (Operator ruling 2026-12-16: make one pool bigger, nobody gets a bye.)
//  6. Where that would put three over the minimum in a pool (15 entrants at
//     minSize 5 would be pools of 8 and 7), P stays at ceil(n/(minSize+1)) and
//     the places no 2nd is there for are byes: drafts is then short of D, by
//     one at 15 at minSize 5, 18 at 6, 21 and 37 at 7, 24 and 42 at 8, and by
//     two at 41 at 8, without seeds. Nobody who qualifies is ever left out.
//
// Rules 5 and 6 are this package's own extension: no sheet has a pool two over
// the minimum. Six of the eight WKC events decoded fill their bracket exactly;
// the 17WKC individuals (171 entrants in 58 pools, 205 in 70) carry byes.
//
// The one size with no draw is a roster that makes a single pool, which has no
// knockout to fill.
//
// Rules 1 to 6 are one winner per pool's. At two, every pool sends its 1st and
// 2nd and the drafts are 3rds (fillBracketTwoPerPoolCount, the same steps). One
// rule holds for both: no pool is cut more than fillBracketMostOver over the
// minimum to save a bye.
func FillBracketPoolCount(n, minSize, poolWinners int, seedRanks []int, numCourts int) (pools, drafts int, err error) {
	if minSize < 1 {
		return 0, 0, fmt.Errorf("the minimum pool size must be at least 1, got %d", minSize)
	}
	if n < 2*minSize {
		return 0, 0, fmt.Errorf("a knockout needs at least 2 pools, but %d participants at %d players per pool make %d; lower the players per pool, or add participants", n, minSize, n/minSize)
	}
	ranked := make([]Player, len(seedRanks))
	for i, r := range seedRanks {
		ranked[i].Seed = r
	}
	seeded, _ := partitionSeeded(ranked)
	if poolWinners == 2 {
		pools, drafts = fillBracketTwoPerPoolCount(n, minSize, seeded, numCourts)
		return pools, drafts, nil
	}
	var byes int
	for _, pools = range fillBracketPoolCounts(n, minSize, seedRanks) {
		if _, byes = fillBracketDeal(n, seeded, pools, minSize, EffectiveDrawCourts(pools, numCourts)); byes == 0 {
			break
		}
	}
	return pools, NextPow2(pools) - pools - byes, nil
}

// fillBracketMostOver is how many over the minimum a pool may be cut to fill the
// knockout (operator ruling 2026-12-16, rules 5 and 6). Past it the empty places
// are byes. A field that makes too few pools for it (23 at a minimum of 8 make 2)
// is shared evenly over them all the same.
const fillBracketMostOver = 2

// fillBracketTwoPerPoolCount is FillBracketPoolCount at two winners per pool: of
// the pool counts that keep every pool within fillBracketMostOver of the minimum,
// the one that leaves the fewest byes; of those, one that keeps every pool within
// one of it; of those, the most pools. So a pool is two over only where that
// avoids byes, and never more to avoid one (operator ruling 2026-12-16: keep the
// WKC way; the sheets have no pool over 4, and the 2018 individuals gave byes).
// The places left over 1sts and 2nds are always even in number.
//
// fitThirdsGiven is how many of the places the 3rds can fill.
func fillBracketTwoPerPoolCount(n, minSize int, seeded []Player, numCourts int) (pools, thirds int) {
	maxP := n / minSize
	minP := min((n+minSize+fillBracketMostOver-1)/(minSize+fillBracketMostOver), maxP)
	fewest, over := 0, 0
	for p := maxP; p >= max(minP, 2); p-- {
		given := fitThirdsGiven(n, minSize, seeded, p, EffectiveDrawCourts(p, numCourts))
		byes, o := NextPow2(2*p)-2*p-given, max((n+p-1)/p-minSize, 1)
		if pools == 0 || byes < fewest || byes == fewest && o < over {
			pools, thirds, fewest, over = p, given, byes, o
		}
	}
	return pools, thirds
}

// fillBracketPoolCounts is the pool counts FillBracketPoolCount tries, the
// preferred one first; the last is the one it settles for.
func fillBracketPoolCounts(n, minSize int, seedRanks []int) []int {
	maxP := n / minSize
	minP := (n + minSize) / (minSize + 1) // ceil(n / (minSize+1))
	// Too many left over for one extra each: the count Standard cuts, with the
	// leftover shared evenly. Every pool is then over the minimum, so every pool
	// has a 2nd to draft. A knockout needs at least two pools, which only 2
	// entrants at a minimum of 1 would otherwise miss (ceil(n/(minSize+1)) is 1
	// there).
	minP = max(min(minP, maxP), 2)

	// NextPow2 is nondecreasing in P, so the smallest reachable bracket is
	// minP's, and every P at or below that bracket's size reaches it.
	bracket := NextPow2(minP)
	top := min(maxP, bracket)

	// Distinct positive seed ranks, sorted, so rule 4's |{r <= p}| is one
	// binary scan per candidate. ApplySeeds already guarantees distinct
	// ranks; the dedupe is defensive against a hand-fed list.
	ranks := make([]int, 0, len(seedRanks))
	seen := make(map[int]bool, len(seedRanks))
	for _, r := range seedRanks {
		if r > 0 && !seen[r] {
			seen[r] = true
			ranks = append(ranks, r)
		}
	}
	sort.Ints(ranks)

	// Rule 4's guaranteed draft-candidate count at pool count p; see the doc
	// comment for why only ranks <= p count and why the terms combine by max.
	supplied := func(p int) bool {
		seedSupply := 0
		if minSize >= 2 {
			seedSupply = sort.SearchInts(ranks, p+1)
		}
		return bracket-p <= max(seedSupply, n-minSize*p)
	}

	// Largest supplied even-D count first, then largest supplied odd-D.
	var counts []int
	for _, wantOdd := range []int{0, 1} {
		for p := top; p >= minP; p-- {
			if (bracket-p)%2 == wantOdd && supplied(p) {
				counts = append(counts, p)
			}
		}
	}
	if below := minP - 1; below*(minSize+fillBracketMostOver) >= n {
		counts = append(counts, below) // rule 5
	}
	return append(counts, minP) // rule 6
}

// fillBracketCourtLayout is the per-court/per-half target arithmetic shared
// by FillBracketDraftCapacity (feeding capacity-aware selection, run BEFORE
// any draft is chosen) and buildFillBracketDraw (placement, run AFTER) so
// the two cannot disagree: both derive it from the SAME inputs -- pool
// count, draft COUNT, shiaijo count -- never from which specific pools end
// up drafted.
type fillBracketCourtLayout struct {
	poolCourt []int // per-pool court index (real, or synthetic 0/1 for the 1-shiaijo emulation)
	numCourts int   // effective court count (2 for the 1-shiaijo case)
	plan      *drawPlan
	need      []int // per-court draft need (target - homeCount[c])
	poolHalf  []int // per-pool home half (0/1)

	capacityByHalf [2]int // per-half total draft need (sum of need[c] over that half's courts)
}

// computeFillBracketCourtLayout derives the layout for len(pools) pools plus
// `drafts` drafted 2nds (FillBracketPoolCount's own D) spread over numCourts
// shiaijo (EffectiveDrawCourts' count), poolCourt being each pool's.
// numCourts==1 is internally treated as two synthetic halves
// (singleShiaijoHalves), as buildFillBracketSingleCourtDraw does.
//
// Returns ok=false when the per-court target T is not achievable -- see
// BuildKnockoutDrawFillBracket's doc comment for the derivation of why this
// never happens for a power-of-two numCourts.
func computeFillBracketCourtLayout(pools []Pool, drafts int, poolCourt []int, numCourts int) (*fillBracketCourtLayout, bool) {
	if len(pools) == 0 {
		return nil, false
	}
	effCourts := numCourts
	if numCourts == 1 {
		poolCourt = singleShiaijoHalves(pools)
		effCourts = 2
	}

	// plan supplies the block/half bookkeeping only (LP-3a precedent): at
	// one qualifier per pool nothing subdivides (R4d), so plan.numBlocks
	// must equal effCourts -- block index == court index -- or the
	// per-court arithmetic below does not correspond to plan.halfOf's
	// notion of "half".
	plan := newDrawPlan(pools, poolCourt, 1, effCourts)
	if plan.numBlocks != effCourts {
		return nil, false
	}

	homeCount := make([]int, effCourts)
	for _, c := range poolCourt {
		homeCount[c]++
	}
	maxHome := 0
	for _, c := range homeCount {
		if c > maxHome {
			maxHome = c
		}
	}

	// T: the single per-court target occupancy every court ends at exactly
	// (see BuildKnockoutDrawFillBracket's doc comment for the derivation).
	// Checked three ways rather than assumed: it must divide the total
	// evenly, it must be a power of two (buildBlock pads a non-power-of-two
	// occupant count with a real bye, which is exactly what T being a power
	// of two rules out), and it must be at least as large as every court's
	// own home-pool count (else that court would need a NEGATIVE number of
	// drafts, which is meaningless).
	total := len(pools) + drafts
	if total == 0 || total%effCourts != 0 {
		return nil, false
	}
	target := total / effCourts
	if target < maxHome || NextPow2(target) != target {
		return nil, false
	}

	need := make([]int, effCourts)
	var capacityByHalf [2]int
	for c := 0; c < effCourts; c++ {
		n := target - homeCount[c]
		if n < 0 {
			// Unreachable given target >= maxHome above; kept as an
			// explicit invariant check rather than trusted.
			return nil, false
		}
		need[c] = n
		capacityByHalf[plan.halfOf(c)] += n
	}

	poolHalf := make([]int, len(pools))
	for pi, c := range poolCourt {
		poolHalf[pi] = plan.halfOf(c)
	}

	return &fillBracketCourtLayout{
		poolCourt:      poolCourt,
		numCourts:      effCourts,
		plan:           plan,
		need:           need,
		poolHalf:       poolHalf,
		capacityByHalf: capacityByHalf,
	}, true
}

// FillBracketDraftCapacity exposes the per-pool home HALF and per-half
// draft CAPACITY (rule 3, bc-qual LP-4) that SelectFillBracketDrafts needs
// for capacity-aware selection -- computed from pool/draft COUNTS alone,
// before any specific pool is chosen, so a caller selects drafts and then
// builds the placement (BuildKnockoutDrawFillBracket) from the exact same
// arithmetic and the two cannot desync.
//
// drafts is the draft COUNT (FillBracketPoolCount's own D); numCourts is
// the shiaijo allocation the draw will run on (1 is emulated as two
// synthetic halves, exactly as BuildKnockoutDrawFillBracket's own
// single-shiaijo path). ok is false when this shape's per-court target is
// not achievable (see BuildKnockoutDrawFillBracket's doc comment) --
// treat that as fill-bracket being out of scope for this (pools, drafts,
// courts) triple, the same conclusion BuildKnockoutDrawFillBracket itself
// would reach.
func FillBracketDraftCapacity(pools []Pool, minSize, drafts, numCourts int) (poolHalf []int, capacityByHalf [2]int, ok bool) {
	return fillBracketDraftCapacity(pools, drafts, FillBracketPoolCourts(pools, minSize, numCourts), EffectiveDrawCourts(len(pools), numCourts))
}

// fillBracketDraftCapacity is FillBracketDraftCapacity with each pool's shiaijo
// supplied.
func fillBracketDraftCapacity(pools []Pool, drafts int, poolCourt []int, courts int) (poolHalf []int, capacityByHalf [2]int, ok bool) {
	layout, ok := computeFillBracketCourtLayout(pools, drafts, poolCourt, courts)
	if !ok {
		return nil, [2]int{}, false
	}
	return layout.poolHalf, layout.capacityByHalf, true
}

// fillBracketDraftCandidate is THE membership rule for the draft-candidate
// set: a pool with a 2nd place to give (at least two members) that is either
// seeded or oversized. One owner, used by SelectFillBracketDrafts' scan AND
// by the sweep's fillBracketSupplyHolds re-check (fill_bracket_test.go), so
// the two can never drift -- the previous hand-copied test predicate had
// already dropped the minSize guard.
func fillBracketDraftCandidate(p Pool, minSize int) bool {
	if len(p.Players) < 2 {
		return false // no 2nd place to draft
	}
	return poolIsSeeded(p) || poolIsOversized(p, minSize)
}

// poolIsOversized is the spare-competitor half of that rule: more members
// than the minimum pool size, as poolIsSeeded is the seeded half.
func poolIsOversized(p Pool, minSize int) bool {
	return minSize > 0 && len(p.Players) > minSize
}

// SelectFillBracketDrafts returns the zero-based pool indices whose 2nd
// place is DRAFTED into the fill-bracket knockout (rule 2, bc-qual LP-4).
//
// Candidates are the SEEDED pools, in seed order, then the OVERSIZED pools
// (more than minSize members) in pool order; a pool that is both is one
// candidate, ranked as seeded. Seeded-first is WKC's own rule, and the only
// reading both championships' sheets support:
//
//   - 19WKC Women's Team needs 2 drafts and takes them from blocks 1 and 16
//     -- the two NAMED seeds (Japan, Korea). Block 9 is oversized too and
//     sends nothing: it is seed 3 or 4, and only two were needed. Seed order
//     explains that; size cannot.
//   - 17WKC Women's Team needs 4 and takes them from blocks 1, 16, 8 and 9
//     -- exactly the four blocks its own footnote seeds ("Seed 1a: Japan,
//     16a: Korea / Seed 8a,9a: USA & Brasil by Draw"), and blocks 8 and 9
//     hold THREE teams each, so two of the four drafted blocks are not
//     oversized at all. This is the sheet that killed the first cut's
//     oversized-only rule, which could never reach it and refused the whole
//     shape.
//
// The oversized tail is this package's own fallback, no sheet witnesses it:
// a roster with fewer seeds than drafts would otherwise refuse outright,
// when an oversized pool has a spare competitor to give. Unseeded rosters
// therefore behave exactly as the first cut did (every candidate is
// unseeded-oversized, taken in pool order).
//
// Selection is CAPACITY-AWARE (second review rework): a candidate is taken
// ONLY if the OPPOSITE half from its own home (rule 3) still has remaining
// draft capacity; a candidate whose destination half is already full is
// SKIPPED and the scan continues down the order. Strict priority order alone
// can pick two pools whose homes are BOTH in the same half when the draw has
// only one destination slot left in the opposite half.
//
// poolHalf and capacityByHalf come from FillBracketDraftCapacity, computed
// over the SAME pool set before any pool is chosen; poolHalf is indexed
// defensively.
//
// The list is shorter than the total capacity only where no more pools have a
// 2nd that can cross: each place left is a bye. FillBracketPoolCount cuts the
// pools so that this happens at a few small sizes alone (its rule 6), and
// pools drawn under other settings are still drawn in full, with byes.
func SelectFillBracketDrafts(pools []Pool, minSize int, poolHalf []int, capacityByHalf [2]int) []int {
	total := capacityByHalf[0] + capacityByHalf[1]
	if total <= 0 {
		return nil
	}

	type candidate struct {
		idx  int
		seed int
	}
	var cands []candidate
	for i, p := range pools {
		if !fillBracketDraftCandidate(p, minSize) {
			continue
		}
		cands = append(cands, candidate{idx: i, seed: poolSeedRank(p)})
	}

	// SEEDED pools first, in seed order, then oversized pools in pool order.
	// The seed key alone carries all of that: poolSeedRank returns
	// math.MaxInt for an unseeded pool, so every finite (seeded) key sorts
	// ahead of the whole unseeded tail, in which the key decides nothing and
	// the idx tiebreak is the pool order. A pool that is both seeded and
	// oversized is one candidate, ranked as seeded.
	sort.SliceStable(cands, func(i, j int) bool {
		if cands[i].seed != cands[j].seed {
			return cands[i].seed < cands[j].seed
		}
		return cands[i].idx < cands[j].idx
	})

	remaining := capacityByHalf // [2]int is a value type: this copies, leaving the caller's untouched
	out := make([]int, 0, total)
	for _, c := range cands {
		if len(out) >= total {
			break
		}
		home := 0
		if c.idx >= 0 && c.idx < len(poolHalf) {
			home = poolHalf[c.idx]
		}
		dest := 1 - home
		if remaining[dest] <= 0 {
			continue // this candidate's destination half is full: skip, keep scanning
		}
		remaining[dest]--
		out = append(out, c.idx)
	}
	return out
}

// SelectFillBracketDraftIndices resolves the WHOLE fill-bracket draft
// pipeline for a built pool set: D = NextPow2(len(pools)) - len(pools)
// drafts, per-half capacity via FillBracketDraftCapacity, then the
// capacity-aware seeded-first scan of SelectFillBracketDrafts. One owner for
// the CLI (cmd/create-pools.go) and the engine (buildPoolFedDraw) -- the
// hand-copied pipeline was the same CLI/engine drift class the shared
// BuildPoolPhase* helpers exist to close. The error is for pools no
// organiser can draw today: a single pool, or a shiaijo count that is not 1, 2,
// 4, 8 or 16 (R9), both refused before the pools are formed.
func SelectFillBracketDraftIndices(pools []Pool, minSize, numCourts int) ([]int, error) {
	return selectFillBracketDraftIndices(pools, minSize, FillBracketPoolCourts(pools, minSize, numCourts), EffectiveDrawCourts(len(pools), numCourts))
}

// selectFillBracketDraftIndices is SelectFillBracketDraftIndices with each
// pool's shiaijo supplied.
func selectFillBracketDraftIndices(pools []Pool, minSize int, poolCourt []int, numCourts int) ([]int, error) {
	drafts := NextPow2(len(pools)) - len(pools)
	poolHalf, capacityByHalf, ok := fillBracketDraftCapacity(pools, drafts, poolCourt, numCourts)
	if !ok {
		return nil, fmt.Errorf("no knockout can be drawn from %d pool(s) on %d shiaijo: it takes at least 2 pools, and 1, 2, 4, 8 or 16 shiaijo", len(pools), numCourts)
	}
	return SelectFillBracketDrafts(pools, minSize, poolHalf, capacityByHalf), nil
}

// BuildKnockoutDrawFillBracket builds a court-first knockout draw for the
// fill-bracket qualifier mode (bc-qual LP-4). Every pool sends its
// winner to its own court's region (R4a, unchanged from every other builder
// in this package); each pool in draftPoolIdx (selected by
// SelectFillBracketDrafts) ALSO sends its 2nd place, which crosses to a
// court in the OPPOSITE HALF of the draw from its own pool -- see the
// file-level comment for the evidence and the WKC-geometry scope line.
//
// The per-court TARGET occupancy (first rework, review finding): every
// court has the SAME number of places T, computed as
// T = NextPow2(len(pools)) / numCourts, not "whichever court happens to hold
// the most pools, topped up by at most one draft each". T is ALWAYS a power of
// two here, by construction: numCourts is a power of two (R9), and a power of
// two divided by a smaller one is another. A court
// may receive ZERO, ONE, or MULTIPLE drafts to reach T (the single-shiaijo
// case takes every draft on its own "court"). A court that reaches it is a
// full block with no bye; one left short, at the few sizes with fewer 2nds to
// draft than places (FillBracketPoolCount's rule 6), is laid out by buildBlock
// as any block with byes is, by R6's precedence.
//
// Scope, and why anything outside it returns nil rather than guessing: T must
// divide the total evenly, be a power of two, and be no smaller than any
// court's own home-pool count (computeFillBracketCourtLayout), and the drafts
// crossing into a half must not outnumber its places (rule 3), which a list
// from SelectFillBracketDrafts never does. Formation puts the pools with a 2nd
// to give where the drafts can cross (fill_bracket_shares.go); see
// TestFillBracketFormationAndBuilderAgree.
//
// A single-shiaijo competition (numCourts clamps to 1) has no second COURT
// to be the "opposite half", so it is handled by
// buildFillBracketSingleCourtDraw below: R4(e)'s existing move (the
// uniform/larger-pools builders already emulate two partner courts with two
// internal half-blocks at one shiaijo) applied to fill-bracket's own
// target/need arithmetic.
func BuildKnockoutDrawFillBracket(pools []Pool, minSize int, draftPoolIdx []int, numCourts int) *KnockoutDraw {
	return buildFillBracketOn(pools, draftPoolIdx, FillBracketPoolCourts(pools, minSize, numCourts), EffectiveDrawCourts(len(pools), numCourts))
}

// buildFillBracketOn is BuildKnockoutDrawFillBracket with each pool's shiaijo
// supplied.
func buildFillBracketOn(pools []Pool, draftPoolIdx, poolCourt []int, courts int) *KnockoutDraw {
	if len(pools) == 0 {
		return nil
	}
	if courts == 1 {
		return buildFillBracketSingleCourtDraw(pools, draftPoolIdx)
	}
	return buildFillBracketDraw(pools, draftPoolIdx, poolCourt, courts)
}

// singleShiaijoHalves deals a single shiaijo's pools to the two halves of its
// draw in turn: the seeded pools first, in seed order, so that seeds 1 and 3
// face seeds 2 and 4 (D6), then the others in pool order. Without seeds that is
// the deinterleave ReorderPoolsForCourts uses to spread oversized pools over
// real shiaijo. By pool order alone seeds 1 and 2 shared a half at 3, 5, 9, 17
// and 33 pools.
//
// It is the one owner of the split: the capacity SelectFillBracketDrafts picks
// against (computeFillBracketCourtLayout) and the draw itself both ask it.
func singleShiaijoHalves(pools []Pool) []int {
	order := make([]int, len(pools))
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(i, j int) bool {
		return poolSeedRank(pools[order[i]]) < poolSeedRank(pools[order[j]])
	})
	half := make([]int, len(pools))
	for turn, pi := range order {
		half[pi] = turn % 2
	}
	return half
}

// buildFillBracketSingleCourtDraw is BuildKnockoutDrawFillBracket's R4(e)
// counterpart for a single shiaijo (rework, review finding): "opposite
// half" has no second COURT to mean at one shiaijo. Exactly as the
// uniform/larger-pools builders already emulate two partner courts with two
// internal half-blocks at one shiaijo, this splits the pool set into two
// SYNTHETIC halves (singleShiaijoHalves), builds them through the exact same
// buildFillBracketDraw machinery used for 2+ real shiaijo (treating the two
// synthetic halves as two synthetic "courts", so a drafted pool's winner
// and its own draft always land in different synthetic halves), and
// returns the combined tree as the one real shiaijo's single region.
//
// This is a genuine EXTRAPOLATION: no sheet witnesses a 1-shiaijo
// fill-bracket draw at all, and the split is this package's own choice among
// several that would equally satisfy "opposite half".
func buildFillBracketSingleCourtDraw(pools []Pool, draftPoolIdx []int) *KnockoutDraw {
	if len(pools) == 0 {
		return nil
	}
	d := buildFillBracketDraw(pools, draftPoolIdx, singleShiaijoHalves(pools), 2)
	if d == nil {
		return nil
	}
	return &KnockoutDraw{
		Root:    d.Root,
		Regions: []*Node{d.Root},
		blocks:  d.blocks,
		// Every pool is on the ONE real shiaijo (index 0); the synthetic
		// 0/1 split above is an internal construction detail, not a real
		// court assignment, and must not leak into what PoolCourt reports.
		poolCourt: make([]int, len(pools)),
	}
}

// buildFillBracketDraw is BuildKnockoutDrawFillBracket with the
// pool-to-court allocation supplied explicitly, split out for the same
// reason BuildKnockoutDrawFromAssignment and
// BuildKnockoutDrawPerPoolFromAssignment are: it can be exercised directly
// against a hand-fed allocation in tests. numCourts here may be a SYNTHETIC
// court count (buildFillBracketSingleCourtDraw calls it with 2 synthetic
// halves for one real shiaijo); it does not have to equal the real shiaijo
// count.
func buildFillBracketDraw(pools []Pool, draftPoolIdx []int, poolCourt []int, numCourts int) *KnockoutDraw {
	if numCourts < 2 || len(poolCourt) != len(pools) {
		return nil
	}

	layout, ok := computeFillBracketCourtLayout(pools, NextPow2(len(pools))-len(pools), poolCourt, numCourts)
	if !ok {
		return nil
	}
	plan, need := layout.plan, layout.need

	homeByCourt := make([][]drawOccupant, numCourts)
	for pi, c := range poolCourt {
		homeByCourt[c] = append(homeByCourt[c], newDrawOccupant(pools, pi, 1))
	}

	// Rule 3 (opposite half): the drafts of one half fill the other's places.
	var draftsInto [2][]int
	for _, pi := range draftPoolIdx {
		into := 1 - layout.poolHalf[pi]
		draftsInto[into] = append(draftsInto[into], pi)
	}

	// Deterministic distribution within each opposite-half group: draft
	// priority order (already seed-then-pool-order, from
	// SelectFillBracketDrafts) against destination COURT order, filling
	// each court's need[c] places before moving to the next court. This is
	// the doc comment's flagged EXTRAPOLATION -- the single witnessed sheet
	// does not choose among multiple valid opposite-half destinations, or
	// among multiple drafts landing on the same court.
	crossedByCourt := make([][]drawOccupant, numCourts)
	for half, drafts := range draftsInto {
		if len(drafts) > layout.capacityByHalf[half] {
			return nil
		}
		leaveByes(need, homeByCourt, func(c int) bool { return plan.halfOf(c) == half }, layout.capacityByHalf[half]-len(drafts))
		for c := range numCourts {
			if plan.halfOf(c) != half {
				continue
			}
			for _, pi := range drafts[:need[c]] {
				crossedByCourt[c] = append(crossedByCourt[c], newDrawOccupant(pools, pi, 2))
			}
			drafts = drafts[need[c]:]
		}
	}

	regions := make([]*Node, numCourts)
	for c := 0; c < numCourts; c++ {
		occ := append(append([]drawOccupant{}, homeByCourt[c]...), crossedByCourt[c]...)
		regions[c] = buildBlock(occ, plan.mirroredBlock(c))
		if regions[c] == nil {
			return nil
		}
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

// leaveByes takes byes places out of need, over the courts of one half, so that
// no draft is sent to them. Each goes to the court whose best pool winner has
// the first claim to a bye (R6), one a court before any has two.
func leaveByes(need []int, home [][]drawOccupant, inHalf func(court int) bool, byes int) {
	given := make([]int, len(need))
	for ; byes > 0; byes-- {
		to := -1
		for c := range need {
			if need[c] == 0 || !inHalf(c) {
				continue
			}
			if to < 0 || given[c] < given[to] ||
				given[c] == given[to] && byePrecedenceLess(firstToBye(home[c]), firstToBye(home[to])) {
				to = c
			}
		}
		given[to]++
		need[to]--
	}
}

// firstToBye is the occupant R6 gives a block's bye to.
func firstToBye(occ []drawOccupant) drawOccupant {
	return slices.MinFunc(occ, func(a, b drawOccupant) int {
		if byePrecedenceLess(a, b) {
			return -1
		}
		return 1
	})
}
