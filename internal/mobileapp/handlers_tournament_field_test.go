package mobileapp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// validCreateBody is a create request nothing refuses; each case changes one
// field of it.
func validCreateBody() map[string]any {
	return map[string]any{
		"name":         "Spring Open",
		"date":         "01-06-2026",
		"durationDays": 1,
		"courts":       []string{"A", "B"},
		"password":     "secret",
	}
}

func postTournamentBody(t *testing.T, r *gin.Engine, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	require.NoError(t, err)
	w := httptest.NewRecorder()
	req, _ := http.NewRequest("POST", "/api/tournament", bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	return w
}

type refusalBody struct {
	Error   string  `json:"error"`
	Field   *string `json:"field"`
	Message *string `json:"message"`
}

func decodeRefusal(t *testing.T, w *httptest.ResponseRecorder) refusalBody {
	t.Helper()
	require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
	var b refusalBody
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &b))
	return b
}

// A create refusal that belongs to one field names it: {error, field, message},
// `error` the sentence it always was and `message` the sentence without the
// field's name.
func TestCreateTournament_RefusalNamesItsField(t *testing.T) {
	cases := []struct {
		name        string
		change      func(b map[string]any)
		wantField   string
		wantMessage string
		wantError   string
	}{
		{"bad publicURL", func(b map[string]any) { b["publicURL"] = "ftp://x.example.com" },
			"publicURL", "must start with http:// or https://", "publicURL: must start with http:// or https://"},
		{"publicURL without a host", func(b map[string]any) { b["publicURL"] = "https://" },
			"publicURL", "must include a host (e.g. https://my-tournament.example.com)", ""},
		{"bad websiteURL", func(b map[string]any) { b["websiteURL"] = "www.example.com" },
			"websiteURL", "must start with http:// or https://", "websiteURL: must start with http:// or https://"},
		{"over-long venueAddress", func(b map[string]any) { b["venueAddress"] = strings.Repeat("x", MaxLenVenueAddress+1) },
			"venueAddress", "", ""},
		{"contact value over its length", func(b map[string]any) {
			b["contacts"] = []map[string]string{{"label": "Desk", "value": strings.Repeat("x", MaxLenContactValue+1)}}
		}, "contacts[0].value", "", ""},
		{"second contact label over its length", func(b map[string]any) {
			b["contacts"] = []map[string]string{
				{"label": "Desk", "value": "1"},
				{"label": strings.Repeat("x", MaxLenContactLabel+1), "value": "2"},
			}
		}, "contacts[1].label", "", ""},
		{"too many contacts", func(b map[string]any) {
			list := make([]map[string]string, MaxTournamentContacts+1)
			for i := range list {
				list[i] = map[string]string{"label": "L", "value": "V"}
			}
			b["contacts"] = list
		}, "contacts", "", ""},
		{"empty name", func(b map[string]any) { b["name"] = "   " },
			"name", "is required", "tournament name is required"},
		{"bad date", func(b map[string]any) { b["date"] = "2026-06-01" },
			"date", "must be DD-MM-YYYY", "date must be DD-MM-YYYY"},
		{"date year out of range", func(b map[string]any) { b["date"] = "01-06-1800" },
			"date", "", ""},
		{"too many days", func(b map[string]any) { b["durationDays"] = MaxTournamentDurationDays + 1 },
			"durationDays", "", ""},
		{"too many courts", func(b map[string]any) {
			list := make([]string, 17)
			for i := range list {
				list[i] = string(rune('A' + i))
			}
			b["courts"] = list
		}, "courts", "", ""},
		{"no courts", func(b map[string]any) { b["courts"] = []string{} },
			"courts", "", ""},
		{"duplicate court label", func(b map[string]any) { b["courts"] = []string{"A", "A"} },
			"courts", `duplicate court label "A"`, `courts[1]: duplicate court label "A"`},
		{"empty court label", func(b map[string]any) { b["courts"] = []string{"A", ""} },
			"courts", "court label cannot be empty", "courts[1]: court label cannot be empty"},
		{"multi-character court label", func(b map[string]any) { b["courts"] = []string{"AB"} },
			"courts", `court label "AB" must be a single character`, `courts[0]: court label "AB" must be a single character`},
		{"empty password", func(b map[string]any) { b["password"] = "" },
			"password", "is required", "admin password is required"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := pauseTestRouter(t, t.TempDir())
			body := validCreateBody()
			tc.change(body)
			got := decodeRefusal(t, postTournamentBody(t, r, body))

			require.NotNil(t, got.Field, "the refusal names no field: %s", got.Error)
			require.NotNil(t, got.Message, "the refusal carries no message: %s", got.Error)
			assert.Equal(t, tc.wantField, *got.Field)
			assert.NotEmpty(t, *got.Message)
			// `message` is the sentence without the field's name, so a form
			// can put its own label in front of it.
			assert.False(t, strings.HasPrefix(*got.Message, tc.wantField),
				"message %q repeats the field name", *got.Message)
			if tc.wantMessage != "" {
				assert.Equal(t, tc.wantMessage, *got.Message)
			}
			if tc.wantError != "" {
				assert.Equal(t, tc.wantError, got.Error)
			}
		})
	}
}

// A refusal that belongs to no one field keeps `{error}` alone, so the form
// shows it at the top.
func TestCreateTournament_RefusalWithNoFieldHasNone(t *testing.T) {
	r := pauseTestRouter(t, t.TempDir())
	body := validCreateBody()
	body["mode"] = "not-a-mode"
	w := postTournamentBody(t, r, body)
	got := decodeRefusal(t, w)
	assert.Contains(t, got.Error, "unknown tournament mode")
	assert.Nil(t, got.Field)
	assert.Nil(t, got.Message)

	body = validCreateBody()
	body["pauses"] = make([]state.Pause, MaxPauses+1)
	got = decodeRefusal(t, postTournamentBody(t, r, body))
	assert.Nil(t, got.Field, "a pause refusal names no field: %s", got.Error)
	assert.Nil(t, got.Message)
	assert.NotEmpty(t, got.Error)
}

// The settings PUT answers a refused public field through the same helper, so
// the two doors never word one refusal two ways.
func TestUpdateTournament_RefusalNamesItsFieldLikeCreate(t *testing.T) {
	r := pauseTestRouter(t, t.TempDir())
	require.Equal(t, http.StatusCreated, postTournamentBody(t, r, validCreateBody()).Code)

	tour := getTournamentJSON(t, r)
	tour.WebsiteURL = "www.example.com"
	put := putTournamentJSON(t, r, tour)
	fromPut := decodeRefusal(t, put)

	body := validCreateBody()
	body["websiteURL"] = "www.example.com"
	fromPost := decodeRefusal(t, postTournamentBody(t, pauseTestRouter(t, t.TempDir()), body))

	require.NotNil(t, fromPut.Field)
	assert.Equal(t, "websiteURL", *fromPut.Field)
	assert.Equal(t, fromPost, fromPut)

	tour.WebsiteURL = ""
	tour.Name = ""
	put = putTournamentJSON(t, r, tour)
	fromPut = decodeRefusal(t, put)
	require.NotNil(t, fromPut.Field)
	assert.Equal(t, "name", *fromPut.Field)
	assert.Equal(t, "tournament name is required", fromPut.Error)
}

// The settings PUT words a refused date, duration, courts and password the way
// the create does: the same field, the same sentence without the field's name.
func TestUpdateTournament_RefusalNamesEachSettingsField(t *testing.T) {
	cases := []struct {
		name        string
		change      func(tour *state.Tournament)
		wantField   string
		wantMessage string
	}{
		{"bad date", func(tour *state.Tournament) { tour.Date = "2026-06-01" },
			"date", "must be DD-MM-YYYY"},
		{"too many days", func(tour *state.Tournament) { tour.DurationDays = MaxTournamentDurationDays + 1 },
			"durationDays", ""},
		{"duplicate court label", func(tour *state.Tournament) { tour.Courts = []string{"A", "A"} },
			"courts", `duplicate court label "A"`},
		{"multi-character court label", func(tour *state.Tournament) { tour.Courts = []string{"AB"} },
			"courts", `court label "AB" must be a single character`},
		{"no courts", func(tour *state.Tournament) { tour.Courts = []string{} },
			"courts", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := pauseTestRouter(t, t.TempDir())
			require.Equal(t, http.StatusCreated, postTournamentBody(t, r, validCreateBody()).Code)
			tour := getTournamentJSON(t, r)
			tc.change(&tour)
			got := decodeRefusal(t, putTournamentJSON(t, r, tour))

			require.NotNil(t, got.Field, "the refusal names no field: %s", got.Error)
			require.NotNil(t, got.Message, "the refusal carries no message: %s", got.Error)
			assert.Equal(t, tc.wantField, *got.Field)
			assert.NotEmpty(t, *got.Message)
			assert.False(t, strings.HasPrefix(*got.Message, tc.wantField),
				"message %q repeats the field name", *got.Message)
			if tc.wantMessage != "" {
				assert.Equal(t, tc.wantMessage, *got.Message)
			}
		})
	}
}

// A password change in locked mode is refused as the password field's refusal,
// the field and the sentence without its name beside the error it always was.
func TestUpdateTournament_LockedModePasswordRefusalNamesItsField(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	hash, err := bcrypt.GenerateFromPassword([]byte("secret"), bcrypt.MinCost)
	require.NoError(t, err)
	verifier, err := NewBcryptVerifier(string(hash))
	require.NoError(t, err)
	gin.SetMode(gin.TestMode)
	r := gin.New()
	hub := NewHub()
	t.Cleanup(hub.Close)
	RegisterTournamentHandlers(r.Group("/api"), store, hub, verifier, store)
	body := validCreateBody()
	delete(body, "password")
	require.Equal(t, http.StatusCreated, postTournamentBody(t, r, body).Code)

	tour := getTournamentJSON(t, r)
	tour.Password = "new-secret"
	got := decodeRefusal(t, putTournamentJSON(t, r, tour))

	assert.Equal(t, "password rotation is disabled in locked mode; restart with a new TOURNAMENT_PASSWORD_HASH", got.Error)
	require.NotNil(t, got.Field)
	assert.Equal(t, "password", *got.Field)
	require.NotNil(t, got.Message)
	assert.Equal(t, "rotation is disabled in locked mode; restart with a new TOURNAMENT_PASSWORD_HASH", *got.Message)
}
