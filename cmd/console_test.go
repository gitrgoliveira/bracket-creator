package cmd

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/launcher"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestShouldRestartDetached is the Windows start-up choice for every console
// a run can find itself on.
func TestShouldRestartDetached(t *testing.T) {
	cases := []struct {
		name string
		in   consoleState
		want bool
	}{
		{"double-click on Windows before 24H2: alone in a window made for it", consoleState{Procs: 1, HasWindow: true}, true},
		{"double-click with the manifest on 24H2: no console at all", consoleState{}, false},
		{"typed into Command Prompt or PowerShell", consoleState{Procs: 2, HasWindow: true}, false},
		{"typed through a pipe of three programs", consoleState{Procs: 3, HasWindow: true}, false},
		{"shares a console that has no window", consoleState{Procs: 2}, false},
		{"alone on a console with no window (a scheduled task)", consoleState{Procs: 1}, false},
		{"the restarted copy never restarts, whatever it finds", consoleState{Procs: 1, HasWindow: true, Restarted: true}, false},
		{"the restarted copy with no console", consoleState{Restarted: true}, false},
		{"the restarted copy typed into a shell", consoleState{Procs: 2, HasWindow: true, Restarted: true}, false},
		{"a console count that could not be read counts as none", consoleState{HasWindow: true}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			assert.Equal(t, c.want, shouldRestartDetached(c.in))
		})
	}
}

// fakeConsole records what prepareConsoleOn asked of the system.
type fakeConsole struct {
	state      consoleState
	restartErr error
	freeErr    error
	restarts   int
	frees      int
	exits      []int
	lines      []string
}

func (f *fakeConsole) system() consoleSystem {
	return consoleSystem{
		state:   func() consoleState { return f.state },
		restart: func() error { f.restarts++; return f.restartErr },
		free:    func() error { f.frees++; return f.freeErr },
		exit:    func(code int) { f.exits = append(f.exits, code) },
		logLine: func(line string) { f.lines = append(f.lines, line) },
	}
}

func TestPrepareConsoleOn_StaysWhenNoRestartIsDue(t *testing.T) {
	f := &fakeConsole{state: consoleState{Procs: 2, HasWindow: true}}
	prepareConsoleOn(f.system())
	assert.Zero(t, f.restarts)
	assert.Zero(t, f.frees)
	assert.Empty(t, f.exits)
	assert.Empty(t, f.lines)
}

func TestPrepareConsoleOn_RestartsAndEnds(t *testing.T) {
	f := &fakeConsole{state: consoleState{Procs: 1, HasWindow: true}}
	prepareConsoleOn(f.system())
	assert.Equal(t, 1, f.restarts)
	assert.Equal(t, []int{0}, f.exits, "the first run ends at once so its window closes")
	assert.Zero(t, f.frees)
	assert.Empty(t, f.lines)
}

func TestPrepareConsoleOn_FailedRestartFreesTheConsoleAndSaysSo(t *testing.T) {
	f := &fakeConsole{state: consoleState{Procs: 1, HasWindow: true}, restartErr: errors.New("access denied")}
	prepareConsoleOn(f.system())
	assert.Empty(t, f.exits, "the program carries on")
	assert.Equal(t, 1, f.frees)
	require.Len(t, f.lines, 1)
	assert.Contains(t, f.lines[0], "access denied")
	assert.Contains(t, f.lines[0], "carries on")
}

func TestPrepareConsoleOn_FailedRestartAndFreeSaysBoth(t *testing.T) {
	f := &fakeConsole{
		state:      consoleState{Procs: 1, HasWindow: true},
		restartErr: errors.New("access denied"),
		freeErr:    errors.New("invalid handle"),
	}
	prepareConsoleOn(f.system())
	assert.Empty(t, f.exits)
	require.Len(t, f.lines, 1)
	assert.Contains(t, f.lines[0], "access denied")
	assert.Contains(t, f.lines[0], "invalid handle")
	assert.Contains(t, f.lines[0], "closing that window stops the app")
}

func TestWriteLaunchLogLine_AppendsToTheLaunchLog(t *testing.T) {
	cache := t.TempDir()
	// os.UserCacheDir reads these on Linux, macOS and Windows respectively.
	t.Setenv("XDG_CACHE_HOME", cache)
	t.Setenv("HOME", cache)
	t.Setenv("LocalAppData", cache)
	writeLaunchLogLine("first line")
	writeLaunchLogLine("second line")

	path, err := launcher.LaunchLogPath()
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(path, cache), "the launch log is under the test's cache folder")
	data, err := os.ReadFile(path)
	require.NoError(t, err)
	assert.Contains(t, string(data), " first line\n")
	assert.Contains(t, string(data), " second line\n")
}

// TestWindowsResources_CarryTheDetachedManifest pins the committed resource
// files to winres/app.manifest: both carry it unchanged, and it asks Windows
// for no console on a double-click. Rewrite them with make windows/resources.
func TestWindowsResources_CarryTheDetachedManifest(t *testing.T) {
	manifest, err := os.ReadFile(filepath.Join("..", "winres", "app.manifest"))
	require.NoError(t, err)
	assert.Contains(t, string(manifest),
		`<consoleAllocationPolicy xmlns="http://schemas.microsoft.com/SMI/2024/WindowsSettings">detached</consoleAllocationPolicy>`)
	for _, arch := range []string{"amd64", "arm64"} {
		t.Run(arch, func(t *testing.T) {
			syso, err := os.ReadFile(filepath.Join("..", "rsrc_windows_"+arch+".syso"))
			require.NoError(t, err)
			assert.True(t, bytes.Contains(syso, manifest),
				"rsrc_windows_%s.syso does not carry winres/app.manifest; run make windows/resources", arch)
		})
	}
}
