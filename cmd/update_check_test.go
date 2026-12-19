//go:build !windows

package cmd

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/signal"
	"syscall"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/cmd/version"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// envOf is an environment that holds only vars.
func envOf(vars map[string]string) func(string) string {
	return func(k string) string { return vars[k] }
}

func TestNewUpdateChecker_AsksGitHubForTheRunningVersion(t *testing.T) {
	c := programUpdateChecker("")
	assert.Empty(t, c.API, "no address of its own: the checker's default, GitHub")
	assert.Equal(t, version.GetVersion(), c.Running)
	assert.True(t, c.Enabled())
}

func TestBuildUpdateCheck_NoUpdateCheck(t *testing.T) {
	fakeReleases(t)
	for _, tc := range []struct {
		option bool
		env    string
		locked bool
	}{
		{false, "", false},
		{true, "", true},
		{false, "1", true},
		{false, "TRUE", true},
		{false, "0", false},
		{false, "false", false},
		{true, "false", true},
	} {
		t.Run(fmt.Sprintf("option %t, variable %q", tc.option, tc.env), func(t *testing.T) {
			u, err := buildUpdateCheck(tc.option, envOf(map[string]string{NoUpdateCheckEnv: tc.env}))
			require.NoError(t, err)
			assert.Equal(t, tc.locked, u.Locked())
			assert.Equal(t, !tc.locked, u.Enabled())
		})
	}

	for _, bad := range []string{"yes", "on", " "} {
		_, err := buildUpdateCheck(true, envOf(map[string]string{NoUpdateCheckEnv: bad}))
		require.ErrorContains(t, err, fmt.Sprintf("NO_UPDATE_CHECK=%q", bad), "also when the option is given")
	}
}

func TestBuildUpdateCheck_URLIsThisComputerOnly(t *testing.T) {
	fakeReleases(t)
	for raw, want := range map[string]string{
		"":                        "",
		"http://127.0.0.1:9000":   "http://127.0.0.1:9000",
		"http://127.0.0.1:9000/":  "http://127.0.0.1:9000",
		"http://localhost:9000/a": "http://localhost:9000/a",
		"https://[::1]:9000":      "https://[::1]:9000",
	} {
		u, err := buildUpdateCheck(false, envOf(map[string]string{UpdateCheckURLEnv: raw}))
		require.NoError(t, err, raw)
		assert.Equal(t, want, u.API, raw)
	}
	for _, raw := range []string{
		"https://api.github.com/repos/someone/else",
		"http://192.0.2.1:9000",
		"http://0.0.0.0:9000",
		"http://localhost.example.com",
		"http://localhost@example.com",
		"http://127.0.0.1.example.com",
		"ftp://127.0.0.1",
		"127.0.0.1:9000",
		"localhost:9000",
		"http:127.0.0.1",
		"http://127.0.0.1:port",
	} {
		_, err := buildUpdateCheck(false, envOf(map[string]string{UpdateCheckURLEnv: raw}))
		require.ErrorContains(t, err, fmt.Sprintf("UPDATE_CHECK_URL=%q", raw))
	}
}

// A check the start option switched off never starts, so switching it on
// afterwards sends nothing either.
func TestUpdateCheck_LockedNeverAsks(t *testing.T) {
	releases := fakeReleases(t)
	u, err := buildUpdateCheck(true, envOf(map[string]string{UpdateCheckURLEnv: releases.url}))
	require.NoError(t, err)
	stop := u.start(context.Background())
	u.SetEnabled(true)
	releases.requireNothingAsked(t)
	stop()
}

// Stopping ends a check that is waiting for its answer, and waits for it.
func TestUpdateCheck_StopEndsACheckUnderWay(t *testing.T) {
	fakeReleases(t)
	asked := make(chan struct{})
	slow := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		close(asked)
		<-r.Context().Done()
	}))
	t.Cleanup(slow.Close)
	u, err := buildUpdateCheck(false, envOf(map[string]string{UpdateCheckURLEnv: slow.URL}))
	require.NoError(t, err)
	stop := u.start(context.Background())
	waitFor(t, asked, "the check to start")
	stopped := make(chan struct{})
	go func() { defer close(stopped); stop() }()
	select {
	case <-stopped:
	case <-time.After(5 * time.Second): // under the check's own 10 s limit
		t.Fatal("stop waited for the answer")
	}
}

// startMobileApp runs `mobile-app args` on a tournament with the admin
// password "men", and answers its address once it serves. The run is ended by
// a SIGTERM when the test ends.
func startMobileApp(t *testing.T, args ...string) string {
	t.Helper()
	folder := t.TempDir()
	store, err := state.NewStore(folder)
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "Spring Taikai", Password: "men"}))
	require.NoError(t, store.Close())
	l, err := net.Listen("tcp", "127.0.0.1:0")
	require.NoError(t, err)
	port := l.Addr().(*net.TCPAddr).Port
	require.NoError(t, l.Close())

	// Keeps the test process alive for a signal that arrives while the run is
	// not subscribed to it.
	guard := make(chan os.Signal, 16)
	signal.Notify(guard, syscall.SIGTERM)

	cmd := newMobileAppCmd()
	cmd.SetArgs(append([]string{"--folder", folder, "--bind", "127.0.0.1", "--port", fmt.Sprint(port)}, args...))
	done := make(chan error, 1)
	go func() { done <- cmd.Execute() }()
	t.Cleanup(func() {
		defer signal.Stop(guard)
		ticker := time.NewTicker(50 * time.Millisecond)
		defer ticker.Stop()
		timeout := time.After(15 * time.Second)
		for {
			select {
			case runErr := <-done:
				assert.NoError(t, runErr)
				return
			case <-ticker.C:
				assert.NoError(t, syscall.Kill(os.Getpid(), syscall.SIGTERM))
			case <-timeout:
				t.Error("mobile-app did not stop after SIGTERM")
				return
			}
		}
	})
	return fmt.Sprintf("http://127.0.0.1:%d", port)
}

func TestMobileApp_UpdateCheck(t *testing.T) {
	for _, tc := range []struct {
		name string
		env  string
		args []string
		asks bool
	}{
		{"on by default", "", nil, true},
		{"off by the option", "", []string{"--no-update-check"}, false},
		{"off by the variable", "true", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			releases := fakeReleases(t)
			t.Setenv(UpdateCheckURLEnv, releases.url)
			t.Setenv(NoUpdateCheckEnv, tc.env)
			base := startMobileApp(t, tc.args...)
			if tc.asks {
				requireUpdateStatus(t, base, "men", saysNewer, "the server tells of v2.8.1")
				return
			}
			requireUpdateStatus(t, base, "men", saysOff, "the server says the check is off")
			releases.requireNothingAsked(t)
		})
	}
}
