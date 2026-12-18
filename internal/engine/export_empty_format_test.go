package engine

import (
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestExportCompetitionXlsx_EmptyFormatRendersKnockout pins mp-yuy8's
// state.Competition.EffectiveFormat fix: a competition whose Format was
// never set is standalone knockout (runDrawPipeline's generation switch has
// always built a real bracket via generateKnockout for "" in its `default:`
// case, identically to the literal "knockout" value), so its export must
// render a proper knockout rather than the empty Elimination Matches sheet
// it once printed. Before EffectiveFormat existed, IsKnockoutEnabled() and
// isPureKnockout() both compared Format literally and answered false for "", so
// the knockout sheets stayed empty, with no error.
func TestExportCompetitionXlsx_EmptyFormatRendersKnockout(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "empty-format-knockout"

	createTestCompetition(t, store, compID, "", 0)
	saveTestParticipants(t, store, compID, []string{"Alice", "Bob", "Charlie", "Dave"})
	require.NoError(t, eng.StartCompetition(compID))

	f := openExportedWorkbook(t, eng, compID)
	elim, err := f.GetRows(helper.SheetEliminationMatches)
	require.NoError(t, err)
	assert.Equal(t, 3, countEliminationMatchBlocks(elim),
		"a 4-entrant standalone knockout bracket must render 3 match blocks (F-1) even though Format was never set")
}
