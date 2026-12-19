package mobileapp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

func pauseTestRouter(t *testing.T, dir string) *gin.Engine {
	t.Helper()
	store, err := state.NewStore(dir)
	require.NoError(t, err)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	hub := NewHub()
	t.Cleanup(hub.Close)
	RegisterTournamentHandlers(r.Group("/api"), store, hub, NewFileVerifier(store), store)
	return r
}

func getTournamentJSON(t *testing.T, r *gin.Engine) state.Tournament {
	t.Helper()
	w := httptest.NewRecorder()
	req, _ := http.NewRequest("GET", "/api/tournament", nil)
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)
	var tour state.Tournament
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &tour))
	return tour
}

// putTournamentJSON saves tour as a save made from the settings stored now: it
// carries the tournamentVersion the admin GET answers, so a pause refusal is
// judged rather than the save being refused as made from an older copy.
func putTournamentJSON(t *testing.T, r *gin.Engine, tour state.Tournament) *httptest.ResponseRecorder {
	t.Helper()
	g := httptest.NewRecorder()
	greq, _ := http.NewRequest("GET", "/api/tournament", nil)
	r.ServeHTTP(g, greq)
	require.Equal(t, http.StatusOK, g.Code)
	var current struct {
		TournamentVersion string `json:"tournamentVersion"`
	}
	require.NoError(t, json.Unmarshal(g.Body.Bytes(), &current))
	require.NotEmpty(t, current.TournamentVersion)
	raw, err := json.Marshal(tour)
	require.NoError(t, err)
	var m map[string]any
	require.NoError(t, json.Unmarshal(raw, &m))
	m["tournamentVersion"] = current.TournamentVersion
	body, err := json.Marshal(m)
	require.NoError(t, err)
	w := httptest.NewRecorder()
	req, _ := http.NewRequest("PUT", "/api/tournament", bytes.NewBuffer(body))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	return w
}

// A legacy length v2.3 stored that cannot be read shows as a pause with no
// length; a save that leaves it as it is goes through, the schedule skips it,
// and once the organiser gives it a length it is an ordinary pause, made once.
func TestTournamentPUT_UnreadableLegacyLengthIsAPauseToFix(t *testing.T) {
	dir := t.TempDir()
	tournPath := filepath.Join(dir, "tournament.md")
	require.NoError(t, os.WriteFile(tournPath, []byte(`---
name: Legacy Tourn
venue: Hall
date: 01-01-2026
password: secret
courts:
  - A
opening_block: 45 min
lunch_block: 1h 30m
---
`), 0o600))

	r := pauseTestRouter(t, dir)
	tour := getTournamentJSON(t, r)
	require.Equal(t, []state.Pause{
		{Name: "Opening ceremony (45 min)"},
		{Name: "Lunch (1h 30m)", Start: "12:00"},
	}, tour.Pauses)

	// An unrelated save is accepted and keeps both pauses as they were.
	tour.Venue = "Other hall"
	w := putTournamentJSON(t, r, tour)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, tour.Pauses, getTournamentJSON(t, r).Pauses)

	// The organiser gives the lunch its length.
	tour.Pauses[1].Name = "Lunch"
	tour.Pauses[1].Length = "1h30m"
	w = putTournamentJSON(t, r, tour)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	raw, err := os.ReadFile(tournPath)
	require.NoError(t, err)
	assert.NotContains(t, string(raw), "lunch_block")
	assert.NotContains(t, string(raw), "opening_block")

	// A later start makes no pause again.
	again := getTournamentJSON(t, pauseTestRouter(t, dir))
	assert.Equal(t, []state.Pause{
		{Name: "Opening ceremony (45 min)"},
		{Name: "Lunch", Start: "12:00", Length: "1h30m"},
	}, again.Pauses)
}

// A new or changed pause on a day the tournament does not have is refused; a
// stored one left past the end by shortening the tournament is not.
func TestTournamentPUT_PauseDayPastTheEnd(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tournament.md"), []byte(`---
name: Three Days
venue: Hall
date: 01-01-2026
password: secret
duration_days: 3
courts:
  - A
pauses:
  - name: Grading
    start: "14:00"
    length: 1h
    day: 3
---
`), 0o600))
	r := pauseTestRouter(t, dir)

	tour := getTournamentJSON(t, r)
	tour.DurationDays = 2
	w := putTournamentJSON(t, r, tour)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, 3, getTournamentJSON(t, r).Pauses[0].Day)

	changed := tour
	changed.Pauses = []state.Pause{{Name: "Grading", Start: "15:00", Length: "1h", Day: 3}}
	w = putTournamentJSON(t, r, changed)
	require.Equal(t, http.StatusBadRequest, w.Code)
	assert.JSONEq(t, `{"error":"Pause \"Grading\": the tournament has 2 days, so it has no Day 3. Choose a day it has, or Every day."}`, w.Body.String())

	added := tour
	added.Pauses = append(append([]state.Pause{}, tour.Pauses...), state.Pause{Name: "Lunch", Start: "12:00", Length: "1h", Day: 4})
	w = putTournamentJSON(t, r, added)
	require.Equal(t, http.StatusBadRequest, w.Code)
	assert.Contains(t, w.Body.String(), `Pause \"Lunch\": the tournament has 2 days, so it has no Day 4.`)
}

// A save made from an older copy is told the settings changed before its
// pauses are judged: the stale form gets the current copy, not a refusal about
// a day it was never going to write over the newer settings.
func TestTournamentPUT_StaleSaveWithAPausePastTheEndIsTournamentChanged(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tournament.md"), []byte(`---
name: Two Days
venue: Hall
date: 01-01-2026
password: secret
duration_days: 2
courts:
  - A
---
`), 0o600))
	r := pauseTestRouter(t, dir)

	g := httptest.NewRecorder()
	greq, _ := http.NewRequest("GET", "/api/tournament", nil)
	r.ServeHTTP(g, greq)
	require.Equal(t, http.StatusOK, g.Code)
	var old map[string]any
	require.NoError(t, json.Unmarshal(g.Body.Bytes(), &old))

	// Another device renames the venue.
	tour := getTournamentJSON(t, r)
	tour.Venue = "Other hall"
	require.Equal(t, http.StatusOK, putTournamentJSON(t, r, tour).Code)

	// The older copy adds a pause on a day the tournament does not have.
	old["pauses"] = []map[string]any{{"name": "Lunch", "start": "12:00", "length": "1h", "day": 5}}
	body, err := json.Marshal(old)
	require.NoError(t, err)
	w := httptest.NewRecorder()
	req, _ := http.NewRequest("PUT", "/api/tournament", bytes.NewBuffer(body))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusConflict, w.Code, w.Body.String())
	assert.Contains(t, w.Body.String(), `"code":"tournament_changed"`)
}

func TestValidatePauseDays(t *testing.T) {
	stored := []state.Pause{{Name: "Grading", Day: 3}}
	assert.Nil(t, validatePauseDays([]state.Pause{{Name: "Grading", Day: 3}}, stored, 1))
	assert.Nil(t, validatePauseDays([]state.Pause{{Name: "Lunch", Day: 0}, {Name: "Lunch", Day: 2}}, nil, 2))
	err := validatePauseDays([]state.Pause{{Day: 2}}, nil, 0)
	require.NotNil(t, err)
	assert.Equal(t, "Pause 1: the tournament has 1 day, so it has no Day 2. Choose a day it has, or Every day.", err.Error())
}

const pauseCourtsTournament = `---
name: Staggered
venue: Hall
date: 01-01-2026
password: secret
courts:
  - A
  - B
  - C
---
`

// A pause's shiaijo are stored trimmed and sorted, an empty list as none, and
// a full list is kept as sent: only the form turns "every box ticked" into no
// list.
func TestTournamentPUT_PauseCourtsAreStoredSorted(t *testing.T) {
	dir := t.TempDir()
	tournPath := filepath.Join(dir, "tournament.md")
	require.NoError(t, os.WriteFile(tournPath, []byte(pauseCourtsTournament), 0o600))
	r := pauseTestRouter(t, dir)

	tour := getTournamentJSON(t, r)
	tour.Pauses = []state.Pause{
		{Name: "Lunch", Start: "12:00", Length: "1h", Courts: []string{" C", "A "}},
		{Name: "Tea", Start: "15:00", Length: "15m", Courts: []string{}},
		{Name: "Grading", Start: "16:00", Length: "1h", Courts: []string{"C", "B", "A"}},
	}
	w := putTournamentJSON(t, r, tour)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	got := getTournamentJSON(t, pauseTestRouter(t, dir)).Pauses
	require.Len(t, got, 3)
	assert.Equal(t, []string{"A", "C"}, got[0].Courts)
	assert.Nil(t, got[1].Courts)
	assert.Equal(t, []string{"A", "B", "C"}, got[2].Courts)
	raw, err := os.ReadFile(tournPath)
	require.NoError(t, err)
	assert.Equal(t, 3, strings.Count(string(raw), "courts:"), "the tournament's courts and two pauses' lists; Tea has none")
}

// The refusals name the pause: a shiaijo listed twice, one with no letter, and
// a new pause for a shiaijo the tournament does not have (one, two, and a
// pause with no name, which is called by its place).
func TestTournamentPUT_PauseCourtsRefused(t *testing.T) {
	cases := []struct {
		name   string
		pauses []state.Pause
		want   string
	}{
		{"repeated", []state.Pause{{Name: "Lunch", Courts: []string{"A", "B", "A"}}},
			`Pause "Lunch" lists Shiaijo A twice. List each shiaijo once.`},
		{"repeated after trimming", []state.Pause{{Name: "Lunch", Courts: []string{"A", " A"}}},
			`Pause "Lunch" lists Shiaijo A twice. List each shiaijo once.`},
		{"blank", []state.Pause{{Name: "Lunch", Courts: []string{"A", " "}}},
			`Pause "Lunch" lists a shiaijo with no letter.`},
		{"one missing", []state.Pause{{Name: "Lunch", Courts: []string{"A", "D"}}},
			`Pause "Lunch" is for Shiaijo D, which this tournament does not have. Untick it and save again.`},
		{"two missing", []state.Pause{{Name: "Lunch", Courts: []string{"E", "D", "A"}}},
			`Pause "Lunch" is for Shiaijo D and E, which this tournament does not have. Untick them and save again.`},
		{"unnamed", []state.Pause{{Name: "Lunch"}, {Courts: []string{"D"}}},
			`Pause 2 is for Shiaijo D, which this tournament does not have. Untick it and save again.`},
		{"too many", []state.Pause{{Name: "Lunch", Courts: []string{
			"A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q"}}},
			`Pause "Lunch" lists more than 16 shiaijo.`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			require.NoError(t, os.WriteFile(filepath.Join(dir, "tournament.md"), []byte(pauseCourtsTournament), 0o600))
			r := pauseTestRouter(t, dir)
			tour := getTournamentJSON(t, r)
			tour.Pauses = tc.pauses
			w := putTournamentJSON(t, r, tour)
			require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
			var body struct {
				Error string `json:"error"`
			}
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
			assert.Equal(t, tc.want, body.Error)
			assert.Empty(t, getTournamentJSON(t, r).Pauses, "nothing was stored")
		})
	}
}

// Removing a shiaijo is never refused because of a pause, and a pause left
// naming it is accepted as long as the save leaves it as it was, whatever the
// order its shiaijo come in. Changing it, while it still names the removed
// shiaijo, is refused; unticking that shiaijo is accepted.
func TestTournamentPUT_FewerShiaijoKeepsAnUnchangedPause(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tournament.md"), []byte(`---
name: Staggered
venue: Hall
date: 01-01-2026
password: secret
courts:
  - A
  - B
  - C
pauses:
  - name: Lunch
    start: "12:00"
    length: 1h
    courts:
      - B
      - C
---
`), 0o600))
	r := pauseTestRouter(t, dir)

	tour := getTournamentJSON(t, r)
	tour.Courts = []string{"A", "B"}
	tour.Pauses[0].Courts = []string{"C", "B"}
	w := putTournamentJSON(t, r, tour)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	stored := getTournamentJSON(t, r)
	assert.Equal(t, []string{"A", "B"}, stored.Courts)
	assert.Equal(t, []string{"B", "C"}, stored.Pauses[0].Courts, "kept, sorted")

	renamed := stored
	renamed.Pauses = []state.Pause{{Name: "Long lunch", Start: "12:00", Length: "1h", Courts: []string{"B", "C"}}}
	w = putTournamentJSON(t, r, renamed)
	require.Equal(t, http.StatusBadRequest, w.Code)
	assert.Contains(t, w.Body.String(), `Pause \"Long lunch\" is for Shiaijo C, which this tournament does not have.`)

	unticked := stored
	unticked.Pauses = []state.Pause{{Name: "Lunch", Start: "12:00", Length: "1h", Courts: []string{"B"}}}
	w = putTournamentJSON(t, r, unticked)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, []string{"B"}, getTournamentJSON(t, r).Pauses[0].Courts)
}

// The POST judges the same: a new pause for a shiaijo the tournament does not
// have is refused, and a stored one left as it was is not.
func TestTournamentPOST_PauseCourts(t *testing.T) {
	dir := t.TempDir()
	r := pauseTestRouter(t, dir)
	post := func(body map[string]any) *httptest.ResponseRecorder {
		raw, err := json.Marshal(body)
		require.NoError(t, err)
		w := httptest.NewRecorder()
		req, _ := http.NewRequest("POST", "/api/tournament", bytes.NewBuffer(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Tournament-Password", "secret")
		r.ServeHTTP(w, req)
		return w
	}
	base := func(courts []string, pauses []map[string]any) map[string]any {
		return map[string]any{
			"name": "Staggered", "venue": "Hall", "date": "01-01-2026", "password": "secret",
			"courts": courts, "pauses": pauses,
		}
	}

	w := post(base([]string{"A", "B"}, []map[string]any{{"name": "Lunch", "courts": []string{"C"}}}))
	require.Equal(t, http.StatusBadRequest, w.Code)
	assert.Contains(t, w.Body.String(), `Pause \"Lunch\" is for Shiaijo C, which this tournament does not have.`)

	w = post(base([]string{"A", "B", "C"}, []map[string]any{{"name": "Lunch", "courts": []string{"C", "A"}}}))
	require.Contains(t, []int{http.StatusOK, http.StatusCreated}, w.Code, w.Body.String())
	assert.Equal(t, []string{"A", "C"}, getTournamentJSON(t, r).Pauses[0].Courts)

	w = post(base([]string{"A", "B"}, []map[string]any{{"name": "Lunch", "courts": []string{"C", "A"}}}))
	require.Contains(t, []int{http.StatusOK, http.StatusCreated}, w.Code, w.Body.String())

	w = post(base([]string{"A", "B"}, []map[string]any{{"name": "Lunch", "courts": []string{"A", "A"}}}))
	require.Equal(t, http.StatusBadRequest, w.Code)
	assert.Contains(t, w.Body.String(), `lists Shiaijo A twice`)
}

func TestValidatePauseCourts(t *testing.T) {
	tourn := &state.Tournament{Courts: []string{"A"}, Pauses: []state.Pause{{Name: "Lunch", Courts: []string{"B", "A"}}}}
	assert.Nil(t, validatePauseCourts(tourn, []state.Pause{{Name: "Lunch", Courts: []string{"A", "B"}}}))
	err := validatePauseCourts(tourn, nil)
	require.NotNil(t, err)
	assert.Equal(t, `Pause "Lunch" is for Shiaijo B, which this tournament does not have. Untick it and save again.`, err.Error())
	assert.Equal(t, "D, E and F", joinShiaijo([]string{"D", "E", "F"}))
}
