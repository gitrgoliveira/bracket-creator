package mobileapp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/xuri/excelize/v2"
)

// Every door that prints a saved knockout asks for the rebuild first while no
// knockout match has started, and prints it with a note afterwards.
func TestUnseated_AnExportAsksForTheRebuildFirst(t *testing.T) {
	// The refusal comes before LibreOffice is run, so any program will do.
	self, err := os.Executable()
	require.NoError(t, err)
	t.Setenv("LIBREOFFICE_PATH", self)

	for _, mode := range []string{"", state.TournamentModeSelfRun} {
		t.Run("mode "+mode, func(t *testing.T) {
			_, store, hub := shortKnockout(t, nil)
			require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Password: "test-pass", Courts: []string{"A"}, Mode: mode}))
			eng := engine.New(store)
			r := gin.New()
			admin := r.Group("/api")
			admin.Use(AuthMiddleware(NewFileVerifier(store), store))
			RegisterCompetitionHandlers(admin, store, eng, hub)
			RegisterExportResultsHandlers(admin, store, eng)
			RegisterPrintHandlers(admin, store, eng, stubBroadcaster{})
			ask := func(method, path string) *httptest.ResponseRecorder {
				req := httptest.NewRequest(method, path, nil)
				req.Header.Set("X-Tournament-Password", "test-pass")
				w := httptest.NewRecorder()
				r.ServeHTTP(w, req)
				return w
			}
			workbooks := []string{"/api/competitions/short/export", "/api/competitions/short/export-results"}

			refuses := map[string]string{workbooks[0]: http.MethodGet, workbooks[1]: http.MethodGet}
			for _, printType := range []string{"all", "pools-trees", "full-bracket"} {
				refuses["/api/print/"+printType] = http.MethodPost
			}
			for path, method := range refuses {
				w := ask(method, path)
				require.Equalf(t, http.StatusConflict, w.Code, "%s: %s", path, w.Body)
				var body struct {
					Code, Error  string
					Competitions []engine.LeftOutCompetition
				}
				require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body))
				assert.Equal(t, knockoutLeavesOutCode, body.Code)
				assert.Contains(t, body.Error, `9 pool winners have no place in the knockout of "Short".`)
				assert.Equal(t, []engine.LeftOutCompetition{{ID: "short", Name: "Short", Count: 9, Winners: true}}, body.Competitions)
			}
			assert.NotEqual(t, http.StatusConflict, ask(http.MethodPost, "/api/print/tags").Code, "the tags show no knockout")

			require.NoError(t, store.UpdateBracket("short", func(b *state.Bracket) error {
				b.Rounds[0][0].Status = state.MatchStatusRunning
				return nil
			}))
			for _, path := range workbooks {
				w := ask(http.MethodGet, path)
				require.Equalf(t, http.StatusOK, w.Code, "%s: %s", path, w.Body)
				f, err := excelize.OpenReader(bytes.NewReader(w.Body.Bytes()))
				require.NoError(t, err)
				header, err := f.GetCellValue(helper.SheetEliminationMatches, "A1")
				require.NoError(t, err)
				assert.Contains(t, header, "This knockout was drawn without 9 pool winners: Pool H, I, J, K, L, M, N, O and P", path)
				require.NoError(t, f.Close())
			}
		})
	}
}
