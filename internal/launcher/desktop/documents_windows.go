//go:build windows

package desktop

import (
	"fmt"

	"golang.org/x/sys/windows"
)

// KnownDocuments is the organiser's Documents folder as Windows itself names
// it (the known-folder API), which follows a Documents folder moved to
// another drive or into OneDrive.
func KnownDocuments() (string, error) {
	dir, err := windows.KnownFolderPath(windows.FOLDERID_Documents, windows.KF_FLAG_DEFAULT)
	if err != nil {
		return "", fmt.Errorf("asking Windows for the Documents folder: %w", err)
	}
	return dir, nil
}
