package launcher

import (
	"context"
	"errors"
	"log/slog"
	"path/filepath"
	"sync"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// TrayHost is the system's tray icon as the launcher drives it: the desktop
// package's Tray, or a fake in tests. It draws what it is told and reports
// clicks; every word and every choice is the launcher's.
type TrayHost interface {
	// Available reports whether this build can show the icon at all (a
	// macOS build made without cgo cannot).
	Available() bool
	// Run shows the icon and blocks until Quit. The menu holds the groups'
	// entries in order, a separator between two groups; ready is called once
	// the menu exists, and clicked with an entry's index for every click, one
	// entry's clicks one at a time.
	// Called from the main goroutine.
	Run(icon, templateIcon []byte, tooltip string, groups []int, ready func(), clicked func(int))
	// Set shows entry i reading title, clickable when enabled, drawn only
	// when visible.
	Set(i int, title string, enabled, visible bool)
	// Quit removes the icon and makes Run return.
	Quit()
}

// TrayOpener opens the browser at a page and the file manager at a folder:
// the launcher's Opener.
type TrayOpener interface {
	OpenURL(rawURL string) error
	OpenFolder(folder string) error
}

// UpdateSwitch is the launch's update check as the tray switches it.
type UpdateSwitch interface {
	// Enabled reports whether the check is on.
	Enabled() bool
	// Locked reports whether a start option switched the check off for this
	// run: the tray then says so and cannot turn it on.
	Locked() bool
	// SetEnabled switches the check on or off, at once.
	SetEnabled(on bool)
}

// MatchSource is what the tray reads of an open folder: the open
// tournament's name, how many of its matches are running, and a listener on
// its hub, which says when either may have changed.
type MatchSource interface {
	// TournamentName is the open tournament's name, "" while the folder
	// holds no tournament yet.
	TournamentName() (string, error)
	// RunningMatches counts the matches being fought now, on every court
	// and in every competition.
	RunningMatches() (int, error)
	// Listen registers fn to be told the type of every event the folder's
	// hub broadcasts (mobileapp.Hub.Listen's rules: fn returns at once);
	// stop removes it.
	Listen(fn func(mobileapp.EventType)) (stop func())
}

// FolderStore is the open folder's store as the tray counts from it: its
// existing loaders, read no more than once a second.
type FolderStore interface {
	LoadTournament() (*state.Tournament, error)
	ListCompetitions() ([]string, error)
	LoadPoolMatches(compID string) ([]state.MatchResult, error)
	LoadBracket(compID string) (*state.Bracket, error)
}

// EventHub is the open folder's hub as the tray listens to it.
type EventHub interface {
	Listen(fn func(mobileapp.EventType)) (stop func())
}

// NewFolderSource is the tray's view of one open folder, read from its store
// and told of changes by its hub.
func NewFolderSource(store FolderStore, hub EventHub) MatchSource {
	return folderSource{store: store, hub: hub}
}

type folderSource struct {
	store FolderStore
	hub   EventHub
}

func (f folderSource) TournamentName() (string, error) {
	t, err := f.store.LoadTournament()
	if err != nil || t == nil {
		return "", err
	}
	return t.Name, nil
}

// RunningMatches counts the running matches of every competition: its pool
// (and league and Swiss) matches, its knockout rounds and the 3rd-place
// match beside them, as state.Store.RunningMatchOnCourt reads them. A
// competition whose files cannot be read is left out of the count and logged,
// so one damaged competition does not freeze the count of the others.
func (f folderSource) RunningMatches() (int, error) {
	ids, err := f.store.ListCompetitions()
	if err != nil {
		return 0, err
	}
	running := 0
	for _, id := range ids {
		n, err := f.competitionRunning(id)
		if err != nil {
			slog.Debug("launch: the tray could not count one competition's running matches", "competition", id, "err", err)
			continue
		}
		running += n
	}
	return running, nil
}

// competitionRunning counts the running matches of one competition.
func (f folderSource) competitionRunning(id string) (int, error) {
	matches, err := f.store.LoadPoolMatches(id)
	if err != nil {
		return 0, err
	}
	running := 0
	for i := range matches {
		if matches[i].Status == state.MatchStatusRunning {
			running++
		}
	}
	bracket, err := f.store.LoadBracket(id)
	if err != nil {
		return 0, err
	}
	if bracket == nil {
		return running, nil
	}
	for _, round := range bracket.Rounds {
		for i := range round {
			if round[i].Status == state.MatchStatusRunning {
				running++
			}
		}
	}
	if bm := bracket.ThirdPlaceMatch; bm != nil && bm.Status == state.MatchStatusRunning {
		running++
	}
	return running, nil
}

func (f folderSource) Listen(fn func(mobileapp.EventType)) func() {
	return f.hub.Listen(fn)
}

// TrayConfig is what a launch hands the tray. The tray reads the open
// folder through the server's Config.Matches, and its Quit is the server's
// Config.Quit, the one stop path the pages' Stop button shares.
type TrayConfig struct {
	// Host is the system's tray; nil is a session with no display, which
	// shows no tray and logs nothing.
	Host TrayHost
	// Server is the launch's server: the folder it has open.
	Server *Server
	// Opener opens the organiser page and the folder. Required with a Host.
	Opener TrayOpener
	// Port is the port the launch serves on, for the organiser page's
	// address on this computer.
	Port int
	// CourtAddress is the address the courts join at on the hall network,
	// "" when there is none to show; nil shows none.
	CourtAddress func() string
	// Updates is the launch's update check, switched by an entry of its own
	// and remembered in the server's Config.Recent; nil hides the entry.
	Updates UpdateSwitch
	// Icons are the tray pictures, embedded in main.go.
	Icons resources.TrayIcons
	// GOOS picks the picture (runtime.GOOS in the program).
	GOOS string
}

// The tray menu's entries, in order. The two status lines head the menu,
// greyed; a separator; the three actions; a separator; the update check's
// switch; a separator; Quit.
const (
	trayLineTournament = iota
	trayLineCourts
	trayLineOrganiser
	trayLineCourtAddress
	trayLineFolder
	trayLineUpdates
	trayLineQuit
	trayLineCount
)

// trayGroups is the menu's entries between its separators.
var trayGroups = []int{2, 3, 1, 1}

const (
	trayTooltip         = "Bracket Creator"
	trayNoTournament    = "No tournament open yet"
	trayOpenOrganiser   = "Open organiser page"
	trayShowCourtQR     = "Show court address (QR)"
	trayOpenFolder      = "Open tournament folder"
	trayUpdatesOn       = "Check for updates: On"
	trayUpdatesOff      = "Check for updates: Off"
	trayUpdatesLocked   = "Check for updates: Off (start option)"
	trayQuit            = "Quit Bracket Creator"
	courtAddressShowArg = "?show=court-address"
)

// trayLine is what one entry shows.
type trayLine struct {
	title   string
	enabled bool
	visible bool
}

// trayState is what the menu is drawn from.
type trayState struct {
	// folder is the open folder's path, "" while none is open.
	folder     string
	tournament string
	courts     string
	running    int
	// updates is the update check's entry (updatesLine).
	updates trayLine
}

// trayMenu is the menu for st, entry by entry, in the words of the tray
// sheet: while matches run the Quit entry says how many and that courts
// disconnect, and before a folder is open the court address and folder
// entries are greyed.
func trayMenu(st trayState) [trayLineCount]trayLine {
	var m [trayLineCount]trayLine
	open := st.folder != ""
	status := trayNoTournament
	switch {
	case open && st.tournament != "":
		status = st.tournament + " is open"
	case open:
		// A folder with no tournament in it yet: the organiser is
		// creating one, so the folder is what is open.
		status = filepath.Base(st.folder) + " is open"
	}
	m[trayLineTournament] = trayLine{title: status, visible: true}
	m[trayLineCourts] = trayLine{title: "Courts: " + st.courts, visible: open && st.courts != ""}
	m[trayLineOrganiser] = trayLine{title: trayOpenOrganiser, enabled: true, visible: true}
	m[trayLineCourtAddress] = trayLine{title: trayShowCourtQR, enabled: open, visible: true}
	m[trayLineFolder] = trayLine{title: trayOpenFolder, enabled: open, visible: true}
	m[trayLineUpdates] = st.updates
	m[trayLineQuit] = trayLine{title: quitTitle(st.running), enabled: true, visible: true}
	return m
}

// updatesLine is the update check's entry: it states the setting, and a click
// flips it. Switched off by a start option it is greyed and says why.
func updatesLine(u UpdateSwitch) trayLine {
	switch {
	case u == nil:
		return trayLine{}
	case u.Locked():
		return trayLine{title: trayUpdatesLocked, visible: true}
	case u.Enabled():
		return trayLine{title: trayUpdatesOn, enabled: true, visible: true}
	default:
		return trayLine{title: trayUpdatesOff, enabled: true, visible: true}
	}
}

// quitTitle is the Quit entry's words: a warning while matches run, since
// a click stops the app at once and every court and screen disconnects.
func quitTitle(running int) string {
	if warning := runningWarning(running); warning != "" {
		return "Quit (" + warning + ")"
	}
	return trayQuit
}

// trayIcons picks the pictures for goos: the ICO in the Windows
// notification area, the template image the macOS menu bar tints (with the
// colour picture beside it), and the PNG on a Linux panel.
func trayIcons(goos string, icons resources.TrayIcons) (icon, template []byte) {
	switch goos {
	case "windows":
		return icons.ICO, nil
	case "darwin":
		return icons.PNG, icons.Template
	default:
		return icons.PNG, nil
	}
}

// ignoredByTray are the events that change nothing the tray shows; every
// other event may have started, finished or moved a match, or renamed or
// replaced the tournament, so it asks for a recount.
var ignoredByTray = map[mobileapp.EventType]bool{
	mobileapp.EventAnnouncement:          true,
	mobileapp.EventPasswordReset:         true,
	mobileapp.EventCourtControlUpdated:   true,
	mobileapp.EventDrawVisibilityChanged: true,
	mobileapp.EventLineupUpdated:         true,
}

// Tray is launch mode's tray icon: its menu, kept up to date with the open
// folder, and what each entry does.
type Tray struct {
	cfg TrayConfig

	// minGap is the least time between two recounts (one second), and
	// folderCheck how often the open folder is compared with the one the
	// tray listens to (an atomic read; no store is read for it).
	minGap      time.Duration
	folderCheck time.Duration

	// dirty asks the refresh loop for a recount; a send never blocks.
	dirty chan struct{}
	// flipped asks the refresh loop to redraw the update check's entry, with
	// no recount and no wait; a send never blocks.
	flipped chan struct{}

	// The refresh loop's own state, read and written on its goroutine only.
	watched    *openFolder
	source     MatchSource
	stopListen func()
	tournament string
	running    int
	shown      trayState
	drawn      [trayLineCount]trayLine
	drawnOnce  bool
}

// NewTray returns the tray for cfg, not yet shown.
func NewTray(cfg TrayConfig) (*Tray, error) {
	if cfg.Server == nil {
		return nil, errors.New("launcher: the tray needs the launch's server")
	}
	if cfg.Server.cfg.Quit == nil {
		return nil, errors.New("launcher: the tray needs the launch's shutdown")
	}
	if cfg.Host != nil && cfg.Opener == nil {
		return nil, errors.New("launcher: the tray needs a way to open the browser and the folder")
	}
	return &Tray{
		cfg:         cfg,
		minGap:      time.Second,
		folderCheck: time.Second,
		dirty:       make(chan struct{}, 1),
		flipped:     make(chan struct{}, 1),
	}, nil
}

// trayUnavailable is logged once when no tray icon can show: in words that
// fit every system, naming the Stop button the pages offer instead (a
// double-click has no terminal for Ctrl+C), and the disk image on macOS only.
func trayUnavailable(goos string) string {
	line := "launch: no tray icon can show on this computer, so Bracket Creator runs without one; stop it with Stop Bracket Creator on the organiser page on this computer"
	if goos == "darwin" {
		line += " (on macOS the menu-bar icon needs the app from the disk image)"
	}
	return line
}

// Run shows the tray and blocks until ctx ends, removing the icon then.
// Must be called from the main goroutine (the macOS menu bar runs there).
// With no Host (no display) or a Host that cannot show an icon, it only
// waits for ctx, the latter logged once.
func (t *Tray) Run(ctx context.Context) {
	host := t.cfg.Host
	if host == nil {
		<-ctx.Done()
		return
	}
	if !host.Available() {
		slog.Info(trayUnavailable(t.cfg.GOOS))
		<-ctx.Done()
		return
	}
	loopCtx, stopLoop := context.WithCancel(ctx)
	var loop sync.WaitGroup
	icon, template := trayIcons(t.cfg.GOOS, t.cfg.Icons)
	host.Run(icon, template, trayTooltip, trayGroups, func() {
		// Watched only once the icon is up, so a quit never comes before
		// the host's loop runs (its Quit is safe to call twice).
		loop.Add(2)
		go func() {
			defer loop.Done()
			<-loopCtx.Done()
			host.Quit()
		}()
		go func() {
			defer loop.Done()
			t.loop(loopCtx)
		}()
	}, t.click)
	// Run returns once the icon is gone: stop the loop (and with it the
	// listener on the open folder's hub) before returning.
	stopLoop()
	loop.Wait()
}

// loop keeps the menu up to date: it draws it at once, follows a folder
// change within folderCheck, and recounts when the open folder's hub says
// something changed, at most once every minGap. A flip of the update check is
// drawn at once, also while a recount waits for its gap.
func (t *Tray) loop(ctx context.Context) {
	defer t.detach()
	t.follow()
	t.refresh()
	last := time.Now()
	check := time.NewTicker(t.folderCheck)
	defer check.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-check.C:
			if t.follow() {
				t.refresh()
				last = time.Now()
			}
		case <-t.flipped:
			t.redraw()
		case <-t.dirty:
			if wait := t.minGap - time.Since(last); wait > 0 {
				timer := time.NewTimer(wait)
				for waiting := true; waiting; {
					select {
					case <-ctx.Done():
						timer.Stop()
						return
					case <-t.flipped:
						t.redraw()
					case <-timer.C:
						waiting = false
					}
				}
			}
			// The recount below reads the state after every event that
			// came while waiting, so their requests are answered by it.
			select {
			case <-t.dirty:
			default:
			}
			t.follow()
			t.refresh()
			last = time.Now()
		}
	}
}

// follow listens to the folder open now, if it is not the one the tray
// listens to already, and reports whether it changed. The folder left
// behind (switched away from, or closed at quit) is no longer listened to,
// and what was read of it is forgotten.
func (t *Tray) follow() bool {
	cur := t.cfg.Server.current.Load()
	if cur == t.watched {
		return false
	}
	t.detach()
	t.watched = cur
	matches := t.cfg.Server.cfg.Matches
	if cur == nil || matches == nil {
		return true
	}
	t.source = matches(cur.inst)
	if t.source == nil {
		return true
	}
	t.stopListen = t.source.Listen(func(e mobileapp.EventType) {
		if ignoredByTray[e] {
			return
		}
		select {
		case t.dirty <- struct{}{}:
		default:
		}
	})
	return true
}

// detach stops listening to the folder the tray followed.
func (t *Tray) detach() {
	if t.stopListen != nil {
		t.stopListen()
	}
	t.watched, t.source, t.stopListen = nil, nil, nil
	t.tournament, t.running = "", 0
}

// refresh reads the open folder's name and running matches and draws the
// menu. A read that fails (a folder closing under it) keeps what was read
// before.
func (t *Tray) refresh() {
	st := trayState{}
	if t.watched != nil {
		st.folder = t.watched.path
		if t.source != nil {
			if name, err := t.source.TournamentName(); err == nil {
				t.tournament = name
			} else {
				slog.Debug("launch: the tray could not read the tournament's name", "err", err)
			}
			if n, err := t.source.RunningMatches(); err == nil {
				t.running = n
			} else {
				slog.Debug("launch: the tray could not count the running matches", "err", err)
			}
		}
		st.tournament, st.running = t.tournament, t.running
		if t.cfg.CourtAddress != nil {
			st.courts = t.cfg.CourtAddress()
		}
	}
	t.shown = st
	t.redraw()
}

// redraw draws the menu from what refresh last read, with the update check as
// it stands now.
func (t *Tray) redraw() {
	t.shown.updates = updatesLine(t.cfg.Updates)
	t.draw(trayMenu(t.shown))
}

// draw sets the entries that changed since the last draw.
func (t *Tray) draw(menu [trayLineCount]trayLine) {
	for i, line := range menu {
		if t.drawnOnce && t.drawn[i] == line {
			continue
		}
		t.cfg.Host.Set(i, line.title, line.enabled, line.visible)
	}
	t.drawn, t.drawnOnce = menu, true
}

// click does what entry i says. A greyed entry is not clicked by the
// system; one clicked as a folder closes does nothing.
func (t *Tray) click(i int) {
	page := OrganiserURL(t.cfg.Port)
	switch i {
	case trayLineOrganiser:
		// Before a folder is open the organiser page is the folder page.
		t.logFailure("open the organiser page", t.cfg.Opener.OpenURL(page))
	case trayLineCourtAddress:
		if t.cfg.Server.Folder() == "" {
			return
		}
		t.logFailure("show the court address", t.cfg.Opener.OpenURL(page+courtAddressShowArg))
	case trayLineFolder:
		folder := t.cfg.Server.Folder()
		if folder == "" {
			return
		}
		t.logFailure("open the tournament folder", t.cfg.Opener.OpenFolder(folder))
	case trayLineUpdates:
		t.flipUpdates()
	case trayLineQuit:
		t.cfg.Server.stop()
	}
}

// flipUpdates switches the update check the other way and remembers it on
// this computer. A choice that cannot be remembered still holds for this run.
func (t *Tray) flipUpdates() {
	u := t.cfg.Updates
	if u == nil || u.Locked() {
		return
	}
	on := !u.Enabled()
	u.SetEnabled(on)
	select {
	case t.flipped <- struct{}{}:
	default:
	}
	t.logFailure("remember the update check switch", t.cfg.Server.cfg.Recent.SetUpdateCheckOff(!on))
}

func (t *Tray) logFailure(what string, err error) {
	if err != nil {
		slog.Warn("launch: the tray could not "+what, "err", err)
	}
}
