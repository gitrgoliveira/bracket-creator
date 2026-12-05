//go:build !windows

package cmd

import (
	"errors"
	"fmt"
	"math"
	"os"
	"syscall"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// lockServerFile opens state.ServerLockName in folder (through an os.Root on
// the folder, so a lock file that links out of it is refused) and takes an
// exclusive flock on it without waiting. The lock belongs to the open file,
// so a second open of the same file, in this process or another, is refused
// too, and the system drops it when the process ends. Another holder is
// errFolderInUse. The returned func closes the file, which drops the lock.
func lockServerFile(folder string) (func() error, error) {
	root, err := os.OpenRoot(folder)
	if err != nil {
		return nil, err
	}
	f, openErr := root.OpenFile(state.ServerLockName, os.O_RDWR|os.O_CREATE, 0o600)
	if closeErr := root.Close(); closeErr != nil {
		if openErr == nil {
			return nil, errors.Join(closeErr, f.Close())
		}
		return nil, errors.Join(openErr, closeErr)
	}
	if openErr != nil {
		return nil, openErr
	}
	conn, err := f.SyscallConn()
	if err != nil {
		return nil, errors.Join(err, f.Close())
	}
	var lockErr error
	if err := conn.Control(func(fd uintptr) {
		// A descriptor is a small non-negative int; checked rather than
		// assumed, so the conversion below cannot wrap (gosec G115).
		if fd > math.MaxInt {
			lockErr = fmt.Errorf("descriptor %d out of range", fd)
			return
		}
		lockErr = syscall.Flock(int(fd), syscall.LOCK_EX|syscall.LOCK_NB)
	}); err != nil {
		return nil, errors.Join(err, f.Close())
	}
	if lockErr != nil {
		if errors.Is(lockErr, syscall.EWOULDBLOCK) {
			return nil, errors.Join(errFolderInUse, f.Close())
		}
		return nil, errors.Join(lockErr, f.Close())
	}
	return f.Close, nil
}
