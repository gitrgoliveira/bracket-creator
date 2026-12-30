package mobileapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sort"
	"strconv"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// The window's day and clock in these tests: 5 December 2026, 10:00 in the
// server's zone.
const vwtToday = "05-12-2026"

func vwtNow() time.Time { return time.Date(2026, 12, 5, 10, 0, 0, 0, time.Local) }

// fixWindowClock sets the window's clock to vwtNow for the test.
func fixWindowClock(t *testing.T) {
	t.Helper()
	prev := viewerWindowNow
	viewerWindowNow = vwtNow
	t.Cleanup(func() { viewerWindowNow = prev })
}

// vwtID is a fixed participant id (a lowercase UUID v4) numbered n.
func vwtID(n int) string {
	return "00000000-0000-4000-8000-00000000000" + strconv.Itoa(n)
}

// vwtStamp is a finish stamp of today at clock (HH:MM), in ms.
func vwtStamp(t *testing.T, clock string) int64 {
	t.Helper()
	at, err := time.ParseInLocation("02-01-2006 15:04", vwtToday+" "+clock, time.Local)
	require.NoError(t, err)
	return at.UnixMilli()
}

// windowItem is one competition of the window's answer, as the client reads it.
type windowItem struct {
	Config          state.Competition   `json:"config"`
	PoolMatches     []state.MatchResult `json:"poolMatches"`
	Bracket         *state.Bracket      `json:"bracket"`
	MatchCounts     *viewerWindowCounts `json:"matchCounts"`
	PoolMatchTotals map[string]int      `json:"poolMatchTotals"`
	PlayerCount     *int                `json:"playerCount"`
	TeamMembers     json.RawMessage     `json:"teamMembers"`
	NamesHidden     bool                `json:"namesHidden"`
}

func windowGet(t *testing.T, r http.Handler, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/viewer/window", nil)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

// windowItems reads the window's answer through the router, by competition id.
func windowItems(t *testing.T, r http.Handler) map[string]windowItem {
	t.Helper()
	w := windowGet(t, r, nil)
	require.Equalf(t, http.StatusOK, w.Code, "window: %s", w.Body.String())
	var body struct {
		Competitions []windowItem `json:"competitions"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	byID := make(map[string]windowItem, len(body.Competitions))
	for _, c := range body.Competitions {
		byID[c.Config.ID] = c
	}
	return byID
}

// windowItemsOf builds the window for aud directly and reads it back as the
// client does.
func windowItemsOf(t *testing.T, store *state.Store, names *publicNames, aud audience) (map[string]windowItem, string) {
	t.Helper()
	comps, err := buildViewerWindowPayload(store, names, aud, vwtNow())
	require.NoError(t, err)
	raw, err := json.Marshal(comps)
	require.NoError(t, err)
	var items []windowItem
	require.NoError(t, json.Unmarshal(raw, &items))
	byID := make(map[string]windowItem, len(items))
	for _, c := range items {
		byID[c.Config.ID] = c
	}
	return byID, string(raw)
}

func matchIDs(matches []state.MatchResult) []string {
	ids := make([]string, 0, len(matches))
	for _, m := range matches {
		ids = append(ids, m.ID)
	}
	sort.Strings(ids)
	return ids
}

func playerIDs(players []domain.Player) []string {
	ids := make([]string, 0, len(players))
	for _, p := range players {
		ids = append(ids, p.ID)
	}
	sort.Strings(ids)
	return ids
}

// vwtPoolComp saves an individual pool competition dated today on court A,
// with six competitors and these pool matches.
func vwtPoolComp(t *testing.T, store *state.Store, id string, matches []state.MatchResult) {
	t.Helper()
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: id, Name: "Competition " + id, Kind: "individual", Format: state.CompFormatMixed,
		Status: state.CompStatusPools, StartTime: "08:30", Date: vwtToday, Courts: []string{"A"},
	}))
	players := make([]domain.Player, 0, 6)
	for n := 1; n <= 6; n++ {
		players = append(players, domain.Player{ID: vwtID(n), Name: "Player " + strconv.Itoa(n), Dojo: "Dojo " + strconv.Itoa(n)})
	}
	require.NoError(t, store.SaveParticipants(id, players))
	require.NoError(t, store.SavePoolMatches(id, matches))
}

// vwtPoolMatch is a pool match on court A between competitors a and b.
func vwtPoolMatch(id string, a, b int, status state.MatchStatus, at string) state.MatchResult {
	return state.MatchResult{
		ID: id, Court: "A", Status: status, ScheduledAt: at,
		SideA: "Player " + strconv.Itoa(a), SideAID: vwtID(a),
		SideB: "Player " + strconv.Itoa(b), SideBID: vwtID(b),
	}
}

// The window answers every competition in the list's item shape with its
// matches cut to the window, its roster cut to the competitors they name, the
// counts the card reads over the whole competition, and the court-wide queue
// positions the list stamps.
func TestViewerWindow_CutsMatchesAndRosterAndCounts(t *testing.T) {
	fixWindowClock(t)
	r, store, _, _, _ := setupTestRouter(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "p", Date: vwtToday}))

	done := vwtPoolMatch("Pool A-1", 2, 3, state.MatchStatusCompleted, "09:00")
	done.ModifiedAt = vwtStamp(t, "09:08")
	earlier := vwtPoolMatch("Pool A-0", 1, 2, state.MatchStatusCompleted, "08:50")
	earlier.ModifiedAt = vwtStamp(t, "08:55")
	vwtPoolComp(t, store, "pools", []state.MatchResult{
		earlier,
		done,
		vwtPoolMatch("Pool A-2", 3, 4, state.MatchStatusRunning, "09:10"),
		vwtPoolMatch("Pool A-3", 2, 4, state.MatchStatusScheduled, "11:00"),
		vwtPoolMatch("Pool A-4", 3, 2, state.MatchStatusScheduled, "11:10"),
		vwtPoolMatch("Pool A-5", 4, 3, state.MatchStatusScheduled, "11:20"),
		vwtPoolMatch("Pool A-6", 5, 6, state.MatchStatusScheduled, "11:30"),
	})
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: "setup", Name: "Not drawn yet", Kind: "individual", Format: state.CompFormatMixed,
		Status: state.CompStatusSetup, Date: vwtToday,
	}))
	require.NoError(t, store.SaveParticipants("setup", []domain.Player{{ID: vwtID(7), Name: "Player 7", Dojo: "Dojo 7"}}))

	items := windowItems(t, r)
	require.Contains(t, items, "setup", "every competition is listed, a setup one too")
	require.Contains(t, items, "pools")
	got := items["pools"]

	// The running match, the next three waiting and the finished match the
	// estimate reads (the newest whose finish is after its planned start);
	// the earlier finished match and the fourth waiting one are cut.
	assert.Equal(t, []string{"Pool A-1", "Pool A-2", "Pool A-3", "Pool A-4", "Pool A-5"}, matchIDs(got.PoolMatches))
	assert.Equal(t, []string{vwtID(2), vwtID(3), vwtID(4)}, playerIDs(got.Config.Players),
		"the roster is cut to the competitors the kept matches name")
	require.NotNil(t, got.PlayerCount)
	assert.Equal(t, 6, *got.PlayerCount, "playerCount is the whole roster's size")
	require.NotNil(t, got.MatchCounts)
	assert.Equal(t, viewerWindowCounts{Done: 2, Total: 7}, *got.MatchCounts, "the counts cover the whole competition")
	assert.Equal(t, map[string]int{"Pool A": 7}, got.PoolMatchTotals, "poolMatchTotals counts all regular pool matches before the cut")
	assert.Empty(t, got.TeamMembers, "an individual competition carries no teamMembers key")

	setup := items["setup"]
	assert.Empty(t, setup.PoolMatches)
	assert.Empty(t, setup.Config.Players, "a competition with no kept match names no one")
	require.NotNil(t, setup.PlayerCount)
	assert.Equal(t, 1, *setup.PlayerCount)
	require.NotNil(t, setup.MatchCounts)
	assert.Equal(t, viewerWindowCounts{}, *setup.MatchCounts)
	require.NotNil(t, setup.PoolMatchTotals, "poolMatchTotals is an empty object, never null")
	assert.Empty(t, setup.PoolMatchTotals)

	// Every kept waiting match carries the queue position the full list gives
	// it (only a waiting match has one).
	full := getViewerAggregate(t, r)["pools"]
	positions := make(map[string]int, len(full.PoolMatches))
	for _, m := range full.PoolMatches {
		positions[m.ID] = m.QueuePosition
	}
	for _, m := range got.PoolMatches {
		if m.Status != state.MatchStatusScheduled {
			continue
		}
		assert.NotZerof(t, m.QueuePosition, "%s has a queue position", m.ID)
		assert.Equalf(t, positions[m.ID], m.QueuePosition, "%s keeps the list's queue position", m.ID)
	}
}

// The window carries what the home's estimate walks through and the board does
// not list: a knockout match still waiting for its sides ahead of one it does
// list, and the finished matches that say whether a pause is over, with the
// start and the answer they were given.
func TestViewerWindow_CarriesWhatTheEstimateWalksThrough(t *testing.T) {
	fixWindowClock(t)
	r, store, _, _, _ := setupTestRouter(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "p", Date: vwtToday}))

	finished := func(id, at, finishedAt string) state.MatchResult {
		m := vwtPoolMatch(id, 1, 2, state.MatchStatusCompleted, at)
		m.ModifiedAt = vwtStamp(t, finishedAt)
		return m
	}
	ended := finished("Pool A-1", "08:40", "09:10")
	ended.StartedAt, ended.EndedPause = vwtStamp(t, "09:00"), true
	fusensho := finished("Pool A-4", "09:10", "09:25")
	fusensho.Decision, fusensho.Winner, fusensho.WinnerID = "fusensho", fusensho.SideA, fusensho.SideAID
	// Shiaijo B's three next places are taken, so the first round of the
	// knockout is not in the window and brings in no next round.
	onB := func(id, at string) state.MatchResult {
		m := vwtPoolMatch(id, 3, 4, state.MatchStatusScheduled, at)
		m.Court = "B"
		return m
	}
	vwtPoolComp(t, store, "pools", []state.MatchResult{
		finished("Pool A-0", "08:30", "08:39"),
		ended,
		finished("Pool A-2", "08:50", "09:18"),
		finished("Pool A-3", "09:00", "09:24"),
		fusensho,
		vwtPoolMatch("Pool A-5", 3, 4, state.MatchStatusScheduled, "11:30"),
		onB("Pool A-6", "14:00"), onB("Pool A-7", "14:10"), onB("Pool A-8", "14:20"),
	})

	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: "ko", Name: "Knockout", Kind: "individual", Format: state.CompFormatKnockout,
		Status: state.CompStatusKnockout, StartTime: "09:00", Date: vwtToday, Courts: []string{"A", "B"},
	}))
	require.NoError(t, store.SaveParticipants("ko", []domain.Player{
		{ID: vwtID(1), Name: "Player 1", Dojo: "Dojo 1"}, {ID: vwtID(2), Name: "Player 2", Dojo: "Dojo 2"},
		{ID: vwtID(3), Name: "Player 3", Dojo: "Dojo 3"}, {ID: vwtID(4), Name: "Player 4", Dojo: "Dojo 4"},
	}))
	first := func(id string, a, b int, at string) state.BracketMatch {
		return state.BracketMatch{
			ID: id, Court: "B", Status: state.MatchStatusScheduled, ScheduledAt: at,
			SideA: "Player " + strconv.Itoa(a), SideAID: vwtID(a), SideB: "Player " + strconv.Itoa(b), SideBID: vwtID(b),
		}
	}
	require.NoError(t, store.SaveBracket("ko", &state.Bracket{Rounds: [][]state.BracketMatch{
		{first("m-r1-0", 1, 2, "15:00"), first("m-r1-1", 3, 4, "15:10")},
		{{
			ID: "m-r2-0", Court: "A", Status: state.MatchStatusScheduled, ScheduledAt: "11:00",
			SideA: "Winner of r1-m1", SideB: "Winner of r1-m2",
		}},
	}}))

	items := windowItems(t, r)
	pools := items["pools"]
	assert.Equal(t, []string{"Pool A-1", "Pool A-3", "Pool A-4", "Pool A-5", "Pool A-6", "Pool A-7", "Pool A-8"}, matchIDs(pools.PoolMatches),
		"the last bout, the fusensho after it and the match that ended the pause")
	for _, m := range pools.PoolMatches {
		if m.ID == ended.ID {
			assert.Equal(t, ended.StartedAt, m.StartedAt)
			assert.True(t, m.EndedPause)
		}
	}

	ko := items["ko"]
	require.NotNil(t, ko.Bracket)
	require.Len(t, ko.Bracket.Rounds, 2)
	assert.Empty(t, ko.Bracket.Rounds[0])
	require.Len(t, ko.Bracket.Rounds[1], 1, "it waits on Shiaijo A ahead of the pool match the board lists")
	assert.Equal(t, "m-r2-0", ko.Bracket.Rounds[1][0].ID)
	assert.Equal(t, viewerWindowCounts{Total: 2}, *ko.MatchCounts, "a match with a side to come is not counted")
}

// The answer is judged and stamped as the list is: no-store, the event seq
// the build began at, and 401 for a password sent but wrong.
func TestViewerWindow_NamesTheEventSeqAndIsNeverCached(t *testing.T) {
	rig := newBackupRig(t)
	for _, want := range []int64{0, 3} {
		for headSeq(rig.hub) < want {
			rig.hub.Broadcast(EventScheduleUpdated, map[string]string{"competitionId": "alpha"})
		}
		for _, pw := range []string{backupTestPassword, ""} {
			w := eventSeqGet(t, rig, "/api/viewer/window", pw, "")
			require.Equalf(t, http.StatusOK, w.Code, "%s", w.Body.String())
			assert.Equal(t, strconv.FormatInt(want, 10), w.Header().Get(eventSeqHeader), "password %q", pw)
			assert.Contains(t, w.Header().Get("Cache-Control"), "no-store")
		}
	}
	w := eventSeqGet(t, rig, "/api/viewer/window", "stale-pw", "")
	assert.Equal(t, http.StatusUnauthorized, w.Code)
}

// A draft whose draw the public may not see answers the public with no match
// and zero match counts, as the list answers it, while the organiser reads it.
func TestViewerWindow_HiddenDraftAnswersThePublicNoMatch(t *testing.T) {
	store := newTempStore(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name: "T", Password: "p", Date: vwtToday, Mode: state.TournamentModeOfficiated,
	}))
	vwtPoolComp(t, store, "draft", []state.MatchResult{
		vwtPoolMatch("Pool A-0", 1, 2, state.MatchStatusScheduled, "11:00"),
		vwtPoolMatch("Pool A-1", 3, 4, state.MatchStatusScheduled, "11:10"),
	})
	comp, err := store.LoadCompetition("draft")
	require.NoError(t, err)
	comp.Status = state.CompStatusDrawReady
	comp.DrawHidden = true
	require.NoError(t, store.SaveCompetition(comp))
	names := newPublicNames(store, NewFileVerifier(store))

	public, _ := windowItemsOf(t, store, names, audience{})
	require.Contains(t, public, "draft")
	assert.Empty(t, public["draft"].PoolMatches, "the public reads no match of a hidden draw")
	assert.Empty(t, public["draft"].Config.Players)
	assert.Equal(t, viewerWindowCounts{}, *public["draft"].MatchCounts)
	assert.Equal(t, 6, *public["draft"].PlayerCount, "the roster's size is shown before a draw too")

	organiser, _ := windowItemsOf(t, store, names, organiserAudience())
	// The organiser's counts hold the draft's matches. The window keeps none of
	// them: a draw-ready draft in an officiated tournament is not called, so
	// the board lists none of its matches and they take no place among a
	// court's next three.
	assert.Empty(t, organiser["draft"].PoolMatches)
	assert.Equal(t, viewerWindowCounts{Total: 2}, *organiser["draft"].MatchCounts)
}

// A competition that hides names answers the public numbers on the window as
// on the list, and says so.
func TestViewerWindow_MasksAHidingCompetition(t *testing.T) {
	fx := newPNFixture(t, state.PublicNamesHidden)
	require.NoError(t, fx.store.SavePoolMatches(fx.comp.ID, []state.MatchResult{
		{ID: "Pool A-0", Court: "A", Status: state.MatchStatusRunning, SideA: "Alice Arai", SideAID: pnAlice, SideB: "Bob Baba", SideBID: pnBob},
		{ID: "Pool A-1", Court: "A", Status: state.MatchStatusScheduled, SideA: "Alice Arai", SideAID: pnAlice, SideB: "Carol Chiba", SideBID: pnCarol},
	}))

	public, raw := windowItemsOf(t, fx.store, fx.pn, audience{})
	require.Contains(t, public, fx.comp.ID)
	assert.True(t, public[fx.comp.ID].NamesHidden, "the masked entry says so")
	assert.Equal(t, []string{"Pool A-0", "Pool A-1"}, matchIDs(public[fx.comp.ID].PoolMatches))
	for _, name := range []string{"Alice Arai", "Bob Baba", "Carol Chiba", "ARAI", "BABA", "CHIBA"} {
		assert.NotContains(t, raw, name, "the public window carries no hidden name")
	}

	_, organiserRaw := windowItemsOf(t, fx.store, fx.pn, organiserAudience())
	assert.Contains(t, organiserRaw, "Alice Arai", "the organiser reads the names")
}

// A team competition's entry keeps its teamMembers exactly as the list stamps
// it, since the self-run public score sheet reads a team's members from it.
func TestViewerWindow_TeamCompetitionKeepsItsTeamMembers(t *testing.T) {
	fixWindowClock(t)
	r, store, _, _, _ := setupTestRouter(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "p", Date: vwtToday}))
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: "teams", Name: "Teams", Kind: "team", TeamSize: 3, Format: state.CompFormatMixed,
		Status: state.CompStatusPools, Date: vwtToday, Courts: []string{"A"},
	}))
	require.NoError(t, store.SaveParticipants("teams", []domain.Player{
		{ID: vwtID(1), Name: "Team One", Dojo: "Dojo 1"},
		{ID: vwtID(2), Name: "Team Two", Dojo: "Dojo 2"},
	}))
	require.NoError(t, store.SavePoolMatches("teams", []state.MatchResult{{
		ID: "Pool A-0", Court: "A", Status: state.MatchStatusScheduled, ScheduledAt: "11:00",
		SideA: "Team One", SideAID: vwtID(1), SideB: "Team Two", SideBID: vwtID(2),
	}}))
	_, err := store.AddTeamMember("teams", vwtID(1), "Member One")
	require.NoError(t, err)

	got := windowItems(t, r)["teams"]
	require.NotEmpty(t, got.TeamMembers, "a team competition carries its teamMembers key")
	assert.Contains(t, string(got.TeamMembers), "Member One")

	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/viewer/competitions", nil)
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code)
	var list []windowItem
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &list))
	for _, c := range list {
		if c.Config.ID == "teams" {
			assert.JSONEq(t, string(c.TeamMembers), string(got.TeamMembers), "the same teamMembers as the list")
		}
	}
}

// The bracket keeps every round, each holding only its kept matches, so a
// round's name (which reads the round count) is the full bracket's; the bronze
// goes when it is not kept, and the roster keeps whom the kept matches name.
func TestCutPayloadToWindow_KeepsEveryRoundOfTheBracket(t *testing.T) {
	bm := func(id, a, b string) state.BracketMatch {
		return state.BracketMatch{ID: id, SideA: a, SideAID: a, SideB: b, SideBID: b}
	}
	bracket := &state.Bracket{
		Rounds: [][]state.BracketMatch{
			{bm("q0", "p1", "p2"), bm("q1", "p3", "p4")},
			{{ID: "f", SideA: "Winner of r1-m1", SideB: "Winner of r1-m2"}},
		},
		ThirdPlaceMatch: &state.BracketMatch{ID: "bronze"},
		DrawOrder:       []string{"p1", "p2", "p3", "p4"},
	}
	comp := &state.Competition{ID: "ko", Players: []domain.Player{{ID: "p1"}, {ID: "p2"}, {ID: "p3"}, {ID: "p4"}}}
	payload := gin.H{"config": comp, "poolMatches": []state.MatchResult{}, "bracket": bracket}

	keep := map[string]bool{"q1": true}
	cutPayloadToWindow(payload, comp, func(id string) bool { return keep[id] })

	cut := payload["bracket"].(*state.Bracket)
	require.Len(t, cut.Rounds, 2, "every round stays")
	require.Len(t, cut.Rounds[0], 1)
	assert.Equal(t, "q1", cut.Rounds[0][0].ID)
	assert.NotNil(t, cut.Rounds[1], "a round with nothing kept is empty, not null")
	assert.Empty(t, cut.Rounds[1])
	assert.Nil(t, cut.ThirdPlaceMatch, "the bronze goes when it is not kept")
	assert.Empty(t, cut.DrawOrder)
	assert.Equal(t, []state.MatchResult{}, payload["poolMatches"], "an empty list stays a list")
	assert.Equal(t, []string{"p3", "p4"}, playerIDs(comp.Players))
	assert.Equal(t, 4, payload["playerCount"])
	assert.Len(t, bracket.Rounds[0], 2, "the bracket the payload held is left whole")
}

// The counts cover the matches with both sides known: a bye, a "Winner of"
// and a "Pool A-1st" side are not counted.
func TestCountWindowMatches_CountsMatchesWithBothSidesKnown(t *testing.T) {
	pool := []state.MatchResult{
		{ID: "Pool A-0", SideA: "Ann", SideB: "Bea", Status: state.MatchStatusCompleted},
		{ID: "Pool A-1", SideAID: "a", SideBID: "b", Status: state.MatchStatusRunning},
	}
	bracket := &state.Bracket{
		Rounds: [][]state.BracketMatch{
			{
				{ID: "q0", SideA: "Ann", SideB: "", Status: state.MatchStatusCompleted},
				{ID: "q1", SideA: "Pool A-1st", SideB: "Pool B-2nd", Status: state.MatchStatusScheduled},
				{ID: "q2", SideAID: "c", SideBID: "d", Status: state.MatchStatusCompleted},
			},
			{{ID: "f", SideA: "Winner of r1-m1", SideBID: "c", Status: state.MatchStatusScheduled}},
		},
		ThirdPlaceMatch: &state.BracketMatch{ID: "bronze", SideAID: "e", SideBID: "f", Status: state.MatchStatusScheduled},
	}
	assert.Equal(t, viewerWindowCounts{Done: 2, Total: 4}, countWindowMatches(pool, bracket))
	assert.Equal(t, viewerWindowCounts{}, countWindowMatches(nil, nil))
}

func TestCountPoolMatchTotals(t *testing.T) {
	cases := []struct {
		name    string
		matches []state.MatchResult
		want    map[string]int
	}{
		{
			name:    "nil input",
			matches: nil,
			want:    map[string]int{},
		},
		{
			name: "two pools with supplementary bouts excluded",
			matches: []state.MatchResult{
				{ID: "Pool A-0"},
				{ID: "Pool A-1"},
				{ID: "Pool A-TB-1"},
				{ID: "Pool A-DH-1"},
				{ID: "Pool B-0"},
				{ID: "Pool B-1"},
				{ID: "Pool B-2"},
			},
			want: map[string]int{"Pool A": 2, "Pool B": 3},
		},
		{
			name: "hyphenated pool name",
			matches: []state.MatchResult{
				{ID: "Pool A-East-0"},
				{ID: "Pool A-East-TB-0"},
			},
			want: map[string]int{"Pool A-East": 1},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := countPoolMatchTotals(tc.matches)
			require.NotNil(t, got)
			assert.Equal(t, tc.want, got)
		})
	}
}
