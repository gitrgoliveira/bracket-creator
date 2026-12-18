package mobileapp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func setupDaihyosenTestRouter(t *testing.T) (*gin.Engine, *state.Store, *engine.Engine, *Hub, string) {
	t.Helper()
	dir, err := os.MkdirTemp("", "daihyosen-test-*")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(dir) })

	store, err := state.NewStore(dir)
	require.NoError(t, err)

	eng := engine.New(store)
	hub := NewHub()

	gin.SetMode(gin.TestMode)
	r := gin.New()
	api := r.Group("/api")
	RegisterDaihyosenHandlers(api, eng, store, hub, store, NewFileVerifier(store))

	return r, store, eng, hub, dir
}

// findMatchForDaihyosen / countEligibleForSides are thin test wrappers that run
// the (production) Tx-aware helpers inside a transaction, so the existing unit
// tests can exercise them directly without each constructing a StoreTx.
func findMatchForDaihyosen(store *state.Store, compID, matchID string) (m *state.MatchResult, found bool, err error) {
	txErr := store.WithTransaction(compID, func(tx state.StoreTx) error {
		m, found, err = findMatchForDaihyosenTx(tx, compID, matchID)
		return err
	})
	if err == nil && txErr != nil {
		return nil, false, txErr
	}
	return m, found, err
}

func countEligibleForSides(store *state.Store, compID, matchID, sideAID, sideBID string) (a int, b int, err error) {
	txErr := store.WithTransaction(compID, func(tx state.StoreTx) error {
		a, b, err = countEligibleForSidesTx(tx, compID, matchID, sideAID, sideBID)
		return err
	})
	if err == nil && txErr != nil {
		return 0, 0, txErr
	}
	return a, b, err
}

// TestDaihyosenHandler_EngiGuard verifies the daihyosen endpoint rejects engi
// competitions with 400 (not 500): a representative bout has no meaning when
// scoring is by referee flag counts. Mirrors the quick-score / override /
// decision engi guards.
func TestDaihyosenHandler_EngiGuard(t *testing.T) {
	r, store, _, _, _ := setupDaihyosenTestRouter(t)

	cid := "engi-daihyosen"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: cid, Engi: true, TeamSize: 3}))
	require.NoError(t, store.SaveBracket(cid, &state.Bracket{
		Rounds: [][]state.BracketMatch{{{ID: "b1", SideA: "Team A", SideB: "Team B"}}},
	}))

	req := httptest.NewRequest(http.MethodPost, "/api/competitions/"+cid+"/matches/b1/daihyosen", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	assert.Equal(t, http.StatusBadRequest, w.Code, "daihyosen on engi comp must return 400; body: %s", w.Body.String())
	assert.Contains(t, w.Body.String(), "engi")
}

// TestDaihyosenHandler_KachinukiGuard verifies the daihyosen endpoint rejects
// kachinuki competitions with 400 (mp-gmcg): daihyosen does not exist in
// kachinuki — a tied final bout is a drawn encounter in pools/league and is
// resolved by encho on that same bout in a knockout. Mirrors the engi guard
// above; the guard runs before match lookup, so a tied bracket match must
// still be rejected.
func TestDaihyosenHandler_KachinukiGuard(t *testing.T) {
	r, store, _, _, _ := setupDaihyosenTestRouter(t)

	cid := "kachinuki-daihyosen"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:            cid,
		TeamSize:      3,
		TeamMatchType: state.TeamMatchTypeKachinuki,
	}))
	// A fully-tied bracket kachinuki match: without the guard this state
	// would pass AddDaihyosen's tie check, so the 400 proves the guard fires.
	require.NoError(t, store.SaveBracket(cid, &state.Bracket{
		Rounds: [][]state.BracketMatch{{{
			ID: "b1", SideA: "Ryu", SideB: "Tora", Status: state.MatchStatusRunning,
			SubResults: []state.SubMatchResult{
				{Position: 1, SideA: "R-1", SideB: "W-1", Decision: "hikiwake"},
				{Position: 2, SideA: "R-2", SideB: "W-2", Decision: "hikiwake"},
				{Position: 3, SideA: "R-3", SideB: "W-3", Decision: "hikiwake"},
			},
		}}},
	}))

	req := httptest.NewRequest(http.MethodPost, "/api/competitions/"+cid+"/matches/b1/daihyosen", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	assert.Equal(t, http.StatusBadRequest, w.Code, "daihyosen on kachinuki comp must return 400; body: %s", w.Body.String())
	assert.Contains(t, w.Body.String(), "daihyosen does not exist in kachinuki")

	// The guard must leave the match untouched: no daihyosen row appended.
	bracket, err := store.LoadBracket(cid)
	require.NoError(t, err)
	require.NotNil(t, bracket)
	assert.Len(t, bracket.Rounds[0][0].SubResults, 3, "no daihyosen sub-result may be appended")
}

// TestFindMatchForDaihyosen_PoolFound verifies that a pool match is located
// when searched by its "Pool *" ID.
func TestFindMatchForDaihyosen_PoolFound(t *testing.T) {
	dir, err := os.MkdirTemp("", "find-pool-*")
	require.NoError(t, err)
	defer os.RemoveAll(dir)

	store, err := state.NewStore(dir)
	require.NoError(t, err)
	compID := "find-pool"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))
	require.NoError(t, store.SavePoolMatches(compID, []state.MatchResult{
		{ID: "Pool A-0", SideA: "TeamA", SideB: "TeamB"},
	}))

	match, found, err := findMatchForDaihyosen(store, compID, "Pool A-0")
	require.NoError(t, err)
	assert.True(t, found)
	require.NotNil(t, match)
	assert.Equal(t, "TeamA", match.SideA)
}

// TestFindMatchForDaihyosen_PoolNotFound verifies that a missing pool-stage
// match returns (nil, false, nil).
func TestFindMatchForDaihyosen_PoolNotFound(t *testing.T) {
	dir, err := os.MkdirTemp("", "find-pmiss-*")
	require.NoError(t, err)
	defer os.RemoveAll(dir)

	store, err := state.NewStore(dir)
	require.NoError(t, err)
	compID := "find-pmiss"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))
	require.NoError(t, store.SavePoolMatches(compID, []state.MatchResult{}))

	match, found, err := findMatchForDaihyosen(store, compID, "Pool A-0")
	require.NoError(t, err)
	assert.False(t, found)
	assert.Nil(t, match)
}

// TestFindMatchForDaihyosen_BracketFound verifies that a bracket match is
// located when searched by its bracket ID.
func TestFindMatchForDaihyosen_BracketFound(t *testing.T) {
	dir, err := os.MkdirTemp("", "find-bracket-*")
	require.NoError(t, err)
	defer os.RemoveAll(dir)

	store, err := state.NewStore(dir)
	require.NoError(t, err)
	compID := "find-bracket"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))
	require.NoError(t, store.SaveBracket(compID, &state.Bracket{
		Rounds: [][]state.BracketMatch{
			{
				{ID: "B1", SideA: "TeamA", SideB: "TeamB"},
			},
		},
	}))

	match, found, err := findMatchForDaihyosen(store, compID, "B1")
	require.NoError(t, err)
	assert.True(t, found)
	require.NotNil(t, match)
	assert.Equal(t, "B1", match.ID)
	assert.Equal(t, "TeamA", match.SideA)
}

// TestDaihyosenBracketResult_SubResultsNotAliased pins the tri-review /
// Copilot finding: daihyosenBracketResult must COPY SubResults, not alias the
// source BracketMatch's slice. An in-place append to the returned
// MatchResult's SubResults (the pattern findMatchForDaihyosenTx's own comment
// warns against) must never be observable on the original BracketMatch, even
// when the slice has spare capacity (append reuses the backing array in that
// case, which is exactly the failure mode a bare `SubResults: bm.SubResults`
// assignment would expose).
func TestDaihyosenBracketResult_SubResultsNotAliased(t *testing.T) {
	bm := &state.BracketMatch{
		ID:    "B1",
		SideA: "TeamA",
		SideB: "TeamB",
		// Build with spare capacity so a naive aliased append would reuse the
		// backing array instead of reallocating.
		SubResults: make([]state.SubMatchResult, 1, 4),
	}
	bm.SubResults[0] = state.SubMatchResult{Position: 1, Winner: "Alice"}

	result := daihyosenBracketResult(bm)
	require.Len(t, result.SubResults, 1)
	require.Equal(t, 4, cap(bm.SubResults), "sanity: spare capacity exists to reuse")

	// In-place append on the returned result, mirroring the shape of a
	// hypothetical future call site that doesn't defensively re-copy first.
	// A slice-length assertion on bm.SubResults would NOT catch an aliasing
	// bug here (its len is untouched either way; append only writes into the
	// shared backing array at an index beyond bm.SubResults's own len). Detect
	// the corruption directly by re-slicing bm.SubResults out to its full
	// capacity and inspecting the cell the append would have written into.
	result.SubResults = append(result.SubResults, state.SubMatchResult{Position: 2, Winner: "Bob"})

	assert.Len(t, result.SubResults, 2, "the returned result itself grows")
	assert.Len(t, bm.SubResults, 1, "the source BracketMatch's own length must be untouched")
	assert.Equal(t, "Alice", bm.SubResults[0].Winner)
	fullCap := bm.SubResults[:cap(bm.SubResults)]
	assert.Empty(t, fullCap[1].Winner, "the append must not have written into bm's backing array at all (would read 'Bob' if aliased)")
}

// TestFindMatchForDaihyosen_BracketNotFound verifies that a missing bracket
// match returns (nil, false, nil).
func TestFindMatchForDaihyosen_BracketNotFound(t *testing.T) {
	dir, err := os.MkdirTemp("", "find-bnot-*")
	require.NoError(t, err)
	defer os.RemoveAll(dir)

	store, err := state.NewStore(dir)
	require.NoError(t, err)
	compID := "find-bnot"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))

	match, found, err := findMatchForDaihyosen(store, compID, "no-such-bracket-match")
	require.NoError(t, err)
	assert.False(t, found)
	assert.Nil(t, match)
}

// TestCountEligibleForSides_AllEligible: with no ineligibility records, each
// side can field a representative.
func TestCountEligibleForSides_AllEligible(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	compID := "eligible-comp"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))

	a, b, err := countEligibleForSides(store, compID, "B1",
		"aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb")
	require.NoError(t, err)
	assert.Equal(t, 1, a)
	assert.Equal(t, 1, b)
}

// TestCountEligibleForSides_IsPerSide: the count answers for each side of the
// match, by the side's own id. It used to count the competition's roster as
// one number returned for both sides, so a barred side read as able whenever
// anyone else in the competition was eligible, and an unrelated barred entrant
// lowered both sides alike.
func TestCountEligibleForSides_IsPerSide(t *testing.T) {
	const (
		teamA    = "cccccccc-cccc-4ccc-cccc-cccccccccccc"
		teamB    = "dddddddd-dddd-4ddd-dddd-dddddddddddd"
		teamC    = "eeeeeeee-eeee-4eee-eeee-eeeeeeeeeeee"
		barredIn = "Pool A-1"
	)
	bar := func(t *testing.T, store *state.Store, compID, pid, matchID string) {
		t.Helper()
		require.NoError(t, store.SetCompetitorStatus(compID, domain.CompetitorStatus{
			PlayerID: pid, Eligible: false, Reason: "kiken", MatchID: matchID,
		}))
	}
	newStore := func(t *testing.T, compID string) *state.Store {
		t.Helper()
		store, err := state.NewStore(t.TempDir())
		require.NoError(t, err)
		require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))
		return store
	}

	t.Run("a side another match barred cannot field one", func(t *testing.T) {
		store := newStore(t, "per-side-a")
		bar(t, store, "per-side-a", teamA, barredIn)
		a, b, err := countEligibleForSides(store, "per-side-a", "B1", teamA, teamB)
		require.NoError(t, err)
		assert.Equal(t, 0, a, "side A's own team is barred")
		assert.Equal(t, 1, b)
	})
	t.Run("side B is judged on its own id", func(t *testing.T) {
		store := newStore(t, "per-side-b")
		bar(t, store, "per-side-b", teamB, barredIn)
		a, b, err := countEligibleForSides(store, "per-side-b", "B1", teamA, teamB)
		require.NoError(t, err)
		assert.Equal(t, 1, a)
		assert.Equal(t, 0, b, "side B's own team is barred")
	})
	t.Run("a barred entrant outside the match bars neither side", func(t *testing.T) {
		store := newStore(t, "per-side-other")
		bar(t, store, "per-side-other", teamC, barredIn)
		a, b, err := countEligibleForSides(store, "per-side-other", "B1", teamA, teamB)
		require.NoError(t, err)
		assert.Equal(t, 1, a)
		assert.Equal(t, 1, b)
	})
	t.Run("a status this match recorded does not count against it", func(t *testing.T) {
		store := newStore(t, "per-side-own")
		bar(t, store, "per-side-own", teamA, "B1")
		a, b, err := countEligibleForSides(store, "per-side-own", "B1", teamA, teamB)
		require.NoError(t, err)
		assert.Equal(t, 1, a, "the undo-path exemption engine.BarredSides owns")
		assert.Equal(t, 1, b)
	})
	t.Run("a side with no id has nothing to bar it", func(t *testing.T) {
		store := newStore(t, "per-side-noid")
		bar(t, store, "per-side-noid", teamA, barredIn)
		a, b, err := countEligibleForSides(store, "per-side-noid", "B1", "", teamB)
		require.NoError(t, err)
		assert.Equal(t, 1, a, "resolved by id only: an empty id matches no status")
		assert.Equal(t, 1, b)
	})
}

// TestDaihyosenHandler_RefusesASideItsOwnTeamCannotField: a knockout team
// match whose side A was barred by a withdrawal in another match is refused a
// representative bout with 409 insufficient_eligibility, even though other
// entrants in the competition are still eligible. The organiser's add reaches
// a scheduled 0-0 match (the tie holds at nothing each), which is how a match
// with a barred side meets this route. Before the count was per side it
// answered 200 and appended the bout.
func TestDaihyosenHandler_RefusesASideItsOwnTeamCannotField(t *testing.T) {
	const (
		teamA = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"
		teamB = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb"
		teamC = "cccccccc-cccc-4ccc-cccc-cccccccccccc"
	)
	for _, tc := range []struct {
		name     string
		barredIn string
		wantCode int
	}{
		{name: "barred by another match", barredIn: "Pool A-1", wantCode: http.StatusConflict},
		{name: "barred by this match", barredIn: "B1", wantCode: http.StatusOK},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, store, _, _, _ := setupDaihyosenTestRouter(t)
			compID := "dh-own-side"
			require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID, Kind: "team", TeamSize: 3}))
			require.NoError(t, store.SaveParticipants(compID, []domain.Player{
				{ID: teamA, Name: "TeamA", Dojo: "A"},
				{ID: teamB, Name: "TeamB", Dojo: "B"},
				{ID: teamC, Name: "TeamC", Dojo: "C"},
			}))
			require.NoError(t, store.SaveBracket(compID, &state.Bracket{
				Rounds: [][]state.BracketMatch{{{
					ID: "B1", SideA: "TeamA", SideB: "TeamB", SideAID: teamA, SideBID: teamB,
					Status: state.MatchStatusScheduled,
				}}},
			}))
			require.NoError(t, store.SetCompetitorStatus(compID, domain.CompetitorStatus{
				PlayerID: teamA, Eligible: false, Reason: "kiken", MatchID: tc.barredIn,
			}))

			req := httptest.NewRequest(http.MethodPost, "/api/competitions/"+compID+"/matches/B1/daihyosen", nil)
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			require.Equal(t, tc.wantCode, w.Code, w.Body.String())

			bracket, err := store.LoadBracket(compID)
			require.NoError(t, err)
			added := carriesDaihyosenRow(bracket.Rounds[0][0].SubResults)
			if tc.wantCode == http.StatusConflict {
				var body map[string]any
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
				assert.Equal(t, "insufficient_eligibility", body["error"])
				assert.False(t, added, "a refused add appends nothing")
				assert.Equal(t, state.MatchStatusScheduled, bracket.Rounds[0][0].Status, "a refused add writes nothing")
			} else {
				assert.True(t, added, "a match may be re-scored past its own withdrawal")
			}
		})
	}
}

// TestDaihyosenHandler_MatchNotFound verifies that a request for a
// non-existent match returns 404.
func TestDaihyosenHandler_MatchNotFound(t *testing.T) {
	r, store, _, _, _ := setupDaihyosenTestRouter(t)
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: "c1", Kind: "team", TeamSize: 3}))

	req := httptest.NewRequest(http.MethodPost,
		"/api/competitions/c1/matches/no-such-match/daihyosen", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusNotFound, w.Code)
}

// TestDaihyosenHandler_HappyPath verifies the full happy-path: a tied bracket
// match with eligible participants results in a daihyosen bout being appended
// and the response containing a subResult.
func TestDaihyosenHandler_HappyPath(t *testing.T) {
	r, store, _, _, _ := setupDaihyosenTestRouter(t)
	compID := "dh-happy"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID, Kind: "team", TeamSize: 3}))
	// Save one eligible participant (so countEligibleForSides returns > 0).
	p1ID := "11111111-1111-4111-1111-111111111111"
	require.NoError(t, store.SaveParticipants(compID, []domain.Player{
		{ID: p1ID, Name: "Alice", Dojo: "A"},
	}))
	// Bracket match with empty SubResults → IV:0-0, PW:0-0 → tied.
	require.NoError(t, store.SaveBracket(compID, &state.Bracket{
		Rounds: [][]state.BracketMatch{
			{
				{ID: "B1", SideA: "TeamA", SideB: "TeamB", Status: state.MatchStatusRunning},
			},
		},
	}))

	req := httptest.NewRequest(http.MethodPost,
		"/api/competitions/"+compID+"/matches/B1/daihyosen", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusOK, w.Code)

	var resp map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
	assert.NotNil(t, resp["subResult"])
}

// The organiser's add to a finished, tied team match reopens its result: the
// match runs again with no winner or decision of its own until the
// representative bout decides it. A recorded withdrawal is not that result;
// clearing one is its own action, so the add leaves it.
func TestDaihyosenHandler_AddToAFinishedMatchReopensItsResult(t *testing.T) {
	add := func(t *testing.T, decision string) state.BracketMatch {
		t.Helper()
		r, store, _, _, _ := setupDaihyosenTestRouter(t)
		compID := "dh-reopen"
		require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID, Kind: "team", TeamSize: 3}))
		require.NoError(t, store.SaveParticipants(compID, []domain.Player{
			{ID: "11111111-1111-4111-1111-111111111111", Name: "Alice", Dojo: "A"},
		}))
		// No bouts: IV 0-0, PW 0-0, tied, with a winner recorded on top.
		require.NoError(t, store.SaveBracket(compID, &state.Bracket{
			Rounds: [][]state.BracketMatch{{
				{ID: "B1", SideA: "TeamA", SideB: "TeamB", Status: state.MatchStatusCompleted,
					Winner: "TeamA", Decision: decision},
			}},
		}))
		w := httptest.NewRecorder()
		r.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/competitions/"+compID+"/matches/B1/daihyosen", nil))
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		bracket, err := store.LoadBracket(compID)
		require.NoError(t, err)
		return bracket.Rounds[0][0]
	}

	t.Run("a scored result is cleared", func(t *testing.T) {
		m := add(t, string(domain.DecisionFought))
		assert.Equal(t, state.MatchStatusRunning, m.Status)
		assert.Empty(t, m.Winner, "a running match has no winner")
		assert.Empty(t, m.Decision, "nor a decision")
	})

	t.Run("a withdrawal is kept", func(t *testing.T) {
		m := add(t, string(domain.DecisionKikenVoluntary))
		assert.Equal(t, state.MatchStatusRunning, m.Status)
		assert.Equal(t, "TeamA", m.Winner)
		assert.Equal(t, string(domain.DecisionKikenVoluntary), m.Decision)
	})
}

// startedAutoEngine is the real engine with one method overridden, so the
// daihyosen handler's auto-complete switch takes its AutoCompleteStarted arm
// while every other call the endpoint makes stays production code.
type startedAutoEngine struct{ *engine.Engine }

func (startedAutoEngine) MaybeAutoCompletePoolsAfterWrite(string, ...state.MatchResult) (engine.AutoCompleteOutcome, error) {
	return engine.AutoCompleteStarted, nil
}

// TestDaihyosenHandler_BroadcastsStarted: adding the rep bout leaves the match
// running, which is a recorded result, so a still-draw-ready competition is
// started by it (bc-prow). The handler must broadcast competition_started
// rather than drop the outcome on the floor, as it did before bc-prow added
// the case.
func TestDaihyosenHandler_BroadcastsStarted(t *testing.T) {
	dir, err := os.MkdirTemp("", "daihyosen-started-*")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(dir) })
	store, err := state.NewStore(dir)
	require.NoError(t, err)

	hub := &recordingBroadcaster{}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	RegisterDaihyosenHandlers(r.Group("/api"), startedAutoEngine{engine.New(store)}, store, hub, store, NewFileVerifier(store))

	compID := "dh-started"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID, Kind: "team", TeamSize: 3}))
	require.NoError(t, store.SaveParticipants(compID, []domain.Player{
		{ID: "11111111-1111-4111-1111-111111111111", Name: "Alice", Dojo: "A"},
	}))
	// Bracket match with empty SubResults → IV:0-0, PW:0-0 → tied, the
	// precondition for a daihyosen.
	require.NoError(t, store.SaveBracket(compID, &state.Bracket{
		Rounds: [][]state.BracketMatch{
			{{ID: "B1", SideA: "TeamA", SideB: "TeamB", Status: state.MatchStatusRunning}},
		},
	}))

	req := httptest.NewRequest(http.MethodPost,
		"/api/competitions/"+compID+"/matches/B1/daihyosen", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)

	assert.Contains(t, hub.events, EventCompetitionStarted,
		"expected EventCompetitionStarted to be broadcast; got %v", hub.events)
	assert.Contains(t, hub.events, EventScheduleUpdated,
		"expected EventScheduleUpdated to be broadcast; got %v", hub.events)
}

// TestRemoveDaihyosen covers the DELETE /daihyosen endpoint with four
// subtests: successful removal, 404 when no DH exists, 409 when the DH
// is already scored, and 404 when the match itself is not found.
func TestRemoveDaihyosen(t *testing.T) {
	t.Run("removes an unscored daihyosen", func(t *testing.T) {
		r, store, _, _, _ := setupDaihyosenTestRouter(t)
		compID := "rm-dh-ok"
		require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))
		// Bracket match that already has a daihyosen placeholder (Position=-1,
		// no ippons, no winner) alongside one regular sub.
		require.NoError(t, store.SaveBracket(compID, &state.Bracket{
			Rounds: [][]state.BracketMatch{
				{
					{
						ID: "B1", SideA: "TeamA", SideB: "TeamB",
						Status: state.MatchStatusRunning,
						SubResults: []state.SubMatchResult{
							{Position: 1, SideA: "Alice", SideB: "Bob", Winner: "Alice"},
							{Position: state.DaihyosenSubPosition, SideA: "RepA", SideB: "RepB", Decision: "daihyosen"},
						},
					},
				},
			},
		}))

		req := httptest.NewRequest(http.MethodDelete,
			"/api/competitions/"+compID+"/matches/B1/daihyosen", nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		assert.Equal(t, http.StatusOK, w.Code)

		var resp map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.NotNil(t, resp["result"])

		// Confirm the DH sub is gone from the persisted bracket.
		bracket, err := store.LoadBracket(compID)
		require.NoError(t, err)
		require.NotNil(t, bracket)
		match := bracket.Rounds[0][0]
		assert.Equal(t, state.MatchStatusRunning, match.Status)
		for _, sub := range match.SubResults {
			assert.NotEqual(t, -1, sub.Position, "daihyosen sub must be removed")
		}
	})

	t.Run("404 when no daihyosen", func(t *testing.T) {
		r, store, _, _, _ := setupDaihyosenTestRouter(t)
		compID := "rm-dh-nodh"
		require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))
		require.NoError(t, store.SaveBracket(compID, &state.Bracket{
			Rounds: [][]state.BracketMatch{
				{{ID: "B2", SideA: "TeamA", SideB: "TeamB", Status: state.MatchStatusRunning}},
			},
		}))

		req := httptest.NewRequest(http.MethodDelete,
			"/api/competitions/"+compID+"/matches/B2/daihyosen", nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)

		var resp map[string]string
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Equal(t, "no_daihyosen", resp["error"])
	})

	t.Run("409 when daihyosen is scored", func(t *testing.T) {
		r, store, _, _, _ := setupDaihyosenTestRouter(t)
		compID := "rm-dh-scored"
		require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))
		// DH sub has ippons recorded: treated as scored.
		require.NoError(t, store.SaveBracket(compID, &state.Bracket{
			Rounds: [][]state.BracketMatch{
				{
					{
						ID: "B3", SideA: "TeamA", SideB: "TeamB",
						Status: state.MatchStatusRunning,
						SubResults: []state.SubMatchResult{
							{Position: state.DaihyosenSubPosition, SideA: "RepA", SideB: "RepB", IpponsA: []string{"M"}, Decision: "daihyosen"},
						},
					},
				},
			},
		}))

		req := httptest.NewRequest(http.MethodDelete,
			"/api/competitions/"+compID+"/matches/B3/daihyosen", nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		assert.Equal(t, http.StatusConflict, w.Code)

		var resp map[string]string
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Equal(t, "daihyosen_scored", resp["error"])
	})

	t.Run("409 when daihyosen carries hansoku or a non-placeholder decision", func(t *testing.T) {
		// The scored-guard must treat an acted-on bout as scored even when
		// no winner/ippon is set yet: recorded hansoku penalties, or a
		// sub-Decision that is no longer the bare "daihyosen" placeholder
		// (validateSubBout does not validate sub.Decision).
		cases := []struct {
			name string
			id   string
			sub  state.SubMatchResult
		}{
			{"hansoku on side A", "rm-dh-hansokuA", state.SubMatchResult{Position: state.DaihyosenSubPosition, SideA: "RepA", SideB: "RepB", HansokuA: 1, Decision: "daihyosen"}},
			{"hansoku on side B", "rm-dh-hansokuB", state.SubMatchResult{Position: state.DaihyosenSubPosition, SideA: "RepA", SideB: "RepB", HansokuB: 1, Decision: "daihyosen"}},
			{"withdrawal decision, no winner", "rm-dh-withdrawal", state.SubMatchResult{Position: state.DaihyosenSubPosition, SideA: "RepA", SideB: "RepB", Decision: "kiken-voluntary"}},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				r, store, _, _, _ := setupDaihyosenTestRouter(t)
				compID := tc.id
				require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))
				require.NoError(t, store.SaveBracket(compID, &state.Bracket{
					Rounds: [][]state.BracketMatch{
						{{ID: "B4", SideA: "TeamA", SideB: "TeamB", Status: state.MatchStatusRunning,
							SubResults: []state.SubMatchResult{tc.sub}}},
					},
				}))

				req := httptest.NewRequest(http.MethodDelete,
					"/api/competitions/"+compID+"/matches/B4/daihyosen", nil)
				w := httptest.NewRecorder()
				r.ServeHTTP(w, req)
				assert.Equal(t, http.StatusConflict, w.Code)
				var resp map[string]string
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
				assert.Equal(t, "daihyosen_scored", resp["error"])
			})
		}
	})

	t.Run("404 when match not found", func(t *testing.T) {
		r, store, _, _, _ := setupDaihyosenTestRouter(t)
		compID := "rm-dh-nomatch"
		require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))

		req := httptest.NewRequest(http.MethodDelete,
			"/api/competitions/"+compID+"/matches/no-such-match/daihyosen", nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		assert.Equal(t, http.StatusNotFound, w.Code)

		var resp map[string]string
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
		assert.Equal(t, "match not found", resp["error"])
	})
}

// TestDaihyosenHandler_PoolMatchReturnsError verifies that a pool-stage
// match returns 400 with "pool_match" because daihyosen is knockout-only.
func TestDaihyosenHandler_PoolMatchReturnsError(t *testing.T) {
	r, store, _, _, _ := setupDaihyosenTestRouter(t)
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: "c1", Kind: "team", TeamSize: 3}))
	require.NoError(t, store.SavePoolMatches("c1", []state.MatchResult{
		{ID: "Pool A-0", SideA: "TeamA", SideB: "TeamB"},
	}))

	req := httptest.NewRequest(http.MethodPost,
		"/api/competitions/c1/matches/Pool%20A-0/daihyosen", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusBadRequest, w.Code)

	var resp map[string]string
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
	assert.Equal(t, "pool_match", resp["error"])
}

// TestRemoveDaihyosen_PoolMatchWithStaleWinnerIDSucceeds is the round-2 Opus
// review's finding 3: DELETE /daihyosen's `u := *match` inherits the stored
// match's WinnerID/WinnerSide verbatim. POST can never reach a POOL match
// (AddDaihyosen rejects any "Pool "-prefixed id with ErrPoolMatch before its
// own `u := *match`), but DELETE has no such gate:
// findMatchForDaihyosenTx dispatches purely on ID shape, so a
// legacy/hand-edited POOL match row that has picked up an unscored
// Position=-1 placeholder sub (this handler's normal removal target) CAN
// carry real SideAID/SideBID plus a stale match-level WinnerID left over from
// an unrelated prior result. Before the fix, that stale WinnerID failed
// backfillMatchIdentity's forward-write validation (bc-idfx finding 10) and
// the write was rejected -- surfacing as an opaque 500 with no
// ValidationError branch to catch it, for a fault that is the STORED DATA's,
// not the operator's daihyosen-removal action. The fix clears WinnerID/
// WinnerSide alongside Winner, so the write succeeds; the ValidationError->400
// branch is defense-in-depth this test does not need to explicitly trigger
// (nothing wrong reaches it once the fields are cleared).
func TestRemoveDaihyosen_PoolMatchWithStaleWinnerIDSucceeds(t *testing.T) {
	r, store, _, _, _ := setupDaihyosenTestRouter(t)
	compID := "rm-dh-stale-winnerid"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID}))
	require.NoError(t, store.SavePoolMatches(compID, []state.MatchResult{
		{
			ID: "Pool A-0", SideA: "TeamA", SideAID: "id-team-a", SideB: "TeamB", SideBID: "id-team-b",
			Status: state.MatchStatusRunning,
			// Stale match-level WinnerID from an unrelated prior result --
			// matches neither SideAID nor SideBID.
			WinnerID: "id-from-a-different-match",
			SubResults: []state.SubMatchResult{
				{Position: 1, SideA: "Alice", SideB: "Bob", Winner: "Alice"},
				{Position: state.DaihyosenSubPosition, SideA: "RepA", SideB: "RepB", Decision: "daihyosen"},
			},
		},
	}))

	req := httptest.NewRequest(http.MethodDelete,
		"/api/competitions/"+compID+"/matches/Pool%20A-0/daihyosen", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())

	matches, err := store.LoadPoolMatches(compID)
	require.NoError(t, err)
	require.Len(t, matches, 1)
	m := matches[0]
	assert.Empty(t, m.WinnerID, "the stale inherited WinnerID must be cleared, not merely tolerated")
	for _, sub := range m.SubResults {
		assert.NotEqual(t, state.DaihyosenSubPosition, sub.Position, "daihyosen sub must be removed")
	}
}

// TestRemoveDaihyosen_RunningWriteReadsNoStandings: DELETE .../daihyosen
// writes through RecordMatchResultWithIneligibilityTx with the match back to
// RUNNING. When the parent is a POOL match under a MIXED competition
// (reachable only via a legacy/hand-edited row carrying a Position=-1 sub,
// since AddDaihyosen rejects a pool id), that write used to run the old
// qualifier guard's standings read, so a corrupt overrides.json refused it
// (bc-pnum gap 3 mapped that to 422). A running write leaves its pool
// incomplete and so can move no qualifier: the requalification check skips
// it before reading anything, and the removal lands whatever state
// overrides.json is in. The 422 mapping stays for every write that does read
// standings.
func TestRemoveDaihyosen_RunningWriteReadsNoStandings(t *testing.T) {
	r, store, _, _, dir := setupDaihyosenTestRouter(t)
	compID := "corrupt-ov-rm-daihyosen"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: compID, Format: state.CompFormatMixed, PoolWinners: 2, TeamSize: 3,
	}))
	require.NoError(t, store.SavePoolMatches(compID, []state.MatchResult{
		{
			ID: "Pool A-0", SideA: "TeamA", SideB: "TeamB",
			Status: state.MatchStatusRunning,
			SubResults: []state.SubMatchResult{
				{Position: state.DaihyosenSubPosition, SideA: "RepA", SideB: "RepB", Decision: "daihyosen"},
			},
		},
	}))

	seatUnresolvedPoolAKnockout(t, store, compID)

	overridesPath := filepath.Join(dir, "competitions", compID, "overrides.json")
	require.NoError(t, os.WriteFile(overridesPath, []byte("{not valid json"), 0o600))

	req := httptest.NewRequest(http.MethodDelete,
		"/api/competitions/"+compID+"/matches/Pool%20A-0/daihyosen", nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())

	matches, err := store.LoadPoolMatches(compID)
	require.NoError(t, err)
	require.Len(t, matches, 1)
	assert.Empty(t, matches[0].SubResults, "the daihyosen row is removed")
	assert.Equal(t, state.MatchStatusRunning, matches[0].Status)
}

// daihyosenStampRouter mounts both daihyosen endpoints over a fresh store with
// a broadcaster that records what went out, and seeds a running knockout
// encounter B1 last written at storedAt. withRow gives it an unscored
// representative bout (what a remove acts on); without one it is tied at 0-0
// (what an add acts on).
func daihyosenStampRouter(t *testing.T, compID string, storedAt int64, withRow bool) (*gin.Engine, *state.Store, *recordingBroadcaster) {
	t.Helper()
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	hub := &recordingBroadcaster{}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	RegisterDaihyosenHandlers(r.Group("/api"), engine.New(store), store, hub, store, NewFileVerifier(store))

	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID, Kind: "team", TeamSize: 3}))
	require.NoError(t, store.SaveParticipants(compID, []domain.Player{
		{ID: "11111111-1111-4111-1111-111111111111", Name: "Alice", Dojo: "A"},
	}))
	bm := state.BracketMatch{ID: "B1", SideA: "TeamA", SideB: "TeamB", Status: state.MatchStatusRunning, ModifiedAt: storedAt}
	if withRow {
		bm.SubResults = []state.SubMatchResult{{Position: state.DaihyosenSubPosition, Decision: "daihyosen"}}
	}
	require.NoError(t, store.SaveBracket(compID, &state.Bracket{Rounds: [][]state.BracketMatch{{bm}}}))
	return r, store, hub
}

// sendDaihyosen sends an add (POST) or a remove (DELETE) for B1 stamped at
// modifiedAt, the body the SPA sends.
func sendDaihyosen(t *testing.T, r *gin.Engine, method, compID string, modifiedAt int64) (int, map[string]any) {
	t.Helper()
	payload, err := json.Marshal(map[string]int64{"modifiedAt": modifiedAt})
	require.NoError(t, err)
	req := httptest.NewRequest(method, "/api/competitions/"+compID+"/matches/B1/daihyosen", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	var body map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body), "body: %s", w.Body.String())
	return w.Code, body
}

func storedB1(t *testing.T, store *state.Store, compID string) state.BracketMatch {
	t.Helper()
	b, err := store.LoadBracket(compID)
	require.NoError(t, err)
	require.NotNil(t, b)
	return b.Rounds[0][0]
}

func carriesDaihyosenRow(subs []state.SubMatchResult) bool {
	return state.DaihyosenSubIndex(subs) >= 0
}

// TestDaihyosenWrites_CompeteOnTimestamps: the add and the remove carry the
// client's stamp (bc-dhas) and are judged exactly as /decision is. A write
// that applies moves the stored stamp to its own, so a copy of the match read
// before it is older than the one it returns; one older than the stored
// result, or stamped past the skew margin, is refused with 200
// {"applied": false} and leaves nothing behind: no row change, no stamp, no
// broadcast.
func TestDaihyosenWrites_CompeteOnTimestamps(t *testing.T) {
	for _, tc := range []struct {
		name    string
		method  string
		withRow bool
	}{
		{"add", http.MethodPost, false},
		{"remove", http.MethodDelete, true},
	} {
		t.Run(tc.name+" applies and moves the stored stamp", func(t *testing.T) {
			compID := "dh-stamp-applied-" + tc.name
			now := time.Now().UnixMilli()
			r, store, hub := daihyosenStampRouter(t, compID, now-60_000, tc.withRow)

			code, body := sendDaihyosen(t, r, tc.method, compID, now)
			require.Equal(t, http.StatusOK, code, "%v", body)
			assert.NotContains(t, body, "applied")
			result, ok := body["result"].(map[string]any)
			require.True(t, ok, "%v", body)
			assert.EqualValues(t, now, result["modifiedAt"], "the returned match carries the write's stamp")

			bm := storedB1(t, store, compID)
			assert.EqualValues(t, now, bm.ModifiedAt, "the stored stamp moved to the write's")
			assert.Equal(t, !tc.withRow, carriesDaihyosenRow(bm.SubResults), "the write landed")
			assert.Contains(t, hub.events, EventMatchUpdated)
		})

		t.Run(tc.name+" older than the stored result is superseded", func(t *testing.T) {
			compID := "dh-stamp-superseded-" + tc.name
			storedAt := time.Now().UnixMilli()
			r, store, hub := daihyosenStampRouter(t, compID, storedAt, tc.withRow)

			code, body := sendDaihyosen(t, r, tc.method, compID, storedAt-60_000)
			require.Equal(t, http.StatusOK, code, "a refusal is never a 4xx/5xx; %v", body)
			assert.Equal(t, false, body["applied"])
			assert.Equal(t, "superseded", body["reason"])
			// bc-mrgc: the answer names what was held, and the write is kept
			// in the match's history: the transaction commits its entry.
			assert.Contains(t, body["heldGroups"], state.BoutGroup(state.DaihyosenSubPosition), "%v", body)
			history, err := store.LoadMatchHistory(compID, "B1")
			require.NoError(t, err)
			require.Len(t, history, 1, "the held write's one footprint")
			assert.Equal(t, state.HistoryOutcomeHeld, history[0].Outcomes[state.BoutGroup(state.DaihyosenSubPosition)])

			bm := storedB1(t, store, compID)
			assert.EqualValues(t, storedAt, bm.ModifiedAt, "the stored stamp stands")
			assert.Equal(t, tc.withRow, carriesDaihyosenRow(bm.SubResults), "nothing was written")
			assert.Empty(t, hub.events, "a refused write is broadcast to nobody")

			// The answer carries the match as stored, so the device shows it
			// with the note (FR5).
			match, ok := body["match"].(map[string]any)
			require.True(t, ok, "the superseded answer carries the stored match: %v", body)
			assert.Equal(t, "B1", match["id"])
			assert.EqualValues(t, storedAt, match["modifiedAt"], "the stored match, not the write")
			assert.Equal(t, string(state.MatchStatusRunning), match["status"])
			subs, _ := match["subResults"].([]any)
			assert.Equal(t, tc.withRow, len(subs) > 0, "the stored rows, not the write's")
		})

		t.Run(tc.name+" stamped past the skew margin is refused", func(t *testing.T) {
			compID := "dh-stamp-skew-" + tc.name
			storedAt := time.Now().UnixMilli() - 60_000
			r, store, hub := daihyosenStampRouter(t, compID, storedAt, tc.withRow)

			code, body := sendDaihyosen(t, r, tc.method, compID, time.Now().UnixMilli()+10_000)
			require.Equal(t, http.StatusOK, code, "%v", body)
			assert.Equal(t, false, body["applied"])
			assert.Equal(t, "clock_skew", body["reason"])

			bm := storedB1(t, store, compID)
			assert.EqualValues(t, storedAt, bm.ModifiedAt, "the stored stamp stands")
			assert.Equal(t, tc.withRow, carriesDaihyosenRow(bm.SubResults), "nothing was written")
			assert.Empty(t, hub.events, "a refused write is broadcast to nobody")
		})
	}
}

// TestDaihyosenAdd_RefusesASecondRepresentativeBout: an encounter has one
// representative bout. The tie the add checks counts none, so a second add
// used to pass it and sit beside the first (bc-dhas); two devices adding at
// once reach this as well as a crafted request.
func TestDaihyosenAdd_RefusesASecondRepresentativeBout(t *testing.T) {
	compID := "dh-second-add"
	storedAt := time.Now().UnixMilli() - 60_000
	r, store, hub := daihyosenStampRouter(t, compID, storedAt, true)

	code, body := sendDaihyosen(t, r, http.MethodPost, compID, storedAt+1_000)
	require.Equal(t, http.StatusConflict, code, "%v", body)
	assert.Equal(t, "daihyosen_exists", body["error"])

	bm := storedB1(t, store, compID)
	rows := 0
	for _, s := range bm.SubResults {
		if s.Position == state.DaihyosenSubPosition {
			rows++
		}
	}
	assert.Equal(t, 1, rows, "the first row stays the only one")
	assert.EqualValues(t, storedAt, bm.ModifiedAt, "nothing was written")
	assert.Empty(t, hub.events, "a refused add is broadcast to nobody")
}

// TestDaihyosenRowAsTheAddReturnsItSurvivesAScoreWrite: when the team editor
// unmounts with an edit owed while an add is out, the owed write is sent once
// the add lands, carrying the representative-bout row exactly as the add
// returned it (adoptServerSubs, admin_scoring_team_writes.jsx). PUT /score must
// accept that row as it stands and keep it.
func TestDaihyosenRowAsTheAddReturnsItSurvivesAScoreWrite(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	eng := engine.New(store)
	hub := NewHub()
	gin.SetMode(gin.TestMode)
	r := gin.New()
	api := r.Group("/api")
	RegisterDaihyosenHandlers(api, eng, store, hub, store, NewFileVerifier(store))
	RegisterMatchHandlers(api, eng, store, store, hub, NewFileVerifier(store), store)

	compID := "dh-owed-write"
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Courts: []string{"A"}}))
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: compID, Format: state.CompFormatKnockout, TeamSize: 3, TeamMatchType: state.TeamMatchTypeFixed,
	}))
	require.NoError(t, store.SaveParticipants(compID, []domain.Player{
		{ID: "11111111-1111-4111-1111-111111111111", Name: "TeamA", Dojo: "A"},
		{ID: "22222222-2222-4222-2222-222222222222", Name: "TeamB", Dojo: "B"},
	}))
	addedAt := time.Now().UnixMilli()
	require.NoError(t, store.SaveBracket(compID, &state.Bracket{Rounds: [][]state.BracketMatch{{{
		ID: "B1", SideA: "TeamA", SideB: "TeamB", Status: state.MatchStatusRunning, ModifiedAt: addedAt - 60_000,
	}}}}))

	code, added := sendDaihyosen(t, r, http.MethodPost, compID, addedAt)
	require.Equal(t, http.StatusOK, code, "%v", added)
	result, ok := added["result"].(map[string]any)
	require.True(t, ok, "%v", added)
	subs, ok := result["subResults"].([]any)
	require.True(t, ok, "%v", result)
	var row map[string]any
	for _, s := range subs {
		if m, ok := s.(map[string]any); ok && m["position"] == float64(state.DaihyosenSubPosition) {
			row = m
		}
	}
	require.NotNil(t, row, "the add returned its row: %v", subs)

	// The owed edit: a point struck on bout 1 while the add was out, stamped
	// at the tap, which came after the add was sent.
	w := putScore(t, r, compID, "B1", map[string]any{
		"sideA": "TeamA", "sideB": "TeamB", "status": "running", "modifiedAt": addedAt + 500,
		"subResults": []any{
			map[string]any{"position": 1, "sideA": "", "sideB": "", "ipponsA": []string{"M"}, "ipponsB": []string{}, "winner": "TeamA", "decision": ""},
			row,
		},
	})
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.NotContains(t, w.Body.String(), `"applied":false`)

	bm := storedB1(t, store, compID)
	assert.True(t, carriesDaihyosenRow(bm.SubResults), "the row the add returned is kept: %+v", bm.SubResults)
	var bout1 *state.SubMatchResult
	for i := range bm.SubResults {
		if bm.SubResults[i].Position == 1 {
			bout1 = &bm.SubResults[i]
		}
	}
	require.NotNil(t, bout1, "%+v", bm.SubResults)
	assert.Equal(t, []string{"M"}, bout1.IpponsA, "and so is the owed edit")
	assert.EqualValues(t, addedAt+500, bm.ModifiedAt)
}
