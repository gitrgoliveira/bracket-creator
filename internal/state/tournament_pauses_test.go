package state

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestTournamentPauses_LoadTournamentMigratesLunchBlock(t *testing.T) {
	dir := t.TempDir()
	tournPath := filepath.Join(dir, "tournament.md")
	content := `---
name: National Championship
date: 01-08-2026
venue: Tokyo Budokan
lunch_block: 1h
---
`
	require.NoError(t, os.WriteFile(tournPath, []byte(content), 0o600))

	store, err := NewStore(dir)
	require.NoError(t, err)

	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	require.NotNil(t, tourn)

	expected := []Pause{
		{
			Name:   "Lunch",
			Start:  "12:00",
			Length: "1h",
			Day:    0,
		},
	}
	assert.Equal(t, expected, tourn.Pauses)
	assert.Empty(t, tourn.LunchBlockLegacy)
}

func TestTournamentPauses_UpdateTournamentChangedSeesMigratedLunchBlock(t *testing.T) {
	dir := t.TempDir()
	tournPath := filepath.Join(dir, "tournament.md")
	content := `---
name: National Championship
date: 01-08-2026
venue: Tokyo Budokan
lunch_block: 1h
---
`
	require.NoError(t, os.WriteFile(tournPath, []byte(content), 0o600))

	store, err := NewStore(dir)
	require.NoError(t, err)

	var seenPauses []Pause
	var seenLegacy string
	_, err = store.UpdateTournamentChanged(&Tournament{}, func(current *Tournament, desired *Tournament) error {
		require.NotNil(t, current)
		seenPauses = current.Pauses
		seenLegacy = current.LunchBlockLegacy
		*desired = *store.copyTournament(current)
		return nil
	})
	require.NoError(t, err)

	expected := []Pause{
		{
			Name:   "Lunch",
			Start:  "12:00",
			Length: "1h",
			Day:    0,
		},
	}
	assert.Equal(t, expected, seenPauses)
	assert.Empty(t, seenLegacy)
}

func TestTournamentPauses_SaveDropsLunchBlockKeyAndHasPauses(t *testing.T) {
	dir := t.TempDir()
	tournPath := filepath.Join(dir, "tournament.md")
	content := `---
name: National Championship
date: 01-08-2026
venue: Tokyo Budokan
lunch_block: 1h
---
`
	require.NoError(t, os.WriteFile(tournPath, []byte(content), 0o600))

	store, err := NewStore(dir)
	require.NoError(t, err)

	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	require.NotNil(t, tourn)

	require.NoError(t, store.SaveTournament(tourn))

	raw, err := os.ReadFile(tournPath)
	require.NoError(t, err)
	text := string(raw)

	assert.NotContains(t, text, "lunch_block")
	assert.Contains(t, text, "pauses:")
	assert.Contains(t, text, "name: Lunch")
	assert.Contains(t, text, "12:00")
}

func TestTournamentPauses_BothLunchBlockAndPausesKeepsOnlyStoredPauses(t *testing.T) {
	dir := t.TempDir()
	tournPath := filepath.Join(dir, "tournament.md")
	content := `---
name: National Championship
date: 01-08-2026
venue: Tokyo Budokan
lunch_block: 1h
pauses:
  - name: Coffee Break
    start: "10:30"
    length: "15m"
    day: 1
---
`
	require.NoError(t, os.WriteFile(tournPath, []byte(content), 0o600))

	store, err := NewStore(dir)
	require.NoError(t, err)

	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	require.NotNil(t, tourn)

	expected := []Pause{
		{
			Name:   "Coffee Break",
			Start:  "10:30",
			Length: "15m",
			Day:    1,
		},
	}
	assert.Equal(t, expected, tourn.Pauses)
	assert.Empty(t, tourn.LunchBlockLegacy)

	require.NoError(t, store.SaveTournament(tourn))
	raw, err := os.ReadFile(tournPath)
	require.NoError(t, err)
	text := string(raw)
	assert.NotContains(t, text, "lunch_block")
	assert.NotContains(t, text, "Lunch")
}

// A lunch v2.3 scheduled as nothing (zero or negative) is dropped with no loss.
// One time.ParseDuration cannot read is kept, never deleted:
// TestTournamentUpgrade_UnreadableCeremonyLengthIsKept.
func TestTournamentPauses_ZeroLunchBlockAddsNothingAndDropsKey(t *testing.T) {
	for _, tc := range []struct {
		name       string
		lunchBlock string
	}{
		{name: "zero", lunchBlock: "0m"},
		{name: "negative", lunchBlock: "-15m"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			tournPath := filepath.Join(dir, "tournament.md")
			content := "---\nname: Test\ndate: 01-08-2026\nlunch_block: " + tc.lunchBlock + "\n---\n"
			require.NoError(t, os.WriteFile(tournPath, []byte(content), 0o600))

			store, err := NewStore(dir)
			require.NoError(t, err)

			tourn, err := store.LoadTournament()
			require.NoError(t, err)
			require.NotNil(t, tourn)

			assert.Empty(t, tourn.Pauses)
			assert.Empty(t, tourn.LunchBlockLegacy)

			require.NoError(t, store.SaveTournament(tourn))
			raw, err := os.ReadFile(tournPath)
			require.NoError(t, err)
			assert.NotContains(t, string(raw), "lunch_block")
		})
	}
}

func TestTournamentPauses_CopyTournamentDeepCopiesPauses(t *testing.T) {
	store := &Store{}
	orig := &Tournament{
		Name: "Test",
		Pauses: []Pause{
			{Name: "Lunch", Start: "12:00", Length: "1h", Day: 0},
		},
	}

	cp := store.copyTournament(orig)
	require.NotNil(t, cp)
	require.Len(t, cp.Pauses, 1)

	cp.Pauses[0].Name = "Grading"
	assert.Equal(t, "Lunch", orig.Pauses[0].Name, "modifying copy slice must not mutate original")
	assert.Equal(t, "Grading", cp.Pauses[0].Name)
}

// Each pause's shiaijo list is copied too, not only the slice of pauses: a
// copy's list changed in place must leave the cached tournament alone.
func TestTournamentPauses_CopyTournamentDeepCopiesPauseCourts(t *testing.T) {
	store := &Store{}
	orig := &Tournament{Pauses: []Pause{{Name: "Lunch", Courts: []string{"A", "B"}}}}

	cp := store.copyTournament(orig)
	cp.Pauses[0].Courts[0] = "C"
	assert.Equal(t, []string{"A", "B"}, orig.Pauses[0].Courts)

	none := store.copyTournament(&Tournament{Pauses: []Pause{{Name: "Lunch"}}})
	assert.Nil(t, none.Pauses[0].Courts, "a pause for every shiaijo stays one")
}

// Equal compares every field, the order of the shiaijo aside; no list and an
// empty one both mean every shiaijo.
func TestPause_Equal(t *testing.T) {
	base := Pause{Name: "Lunch", Start: "12:00", Length: "1h", Day: 1, Courts: []string{"A", "B"}}
	assert.True(t, base.Equal(Pause{Name: "Lunch", Start: "12:00", Length: "1h", Day: 1, Courts: []string{"B", "A"}}))
	assert.True(t, Pause{Name: "Lunch"}.Equal(Pause{Name: "Lunch", Courts: []string{}}))

	for name, other := range map[string]Pause{
		"name":     {Name: "Tea", Start: "12:00", Length: "1h", Day: 1, Courts: []string{"A", "B"}},
		"start":    {Name: "Lunch", Start: "12:30", Length: "1h", Day: 1, Courts: []string{"A", "B"}},
		"length":   {Name: "Lunch", Start: "12:00", Length: "45m", Day: 1, Courts: []string{"A", "B"}},
		"day":      {Name: "Lunch", Start: "12:00", Length: "1h", Day: 2, Courts: []string{"A", "B"}},
		"goes on":  {Name: "Lunch", Start: "12:00", Length: "1h", Day: 1, MatchesGoOn: true, Courts: []string{"A", "B"}},
		"fewer":    {Name: "Lunch", Start: "12:00", Length: "1h", Day: 1, Courts: []string{"A"}},
		"other":    {Name: "Lunch", Start: "12:00", Length: "1h", Day: 1, Courts: []string{"A", "C"}},
		"every":    {Name: "Lunch", Start: "12:00", Length: "1h", Day: 1},
		"repeated": {Name: "Lunch", Start: "12:00", Length: "1h", Day: 1, Courts: []string{"A", "A"}},
	} {
		assert.False(t, base.Equal(other), name)
		assert.False(t, other.Equal(base), name)
	}
}

// PauseHolds is the one rule: no list holds every shiaijo; a list holds a
// shiaijo it names that the tournament has, so a pause naming only shiaijo
// the tournament no longer has holds none.
func TestTournament_PauseHolds(t *testing.T) {
	tourn := &Tournament{Courts: []string{"A", "B", "C"}}
	every := Pause{Name: "Lunch"}
	for _, court := range []string{"A", "B", "C", "D"} {
		assert.True(t, tourn.PauseHolds(every, court), court)
	}

	some := Pause{Name: "Lunch", Courts: []string{"A", "C", "D"}}
	assert.True(t, tourn.PauseHolds(some, "A"))
	assert.False(t, tourn.PauseHolds(some, "B"))
	assert.True(t, tourn.PauseHolds(some, "C"))
	assert.False(t, tourn.PauseHolds(some, "D"), "a shiaijo the tournament no longer has is held by no pause that names it")

	gone := Pause{Name: "Lunch", Courts: []string{"D"}}
	for _, court := range []string{"A", "B", "C", "D"} {
		assert.False(t, tourn.PauseHolds(gone, court), court)
	}

	var none *Tournament
	assert.True(t, none.PauseHolds(every, "A"))
	assert.False(t, none.PauseHolds(some, "A"))
}

func TestTournament_MissingPauseCourts(t *testing.T) {
	tourn := &Tournament{Courts: []string{"A", "B"}}
	assert.Nil(t, tourn.MissingPauseCourts(Pause{Name: "Lunch"}))
	assert.Nil(t, tourn.MissingPauseCourts(Pause{Name: "Lunch", Courts: []string{"B", "A"}}))
	assert.Equal(t, []string{"D", "E"}, tourn.MissingPauseCourts(Pause{Name: "Lunch", Courts: []string{"E", "A", "D", "E"}}))
}
