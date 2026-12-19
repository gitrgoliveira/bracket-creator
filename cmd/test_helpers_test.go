package cmd

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/resources"
	"github.com/gitrgoliveira/bracket-creator/internal/update"
	"github.com/stretchr/testify/require"
)

// programUpdateChecker is the checker the program makes, kept for the test
// that reads how it is set up; nothing may run it.
var programUpdateChecker = newUpdateChecker

// TestMain sets up appResources for tests, and switches the update check off
// in every server a test starts, so none of them reaches the network. A test
// about the check asks fakeReleases instead.
func TestMain(m *testing.M) {
	newUpdateChecker = func(api string) *update.Checker {
		c := &update.Checker{API: api}
		c.SetEnabled(false)
		return c
	}

	// Wire a minimal Resources (web-files only) into appResources.
	appResources = resources.NewResources(nil, nil)

	code := m.Run()
	os.Exit(code)
}

// releasesServer stands in for GitHub: v2.8.1 is the newest release, and the
// v2.8.0 the checker says it runs was not withdrawn.
type releasesServer struct {
	url   string
	asked atomic.Int32
}

// fakeReleases starts a releasesServer and makes every checker built during
// the test run v2.8.0 and check almost at once, at the address the test gives
// it in UPDATE_CHECK_URL.
func fakeReleases(t *testing.T) *releasesServer {
	t.Helper()
	f := &releasesServer{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.asked.Add(1)
		tag := "v2.8.1"
		if r.URL.Path == "/releases/tags/v2.8.0" {
			tag = "v2.8.0"
		}
		_, _ = io.WriteString(w, `{"tag_name":"`+tag+`","body":"Notes."}`)
	}))
	t.Cleanup(srv.Close)
	f.url = srv.URL

	previous := newUpdateChecker
	newUpdateChecker = func(api string) *update.Checker {
		return &update.Checker{API: api, Running: "v2.8.0", FirstDelay: time.Millisecond, MinGap: time.Millisecond}
	}
	t.Cleanup(func() { newUpdateChecker = previous })
	return f
}

// requireNothingAsked gives a check, due after a millisecond, ample time to
// leave, and requires that none did.
func (f *releasesServer) requireNothingAsked(t *testing.T) {
	t.Helper()
	time.Sleep(200 * time.Millisecond)
	require.Zero(t, f.asked.Load(), "no request may leave with the check off")
}

// requireUpdateStatus waits until GET /api/update at base, asked with
// password, answers a status ok accepts.
func requireUpdateStatus(t *testing.T, base, password string, ok func(update.Status) bool, what string) {
	t.Helper()
	require.Eventually(t, func() bool {
		req, err := http.NewRequest(http.MethodGet, base+"/api/update", nil)
		if err != nil {
			return false
		}
		req.Header.Set("X-Tournament-Password", password)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			return false
		}
		defer func() { _ = resp.Body.Close() }()
		var s update.Status
		return resp.StatusCode == http.StatusOK && json.NewDecoder(resp.Body).Decode(&s) == nil && ok(s)
	}, 10*time.Second, 20*time.Millisecond, what)
}

// saysNewer is the status once the check has read fakeReleases.
func saysNewer(s update.Status) bool { return s.CheckEnabled && s.Newer && s.Latest == "v2.8.1" }

// saysOff is the status with the check off.
func saysOff(s update.Status) bool { return !s.CheckEnabled && !s.Newer && s.Latest == "" }

func captureStdout(t *testing.T, run func()) string {
	t.Helper()

	oldStdout := os.Stdout
	r, w, err := os.Pipe()
	require.NoError(t, err)
	os.Stdout = w

	run()

	require.NoError(t, w.Close())
	os.Stdout = oldStdout

	var buf bytes.Buffer
	_, err = io.Copy(&buf, r)
	require.NoError(t, err)
	return buf.String()
}
