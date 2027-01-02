package mobileapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// The competitors (or teams) of every competition of the call world.
var (
	ccAlice = domain.Player{ID: "a1b2c3d4-0000-4000-8000-0000000000c1", Name: "Alice Arai", Dojo: "Aoi Dojo"}
	ccBob   = domain.Player{ID: "a1b2c3d4-0000-4000-8000-0000000000c2", Name: "Bob Baba", Dojo: "Bara Dojo"}
	ccCarol = domain.Player{ID: "a1b2c3d4-0000-4000-8000-0000000000c3", Name: "Carol Chiba", Dojo: "Cho Dojo"}
	ccDan   = domain.Player{ID: "a1b2c3d4-0000-4000-8000-0000000000c4", Name: "Dan Doi", Dojo: "Dai Dojo"}
)

const (
	ccPoolMatch = "Pool A-0"
	ccKOMatch   = "m-r1-0"
	ccFinal     = "m-r2-0"
)

// callWorld is a tournament with one competition of each kind, each on its own
// shiaijo and none started, behind the whole router.
type callWorld struct {
	*leakWorld
}

func buildCallWorld(t *testing.T, mode string) *callWorld {
	t.Helper()
	gin.SetMode(gin.TestMode)
	store := newTempStore(t)
	today := time.Now().Format("02-01-2006")
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name: "Call Taikai", Date: today, Courts: []string{"A", "B", "C", "D", "E", "F", "G"},
		Password: leakPassword, Mode: mode,
	}))
	add := func(c state.Competition) {
		c.Name, c.Date = c.ID, today
		require.NoError(t, store.SaveCompetition(&c))
		require.NoError(t, store.SaveParticipants(c.ID, []domain.Player{ccAlice, ccBob, ccCarol, ccDan}))
		court := c.Courts[0]
		if c.Format == state.CompFormatLeague {
			require.NoError(t, store.SavePoolMatches(c.ID, []state.MatchResult{
				{ID: ccPoolMatch, SideA: ccAlice.Name, SideAID: ccAlice.ID, SideB: ccBob.Name, SideBID: ccBob.ID, Court: court, Status: state.MatchStatusScheduled},
				{ID: "Pool A-1", SideA: ccCarol.Name, SideAID: ccCarol.ID, SideB: ccDan.Name, SideBID: ccDan.ID, Court: court, Status: state.MatchStatusScheduled},
				{ID: "Pool A-2", SideA: ccAlice.Name, SideAID: ccAlice.ID, SideB: ccCarol.Name, SideBID: ccCarol.ID, Court: court, Status: state.MatchStatusScheduled},
			}))
			return
		}
		require.NoError(t, store.SaveBracket(c.ID, &state.Bracket{Rounds: [][]state.BracketMatch{
			{
				{ID: ccKOMatch, SideA: ccAlice.Name, SideAID: ccAlice.ID, SideB: ccBob.Name, SideBID: ccBob.ID, Court: court, Status: state.MatchStatusScheduled},
				{ID: "m-r1-1", SideA: ccCarol.Name, SideAID: ccCarol.ID, SideB: ccDan.Name, SideBID: ccDan.ID, Court: court, Status: state.MatchStatusScheduled},
			},
			{{ID: ccFinal, SideA: "Winner of r1-m0", SideB: "Winner of r1-m1", Court: court, Status: state.MatchStatusScheduled}},
		}}))
	}
	add(state.Competition{ID: "cc-pool", Kind: "individual", Format: state.CompFormatLeague, Status: state.CompStatusPools, Courts: []string{"A"}})
	add(state.Competition{ID: "cc-ko", Kind: "individual", Format: state.CompFormatKnockout, Status: state.CompStatusKnockout, Courts: []string{"B"}})
	add(state.Competition{ID: "cc-engi", Kind: "individual", Engi: true, Format: state.CompFormatKnockout, Status: state.CompStatusKnockout, Courts: []string{"C"}})
	add(state.Competition{ID: "cc-team", Kind: "team", TeamSize: 3, TeamMatchType: state.TeamMatchTypeFixed, Format: state.CompFormatKnockout, Status: state.CompStatusKnockout, Courts: []string{"D"}})
	add(state.Competition{ID: "cc-teamleague", Kind: "team", TeamSize: 3, TeamMatchType: state.TeamMatchTypeFixed, Format: state.CompFormatLeague, Status: state.CompStatusPools, Courts: []string{"E"}})
	add(state.Competition{ID: "cc-kachinuki", Kind: "team", TeamSize: 3, TeamMatchType: state.TeamMatchTypeKachinuki, Format: state.CompFormatLeague, Status: state.CompStatusPools, Courts: []string{"F"}})
	for _, team := range []domain.Player{ccAlice, ccBob} {
		first := strings.Fields(team.Name)[0]
		require.NoError(t, store.SetTeamLineup("cc-kachinuki", domain.TeamLineup{
			TeamID: team.ID, Round: 0,
			Positions: map[domain.Position]string{
				domain.PositionNumbered(1): first + " One", domain.PositionNumbered(2): first + " Two", domain.PositionNumbered(3): first + " Three",
			},
		}, 3))
	}

	eng := engine.New(store)
	res := resources.NewResources(nil, fstest.MapFS{"web-mobile/index.html": {Data: []byte("<html></html>")}})
	r, hub, limiter := NewRouterWithHub(store, eng, res, NewFileVerifier(store), NewHubWithHistory(4000), RouterOptions{})
	t.Cleanup(limiter.Close)
	t.Cleanup(hub.Close)
	// The replay pushes reads starts after the first event, so that one is no
	// match's.
	hub.Broadcast(EventTournamentUpdated, map[string]string{"marker": "call-world"})
	return &callWorld{leakWorld: &leakWorld{r: r, hub: hub, store: store}}
}

// tick is the time of the next tap: now, and always later than the one before.
func (w *callWorld) tick() int64 {
	w.now = max(w.now+1, time.Now().UnixMilli())
	return w.now
}

func ccPath(compID, matchID, door string) string {
	return "/api/competitions/" + compID + "/matches/" + url.PathEscape(matchID) + "/" + door
}

// ccCallBody is the call (or the undo) of a match between Alice and Bob on court.
func ccCallBody(called bool, court string, at int64) map[string]any {
	return map[string]any{"called": called, "court": court, "sideAId": ccAlice.ID, "sideBId": ccBob.ID, "modifiedAt": at}
}

type callAnswer struct {
	Applied     bool               `json:"applied"`
	Reason      string             `json:"reason"`
	Message     string             `json:"message"`
	ServerNowMs int64              `json:"serverNowMs"`
	Match       *state.MatchResult `json:"match"`
}

// put sends the organiser's called request and reads its 200.
func (w *callWorld) put(t *testing.T, compID, matchID string, body map[string]any) callAnswer {
	t.Helper()
	rec := w.admin(http.MethodPut, ccPath(compID, matchID, "called"), body)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var out callAnswer
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out), rec.Body.String())
	return out
}

// stored is the match as the store holds it.
func (w *callWorld) stored(t *testing.T, compID, matchID string) *state.MatchResult {
	t.Helper()
	m, found, err := readStoredMatch(w.store, compID, matchID)
	require.NoError(t, err)
	require.True(t, found, "%s holds %s", compID, matchID)
	return m
}

// ccPush is the match of one match_updated event.
type ccPush struct {
	seq    int64
	raw    string
	result map[string]json.RawMessage
}

// pushes are the match_updated events the hub sent about a match, oldest first.
func (w *callWorld) pushes(t *testing.T, compID, matchID string) []ccPush {
	t.Helper()
	ch, entries, _, _ := w.hub.subscribeWithReplay(1)
	require.NotNil(t, ch)
	defer w.hub.Unsubscribe(ch)
	var out []ccPush
	for _, e := range entries {
		if e.typ != EventMatchUpdated || e.compID != compID {
			continue
		}
		var env struct {
			Data struct {
				MatchID string                     `json:"matchId"`
				Result  map[string]json.RawMessage `json:"result"`
			} `json:"data"`
		}
		require.NoError(t, json.Unmarshal([]byte(e.payload), &env), e.payload)
		if env.Data.MatchID == matchID {
			out = append(out, ccPush{seq: e.seq, raw: e.payload, result: env.Data.Result})
		}
	}
	return out
}

// onEachCallHome runs fn on a waiting pool match and on a waiting knockout
// match, each between Alice and Bob.
func onEachCallHome(t *testing.T, fn func(t *testing.T, w *callWorld, compID, matchID, court string)) {
	t.Helper()
	t.Run("pool", func(t *testing.T) {
		fn(t, buildCallWorld(t, state.TournamentModeOfficiated), "cc-pool", ccPoolMatch, "A")
	})
	t.Run("knockout", func(t *testing.T) {
		fn(t, buildCallWorld(t, state.TournamentModeOfficiated), "cc-ko", ccKOMatch, "B")
	})
}

func TestCourtCall_CallAndUndoAreRecordedAnsweredAndPushed(t *testing.T) {
	onEachCallHome(t, func(t *testing.T, w *callWorld, compID, matchID, court string) {
		at := w.tick()
		// The console's shiaijo in the other letter case is the same shiaijo.
		a := w.put(t, compID, matchID, ccCallBody(true, strings.ToLower(court), at))
		want := &state.CourtCall{On: true, At: at, Court: court, SideAID: ccAlice.ID, SideBID: ccBob.ID}
		assert.True(t, a.Applied)
		assert.Empty(t, a.Reason)
		require.NotNil(t, a.Match)
		assert.Equal(t, want, a.Match.Call)
		assert.Equal(t, court, a.Match.Court, "the answer names the shiaijo, on a knockout match too")
		assert.Equal(t, want, w.stored(t, compID, matchID).Call)
		sent := w.pushes(t, compID, matchID)
		require.Len(t, sent, 1)
		callJSON, err := json.Marshal(want)
		require.NoError(t, err)
		assert.JSONEq(t, string(callJSON), string(sent[0].result["call"]), "the live event carries the call")

		// The same call sent again, its answer lost, is recorded and announces
		// nothing.
		a = w.put(t, compID, matchID, ccCallBody(true, court, at))
		assert.True(t, a.Applied)
		assert.Equal(t, want, a.Match.Call)
		assert.Len(t, w.pushes(t, compID, matchID), 1, "nothing changed, so nothing is pushed")

		undoAt := w.tick()
		a = w.put(t, compID, matchID, ccCallBody(false, court, undoAt))
		assert.True(t, a.Applied)
		require.NotNil(t, a.Match.Call)
		assert.False(t, a.Match.Call.On)
		assert.Equal(t, undoAt, w.stored(t, compID, matchID).Call.At)
		sent = w.pushes(t, compID, matchID)
		require.Len(t, sent, 2)
		assert.Contains(t, string(sent[1].result["call"]), `"on":false`)

		// A call is not part of the fight: no history, no result stamp.
		history, err := w.store.LoadMatchHistory(compID, matchID)
		require.NoError(t, err)
		assert.Empty(t, history)
		log, err := w.store.LoadScoreLog(compID, matchID)
		require.NoError(t, err)
		assert.Empty(t, log)
		m := w.stored(t, compID, matchID)
		assert.Zero(t, m.ModifiedAt)
		assert.Empty(t, m.GroupStamps)
	})
}

// The mark remembers the announcement made with the call, so any console can
// take it down (admin_shiaijo_calls.jsx).
func TestCourtCall_TheMarkRemembersTheAnnouncement(t *testing.T) {
	onEachCallHome(t, func(t *testing.T, w *callWorld, compID, matchID, court string) {
		const annID = "a1b2c3d4-0000-4000-8000-0000000000e1"
		body := ccCallBody(true, court, w.tick())
		body["announcementId"] = annID
		a := w.put(t, compID, matchID, body)
		require.True(t, a.Applied, a.Message)
		assert.Equal(t, annID, a.Match.Call.AnnouncementID)
		assert.Equal(t, annID, w.stored(t, compID, matchID).Call.AnnouncementID)
		sent := w.pushes(t, compID, matchID)
		require.Len(t, sent, 1)
		assert.Contains(t, sent[0].raw, annID, "every console learns it")

		body = ccCallBody(true, court, w.tick())
		body["announcementId"] = "ann-1"
		rec := w.admin(http.MethodPut, ccPath(compID, matchID, "called"), body)
		assert.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	})
}

func TestCourtCall_LogLineNamesTheMatchAndNoCompetitor(t *testing.T) {
	w := buildCallWorld(t, state.TournamentModeOfficiated)
	logs := captureLog(t)
	lines := func() []string {
		var out []string
		for _, l := range strings.Split(logs.String(), "\n") {
			if strings.Contains(l, "cc-pool/"+ccPoolMatch) {
				out = append(out, l)
			}
		}
		return out
	}
	at := w.tick()
	w.put(t, "cc-pool", ccPoolMatch, ccCallBody(true, "A", at))
	w.put(t, "cc-pool", ccPoolMatch, ccCallBody(true, "A", at))   // sent again
	w.put(t, "cc-pool", ccPoolMatch, ccCallBody(true, "A", at-1)) // refused
	got := lines()
	require.Len(t, got, 1, "one line per call that changed the match")
	assert.Contains(t, got[0], "called to shiaijo A")
	w.put(t, "cc-pool", ccPoolMatch, ccCallBody(false, "A", w.tick()))
	got = lines()
	require.Len(t, got, 2)
	assert.Contains(t, got[1], "call undone on shiaijo A")
	for _, l := range got {
		for _, s := range []string{"Alice", "Bob", "Aoi", "Bara", ccAlice.ID, ccBob.ID} {
			assert.NotContains(t, l, s)
		}
	}
}

// Every refusal is a 200 the outbox never sends again, with the match as
// stored, and it changes and announces nothing.
func TestCourtCall_Refusals(t *testing.T) {
	type refusal struct {
		name     string
		before   func(t *testing.T, w *callWorld, compID, matchID, court string)
		body     func(w *callWorld, court string) map[string]any
		reason   string
		contains string
	}
	bar := func(t *testing.T, w *callWorld, compID string) {
		require.NoError(t, w.store.SetCompetitorStatus(compID, domain.CompetitorStatus{
			PlayerID: ccBob.ID, Eligible: false, Reason: "kiken", MatchID: "another-match",
		}))
	}
	start := func(t *testing.T, w *callWorld, compID, matchID string) {
		w.score(t, compID, matchID, map[string]any{"status": "running", "startOnly": true})
	}
	call := func(w *callWorld, court string) map[string]any { return ccCallBody(true, court, w.tick()) }
	cases := []refusal{
		{
			name: "older than the mark",
			before: func(t *testing.T, w *callWorld, compID, matchID, court string) {
				w.put(t, compID, matchID, ccCallBody(false, court, w.tick()))
			},
			body:   func(w *callWorld, court string) map[string]any { return ccCallBody(true, court, w.now-1) },
			reason: engine.CourtCallSuperseded, contains: "changed after it was called here",
		},
		{
			name:   "another shiaijo",
			body:   func(w *callWorld, _ string) map[string]any { return ccCallBody(true, "G", w.tick()) },
			reason: engine.CourtCallSuperseded, contains: "is now on shiaijo",
		},
		{
			name: "another competitor",
			body: func(w *callWorld, court string) map[string]any {
				b := ccCallBody(true, court, w.tick())
				b["sideBId"] = ccDan.ID
				return b
			},
			reason: engine.CourtCallSuperseded, contains: "different competitors",
		},
		{
			name: "no competitor ids",
			body: func(w *callWorld, court string) map[string]any {
				b := ccCallBody(true, court, w.tick())
				b["sideAId"], b["sideBId"] = "", ""
				return b
			},
			reason: engine.CourtCallSuperseded, contains: "different competitors",
		},
		{
			name:   "running",
			before: func(t *testing.T, w *callWorld, compID, matchID, _ string) { start(t, w, compID, matchID) },
			body:   call, reason: engine.CourtCallNotCallable, contains: "already started",
		},
		{
			name: "finished",
			before: func(t *testing.T, w *callWorld, compID, matchID, _ string) {
				start(t, w, compID, matchID)
				w.score(t, compID, matchID, map[string]any{"status": "completed", "winner": ccAlice.Name, "winnerId": ccAlice.ID, "ipponsA": []string{"M"}})
			},
			body: call, reason: engine.CourtCallNotCallable, contains: "already finished",
		},
		{
			name:   "a barred competitor",
			before: func(t *testing.T, w *callWorld, compID, _, _ string) { bar(t, w, compID) },
			body:   call, reason: engine.CourtCallNotCallable, contains: "Bob Baba withdrew in another-match and cannot fight again",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			onEachCallHome(t, func(t *testing.T, w *callWorld, compID, matchID, court string) {
				if tc.before != nil {
					tc.before(t, w, compID, matchID, court)
				}
				before, pushed := w.stored(t, compID, matchID), len(w.pushes(t, compID, matchID))
				a := w.put(t, compID, matchID, tc.body(w, court))
				assert.False(t, a.Applied)
				assert.Equal(t, tc.reason, a.Reason)
				assert.Contains(t, a.Message, tc.contains)
				require.NotNil(t, a.Match, "the console that asked is shown the match as it is")
				assert.Equal(t, before.Status, a.Match.Status)
				assert.Equal(t, before.Call, a.Match.Call)
				assert.Equal(t, before, w.stored(t, compID, matchID), "nothing is written")
				assert.Len(t, w.pushes(t, compID, matchID), pushed, "nothing is pushed")
			})
		})
	}

	t.Run("a match whose competitors are not known yet", func(t *testing.T) {
		w := buildCallWorld(t, state.TournamentModeOfficiated)
		a := w.put(t, "cc-ko", ccFinal, map[string]any{"called": true, "court": "B", "sideAId": "", "sideBId": "", "modifiedAt": w.tick()})
		assert.False(t, a.Applied)
		assert.Equal(t, engine.CourtCallNotCallable, a.Reason)
		assert.Contains(t, a.Message, "does not have both competitors yet")
	})

	t.Run("a match with no shiaijo", func(t *testing.T) {
		onEachCallHome(t, func(t *testing.T, w *callWorld, compID, matchID, _ string) {
			require.NoError(t, w.store.WithTransaction(compID, func(tx state.StoreTx) error {
				if compID == "cc-pool" {
					_, err := tx.UpdatePoolMatchByID(compID, matchID, func(m *state.MatchResult) error {
						m.Court = ""
						return nil
					})
					return err
				}
				_, err := tx.UpdateBracketMatchByID(compID, matchID, func(m *state.BracketMatch) {
					m.Court = ""
				})
				return err
			}))
			a := w.put(t, compID, matchID, ccCallBody(true, "", w.tick()))
			assert.False(t, a.Applied)
			assert.Equal(t, engine.CourtCallNotCallable, a.Reason)
			assert.Contains(t, a.Message, "Give it a shiaijo first.")
			assert.Nil(t, w.stored(t, compID, matchID).Call)

			undo := w.put(t, compID, matchID, ccCallBody(false, "", w.tick()))
			assert.True(t, undo.Applied, undo.Message)
		})
	})

	t.Run("the undo of a barred competitor's call is recorded", func(t *testing.T) {
		onEachCallHome(t, func(t *testing.T, w *callWorld, compID, matchID, court string) {
			w.put(t, compID, matchID, ccCallBody(true, court, w.tick()))
			bar(t, w, compID)
			a := w.put(t, compID, matchID, ccCallBody(false, court, w.tick()))
			assert.True(t, a.Applied)
			assert.False(t, a.Match.Call.On)
		})
	})

	t.Run("a stamp ahead of the server's clock", func(t *testing.T) {
		w := buildCallWorld(t, state.TournamentModeOfficiated)
		a := w.put(t, "cc-pool", ccPoolMatch, ccCallBody(true, "A", time.Now().Add(time.Minute).UnixMilli()))
		assert.False(t, a.Applied)
		assert.Equal(t, "clock_skew", a.Reason)
		assert.Nil(t, w.stored(t, "cc-pool", ccPoolMatch).Call)
	})
}

func TestCourtCall_BadRequestsAndUnknownMatches(t *testing.T) {
	w := buildCallWorld(t, state.TournamentModeOfficiated)
	with := func(k string, v any) map[string]any {
		b := ccCallBody(true, "A", time.Now().UnixMilli())
		if v == nil {
			delete(b, k)
		} else {
			b[k] = v
		}
		return b
	}
	undoWithAnnouncement := ccCallBody(false, "A", time.Now().UnixMilli())
	undoWithAnnouncement["announcementId"] = "a1b2c3d4-0000-4000-8000-0000000000e1"
	long := strings.Repeat("x", 1000)
	for _, tc := range []struct {
		name, comp, match string
		body              any
		want              int
		contains          string
	}{
		{"no body", "cc-pool", ccPoolMatch, nil, http.StatusBadRequest, ""},
		{"not an object", "cc-pool", ccPoolMatch, "called", http.StatusBadRequest, ""},
		{"called left out", "cc-pool", ccPoolMatch, with("called", nil), http.StatusBadRequest, ""},
		{"called as a word", "cc-pool", ccPoolMatch, with("called", "yes"), http.StatusBadRequest, ""},
		{"court left out", "cc-pool", ccPoolMatch, with("court", nil), http.StatusBadRequest, "court"},
		{"sideAId left out", "cc-pool", ccPoolMatch, with("sideAId", nil), http.StatusBadRequest, "sideAId"},
		{"sideBId left out", "cc-pool", ccPoolMatch, with("sideBId", nil), http.StatusBadRequest, "sideBId"},
		{"an undo with an announcementId", "cc-pool", ccPoolMatch, undoWithAnnouncement, http.StatusBadRequest, "announcementId"},
		{"no stamp", "cc-pool", ccPoolMatch, with("modifiedAt", nil), http.StatusBadRequest, ""},
		{"a negative stamp", "cc-pool", ccPoolMatch, with("modifiedAt", -1), http.StatusBadRequest, ""},
		{"a long shiaijo", "cc-pool", ccPoolMatch, with("court", long), http.StatusBadRequest, ""},
		{"a long first competitor", "cc-pool", ccPoolMatch, with("sideAId", long), http.StatusBadRequest, ""},
		{"a long second competitor", "cc-pool", ccPoolMatch, with("sideBId", long), http.StatusBadRequest, ""},
		{"a long match", "cc-pool", long, with("", nil), http.StatusBadRequest, ""},
		{"a competition id no competition has", "..bad", ccPoolMatch, with("", nil), http.StatusBadRequest, ""},
		{"an unknown competition", "nowhere", ccPoolMatch, with("", nil), http.StatusNotFound, ""},
		{"an unknown match", "cc-pool", "Pool Z-9", with("", nil), http.StatusNotFound, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := w.admin(http.MethodPut, ccPath(tc.comp, tc.match, "called"), tc.body)
			assert.Equal(t, tc.want, rec.Code, rec.Body.String())
			assert.Contains(t, rec.Body.String(), `"error"`)
			if tc.contains != "" {
				assert.Contains(t, rec.Body.String(), tc.contains)
			}
		})
	}
	assert.Nil(t, w.stored(t, "cc-pool", ccPoolMatch).Call)
}

// A call records no result, so a draw-ready competition stays draw-ready, with
// its draw still open to a swap or a discard.
func TestCourtCall_NeverStartsADrawReadyCompetition(t *testing.T) {
	onEachCallHome(t, func(t *testing.T, w *callWorld, compID, matchID, court string) {
		comp, err := w.store.LoadCompetition(compID)
		require.NoError(t, err)
		comp.Status = state.CompStatusDrawReady
		require.NoError(t, w.store.SaveCompetition(comp))
		require.True(t, w.put(t, compID, matchID, ccCallBody(true, court, w.tick())).Applied)
		comp, err = w.store.LoadCompetition(compID)
		require.NoError(t, err)
		assert.Equal(t, state.CompStatusDrawReady, comp.Status)
		assert.False(t, leakHubHolds(w.hub, string(EventCompetitionStarted)))
	})
}

func TestCourtCall_EveryPublicReadCarriesIt(t *testing.T) {
	w := buildCallWorld(t, state.TournamentModeOfficiated)
	at := map[string]int64{"cc-pool": w.tick(), "cc-ko": w.tick()}
	w.put(t, "cc-pool", ccPoolMatch, ccCallBody(true, "A", at["cc-pool"]))
	w.put(t, "cc-ko", ccKOMatch, ccCallBody(true, "B", at["cc-ko"]))

	type item struct {
		Config      state.Competition   `json:"config"`
		PoolMatches []state.MatchResult `json:"poolMatches"`
		Bracket     *state.Bracket      `json:"bracket"`
	}
	check := func(t *testing.T, compID string, it item) {
		t.Helper()
		if compID == "cc-pool" {
			for i := range it.PoolMatches {
				if m := &it.PoolMatches[i]; m.ID == ccPoolMatch {
					assert.True(t, m.IsCalled())
					assert.Equal(t, at[compID], m.Call.At)
					return
				}
			}
			t.Errorf("%s: %s is not in the answer", compID, ccPoolMatch)
			return
		}
		require.NotNil(t, it.Bracket, compID)
		m := it.Bracket.MatchByID(ccKOMatch)
		require.NotNil(t, m)
		assert.True(t, m.IsCalled())
		assert.Equal(t, at[compID], m.Call.At)
	}
	list := func(t *testing.T, path string, want ...string) {
		t.Helper()
		rec := w.do(http.MethodGet, path, nil, nil)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var items []item
		if rec.Body.Bytes()[0] == '[' {
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &items))
		} else {
			var feed struct {
				Competitions []item `json:"competitions"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &feed))
			items = feed.Competitions
		}
		seen := map[string]bool{}
		for _, it := range items {
			for _, id := range want {
				if it.Config.ID == id {
					check(t, id, it)
					seen[id] = true
				}
			}
		}
		assert.Len(t, seen, len(want), "%s holds %v", path, want)
	}
	t.Run("the court feed the consoles and the hall screens read", func(t *testing.T) {
		list(t, "/api/viewer/court/A/matches", "cc-pool")
		list(t, "/api/viewer/court/B/matches", "cc-ko")
	})
	t.Run("the competitions", func(t *testing.T) { list(t, "/api/viewer/competitions", "cc-pool", "cc-ko") })
	t.Run("the home page's window", func(t *testing.T) { list(t, "/api/viewer/window", "cc-pool", "cc-ko") })
	t.Run("one competition", func(t *testing.T) {
		for _, id := range []string{"cc-pool", "cc-ko"} {
			var it item
			require.NoError(t, json.Unmarshal([]byte(w.viewerRead(t, id, nil)), &it))
			check(t, id, it)
		}
	})
}

// score sends the organiser's /score write of the match between Alice and Bob.
func (w *callWorld) score(t *testing.T, compID, matchID string, fields map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	rec := w.admin(http.MethodPut, ccPath(compID, matchID, "score"), w.scoreBody(matchID, fields))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	return rec
}

func (w *callWorld) scoreBody(matchID string, fields map[string]any) map[string]any {
	body := map[string]any{
		"id": matchID, "sideA": ccAlice.Name, "sideAId": ccAlice.ID, "sideB": ccBob.Name, "sideBId": ccBob.ID,
		"modifiedAt": w.tick(),
	}
	for k, v := range fields {
		body[k] = v
	}
	return body
}

// ccDoor is one write of a called match through a door.
type ccDoor struct {
	name, method, door string
	body               func(w *callWorld) any
	// answers: the 200 holds the match.
	answers bool
	// namesOnly: the push names the match and carries no copy of it, so every
	// screen reads the match again.
	namesOnly bool
}

// Every door that answers or pushes a match says whether it is called, so no
// screen reads "not called" from a write that left the mark out, and a match
// that started is never still called.
func TestCourtCall_EveryDoorCarriesTheCall(t *testing.T) {
	score := func(name, matchID string, fields map[string]any) ccDoor {
		return ccDoor{name, http.MethodPut, "score", func(w *callWorld) any { return w.scoreBody(matchID, fields) }, true, false}
	}
	start := func(matchID string) ccDoor {
		return score("start", matchID, map[string]any{"status": "running", "startOnly": true})
	}
	bouts := func(decided ...string) []map[string]any {
		out := make([]map[string]any, 0, len(decided))
		for i, by := range decided {
			row := map[string]any{"position": i + 1, "sideA": "", "sideB": "", "ipponsA": []string{}, "ipponsB": []string{}, "winner": "", "decision": "hikiwake"}
			if by == "A" {
				row["ipponsA"], row["winner"], row["decision"] = []string{"M", "K"}, ccAlice.Name, "fought"
			}
			out = append(out, row)
		}
		return out
	}
	decision := func(kind string) ccDoor {
		return ccDoor{kind, http.MethodPost, "decision", func(w *callWorld) any {
			return map[string]any{"decision": kind, "decisionBy": "aka", "modifiedAt": w.tick(), "sideAId": ccAlice.ID, "sideBId": ccBob.ID}
		}, true, false}
	}
	plain := func(name, method, door string, body any, namesOnly bool) ccDoor {
		return ccDoor{name, method, door, func(*callWorld) any { return body }, false, namesOnly}
	}
	requeue := plain("send back to queue", http.MethodPost, "revert-to-queue", nil, true)
	reopen := plain("reopen", http.MethodPost, "reopen", map[string]any{}, true)
	kachinukiBout := []map[string]any{{
		"position": 1, "sideA": "Alice One", "sideB": "Bob One", "ipponsA": []string{"M", "K"}, "ipponsB": []string{},
		"winner": "Alice One", "decision": "fought",
	}}

	for _, tc := range []struct {
		name, comp, match, court string
		doors                    []ccDoor
	}{
		{"individual pool", "cc-pool", ccPoolMatch, "A", []ccDoor{
			start(ccPoolMatch),
			{"tap", http.MethodPost, "score-events", func(w *callWorld) any {
				return map[string]any{"session": "cc", "events": []map[string]any{seTap("cc-1", 1, w.tick(), "a", "M")}}
			}, true, false},
			score("finish", ccPoolMatch, map[string]any{"status": "completed", "winner": ccAlice.Name, "winnerId": ccAlice.ID, "ipponsA": []string{"M"}}),
		}},
		{"individual pool, a decision reopened and sent back", "cc-pool", ccPoolMatch, "A", []ccDoor{
			start(ccPoolMatch), decision("kiken"), reopen, requeue,
		}},
		{"individual knockout", "cc-ko", ccKOMatch, "B", []ccDoor{
			start(ccKOMatch), requeue, start(ccKOMatch), decision("kiken"), reopen,
			score("finish", ccKOMatch, map[string]any{"status": "completed", "winner": ccAlice.Name, "winnerId": ccAlice.ID, "ipponsA": []string{"M"}}),
		}},
		{"a decision before the start", "cc-ko", ccKOMatch, "B", []ccDoor{decision("fusenpai")}},
		{"a pool decision before the start", "cc-pool", ccPoolMatch, "A", []ccDoor{decision("fusenpai")}},
		{"a move to another shiaijo", "cc-ko", ccKOMatch, "B", []ccDoor{plain("move", http.MethodPut, "court", map[string]any{"court": "G"}, false)}},
		{"engi", "cc-engi", ccKOMatch, "C", []ccDoor{
			start(ccKOMatch),
			score("count", ccKOMatch, map[string]any{"status": "running", "flagsA": 1, "flagsB": 1}),
			score("finish", ccKOMatch, map[string]any{"status": "completed", "flagsA": 2, "flagsB": 1}),
		}},
		{"an engi finish before the start", "cc-engi", ccKOMatch, "C", []ccDoor{
			score("finish", ccKOMatch, map[string]any{"status": "completed", "flagsA": 2, "flagsB": 1}),
		}},
		{"a representative bout", "cc-team", ccKOMatch, "D", []ccDoor{
			start(ccKOMatch),
			score("bouts", ccKOMatch, map[string]any{"status": "running", "subResults": bouts("", "", "")}),
			{"add", http.MethodPost, "daihyosen", func(w *callWorld) any { return map[string]any{"modifiedAt": w.tick()} }, true, false},
			{"remove", http.MethodDelete, "daihyosen", func(w *callWorld) any { return map[string]any{"modifiedAt": w.tick()} }, true, false},
		}},
		{"quick score", "cc-teamleague", ccPoolMatch, "E", []ccDoor{
			{"quick score", http.MethodPut, "quick-score", func(*callWorld) any {
				return map[string]any{"sideA": ccAlice.Name, "sideB": ccBob.Name, "teamAWins": 2, "teamBWins": 1}
			}, true, true},
		}},
		{"kachinuki", "cc-kachinuki", ccPoolMatch, "F", []ccDoor{
			start(ccPoolMatch),
			score("record bout", ccPoolMatch, map[string]any{"status": "running", "kachinukiBoutFinal": true, "subResults": kachinukiBout}),
			{"remove the pairing", http.MethodDelete, "kachinuki-bout", func(*callWorld) any { return nil }, true, false},
			score("end", ccPoolMatch, map[string]any{"status": "completed", "winner": ccAlice.Name, "winnerId": ccAlice.ID, "decision": "kachinuki-exhaustion", "subResults": kachinukiBout}),
			reopen,
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := buildCallWorld(t, state.TournamentModeOfficiated)
			require.True(t, w.put(t, tc.comp, tc.match, ccCallBody(true, tc.court, w.tick())).Applied)
			for i, d := range tc.doors {
				before := w.pushes(t, tc.comp, tc.match)
				rec := w.admin(d.method, ccPath(tc.comp, tc.match, d.door), d.body(w))
				require.Equal(t, http.StatusOK, rec.Code, "%d %s: %s", i, d.name, rec.Body.String())
				stored := w.stored(t, tc.comp, tc.match)
				require.NotNil(t, stored.Call, "%d %s keeps the mark's time", i, d.name)
				assert.False(t, stored.Call.On, "%d %s ends the call", i, d.name)
				if d.answers {
					assertAnswerNotCalled(t, d.name, rec.Body.Bytes(), stored.Call)
				}
				if d.namesOnly {
					sent := w.pushes(t, tc.comp, tc.match)
					require.Greater(t, len(sent), len(before), "%d %s is pushed", i, d.name)
					assert.Nil(t, sent[len(sent)-1].result, "%d %s pushes no copy of the match", i, d.name)
					continue
				}
				w.requirePushedAsStored(t, tc.comp, tc.match, before, stored.Call)
			}
		})
	}

	t.Run("bulk score", func(t *testing.T) {
		w := buildCallWorld(t, state.TournamentModeOfficiated)
		w.put(t, "cc-pool", ccPoolMatch, ccCallBody(true, "A", w.tick()))
		before := w.pushes(t, "cc-pool", ccPoolMatch)
		rec := w.admin(http.MethodPost, "/api/competitions/cc-pool/matches/bulk-score", []map[string]any{
			w.scoreBody(ccPoolMatch, map[string]any{"status": "completed", "winner": ccAlice.Name, "winnerId": ccAlice.ID, "ipponsA": []string{"M"}}),
		})
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.Contains(t, rec.Body.String(), `"succeeded":1`)
		stored := w.stored(t, "cc-pool", ccPoolMatch)
		assert.False(t, stored.Call.On)
		w.requirePushedAsStored(t, "cc-pool", ccPoolMatch, before, stored.Call)
	})

	// Its answer lost, a representative bout's add or removal is sent again
	// and answered from the match as stored rather than from the write.
	t.Run("a representative bout sent again", func(t *testing.T) {
		w := buildCallWorld(t, state.TournamentModeOfficiated)
		w.put(t, "cc-team", ccKOMatch, ccCallBody(true, "D", w.tick()))
		w.score(t, "cc-team", ccKOMatch, map[string]any{"status": "running", "subResults": bouts("", "", "")})
		for _, d := range []struct{ method, writeID string }{
			{http.MethodPost, "3f0c1a52-9d4e-4b7a-8c21-6e5f0a9b7d11"},
			{http.MethodDelete, "3f0c1a52-9d4e-4b7a-8c21-6e5f0a9b7d12"},
		} {
			body := map[string]any{"modifiedAt": w.tick(), "writeId": d.writeID}
			for _, send := range []string{"first", "again"} {
				rec := w.admin(d.method, ccPath("cc-team", ccKOMatch, "daihyosen"), body)
				require.Equal(t, http.StatusOK, rec.Code, "%s %s: %s", d.method, send, rec.Body.String())
				assertAnswerNotCalled(t, d.method+" "+send, rec.Body.Bytes(), w.stored(t, "cc-team", ccKOMatch).Call)
			}
		}
	})

	t.Run("a write the server did not apply", func(t *testing.T) {
		w := buildCallWorld(t, state.TournamentModeOfficiated)
		w.put(t, "cc-pool", ccPoolMatch, ccCallBody(true, "A", w.tick()))
		early := w.scoreBody(ccPoolMatch, map[string]any{"status": "running", "ipponsA": []string{"K"}, "changed": []string{"points"}})
		w.score(t, "cc-pool", ccPoolMatch, map[string]any{"status": "running", "ipponsA": []string{"M"}})
		rec := w.admin(http.MethodPut, ccPath("cc-pool", ccPoolMatch, "score"), early)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.Contains(t, rec.Body.String(), `"applied":false`)
		assertAnswerNotCalled(t, "a held write", rec.Body.Bytes(), w.stored(t, "cc-pool", ccPoolMatch).Call)
	})
}

// assertAnswerNotCalled finds the match in a door's 200, at the top or under
// match or result, and checks that its call mark matches the stored ended call.
func assertAnswerNotCalled(t *testing.T, door string, body []byte, want *state.CourtCall) {
	t.Helper()
	var wrap struct {
		Match  json.RawMessage `json:"match"`
		Result json.RawMessage `json:"result"`
	}
	require.NoError(t, json.Unmarshal(body, &wrap), "%s: %s", door, body)
	raw := json.RawMessage(body)
	if wrap.Match != nil {
		raw = wrap.Match
	} else if wrap.Result != nil {
		raw = wrap.Result
	}
	var m state.MatchResult
	require.NoError(t, json.Unmarshal(raw, &m), "%s: %s", door, raw)
	require.NotNil(t, m.Call, "%s answers a match with no call: %s", door, raw)
	assert.False(t, m.Call.On, "%s answers a call still marked on: %s", door, raw)
	assert.Equal(t, want, m.Call, "%s answers a different call than stored: %s", door, raw)
}

// requirePushedAsStored waits for a push newer than before whose match carries
// the call the store holds.
func (w *callWorld) requirePushedAsStored(t *testing.T, compID, matchID string, before []ccPush, want *state.CourtCall) {
	t.Helper()
	raw, err := json.Marshal(want)
	require.NoError(t, err)
	var last ccPush
	pushed := func() bool {
		sent := w.pushes(t, compID, matchID)
		if len(sent) <= len(before) {
			return false
		}
		last = sent[len(sent)-1]
		return string(last.result["call"]) == string(raw)
	}
	if !assert.Eventually(t, pushed, 3*time.Second, 10*time.Millisecond, "the push of %s carries %s", matchID, raw) {
		t.Logf("the last push was %s", last.raw)
	}
}

// No score door reads a call from its body: only the called request makes or
// takes back one, so a participant's score write cannot.
func TestCourtCall_AScoreBodyNeverSetsIt(t *testing.T) {
	forged := map[string]any{"on": true, "at": time.Now().UnixMilli(), "court": "A", "sideAId": ccAlice.ID, "sideBId": ccBob.ID}
	anonymous := map[string]string{"X-Tournament-Password": ""}
	organiser := map[string]string{"X-Tournament-Password": leakPassword}
	for _, tc := range []struct {
		name, mode string
		headers    map[string]string
	}{
		{"the organiser", state.TournamentModeOfficiated, organiser},
		{"an anonymous self-run participant", state.TournamentModeSelfRun, anonymous},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := buildCallWorld(t, tc.mode)
			// Never called: the body puts no mark on it.
			rec := w.do(http.MethodPut, ccPath("cc-pool", ccPoolMatch, "score"), tc.headers,
				w.scoreBody(ccPoolMatch, map[string]any{"status": "running", "ipponsA": []string{"M"}, "call": forged}))
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			assert.NotContains(t, rec.Body.String(), `"call"`)
			assert.Nil(t, w.stored(t, "cc-pool", ccPoolMatch).Call)

			// Called: the body neither moves the mark nor takes it off.
			w.put(t, "cc-ko", ccKOMatch, ccCallBody(true, "B", w.tick()))
			rec = w.do(http.MethodPut, ccPath("cc-ko", ccKOMatch, "score"), tc.headers,
				w.scoreBody(ccKOMatch, map[string]any{"status": "running", "startOnly": true, "call": forged}))
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			call := w.stored(t, "cc-ko", ccKOMatch).Call
			require.NotNil(t, call)
			assert.False(t, call.On, "the start ended the call, whatever the body says")
			assert.Equal(t, "B", call.Court)
		})
	}

	t.Run("bulk and quick score", func(t *testing.T) {
		w := buildCallWorld(t, state.TournamentModeOfficiated)
		rec := w.admin(http.MethodPost, "/api/competitions/cc-pool/matches/bulk-score", []map[string]any{
			w.scoreBody(ccPoolMatch, map[string]any{"status": "scheduled", "call": forged}),
		})
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		assert.Nil(t, w.stored(t, "cc-pool", ccPoolMatch).Call)
		rec = w.admin(http.MethodPut, ccPath("cc-teamleague", ccPoolMatch, "quick-score"), map[string]any{
			"sideA": ccAlice.Name, "sideB": ccBob.Name, "teamAWins": 2, "teamBWins": 1, "call": forged,
		})
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		assert.Nil(t, w.stored(t, "cc-teamleague", ccPoolMatch).Call)
	})
}

// Calling a match is the organiser's in both modes: a participant's page, or a
// device with an old password, changes nothing.
func TestCourtCall_OrganiserOnlyInBothModes(t *testing.T) {
	for _, mode := range []string{state.TournamentModeOfficiated, state.TournamentModeSelfRun} {
		t.Run(mode, func(t *testing.T) {
			w := buildCallWorld(t, mode)
			for name, headers := range map[string]map[string]string{
				"no password":  nil,
				"an empty one": {"X-Tournament-Password": ""},
				"a wrong one":  {"X-Tournament-Password": "not-" + leakPassword},
			} {
				rec := w.do(http.MethodPut, ccPath("cc-pool", ccPoolMatch, "called"), headers, ccCallBody(true, "A", w.tick()))
				assert.Equal(t, http.StatusUnauthorized, rec.Code, "%s: %s", name, rec.Body.String())
			}
			assert.Nil(t, w.stored(t, "cc-pool", ccPoolMatch).Call)
			assert.True(t, w.put(t, "cc-pool", ccPoolMatch, ccCallBody(true, "A", w.tick())).Applied)
		})
	}
}
