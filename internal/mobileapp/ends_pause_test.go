package mobileapp

import (
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// endingPause is the start with the operator's yes that the pause is over.
func endingPause(part map[string]any) map[string]any {
	part["body"].(map[string]any)["endsPause"] = true
	return part
}

// send posts one part to its own door and wants it applied.
func (w *wsWorld) send(t *testing.T, part map[string]any) {
	t.Helper()
	answers := w.alone(t, part)
	require.Equal(t, http.StatusOK, answers[0].Status, string(answers[0].Body))
}

// endsPauseMatch is one match of the world, in one of the two stores.
type endsPauseMatch struct {
	comp, id         string
	a, aID, b, bID   string
	startedAt, ended func() any
}

func endsPauseMatches(t *testing.T, w *wsWorld) map[string]endsPauseMatch {
	return map[string]endsPauseMatch{
		"pool match": {
			wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID,
			func() any { return w.poolMatch(t, "Pool A-0").StartedAt }, func() any { return w.poolMatch(t, "Pool A-0").EndedPause },
		},
		"knockout match": {
			wsKO, "m-r1-0", wsDan, wsDanID, wsEve, wsEveID,
			func() any { return w.final(t).StartedAt }, func() any { return w.final(t).EndedPause },
		},
	}
}

func TestEndsPause_KeptOnlyByTheStart(t *testing.T) {
	for _, name := range []string{"pool match", "knockout match"} {
		t.Run(name, func(t *testing.T) {
			w := newWSWorld(t)
			m := endsPauseMatches(t, w)[name]
			start := func(at int64, id string) map[string]any { return wsStart(m.comp, m.id, m.a, m.aID, m.b, m.bID, at, id) }
			is := func(what string, at int64, ended bool) {
				t.Helper()
				assert.Equal(t, at, m.startedAt(), "%s: startedAt", what)
				assert.Equal(t, ended, m.ended(), "%s: endedPause", what)
			}
			now := time.Now().UnixMilli()

			w.send(t, start(now-60_000, "w1"))
			is("a start without the answer lands", now-60_000, false)

			back := w.post(t, http.MethodPost, "/api/competitions/"+m.comp+"/matches/"+m.id+"/revert-to-queue", wsPassword, map[string]any{})
			require.Equal(t, http.StatusOK, back.Code, back.Body.String())
			is("sent back", 0, false)

			again := time.Now().UnixMilli() + 100
			w.send(t, endingPause(start(again, "w2")))
			is("started again with it", again, true)

			back = w.post(t, http.MethodPost, "/api/competitions/"+m.comp+"/matches/"+m.id+"/revert-to-queue", wsPassword, map[string]any{})
			require.Equal(t, http.StatusOK, back.Code, back.Body.String())
			is("sent back again", 0, false)
			again = time.Now().UnixMilli() + 200
			w.send(t, start(again, "w3"))
			w.send(t, endingPause(wsFinish(m.comp, m.id, m.a, m.aID, m.b, m.bID, []string{"M"}, []string{}, m.a, again+100, "w4")))
			is("the answer on a finish is dropped", again, false)
		})
	}
}

// A body that names the stored fields sets neither, on either score door.
func TestEndsPause_AClientNeverSetsTheStoredFields(t *testing.T) {
	w := newWSWorld(t)
	now := time.Now().UnixMilli()
	forge := func(part map[string]any) map[string]any {
		body := part["body"].(map[string]any)
		body["startedAt"], body["endedPause"] = 12, true
		return part
	}
	w.send(t, forge(wsStart(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, now-60_000, "w1")))
	m := w.poolMatch(t, "Pool A-0")
	assert.Equal(t, now-60_000, m.StartedAt)
	assert.False(t, m.EndedPause)

	entry := forge(wsFinish(wsPool, "Pool A-1", mgBob, mgBobID, mgAlice, mgAliceID, []string{"M"}, []string{}, mgBob, now-50_000, "w2"))["body"].(map[string]any)
	entry["id"], entry["endsPause"] = "Pool A-1", true
	rec := w.post(t, http.MethodPost, "/api/competitions/"+wsPool+"/matches/bulk-score", wsPassword, []any{entry})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	m = w.poolMatch(t, "Pool A-1")
	require.Equal(t, state.MatchStatusCompleted, m.Status, rec.Body.String())
	assert.Zero(t, m.StartedAt)
	assert.False(t, m.EndedPause)
}

// Whether a pause is over is the organiser's to say: a participant's answer is
// dropped and their start lands all the same.
func TestEndsPause_AnonymousSelfRunIsDropped(t *testing.T) {
	const mainPw = "organiser-secret"
	for _, tc := range []struct {
		name, password string
		ended          bool
	}{{"a participant", "", false}, {"the organiser", mainPw, true}} {
		t.Run(tc.name, func(t *testing.T) {
			r, store, compID := setupSelfRunScoreRouter(t, mainPw)
			body := startPayload("Alice", "Bob", false)
			body["endsPause"] = true
			w := courtGateWrite(t, r, http.MethodPut, courtGateScorePath(compID, "PoolA-1"), tc.password, body)
			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			ms, err := store.LoadPoolMatches(compID)
			require.NoError(t, err)
			require.Equal(t, state.MatchStatusRunning, ms[0].Status)
			assert.NotZero(t, ms[0].StartedAt, "the start is kept whoever makes it")
			assert.Equal(t, tc.ended, ms[0].EndedPause)
		})
	}
}

// A console's waiting writes, sent together: each match keeps its own start's
// stamp, not the time the writes arrived, and the answer given with it.
func TestEndsPause_StartsMadeOfflineAndSentTogether(t *testing.T) {
	now := time.Now().UnixMilli()
	parts := func() []map[string]any {
		return []map[string]any{
			endingPause(wsStart(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, now-600_000, "w1")),
			wsFinish(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, []string{"M"}, []string{}, mgAlice, now-500_000, "w2"),
			wsStart(wsKO, "m-r1-0", wsDan, wsDanID, wsEve, wsEveID, now-400_000, "w3"),
			wsFinish(wsKO, "m-r1-0", wsDan, wsDanID, wsEve, wsEveID, []string{"M"}, []string{}, wsDan, now-300_000, "w4"),
			endingPause(wsStart(wsPool, "Pool A-1", mgBob, mgBobID, mgAlice, mgAliceID, now-200_000, "w5")),
		}
	}
	for _, tc := range []struct {
		name string
		send func(t *testing.T, w *wsWorld) []wsAnswer
	}{
		{"one write sequence", func(t *testing.T, w *wsWorld) []wsAnswer {
			code, answers, raw := w.sequence(t, wsPassword, parts()...)
			require.Equal(t, http.StatusOK, code, raw)
			return answers
		}},
		{"one after the other", func(t *testing.T, w *wsWorld) []wsAnswer { return w.alone(t, parts()...) }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := newWSWorld(t)
			answers := tc.send(t, w)
			require.Len(t, answers, 5)
			for i, a := range answers {
				require.Equal(t, http.StatusOK, a.Status, "part %d: %s", i, a.Body)
			}
			first, final, next := w.poolMatch(t, "Pool A-0"), w.final(t), w.poolMatch(t, "Pool A-1")
			require.Equal(t, state.MatchStatusCompleted, first.Status)
			assert.Equal(t, now-600_000, first.StartedAt)
			assert.True(t, first.EndedPause)
			require.Equal(t, state.MatchStatusCompleted, final.Status)
			assert.Equal(t, now-400_000, final.StartedAt)
			assert.False(t, final.EndedPause)
			require.Equal(t, state.MatchStatusRunning, next.Status)
			assert.Equal(t, now-200_000, next.StartedAt)
			assert.True(t, next.EndedPause)
		})
	}
}

// The representative bout's add and remove set the status outside the engine
// and are stored through it, so the match keeps both.
func TestEndsPause_TheRepresentativeBoutKeepsBoth(t *testing.T) {
	const compID = "started-rep"
	for _, status := range []state.MatchStatus{state.MatchStatusRunning, state.MatchStatusCompleted} {
		t.Run(string(status), func(t *testing.T) {
			r, store, _ := daihyosenStampRouter(t, compID, 1000, false)
			bm := storedB1(t, store, compID)
			bm.Status, bm.StartedAt, bm.EndedPause = status, 500, true
			require.NoError(t, store.SaveBracket(compID, &state.Bracket{Rounds: [][]state.BracketMatch{{bm}}}))

			for _, method := range []string{http.MethodPost, http.MethodDelete} {
				code, body := sendDaihyosen(t, r, method, compID, time.Now().UnixMilli())
				require.Equal(t, http.StatusOK, code, body)
				got := storedB1(t, store, compID)
				require.Equal(t, method == http.MethodPost, carriesDaihyosenRow(got.SubResults))
				assert.Equal(t, state.MatchStatusRunning, got.Status)
				assert.Equal(t, int64(500), got.StartedAt, method)
				assert.True(t, got.EndedPause, method)
			}
		})
	}
}
