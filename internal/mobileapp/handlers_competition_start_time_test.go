package mobileapp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// bc-pcal: every competition has a start time. One created or imported with
// none gets DefaultCompetitionStartTime; a settings save cannot empty one that
// is set; one saved with none before the default existed keeps none until it
// is given one.

// The browser's copy of the default (COMPETITION_DEFAULTS.startTime) and the
// server's are pinned by one shared table; the JS half is
// web-mobile/js/__tests__/competition_start_time_default_table.test.jsx.
func TestDefaultCompetitionStartTime_SharedTable(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "default_competition_start_time.json"))
	require.NoError(t, err)
	var table struct {
		StartTime string `json:"startTime"`
	}
	require.NoError(t, json.Unmarshal(raw, &table))
	require.NotEmpty(t, table.StartTime, "table parsed to no start time: it would assert nothing")
	assert.Equal(t, DefaultCompetitionStartTime, table.StartTime)
}

func TestCreateCompetition_StartTimeDefault(t *testing.T) {
	r, store, _, _, _ := setupTestRouter(t)
	post := func(t *testing.T, body map[string]any) {
		t.Helper()
		b, err := json.Marshal(body)
		require.NoError(t, err)
		w := httptest.NewRecorder()
		req, err := http.NewRequest(http.MethodPost, "/api/competitions", bytes.NewReader(b))
		require.NoError(t, err)
		req.Header.Set("Content-Type", "application/json")
		r.ServeHTTP(w, req)
		require.Equalf(t, http.StatusCreated, w.Code, "POST: %s", w.Body.String())
	}

	t.Run("no start time gets the default", func(t *testing.T) {
		post(t, map[string]any{"id": "no-start", "name": "No Start", "format": "knockout", "kind": "individual"})
		comp, err := store.LoadCompetition("no-start")
		require.NoError(t, err)
		assert.Equal(t, DefaultCompetitionStartTime, comp.StartTime)
	})

	t.Run("an explicit start time is kept", func(t *testing.T) {
		post(t, map[string]any{"id": "late-start", "name": "Late Start", "format": "knockout", "kind": "individual", "startTime": "13:30"})
		comp, err := store.LoadCompetition("late-start")
		require.NoError(t, err)
		assert.Equal(t, "13:30", comp.StartTime)
	})
}

func TestImportCompetition_StartTimeDefault(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	seedImportTournamentDate(t, store)

	res := importCompetition(store, engine.New(store), ImportManifestComp{ID: "no-start", Name: "No Start"}, map[string][]byte{})
	require.Emptyf(t, res.Error, "import should succeed: %s", res.Error)
	comp, err := store.LoadCompetition("no-start")
	require.NoError(t, err)
	assert.Equal(t, DefaultCompetitionStartTime, comp.StartTime)

	res = importCompetition(store, engine.New(store), ImportManifestComp{ID: "late-start", Name: "Late Start", StartTime: "14:00"}, map[string][]byte{})
	require.Emptyf(t, res.Error, "import should succeed: %s", res.Error)
	comp, err = store.LoadCompetition("late-start")
	require.NoError(t, err)
	assert.Equal(t, "14:00", comp.StartTime)
}

func TestUpdateCompetition_StartTimeRequired(t *testing.T) {
	t.Run("emptying a set start time is refused", func(t *testing.T) {
		r, store, _, _, _ := setupTestRouter(t)
		stored, _ := cvSeed(t, r, store, "set", nil)
		require.Equal(t, "09:00", stored.StartTime)

		w := cvPut(t, r, "set", cvSettingsBody(t, stored, "", map[string]any{"startTime": "  "}))
		require.Equalf(t, http.StatusBadRequest, w.Code, "empty: %s", w.Body.String())
		var ans struct {
			Code  string `json:"code"`
			Error string `json:"error"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &ans))
		assert.Equal(t, "start_time_required", ans.Code)
		assert.Equal(t, "A start time is needed.", ans.Error)

		after, err := store.LoadCompetition("set")
		require.NoError(t, err)
		assert.Equal(t, "09:00", after.StartTime, "a refused save writes nothing")

		w = cvPut(t, r, "set", cvSettingsBody(t, after, "", map[string]any{"startTime": "10:15"}))
		require.Equalf(t, http.StatusOK, w.Code, "change: %s", w.Body.String())
		after, err = store.LoadCompetition("set")
		require.NoError(t, err)
		assert.Equal(t, "10:15", after.StartTime)
	})

	t.Run("a competition saved with none may stay without one, or be given one", func(t *testing.T) {
		r, store, _, _, _ := setupTestRouter(t)
		stored, _ := cvSeed(t, r, store, "unset", func(c *state.Competition) { c.StartTime = "" })
		require.Empty(t, stored.StartTime, "the settings save must not fill in a stored competition's start time")

		w := cvPut(t, r, "unset", cvSettingsBody(t, stored, "", map[string]any{"name": "Renamed"}))
		require.Equalf(t, http.StatusOK, w.Code, "rename: %s", w.Body.String())
		after, err := store.LoadCompetition("unset")
		require.NoError(t, err)
		assert.Equal(t, "Renamed", after.Name)
		assert.Empty(t, after.StartTime)

		w = cvPut(t, r, "unset", cvSettingsBody(t, after, "", map[string]any{"startTime": "11:00"}))
		require.Equalf(t, http.StatusOK, w.Code, "set: %s", w.Body.String())
		after, err = store.LoadCompetition("unset")
		require.NoError(t, err)
		assert.Equal(t, "11:00", after.StartTime)
	})
}
