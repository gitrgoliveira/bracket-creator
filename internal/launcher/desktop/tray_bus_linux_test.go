//go:build linux

package desktop

import (
	"errors"
	"testing"

	"github.com/godbus/dbus/v5"
)

func TestTray_NoSessionBusIsNoTray(t *testing.T) {
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent/bracket-creator-test-bus")
	if NewTray().Available() {
		t.Fatal("a Linux session whose bus cannot be reached must report no tray")
	}
}

// fakeBus answers every call with one canned reply.
type fakeBus struct{ call *dbus.Call }

func (f fakeBus) Call(string, dbus.Flags, ...any) *dbus.Call { return f.call }

func TestNameHasOwner(t *testing.T) {
	for _, tc := range []struct {
		name string
		call *dbus.Call
		want bool
	}{
		{"a bus with a tray host running", &dbus.Call{Body: []any{true}}, true},
		{"a bus with no tray host, as on stock GNOME", &dbus.Call{Body: []any{false}}, false},
		{"a bus that refuses the question", &dbus.Call{Err: errors.New("no")}, false},
	} {
		if got := nameHasOwner(fakeBus{tc.call}, statusNotifierWatcher); got != tc.want {
			t.Errorf("%s: nameHasOwner = %v, want %v", tc.name, got, tc.want)
		}
	}
}
