package mobileapp

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

const emptyPublicCalendar = `{"available":false,"days":[],"courts":[],"competitions":[]}`

// newPublicCalendarRig is a two-day tournament with a lunch matches stop for
// and an exhibition they go on through, and competitions "solo" (day 1) and
// "other" (day 2), both in setup with a roster.
func newPublicCalendarRig(t *testing.T, mode string) *backupTestRig {
	t.Helper()
	store := newTempStore(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name: "Plan Taikai", Date: "19-12-2026", DurationDays: 2, Venue: "Hall", Courts: []string{"A", "B"},
		Password: backupTestPassword, Mode: mode,
		Pauses: []state.Pause{
			{Name: "Lunch", Day: 1, Start: "12:00", Length: "1h"},
			{Name: "Exhibition", Day: 1, Start: "15:00", Length: "30m", MatchesGoOn: true},
			{Name: "No time yet", Day: 1, Length: "30m"},
		},
	}))
	r, hub := newBackupRouter(t, store)
	rig := &backupTestRig{r: r, store: store, hub: hub}
	rig.addCalendarComp(t, "solo", "19-12-2026", nil)
	rig.addCalendarComp(t, "other", "20-12-2026", nil)
	return rig
}

func (rig *backupTestRig) addCalendarComp(t *testing.T, id, date string, change func(*state.Competition)) {
	t.Helper()
	comp := &state.Competition{
		ID: id, Name: "Name " + id, Kind: "individual", Format: state.CompFormatMixed,
		PoolSize: 3, PoolWinners: 2, NumberPrefix: "P" + id[:1],
		Date: date, StartTime: "09:30", Courts: []string{"A"}, Status: state.CompStatusSetup,
	}
	if change != nil {
		change(comp)
	}
	require.NoError(t, rig.store.SaveCompetition(comp))
	players := make([]domain.Player, 9)
	for i := range players {
		players[i] = domain.Player{Name: fmt.Sprintf("Fighter %s %d", id, i), Dojo: fmt.Sprintf("Dojo %d", i)}
	}
	require.NoError(t, rig.store.SaveParticipants(id, players))
}

func (rig *backupTestRig) calendarPost(t *testing.T, path string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, path, nil)
	req.Header.Set("X-Tournament-Password", backupTestPassword)
	w := httptest.NewRecorder()
	rig.r.ServeHTTP(w, req)
	require.Lessf(t, w.Code, 300, "%s: %s", path, w.Body.String())
	return w
}

// publicCalendar is the public's answer, checked against hasCalendar and
// against the organiser's own answer on the same route.
func (rig *backupTestRig) publicCalendar(t *testing.T) (string, engine.PublicCalendarResult) {
	t.Helper()
	w := eventSeqGet(t, rig, "/api/viewer/calendar", "", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	body := w.Body.String()
	assert.Equal(t, body, eventSeqGet(t, rig, "/api/viewer/calendar", backupTestPassword, "").Body.String(),
		"the organiser reads what spectators see")
	var cal engine.PublicCalendarResult
	require.NoError(t, json.Unmarshal([]byte(body), &cal))

	tw := eventSeqGet(t, rig, "/api/viewer/tournament", "", "")
	require.Equal(t, http.StatusOK, tw.Code)
	var tourn map[string]any
	require.NoError(t, json.Unmarshal(tw.Body.Bytes(), &tourn))
	assert.Equal(t, cal.Available, tourn["hasCalendar"], "hasCalendar is the calendar's own answer")
	assert.NotContains(t, tourn, "calendarPublished")
	return body, cal
}

func calendarIDs(cal engine.PublicCalendarResult) []string {
	ids := []string{}
	for _, c := range cal.Competitions {
		ids = append(ids, c.ID)
	}
	return ids
}

func TestPublicCalendar_WhichCompetitionsShow(t *testing.T) {
	rig := newPublicCalendarRig(t, state.TournamentModeOfficiated)
	body, _ := rig.publicCalendar(t)
	assert.JSONEq(t, emptyPublicCalendar, body, "nothing drawn, nothing published")

	rig.calendarPost(t, "/api/competitions/solo/generate-draw")
	body, _ = rig.publicCalendar(t)
	assert.JSONEq(t, emptyPublicCalendar, body, "a hidden draft opens no calendar")

	rig.calendarPost(t, "/api/competitions/solo/publish-draw")
	_, cal := rig.publicCalendar(t)
	assert.Equal(t, []string{"solo"}, calendarIDs(cal))
	assert.Equal(t, "draw", cal.Competitions[0].Placement.LengthSource)
	assert.Len(t, cal.Days, 2, "every day shows once one competition does")
	assert.Equal(t, []engine.PublicCalendarBreak{
		{Name: "Lunch", Start: "12:00", End: "13:00", StartMins: 720, EndMins: 780},
		{Name: "Exhibition", Start: "15:00", End: "15:30", StartMins: 900, EndMins: 930, MatchesGoOn: true},
	}, cal.Days[0].Breaks, "a pause with no time is left out")

	rig.calendarPost(t, "/api/competitions/solo/unpublish-draw")
	body, _ = rig.publicCalendar(t)
	assert.JSONEq(t, emptyPublicCalendar, body)

	rig.calendarPost(t, "/api/competitions/solo/start")
	_, cal = rig.publicCalendar(t)
	assert.Equal(t, []string{"solo"}, calendarIDs(cal), "a started competition is public")

	rig.calendarPost(t, "/api/tournament/publish-calendar")
	_, cal = rig.publicCalendar(t)
	assert.ElementsMatch(t, []string{"solo", "other"}, calendarIDs(cal), "a published calendar shows the undrawn one too")

	rig.calendarPost(t, "/api/tournament/unpublish-calendar")
	_, cal = rig.publicCalendar(t)
	assert.Equal(t, []string{"solo"}, calendarIDs(cal))
}

func TestPublicCalendar_SelfRunDrawShowsOnceMade(t *testing.T) {
	rig := newPublicCalendarRig(t, state.TournamentModeSelfRun)
	_, cal := rig.publicCalendar(t)
	assert.False(t, cal.Available)
	rig.calendarPost(t, "/api/competitions/solo/generate-draw")
	_, cal = rig.publicCalendar(t)
	assert.Equal(t, []string{"solo"}, calendarIDs(cal))
}

// A hidden draw shows on the published calendar at its planned times, the
// window the organiser's calendar gives it, but nothing of its contents reaches
// the answer and its length reads as an estimate. Every shape whose draw writes
// settings or whose estimate reads the roster is covered.
func TestPublicCalendar_HiddenDrawShowsItsPlannedTimes(t *testing.T) {
	shapes := map[string]func(*state.Competition){
		"mixed":            nil,
		"inherited courts": func(c *state.Competition) { c.Courts = nil },
		"expected count":   func(c *state.Competition) { c.ExpectedParticipants = 40 },
		"fill bracket":     func(c *state.Competition) { c.PoolWinners = 1; c.ExtraQualifiers = "fill-bracket" },
		"knockout":         func(c *state.Competition) { c.Format = state.CompFormatKnockout },
		"league":           func(c *state.Competition) { c.Format = state.CompFormatLeague },
		"swiss":            func(c *state.Competition) { c.Format = state.CompFormatSwiss; c.SwissRounds = 3 },
		"team no size": func(c *state.Competition) {
			c.Kind = "team"
			c.Format = state.CompFormatLeague
		},
	}
	shapeOf := func(cal engine.PublicCalendarResult) engine.PublicCalendarCompetition {
		for _, c := range cal.Competitions {
			if c.ID == "shape" {
				return c
			}
		}
		t.Fatalf("shape is not on the calendar: %v", calendarIDs(cal))
		return engine.PublicCalendarCompetition{}
	}
	for name, change := range shapes {
		t.Run(name, func(t *testing.T) {
			rig := newPublicCalendarRig(t, state.TournamentModeOfficiated)
			rig.addCalendarComp(t, "shape", "19-12-2026", change)
			players, err := rig.store.LoadParticipants("shape", false)
			require.NoError(t, err)
			if change == nil || name == "fill bracket" {
				var seeds []domain.SeedAssignment
				for i := range 3 {
					seeds = append(seeds, domain.SeedAssignment{ID: players[i].ID, Name: players[i].Name, Dojo: players[i].Dojo, SeedRank: i + 1})
				}
				require.NoError(t, rig.store.SaveSeeds("shape", seeds))
			}
			rig.calendarPost(t, "/api/tournament/publish-calendar")
			_, cal := rig.publicCalendar(t)
			assert.Equal(t, "estimate", shapeOf(cal).Placement.LengthSource, "premise: estimated before the draw")

			rig.calendarPost(t, "/api/competitions/shape/generate-draw")
			hiddenBody, hiddenCal := rig.publicCalendar(t)
			hidden := shapeOf(hiddenCal)
			assert.Equal(t, "estimate", hidden.Placement.LengthSource, "a hidden draw is not announced")
			for _, p := range players {
				assert.NotContains(t, hiddenBody, p.Name, "no competitor of a hidden draw")
				assert.NotContains(t, hiddenBody, p.ID)
			}
			assert.NotContains(t, hiddenBody, "Pool ", "no pool or match of a hidden draw")

			rig.calendarPost(t, "/api/competitions/shape/publish-draw")
			_, cal = rig.publicCalendar(t)
			public := shapeOf(cal)
			assert.Equal(t, "draw", public.Placement.LengthSource, "the draw is read once it is public")
			hidden.Placement.LengthSource = "draw"
			assert.Equal(t, public, hidden, "while hidden it shows the draw's planned times")
		})
	}
}

// A hidden draw stays off a calendar the organiser has not published.
func TestPublicCalendar_HiddenDrawOffAnUnpublishedCalendar(t *testing.T) {
	rig := newPublicCalendarRig(t, state.TournamentModeOfficiated)
	rig.calendarPost(t, "/api/competitions/solo/generate-draw")
	rig.calendarPost(t, "/api/competitions/other/generate-draw")
	rig.calendarPost(t, "/api/competitions/other/publish-draw")
	_, cal := rig.publicCalendar(t)
	assert.Equal(t, []string{"other"}, calendarIDs(cal))
}

// The public answer is exactly the contract: no count, status, version, clash
// or recipe, and the organiser's expected count reads as an estimate.
func TestPublicCalendar_SendsOnlyThePlan(t *testing.T) {
	rig := newPublicCalendarRig(t, state.TournamentModeOfficiated)
	rig.addCalendarComp(t, "other", "20-12-2026", func(c *state.Competition) { c.ExpectedParticipants = 40 })
	rig.addCalendarComp(t, "undated", "", nil)
	rig.addCalendarComp(t, "untimed", "19-12-2026", func(c *state.Competition) { c.StartTime = "" })
	rig.addCalendarComp(t, "away", "25-12-2026", nil)
	rig.addCalendarComp(t, "solo", "19-12-2026", func(c *state.Competition) { c.ExpectedParticipants = 1 })
	rig.calendarPost(t, "/api/tournament/publish-calendar")

	body, cal := rig.publicCalendar(t)
	assert.ElementsMatch(t, []string{"solo", "other"}, calendarIDs(cal), "only those placed on a tournament day")
	assert.Equal(t, []string{"A", "B"}, cal.Courts)
	assert.NotContains(t, body, `"expected"`)

	var raw struct {
		Competitions []map[string]any `json:"competitions"`
	}
	require.NoError(t, json.Unmarshal([]byte(body), &raw))
	keys := func(m map[string]any) []string {
		var out []string
		for k := range m {
			out = append(out, k)
		}
		return out
	}
	for _, c := range raw.Competitions {
		assert.ElementsMatch(t, []string{"id", "name", "placement"}, keys(c))
		p := c["placement"].(map[string]any)
		assert.ElementsMatch(t, []string{"placed", "day", "courts", "windows", "lengthSource"}, keys(p))
		assert.ElementsMatch(t, []string{"start", "end"}, keys(p["windows"].(map[string]any)["A"].(map[string]any)))
	}
}

// With no day there is nothing to draw a calendar on, published or not.
func TestPublicCalendar_UndatedTournamentHasNone(t *testing.T) {
	rig := newPublicCalendarRig(t, state.TournamentModeOfficiated)
	tourn, err := rig.store.LoadTournament()
	require.NoError(t, err)
	tourn.Date = ""
	tourn.CalendarPublished = true
	require.NoError(t, rig.store.SaveTournament(tourn))
	body, _ := rig.publicCalendar(t)
	assert.JSONEq(t, emptyPublicCalendar, body)
}

func TestCalendarVisibility_FlipsAndRepeats(t *testing.T) {
	rig := newPublicCalendarRig(t, state.TournamentModeOfficiated)
	ch := rig.hub.Subscribe()
	defer rig.hub.Unsubscribe(ch)
	for i, st := range []struct {
		route           string
		want, broadcast bool
	}{
		{"unpublish-calendar", false, false},
		{"publish-calendar", true, true},
		{"publish-calendar", true, false},
		{"unpublish-calendar", false, true},
	} {
		w := rig.calendarPost(t, "/api/tournament/"+st.route)
		assert.JSONEq(t, fmt.Sprintf(`{"calendarPublished":%v}`, st.want), w.Body.String(), "step %d", i)
		tourn, err := rig.store.LoadTournament()
		require.NoError(t, err)
		assert.Equal(t, st.want, tourn.CalendarPublished, "step %d", i)
		select {
		case e := <-ch:
			assert.True(t, st.broadcast, "step %d broadcast %s", i, e.typ)
			assert.Equal(t, EventTournamentUpdated, e.typ)
		default:
			assert.False(t, st.broadcast, "step %d broadcast nothing", i)
		}
	}
}

// No body writes the flag: a settings save and a POST over the tournament keep
// the stored value, whichever way the body tries to move it, and a save made
// from the version read before the publish is not stale.
func TestCalendarPublished_SettingsWritesKeepIt(t *testing.T) {
	for _, stored := range []bool{true, false} {
		t.Run(fmt.Sprintf("stored %v", stored), func(t *testing.T) {
			rig := newPublicCalendarRig(t, state.TournamentModeOfficiated)
			body := map[string]any{}
			w := eventSeqGet(t, rig, "/api/tournament", backupTestPassword, "")
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
			if stored {
				rig.calendarPost(t, "/api/tournament/publish-calendar")
			}
			body["venue"] = "Another hall"
			body["calendarPublished"] = !stored
			for _, method := range []string{http.MethodPut, http.MethodPost} {
				req := jsonReq(method, "/api/tournament", body)
				req.Header.Set("X-Tournament-Password", backupTestPassword)
				rec := httptest.NewRecorder()
				rig.r.ServeHTTP(rec, req)
				require.Less(t, rec.Code, 300, "%s: %s", method, rec.Body.String())
				tourn, err := rig.store.LoadTournament()
				require.NoError(t, err)
				assert.Equal(t, "Another hall", tourn.Venue)
				assert.Equal(t, stored, tourn.CalendarPublished, method)
			}
		})
	}

	t.Run("creating a tournament never publishes", func(t *testing.T) {
		store := newTempStore(t)
		r, _ := newBackupRouter(t, store)
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, jsonReq(http.MethodPost, "/api/tournament", map[string]any{
			"name": "New Taikai", "date": "19-12-2026", "courts": []string{"A"}, "password": "pw", "calendarPublished": true,
		}))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		tourn, err := store.LoadTournament()
		require.NoError(t, err)
		assert.False(t, tourn.CalendarPublished)
	})
}

// The flag is a tournament.md field like any other: a whole-tournament restore
// takes the backup's value.
func TestCalendarPublished_TravelsInABackup(t *testing.T) {
	rig := newPublicCalendarRig(t, state.TournamentModeOfficiated)
	rig.calendarPost(t, "/api/tournament/publish-calendar")
	archive := takeBackup(t, rig.r, "/api/tournament/backup")
	rig.calendarPost(t, "/api/tournament/unpublish-calendar")
	w := restorePost(t, rig.r, "/api/tournament/restore", archive,
		map[string]string{"decisions": decisionsJSON(t, map[string]state.RestoreDecision{
			"solo": {Action: state.RestoreReplace}, "other": {Action: state.RestoreReplace},
		})}, backupTestPassword, backupTestPassword)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	tourn, err := rig.store.LoadTournament()
	require.NoError(t, err)
	assert.True(t, tourn.CalendarPublished)
}

// The public calendar's breaks say which shiaijo a pause holds, judged
// against the public calendar's own columns, and never mention a shiaijo the
// tournament no longer has, nor the organiser's line about it.
func TestPublicCalendar_BreaksSayWhichShiaijoAndNeverAMissingOne(t *testing.T) {
	rig := newPublicCalendarRig(t, state.TournamentModeOfficiated)
	tourn, err := rig.store.LoadTournament()
	require.NoError(t, err)
	tourn.Pauses = []state.Pause{
		{Name: "Lunch A", Day: 1, Start: "12:00", Length: "1h", Courts: []string{"A"}},
		{Name: "Lunch B", Day: 1, Start: "13:00", Length: "1h", Courts: []string{"B", "D"}},
		{Name: "Photos", Day: 1, Start: "15:00", Length: "30m", Courts: []string{"D"}},
		{Name: "Bow", Day: 1, Start: "09:00", Length: "15m", Courts: []string{"A", "B"}},
	}
	require.NoError(t, rig.store.SaveTournament(tourn))
	rig.calendarPost(t, "/api/competitions/solo/generate-draw")
	rig.calendarPost(t, "/api/competitions/solo/publish-draw")

	body, cal := rig.publicCalendar(t)
	assert.Equal(t, []string{"A", "B"}, cal.Courts)
	assert.Equal(t, []engine.PublicCalendarBreak{
		{Name: "Bow", Start: "09:00", End: "09:15", StartMins: 540, EndMins: 555},
		{Name: "Lunch A", Start: "12:00", End: "13:00", StartMins: 720, EndMins: 780, Courts: []string{"A"}},
		{Name: "Lunch B", Start: "13:00", End: "14:00", StartMins: 780, EndMins: 840, Courts: []string{"B"}},
	}, cal.Days[0].Breaks, "a pause naming every column needs no list; Photos holds none")
	assert.NotContains(t, body, "appliesElsewhere")
	assert.NotContains(t, body, "shiaijo_not_in_tournament")
	assert.NotContains(t, body, `"D"`)
}
