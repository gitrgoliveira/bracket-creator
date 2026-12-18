package mobileapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func getDraftKnockout(t *testing.T, r http.Handler, query, password string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/schedule/draft-knockout?"+query, nil)
	if password != "" {
		req.Header.Set("X-Tournament-Password", password)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func decodeDraftKnockout(t *testing.T, w *httptest.ResponseRecorder) engine.DraftKnockout {
	t.Helper()
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var resp engine.DraftKnockout
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &resp))
	require.Len(t, resp.Choices, 3)
	return resp
}

// TestDraftKnockoutRoute_Answers: 34 people in pools of at least three, one
// through from each, on the tournament's two shiaijo.
func TestDraftKnockoutRoute_Answers(t *testing.T) {
	r := setupDraftEstimateRouter(t)
	got := decodeDraftKnockout(t, getDraftKnockout(t, r, "participants=34&poolSize=3&poolSizeMode=min&poolWinners=1&roundRobin=true", "main-pw"))
	assert.Equal(t, 34, got.Participants)
	standard, larger, fit := got.Choices[0], got.Choices[1], got.Choices[2]
	assert.Equal(t, []engine.DraftKnockoutPools{{Size: 3, Pools: 10}, {Size: 4, Pools: 1}}, standard.PoolSizes)
	assert.Equal(t, []int{11}, standard.Qualifiers)
	assert.Equal(t, 5, standard.Byes)
	assert.Equal(t, 36, standard.PoolFights)
	assert.Equal(t, []int{11, 1}, larger.Qualifiers)
	assert.Equal(t, 4, larger.Byes)
	assert.Equal(t, 0, fit.Byes)
	assert.Len(t, fit.Places, 16)
	assert.Equal(t, engine.DraftKnockoutPlace{Label: "Pool A-1st", Pool: "A", Rank: 1}, fit.Places[0])
}

// TestDraftKnockoutRoute_ReadsEverySetting: each setting the form sends changes
// the answer.
func TestDraftKnockoutRoute_ReadsEverySetting(t *testing.T) {
	r := setupDraftEstimateRouter(t)
	const base = "participants=38&poolSize=4&poolSizeMode=min&poolWinners=1&roundRobin=true"
	plain := decodeDraftKnockout(t, getDraftKnockout(t, r, base, "main-pw"))
	require.True(t, plain.Choices[0].ThirdPlaceMatch == false, "two 3rd places unless the setting says one")
	for _, query := range []string{
		"participants=40&poolSize=4&poolSizeMode=min&poolWinners=1&roundRobin=true",
		"participants=38&poolSize=3&poolSizeMode=min&poolWinners=1&roundRobin=true",
		"participants=38&poolSize=4&poolSizeMode=max&poolWinners=1&roundRobin=true",
		"participants=38&poolSize=4&poolSizeMode=min&poolWinners=2&roundRobin=true",
		"participants=38&poolSize=4&poolSizeMode=min&poolWinners=1&roundRobin=false",
		base + "&twoThirdPlaces=false",
		base + "&naginata=true",
		base + "&courts=A",
		base + "&seeds=1,2,3,4",
	} {
		assert.NotEqual(t, plain, decodeDraftKnockout(t, getDraftKnockout(t, r, query, "main-pw")), query)
	}
	teams := decodeDraftKnockout(t, getDraftKnockout(t, r, "participants=3&poolSize=3&poolWinners=1&kind=team&teamSize=5", "main-pw"))
	assert.Contains(t, teams.Choices[0].Reason, "3 teams")
}

func TestDraftKnockoutRoute_Refusals(t *testing.T) {
	r := setupDraftEstimateRouter(t)
	for query, want := range map[string]string{
		"poolSize=3":                               "participants is required",
		"participants=0":                           "participants must be between 1 and 1024",
		"participants=1025":                        "participants must be between 1 and 1024",
		"participants=10&poolSize=three":           "poolSize must be an integer",
		"participants=10&roundRobin=perhaps":       "roundRobin must be a boolean",
		"participants=10&courts=E":                 "courts: shiaijo E is not in this tournament (it has A, B)",
		"participants=10&courts=A,A":               "courts lists shiaijo A twice",
		"participants=10&courts=A,":                "courts lists a shiaijo with no letter",
		"participants=10&seeds=1,two":              "seeds must be whole numbers from 1 to 1024 with commas between them",
		"participants=10&seeds=1,1":                "Seeds must be different whole numbers from 1.",
		"participants=2&seeds=1,2,3":               "There are more seeds than participants.",
		"participants=10&poolSizeMode=about":       "poolSizeMode",
		"participants=10&poolSize=3&poolWinners=5": "",
	} {
		w := getDraftKnockout(t, r, query, "main-pw")
		assert.Contains(t, draftErrorSentence(t, w), want, query)
	}
}

func TestDraftKnockoutRoute_RequiresThePassword(t *testing.T) {
	r := setupDraftEstimateRouter(t)
	assert.Equal(t, http.StatusUnauthorized, getDraftKnockout(t, r, "participants=8", "").Code)
	assert.Equal(t, http.StatusUnauthorized, getDraftKnockout(t, r, "participants=8", "wrong").Code)
}

func TestDraftKnockoutRoute_CourtsAreLetters(t *testing.T) {
	r := setupDraftEstimateRouterWith(t, state.Tournament{Courts: []string{"A", "B", "C"}})

	w := getDraftKnockout(t, r, "participants=10&courts=A,B,C", "main-pw")
	assert.Contains(t, draftErrorSentence(t, w), "power of two")

	decodeDraftKnockout(t, getDraftKnockout(t, r, "participants=10&courts=A,B", "main-pw"))
}
