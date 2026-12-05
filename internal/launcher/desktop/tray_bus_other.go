//go:build !linux && (!darwin || cgo)

package desktop

// trayHostAvailable is true off Linux: only the Linux tray needs a session bus
// and a host on it.
func trayHostAvailable() bool { return true }
