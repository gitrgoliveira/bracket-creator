package launcher

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestOpenLaunchLog_MakesFolderAndAppends(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cache", appDirName, LaunchLogName)
	for _, line := range []string{"first launch\n", "second launch\n"} {
		f, err := OpenLaunchLog(path)
		require.NoError(t, err)
		_, err = f.WriteString(line)
		require.NoError(t, err)
		require.NoError(t, f.Close())
	}
	data, err := os.ReadFile(path)
	require.NoError(t, err)
	assert.Equal(t, "first launch\nsecond launch\n", string(data))
	if runtime.GOOS != "windows" {
		info, err := os.Stat(path)
		require.NoError(t, err)
		assert.Equal(t, os.FileMode(0o600), info.Mode().Perm())
	}
}

func TestOpenLaunchLog_SetsAsideALargeLog(t *testing.T) {
	path := filepath.Join(t.TempDir(), LaunchLogName)
	big := bytes.Repeat([]byte("x"), maxLaunchLogBytes+1)
	require.NoError(t, os.WriteFile(path, big, 0o600))
	require.NoError(t, os.WriteFile(path+".1", []byte("older"), 0o600))

	f, err := OpenLaunchLog(path)
	require.NoError(t, err)
	_, err = f.WriteString("fresh\n")
	require.NoError(t, err)
	require.NoError(t, f.Close())

	data, err := os.ReadFile(path)
	require.NoError(t, err)
	assert.Equal(t, "fresh\n", string(data))
	kept, err := os.ReadFile(path + ".1")
	require.NoError(t, err)
	assert.Len(t, kept, len(big), "the last log stays readable once")
}

func TestOpenLaunchLog_KeepsASmallLog(t *testing.T) {
	path := filepath.Join(t.TempDir(), LaunchLogName)
	require.NoError(t, os.WriteFile(path, []byte("earlier\n"), 0o600))
	f, err := OpenLaunchLog(path)
	require.NoError(t, err)
	require.NoError(t, f.Close())
	_, err = os.Stat(path + ".1")
	assert.True(t, errors.Is(err, os.ErrNotExist))
}

func TestOpenLaunchLog_Failures(t *testing.T) {
	blocker := filepath.Join(t.TempDir(), "file")
	require.NoError(t, os.WriteFile(blocker, []byte("x"), 0o600))
	_, err := OpenLaunchLog(filepath.Join(blocker, "sub", LaunchLogName))
	require.Error(t, err, "a file where the folder belongs")

	_, err = OpenLaunchLog(filepath.Join(blocker, LaunchLogName))
	require.Error(t, err, "the folder is a file")

	dirAsLog := filepath.Join(t.TempDir(), LaunchLogName)
	require.NoError(t, os.Mkdir(dirAsLog, 0o700))
	_, err = OpenLaunchLog(dirAsLog)
	require.Error(t, err, "a folder where the log belongs")
}
