package mobileapp

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/cmd/version"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/gitrgoliveira/bracket-creator/internal/update"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"
)

// The process's checker is what cmd hands the router.
var _ UpdateSource = (*update.Checker)(nil)

// fakeUpdates is a checker that knows s.
type fakeUpdates struct{ s update.Status }

func (f fakeUpdates) Status() update.Status { return f.s }

// newerRelease is what a checker on v2.8.0 knows once v2.8.1 is out.
func newerRelease() update.Status {
	return update.Status{
		Running:      "v2.8.0",
		CheckEnabled: true,
		CheckedAt:    time.Date(2026, 12, 18, 9, 30, 0, 0, time.UTC),
		Latest:       "v2.8.1",
		ReleaseURL:   "https://github.com/gitrgoliveira/bracket-creator/releases/tag/v2.8.1",
		Newer:        true,
	}
}

// updateRouter is the whole app's router over store, asking updates (nil for
// a server with no checker).
func updateRouter(t *testing.T, store *state.Store, verifier PasswordVerifier, updates UpdateSource) *gin.Engine {
	t.Helper()
	hub := NewHub()
	t.Cleanup(hub.Close)
	res := resources.NewResources(nil, fstest.MapFS{
		"web-mobile/index.html": {Data: []byte("<html>test</html>")},
	})
	r, _, limiter := NewRouterWithHub(store, engine.New(store), res, verifier, hub, RouterOptions{Updates: updates})
	t.Cleanup(limiter.Close)
	return r
}

// getUpdate reads GET /api/update with password, nil for no header at all.
func getUpdate(r http.Handler, password *string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/api/update", nil)
	if password != nil {
		req.Header.Set("X-Tournament-Password", *password)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

// The organiser reads what the checker knows, under the wire names the page
// reads, and no cache keeps it.
func TestUpdate_AnswersWhatTheCheckerKnows(t *testing.T) {
	withdrawn := newerRelease()
	withdrawn.Withdrawn = true
	withdrawn.WithdrawnReason = "Results could be lost."

	for _, tc := range []struct {
		name    string
		updates UpdateSource
		want    string
	}{
		{"a newer release", fakeUpdates{newerRelease()}, `{
			"running": "v2.8.0", "checkEnabled": true, "checkedAt": "2026-12-18T09:30:00Z",
			"latest": "v2.8.1", "releaseURL": "https://github.com/gitrgoliveira/bracket-creator/releases/tag/v2.8.1",
			"newer": true, "withdrawn": false, "withdrawnReason": ""}`},
		{"the running release was withdrawn", fakeUpdates{withdrawn}, `{
			"running": "v2.8.0", "checkEnabled": true, "checkedAt": "2026-12-18T09:30:00Z",
			"latest": "v2.8.1", "releaseURL": "https://github.com/gitrgoliveira/bracket-creator/releases/tag/v2.8.1",
			"newer": true, "withdrawn": true, "withdrawnReason": "Results could be lost."}`},
		{"before the first good answer", &update.Checker{Running: "v2.8.0"}, `{
			"running": "v2.8.0", "checkEnabled": true,
			"latest": "", "releaseURL": "", "newer": false, "withdrawn": false, "withdrawnReason": ""}`},
		{"the check switched off", switchedOff("v2.8.0"), `{
			"running": "v2.8.0", "checkEnabled": false,
			"latest": "", "releaseURL": "", "newer": false, "withdrawn": false, "withdrawnReason": ""}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			store := newTempStore(t)
			seedOfficiatedTournament(t, store)
			r := updateRouter(t, store, NewFileVerifier(store), tc.updates)

			right := "main-pw"
			w := getUpdate(r, &right)
			require.Equal(t, http.StatusOK, w.Code, w.Body.String())
			assert.JSONEq(t, tc.want, w.Body.String())
			assert.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		})
	}
}

func switchedOff(running string) *update.Checker {
	c := &update.Checker{Running: running}
	c.SetEnabled(false)
	return c
}

// A server with no checker says the check is off, and still which version runs.
func TestUpdate_WithNoCheckerTheCheckIsOff(t *testing.T) {
	store := newTempStore(t)
	seedOfficiatedTournament(t, store)
	r := updateRouter(t, store, NewFileVerifier(store), nil)

	right := "main-pw"
	w := getUpdate(r, &right)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var got update.Status
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &got))
	assert.Equal(t, update.Status{Running: strings.TrimSpace(version.GetVersion())}, got)
}

// The route is the organiser's, in file mode and in locked mode, officiated
// or self-run (where the operational routes are public).
func TestUpdate_OrganiserOnly(t *testing.T) {
	hash, err := bcrypt.GenerateFromPassword([]byte("main-pw"), bcrypt.MinCost)
	require.NoError(t, err)
	locked, err := NewBcryptVerifier(string(hash))
	require.NoError(t, err)

	for _, mode := range []struct {
		name string
		seed func(*testing.T, *state.Store)
	}{{"officiated", seedOfficiatedTournament}, {"self-run", seedSelfRunTournament}} {
		for _, isLocked := range []bool{false, true} {
			name := mode.name + " file mode"
			if isLocked {
				name = mode.name + " locked mode"
			}
			t.Run(name, func(t *testing.T) {
				store := newTempStore(t)
				mode.seed(t, store)
				verifier := NewFileVerifier(store)
				if isLocked {
					verifier = locked
				}
				r := updateRouter(t, store, verifier, fakeUpdates{newerRelease()})

				empty, wrong, right := "", "not-it", "main-pw"
				for _, pw := range []*string{nil, &empty, &wrong} {
					w := getUpdate(r, pw)
					assert.Equal(t, http.StatusUnauthorized, w.Code, w.Body.String())
					assert.NotContains(t, w.Body.String(), "v2.8", "a refusal tells no version")
				}
				assert.Equal(t, http.StatusOK, getUpdate(r, &right).Code)
			})
		}
	}
}

// Before a tournament is set up there is no organiser to answer.
func TestUpdate_RefusedBeforeTheTournamentIsSetUp(t *testing.T) {
	store := newTempStore(t)
	r := updateRouter(t, store, NewFileVerifier(store), fakeUpdates{newerRelease()})
	assert.Equal(t, http.StatusForbidden, getUpdate(r, nil).Code)
}
