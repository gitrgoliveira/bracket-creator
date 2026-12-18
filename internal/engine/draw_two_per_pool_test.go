package engine

import (
	"bytes"
	"fmt"
	"regexp"
	"strings"
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	excelize "github.com/xuri/excelize/v2"
)

// startTwoPerPool draws 41 people with a minimum of 3 and two winners per pool on
// two shiaijo. Oversized send +1 makes 13 pools, two of them of 4, which send
// their 3rd; Fit the knockout makes 11 pools and gives eight of them a 3rd.
func startTwoPerPool(t *testing.T, compID, mode string, team bool) (*Engine, *state.Store) {
	t.Helper()
	eng, store, _ := setupTestEngine(t)
	createTestCompetition(t, store, compID, state.CompFormatMixed, 3, func(c *state.Competition) {
		c.PoolWinners = 2
		c.ExtraQualifiers = mode
		c.Courts = []string{"A", "B"}
		if team {
			c.Kind, c.TeamSize = "team", 2
		}
	})
	players := make([]domain.Player, 41)
	for i := range players {
		players[i] = domain.Player{Name: fmt.Sprintf("Player%02d", i), Dojo: fmt.Sprintf("Dojo%02d", i)}
	}
	require.NoError(t, store.SaveParticipants(compID, players))
	require.NoError(t, eng.StartCompetition(compID))
	return eng, store
}

// seatedPlaces is who sits in the place each label ("Pool A-3rd") was drawn into.
func seatedPlaces(t *testing.T, store *state.Store, compID string) map[string]string {
	t.Helper()
	bracket, err := store.LoadBracket(compID)
	require.NoError(t, err)
	seated := map[string]string{}
	for _, round := range bracket.Rounds {
		for _, m := range round {
			for label, side := range map[string]string{m.PlaceholderA: m.SideA, m.PlaceholderB: m.SideB} {
				if strings.HasPrefix(label, "Pool ") {
					seated[label] = side
				}
			}
		}
	}
	return seated
}

// A competition with two winners per pool and either setting runs from the draw to
// the knockout: every pool sends its 1st and 2nd, the extra places are 3rds, and
// each 3rd is taken by whoever finishes 3rd in that pool.
func TestTwoPerPool_ThirdsReachTheKnockout(t *testing.T) {
	for _, tc := range []struct {
		mode          string
		pools, thirds int
	}{
		{state.ExtraQualifiersLargerPools, 13, 2},
		{state.ExtraQualifiersFillBracket, 11, 8},
	} {
		for _, team := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s team=%v", tc.mode, team), func(t *testing.T) {
				compID := "two-per-pool"
				eng, store := startTwoPerPool(t, compID, tc.mode, team)
				comp, err := store.LoadCompetition(compID)
				require.NoError(t, err)
				pools, err := store.LoadPools(compID)
				require.NoError(t, err)
				require.Len(t, pools, tc.pools)

				sizes := map[string]int{}
				for _, p := range pools {
					sizes[p.PoolName] = len(p.Players)
				}
				drawn := seatedPlaces(t, store, compID)
				places := map[string]int{}
				for label := range drawn {
					places[label[len(label)-3:]]++
					if strings.HasSuffix(label, "-3rd") {
						assert.Greaterf(t, sizes[qualifierLabelPool(label)], 3, "%s: only a pool over the minimum sends its 3rd", label)
					}
				}
				assert.Equal(t, map[string]int{"1st": tc.pools, "2nd": tc.pools, "3rd": tc.thirds}, places)
				unseated, err := eng.UnseatedQualifiers(compID)
				require.NoError(t, err)
				assert.Empty(t, unseated.Missing, "the draw leaves nobody out")
				_, err = eng.SwapSuggestionsFor(comp)
				require.NoError(t, err)
				_, err = eng.DojoSeparationFor(comp)
				require.NoError(t, err)

				scoreFillBracketPools(t, eng, store, compID, "", team, true)
				_, err = eng.MaybeAutoCompletePools(compID)
				require.NoError(t, err)

				seated := seatedPlaces(t, store, compID)
				require.Len(t, seated, len(drawn))
				for _, p := range pools {
					finish := drawnPoolNames(t, store, compID, p.PoolName)
					for rank, suffix := range []string{"-1st", "-2nd", "-3rd"} {
						if who, ok := seated[p.PoolName+suffix]; ok {
							assert.Equalf(t, finish[rank], who, "%s%s", p.PoolName, suffix)
						}
					}
				}
			})
		}
	}
}

// Both workbook sheets that show the knockout link a 3rd place to its pool's result.
func TestTwoPerPool_WorkbookLinksTheThirds(t *testing.T) {
	link := regexp.MustCompile(`(Pool [A-Z]+-3rd)\b.*'Pool Matches'!`)
	for mode, thirds := range map[string]int{state.ExtraQualifiersLargerPools: 2, state.ExtraQualifiersFillBracket: 8} {
		t.Run(mode, func(t *testing.T) {
			eng, _ := startTwoPerPool(t, "two-per-pool", mode, false)
			data, err := eng.ExportCompetitionXlsx("two-per-pool")
			require.NoError(t, err)
			wb, err := excelize.OpenReader(bytes.NewReader(data))
			require.NoError(t, err)
			defer wb.Close()
			onTree, onMatches := map[string]bool{}, map[string]bool{}
			for _, sheet := range wb.GetSheetList() {
				on := onTree
				if sheet == "Elimination Matches" {
					on = onMatches
				} else if !strings.HasPrefix(sheet, "Tree") {
					continue
				}
				rows, err := wb.GetRows(sheet)
				require.NoError(t, err)
				for r := range rows {
					for c := range 40 {
						cell, _ := excelize.CoordinatesToCellName(c+1, r+1)
						formula, err := wb.GetCellFormula(sheet, cell)
						require.NoError(t, err)
						require.NotContainsf(t, formula, "''!", "%s!%s", sheet, cell)
						if m := link.FindStringSubmatch(formula); m != nil {
							on[m[1]] = true
						}
					}
				}
			}
			assert.Len(t, onTree, thirds)
			assert.Len(t, onMatches, thirds)
		})
	}
}

// The estimate of a competition still in setup counts the fights its draw makes.
func TestTwoPerPool_EstimateCountsTheDraw(t *testing.T) {
	for _, mode := range []string{state.ExtraQualifiersLargerPools, state.ExtraQualifiersFillBracket} {
		t.Run(mode, func(t *testing.T) {
			eng, store := startTwoPerPool(t, "two-per-pool", mode, false)
			bracket, err := store.LoadBracket("two-per-pool")
			require.NoError(t, err)
			fights := 0
			for _, round := range bracket.Rounds {
				for _, m := range round {
					if m.MatchNumber > 0 {
						fights++
					}
				}
			}
			if bracket.ThirdPlaceMatch != nil {
				fights++
			}
			poolMatches, err := store.LoadPoolMatches("two-per-pool")
			require.NoError(t, err)

			setup, err := store.LoadCompetition("two-per-pool")
			require.NoError(t, err)
			setup.Status = state.CompStatusSetup
			estimate, err := eng.EstimateDraft(setup, &state.Tournament{Courts: []string{"A", "B"}}, 41)
			require.NoError(t, err)
			assert.Equal(t, fights, estimate.KnockoutMatches)
			assert.Equal(t, len(poolMatches), estimate.PoolMatches)
		})
	}
}
