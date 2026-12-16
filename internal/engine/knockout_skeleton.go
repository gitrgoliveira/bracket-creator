package engine

import (
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// How a knockout is laid out, for the draw that saves it (bracket.go) and for the
// workbooks. EliminationDraw (printed_knockout.go) is the one entry point both
// workbook builders call, so the two exports of one competition print one
// knockout (mp-ndfu). It lives in engine because internal/export imports engine
// (the reverse import would be a cycle).

// isPureKnockout reports whether comp runs a standalone elimination bracket with
// no pool phase, whose saved first round holds competitors rather than pool
// places. One predicate rather than several hand-copied literals.
//
// Goes through comp.EffectiveFormat() rather than comp.Format directly: an
// unset Format ("") is standalone knockout too (runDrawPipeline's generation
// switch falls to its default case for it), and this predicate must agree
// with generation or a bracket generated for an empty-Format competition
// would have no leaf source at export time.
func isPureKnockout(comp *state.Competition, pools []helper.Pool) bool {
	return len(pools) == 0 && comp.EffectiveFormat() == state.CompFormatKnockout
}

// knockoutLeaves returns the first-round leaf order for a competition with NO
// pool phase to draw from. Its only caller is EliminationDraw.
//
// A pure knockout competition has no pools, so its leaves come from the frozen
// bracket's own first-round order (KnockoutLeavesFromBracket, which cannot
// desync from the stored bracket the score overlay fills in). With no bracket
// there are no leaves: a competition with no draw prints the blank layout
// (blankLayoutXlsx), sized from the expected number of places and naming
// nobody, and its results workbook has no bracket. There is no roster
// fallback here: it printed the competitors' names before the draw existed.
// bracket may be nil for a non-pure-knockout caller: it is consulted only on
// the pure-knockout branch, where both callers load it.
//
// keys is parallel to leaves: each competitor's identity (helper.PlayerKey
// form), or "" for a bye or a legacy side stored without an id.
func knockoutLeaves(comp *state.Competition, pools []helper.Pool, bracket *state.Bracket) (leaves, keys []string) {
	if !isPureKnockout(comp, pools) {
		return nil, nil
	}
	leaves = KnockoutLeavesFromBracket(bracket)
	if len(leaves) == 0 {
		return nil, nil
	}
	keys = make([]string, 0, len(leaves))
	for _, m := range bracket.Rounds[0] {
		keys = append(keys, sideKey(m.SideAID), sideKey(m.SideBID))
	}
	return leaves, keys
}

func sideKey(id string) string {
	if id == "" {
		return ""
	}
	return helper.CompetitorKey(id, "", "")
}

// buildPoolFedDraw is the SINGLE place a pool-fed knockout draw is built from
// a state.Competition plus its currently loaded pools, honoring
// comp.ExtraQualifiers (bc-qual LP-3c, extended to fill-bracket in LP-4).
// Both callers (generatePoolPreviewBracket in bracket.go, for the draw that is
// saved, and newPoolFedDraw in printed_knockout.go, for a page that prints one no
// bracket holds) go through this so they cannot
// independently drift on which builder a given competition uses -- the same
// invariant mp-ndfu already enforces for the plain uniform builder.
//
// Standard mode ("" / state.ExtraQualifiersNone) is exactly the pre-bc-qual
// call: helper.BuildKnockoutDraw with one poolWinners for every pool. This
// branch is untouched by bc-qual (same function, same arguments), which is
// what keeps every existing uniform-mode draw byte-identical to before.
//
// state.ExtraQualifiersLargerPools instead builds a pool-index ->
// qualifier-count override map from comp.QualifiersForPool (state's single
// owner of the oversized-pool arithmetic, bc-qual LP-3b) and calls
// helper.BuildKnockoutDrawPerPool. A pool whose QualifiersForPool differs
// from the uniform poolWinners is included in the map; every other pool is
// omitted, which BuildKnockoutDrawPerPool's own perPoolWinners already
// treats identically to an explicit entry equal to the default
// (draw_perpool.go).
//
// state.ExtraQualifiersFillBracket (bc-qual LP-4) resolves the draft
// selection via helper.SelectFillBracketDraftIndices and calls
// helper.BuildKnockoutDrawFillBracket.
//
// sends is how many finishers each pool sends on, in pool order, worked out from
// the pools alone so that the finished bracket can be checked against it.
//
// err is fill-bracket's alone, for a single pool or a shiaijo count that is not
// 1, 2, 4, 8 or 16. Callers MUST NOT treat it as "nothing to draw" or fall back
// to the uniform builder. Every mode draws every size.
func buildPoolFedDraw(comp *state.Competition, pools []helper.Pool, numCourts int) (draw *helper.KnockoutDraw, sends []int, err error) {
	poolWinners := comp.EffectivePoolWinners()
	sends = make([]int, len(pools))
	for i, p := range pools {
		sends[i] = comp.QualifiersForPool(p)
	}
	switch comp.ExtraQualifiers {
	case state.ExtraQualifiersLargerPools:
		return helper.BuildKnockoutDrawPerPool(pools, poolWinners, extraQualifierOverrides(sends, poolWinners), numCourts), sends, nil
	case state.ExtraQualifiersFillBracket:
		// helper.SelectFillBracketDraftIndices owns the whole draft
		// pipeline (D, capacity, seeded-first selection), shared with
		// cmd/create-pools.go so the CLI and app paths cannot drift. state
		// has no per-pool equivalent of QualifiersForPool for this mode --
		// see that method's doc comment -- so it re-derives from the whole
		// pool set every time.
		draftIdx, err := helper.SelectFillBracketDraftIndices(pools, comp.PoolSize, numCourts)
		if err != nil {
			return nil, nil, err
		}
		for _, pi := range draftIdx {
			sends[pi]++
		}
		return helper.BuildKnockoutDrawFillBracket(pools, comp.PoolSize, draftIdx, numCourts), sends, nil
	default:
		return helper.BuildKnockoutDraw(pools, poolWinners, numCourts), sends, nil
	}
}

// extraQualifierOverrides is sends as the pool-index -> qualifier-count map
// helper.BuildKnockoutDrawPerPool expects: the pools that send more than the
// uniform poolWinners, and no others.
func extraQualifierOverrides(sends []int, poolWinners int) map[int]int {
	overrides := map[int]int{}
	for i, w := range sends {
		if w != poolWinners {
			overrides[i] = w
		}
	}
	return overrides
}

// knockoutDrawFromLeaves is the knockout draw over a pow2 first-round leaf list
// ("" for a bye slot), the one way a leaf list becomes a draw, with each
// competitor's identity stamped on its leaf. keys is parallel to leaves.
// EliminationDraw calls it over a saved bracket's first round, and the
// blank layout over the slot list a draw of its empty places would store
// (blankDraw), so both print one shape for one entrant count.
//
// It goes through helper.BuildSlotTree, NOT CreateBalancedTree: a ragged
// roster's first round carries "" bye slots, and only BuildSlotTree collapses an
// all-empty half instead of giving it a node. CreateBalancedTree drew and
// numbered a junction for each phantom pair: at 5 entrants, 7 printed junctions
// for a 4-bout bracket, with every number after Match 2 off the bracket's own
// (bc-cse). BuildSlotTree is TreeToLeafArray's inverse, so the printed pages, the
// printed numbers and the stored bracket all describe one draw.
//
// Its regions are the drawn shiaijo, NOT the ones the bouts run on: the operator
// moves matches between shiaijo (Engine.UpdateMatchCourt), so a live
// competition's sheets read the shiaijo off the stored match (LiveCourtPlan).
//
// Returns nil for no leaves, or when every slot is a bye: the callers treat a
// nil draw as "nothing to render".
func knockoutDrawFromLeaves(leaves, keys []string, numCourts int) *helper.KnockoutDraw {
	if len(leaves) == 0 {
		return nil
	}
	draw := helper.NewKnockoutDraw(helper.BuildSlotTree(leaves), numCourts)
	if draw == nil {
		return nil
	}
	// An empty slot builds no leaf, so its key is dropped to keep the rest aligned.
	leafKeys := make([]string, 0, len(keys))
	for i, k := range keys {
		if leaves[i] != "" {
			leafKeys = append(leafKeys, k)
		}
	}
	helper.StampEntrantKeys(draw.Root, leafKeys)
	return draw
}

// KnockoutLeavesFromBracket is the pow2 leaf ordering a saved knockout holds now,
// read straight from the frozen bracket's first
// round: each round-1 match contributes SideA then SideB, in order, with "" for a
// bye. Feeding THIS order to the export skeleton is what keeps the printed
// "Round N - Match N" numbering equal to the stored bracket's MatchNumber even
// when seeds.csv has drifted, so overlayBracketScores writes each score into the
// right block. The two numbering walks are equal-by-contract
// (state.Bracket.NumberMatches vs helper.AssignMatchNumbers), but only over the
// same SHAPE: the leaf order alone is not enough, the rebuild must also collapse
// the "" slots below, or the numbering walks over a tree with extra nodes in it
// (see knockoutDrawFromLeaves). Returns nil for a nil/empty bracket (e.g. a knockout
// competition not yet started).
func KnockoutLeavesFromBracket(bracket *state.Bracket) []string {
	if bracket == nil || len(bracket.Rounds) == 0 {
		return nil
	}
	first := bracket.Rounds[0]
	leaves := make([]string, 0, len(first)*2)
	for _, m := range first {
		leaves = append(leaves, m.SideA, m.SideB)
	}
	return leaves
}

// CompetitionCourts is the shiaijo a competition runs on, by NAME.
//
// A competition's courts need not start at A: running one competition on A+B and
// another on C+D is how a 4-shiaijo venue is shared. Naming the bands from their
// POSITION printed "Shiaijo A"/"Shiaijo B" on sheets for courts that competition
// never touches, so the names travel into the workbook rather than a count.
//
// PURE: it takes an already-loaded tournament rather than loading one itself
// (mp-yuy8). Resolution goes through InheritedDrawCourts, where an empty list
// means "inherit the tournament's", so a nil tourn silently gets the positional
// answer back for exactly the legacy records that need the venue's -- callers
// that need the venue's courts must load the tournament themselves and are
// responsible for deciding how a load failure is handled. This used to load the
// tournament itself and swallow the error, degrading to the competition's own
// list on any failure (including a corrupt tournament.md); every caller now
// loads it once, strictly, and shares the result.
func CompetitionCourts(comp *state.Competition, tourn *state.Tournament) []string {
	if comp == nil {
		return helper.CourtLabels(1)
	}
	return InheritedDrawCourts(comp.Courts, tourn)
}

// BracketCourtByMatchNumber maps each numbered bout in a stored bracket to the
// shiaijo it is CURRENTLY on, for the workbook writers to band by.
//
// This is the whole reason the export cannot derive a bout's court from the
// draw: the operator reassigns matches between the tournament's courts while the
// competition runs (Engine.UpdateMatchCourt), so the draw's geometry is only the
// INITIAL answer. Keyed by match number because that is the identity the printed
// sheet and the stored bracket already share by contract (see
// KnockoutLeavesFromBracket). Unnumbered entries are byes and are never printed.
//
// Returns nil for a nil/empty bracket, which the writers read as "no live
// assignment, use the draw" -- the CLI's case, and a competition not yet drawn.
func BracketCourtByMatchNumber(bracket *state.Bracket) map[int64]string {
	if bracket == nil {
		return nil
	}
	out := make(map[int64]string)
	add := func(m *state.BracketMatch) {
		if m == nil || m.MatchNumber == 0 || m.Court == "" {
			return
		}
		out[int64(m.MatchNumber)] = m.Court
	}
	for _, round := range bracket.Rounds {
		for i := range round {
			add(&round[i])
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// PoolCourtByName maps each pool to the shiaijo its matches are ACTUALLY being
// fought on, for the workbook writers to band by.
//
// Same reason as BracketCourtByMatchNumber: the operator moves matches between
// courts while the competition runs, so the drawn allocation is only the initial
// answer, and the Pool Matches sheet is what a shiaijo scores off.
//
// A pool is reported ONLY when every one of its matches agrees on a court. A
// pool split across shiaijo -- one bout moved to catch up, say -- has no single
// band it belongs in, and filing the whole block somewhere half its bouts are
// not would be worse than leaving it on the shiaijo it was drawn for. Those keep
// their drawn band, and the app's schedule stays authoritative for the
// individual bout.
//
// Returns nil when nothing is known, which the writers read as "use the draw".
func PoolCourtByName(matches []state.MatchResult) map[string]string {
	courts := make(map[string]string)
	split := make(map[string]bool)
	for _, m := range matches {
		// PoolNameFromMatchID, not a first-hyphen split: it is this package's
		// owner of that parse and it handles the -TB-/-DH- suffixes and a pool
		// name that itself contains a hyphen, where a naive cut silently folds
		// two pools into one key and reports the pair as split.
		pool, ok := PoolNameFromMatchID(m.ID)
		if !ok || pool == "" {
			continue
		}
		// An unrecorded court is UNKNOWN, not agreement. Skipping those rows
		// instead let ONE bout with a court speak for a pool whose others had
		// none, filing the entire block -- header, matches, standings table and
		// the pool's roster sheet -- under a shiaijo the rest of it is not on.
		// The contract above says a pool is reported only when EVERY one of its
		// matches agrees, and this is the half that was missing; it is the same
		// rule helper.CourtPlan.PageCourt applies to a tree page, for the same
		// reason. Pool matches are created with a court (engine/pools.go), so in
		// practice this only catches legacy or hand-edited rows -- and for those
		// the answer it now gives is the drawn band, which is where they were.
		if m.Court == "" {
			split[pool] = true
			continue
		}
		if seen, ok := courts[pool]; ok && seen != m.Court {
			split[pool] = true
			continue
		}
		courts[pool] = m.Court
	}
	for pool := range split {
		delete(courts, pool)
	}
	if len(courts) == 0 {
		return nil
	}
	return courts
}

// BronzeCourt is the shiaijo the 3rd-place bout is on, or "" when there is none.
//
// The bronze is a SIBLING of bracket.Rounds rather than a row in it, so every
// rounds-only walk misses it -- the recurring mistake this repo already guards
// against in state.findBracketMatchByID. It also carries no match number, so it
// cannot ride BracketCourtByMatchNumber and needs its court passed on its own.
func BronzeCourt(bracket *state.Bracket) string {
	if bracket == nil || bracket.ThirdPlaceMatch == nil {
		return ""
	}
	return bracket.ThirdPlaceMatch.Court
}

// LiveCourtPlan is the court plan for a competition with a stored bracket: where
// every bout is ACTUALLY being fought.
//
// It exists so no caller assembles the plan itself. ByMatch and Bronze must come
// from the SAME bracket and must always be paired -- the 3rd-place bout carries
// no match number, so it cannot ride ByMatch, and an exporter that filled the
// other three fields and forgot it would compile clean and silently print the
// bronze under whichever shiaijo came first. That bug has already been written
// twice; this is the assembly that cannot omit it.
//
// The CLI builds its own two-field plan instead: it renders a blank workbook
// with no stored bracket, so the draw's regions are the only assignment there is.
func LiveCourtPlan(draw *helper.KnockoutDraw, courts []string, bracket *state.Bracket) helper.CourtPlan {
	return helper.CourtPlan{
		Draw:    draw,
		Courts:  courts,
		ByMatch: BracketCourtByMatchNumber(bracket),
		Bronze:  BronzeCourt(bracket),
	}
}
