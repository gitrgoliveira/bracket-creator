package mobileapp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// checkRig mounts the phone test's two routes as the server does: the code
// door behind the real admin gate, the check link on the root engine, over
// a stubbed interface list, a clock the test moves and a recording hub.
type checkRig struct {
	r     *gin.Engine
	store *state.Store
	dir   string
	ifs   *stubInterfaces
	codes *checkCodeRegistry
	hub   *recordingBroadcaster
	clock time.Time
}

func newCheckRig(t *testing.T, mode string) *checkRig {
	t.Helper()
	gin.SetMode(gin.TestMode)
	dir := t.TempDir()
	store, err := state.NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name: "Check Taikai", Date: "01-06-2026", Venue: "Dojo", Courts: []string{"A"},
		Password: addressTestPassword, Mode: mode, PublicURL: "http://192.168.1.20:8080",
	}))
	rig := &checkRig{
		store: store, dir: dir,
		ifs:   &stubInterfaces{addrs: append(loopbackAddrs(), upAddr("192.168.1.20"))},
		hub:   &recordingBroadcaster{},
		clock: time.UnixMilli(1_800_000_000_000),
	}
	a := newAddressStatus(store, func() ([]interfaceAddress, error) { return rig.ifs.list() }, rig.hub)
	a.now = func() time.Time { return rig.clock }
	rig.codes = newCheckCodeRegistry()
	rig.codes.now = func() time.Time { return rig.clock }
	r := gin.New()
	registerCheckRoute(r, rig.codes, store, rig.hub)
	group := adminGroup(r, DefaultMaxBodyBytes, NewFileVerifier(store), store, false)
	RegisterCheckCodeHandlers(group, a, rig.codes)
	RegisterAddressStatusHandlers(group, a)
	rig.r = r
	return rig
}

func (rig *checkRig) mint(t *testing.T, address string) string {
	t.Helper()
	w := rig.post(t, addressTestPassword, map[string]any{"address": address})
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, "no-store", w.Header().Get("Cache-Control"))
	var body struct {
		Code        string `json:"code"`
		ExpiresAt   int64  `json:"expiresAt"`
		ExpiresInMs int64  `json:"expiresInMs"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.NotEmpty(t, body.Code)
	assert.Equal(t, rig.clock.Add(checkCodeTTL).UnixMilli(), body.ExpiresAt)
	assert.Equal(t, checkCodeTTL.Milliseconds(), body.ExpiresInMs)
	return body.Code
}

func (rig *checkRig) post(t *testing.T, password string, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	require.NoError(t, err)
	req := httptest.NewRequest(http.MethodPost, "/api/tournament/check-codes", bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	if password != "" {
		req.Header.Set("X-Tournament-Password", password)
	}
	w := httptest.NewRecorder()
	rig.r.ServeHTTP(w, req)
	return w
}

func (rig *checkRig) open(t *testing.T, code string) *httptest.ResponseRecorder {
	t.Helper()
	return openCheckLink(t, rig.r, code)
}

func openCheckLink(t *testing.T, r http.Handler, code string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/check/"+url.PathEscape(code), nil)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

// assertLandsOnTheViewer checks the one answer the check link ever gives:
// 303 to ../ with no body, never cached.
func assertLandsOnTheViewer(t *testing.T, w *httptest.ResponseRecorder) {
	t.Helper()
	assert.Equal(t, http.StatusSeeOther, w.Code)
	assert.Equal(t, "../", w.Header().Get("Location"))
	assert.Equal(t, "no-store", w.Header().Get("Cache-Control"))
	assert.Empty(t, w.Body.String(), "the check link shows nothing of its own")
}

func (rig *checkRig) checkFile(t *testing.T) ([]byte, time.Time) {
	t.Helper()
	path := filepath.Join(rig.dir, state.AddressCheckFilename)
	raw, err := os.ReadFile(path)
	require.NoError(t, err)
	info, err := os.Stat(path)
	require.NoError(t, err)
	return raw, info.ModTime()
}

func TestCheckLink_ALiveCodePassesOnceAndLandsOnTheViewer(t *testing.T) {
	rig := newCheckRig(t, state.TournamentModeOfficiated)
	code := rig.mint(t, "http://192.168.1.20:8080")

	w := rig.open(t, code)
	assertLandsOnTheViewer(t, w)
	assert.NotContains(t, w.Body.String(), "Check Taikai")
	check := rig.store.LoadAddressCheck()
	require.NotNil(t, check.Pass)
	assert.Equal(t, state.AddressPass{Address: "http://192.168.1.20:8080", Addresses: []string{"192.168.1.20"}, At: rig.clock.UnixMilli()}, *check.Pass)
	assert.Equal(t, []EventType{EventAddressChecked}, rig.hub.events)
	before, mtime := rig.checkFile(t)

	// A second open before the expiry, a scanner's preview or the phone
	// opening the link again, lands on the viewer the same way and writes
	// nothing, not even a later time.
	rig.clock = rig.clock.Add(time.Minute)
	assertLandsOnTheViewer(t, rig.open(t, code))
	after, mtime2 := rig.checkFile(t)
	assert.Equal(t, before, after)
	assert.Equal(t, mtime, mtime2)
	assert.Equal(t, []EventType{EventAddressChecked}, rig.hub.events, "no second event")
}

func TestCheckLink_AnExpiredOrUnknownCodeLandsOnTheViewerAndWritesNothing(t *testing.T) {
	rig := newCheckRig(t, state.TournamentModeOfficiated)
	code := rig.mint(t, "http://192.168.1.20:8080")
	rig.clock = rig.clock.Add(checkCodeTTL)
	for _, c := range []string{code, "unknown-code", "x"} {
		assertLandsOnTheViewer(t, rig.open(t, c))
	}
	assert.Equal(t, state.AddressCheck{}, rig.store.LoadAddressCheck())
	_, err := os.Stat(filepath.Join(rig.dir, state.AddressCheckFilename))
	assert.ErrorIs(t, err, os.ErrNotExist)
	assert.Empty(t, rig.hub.events)
}

// The relative Location keeps the phone on the address it scanned, a path a
// reverse proxy puts in front of the app included.
func TestCheckLink_TheRedirectResolvesToTheViewerPage(t *testing.T) {
	rig := newCheckRig(t, state.TournamentModeOfficiated)
	loc, err := url.Parse(rig.open(t, "any").Header().Get("Location"))
	require.NoError(t, err)
	for scanned, viewer := range map[string]string{
		"http://192.168.1.20:8080/check/abc":    "http://192.168.1.20:8080/",
		"https://taikai.example/check/abc":      "https://taikai.example/",
		"https://example.org/bracket/check/abc": "https://example.org/bracket/",
	} {
		base, err := url.Parse(scanned)
		require.NoError(t, err)
		assert.Equal(t, viewer, base.ResolveReference(loc).String(), scanned)
	}
}

func TestCheckLink_APassForOneAddressDoesNotTestAnother(t *testing.T) {
	rig := newCheckRig(t, state.TournamentModeOfficiated)
	lan := rig.mint(t, "http://192.168.1.20:8080")
	public := rig.mint(t, "https://taikai.example")

	assertLandsOnTheViewer(t, rig.open(t, public))
	pass := rig.store.LoadAddressCheck().Pass
	require.NotNil(t, pass)
	assert.Equal(t, "https://taikai.example", pass.Address, "the pass names the address its code was made for, never another")

	// The other code still passes, for its own address.
	rig.clock = rig.clock.Add(time.Second)
	assertLandsOnTheViewer(t, rig.open(t, lan))
	pass = rig.store.LoadAddressCheck().Pass
	require.NotNil(t, pass)
	assert.Equal(t, "http://192.168.1.20:8080", pass.Address)
}

// The pass is stored with the addresses the code was made on: a network
// change between the code and the scan makes the page read it as for the
// old set, not today's.
func TestCheckLink_ThePassCarriesTheAddressesOfTheMint(t *testing.T) {
	rig := newCheckRig(t, state.TournamentModeOfficiated)
	code := rig.mint(t, "http://192.168.1.20:8080")
	rig.ifs.addrs = append(loopbackAddrs(), upAddr("10.0.0.5"))
	assertLandsOnTheViewer(t, rig.open(t, code))
	pass := rig.store.LoadAddressCheck().Pass
	require.NotNil(t, pass)
	assert.Equal(t, []string{"192.168.1.20"}, pass.Addresses)
}

func TestCheckCodes_Refusals(t *testing.T) {
	rig := newCheckRig(t, state.TournamentModeOfficiated)
	for name, body := range map[string]any{
		"no address":     map[string]any{},
		"not a web link": map[string]any{"address": "ftp://192.168.1.20"},
		"no host":        map[string]any{"address": "http://"},
		"too long":       map[string]any{"address": "http://a.example/" + string(bytes.Repeat([]byte("a"), MaxLenPublicURL))},
		"not an object":  []string{"http://a.example"},
	} {
		w := rig.post(t, addressTestPassword, body)
		assert.Equal(t, http.StatusBadRequest, w.Code, name)
		assert.Equal(t, checkCodeCodeBadRequest, errorCode(t, w), name)
	}
	assert.Empty(t, rig.codes.codes)

	rig.ifs.err = assert.AnError
	w := rig.post(t, addressTestPassword, map[string]any{"address": "http://192.168.1.20:8080"})
	assert.Equal(t, http.StatusInternalServerError, w.Code)
	assert.Equal(t, addressCodeUnavailable, errorCode(t, w))
	assert.Empty(t, rig.codes.codes)
}

func TestCheckCodes_RefusedWithoutThePassword(t *testing.T) {
	for _, mode := range []string{state.TournamentModeOfficiated, state.TournamentModeSelfRun} {
		t.Run(mode, func(t *testing.T) {
			rig := newCheckRig(t, mode)
			assert.True(t, isSelfRunMainGatedConfigRoute(http.MethodPost, "/api/tournament/check-codes"))
			for _, pw := range []string{"", "wrong"} {
				w := rig.post(t, pw, map[string]any{"address": "http://192.168.1.20:8080"})
				assert.Equal(t, http.StatusUnauthorized, w.Code, "password %q: %s", pw, w.Body.String())
			}
			assert.Empty(t, rig.codes.codes)
		})
	}
}

// --- through the server's own router ---------------------------------------

func mintThrough(t *testing.T, r http.Handler, password, address string) string {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"address": address})
	require.NoError(t, err)
	req := httptest.NewRequest(http.MethodPost, "/api/tournament/check-codes", bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Tournament-Password", password)
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var body struct {
		Code string `json:"code"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	require.NotEmpty(t, body.Code)
	return body.Code
}

// The server mounts the check link ahead of the page fallback, so it never
// serves the page itself, and a live code it made passes there.
func TestCheckLink_MountedByTheServer(t *testing.T) {
	rig := newBackupRig(t)
	assertLandsOnTheViewer(t, openCheckLink(t, rig.r, "unknown"))
	assert.Nil(t, rig.store.LoadAddressCheck().Pass)

	code := mintThrough(t, rig.r, backupTestPassword, "http://192.168.1.20:8080")
	assertLandsOnTheViewer(t, openCheckLink(t, rig.r, code))
	pass := rig.store.LoadAddressCheck().Pass
	require.NotNil(t, pass)
	assert.Equal(t, "http://192.168.1.20:8080", pass.Address)
}

// The check link is behind the same per-address limit as /api/, so its codes
// cannot be guessed at speed.
func TestCheckLink_IsRateLimited(t *testing.T) {
	t.Setenv("API_RATE_LIMIT", "0.001")
	t.Setenv("API_RATE_LIMIT_BURST", "1")
	rig := newBackupRig(t)
	assertLandsOnTheViewer(t, openCheckLink(t, rig.r, "first"))
	w := openCheckLink(t, rig.r, "second")
	assert.Equal(t, http.StatusTooManyRequests, w.Code, w.Body.String())
}

// A code made for a tournament the whole of which was then replaced stores
// no pass; a competition restore keeps the codes.
func TestCheckCodes_DroppedWhenTheTournamentIsReplaced(t *testing.T) {
	replaceAll := map[string]state.RestoreDecision{
		"alpha": {Action: state.RestoreReplace},
		"beta":  {Action: state.RestoreReplace},
	}

	t.Run("a whole-tournament restore", func(t *testing.T) {
		rig := newBackupRig(t)
		archive := takeBackup(t, rig.r, "/api/tournament/backup")
		code := mintThrough(t, rig.r, backupTestPassword, "http://192.168.1.20:8080")
		w := restorePost(t, rig.r, "/api/tournament/restore", archive,
			map[string]string{"decisions": decisionsJSON(t, replaceAll)}, backupTestPassword, backupTestPassword)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		assertLandsOnTheViewer(t, openCheckLink(t, rig.r, code))
		assert.Nil(t, rig.store.LoadAddressCheck().Pass)
	})

	t.Run("a competition restore keeps them", func(t *testing.T) {
		rig := newBackupRig(t)
		archive := takeBackup(t, rig.r, "/api/competitions/alpha/backup")
		code := mintThrough(t, rig.r, backupTestPassword, "http://192.168.1.20:8080")
		w := restorePost(t, rig.r, "/api/tournament/restore", archive,
			map[string]string{"decisions": decisionsJSON(t, map[string]state.RestoreDecision{"alpha": {Action: state.RestoreReplace}})},
			backupTestPassword, backupTestPassword)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		assertLandsOnTheViewer(t, openCheckLink(t, rig.r, code))
		assert.NotNil(t, rig.store.LoadAddressCheck().Pass)
	})

	t.Run("a new tournament", func(t *testing.T) {
		rig := newBackupRig(t)
		code := mintThrough(t, rig.r, backupTestPassword, "http://192.168.1.20:8080")
		// The folder's tournament is gone (removed by hand while the server
		// ran), so the next POST /api/tournament makes a new one.
		require.NoError(t, os.Remove(filepath.Join(rig.dir, "tournament.md")))
		body, err := json.Marshal(map[string]any{"name": "Fresh Taikai", "date": "01-06-2026", "password": "fresh-pw", "courts": []string{"A"}})
		require.NoError(t, err)
		req := httptest.NewRequest(http.MethodPost, "/api/tournament", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		rig.r.ServeHTTP(w, req)
		require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
		assertLandsOnTheViewer(t, openCheckLink(t, rig.r, code))
		assert.Nil(t, rig.store.LoadAddressCheck().Pass)
	})
}
