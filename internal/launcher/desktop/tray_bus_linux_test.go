//go:build linux

package desktop

import "testing"

func TestTray_NoSessionBusIsNoTray(t *testing.T) {
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent/bracket-creator-test-bus")
	if NewTray().Available() {
		t.Fatal("a Linux session whose bus cannot be reached must report no tray")
	}
}
