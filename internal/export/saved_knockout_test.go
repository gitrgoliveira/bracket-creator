package export

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	excelize "github.com/xuri/excelize/v2"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// TestExportsPrintTheSavedKnockout opens a tournament folder each release named
// below really wrote (testdata/saved_knockouts) and holds both exports to its
// bracket.json. Today's rules lay both knockouts out differently, so an export
// that works the knockout out again from the pools prints another draw, and the
// results export then writes scores into other competitors' matches.
//
//   - 2.8.0: Oversized, 20 entrants, 4 shiaijo, one of them with fewer matches.
//   - 1.1.0: 2 winners per pool, drawn and half its pools fought by that release,
//     so its first round mixes names and pool places and carries no draw labels.
func TestExportsPrintTheSavedKnockout(t *testing.T) {
	t.Parallel()
	for name, wantPages := range map[string]map[string][]string{
		"drawn_by_2_8_0": {
			"Shiaijo A": {"Pool A-1st", "Pool B-1st", "Pool D-2nd"},
			"Shiaijo B": {"Pool D-1st", "Pool C-1st", "Pool A-2nd"},
			"Shiaijo C": {"Pool E-1st"},
			"Shiaijo D": {"Pool F-1st"},
		},
		"drawn_by_1_1_0": {
			"Shiaijo A": {"Pool A-1st", "Pool B-2nd", "Pool C-1st", "Pool E-1st", "Pool D-2nd"},
			"Shiaijo B": {"Pool B-1st", "Pool A-2nd", "Pool D-1st", "Pool C-2nd", "Pool E-2nd"},
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			const compID = "comp"
			dir := t.TempDir()
			require.NoError(t, os.CopyFS(dir, os.DirFS(filepath.Join("testdata", "saved_knockouts", name))))
			store, err := state.NewStore(dir)
			require.NoError(t, err)
			eng := engine.New(store)

			// As the release left it.
			assertBlocksAreTheSavedMatches(t, store, eng, compID)
			assertTreePages(t, store, eng, compID, wantPages)

			// Every pool fought, and the knockout up to its final.
			fightPools(t, store, eng, compID)
			fightKnockoutUpToTheFinal(t, store, eng, compID)
			assertBlocksAreTheSavedMatches(t, store, eng, compID)
			assertTreePages(t, store, eng, compID, wantPages)
		})
	}
}

// fightPools gives every pool match to whoever stands higher in the pool's list,
// so each pool ends with no tie.
func fightPools(t *testing.T, store *state.Store, eng *engine.Engine, compID string) {
	t.Helper()
	pools, err := store.LoadPools(compID)
	require.NoError(t, err)
	place := map[string]int{}
	for _, p := range pools {
		for i, pl := range p.Players {
			place[pl.ID] = i
		}
	}
	matches, err := store.LoadPoolMatches(compID)
	require.NoError(t, err)
	for _, m := range matches {
		res := m
		res.Status, res.Decision = state.MatchStatusCompleted, "fought"
		res.IpponsA, res.IpponsB = nil, nil
		if place[m.SideAID] < place[m.SideBID] {
			res.Winner, res.WinnerID, res.IpponsA = m.SideA, m.SideAID, []string{"M", "K"}
		} else {
			res.Winner, res.WinnerID, res.IpponsB = m.SideB, m.SideBID, []string{"M", "K"}
		}
		require.NoError(t, eng.RecordMatchResult(compID, m.ID, &res))
	}
	_, _, err = eng.ResolveQualifiedPools(compID)
	require.NoError(t, err)
}

// fightKnockoutUpToTheFinal gives neighbouring matches different scores and
// winning sides, so a result in the wrong block is seen.
func fightKnockoutUpToTheFinal(t *testing.T, store *state.Store, eng *engine.Engine, compID string) {
	t.Helper()
	scores := [][]string{{"M"}, {"K"}, {"D"}, {"T"}, {"M", "K"}, {"K", "D"}, {"D", "T"}}
	bracket, err := store.LoadBracket(compID)
	require.NoError(t, err)
	fought := 0
	for r := range len(bracket.Rounds) - 1 {
		bracket, err = store.LoadBracket(compID) // the previous round's winners
		require.NoError(t, err)
		for _, m := range bracket.Rounds[r] {
			if m.MatchNumber == 0 || m.Status == state.MatchStatusCompleted {
				continue
			}
			score := scores[m.MatchNumber%len(scores)]
			res := &state.MatchResult{
				SideA: m.SideA, SideB: m.SideB, SideAID: m.SideAID, SideBID: m.SideBID,
				Winner: m.SideA, WinnerID: m.SideAID, IpponsA: score,
				Decision: "fought", Status: state.MatchStatusCompleted,
			}
			if m.MatchNumber%2 == 0 {
				res.Winner, res.WinnerID, res.IpponsA, res.IpponsB = m.SideB, m.SideBID, nil, score
			}
			require.NoError(t, eng.RecordMatchResult(compID, m.ID, res))
			fought++
		}
	}
	require.GreaterOrEqual(t, fought, 4)
}

// assertBlocksAreTheSavedMatches reads every block of the results export and
// compares it with the saved match of that number: shiaijo, sides and score.
func assertBlocksAreTheSavedMatches(t *testing.T, store *state.Store, eng *engine.Engine, compID string) {
	t.Helper()
	bracket, err := store.LoadBracket(compID)
	require.NoError(t, err)
	saved := map[int]state.BracketMatch{}
	for _, round := range bracket.Rounds {
		for _, m := range round {
			if m.MatchNumber > 0 {
				saved[m.MatchNumber] = m
			}
		}
	}

	data, err := BuildResultsWorkbook(store, eng, compID)
	require.NoError(t, err)
	f, err := excelize.OpenReader(bytes.NewReader(data))
	require.NoError(t, err)
	defer f.Close()
	const sheet = helper.SheetEliminationMatches
	rows, err := f.GetRows(sheet)
	require.NoError(t, err)

	printed := 0
	for r, row := range rows {
		for c, cell := range row {
			num := parseRoundMatchLabel(cell)
			if num == 0 {
				continue
			}
			printed++
			m, ok := saved[num]
			require.Truef(t, ok, "%q is no saved match", cell)
			assert.Equalf(t, helper.ShiaijoLabel(m.Court), cellAt(rows, 0, c), "%s shiaijo", cell)
			for _, side := range []struct {
				col    int // White (side B) on the left, Red (side A) on the right
				name   string
				id     string
				score  int
				ippons []string
			}{{c, m.SideB, m.SideBID, c + 1, m.IpponsB}, {c + 6, m.SideA, m.SideAID, c + 5, m.IpponsA}} {
				if side.id == "" {
					continue // nobody known yet
				}
				ref, err := excelize.CoordinatesToCellName(side.col+1, r+3)
				require.NoError(t, err)
				shown, err := f.CalcCellValue(sheet, ref)
				require.NoError(t, err)
				assert.Truef(t, strings.HasSuffix(shown, " "+side.name), "%s names %q, saved %q", cell, shown, side.name)
				assert.Equalf(t, domain.IpponsScore(side.ippons), cellAt(rows, r+2, side.score), "%s score", cell)
			}
		}
	}
	assert.Equal(t, len(saved), printed, "one block for each saved match")
}

// assertTreePages compares the Tree pages of both exports with the pool places
// the draw seated on each shiaijo, top to bottom, every place linked to its
// pool's ranking.
func assertTreePages(t *testing.T, store *state.Store, eng *engine.Engine, compID string, want map[string][]string) {
	t.Helper()
	results, err := BuildResultsWorkbook(store, eng, compID)
	require.NoError(t, err)
	stored, err := eng.ExportCompetitionXlsx(compID)
	require.NoError(t, err)
	for name, data := range map[string][]byte{"results": results, "stored draw": stored} {
		f, err := excelize.OpenReader(bytes.NewReader(data))
		require.NoError(t, err)
		defer f.Close()
		got := map[string][]string{}
		for _, sheet := range f.GetSheetList() {
			if !strings.HasPrefix(sheet, helper.SheetTree+" ") {
				continue
			}
			title, err := f.GetCellFormula(sheet, "A1")
			require.NoError(t, err)
			_, court, ok := strings.Cut(strings.TrimRight(title, `")`), " - ")
			require.Truef(t, ok, "%s: %s is titled %q", name, sheet, title)
			for row := 1; row <= 60; row++ {
				for col := helper.TreeLabelCol; col <= helper.TreeLabelCol+6; col++ {
					ref, err := excelize.CoordinatesToCellName(col, row)
					require.NoError(t, err)
					formula, err := f.GetCellFormula(sheet, ref)
					require.NoError(t, err)
					if label, link, ok := strings.Cut(strings.TrimPrefix(formula, `CONCATENATE("`), ` "`); ok {
						got[court] = append(got[court], label)
						assert.Containsf(t, link, "'"+helper.SheetPoolMatches+"'!", "%s: %s must follow the pool's ranking", name, label)
					}
				}
			}
		}
		assert.Equalf(t, want, got, "%s export, places on each shiaijo's page", name)
	}
}
