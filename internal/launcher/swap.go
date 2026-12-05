package launcher

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
)

// newFolderPerm is the permission a new tournament folder is made with: the
// owner's alone, as state.NewStore makes a data folder, so other users of a
// shared computer cannot list or read it.
const newFolderPerm = 0o700

// openResult is what a folder change did: the folder now open, and whether it
// was open already (nothing was done).
type openResult struct {
	folder      string
	alreadyOpen bool
}

// openFolder opens the folder at path (made first when create is set), or
// switches to it from the folder open. The new folder is opened and checked
// BEFORE the open one is closed, so a folder that fails its checks leaves the
// tournament that was open still open; only once the new one opens is the
// old one drained and closed. Choosing the folder already open (under any
// spelling) does nothing. While the open folder holds a tournament, the
// switch must be given its admin password. One change runs at a time.
func (s *Server) openFolder(ctx context.Context, path string, create bool, password string) (openResult, error) {
	if !filepath.IsAbs(path) {
		return openResult{}, errPathNotFull(path)
	}
	path = filepath.Clean(path)
	if err := s.acquire(ctx); err != nil {
		return openResult{}, err
	}
	defer s.release()
	if s.isClosed() {
		return openResult{}, errLauncherClosing()
	}

	cur := s.current.Load()
	if cur != nil && SameFolder(cur.path, path) {
		s.remember(cur.path)
		return openResult{folder: cur.path, alreadyOpen: true}, nil
	}
	if cur != nil && holdsTournament(cur.inst) {
		if err := checkSwitchPassword(cur.inst, password); err != nil {
			return openResult{}, err
		}
	}
	made, err := prepareFolder(path, create)
	if err != nil {
		return openResult{}, err
	}

	inst, err := s.cfg.Open(path)
	if err != nil {
		slog.Warn("launch: a folder failed its checks", "folder", path, "err", err)
		if made {
			// This request made the folder, so everything in it (an empty
			// folder, the lock the checks took) is this request's too.
			if rmErr := os.RemoveAll(path); rmErr != nil {
				slog.Warn("launch: the folder made for a failed open was not removed", "folder", path, "err", rmErr)
			}
		}
		return openResult{}, &launcherError{status: http.StatusUnprocessableEntity, code: "folder_check_failed", sentence: err.Error(), folder: path}
	}
	s.stateMu.Lock()
	if s.closed {
		// Close ran while the folder was opening: it never saw this one.
		s.stateMu.Unlock()
		if err := inst.Close(context.Background()); err != nil {
			slog.Warn("launch: the folder opened as the program closed did not close cleanly", "folder", path, "err", err)
		}
		return openResult{}, errLauncherClosing()
	}
	s.current.Store(&openFolder{path: path, inst: inst})
	s.stateMu.Unlock()
	slog.Info("launch: tournament folder open", "folder", path)
	s.remember(path)

	if cur != nil {
		// The new folder already answers every request; the old one's
		// running requests finish and its streams end, so the devices
		// connect again to the new one. context.Background: the close must
		// finish even when the page that asked for the switch goes away,
		// and the instance bounds its own wait.
		if err := cur.inst.Close(context.Background()); err != nil {
			slog.Warn("launch: the folder switched from did not close cleanly", "folder", cur.path, "err", err)
		}
	}
	return openResult{folder: path}, nil
}

// checkSwitchPassword asks for the open tournament's admin password before
// a switch away from it.
func checkSwitchPassword(inst Instance, password string) error {
	if password == "" {
		return &launcherError{status: http.StatusUnauthorized, code: "password_required", sentence: "Enter the admin password of the tournament that is open to switch to another folder."}
	}
	ok, err := inst.CheckPassword(password)
	if err != nil {
		return fmt.Errorf("checking the open tournament's password: %w", err)
	}
	if !ok {
		return &launcherError{status: http.StatusUnauthorized, code: "wrong_password", sentence: "That is not the admin password of the tournament that is open."}
	}
	return nil
}

// prepareFolder makes the folder at path when create is set, and otherwise
// requires one to be there. made says whether this call made the folder, so a
// failed open can take it away again.
func prepareFolder(path string, create bool) (made bool, err error) {
	if create {
		made = !pathTaken(path)
		if err = os.MkdirAll(path, newFolderPerm); err != nil {
			return false, &launcherError{status: http.StatusUnprocessableEntity, code: "folder_check_failed", sentence: "The folder could not be made: " + err.Error(), folder: path}
		}
		return made, nil
	}
	info, err := os.Stat(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return false, &launcherError{status: http.StatusNotFound, code: "folder_missing", sentence: "There is no folder at this path. Check it, or choose A new tournament to make the folder.", folder: path}
	case err != nil:
		return false, &launcherError{status: http.StatusUnprocessableEntity, code: "folder_check_failed", sentence: "The folder cannot be read: " + err.Error(), folder: path}
	case !info.IsDir():
		return false, &launcherError{status: http.StatusUnprocessableEntity, code: "folder_check_failed", sentence: "This path is a file, not a folder. Choose the folder that holds the tournament.", folder: path}
	}
	return false, nil
}

// remember puts path first in the remembered list; a failure to write the
// list never stops the tournament, so it is logged.
func (s *Server) remember(path string) {
	if err := s.cfg.Recent.Remember(path); err != nil {
		slog.Warn("launch: the opened folder could not be remembered", "folder", path, "err", err)
	}
}
