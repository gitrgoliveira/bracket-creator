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
	"slices"
	"strings"
)

// newFolderPerm is the permission a new tournament folder is made with: the
// owner's alone, as state.NewStore makes a data folder, so other users of a
// shared computer cannot list or read it.
const newFolderPerm = 0o700

// openWarningCode refuses a switch that would close more running matches than
// the page warned about.
const openWarningCode = "open_matches_running"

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
// switch must be given its admin password. A switch closes the matches running
// in the open folder, so it is refused, with nothing made or opened, while more
// of them run than warned, the number the page told the organiser about. One
// change runs at a time.
func (s *Server) openFolder(ctx context.Context, path string, create bool, password string, warned int) (openResult, error) {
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
	if running := s.unwarnedMatches(warned); running > 0 {
		return openResult{}, &launcherError{
			status:   http.StatusConflict,
			code:     openWarningCode,
			sentence: "Not opened: " + runningWarning(running) + ". Open the folder anyway?",
			running:  running,
		}
	}
	madeRoot, err := prepareFolder(path, create)
	if err != nil {
		return openResult{}, err
	}

	inst, err := s.cfg.Open(path)
	if err != nil {
		slog.Warn("launch: a folder failed its checks", "folder", path, "err", err)
		if !errors.Is(err, ErrFolderInUse) {
			// Another server holding the folder owns the lock and everything
			// in it, so leave the folder as it is.
			takeBackWhatTheOpenMade(path, create, madeRoot)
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

// takeBackWhatTheOpenMade leaves a new tournament's folder as the request found
// it after a failed open, so a retry on the same path is not refused as a
// folder that holds something. Everything under madeRoot (the folder, any
// missing parent above it, the lock the checks took) is this request's. When
// the request made nothing, the folder was there and held at most the file
// manager's own files (prepareFolder refuses any other), so only what the open
// wrote into it goes, and the folder and any file-manager files already there
// stay. An existing tournament folder (create unset) is never touched, and this
// function is not called when another server holds the folder.
func takeBackWhatTheOpenMade(path string, create bool, madeRoot string) {
	if madeRoot != "" {
		if err := os.RemoveAll(madeRoot); err != nil {
			slog.Warn("launch: the folder made for a failed open was not removed", "folder", madeRoot, "err", err)
		}
		return
	}
	if !create {
		return
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		slog.Warn("launch: the folder of a failed open could not be listed", "folder", path, "err", err)
		return
	}
	for _, e := range entries {
		if isFileManagerFile(e) {
			continue
		}
		if err := os.RemoveAll(filepath.Join(path, e.Name())); err != nil {
			slog.Warn("launch: what a failed open wrote was not removed", "folder", path, "name", e.Name(), "err", err)
		}
	}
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

// prepareFolder makes the folder at path when create is set (refusing one that
// already holds something), and otherwise requires one to be there. madeRoot is the topmost folder this call made (the
// folder itself, or the first missing parent above it), "" when it made none,
// so a failed open can take away everything the call made.
func prepareFolder(path string, create bool) (madeRoot string, err error) {
	if create {
		madeRoot = topmostMissing(path)
		if madeRoot == "" {
			// The path is taken. An empty folder is fine (the operator made
			// it in the file manager, which may have put its own bookkeeping
			// file in it), but one with anything else in it is last year's
			// tournament or an unrelated folder, which a new tournament must
			// not open or fill.
			if entries, rerr := os.ReadDir(path); rerr == nil && holdsContent(entries) {
				return "", &launcherError{status: http.StatusConflict, code: "folder_exists", sentence: "There is already a folder with things in it here. To open the tournament in it, choose Another folder. For a new tournament, give it a name that is not used yet.", folder: path}
			}
		}
		if err = os.MkdirAll(path, newFolderPerm); err != nil {
			return "", &launcherError{status: http.StatusUnprocessableEntity, code: "folder_check_failed", sentence: "The folder could not be made: " + err.Error(), folder: path}
		}
		return madeRoot, nil
	}
	info, err := os.Stat(path)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "", &launcherError{status: http.StatusNotFound, code: "folder_missing", sentence: "There is no folder at this path. Check it, or choose A new tournament to make the folder.", folder: path}
	case err != nil:
		return "", &launcherError{status: http.StatusUnprocessableEntity, code: "folder_check_failed", sentence: "The folder cannot be read: " + err.Error(), folder: path}
	case !info.IsDir():
		return "", &launcherError{status: http.StatusUnprocessableEntity, code: "folder_check_failed", sentence: "This path is a file, not a folder. Choose the folder that holds the tournament.", folder: path}
	}
	return "", nil
}

// fileManagerFiles are the files Finder and Explorer put in a folder they
// have shown, which do not make it a folder with things in it.
var fileManagerFiles = []string{".DS_Store", "desktop.ini", "Thumbs.db"}

// isFileManagerFile reports whether e is a file (not a directory) that Finder
// or Explorer puts in a folder it has shown.
func isFileManagerFile(e os.DirEntry) bool {
	return !e.IsDir() && slices.ContainsFunc(fileManagerFiles, func(name string) bool { return strings.EqualFold(name, e.Name()) })
}

// holdsContent reports whether entries hold anything beyond the file
// manager's own bookkeeping files.
func holdsContent(entries []os.DirEntry) bool {
	for _, e := range entries {
		if !isFileManagerFile(e) {
			return true
		}
	}
	return false
}

// topmostMissing is the topmost folder on the way to path that does not exist
// yet, the one MkdirAll makes first: path itself when its parent is there, ""
// when path is already taken.
func topmostMissing(path string) string {
	missing := ""
	for p := path; !pathTaken(p); p = filepath.Dir(p) {
		missing = p
		if filepath.Dir(p) == p {
			break
		}
	}
	return missing
}

// remember puts path first in the remembered list; a failure to write the
// list never stops the tournament, so it is logged.
func (s *Server) remember(path string) {
	if err := s.cfg.Recent.Remember(path); err != nil {
		slog.Warn("launch: the opened folder could not be remembered", "folder", path, "err", err)
	}
}
