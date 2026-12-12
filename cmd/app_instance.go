package cmd

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"sync"
	"sync/atomic"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// folderClosedMessage answers a request that reaches a folder once it has
// begun to close: the server is stopping, or (launch mode) another folder is
// being opened in its place.
const folderClosedMessage = "This tournament folder has been closed. Reload the page."

// appOptions is how a folder is opened: what the mode and the environment
// decided before any folder was touched.
type appOptions struct {
	// lockedMode authenticates against passwordHash (bcrypt) instead of
	// tournament.md, and turns off the password reset (`mobile-app
	// --lock-password`; launch mode never offers it).
	lockedMode   bool
	passwordHash string
	// env is the server's environment (readServerEnv).
	env serverEnv
	// router is how the server is set up, as far as the routes need to know.
	router mobileapp.RouterOptions
}

// appInstance is one open tournament folder and everything that serves it:
// the folder lock, the store, the engine, the event hub, the rate limiter,
// the router and the scheduled backups. openApp opens it, Handler serves it
// and Close closes it, so a server can close one folder and open another
// without stopping (launch mode), and `mobile-app` runs on exactly the same
// parts.
type appInstance struct {
	folder  string
	lock    *folderLock
	store   *state.Store
	hub     *mobileapp.Hub
	limiter *mobileapp.APIRateLimiter
	router  *gin.Engine
	handler http.Handler

	backups     *mobileapp.ScheduledBackups
	stopBackups func()

	// mu guards closing, inFlight and idle: a request enters only while the
	// folder is not closing, and the last one out tells the waiting Close.
	mu       sync.Mutex
	closing  bool
	inFlight int
	idle     chan struct{}

	// storeClosed is set just before the store closes: a request still
	// running then fails on it, and its 5xx answer is sent as 503.
	storeClosed atomic.Bool

	closeOnce sync.Once
	closeErr  error
}

// openApp opens folder: takes its lock (a second server on the folder stops
// here with errFolderInUse), opens the store (a folder it cannot open is
// explained by diagnoseFolderError), picks the password check, migrates what
// an earlier version left, and builds the hub, the router and the scheduled
// backups, which start at once. Anything that fails undoes what was opened
// before it, the lock last.
func openApp(folder string, opts appOptions) (*appInstance, error) {
	lock, err := lockFolder(folder)
	if err != nil {
		if errors.Is(err, errFolderInUse) {
			return nil, err
		}
		if hint := diagnoseFolderError(folder); hint != "" {
			return nil, fmt.Errorf("%w\n%s", err, hint)
		}
		return nil, err
	}
	a := &appInstance{folder: folder, lock: lock}
	if err := a.build(opts); err != nil {
		return nil, errors.Join(err, a.undo())
	}
	return a, nil
}

// build opens everything after the lock. On an error, undo closes what it
// opened.
func (a *appInstance) build(opts appOptions) error {
	store, err := state.NewStore(a.folder)
	if err != nil {
		if hint := diagnoseFolderError(a.folder); hint != "" {
			return fmt.Errorf("failed to initialize state store at %q: %w\n%s", a.folder, err, hint)
		}
		return fmt.Errorf("failed to initialize state store at %q: %w", a.folder, err)
	}
	a.store = store

	// Select the auth source. Fail-closed: when locked mode is set but the
	// hash is empty or malformed, refuse to open rather than silently
	// falling back to file mode (which would expose the admin endpoints to
	// whatever's in tournament.md, or to the new-tournament bootstrap path on
	// an empty install).
	var verifier mobileapp.PasswordVerifier
	if opts.lockedMode {
		v, err := mobileapp.NewBcryptVerifier(opts.passwordHash)
		if err != nil {
			return fmt.Errorf("--lock-password set but TOURNAMENT_PASSWORD_HASH invalid: %w", err)
		}
		verifier = v
		slog.Info("app: locked mode", "authSource", "TOURNAMENT_PASSWORD_HASH", "resetDisabled", true)
	} else {
		verifier = mobileapp.NewFileVerifier(store)
	}

	eng := engine.New(store)
	// Data written by a version that predates the never-empty number prefix
	// rule is migrated as it is LOADED, here, before a single request is
	// served: every competition with an empty prefix gets the derived default
	// and its pools.csv is numbered under it (engine.MigrateNumberPrefixes).
	migrated, err := eng.MigrateNumberPrefixes()
	if err != nil {
		return fmt.Errorf("migrate competitor number prefixes in %q: %w", a.folder, err)
	}
	if len(migrated) > 0 {
		slog.Info("app: assigned number prefixes to competitions saved by an earlier version", "competitions", migrated)
	}

	a.hub = mobileapp.NewHubWithLimits(mobileapp.DefaultHistorySize, opts.env.maxSSEClients)

	res := GetResources()
	if mobileapp.FrontendBundleMissing(res.GetMobileWebFS()) {
		slog.Warn("the tournament app front-end bundle is missing (web-mobile/dist lacks the two app bundles, vendor.js or app.css), so the web UI will render blank", "hint", "run make frontend/build (make go/build does it too) or use a release binary")
	}
	// The app mounts no stateless /create endpoint: "Download blank template"
	// is always GET /api/competitions/:id/export, which serves the stored draw
	// or, before the draw, the blank layout. Only `serve` mounts /create.
	r, _, limiter := mobileapp.NewRouterWithHub(store, eng, res, verifier, a.hub, opts.router)
	a.router, a.limiter = r, limiter
	if err := mobileapp.ApplyTrustedProxies(r, opts.env.trustedProxies); err != nil {
		return err
	}
	a.handler = http.HandlerFunc(a.serveHTTP)

	backupCtx, cancelBackups := context.WithCancel(context.Background())
	a.backups = &mobileapp.ScheduledBackups{Store: store}
	backupsDone := make(chan struct{})
	go func() {
		defer close(backupsDone)
		a.backups.Run(backupCtx)
	}()
	// Stops the backup job and waits for a check in progress: its first
	// check runs at once and may be writing a copy into the data folder,
	// which must be settled before the store closes. Idempotent.
	a.stopBackups = func() {
		cancelBackups()
		<-backupsDone
	}
	return nil
}

// undo closes what build opened before it failed, then lets the folder go.
func (a *appInstance) undo() error {
	var errs []error
	if a.limiter != nil {
		a.limiter.Close()
	}
	if a.hub != nil {
		a.hub.Close()
	}
	if a.store != nil {
		errs = append(errs, a.store.Close())
	}
	errs = append(errs, a.lock.Release())
	return errors.Join(errs...)
}

// Store is the open folder's store.
func (a *appInstance) Store() *state.Store { return a.store }

// Handler serves the folder: the router, counted as in flight so Close can
// wait for it. Once the folder has begun to close, a request is answered 503
// without reaching the router.
func (a *appInstance) Handler() http.Handler { return a.handler }

func (a *appInstance) serveHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.enter() {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Retry-After", "1")
		w.WriteHeader(http.StatusServiceUnavailable)
		if err := json.NewEncoder(w).Encode(map[string]string{"error": folderClosedMessage, "code": "folder_closed"}); err != nil {
			slog.Debug("app: answering a request to a closed folder failed", "err", err)
		}
		return
	}
	defer a.leave()
	a.router.ServeHTTP(&appResponseWriter{ResponseWriter: w, app: a, ctx: r.Context()}, r)
}

// enter counts a request in, unless the folder is closing.
func (a *appInstance) enter() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.closing {
		return false
	}
	a.inFlight++
	return true
}

// leave counts a request out; the last one out while Close waits tells it.
func (a *appInstance) leave() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.inFlight--
	if a.inFlight == 0 && a.idle != nil {
		close(a.idle)
		a.idle = nil
	}
}

// StopTaking stops the folder taking requests and closes the hub, which ends
// every event stream (an SSE request never ends by itself, so nothing could
// wait for it). It is the first step of Close, and `mobile-app` also runs it
// as its http.Server shuts down, so Shutdown's own wait is not held up by the
// streams. Idempotent.
func (a *appInstance) StopTaking() {
	a.mu.Lock()
	a.closing = true
	a.mu.Unlock()
	a.hub.Close()
}

// waitIdle waits until no request is in flight or ctx ends, and answers how
// many were still running.
func (a *appInstance) waitIdle(ctx context.Context) int {
	a.mu.Lock()
	if a.inFlight == 0 {
		a.mu.Unlock()
		return 0
	}
	if a.idle == nil {
		a.idle = make(chan struct{})
	}
	idle := a.idle
	a.mu.Unlock()
	select {
	case <-idle:
		return 0
	case <-ctx.Done():
		a.mu.Lock()
		defer a.mu.Unlock()
		return a.inFlight
	}
}

// Close closes the folder, in this order: stop taking requests and close the
// hub (StopTaking); wait for the requests in flight, at most
// httpShutdownTimeout (or until ctx ends); stop the rate limiter; stop the
// scheduled backups and take the closing copy (a copy only if the data
// changed since the newest one); close the store; release the folder lock. A
// request still running at the deadline then fails on the closed store,
// answered 503, and never reaches another folder. Calling Close again does
// nothing and answers what the first call answered.
func (a *appInstance) Close(ctx context.Context) error {
	return a.close(ctx, true)
}

// abandon closes the folder like Close but takes no closing copy: the server
// never served it (its listener failed), as before this was shared. It waits
// for no request: a caller that deferred it after a timed-out Shutdown has
// already given the requests the whole httpShutdownTimeout, so one still
// running fails on the closed store, answered 503, and the process exits at
// once.
func (a *appInstance) abandon() error {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	return a.close(ctx, false)
}

func (a *appInstance) close(ctx context.Context, closingCopy bool) error {
	a.closeOnce.Do(func() {
		a.StopTaking()
		waitCtx, cancel := context.WithTimeout(ctx, httpShutdownTimeout)
		if n := a.waitIdle(waitCtx); n > 0 {
			slog.Warn("app: requests still running when the folder closed; they fail on the closed folder", "folder", a.folder, "requests", n)
		}
		cancel()
		a.limiter.Close()
		// The hourly check is stopped (and a copy it was writing finished)
		// before the closing copy, so the two never write at once and the
		// closing copy compares against the check's copy.
		a.stopBackups()
		if closingCopy {
			a.backups.ShutdownCopy(ctx)
		}
		a.storeClosed.Store(true)
		a.closeErr = errors.Join(a.store.Close(), a.lock.Release())
	})
	return a.closeErr
}

// appResponseWriter is the writer a request of the folder answers through:
// once the store has closed under a request still running, its server error
// is sent as 503 (the folder closed, try again), never as a fault. It passes
// flushing, hijacking and the close notice through, which gin's event stream
// needs.
type appResponseWriter struct {
	http.ResponseWriter
	app *appInstance
	ctx context.Context
}

func (w *appResponseWriter) WriteHeader(code int) {
	if code >= http.StatusInternalServerError && w.app.storeClosed.Load() {
		code = http.StatusServiceUnavailable
	}
	w.ResponseWriter.WriteHeader(code)
}

// Unwrap lets http.ResponseController reach the server's writer.
func (w *appResponseWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *appResponseWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *appResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	return http.NewResponseController(w.ResponseWriter).Hijack()
}

// CloseNotify is the close notice gin's Context.Stream (the event stream)
// asks the writer for: it fires when the request ends, which is when the
// client goes away or the server cancels it. It uses context.AfterFunc so no
// goroutine is started on the request path.
func (w *appResponseWriter) CloseNotify() <-chan bool {
	ch := make(chan bool, 1)
	context.AfterFunc(w.ctx, func() { ch <- true })
	return ch
}
