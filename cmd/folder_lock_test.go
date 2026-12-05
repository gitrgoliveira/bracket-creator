package cmd

import (
	"bufio"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// A second lock on a folder already locked in this process is refused with
// the sentence the person sees, and the folder can be locked again once the
// first lock is let go.
func TestLockFolder_ASecondLockOnTheFolderIsRefusedUntilTheFirstIsReleased(t *testing.T) {
	dir := t.TempDir()
	first, err := lockFolder(dir)
	require.NoError(t, err)

	_, err = lockFolder(dir)
	require.Error(t, err)
	assert.True(t, errors.Is(err, errFolderInUse), "want errFolderInUse, got %v", err)
	assert.Contains(t, err.Error(), "This folder is already open in another Bracket Creator on this computer")
	assert.Contains(t, err.Error(), dir, "the refusal names the folder")

	require.NoError(t, first.Release())
	require.NoError(t, first.Release(), "a second release does nothing")

	again, err := lockFolder(dir)
	require.NoError(t, err, "a released folder can be opened again")
	require.NoError(t, again.Release())

	_, err = os.Stat(filepath.Join(dir, state.ServerLockName))
	assert.NoError(t, err, "the lock file stays in the folder, unlocked")
}

// A folder that is not there yet is made, as the store would make it.
func TestLockFolder_MakesAFolderThatIsNotThere(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "new", "tournament")
	l, err := lockFolder(dir)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, l.Release()) })
	info, err := os.Stat(dir)
	require.NoError(t, err)
	assert.True(t, info.IsDir())
}

// A folder that cannot be made is an error that is not errFolderInUse.
func TestLockFolder_AFolderThatCannotBeMadeIsNotInUse(t *testing.T) {
	file := filepath.Join(t.TempDir(), "a-file")
	require.NoError(t, os.WriteFile(file, []byte("x"), 0o600))
	_, err := lockFolder(filepath.Join(file, "inside"))
	require.Error(t, err)
	assert.False(t, errors.Is(err, errFolderInUse))
}

// The lock file is never part of a backup, a whole-tournament one included.
func TestLockFolder_TheLockFileIsKeptOutOfEveryBackup(t *testing.T) {
	dir := t.TempDir()
	l, err := lockFolder(dir)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, l.Release()) })

	store, err := state.NewStore(dir)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, store.Close()) })
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: "open", Name: "Open", Format: state.CompFormatMixed, Kind: "individual",
		Courts: []string{"A"}, PoolSize: 3, PoolWinners: 2, Status: state.CompStatusSetup,
	}))

	for _, scope := range []struct{ scope, id string }{
		{state.ScopeTournament, ""},
		{state.ScopeCompetition, "open"},
	} {
		snap, err := store.Snapshot(scope.scope, scope.id)
		require.NoError(t, err)
		require.NotEmpty(t, snap.Files)
		for name := range snap.Files {
			assert.NotContains(t, name, state.ServerLockName, "scope %s", scope.scope)
		}
	}
}

// lockHelperEnv makes this test binary, run as a child, a process that holds
// a folder's lock until it is killed.
const lockHelperEnv = "BRACKET_CREATOR_FOLDER_LOCK_HELPER"

// TestFolderLockHelperProcess is the child: it locks the folder it is given,
// says so, and waits to be killed without letting the folder go.
func TestFolderLockHelperProcess(t *testing.T) {
	dir := os.Getenv(lockHelperEnv)
	if dir == "" {
		t.Skip("run only as the child of TestLockFolder_AnotherProcessHoldsTheFolderUntilItEnds")
	}
	if _, err := lockFolder(dir); err != nil {
		t.Fatalf("child could not lock: %v", err)
	}
	if _, err := os.Stdout.WriteString("locked\n"); err != nil {
		t.Fatalf("child could not report: %v", err)
	}
	// Held until the parent kills this process (a sleep, never an empty
	// select, which the runtime could end as a deadlock).
	time.Sleep(time.Hour)
}

// Another process holding the folder refuses this one, and its lock is gone
// once that process ends, killed without releasing it as a crash would.
func TestLockFolder_AnotherProcessHoldsTheFolderUntilItEnds(t *testing.T) {
	dir := t.TempDir()
	child := exec.Command(os.Args[0], "-test.run=^TestFolderLockHelperProcess$") // #nosec G204 -- this test binary, run as a child
	child.Env = append(os.Environ(), lockHelperEnv+"="+dir)
	out, err := child.StdoutPipe()
	require.NoError(t, err)
	require.NoError(t, child.Start())
	killed := false
	t.Cleanup(func() {
		if !killed {
			_ = child.Process.Kill()
			_ = child.Wait()
		}
	})

	line, err := bufio.NewReader(out).ReadString('\n')
	require.NoError(t, err)
	require.Equal(t, "locked", strings.TrimSpace(line))

	_, err = lockFolder(dir)
	require.Error(t, err)
	assert.True(t, errors.Is(err, errFolderInUse), "want errFolderInUse, got %v", err)

	require.NoError(t, child.Process.Kill())
	_ = child.Wait() // killed: its exit status is the kill
	killed = true

	l, err := lockFolder(dir)
	require.NoError(t, err, "the lock of a process that ended is gone")
	require.NoError(t, l.Release())
}
