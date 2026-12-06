package launcher

import (
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// stopFixture is a launch whose tray icon shows or not, with a folder open
// whose running matches the test sets.
type stopFixture struct {
	*serverFixture
	quits atomic.Int32
	src   *fakeMatchSource
}

func newStopFixture(t *testing.T, trayShows bool) *stopFixture {
	t.Helper()
	f := &stopFixture{src: &fakeMatchSource{name: "Spring Taikai"}}
	f.serverFixture = newServerFixture(t, func(c *Config) {
		c.Quit = func() { f.quits.Add(1) }
		c.TrayShows = trayShows
		c.Matches = func(Instance) MatchSource { return f.src }
	})
	f.srv.current.Store(&openFolder{path: filepath.Join(t.TempDir(), "Spring"), inst: &fakeInstance{name: "Spring"}})
	return f
}

func TestTrayShows(t *testing.T) {
	assert.True(t, TrayShows(newFakeTrayHost()))
	assert.False(t, TrayShows(&fakeTrayHost{unavailable: true}), "a host that cannot draw the icon")
	assert.False(t, TrayShows(nil), "a session with no display has no host")
}

func TestRunningWarningIsTheTrayQuitsWarning(t *testing.T) {
	assert.Empty(t, runningWarning(0))
	assert.Equal(t, "1 match running: courts disconnect", runningWarning(1))
	assert.Equal(t, "3 matches running: courts disconnect", runningWarning(3))
	assert.Equal(t, "Quit ("+runningWarning(3)+")", quitTitle(3), "the tray and the Stop button warn in the same words")
}

func TestTrayUnavailableLineFitsEverySystem(t *testing.T) {
	for _, goos := range []string{"linux", "windows", "darwin"} {
		line := trayUnavailable(goos)
		assert.Contains(t, line, "no tray icon can show", goos)
		assert.Contains(t, line, "Stop Bracket Creator on the organiser page", goos)
		assert.NotContains(t, line, "Ctrl+C", "%s: a double-click has no terminal", goos)
		assert.Equal(t, goos == "darwin", strings.Contains(line, "disk image"), "%s: the disk image is named on macOS only", goos)
	}
}

func TestStateOffersStopOnlyWhereNoTrayIconShows(t *testing.T) {
	t.Run("no tray icon", func(t *testing.T) {
		f := newStopFixture(t, false)
		f.src.set("Spring Taikai", 2, nil)
		m := decodeMap(t, f.do(localRequest(http.MethodGet, "/api/launcher/state", nil)))
		assert.Equal(t, true, m["stopOffered"])
		assert.Equal(t, float64(2), m["runningMatches"])
		assert.Equal(t, "2 matches running: courts disconnect", m["stopWarning"])
	})
	t.Run("no tray icon, nothing running", func(t *testing.T) {
		f := newStopFixture(t, false)
		m := decodeMap(t, f.do(localRequest(http.MethodGet, "/api/launcher/state", nil)))
		assert.Equal(t, true, m["stopOffered"])
		assert.NotContains(t, m, "runningMatches")
		assert.NotContains(t, m, "stopWarning")
	})
	t.Run("a tray icon", func(t *testing.T) {
		f := newStopFixture(t, true)
		f.src.set("Spring Taikai", 2, nil)
		m := decodeMap(t, f.do(localRequest(http.MethodGet, "/api/launcher/state", nil)))
		assert.Equal(t, false, m["stopOffered"], "the icon's Quit stops it: the page looks as it did")
		assert.Equal(t, float64(2), m["runningMatches"], "a switch to another folder warns about them")
		assert.NotContains(t, m, "stopWarning")
	})
	t.Run("no shutdown given", func(t *testing.T) {
		f := newServerFixture(t, nil)
		m := decodeMap(t, f.do(localRequest(http.MethodGet, "/api/launcher/state", nil)))
		assert.Equal(t, false, m["stopOffered"])
	})
}

func TestStopStopsTheAppAsQuitDoes(t *testing.T) {
	f := newStopFixture(t, false)
	rec := f.do(localRequest(http.MethodPost, "/api/launcher/stop", map[string]any{"running": 0}))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, true, decodeMap(t, rec)["stopping"])
	assert.Equal(t, int32(1), f.quits.Load(), "the launch's shutdown, the tray Quit's own")
}

func TestStopIsAnsweredToThisComputerOnly(t *testing.T) {
	f := newStopFixture(t, false)
	for name, adjust := range map[string]func(*http.Request){
		"a court tablet":     func(r *http.Request) { r.RemoteAddr = "192.168.1.20:40000" },
		"a rebound name":     func(r *http.Request) { r.Host = "evil.example:8080" },
		"a page of a site":   func(r *http.Request) { r.Header.Set("Origin", "http://evil.example") },
		"no launcher header": func(r *http.Request) { r.Header.Del(LauncherHeader) },
	} {
		t.Run(name, func(t *testing.T) {
			r := localRequest(http.MethodPost, "/api/launcher/stop", map[string]any{"running": 99})
			adjust(r)
			m := expectRefusal(t, f.do(r), http.StatusForbidden, localOnlyCode)
			assert.Equal(t, stopLocalOnlySentence, m["error"], "a stop is refused in the words of a stop")
		})
	}
	remote := localRequest(http.MethodGet, "/api/launcher/state", nil)
	remote.RemoteAddr = "192.168.1.20:40000"
	m := expectRefusal(t, f.do(remote), http.StatusForbidden, localOnlyCode)
	assert.Equal(t, localOnlySentence, m["error"], "the folder page's other routes keep the folder sentence")
	assert.Zero(t, f.quits.Load(), "nothing from another device stops the app")
}

func TestStopIsNotOfferedWithATrayIcon(t *testing.T) {
	f := newStopFixture(t, true)
	expectRefusal(t, f.do(localRequest(http.MethodPost, "/api/launcher/stop", map[string]any{"running": 0})), http.StatusNotFound, stopNotOfferedCode)
	assert.Zero(t, f.quits.Load())
}

func TestStopTakesPostWithAJSONBody(t *testing.T) {
	f := newStopFixture(t, false)
	rec := f.do(localRequest(http.MethodGet, "/api/launcher/stop", nil))
	expectRefusal(t, rec, http.StatusMethodNotAllowed, methodNotAllowedCode)
	r := localRequest(http.MethodPost, "/api/launcher/stop", nil)
	expectRefusal(t, f.do(r), http.StatusUnsupportedMediaType, badRequestCode)
	assert.Zero(t, f.quits.Load())
}

func TestStopWarnsAgainWhenMoreMatchesRunThanThePageSaid(t *testing.T) {
	f := newStopFixture(t, false)
	f.src.set("Spring Taikai", 2, nil)
	rec := f.do(localRequest(http.MethodPost, "/api/launcher/stop", map[string]any{"running": 1}))
	m := expectRefusal(t, rec, http.StatusConflict, stopWarningCode)
	assert.Equal(t, float64(2), m["running"])
	assert.Equal(t, "2 matches running: courts disconnect", m["stopWarning"])
	assert.Equal(t, "Not stopped: 2 matches running: courts disconnect. Stop anyway?", m["error"])
	assert.Zero(t, f.quits.Load(), "a stop the organiser was not warned about does not happen")

	rec = f.do(localRequest(http.MethodPost, "/api/launcher/stop", map[string]any{"running": 2}))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, int32(1), f.quits.Load(), "warned about both, the organiser stops it")
}

func TestStopWithACountThatCannotBeReadStops(t *testing.T) {
	f := newStopFixture(t, false)
	f.src.set("", 0, errors.New("disk gone"))
	rec := f.do(localRequest(http.MethodPost, "/api/launcher/stop", map[string]any{"running": 0}))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, int32(1), f.quits.Load())
}

func TestStopBeforeAFolderIsOpen(t *testing.T) {
	var quits atomic.Int32
	f := newServerFixture(t, func(c *Config) { c.Quit = func() { quits.Add(1) } })
	m := decodeMap(t, f.do(localRequest(http.MethodGet, "/api/launcher/state", nil)))
	assert.Equal(t, true, m["stopOffered"], "the folder page offers it before any folder is open")
	rec := f.do(localRequest(http.MethodPost, "/api/launcher/stop", map[string]any{}))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	assert.Equal(t, int32(1), quits.Load())
}

func TestTrayQuitAndStopShareOneStopPath(t *testing.T) {
	var quits atomic.Int32
	server, err := NewServer(Config{
		Open:   func(string) (Instance, error) { return nil, nil },
		Recent: NewRecentFolders(filepath.Join(t.TempDir(), "launcher.json")),
		Quit:   func() { quits.Add(1) },
	})
	require.NoError(t, err)
	tray, err := NewTray(TrayConfig{Server: server})
	require.NoError(t, err)
	tray.click(trayLineQuit)
	assert.Equal(t, int32(1), quits.Load(), "the tray's Quit is the server's stop")
}
