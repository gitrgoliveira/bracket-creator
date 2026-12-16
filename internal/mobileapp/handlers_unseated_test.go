package mobileapp

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// shortKnockout draws 49 entrants in pools of at least 3 on one shiaijo, then
// puts in place the bracket.json release 2.8.0 saved for them, which leaves the
// winners of pools H to P out.
func shortKnockout(t *testing.T, mutate func(*state.Competition)) (*gin.Engine, *state.Store, *Hub) {
	t.Helper()
	r, store, eng, hub, dir := setupTestRouter(t)
	comp := &state.Competition{
		ID: "short", Name: "Short", Kind: "individual", Format: state.CompFormatMixed, PoolSize: 3, PoolSizeMode: "min",
		PoolWinners: 1, ExtraQualifiers: state.ExtraQualifiersLargerPools, Courts: []string{"A"}, StartTime: "09:00", Status: state.CompStatusSetup,
	}
	if mutate != nil {
		mutate(comp)
	}
	require.NoError(t, store.SaveCompetition(comp))
	players := make([]domain.Player, 49)
	for i := range players {
		players[i] = domain.Player{Name: fmt.Sprintf("P%02d", i+1), Dojo: fmt.Sprintf("Dojo %02d", i+1)}
	}
	require.NoError(t, store.SaveParticipants("short", players))
	require.NoError(t, eng.GenerateDraw("short"))
	raw, err := os.ReadFile("../engine/testdata/bracket_v2_8_0_nine_winners_missing.json")
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "competitions", "short", "bracket.json"), raw, 0o600))
	return r, store, hub
}

func knockoutRequest(r *gin.Engine, method, compID, route string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req, _ := http.NewRequest(method, "/api/competitions/"+compID+"/knockout/"+route, nil)
	r.ServeHTTP(w, req)
	return w
}

// sentEvents drains what the hub has already fanned out to ch.
func sentEvents(ch chan historyEntry) []EventType {
	var out []EventType
	for {
		select {
		case e := <-ch:
			out = append(out, e.typ)
		default:
			return out
		}
	}
}

func TestUnseated_NamesWhoIsMissingAndRebuilds(t *testing.T) {
	r, store, hub := shortKnockout(t, func(c *state.Competition) { c.Kind, c.TeamSize = "team", 3 })
	ch := hub.Subscribe()
	defer hub.Unsubscribe(ch)

	w := knockoutRequest(r, http.MethodGet, "short", "unseated")
	require.Equal(t, http.StatusOK, w.Code)
	var report engine.UnseatedReport
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &report))
	require.Len(t, report.Missing, 9)
	assert.Equal(t, engine.UnseatedPlace{Pool: "Pool H", Rank: 1, Place: "1st"}, report.Missing[0])
	assert.True(t, report.CanRebuild)

	w = knockoutRequest(r, http.MethodPost, "short", "rebuild")
	require.Equalf(t, http.StatusOK, w.Code, "%s", w.Body)
	var rebuilt struct {
		KeptAs string `json:"keptAs"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &rebuilt))
	assert.Contains(t, rebuilt.KeptAs, "bracket.json.replaced-")
	assert.Equal(t, []EventType{EventDrawGenerated}, sentEvents(ch), "no lineup was saved, so none moved")
	comp, err := store.LoadCompetition("short")
	require.NoError(t, err)
	assert.Equal(t, state.CompStatusDrawReady, comp.Status)
	assert.True(t, comp.DrawHidden, "a draw the public does not see yet stays hidden")

	w = knockoutRequest(r, http.MethodGet, "short", "unseated")
	assert.JSONEq(t, `{"missing":[],"canRebuild":false}`, w.Body.String())
	w = knockoutRequest(r, http.MethodPost, "short", "rebuild")
	code, _ := refusalCode(t, w)
	assert.Equal(t, http.StatusConflict, w.Code)
	assert.Equal(t, nobodyUnseatedCode, code)
	assert.Empty(t, sentEvents(ch), "a refusal tells nobody")
}

func TestUnseated_ALineupThatMovedIsAnnounced(t *testing.T) {
	r, store, hub := shortKnockout(t, func(c *state.Competition) { c.Kind, c.TeamSize = "team", 3 })
	pools, err := store.LoadPools("short")
	require.NoError(t, err)
	team := pools[5].Players[0]
	// Pool F is decided in the old knockout, and its winner named a lineup there.
	require.NoError(t, store.UpdateBracket("short", func(b *state.Bracket) error {
		m := &b.Rounds[0][3]
		m.SideA, m.SideAID = team.Name, team.ID
		return nil
	}))
	matches, err := store.LoadPoolMatches("short")
	require.NoError(t, err)
	for i := range matches {
		m := &matches[i]
		if m.SideAID == team.ID || m.SideBID == team.ID {
			m.Status, m.Winner, m.WinnerID = state.MatchStatusCompleted, team.Name, team.ID
		} else if pool, _ := engine.PoolNameFromMatchID(m.ID); pool == "Pool F" {
			m.Status, m.Winner, m.WinnerID = state.MatchStatusCompleted, m.SideA, m.SideAID
		}
	}
	require.NoError(t, store.SavePoolMatches("short", matches))
	require.NoError(t, store.SetTeamLineup("short", domain.TeamLineup{
		TeamID: team.ID, MatchID: "m-r1-3", Positions: map[domain.Position]string{domain.PositionNumbered(1): "Aiko"},
	}, 3))
	ch := hub.Subscribe()
	defer hub.Unsubscribe(ch)

	w := knockoutRequest(r, http.MethodPost, "short", "rebuild")
	require.Equalf(t, http.StatusOK, w.Code, "%s", w.Body)
	assert.Equal(t, []EventType{EventDrawGenerated, EventLineupUpdated}, sentEvents(ch))
}

func TestUnseated_Refusals(t *testing.T) {
	r, store, _ := shortKnockout(t, nil)
	require.NoError(t, store.UpdateBracket("short", func(b *state.Bracket) error {
		b.Rounds[0][0].Status = state.MatchStatusRunning
		return nil
	}))
	w := knockoutRequest(r, http.MethodPost, "short", "rebuild")
	code, message := refusalCode(t, w)
	assert.Equal(t, http.StatusConflict, w.Code)
	assert.Equal(t, knockoutFoughtCode, code)
	assert.Equal(t, knockoutFoughtMessage, message)

	for _, tc := range []struct{ method, route string }{{http.MethodGet, "unseated"}, {http.MethodPost, "rebuild"}} {
		assert.Equal(t, http.StatusNotFound, knockoutRequest(r, tc.method, "nowhere", tc.route).Code, tc.route)
		assert.Equal(t, http.StatusBadRequest, knockoutRequest(r, tc.method, "bad.id", tc.route).Code, tc.route)
	}
}

// unseatedCount reads a competition's `unseated` count off the three viewer
// reads the organiser's screens load, and checks that they agree: nil when none
// carries it.
func unseatedCount(t *testing.T, r *gin.Engine, store *state.Store, compID, password string) *engine.UnseatedSummary {
	t.Helper()
	type item struct {
		Config   struct{ ID string }
		Unseated *engine.UnseatedSummary
	}
	read := func(path string, into any) {
		w := httptest.NewRecorder()
		req, _ := http.NewRequest(http.MethodGet, "/api/viewer"+path, nil)
		if password != "" {
			req.Header.Set("X-Tournament-Password", password)
		}
		r.ServeHTTP(w, req)
		require.Equalf(t, http.StatusOK, w.Code, "%s: %s", path, w.Body)
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), into))
	}
	var list []item
	read("/competitions", &list)
	var detail item
	read("/competitions/"+compID, &detail)
	for _, c := range list {
		if c.Config.ID == compID {
			assert.Equal(t, c.Unseated, detail.Unseated, "the list and the competition page agree")
		}
	}
	// The public reads a hidden draft's competition as one in setup, which the
	// court feed leaves out.
	var court struct{ Competitions []item }
	read("/court/A/matches", &court)
	for _, c := range court.Competitions {
		if c.Config.ID == compID {
			assert.Equal(t, detail.Unseated, c.Unseated, "the court's feed agrees")
		}
	}
	var home *engine.UnseatedSummary
	var window struct{ Competitions []item }
	read("/window", &window)
	for _, c := range window.Competitions {
		if c.Config.ID == compID {
			home = c.Unseated
		}
	}
	tour, err := store.LoadTournament()
	require.NoError(t, err)
	if tour.IsSelfRun() {
		assert.Equal(t, detail.Unseated, home, "a participant opens the score sheet from the public home too")
	} else {
		assert.Nil(t, home, "an officiated tournament's public home is never told")
	}
	return detail.Unseated
}

func TestUnseated_TheOrganisersReadsCountWhoIsMissing(t *testing.T) {
	r, store, _ := shortKnockout(t, nil)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "test-pass", Courts: []string{"A"}}))

	assert.Equal(t, &engine.UnseatedSummary{Count: 9, Winners: true, CanRebuild: true}, unseatedCount(t, r, store, "short", "test-pass"))
	assert.Nil(t, unseatedCount(t, r, store, "short", ""), "the public is told nothing")
	// Published, so the public reads the draw itself, and still no count.
	comp, err := store.LoadCompetition("short")
	require.NoError(t, err)
	comp.Status, comp.DrawHidden = state.CompStatusPools, false
	require.NoError(t, store.SaveCompetition(comp))
	assert.Nil(t, unseatedCount(t, r, store, "short", ""))

	require.NoError(t, store.UpdateBracket("short", func(b *state.Bracket) error {
		b.Rounds[0][0].Status = state.MatchStatusRunning
		return nil
	}))
	assert.Equal(t, &engine.UnseatedSummary{Count: 9, Winners: true}, unseatedCount(t, r, store, "short", "test-pass"),
		"a knockout under way can no longer be rebuilt")
}

// A self-run tournament answers every caller alike, so the count rides on every
// read there, the public home included: its participants start the matches.
func TestUnseated_ASelfRunTournamentCountsForEveryCaller(t *testing.T) {
	r, store, _ := shortKnockout(t, nil)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "test-pass", Courts: []string{"A"}, Mode: state.TournamentModeSelfRun}))
	want := &engine.UnseatedSummary{Count: 9, Winners: true, CanRebuild: true}
	assert.Equal(t, want, unseatedCount(t, r, store, "short", "test-pass"))
	assert.Equal(t, want, unseatedCount(t, r, store, "short", ""))
}

func TestUnseated_AKnockoutThatHoldsEveryoneCountsNobody(t *testing.T) {
	r, store, _ := shortKnockout(t, nil)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "test-pass", Courts: []string{"A"}}))
	require.Equal(t, http.StatusOK, knockoutRequest(r, http.MethodPost, "short", "rebuild").Code)
	assert.Nil(t, unseatedCount(t, r, store, "short", "test-pass"))
}
