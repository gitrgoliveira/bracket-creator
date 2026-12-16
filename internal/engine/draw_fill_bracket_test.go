package engine

import (
	"bytes"
	"fmt"
	"strings"
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	excelize "github.com/xuri/excelize/v2"
)

// bc-qual LP-4: engine wiring for the "fill-bracket" ExtraQualifiers mode.
//
// buildPoolFedDraw (knockout_skeleton.go) gains a fill-bracket branch beside
// larger-pools' (bc-qual LP-3c): it resolves the draft selection via
// helper.SelectFillBracketDraftIndices and calls
// helper.BuildKnockoutDrawFillBracket. The
// same two invariants larger-pools already pins apply here:
//
//   - ExtraQualifiersNone (untouched by this file) remains a byte-for-byte
//     passthrough to the uniform builder.
//   - ExtraQualifiersFillBracket must NEVER silently fall back to the
//     uniform builder when its own builder returns nil / errors for an
//     out-of-scope shape (same discipline as bc-qual LP-3a review item (b)).

// TestBuildPoolFedDraw_FillBracket_ZeroDrafts_MatchesDirectBuilder pins the
// zero-draft case: 16 pools is already a power of two (NextPow2(16)-16=0),
// so buildPoolFedDraw's fill-bracket branch must call
// helper.BuildKnockoutDrawFillBracket with a nil/empty draft list and
// return exactly what it returns.
//
// Fault injection (manually verified, reverted after): changing
// buildPoolFedDraw's fill-bracket branch to call helper.BuildKnockoutDraw
// instead of helper.BuildKnockoutDrawFillBracket turns this test red for a
// pool count that is NOT itself a power of two (the two builders only
// coincide when there is nothing to draft AND nothing to lay out
// differently); reproduced here by comparing against the SAME builder
// (BuildKnockoutDrawFillBracket) called directly rather than
// BuildKnockoutDraw, so a regression to the wrong builder is caught even at
// zero drafts, where the two happen to produce structurally similar (but
// not code-path-identical) trees.
func TestBuildPoolFedDraw_FillBracket_ZeroDrafts_MatchesDirectBuilder(t *testing.T) {
	pools := uniformTestPools(16, 3) // already a power of two: nothing to draft
	comp := &state.Competition{ExtraQualifiers: state.ExtraQualifiersFillBracket, PoolWinners: 1, PoolSize: 3}

	got, _, err := buildPoolFedDraw(comp, pools, 4)
	require.NoError(t, err)
	require.NotNil(t, got)

	want := helper.BuildKnockoutDrawFillBracket(pools, 3, nil, 4)
	assert.Equal(t, want, got, "fill-bracket mode must call helper.BuildKnockoutDrawFillBracket, not a different builder")
}

// TestBuildPoolFedDraw_FillBracket_NeverFallsBackToUniform pins the LP-3a
// review item (b) discipline extended to fill-bracket: where its own builder has
// no draw (three shiaijo, which no halving shares evenly), buildPoolFedDraw
// reports the error and MUST NOT substitute the uniform builder's output.
//
// Fault injection (manually verified, reverted after): returning
// helper.BuildKnockoutDraw(pools, poolWinners, numCourts) in place of that error
// turns this test red: got is no longer nil and err is nil.
func TestBuildPoolFedDraw_FillBracket_NeverFallsBackToUniform(t *testing.T) {
	pools := uniformTestPools(6, 3)
	comp := &state.Competition{ExtraQualifiers: state.ExtraQualifiersFillBracket, PoolWinners: 1, PoolSize: 3}

	got, _, err := buildPoolFedDraw(comp, pools, 3)
	assert.Nil(t, got, "a shape with no draw must return none, never the uniform builder's output")
	assert.ErrorContains(t, err, "1, 2, 4, 8 or 16 shiaijo")

	uniform := helper.BuildKnockoutDraw(pools, 1, 3)
	require.NotNil(t, uniform, "sanity: the uniform builder does handle this shape")
}

// TestBuildPoolFedDraw_FillBracket_PoolsThatCannotFillItHaveByes: pools drawn
// under other settings are still drawn in full, with byes, not refused.
func TestBuildPoolFedDraw_FillBracket_PoolsThatCannotFillItHaveByes(t *testing.T) {
	pools := uniformTestPools(3, 3) // no pool has a 2nd to give
	comp := &state.Competition{ExtraQualifiers: state.ExtraQualifiersFillBracket, PoolWinners: 1, PoolSize: 3}

	draw, sends, err := buildPoolFedDraw(comp, pools, 2)
	require.NoError(t, err)
	assert.Equal(t, []int{1, 1, 1}, sends)
	assert.ElementsMatch(t, []string{"Pool A-1st", "Pool B-1st", "Pool C-1st", ""}, helper.SlotArray(draw.Root))
}

// TestStartCompetition_FillBracket_RejectsPoolWinnersAtLeast2 mirrors
// TestStartCompetition_LargerPools_RejectsPoolWinnersAtLeast2: fill-bracket
// shares larger-pools' poolWinners==1 gate in state.ValidateExtraQualifiers
// (bc-qual LP-4 extends the fill-bracket case from reject-always to the
// same conditions), so a competition configured with PoolWinners=2 must
// fail clean, before any pools or bracket are persisted.
//
// Fault injection (manually verified, reverted after): reverting
// ValidateExtraQualifiers' fill-bracket case to unconditional rejection (the
// pre-LP-4 state) turns this test's error message assertion red (it would
// say "is not yet supported" rather than mention pool winners) but the
// overall pass/fail stays red-safe either way; the sibling
// TestStartCompetition_FillBracket_FormsPoolsAndZeroByeBracket test is what
// actually pins that fill-bracket now succeeds when this gate is satisfied.
func TestStartCompetition_FillBracket_RejectsPoolWinnersAtLeast2(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "fill-bracket-winners2"

	createTestCompetition(t, store, compID, state.CompFormatMixed, 3, func(c *state.Competition) {
		c.PoolSizeMode = "min"
		c.PoolWinners = 2
		c.ExtraQualifiers = state.ExtraQualifiersFillBracket
		c.Courts = []string{"A", "B"}
	})
	saveTestParticipants(t, store, compID, []string{
		"Alice", "Bob", "Charlie", "Dave", "Eve", "Frank",
	})

	err := eng.StartCompetition(compID)
	require.Error(t, err, "fill-bracket with PoolWinners=2 must be rejected, not silently drawn")
	var ve *ValidationError
	require.ErrorAs(t, err, &ve, "must surface as a ValidationError (-> HTTP 400)")
	assert.Contains(t, ve.Error(), "pool winners")

	comp, err := store.LoadCompetition(compID)
	require.NoError(t, err)
	assert.Equal(t, state.CompStatusSetup, comp.Status, "a rejected draw must not transition the competition")
}

// TestStartCompetition_FillBracket_FormsPoolsAndZeroByeBracket is the
// engine-level end-to-end proof for bc-qual LP-4: a real mixed competition
// drawn through the actual generate-draw pipeline (StartCompetition ->
// runDrawPipeline -> generatePools [helper.BuildPoolPhaseFillBracket] ->
// generatePoolPreviewBracket -> buildPoolFedDraw ->
// helper.BuildKnockoutDrawFillBracket) must persist:
//
//   - pools.csv with the FORMATION-computed pool count (14, not the naive
//     floor(45/3)=15 -- see helper.FillBracketPoolCount's doc comment, the
//     19WKC Women's Team shape), 3 of them oversized (45 = 11*3 + 3*4);
//   - a bracket with ZERO byes: a 16-leaf, 4-round tree where every
//     round-1 match has both sides filled, including the D=2 drafted 2nds,
//     each fighting round 1 (never a bye, rule 3).
//
// 45 participants, unique dojos, PoolSize=3 min mode, 4 courts mirrors the
// helper-level draw test (fill_bracket_test.go) at the same sizing, so the
// two are cross-checked against the same 19WKC-derived arithmetic from two
// different entry points (direct helper call vs. the full engine pipeline).
//
// Fault injection (manually verified, reverted after): temporarily reverting
// buildPoolFedDraw's fill-bracket branch to call
// helper.BuildKnockoutDraw(pools, poolWinners, numCourts) unconditionally
// (ignoring ExtraQualifiers) turns this test red: no "-2nd" label appears
// anywhere in round 1, and 14 pools do not fill a 16-leaf bracket at all (2
// leaves would come back empty/byed), which the "zero byes" assertion below
// catches directly.
func TestStartCompetition_FillBracket_FormsPoolsAndZeroByeBracket(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "fill-bracket-45"

	courts := []string{"A", "B", "C", "D"}
	createTestCompetition(t, store, compID, state.CompFormatMixed, 3, func(c *state.Competition) {
		c.PoolSizeMode = "min"
		c.PoolWinners = 1
		c.ExtraQualifiers = state.ExtraQualifiersFillBracket
		c.Courts = courts
	})

	var players []domain.Player
	for i := 0; i < 45; i++ {
		players = append(players, domain.Player{
			Name: fmt.Sprintf("Player%03d", i),
			Dojo: fmt.Sprintf("Dojo%03d", i), // unique: dojo-conflict avoidance never perturbs placement
		})
	}
	require.NoError(t, store.SaveParticipants(compID, players))

	require.NoError(t, eng.StartCompetition(compID))

	pools, err := store.LoadPools(compID)
	require.NoError(t, err)
	require.Len(t, pools, 14, "45 participants at minimum PoolSize=3 fill-bracket must form 14 pools (FillBracketPoolCount), not floor(45/3)=15")

	oversized := 0
	for _, p := range pools {
		if len(p.Players) > 3 {
			oversized++
		}
	}
	assert.Equal(t, 3, oversized, "45 = 11*3 + 3*4: exactly 3 oversized (4-player) pools")

	bracket, err := store.LoadBracket(compID)
	require.NoError(t, err)
	require.NotNil(t, bracket)
	require.Len(t, bracket.Rounds, 4, "a 16-leaf bracket has 4 rounds")
	require.Len(t, bracket.Rounds[0], 8, "a 16-leaf bracket has 8 round-1 matches")

	draftedCount := 0
	for i, m := range bracket.Rounds[0] {
		assert.NotEmptyf(t, m.SideA, "round-1 match %d must not bye: fill-bracket guarantees zero byes", i)
		assert.NotEmptyf(t, m.SideB, "round-1 match %d must not bye: fill-bracket guarantees zero byes", i)
		if strings.HasSuffix(m.SideA, "-2nd") {
			draftedCount++
		}
		if strings.HasSuffix(m.SideB, "-2nd") {
			draftedCount++
		}
	}
	assert.Equal(t, 2, draftedCount, "D = NextPow2(14)-14 = 2 drafted 2nds, each fighting round 1")
}

// TestExportCompetitionXlsx_FillBracket_DraftedQualifierHasLiveFormula
// mirrors TestExportCompetitionXlsx_LargerPools_CrossedQualifierHasLiveFormula:
// state.Competition.MatchWinnerRanksNeeded's +1 (bc-qual LP-4 extension)
// must reach BOTH Excel export paths for fill-bracket exactly as it does
// for larger-pools, so a drafted 2nd's Tree/Elimination-sheet cell is a LIVE
// CONCATENATE formula referencing the pool's actual result, never inert
// literal text or a broken formula referencing an empty sheet/cell.
func TestExportCompetitionXlsx_FillBracket_DraftedQualifierHasLiveFormula(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "fill-bracket-export-formula"

	courts := []string{"A", "B", "C", "D"}
	createTestCompetition(t, store, compID, state.CompFormatMixed, 3, func(c *state.Competition) {
		c.PoolSizeMode = "min"
		c.PoolWinners = 1
		c.ExtraQualifiers = state.ExtraQualifiersFillBracket
		c.Courts = courts
	})

	var players []domain.Player
	for i := 0; i < 45; i++ {
		players = append(players, domain.Player{
			Name: fmt.Sprintf("Player%03d", i),
			Dojo: fmt.Sprintf("Dojo%03d", i),
		})
	}
	require.NoError(t, store.SaveParticipants(compID, players))
	require.NoError(t, eng.StartCompetition(compID))

	data, err := eng.ExportCompetitionXlsx(compID)
	require.NoError(t, err)

	f, err := excelize.OpenReader(bytes.NewReader(data))
	require.NoError(t, err)
	defer f.Close()

	foundDraftedFormula := false
	for _, sheet := range f.GetSheetList() {
		if !strings.HasPrefix(sheet, "Tree") && sheet != "Elimination Matches" {
			continue
		}
		rows, err := f.GetRows(sheet)
		require.NoError(t, err)
		for r := range rows {
			for c := 0; c < 40; c++ {
				addr, _ := excelize.CoordinatesToCellName(c+1, r+1)
				formula, ferr := f.GetCellFormula(sheet, addr)
				require.NoError(t, ferr)
				if formula == "" {
					continue
				}
				require.NotContainsf(t, formula, "''!", "broken CONCATENATE formula (empty sheet/cell ref) at %s!%s: %s", sheet, addr, formula)
				if strings.Contains(formula, "-2nd") && strings.Contains(formula, "'Pool Matches'!") {
					foundDraftedFormula = true
				}
			}
		}
	}
	assert.True(t, foundDraftedFormula, "expected a live CONCATENATE(\"Pool <X>-2nd \",'Pool Matches'!<cell>) formula for a drafted 2nd qualifier")
}

// TestStartCompetition_FillBracket_SeedsCrowdingOneHalf: 50 entrants at minimum
// pool size 5 on 8 shiaijo with six seeds would make ten pools of exactly five,
// so the six seeds would be the only pools with a 2nd to draft for six places,
// and four of them stand in one half. Eight pools fill the knockout.
func TestStartCompetition_FillBracket_SeedsCrowdingOneHalf(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "fill-bracket-seeds-in-one-half"

	createTestCompetition(t, store, compID, state.CompFormatMixed, 5, func(c *state.Competition) {
		c.PoolSizeMode = "min"
		c.PoolWinners = 1
		c.ExtraQualifiers = state.ExtraQualifiersFillBracket
		c.Courts = courtLabels(8)
	})
	roster := knockoutParityRoster(50)
	require.NoError(t, store.SaveParticipants(compID, roster))
	seeds := make([]domain.SeedAssignment, 6)
	for i := range seeds {
		seeds[i] = domain.SeedAssignment{Name: roster[i].Name, SeedRank: i + 1}
	}
	require.NoError(t, store.SaveSeeds(compID, seeds))
	require.NoError(t, eng.StartCompetition(compID))

	pools, err := store.LoadPools(compID)
	require.NoError(t, err)
	assert.Len(t, pools, 8)
	bracket, err := store.LoadBracket(compID)
	require.NoError(t, err)
	require.Len(t, bracket.Rounds[0], 4)
	for _, m := range bracket.Rounds[0] {
		assert.NotEmpty(t, m.SideA)
		assert.NotEmpty(t, m.SideB)
	}
}

// TestStartCompetition_FillBracket_OnePoolIsRefused: the one roster with no
// knockout to fill. The refusal says what to change, and nothing is stored.
func TestStartCompetition_FillBracket_OnePoolIsRefused(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	compID := "fill-bracket-one-pool"
	createTestCompetition(t, store, compID, state.CompFormatMixed, 3, func(c *state.Competition) {
		c.PoolWinners = 1
		c.ExtraQualifiers = state.ExtraQualifiersFillBracket
	})
	require.NoError(t, store.SaveParticipants(compID, knockoutParityRoster(5)))

	err := eng.StartCompetition(compID)
	var ve *ValidationError
	require.ErrorAs(t, err, &ve, "must surface as a ValidationError (-> HTTP 400)")
	assert.ErrorContains(t, err, "a knockout needs at least 2 pools, but 5 participants at 3 players per pool make 1; lower the players per pool, or add participants")

	pools, err := store.LoadPools(compID)
	require.NoError(t, err)
	assert.Empty(t, pools)
	comp, err := store.LoadCompetition(compID)
	require.NoError(t, err)
	assert.Equal(t, state.CompStatusSetup, comp.Status)
}

// TestFillBracketPoolsRunWhereTheirWinnersDo: where Fit the knockout shares the
// pools over the shiaijo its own way, the pool schedule, the bracket and every
// sheet of the workbook follow it. 36 entrants with four seeds on eight shiaijo
// make 12 pools of three, shared evenly between the halves; 18 entrants on four
// keep the usual shares and move only the spare competitors.
func TestFillBracketPoolsRunWhereTheirWinnersDo(t *testing.T) {
	for _, tc := range []struct {
		entrants, courts, seeds int
		poolsOnShiaijo          []int
	}{
		{36, 8, 4, []int{2, 1, 2, 1, 1, 2, 1, 2}},
		{84, 16, 4, []int{2, 2, 2, 1, 2, 2, 2, 1, 1, 2, 2, 2, 1, 2, 2, 2}},
		{18, 4, 0, []int{2, 1, 1, 1}},
	} {
		t.Run(fmt.Sprintf("%d entrants on %d shiaijo", tc.entrants, tc.courts), func(t *testing.T) {
			t.Parallel()
			eng, store, _ := setupTestEngine(t)
			const compID = "fit-shares"
			createTestCompetition(t, store, compID, state.CompFormatMixed, 3, func(c *state.Competition) {
				c.PoolWinners = 1
				c.ExtraQualifiers = state.ExtraQualifiersFillBracket
				c.Courts = courtLabels(tc.courts)
			})
			roster := knockoutParityRoster(tc.entrants)
			require.NoError(t, store.SaveParticipants(compID, roster))
			seeds := make([]domain.SeedAssignment, tc.seeds)
			for i := range seeds {
				seeds[i] = domain.SeedAssignment{Name: roster[i].Name, SeedRank: i + 1}
			}
			require.NoError(t, store.SaveSeeds(compID, seeds))
			require.NoError(t, eng.StartCompetition(compID))

			matches, err := store.LoadPoolMatches(compID)
			require.NoError(t, err)
			bracket, err := store.LoadBracket(compID)
			require.NoError(t, err)
			pools, err := store.LoadPools(compID)
			require.NoError(t, err)

			courtOf := map[string]string{}
			for _, m := range bracket.Rounds[0] {
				courtOf[m.SideA], courtOf[m.SideB] = m.Court, m.Court
			}
			onShiaijo := map[string]int{}
			entrantsOn := map[string]int{}
			for _, p := range pools {
				court := engine_poolCourt(t, matches, p.PoolName)
				assert.Equal(t, court, courtOf[p.PoolName+"-1st"], "%s's winner stays on its shiaijo", p.PoolName)
				onShiaijo[court]++
				entrantsOn[court] += len(p.Players)
			}
			for i, want := range tc.poolsOnShiaijo {
				assert.Equal(t, want, onShiaijo[helper.CourtLabel(i)], "pools on shiaijo %s", helper.CourtLabel(i))
			}

			// A pool with one bout moved away has no one shiaijo, so the workbook
			// prints it where it was drawn.
			split := pools[len(pools)/2].PoolName
			away := helper.CourtLabel(tc.courts - 1)
			require.NotEqual(t, away, engine_poolCourt(t, matches, split))
			require.NoError(t, eng.UpdateMatchCourt(compID, split+"-0", away, CourtMove{}))
			assertWorkbookMatchesBracket(t, eng, store, compID)

			raw, err := eng.ExportCompetitionXlsx(compID)
			require.NoError(t, err)
			f, err := excelize.OpenReader(bytes.NewReader(raw))
			require.NoError(t, err)
			defer f.Close()
			for court, want := range entrantsOn {
				rows, err := f.GetRows(helper.SheetNamesToPrint + " " + court)
				require.NoError(t, err)
				assert.Equal(t, want, len(rows)-helper.CompetitionTagRows, "names printed for shiaijo %s", court)
			}
		})
	}
}
