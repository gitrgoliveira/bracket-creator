package mobileapp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// newLaunchTestRouter is a router over an empty folder, in launch mode or
// not, serving a minimal page.
func newLaunchTestRouter(t *testing.T, opts RouterOptions) (http.Handler, *state.Store) {
	t.Helper()
	dir, err := os.MkdirTemp("", "launch-bootstrap-*")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(dir) })
	store, err := state.NewStore(dir)
	require.NoError(t, err)
	hub := NewHub()
	t.Cleanup(hub.Close)
	files := fstest.MapFS{
		"web-mobile/index.html": {Data: []byte("<html><head>\n<title>Bracket Creator Mobile</title>\n</head><body></body></html>")},
	}
	r, _, limiter := NewRouterWithHub(store, engine.New(store), resources.NewResources(nil, files), nil, hub, opts)
	t.Cleanup(limiter.Close)
	return r, store
}

// launchRequest is a request from remoteAddr, addressed to host, with origin
// as its Origin header ("" for none).
func launchRequest(method, path, remoteAddr, host, origin string, body any) *http.Request {
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	req.RemoteAddr = remoteAddr
	req.Host = host
	req.Header.Set("Content-Type", "application/json")
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	return req
}

func newTournamentBody() state.Tournament {
	return state.Tournament{Name: "Spring Taikai", Password: "secret", Courts: []string{"A"}}
}

// FR5: in launch mode, the tournament of an empty folder is created from the
// computer running the app, by the app's own page, and from nowhere else.
func TestLaunchBootstrap_OnlyThisComputerCreatesTheTournament(t *testing.T) {
	const local = "127.0.0.1:50000"
	for _, tc := range []struct {
		name               string
		method             string
		remoteAddr, host   string
		origin             string
		wantStatus         int
		wantRefusedLocally bool
	}{
		{"a device in the hall", http.MethodPost, "192.168.1.40:50000", "192.168.1.10:8080", "", http.StatusForbidden, true},
		{"a device in the hall, by PUT", http.MethodPut, "192.168.1.40:50000", "192.168.1.10:8080", "", http.StatusForbidden, true},
		{"a forwarded header does not make a hall device local", http.MethodPost, "192.168.1.40:50000", "localhost:8080", "", http.StatusForbidden, true},
		{"a page on another site in this computer's browser", http.MethodPost, local, "localhost:8080", "https://example.com", http.StatusForbidden, true},
		{"another port on this computer is another site", http.MethodPost, local, "localhost:8080", "http://localhost:9999", http.StatusForbidden, true},
		{"a DNS-rebound name reaching this computer", http.MethodPost, local, "rebound.example:8080", "http://rebound.example:8080", http.StatusForbidden, true},
		{"this computer's own page", http.MethodPost, local, "localhost:8080", "http://localhost:8080", http.StatusCreated, false},
		{"this computer with no Origin (not a browser page)", http.MethodPost, local, "127.0.0.1:8080", "", http.StatusCreated, false},
		{"this computer over IPv6", http.MethodPost, "[::1]:50000", "[::1]:8080", "http://[::1]:8080", http.StatusCreated, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r, store := newLaunchTestRouter(t, RouterOptions{Launch: true, OpenFolder: "/tmp/x"})
			req := launchRequest(tc.method, "/api/tournament", tc.remoteAddr, tc.host, tc.origin, newTournamentBody())
			if tc.name == "a forwarded header does not make a hall device local" {
				req.Header.Set("X-Forwarded-For", "127.0.0.1")
				req.Header.Set("X-Real-IP", "127.0.0.1")
			}
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			if tc.method == http.MethodPut && tc.wantStatus == http.StatusCreated {
				tc.wantStatus = http.StatusOK
			}
			require.Equal(t, tc.wantStatus, w.Code, w.Body.String())
			saved, err := store.LoadTournament()
			require.NoError(t, err)
			if tc.wantRefusedLocally {
				var body map[string]any
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
				assert.Equal(t, launchCreateLocalOnlyCode, body["code"])
				assert.Equal(t, launchCreateLocalOnlySentence, body["error"])
				assert.Nil(t, saved, "a refused create must write nothing")
			} else {
				require.NotNil(t, saved)
				assert.Equal(t, "Spring Taikai", saved.Name)
			}
		})
	}
}

// Without launch mode (`mobile-app`), the create stays as it was: the first
// caller creates the tournament, from wherever (the operator chose to listen
// on the network).
func TestLaunchBootstrap_MobileAppKeepsTheOpenCreate(t *testing.T) {
	r, store := newLaunchTestRouter(t, RouterOptions{})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, launchRequest(http.MethodPost, "/api/tournament", "192.168.1.40:50000", "192.168.1.10:8080", "", newTournamentBody()))
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	saved, err := store.LoadTournament()
	require.NoError(t, err)
	require.NotNil(t, saved)
}

// Once the tournament exists, the guard steps aside: a device in the hall that
// signs in writes as it always did, and one that does not gets the sign-in's
// own 401, never the create refusal.
func TestLaunchBootstrap_GuardEndsOnceTheTournamentExists(t *testing.T) {
	r, store := newLaunchTestRouter(t, RouterOptions{Launch: true, OpenFolder: "/tmp/x"})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, launchRequest(http.MethodPost, "/api/tournament", "127.0.0.1:50000", "localhost:8080", "http://localhost:8080", newTournamentBody()))
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())

	stored, err := store.LoadTournament()
	require.NoError(t, err)
	body := map[string]any{
		"name":              "Spring Taikai 2",
		"password":          "secret",
		"courts":            []string{"A"},
		"tournamentVersion": state.TournamentVersion(stored),
	}
	w = httptest.NewRecorder()
	req := launchRequest(http.MethodPut, "/api/tournament", "192.168.1.40:50000", "192.168.1.10:8080", "", body)
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusUnauthorized, w.Code, w.Body.String())

	w = httptest.NewRecorder()
	req = launchRequest(http.MethodPut, "/api/tournament", "192.168.1.40:50000", "192.168.1.10:8080", "", body)
	req.Header.Set("X-Tournament-Password", "secret")
	r.ServeHTTP(w, req)
	assert.Equal(t, http.StatusOK, w.Code, w.Body.String())
}

// The guard judges the create only: another request before the tournament
// exists gets AuthMiddleware's own answer.
func TestLaunchBootstrap_OtherRequestsReachTheSignIn(t *testing.T) {
	r, _ := newLaunchTestRouter(t, RouterOptions{Launch: true, OpenFolder: "/tmp/x"})
	w := httptest.NewRecorder()
	r.ServeHTTP(w, launchRequest(http.MethodGet, "/api/tournament", "192.168.1.40:50000", "192.168.1.10:8080", "", nil))
	assert.Equal(t, http.StatusForbidden, w.Code)
	assert.Contains(t, w.Body.String(), "tournament not configured yet")
}

// The page of a launch carries the bc-launch tag, at / and on every page
// route, so it knows its mode before any request answers; a `mobile-app` page
// does not.
func TestLaunchMeta_OnTheLaunchPageOnly(t *testing.T) {
	launch, _ := newLaunchTestRouter(t, RouterOptions{Launch: true, OpenFolder: "/tmp/x"})
	for _, path := range []string{"/", "/admin", "/admin/competitions"} {
		w := getPath(launch, path)
		require.Equal(t, http.StatusOK, w.Code, path)
		page := w.Body.String()
		assert.Contains(t, page, LaunchMetaTag, path)
		assert.Less(t, strings.Index(page, LaunchMetaTag), strings.Index(page, "</head>"), "the tag sits in <head>")
	}
	plain, _ := newLaunchTestRouter(t, RouterOptions{})
	w := getPath(plain, "/")
	require.Equal(t, http.StatusOK, w.Code)
	assert.NotContains(t, w.Body.String(), "bc-launch")
}

func TestWithLaunchMeta_PageWithoutHeadIsUnchanged(t *testing.T) {
	page := []byte("<html><body></body></html>")
	assert.Equal(t, page, WithLaunchMeta(page))
}

// auth-config's launch block: present in launch mode only; the folder path is
// told to this computer alone.
func TestAuthConfig_LaunchBlock(t *testing.T) {
	gin.SetMode(gin.TestMode)
	read := func(t *testing.T, opts RouterOptions, remoteAddr, host string) map[string]any {
		t.Helper()
		r, _ := newLaunchTestRouter(t, opts)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, launchRequest(http.MethodGet, "/api/auth-config", remoteAddr, host, "", nil))
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		var body map[string]any
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
		return body
	}
	opts := RouterOptions{Launch: true, OpenFolder: "/Users/someone/Documents/Bracket Creator/Spring"}

	local := read(t, opts, "127.0.0.1:50000", "localhost:8080")
	assert.Equal(t, map[string]any{
		"folderOpen":      true,
		"canChooseFolder": true,
		"folder":          opts.OpenFolder,
	}, local["launch"])

	hall := read(t, opts, "192.168.1.40:50000", "192.168.1.10:8080")
	assert.Equal(t, map[string]any{
		"folderOpen":      true,
		"canChooseFolder": false,
	}, hall["launch"], "a hall device is never told the folder's path")

	rebound := read(t, opts, "127.0.0.1:50000", "rebound.example:8080")
	assert.Equal(t, false, rebound["launch"].(map[string]any)["canChooseFolder"])

	plain := read(t, RouterOptions{}, "127.0.0.1:50000", "localhost:8080")
	assert.NotContains(t, plain, "launch", "a mobile-app answer carries no launch block")
}

func TestNewLaunchAuthConfig_NoFolderOpen(t *testing.T) {
	req := launchRequest(http.MethodGet, "/api/auth-config", "127.0.0.1:50000", "localhost:8080", "", nil)
	assert.Equal(t, &LaunchAuthConfig{FolderOpen: false, CanChooseFolder: true}, NewLaunchAuthConfig(req, ""))
}
