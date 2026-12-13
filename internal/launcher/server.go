package launcher

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/gin-gonic/gin"

	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
)

// Instance is one open tournament folder as the launcher sees it: the
// program's appInstance (cmd/app_instance.go), or a fake in tests.
type Instance interface {
	// Handler serves the folder's tournament: the whole app, its pages and
	// its /api.
	Handler() http.Handler
	// HoldsTournament reports whether the folder holds a tournament, that
	// is an admin password a switch to another folder must be given.
	HoldsTournament() (bool, error)
	// CheckPassword reports whether password is that tournament's admin
	// password.
	CheckPassword(password string) (bool, error)
	// Close stops the folder's requests, waits for those running, and
	// closes everything the folder holds, its lock last.
	Close(ctx context.Context) error
}

// OpenFunc opens the tournament folder at folder, a full path to a folder
// that exists, and runs the startup checks `mobile-app` runs. Its error is
// shown to the organiser as it is written (the folder lock's sentence, the
// folder checks' explanation), so it must read as a plain sentence.
type OpenFunc func(folder string) (Instance, error)

// FolderInUseMessage is what a server is told when another server, in this
// process or another one on this computer, already holds the folder's lock.
const FolderInUseMessage = "This folder is already open in another Bracket Creator on this computer"

// folderInUseError is ErrFolderInUse's type: the sentence is shown to the
// person who started the server, so it starts with a capital letter, which a
// plain errors.New string may not.
type folderInUseError struct{}

func (folderInUseError) Error() string { return FolderInUseMessage }

// ErrFolderInUse is the error a failed open wraps when another server holds the
// folder: errors.Is tells it from a folder that could not be opened at all, and
// the launcher then leaves the folder as it is, since what is in it belongs to
// that server.
var ErrFolderInUse error = folderInUseError{}

// Config is what a launch hands the launcher.
type Config struct {
	// Open opens a tournament folder. Required.
	Open OpenFunc
	// Recent is this computer's list of remembered folders. Required.
	Recent *RecentFolders
	// Browse runs the page's Browse button; nil is a computer with no
	// folder window.
	Browse *Browse
	// Suggest is what the suggestion of a new tournament's folder asks of
	// the computer.
	Suggest SuggestEnv
	// HomeDir expands a path the organiser starts with "~"; nil leaves such
	// a path as written (and so refused as not a full path).
	HomeDir func() (string, error)
	// Assets serves the app's own files before a folder is open, the page
	// carrying the launch tag (mobileapp.WithLaunchMeta); nil answers 404.
	Assets http.Handler
	// ScheduleEnabled is reported by auth-config before a folder is open,
	// as the router reports it once one is (ENABLE_TOURNAMENT_SCHEDULE).
	ScheduleEnabled bool
	// LockedModeIgnored says locked mode was asked for (LOCK_PASSWORD,
	// TOURNAMENT_PASSWORD_HASH), which a launch does not offer; the folder
	// page says so and names `mobile-app --lock-password`.
	LockedModeIgnored bool
	// Quit is the launch's shutdown, the one stop path: the tray's Quit and
	// the pages' Stop button both call it. It must end the context the
	// launch's tray runs under. nil offers no Stop button, and a tray needs
	// it.
	Quit func()
	// TrayShows says the tray icon shows (TrayShows of the launch's host),
	// so its Quit stops the app; where it does not, the folder page and the
	// organiser page on this computer offer the Stop button.
	TrayShows bool
	// Matches is the launch's view of an open folder, for the tray's menu
	// and the stop's warning; nil, or a nil answer, shows no tournament name
	// and counts no running matches.
	Matches func(Instance) MatchSource
}

// openFolder is the folder a launch has open and what serves it.
type openFolder struct {
	path string
	inst Instance
}

// Server is the one http.Handler a launch serves on the hall network. The
// folder page's routes (/api/launcher/...) are answered here, before any gin
// engine, so the app's CORS answer never reaches them and only this computer
// is ever answered. Every other request goes to the open folder's instance,
// or, while none is open, to the launcher's own small engine: auth-config,
// the server clock and the version (the page's first requests, which need no
// folder), 503 tournament_not_open for any other /api path, and the app's own
// files. Safe for concurrent use.
type Server struct {
	cfg      Config
	noFolder http.Handler

	current atomic.Pointer[openFolder]

	// swap admits one folder change at a time (an open, a switch, the
	// close at quit), so two never interleave their open and close; a
	// channel rather than a mutex so a waiting request can give up when
	// its caller goes away.
	swap chan struct{}
	// stateMu guards closed and the store of a newly opened folder into
	// current, so a folder opened while Close runs is never left open.
	stateMu sync.Mutex
	// closed is set, under stateMu, by Close: no folder opens after it.
	closed bool

	// closing ends when Close starts; a request that waits on the
	// organiser (the folder window) ends with it, so quitting never waits
	// for a window left open.
	closing   context.Context
	stopWaits context.CancelFunc

	// recentLogOnce keeps an unreadable remembered-folder file to one log
	// line per launch.
	recentLogOnce sync.Once
}

// NewServer returns the launcher's handler over cfg, with no folder open.
func NewServer(cfg Config) (*Server, error) {
	if cfg.Open == nil {
		return nil, errors.New("launcher: no way to open a folder was given")
	}
	if cfg.Recent == nil {
		return nil, errors.New("launcher: no remembered-folder list was given")
	}
	if cfg.Browse == nil {
		cfg.Browse = NewBrowse(nil)
	}
	s := &Server{cfg: cfg, swap: make(chan struct{}, 1)}
	s.closing, s.stopWaits = context.WithCancel(context.Background())
	s.noFolder = newNoFolderEngine(cfg)
	return s, nil
}

// LauncherPathPrefix is where the folder page's routes live.
const LauncherPathPrefix = "/api/launcher/"

// organiserPagePrefix starts the path of every organiser page, as the app's own
// test of one reads it (isOperatorPath in internal/mobileapp): the path as the
// browser sends it, still percent-encoded. The folder page is one of them.
const organiserPagePrefix = "/admin"

// refuseFraming keeps an organiser page out of every frame. The pages are
// signed in to on this computer and the folder page needs no sign-in, so a page
// of another site open in the same browser could otherwise frame one unseen and
// have its buttons pressed. Until a folder is open, this computer gets the
// folder page at every address, so none of them is framed there. The public
// pages carry neither header: a venue may embed them. X-Frame-Options is for a browser that does not read
// frame-ancestors.
func refuseFraming(h http.Header) {
	h.Set("Content-Security-Policy", "frame-ancestors 'none'")
	h.Set("X-Frame-Options", "DENY")
}

// ServeHTTP routes r: the folder page's routes first, whatever the state,
// then the open folder, or the launcher's own answers while none is open.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	folderPageEverywhere := s.current.Load() == nil && mobileapp.FromThisComputer(r)
	if folderPageEverywhere || strings.HasPrefix(r.URL.EscapedPath(), organiserPagePrefix) {
		refuseFraming(w.Header())
	}
	if r.URL.Path == strings.TrimSuffix(LauncherPathPrefix, "/") || strings.HasPrefix(r.URL.Path, LauncherPathPrefix) {
		s.serveLauncher(w, r)
		return
	}
	if cur := s.current.Load(); cur != nil {
		cur.inst.Handler().ServeHTTP(w, r)
		return
	}
	s.noFolder.ServeHTTP(w, r)
}

// Folder is the open tournament folder's path, "" while none is open (the
// tray's folder entry).
func (s *Server) Folder() string {
	if cur := s.current.Load(); cur != nil {
		return cur.path
	}
	return ""
}

// Close closes the open folder, if any, and opens none after it (Quit,
// Ctrl+C), then waits for a folder change under way to finish. The open
// folder is closed first, without waiting for the change: a switch closes
// the folder it leaves while holding the folder-change slot, so waiting for
// it before closing the new folder could outlast ctx and leave the new
// folder open, its closing copy never taken. ctx bounds the wait for the
// change; the folder's own close waits for its requests as it does in
// `mobile-app`. It also ends the folder window a Browse request waits on.
func (s *Server) Close(ctx context.Context) error {
	s.stopWaits()
	s.stateMu.Lock()
	s.closed = true
	cur := s.current.Swap(nil)
	s.stateMu.Unlock()
	var err error
	if cur != nil {
		err = cur.inst.Close(ctx)
	}
	if aerr := s.acquire(ctx); aerr != nil {
		return errors.Join(err, aerr)
	}
	s.release()
	return err
}

// isClosed reports whether Close has run.
func (s *Server) isClosed() bool {
	s.stateMu.Lock()
	defer s.stateMu.Unlock()
	return s.closed
}

// errLauncherClosing refuses a folder change once Close has run.
func errLauncherClosing() error {
	return &launcherError{status: http.StatusServiceUnavailable, code: "launcher_closing", sentence: "Bracket Creator is closing, so no folder is opened."}
}

// acquire waits for the folder-change slot, or for ctx to end.
func (s *Server) acquire(ctx context.Context) error {
	select {
	case s.swap <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Server) release() { <-s.swap }

// tournamentNotOpenCode and tournamentNotOpenSentence answer an /api request
// before a folder is open: a device in the hall shows its "not open yet"
// page on it rather than an error.
const (
	tournamentNotOpenCode     = "tournament_not_open"
	tournamentNotOpenSentence = "The tournament is not open yet. It opens once the organiser chooses its folder on the computer running Bracket Creator."
)

// newNoFolderEngine answers every request but the folder page's while no
// folder is open. auth-config, /api/time and /api/version are the router's
// own handlers, so their answers have one shape in every state.
func newNoFolderEngine(cfg Config) http.Handler {
	gin.SetMode(gin.ReleaseMode)
	r := gin.New()
	r.Use(gin.Recovery())
	r.Use(func(c *gin.Context) {
		c.Header(mobileapp.BuildHeader, mobileapp.AppBuild())
		c.Next()
	})
	api := r.Group("/api")
	mobileapp.RegisterAuthConfigHandlers(api, noFolderVerifier{}, mobileapp.RouterOptions{
		ScheduleEnabled: cfg.ScheduleEnabled,
		Launch:          true,
	})
	mobileapp.RegisterTimeHandlers(api)
	mobileapp.RegisterVersionHandlers(api)
	assets := cfg.Assets
	r.NoRoute(func(c *gin.Context) {
		if strings.HasPrefix(c.Request.URL.Path, "/api/") || c.Request.URL.Path == "/api" {
			c.Header("Cache-Control", "no-store")
			c.JSON(http.StatusServiceUnavailable, refusalBody(tournamentNotOpenCode, tournamentNotOpenSentence))
			return
		}
		if assets == nil {
			c.String(http.StatusNotFound, "Not found")
			return
		}
		assets.ServeHTTP(c.Writer, c.Request)
	})
	return r
}

// noFolderVerifier is auth-config's view of a launch with no folder open: a
// launch is always file mode (locked mode is not offered), and nothing can
// be signed in to yet.
type noFolderVerifier struct{}

func (noFolderVerifier) Verify(string) (bool, error)   { return false, nil }
func (noFolderVerifier) Mode() string                  { return "file" }
func (noFolderVerifier) ResetEnabled() bool            { return true }
func (noFolderVerifier) AllowsFileBootstrap() bool     { return true }
func (noFolderVerifier) EnforceEmptyStoredGuard() bool { return true }
func (noFolderVerifier) RedactStoredPassword() bool    { return false }

// refusalBody is the shape every refusal of the app takes: the sentence the
// page shows, twice, and the code it branches on.
func refusalBody(code, sentence string) map[string]string {
	return map[string]string{"error": sentence, "code": code, "message": sentence}
}

// logRecentUnreadable logs an unreadable remembered-folder file once.
func (s *Server) logRecentUnreadable(err error) {
	s.recentLogOnce.Do(func() {
		slog.Warn("launch: the remembered-folder file cannot be read; it is replaced when a folder opens", "err", err)
	})
}
