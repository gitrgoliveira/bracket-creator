package pdf

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestLocateSoffice_EnvVar(t *testing.T) {
	t.Run("valid executable via LIBREOFFICE_PATH", func(t *testing.T) {
		// Create a temp file that looks executable.
		f, err := os.CreateTemp(t.TempDir(), "fake-soffice-*")
		require.NoError(t, err)
		require.NoError(t, f.Close())
		require.NoError(t, os.Chmod(f.Name(), 0o755))

		t.Setenv("LIBREOFFICE_PATH", f.Name())
		got, err := LocateSoffice()
		require.NoError(t, err)
		assert.Equal(t, f.Name(), got)
	})

	t.Run("non-existent path in LIBREOFFICE_PATH falls through", func(t *testing.T) {
		t.Setenv("LIBREOFFICE_PATH", "/nonexistent/soffice-fake")
		// Falls through to PATH lookup and candidates; on most CI boxes without
		// LibreOffice this returns ErrSofficeNotFound, that's the expected path.
		_, err := LocateSoffice()
		// Either succeeds (LibreOffice installed) or returns ErrSofficeNotFound.
		if err != nil {
			assert.ErrorIs(t, err, ErrSofficeNotFound)
		}
	})
}

// noEnv is a getenv with nothing set.
func noEnv(string) string { return "" }

// envOf is a getenv holding only the given variables.
func envOf(vars map[string]string) func(string) string {
	return func(k string) string { return vars[k] }
}

func TestSofficeCandidates_NotEmpty(t *testing.T) {
	// sofficeCandidates must return at least one absolute entry on every
	// supported OS, judged by that OS's own idea of absolute (the host's
	// filepath.IsAbs would refuse a Windows path on macOS or Linux).
	windowsAbs := regexp.MustCompile(`^[A-Za-z]:\\`)
	for _, goos := range []string{"darwin", "linux", "windows"} {
		got := sofficeCandidates(goos, noEnv)
		assert.NotEmptyf(t, got, "goos=%s", goos)
		for _, c := range got {
			if goos == "windows" {
				assert.Truef(t, windowsAbs.MatchString(c), "goos=%s: candidate %q must be an absolute path", goos, c)
			} else {
				assert.Truef(t, strings.HasPrefix(c, "/"), "goos=%s: candidate %q must be an absolute path", goos, c)
			}
		}
	}
	// The list LocateSoffice probes on this machine is absolute here too.
	for _, c := range sofficeCandidates(runtime.GOOS, os.Getenv) {
		assert.Truef(t, filepath.IsAbs(c), "candidate %q must be an absolute path", c)
	}
}

// TestSofficeCandidates_Windows pins the standard LibreOffice install folders
// probed on Windows, without needing Windows: %ProgramFiles% first, then the
// fixed 64-bit and 32-bit folders, each probed once.
func TestSofficeCandidates_Windows(t *testing.T) {
	const (
		progFiles    = `C:\Program Files\LibreOffice\program\soffice.exe`
		progFilesX86 = `C:\Program Files (x86)\LibreOffice\program\soffice.exe`
	)
	cases := []struct {
		name string
		env  map[string]string
		want []string
	}{
		{"ProgramFiles unset", nil, []string{progFiles, progFilesX86}},
		{"ProgramFiles is the usual folder", map[string]string{"ProgramFiles": `C:\Program Files`}, []string{progFiles, progFilesX86}},
		{"ProgramFiles in another case is the same folder", map[string]string{"ProgramFiles": `c:\program files`}, []string{`c:\program files\LibreOffice\program\soffice.exe`, progFilesX86}},
		{"ProgramFiles on another drive comes first", map[string]string{"ProgramFiles": `D:\Programs\`}, []string{`D:\Programs\LibreOffice\program\soffice.exe`, progFiles, progFilesX86}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, sofficeCandidates("windows", envOf(tc.env)))
		})
	}
}

// TestSofficeCandidates_UnixUnchanged pins the macOS and Linux lists, which
// read no environment variable.
func TestSofficeCandidates_UnixUnchanged(t *testing.T) {
	env := envOf(map[string]string{"ProgramFiles": `D:\Programs`})
	assert.Equal(t, []string{
		"/Applications/LibreOffice.app/Contents/MacOS/soffice",
		"/opt/homebrew/bin/soffice",
		"/usr/local/bin/soffice",
		"/usr/bin/soffice",
	}, sofficeCandidates("darwin", env))
	assert.Equal(t, []string{
		"/usr/bin/soffice",
		"/usr/local/bin/soffice",
		"/opt/libreoffice/program/soffice",
	}, sofficeCandidates("linux", env))
}

func TestIsExecutableFile(t *testing.T) {
	t.Run("returns false for non-existent path", func(t *testing.T) {
		assert.False(t, isExecutableFile("/nonexistent/path/to/binary"))
	})

	t.Run("returns false for a directory", func(t *testing.T) {
		assert.False(t, isExecutableFile(t.TempDir()))
	})

	if runtime.GOOS != "windows" {
		t.Run("returns true for chmod +x file", func(t *testing.T) {
			f, err := os.CreateTemp(t.TempDir(), "exec-*")
			require.NoError(t, err)
			require.NoError(t, f.Close())
			require.NoError(t, os.Chmod(f.Name(), 0o755))
			assert.True(t, isExecutableFile(f.Name()))
		})

		t.Run("returns false for non-executable file", func(t *testing.T) {
			f, err := os.CreateTemp(t.TempDir(), "noexec-*")
			require.NoError(t, err)
			require.NoError(t, f.Close())
			require.NoError(t, os.Chmod(f.Name(), 0o644))
			assert.False(t, isExecutableFile(f.Name()))
		})
	}
}

func TestSofficePath(t *testing.T) {
	// Construct a Converter directly (bypassing LocateSoffice) to unit-test
	// the SofficePath accessor without requiring LibreOffice to be installed.
	conv := &Converter{sofficePath: "/fake/soffice"}
	assert.Equal(t, "/fake/soffice", conv.SofficePath())
}

func TestProfileInstallURIPOSIX(t *testing.T) {
	if runtime.GOOS != "windows" {
		got := profileInstallURI("/tmp/lo-profile-xyz")
		assert.Equal(t, "file:///tmp/lo-profile-xyz", got)
	}
}

// TestLocateSoffice_NoPATH exercises the sofficeCandidates loop by stripping
// $PATH so exec.LookPath misses and the fallback candidate walk runs.
// On CI machines without LibreOffice the test expects ErrSofficeNotFound;
// on dev boxes with soffice in a well-known location it expects success.
func TestLocateSoffice_NoPATH(t *testing.T) {
	t.Setenv("LIBREOFFICE_PATH", "")
	t.Setenv("PATH", "")
	got, err := LocateSoffice()
	if err != nil {
		assert.ErrorIs(t, err, ErrSofficeNotFound)
	} else {
		assert.NotEmpty(t, got)
	}
}
