package engine

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

const shortNote = "This knockout was drawn without 9 pool winners: Pool H, I, J, K, L, M, N, O and P"

// startAKnockoutMatch leaves the first knockout match running, so the knockout
// can no longer be rebuilt.
func startAKnockoutMatch(t *testing.T, store *state.Store, compID string) {
	t.Helper()
	updateBracket(t, store, compID, func(b *state.Bracket) { b.Rounds[0][0].Status = state.MatchStatusRunning })
}

func TestExport_RefusesAKnockoutThatLeavesPeopleOutWhileItCanBeRebuilt(t *testing.T) {
	eng, store, dir := setupShortKnockout(t, func(c *state.Competition) { c.Name = "Open" })

	_, err := eng.ExportCompetitionXlsx("short")
	var refused *KnockoutLeavesOutError
	require.ErrorAs(t, err, &refused)
	assert.Equal(t, []LeftOutCompetition{{ID: "short", Name: "Open", Count: 9, Winners: true}}, refused.Competitions)
	assert.Equal(t, `9 pool winners have no place in the knockout of "Open". Rebuild it on the competition's Overview before you print it.`, err.Error())
	assert.False(t, IsUnexportable(err), "a booklet never leaves it out without a word")

	// The name tags and the registration sheets show no knockout.
	_, _, _, err = eng.ExportCompetitionXlsxWith("short", ExportOptions{KnockoutNotPrinted: true})
	assert.NoError(t, err)

	_, err = eng.RebuildKnockout("short")
	require.NoError(t, err)
	f := openExportedWorkbook(t, eng, "short")
	assert.Empty(t, cellsSaying(t, f, "drawn without"), "everyone has a place")

	t.Run("a check that fails is never taken for a whole knockout", func(t *testing.T) {
		require.NoError(t, os.WriteFile(filepath.Join(dir, "competitions", "short", "pools.csv"), []byte("\"broken"), 0o600))
		comp, err := store.LoadCompetition("short")
		require.NoError(t, err)
		_, err = eng.unseatedNote(comp, ExportOptions{})
		assert.ErrorContains(t, err, "checking who the knockout leaves out")
	})
}

func TestExport_SeveralCompetitionsNameEachOneToRebuild(t *testing.T) {
	eng, store, _ := setupShortKnockout(t, func(c *state.Competition) { c.Name = "Open" })
	drawDojoComp(t, eng, store, "whole", state.CompFormatMixed, 3, uniqueDojos(6))

	_, _, err := eng.ExportTournamentWorkbooks(t.TempDir())
	var refused *KnockoutLeavesOutError
	require.ErrorAs(t, err, &refused)
	require.Len(t, refused.Competitions, 1)
	assert.Equal(t, "short", refused.Competitions[0].ID)

	two := KnockoutLeavesOutError{Competitions: []LeftOutCompetition{
		{Name: "Open", Count: 9, Winners: true}, {Name: "Teams", Count: 1, IsTeam: true},
	}}
	assert.Equal(t, `These knockouts leave people out: "Open" (9 pool winners), "Teams" (1 team that qualified). `+
		"Rebuild each one on its competition's Overview before you print them.", two.Error())
	one := KnockoutLeavesOutError{Competitions: []LeftOutCompetition{{Name: "Open", Count: 1}}}
	assert.Contains(t, one.Error(), `1 person who qualified has no place in the knockout of "Open".`)
}

func TestExport_OnceFoughtPrintsWithANoteNamingThePools(t *testing.T) {
	for name, courts := range map[string][]string{"one shiaijo": {"A"}, "its matches spread over four": {"A", "B", "C", "D"}} {
		t.Run(name, func(t *testing.T) {
			eng, store, _ := setupShortKnockout(t, nil)
			winPool(t, eng, store, "short", "Pool A", "Pool J")
			startAKnockoutMatch(t, store, "short")
			updateBracket(t, store, "short", func(b *state.Bracket) {
				for i := range b.Rounds[0] {
					b.Rounds[0][i].Court = courts[i%len(courts)]
				}
			})
			f := openExportedWorkbook(t, eng, "short")

			// Each shiaijo's pages, and every page of the tree.
			for _, c := range courts {
				found := false
				for _, cell := range cellsSaying(t, f, shortNote) {
					if strings.HasPrefix(cell, helper.SheetEliminationMatches+"!") && strings.Contains(cell, "Shiaijo "+c+"\n") {
						found = true
					}
				}
				assert.True(t, found, "shiaijo %s", c)
			}
			for _, sheet := range f.GetSheetList() {
				if strings.HasPrefix(sheet, helper.SheetTree+" ") {
					note, err := f.GetCellValue(sheet, "A2")
					require.NoError(t, err)
					assert.Equal(t, shortNote, note, sheet)
				}
			}
			pools, err := store.LoadPools("short")
			require.NoError(t, err)
			assert.NotContains(t, strings.Join(cellsSaying(t, f, "drawn without"), " "), pools[9].Players[0].Name, "no person is named")
		})
	}
}

func TestLeftOutPlaces(t *testing.T) {
	assert.Equal(t, "Pool H", leftOutPlaces([]UnseatedPlace{{Pool: "Pool H", Place: "1st"}}, true))
	assert.Equal(t, "Pool A 2nd and Pool C 1st",
		leftOutPlaces([]UnseatedPlace{{Pool: "Pool A", Place: "2nd"}, {Pool: "Pool C", Place: "1st"}}, false))
}

// Before 2.6.0 the settings could be lowered after the draw; the places the
// saved knockout seats still link to their pool.
func TestExport_LinksEveryPlaceTheSavedKnockoutSeats(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	drawDojoComp(t, eng, store, "two", state.CompFormatMixed, 3, uniqueDojos(12), func(c *state.Competition) { c.PoolWinners = 2 })
	comp, err := store.LoadCompetition("two")
	require.NoError(t, err)
	comp.PoolWinners = 1
	require.NoError(t, store.SaveCompetition(comp))

	f := openExportedWorkbook(t, eng, "two")
	seconds := 0
	rows, err := f.GetRows(helper.SheetEliminationMatches)
	require.NoError(t, err)
	for r := range rows {
		for _, col := range []string{"A", "G"} {
			cell := fmt.Sprint(col, r+1)
			formula, err := f.GetCellFormula(helper.SheetEliminationMatches, cell)
			require.NoError(t, err)
			assert.NotContains(t, formula, "''!", cell)
			if strings.Contains(formula, "-2nd") {
				seconds++
			}
		}
	}
	assert.Equal(t, 4, seconds)
}

// cellsSaying lists every cell whose text holds want, as "Sheet!text".
func cellsSaying(t *testing.T, f *excelize.File, want string) []string {
	t.Helper()
	var out []string
	for _, sheet := range f.GetSheetList() {
		rows, err := f.GetRows(sheet)
		require.NoError(t, err)
		for _, row := range rows {
			for _, v := range row {
				if strings.Contains(v, want) {
					out = append(out, sheet+"!"+v)
				}
			}
		}
	}
	return out
}
