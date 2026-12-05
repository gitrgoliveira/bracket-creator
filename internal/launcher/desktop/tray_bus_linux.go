//go:build linux

package desktop

import "github.com/godbus/dbus/v5"

// trayBusAvailable reports whether the session bus the Linux tray talks over
// can be reached. systray leaves its connection unset when it cannot, and
// then panics as the program quits, before the folder is closed, so the
// launcher is told there is no tray instead. The connection is the shared
// one systray opens next, so this asks nothing twice.
func trayBusAvailable() bool {
	_, err := dbus.SessionBus()
	return err == nil
}
