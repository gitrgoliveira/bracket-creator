package export

import (
	"os"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// A call to court is for the hall, not for the paper: neither workbook changes
// when a pool match and a knockout match are called.
func TestWorkbooks_AreTheSameWithAndWithoutACall(t *testing.T) {
	dir, store, eng, compID := testSetup(t)
	defer os.RemoveAll(dir)
	setCompFormat(t, store, compID, state.CompFormatMixed)
	comp, err := store.LoadCompetition(compID)
	require.NoError(t, err)
	comp.Status = state.CompStatusPools
	comp.PoolWinners = 1
	require.NoError(t, store.SaveCompetition(comp))

	require.NoError(t, store.SavePools(compID, makePools()))
	require.NoError(t, store.SavePoolMatches(compID, []state.MatchResult{
		{ID: "Pool A-0", SideA: "Alice", SideAID: "Alice", SideB: "Bob", SideBID: "Bob", Court: "A",
			IpponsA: []string{"M"}, Winner: "Alice", WinnerID: "Alice", Decision: "fought", Status: state.MatchStatusCompleted},
		{ID: "Pool B-0", SideA: "Charlie", SideAID: "Charlie", SideB: "Dave", SideBID: "Dave", Court: "A", Status: state.MatchStatusScheduled},
	}))
	require.NoError(t, store.SaveBracket(compID, &state.Bracket{Rounds: [][]state.BracketMatch{{{
		ID: "m-r1-0", MatchNumber: 1, Court: "A", Status: state.MatchStatusScheduled,
		SideA: "Alice", SideAID: "Alice", PlaceholderA: "Pool A-1st",
		SideB: "Charlie", SideBID: "Charlie", PlaceholderB: "Pool B-1st",
	}}}}))

	workbooks := func() map[string][]byte {
		results, err := BuildResultsWorkbook(store, eng, compID)
		require.NoError(t, err)
		draw, err := eng.ExportCompetitionXlsx(compID)
		require.NoError(t, err)
		return map[string][]byte{"results": results, "draw": draw}
	}
	before := workbooks()

	for id, sides := range map[string][2]string{"Pool B-0": {"Charlie", "Dave"}, "m-r1-0": {"Alice", "Charlie"}} {
		res, err := eng.SetCourtCall(compID, id, engine.CourtCallRequest{
			Called: true, Court: "A", SideAID: sides[0], SideBID: sides[1], ModifiedAt: time.Now().UnixMilli(),
		})
		require.NoError(t, err)
		require.True(t, res.Applied, res.Message)
		require.True(t, res.Match.IsCalled())
	}

	for name, after := range workbooks() {
		assert.True(t, string(before[name]) == string(after), "the %s workbook must not change with a call", name)
	}
}
