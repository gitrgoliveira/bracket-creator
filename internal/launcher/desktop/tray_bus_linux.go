//go:build linux

package desktop

import "github.com/godbus/dbus/v5"

// statusNotifierWatcher is the session-bus name of the service every tray
// icon registers with, whichever desktop runs it (KDE, GNOME's AppIndicator
// extension, the other panels). Nothing owns it on a desktop with no tray.
const statusNotifierWatcher = "org.kde.StatusNotifierWatcher"

// busCaller is the one thing asked of a bus connection: a method call.
type busCaller interface {
	Call(method string, flags dbus.Flags, args ...any) *dbus.Call
}

// trayHostAvailable reports whether a tray icon will show: the session bus
// the Linux tray talks over can be reached, and a tray host is running on it.
// systray leaves its connection unset when the bus cannot be reached, and then
// panics as the program quits, before the folder is closed, so the launcher is
// told there is no tray instead. Stock GNOME has a bus and no host, so the
// icon would never show there either, and the terminal must not point to it.
// The connection is the shared one systray opens next, so this asks nothing
// twice.
func trayHostAvailable() bool {
	conn, err := dbus.SessionBus()
	if err != nil {
		return false
	}
	return nameHasOwner(conn.BusObject(), statusNotifierWatcher)
}

// nameHasOwner asks the bus whether some program holds name.
func nameHasOwner(bus busCaller, name string) bool {
	var owned bool
	if err := bus.Call("org.freedesktop.DBus.NameHasOwner", 0, name).Store(&owned); err != nil {
		return false
	}
	return owned
}
