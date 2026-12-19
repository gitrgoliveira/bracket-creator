package launcher

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

// MaxRecentFolders is how many tournament folders this computer remembers.
// Opening a sixth drops the one opened longest ago.
const MaxRecentFolders = 5

// RecentFolder is one remembered tournament folder: its path and when it was
// last opened. Nothing else is kept of a folder, never a password.
type RecentFolder struct {
	Path       string    `json:"path"`
	LastOpened time.Time `json:"lastOpened"`
}

// RecentEntry is a remembered folder as the folder page shows it. Missing is
// set when the path no longer exists (moved, renamed, or on a drive that is
// not plugged in): the page shows it greyed and removable, never openable,
// and never drops it by itself.
type RecentEntry struct {
	RecentFolder
	Missing bool
}

// ErrRecentUnreadable is wrapped by List when the remembered-folder file
// exists but cannot be read as one. The list then reads as empty, so the
// folder page still works, and the next Remember writes a fresh file.
var ErrRecentUnreadable = errors.New("the remembered-folder file cannot be read")

// recentFile is the JSON shape of launcher.json.
type recentFile struct {
	Folders []RecentFolder `json:"folders"`
	// UpdateCheckOff is set when the update check was switched off in the
	// tray. A file that does not name it reads as on, the default.
	UpdateCheckOff bool `json:"updateCheckOff,omitempty"`
}

// RecentFolders is what this computer remembers between launches, kept in one
// small JSON file (RecentFilePath): the list of tournament folders, and the
// tray's update check switch. Each is written without touching the other.
// Safe for concurrent use.
type RecentFolders struct {
	mu   sync.Mutex
	file string
	now  func() time.Time
}

// NewRecentFolders returns the list kept in file. Nothing is read or written
// until it is used, and a file that does not exist yet is an empty list.
func NewRecentFolders(file string) *RecentFolders {
	return &RecentFolders{file: file, now: time.Now}
}

// List returns the remembered folders, the most recently opened first, at
// most MaxRecentFolders, one entry per folder, each marked Missing when its
// path no longer exists. A file that cannot be read returns an empty list and
// an error wrapping ErrRecentUnreadable, for the caller to log.
func (r *RecentFolders) List() ([]RecentEntry, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	file, err := r.readLocked()
	entries := make([]RecentEntry, 0, len(file.Folders))
	for _, f := range file.Folders {
		entries = append(entries, RecentEntry{RecentFolder: f, Missing: folderMissing(f.Path)})
	}
	return entries, err
}

// Remember records that path was just opened: it goes first in the list with
// the time now, replacing any entry for the same folder (SameFolder, so a
// second spelling of one folder is never listed twice), and the list keeps
// the MaxRecentFolders most recent. The path is stored absolute and clean.
// A file that could not be read is replaced.
func (r *RecentFolders) Remember(path string) error {
	abs, err := cleanAbs(path)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	file, readErr := r.readLocked()
	if readErr != nil && !errors.Is(readErr, ErrRecentUnreadable) {
		return readErr
	}
	next := make([]RecentFolder, 0, MaxRecentFolders)
	next = append(next, RecentFolder{Path: abs, LastOpened: r.now().UTC()})
	for _, f := range file.Folders {
		if SameFolder(f.Path, abs) {
			continue
		}
		next = append(next, f)
	}
	file.Folders = next
	return r.writeLocked(file)
}

// Forget removes path (and any other spelling of the same folder) from the
// list. Removing a folder from the list deletes nothing on disk. Forgetting a
// folder the list does not hold is not an error.
func (r *RecentFolders) Forget(path string) error {
	abs, err := cleanAbs(path)
	if err != nil {
		return err
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	file, err := r.readLocked()
	if err != nil {
		return err
	}
	next := make([]RecentFolder, 0, len(file.Folders))
	for _, f := range file.Folders {
		if SameFolder(f.Path, abs) {
			continue
		}
		next = append(next, f)
	}
	if len(next) == len(file.Folders) {
		return nil
	}
	file.Folders = next
	return r.writeLocked(file)
}

// UpdateCheckOff reports whether the update check was switched off in the
// tray on this computer. A file that does not exist, does not say, or cannot
// be read is on; the last returns the error too, for the caller to log.
func (r *RecentFolders) UpdateCheckOff() (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	file, err := r.readLocked()
	return file.UpdateCheckOff, err
}

// SetUpdateCheckOff remembers the tray's update check switch, leaving the
// folder list as it is. A file that could not be read is replaced, as
// Remember replaces it.
func (r *RecentFolders) SetUpdateCheckOff(off bool) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	file, err := r.readLocked()
	if err != nil && !errors.Is(err, ErrRecentUnreadable) {
		return err
	}
	if err == nil && file.UpdateCheckOff == off {
		return nil
	}
	file.UpdateCheckOff = off
	return r.writeLocked(file)
}

// SameFolder reports whether a and b name one folder: the same clean path, or
// two paths os.SameFile says are one folder (another spelling, a link, or a
// different letter case on a case-insensitive disk). A path that does not
// exist matches only its own clean spelling.
func SameFolder(a, b string) bool {
	if filepath.Clean(a) == filepath.Clean(b) {
		return true
	}
	ai, err := os.Stat(a)
	if err != nil {
		return false
	}
	bi, err := os.Stat(b)
	if err != nil {
		return false
	}
	return os.SameFile(ai, bi)
}

// folderMissing reports whether path no longer exists. Any other failure (no
// permission, a file where the folder was) is left for the folder checks to
// explain when the organiser tries to open it.
func folderMissing(path string) bool {
	_, err := os.Stat(path)
	return errors.Is(err, fs.ErrNotExist)
}

func cleanAbs(path string) (string, error) {
	if path == "" {
		return "", errors.New("no folder path given")
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", fmt.Errorf("resolving folder path %q: %w", path, err)
	}
	return abs, nil
}

// readLocked reads the file, its folders most recent first, entries with no
// path or a second spelling of an earlier folder dropped, at most
// MaxRecentFolders. A missing file or folder is an empty one, and so is one
// that cannot be read, returned with the error.
func (r *RecentFolders) readLocked() (file recentFile, err error) {
	root, err := os.OpenRoot(filepath.Dir(r.file))
	if errors.Is(err, fs.ErrNotExist) {
		return recentFile{}, nil
	}
	if err != nil {
		return recentFile{}, fmt.Errorf("opening the remembered-folder file's folder: %w", err)
	}
	defer func() {
		if cerr := root.Close(); cerr != nil && err == nil {
			err = fmt.Errorf("closing the remembered-folder file's folder: %w", cerr)
		}
	}()
	data, err := root.ReadFile(filepath.Base(r.file))
	if errors.Is(err, fs.ErrNotExist) {
		return recentFile{}, nil
	}
	if err != nil {
		return recentFile{}, fmt.Errorf("reading %s: %w", r.file, err)
	}
	var parsed recentFile
	if err := json.Unmarshal(data, &parsed); err != nil {
		return recentFile{}, fmt.Errorf("%w: %s: %w", ErrRecentUnreadable, r.file, err)
	}
	parsed.Folders = normaliseRecent(parsed.Folders)
	return parsed, nil
}

// normaliseRecent keeps the list's promises on a file edited by hand: sorted
// most recent first (stable, so equal times keep their order), no empty path,
// no folder twice, no more than MaxRecentFolders.
func normaliseRecent(in []RecentFolder) []RecentFolder {
	sorted := slices.Clone(in)
	slices.SortStableFunc(sorted, func(a, b RecentFolder) int {
		return b.LastOpened.Compare(a.LastOpened)
	})
	out := make([]RecentFolder, 0, MaxRecentFolders)
	for _, f := range sorted {
		if f.Path == "" || len(out) == MaxRecentFolders {
			continue
		}
		dup := false
		for _, kept := range out {
			if SameFolder(kept.Path, f.Path) {
				dup = true
				break
			}
		}
		if !dup {
			out = append(out, f)
		}
	}
	return out
}

// writeLocked replaces the file with file (at most MaxRecentFolders folders),
// written to a temporary file first and renamed over the old one, so a crash
// mid-write never leaves half a file. The folder is made when missing.
func (r *RecentFolders) writeLocked(file recentFile) (err error) {
	if len(file.Folders) > MaxRecentFolders {
		file.Folders = file.Folders[:MaxRecentFolders]
	}
	if file.Folders == nil {
		file.Folders = []RecentFolder{} // an empty list in the file, not null
	}
	data, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		return fmt.Errorf("encoding what this computer remembers: %w", err)
	}
	dir := filepath.Dir(r.file)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("making %s: %w", dir, err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return fmt.Errorf("opening %s: %w", dir, err)
	}
	defer func() {
		if cerr := root.Close(); cerr != nil && err == nil {
			err = fmt.Errorf("closing %s: %w", dir, cerr)
		}
	}()
	name := filepath.Base(r.file)
	tmp := name + ".tmp"
	if err := root.WriteFile(tmp, append(data, '\n'), 0o600); err != nil {
		return fmt.Errorf("writing %s: %w", r.file, err)
	}
	if err := root.Rename(tmp, name); err != nil {
		return fmt.Errorf("replacing %s: %w", r.file, err)
	}
	return nil
}
