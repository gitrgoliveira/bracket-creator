package engine

import (
	"slices"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// EliminationDraw is the knockout both workbook exports of a competition print:
// the SAVED one, whichever release drew it. The layout rules change between
// releases and bracket.json does not, so a knockout worked out again from the
// pools can be another draw than the one being fought, and the results export
// writes each score into the block printed under its match's number.
//
// A drawn competition with pools and no saved knockout gets a new one, refused
// (ErrBlankLayoutUnbuildable) when it cannot be built or leaves anyone out.
//
// nil when there is nothing to print: a league, or a standalone knockout whose
// bracket holds nobody.
func EliminationDraw(comp *state.Competition, pools []helper.Pool, bracket *state.Bracket, numCourts int) (*helper.KnockoutDraw, error) {
	if !comp.IsKnockoutEnabled() {
		return nil, nil
	}
	if isPureKnockout(comp, pools) {
		leaves, keys := knockoutLeaves(comp, pools, bracket)
		return knockoutDrawFromLeaves(leaves, keys, numCourts), nil
	}
	if slices.ContainsFunc(KnockoutLeavesFromBracket(bracket), isEntrant) {
		return savedPoolFedDraw(comp, pools, bracket, numCourts), nil
	}
	if len(pools) == 0 {
		return nil, nil
	}
	draw, err := newPoolFedDraw(comp, pools, numCourts)
	if err != nil {
		players := 0
		for _, p := range pools {
			players += len(p.Players)
		}
		return nil, blankUnbuildable(players, err.Error())
	}
	return draw, nil
}

func isEntrant(leaf string) bool { return leaf != "" }

// newPoolFedDraw works a pool-fed knockout out from the pools, for a page that
// prints one no bracket holds, and refuses one that does not seat every
// qualifier once. The draw that is saved is checked on the bracket itself
// (checkEveryoneSeated).
func newPoolFedDraw(comp *state.Competition, pools []helper.Pool, numCourts int) (*helper.KnockoutDraw, error) {
	draw, sends, err := buildPoolFedDraw(comp, pools, numCourts)
	if err != nil {
		return nil, err
	}
	var seated []string
	if draw != nil {
		seated = helper.TreeLeafLabels(draw.Root)
	}
	if err := helper.CheckEveryoneSeated(helper.QualifierLabels(pools, sends), seated); err != nil {
		return nil, err
	}
	return draw, nil
}

// savedPoolFedDraw is a saved pool-fed knockout as the draw the sheets print:
// its first round, the part of it each shiaijo runs (a Tree page each, or two or
// four), and which of those parts each pool's winner is in, which says whose
// roster a page may carry.
func savedPoolFedDraw(comp *state.Competition, pools []helper.Pool, bracket *state.Bracket, numCourts int) *helper.KnockoutDraw {
	leaves := drawnLeaves(comp, pools, bracket)
	courts := helper.EffectiveDrawCourts(len(pools), numCourts)
	saved := knockoutDrawFromLeaves(leaves, nil, courts)
	if regions := shiaijoRegions(saved.Root, courts); regions != nil {
		saved.Regions = regions
	}

	court := map[string]int{}
	for c, region := range saved.Regions {
		for _, label := range helper.TreeLeafLabels(region) {
			court[label] = c
		}
	}
	poolCourt := make([]int, len(pools))
	for i, p := range pools {
		c, ok := court[helper.QualifierLabel(p.PoolName, 1)]
		if !ok {
			c = -1 // left out of the saved knockout
		}
		poolCourt[i] = c
	}
	// Only a draw built over pools can carry where each was drawn.
	if draw := helper.BuildKnockoutDrawFromAssignment(pools, 1, poolCourt, len(saved.Regions)); draw != nil {
		draw.Root, draw.Regions = saved.Root, saved.Regions
		return draw
	}
	return saved
}

// shiaijoRegions cuts a pool-fed knockout into its n shiaijo. On 1, 2, 4, 8 or 16
// of them the draw joins the shiaijo two by two, so they are the n subtrees one
// depth down the tree, first shiaijo first. nil for any other count, or a tree too
// shallow to cut.
func shiaijoRegions(root *helper.Node, n int) []*helper.Node {
	regions := []*helper.Node{root}
	for len(regions) < n {
		var halves []*helper.Node
		for _, r := range regions {
			if r.LeafNode {
				return nil
			}
			halves = append(halves, r.Left, r.Right)
		}
		regions = halves
	}
	if len(regions) != n {
		return nil
	}
	return regions
}

// drawnLeaves is a saved pool-fed knockout's first round as it was drawn: the
// pool places ("Pool A-1st") the sheets link to the pool results, which stay on
// each match once its pools are decided.
//
// A bracket drawn before 2.0.0 has no such labels until its next pool result
// (ResolveQualifiedPools), so they are worked out here the same way, from the
// frozen layout of that time, on a copy. Where they contradict the bracket (its
// pool settings were changed after the draw) the sides print as they stand.
func drawnLeaves(comp *state.Competition, pools []helper.Pool, bracket *state.Bracket) []string {
	first := slices.Clone(bracket.Rounds[0])
	labelled := bracketHasDrawPlaceholders(bracket)
	if !labelled {
		names := make([]string, len(pools))
		for i, p := range pools {
			names[i] = p.PoolName
		}
		backfillDrawPlaceholdersV1(&state.Bracket{Rounds: [][]state.BracketMatch{first}}, names, comp.EffectivePoolWinners())
	}
	leaves := make([]string, 0, 2*len(first))
	entrants := 0
	for _, m := range first {
		for _, s := range []struct{ side, label string }{{m.SideA, m.PlaceholderA}, {m.SideB, m.PlaceholderB}} {
			contradicts := isEntrant(s.side) != isEntrant(s.label) || (helper.IsPoolFinalistPlaceholder(s.side) && s.side != s.label)
			if contradicts {
				return KnockoutLeavesFromBracket(bracket)
			}
			if isEntrant(s.label) {
				entrants++
			}
			leaves = append(leaves, s.label)
		}
	}
	if !labelled && entrants != len(pools)*comp.EffectivePoolWinners() {
		return KnockoutLeavesFromBracket(bracket)
	}
	return leaves
}
