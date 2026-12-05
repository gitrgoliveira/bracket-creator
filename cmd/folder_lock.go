package cmd

import (
	"errors"
	"fmt"
	"os"
	"sync"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// folderInUseMessage is what a server is told when another server, in this
// process or another one on this computer, already holds the folder's lock.
const folderInUseMessage = "This folder is already open in another Bracket Creator on this computer"

// folderInUseError is errFolderInUse's type: the sentence is shown to the
// person who started the server, so it starts with a capital letter, which a
// plain errors.New string may not.
type folderInUseError struct{}

func (folderInUseError) Error() string { return folderInUseMessage }

// errFolderInUse is the error lockFolder wraps when another server holds the
// folder: errors.Is tells it from a folder that could not be opened at all.
var errFolderInUse error = folderInUseError{}

// folderLock is the lock a server holds on its data folder while the folder
// is open: state.ServerLockName in the folder, locked by the system
// (lockServerFile, flock on Unix, a file opened with no sharing on Windows).
// The system drops it when the process ends, so a crash leaves nothing stale
// behind: the file stays, unlocked, and the next server takes it.
//
// A server takes it (launch mode or `mobile-app`, through openApp), and so do
// the CLI `backup` and `restore`, which run with the server stopped: one
// pointed at a folder a server has open is refused.
type folderLock struct {
	unlock  func() error
	once    sync.Once
	release error
}

// lockFolder takes the lock of folder, making the folder first if it is not
// there (as state.NewStore would, with the same permissions). Another server
// holding it is errFolderInUse, naming the folder.
func lockFolder(folder string) (*folderLock, error) {
	// The folder is the one the person running the server chose (the -f
	// flag, TOURNAMENT_DATA_DIR, or the folder they picked in launch mode),
	// opened with their own rights: making it is the point, not a traversal.
	if err := os.MkdirAll(folder, 0o700); err != nil { // #nosec G703 -- the operator's own chosen data folder, made as state.NewStore makes it
		return nil, fmt.Errorf("open the data folder %q: %w", folder, err)
	}
	unlock, err := lockServerFile(folder)
	if err != nil {
		if errors.Is(err, errFolderInUse) {
			return nil, fmt.Errorf("%w: %s", errFolderInUse, folder)
		}
		return nil, fmt.Errorf("lock the data folder %q (%s): %w", folder, state.ServerLockName, err)
	}
	return &folderLock{unlock: unlock}, nil
}

// Release lets the folder go, so another server may open it. The lock file
// itself is left in place (removing it could let two servers lock two
// different files of one name). Calling it again does nothing and answers
// what the first call answered.
func (l *folderLock) Release() error {
	l.once.Do(func() { l.release = l.unlock() })
	return l.release
}
