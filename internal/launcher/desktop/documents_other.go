//go:build !windows

package desktop

import "errors"

// KnownDocuments has no system answer outside Windows; the launcher package
// then looks for ~/Documents itself.
func KnownDocuments() (string, error) {
	return "", errors.New("no known-folder API on this system")
}
