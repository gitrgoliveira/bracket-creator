package launcher

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
)

// Starter starts a system program and does not wait for it: the desktop
// package's Commands, or a fake in tests.
type Starter interface {
	Start(name string, args ...string) error
}

// Opener opens the organiser's browser at a page and the system file manager
// at a folder, through the operating system's own command: open on macOS,
// xdg-open on Linux and the other Unix systems, and on Windows url.dll's
// FileProtocolHandler for a page and Explorer for a folder.
type Opener struct {
	goos    string
	starter Starter
}

// NewOpener returns an Opener for goos (runtime.GOOS in the program) that
// runs its commands through starter.
func NewOpener(goos string, starter Starter) *Opener {
	return &Opener{goos: goos, starter: starter}
}

// OpenURL opens the default browser at rawURL. Only an http or https address
// with a host is opened, so nothing but a web page can ever be handed to the
// system's open command.
func (o *Opener) OpenURL(rawURL string) error {
	u, err := url.Parse(rawURL)
	if err != nil {
		return fmt.Errorf("opening %q in the browser: %w", rawURL, err)
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("opening %q in the browser: only an http or https address is opened", rawURL)
	}
	name, args := browserCommand(o.goos, u.String())
	if err := o.starter.Start(name, args...); err != nil {
		return fmt.Errorf("opening %s in the browser: %w", u, err)
	}
	return nil
}

// OpenFolder shows folder in the system file manager. The folder must be an
// absolute path to a folder that exists.
func (o *Opener) OpenFolder(folder string) error {
	if !filepath.IsAbs(folder) {
		return fmt.Errorf("opening %q in the file manager: not a full path", folder)
	}
	info, err := os.Stat(folder)
	if err != nil {
		return fmt.Errorf("opening %s in the file manager: %w", folder, err)
	}
	if !info.IsDir() {
		return fmt.Errorf("opening %s in the file manager: %w", folder, errNotAFolder)
	}
	name, args := folderCommand(o.goos, filepath.Clean(folder))
	if err := o.starter.Start(name, args...); err != nil {
		return fmt.Errorf("opening %s in the file manager: %w", folder, err)
	}
	return nil
}

var errNotAFolder = errors.New("not a folder")

// browserCommand is the system command that opens address in the default
// browser on goos.
func browserCommand(goos, address string) (string, []string) {
	switch goos {
	case "windows":
		// Not "cmd /c start": cmd.exe would read & and ^ in the address.
		return "rundll32", []string{"url.dll,FileProtocolHandler", address}
	case "darwin":
		return "open", []string{address}
	default:
		return "xdg-open", []string{address}
	}
}

// folderCommand is the system command that shows folder in the file manager
// on goos.
func folderCommand(goos, folder string) (string, []string) {
	switch goos {
	case "windows":
		return "explorer", []string{folder}
	case "darwin":
		return "open", []string{folder}
	default:
		return "xdg-open", []string{folder}
	}
}
