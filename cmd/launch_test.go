package cmd

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/spf13/cobra"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/launcher"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// stubLaunchRunner replaces launch mode for the test, counting the runs.
func stubLaunchRunner(t *testing.T) *int {
	t.Helper()
	runs := 0
	previous := launchRunner
	launchRunner = func(*cobra.Command) error { runs++; return nil }
	t.Cleanup(func() { launchRunner = previous })
	return &runs
}

// executeRoot runs the root command with args (never the test binary's own
// flags), its output discarded. pflag keeps a flag's value between two runs
// of one command, so those given by an earlier run are cleared first.
func executeRoot(t *testing.T, args ...string) error {
	t.Helper()
	clearFlags := func() {
		for _, name := range []string{"help", noUpdateCheckFlag} {
			if f := rootCmd.Flags().Lookup(name); f != nil {
				require.NoError(t, f.Value.Set("false"))
				f.Changed = false
			}
		}
	}
	clearFlags()
	rootCmd.SetOut(io.Discard)
	rootCmd.SetErr(io.Discard)
	rootCmd.SetArgs(append([]string{}, args...))
	t.Cleanup(func() {
		clearFlags()
		rootCmd.SetOut(nil)
		rootCmd.SetErr(nil)
		rootCmd.SetArgs(nil)
	})
	return rootCmd.Execute()
}

func TestRoot_BareRunStartsLaunchMode(t *testing.T) {
	runs := stubLaunchRunner(t)
	require.NoError(t, executeRoot(t))
	assert.Equal(t, 1, *runs)
}

func TestRoot_HelpAndCommandsDoNotLaunch(t *testing.T) {
	runs := stubLaunchRunner(t)
	require.NoError(t, executeRoot(t, "--help"))
	require.NoError(t, executeRoot(t, "-h"))
	require.NoError(t, executeRoot(t, "version"))
	assert.Equal(t, 0, *runs)
}

func TestRoot_UnknownWordIsAnErrorWithItsSuggestion(t *testing.T) {
	runs := stubLaunchRunner(t)
	err := executeRoot(t, "mobile-ap")
	require.Error(t, err)
	assert.Contains(t, err.Error(), `unknown command "mobile-ap" for "bracket-creator"`)
	assert.Contains(t, err.Error(), "Did you mean this?\n\tmobile-app\n")
	assert.Equal(t, 0, *runs)

	err = executeRoot(t, "zzz")
	require.Error(t, err)
	assert.Equal(t, `unknown command "zzz" for "bracket-creator"`, err.Error())
	assert.Equal(t, 0, *runs)
}

func TestRoot_VersionFlagStaysUnknown(t *testing.T) {
	runs := stubLaunchRunner(t)
	err := executeRoot(t, "--version")
	require.Error(t, err)
	assert.Contains(t, err.Error(), "unknown flag: --version")
	assert.Equal(t, 0, *runs)
}

// TestRoot_NoUpdateCheckReachesTheLaunch runs the root command as a person
// does and reads the launch it would run.
func TestRoot_NoUpdateCheckReachesTheLaunch(t *testing.T) {
	var got *launch
	previous := launchRunner
	launchRunner = func(cmd *cobra.Command) (err error) { got, err = newLaunch(cmd); return err }
	t.Cleanup(func() { launchRunner = previous })

	require.NoError(t, executeRoot(t))
	assert.False(t, got.noUpdateCheck, "the check is on unless switched off")
	require.NoError(t, executeRoot(t, "--no-update-check"))
	assert.True(t, got.noUpdateCheck)

	err := executeRoot(t, "version", "--no-update-check")
	require.ErrorContains(t, err, "unknown flag: --no-update-check", "only the commands that check take the option")
}

// TestRoot_MousetrapIsOff pins the setting that lets a Windows double-click
// start the app: cobra would otherwise print "This is a command line tool"
// and exit.
func TestRoot_MousetrapIsOff(t *testing.T) {
	assert.Empty(t, cobra.MousetrapHelpText)
}

// TestPrepareConsole_ReturnsInATestRun pins that a run with no console of its
// own (a test) is neither restarted nor ended; the restart's choices are
// pinned by the prepareConsoleOn tests in console_test.go.
func TestPrepareConsole_ReturnsInATestRun(t *testing.T) {
	assert.NotPanics(t, PrepareConsole)
}

// fakeStarter records the system commands a launch starts.
type fakeStarter struct {
	mu      sync.Mutex
	started [][]string
	opened  chan string
	err     error
}

func newFakeStarter() *fakeStarter { return &fakeStarter{opened: make(chan string, 8)} }

func (f *fakeStarter) Start(name string, args ...string) error {
	f.mu.Lock()
	f.started = append(f.started, append([]string{name}, args...))
	f.mu.Unlock()
	if f.err != nil {
		return f.err
	}
	f.opened <- args[len(args)-1]
	return nil
}

func (f *fakeStarter) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.started)
}

// fakeDialogs is a folder window that is never used and an error box that
// records what it showed.
type fakeDialogs struct {
	mu     sync.Mutex
	errors []string
}

func (*fakeDialogs) Available() bool { return true }
func (*fakeDialogs) PickFolder(context.Context, string, string) (string, error) {
	return "", nil
}
func (d *fakeDialogs) ShowError(title, text string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.errors = append(d.errors, title+": "+text)
	return nil
}

// fakeTrayHost is a tray that cannot show an icon (unless shows is set, for
// the words alone): the tray then waits for the launch to end. It records
// whether it was asked at all.
type fakeTrayHost struct {
	mu    sync.Mutex
	asked bool
	shows bool
}

func (h *fakeTrayHost) Available() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.asked = true
	return h.shows
}
func (*fakeTrayHost) Run([]byte, []byte, string, []int, func(), func(int)) {}
func (*fakeTrayHost) Set(int, string, bool, bool)                          {}
func (*fakeTrayHost) Quit()                                                {}

func (h *fakeTrayHost) wasAsked() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.asked
}

// syncBuffer is the terminal, written by the launch's goroutines.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// testLaunch is a launch whose computer is fakes: a macOS desktop session,
// a port on 127.0.0.1 chosen by the system, no real browser or tray.
type testLaunch struct {
	l       *launch
	env     map[string]string
	out     *syncBuffer
	starter *fakeStarter
	dialogs *fakeDialogs
	tray    *fakeTrayHost
	signals chan chan<- os.Signal
	stops   atomic.Int32 // calls of stopNotify
	first   int
	choice  func() (launcher.PortChoice, error)
	opened  []appOptions
	openMu  sync.Mutex
	dir     string
}

func newTestLaunch(t *testing.T) *testLaunch {
	t.Helper()
	tl := &testLaunch{
		env:     map[string]string{},
		out:     &syncBuffer{},
		starter: newFakeStarter(),
		dialogs: &fakeDialogs{},
		tray:    &fakeTrayHost{},
		signals: make(chan chan<- os.Signal, 1),
		dir:     t.TempDir(),
	}
	tl.choice = func() (launcher.PortChoice, error) {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			return launcher.PortChoice{}, err
		}
		return launcher.PortChoice{Listener: ln, Port: ln.Addr().(*net.TCPAddr).Port}, nil
	}
	tl.l = &launch{
		goos:       "darwin",
		getenv:     func(k string) string { return tl.env[k] },
		out:        tl.out,
		logPath:    func() (string, error) { return filepath.Join(tl.dir, "cache", launcher.LaunchLogName), nil },
		recentPath: func() (string, error) { return filepath.Join(tl.dir, "config", launcher.RecentFileName), nil },
		findPort: func(_ context.Context, first int) (launcher.PortChoice, error) {
			tl.first = first
			return tl.choice()
		},
		starter:    tl.starter,
		tray:       tl.tray,
		dialogs:    tl.dialogs,
		suggest:    launcher.SuggestEnv{HomeDir: func() (string, error) { return tl.dir, nil }, Now: time.Now},
		homeDir:    func() (string, error) { return tl.dir, nil },
		hallURLs:   func(port int) []string { return []string{"http://192.0.2.10:" + strconv.Itoa(port)} },
		notify:     func(c chan<- os.Signal) { tl.signals <- c },
		stopNotify: func(chan<- os.Signal) { tl.stops.Add(1) },
		readEnv:    func() (serverEnv, error) { return serverEnv{maxSSEClients: 10}, nil },
		// The app's own limit: a connection a client opened and never used
		// holds the server's stop for just over 5 s (net/http's closeIdleConns).
		shutdownFor: httpShutdownTimeout,
	}
	tl.l.openFolder = func(folder string, opts appOptions) (*appInstance, error) {
		tl.openMu.Lock()
		tl.opened = append(tl.opened, opts)
		tl.openMu.Unlock()
		return openApp(folder, opts)
	}
	return tl
}

// start runs the launch in the background and answers its result channel.
func (tl *testLaunch) start() <-chan error {
	done := make(chan error, 1)
	go func() { done <- tl.l.run(context.Background()) }()
	return done
}

// interrupt sends Ctrl+C to a running launch.
func (tl *testLaunch) interrupt(t *testing.T) {
	t.Helper()
	select {
	case c := <-tl.signals:
		c <- syscall.SIGINT
	case <-time.After(5 * time.Second):
		t.Fatal("the launch never listened for Ctrl+C")
	}
}

func waitFor[T any](t *testing.T, ch <-chan T, what string) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
		var zero T
		return zero
	}
}

// launcherRequest sends a folder page request as the page on this computer
// does.
func launcherRequest(t *testing.T, method, url string, body any) *http.Response {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		require.NoError(t, err)
		r = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, url, r)
	require.NoError(t, err)
	req.Header.Set(launcher.LauncherHeader, "1")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	return resp
}

func TestLaunch_ServesOpensTheOrganiserPageAndStopsOnCtrlC(t *testing.T) {
	tl := newTestLaunch(t)
	done := tl.start()

	url := waitFor(t, tl.starter.opened, "the browser to open")
	require.True(t, strings.HasSuffix(url, "/admin"), url)
	port := strings.TrimSuffix(strings.TrimPrefix(url, "http://localhost:"), "/admin")
	base := "http://127.0.0.1:" + port

	// Before a folder is open the launcher answers auth-config itself.
	resp, err := http.Get(base + "/api/auth-config")
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	assert.Equal(t, http.StatusOK, resp.StatusCode)

	// Opening a folder from the folder page opens it in launch mode, on the
	// launch's port and listen address.
	folder := filepath.Join(tl.dir, "tournament")
	resp = launcherRequest(t, http.MethodPost, base+"/api/launcher/open", map[string]any{"path": folder, "create": true})
	require.NoError(t, resp.Body.Close())
	require.Equal(t, http.StatusOK, resp.StatusCode)
	tl.openMu.Lock()
	require.Len(t, tl.opened, 1)
	opts := tl.opened[0].router
	sseCap := tl.opened[0].env.maxSSEClients
	tl.openMu.Unlock()
	assert.True(t, opts.Launch)
	assert.Equal(t, folder, opts.OpenFolder)
	assert.Equal(t, port, strconv.Itoa(opts.Port))
	assert.Equal(t, "127.0.0.1", opts.ListenAddress)
	assert.Equal(t, 10, sseCap, "the environment read once reaches every folder")

	tl.interrupt(t)
	require.NoError(t, waitFor(t, done, "the launch to stop"))
	assert.Equal(t, int32(2), tl.stops.Load(), "Ctrl+C stops listening for signals at once, so a second one ends the program; the return stops it again")

	// The folder was closed: its lock is free again.
	app, err := openApp(folder, appOptions{})
	require.NoError(t, err)
	require.NoError(t, app.Close(context.Background()))

	out := tl.out.String()
	assert.Contains(t, out, launchStartingLine)
	assert.Contains(t, out, "Organiser page on this computer: http://localhost:"+port+"/admin")
	assert.Contains(t, out, "Courts and screens on the hall network: http://192.0.2.10:"+port)
	assert.Contains(t, out, launchStopLineBare, "the test's tray shows no icon, so Quit is not named")
	assert.NotContains(t, out, launchStopLine)
	assert.Contains(t, out, "Bracket Creator has stopped.")
	assert.NotContains(t, out, launchLockedLine)
	assert.Less(t, strings.Index(out, launchStartingLine), strings.Index(out, "Organiser page"))
	assert.True(t, tl.tray.wasAsked(), "the tray is shown in a desktop session")

	// The launch log has the same lines.
	logged, err := os.ReadFile(filepath.Join(tl.dir, "cache", launcher.LaunchLogName))
	require.NoError(t, err)
	assert.Contains(t, string(logged), launchStartingLine)
	assert.Contains(t, string(logged), "Bracket Creator has stopped.")
}

// TestLaunch_SetsReleaseModeBeforeTheFirstEngine pins that run switches gin to
// release mode at the very start (observed at openLog, before any engine is
// built), so a terminal launch never prints gin's debug-mode warning.
func TestLaunch_SetsReleaseModeBeforeTheFirstEngine(t *testing.T) {
	gin.SetMode(gin.DebugMode)
	t.Cleanup(func() { gin.SetMode(gin.TestMode) })
	tl := newTestLaunch(t)
	origLogPath := tl.l.logPath
	var (
		once          sync.Once
		modeAtOpenLog string
	)
	tl.l.logPath = func() (string, error) {
		once.Do(func() { modeAtOpenLog = gin.Mode() })
		return origLogPath()
	}
	done := tl.start()
	waitFor(t, tl.starter.opened, "the browser to open")
	tl.interrupt(t)
	require.NoError(t, waitFor(t, done, "the launch to end"))
	assert.Equal(t, gin.ReleaseMode, modeAtOpenLog)
}

// TestLaunch_StopButtonStopsALaunchWithNoTrayIcon: where no tray icon shows
// (the test's tray cannot draw one), the folder page is told to offer the
// Stop button, and the button stops the launch as Ctrl+C and the tray's Quit
// do: the server stops and the folder closes.
func TestLaunch_StopButtonStopsALaunchWithNoTrayIcon(t *testing.T) {
	tl := newTestLaunch(t)
	done := tl.start()
	url := waitFor(t, tl.starter.opened, "the browser to open")
	port := strings.TrimSuffix(strings.TrimPrefix(url, "http://localhost:"), "/admin")
	base := "http://127.0.0.1:" + port

	resp := launcherRequest(t, http.MethodGet, base+"/api/launcher/state", nil)
	var st map[string]any
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&st))
	require.NoError(t, resp.Body.Close())
	assert.Equal(t, true, st["stopOffered"], "no tray icon shows, so the page offers Stop")

	resp = launcherRequest(t, http.MethodPost, base+"/api/launcher/stop", map[string]any{"running": 0})
	require.NoError(t, resp.Body.Close())
	require.Equal(t, http.StatusOK, resp.StatusCode)
	require.NoError(t, waitFor(t, done, "the launch to stop"))
	assert.Contains(t, tl.out.String(), "Bracket Creator has stopped.")
}

func TestStopLine_NamesTheIconsQuitOnlyWhenTheIconShows(t *testing.T) {
	assert.Equal(t, launchStopLine, stopLine(&fakeTrayHost{shows: true}))
	assert.Equal(t, launchStopLineBare, stopLine(&fakeTrayHost{}), "a build or session that cannot draw the icon")
	assert.Equal(t, launchStopLineBare, stopLine(nil), "a session with no display has no tray host")
}

type failingWriter struct{}

func (failingWriter) Write([]byte) (int, error) { return 0, errors.New("no console") }

func TestEveryWriter_AFailingWriterDoesNotKeepTheLineFromTheOthers(t *testing.T) {
	var kept bytes.Buffer
	n, err := everyWriter{failingWriter{}, &kept}.Write([]byte("a line\n"))
	assert.Equal(t, "a line\n", kept.String(), "the launch log still gets the line when stderr cannot be written")
	assert.Equal(t, len("a line\n"), n)
	assert.EqualError(t, err, "no console")
}

func TestLaunch_GoesToTheBracketCreatorAlreadyRunning(t *testing.T) {
	tl := newTestLaunch(t)
	tl.choice = func() (launcher.PortChoice, error) {
		return launcher.PortChoice{RunningURL: "http://localhost:8081/admin"}, nil
	}
	require.NoError(t, waitFor(t, tl.start(), "the launch to end"))
	assert.Equal(t, "http://localhost:8081/admin", waitFor(t, tl.starter.opened, "the browser to open"))
	assert.Contains(t, tl.out.String(), "Bracket Creator is already running on this computer: http://localhost:8081/admin")
	assert.False(t, tl.tray.wasAsked())
	assert.Empty(t, tl.signals, "no server, so nothing waits for Ctrl+C")
}

func TestLaunch_NoFreePortIsAnErrorShownInABox(t *testing.T) {
	tl := newTestLaunch(t)
	noPort := &launcher.NoFreePortError{First: 8080, Last: 8099}
	tl.choice = func() (launcher.PortChoice, error) { return launcher.PortChoice{}, noPort }
	err := waitFor(t, tl.start(), "the launch to end")
	require.ErrorIs(t, err, noPort)
	require.Len(t, tl.dialogs.errors, 1)
	assert.Equal(t, launchNoPortTitle+": "+noPort.Error(), tl.dialogs.errors[0])
	assert.Equal(t, 0, tl.starter.count())

	logged, readErr := os.ReadFile(filepath.Join(tl.dir, "cache", launcher.LaunchLogName))
	require.NoError(t, readErr)
	assert.Contains(t, string(logged), noPort.Error())
}

func TestLaunch_WithNoDisplayOpensNothingAndSaysWhere(t *testing.T) {
	tl := newTestLaunch(t)
	tl.env["SSH_CONNECTION"] = "192.0.2.1 22 192.0.2.2 22"
	done := tl.start()
	tl.interrupt(t)
	require.NoError(t, waitFor(t, done, "the launch to stop"))
	assert.Equal(t, 0, tl.starter.count(), "no browser on a session with no display")
	assert.False(t, tl.tray.wasAsked(), "no tray on a session with no display")
	assert.Contains(t, tl.out.String(), "No browser was opened: this is an SSH session")
	assert.Contains(t, tl.out.String(), launchStopLineBare)
	assert.NotContains(t, tl.out.String(), launchStopLine)

	tl = newTestLaunch(t)
	tl.env["SSH_TTY"] = "/dev/ttys001"
	noPort := &launcher.NoFreePortError{First: 8080, Last: 8099}
	tl.choice = func() (launcher.PortChoice, error) { return launcher.PortChoice{}, noPort }
	require.ErrorIs(t, waitFor(t, tl.start(), "the launch to end"), noPort)
	assert.Empty(t, tl.dialogs.errors, "no error box on a session with no display")
}

func TestLaunch_BrowserThatCannotOpenIsNamedNotFatal(t *testing.T) {
	tl := newTestLaunch(t)
	tl.starter.err = errors.New("no browser here")
	done := tl.start()
	tl.interrupt(t)
	require.NoError(t, waitFor(t, done, "the launch to stop"))
	assert.Contains(t, tl.out.String(), "The browser could not be opened")
}

func TestLaunch_LockedModeIsNamedAndIgnored(t *testing.T) {
	for _, tc := range []struct {
		name string
		env  map[string]string
		want bool
	}{
		{"nothing set", map[string]string{}, false},
		{"hash set", map[string]string{"TOURNAMENT_PASSWORD_HASH": "$2a$10$x"}, true},
		{"lock true", map[string]string{"LOCK_PASSWORD": "true"}, true},
		{"lock unreadable", map[string]string{"LOCK_PASSWORD": "yes"}, true},
		{"lock false", map[string]string{"LOCK_PASSWORD": "false"}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tl := newTestLaunch(t)
			tl.env = tc.env
			assert.Equal(t, tc.want, tl.l.lockedModeAsked())
		})
	}

	tl := newTestLaunch(t)
	tl.env["TOURNAMENT_PASSWORD_HASH"] = "$2a$10$x"
	done := tl.start()
	url := waitFor(t, tl.starter.opened, "the browser to open")
	base := "http://127.0.0.1:" + strings.TrimSuffix(strings.TrimPrefix(url, "http://localhost:"), "/admin")
	// The folder page is told, for a double-click with no terminal.
	resp := launcherRequest(t, http.MethodGet, base+"/api/launcher/state", nil)
	var st struct {
		LockedModeIgnored bool `json:"lockedModeIgnored"`
	}
	require.NoError(t, json.NewDecoder(resp.Body).Decode(&st))
	require.NoError(t, resp.Body.Close())
	assert.True(t, st.LockedModeIgnored)
	tl.interrupt(t)
	require.NoError(t, waitFor(t, done, "the launch to stop"))
	assert.Contains(t, tl.out.String(), launchLockedLine)
}

func TestLaunch_PortSetsTheFirstPortTried(t *testing.T) {
	for _, tc := range []struct {
		port  string
		first int
		note  bool
	}{
		{"", launcher.DefaultFirstPort, false},
		{"9000", 9000, false},
		{" 8085 ", 8085, false},
		{"abc", launcher.DefaultFirstPort, true},
		{"0", launcher.DefaultFirstPort, true},
		{"70000", launcher.DefaultFirstPort, true},
	} {
		t.Run(tc.port, func(t *testing.T) {
			tl := newTestLaunch(t)
			tl.env["PORT"] = tc.port
			assert.Equal(t, tc.first, tl.l.firstPort())
			assert.Equal(t, tc.note, strings.Contains(tl.out.String(), "is not a port number"))
		})
	}
}

func TestLaunch_BadServerEnvironmentStopsBeforeAnyPort(t *testing.T) {
	tl := newTestLaunch(t)
	tl.l.readEnv = func() (serverEnv, error) { return serverEnv{}, errors.New("bad TRUSTED_PROXIES") }
	err := waitFor(t, tl.start(), "the launch to end")
	require.EqualError(t, err, "bad TRUSTED_PROXIES")
	assert.Zero(t, tl.first, "no port was looked for")
}

func TestLaunch_ABadUpdateSettingStopsBeforeAnyPort(t *testing.T) {
	for name, value := range map[string]string{
		NoUpdateCheckEnv:  "yes",
		UpdateCheckURLEnv: "http://192.0.2.1:8080",
	} {
		t.Run(name, func(t *testing.T) {
			tl := newTestLaunch(t)
			tl.env[name] = value
			require.ErrorContains(t, waitFor(t, tl.start(), "the launch to end"), name)
			assert.Zero(t, tl.first, "no port was looked for")
		})
	}
}

// openClaimedFolder opens a tournament with the admin password "men" from the
// folder page of the launch at base.
func (tl *testLaunch) openClaimedFolder(t *testing.T, base string) {
	t.Helper()
	folder := filepath.Join(tl.dir, "tournament")
	store, err := state.NewStore(folder)
	require.NoError(t, err)
	require.NoError(t, store.SaveTournament(&state.Tournament{Name: "Spring Taikai", Password: "men"}))
	require.NoError(t, store.Close())
	resp := launcherRequest(t, http.MethodPost, base+"/api/launcher/open", map[string]any{"path": folder})
	require.NoError(t, resp.Body.Close())
	require.Equal(t, http.StatusOK, resp.StatusCode)
}

// recent is this launch's remembered folders, as the next launch reads them.
func (tl *testLaunch) recent(t *testing.T) *launcher.RecentFolders {
	t.Helper()
	file, err := tl.l.recentPath()
	require.NoError(t, err)
	return launcher.NewRecentFolders(file)
}

func TestLaunch_UpdateCheck(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setUp func(*testing.T, *testLaunch)
		asks  bool
	}{
		{"on by default", func(*testing.T, *testLaunch) {}, true},
		{"the variable says no to switching it off", func(_ *testing.T, tl *testLaunch) { tl.env[NoUpdateCheckEnv] = "false" }, true},
		{"off by the option", func(_ *testing.T, tl *testLaunch) { tl.l.noUpdateCheck = true }, false},
		{"off by the variable", func(_ *testing.T, tl *testLaunch) { tl.env[NoUpdateCheckEnv] = "1" }, false},
		{"off in the tray on an earlier launch", func(t *testing.T, tl *testLaunch) {
			require.NoError(t, tl.recent(t).SetUpdateCheckOff(true))
		}, false},
		{"what was remembered cannot be read", func(t *testing.T, tl *testLaunch) {
			file, err := tl.l.recentPath()
			require.NoError(t, err)
			require.NoError(t, os.MkdirAll(filepath.Dir(file), 0o700))
			require.NoError(t, os.WriteFile(file, []byte("{"), 0o600))
		}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			releases := fakeReleases(t)
			tl := newTestLaunch(t)
			tl.env[UpdateCheckURLEnv] = releases.url
			tc.setUp(t, tl)
			done := tl.start()
			url := waitFor(t, tl.starter.opened, "the browser to open")
			base := "http://127.0.0.1:" + strings.TrimSuffix(strings.TrimPrefix(url, "http://localhost:"), "/admin")
			tl.openClaimedFolder(t, base)
			if tc.asks {
				requireUpdateStatus(t, base, "men", saysNewer, "the open folder tells of v2.8.1")
			} else {
				requireUpdateStatus(t, base, "men", saysOff, "the open folder says the check is off")
				releases.requireNothingAsked(t)
			}
			tl.interrupt(t)
			require.NoError(t, waitFor(t, done, "the launch to stop"))
		})
	}
}

// clickingTray is a tray whose icon shows and whose menu a test clicks.
type clickingTray struct {
	mu     sync.Mutex
	titles map[int]string
	click  chan func(int)
	quit   chan struct{}
	once   sync.Once
}

func (*clickingTray) Available() bool { return true }
func (h *clickingTray) Run(_, _ []byte, _ string, _ []int, ready func(), clicked func(int)) {
	ready()
	h.click <- clicked
	<-h.quit
}
func (h *clickingTray) Set(i int, title string, _, _ bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.titles[i] = title
}
func (h *clickingTray) Quit() { h.once.Do(func() { close(h.quit) }) }

// entry waits for the menu to show title and answers its index.
func (h *clickingTray) entry(t *testing.T, title string) (index int) {
	t.Helper()
	require.Eventually(t, func() bool {
		h.mu.Lock()
		defer h.mu.Unlock()
		for i, shown := range h.titles {
			if shown == title {
				index = i
				return true
			}
		}
		return false
	}, 10*time.Second, 10*time.Millisecond, "the tray menu to show %q", title)
	return index
}

func newClickingTray() *clickingTray {
	return &clickingTray{titles: map[int]string{}, click: make(chan func(int), 1), quit: make(chan struct{})}
}

// TestLaunch_TheTraySwitchesTheUpdateCheck: the tray's entry switches the same
// checker the open folders read, and the next launch remembers it.
func TestLaunch_TheTraySwitchesTheUpdateCheck(t *testing.T) {
	releases := fakeReleases(t)
	tl := newTestLaunch(t)
	tl.env[UpdateCheckURLEnv] = releases.url
	require.NoError(t, tl.recent(t).SetUpdateCheckOff(true))
	tray := newClickingTray()
	tl.l.tray = tray
	done := tl.start()
	click := waitFor(t, tray.click, "the tray")

	entry := tray.entry(t, "Check for updates: Off")
	releases.requireNothingAsked(t)
	click(entry)
	tray.entry(t, "Check for updates: On")
	require.Eventually(t, func() bool { return releases.asked.Load() > 0 }, 10*time.Second, 10*time.Millisecond, "switched on, it asks")
	off, err := tl.recent(t).UpdateCheckOff()
	require.NoError(t, err)
	assert.False(t, off, "the next launch starts with the check on")

	tl.interrupt(t)
	require.NoError(t, waitFor(t, done, "the launch to stop"))
}

func TestLaunch_AStartOptionLocksTheTraysSwitch(t *testing.T) {
	releases := fakeReleases(t)
	tl := newTestLaunch(t)
	tl.env[UpdateCheckURLEnv] = releases.url
	tl.l.noUpdateCheck = true
	tray := newClickingTray()
	tl.l.tray = tray
	done := tl.start()
	click := waitFor(t, tray.click, "the tray")

	click(tray.entry(t, "Check for updates: Off (start option)"))
	releases.requireNothingAsked(t)

	tl.interrupt(t)
	require.NoError(t, waitFor(t, done, "the launch to stop"))
}

func TestLaunch_NoRememberedFolderFileClosesTheListener(t *testing.T) {
	tl := newTestLaunch(t)
	var ln net.Listener
	tl.choice = func() (launcher.PortChoice, error) {
		var err error
		ln, err = net.Listen("tcp", "127.0.0.1:0")
		return launcher.PortChoice{Listener: ln, Port: ln.Addr().(*net.TCPAddr).Port}, err
	}
	tl.l.recentPath = func() (string, error) { return "", errors.New("no config folder") }
	err := waitFor(t, tl.start(), "the launch to end")
	require.ErrorContains(t, err, "no config folder")
	_, acceptErr := ln.Accept()
	assert.ErrorIs(t, acceptErr, net.ErrClosed)
}

func TestLaunch_UnopenableLogStillRuns(t *testing.T) {
	tl := newTestLaunch(t)
	tl.l.logPath = func() (string, error) { return "", errors.New("no cache folder") }
	done := tl.start()
	tl.interrupt(t)
	require.NoError(t, waitFor(t, done, "the launch to stop"))
	assert.Contains(t, tl.out.String(), "Bracket Creator has stopped.")
}

func TestAppInstance_AsTheLauncherSeesIt(t *testing.T) {
	folder := t.TempDir()
	app, err := openApp(folder, appOptions{})
	require.NoError(t, err)
	t.Cleanup(func() { assert.NoError(t, app.Close(context.Background())) })

	holds, err := app.HoldsTournament()
	require.NoError(t, err)
	assert.False(t, holds)
	ok, err := app.CheckPassword("")
	require.NoError(t, err)
	assert.False(t, ok, "an empty folder has no password to match")

	require.NoError(t, app.store.SaveTournament(&state.Tournament{Name: "Spring Taikai"}))
	holds, err = app.HoldsTournament()
	require.NoError(t, err)
	assert.False(t, holds, "a tournament nobody has set a password for has none to ask")

	require.NoError(t, app.store.SaveTournament(&state.Tournament{Name: "Spring Taikai", Password: "kote"}))
	holds, err = app.HoldsTournament()
	require.NoError(t, err)
	assert.True(t, holds)
	ok, err = app.CheckPassword("kote")
	require.NoError(t, err)
	assert.True(t, ok)
	ok, err = app.CheckPassword("men")
	require.NoError(t, err)
	assert.False(t, ok)

	source := launchMatches(app)
	require.NotNil(t, source)
	name, err := source.TournamentName()
	require.NoError(t, err)
	assert.Equal(t, "Spring Taikai", name)
	assert.Nil(t, launchMatches(nil))
}

func TestHallURLs_CarryThePortAndNoLoopback(t *testing.T) {
	for _, u := range hallURLs(8123) {
		assert.True(t, strings.HasPrefix(u, "http://"), u)
		assert.True(t, strings.HasSuffix(u, ":8123"), u)
		assert.NotContains(t, u, "127.0.0.1")
	}
}
