package launcher

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/launcher/desktop"
	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// The system's tray is the launcher's TrayHost on every build (the systray
// one, or the stub of a macOS build without cgo).
var _ TrayHost = (*desktop.Tray)(nil)

func TestTrayMenuStates(t *testing.T) {
	folder := filepath.Join(t.TempDir(), "Spring")
	titles := func(m [trayLineCount]trayLine) []string {
		var out []string
		for _, l := range m {
			if l.visible {
				out = append(out, l.title)
			}
		}
		return out
	}

	t.Run("a tournament is open", func(t *testing.T) {
		m := trayMenu(trayState{folder: folder, tournament: "Spring Taikai", courts: "http://192.168.1.23:8080/"})
		assert.Equal(t, []string{
			"Spring Taikai is open",
			"Courts: http://192.168.1.23:8080/",
			"Open organiser page",
			"Show court address (QR)",
			"Open tournament folder",
			"Quit Bracket Creator",
		}, titles(m))
		assert.False(t, m[trayLineTournament].enabled, "the status lines are greyed")
		assert.False(t, m[trayLineCourts].enabled, "the status lines are greyed")
		for _, i := range []int{trayLineOrganiser, trayLineCourtAddress, trayLineFolder, trayLineQuit} {
			assert.True(t, m[i].enabled, "entry %d", i)
		}
	})

	t.Run("while matches are running", func(t *testing.T) {
		m := trayMenu(trayState{folder: folder, tournament: "Spring Taikai", courts: "http://192.168.1.23:8080/", running: 2})
		assert.Equal(t, "Quit (2 matches running: courts disconnect)", m[trayLineQuit].title)
		assert.True(t, m[trayLineQuit].enabled, "Quit still quits, warned")
		m = trayMenu(trayState{folder: folder, tournament: "Spring Taikai", running: 1})
		assert.Equal(t, "Quit (1 match running: courts disconnect)", m[trayLineQuit].title)
	})

	t.Run("before a folder is picked", func(t *testing.T) {
		m := trayMenu(trayState{courts: "http://192.168.1.23:8080/"})
		assert.Equal(t, []string{
			"No tournament open yet",
			"Open organiser page",
			"Show court address (QR)",
			"Open tournament folder",
			"Quit Bracket Creator",
		}, titles(m))
		assert.True(t, m[trayLineOrganiser].enabled, "the organiser page is the folder page then")
		assert.False(t, m[trayLineCourtAddress].enabled)
		assert.False(t, m[trayLineFolder].enabled)
	})

	t.Run("a folder with no tournament yet", func(t *testing.T) {
		m := trayMenu(trayState{folder: folder})
		assert.Equal(t, "Spring is open", m[trayLineTournament].title)
		assert.False(t, m[trayLineCourts].visible, "no address to show")
		assert.True(t, m[trayLineCourtAddress].enabled)
	})
}

func TestUpdatesLine(t *testing.T) {
	assert.Equal(t, trayLine{title: "Check for updates: On", enabled: true, visible: true}, updatesLine(&fakeUpdates{on: true}))
	assert.Equal(t, trayLine{title: "Check for updates: Off", enabled: true, visible: true}, updatesLine(&fakeUpdates{}))
	assert.Equal(t, trayLine{title: "Check for updates: Off (start option)", visible: true}, updatesLine(&fakeUpdates{locked: true}), "greyed")
	assert.False(t, updatesLine(nil).visible, "no update check, no entry")

	// The entry is the same whether a folder is open or not.
	line := updatesLine(&fakeUpdates{on: true})
	assert.Equal(t, line, trayMenu(trayState{updates: line})[trayLineUpdates])
	assert.Equal(t, line, trayMenu(trayState{folder: "Spring", running: 2, updates: line})[trayLineUpdates])
}

func TestTrayIconsPerSystem(t *testing.T) {
	icons := resources.TrayIcons{ICO: []byte("ico"), PNG: []byte("png"), Template: []byte("tpl")}
	icon, tpl := trayIcons("windows", icons)
	assert.Equal(t, []byte("ico"), icon)
	assert.Nil(t, tpl)
	icon, tpl = trayIcons("darwin", icons)
	assert.Equal(t, []byte("png"), icon)
	assert.Equal(t, []byte("tpl"), tpl)
	icon, tpl = trayIcons("linux", icons)
	assert.Equal(t, []byte("png"), icon)
	assert.Nil(t, tpl)
}

// fakeFolderStore is a store with fixed contents.
type fakeFolderStore struct {
	mu         sync.Mutex
	tournament *state.Tournament
	tErr       error
	comps      []string
	listErr    error
	pools      map[string][]state.MatchResult
	poolErr    error
	brackets   map[string]*state.Bracket
	bracketErr error
}

func (f *fakeFolderStore) LoadTournament() (*state.Tournament, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.tournament, f.tErr
}
func (f *fakeFolderStore) ListCompetitions() ([]string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.comps, f.listErr
}
func (f *fakeFolderStore) LoadPoolMatches(id string) ([]state.MatchResult, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.pools[id], f.poolErr
}
func (f *fakeFolderStore) LoadBracket(id string) (*state.Bracket, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.brackets[id], f.bracketErr
}

func TestFolderSourceCountsRunningMatches(t *testing.T) {
	running := state.MatchStatusRunning
	store := &fakeFolderStore{
		tournament: &state.Tournament{Name: "Spring Taikai"},
		comps:      []string{"mens", "teams", "kids"},
		pools: map[string][]state.MatchResult{
			"mens": {{Status: running}, {Status: state.MatchStatusScheduled}, {Status: running}},
			"kids": {{Status: state.MatchStatusCompleted}},
		},
		brackets: map[string]*state.Bracket{
			"teams": {
				Rounds:          [][]state.BracketMatch{{{Status: running}, {Status: state.MatchStatusScheduled}}, {{Status: running}}},
				ThirdPlaceMatch: &state.BracketMatch{Status: running},
			},
		},
	}
	src := NewFolderSource(store, mobileapp.NewHubWithLimits(0, 0))
	n, err := src.RunningMatches()
	require.NoError(t, err)
	assert.Equal(t, 5, n, "two pool matches, two knockout matches and the 3rd-place match")
	name, err := src.TournamentName()
	require.NoError(t, err)
	assert.Equal(t, "Spring Taikai", name)

	store.tournament = nil
	name, err = src.TournamentName()
	require.NoError(t, err)
	assert.Empty(t, name, "a folder with no tournament yet")

	boom := errors.New("boom")
	store.tErr = boom
	_, err = src.TournamentName()
	assert.ErrorIs(t, err, boom)
	store.listErr = boom
	_, err = src.RunningMatches()
	assert.ErrorIs(t, err, boom)
}

// perCompetitionErrStore fails the loads of one competition only.
type perCompetitionErrStore struct {
	*fakeFolderStore
	bad string
}

func (s perCompetitionErrStore) LoadPoolMatches(id string) ([]state.MatchResult, error) {
	if id == s.bad {
		return nil, errors.New("unreadable")
	}
	return s.fakeFolderStore.LoadPoolMatches(id)
}

func TestFolderSourceCountsTheReadableCompetitionsWhenOneCannotBeRead(t *testing.T) {
	running := state.MatchStatusRunning
	store := perCompetitionErrStore{bad: "broken", fakeFolderStore: &fakeFolderStore{
		comps: []string{"broken", "mens"},
		pools: map[string][]state.MatchResult{"mens": {{Status: running}, {Status: running}}},
	}}
	n, err := NewFolderSource(store, mobileapp.NewHubWithLimits(0, 0)).RunningMatches()
	require.NoError(t, err)
	assert.Equal(t, 2, n, "the unreadable competition does not stop the others being counted")
}

func TestHubListenIsToldAfterEachBroadcast(t *testing.T) {
	hub := mobileapp.NewHubWithLimits(0, 1)
	src := NewFolderSource(&fakeFolderStore{}, hub)
	var got []mobileapp.EventType
	var mu sync.Mutex
	stop := src.Listen(func(e mobileapp.EventType) {
		mu.Lock()
		defer mu.Unlock()
		got = append(got, e)
	})
	// A listener holds no stream: the only stream place is still free.
	ch := hub.Subscribe()
	require.NotNil(t, ch, "a listener is not counted against MaxClients")
	defer hub.Unsubscribe(ch)

	hub.Broadcast(mobileapp.EventMatchUpdated, map[string]string{"competitionId": "mens"})
	hub.Broadcast(mobileapp.EventAnnouncement, map[string]string{})
	stop()
	stop()
	hub.Broadcast(mobileapp.EventMatchUpdated, map[string]string{"competitionId": "mens"})

	mu.Lock()
	defer mu.Unlock()
	assert.Equal(t, []mobileapp.EventType{mobileapp.EventMatchUpdated, mobileapp.EventAnnouncement}, got)
}

func TestHubListenRunsOutsideTheHubLock(t *testing.T) {
	hub := mobileapp.NewHubWithLimits(0, 0)
	done := make(chan struct{})
	stop := hub.Listen(func(mobileapp.EventType) {
		// Subscribing takes the hub's lock: it would deadlock under it.
		ch := hub.Subscribe()
		hub.Unsubscribe(ch)
		close(done)
	})
	defer stop()
	go hub.Broadcast(mobileapp.EventMatchUpdated, map[string]string{"competitionId": "mens"})
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the listener ran under the hub's lock")
	}
}

// fakeTrayHost is the system's tray in these tests: Run calls ready and
// waits for Quit; Set records the menu.
type fakeTrayHost struct {
	unavailable bool

	mu      sync.Mutex
	lines   [trayLineCount]trayLine
	sets    int
	icon    []byte
	tpl     []byte
	groups  []int
	clicked func(int)
	ready   chan struct{}
	quit    chan struct{}
	quits   atomic.Int32
	once    sync.Once
}

func newFakeTrayHost() *fakeTrayHost {
	return &fakeTrayHost{ready: make(chan struct{}), quit: make(chan struct{})}
}

func (h *fakeTrayHost) Available() bool { return !h.unavailable }
func (h *fakeTrayHost) Run(icon, tpl []byte, _ string, groups []int, ready func(), clicked func(int)) {
	h.mu.Lock()
	h.icon, h.tpl, h.groups, h.clicked = icon, tpl, groups, clicked
	h.mu.Unlock()
	ready()
	close(h.ready)
	<-h.quit
}
func (h *fakeTrayHost) Set(i int, title string, enabled, visible bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.lines[i] = trayLine{title: title, enabled: enabled, visible: visible}
	h.sets++
}
func (h *fakeTrayHost) Quit() {
	h.quits.Add(1)
	h.once.Do(func() { close(h.quit) })
}
func (h *fakeTrayHost) line(i int) trayLine {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.lines[i]
}
func (h *fakeTrayHost) click(i int) {
	h.mu.Lock()
	fn := h.clicked
	h.mu.Unlock()
	fn(i)
}

// fakeMatchSource is an open folder's tray view in these tests.
type fakeMatchSource struct {
	mu       sync.Mutex
	name     string
	running  int
	err      error
	counts   int
	at       []time.Time
	listener func(mobileapp.EventType)
	stops    int
}

func (f *fakeMatchSource) TournamentName() (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.name, f.err
}
func (f *fakeMatchSource) RunningMatches() (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.counts++
	f.at = append(f.at, time.Now())
	return f.running, f.err
}
func (f *fakeMatchSource) Listen(fn func(mobileapp.EventType)) func() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.listener = fn
	return func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.stops++
		f.listener = nil
	}
}
func (f *fakeMatchSource) set(name string, running int, err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.name, f.running, f.err = name, running, err
}
func (f *fakeMatchSource) tell(e mobileapp.EventType) {
	f.mu.Lock()
	fn := f.listener
	f.mu.Unlock()
	if fn != nil {
		fn(e)
	}
}
func (f *fakeMatchSource) countsSoFar() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.counts
}
func (f *fakeMatchSource) stopsSoFar() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.stops
}

// fakeUpdates is the launch's update check in these tests.
type fakeUpdates struct {
	mu     sync.Mutex
	on     bool
	locked bool
	sets   int
}

func (u *fakeUpdates) Enabled() bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.on
}
func (u *fakeUpdates) Locked() bool { return u.locked }
func (u *fakeUpdates) SetEnabled(on bool) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.on = on
	u.sets++
}

// trayOpenerCalls records what the tray opened.
type trayOpenerCalls struct {
	mu      sync.Mutex
	urls    []string
	folders []string
	err     error
}

func (o *trayOpenerCalls) OpenURL(u string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.urls = append(o.urls, u)
	return o.err
}
func (o *trayOpenerCalls) OpenFolder(f string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.folders = append(o.folders, f)
	return o.err
}

type trayFixture struct {
	server *Server
	host   *fakeTrayHost
	opener *trayOpenerCalls
	tray   *Tray
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	sourcesMu sync.Mutex
	sources   map[Instance]*fakeMatchSource
}

func newTrayFixture(t *testing.T) *trayFixture {
	t.Helper()
	f := &trayFixture{host: newFakeTrayHost(), opener: &trayOpenerCalls{}, sources: map[Instance]*fakeMatchSource{}}
	f.ctx, f.cancel = context.WithCancel(context.Background())
	server, err := NewServer(Config{
		Open:      func(string) (Instance, error) { return nil, errors.New("not in these tests") },
		Recent:    NewRecentFolders(filepath.Join(t.TempDir(), "launcher.json")),
		Quit:      f.cancel,
		TrayShows: true,
		Matches: func(inst Instance) MatchSource {
			f.sourcesMu.Lock()
			defer f.sourcesMu.Unlock()
			if src, ok := f.sources[inst]; ok {
				return src
			}
			return nil
		},
	})
	require.NoError(t, err)
	f.server = server
	tray, err := NewTray(TrayConfig{
		Host:         f.host,
		Server:       server,
		Opener:       f.opener,
		Port:         8081,
		CourtAddress: func() string { return "http://192.168.1.23:8081/" },
		Icons:        resources.TrayIcons{ICO: []byte("ico"), PNG: []byte("png"), Template: []byte("tpl")},
		GOOS:         "darwin",
	})
	require.NoError(t, err)
	tray.minGap = 20 * time.Millisecond
	tray.folderCheck = 10 * time.Millisecond
	f.tray = tray
	f.done = make(chan struct{})
	t.Cleanup(func() {
		f.cancel()
		<-f.done
	})
	return f
}

// openFolder makes folder the open one, served by a fresh instance whose
// tray view is src (nil for none).
func (f *trayFixture) open(t *testing.T, name string, src *fakeMatchSource) Instance {
	t.Helper()
	inst := &fakeInstance{name: name}
	if src != nil {
		f.sourcesMu.Lock()
		f.sources[inst] = src
		f.sourcesMu.Unlock()
	}
	f.server.current.Store(&openFolder{path: filepath.Join(t.TempDir(), name), inst: inst})
	return inst
}

func (f *trayFixture) start(t *testing.T, ctx context.Context) {
	t.Helper()
	go func() {
		defer close(f.done)
		f.tray.Run(ctx)
	}()
	select {
	case <-f.host.ready:
	case <-time.After(5 * time.Second):
		t.Fatal("the tray never came up")
	}
}

func (f *trayFixture) startRun(t *testing.T) {
	t.Helper()
	f.start(t, f.ctx)
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

func TestNewTrayNeedsItsParts(t *testing.T) {
	newServer := func(quit func()) *Server {
		server, err := NewServer(Config{
			Open:   func(string) (Instance, error) { return nil, nil },
			Recent: NewRecentFolders(filepath.Join(t.TempDir(), "launcher.json")),
			Quit:   quit,
		})
		require.NoError(t, err)
		return server
	}
	server := newServer(func() {})
	_, err := NewTray(TrayConfig{})
	assert.Error(t, err, "no server")
	_, err = NewTray(TrayConfig{Server: newServer(nil)})
	assert.Error(t, err, "no shutdown: the tray's Quit is the server's")
	_, err = NewTray(TrayConfig{Server: server, Host: newFakeTrayHost()})
	assert.Error(t, err, "a tray with no opener")
	_, err = NewTray(TrayConfig{Server: server})
	assert.NoError(t, err, "no display: no host, no opener needed")
}

func TestTrayWithNoDisplayWaitsForTheEnd(t *testing.T) {
	server, err := NewServer(Config{
		Open:   func(string) (Instance, error) { return nil, nil },
		Recent: NewRecentFolders(filepath.Join(t.TempDir(), "launcher.json")),
		Quit:   func() {},
	})
	require.NoError(t, err)
	tray, err := NewTray(TrayConfig{Server: server})
	require.NoError(t, err)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		tray.Run(ctx)
	}()
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not return when the launch ended")
	}
}

func TestTrayUnavailableIsLoggedAndWaits(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(prev)

	f := newTrayFixture(t)
	f.host.unavailable = true
	go func() {
		defer close(f.done)
		f.tray.Run(f.ctx)
	}()
	f.cancel()
	<-f.done
	assert.Equal(t, 1, strings.Count(buf.String(), "no tray icon can show"))
	assert.Contains(t, buf.String(), "Stop Bracket Creator on the organiser page", "the Stop button is named, not Ctrl+C, which a double-click has no terminal for")
	assert.NotContains(t, buf.String(), "Ctrl+C")
	assert.Zero(t, f.host.sets, "nothing is drawn")
}

func TestTrayDrawsTheOpenFolderAndRecountsOnEvents(t *testing.T) {
	f := newTrayFixture(t)
	src := &fakeMatchSource{name: "Spring Taikai"}
	f.open(t, "Spring", src)
	f.startRun(t)

	f.host.mu.Lock()
	assert.Equal(t, []byte("png"), f.host.icon, "the macOS colour picture beside the template")
	assert.Equal(t, []byte("tpl"), f.host.tpl)
	assert.Equal(t, []int{2, 3, 1, 1}, f.host.groups, "status lines, actions, the update check, Quit, separated")
	f.host.mu.Unlock()

	waitFor(t, "the first draw", func() bool { return f.host.line(trayLineQuit).title == "Quit Bracket Creator" })
	assert.Equal(t, "Spring Taikai is open", f.host.line(trayLineTournament).title)
	assert.Equal(t, trayLine{title: "Courts: http://192.168.1.23:8081/", visible: true}, f.host.line(trayLineCourts))

	src.set("Spring Taikai", 2, nil)
	src.tell(mobileapp.EventMatchUpdated)
	waitFor(t, "the recount", func() bool {
		return f.host.line(trayLineQuit).title == "Quit (2 matches running: courts disconnect)"
	})

	// An event that changes nothing the tray shows asks for no recount.
	before := src.countsSoFar()
	src.set("Spring Taikai", 0, nil)
	src.tell(mobileapp.EventAnnouncement)
	src.tell(mobileapp.EventCourtControlUpdated)
	time.Sleep(60 * time.Millisecond)
	assert.Equal(t, before, src.countsSoFar())

	// A read that fails (the folder closing under it) keeps what was read.
	src.set("", 0, errors.New("closed"))
	src.tell(mobileapp.EventMatchUpdated)
	waitFor(t, "the failed recount", func() bool { return src.countsSoFar() > before })
	time.Sleep(20 * time.Millisecond)
	assert.Equal(t, "Spring Taikai is open", f.host.line(trayLineTournament).title)
	assert.Equal(t, "Quit (2 matches running: courts disconnect)", f.host.line(trayLineQuit).title)
}

func TestTrayRecountsAtMostOnceAGap(t *testing.T) {
	f := newTrayFixture(t)
	f.tray.minGap = 300 * time.Millisecond
	src := &fakeMatchSource{name: "Spring Taikai"}
	f.open(t, "Spring", src)
	f.startRun(t)
	waitFor(t, "the first count", func() bool { return src.countsSoFar() == 1 })

	for range 50 {
		src.tell(mobileapp.EventMatchUpdated)
	}
	waitFor(t, "the one recount after the gap", func() bool { return src.countsSoFar() == 2 })
	time.Sleep(2 * f.tray.minGap)
	assert.Equal(t, 2, src.countsSoFar(), "fifty events, one recount")
	src.mu.Lock()
	gap := src.at[1].Sub(src.at[0])
	src.mu.Unlock()
	assert.GreaterOrEqual(t, gap, f.tray.minGap, "no recount inside the gap")
}

func TestTrayFollowsASwapAndAClose(t *testing.T) {
	f := newTrayFixture(t)
	first := &fakeMatchSource{name: "Spring Taikai", running: 3}
	f.open(t, "Spring", first)
	f.startRun(t)
	waitFor(t, "the first folder", func() bool {
		return f.host.line(trayLineQuit).title == "Quit (3 matches running: courts disconnect)"
	})

	second := &fakeMatchSource{name: "Autumn Cup"}
	f.open(t, "Autumn", second)
	waitFor(t, "the switch", func() bool {
		return f.host.line(trayLineTournament).title == "Autumn Cup is open" && f.host.line(trayLineQuit).title == "Quit Bracket Creator"
	})
	assert.Equal(t, 1, first.stopsSoFar(), "the folder switched away from is no longer listened to")
	first.tell(mobileapp.EventMatchUpdated)

	// A folder whose view is unknown shows its name and no count.
	f.open(t, "Bare", nil)
	waitFor(t, "the bare folder", func() bool { return f.host.line(trayLineTournament).title == "Bare is open" })
	assert.Equal(t, 1, second.stopsSoFar())

	f.server.current.Store(nil)
	waitFor(t, "the close", func() bool {
		return f.host.line(trayLineTournament).title == trayNoTournament &&
			!f.host.line(trayLineCourts).visible && !f.host.line(trayLineFolder).enabled
	})
}

func TestTrayClicks(t *testing.T) {
	f := newTrayFixture(t)
	f.startRun(t)

	f.host.click(trayLineOrganiser)
	f.host.click(trayLineCourtAddress) // greyed: no folder open
	f.host.click(trayLineFolder)       // greyed: no folder open
	f.opener.mu.Lock()
	assert.Equal(t, []string{"http://localhost:8081/admin"}, f.opener.urls)
	assert.Empty(t, f.opener.folders)
	f.opener.mu.Unlock()

	f.open(t, "Spring", &fakeMatchSource{name: "Spring Taikai"})
	f.opener.err = errors.New("no browser")
	f.host.click(trayLineCourtAddress)
	f.host.click(trayLineFolder)
	f.opener.mu.Lock()
	assert.Equal(t, []string{"http://localhost:8081/admin", "http://localhost:8081/admin?show=court-address"}, f.opener.urls)
	assert.Equal(t, []string{f.server.Folder()}, f.opener.folders)
	f.opener.mu.Unlock()

	f.host.click(trayLineTournament) // a status line does nothing
	f.host.click(trayLineQuit)
	select {
	case <-f.done:
	case <-time.After(5 * time.Second):
		t.Fatal("Quit did not end the tray")
	}
	assert.GreaterOrEqual(t, f.host.quits.Load(), int32(1), "the icon is removed")
}

func TestTrayFlipsTheUpdateCheckAndRemembersIt(t *testing.T) {
	f := newTrayFixture(t)
	recent := f.server.cfg.Recent
	updates := &fakeUpdates{on: true}
	f.tray.cfg.Updates = updates
	src := &fakeMatchSource{name: "Spring Taikai"}
	f.open(t, "Spring", src)
	f.startRun(t)
	title := func() string { return f.host.line(trayLineUpdates).title }
	waitFor(t, "the first draw", func() bool { return title() == "Check for updates: On" })
	waitFor(t, "the first count", func() bool { return src.countsSoFar() == 1 })

	f.host.click(trayLineUpdates)
	assert.False(t, updates.Enabled(), "off at once")
	waitFor(t, "the entry to say off", func() bool { return title() == "Check for updates: Off" })
	off, err := NewRecentFolders(recent.file).UpdateCheckOff()
	require.NoError(t, err)
	assert.True(t, off, "the next launch on this computer starts with it off")

	f.host.click(trayLineUpdates)
	assert.True(t, updates.Enabled())
	waitFor(t, "the entry to say on", func() bool { return title() == "Check for updates: On" })
	off, err = NewRecentFolders(recent.file).UpdateCheckOff()
	require.NoError(t, err)
	assert.False(t, off)
	assert.Equal(t, "Spring Taikai is open", f.host.line(trayLineTournament).title, "the rest of the menu stays")
	assert.Equal(t, 1, src.countsSoFar(), "a flip recounts no matches")
}

func TestTrayDrawsAFlipWhileARecountWaits(t *testing.T) {
	f := newTrayFixture(t)
	f.tray.minGap = time.Hour
	f.tray.cfg.Updates = &fakeUpdates{on: true}
	src := &fakeMatchSource{name: "Spring Taikai"}
	f.open(t, "Spring", src)
	f.startRun(t)
	waitFor(t, "the first draw", func() bool { return f.host.line(trayLineUpdates).title == "Check for updates: On" })
	src.tell(mobileapp.EventMatchUpdated)
	waitFor(t, "the recount to start its wait", func() bool { return len(f.tray.dirty) == 0 })

	f.host.click(trayLineUpdates)
	waitFor(t, "the flip", func() bool { return f.host.line(trayLineUpdates).title == "Check for updates: Off" })
}

func TestTrayUpdateCheckSwitchedOffByAStartOption(t *testing.T) {
	f := newTrayFixture(t)
	updates := &fakeUpdates{locked: true}
	f.tray.cfg.Updates = updates
	f.startRun(t)
	locked := trayLine{title: "Check for updates: Off (start option)", visible: true}
	waitFor(t, "the first draw", func() bool { return f.host.line(trayLineUpdates) == locked })

	f.host.click(trayLineUpdates) // greyed, but some panels may still send it
	assert.Zero(t, updates.sets, "the start option wins")
	_, err := os.Stat(f.server.cfg.Recent.file)
	assert.ErrorIs(t, err, os.ErrNotExist, "and nothing is remembered")
}

func TestTrayUpdateCheckFlipsWhenItCannotBeRemembered(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(prev)

	f := newTrayFixture(t)
	close(f.done) // never run: the click alone is under test
	updates := &fakeUpdates{on: true}
	f.tray.cfg.Updates = updates
	// A folder where the file belongs: it can be neither read nor written.
	require.NoError(t, os.Mkdir(f.server.cfg.Recent.file, 0o700))
	f.tray.click(trayLineUpdates)
	assert.False(t, updates.Enabled(), "the choice holds for this run")
	assert.Contains(t, buf.String(), "could not remember the update check switch")

	f.tray.cfg.Updates = nil
	f.tray.click(trayLineUpdates) // no update check: nothing to do
}

func TestTrayStopsListeningWhenItEnds(t *testing.T) {
	f := newTrayFixture(t)
	src := &fakeMatchSource{name: "Spring Taikai"}
	f.open(t, "Spring", src)
	f.startRun(t)
	waitFor(t, "the first draw", func() bool { return src.countsSoFar() == 1 })
	f.cancel()
	<-f.done
	assert.Equal(t, 1, src.stopsSoFar(), "the open folder's hub is no longer listened to")
}

// TestTrayWithARealHub drives the tray from a real hub and a store's view,
// as a launch wires it.
func TestTrayWithARealHub(t *testing.T) {
	f := newTrayFixture(t)
	hub := mobileapp.NewHubWithLimits(0, 0)
	store := &fakeFolderStore{tournament: &state.Tournament{Name: "Spring Taikai"}, comps: []string{"mens"}}
	inst := &fakeInstance{name: "Spring"}
	f.server.cfg.Matches = func(i Instance) MatchSource {
		if i == inst {
			return NewFolderSource(store, hub)
		}
		return nil
	}
	f.server.current.Store(&openFolder{path: filepath.Join(t.TempDir(), "Spring"), inst: inst})
	f.startRun(t)
	waitFor(t, "the first draw", func() bool { return f.host.line(trayLineTournament).title == "Spring Taikai is open" })

	store.mu.Lock()
	store.pools = map[string][]state.MatchResult{"mens": {{Status: state.MatchStatusRunning}}}
	store.mu.Unlock()
	hub.Broadcast(mobileapp.EventMatchUpdated, map[string]string{"competitionId": "mens"})
	waitFor(t, "the recount", func() bool {
		return f.host.line(trayLineQuit).title == "Quit (1 match running: courts disconnect)"
	})
}
