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
