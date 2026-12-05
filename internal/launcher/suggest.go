package launcher

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// SuggestParentName is the folder new tournaments are suggested in, inside
// the organiser's documents folder.
const SuggestParentName = "Bracket Creator"

// suggestDateLayout writes the date in a new tournament's suggested folder
// name ("Tournament 4 Dec 2026"): day, short month, year, which reads the
// same in every country.
const suggestDateLayout = "2 Jan 2006"

// maxSuggestTries bounds the " (2)", " (3)" ... search for a name not taken.
const maxSuggestTries = 99

// Suggestion is the folder a new tournament is offered in: the folder name,
// prefilled and editable on the page, inside Parent.
type Suggestion struct {
	Parent string
	Name   string
}

// Path is the suggested folder's full path.
func (s Suggestion) Path() string {
	return filepath.Join(s.Parent, s.Name)
}

// SuggestEnv is what SuggestNewFolder asks of the computer. KnownDocuments
// is the operating system's own answer for the documents folder (the Windows
// known-folder API); it may be nil, or fail, where there is none.
type SuggestEnv struct {
	KnownDocuments func() (string, error)
	HomeDir        func() (string, error)
	Now            func() time.Time
	// Getenv reads an environment variable (os.Getenv when nil); the
	// desktop's folder names file is looked for where XDG_CONFIG_HOME says.
	Getenv func(string) string
}

// SuggestNewFolder suggests where a new tournament's folder is made:
// "Bracket Creator/Tournament <date>" inside the documents folder, which is
// the operating system's own answer when it has one, else the folder a Linux
// desktop names in its user-dirs.dirs file (a Documents folder with a
// translated name), else ~/Documents when that folder exists, else the home
// folder itself. When that name is already
// taken (a second tournament the same day), " (2)", " (3)" ... is added, so
// the suggestion never points at an existing folder.
func SuggestNewFolder(env SuggestEnv) (Suggestion, error) {
	docs, err := documentsDir(env)
	if err != nil {
		return Suggestion{}, err
	}
	now := time.Now
	if env.Now != nil {
		now = env.Now
	}
	parent := filepath.Join(docs, SuggestParentName)
	base := "Tournament " + now().Format(suggestDateLayout)
	name := base
	for n := 2; pathTaken(filepath.Join(parent, name)); n++ {
		if n > maxSuggestTries {
			return Suggestion{Parent: parent, Name: base}, nil
		}
		name = fmt.Sprintf("%s (%d)", base, n)
	}
	return Suggestion{Parent: parent, Name: name}, nil
}

func documentsDir(env SuggestEnv) (string, error) {
	if env.KnownDocuments != nil {
		if dir, err := env.KnownDocuments(); err == nil && dir != "" {
			return dir, nil
		}
	}
	if env.HomeDir == nil {
		return "", errors.New("no home folder to suggest a new tournament folder in")
	}
	home, err := env.HomeDir()
	if err != nil {
		return "", fmt.Errorf("finding the home folder: %w", err)
	}
	if home == "" {
		return "", errors.New("no home folder to suggest a new tournament folder in")
	}
	if dir := xdgDocuments(home, env.Getenv); dir != "" {
		return dir, nil
	}
	docs := filepath.Join(home, "Documents")
	if info, err := os.Stat(docs); err == nil && info.IsDir() {
		return docs, nil
	}
	return home, nil
}

// xdgDocuments is the Documents folder a Linux desktop names in
// user-dirs.dirs (XDG_DOCUMENTS_DIR="$HOME/Dokumente"), which follows a
// translated or moved Documents folder. It answers "" when there is no such
// file, no such line, or the folder it names is not there.
func xdgDocuments(home string, getenv func(string) string) string {
	if getenv == nil {
		getenv = os.Getenv
	}
	config := getenv("XDG_CONFIG_HOME")
	if config == "" {
		config = filepath.Join(home, ".config")
	}
	// The file the desktop wrote in the organiser's own configuration folder.
	data, err := os.ReadFile(filepath.Join(config, "user-dirs.dirs")) // #nosec G304 -- the organiser's own configuration file
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(data), "\n") {
		value, ok := strings.CutPrefix(strings.TrimSpace(line), "XDG_DOCUMENTS_DIR=")
		if !ok {
			continue
		}
		dir := strings.Trim(strings.TrimSpace(value), `"`)
		if rest, ok := strings.CutPrefix(dir, "$HOME"); ok {
			dir = home + rest
		}
		// A path the desktop's own file names, only looked at, never written.
		if info, err := os.Stat(dir); filepath.IsAbs(dir) && err == nil && info.IsDir() { // #nosec G703 -- the organiser's own configuration names it
			return filepath.Clean(dir)
		}
	}
	return ""
}

// pathTaken reports whether anything already sits at path. A path that
// cannot be checked counts as free: the folder checks explain any problem
// when the folder is made.
func pathTaken(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}
