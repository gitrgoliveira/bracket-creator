package launcher

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// newTestRecent returns a list in a fresh temp config folder whose clock
// advances one minute per call, so the order of Remember calls is the order
// of their times.
func newTestRecent(t *testing.T) (*RecentFolders, string) {
	t.Helper()
	file := filepath.Join(t.TempDir(), "config", appDirName, RecentFileName)
	r := NewRecentFolders(file)
	clock := time.Date(2026, 12, 4, 9, 0, 0, 0, time.UTC)
	r.now = func() time.Time {
		clock = clock.Add(time.Minute)
		return clock
	}
	return r, file
}

func makeFolders(t *testing.T, n int) []string {
	t.Helper()
	base := t.TempDir()
	out := make([]string, n)
	for i := range out {
		out[i] = filepath.Join(base, "tournament-"+string(rune('a'+i)))
		require.NoError(t, os.Mkdir(out[i], 0o700))
	}
	return out
}

func paths(entries []RecentEntry) []string {
	out := make([]string, len(entries))
	for i, e := range entries {
		out[i] = e.Path
	}
	return out
}

func TestRecentFolders_EmptyWhenNoFile(t *testing.T) {
	r, _ := newTestRecent(t)
	entries, err := r.List()
	require.NoError(t, err)
	assert.Empty(t, entries)
}

func TestRecentFolders_RememberPutsMostRecentFirst(t *testing.T) {
	r, file := newTestRecent(t)
	dirs := makeFolders(t, 3)
	for _, d := range dirs {
		require.NoError(t, r.Remember(d))
	}
	entries, err := r.List()
	require.NoError(t, err)
	assert.Equal(t, []string{dirs[2], dirs[1], dirs[0]}, paths(entries))
	for _, e := range entries {
		assert.False(t, e.Missing)
		assert.False(t, e.LastOpened.IsZero())
	}

	// Reopening an older folder moves it to the front with a new time.
	require.NoError(t, r.Remember(dirs[0]))
	entries, err = r.List()
	require.NoError(t, err)
	assert.Equal(t, []string{dirs[0], dirs[2], dirs[1]}, paths(entries))
	assert.True(t, entries[0].LastOpened.After(entries[1].LastOpened))

	if runtime.GOOS != "windows" {
		info, err := os.Stat(file)
		require.NoError(t, err)
		assert.Equal(t, os.FileMode(0o600), info.Mode().Perm(), "the file is the organiser's alone")
	}
}

func TestRecentFolders_KeepsAtMostFive(t *testing.T) {
	r, _ := newTestRecent(t)
	dirs := makeFolders(t, MaxRecentFolders+2)
	for _, d := range dirs {
		require.NoError(t, r.Remember(d))
	}
	entries, err := r.List()
	require.NoError(t, err)
	require.Len(t, entries, MaxRecentFolders)
	assert.Equal(t, dirs[len(dirs)-1], entries[0].Path)
	assert.NotContains(t, paths(entries), dirs[0], "the folder opened longest ago is dropped")
	assert.NotContains(t, paths(entries), dirs[1])
}

func TestRecentFolders_OneFolderListedOnceWhateverTheSpelling(t *testing.T) {
	r, _ := newTestRecent(t)
	dirs := makeFolders(t, 1)
	require.NoError(t, r.Remember(dirs[0]))
	// The same folder by another spelling: a trailing separator and a "..".
	other := filepath.Join(dirs[0], "..", filepath.Base(dirs[0])) + string(filepath.Separator)
	require.NoError(t, r.Remember(other))
	entries, err := r.List()
	require.NoError(t, err)
	require.Len(t, entries, 1)

	// A link to the folder is the same folder too (os.SameFile).
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(dirs[0], link); err != nil {
		t.Skipf("cannot make a symlink here: %v", err)
	}
	require.NoError(t, r.Remember(link))
	entries, err = r.List()
	require.NoError(t, err)
	require.Len(t, entries, 1)
	assert.Equal(t, link, entries[0].Path, "the newest spelling is kept")
}

func TestRecentFolders_CaseInsensitiveDiskListsOnce(t *testing.T) {
	dirs := makeFolders(t, 1)
	upper := filepath.Join(filepath.Dir(dirs[0]), strings.ToUpper(filepath.Base(dirs[0])))
	if _, err := os.Stat(upper); err != nil {
		t.Skip("this disk is case-sensitive")
	}
	r, _ := newTestRecent(t)
	require.NoError(t, r.Remember(dirs[0]))
	require.NoError(t, r.Remember(upper))
	entries, err := r.List()
	require.NoError(t, err)
	assert.Len(t, entries, 1)
	assert.True(t, SameFolder(dirs[0], upper))
}

func TestRecentFolders_MissingFolderIsShownNotDropped(t *testing.T) {
	r, _ := newTestRecent(t)
	dirs := makeFolders(t, 2)
	require.NoError(t, r.Remember(dirs[0]))
	require.NoError(t, r.Remember(dirs[1]))
	require.NoError(t, os.Remove(dirs[0]))

	entries, err := r.List()
	require.NoError(t, err)
	require.Len(t, entries, 2)
	assert.False(t, entries[0].Missing)
	assert.True(t, entries[1].Missing, "a folder that is gone stays listed, marked missing")

	// Forgetting it removes it from the list and nothing else.
	require.NoError(t, r.Forget(dirs[0]))
	entries, err = r.List()
	require.NoError(t, err)
	assert.Equal(t, []string{dirs[1]}, paths(entries))
	_, statErr := os.Stat(dirs[1])
	assert.NoError(t, statErr)
}

func TestRecentFolders_ForgetUnknownFolderIsNoChange(t *testing.T) {
	r, file := newTestRecent(t)
	// No file yet: forgetting writes nothing.
	require.NoError(t, r.Forget(filepath.Join(t.TempDir(), "never")))
	_, err := os.Stat(file)
	assert.ErrorIs(t, err, os.ErrNotExist)

	dirs := makeFolders(t, 1)
	require.NoError(t, r.Remember(dirs[0]))
	before, err := os.ReadFile(file)
	require.NoError(t, err)
	require.NoError(t, r.Forget(filepath.Join(t.TempDir(), "never")))
	after, err := os.ReadFile(file)
	require.NoError(t, err)
	assert.Equal(t, before, after)
}

func TestRecentFolders_EmptyPathRefused(t *testing.T) {
	r, _ := newTestRecent(t)
	require.Error(t, r.Remember(""))
	require.Error(t, r.Forget(""))
}

func TestRecentFolders_RelativePathStoredAbsolute(t *testing.T) {
	r, _ := newTestRecent(t)
	require.NoError(t, r.Remember("relative-folder"))
	entries, err := r.List()
	require.NoError(t, err)
	require.Len(t, entries, 1)
	assert.True(t, filepath.IsAbs(entries[0].Path))
	assert.Equal(t, "relative-folder", filepath.Base(entries[0].Path))
}

func TestRecentFolders_FileHoldsPathsAndTimesOnly(t *testing.T) {
	r, file := newTestRecent(t)
	dirs := makeFolders(t, 1)
	require.NoError(t, r.Remember(dirs[0]))
	data, err := os.ReadFile(file)
	require.NoError(t, err)
	var raw map[string][]map[string]any
	require.NoError(t, json.Unmarshal(data, &raw))
	require.Len(t, raw["folders"], 1)
	keys := make([]string, 0)
	for k := range raw["folders"][0] {
		keys = append(keys, k)
	}
	assert.ElementsMatch(t, []string{"path", "lastOpened"}, keys)
}

func TestRecentFolders_UnreadableFileReadsEmptyAndIsReplaced(t *testing.T) {
	r, file := newTestRecent(t)
	require.NoError(t, os.MkdirAll(filepath.Dir(file), 0o700))
	require.NoError(t, os.WriteFile(file, []byte("{not json"), 0o600))

	entries, err := r.List()
	assert.ErrorIs(t, err, ErrRecentUnreadable)
	assert.Empty(t, entries)
	assert.ErrorIs(t, r.Forget(filepath.Join(t.TempDir(), "x")), ErrRecentUnreadable)

	dirs := makeFolders(t, 1)
	require.NoError(t, r.Remember(dirs[0]), "a broken file never stops a folder being remembered")
	entries, err = r.List()
	require.NoError(t, err)
	assert.Equal(t, []string{dirs[0]}, paths(entries))
}

func TestRecentFolders_HandEditedFileIsNormalised(t *testing.T) {
	r, file := newTestRecent(t)
	dirs := makeFolders(t, MaxRecentFolders+1)
	day := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	folders := []RecentFolder{{Path: "", LastOpened: day.Add(48 * time.Hour)}}
	for i, d := range dirs {
		folders = append(folders, RecentFolder{Path: d, LastOpened: day.Add(time.Duration(i) * time.Hour)})
	}
	// The newest folder a second time, under an older time.
	folders = append(folders, RecentFolder{Path: dirs[len(dirs)-1] + string(filepath.Separator), LastOpened: day})
	data, err := json.Marshal(recentFile{Folders: folders})
	require.NoError(t, err)
	require.NoError(t, os.MkdirAll(filepath.Dir(file), 0o700))
	require.NoError(t, os.WriteFile(file, data, 0o600))

	entries, err := r.List()
	require.NoError(t, err)
	require.Len(t, entries, MaxRecentFolders)
	want := []string{dirs[5], dirs[4], dirs[3], dirs[2], dirs[1]}
	assert.Equal(t, want, paths(entries), "newest first, no empty path, no folder twice, five at most")
}

func TestRecentFolders_UnreadableFolderIsAnError(t *testing.T) {
	// The config "folder" is a file: the list cannot be read or written.
	parent := filepath.Join(t.TempDir(), "file")
	require.NoError(t, os.WriteFile(parent, []byte("x"), 0o600))
	r := NewRecentFolders(filepath.Join(parent, RecentFileName))
	_, err := r.List()
	require.Error(t, err)
	assert.False(t, errors.Is(err, ErrRecentUnreadable))
	dirs := makeFolders(t, 1)
	require.Error(t, r.Remember(dirs[0]))
	require.Error(t, r.SetUpdateCheckOff(true))
}

func TestRecentFolders_WriteFailsWhenFileIsAFolder(t *testing.T) {
	r, file := newTestRecent(t)
	// A folder where the file belongs: reading fails, and so does the rename.
	require.NoError(t, os.MkdirAll(filepath.Join(file, "inside"), 0o700))
	_, err := r.List()
	require.Error(t, err)
	dirs := makeFolders(t, 1)
	require.Error(t, r.Remember(dirs[0]))
}

func TestRecentFolders_UpdateCheckSwitchIsRemembered(t *testing.T) {
	r, file := newTestRecent(t)
	isOff := func(r *RecentFolders) bool {
		t.Helper()
		off, err := r.UpdateCheckOff()
		require.NoError(t, err)
		return off
	}
	assert.False(t, isOff(r), "on before anything is remembered")
	require.NoError(t, r.SetUpdateCheckOff(false))
	_, err := os.Stat(file)
	assert.ErrorIs(t, err, os.ErrNotExist, "on already: nothing to write")

	require.NoError(t, r.SetUpdateCheckOff(true))
	assert.True(t, isOff(NewRecentFolders(file)), "the next launch reads the switch")
	entries, err := r.List()
	require.NoError(t, err)
	assert.Empty(t, entries)
	data, err := os.ReadFile(file)
	require.NoError(t, err)
	assert.JSONEq(t, `{"folders": [], "updateCheckOff": true}`, string(data))

	// The folder list and the switch never reset each other.
	dirs := makeFolders(t, 2)
	require.NoError(t, r.Remember(dirs[0]))
	require.NoError(t, r.Remember(dirs[1]))
	assert.True(t, isOff(r), "remembering a folder keeps the switch")
	require.NoError(t, r.Forget(dirs[0]))
	assert.True(t, isOff(r), "forgetting a folder keeps the switch")
	require.NoError(t, r.SetUpdateCheckOff(false))
	assert.False(t, isOff(NewRecentFolders(file)))
	entries, err = r.List()
	require.NoError(t, err)
	assert.Equal(t, []string{dirs[1]}, paths(entries), "the switch keeps the folders")
	data, err = os.ReadFile(file)
	require.NoError(t, err)
	assert.NotContains(t, string(data), "updateCheckOff", "on is not written: it is the default")
}

func TestRecentFolders_FileWithoutTheSwitchReadsAsOn(t *testing.T) {
	r, file := newTestRecent(t)
	require.NoError(t, os.MkdirAll(filepath.Dir(file), 0o700))
	require.NoError(t, os.WriteFile(file, []byte(`{"folders": []}`), 0o600))
	off, err := r.UpdateCheckOff()
	require.NoError(t, err)
	assert.False(t, off)
}

func TestRecentFolders_UnreadableFileReadsAsCheckOn(t *testing.T) {
	// The first broken file holds the switch: the folders' wrong type makes
	// the whole file unreadable, so nothing half-read is taken from it.
	for _, broken := range []string{`{"updateCheckOff": true, "folders": 7}`, "{not json"} {
		for _, set := range []bool{true, false} {
			r, file := newTestRecent(t)
			require.NoError(t, os.MkdirAll(filepath.Dir(file), 0o700))
			require.NoError(t, os.WriteFile(file, []byte(broken), 0o600))
			off, err := r.UpdateCheckOff()
			require.ErrorIs(t, err, ErrRecentUnreadable)
			assert.False(t, off)

			require.NoError(t, r.SetUpdateCheckOff(set), "the next write makes a good file")
			off, err = r.UpdateCheckOff()
			require.NoError(t, err)
			assert.Equal(t, set, off)
		}
	}
}

func TestSameFolder(t *testing.T) {
	dirs := makeFolders(t, 2)
	assert.True(t, SameFolder(dirs[0], dirs[0]))
	assert.True(t, SameFolder(dirs[0], dirs[0]+string(filepath.Separator)))
	assert.False(t, SameFolder(dirs[0], dirs[1]))
	gone := filepath.Join(t.TempDir(), "gone")
	assert.True(t, SameFolder(gone, gone), "a missing path still matches its own spelling")
	assert.False(t, SameFolder(gone, dirs[0]))
	assert.False(t, SameFolder(dirs[0], gone))
}
