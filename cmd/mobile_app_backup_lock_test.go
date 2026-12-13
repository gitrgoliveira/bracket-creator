package cmd

import (
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The backup and restore commands run with the server stopped, and the
// folder's lock is how they find out: a folder a server holds is refused, and
// a folder nobody holds is free again once the command has finished.
func TestMobileAppBackupRestore_RefuseAFolderAServerHolds(t *testing.T) {
	dir, _ := buildTestPopulatedFolder(t)
	zipPath := filepath.Join(t.TempDir(), "backup.zip")
	_, err := executeMobileApp("backup", "--folder", dir, "--out", zipPath)
	require.NoError(t, err)

	released := func() {
		l, lerr := lockFolder(dir)
		require.NoError(t, lerr, "the folder must be free once the command has returned")
		require.NoError(t, l.Release())
	}
	released()

	held, err := lockFolder(dir)
	require.NoError(t, err)

	_, err = executeMobileApp("backup", "--folder", dir, "--out", filepath.Join(t.TempDir(), "again.zip"))
	require.Error(t, err)
	assert.Contains(t, err.Error(), folderInUseMessage)

	_, err = executeMobileApp("restore", "--folder", dir, zipPath)
	require.Error(t, err)
	assert.Contains(t, err.Error(), folderInUseMessage)

	require.NoError(t, held.Release())
	_, err = executeMobileApp("backup", "--folder", dir, "--out", filepath.Join(t.TempDir(), "free.zip"))
	require.NoError(t, err)
}
