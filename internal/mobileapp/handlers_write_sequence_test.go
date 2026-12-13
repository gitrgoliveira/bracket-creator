package mobileapp

// bc-cdrn: POST /api/write-sequence replays a court console's waiting writes
// through the app's own router, one part after the other, and stops at the
// first refusal. These tests run it on the full router (NewRouterWithHub),
// so every part passes the auth, the rate limiter and the doors exactly as
// the same requests sent alone do, and compare the two.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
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
	bctest "github.com/gitrgoliveira/bracket-creator/internal/test"
)

const (
	wsPassword = "pw"
	wsPool     = "ws-pool"
	wsKO       = "ws-ko"

	wsCarol   = "Carol"
	wsCarolID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
	wsDan     = "Dan"
	wsDanID   = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
	wsEve     = "Eve"
	wsEveID   = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
)

// wsWorld is one tournament on the full router: an officiated tournament
// (password "pw") with shiaijo A, a league (Alice, Bob and Carol, every match
// scheduled on A) and a knockout final (Dan v Eve, scheduled on A).
type wsWorld struct {
	r     http.Handler
	store *state.Store
	hub   *Hub
}

func newWSWorld(t *testing.T) *wsWorld {
	t.Helper()
	store := newTempStore(t)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: wsPassword, Courts: []string{"A"}, Mode: state.TournamentModeOfficiated}))
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: wsPool, Name: wsPool, Kind: "individual", Format: state.CompFormatLeague,
		Status: state.CompStatusPools, Courts: []string{"A"},
	}))
	require.NoError(t, store.SaveParticipants(wsPool, []domain.Player{
		{ID: mgAliceID, Name: mgAlice, Dojo: "D1"},
		{ID: mgBobID, Name: mgBob, Dojo: "D2"},
		{ID: wsCarolID, Name: wsCarol, Dojo: "D3"},
	}))
	require.NoError(t, store.SavePoolMatches(wsPool, []state.MatchResult{
		{ID: "Pool A-0", SideA: mgAlice, SideAID: mgAliceID, SideB: mgBob, SideBID: mgBobID, Court: "A", Status: state.MatchStatusScheduled},
		{ID: "Pool A-1", SideA: mgBob, SideAID: mgBobID, SideB: mgAlice, SideBID: mgAliceID, Court: "A", Status: state.MatchStatusScheduled},
		{ID: "Pool A-2", SideA: mgAlice, SideAID: mgAliceID, SideB: wsCarol, SideBID: wsCarolID, Court: "A", Status: state.MatchStatusScheduled},
		{ID: "Pool A-3", SideA: mgBob, SideAID: mgBobID, SideB: wsCarol, SideBID: wsCarolID, Court: "A", Status: state.MatchStatusScheduled},
	}))
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: wsKO, Name: wsKO, Kind: "individual", Status: state.CompStatusKnockout, Courts: []string{"A"},
	}))
	require.NoError(t, store.SaveParticipants(wsKO, []domain.Player{
		{ID: wsDanID, Name: wsDan, Dojo: "D4"},
		{ID: wsEveID, Name: wsEve, Dojo: "D5"},
	}))
	require.NoError(t, store.SaveBracket(wsKO, &state.Bracket{Rounds: [][]state.BracketMatch{{
		{ID: "m-r1-0", SideA: wsDan, SideAID: wsDanID, SideB: wsEve, SideBID: wsEveID, Court: "A", Status: state.MatchStatusScheduled},
	}}}))

	hub := NewHub()
	t.Cleanup(hub.Close)
	res := resources.NewResources(nil, fstest.MapFS{"web-mobile/index.html": {Data: []byte("<html></html>")}})
	r, _, limiter := NewRouterWithHub(store, engine.New(store), res, nil, hub, RouterOptions{})
	t.Cleanup(limiter.Close)
	return &wsWorld{r: r, store: store, hub: hub}
}

// wsPart is one part of a sequence.
func wsPart(door, comp, match string, body map[string]any) map[string]any {
	return map[string]any{"door": door, "competitionId": comp, "matchId": match, "body": body}
}

func wsStart(comp, match, a, aID, b, bID string, stamp int64, writeID string) map[string]any {
	return wsPart("score", comp, match, map[string]any{
		"sideA": a, "sideAId": aID, "sideB": b, "sideBId": bID, "status": "running", "startOnly": true,
		"ipponsA": []string{}, "ipponsB": []string{}, "changed": []string{"result"},
		"modifiedAt": stamp, "writeId": writeID,
	})
}

func wsFinish(comp, match, a, aID, b, bID string, ipponsA, ipponsB []string, winner string, stamp int64, writeID string) map[string]any {
	return wsPart("score", comp, match, map[string]any{
		"sideA": a, "sideAId": aID, "sideB": b, "sideBId": bID, "status": "completed", "winner": winner,
		"ipponsA": ipponsA, "ipponsB": ipponsB, "modifiedAt": stamp, "writeId": writeID,
	})
}

func wsTaps(comp, match string, events ...map[string]any) map[string]any {
	return wsPart("events", comp, match, map[string]any{"session": "court-a", "events": events})
}

func wsDecision(comp, match, decision, by, aID, bID string, stamp int64, writeID string) map[string]any {
	return wsPart("decision", comp, match, map[string]any{
		"decision": decision, "decisionBy": by, "sideAId": aID, "sideBId": bID,
		"modifiedAt": stamp, "writeId": writeID,
	})
}

type wsAnswer struct {
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

// sequence posts the parts as one write sequence with the password given.
func (w *wsWorld) sequence(t *testing.T, password string, parts ...map[string]any) (int, []wsAnswer, string) {
	t.Helper()
	rec := w.post(t, http.MethodPost, "/api/write-sequence", password, map[string]any{"parts": parts})
	var out struct {
		Answers []wsAnswer `json:"answers"`
	}
	if rec.Code == http.StatusOK {
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out), rec.Body.String())
	}
	return rec.Code, out.Answers, rec.Body.String()
}

// alone sends each part as the request of its own door, in order, stopping
// as the sequence does.
func (w *wsWorld) alone(t *testing.T, parts ...map[string]any) []wsAnswer {
	t.Helper()
	var answers []wsAnswer
	for _, p := range parts {
		pt := writeSequencePart{Door: p["door"].(string), CompetitionID: p["competitionId"].(string), MatchID: p["matchId"].(string)}
		method, path := writeSequenceRoute(pt)
		rec := w.post(t, method, path, wsPassword, p["body"])
		answers = append(answers, wsAnswer{Status: rec.Code, Body: json.RawMessage(rec.Body.Bytes())})
		if stop, _ := stopsSequence(pt.Door, rec.Code, rec.Body.Bytes()); stop {
			break
		}
	}
	return answers
}

func (w *wsWorld) post(t *testing.T, method, path, password string, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	require.NoError(t, err)
	req := httptest.NewRequest(method, "/", bytes.NewReader(raw))
	req.URL.Path = path
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Tournament-Password", password)
	rec := httptest.NewRecorder()
	w.r.ServeHTTP(rec, req)
	return rec
}

func (w *wsWorld) poolMatch(t *testing.T, id string) state.MatchResult {
	t.Helper()
	ms, err := w.store.LoadPoolMatches(wsPool)
	require.NoError(t, err)
	for _, m := range ms {
		if m.ID == id {
			return m
		}
	}
	t.Fatalf("%s not found", id)
	return state.MatchResult{}
}

func (w *wsWorld) final(t *testing.T) state.BracketMatch {
	t.Helper()
	b, err := w.store.LoadBracket(wsKO)
	require.NoError(t, err)
	return b.Rounds[0][0]
}

func wsTap(id string, seq, stamp int64, side, letter string) map[string]any {
	return map[string]any{"id": id, "seq": seq, "stamp": stamp, "kind": "ippon.add", "side": side, "letter": letter}
}

// wsCourtChain is court A's day: Pool A-0 started, two taps and finished,
// the knockout final started and finished, then Pool A-1 started and closed
// by a kiken: two competitions, a pool and a knockout, on one shiaijo.
func wsCourtChain(now int64) []map[string]any {
	return []map[string]any{
		wsStart(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, now-60_000, "w-s0"),
		wsTaps(wsPool, "Pool A-0", wsTap("t1", 1, now-58_000, "a", "M"), wsTap("t2", 2, now-57_000, "a", "K")),
		wsFinish(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, []string{"M", "K"}, []string{}, mgAlice, now-55_000, "w-f0"),
		wsStart(wsKO, "m-r1-0", wsDan, wsDanID, wsEve, wsEveID, now-50_000, "w-sk"),
		wsFinish(wsKO, "m-r1-0", wsDan, wsDanID, wsEve, wsEveID, []string{}, []string{"D"}, wsEve, now-45_000, "w-fk"),
		wsStart(wsPool, "Pool A-1", mgBob, mgBobID, mgAlice, mgAliceID, now-40_000, "w-s1"),
		wsDecision(wsPool, "Pool A-1", "kiken-voluntary", "aka", mgBobID, mgAliceID, now-35_000, "w-d1"),
	}
}

// volatileKeys are server clocks an answer carries; two runs differ there.
var volatileKeys = map[string]bool{"receivedAt": true, "serverNowMs": true, "aheadMs": true}

func normalizeJSON(t *testing.T, raw []byte) any {
	t.Helper()
	var v any
	require.NoError(t, json.Unmarshal(raw, &v), string(raw))
	var walk func(any) any
	walk = func(v any) any {
		switch x := v.(type) {
		case map[string]any:
			for k, e := range x {
				if volatileKeys[k] {
					delete(x, k)
					continue
				}
				x[k] = walk(e)
			}
		case []any:
			for i, e := range x {
				x[i] = walk(e)
			}
		}
		return v
	}
	return walk(v)
}

func assertSameAnswers(t *testing.T, want, got []wsAnswer) {
	t.Helper()
	require.Len(t, got, len(want))
	for i := range want {
		assert.Equal(t, want[i].Status, got[i].Status, "part %d", i)
		assert.Equal(t, normalizeJSON(t, want[i].Body), normalizeJSON(t, got[i].Body), "part %d", i)
	}
}

func historyDoors(t *testing.T, store *state.Store, comp, match string) []string {
	t.Helper()
	h, err := store.LoadMatchHistory(comp, match)
	require.NoError(t, err)
	doors := make([]string, 0, len(h))
	for _, e := range h {
		b, err := json.Marshal(e)
		require.NoError(t, err)
		var m map[string]any
		require.NoError(t, json.Unmarshal(b, &m))
		doors = append(doors, fmt.Sprint(m["door"], "/", m["outcomes"]))
	}
	return doors
}

func scoreLogLen(t *testing.T, store *state.Store, comp, match string) int {
	t.Helper()
	l, err := store.LoadScoreLog(comp, match)
	require.NoError(t, err)
	return len(l)
}

// AC4.1, AC3.1: a court's chain over two competitions (a pool and a
// knockout) answers, stores, logs and keeps history exactly as the same
// requests sent one by one, and runs in court order.
func TestWriteSequence_EqualsTheSameRequestsSentAlone(t *testing.T) {
	now := time.Now().UnixMilli()
	parts := wsCourtChain(now)

	seq := newWSWorld(t)
	code, got, raw := seq.sequence(t, wsPassword, parts...)
	require.Equal(t, http.StatusOK, code, raw)

	one := newWSWorld(t)
	want := one.alone(t, parts...)
	require.Len(t, want, len(parts), "every part is accepted alone")
	for i, a := range want {
		require.Equal(t, http.StatusOK, a.Status, "part %d: %s", i, a.Body)
	}
	assertSameAnswers(t, want, got)

	for _, id := range []string{"Pool A-0", "Pool A-1", "Pool A-2"} {
		w, g := one.poolMatch(t, id), seq.poolMatch(t, id)
		assert.Equal(t, w, g, id)
		assert.Equal(t, historyDoors(t, one.store, wsPool, id), historyDoors(t, seq.store, wsPool, id), id)
		assert.Equal(t, scoreLogLen(t, one.store, wsPool, id), scoreLogLen(t, seq.store, wsPool, id), id)
	}
	assert.Equal(t, one.final(t), seq.final(t))
	assert.Equal(t, historyDoors(t, one.store, wsKO, "m-r1-0"), historyDoors(t, seq.store, wsKO, "m-r1-0"))
	ws, err := one.store.LoadCompetitorStatus(wsPool)
	require.NoError(t, err)
	gs, err := seq.store.LoadCompetitorStatus(wsPool)
	require.NoError(t, err)
	assert.Equal(t, len(ws), len(gs))
	assert.False(t, gs[mgAliceID].Eligible, "the kiken barred Alice")

	assert.Equal(t, state.MatchStatusCompleted, seq.poolMatch(t, "Pool A-0").Status)
	assert.Equal(t, []string{"M", "K"}, seq.poolMatch(t, "Pool A-0").IpponsA)
	assert.Equal(t, wsEve, seq.final(t).Winner)
	assert.Equal(t, state.MatchStatusCompleted, seq.poolMatch(t, "Pool A-1").Status)
}

// AC3.1, AC5.1: a refused finish stops the sequence: the parts after it
// (the next match's start) are not run and nothing of them is stored.
func TestWriteSequence_StopsAtTheFirstRefusal(t *testing.T) {
	now := time.Now().UnixMilli()

	t.Run("a clock refused finish keeps the next match queued", func(t *testing.T) {
		w := newWSWorld(t)
		parts := wsCourtChain(now)
		parts[2] = wsFinish(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, []string{"M", "K"}, []string{}, mgAlice, now+60_000, "w-f0")
		code, answers, raw := w.sequence(t, wsPassword, parts...)
		require.Equal(t, http.StatusOK, code, raw)
		require.Len(t, answers, 3, raw)
		assert.Contains(t, string(answers[2].Body), `"clock_skew"`)
		assert.Equal(t, state.MatchStatusRunning, w.poolMatch(t, "Pool A-0").Status)
		assert.Equal(t, state.MatchStatusScheduled, w.final(t).Status, "the next match's start never ran")
	})

	t.Run("a clock refused tap stops it too", func(t *testing.T) {
		w := newWSWorld(t)
		parts := wsCourtChain(now)
		parts[1] = wsTaps(wsPool, "Pool A-0", wsTap("t1", 1, now-58_000, "a", "M"), wsTap("t2", 2, now+60_000, "a", "K"))
		code, answers, raw := w.sequence(t, wsPassword, parts...)
		require.Equal(t, http.StatusOK, code, raw)
		require.Len(t, answers, 2, raw)
		assert.Equal(t, state.MatchStatusRunning, w.poolMatch(t, "Pool A-0").Status, "the finish after it never ran")
	})

	t.Run("an ineligible start answers its 409 and ends it", func(t *testing.T) {
		w := newWSWorld(t)
		// Alice withdraws in Pool A-0; Pool A-1 (Bob v Alice) cannot start.
		parts := []map[string]any{
			wsStart(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, now-60_000, "w-s0"),
			wsDecision(wsPool, "Pool A-0", "kiken-voluntary", "aka", mgAliceID, mgBobID, now-55_000, "w-d0"),
			wsStart(wsPool, "Pool A-1", mgBob, mgBobID, mgAlice, mgAliceID, now-50_000, "w-s1"),
			wsStart(wsKO, "m-r1-0", wsDan, wsDanID, wsEve, wsEveID, now-45_000, "w-sk"),
		}
		code, answers, raw := w.sequence(t, wsPassword, parts...)
		require.Equal(t, http.StatusOK, code, raw)
		require.Len(t, answers, 3, raw)
		assert.Equal(t, http.StatusConflict, answers[2].Status)
		assert.Contains(t, string(answers[2].Body), "ineligible_competitor")
		assert.Equal(t, state.MatchStatusScheduled, w.final(t).Status)
	})

	t.Run("a busy court answers court_busy and ends it", func(t *testing.T) {
		w := newWSWorld(t)
		parts := []map[string]any{
			wsStart(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, now-60_000, "w-s0"),
			wsStart(wsKO, "m-r1-0", wsDan, wsDanID, wsEve, wsEveID, now-55_000, "w-sk"),
			wsFinish(wsKO, "m-r1-0", wsDan, wsDanID, wsEve, wsEveID, []string{}, []string{"D"}, wsEve, now-50_000, "w-fk"),
		}
		code, answers, raw := w.sequence(t, wsPassword, parts...)
		require.Equal(t, http.StatusOK, code, raw)
		require.Len(t, answers, 2, raw)
		assert.Equal(t, http.StatusConflict, answers[1].Status)
		assert.Contains(t, string(answers[1].Body), "court_busy")
		assert.Equal(t, state.MatchStatusScheduled, w.final(t).Status)
	})

	t.Run("a superseded answer is not a stop", func(t *testing.T) {
		w := newWSWorld(t)
		// A rival finish (stamped later, from a device that never saw the
		// first) is answered 200 superseded match_closed; the next part runs.
		parts := []map[string]any{
			wsStart(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, now-60_000, "w-s0"),
			wsFinish(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, []string{"M"}, []string{}, mgAlice, now-55_000, "w-f0"),
			wsPart("score", wsPool, "Pool A-0", map[string]any{
				"sideA": mgAlice, "sideAId": mgAliceID, "sideB": mgBob, "sideBId": mgBobID, "status": "completed", "winner": mgBob,
				"ipponsA": []string{}, "ipponsB": []string{"K"}, "modifiedAt": now - 50_000, "writeId": "w-rival",
				"basis": map[string]any{"seen": 0},
			}),
			wsStart(wsKO, "m-r1-0", wsDan, wsDanID, wsEve, wsEveID, now-45_000, "w-sk"),
		}
		code, answers, raw := w.sequence(t, wsPassword, parts...)
		require.Equal(t, http.StatusOK, code, raw)
		require.Len(t, answers, 4, raw)
		assert.Equal(t, http.StatusOK, answers[2].Status)
		assert.Contains(t, string(answers[2].Body), `"superseded"`)
		assert.Equal(t, mgAlice, w.poolMatch(t, "Pool A-0").Winner, "the first result stands")
		assert.Equal(t, state.MatchStatusRunning, w.final(t).Status, "the part after it ran")
	})
}

// AC4.2: a wrong password never reaches a part: the admin group answers the
// sequence 401 before any part runs.
func TestWriteSequence_WrongPasswordRunsNoPart(t *testing.T) {
	w := newWSWorld(t)
	code, _, raw := w.sequence(t, "wrong", wsCourtChain(time.Now().UnixMilli())...)
	assert.Equal(t, http.StatusUnauthorized, code, raw)
	assert.Equal(t, state.MatchStatusScheduled, w.poolMatch(t, "Pool A-0").Status)
	assert.Equal(t, 0, scoreLogLen(t, w.store, wsPool, "Pool A-0"))
	assert.Equal(t, state.MatchStatusScheduled, w.final(t).Status)
}

// AC8.1: the chain sent twice (its answer lost) is answered 200 part by
// part the second time and writes nothing: the score and decision parts by
// their logged writeId, the taps as duplicates.
func TestWriteSequence_AResendIsAnsweredAsRecorded(t *testing.T) {
	w := newWSWorld(t)
	parts := wsCourtChain(time.Now().UnixMilli())
	code, first, raw := w.sequence(t, wsPassword, parts...)
	require.Equal(t, http.StatusOK, code, raw)
	require.Len(t, first, len(parts), raw)

	before := map[string]state.MatchResult{}
	logs := map[string]int{}
	hist := map[string]int{}
	for _, id := range []string{"Pool A-0", "Pool A-1"} {
		before[id] = w.poolMatch(t, id)
		logs[id] = scoreLogLen(t, w.store, wsPool, id)
		hist[id] = len(historyDoors(t, w.store, wsPool, id))
	}
	koHist := len(historyDoors(t, w.store, wsKO, "m-r1-0"))
	final := w.final(t)
	koLog := scoreLogLen(t, w.store, wsKO, "m-r1-0")

	code, again, raw := w.sequence(t, wsPassword, parts...)
	require.Equal(t, http.StatusOK, code, raw)
	require.Len(t, again, len(parts), raw)
	for i, a := range again {
		assert.Equal(t, http.StatusOK, a.Status, "part %d: %s", i, a.Body)
		assert.NotContains(t, string(a.Body), `"applied":false`, "part %d is answered as recorded, never refused", i)
	}
	var taps seAnswer
	require.NoError(t, json.Unmarshal(again[1].Body, &taps))
	for _, o := range taps.Outcomes {
		assert.Equal(t, domain.ScoreOutcomeDuplicate, o.Outcome)
	}
	for id, m := range before {
		assert.Equal(t, m, w.poolMatch(t, id), id)
		assert.Equal(t, logs[id], scoreLogLen(t, w.store, wsPool, id), "no score log line for %s", id)
		assert.Equal(t, hist[id], len(historyDoors(t, w.store, wsPool, id)), "no history line for %s", id)
	}
	assert.Equal(t, koHist, len(historyDoors(t, w.store, wsKO, "m-r1-0")), "no history line for the final")
	assert.Equal(t, final, w.final(t))
	assert.Equal(t, koLog, scoreLogLen(t, w.store, wsKO, "m-r1-0"))
}

// AC1b.1: a decision part answers as the decision door does alone, for each
// of its rules.
func TestWriteSequence_DecisionPartEqualsTheDoor(t *testing.T) {
	now := time.Now().UnixMilli()
	start0 := wsStart(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, now-90_000, "w-s0")
	kikenAlice0 := wsDecision(wsPool, "Pool A-0", "kiken-voluntary", "aka", mgAliceID, mgBobID, now-85_000, "w-d0")
	cases := []struct {
		name   string
		setup  []map[string]any
		part   map[string]any
		status int
		has    string
	}{
		{
			name: "kiken", setup: []map[string]any{start0},
			part:   kikenAlice0,
			status: http.StatusOK,
		},
		{
			name:  "fusenpai on a competitor already barred records no new status",
			setup: []map[string]any{start0, kikenAlice0},
			part:  wsDecision(wsPool, "Pool A-1", "fusenpai", "shiro", mgBobID, mgAliceID, now-80_000, "w-d1"),
			// shiro is side B, Alice in Pool A-1.
			status: http.StatusOK,
		},
		{
			name:   "a second kiken is already_ineligible",
			setup:  []map[string]any{start0, kikenAlice0},
			part:   wsDecision(wsPool, "Pool A-1", "kiken-voluntary", "shiro", mgBobID, mgAliceID, now-80_000, "w-d1"),
			status: http.StatusConflict, has: "already_ineligible",
		},
		{
			// Stamped after a finish it never saw: the finish is the first
			// recorded result, and the decision its rival.
			name: "a decision that never saw the finish is superseded",
			setup: []map[string]any{start0,
				wsFinish(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, []string{"M"}, []string{}, mgAlice, now-80_000, "w-f0")},
			part:   wsDecision(wsPool, "Pool A-0", "kiken-voluntary", "shiro", mgAliceID, mgBobID, now-70_000, "w-d0"),
			status: http.StatusOK, has: `"superseded"`,
		},
		{
			name:   "a swapped draw is refused",
			setup:  []map[string]any{start0},
			part:   wsDecision(wsPool, "Pool A-0", "kiken-voluntary", "aka", wsCarolID, mgBobID, now-80_000, "w-d0"),
			status: http.StatusConflict, has: "side_mismatch",
		},
		{
			name: "the both-barred hikiwake",
			setup: []map[string]any{
				wsDecision(wsPool, "Pool A-2", "fusenpai", "aka", mgAliceID, wsCarolID, now-90_000, "w-d2"),
				wsDecision(wsPool, "Pool A-3", "fusenpai", "aka", mgBobID, wsCarolID, now-85_000, "w-d3"),
			},
			part: wsPart("decision", wsPool, "Pool A-0", map[string]any{
				"decision": "hikiwake", "sideAId": mgAliceID, "sideBId": mgBobID, "modifiedAt": now - 80_000, "writeId": "w-h0",
			}),
			status: http.StatusOK,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			one := newWSWorld(t)
			for i, a := range one.alone(t, tc.setup...) {
				require.Equal(t, http.StatusOK, a.Status, "setup %d: %s", i, a.Body)
			}
			want := one.alone(t, tc.part)

			seq := newWSWorld(t)
			for i, a := range seq.alone(t, tc.setup...) {
				require.Equal(t, http.StatusOK, a.Status, "setup %d: %s", i, a.Body)
			}
			code, got, raw := seq.sequence(t, wsPassword, tc.part)
			require.Equal(t, http.StatusOK, code, raw)
			assertSameAnswers(t, want, got)
			assert.Equal(t, tc.status, got[0].Status, string(got[0].Body))
			if tc.has != "" {
				assert.Contains(t, string(got[0].Body), tc.has)
			}
			ws, err := one.store.LoadCompetitorStatus(wsPool)
			require.NoError(t, err)
			gs, err := seq.store.LoadCompetitorStatus(wsPool)
			require.NoError(t, err)
			require.Equal(t, len(ws), len(gs))
			for id, st := range ws {
				assert.Equal(t, st.Eligible, gs[id].Eligible, id)
				assert.Equal(t, st.MatchID, gs[id].MatchID, id)
			}

			// The both-barred hikiwake's resend is answered by its own check.
			if tc.name == "the both-barred hikiwake" {
				code, again, raw := seq.sequence(t, wsPassword, tc.part)
				require.Equal(t, http.StatusOK, code, raw)
				assertSameAnswers(t, one.alone(t, tc.part), again)
			}
		})
	}
}

// A held running push reads the match fresh: after a chain that starts and
// finishes a match, the last match_updated pushed for it reads completed.
func TestWriteSequence_TheLastPushReadsTheFinish(t *testing.T) {
	w := newWSWorld(t)
	ch := w.hub.Subscribe()
	defer w.hub.Unsubscribe(ch)
	now := time.Now().UnixMilli()
	code, answers, raw := w.sequence(t, wsPassword, wsCourtChain(now)[:3]...)
	require.Equal(t, http.StatusOK, code, raw)
	require.Len(t, answers, 3)

	last := ""
	deadline := time.After(2 * time.Second)
	for done := false; !done; {
		select {
		case msg := <-ch:
			evt := decodeHubEvent(t, msg)
			if evt.Type != EventMatchUpdated {
				continue
			}
			data, _ := evt.Data.(map[string]any)
			if data["matchId"] != "Pool A-0" {
				continue
			}
			res, _ := data["result"].(map[string]any)
			last = fmt.Sprint(res["status"])
		case <-deadline:
			done = true
		}
	}
	assert.Equal(t, string(state.MatchStatusCompleted), last, "the last push for the match is its finish")
}

// AC9.1: in a self-run tournament an anonymous caller never reaches the
// door; the organiser does.
func TestWriteSequence_SelfRunIsOrganiserOnly(t *testing.T) {
	store := newTempStore(t)
	seedSelfRunTournament(t, store)
	r := setupSelfRunRouter(t, store, NewFileVerifier(store))
	body := map[string]any{"parts": []map[string]any{wsStart("c1", "Pool A-0", "A", "", "B", "", time.Now().UnixMilli(), "w")}}

	req := jsonReq(http.MethodPost, "/api/write-sequence", body)
	req.Header.Set("X-Tournament-Password", "")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	assert.Equal(t, http.StatusUnauthorized, rec.Code, rec.Body.String())
	assert.True(t, isSelfRunMainGatedConfigRoute(http.MethodPost, "/api/write-sequence"))

	req = jsonReq(http.MethodPost, "/api/write-sequence", body)
	req.Header.Set("X-Tournament-Password", "main-pw")
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	assert.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
}

// AC10.1: the sequence's own shape is a 400, judged before any part runs,
// and the admin group's body cap a 413.
func TestWriteSequence_RefusesAMalformedSequence(t *testing.T) {
	now := time.Now().UnixMilli()
	ok := wsStart(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, now-1000, "w-s0")
	tooMany := make([]map[string]any, WriteSequenceMaxParts+1)
	for i := range tooMany {
		tooMany[i] = ok
	}
	cases := []struct {
		name  string
		parts []map[string]any
	}{
		{"no parts", []map[string]any{}},
		{"too many parts", tooMany},
		{"an unknown door", []map[string]any{ok, wsPart("reopen", wsPool, "Pool A-0", map[string]any{})}},
		{"an invalid competition id", []map[string]any{ok, wsPart("score", "../etc", "Pool A-0", map[string]any{})}},
		{"an empty match id", []map[string]any{ok, wsPart("score", wsPool, "", map[string]any{})}},
		{"a match id too long", []map[string]any{ok, wsPart("score", wsPool, strings.Repeat("x", MaxLenMatchID+1), map[string]any{})}},
		{"a match id holding a slash", []map[string]any{ok, wsPart("score", wsPool, "Pool A-0/../x", map[string]any{})}},
		{"a match id of a dot", []map[string]any{ok, wsPart("score", wsPool, ".", map[string]any{})}},
		{"a match id of two dots", []map[string]any{ok, wsPart("score", wsPool, "..", map[string]any{})}},
		{"a missing body", []map[string]any{ok, {"door": "score", "competitionId": wsPool, "matchId": "Pool A-0"}}},
		{"a null body", []map[string]any{ok, {"door": "score", "competitionId": wsPool, "matchId": "Pool A-0", "body": nil}}},
		{"an array body", []map[string]any{ok, {"door": "score", "competitionId": wsPool, "matchId": "Pool A-0", "body": []any{}}}},
		{"a string body", []map[string]any{ok, {"door": "score", "competitionId": wsPool, "matchId": "Pool A-0", "body": "oops"}}},
		{"a number body", []map[string]any{ok, {"door": "score", "competitionId": wsPool, "matchId": "Pool A-0", "body": 42}}},
		{"a boolean body", []map[string]any{ok, {"door": "score", "competitionId": wsPool, "matchId": "Pool A-0", "body": true}}},
	}
	w := newWSWorld(t)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			code, _, raw := w.sequence(t, wsPassword, tc.parts...)
			assert.Equal(t, http.StatusBadRequest, code, raw)
			assert.Equal(t, state.MatchStatusScheduled, w.poolMatch(t, "Pool A-0").Status, "no part ran")
			assert.Equal(t, 0, scoreLogLen(t, w.store, wsPool, "Pool A-0"), "no part wrote to the score log")
		})
	}
	t.Run("not JSON", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/write-sequence", strings.NewReader("{"))
		req.Header.Set("X-Tournament-Password", wsPassword)
		rec := httptest.NewRecorder()
		w.r.ServeHTTP(rec, req)
		assert.Equal(t, http.StatusBadRequest, rec.Code)
	})
	t.Run("a body over the cap", func(t *testing.T) {
		big := map[string]any{"parts": []map[string]any{wsPart("score", wsPool, "Pool A-0", map[string]any{"pad": strings.Repeat("x", int(DefaultMaxBodyBytes))})}}
		rec := w.post(t, http.MethodPost, "/api/write-sequence", wsPassword, big)
		assert.Equal(t, http.StatusRequestEntityTooLarge, rec.Code)
	})
	t.Run("a chunked body over the cap", func(t *testing.T) {
		raw, err := json.Marshal(map[string]any{"parts": []map[string]any{wsPart("score", wsPool, "Pool A-0", map[string]any{"pad": strings.Repeat("x", int(DefaultMaxBodyBytes))})}})
		require.NoError(t, err)
		req := httptest.NewRequest(http.MethodPost, "/api/write-sequence", bytes.NewReader(raw))
		req.ContentLength = -1
		req.Header.Set("X-Tournament-Password", wsPassword)
		rec := httptest.NewRecorder()
		w.r.ServeHTTP(rec, req)
		assert.Equal(t, http.StatusRequestEntityTooLarge, rec.Code)
	})
}

// seenPart is what a stand-in router saw of one part.
type seenPart struct {
	method, path, rawQuery string
	header                 http.Header
	remoteAddr             string
	ctxErr                 error
	body                   string
}

// fakeSequenceRouter is the door on a bare engine whose parts go to a
// stand-in router answering status(i) for the i-th part.
func fakeSequenceRouter(status func(i int) int) (*gin.Engine, func() []seenPart) {
	gin.SetMode(gin.TestMode)
	var mu sync.Mutex
	var seen []seenPart
	parts := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b := new(bytes.Buffer)
		_, _ = b.ReadFrom(r.Body)
		mu.Lock()
		i := len(seen)
		seen = append(seen, seenPart{method: r.Method, path: r.URL.Path, rawQuery: r.URL.RawQuery, header: r.Header.Clone(), remoteAddr: r.RemoteAddr, ctxErr: r.Context().Err(), body: b.String()})
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status(i))
		_, _ = w.Write([]byte(`{"n":` + fmt.Sprint(i) + `}`))
	})
	e := gin.New()
	_ = e.SetTrustedProxies(nil) // as NewRouterWithHub: no proxy trusted
	registerWriteSequenceHandler(e.Group("/api"), parts)
	return e, func() []seenPart {
		mu.Lock()
		defer mu.Unlock()
		return append([]seenPart(nil), seen...)
	}
}

func postSequence(t *testing.T, h http.Handler, ctx context.Context, parts ...map[string]any) (int, []wsAnswer) {
	t.Helper()
	code, answers, _ := postSequenceLimited(t, h, ctx, parts...)
	return code, answers
}

// postSequenceLimited is postSequence that also reports the answer's
// rateLimited flag.
func postSequenceLimited(t *testing.T, h http.Handler, ctx context.Context, parts ...map[string]any) (int, []wsAnswer, bool) {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"parts": parts})
	require.NoError(t, err)
	req := httptest.NewRequest(http.MethodPost, "/api/write-sequence", bytes.NewReader(raw)).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Tournament-Password", "secret")
	req.Header.Set("X-Forwarded-For", "203.0.113.7")
	req.Header.Set("X-Real-IP", "203.0.113.8")
	req.Header.Set("Accept-Encoding", "gzip")
	req.Header.Set("X-Confirm-Password", "never-copied")
	req.RemoteAddr = "198.51.100.9:4321"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var out struct {
		Answers     []wsAnswer `json:"answers"`
		RateLimited bool       `json:"rateLimited"`
	}
	if rec.Code == http.StatusOK {
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out), rec.Body.String())
	}
	return rec.Code, out.Answers, out.RateLimited
}

// AC4.4: each part carries the caller's password, body type and address
// (as the sequence was judged, never the forwarding headers),
// never Accept-Encoding, on the door's path with the ids as given.
func TestWriteSequence_APartCarriesTheCaller(t *testing.T) {
	e, seen := fakeSequenceRouter(func(int) int { return http.StatusOK })
	code, answers := postSequence(t, e, context.Background(),
		wsPart("score", "c1", "Pool A-0", map[string]any{"x": 1}),
		wsPart("events", "c1", "m-r1-0", map[string]any{"y": 2}),
		wsPart("decision", "c1", "Pool A-1?x=1#y", map[string]any{"z": 3}),
	)
	require.Equal(t, http.StatusOK, code)
	require.Len(t, answers, 3)
	assert.JSONEq(t, `{"n":0}`, string(answers[0].Body))
	got := seen()
	require.Len(t, got, 3)
	assert.Equal(t, http.MethodPut, got[0].method)
	assert.Equal(t, "/api/competitions/c1/matches/Pool A-0/score", got[0].path)
	assert.Equal(t, http.MethodPost, got[1].method)
	assert.Equal(t, "/api/competitions/c1/matches/m-r1-0/score-events", got[1].path)
	assert.Equal(t, "/api/competitions/c1/matches/Pool A-1?x=1#y/decision", got[2].path, "the id stays in its path segment")
	assert.Empty(t, got[2].rawQuery)
	for i, p := range got {
		assert.Equal(t, "secret", p.header.Get("X-Tournament-Password"), i)
		assert.Equal(t, "application/json", p.header.Get("Content-Type"), i)
		assert.Empty(t, p.header.Get("X-Forwarded-For"), "a part carries the judged address, never the header, %d", i)
		assert.Empty(t, p.header.Get("X-Real-IP"), i)
		assert.Equal(t, "198.51.100.9:4321", p.remoteAddr, "an untrusted peer's forged header does not reach the part, %d", i)
		assert.Empty(t, p.header.Get("Accept-Encoding"), i)
		assert.Empty(t, p.header.Get("X-Confirm-Password"), i)
	}
	assert.JSONEq(t, `{"x":1}`, got[0].body)
}

// AC4.5: a caller that hangs up does not stop the door between parts.
func TestWriteSequence_RunsOnWhenTheCallerHangsUp(t *testing.T) {
	e, seen := fakeSequenceRouter(func(int) int { return http.StatusOK })
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	code, answers := postSequence(t, e, ctx,
		wsPart("score", "c1", "Pool A-0", map[string]any{}),
		wsPart("events", "c1", "Pool A-0", map[string]any{}),
		wsPart("score", "c1", "Pool A-0", map[string]any{}),
	)
	assert.Equal(t, http.StatusOK, code)
	assert.Len(t, answers, 3)
	for i, p := range seen() {
		assert.NoError(t, p.ctxErr, "part %d ran under a live context", i)
	}
}

// R5: a part answered 429 stops the sequence and is not answered; any other
// non-2xx is answered and stops it.
func TestWriteSequence_RateLimitedPartIsNotRun(t *testing.T) {
	parts := []map[string]any{
		wsPart("score", "c1", "Pool A-0", map[string]any{}),
		wsPart("events", "c1", "Pool A-0", map[string]any{}),
		wsPart("score", "c1", "Pool A-0", map[string]any{}),
	}
	e, seen := fakeSequenceRouter(func(i int) int {
		if i == 1 {
			return http.StatusTooManyRequests
		}
		return http.StatusOK
	})
	code, answers, rateLimited := postSequenceLimited(t, e, context.Background(), parts...)
	assert.Equal(t, http.StatusOK, code)
	assert.Len(t, answers, 1, "the rate limited part is left out")
	assert.True(t, rateLimited, "the answer says the limiter stopped it")
	assert.Len(t, seen(), 2)

	e, seen = fakeSequenceRouter(func(i int) int {
		if i == 1 {
			return http.StatusInternalServerError
		}
		return http.StatusOK
	})
	code, answers, rateLimited = postSequenceLimited(t, e, context.Background(), parts...)
	assert.Equal(t, http.StatusOK, code)
	require.Len(t, answers, 2)
	assert.Equal(t, http.StatusInternalServerError, answers[1].Status)
	assert.False(t, rateLimited, "a refusal of the door is no limiter stop")
	assert.Len(t, seen(), 2)
}

// The client's caps on a chain are copies of the server's, pinned by one
// shared table (web-mobile/js/__tests__/write_sequence_limits_table.test.jsx
// is the JS half): a server that lowers its cap would answer every chain 400.
func TestWriteSequence_SharedLimitsTable(t *testing.T) {
	raw, err := bctest.ReadFile(filepath.Join("testdata", "write_sequence_limits.json"))
	require.NoError(t, err, "shared Go/JS limits table is missing")
	var table struct {
		MaxParts     int   `json:"maxParts"`
		BodyCapBytes int64 `json:"bodyCapBytes"`
	}
	require.NoError(t, json.Unmarshal(raw, &table))
	require.NotZero(t, table.MaxParts, "table parsed to no limits: it would assert nothing")
	assert.Equal(t, WriteSequenceMaxParts, table.MaxParts)
	assert.Equal(t, DefaultMaxBodyBytes, table.BodyCapBytes)
}

func TestStopsSequenceAndAnswerBody(t *testing.T) {
	cases := []struct {
		door         string
		status       int
		body         string
		stop, notRun bool
	}{
		{"score", 200, `{"applied":true}`, false, false},
		{"score", 200, `{"applied":false,"reason":"superseded"}`, false, false},
		{"score", 200, `{"applied":false,"reason":"clock_skew"}`, true, false},
		{"decision", 200, `{"applied":false,"reason":"clock_skew"}`, true, false},
		{"events", 200, `{"outcomes":[{"outcome":"applied"},{"outcome":"matchClosed"}]}`, false, false},
		{"events", 200, `{"outcomes":[{"outcome":"applied"},{"outcome":"clock_skew"}]}`, true, false},
		{"events", 200, `not json`, false, false},
		{"score", 409, `{"error":"court_busy"}`, true, false},
		{"score", 401, `{}`, true, false},
		{"score", 429, `{}`, true, true},
	}
	for _, tc := range cases {
		stop, notRun := stopsSequence(tc.door, tc.status, []byte(tc.body))
		assert.Equal(t, tc.stop, stop, "%s %d %s", tc.door, tc.status, tc.body)
		assert.Equal(t, tc.notRun, notRun, "%s %d %s", tc.door, tc.status, tc.body)
	}
	assert.Equal(t, `null`, string(answerBody(nil)))
	assert.Equal(t, `{"a":1}`, string(answerBody([]byte(`{"a":1}`))))
	assert.Equal(t, `"oops"`, string(answerBody([]byte(`oops`))))
}
