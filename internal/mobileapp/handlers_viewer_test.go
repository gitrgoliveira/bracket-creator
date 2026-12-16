package mobileapp

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestMergePoolNumbersIntoPlayersSlice, mp-13y: numbers from pools.csv must be
// merged onto comp.Players so the viewer API carries the numberPrefix-derived
// "K1", "K2", … on every player. The merge is the bridge that lets the TV
// display / streaming overlay / viewer card render the prefix at all
// (participants.csv does NOT persist Number).
//
// bc-pnum ruling 2: mergePoolNumbersIntoPlayersSlice no longer has a
// knockout-only branch (a knockout-only competition's number now comes from
// the bracket's DrawOrder, exercised by TestApplyDrawNumbers below, not
// pools.csv) and no longer falls back to (name, dojo): identity is the
// participant id, ONLY. A pools.csv row or a roster row with no id
// contributes/receives no number.
func TestMergePoolNumbersIntoPlayersSlice(t *testing.T) {
	t.Run("no-op when numberPrefix is empty", func(t *testing.T) {
		comp := &state.Competition{
			Players: []domain.Player{{ID: "p1", Name: "Tanaka", Dojo: "Dojo Tanaka"}},
		}
		pools := []helper.Pool{{PoolName: "Pool A", Players: []domain.Player{{ID: "p1", Name: "Tanaka", Number: "K1", Dojo: "Dojo Tanaka"}}}}
		mergePoolNumbersIntoPlayersSlice(comp, comp.Players, pools)
		assert.Equal(t, "", comp.Players[0].Number, "no numberPrefix → never merge")
	})

	t.Run("no-op when pools is empty", func(t *testing.T) {
		// Before the draw a mixed competition has no pools.csv and NO assigned
		// number: a pooled competition's competitors carry no number at all
		// until the draw runs (bc-pnum operator ruling), so a public surface
		// cannot show a number the draw has not assigned.
		comp := &state.Competition{
			NumberPrefix: "K",
			Format:       state.CompFormatMixed,
			Players:      []domain.Player{{ID: "p1", Name: "Tanaka", Dojo: "Dojo Tanaka"}},
		}
		mergePoolNumbersIntoPlayersSlice(comp, comp.Players, nil)
		assert.Equal(t, "", comp.Players[0].Number)
	})

	t.Run("merges by id when HasParticipantIDs", func(t *testing.T) {
		comp := &state.Competition{
			NumberPrefix: "K",
			Players: []domain.Player{
				{ID: "p1", Name: "Tanaka", Dojo: "Dojo Tanaka"},
				{ID: "p2", Name: "Suzuki", Dojo: "Dojo Suzuki"},
				{ID: "p3", Name: "Yamada", Dojo: "Dojo Yamada"},
			},
		}
		pools := []helper.Pool{
			{PoolName: "Pool A", Players: []domain.Player{
				{ID: "p1", Name: "Tanaka", Number: "K1", Dojo: "Dojo Tanaka"},
				{ID: "p3", Name: "Yamada", Number: "K2", Dojo: "Dojo Yamada"},
			}},
			{PoolName: "Pool B", Players: []domain.Player{
				{ID: "p2", Name: "Suzuki", Number: "K3", Dojo: "Dojo Suzuki"},
			}},
		}
		mergePoolNumbersIntoPlayersSlice(comp, comp.Players, pools)
		assert.Equal(t, "K1", comp.Players[0].Number)
		assert.Equal(t, "K3", comp.Players[1].Number)
		assert.Equal(t, "K2", comp.Players[2].Number)
	})

	// bc-pnum ruling 2: a legacy roster (or pool row) with no id contributes
	// no number at all -- there is no (name, dojo) fallback tier any more.
	t.Run("no number when id is empty (legacy roster), even on an exact name/dojo match", func(t *testing.T) {
		comp := &state.Competition{
			NumberPrefix: "K",
			Players: []domain.Player{
				{Name: "Tanaka", Dojo: "Dojo Tanaka"}, // no ID
				{Name: "Suzuki", Dojo: "Dojo Suzuki"},
			},
		}
		pools := []helper.Pool{{PoolName: "Pool A", Players: []domain.Player{
			{Name: "Tanaka", Number: "K1", Dojo: "Dojo Tanaka"},
			{Name: "Suzuki", Number: "K2", Dojo: "Dojo Suzuki"},
		}}}
		mergePoolNumbersIntoPlayersSlice(comp, comp.Players, pools)
		assert.Equal(t, "", comp.Players[0].Number, "an id-less roster row must get no number, not a name-matched one")
		assert.Equal(t, "", comp.Players[1].Number)
	})

	t.Run("preserves existing non-empty Number (idempotent)", func(t *testing.T) {
		comp := &state.Competition{
			NumberPrefix: "K",
			Players:      []domain.Player{{ID: "p1", Name: "Tanaka", Number: "EXISTING", Dojo: "Dojo Tanaka"}},
		}
		pools := []helper.Pool{{PoolName: "Pool A", Players: []domain.Player{{ID: "p1", Name: "Tanaka", Number: "K1", Dojo: "Dojo Tanaka"}}}}
		mergePoolNumbersIntoPlayersSlice(comp, comp.Players, pools)
		assert.Equal(t, "EXISTING", comp.Players[0].Number, "must not overwrite an existing Number")
	})

	t.Run("skips pool players with empty Number", func(t *testing.T) {
		comp := &state.Competition{
			NumberPrefix: "K",
			Players:      []domain.Player{{ID: "p1", Name: "Tanaka", Dojo: "Dojo Tanaka"}},
		}
		pools := []helper.Pool{{PoolName: "Pool A", Players: []domain.Player{{ID: "p1", Name: "Tanaka", Number: "", Dojo: "Dojo Tanaka"}}}}
		mergePoolNumbersIntoPlayersSlice(comp, comp.Players, pools)
		assert.Equal(t, "", comp.Players[0].Number)
	})
}

// TestApplyDrawNumbers pins bc-pnum ruling 2's format switch: a knockout
// (knockout-only) competition is numbered from the bracket's DrawOrder
// (engine.NumberKnockoutParticipants), never from pools.csv or participant
// order; every other format is numbered from pools.csv, unchanged.
func TestApplyDrawNumbers(t *testing.T) {
	t.Run("knockout: numbers from bracket.DrawOrder, in draw-position order", func(t *testing.T) {
		comp := &state.Competition{
			NumberPrefix: "D",
			Format:       state.CompFormatKnockout,
			Status:       state.CompStatusDrawReady,
			Players: []domain.Player{
				{ID: "p1", Name: "Rossi Marco", Dojo: "Dojo Rossi Marco"},
				{ID: "p2", Name: "Dubois Claire", Dojo: "Dojo Dubois Claire"},
				{ID: "p3", Name: "Santos Ana", Dojo: "Dojo Santos Ana"},
			},
		}
		bracket := &state.Bracket{DrawOrder: []string{"p3", "p1", "p2"}}
		applyDrawNumbers(comp, comp.Players, nil, bracket)
		assert.Equal(t, "D2", comp.Players[0].Number, "p1 is DrawOrder[1] -> D2")
		assert.Equal(t, "D3", comp.Players[1].Number, "p2 is DrawOrder[2] -> D3")
		assert.Equal(t, "D1", comp.Players[2].Number, "p3 is DrawOrder[0] -> D1")
	})

	// mp-yuy8: an unset Format ("") is standalone knockout too (the draw
	// pipeline's default branch calls generateKnockout for it exactly as it
	// does for the literal "knockout" value), so this must go through
	// comp.EffectiveFormat(), not comp.Format.
	t.Run("unset (empty) Format numbers from DrawOrder too, same as knockout", func(t *testing.T) {
		comp := &state.Competition{
			NumberPrefix: "D",
			Format:       "",
			Status:       state.CompStatusDrawReady,
			Players: []domain.Player{
				{ID: "p1", Name: "Rossi Marco", Dojo: "Dojo Rossi Marco"},
				{ID: "p2", Name: "Dubois Claire", Dojo: "Dojo Dubois Claire"},
			},
		}
		bracket := &state.Bracket{DrawOrder: []string{"p1", "p2"}}
		applyDrawNumbers(comp, comp.Players, nil, bracket)
		assert.Equal(t, "D1", comp.Players[0].Number)
		assert.Equal(t, "D2", comp.Players[1].Number)
	})

	t.Run("knockout pre-draw: no bracket, no DrawOrder -> no numbers at all", func(t *testing.T) {
		comp := &state.Competition{
			NumberPrefix: "D",
			Format:       state.CompFormatKnockout,
			Status:       state.CompStatusSetup,
			Players:      []domain.Player{{ID: "p1", Name: "Tanaka", Dojo: "Dojo Tanaka"}},
		}
		applyDrawNumbers(comp, comp.Players, nil, nil)
		assert.Equal(t, "", comp.Players[0].Number, "pre-draw: no number even though a NumberPrefix is configured")
	})

	t.Run("knockout: a player absent from DrawOrder (excluded from the draw) gets no number", func(t *testing.T) {
		comp := &state.Competition{
			NumberPrefix: "D",
			Format:       state.CompFormatKnockout,
			Status:       state.CompStatusDrawReady,
			Players: []domain.Player{
				{ID: "p1", Name: "Rossi Marco", Dojo: "Dojo Rossi Marco"},
				{ID: "p2", Name: "Not Checked In", Dojo: "Dojo Absent"},
			},
		}
		bracket := &state.Bracket{DrawOrder: []string{"p1"}}
		applyDrawNumbers(comp, comp.Players, nil, bracket)
		assert.Equal(t, "D1", comp.Players[0].Number)
		assert.Equal(t, "", comp.Players[1].Number, "excluded from the draw -> no number")
	})

	t.Run("knockout: a prefix change shows on the next call with no rewrite", func(t *testing.T) {
		comp := &state.Competition{
			NumberPrefix: "D",
			Format:       state.CompFormatKnockout,
			Status:       state.CompStatusDrawReady,
			Players:      []domain.Player{{ID: "p1", Name: "Tanaka", Dojo: "Dojo Tanaka"}},
		}
		bracket := &state.Bracket{DrawOrder: []string{"p1"}}
		applyDrawNumbers(comp, comp.Players, nil, bracket)
		assert.Equal(t, "D1", comp.Players[0].Number)

		comp.NumberPrefix = "Z"
		comp.Players[0].Number = "" // simulate a fresh read, Number is never persisted
		applyDrawNumbers(comp, comp.Players, nil, bracket)
		assert.Equal(t, "Z1", comp.Players[0].Number, "the same DrawOrder under a new prefix relabels immediately")
	})

	t.Run("mixed: still numbers from pools.csv, unaffected by the knockout branch", func(t *testing.T) {
		comp := &state.Competition{
			NumberPrefix: "K",
			Format:       state.CompFormatMixed,
			Status:       state.CompStatusDrawReady,
			Players:      []domain.Player{{ID: "p1", Name: "Tanaka", Dojo: "Dojo Tanaka"}},
		}
		pools := []helper.Pool{{PoolName: "Pool A", Players: []domain.Player{{ID: "p1", Name: "Tanaka", Number: "K1", Dojo: "Dojo Tanaka"}}}}
		applyDrawNumbers(comp, comp.Players, pools, nil)
		assert.Equal(t, "K1", comp.Players[0].Number)
	})
}

func TestViewerHandlers_Standalone(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	// 1. GET /api/viewer/tournament - No tournament case: 200 with a null
	// body (a normal bootstrap state, not a 404, so the SPA doesn't log a
	// console error).
	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/tournament", nil)
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "null", w.Body.String())

	// 2. GET /api/viewer/tournament - With tournament
	tourney := state.Tournament{Name: "Test Tourney", Password: "secret"}
	require.NoError(t, store.SaveTournament(&tourney))

	w = httptest.NewRecorder()
	req, _ = http.NewRequest("GET", "/api/viewer/tournament", nil)
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusOK, w.Code)
	var respTourney state.Tournament
	json.Unmarshal(w.Body.Bytes(), &respTourney)
	assert.Equal(t, "Test Tourney", respTourney.Name)
	assert.Equal(t, "", respTourney.Password) // Password should be stripped

	// 3. GET /api/viewer/competitions - Empty case
	w = httptest.NewRecorder()
	req, _ = http.NewRequest("GET", "/api/viewer/competitions", nil)
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, "[]", w.Body.String())

	// 4. GET /api/viewer/competitions - With competitions
	comp1 := state.Competition{ID: "c1", Name: "Comp 1"}
	require.NoError(t, store.SaveCompetition(&comp1))
	require.NoError(t, store.SaveParticipants("c1", nil))

	w = httptest.NewRecorder()
	req, _ = http.NewRequest("GET", "/api/viewer/competitions", nil)
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusOK, w.Code)
	var comps []map[string]interface{}
	json.Unmarshal(w.Body.Bytes(), &comps)
	assert.Len(t, comps, 1)
	config := comps[0]["config"].(map[string]interface{})
	assert.Equal(t, "c1", config["id"])

	// 5. GET /api/viewer/competitions/:id - Success
	w = httptest.NewRecorder()
	req, _ = http.NewRequest("GET", "/api/viewer/competitions/c1", nil)
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusOK, w.Code)
	var detail map[string]interface{}
	json.Unmarshal(w.Body.Bytes(), &detail)
	assert.NotNil(t, detail["config"])
	assert.Contains(t, detail, "pools")
	assert.Contains(t, detail, "bracket")

	// 6. GET /api/viewer/competitions/:id - Not Found
	w = httptest.NewRecorder()
	req, _ = http.NewRequest("GET", "/api/viewer/competitions/nonexistent", nil)
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusNotFound, w.Code)

}

// TestViewerAggregator_StripsPreviewBracket asserts that a Preview bracket
// (pool-origin placeholder leaves on a mixed source competition) is REMOVED
// from the aggregate /api/viewer/competitions payload so the SPA doesn't
// surface "Pool A-1st vs Pool B-2nd" as upcoming matches in Find-My-Matches /
// Watchlist / schedule / TV displays. The per-competition detail endpoint
// (/api/viewer/competitions/:id) must still return it for the Bracket-tab UI.
// Regression guard for mp-9dz.
func TestViewerAggregator_StripsPreviewBracket(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "p"}))
	comp := state.Competition{ID: "mixed", Name: "Mixed", Format: state.CompFormatMixed, Status: state.CompStatusPools}
	require.NoError(t, store.SaveCompetition(&comp))
	require.NoError(t, store.SaveParticipants("mixed", nil))

	preview := &state.Bracket{
		Preview: true,
		Rounds: [][]state.BracketMatch{{
			{
				ID: "m-r1-0", SideA: "Pool A-1st", SideB: "Pool B-2nd", Court: "A",
				Status: state.MatchStatusScheduled, ScheduledAt: "09:30",
				IpponsA: []string{"M"}, HansokuB: 1,
			},
		}},
	}
	require.NoError(t, store.SaveBracket("mixed", preview))

	// Aggregate endpoint MUST strip the preview bracket.
	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions", nil)
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)
	var comps []map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &comps))
	require.Len(t, comps, 1)
	assert.Nil(t, comps[0]["bracket"], "aggregate endpoint must strip Preview brackets (mp-9dz)")

	// Detail endpoint MUST still return it so the Bracket-tab UI renders.
	w = httptest.NewRecorder()
	req, _ = http.NewRequest("GET", "/api/viewer/competitions/mixed", nil)
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)
	var detail map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &detail))
	bracketField, ok := detail["bracket"].(map[string]any)
	require.True(t, ok, "detail endpoint must return the preview bracket for the Bracket-tab UI")
	assert.Equal(t, true, bracketField["preview"], "preview flag must be present on the detail payload")
	rounds, _ := bracketField["rounds"].([]any)
	assert.NotEmpty(t, rounds, "preview bracket rounds must be present on the detail payload")
	// Wire contract: a bracket match carries ipponsA/hansokuB directly, never
	// the legacy scoreA/scoreB rendered-string fields.
	round0, _ := rounds[0].([]any)
	require.NotEmpty(t, round0)
	match0, _ := round0[0].(map[string]any)
	assert.Equal(t, []any{"M"}, match0["ipponsA"])
	assert.Equal(t, float64(1), match0["hansokuB"])
	assert.NotContains(t, match0, "scoreA")
	assert.NotContains(t, match0, "scoreB")
}

// TestViewerCompetitionDetail_NumbersBeforeAndAfterTheDraw pins the payload
// the operator console's check-in list reads (bc-pnum operator ruling:
// numbers are assigned pool by pool at the draw, and nothing is shown
// before it): before a draw exists, players carry no "number" field at all
// and the payload carries no "provisionalNumbers" key whatsoever; once
// pools.csv exists, the draw's pool-order numbers fill Number. The revert
// this pins: reintroducing a pre-draw number of any kind, provisional or
// otherwise.
func TestViewerCompetitionDetail_NumbersBeforeAndAfterTheDraw(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "viewer-numbers"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Viewer Numbers", Format: state.CompFormatMixed, Kind: "individual",
		Courts: []string{"A"}, PoolSize: 4, PoolWinners: 2, Status: state.CompStatusSetup,
		NumberPrefix: "K", HasParticipantIDs: true,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: "11111111-1111-4111-8111-111111111111", Name: "Alice", Dojo: "Dojo Alice"},
		{ID: "22222222-2222-4222-8222-222222222222", Name: "Bob", Dojo: "Dojo Bob"},
	}))

	rawGet := func(t *testing.T) map[string]any {
		t.Helper()
		w := httptest.NewRecorder()
		req, _ := http.NewRequest("GET", "/api/viewer/competitions/"+cid, nil)
		r.ServeHTTP(w, req)
		require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())
		var body map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
		return body
	}

	body := rawGet(t)
	config, ok := body["config"].(map[string]any)
	require.True(t, ok, "payload must carry a config object")
	_, hasProvisionalKey := config["provisionalNumbers"]
	assert.False(t, hasProvisionalKey, "pre-draw: the payload must not carry a provisionalNumbers key at all")
	players, ok := config["players"].([]any)
	require.True(t, ok, "payload must carry a players array")
	require.Len(t, players, 2)
	for _, raw := range players {
		p, ok := raw.(map[string]any)
		require.True(t, ok)
		_, hasNumber := p["number"]
		assert.False(t, hasNumber, "pre-draw: player %v must carry no number field at all", p["name"])
	}

	// The draw puts Bob first: pools.csv wins.
	require.NoError(t, store.SavePools(cid, []helper.Pool{{PoolName: "Pool A", Players: []helper.Player{
		{ID: "22222222-2222-4222-8222-222222222222", Name: "Bob", Dojo: "Dojo Bob", Number: "K1"},
		{ID: "11111111-1111-4111-8111-111111111111", Name: "Alice", Dojo: "Dojo Alice", Number: "K2"},
	}}}))
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Viewer Numbers", Format: state.CompFormatMixed, Kind: "individual",
		Courts: []string{"A"}, PoolSize: 4, PoolWinners: 2, Status: state.CompStatusDrawReady,
		NumberPrefix: "K", HasParticipantIDs: true,
	}))

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions/"+cid, nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())
	var typed struct {
		Config state.Competition `json:"config"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &typed))
	numbers := make([]string, 0, len(typed.Config.Players))
	for _, p := range typed.Config.Players {
		numbers = append(numbers, p.Number)
	}
	assert.Equal(t, []string{"K2", "K1"}, numbers, "post-draw: pool-order numbers from pools.csv")
}

// bc-fbtb: the standings page cannot tell which pools a fill-bracket draw
// drafted to send their 2nd, so the payload says how many places each pool
// sends, from the stored draw (engine.PoolQualifierCuts).
func TestViewerCompetitionDetail_CarriesPoolQualifierCuts(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "viewer-cuts"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Viewer Cuts", Format: state.CompFormatMixed, Kind: "individual",
		Courts: []string{"A"}, PoolSize: 3, PoolWinners: 1, PoolSizeMode: "min",
		ExtraQualifiers: state.ExtraQualifiersFillBracket, Status: state.CompStatusPools,
	}))
	get := func(t *testing.T) map[string]any {
		t.Helper()
		w := httptest.NewRecorder()
		req, _ := http.NewRequest("GET", "/api/viewer/competitions/"+cid, nil)
		r.ServeHTTP(w, req)
		require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())
		var body map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
		return body
	}
	_, drawn := get(t)["poolQualifiers"]
	assert.False(t, drawn, "before a draw there are no pools to count")

	pool := func(name string, n int) helper.Pool {
		p := helper.Pool{PoolName: name}
		for i := 0; i < n; i++ {
			p.Players = append(p.Players, helper.Player{Name: fmt.Sprintf("%s-%d", name, i), Dojo: "Dojo"})
		}
		return p
	}
	require.NoError(t, store.SavePools(cid, []helper.Pool{pool("Pool A", 3), pool("Pool B", 4), pool("Pool C", 4)}))
	// Pool B was drafted: the stored draw seats its 2nd.
	require.NoError(t, store.SaveBracket(cid, &state.Bracket{Rounds: [][]state.BracketMatch{{
		{ID: "m1", SideA: "Pool A-1st", SideB: "Pool B-2nd", PlaceholderA: "Pool A-1st", PlaceholderB: "Pool B-2nd"},
		{ID: "m2", SideA: "Pool B-1st", SideB: "Pool C-1st", PlaceholderA: "Pool B-1st", PlaceholderB: "Pool C-1st"},
	}}}))

	cuts, ok := get(t)["poolQualifiers"].(map[string]any)
	require.True(t, ok, "the payload carries poolQualifiers")
	assert.Equal(t, map[string]any{"Pool A": float64(1), "Pool B": float64(2), "Pool C": float64(1)}, cuts)
}

// TestViewerCompetitionDetail_KnockoutNumbersFollowBracketPosition pins
// bc-pnum ruling 2 end to end, through the REAL draw pipeline
// (eng.GenerateDraw / eng.DiscardDraw) and the real HTTP viewer detail
// endpoint, not just the applyDrawNumbers unit (TestApplyDrawNumbers
// above). Seeds are set so bracket position genuinely differs from
// registration order -- Dan (seed 1) and Alice (seed 2) land in opposite
// halves of the draw -- so a wrong implementation that silently fell back
// to participant order would print the WRONG numbers, not merely omit
// them. Eve is not checked in, so the draw excludes her (bc-pnum ruling 2's
// "absent from DrawOrder" case, exercised here over check-in specifically
// rather than the synthetic bracket fixture TestApplyDrawNumbers used).
func TestViewerCompetitionDetail_KnockoutNumbersFollowBracketPosition(t *testing.T) {
	r, store, eng, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "knockout-viewer-numbers"
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "secret", Courts: []string{"A"}}))
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Knockout Viewer Numbers", Format: state.CompFormatKnockout, Kind: "individual",
		Courts: []string{"A"}, Status: state.CompStatusSetup, NumberPrefix: "K",
		CheckInEnabled: true,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{Name: "Alice", Dojo: "Dojo Alice", CheckedIn: true},
		{Name: "Bob", Dojo: "Dojo Bob", CheckedIn: true},
		{Name: "Cleo", Dojo: "Dojo Cleo", CheckedIn: true},
		{Name: "Dan", Dojo: "Dojo Dan", CheckedIn: true},
		{Name: "Eve", Dojo: "Dojo Eve", CheckedIn: false}, // excluded: not checked in
	}))
	require.NoError(t, store.SaveSeeds(cid, []domain.SeedAssignment{
		{Name: "Dan", SeedRank: 1},
		{Name: "Alice", SeedRank: 2},
	}))

	getDetail := func(t *testing.T) map[string]any {
		t.Helper()
		w := httptest.NewRecorder()
		req, _ := http.NewRequest("GET", "/api/viewer/competitions/"+cid, nil)
		r.ServeHTTP(w, req)
		require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())
		var body map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
		return body
	}
	playersOf := func(body map[string]any) []map[string]any {
		config := body["config"].(map[string]any)
		raw := config["players"].([]any)
		out := make([]map[string]any, len(raw))
		for i, r := range raw {
			out[i] = r.(map[string]any)
		}
		return out
	}

	// Pre-draw: no number field at all, per every competitor.
	for _, p := range playersOf(getDetail(t)) {
		_, hasNumber := p["number"]
		assert.False(t, hasNumber, "pre-draw: player %v must carry no number field at all", p["name"])
	}

	// Generate (not start, so a later DiscardDraw is legal) the real draw,
	// and publish it: a new draw is hidden from the public, and this read is
	// the public's (bc-drpb).
	require.NoError(t, eng.GenerateDraw(cid))
	_, err := eng.SetDrawHidden(cid, false)
	require.NoError(t, err)

	bracket, err := store.LoadBracket(cid)
	require.NoError(t, err)
	require.NotEmpty(t, bracket.DrawOrder, "premise: the draw stamped a DrawOrder")
	require.Len(t, bracket.DrawOrder, 4, "Eve (not checked in) must be excluded from the draw")

	roster, err := store.LoadParticipantsOpt(cid, false, state.LoadParticipantsOpts{})
	require.NoError(t, err)
	idToName := make(map[string]string, len(roster))
	for _, p := range roster {
		idToName[p.ID] = p.Name
	}
	wantNumberByName := make(map[string]string, len(bracket.DrawOrder))
	for i, id := range bracket.DrawOrder {
		wantNumberByName[idToName[id]] = fmt.Sprintf("K%d", i+1)
	}
	// The independent oracle (bracket.DrawOrder) must actually differ from
	// plain registration order, or this test could not distinguish the
	// bracket-position rule from a participant-order fallback.
	assert.NotEqual(t, []string{"K1", "K2", "K3", "K4"},
		[]string{wantNumberByName["Alice"], wantNumberByName["Bob"], wantNumberByName["Cleo"], wantNumberByName["Dan"]},
		"premise: seeding must make bracket position differ from registration order")

	for _, p := range playersOf(getDetail(t)) {
		name := p["name"].(string)
		if name == "Eve" {
			_, hasNumber := p["number"]
			assert.False(t, hasNumber, "Eve was excluded from the draw and must carry no number")
			continue
		}
		assert.Equal(t, wantNumberByName[name], p["number"], "post-draw: %s's number must follow bracket position", name)
	}

	// Discard the draw: bracket.json is deleted and status reverts to Setup,
	// so numbers must vanish again, exactly like pre-draw.
	require.NoError(t, eng.DiscardDraw(cid))
	for _, p := range playersOf(getDetail(t)) {
		_, hasNumber := p["number"]
		assert.False(t, hasNumber, "after discarding the draw: player %v must carry no number field at all", p["name"])
	}
}

// TestViewerCompetitionsList_CorruptBracketShowsNoNumbers pins D1 on the
// read side for a knockout-only competition (bc-pnum ruling 2's successor to
// TestViewerCompetitionsList_CorruptPoolsShowsNoNumbers, retired below): a
// drawn knockout competition whose bracket.json will not parse shows MISSING
// numbers on the public list, never numbers invented from participant order
// or any other fallback. Under ruling 2 a knockout competition's number
// comes from bracket.DrawOrder, so the analogous read-error risk moved from
// pools.csv to bracket.json; a corrupt pools.csv is no longer even read for
// this format (see TestCourtCurrentUnreadablePoolsShowsNoNumbers in
// handlers_display_test.go for that boundary, exercised there instead over a
// pooled format).
func TestViewerCompetitionsList_CorruptBracketShowsNoNumbers(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "corrupt-bracket-list"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Corrupt Bracket", Format: state.CompFormatKnockout, Kind: "individual",
		Courts: []string{"A"}, Status: state.CompStatusPools, NumberPrefix: "K", HasParticipantIDs: true,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: "11111111-1111-4111-8111-111111111111", Name: "Alice", Dojo: "Dojo Alice"},
		{ID: "22222222-2222-4222-8222-222222222222", Name: "Bob", Dojo: "Dojo Bob"},
	}))
	require.NoError(t, os.WriteFile(filepath.Join(tempDir, "competitions", cid, "bracket.json"), []byte("{not valid json"), 0o600))

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions", nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())
	// The aggregate is a list of {config, poolMatches, bracket, dataIssues} items.
	var items []struct {
		Config     state.Competition `json:"config"`
		DataIssues []struct {
			File string `json:"file"`
		} `json:"dataIssues"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &items))
	var found bool
	for _, item := range items {
		comp := item.Config
		if comp.ID != cid {
			continue
		}
		found = true
		require.NotEmpty(t, comp.Players, "the roster must still be served")
		for _, p := range comp.Players {
			assert.Emptyf(t, p.Number, "competitor %q must show NO number over an unreadable bracket.json, got %q", p.Name, p.Number)
		}
		// Exactly ONE dataIssues entry, not two: loadViewerCompetition
		// loads the bracket once (for the court-feed check) and the numbering
		// merge must reuse that same read/error rather than attempting a
		// second bracket.json load and reporting the identical corrupt-file
		// failure a second time (numbersFromDrawWithBracket takes the
		// caller's own bracket read instead of repeating it).
		var bracketIssues int
		for _, di := range item.DataIssues {
			if di.File == "bracket.json" {
				bracketIssues++
			}
		}
		assert.Equal(t, 1, bracketIssues, "bracket.json's unreadable-file issue must be reported exactly once, not duplicated")
	}
	assert.True(t, found, "the competition must still be listed")
}

// TestViewerAggregatePayload_CorruptPoolsLogsAndShowsNoNumbers is the
// aggregate-payload counterpart of TestCourtCurrentUnreadablePoolsShowsNoNumbers
// (handlers_display_test.go), covering numbersFromDrawWithBracket's own
// pools.csv branch: a Mixed-format competition
// whose pools.csv will not parse must both show NO numbers (already
// covered by TestViewerCompetitionsList_CorruptPoolsShowsNoNumbers-style
// dataIssues assertions elsewhere) AND leave a log breadcrumb naming the
// read that failed -- the response-only assertion cannot tell "the read
// errored and was propagated" apart from "the read errored and was
// swallowed into an empty pools slice", since mergePoolNumbersIntoPlayersSlice
// is ALSO a no-op over an empty slice.
func TestViewerAggregatePayload_CorruptPoolsLogsAndShowsNoNumbers(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "corrupt-pools-aggregate"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Corrupt Pools Aggregate", Format: state.CompFormatMixed, Kind: "individual",
		Courts: []string{"A"}, Status: state.CompStatusPools, NumberPrefix: "K", HasParticipantIDs: true,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: "11111111-1111-4111-8111-111111111111", Name: "Alice", Dojo: "Dojo Alice"},
		{ID: "22222222-2222-4222-8222-222222222222", Name: "Bob", Dojo: "Dojo Bob"},
	}))
	require.NoError(t, os.WriteFile(filepath.Join(tempDir, "competitions", cid, "pools.csv"), []byte("a,b\na,\"bad\nquote"), 0o600))

	var logBuf bytes.Buffer
	prevOut := log.Writer()
	log.SetOutput(&logBuf)
	t.Cleanup(func() { log.SetOutput(prevOut) })

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions", nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())

	assert.Contains(t, logBuf.String(), "load pools",
		"an unreadable pools.csv must leave a server-side log breadcrumb naming the read that failed, not be silently swallowed")
	assert.Contains(t, logBuf.String(), cid, "the log line must name the competition")

	var items []struct {
		Config state.Competition `json:"config"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &items))
	var found bool
	for _, item := range items {
		if item.Config.ID != cid {
			continue
		}
		found = true
		require.NotEmpty(t, item.Config.Players, "the roster must still be served")
		for _, p := range item.Config.Players {
			assert.Emptyf(t, p.Number, "competitor %q must show NO number over an unreadable pools.csv, got %q", p.Name, p.Number)
		}
	}
	assert.True(t, found, "the competition must still be listed")
}

// TestViewerCompetitionsList_SetupCompetitionSkipsPoolsRead pins
// drawInPoolsFile's (engine.DrawSourceFor's) setup-status skip (PR #416
// finding 3): a competition that has never drawn cannot legitimately have
// a pools.csv, so
// the read must not even be attempted -- garbage bytes left at that path (a
// stray fixture/leftover, not an operator-actionable file) must surface as
// neither a dataIssue nor a log line. TestCourtCurrentUnreadablePoolsShowsNoNumbers
// (handlers_display_test.go) is the DRAWN-competition counterpart, where the
// identical bytes DO produce both.
func TestViewerCompetitionsList_SetupCompetitionSkipsPoolsRead(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "setup-skips-pools-read"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Setup Skips Pools Read", Format: state.CompFormatMixed, Kind: "individual",
		Courts: []string{"A"}, Status: state.CompStatusSetup, NumberPrefix: "K", HasParticipantIDs: true,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: "11111111-1111-4111-8111-111111111111", Name: "Alice", Dojo: "Dojo Alice"},
	}))
	require.NoError(t, os.WriteFile(filepath.Join(tempDir, "competitions", cid, "pools.csv"), []byte("a,b\na,\"bad\nquote"), 0o600))

	var logBuf bytes.Buffer
	prevOut := log.Writer()
	log.SetOutput(&logBuf)
	t.Cleanup(func() { log.SetOutput(prevOut) })

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions", nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())

	assert.NotContains(t, w.Body.String(), "pools.csv", "a setup competition must never attempt the pools.csv read, so garbage bytes there produce no dataIssues entry")
	assert.NotContains(t, logBuf.String(), "load pools", "a setup competition must never attempt the pools.csv read, so garbage bytes there produce no log line either")

	var items []struct {
		Config state.Competition `json:"config"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &items))
	var found bool
	for _, item := range items {
		if item.Config.ID != cid {
			continue
		}
		found = true
		require.NotEmpty(t, item.Config.Players, "the roster must still be served")
		assert.Empty(t, item.Config.Players[0].Number, "pre-draw: no number even though a NumberPrefix is configured")
	}
	assert.True(t, found, "the competition must still be listed")
}

// --- Squads on the public viewer detail payload (bc-pnum: "make a team
// member's label available to the public surfaces") ---

// TestViewerCompetitionDetail_TeamCompetitionCarriesSquads pins the wire
// contract: a team competition's GET /api/viewer/competitions/:id payload
// carries a "teamMembers" key, keyed by the team's participant id (matching
// the admin endpoint's shape, GET /api/competitions/:id/team-members), so a
// client can resolve a bout row's sideAMemberId/sideBMemberId without a
// second, admin-gated call. A blank-named member (an unfilled seeded
// position) is still present with its index: the index, not the name, is
// what makes the "T10.2" numbering read correctly.
func TestViewerCompetitionDetail_TeamCompetitionCarriesSquads(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "viewer-squads-team"
	const redID = "11111111-1111-4111-8111-111111111111"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Team Comp", Kind: "team", TeamSize: 2,
		TeamMatchType: state.TeamMatchTypeFixed, Status: state.CompStatusSetup,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: redID, Name: "RedTeam", Dojo: "DojoR"},
	}))

	member, err := store.AddTeamMember(cid, redID, "Alice")
	require.NoError(t, err)
	_, err = store.AddTeamMember(cid, redID, "") // unfilled seeded slot: blank name
	require.NoError(t, err)

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions/"+cid, nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())

	var body struct {
		Squads map[string][]domain.TeamMember `json:"teamMembers"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.Contains(t, body.Squads, redID)
	// The GET above triggers EnsureLegacyUpgraded, which pads the squad up
	// to its floor (TeamSize 2 + 2 reserves = 4): the 2 members added above
	// plus 2 further blank seeded slots.
	require.Len(t, body.Squads[redID], 4)
	assert.Equal(t, member.ID, body.Squads[redID][0].ID)
	assert.Equal(t, 1, body.Squads[redID][0].Index)
	assert.Equal(t, "Alice", body.Squads[redID][0].Name)
	assert.Equal(t, 2, body.Squads[redID][1].Index)
	assert.Equal(t, "", body.Squads[redID][1].Name,
		"a blank-named member (unfilled slot) must still be present, keyed by its index")
	assert.Equal(t, 3, body.Squads[redID][2].Index)
	assert.Equal(t, "", body.Squads[redID][2].Name, "a floor-padded slot must be blank")
	assert.Equal(t, 4, body.Squads[redID][3].Index)
	assert.Equal(t, "", body.Squads[redID][3].Name, "a floor-padded slot must be blank")

	// A member carries the server stamp its write gave it (domain.TeamMember.ModifiedAt),
	// and a slot no write has touched carries 0, in this payload as in the admin one.
	require.Positive(t, member.ModifiedAt)
	assert.Equal(t, member.ModifiedAt, body.Squads[redID][0].ModifiedAt)
	assert.Positive(t, body.Squads[redID][1].ModifiedAt, "the blank member the test added was created by a write too")
	assert.Zero(t, body.Squads[redID][2].ModifiedAt)
	assert.Zero(t, body.Squads[redID][3].ModifiedAt)
}

// TestViewerCompetitionDetail_IndividualCompetitionSkipsSquadsRead
// verifies both halves of "an individual competition's payload carries
// none, and no squad read is attempted": the response carries no
// "teamMembers" key at all, and garbage bytes planted directly at
// team-members.yaml's path produce no log line, proving state.LoadSquads was
// never called (mirrors TestViewerCompetitionsList_SetupCompetitionSkipsPoolsRead's
// same proof-by-corruption technique for pools.csv above).
func TestViewerCompetitionDetail_IndividualCompetitionSkipsSquadsRead(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "viewer-squads-individual"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Individual Comp", Kind: "individual", Status: state.CompStatusSetup,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: "11111111-1111-4111-8111-111111111111", Name: "Alice", Dojo: "Dojo Alice"},
	}))
	require.NoError(t, os.WriteFile(filepath.Join(tempDir, "competitions", cid, "team-members.yaml"), []byte("not: [valid yaml"), 0o600))

	var logBuf bytes.Buffer
	prevOut := log.Writer()
	log.SetOutput(&logBuf)
	t.Cleanup(func() { log.SetOutput(prevOut) })

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions/"+cid, nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())

	var body map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	_, hasSquads := body["teamMembers"]
	assert.False(t, hasSquads, "an individual competition must never carry a teamMembers key")
	assert.NotContains(t, logBuf.String(), "load squads",
		"an individual competition must never attempt the team-members.yaml read, so garbage bytes there produce no log line")
}

// TestViewerCompetitionDetail_MissingSquadsFileIsNotAnError verifies that
// a team competition with no team-members.yaml written yet (an individual
// competition, or a team competition not yet loaded/never given a squad
// member) still returns 200 with an empty "teamMembers" object, never an
// error: state.LoadSquads treats a missing file as "no squads recorded",
// not a fault.
func TestViewerCompetitionDetail_MissingSquadsFileIsNotAnError(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "viewer-squads-missing-file"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Team Comp No Squads Yet", Kind: "team", TeamSize: 2,
		TeamMatchType: state.TeamMatchTypeFixed, Status: state.CompStatusSetup,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: "11111111-1111-4111-8111-111111111111", Name: "RedTeam", Dojo: "DojoR"},
	}))
	// No AddTeamMember call, and confirm the premise directly: team-members.yaml
	// is not on disk yet.
	_, statErr := os.Stat(filepath.Join(tempDir, "competitions", cid, "team-members.yaml"))
	require.True(t, os.IsNotExist(statErr), "team-members.yaml must not exist yet for this test to mean anything")

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions/"+cid, nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())

	var body struct {
		Squads map[string][]domain.TeamMember `json:"teamMembers"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	// The exact CONTENT is deliberately not pinned here: this same request's
	// own participants read (state.EnsureLegacyUpgraded, triggered inside
	// LoadParticipantsOpt) may seed team-members.yaml up to its floor (TeamSize + 2
	// reserves) as a side effect the very first time this team's squad is touched
	// (state.upgradeSquadsFromMetadataLocked) -- so "a missing file loads
	// fine" can legitimately observe either an empty map or the auto-seeded
	// pad, depending on load order, and BOTH are "not an error". What this
	// test pins is the one thing that must hold either way: no error, and a
	// present, well-typed squads map (never a 500, never a bare null/string).
	assert.NotNil(t, body.Squads, "a missing team-members.yaml must decode to a present (possibly empty) map, never null")
}

// --- Squads on the aggregate/court-feed payload (bc-pnum, continued):
// app.jsx's display route and StreamingOverlay both consume the aggregate
// GET /api/viewer/competitions (competitions={displayTournament.competitions}),
// never the detail endpoint, so the TV display and the streaming overlay
// only ever see squads if loadViewerCompetition carries them too.
// Same shape, same gate as the detail endpoint's own three tests above. ---

// TestViewerAggregate_TeamCompetitionCarriesSquads mirrors
// TestViewerCompetitionDetail_TeamCompetitionCarriesSquads for the
// aggregate GET /api/viewer/competitions endpoint (loadViewerCompetition,
// shared by the court feed).
func TestViewerAggregate_TeamCompetitionCarriesSquads(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "viewer-agg-squads-team"
	const redID = "11111111-1111-4111-8111-111111111111"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Team Comp", Kind: "team", TeamSize: 2,
		TeamMatchType: state.TeamMatchTypeFixed, Status: state.CompStatusSetup,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: redID, Name: "RedTeam", Dojo: "DojoR"},
	}))

	member, err := store.AddTeamMember(cid, redID, "Alice")
	require.NoError(t, err)
	_, err = store.AddTeamMember(cid, redID, "") // unfilled seeded slot: blank name
	require.NoError(t, err)

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions", nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())

	var comps []struct {
		Squads map[string][]domain.TeamMember `json:"teamMembers"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &comps))
	require.Len(t, comps, 1)
	require.Contains(t, comps[0].Squads, redID)
	// The GET above triggers EnsureLegacyUpgraded, which pads the squad up
	// to its floor (TeamSize 2 + 2 reserves = 4): the 2 members added above
	// plus 2 further blank seeded slots.
	require.Len(t, comps[0].Squads[redID], 4)
	assert.Equal(t, member.ID, comps[0].Squads[redID][0].ID)
	assert.Equal(t, 1, comps[0].Squads[redID][0].Index)
	assert.Equal(t, "Alice", comps[0].Squads[redID][0].Name)
	assert.Equal(t, 2, comps[0].Squads[redID][1].Index)
	assert.Equal(t, "", comps[0].Squads[redID][1].Name,
		"a blank-named member (unfilled slot) must still be present, keyed by its index")
	assert.Equal(t, 3, comps[0].Squads[redID][2].Index)
	assert.Equal(t, "", comps[0].Squads[redID][2].Name, "a floor-padded slot must be blank")
	assert.Equal(t, 4, comps[0].Squads[redID][3].Index)
	assert.Equal(t, "", comps[0].Squads[redID][3].Name, "a floor-padded slot must be blank")
}

// TestViewerAggregate_IndividualCompetitionSkipsSquadsRead mirrors
// TestViewerCompetitionDetail_IndividualCompetitionSkipsSquadsRead for the
// aggregate endpoint: no "teamMembers" key, and garbage bytes at team-members.yaml's
// path produce no log line, proving state.LoadSquads was never called for
// an individual competition even though loadViewerCompetition runs
// once per competition in the whole tournament.
func TestViewerAggregate_IndividualCompetitionSkipsSquadsRead(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "viewer-agg-squads-individual"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Individual Comp", Kind: "individual", Status: state.CompStatusSetup,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: "11111111-1111-4111-8111-111111111111", Name: "Alice", Dojo: "Dojo Alice"},
	}))
	require.NoError(t, os.WriteFile(filepath.Join(tempDir, "competitions", cid, "team-members.yaml"), []byte("not: [valid yaml"), 0o600))

	var logBuf bytes.Buffer
	prevOut := log.Writer()
	log.SetOutput(&logBuf)
	t.Cleanup(func() { log.SetOutput(prevOut) })

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions", nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())

	var comps []map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &comps))
	require.Len(t, comps, 1)
	_, hasSquads := comps[0]["teamMembers"]
	assert.False(t, hasSquads, "an individual competition must never carry a teamMembers key")
	assert.NotContains(t, logBuf.String(), "load squads",
		"an individual competition must never attempt the team-members.yaml read, so garbage bytes there produce no log line")
}

// TestViewerAggregate_MissingSquadsFileIsNotAnError mirrors
// TestViewerCompetitionDetail_MissingSquadsFileIsNotAnError for the
// aggregate endpoint.
func TestViewerAggregate_MissingSquadsFileIsNotAnError(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "viewer-agg-squads-missing-file"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Team Comp No Squads Yet", Kind: "team", TeamSize: 2,
		TeamMatchType: state.TeamMatchTypeFixed, Status: state.CompStatusSetup,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: "11111111-1111-4111-8111-111111111111", Name: "RedTeam", Dojo: "DojoR"},
	}))
	// No AddTeamMember call, and confirm the premise directly: team-members.yaml
	// is not on disk yet.
	_, statErr := os.Stat(filepath.Join(tempDir, "competitions", cid, "team-members.yaml"))
	require.True(t, os.IsNotExist(statErr), "team-members.yaml must not exist yet for this test to mean anything")

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/competitions", nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())

	var comps []struct {
		Squads map[string][]domain.TeamMember `json:"teamMembers"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &comps))
	require.Len(t, comps, 1)
	// Same non-pinned-content reasoning as the detail endpoint's twin test:
	// this function loads participants/pools/bracket sequentially BEFORE
	// the squads read (never concurrently -- see the squads read's own
	// comment in loadViewerCompetition), so by the time it runs,
	// the seed-on-touch side effect has deterministically already run for
	// THIS builder specifically. What matters is that a missing file is
	// never an error: a present, well-typed map either way.
	assert.NotNil(t, comps[0].Squads, "a missing team-members.yaml must decode to a present (possibly empty) map, never null")
}

// TestViewerCourtFeed_TeamCompetitionCarriesSquads verifies the court feed
// (GET /api/viewer/court/:court/matches), the OTHER consumer of
// loadViewerCompetition, also carries squads: app.jsx's own
// comment (fetchCourtMatches, api_client_competitions.jsx) treats this as the cheap
// per-court alternative to the full aggregate, so it must not silently
// diverge on payload shape from the aggregate this test suite otherwise
// covers.
func TestViewerCourtFeed_TeamCompetitionCarriesSquads(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)
	defer os.RemoveAll(tempDir)

	const cid = "viewer-court-squads-team"
	const redID = "11111111-1111-4111-8111-111111111111"
	const whiteID = "22222222-2222-4222-8222-222222222222"
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "p", Courts: []string{"A"}}))
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: cid, Name: "Team Comp", Kind: "team", TeamSize: 2,
		TeamMatchType: state.TeamMatchTypeFixed, Status: state.CompStatusPools,
	}))
	require.NoError(t, store.SaveParticipants(cid, []domain.Player{
		{ID: redID, Name: "RedTeam", Dojo: "DojoR"},
		{ID: whiteID, Name: "WhiteTeam", Dojo: "DojoW"},
	}))
	member, err := store.AddTeamMember(cid, redID, "Alice")
	require.NoError(t, err)
	require.NoError(t, store.SavePoolMatches(cid, []state.MatchResult{
		{
			ID: "P1-0", SideA: "RedTeam", SideAID: redID, SideB: "WhiteTeam", SideBID: whiteID,
			Court: "A", Status: state.MatchStatusScheduled,
		},
	}))

	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/viewer/court/A/matches", nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())

	var body struct {
		Competitions []struct {
			Squads map[string][]domain.TeamMember `json:"teamMembers"`
		} `json:"competitions"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.Len(t, body.Competitions, 1)
	require.Contains(t, body.Competitions[0].Squads, redID)
	require.Equal(t, member.ID, body.Competitions[0].Squads[redID][0].ID)
}

// TestViewerReadsByAudience (bc-hnam): the viewer reads judge their caller.
// For a competition that hides names the public gets the numbers, marked
// namesHidden, with no hash of the names (the roster's and the awards'
// versions, which only the organiser's saves send back) and no data-issue
// detail; the organiser, sending the password, gets the real names and both
// versions; a password sent but wrong is refused, never answered masked; and
// every answer is no-store.
func TestViewerReadsByAudience(t *testing.T) {
	f := newPublicNamesFixture(t, state.TournamentModeOfficiated)
	names := []string{"Akira Hidden", "Botan Hidden", "Chiyo Hidden", "Daiki Hidden"}
	var players []map[string]any
	for i, n := range names {
		players = append(players, map[string]any{"name": n, "dojo": fmt.Sprintf("Dojo %d", i+1)})
	}
	id := createdID(t, f.admin(http.MethodPost, "/api/competitions", createBody("Juniors", state.CompFormatKnockout, map[string]any{
		"publicNames": state.PublicNamesHidden, "players": players,
	})))
	start := f.admin(http.MethodPost, "/api/competitions/"+id+"/start", nil)
	require.Equal(t, http.StatusOK, start.Code, start.Body.String())
	comp := f.comp(t, id)
	comp.FightingSpiritAwards = []state.FightingSpiritAward{{Title: "Fighting spirit", RecipientName: names[2], RecipientDojo: "Dojo 3"}}
	require.NoError(t, f.store.SaveCompetition(comp))

	read := func(path, password string) *httptest.ResponseRecorder {
		w := f.send(http.MethodGet, path, password, nil)
		assert.Equal(t, "no-store", w.Header().Get("Cache-Control"), "%s answers vary by audience", path)
		return w
	}
	for _, path := range []string{"/api/viewer/competitions/" + id, "/api/viewer/competitions", "/api/viewer/court/A/matches"} {
		public := read(path, "")
		require.Equal(t, http.StatusOK, public.Code, public.Body.String())
		body := public.Body.String()
		for _, n := range names {
			assert.NotContains(t, body, n, "%s shows the public no name", path)
		}
		assert.Contains(t, body, `"namesHidden":true`, path)
		assert.NotContains(t, body, `"rosterVersion"`, path)
		assert.NotContains(t, body, `"awardsVersion"`, path)
		assert.Contains(t, body, `"dojo":"Dojo 3"`, "%s keeps the dojo", path)

		organiser := read(path, publicNamesPassword)
		require.Equal(t, http.StatusOK, organiser.Code, organiser.Body.String())
		for _, n := range names {
			assert.Contains(t, organiser.Body.String(), n, "%s shows the organiser every name", path)
		}
		assert.NotContains(t, organiser.Body.String(), `"namesHidden"`, path)
		assert.Contains(t, organiser.Body.String(), `"rosterVersion"`, path)

		stale := read(path, "stale-pw")
		assert.Equal(t, http.StatusUnauthorized, stale.Code, "%s refuses a wrong password", path)
		for _, n := range names {
			assert.NotContains(t, stale.Body.String(), n, path)
		}
	}
	assert.Contains(t, read("/api/viewer/competitions/"+id, publicNamesPassword).Body.String(), `"awardsVersion"`)

	tour := read("/api/viewer/tournament", "")
	assert.Equal(t, http.StatusOK, tour.Code, tour.Body.String())
	assert.Equal(t, http.StatusUnauthorized, read("/api/viewer/tournament", "stale-pw").Code)
}

// TestMaskDataIssuesDropsTheDetail (bc-hnam): a masked view's dataIssues keep
// the kind, the file and the position, never the detail, which can quote a
// roster row; the zero view keeps it, and the list it was given is unchanged.
func TestMaskDataIssuesDropsTheDetail(t *testing.T) {
	issues := []gin.H{{"kind": "missing-ids", "file": "participants.csv", "detail": "Akira Hidden has no id"}}
	assert.Equal(t, issues, maskDataIssues(maskView{}, issues))
	masked := maskDataIssues(maskView{m: &nameMask{}}, issues)
	require.Len(t, masked, 1)
	assert.NotContains(t, masked[0], "detail")
	assert.Equal(t, "participants.csv", masked[0]["file"])
	assert.Equal(t, "Akira Hidden has no id", issues[0]["detail"], "the caller's list is left as it was")
}

func TestViewerTournament_CalendarFailureStillAnswersTournament(t *testing.T) {
	r, store, _, _, tempDir := setupTestRouter(t)

	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name:              "Test Tourney",
		Date:              "19-12-2026",
		Password:          "secret",
		CalendarPublished: true,
	}))
	// Removing the competitions directory makes HasPublicCalendar fail in
	// ListCompetitions while LoadTournament still succeeds.
	require.NoError(t, os.RemoveAll(filepath.Join(tempDir, "competitions")))

	var logBuf bytes.Buffer
	prevOut := log.Writer()
	log.SetOutput(&logBuf)
	t.Cleanup(func() { log.SetOutput(prevOut) })

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/viewer/tournament", nil)
	r.ServeHTTP(w, req)
	require.Equalf(t, http.StatusOK, w.Code, "response: %s", w.Body.String())

	var body struct {
		Name        string `json:"name"`
		HasCalendar bool   `json:"hasCalendar"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	assert.Equal(t, "Test Tourney", body.Name)
	assert.False(t, body.HasCalendar)
	assert.Contains(t, logBuf.String(), `GET "/api/viewer/tournament"`)
}
