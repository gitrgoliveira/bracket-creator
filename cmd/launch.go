package cmd

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/spf13/cobra"

	"github.com/gitrgoliveira/bracket-creator/internal/launcher"
	"github.com/gitrgoliveira/bracket-creator/internal/launcher/desktop"
	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
)

// launchRunner runs launch mode for a bare run of the program; tests replace
// it, so a test that runs the root command never starts a server.
var launchRunner = runLaunch

// runLaunch is launch mode on this computer: its terminal, its environment,
// its browser, its tray and its folder window.
func runLaunch(cmd *cobra.Command) error {
	l, err := newLaunch(cmd)
	if err != nil {
		return err
	}
	return l.run(cmd.Context())
}

// newLaunch is runLaunch's launch, with the options cmd was given.
func newLaunch(cmd *cobra.Command) (*launch, error) {
	noUpdateCheck, err := cmd.Flags().GetBool(noUpdateCheckFlag)
	if err != nil {
		return nil, err
	}
	return &launch{
		goos:       runtime.GOOS,
		getenv:     os.Getenv,
		out:        cmd.OutOrStdout(),
		logPath:    launcher.LaunchLogPath,
		recentPath: launcher.RecentFilePath,
		findPort: func(ctx context.Context, first int) (launcher.PortChoice, error) {
			return launcher.NewPortFinder(first).Find(ctx)
		},
		starter:     desktop.Commands{},
		tray:        desktop.NewTray(),
		dialogs:     desktop.Dialogs{},
		suggest:     launcher.SuggestEnv{KnownDocuments: desktop.KnownDocuments, HomeDir: os.UserHomeDir, Now: time.Now},
		homeDir:     os.UserHomeDir,
		hallURLs:    hallURLs,
		notify:      func(c chan<- os.Signal) { signal.Notify(c, syscall.SIGINT, syscall.SIGTERM) },
		stopNotify:  func(c chan<- os.Signal) { signal.Stop(c) },
		readEnv:     readServerEnv,
		openFolder:  openApp,
		shutdownFor: httpShutdownTimeout,

		noUpdateCheck: noUpdateCheck,
	}, nil
}

// launchDialogs is the computer's folder window and error box (the desktop
// package's Dialogs, or a fake in tests).
type launchDialogs interface {
	launcher.FolderPicker
	ShowError(title, text string) error
}

// launch is one launch-mode run and everything it asks of the computer, so
// a test can give its own.
type launch struct {
	goos       string
	getenv     func(string) string
	out        io.Writer
	logPath    func() (string, error)
	recentPath func() (string, error)
	findPort   func(ctx context.Context, first int) (launcher.PortChoice, error)
	starter    launcher.Starter
	// tray is the system's tray; dialogs the folder window and error box.
	// Neither is used in a session with no display.
	tray    launcher.TrayHost
	dialogs launchDialogs
	suggest launcher.SuggestEnv
	homeDir func() (string, error)
	// hallURLs are the addresses other devices on the hall network open to
	// reach a server on port.
	hallURLs   func(port int) []string
	notify     func(chan<- os.Signal)
	stopNotify func(chan<- os.Signal)
	readEnv    func() (serverEnv, error)
	openFolder func(folder string, opts appOptions) (*appInstance, error)
	// shutdownFor bounds the stop: the server's wait for its requests and
	// the open folder's close (httpShutdownTimeout).
	shutdownFor time.Duration
	// noUpdateCheck is --no-update-check.
	noUpdateCheck bool

	// log is the launch log, also written to by slog while the launch runs;
	// nil when it could not be opened.
	log io.Writer
}

// Words a launch prints to the terminal and the launch log.
const (
	launchStartingLine = "Starting the Bracket Creator tournament app. To list its commands instead, run: bracket-creator --help"
	launchLockedLine   = "Locked mode (LOCK_PASSWORD, TOURNAMENT_PASSWORD_HASH) is not offered when Bracket Creator is started without a command, so those settings are ignored. To run with a locked password, start it with: bracket-creator mobile-app --lock-password"
	launchStopLine     = "Stop it with Ctrl+C here, or with Quit in the Bracket Creator icon's menu."
	launchStopLineBare = "Stop it with Ctrl+C here, or with Stop Bracket Creator on the organiser page on this computer."
	launchNoPortTitle  = "Bracket Creator cannot start"
)

// run is launch mode: it chooses the port (or goes to a Bracket Creator
// already running), serves the folder page and then the chosen folder on
// the hall network, opens the organiser page, and shows the tray until
// Ctrl+C or Quit, which stop the server and close the folder the same way.
func (l *launch) run(parent context.Context) (runErr error) {
	// Before the first engine is built, so gin never prints its debug-mode
	// warning in a terminal a launch is run from.
	gin.SetMode(gin.ReleaseMode)
	if closeLog := l.openLog(); closeLog != nil {
		defer closeLog()
	}
	display := launcher.DetectDisplay(l.goos, l.getenv)

	env, err := l.readEnv()
	if err != nil {
		return err
	}
	updates, err := buildUpdateCheck(l.noUpdateCheck, l.getenv)
	if err != nil {
		return err
	}
	first := l.firstPort()
	scheduleEnabled := parseScheduleEnabled(l.getenv(ScheduleEnabledEnv))
	lockedAsked := l.lockedModeAsked()

	l.say(launchStartingLine)
	if lockedAsked {
		l.say(launchLockedLine)
	}

	choice, err := l.findPort(parent, first)
	if err != nil {
		var noPort *launcher.NoFreePortError
		if errors.As(err, &noPort) && !display.Headless {
			// A double-click has no terminal to read the error in.
			if boxErr := l.dialogs.ShowError(launchNoPortTitle, err.Error()); boxErr != nil {
				slog.Warn("launch: the error box could not be shown", "err", boxErr)
			}
		}
		l.logOnly(err.Error())
		return err
	}
	if choice.RunningURL != "" {
		l.say("Bracket Creator is already running on this computer: " + choice.RunningURL)
		l.openBrowser(display, choice.RunningURL)
		return nil
	}

	recentFile, err := l.recentPath()
	if err != nil {
		return errors.Join(fmt.Errorf("the folder where this computer remembers its tournament folders cannot be found: %w", err), choice.Listener.Close())
	}
	recent := launcher.NewRecentFolders(recentFile)
	// The tray's switch, as this computer remembers it. It only ever switches
	// the check off here: on is how it starts, unless a start option says no.
	updatesOff, err := recent.UpdateCheckOff()
	if err != nil {
		slog.Warn("launch: whether the check for updates was switched off could not be read, so it is on unless a start option switched it off", "err", err)
	}
	if updatesOff {
		updates.SetEnabled(false)
	}
	var picker launcher.FolderPicker
	if !display.Headless {
		picker = l.dialogs
	}
	// The host the server listens on ("0.0.0.0", the hall network), for the
	// court address dialog's judgement of who can reach it.
	listenHost, _, err := net.SplitHostPort(choice.Listener.Addr().String())
	if err != nil {
		return errors.Join(err, choice.Listener.Close())
	}
	// The launch's shutdown, the one stop path: the tray's Quit, the pages'
	// Stop button (where no tray icon shows), Ctrl+C and a failed listener
	// all end ctx.
	ctx, stop := context.WithCancel(parent)
	defer stop()
	host := l.trayHost(display)
	server, err := launcher.NewServer(launcher.Config{
		Open: func(folder string) (launcher.Instance, error) {
			app, err := l.openFolder(folder, appOptions{
				env: env,
				router: mobileapp.RouterOptions{
					ScheduleEnabled: scheduleEnabled,
					ListenAddress:   listenHost,
					Port:            choice.Port,
					Launch:          true,
					OpenFolder:      folder,
					Updates:         updates,
				},
			})
			if err != nil {
				// Never a typed nil inside the interface.
				return nil, err
			}
			return app, nil
		},
		Recent:            recent,
		Browse:            launcher.NewBrowse(picker),
		Suggest:           l.suggest,
		HomeDir:           l.homeDir,
		Assets:            mobileapp.NewSPAHandler(GetResources(), nil, true),
		ScheduleEnabled:   scheduleEnabled,
		LockedModeIgnored: lockedAsked,
		Quit:              stop,
		TrayShows:         launcher.TrayShows(host),
		Matches:           launchMatches,
	})
	if err != nil {
		return errors.Join(err, choice.Listener.Close())
	}

	srv := newHTTPServer(server)
	serveDone := make(chan error, 1)
	go func() {
		err := srv.Serve(choice.Listener)
		if errors.Is(err, http.ErrServerClosed) {
			err = nil
		} else {
			// The listener failed: stop the launch rather than show a tray
			// over a server that answers nothing.
			stop()
		}
		serveDone <- err
	}()

	// Ends with the launch, before its log closes.
	defer updates.start(ctx)()

	sigCh := make(chan os.Signal, 1)
	l.notify(sigCh)
	defer l.stopNotify(sigCh)
	go func() {
		select {
		case sig := <-sigCh:
			slog.Info("launch: stopping", "signal", sig.String())
			stop()
			// A second Ctrl+C during the shutdown gets the default handling,
			// which ends the program at once.
			l.stopNotify(sigCh)
		case <-ctx.Done():
		}
	}()

	organiser := launcher.OrganiserURL(choice.Port)
	l.sayAddresses(organiser, choice.Port)
	l.openBrowser(display, organiser)
	l.say(stopLine(host))

	tray, err := launcher.NewTray(launcher.TrayConfig{
		Host:   host,
		Server: server,
		Opener: launcher.NewOpener(l.goos, l.starter),
		Port:   choice.Port,
		CourtAddress: func() string {
			if urls := l.hallURLs(choice.Port); len(urls) > 0 {
				return urls[0]
			}
			return ""
		},
		Updates: updates,
		Icons:   trayIconsOf(),
		GOOS:    l.goos,
	})
	if err != nil {
		stop()
	} else {
		// The tray blocks here, on the main goroutine (the macOS menu bar
		// runs there), until Ctrl+C, Quit or a failed listener ends ctx.
		tray.Run(ctx)
	}
	stop()
	return errors.Join(err, l.shutdown(srv, server, serveDone))
}

// everyWriter writes each line to every writer, whichever of them fail: an
// io.MultiWriter stops at the first failure, and a double-click has no
// console, so a failing stderr must not keep the line from the launch log.
type everyWriter []io.Writer

func (ws everyWriter) Write(p []byte) (int, error) {
	var errs []error
	for _, w := range ws {
		if _, err := w.Write(p); err != nil {
			errs = append(errs, err)
		}
	}
	return len(p), errors.Join(errs...)
}

// shutdown stops the server and closes the open folder: the folder stops
// taking requests at once (its event streams end, so the server's wait is not
// held by them), then both wait for their requests, at most shutdownFor.
func (l *launch) shutdown(srv *http.Server, server *launcher.Server, serveDone <-chan error) error {
	l.say("Bracket Creator is stopping.")
	ctx, cancel := context.WithTimeout(context.Background(), l.shutdownFor)
	defer cancel()
	closed := make(chan error, 1)
	go func() { closed <- server.Close(ctx) }()
	shutErr := srv.Shutdown(ctx)
	closeErr := <-closed
	serveErr := <-serveDone
	if err := errors.Join(serveErr, shutErr, closeErr); err != nil {
		slog.Error("launch: stopping failed", "err", err)
		return err
	}
	l.say("Bracket Creator has stopped.")
	return nil
}

// firstPort is the first port a launch tries: PORT when it names one, else
// launcher.DefaultFirstPort.
func (l *launch) firstPort() int {
	raw := strings.TrimSpace(l.getenv("PORT"))
	if raw == "" {
		return launcher.DefaultFirstPort
	}
	p, err := strconv.Atoi(raw)
	if err != nil || p < 1 || p > 65535 {
		l.say(fmt.Sprintf("PORT=%q is not a port number, so port %d is tried first.", raw, launcher.DefaultFirstPort))
		return launcher.DefaultFirstPort
	}
	return p
}

// lockedModeAsked reports whether the environment asks for locked mode,
// which a launch does not offer: TOURNAMENT_PASSWORD_HASH set, or
// LOCK_PASSWORD set to anything but a false value.
func (l *launch) lockedModeAsked() bool {
	if l.getenv("TOURNAMENT_PASSWORD_HASH") != "" {
		return true
	}
	raw := l.getenv("LOCK_PASSWORD")
	if raw == "" {
		return false
	}
	v, err := strconv.ParseBool(raw)
	return err != nil || v
}

// trayHost is the tray to show: none in a session with no display.
func (l *launch) trayHost(display launcher.Display) launcher.TrayHost {
	if display.Headless {
		return nil
	}
	return l.tray
}

// stopLine says how to stop a launch: the icon's Quit is named only when the
// icon will show (launcher.TrayShows), so a session with no display, a build
// with no tray and a Linux desktop with no session bus or no tray host are
// told Ctrl+C and the Stop button the pages offer there instead.
func stopLine(host launcher.TrayHost) string {
	if launcher.TrayShows(host) {
		return launchStopLine
	}
	return launchStopLineBare
}

// openBrowser opens url in the default browser, or, in a session with no
// display, says where to open it.
func (l *launch) openBrowser(display launcher.Display, url string) {
	if display.Headless {
		l.say("No browser was opened: " + display.Reason + ". Open " + url + " in a browser.")
		return
	}
	if err := launcher.NewOpener(l.goos, l.starter).OpenURL(url); err != nil {
		l.say("The browser could not be opened (" + err.Error() + "). Open " + url + " in a browser.")
	}
}

// sayAddresses prints where the app answers: the organiser page on this
// computer, and the addresses courts and screens open on the hall network.
func (l *launch) sayAddresses(organiser string, port int) {
	l.say("Organiser page on this computer: " + organiser)
	urls := l.hallURLs(port)
	if len(urls) == 0 {
		l.say("No hall network address was found yet: courts and screens can join once this computer is on the hall network.")
		return
	}
	for _, u := range urls {
		l.say("Courts and screens on the hall network: " + u)
	}
}

// openLog opens the launch log and sends slog there as well as to the
// terminal, for a double-click that has no terminal. It answers the function
// that puts things back, or nil when the log could not be opened (the launch
// runs on without it, and says so).
func (l *launch) openLog() func() {
	path, err := l.logPath()
	var f *os.File
	if err == nil {
		f, err = launcher.OpenLaunchLog(path)
	}
	if err != nil {
		slog.Warn("launch: the launch log could not be opened; messages go to the terminal only", "err", err)
		return nil
	}
	l.log = f
	// slog.SetDefault also sends the log package's output to the new
	// handler, and putting the previous logger back does not undo that, so
	// the log package's own writer and flags are put back by hand.
	previous, logWriter, logFlags := slog.Default(), log.Writer(), log.Flags()
	slog.SetDefault(slog.New(slog.NewTextHandler(everyWriter{os.Stderr, f}, nil)))
	return func() {
		slog.SetDefault(previous)
		log.SetOutput(logWriter)
		log.SetFlags(logFlags)
		l.log = nil
		if err := f.Close(); err != nil {
			slog.Warn("launch: closing the launch log failed", "err", err)
		}
	}
}

// say prints line to the terminal and writes it to the launch log.
func (l *launch) say(line string) {
	if _, err := fmt.Fprintln(l.out, line); err != nil {
		// A double-click has no terminal; the launch log still has it.
		slog.Debug("launch: the terminal could not be written to", "err", err)
	}
	l.logOnly(line)
}

// logOnly writes line to the launch log alone, with the time.
func (l *launch) logOnly(line string) {
	if l.log == nil {
		return
	}
	if _, err := fmt.Fprintf(l.log, "%s %s\n", time.Now().Format(time.RFC3339), line); err != nil {
		slog.Debug("launch: the launch log could not be written to", "err", err)
	}
}

// launchMatches is the tray's view of an open folder: its store and its hub.
func launchMatches(inst launcher.Instance) launcher.MatchSource {
	app, ok := inst.(*appInstance)
	if !ok || app == nil {
		return nil
	}
	return launcher.NewFolderSource(app.store, app.hub)
}

// trayIconsOf is the tray's pictures, embedded in main.go.
func trayIconsOf() resources.TrayIcons {
	if res := GetResources(); res != nil {
		return res.TrayIcons
	}
	return resources.TrayIcons{}
}

// hallURLs are the addresses another device on the hall network opens to
// reach this computer on port: the IPv4 address of every interface that is
// up that mobileapp.HallAddress accepts, the rule GET /api/network/addresses
// applies for a server on every interface, which the court address dialog
// shows once a folder is open.
func hallURLs(port int) []string {
	ifaces, err := net.Interfaces()
	if err != nil {
		slog.Warn("launch: the network interfaces could not be read", "err", err)
		return nil
	}
	var urls []string
	seen := map[string]bool{}
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, addr := range addrs {
			ipNet, ok := addr.(*net.IPNet)
			if !ok {
				continue
			}
			ip := ipNet.IP.To4()
			if !mobileapp.HallAddress(ip) || seen[ip.String()] {
				continue
			}
			seen[ip.String()] = true
			urls = append(urls, "http://"+net.JoinHostPort(ip.String(), strconv.Itoa(port)))
		}
	}
	return urls
}

// HoldsTournament reports whether the folder holds a tournament someone has
// claimed with an admin password (launch mode asks for it before switching to
// another folder). A folder with no tournament, or one nobody has set a
// password for yet, has none to ask for.
func (a *appInstance) HoldsTournament() (bool, error) {
	t, err := a.store.LoadTournament()
	if err != nil {
		return false, err
	}
	return t != nil && t.Password != "", nil
}

// CheckPassword reports whether password is the folder's tournament admin
// password. Launch mode is always file mode, so it is the stored password.
func (a *appInstance) CheckPassword(password string) (bool, error) {
	return mobileapp.NewFileVerifier(a.store).Verify(password)
}

var _ launcher.Instance = (*appInstance)(nil)
