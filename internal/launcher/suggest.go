package launcher

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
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
}

// SuggestNewFolder suggests where a new tournament's folder is made:
// "Bracket Creator/Tournament <date>" inside the documents folder, which is
// the operating system's own answer when it has one, else ~/Documents when
// that folder exists, else the home folder itself. When that name is already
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
	docs := filepath.Join(home, "Documents")
	if info, err := os.Stat(docs); err == nil && info.IsDir() {
		return docs, nil
	}
	return home, nil
}

// pathTaken reports whether anything already sits at path. A path that
// cannot be checked counts as free: the folder checks explain any problem
// when the folder is made.
func pathTaken(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}
