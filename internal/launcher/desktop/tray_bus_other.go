//go:build !linux && (!darwin || cgo)

package desktop

// trayBusAvailable is true off Linux: only the Linux tray needs a session bus.
func trayBusAvailable() bool { return true }
