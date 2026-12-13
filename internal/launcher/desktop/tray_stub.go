//go:build darwin && !cgo

package desktop

// Tray is the menu-bar icon of a macOS build made without cgo (the plain
// download, Homebrew, a `go build` with no C compiler): fyne.io/systray's
// macOS half is cgo, so such a build has no icon. It satisfies
// launcher.TrayHost and reports itself unavailable, so the launcher logs it
// once and runs without the icon.
type Tray struct{}

// NewTray returns the absent menu-bar icon.
func NewTray() *Tray { return &Tray{} }

// Available reports that this build cannot show a menu-bar icon.
func (*Tray) Available() bool { return false }

// Run returns at once: there is no icon to show.
func (*Tray) Run(_, _ []byte, _ string, _ []int, _ func(), _ func(int)) {}

// Set does nothing: there is no menu.
func (*Tray) Set(int, string, bool, bool) {}

// Quit does nothing: there is no icon.
func (*Tray) Quit() {}
