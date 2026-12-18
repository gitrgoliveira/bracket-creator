package mobileapp

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// publicURLCases is testdata/public_url_cases.json: the web-address rules and
// length caps of the tournament form, which the browser's tournament_form.jsx
// reads too (tournament_main_fields_validation.test.jsx), so a form that
// refuses an address before saving refuses exactly what the server would.
type publicURLCases struct {
	MaxLengths    map[string]int `json:"maxLengths"`
	MaxContacts   int            `json:"maxContacts"`
	MaxSponsors   int            `json:"maxSponsors"`
	MaxImageBytes int64          `json:"maxImageBytes"`
	Cases         []struct {
		Name      string `json:"name"`
		Value     string `json:"value"`
		PublicURL string `json:"publicURL"`
		Link      string `json:"link"`
	} `json:"cases"`
}

func loadPublicURLCases(t *testing.T) publicURLCases {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "public_url_cases.json"))
	require.NoError(t, err)
	var c publicURLCases
	require.NoError(t, json.Unmarshal(raw, &c))
	require.NotEmpty(t, c.Cases)
	return c
}

// outcomeOf names a rule's refusal as the table does: ok, scheme or host.
func outcomeOf(t *testing.T, err error) string {
	t.Helper()
	if err == nil {
		return "ok"
	}
	var ve *ValidationError
	require.True(t, errors.As(err, &ve), "not a ValidationError: %v", err)
	switch ve.Message {
	case "must start with http:// or https://":
		return "scheme"
	case "must include a host (e.g. https://my-tournament.example.com)":
		return "host"
	}
	t.Fatalf("a refusal the table does not know: %q", ve.Message)
	return ""
}

func TestPublicURLCases_SharedTable(t *testing.T) {
	c := loadPublicURLCases(t)
	for _, tc := range c.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			pub := validateHTTPURL("publicURL", tc.Value)
			if pub == nil {
				pub = validateURLHasHost("publicURL", tc.Value)
			}
			assert.Equal(t, tc.PublicURL, outcomeOf(t, pub), "Public URL %q", tc.Value)
			assert.Equal(t, tc.Link, outcomeOf(t, validateHTTPURL("websiteURL", tc.Value)), "link %q", tc.Value)
		})
	}
}

func TestPublicURLCases_LengthCapsMatchTheServer(t *testing.T) {
	c := loadPublicURLCases(t)
	want := map[string]int{
		"name":         MaxLenTournamentName,
		"venue":        MaxLenTournamentVenue,
		"password":     MaxLenTournamentPassword,
		"publicURL":    MaxLenPublicURL,
		"venueAddress": MaxLenVenueAddress,
		"venueMapURL":  MaxLenVenueMapURL,
		"websiteURL":   MaxLenWebsiteURL,
		"awardsNote":   MaxLenAwardsNote,
		"infoNotes":    MaxLenInfoNotes,
		"contactLabel": MaxLenContactLabel,
		"contactValue": MaxLenContactValue,
	}
	assert.Equal(t, want, c.MaxLengths)
	assert.Equal(t, MaxTournamentContacts, c.MaxContacts)
	assert.Equal(t, state.MaxSponsors, c.MaxSponsors)
	assert.EqualValues(t, BrandingMaxFileBytes, c.MaxImageBytes)
	assert.EqualValues(t, SponsorMaxFileBytes, c.MaxImageBytes)
}
