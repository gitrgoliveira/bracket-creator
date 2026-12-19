package state

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A pause saved before the "Matches stop for this pause" box existed carries
// no matches_go_on key and still stops matches; a save writes no key for it,
// so an old tournament.md needs no write-back.
func TestPause_SavedWithoutTheFieldStopsMatchesAndSavesWithoutIt(t *testing.T) {
	dir := t.TempDir()
	tournPath := filepath.Join(dir, "tournament.md")
	content := `---
name: Cup
date: 01-08-2026
venue: Hall
pauses:
  - name: Lunch
    start: "12:00"
    length: 1h
---
`
	require.NoError(t, os.WriteFile(tournPath, []byte(content), 0o600))
	store, err := NewStore(dir)
	require.NoError(t, err)

	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	require.Len(t, tourn.Pauses, 1)
	assert.True(t, tourn.Pauses[0].StopsMatches())

	require.NoError(t, store.SaveTournament(tourn))
	raw, err := os.ReadFile(tournPath)
	require.NoError(t, err)
	assert.NotContains(t, string(raw), "matches_go_on")
}

// An unticked pause round-trips through tournament.md and the wire.
func TestPause_MatchesGoOnRoundTrips(t *testing.T) {
	dir := t.TempDir()
	store, err := NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&Tournament{
		Name: "Cup",
		Pauses: []Pause{
			{Name: "Opening ceremony", Start: "09:00", Length: "30m", MatchesGoOn: true},
			{Name: "Lunch", Start: "12:00", Length: "1h"},
		},
	}))

	raw, err := os.ReadFile(filepath.Join(dir, "tournament.md"))
	require.NoError(t, err)
	assert.Contains(t, string(raw), "matches_go_on: true")

	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	require.Len(t, tourn.Pauses, 2)
	assert.False(t, tourn.Pauses[0].StopsMatches())
	assert.True(t, tourn.Pauses[1].StopsMatches())

	wire, err := json.Marshal(tourn.Pauses)
	require.NoError(t, err)
	assert.Contains(t, string(wire), `"matchesGoOn":true`)
	var back []Pause
	require.NoError(t, json.Unmarshal(wire, &back))
	assert.Equal(t, tourn.Pauses, back)
}

// A pause stored before shiaijo could be chosen has no courts key: it reads
// as a pause for every shiaijo, a save writes no key for it, and the
// tournament keeps its version.
func TestPause_SavedWithoutCourtsHoldsEveryShiaijoAndSavesWithoutTheKey(t *testing.T) {
	dir := t.TempDir()
	tournPath := filepath.Join(dir, "tournament.md")
	require.NoError(t, os.WriteFile(tournPath, []byte(`---
name: Cup
date: 01-08-2026
venue: Hall
courts: [A, B]
pauses:
  - name: Lunch
    start: "12:00"
    length: 1h
---
`), 0o600))
	store, err := NewStore(dir)
	require.NoError(t, err)

	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	require.Len(t, tourn.Pauses, 1)
	assert.Nil(t, tourn.Pauses[0].Courts)
	assert.True(t, tourn.PauseHolds(tourn.Pauses[0], "A"))
	assert.True(t, tourn.PauseHolds(tourn.Pauses[0], "B"))
	before := TournamentVersion(tourn)

	require.NoError(t, store.SaveTournament(tourn))
	raw, err := os.ReadFile(tournPath)
	require.NoError(t, err)
	assert.Equal(t, 1, strings.Count(string(raw), "courts:"), "only the tournament's own courts key")

	again, err := store.LoadTournament()
	require.NoError(t, err)
	assert.Equal(t, before, TournamentVersion(again))

	wire, err := json.Marshal(again.Pauses)
	require.NoError(t, err)
	assert.NotContains(t, string(wire), "courts")
}

// A pause's shiaijo round-trip through tournament.md and the wire.
func TestPause_CourtsRoundTrip(t *testing.T) {
	dir := t.TempDir()
	store, err := NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&Tournament{
		Name:   "Cup",
		Courts: []string{"A", "B", "C"},
		Pauses: []Pause{
			{Name: "Lunch A", Start: "12:00", Length: "1h", Courts: []string{"A", "C"}},
			{Name: "Lunch B", Start: "13:00", Length: "1h", Courts: []string{"B"}},
		},
	}))

	fresh, err := NewStore(dir)
	require.NoError(t, err)
	tourn, err := fresh.LoadTournament()
	require.NoError(t, err)
	require.Len(t, tourn.Pauses, 2)
	assert.Equal(t, []string{"A", "C"}, tourn.Pauses[0].Courts)
	assert.Equal(t, []string{"B"}, tourn.Pauses[1].Courts)

	wire, err := json.Marshal(tourn.Pauses)
	require.NoError(t, err)
	assert.Contains(t, string(wire), `"courts":["A","C"]`)
	var back []Pause
	require.NoError(t, json.Unmarshal(wire, &back))
	assert.Equal(t, tourn.Pauses, back)
}
