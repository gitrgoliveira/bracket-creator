package mobileapp

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// paceRowKeys is every key a pace row may carry: nothing that names a match, a
// side or a decision.
var paceRowKeys = []string{
	"competitionId", "competitionStartTime", "drawIndex", "court", "scheduledAt", "status", "barred",
	"slotMinutes", "modifiedAt", "startedAt", "endedPause", "noBout", "preview",
}

// newPaceRig is an officiated tournament on the window clock's day (vwtToday)
// and the next, holding no competition yet.
func newPaceRig(t *testing.T) *backupTestRig {
	t.Helper()
	fixWindowClock(t)
	store := newTempStore(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name: "Pace Taikai", Date: vwtToday, DurationDays: 2, Courts: []string{"A", "B"},
		Password: backupTestPassword, Mode: state.TournamentModeOfficiated,
	}))
	r, hub := newBackupRouter(t, store)
	return &backupTestRig{r: r, store: store, hub: hub}
}

func (rig *backupTestRig) changeComp(t *testing.T, id string, change func(*state.Competition)) {
	t.Helper()
	comp, err := rig.store.LoadCompetition(id)
	require.NoError(t, err)
	change(comp)
	require.NoError(t, rig.store.SaveCompetition(comp))
}

// pace is the rows a calendar route answers, each checked to carry only the
// keys a row may.
func (rig *backupTestRig) pace(t *testing.T, path, password string) *engine.CalendarPace {
	t.Helper()
	w := eventSeqGet(t, rig, path, password, "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var raw struct {
		Pace *struct {
			Rows []map[string]any `json:"rows"`
		} `json:"pace"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &raw))
	if raw.Pace == nil {
		return nil
	}
	require.NotNil(t, raw.Pace.Rows, "no rows are an empty list, never null")
	for _, row := range raw.Pace.Rows {
		for key := range row {
			assert.Contains(t, paceRowKeys, key)
		}
	}
	var body struct {
		Pace engine.CalendarPace `json:"pace"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	return &body.Pace
}

func (rig *backupTestRig) organiserPace(t *testing.T) *engine.CalendarPace {
	t.Helper()
	return rig.pace(t, "/api/schedule/calendar", backupTestPassword)
}

func (rig *backupTestRig) publicPace(t *testing.T) *engine.CalendarPace {
	t.Helper()
	return rig.pace(t, "/api/viewer/calendar", "")
}

func paceCompIDs(pace *engine.CalendarPace) []string {
	seen := map[string]bool{}
	ids := []string{}
	for _, row := range pace.Rows {
		if !seen[row.CompetitionID] {
			seen[row.CompetitionID] = true
			ids = append(ids, row.CompetitionID)
		}
	}
	return ids
}

// Both calendars carry today's matches: the barred one stamped, the knockout
// still waiting for its pools included and marked, and nothing of a
// competition on another day or still in setup.
func TestCalendarPace_BothCalendarsCarryTodaysRows(t *testing.T) {
	rig := newPaceRig(t)
	done := vwtPoolMatch("Pool A-0", 1, 2, state.MatchStatusCompleted, "09:00")
	done.StartedAt, done.ModifiedAt = vwtStamp(t, "09:02"), vwtStamp(t, "09:12")
	vwtPoolComp(t, rig.store, "today", []state.MatchResult{
		done,
		vwtPoolMatch("Pool B-0", 2, 3, state.MatchStatusScheduled, "09:10"),
		vwtPoolMatch("Pool B-1", 3, 4, state.MatchStatusScheduled, "09:20"),
	})
	require.NoError(t, rig.store.SetCompetitorStatus("today", domain.CompetitorStatus{
		PlayerID: vwtID(2), Eligible: false, Reason: "kiken at Pool A-0", MatchID: "Pool A-0",
	}))
	require.NoError(t, rig.store.SaveBracket("today", &state.Bracket{
		Preview: true,
		Rounds: [][]state.BracketMatch{{
			{ID: "r1-m1", SideA: "Pool A-1st", SideB: "Pool B-1st", Court: "A", Status: state.MatchStatusScheduled, ScheduledAt: "11:00"},
		}},
	}))
	vwtPoolComp(t, rig.store, "tomorrow", []state.MatchResult{vwtPoolMatch("Pool A-0", 1, 2, state.MatchStatusScheduled, "09:00")})
	rig.changeComp(t, "tomorrow", func(c *state.Competition) { c.Date = "06-12-2026" })
	vwtPoolComp(t, rig.store, "undrawn", []state.MatchResult{vwtPoolMatch("Pool A-0", 1, 2, state.MatchStatusScheduled, "09:00")})
	rig.changeComp(t, "undrawn", func(c *state.Competition) { c.Status = state.CompStatusSetup })

	comp, err := rig.store.LoadCompetition("today")
	require.NoError(t, err)
	tourn, err := rig.store.LoadTournament()
	require.NoError(t, err)
	poolSlot, knockoutSlot := engine.SlotMinutes(comp, tourn)
	row := func(draw, slot int, at string) engine.CalendarPaceRow {
		return engine.CalendarPaceRow{
			CompetitionID: "today", CompetitionStartTime: "08:30", DrawIndex: draw, Court: "A",
			ScheduledAt: at, Status: state.MatchStatusScheduled, SlotMinutes: slot,
		}
	}
	finished, barred, waiting, preview := row(0, poolSlot, "09:00"), row(1, poolSlot, "09:10"), row(2, poolSlot, "09:20"), row(3, knockoutSlot, "11:00")
	finished.Status, finished.StartedAt, finished.ModifiedAt = state.MatchStatusCompleted, done.StartedAt, done.ModifiedAt
	barred.Barred = true
	preview.Preview = true
	want := &engine.CalendarPace{Date: vwtToday, Rows: []engine.CalendarPaceRow{finished, barred, waiting, preview}}

	assert.Equal(t, want, rig.organiserPace(t))
	assert.Equal(t, want, rig.publicPace(t))
	assert.Equal(t, want, rig.pace(t, "/api/viewer/calendar", backupTestPassword), "the organiser reads what spectators see")
}

// A hidden draw has rows on the organiser's calendar alone, also while the
// calendar is published and shows the competition itself.
func TestCalendarPace_HiddenDrawIsTheOrganisersAlone(t *testing.T) {
	rig := newPaceRig(t)
	for _, id := range []string{"draft", "open"} {
		vwtPoolComp(t, rig.store, id, []state.MatchResult{vwtPoolMatch("Pool A-0", 1, 2, state.MatchStatusScheduled, "11:00")})
	}
	rig.changeComp(t, "draft", func(c *state.Competition) { c.Status, c.DrawHidden = state.CompStatusDrawReady, true })
	rig.calendarPost(t, "/api/tournament/publish-calendar")

	_, cal := rig.publicCalendar(t)
	require.ElementsMatch(t, []string{"draft", "open"}, calendarIDs(cal), "premise: the published calendar shows the draft")
	assert.Equal(t, []string{"open"}, paceCompIDs(rig.publicPace(t)))
	assert.ElementsMatch(t, []string{"draft", "open"}, paceCompIDs(rig.organiserPace(t)))

	rig.calendarPost(t, "/api/competitions/draft/publish-draw")
	assert.ElementsMatch(t, []string{"draft", "open"}, paceCompIDs(rig.publicPace(t)), "shown once its draw is published")
}

// With no calendar to show, the public answer carries no rows either.
func TestCalendarPace_NoPublicCalendarNoRows(t *testing.T) {
	rig := newPaceRig(t)
	vwtPoolComp(t, rig.store, "draft", []state.MatchResult{vwtPoolMatch("Pool A-0", 1, 2, state.MatchStatusScheduled, "11:00")})
	rig.changeComp(t, "draft", func(c *state.Competition) { c.Status, c.DrawHidden = state.CompStatusDrawReady, true })
	assert.Nil(t, rig.publicPace(t))
	assert.Equal(t, []string{"draft"}, paceCompIDs(rig.organiserPace(t)))
}

// A competition whose matches cannot all be read is left out whole, and the
// others keep their rows.
func TestCalendarPace_UnreadableCompetitionLeftOut(t *testing.T) {
	for _, file := range []string{"pool-matches.csv", "bracket.json", "config.md"} {
		t.Run(file, func(t *testing.T) {
			rig := newPaceRig(t)
			for _, id := range []string{"broken", "sound"} {
				vwtPoolComp(t, rig.store, id, []state.MatchResult{vwtPoolMatch("Pool A-0", 1, 2, state.MatchStatusScheduled, "11:00")})
			}
			require.ElementsMatch(t, []string{"broken", "sound"}, paceCompIDs(rig.organiserPace(t)), "premise: both have rows")
			path := filepath.Join(rig.store.GetFolder(), "competitions", "broken", file)
			require.NoError(t, os.WriteFile(path, []byte("---\n\"broken\x00: [\n"), 0o600))

			assert.Equal(t, []string{"sound"}, paceCompIDs(rig.organiserPace(t)))
			assert.Equal(t, []string{"sound"}, paceCompIDs(rig.publicPace(t)))
		})
	}
}

// failingCalendarStore fails the listing (list) or the competitor statuses.
type failingCalendarStore struct {
	*state.Store
	list bool
}

func (s failingCalendarStore) ListCompetitions() ([]string, error) {
	if s.list {
		return nil, errors.New("disk gone")
	}
	return s.Store.ListCompetitions()
}

func (s failingCalendarStore) LoadCompetitorStatus(string) (map[string]domain.CompetitorStatus, error) {
	return nil, errors.New("disk gone")
}

// A tournament whose competitions cannot be listed fails the calendar, while
// unreadable statuses only leave the barred matches unmarked.
func TestCalendarPace_StoreFaults(t *testing.T) {
	rig := newPaceRig(t)
	vwtPoolComp(t, rig.store, "today", []state.MatchResult{vwtPoolMatch("Pool A-0", 1, 2, state.MatchStatusScheduled, "11:00")})
	get := func(list bool) *backupTestRig {
		r := gin.New()
		RegisterCalendarHandlers(r.Group("/api"), failingCalendarStore{Store: rig.store, list: list}, engine.New(rig.store))
		return &backupTestRig{r: r, store: rig.store}
	}
	w := eventSeqGet(t, get(true), "/api/schedule/calendar", "", "")
	assert.Equal(t, http.StatusInternalServerError, w.Code)
	assert.JSONEq(t, `{"error":"failed to build the calendar"}`, w.Body.String())

	assert.Equal(t, []string{"today"}, paceCompIDs(get(false).organiserPace(t)))
}
