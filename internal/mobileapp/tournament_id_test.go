package mobileapp

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

const (
	openTournamentTestID  = "11111111-1111-4111-8111-111111111111"
	otherTournamentTestID = "22222222-2222-4222-8222-222222222222"
)

// newTournamentIDRig is the app's router over a stored tournament whose id is
// openTournamentTestID.
func newTournamentIDRig(t *testing.T) (*state.Store, http.Handler, *Hub) {
	t.Helper()
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		ID: openTournamentTestID, Name: "Id Taikai", Date: "01-06-2026", Venue: "Dojo",
		Courts: []string{"A"}, Password: backupTestPassword, Mode: state.TournamentModeOfficiated,
	}))
	r, hub := newBackupRouter(t, store)
	return store, r, hub
}

func tournamentIDRequest(r http.Handler, method, path, password, tournamentID string, body any) *httptest.ResponseRecorder {
	var rd *bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rd = bytes.NewReader(b)
	} else {
		rd = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	if password != "" {
		req.Header.Set("X-Tournament-Password", password)
	}
	if tournamentID != "" {
		req.Header.Set(tournamentIDHeader, tournamentID)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

func storedTournamentID(t *testing.T, store *state.Store) string {
	t.Helper()
	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	require.NotNil(t, tourn)
	return tourn.ID
}

func TestTournamentIDGuard_RefusesARequestNamingAnotherTournament(t *testing.T) {
	_, r, _ := newTournamentIDRig(t)
	for _, tc := range []struct{ method, path, password string }{
		{http.MethodGet, "/api/viewer/tournament", ""},
		{http.MethodGet, "/api/tournament", backupTestPassword},
		{http.MethodPost, "/api/events/ticket", ""},
		{http.MethodPost, "/api/write-sequence", backupTestPassword},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			w := tournamentIDRequest(r, tc.method, tc.path, tc.password, otherTournamentTestID, nil)
			require.Equal(t, http.StatusConflict, w.Code, w.Body.String())
			var body map[string]string
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
			assert.Equal(t, otherTournamentCode, body["code"])
			assert.Equal(t, openTournamentTestID, body["tournamentId"], "the refusal names the tournament open here")
			assert.NotEmpty(t, body["error"])
		})
	}
}

func TestTournamentIDGuard_LetsTheOpenTournamentAndAnUnnamedRequestThrough(t *testing.T) {
	_, r, _ := newTournamentIDRig(t)
	for _, id := range []string{openTournamentTestID, ""} {
		w := tournamentIDRequest(r, http.MethodGet, "/api/viewer/tournament", "", id, nil)
		assert.Equal(t, http.StatusOK, w.Code, "id %q: %s", id, w.Body.String())
	}
}

// The guard runs before the sign-in: a page holding another tournament's
// password is told the tournament is wrong, not asked to sign in.
func TestTournamentIDGuard_JudgesTheTournamentBeforeThePassword(t *testing.T) {
	_, r, _ := newTournamentIDRig(t)
	w := tournamentIDRequest(r, http.MethodGet, "/api/tournament", "another-tournaments-password", otherTournamentTestID, nil)
	assert.Equal(t, http.StatusConflict, w.Code, w.Body.String())
	w = tournamentIDRequest(r, http.MethodGet, "/api/tournament", "another-tournaments-password", openTournamentTestID, nil)
	assert.Equal(t, http.StatusUnauthorized, w.Code, w.Body.String())
}

// A server with no tournament yet refuses a request naming one: the device's
// tournament is not the one open here.
func TestTournamentIDGuard_RefusesANamedRequestWhileNoTournamentIsStored(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	r, _ := newBackupRouter(t, store)
	w := tournamentIDRequest(r, http.MethodGet, "/api/viewer/tournament", "", openTournamentTestID, nil)
	assert.Equal(t, http.StatusConflict, w.Code, w.Body.String())
}

// A tournament.md the store cannot read is served as a default record naming
// no id: no request is refused as naming another tournament, as the store's
// start promises, or every device holding the tournament's id would be locked
// out until the file is repaired.
func TestTournamentIDGuard_DoesNotJudgeWhileTheStoredTournamentNamesNoID(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tournament.md"), []byte("not a front matter file"), 0o600))
	store, err := state.NewStore(dir)
	require.NoError(t, err)
	r, _ := newBackupRouter(t, store)
	w := tournamentIDRequest(r, http.MethodGet, "/api/viewer/tournament", "", openTournamentTestID, nil)
	assert.NotEqual(t, http.StatusConflict, w.Code, w.Body.String())
}

func TestWriteSequence_ForwardsTheTournamentIDToEveryPart(t *testing.T) {
	assert.True(t, slices.Contains(writeSequenceHeaders, tournamentIDHeader))
}

func TestTournamentID_IsAllowedByCORS(t *testing.T) {
	_, r, _ := newTournamentIDRig(t)
	w := tournamentIDRequest(r, http.MethodOptions, "/api/tournament", "", "", nil)
	assert.Contains(t, w.Header().Get("Access-Control-Allow-Headers"), tournamentIDHeader)
}

func TestAuthConfig_NamesTheOpenTournament(t *testing.T) {
	_, r, _ := newTournamentIDRig(t)
	w := tournamentIDRequest(r, http.MethodGet, "/api/auth-config", "", "", nil)
	require.Equal(t, http.StatusOK, w.Code)
	var cfg authConfigResponse
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &cfg))
	assert.Equal(t, openTournamentTestID, cfg.TournamentID)

	empty, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	re, _ := newBackupRouter(t, empty)
	w = tournamentIDRequest(re, http.MethodGet, "/api/auth-config", "", "", nil)
	require.Equal(t, http.StatusOK, w.Code)
	assert.Contains(t, w.Body.String(), `"tournamentId":""`)
}

// A stored unclaimed placeholder is no tournament yet: auth-config names no id
// for it, so the page that creates the tournament learns the minted one rather
// than reading it as another tournament and reloading (which drops its sign-in).
func TestAuthConfig_NamesNoIDForTheUnclaimedPlaceholder(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{ID: openTournamentTestID, Name: "New Tournament"}))
	r, _ := newBackupRouter(t, store)
	w := tournamentIDRequest(r, http.MethodGet, "/api/auth-config", "", "", nil)
	require.Equal(t, http.StatusOK, w.Code)
	assert.Contains(t, w.Body.String(), `"tournamentId":""`)

	body := map[string]any{"name": "Fresh Taikai", "date": "10-05-2026", "venue": "Hall", "courts": []string{"A"}, "password": backupTestPassword}
	w = tournamentIDRequest(r, http.MethodPost, "/api/tournament", "", "", body)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	minted := storedTournamentID(t, store)
	assert.NotEqual(t, openTournamentTestID, minted)
	w = tournamentIDRequest(r, http.MethodGet, "/api/auth-config", "", "", nil)
	assert.Contains(t, w.Body.String(), `"tournamentId":"`+minted+`"`)
}

// The public tournament read names no id for the stored unclaimed placeholder
// either, so the page learns the id of the tournament created over it first,
// and a stored tournament still names its own.
func TestViewerTournament_NamesNoIDForTheUnclaimedPlaceholder(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{ID: openTournamentTestID, Name: "New Tournament"}))
	r, _ := newBackupRouter(t, store)
	w := tournamentIDRequest(r, http.MethodGet, "/api/viewer/tournament", "", "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Empty(t, decodeMap(t, w)["id"], "the placeholder's derived id is not told")

	body := map[string]any{"name": "Fresh Taikai", "date": "10-05-2026", "venue": "Hall", "courts": []string{"A"}, "password": backupTestPassword}
	w = tournamentIDRequest(r, http.MethodPost, "/api/tournament", "", "", body)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	minted := storedTournamentID(t, store)
	w = tournamentIDRequest(r, http.MethodGet, "/api/viewer/tournament", "", "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, minted, decodeMap(t, w)["id"])
}

// The first POST mints the id; a re-POST over the stored tournament keeps it,
// whatever either body sends.
func TestTournamentPost_MintsTheIDAndARePostKeepsIt(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	r, _ := newBackupRouter(t, store)
	body := map[string]any{"id": otherTournamentTestID, "name": "Fresh Taikai", "date": "10-05-2026", "venue": "Hall", "courts": []string{"A"}, "password": backupTestPassword}
	w := tournamentIDRequest(r, http.MethodPost, "/api/tournament", "", "", body)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	minted := storedTournamentID(t, store)
	assert.True(t, state.IsClientUUID(minted), "a lowercase UUID v4: %q", minted)
	assert.NotEqual(t, otherTournamentTestID, minted, "the body never chooses the id")
	assert.Contains(t, w.Body.String(), `"id":"`+minted+`"`)

	w = tournamentIDRequest(r, http.MethodPost, "/api/tournament", backupTestPassword, "", body)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	assert.Equal(t, minted, storedTournamentID(t, store))
}

func TestTournamentPut_KeepsTheStoredID(t *testing.T) {
	store, r, _ := newTournamentIDRig(t)
	w := tournamentIDRequest(r, http.MethodGet, "/api/tournament", backupTestPassword, "", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var body map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
	assert.Equal(t, openTournamentTestID, body["id"])
	body["id"] = otherTournamentTestID
	body["name"] = "Renamed Taikai"
	w = tournamentIDRequest(r, http.MethodPut, "/api/tournament", backupTestPassword, "", body)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	assert.Equal(t, "Renamed Taikai", tourn.Name)
	assert.Equal(t, openTournamentTestID, tourn.ID)
}

// The bootstrap PUT (no tournament stored) creates the tournament, so it
// mints its id, and tells the open streams.
func TestTournamentPut_TheBootstrapSaveMintsTheIDAndAnnouncesIt(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	r, hub := newBackupRouter(t, store)
	ch := hub.Subscribe()
	defer hub.Unsubscribe(ch)
	body := map[string]any{"tournamentVersion": "0000000000000000", "id": otherTournamentTestID, "name": "Put Taikai", "date": "10-05-2026", "venue": "Hall", "courts": []string{"A"}, "password": backupTestPassword}
	w := tournamentIDRequest(r, http.MethodPut, "/api/tournament", "", "", body)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	minted := storedTournamentID(t, store)
	assert.True(t, state.IsClientUUID(minted), "a lowercase UUID v4: %q", minted)
	assert.NotEqual(t, otherTournamentTestID, minted)
	assert.True(t, waitForPayload(t, ch, `"tournamentId":"`+minted+`"`), "the new id is announced")
}

func TestPasswordReset_KeepsTheTournamentID(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{ID: openTournamentTestID, Name: "T", Password: "old"}))
	r, _ := newBackupRouter(t, store)
	w := postReset(r, loopbackPeer, nil)
	require.Equal(t, http.StatusNoContent, w.Code, w.Body.String())
	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	assert.Equal(t, "new-password", tourn.Password)
	assert.Equal(t, openTournamentTestID, tourn.ID)
}

// A restore of another tournament's backup takes the backup's id and tells
// every open stream the new one.
func TestRestore_TakesTheBackupsTournamentIDAndAnnouncesIt(t *testing.T) {
	_, src, _ := newTournamentIDRig(t)
	archive := takeBackup(t, src, "/api/tournament/backup")

	dst, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	require.NoError(t, dst.SaveTournament(&state.Tournament{
		ID: otherTournamentTestID, Name: "Other Taikai", Courts: []string{"A"}, Password: backupTestPassword,
	}))
	r, hub := newBackupRouter(t, dst)
	ch := hub.Subscribe()
	defer hub.Unsubscribe(ch)
	w := restorePost(t, r, "/api/tournament/restore", archive, nil, backupTestPassword, backupTestPassword)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, openTournamentTestID, storedTournamentID(t, dst))
	assert.True(t, waitForPayload(t, ch, `"tournamentId":"`+openTournamentTestID+`"`), "the restored tournament's id is announced")
}

// waitForPayload reports whether the hub sends an event whose payload holds
// want within a second.
func waitForPayload(t *testing.T, ch chan historyEntry, want string) bool {
	t.Helper()
	deadline := time.After(time.Second)
	for {
		select {
		case e := <-ch:
			if strings.Contains(e.payload, want) {
				return true
			}
		case <-deadline:
			return false
		}
	}
}

type fakeTournamentIDs struct{ id string }

func (f *fakeTournamentIDs) TournamentID() (string, bool, error) { return f.id, f.id != "", nil }

// failingTournamentIDs is a source whose store cannot say which tournament is
// open.
type failingTournamentIDs struct{}

func (failingTournamentIDs) TournamentID() (string, bool, error) {
	return "", false, errors.New("store unreadable")
}

// A store that cannot say which tournament is open is a server fault: the
// guard answers 500 and the request goes no further.
func TestTournamentIDGuard_AnswersAServerErrorWhenTheOpenIDCannotBeRead(t *testing.T) {
	gin.SetMode(gin.TestMode)
	reached := false
	r := gin.New()
	r.Use(tournamentIDGuard(failingTournamentIDs{}))
	r.GET("/api/viewer/tournament", func(c *gin.Context) { reached = true })

	w := tournamentIDRequest(r, http.MethodGet, "/api/viewer/tournament", "", openTournamentTestID, nil)
	assert.Equal(t, http.StatusInternalServerError, w.Code, w.Body.String())
	assert.False(t, reached, "the request must not reach its handler")
}

func TestHub_AnnouncesOnlyAChangeOfTheTournamentID(t *testing.T) {
	hub := NewHub()
	t.Cleanup(hub.Close)
	src := &fakeTournamentIDs{id: openTournamentTestID}
	hub.attachTournamentIDs(src)
	ch := hub.Subscribe()
	defer hub.Unsubscribe(ch)

	nothingSent := func() bool {
		select {
		case <-ch:
			return false
		default:
			return true
		}
	}
	hub.AnnounceTournamentID()
	assert.True(t, nothingSent(), "the id the streams know is not announced again")

	src.id = otherTournamentTestID
	hub.AnnounceTournamentID()
	select {
	case e := <-ch:
		assert.Equal(t, EventTournamentUpdated, e.typ)
		assert.Contains(t, e.payload, `"tournamentId":"`+otherTournamentTestID+`"`)
	default:
		t.Fatal("a changed id is announced")
	}
	hub.AnnounceTournamentID()
	assert.True(t, nothingSent(), "once told, the same id is not announced again")

	// A hub with no source, a nil hub and a Broadcaster that is not the hub
	// announce nothing.
	NewHub().AnnounceTournamentID()
	var none *Hub
	none.AnnounceTournamentID()
	announceTournamentID(stubBroadcaster{})
}

// The stream's hello names the tournament open when the stream opens, one
// created after the router was built included.
func TestEventStream_HelloNamesTheOpenTournament(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	r, _ := newBackupRouter(t, store)
	require.NoError(t, store.SaveTournament(&state.Tournament{ID: openTournamentTestID, Name: "Late Taikai", Password: backupTestPassword}))

	srv := httptest.NewServer(r)
	t.Cleanup(srv.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/events", nil)
	require.NoError(t, err)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	sc := bufio.NewScanner(resp.Body)
	for sc.Scan() {
		line := sc.Text()
		if !strings.HasPrefix(line, "data: ") || !strings.Contains(line, `"hello":true`) {
			continue
		}
		var hello sseHello
		require.NoError(t, json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &hello))
		assert.Equal(t, openTournamentTestID, hello.TournamentID)
		return
	}
	t.Fatalf("no hello frame: %v", sc.Err())
}

func TestKeptTournamentID(t *testing.T) {
	file := &filePasswordVerifier{}
	assert.Equal(t, openTournamentTestID, keptTournamentID(file, &state.Tournament{ID: openTournamentTestID, Name: "Id Taikai", Password: "pw"}))
	assert.Empty(t, keptTournamentID(file, &state.Tournament{Name: "no id", Password: "pw"}), "a save over a stored tournament never mints")
	id := keptTournamentID(file, nil)
	assert.True(t, state.IsClientUUID(id), "a new lowercase UUID v4: %q", id)

	// The unclaimed placeholder (what a restore of an empty folder's backup
	// stores, with an id derived from its settings) is not a tournament yet: a
	// save over it mints, so two installs never share the placeholder's id.
	placeholder := &state.Tournament{ID: openTournamentTestID, Name: "New Tournament"}
	minted := keptTournamentID(file, placeholder)
	assert.NotEqual(t, openTournamentTestID, minted)
	assert.True(t, state.IsClientUUID(minted), "%q", minted)
}
