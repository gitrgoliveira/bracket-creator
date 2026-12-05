//go:build windows

package cmd

import (
	"errors"
	"path/filepath"
	"syscall"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// errorSharingViolation is ERROR_SHARING_VIOLATION, which CreateFile answers
// when another handle holds the file with no sharing; the syscall package
// names no constant for it.
const errorSharingViolation syscall.Errno = 32

// lockServerFile opens state.ServerLockName in folder with no sharing at
// all, so no other handle, in this process or another, can open it while
// this one is held, and the system closes it when the process ends. Another
// holder is errFolderInUse. The returned func closes the handle, which lets
// the folder go.
func lockServerFile(folder string) (func() error, error) {
	name, err := syscall.UTF16PtrFromString(filepath.Join(folder, state.ServerLockName))
	if err != nil {
		return nil, err
	}
	h, err := syscall.CreateFile(name,
		syscall.GENERIC_READ|syscall.GENERIC_WRITE,
		0, // no sharing: the lock
		nil,
		syscall.OPEN_ALWAYS,
		syscall.FILE_ATTRIBUTE_HIDDEN,
		0)
	if err != nil {
		if errors.Is(err, errorSharingViolation) {
			return nil, errFolderInUse
		}
		return nil, err
	}
	return func() error { return syscall.CloseHandle(h) }, nil
}
