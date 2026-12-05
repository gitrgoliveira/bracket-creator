package launcher

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

var suggestDay = time.Date(2026, 12, 4, 15, 30, 0, 0, time.UTC)

func fixedNow() time.Time { return suggestDay }

func homeIs(dir string) func() (string, error) {
	return func() (string, error) { return dir, nil }
}

func TestSuggestNewFolder_KnownDocumentsFirst(t *testing.T) {
	known := t.TempDir()
	home := t.TempDir()
	require.NoError(t, os.Mkdir(filepath.Join(home, "Documents"), 0o700))
	s, err := SuggestNewFolder(SuggestEnv{
		KnownDocuments: func() (string, error) { return known, nil },
		HomeDir:        homeIs(home),
		Now:            fixedNow,
	})
	require.NoError(t, err)
	assert.Equal(t, filepath.Join(known, "Bracket Creator"), s.Parent)
	assert.Equal(t, "Tournament 4 Dec 2026", s.Name)
	assert.Equal(t, filepath.Join(known, "Bracket Creator", "Tournament 4 Dec 2026"), s.Path())
}

func TestSuggestNewFolder_HomeDocumentsWhenNoKnownFolder(t *testing.T) {
	home := t.TempDir()
	require.NoError(t, os.Mkdir(filepath.Join(home, "Documents"), 0o700))
	for name, known := range map[string]func() (string, error){
		"nil":   nil,
		"error": func() (string, error) { return "", errors.New("none") },
		"empty": func() (string, error) { return "", nil },
	} {
		t.Run(name, func(t *testing.T) {
			s, err := SuggestNewFolder(SuggestEnv{KnownDocuments: known, HomeDir: homeIs(home), Now: fixedNow})
			require.NoError(t, err)
			assert.Equal(t, filepath.Join(home, "Documents", "Bracket Creator"), s.Parent)
		})
	}
}

func TestSuggestNewFolder_TranslatedDocumentsFolderOfALinuxDesktop(t *testing.T) {
	home := t.TempDir()
	config := filepath.Join(t.TempDir(), "config")
	require.NoError(t, os.Mkdir(filepath.Join(home, "Documents"), 0o700))
	require.NoError(t, os.Mkdir(filepath.Join(home, "Dokumente"), 0o700))
	require.NoError(t, os.MkdirAll(config, 0o700))
	dirs := "# written by the desktop\nXDG_DESKTOP_DIR=\"$HOME/Schreibtisch\"\nXDG_DOCUMENTS_DIR=\"$HOME/Dokumente\"\n"
	require.NoError(t, os.WriteFile(filepath.Join(config, "user-dirs.dirs"), []byte(dirs), 0o600))
	getenv := func(key string) string {
		if key == "XDG_CONFIG_HOME" {
			return config
		}
		return ""
	}
	s, err := SuggestNewFolder(SuggestEnv{HomeDir: homeIs(home), Now: fixedNow, Getenv: getenv})
	require.NoError(t, err)
	assert.Equal(t, filepath.Join(home, "Dokumente", "Bracket Creator"), s.Parent)

	// Without XDG_CONFIG_HOME the file is looked for in ~/.config.
	require.NoError(t, os.MkdirAll(filepath.Join(home, ".config"), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(home, ".config", "user-dirs.dirs"), []byte(dirs), 0o600))
	s, err = SuggestNewFolder(SuggestEnv{HomeDir: homeIs(home), Now: fixedNow, Getenv: func(string) string { return "" }})
	require.NoError(t, err)
	assert.Equal(t, filepath.Join(home, "Dokumente", "Bracket Creator"), s.Parent)
}

func TestSuggestNewFolder_AFolderTheDesktopNamesButIsNotThereIsIgnored(t *testing.T) {
	home := t.TempDir()
	require.NoError(t, os.Mkdir(filepath.Join(home, "Documents"), 0o700))
	require.NoError(t, os.MkdirAll(filepath.Join(home, ".config"), 0o700))
	dirs := "XDG_DOCUMENTS_DIR=\"$HOME/Dokumente\"\n"
	require.NoError(t, os.WriteFile(filepath.Join(home, ".config", "user-dirs.dirs"), []byte(dirs), 0o600))
	s, err := SuggestNewFolder(SuggestEnv{HomeDir: homeIs(home), Now: fixedNow, Getenv: func(string) string { return "" }})
	require.NoError(t, err)
	assert.Equal(t, filepath.Join(home, "Documents", "Bracket Creator"), s.Parent)
}

func TestSuggestNewFolder_HomeWhenNoDocumentsFolder(t *testing.T) {
	home := t.TempDir()
	// A file named Documents is not a documents folder.
	require.NoError(t, os.WriteFile(filepath.Join(home, "Documents"), []byte("x"), 0o600))
	s, err := SuggestNewFolder(SuggestEnv{HomeDir: homeIs(home), Now: fixedNow})
	require.NoError(t, err)
	assert.Equal(t, filepath.Join(home, "Bracket Creator"), s.Parent)
}

func TestSuggestNewFolder_NeverAnExistingFolder(t *testing.T) {
	home := t.TempDir()
	parent := filepath.Join(home, "Bracket Creator")
	require.NoError(t, os.MkdirAll(filepath.Join(parent, "Tournament 4 Dec 2026"), 0o700))
	require.NoError(t, os.WriteFile(filepath.Join(parent, "Tournament 4 Dec 2026 (2)"), []byte("x"), 0o600))
	s, err := SuggestNewFolder(SuggestEnv{HomeDir: homeIs(home), Now: fixedNow})
	require.NoError(t, err)
	assert.Equal(t, "Tournament 4 Dec 2026 (3)", s.Name)
}

func TestSuggestNewFolder_GivesUpCountingAfterMaxTries(t *testing.T) {
	home := t.TempDir()
	parent := filepath.Join(home, "Bracket Creator")
	require.NoError(t, os.MkdirAll(filepath.Join(parent, "Tournament 4 Dec 2026"), 0o700))
	for n := 2; n <= maxSuggestTries; n++ {
		require.NoError(t, os.Mkdir(filepath.Join(parent, "Tournament 4 Dec 2026 ("+strconv.Itoa(n)+")"), 0o700))
	}
	s, err := SuggestNewFolder(SuggestEnv{HomeDir: homeIs(home), Now: fixedNow})
	require.NoError(t, err)
	assert.Equal(t, "Tournament 4 Dec 2026", s.Name, "the plain name is offered; the page explains a taken folder")
}

func TestSuggestNewFolder_UsesTheClock(t *testing.T) {
	s, err := SuggestNewFolder(SuggestEnv{HomeDir: homeIs(t.TempDir())})
	require.NoError(t, err)
	assert.Contains(t, s.Name, time.Now().Format("2006"))
}

func TestSuggestNewFolder_NoHome(t *testing.T) {
	_, err := SuggestNewFolder(SuggestEnv{Now: fixedNow})
	require.Error(t, err)
	_, err = SuggestNewFolder(SuggestEnv{HomeDir: func() (string, error) { return "", errors.New("no home") }, Now: fixedNow})
	require.Error(t, err)
	_, err = SuggestNewFolder(SuggestEnv{HomeDir: homeIs(""), Now: fixedNow})
	require.Error(t, err)
}
