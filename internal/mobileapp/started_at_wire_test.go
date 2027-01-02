package mobileapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// wireStart is what one copy of a match says about its start, in JSON.
type wireStart struct {
	at    any
	ended any
}

// wireStarts collects every copy of the match anywhere in a JSON answer: any
// object with its id and a status.
func wireStarts(t *testing.T, raw []byte, matchID string) []wireStart {
	t.Helper()
	var root any
	require.NoError(t, json.Unmarshal(raw, &root), string(raw))
	var found []wireStart
	var walk func(any)
	walk = func(v any) {
		switch x := v.(type) {
		case map[string]any:
			if _, isMatch := x["status"]; isMatch && x["id"] == matchID {
				found = append(found, wireStart{x["startedAt"], x["endedPause"]})
			}
			for _, e := range x {
				walk(e)
			}
		case []any:
			for _, e := range x {
				walk(e)
			}
		}
	}
	walk(root)
	return found
}

// pushedStarts waits for a match_updated push that names the match and says
// what its copy of it carries.
func pushedStarts(t *testing.T, ch chan historyEntry, matchID string) []wireStart {
	t.Helper()
	deadline := time.After(2 * time.Second)
	for {
		select {
		case e := <-ch:
			if e.typ != EventMatchUpdated {
				continue
			}
			if got := wireStarts(t, []byte(e.payload), matchID); len(got) > 0 {
				return got
			}
		case <-deadline:
			t.Fatalf("no match_updated push carried %s", matchID)
			return nil
		}
	}
}

// Both fields reach the browser: in the viewer's answers, whoever asks, and in
// the push that follows the start.
func TestStartedAt_ReachesTheBrowser(t *testing.T) {
	for _, tc := range []struct {
		name, comp, match string
		start             func(at int64) map[string]any
	}{
		{"pool match", wsPool, "Pool A-0", func(at int64) map[string]any {
			return wsStart(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, at, "w-start")
		}},
		{"knockout match", wsKO, "m-r1-0", func(at int64) map[string]any {
			return wsStart(wsKO, "m-r1-0", wsDan, wsDanID, wsEve, wsEveID, at, "w-start")
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := newWSWorld(t)
			ch := w.hub.Subscribe()
			defer w.hub.Unsubscribe(ch)
			at := time.Now().UnixMilli() - 60_000
			want := wireStart{at: float64(at), ended: true}

			rec := w.post(t, http.MethodPut, courtGateScorePath(tc.comp, tc.match), wsPassword, endingPause(tc.start(at))["body"])
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			for _, got := range wireStarts(t, rec.Body.Bytes(), tc.match) {
				assert.Equal(t, want, got, "the write's own answer")
			}
			for _, got := range pushedStarts(t, ch, tc.match) {
				assert.Equal(t, want, got, "the push")
			}

			for _, path := range []string{"/api/viewer/competitions/" + tc.comp, "/api/viewer/court/A/matches", "/api/viewer/window"} {
				for _, password := range []string{"", wsPassword} {
					rec := w.post(t, http.MethodGet, path, password, nil)
					require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
					copies := wireStarts(t, rec.Body.Bytes(), tc.match)
					require.NotEmpty(t, copies, "%s lists the match", path)
					for _, got := range copies {
						assert.Equal(t, want, got, "%s, password %q", path, password)
					}
				}
			}
		})
	}
}

// A waiting match carries neither key, so nobody reads a start of 0.
func TestStartedAt_AWaitingMatchCarriesNoKey(t *testing.T) {
	w := newWSWorld(t)
	rec := w.post(t, http.MethodGet, "/api/viewer/competitions/"+wsPool, "", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.NotContains(t, rec.Body.String(), "startedAt")
	assert.NotContains(t, rec.Body.String(), "endedPause")
}

// A finished match moved to another shiaijo, and then a restarted server, both
// say when it started and that a pause ended with it.
func TestStartedAt_KeptByAMoveAndARestart(t *testing.T) {
	w := newWSWorld(t)
	tour, err := w.store.LoadTournament()
	require.NoError(t, err)
	tour.Courts = []string{"A", "B"}
	require.NoError(t, w.store.SaveTournament(tour))
	at := time.Now().UnixMilli() - 60_000
	want := wireStart{at: float64(at), ended: true}

	chain := []map[string]any{
		endingPause(wsStart(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, at, "w-s")),
		wsFinish(wsPool, "Pool A-0", mgAlice, mgAliceID, mgBob, mgBobID, []string{"M"}, []string{}, mgAlice, at+1000, "w-f"),
	}
	for _, a := range w.alone(t, chain...) {
		require.Equal(t, http.StatusOK, a.Status, string(a.Body))
	}
	rec := w.post(t, http.MethodPut, "/api/competitions/"+wsPool+"/matches/Pool A-0/court", wsPassword, map[string]any{"court": "B"})
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, "B", w.poolMatch(t, "Pool A-0").Court)

	store, err := state.NewStore(w.store.GetFolder())
	require.NoError(t, err)
	hub := NewHub()
	t.Cleanup(hub.Close)
	res := resources.NewResources(nil, fstest.MapFS{"web-mobile/index.html": {Data: []byte("<html></html>")}})
	r, _, limiter := NewRouterWithHub(store, engine.New(store), res, nil, hub, RouterOptions{})
	t.Cleanup(limiter.Close)
	for name, h := range map[string]http.Handler{"after the move": w.r, "after a restart": r} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/viewer/competitions/"+wsPool, nil))
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		copies := wireStarts(t, rec.Body.Bytes(), "Pool A-0")
		require.NotEmpty(t, copies)
		for _, got := range copies {
			assert.Equal(t, want, got, name)
		}
	}
}
