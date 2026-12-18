package helper

import "fmt"

// How many finishers each pool sends to the knockout, and the draw that seats
// them: the one answer the app and the command line share.

// MostExtraQualifierWinners is the most winners per pool Oversized send +1 and
// Fit the knockout draw at (state.ValidateExtraQualifiers refuses more).
const MostExtraQualifierWinners = 2

// DrawPoolKnockout draws the knockout of a pools-then-knockout competition.
// minSize is its players per pool, winners its winners per pool, and mode its
// knockout qualifiers setting (QualifierModeStandard and its siblings).
//
// sends is how many finishers each pool sends on, in pool order. It is worked out
// from the pools and the settings alone, never read off the draw, so that
// CheckEveryoneSeated can hold the finished bracket against it.
//
// Never fall back to another builder when draw is nil or err is set: it would
// seat the wrong qualifiers without a word.
func DrawPoolKnockout(pools []Pool, minSize, winners int, mode string, numCourts int) (draw *KnockoutDraw, sends []int, err error) {
	sends, extra, err := poolSends(pools, minSize, winners, mode, numCourts)
	if err != nil {
		return nil, nil, err
	}
	switch {
	case mode == QualifierModeStandard:
		draw = BuildKnockoutDraw(pools, winners, numCourts)
	case winners == 2:
		draw = buildThirdsDraw(pools, extra, numCourts)
	case mode == QualifierModeLargerPools:
		overrides := make(map[int]int, len(extra))
		for _, pi := range extra {
			overrides[pi] = winners + 1
		}
		draw = BuildKnockoutDrawPerPool(pools, winners, overrides, numCourts)
	default:
		draw = BuildKnockoutDrawFillBracket(pools, minSize, extra, numCourts)
	}
	return draw, sends, nil
}

// poolSends is how many finishers each pool sends on, and which pools send one
// more than winners, in the order the builders seat them.
func poolSends(pools []Pool, minSize, winners int, mode string, numCourts int) (sends, extra []int, err error) {
	if extra, err = extraQualifierPools(pools, minSize, winners, mode, numCourts); err != nil {
		return nil, nil, err
	}
	sends = make([]int, len(pools))
	for i := range sends {
		sends[i] = winners
	}
	for _, pi := range extra {
		sends[pi]++
	}
	return sends, extra, nil
}

// extraQualifierPools is which pools send one finisher more than winners.
func extraQualifierPools(pools []Pool, minSize, winners int, mode string, numCourts int) ([]int, error) {
	if mode != QualifierModeStandard && winners > MostExtraQualifierWinners {
		return nil, fmt.Errorf("no knockout can be drawn with %d winners per pool and an extra one from some pools; the most is %d", winners, MostExtraQualifierWinners)
	}
	switch mode {
	case QualifierModeLargerPools:
		var extra []int
		for i, p := range pools {
			if QualifiersForOversizedPool(len(p.Players), minSize, winners) > winners {
				extra = append(extra, i)
			}
		}
		return extra, nil
	case QualifierModeFillBracket:
		if winners == 2 {
			return fitThirds(pools, minSize, numCourts), nil
		}
		return SelectFillBracketDraftIndices(pools, minSize, numCourts)
	default:
		return nil, nil
	}
}
