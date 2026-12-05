package state

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func loadTournamentID(t *testing.T, s *Store) string {
	t.Helper()
	tourn, err := s.LoadTournament()
	require.NoError(t, err)
	require.NotNil(t, tourn)
	return tourn.ID
}

// A tournament.md saved before the id existed gets one when a store opens on
// it (the load-time migration), written to the file, and keeps it after.
func TestNewStore_GivesAStoredTournamentWithoutAnIDOne(t *testing.T) {
	dir := t.TempDir()
	s, err := NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, s.SaveTournament(&Tournament{Name: "Old Taikai", Courts: []string{"A"}, Password: "pw", LunchBlockLegacy: "45m"}))
	assert.Empty(t, loadTournamentID(t, s), "a save writes the id it is given, none here")

	reopened, err := NewStore(dir)
	require.NoError(t, err)
	id := loadTournamentID(t, reopened)
	assert.True(t, IsClientUUID(id), "a lowercase UUID v4: %q", id)
	data, err := os.ReadFile(filepath.Join(dir, "tournament.md"))
	require.NoError(t, err)
	assert.Contains(t, string(data), "id: "+id)
	assert.Contains(t, string(data), "password: pw", "the rest of the tournament is kept")
	tourn, err := reopened.LoadTournament()
	require.NoError(t, err)
	assert.Equal(t, "Old Taikai", tourn.Name)

	again, err := NewStore(dir)
	require.NoError(t, err)
	assert.Equal(t, id, loadTournamentID(t, again), "the id never changes once given")
	after, err := os.ReadFile(filepath.Join(dir, "tournament.md"))
	require.NoError(t, err)
	assert.Equal(t, string(data), string(after), "a second start writes nothing")
}

// Every copy of a tournament saved before the id is given the same id: it is
// derived from the settings, so a folder copied before the update and opened
// on two computers is still one tournament. Other settings, another id.
func TestNewStore_GivesEveryCopyOfATournamentTheSameID(t *testing.T) {
	open := func(name string) string {
		dir := t.TempDir()
		s, err := NewStore(dir)
		require.NoError(t, err)
		require.NoError(t, s.SaveTournament(&Tournament{Name: name, Date: "01-06-2026", Courts: []string{"A"}, Password: "pw-" + dir}))
		reopened, err := NewStore(dir)
		require.NoError(t, err)
		return loadTournamentID(t, reopened)
	}
	first := open("Spring Taikai")
	assert.Equal(t, first, open("Spring Taikai"), "the password is not part of it")
	assert.NotEqual(t, first, open("Autumn Taikai"))
}

// The id migration caches the tournament it rewrote, and the next load is a
// cache hit: an unknown mode a hand edit left in tournament.md must read as
// officiated there, as it does on a load that parses the file.
func TestNewStore_IDMigrationCachesTheTournamentWithAnUnknownModeNormalised(t *testing.T) {
	dir := t.TempDir()
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tournament.md"),
		[]byte("---\nname: Hand Edited Taikai\nmode: bogus\ncourts:\n  - A\npassword: pw\n---\n"), 0o600))

	s, err := NewStore(dir)
	require.NoError(t, err)
	tourn, err := s.LoadTournament()
	require.NoError(t, err)
	require.NotNil(t, tourn)
	assert.True(t, IsClientUUID(tourn.ID), "the migration gave it an id: %q", tourn.ID)
	assert.Equal(t, "Hand Edited Taikai", tourn.Name)
	assert.Equal(t, TournamentModeOfficiated, tourn.Mode)
}

func TestNewStore_KeepsAStoredTournamentID(t *testing.T) {
	dir := t.TempDir()
	s, err := NewStore(dir)
	require.NoError(t, err)
	const id = "11111111-1111-4111-8111-111111111111"
	require.NoError(t, s.SaveTournament(&Tournament{ID: id, Name: "T", Password: "pw"}))
	reopened, err := NewStore(dir)
	require.NoError(t, err)
	assert.Equal(t, id, loadTournamentID(t, reopened))
}

func TestNewStore_MakesNoTournamentInAnEmptyFolder(t *testing.T) {
	dir := t.TempDir()
	_, err := NewStore(dir)
	require.NoError(t, err)
	_, err = os.Stat(filepath.Join(dir, "tournament.md"))
	assert.True(t, os.IsNotExist(err), "no tournament.md is made: %v", err)
}

// A tournament.md whose front matter does not parse is left as it is.
func TestNewStore_LeavesATournamentFileThatDoesNotParseAlone(t *testing.T) {
	dir := t.TempDir()
	const garbled = "not front matter at all\n"
	require.NoError(t, os.WriteFile(filepath.Join(dir, "tournament.md"), []byte(garbled), 0o600))
	_, err := NewStore(dir)
	require.NoError(t, err)
	data, err := os.ReadFile(filepath.Join(dir, "tournament.md"))
	require.NoError(t, err)
	assert.Equal(t, garbled, string(data))
}

func TestNewTournamentID_IsALowercaseUUIDv4(t *testing.T) {
	a, b := NewTournamentID(), NewTournamentID()
	assert.True(t, IsClientUUID(a), a)
	assert.NotEqual(t, a, b)
}

// A whole-tournament backup carries the id, and its restore takes it.
func TestRestore_TakesTheArchivesTournamentID(t *testing.T) {
	const srcID = "11111111-1111-4111-8111-111111111111"
	const dstID = "22222222-2222-4222-8222-222222222222"
	src, _ := newRestoreTestStore(t)
	require.NoError(t, src.SaveTournament(&Tournament{ID: srcID, Name: "Src", Courts: []string{"A", "B"}, Password: "src-pw"}))
	a := archiveOf(t, src, ScopeTournament, "")
	assert.Contains(t, string(a.Files["tournament.md"]), "id: "+srcID, "the backup carries the id")

	dst, _ := newRestoreTestStore(t)
	require.NoError(t, dst.SaveTournament(&Tournament{ID: dstID, Name: "Dst", Courts: []string{"A", "B"}, Password: "pw"}))
	_, err := dst.Restore(RestoreRequest{Archive: a})
	require.NoError(t, err)
	assert.Equal(t, srcID, loadTournamentID(t, dst))
}

// A restore of a backup made before the id existed gives the restored
// tournament the id its settings derive: the one the folder the backup was
// taken from is given on its next start.
func TestRestore_GivesAnOlderBackupsTournamentAnID(t *testing.T) {
	const dstID = "22222222-2222-4222-8222-222222222222"
	src, srcDir := newRestoreTestStore(t)
	restoreTestTournament(t, src, "src-pw")
	a := archiveOf(t, src, ScopeTournament, "")
	require.NotContains(t, string(a.Files["tournament.md"]), "\nid:", "an archive from before the id")

	dst, dir := newRestoreTestStore(t)
	require.NoError(t, dst.SaveTournament(&Tournament{ID: dstID, Name: "Dst", Courts: []string{"A", "B"}, Password: "pw"}))
	_, err := dst.Restore(RestoreRequest{Archive: a})
	require.NoError(t, err)
	id := loadTournamentID(t, dst)
	assert.True(t, IsClientUUID(id), "a lowercase UUID v4: %q", id)
	assert.NotEqual(t, dstID, id, "the restored tournament is not the one it replaced")

	reopened, err := NewStore(dir)
	require.NoError(t, err)
	assert.Equal(t, id, loadTournamentID(t, reopened), "the id is on disk")

	srcReopened, err := NewStore(srcDir)
	require.NoError(t, err)
	assert.Equal(t, id, loadTournamentID(t, srcReopened), "the backup and its folder are one tournament")
}

// A tournament saved before the id that still carries v2.3.0's ceremony blocks
// gets the same id from a restore of its backup and from its own folder: the
// folder takes its id before the ceremony upgrade rewrites the blocks as
// pauses, as the restore does from the archive.
func TestRestore_AnOlderBackupWithCeremonyBlocksGetsTheIDItsFolderGets(t *testing.T) {
	src, srcDir := newRestoreTestStore(t)
	require.NoError(t, src.SaveTournament(&Tournament{Name: "Old Taikai", Courts: []string{"A", "B"}, Password: "src-pw", OpeningBlockLegacy: "20m", ClosingBlockLegacy: "15m"}))
	a := archiveOf(t, src, ScopeTournament, "")
	require.NotContains(t, string(a.Files["tournament.md"]), "\nid:", "an archive from before the id")

	dst, _ := newRestoreTestStore(t)
	require.NoError(t, dst.SaveTournament(&Tournament{Name: "Dst", Courts: []string{"A", "B"}, Password: "pw"}))
	_, err := dst.Restore(RestoreRequest{Archive: a})
	require.NoError(t, err)
	restored := loadTournamentID(t, dst)
	require.True(t, IsClientUUID(restored), restored)

	srcReopened, err := NewStore(srcDir)
	require.NoError(t, err)
	assert.Equal(t, restored, loadTournamentID(t, srcReopened), "the backup and its folder are one tournament")
	tourn, err := srcReopened.LoadTournament()
	require.NoError(t, err)
	assert.Empty(t, tourn.OpeningBlockLegacy, "the ceremony upgrade still ran")
	assert.NotEmpty(t, tourn.Pauses)
}

// The id a restore gives an archive that names none is made from the
// archive's tournament settings: a second staging of one restore (restoreSwap,
// after a settings save landed), a restore rolled forward after a crash and a
// second restore of the same backup all write the same id.
func TestStageTournamentMD_GivesTheSameBackupTheSameID(t *testing.T) {
	s, dir := newRestoreTestStore(t)
	tokenDir := filepath.Join(dir, ".restore", "tok")
	require.NoError(t, os.MkdirAll(filepath.Join(tokenDir, restoreNewDir), 0o700))
	staged := func(ai *restoreArchiveInfo, password string) string {
		require.NoError(t, s.stageTournamentMD(tokenDir, ai, password))
		data, err := os.ReadFile(filepath.Join(tokenDir, restoreNewDir, "tournament.md"))
		require.NoError(t, err)
		var tourn Tournament
		require.NoError(t, parseFrontMatter(data, &tourn))
		return tourn.ID
	}
	old := &restoreArchiveInfo{tourn: &Tournament{Name: "Old"}}
	first := staged(old, "pw")
	assert.True(t, IsClientUUID(first), first)
	assert.Equal(t, first, staged(old, "another-pw"), "the password kept is not part of it")
	assert.Equal(t, first, staged(&restoreArchiveInfo{tourn: &Tournament{Name: "Old"}}, "pw"))
	assert.NotEqual(t, first, staged(&restoreArchiveInfo{tourn: &Tournament{Name: "Other"}}, "pw"), "another tournament's backup gets another id")
	assert.Empty(t, old.tourn.ID, "the archive itself is not changed")

	none := staged(&restoreArchiveInfo{}, "pw")
	assert.True(t, IsClientUUID(none), "an archive with no tournament.md is given an id too: %q", none)

	const kept = "11111111-1111-4111-8111-111111111111"
	assert.Equal(t, kept, staged(&restoreArchiveInfo{tourn: &Tournament{ID: kept, Name: "Old"}}, "pw"), "an archive naming an id keeps it")
}
