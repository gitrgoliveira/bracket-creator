package mobileapp

import (
	"archive/zip"
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	excelize "github.com/xuri/excelize/v2"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// setupExportTestRouter wires the results-export handler behind the same
// admin auth group as production (adminSmallBody), with a competition that
// has pools so the export produces a real workbook. Password is "secret".
func setupExportTestRouter(t *testing.T) *gin.Engine {
	t.Helper()

	dir, err := os.MkdirTemp("", "export-handler-test-*")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(dir) })

	store, err := state.NewStore(dir)
	require.NoError(t, err)

	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name:     "Test Tournament",
		Password: "secret",
		Courts:   []string{"A"},
	}))

	compID := "test-comp"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID:     compID,
		Name:   "Test Competition",
		Courts: []string{"A"},
	}))
	p1 := helper.Player{ID: "Alice", Name: "Alice", Dojo: "Dojo"}
	p2 := helper.Player{ID: "Bob", Name: "Bob", Dojo: "Dojo"}
	require.NoError(t, store.SavePools(compID, []helper.Pool{
		{PoolName: "Pool A", Players: []helper.Player{p1, p2}, Matches: []helper.Match{{SideA: &p1, SideB: &p2}}},
	}))
	require.NoError(t, store.SavePoolMatches(compID, nil))

	eng := engine.New(store)

	gin.SetMode(gin.TestMode)
	r := gin.New()
	admin := r.Group("/api")
	admin.Use(MaxBodyBytes(DefaultMaxBodyBytes))
	admin.Use(AuthMiddleware(NewFileVerifier(store), store))
	RegisterExportResultsHandlers(admin, store, eng)
	return r
}

// qrExportFixture is a tournament with the given Public URL (password
// "secret") holding three competitions: "indiv", a drawn individual league of
// three numbered K; "teams", a drawn team league of three numbered T; and
// "setup", an individual league still in setup (its blank layout has no Tags
// sheet). The router serves the workbook export and Export PDFs behind the
// production auth.
func qrExportFixture(t *testing.T, publicURL string) (*gin.Engine, *state.Store, string) {
	t.Helper()
	r, store, dir, _ := qrExportFixtureWithHub(t, publicURL)
	return r, store, dir
}

func qrExportFixtureWithHub(t *testing.T, publicURL string) (*gin.Engine, *state.Store, string, *Hub) {
	t.Helper()
	dir := t.TempDir()
	store, err := state.NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{
		Name: "T", Password: "secret", Courts: []string{"A"}, PublicURL: publicURL,
	}))
	league := func(id, prefix string, teamSize int) {
		comp := &state.Competition{
			ID: id, Name: "Competition " + id, Kind: "individual", Format: state.CompFormatLeague,
			PoolSize: 3, PoolSizeMode: "min", PoolWinners: 1, RoundRobin: true,
			Courts: []string{"A"}, Status: state.CompStatusSetup, NumberPrefix: prefix, ExpectedParticipants: 3,
		}
		if teamSize > 0 {
			comp.Kind = "team"
			comp.TeamSize = teamSize
		}
		require.NoError(t, store.SaveCompetition(comp))
	}
	league("indiv", "K", 0)
	require.NoError(t, store.SaveParticipants("indiv", []domain.Player{
		{Name: "Ann", Dojo: "D1"}, {Name: "Bea", Dojo: "D2"}, {Name: "Cody", Dojo: "D3"},
	}))
	league("teams", "T", 3)
	require.NoError(t, store.SaveParticipants("teams", []domain.Player{
		{Name: "Team A", Dojo: "D1"}, {Name: "Team B", Dojo: "D2"}, {Name: "Team C", Dojo: "D3"},
	}))
	league("setup", "S", 0)

	eng := engine.New(store)
	require.NoError(t, eng.StartCompetition("indiv"))
	require.NoError(t, eng.StartCompetition("teams"))

	gin.SetMode(gin.TestMode)
	r := gin.New()
	admin := r.Group("/api")
	admin.Use(MaxBodyBytes(DefaultMaxBodyBytes))
	admin.Use(AuthMiddleware(NewFileVerifier(store), store))
	hub := NewHub()
	t.Cleanup(hub.Close)
	// The production registration, so the tests reach the route the app
	// serves rather than a copy of it.
	RegisterCompetitionHandlers(admin, store, eng, hub)
	RegisterPrintHandlers(admin, store, eng, hub)
	return r, store, dir, hub
}

// getWorkbookExport downloads a competition's workbook with query (empty or
// "?qr=...").
func getWorkbookExport(t *testing.T, r *gin.Engine, compID, query string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/competitions/"+compID+"/export"+query, nil)
	req.Header.Set("X-Tournament-Password", "secret")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	return w
}

// workbookTagCodes counts the QR pictures on a downloaded workbook's Tags
// sheet (0 when it has no Tags sheet).
func workbookTagCodes(t *testing.T, body []byte) int {
	t.Helper()
	f, err := excelize.OpenReader(bytes.NewReader(body))
	require.NoError(t, err)
	defer func() { _ = f.Close() }()
	if idx, err := f.GetSheetIndex(helper.SheetTags); err != nil || idx < 0 {
		return 0
	}
	cells, err := f.GetPictureCells(helper.SheetTags)
	require.NoError(t, err)
	return len(cells)
}

// With the Public URL set, the workbook's tags carry codes and the download
// is recorded as a tags-workbook printout for that competition with the
// Public URL; downloading it again keeps one record and moves its time.
func TestExportWorkbook_RecordsTagsWithCodes(t *testing.T) {
	r, store, _ := qrExportFixture(t, "http://192.168.1.20:8080")

	w := getWorkbookExport(t, r, "indiv", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Positive(t, workbookTagCodes(t, w.Body.Bytes()))
	records := store.LoadPrintRecords()
	require.Len(t, records, 1)
	assert.Equal(t, state.PrintRecord{
		Kind: state.PrintKindTagsWorkbook, CompetitionID: "indiv",
		Address: "http://192.168.1.20:8080", At: records[0].At,
	}, records[0])
	assert.Positive(t, records[0].At)

	// The time is in milliseconds: let one pass so the second download's is later.
	time.Sleep(5 * time.Millisecond)
	w = getWorkbookExport(t, r, "indiv", "?qr=on")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	again := store.LoadPrintRecords()
	require.Len(t, again, 1, "the same printout again is one record")
	assert.Greater(t, again[0].At, records[0].At, "a download made again moves the record's time")
}

// qr=off prints the tags with no code and records nothing; so does a
// tournament with no Public URL. Neither refuses the download.
func TestExportWorkbook_NoRecordWithoutCodes(t *testing.T) {
	t.Run("qr=off", func(t *testing.T) {
		r, store, _ := qrExportFixture(t, "https://kendo.example")
		w := getWorkbookExport(t, r, "indiv", "?qr=off")
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		assert.Zero(t, workbookTagCodes(t, w.Body.Bytes()), "qr=off prints the tags without codes")
		assert.Empty(t, store.LoadPrintRecords())
	})
	t.Run("no Public URL", func(t *testing.T) {
		r, store, _ := qrExportFixture(t, "")
		w := getWorkbookExport(t, r, "indiv", "")
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		assert.Zero(t, workbookTagCodes(t, w.Body.Bytes()))
		assert.Empty(t, store.LoadPrintRecords())
	})
	t.Run("blank layout before the draw", func(t *testing.T) {
		r, store, _ := qrExportFixture(t, "https://kendo.example")
		w := getWorkbookExport(t, r, "setup", "")
		require.Equal(t, http.StatusOK, w.Code, w.Body.String())
		assert.Zero(t, workbookTagCodes(t, w.Body.Bytes()), "the blank layout has no Tags sheet")
		assert.Empty(t, store.LoadPrintRecords())
	})
}

// A team competition's workbook is recorded like any other: the workbook
// export, unlike the Tags PDF, prints a team's tags with their codes.
func TestExportWorkbook_TeamCompetitionRecorded(t *testing.T) {
	r, store, _ := qrExportFixture(t, "https://kendo.example")
	w := getWorkbookExport(t, r, "teams", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Positive(t, workbookTagCodes(t, w.Body.Bytes()), "a team's numbered tags carry codes")
	records := store.LoadPrintRecords()
	require.Len(t, records, 1)
	assert.Equal(t, state.PrintKindTagsWorkbook, records[0].Kind)
	assert.Equal(t, "teams", records[0].CompetitionID)
}

// A qr value other than on or off is refused before anything is exported or
// recorded.
func TestExportWorkbook_UnknownQROptionRefused(t *testing.T) {
	r, store, _ := qrExportFixture(t, "https://kendo.example")
	w := getWorkbookExport(t, r, "indiv", "?qr=no")
	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Contains(t, w.Body.String(), "qr")
	assert.Empty(t, store.LoadPrintRecords())
}

// A record that cannot be written never fails the download: the workbook is
// answered whole, codes included.
func TestExportWorkbook_RecordWriteFailureStillAnswersTheFile(t *testing.T) {
	r, store, dir := qrExportFixture(t, "https://kendo.example")
	// A folder where the file goes: the record's save cannot replace it.
	require.NoError(t, os.Mkdir(filepath.Join(dir, state.QRAddressFilename), 0o755))
	w := getWorkbookExport(t, r, "indiv", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	assert.Positive(t, workbookTagCodes(t, w.Body.Bytes()))
	assert.Empty(t, store.LoadPrintRecords(), "the record could not be written")
}

// An unknown competition and a Swiss one answer as before, recording nothing.
func TestExportWorkbook_RefusalsRecordNothing(t *testing.T) {
	r, store, _ := qrExportFixture(t, "https://kendo.example")
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: "sw", Name: "SW", Kind: "individual", Format: state.CompFormatSwiss,
		SwissRounds: 2, Courts: []string{"A"}, Status: "setup",
	}))
	assert.Equal(t, http.StatusNotFound, getWorkbookExport(t, r, "nope", "").Code)
	assert.Equal(t, http.StatusUnprocessableEntity, getWorkbookExport(t, r, "sw", "").Code)
	assert.Empty(t, store.LoadPrintRecords())
}

func TestExportWorkbook_BroadcastsAddressStatusUpdatedOnTagsRecord(t *testing.T) {
	r, _, _, hub := qrExportFixtureWithHub(t, "http://192.168.1.20:8080")
	ch := hub.Subscribe()
	defer hub.Unsubscribe(ch)

	w := getWorkbookExport(t, r, "indiv", "?qr=off")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	select {
	case msg := <-ch:
		t.Fatalf("unexpected broadcast for qr=off: %s", msg.typ)
	default:
	}

	w = getWorkbookExport(t, r, "indiv", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	select {
	case msg := <-ch:
		ev := decodeHubEvent(t, msg)
		assert.Equal(t, EventAddressStatusUpdated, ev.Type)
		assert.Nil(t, ev.Data)
		assert.NotContains(t, msg.payload, "192.168.1.20")
	case <-time.After(100 * time.Millisecond):
		t.Fatal("expected address_status_updated broadcast")
	}
	select {
	case msg := <-ch:
		t.Fatalf("expected only one broadcast, got %s", msg.typ)
	default:
	}
}

func TestRecordTagsPrintout_DeletedCompetitionSkipsWithoutErrorOrBroadcast(t *testing.T) {
	_, store, _, _ := qrExportFixtureWithHub(t, "http://192.168.1.20:8080")
	require.NoError(t, store.DeleteCompetition("indiv"))

	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	rec := &recordingBroadcaster{}
	recordTagsPrintout(store, rec, state.PrintKindTagsWorkbook, "indiv", "http://192.168.1.20:8080")
	assert.Empty(t, store.LoadPrintRecords())
	assert.Empty(t, rec.events)
	assert.Contains(t, logs.String(), "deleted")
	assert.NotContains(t, logs.String(), "will not be listed for reprinting")
}

// TestExportResultsHandler_AuthRequired verifies the admin password gate.
func TestExportResultsHandler_AuthRequired(t *testing.T) {
	r := setupExportTestRouter(t)

	t.Run("missing password returns non-2xx", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/competitions/test-comp/export-results", nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		assert.True(t, w.Code == http.StatusUnauthorized || w.Code == http.StatusForbidden,
			"expected 401 or 403, got %d", w.Code)
	})

	t.Run("wrong password returns 401", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/competitions/test-comp/export-results", nil)
		req.Header.Set("X-Tournament-Password", "wrong-password")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		assert.Equal(t, http.StatusUnauthorized, w.Code)
	})
}

// TestExportResultsHandler_Success verifies a valid request streams a real
// XLSX with the download headers set.
func TestExportResultsHandler_Success(t *testing.T) {
	r := setupExportTestRouter(t)

	req := httptest.NewRequest(http.MethodGet, "/api/competitions/test-comp/export-results", nil)
	req.Header.Set("X-Tournament-Password", "secret")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.Equal(t, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", w.Header().Get("Content-Type"))
	assert.Contains(t, w.Header().Get("Content-Disposition"), "results-test-comp.xlsx")

	// Body must be a valid XLSX (zip archive).
	body := w.Body.Bytes()
	require.NotEmpty(t, body)
	_, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
	assert.NoError(t, err, "response body must be a valid XLSX (zip) file")
}

// TestExportResultsHandler_ScoredContent is an end-to-end API test: it starts a
// league competition and scores every match through the engine (the real path),
// then GETs /export-results and asserts the DOWNLOADED workbook carries literal
// results, not a blank/collapsed template.
func TestExportResultsHandler_ScoredContent(t *testing.T) {
	dir, err := os.MkdirTemp("", "export-handler-e2e-*")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(dir) })

	store, err := state.NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "secret", Courts: []string{"A"}}))

	compID := "e2e"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: compID, Name: "E2E", Kind: "individual", Format: state.CompFormatLeague,
		PoolSize: 3, PoolSizeMode: "min", PoolWinners: 1, RoundRobin: true,
		Courts: []string{"A"}, Status: "setup",
	}))
	require.NoError(t, store.SaveParticipants(compID, []domain.Player{
		{Name: "Ann", Dojo: "D"}, {Name: "Bea", Dojo: "D"}, {Name: "Cody", Dojo: "D"},
	}))

	eng := engine.New(store)
	require.NoError(t, eng.StartCompetition(compID))
	matches, err := store.LoadPoolMatches(compID)
	require.NoError(t, err)
	require.NotEmpty(t, matches)
	for _, m := range matches {
		res := m
		res.IpponsA = []string{"M", "K"}
		res.IpponsB = nil
		res.Winner = m.SideA
		res.Decision = "fought"
		res.Status = state.MatchStatusCompleted
		require.NoError(t, eng.RecordMatchResult(compID, m.ID, &res))
	}

	gin.SetMode(gin.TestMode)
	r := gin.New()
	admin := r.Group("/api")
	admin.Use(MaxBodyBytes(DefaultMaxBodyBytes))
	admin.Use(AuthMiddleware(NewFileVerifier(store), store))
	RegisterExportResultsHandlers(admin, store, eng)

	req := httptest.NewRequest(http.MethodGet, "/api/competitions/e2e/export-results", nil)
	req.Header.Set("X-Tournament-Password", "secret")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())

	f, err := excelize.OpenReader(bytes.NewReader(w.Body.Bytes()))
	require.NoError(t, err)
	defer f.Close()
	rows, err := f.GetRows(helper.SheetPoolMatches)
	require.NoError(t, err)

	found := false
	for _, row := range rows {
		for _, cell := range row {
			if cell == "MK" {
				found = true
			}
		}
	}
	assert.True(t, found, "downloaded workbook must contain the literal ippon score 'MK' from the scored matches")
}

// TestExportResultsHandler_SwissUnprocessable verifies a Swiss competition (no
// static bracket) returns 422 with a clear message rather than a 500 or an empty file.
func TestExportResultsHandler_SwissUnprocessable(t *testing.T) {
	dir, err := os.MkdirTemp("", "export-handler-swiss-*")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(dir) })

	store, err := state.NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "secret", Courts: []string{"A"}}))
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: "sw", Name: "SW", Kind: "individual", Format: state.CompFormatSwiss,
		SwissRounds: 2, Courts: []string{"A"}, Status: "setup",
	}))

	eng := engine.New(store)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	admin := r.Group("/api")
	admin.Use(MaxBodyBytes(DefaultMaxBodyBytes))
	admin.Use(AuthMiddleware(NewFileVerifier(store), store))
	RegisterExportResultsHandlers(admin, store, eng)

	req := httptest.NewRequest(http.MethodGet, "/api/competitions/sw/export-results", nil)
	req.Header.Set("X-Tournament-Password", "secret")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	assert.Equal(t, http.StatusUnprocessableEntity, w.Code)
	assert.Contains(t, w.Body.String(), "Swiss")
}

// TestExportResultsHandler_InvalidID rejects a malformed competition ID with 400.
func TestExportResultsHandler_InvalidID(t *testing.T) {
	r := setupExportTestRouter(t)

	req := httptest.NewRequest(http.MethodGet, "/api/competitions/bad.id/export-results", nil)
	req.Header.Set("X-Tournament-Password", "secret")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	assert.Equal(t, http.StatusBadRequest, w.Code)
}

// TestExportResultsHandler_NotFound maps a well-formed but nonexistent competition
// ID to HTTP 404 (not a generic 500), matching every other competition endpoint.
func TestExportResultsHandler_NotFound(t *testing.T) {
	r := setupExportTestRouter(t)

	req := httptest.NewRequest(http.MethodGet, "/api/competitions/does-not-exist/export-results", nil)
	req.Header.Set("X-Tournament-Password", "secret")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	assert.Equal(t, http.StatusNotFound, w.Code)
	assert.Contains(t, w.Body.String(), "not found")
}
