package launcher

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func envOf(vars map[string]string) func(string) string {
	return func(k string) string { return vars[k] }
}

func TestDetectDisplay(t *testing.T) {
	cases := []struct {
		name     string
		goos     string
		env      map[string]string
		headless bool
		reason   string
	}{
		{"linux X11", "linux", map[string]string{"DISPLAY": ":0"}, false, ""},
		{"linux Wayland", "linux", map[string]string{"WAYLAND_DISPLAY": "wayland-0"}, false, ""},
		{"linux no display", "linux", nil, true, "DISPLAY"},
		{"freebsd no display", "freebsd", nil, true, "DISPLAY"},
		{"windows", "windows", nil, false, ""},
		{"macOS", "darwin", nil, false, ""},
		{"linux SSH with X forwarding", "linux", map[string]string{"DISPLAY": "localhost:10", "SSH_CONNECTION": "1 2 3 4"}, true, "SSH_CONNECTION"},
		{"macOS over SSH", "darwin", map[string]string{"SSH_CLIENT": "1 2 3"}, true, "SSH_CLIENT"},
		{"windows over SSH", "windows", map[string]string{"SSH_TTY": "/dev/pts/0"}, true, "SSH_TTY"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			d := DetectDisplay(c.goos, envOf(c.env))
			assert.Equal(t, c.headless, d.Headless)
			if c.reason == "" {
				assert.Empty(t, d.Reason)
			} else {
				assert.Contains(t, d.Reason, c.reason)
			}
		})
	}
}
