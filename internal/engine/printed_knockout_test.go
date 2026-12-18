package engine

import (
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The saved knockout is printed as it was drawn. With none saved one is laid out
// from the pools, and refused when the draw refuses it.
func TestEliminationDraw_LaysOneOutOnlyWhenNoneIsSaved(t *testing.T) {
	comp := &state.Competition{ID: "c", Format: state.CompFormatMixed, PoolSize: 3, PoolWinners: 1}
	pools := make([]helper.Pool, 4)
	for i := range pools {
		pools[i] = helper.Pool{PoolName: "Pool " + string(rune('A'+i)), Players: make([]helper.Player, 3)}
	}
	draw, err := EliminationDraw(comp, pools, nil, 1)
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"Pool A-1st", "Pool B-1st", "Pool C-1st", "Pool D-1st"}, helper.TreeLeafLabels(draw.Root))

	saved := &state.Bracket{Rounds: [][]state.BracketMatch{{
		{ID: "m-r1-0", PlaceholderA: "Pool D-1st", SideA: "Pool D-1st", PlaceholderB: "Pool A-1st", SideB: "Pool A-1st"},
		{ID: "m-r1-1", PlaceholderA: "Pool B-1st", SideA: "Pool B-1st", PlaceholderB: "Pool C-1st", SideB: "Pool C-1st"},
	}}}
	draw, err = EliminationDraw(comp, pools, saved, 1)
	require.NoError(t, err)
	assert.Equal(t, []string{"Pool D-1st", "Pool A-1st", "Pool B-1st", "Pool C-1st"}, helper.TreeLeafLabels(draw.Root))

	comp.ExtraQualifiers = state.ExtraQualifiersFillBracket
	_, err = EliminationDraw(comp, pools[:1], nil, 1)
	assert.ErrorIs(t, err, ErrBlankLayoutUnbuildable)
}
