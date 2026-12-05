//go:build !windows

package cmd

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// A SIGTERM to a serving run shuts the server down, closes the folder and
// returns nil, and the folder is free for the next server afterwards.
func TestMobileAppOptions_ASignalShutsTheServerDownAndFreesTheFolder(t *testing.T) {
	dir := t.TempDir()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	port := l.Addr().(*net.TCPAddr).Port
	require.NoError(t, l.Close())

	// Keeps the test process alive for a signal that arrives before run has
	// subscribed to it; the signal is sent again until run has returned.
	guard := make(chan os.Signal, 16)
	signal.Notify(guard, syscall.SIGTERM)
	t.Cleanup(func() { signal.Stop(guard) })

	o := &mobileAppOptions{folder: dir, bindAddress: "127.0.0.1", port: port}
	done := make(chan error, 1)
	go func() { done <- o.run(nil, nil) }()

	url := fmt.Sprintf("http://127.0.0.1:%d/api/auth-config", port)
	require.Eventually(t, func() bool {
		resp, getErr := http.Get(url) //nolint:gosec // loopback test server
		if getErr != nil {
			return false
		}
		_ = resp.Body.Close()
		return resp.StatusCode == http.StatusOK
	}, 10*time.Second, 25*time.Millisecond, "the server must answer before the signal")

	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	timeout := time.After(15 * time.Second)
	for {
		select {
		case runErr := <-done:
			require.NoError(t, runErr)
			held, lockErr := lockFolder(dir)
			require.NoError(t, lockErr, "the folder must be free once run has returned")
			require.NoError(t, held.Release())
			return
		case <-ticker.C:
			require.NoError(t, syscall.Kill(os.Getpid(), syscall.SIGTERM))
		case <-timeout:
			t.Fatal("run did not return after SIGTERM")
		}
	}
}
