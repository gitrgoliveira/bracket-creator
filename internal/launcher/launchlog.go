package launcher

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// maxLaunchLogBytes is the size past which the launch log is set aside when
// a launch opens it, so the file never grows without end on the organiser's
// computer. The previous log is kept once, as launch.log.1.
const maxLaunchLogBytes = 1 << 20

// OpenLaunchLog opens the launch log at path for appending, making its
// folder when missing. A log already over maxLaunchLogBytes is renamed to
// <name>.1 (replacing an older one) first, so the new launch starts a fresh
// file and the last one stays readable. The caller closes the file.
func OpenLaunchLog(path string) (f *os.File, err error) {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("making %s: %w", dir, err)
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("opening %s: %w", dir, err)
	}
	defer func() {
		if cerr := root.Close(); cerr != nil && err == nil {
			err = fmt.Errorf("closing %s: %w", dir, cerr)
			if f != nil {
				err = errors.Join(err, f.Close())
				f = nil
			}
		}
	}()
	name := filepath.Base(path)
	if info, statErr := root.Stat(name); statErr == nil && info.Size() > maxLaunchLogBytes {
		if err := root.Rename(name, name+".1"); err != nil {
			return nil, fmt.Errorf("setting aside the old launch log %s: %w", path, err)
		}
	}
	f, err = root.OpenFile(name, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return nil, fmt.Errorf("opening the launch log %s: %w", path, err)
	}
	return f, nil
}
