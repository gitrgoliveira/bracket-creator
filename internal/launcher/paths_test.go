package launcher

import (
	"errors"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRecentFilePath(t *testing.T) {
	got, err := recentFilePath(func() (string, error) { return "/cfg", nil })
	require.NoError(t, err)
	assert.Equal(t, filepath.Join("/cfg", "bracket-creator", "launcher.json"), got)

	_, err = recentFilePath(func() (string, error) { return "", errors.New("no config dir") })
	require.Error(t, err)

	// The real one answers on every system the tests run on.
	real, err := RecentFilePath()
	require.NoError(t, err)
	assert.Equal(t, "launcher.json", filepath.Base(real))
}

func TestLaunchLogPath(t *testing.T) {
	got, err := launchLogPath(func() (string, error) { return "/cache", nil })
	require.NoError(t, err)
	assert.Equal(t, filepath.Join("/cache", "bracket-creator", "launch.log"), got)

	_, err = launchLogPath(func() (string, error) { return "", errors.New("no cache dir") })
	require.Error(t, err)

	real, err := LaunchLogPath()
	require.NoError(t, err)
	assert.Equal(t, "launch.log", filepath.Base(real))
}
