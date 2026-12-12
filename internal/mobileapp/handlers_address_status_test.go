package mobileapp

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

const addressTestPassword = "addr-main"

// addressRig mounts the address status routes behind the real admin gate,
// over a stubbed interface list.
type addressRig struct {
	r     *gin.Engine
	store *state.Store
	dir   string
	ifs   *stubInterfaces
	hub   *recordingBroadcaster
	clock time.Time
}

func newAddressRig(t *testing.T, mode, publicURL string) *addressRig {
	t.Helper()
	gin.SetMode(gin.TestMode)
	dir := t.TempDir()
	store, err := state.NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name: "Address Taikai", Date: "01-06-2026", Venue: "Dojo", Courts: []string{"A"},
		Password: addressTestPassword, Mode: mode, PublicURL: publicURL,
	}))
	rig := &addressRig{
		store: store, dir: dir,
		ifs:   &stubInterfaces{addrs: append(loopbackAddrs(), upAddr("192.168.1.20"), upAddr("fe80::1"), upAddr("2001:db8::7"))},
		hub:   &recordingBroadcaster{},
		clock: time.UnixMilli(1_800_000_000_000),
	}
	a := newAddressStatus(store, func() ([]interfaceAddress, error) { return rig.ifs.list() }, rig.hub)
	a.now = func() time.Time { return rig.clock }
	r := gin.New()
	RegisterAddressStatusHandlers(adminGroup(r, DefaultMaxBodyBytes, NewFileVerifier(store), store, false), a)
	rig.r = r
	return rig
}

func (rig *addressRig) setPublicURL(t *testing.T, u string) {
	t.Helper()
	tour, err := rig.store.LoadTournament()
	require.NoError(t, err)
	tour.PublicURL = u
	require.NoError(t, rig.store.SaveTournament(tour))
}

func (rig *addressRig) do(t *testing.T, password, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var reader *bytes.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		require.NoError(t, err)
		reader = bytes.NewReader(raw)
	} else {
		reader = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, reader)
	req.Header.Set("Content-Type", "application/json")
	if password != "" {
		req.Header.Set("X-Tournament-Password", password)
	}
	w := httptest.NewRecorder()
	rig.r.ServeHTTP(w, req)
	return w
}

func (rig *addressRig) status(t *testing.T) addressStatusAnswer {
	t.Helper()
	w := rig.do(t, addressTestPassword, http.MethodGet, "/api/tournament/address-status", nil)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Equal(t, "no-store", w.Header().Get("Cache-Control"))
	var ans addressStatusAnswer
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &ans))
	return ans
}

func (rig *addressRig) confirm(t *testing.T, publicURL string) *httptest.ResponseRecorder {
	t.Helper()
	return rig.do(t, addressTestPassword, http.MethodPost, "/api/tournament/address-confirm", map[string]any{"publicURL": publicURL})
}

func errorCode(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var body struct {
		Code string `json:"code"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body), w.Body.String())
	return body.Code
}

var addressRoutes = []struct{ method, path string }{
	{http.MethodGet, "/api/tournament/address-status"},
	{http.MethodPost, "/api/tournament/address-confirm"},
	{http.MethodPost, "/api/tournament/print-records"},
	{http.MethodDelete, "/api/tournament/print-records"},
}

func TestAddressStatus_HostHeldOrNot(t *testing.T) {
	cases := []struct {
		name, url, host string
		isIP, held      bool
	}{
		{"IPv4 held", "http://192.168.1.20:8080", "192.168.1.20", true, true},
		{"IPv4 not held", "http://192.168.1.21:8080", "192.168.1.21", true, false},
		{"IPv6 held", "http://[2001:db8::7]:8080", "2001:db8::7", true, true},
		{"IPv6 not held", "http://[2001:db8::8]:8080", "2001:db8::8", true, false},
		{"IPv6 link-local held, zone dropped", "http://[fe80::1%25en0]:8080", "fe80::1", true, true},
		{"loopback held", "http://127.0.0.1:8080", "127.0.0.1", true, true},
		{"hostname not judged", "https://taikai.example.com", "taikai.example.com", false, false},
		{"blank", "", "", false, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rig := newAddressRig(t, state.TournamentModeOfficiated, tc.url)
			ans := rig.status(t)
			assert.Equal(t, tc.url, ans.PublicURL)
			assert.Equal(t, tc.host, ans.Host)
			assert.Equal(t, tc.isIP, ans.HostIsIP)
			assert.Equal(t, tc.held, ans.Held)
			assert.Equal(t, []string{"192.168.1.20"}, ans.Addresses, "the current set leaves out loopback, link-local and IPv6 beside IPv4")
			assert.Empty(t, ans.Records)
			assert.Nil(t, ans.Pass)
			assert.Nil(t, ans.Confirmation)
		})
	}
}

func TestAddressStatus_AnswerShapeNeverNull(t *testing.T) {
	rig := newAddressRig(t, state.TournamentModeOfficiated, "")
	rig.ifs.addrs = loopbackAddrs()
	w := rig.do(t, addressTestPassword, http.MethodGet, "/api/tournament/address-status", nil)
	require.Equal(t, http.StatusOK, w.Code)
	var raw map[string]any
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &raw))
	assert.Equal(t, []any{}, raw["addresses"])
	assert.Equal(t, []any{}, raw["records"])
	assert.Contains(t, raw, "pass")
	assert.Nil(t, raw["pass"])
	assert.Contains(t, raw, "confirmation")
	assert.Nil(t, raw["confirmation"])
}

func TestAddressStatus_ListerFailureAnswers500(t *testing.T) {
	rig := newAddressRig(t, state.TournamentModeOfficiated, "http://192.168.1.20:8080")
	rig.ifs.err = errors.New("no interfaces")
	w := rig.do(t, addressTestPassword, http.MethodGet, "/api/tournament/address-status", nil)
	assert.Equal(t, http.StatusInternalServerError, w.Code)
	assert.Equal(t, addressCodeUnavailable, errorCode(t, w))
	w = rig.confirm(t, "http://192.168.1.20:8080")
	assert.Equal(t, http.StatusInternalServerError, w.Code)
	assert.Nil(t, rig.store.LoadAddressCheck().Confirmation)
}

func TestAddressStatus_RefusedWithoutThePassword(t *testing.T) {
	for _, mode := range []string{state.TournamentModeOfficiated, state.TournamentModeSelfRun} {
		t.Run(mode, func(t *testing.T) {
			rig := newAddressRig(t, mode, "http://192.168.1.20:8080")
			for _, rt := range addressRoutes {
				assert.True(t, isSelfRunMainGatedConfigRoute(rt.method, rt.path), "%s %s must stay organiser only in self-run", rt.method, rt.path)
				w := rig.do(t, "", rt.method, rt.path, map[string]any{})
				assert.Equal(t, http.StatusUnauthorized, w.Code, "%s %s without the password", rt.method, rt.path)
				assert.NotContains(t, w.Body.String(), "192.168.1.20", "a refusal names no address")
				w = rig.do(t, "wrong", rt.method, rt.path, map[string]any{})
				assert.Equal(t, http.StatusUnauthorized, w.Code, "%s %s with a wrong password", rt.method, rt.path)
			}
			assert.Nil(t, rig.store.LoadAddressCheck().Confirmation)
			assert.Empty(t, rig.store.LoadPrintRecords())
			// The organiser reaches them.
			rig.status(t)
		})
	}
}

func TestAddressConfirm_StoresThePublicURLAndTheCurrentAddresses(t *testing.T) {
	const u = "http://192.168.1.21:8080"
	rig := newAddressRig(t, state.TournamentModeOfficiated, u)
	w := rig.confirm(t, u)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var ans addressStatusAnswer
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &ans))
	require.NotNil(t, ans.Confirmation, "the answer is the status with the confirmation")
	assert.Equal(t, u, ans.Confirmation.PublicURL)
	assert.Equal(t, []string{"192.168.1.20"}, ans.Confirmation.Addresses)
	assert.Equal(t, rig.clock.UnixMilli(), ans.Confirmation.At)
	assert.False(t, ans.Held, "the confirmation vouches for the address; it does not make this computer hold it")
	assert.Nil(t, ans.Pass, "a confirmation does not mark the address tested")

	// A repeat for the same values writes nothing: the file and its time stay.
	path := filepath.Join(rig.dir, state.AddressCheckFilename)
	before, err := os.ReadFile(path)
	require.NoError(t, err)
	rig.clock = rig.clock.Add(time.Minute)
	require.Equal(t, http.StatusOK, rig.confirm(t, u).Code)
	after, err := os.ReadFile(path)
	require.NoError(t, err)
	assert.Equal(t, before, after, "a repeat confirmation is a no-op")
}

// The page judges "confirmed" as: the confirmation's Public URL is the saved
// one AND its addresses are today's set. These are the facts it reads.
func TestAddressConfirm_LapsesWhenThePublicURLOrTheAddressesChange(t *testing.T) {
	const u = "http://192.168.1.21:8080"
	confirmed := func(ans addressStatusAnswer) bool {
		c := ans.Confirmation
		return c != nil && c.PublicURL == ans.PublicURL && assert.ObjectsAreEqual(c.Addresses, ans.Addresses)
	}

	t.Run("the Public URL changes", func(t *testing.T) {
		rig := newAddressRig(t, state.TournamentModeOfficiated, u)
		require.Equal(t, http.StatusOK, rig.confirm(t, u).Code)
		assert.True(t, confirmed(rig.status(t)))
		rig.setPublicURL(t, "http://192.168.1.22:8080")
		assert.False(t, confirmed(rig.status(t)))
	})

	t.Run("the IPv4 addresses change", func(t *testing.T) {
		rig := newAddressRig(t, state.TournamentModeOfficiated, u)
		require.Equal(t, http.StatusOK, rig.confirm(t, u).Code)
		rig.ifs.addrs = append(loopbackAddrs(), upAddr("10.1.1.4"), upAddr("2001:db8::7"))
		assert.False(t, confirmed(rig.status(t)))
	})

	t.Run("only an IPv6 temporary address changes", func(t *testing.T) {
		rig := newAddressRig(t, state.TournamentModeOfficiated, u)
		require.Equal(t, http.StatusOK, rig.confirm(t, u).Code)
		rig.ifs.addrs = append(loopbackAddrs(), upAddr("192.168.1.20"), upAddr("fe80::1"), upAddr("2001:db8::99"))
		assert.True(t, confirmed(rig.status(t)), "an IPv6 address beside an IPv4 one never lapses the confirmation")
	})
}

func TestAddressConfirm_Refusals(t *testing.T) {
	rig := newAddressRig(t, state.TournamentModeOfficiated, "")
	w := rig.confirm(t, "")
	assert.Equal(t, http.StatusConflict, w.Code)
	assert.Equal(t, addressCodePublicURLBlank, errorCode(t, w))

	rig.setPublicURL(t, "http://192.168.1.21:8080")
	w = rig.confirm(t, "http://192.168.1.99:8080")
	assert.Equal(t, http.StatusConflict, w.Code, "the page confirms the address it showed, never one saved since")
	assert.Equal(t, addressCodePublicURLChanged, errorCode(t, w))

	w = rig.do(t, addressTestPassword, http.MethodPost, "/api/tournament/address-confirm", map[string]any{})
	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Equal(t, addressCodeBadRequest, errorCode(t, w))
	assert.Nil(t, rig.store.LoadAddressCheck().Confirmation)
}

func TestPrintRecords_PostersRecordAndClear(t *testing.T) {
	rig := newAddressRig(t, state.TournamentModeOfficiated, "http://192.168.1.20:8080")
	post := func(body any) *httptest.ResponseRecorder {
		return rig.do(t, addressTestPassword, http.MethodPost, "/api/tournament/print-records", body)
	}
	del := func(body any) *httptest.ResponseRecorder {
		return rig.do(t, addressTestPassword, http.MethodDelete, "/api/tournament/print-records", body)
	}

	w := post(map[string]any{"kind": "posters", "address": " http://192.168.1.20:8080 "})
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	var ans struct {
		Records []state.PrintRecord `json:"records"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &ans))
	want := state.PrintRecord{Kind: state.PrintKindPosters, Address: "http://192.168.1.20:8080", At: rig.clock.UnixMilli()}
	assert.Equal(t, []state.PrintRecord{want}, ans.Records)
	assert.Equal(t, []state.PrintRecord{want}, rig.status(t).Records, "the status carries the records")

	// Printed again later: the time moves, no second line.
	rig.clock = rig.clock.Add(time.Hour)
	require.Equal(t, http.StatusOK, post(map[string]any{"kind": "posters", "address": "http://192.168.1.20:8080"}).Code)
	stored := rig.store.LoadPrintRecords()
	require.Len(t, stored, 1)
	assert.Equal(t, rig.clock.UnixMilli(), stored[0].At)

	// A clear naming the older time leaves the reprint listed.
	w = del(map[string]any{"records": []state.PrintRecord{want}})
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Len(t, rig.store.LoadPrintRecords(), 1)
	// The exact record clears it.
	w = del(map[string]any{"records": stored})
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &ans))
	assert.Equal(t, []state.PrintRecord{}, ans.Records)
	assert.Empty(t, rig.store.LoadPrintRecords())
}

func TestPrintRecords_Refusals(t *testing.T) {
	rig := newAddressRig(t, state.TournamentModeOfficiated, "")
	for _, body := range []map[string]any{
		{"kind": "tags-pdf", "address": "http://192.168.1.20:8080", "competitionId": "alpha"},
		{"kind": "posters"},
		{"kind": "posters", "address": "ftp://192.168.1.20"},
		{"kind": "posters", "address": "http://"},
		{"address": "http://192.168.1.20:8080"},
	} {
		w := rig.do(t, addressTestPassword, http.MethodPost, "/api/tournament/print-records", body)
		assert.Equal(t, http.StatusBadRequest, w.Code, "%v", body)
		assert.Equal(t, printRecordCodeBadRequest, errorCode(t, w))
	}
	w := rig.do(t, addressTestPassword, http.MethodDelete, "/api/tournament/print-records", map[string]any{})
	assert.Equal(t, http.StatusBadRequest, w.Code, "a clear must name its records")
	many := make([]state.PrintRecord, maxPrintRecordsCleared+1)
	w = rig.do(t, addressTestPassword, http.MethodDelete, "/api/tournament/print-records", map[string]any{"records": many})
	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Empty(t, rig.store.LoadPrintRecords())
}

func TestAddressStatus_BroadcastsOnlyOnChange(t *testing.T) {
	const u = "http://192.168.1.21:8080"
	rig := newAddressRig(t, state.TournamentModeOfficiated, u)

	require.Equal(t, http.StatusOK, rig.confirm(t, u).Code)
	assert.Equal(t, []EventType{EventAddressStatusUpdated}, rig.hub.events)

	rig.clock = rig.clock.Add(time.Minute)
	require.Equal(t, http.StatusOK, rig.confirm(t, u).Code)
	assert.Len(t, rig.hub.events, 1, "an unchanged repeat confirm broadcasts nothing")

	postRecord := func() {
		w := rig.do(t, addressTestPassword, http.MethodPost, "/api/tournament/print-records", map[string]any{"kind": "posters", "address": u})
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	}
	postRecord()
	assert.Len(t, rig.hub.events, 2)

	postRecord()
	assert.Len(t, rig.hub.events, 2, "a posters record at the same time broadcasts nothing")

	rig.clock = rig.clock.Add(time.Minute)
	postRecord()
	assert.Len(t, rig.hub.events, 3, "a later posters record moves the stored time and broadcasts")

	stored := rig.store.LoadPrintRecords()
	require.Len(t, stored, 1)
	stale := stored[0]
	stale.At--
	del := func(records []state.PrintRecord) {
		w := rig.do(t, addressTestPassword, http.MethodDelete, "/api/tournament/print-records", map[string]any{"records": records})
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	}
	del([]state.PrintRecord{stale})
	assert.Len(t, rig.hub.events, 3, "an unmatched clear broadcasts nothing")

	del(stored)
	assert.Len(t, rig.hub.events, 4)

	del(stored)
	assert.Len(t, rig.hub.events, 4, "a repeat clear broadcasts nothing")
}

// The pass and the confirmation describe this computer's network: a whole-
// tournament restore and a new tournament forget them, a competition restore
// keeps them, and no backup carries them.
func TestAddressCheck_ClearedWhenTheTournamentIsReplaced(t *testing.T) {
	seed := func(t *testing.T, store *state.Store) {
		t.Helper()
		_, err := store.SaveAddressPass(state.AddressPass{Address: "http://192.168.1.20:8080", Addresses: []string{"192.168.1.20"}, At: 1})
		require.NoError(t, err)
		_, err = store.SaveAddressConfirmation(state.AddressConfirmation{PublicURL: "http://192.168.1.20:8080", Addresses: []string{"192.168.1.20"}, At: 1})
		require.NoError(t, err)
	}
	replaceAll := map[string]state.RestoreDecision{
		"alpha": {Action: state.RestoreReplace},
		"beta":  {Action: state.RestoreReplace},
	}

	t.Run("a whole-tournament restore", func(t *testing.T) {
		rig := newBackupRig(t)
		archive := takeBackup(t, rig.r, "/api/tournament/backup")
		seed(t, rig.store)
		w := restorePost(t, rig.r, "/api/tournament/restore", archive,
			map[string]string{"decisions": decisionsJSON(t, replaceAll)}, backupTestPassword, backupTestPassword)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		assert.Equal(t, state.AddressCheck{}, rig.store.LoadAddressCheck())
		_, err := os.Stat(filepath.Join(rig.dir, state.AddressCheckFilename))
		assert.ErrorIs(t, err, os.ErrNotExist)
	})

	t.Run("a competition restore keeps them", func(t *testing.T) {
		rig := newBackupRig(t)
		archive := takeBackup(t, rig.r, "/api/competitions/alpha/backup")
		seed(t, rig.store)
		w := restorePost(t, rig.r, "/api/tournament/restore", archive,
			map[string]string{"decisions": decisionsJSON(t, map[string]state.RestoreDecision{"alpha": {Action: state.RestoreReplace}})},
			backupTestPassword, backupTestPassword)
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		check := rig.store.LoadAddressCheck()
		assert.NotNil(t, check.Pass)
		assert.NotNil(t, check.Confirmation)
	})

	t.Run("a new tournament", func(t *testing.T) {
		store, err := state.NewStore(t.TempDir())
		require.NoError(t, err)
		seed(t, store)
		r, _ := newBackupRouter(t, store)
		body, err := json.Marshal(map[string]any{"name": "Fresh Taikai", "date": "01-06-2026", "password": "fresh-pw", "courts": []string{"A"}})
		require.NoError(t, err)
		req := httptest.NewRequest(http.MethodPost, "/api/tournament", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
		assert.Equal(t, state.AddressCheck{}, store.LoadAddressCheck())
	})
}

// A new tournament made on a data folder (first POST or first PUT) clears any
// print records left by a previous one; a re-POST or PUT over an existing
// tournament keeps them.
func TestPrintRecords_ClearedForNewTournament(t *testing.T) {
	record := state.PrintRecord{Kind: state.PrintKindPosters, Address: "http://192.168.1.20:8080", At: 1}
	postTournament := func(t *testing.T, r *gin.Engine, password string) *httptest.ResponseRecorder {
		t.Helper()
		body, err := json.Marshal(map[string]any{"name": "Fresh Taikai", "date": "01-06-2026", "password": "pw", "courts": []string{"A"}})
		require.NoError(t, err)
		req := httptest.NewRequest(http.MethodPost, "/api/tournament", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if password != "" {
			req.Header.Set("X-Tournament-Password", password)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}
	putTournament := func(t *testing.T, r *gin.Engine, name, password, version string) *httptest.ResponseRecorder {
		t.Helper()
		payload := map[string]any{"name": name, "date": "01-06-2026", "courts": []string{"A"}, "tournamentVersion": version}
		if password == "" {
			payload["password"] = "pw"
		}
		body, err := json.Marshal(payload)
		require.NoError(t, err)
		req := httptest.NewRequest(http.MethodPut, "/api/tournament", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		if password != "" {
			req.Header.Set("X-Tournament-Password", password)
		}
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		return w
	}

	t.Run("a new tournament clears them", func(t *testing.T) {
		dir := t.TempDir()
		store, err := state.NewStore(dir)
		require.NoError(t, err)
		_, err = store.RecordPrint(record)
		require.NoError(t, err)
		require.NotEmpty(t, store.LoadPrintRecords())

		r, _ := newBackupRouter(t, store)
		w := postTournament(t, r, "")
		require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
		assert.Empty(t, store.LoadPrintRecords())
		_, err = os.Stat(filepath.Join(dir, state.QRAddressFilename))
		assert.ErrorIs(t, err, os.ErrNotExist)
	})

	t.Run("a re-POST over an existing tournament keeps them", func(t *testing.T) {
		dir := t.TempDir()
		store, err := state.NewStore(dir)
		require.NoError(t, err)
		r, _ := newBackupRouter(t, store)

		w := postTournament(t, r, "")
		require.Equal(t, http.StatusCreated, w.Code, w.Body.String())

		_, err = store.RecordPrint(record)
		require.NoError(t, err)
		require.Equal(t, []state.PrintRecord{record}, store.LoadPrintRecords())

		w = postTournament(t, r, "pw")
		require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
		assert.Equal(t, []state.PrintRecord{record}, store.LoadPrintRecords())
		_, err = os.Stat(filepath.Join(dir, state.QRAddressFilename))
		assert.NoError(t, err)
	})

	t.Run("a first PUT over a stale folder clears them", func(t *testing.T) {
		dir := t.TempDir()
		store, err := state.NewStore(dir)
		require.NoError(t, err)
		_, err = store.RecordPrint(record)
		require.NoError(t, err)
		require.NotEmpty(t, store.LoadPrintRecords())
		_, err = store.SaveAddressPass(state.AddressPass{Address: "http://192.168.1.20:8080", Addresses: []string{"192.168.1.20"}, At: 1})
		require.NoError(t, err)
		_, err = store.SaveAddressConfirmation(state.AddressConfirmation{PublicURL: "http://192.168.1.20:8080", Addresses: []string{"192.168.1.20"}, At: 1})
		require.NoError(t, err)

		r, _ := newBackupRouter(t, store)
		w := putTournament(t, r, "Fresh Taikai", "", "initial")
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		assert.Empty(t, store.LoadPrintRecords())
		_, err = os.Stat(filepath.Join(dir, state.QRAddressFilename))
		assert.ErrorIs(t, err, os.ErrNotExist)
		assert.Equal(t, state.AddressCheck{}, store.LoadAddressCheck())
	})

	t.Run("a PUT over an existing tournament keeps them", func(t *testing.T) {
		dir := t.TempDir()
		store, err := state.NewStore(dir)
		require.NoError(t, err)
		r, _ := newBackupRouter(t, store)

		w := putTournament(t, r, "Fresh Taikai", "", "initial")
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())

		_, err = store.RecordPrint(record)
		require.NoError(t, err)
		require.Equal(t, []state.PrintRecord{record}, store.LoadPrintRecords())

		stored, err := store.LoadTournament()
		require.NoError(t, err)
		require.NotNil(t, stored)

		w = putTournament(t, r, "Updated Taikai", "pw", state.TournamentVersion(stored))
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		assert.Equal(t, []state.PrintRecord{record}, store.LoadPrintRecords())
		_, err = os.Stat(filepath.Join(dir, state.QRAddressFilename))
		assert.NoError(t, err)
	})
}
