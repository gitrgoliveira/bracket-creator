package cmd

import (
	"bufio"
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	excelize "github.com/xuri/excelize/v2"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// bc-qual LP-3c: --extra-qualifiers CLI wiring.
//
// createPools() validates the flag via state.ValidateExtraQualifiers (the
// same function internal/engine and the web /create form's handler use) and
// draws through helper.DrawPoolKnockout. These tests exercise the CLI wiring specifically
// (flag registration, validation, and that the per-pool builder is reached
// and either succeeds or fails cleanly); the crossing arithmetic itself is
// exhaustively covered at the helper layer (draw_perpool.go's own EKC
// reference tests) and end to end at the engine layer
// (internal/engine/draw_extra_qualifiers_test.go).

func TestCreatePoolCmdFlags_ExtraQualifiers(t *testing.T) {
	t.Parallel()

	cmd := newCreatePoolCmd()
	flag := cmd.Flags().Lookup("extra-qualifiers")
	require.NotNil(t, flag, "--extra-qualifiers must be registered")
	assert.Equal(t, "", flag.DefValue, "default must be standard mode (empty string)")
}

// TestCreatePools_ExtraQualifiers_ValidationErrors mirrors
// TestCreatePools_MaxMode_ValidationErrors' table-driven style: every
// rejection state.ValidateExtraQualifiers defines must surface through the
// CLI unchanged, without the CLI restating the rule.
func TestCreatePools_ExtraQualifiers_ValidationErrors(t *testing.T) {
	t.Parallel()

	entries := []string{"A,D1", "B,D2", "C,D3", "D,D4", "E,D5", "F,D6"}

	tests := []struct {
		name            string
		numPlayers      int
		maxPlayers      int
		poolWinners     int
		extraQualifiers string
		expectedError   string
	}{
		{
			name:            "larger-pools rejected under max-players (max) mode",
			maxPlayers:      3,
			poolWinners:     1,
			extraQualifiers: "larger-pools",
			expectedError:   "a minimum number of players per pool is needed",
		},
		{
			name:            "larger-pools rejected when pool winners >= 3",
			numPlayers:      4,
			poolWinners:     3,
			extraQualifiers: "larger-pools",
			expectedError:   "3 winners per pool is too many for Oversized send +1 and Fit the knockout, which take 1 or 2",
		},
		{
			name:            "fill-bracket rejected under max-players (max) mode",
			maxPlayers:      3,
			poolWinners:     1,
			extraQualifiers: "fill-bracket",
			expectedError:   "a minimum number of players per pool is needed",
		},
		{
			name:            "fill-bracket rejected when pool winners >= 3",
			numPlayers:      4,
			poolWinners:     3,
			extraQualifiers: "fill-bracket",
			expectedError:   "3 winners per pool is too many for Oversized send +1 and Fit the knockout, which take 1 or 2",
		},
		{
			name:            "unknown value rejected",
			numPlayers:      3,
			poolWinners:     1,
			extraQualifiers: "bogus-mode",
			expectedError:   "unknown extraQualifiers",
		},
	}

	for _, tt := range tests {
		tt := tt
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			var b bytes.Buffer
			writer := bufio.NewWriter(&b)

			o := &poolOptions{
				outputWriter:    writer,
				outputPath:      "dummy.xlsx",
				numPlayers:      tt.numPlayers,
				maxPlayers:      tt.maxPlayers,
				poolWinners:     tt.poolWinners,
				extraQualifiers: tt.extraQualifiers,
				determined:      true,
			}

			err := o.createPools(entries)
			require.Error(t, err)
			assert.Contains(t, err.Error(), tt.expectedError)
		})
	}
}

// TestCreatePools_ExtraQualifiers_LargerPools_TrivialSuccess proves the CLI
// wiring reaches helper.BuildKnockoutDrawPerPool and succeeds for a
// larger-pools competition with NO oversized pool (an even split) -- the
// simplest possible proof that the flag does not break ordinary pool
// generation.
func TestCreatePools_ExtraQualifiers_LargerPools_TrivialSuccess(t *testing.T) {
	t.Parallel()

	var b bytes.Buffer
	writer := bufio.NewWriter(&b)

	// 9 entries, pool size 3 min mode -> exactly 3 pools of 3: no pool is
	// oversized.
	entries := []string{
		"A,D1", "B,D2", "C,D3", "D,D4", "E,D5", "F,D6", "G,D7", "H,D8", "I,D9",
	}

	o := &poolOptions{
		outputWriter:    writer,
		outputPath:      "dummy.xlsx",
		numPlayers:      3,
		poolWinners:     1,
		courts:          2,
		extraQualifiers: "larger-pools",
		determined:      true,
	}

	err := o.createPools(entries)
	require.NoError(t, err)
	require.NoError(t, writer.Flush())
	assert.NotZero(t, b.Len(), "a workbook must have been written")
}

// TestCreatePools_ExtraQualifiers_LargerPools_CrossingSuccess forces a real
// oversized pool through the CLI's own pool-formation algorithm (unique
// dojos, so helper.CreatePools' dojo-conflict avoidance never perturbs
// placement) and confirms the larger-pools build succeeds rather than
// returning the "could not build" error -- i.e. that
// helper.BuildKnockoutDrawPerPool is actually reached with a non-empty
// overrides map and handles it. 97 entries / PoolSize 3 / min mode / 4
// courts mirrors
// TestStartCompetition_LargerPools_CrossesOversizedPoolToNeighbourCourt's
// sizing (internal/engine): 32 pools, 8 per shiaijo exactly (no AssignPools
// ToCourts remainder), one oversized pool (forcePoolSize's overflow target).
func TestCreatePools_ExtraQualifiers_LargerPools_CrossingSuccess(t *testing.T) {
	t.Parallel()

	var b bytes.Buffer
	writer := bufio.NewWriter(&b)

	entries := make([]string, 0, 97)
	for i := 0; i < 97; i++ {
		entries = append(entries, fmt.Sprintf("Player%03d,Dojo%03d", i, i))
	}

	o := &poolOptions{
		outputWriter:    writer,
		outputPath:      "dummy.xlsx",
		numPlayers:      3,
		poolWinners:     1,
		courts:          4,
		extraQualifiers: "larger-pools",
		determined:      true,
	}

	err := o.createPools(entries)
	require.NoError(t, err, "a real oversized pool at EKC-shaped scale must build, not report out of scope")
	require.NoError(t, writer.Flush())
	assert.NotZero(t, b.Len(), "a workbook must have been written")

	// Regression pin (bc-qual LP-3c review finding): the crossed qualifier's
	// Tree-sheet cell must be a LIVE formula referencing the pool's actual
	// result cell, exactly like every other pool-origin leaf, not inert
	// literal text and not a BROKEN CONCATENATE formula (empty sheet/cell
	// reference) on the Elimination Matches sheet. Both failure modes were
	// reachable before helper.PrintPoolMatches was told to register a
	// matchWinners["<pool>-2nd"] entry via
	// state.Competition.MatchWinnerRanksNeeded (cmd/create-pools.go): the
	// crossed leaf's rank (2) exceeded the numWinners bound (1) that was
	// passed before the fix, so it fell outside every pool's registered
	// rank range and had no matchWinners entry at all.
	wb, err := excelize.OpenReader(bytes.NewReader(b.Bytes()))
	require.NoError(t, err)
	defer wb.Close()

	foundCrossedFormula := false
	for _, sheet := range wb.GetSheetList() {
		if !strings.HasPrefix(sheet, "Tree") && sheet != "Elimination Matches" {
			continue
		}
		rows, err := wb.GetRows(sheet)
		require.NoError(t, err)
		for r := range rows {
			for c := 0; c < 40; c++ {
				addr, _ := excelize.CoordinatesToCellName(c+1, r+1)
				formula, ferr := wb.GetCellFormula(sheet, addr)
				require.NoError(t, ferr)
				if formula == "" {
					continue
				}
				// A missing matchWinners entry formats as '%s'!%s with both
				// %s empty ('%s'!%s -> ''!): the sheet-name quotes collapse
				// together immediately followed by "!" and the (empty) cell
				// reference.
				require.NotContainsf(t, formula, "''!", "broken CONCATENATE formula (empty sheet/cell ref) at %s!%s: %s", sheet, addr, formula)
				if strings.Contains(formula, "-2nd") && strings.Contains(formula, "'Pool Matches'!") {
					foundCrossedFormula = true
				}
			}
		}
	}
	assert.True(t, foundCrossedFormula, "expected a live CONCATENATE(\"Pool <X>-2nd \",'Pool Matches'!<cell>) formula for the oversized pool's crossed qualifier")
}

// TestCreatePools_ExtraQualifiers_LargerPools_SingleShiaijoBuilds covers the
// CLI at the shape LP-3d opened up. A single-shiaijo larger-pools run used to
// fail with "could not build a larger-pools knockout draw", because the extra
// qualifier had no neighbouring court to cross to; it now builds, seating the
// extra in the opposite half of the only block there is.
func TestCreatePools_ExtraQualifiers_LargerPools_SingleShiaijoBuilds(t *testing.T) {
	t.Parallel()

	var b bytes.Buffer
	writer := bufio.NewWriter(&b)

	entries := make([]string, 0, 10)
	for i := 0; i < 10; i++ {
		entries = append(entries, fmt.Sprintf("Player%02d,Dojo%02d", i, i))
	}

	o := &poolOptions{
		outputWriter:    writer,
		outputPath:      "dummy.xlsx",
		numPlayers:      3,
		poolWinners:     1,
		courts:          1, // single shiaijo: the extra stays in this block
		extraQualifiers: "larger-pools",
		determined:      true,
	}

	require.NoError(t, o.createPools(entries),
		"a single-shiaijo larger-pools run must build since LP-3d")
}

// TestCreatePools_ExtraQualifiers_TwoWinnersPerPool: both settings draw at two
// winners per pool, and every 3rd place in the knockout is a live link to its
// pool's result. 41 entrants at a minimum of 3 make 13 pools, two of them over it,
// under Oversized send +1, and 11 pools that give eight 3rds under Fit the
// knockout.
func TestCreatePools_ExtraQualifiers_TwoWinnersPerPool(t *testing.T) {
	t.Parallel()
	link := regexp.MustCompile(`"?(Pool [A-Z]+-(?:1st|2nd|3rd))\b.*'Pool Matches'!`)
	for _, tc := range []struct {
		mode                     string
		winners, seconds, thirds int
	}{
		{state.ExtraQualifiersLargerPools, 13, 13, 2},
		{state.ExtraQualifiersFillBracket, 11, 11, 8},
	} {
		t.Run(tc.mode, func(t *testing.T) {
			t.Parallel()
			var b bytes.Buffer
			writer := bufio.NewWriter(&b)
			entries := make([]string, 41)
			for i := range entries {
				entries[i] = fmt.Sprintf("Player%03d,Dojo%03d", i, i)
			}
			o := &poolOptions{
				outputWriter:    writer,
				outputPath:      "dummy.xlsx",
				numPlayers:      3,
				poolWinners:     2,
				courts:          2,
				extraQualifiers: tc.mode,
				determined:      true,
			}
			require.NoError(t, o.createPools(entries))
			require.NoError(t, writer.Flush())
			wb, err := excelize.OpenReader(bytes.NewReader(b.Bytes()))
			require.NoError(t, err)
			defer wb.Close()

			linked := map[string]bool{}
			for _, sheet := range wb.GetSheetList() {
				if !strings.HasPrefix(sheet, "Tree") {
					continue
				}
				rows, err := wb.GetRows(sheet)
				require.NoError(t, err)
				for r := range rows {
					for c := range 40 {
						addr, _ := excelize.CoordinatesToCellName(c+1, r+1)
						formula, err := wb.GetCellFormula(sheet, addr)
						require.NoError(t, err)
						require.NotContainsf(t, formula, "''!", "%s!%s: %s", sheet, addr, formula)
						if m := link.FindStringSubmatch(formula); m != nil {
							linked[m[1]] = true
						}
					}
				}
			}
			got := map[string]int{}
			for label := range linked {
				got[label[len(label)-3:]]++
			}
			assert.Equal(t, map[string]int{"1st": tc.winners, "2nd": tc.seconds, "3rd": tc.thirds}, got)
		})
	}
}

// --- fill-bracket (bc-qual LP-4) ---

// TestCreatePools_ExtraQualifiers_FillBracket_TrivialSuccess proves the CLI
// wiring reaches helper.BuildPoolPhaseFillBracket / BuildKnockoutDrawFillBracket
// and succeeds for a fill-bracket competition with ZERO drafts needed: 60
// entrants at minimum pool size 3 forms exactly 16 pools (12 of 4, 4 of 3;
// see FillBracketPoolCount's doc comment, the 19WKC Men's Team shape), a
// power of two on its own, so no 2nd is drafted at all.
func TestCreatePools_ExtraQualifiers_FillBracket_TrivialSuccess(t *testing.T) {
	t.Parallel()

	var b bytes.Buffer
	writer := bufio.NewWriter(&b)

	entries := make([]string, 0, 60)
	for i := 0; i < 60; i++ {
		entries = append(entries, fmt.Sprintf("Player%02d,Dojo%02d", i, i))
	}

	o := &poolOptions{
		outputWriter:    writer,
		outputPath:      "dummy.xlsx",
		numPlayers:      3,
		poolWinners:     1,
		courts:          4,
		extraQualifiers: "fill-bracket",
		determined:      true,
	}

	err := o.createPools(entries)
	require.NoError(t, err)
	require.NoError(t, writer.Flush())
	assert.NotZero(t, b.Len(), "a workbook must have been written")
}

// TestCreatePools_ExtraQualifiers_FillBracket_DraftSuccess forces the real
// draft-and-cross shape through the CLI's own pool-formation pipeline: 45
// entrants at minimum pool size 3 forms 14 pools (11 of 3, 3 of 4; the
// 19WKC Women's Team shape, FillBracketPoolCount's doc comment) needing D=2
// drafted 2nds to fill a 16-leaf bracket with zero byes. Mirrors
// TestCreatePools_ExtraQualifiers_LargerPools_CrossingSuccess's formula-pin
// pattern: the drafted 2nd's Tree/Elimination-sheet cell must be a LIVE
// formula referencing the pool's actual result, not inert literal text or a
// broken CONCATENATE formula.
func TestCreatePools_ExtraQualifiers_FillBracket_DraftSuccess(t *testing.T) {
	t.Parallel()

	var b bytes.Buffer
	writer := bufio.NewWriter(&b)

	entries := make([]string, 0, 45)
	for i := 0; i < 45; i++ {
		entries = append(entries, fmt.Sprintf("Player%03d,Dojo%03d", i, i))
	}

	o := &poolOptions{
		outputWriter:    writer,
		outputPath:      "dummy.xlsx",
		numPlayers:      3,
		poolWinners:     1,
		courts:          4,
		extraQualifiers: "fill-bracket",
		determined:      true,
	}

	err := o.createPools(entries)
	require.NoError(t, err, "45 entrants at minimum pool size 3 on 4 courts must build a fill-bracket draw, not report out of scope")
	require.NoError(t, writer.Flush())
	assert.NotZero(t, b.Len(), "a workbook must have been written")

	wb, err := excelize.OpenReader(bytes.NewReader(b.Bytes()))
	require.NoError(t, err)
	defer wb.Close()

	foundDraftedFormula := false
	for _, sheet := range wb.GetSheetList() {
		if !strings.HasPrefix(sheet, "Tree") && sheet != "Elimination Matches" {
			continue
		}
		rows, err := wb.GetRows(sheet)
		require.NoError(t, err)
		for r := range rows {
			for c := 0; c < 40; c++ {
				addr, _ := excelize.CoordinatesToCellName(c+1, r+1)
				formula, ferr := wb.GetCellFormula(sheet, addr)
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

// TestCreatePools_ExtraQualifiers_FillBracket_OnlyOnePoolIsRefused: 33 unseeded
// entrants at a minimum of 3, which no pools of three and four can fill a
// knockout from, are drawn as eight pools; 18 on 4 shiaijo are too; five make
// one pool, and the refusal says what to change.
func TestCreatePools_ExtraQualifiers_FillBracket_OnlyOnePoolIsRefused(t *testing.T) {
	t.Parallel()

	create := func(entrants int) (int, error) {
		var b bytes.Buffer
		writer := bufio.NewWriter(&b)
		entries := make([]string, entrants)
		for i := range entries {
			entries[i] = fmt.Sprintf("Player%03d,Dojo%03d", i, i)
		}
		o := &poolOptions{
			outputWriter:    writer,
			outputPath:      "dummy.xlsx",
			numPlayers:      3,
			poolWinners:     1,
			courts:          4,
			extraQualifiers: "fill-bracket",
			determined:      true,
		}
		err := o.createPools(entries)
		require.NoError(t, writer.Flush())
		return b.Len(), err
	}

	written, err := create(5)
	assert.EqualError(t, err, "a knockout needs at least 2 pools, but 5 participants at 3 players per pool make 1; lower the players per pool, or add participants")
	assert.Zero(t, written)

	for _, entrants := range []int{18, 33} {
		written, err = create(entrants)
		require.NoError(t, err)
		assert.NotZero(t, written)
	}
}

// TestCreatePools_FillBracket_SheetsShareThePoolsAsTheDrawDoes: 36 entrants with
// four seeds on eight shiaijo share their 12 pools evenly between the halves, so
// every sheet must file a pool under the shiaijo its winner's tree page is for.
func TestCreatePools_FillBracket_SheetsShareThePoolsAsTheDrawDoes(t *testing.T) {
	dir := t.TempDir()
	seeds := filepath.Join(dir, "seeds.csv")
	require.NoError(t, os.WriteFile(seeds, []byte("Name,Rank\nPlayer 01,1\nPlayer 02,2\nPlayer 03,3\nPlayer 04,4\n"), 0o600))
	o := &poolOptions{
		filePath:        poolRoster(t, dir, 36),
		seedsPath:       seeds,
		outputPath:      filepath.Join(dir, "out.xlsx"),
		numPlayers:      3,
		poolWinners:     1,
		courts:          8,
		extraQualifiers: state.ExtraQualifiersFillBracket,
		determined:      true,
	}
	require.NoError(t, o.run(nil, nil))

	f, err := excelize.OpenFile(o.outputPath)
	require.NoError(t, err)
	defer func() { assert.NoError(t, f.Close()) }()
	for i, pools := range []int{2, 1, 2, 1, 1, 2, 1, 2} {
		court := helper.CourtLabel(i)
		rows, err := f.GetRows(helper.SheetNamesToPrint + " " + court)
		require.NoError(t, err)
		assert.Equal(t, 3*pools, len(rows), "names printed for shiaijo %s", court)
	}
}

// --- web /create form field wiring (createTournamentHandler) ---

// extraQualifiersForm builds the minimal "pools" tournamentType payload
// createTournamentHandler needs, with an extraQualifiers field the plain
// leagueForm helper (create_handler_test.go) doesn't carry.
func extraQualifiersForm(playerList string, winnersPerPool, playersPerPool int, poolSizeMode, courts, extraQualifiers string) url.Values {
	return url.Values{
		"tournamentType":  {"pools"},
		"playerList":      {playerList},
		"courts":          {courts},
		"winnersPerPool":  {fmt.Sprintf("%d", winnersPerPool)},
		"playersPerPool":  {fmt.Sprintf("%d", playersPerPool)},
		"poolSizeMode":    {poolSizeMode},
		"teamMatches":     {"0"},
		"determined":      {"on"},
		"extraQualifiers": {extraQualifiers},
	}
}

// TestCreateHandler_ExtraQualifiers_LargerPools_Success proves the web
// /create form's extraQualifiers field actually reaches poolOptions and a
// valid larger-pools request succeeds end to end through the HTTP handler,
// not just through poolOptions.createPools called directly.
func TestCreateHandler_ExtraQualifiers_LargerPools_Success(t *testing.T) {
	roster := "A, D1\nB, D2\nC, D3\nD, D4\nE, D5\nF, D6\nG, D7\nH, D8\nI, D9" // 9 -> 3 pools of 3
	form := extraQualifiersForm(roster, 1, 3, "min", "2", "larger-pools")

	f := postCreate(t, form)
	rows, err := f.GetRows("Pool Draw")
	require.NoError(t, err)
	assert.NotEmpty(t, rows, "a workbook with pool data must have been generated")
}

// TestCreateHandler_ExtraQualifiers_FillBracket_Success is
// TestCreateHandler_ExtraQualifiers_LargerPools_Success's fill-bracket
// counterpart (bc-qual LP-4): the web /create form's extraQualifiers field
// reaches poolOptions and a valid fill-bracket request succeeds end to end
// through the HTTP handler. 12 entrants at minimum pool size 3 forms
// exactly 4 pools (FillBracketPoolCount: maxP=4, and 4 is already a power
// of two so 0 drafts are needed) -- the trivial case, proven through the
// HTTP boundary rather than createPools directly. (9 entrants, the plain
// larger-pools test's roster size, does NOT work here: FillBracketPoolCount
// has no valid pool count for 9 entrants at minimum size 3 -- the only
// candidate, 3 pools of exactly 3, needs 1 draft to reach a 4-leaf bracket
// but has zero oversized pools to draft from.)
func TestCreateHandler_ExtraQualifiers_FillBracket_Success(t *testing.T) {
	roster := "A, D1\nB, D2\nC, D3\nD, D4\nE, D5\nF, D6\nG, D7\nH, D8\nI, D9\nJ, D10\nK, D11\nL, D12" // 12 -> 4 pools of 3
	form := extraQualifiersForm(roster, 1, 3, "min", "2", "fill-bracket")

	f := postCreate(t, form)
	rows, err := f.GetRows("Pool Draw")
	require.NoError(t, err)
	assert.NotEmpty(t, rows, "a workbook with pool data must have been generated")
}

// TestCreateHandler_ExtraQualifiers_Rejected_ReturnsBadRequest proves the
// form field is validated with the SAME rule as the CLI flag
// (state.ValidateExtraQualifiers), by triggering the max-mode rejection over
// HTTP and checking for a 400 whose body names the reason, not a 200 with a
// silently-ignored setting or a 500.
func TestCreateHandler_ExtraQualifiers_Rejected_ReturnsBadRequest(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.POST("/create", createTournamentHandler)

	roster := "A, D1\nB, D2\nC, D3\nD, D4"
	form := extraQualifiersForm(roster, 1, 3, "max", "2", "larger-pools")

	w := httptest.NewRecorder()
	req, _ := http.NewRequest(http.MethodPost, "/create", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	r.ServeHTTP(w, req)

	require.Equal(t, http.StatusBadRequest, w.Code, "body: %s", w.Body.String())
	assert.Contains(t, w.Body.String(), "a minimum number of players per pool is needed")
}
