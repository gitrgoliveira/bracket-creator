package cmd

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/spf13/cobra"
)

// ScheduleEnabledEnv is the env var that enables the "Tournament schedule"
// feature in the SPA admin UI. Truthy values: "1", "true", "yes", "on"
// (case-insensitive). Anything else / unset = false (default OFF). mp-fwce.
const ScheduleEnabledEnv = "ENABLE_TOURNAMENT_SCHEDULE"

// parseScheduleEnabled returns true when the env var value is one of the
// canonical truthy strings ("1", "true", "yes", "on"), case-insensitive.
func parseScheduleEnabled(val string) bool {
	switch strings.ToLower(strings.TrimSpace(val)) {
	case "1", "true", "yes", "on":
		return true
	}
	return false
}

// Server tuning constants for the mobile-app HTTP listener. mp-663 Phase 2,
// closes slowloris and never-drains-connection vectors that the default
// (zero-timeout) http.Server inherits from r.Run.
const (
	// httpReadHeaderTimeout caps how long the server waits for the request
	// line + headers. Defends against slowloris-header attacks where a
	// client trickles one byte every few seconds.
	httpReadHeaderTimeout = 10 * time.Second
	// httpReadTimeout caps how long the body read may take. POST bodies
	// on this server are JSON (small) or CSV import (~MBs); 30s allows
	// the import on a slow link but kills indefinite slow uploads.
	httpReadTimeout = 30 * time.Second
	// httpIdleTimeout closes keep-alive connections that sit idle. Bounds
	// the file-descriptor commitment per idle client.
	httpIdleTimeout = 120 * time.Second
	// httpMaxHeaderBytes caps request header size, defends against
	// header-bombs (1 MB is generous; default is 1 MB but explicit is
	// clearer).
	httpMaxHeaderBytes = 1 << 20
	// httpShutdownTimeout is how long we wait for in-flight requests to
	// finish before force-closing connections. Long enough for a typical
	// CSV import to land safely, short enough that container restarts
	// don't hang.
	httpShutdownTimeout = 30 * time.Second
)

type mobileAppOptions struct {
	folder      string
	bindAddress string
	port        int
	lockedMode  bool
}

func newMobileAppCmd() *cobra.Command {
	o := &mobileAppOptions{}

	cmd := &cobra.Command{
		Use:          "mobile-app",
		Short:        "serves the tournament management web app",
		SilenceUsage: true,
		RunE:         o.run,
	}

	folder := os.Getenv("TOURNAMENT_DATA_DIR")
	if folder == "" {
		folder = "."
	}
	cmd.Flags().StringVarP(&o.folder, "folder", "f", folder, "folder to store tournament state (env: TOURNAMENT_DATA_DIR)")

	bindAddress := os.Getenv("BIND_ADDRESS")
	if bindAddress == "" {
		bindAddress = "localhost"
	}
	cmd.Flags().StringVarP(&o.bindAddress, "bind", "b", bindAddress, "bind address (env: BIND_ADDRESS)")

	portStr := os.Getenv("PORT")
	port := 8080
	if portStr != "" {
		if p, err := strconv.Atoi(portStr); err == nil {
			port = p
		}
	}
	cmd.Flags().IntVarP(&o.port, "port", "p", port, "port number (env: PORT)")

	// --lock-password switches the server into "locked" auth mode,
	//   * /api/tournament/reset returns 404
	//   * GET /api/auth-config reports mode=locked, resetEnabled=false
	//   * Authentication compares X-Tournament-Password against a bcrypt
	//     hash supplied via the TOURNAMENT_PASSWORD_HASH env var. The
	//     on-disk tournament.md password is ignored.
	// The flag is recommended for any internet-exposed deployment; for
	// local/private use the default (unlocked) behavior keeps the
	// recovery-via-/reset path available.
	cmd.Flags().BoolVar(&o.lockedMode, "lock-password", false,
		"disable POST /api/tournament/reset (SPA /reset page still shows a disabled message) and authenticate via bcrypt hash from TOURNAMENT_PASSWORD_HASH")

	cmd.AddCommand(newMobileAppBackupCmd())
	cmd.AddCommand(newMobileAppRestoreCmd())

	return cmd
}

// resolveLockedMode answers whether locked mode is on: the --lock-password
// flag when it was set on the command line (or cmd is nil), else the
// LOCK_PASSWORD env var when it is non-empty, else the flag's value.
// strconv.ParseBool accepts the same set of values as Go's strconv package
// (1/t/T/TRUE/true/True/0/f/F/FALSE/false/False) and returns an error for
// anything else, so LOCK_PASSWORD=True or LOCK_PASSWORD=1 work, while
// LOCK_PASSWORD=yes or LOCK_PASSWORD=enabled are rejected with a clear
// message rather than silently ignored.
func resolveLockedMode(cmd *cobra.Command, flagValue bool) (bool, error) {
	if cmd == nil || cmd.Flags().Changed("lock-password") {
		return flagValue, nil
	}
	raw := os.Getenv("LOCK_PASSWORD")
	if raw == "" {
		return flagValue, nil
	}
	v, err := strconv.ParseBool(raw)
	if err != nil {
		return false, fmt.Errorf("LOCK_PASSWORD=%q: unrecognised boolean value (accepted: 1/t/T/TRUE/true/True or 0/f/F/FALSE/false/False)", raw)
	}
	return v, nil
}

func (o *mobileAppOptions) run(cmd *cobra.Command, args []string) error {
	lockedMode, err := resolveLockedMode(cmd, o.lockedMode)
	if err != nil {
		return err
	}
	o.lockedMode = lockedMode

	// TRUSTED_PROXIES names the proxies allowed to set a request's client
	// address (X-Forwarded-For / X-Real-IP), which the per-address rate
	// limit keys on. Unset trusts no one. A bad entry stops startup here,
	// before the store is opened, rather than being silently ignored.
	trustedProxies, err := mobileapp.ParseTrustedProxies(os.Getenv(mobileapp.TrustedProxiesEnv))
	if err != nil {
		return err
	}

	slog.Info("mobile-app: initializing",
		"tournamentDataDir", o.folder,
		"bind", o.bindAddress,
		"port", o.port,
		"lockedMode", o.lockedMode,
	)
	store, err := state.NewStore(o.folder)
	if err != nil {
		if hint := diagnoseFolderError(o.folder); hint != "" {
			return fmt.Errorf("failed to initialize state store at %q: %w\n%s", o.folder, err, hint)
		}
		return fmt.Errorf("failed to initialize state store at %q: %w", o.folder, err)
	}

	// Select the auth source. Fail-closed: when --lock-password is set
	// but TOURNAMENT_PASSWORD_HASH is empty or malformed, refuse to
	// start rather than silently falling back to file mode (which would
	// expose the admin endpoints to whatever's in tournament.md, or to
	// the new-tournament bootstrap path on an empty install).
	var verifier mobileapp.PasswordVerifier
	if o.lockedMode {
		hash := os.Getenv("TOURNAMENT_PASSWORD_HASH")
		v, err := mobileapp.NewBcryptVerifier(hash)
		if err != nil {
			return fmt.Errorf("--lock-password set but TOURNAMENT_PASSWORD_HASH invalid: %w", err)
		}
		verifier = v
		slog.Info("mobile-app: locked mode", "authSource", "TOURNAMENT_PASSWORD_HASH", "resetDisabled", true)
	} else {
		verifier = mobileapp.NewFileVerifier(store)
	}

	slog.Info("mobile-app: starting", "bind", o.bindAddress, "port", o.port, "tournamentDataDir", store.GetFolder())
	eng := engine.New(store)

	// Data written by a version that predates the never-empty number prefix
	// rule is migrated as it is LOADED, here, before a single request is
	// served: every competition with an empty prefix gets the derived default
	// and its pools.csv is numbered under it (engine.MigrateNumberPrefixes).
	migrated, err := eng.MigrateNumberPrefixes()
	if err != nil {
		return fmt.Errorf("migrate competitor number prefixes in %q: %w", o.folder, err)
	}
	if len(migrated) > 0 {
		slog.Info("mobile-app: assigned number prefixes to competitions saved by an earlier version", "competitions", migrated)
	}

	// SSE subscriber cap is configurable via SSE_MAX_CLIENTS to handle
	// deployments with unusually high viewer counts; non-numeric values
	// silently fall back to the default rather than failing startup,
	// the cap is a soft DoS mitigation, not a correctness gate.
	maxClients := mobileapp.DefaultMaxSSEClients
	if raw := os.Getenv("SSE_MAX_CLIENTS"); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v > 0 {
			maxClients = v
		} else {
			// slog.Warn escapes attribute values through its encoder
			// (text/JSON), so a malicious env var like `1\nFAKE LOG
			// ENTRY` lands as a quoted attribute value rather than
			// splitting into a second log line. Verified against the
			// default handler (no slog.SetDefault anywhere in the tree):
			// the newline is emitted as a literal \n inside value="...",
			// on a single output line.
			slog.Warn("mobile-app: SSE_MAX_CLIENTS not a positive integer; using default",
				"value", raw, "default", maxClients)
		}
	}
	hub := mobileapp.NewHubWithLimits(mobileapp.DefaultHistorySize, maxClients)

	// ENABLE_TOURNAMENT_SCHEDULE feature flag (mp-fwce). Default OFF;
	// truthy values ("1", "true", "yes", "on") enable the admin schedule card.
	scheduleEnabled := parseScheduleEnabled(os.Getenv(ScheduleEnabledEnv))
	slog.Info("mobile-app: schedule feature flag", "scheduleEnabled", scheduleEnabled)

	res := GetResources()
	if mobileapp.FrontendBundleMissing(res.GetMobileWebFS()) {
		slog.Warn("the tournament app front-end bundle is missing (web-mobile/dist lacks the two app bundles, vendor.js or app.css), so the mobile-app web UI will render blank", "hint", "run make frontend/build (make go/build does it too) or use a release binary")
	}
	r, _, apiLimiter := mobileapp.NewRouterWithHub(store, eng, res, verifier, hub, scheduleEnabled)
	if err := mobileapp.ApplyTrustedProxies(r, trustedProxies); err != nil {
		apiLimiter.Close()
		return err
	}
	slog.Info("mobile-app: trusted proxies", "trustedProxies", trustedProxies)

	// The app mounts no stateless /create endpoint: "Download blank template"
	// is always GET /api/competitions/:id/export, which serves the stored draw
	// or, before the draw, the blank layout. Only `serve` mounts /create.

	// Explicit http.Server with timeouts (mp-663 Phase 2). r.Run uses a
	// zero-value http.Server, which has no read/write/idle timeouts and
	// no graceful-shutdown hook, a single slowloris client can pin a
	// goroutine + fd forever, and SIGTERM kills in-flight requests mid-
	// response. WriteTimeout is intentionally left at 0 because the SSE
	// stream is unbounded; per-request write cancellation happens via
	// Request.Context().Done() which the SSE handler already selects on.
	srv := &http.Server{
		Addr:              o.bindAddress + ":" + strconv.Itoa(o.port),
		Handler:           r,
		ReadHeaderTimeout: httpReadHeaderTimeout,
		ReadTimeout:       httpReadTimeout,
		IdleTimeout:       httpIdleTimeout,
		MaxHeaderBytes:    httpMaxHeaderBytes,
	}

	// Close the SSE hub on shutdown, Shutdown waits for active requests
	// to finish, but SSE handlers loop forever on the per-client channel
	// and on the request context. Closing the hub closes each client
	// channel, which makes the per-connection streaming goroutine return
	// (the `case msg, ok:= <-ch` arm sees !ok). Without this, Shutdown
	// hangs until httpShutdownTimeout elapses on every SIGTERM.
	srv.RegisterOnShutdown(hub.Close)
	// Stop the per-IP rate limiter cleanup goroutine.
	srv.RegisterOnShutdown(apiLimiter.Close)

	backupCtx, cancelBackups := context.WithCancel(context.Background())
	srv.RegisterOnShutdown(cancelBackups)
	scheduledBackups := &mobileapp.ScheduledBackups{Store: store}
	backupsDone := make(chan struct{})
	go func() {
		defer close(backupsDone)
		scheduledBackups.Run(backupCtx)
	}()
	// Stop the backup job and wait for a check in progress, on every way out
	// of run: its first check runs at once and may be writing a copy into the
	// data folder, which must be settled before run returns (a test's TempDir
	// cleanup found it still writing). Both steps are idempotent, so the
	// shutdown path below calls it early too. The job never waits on the
	// server, and Shutdown never waits on the job, so neither can hold the
	// other up.
	stopBackups := func() {
		cancelBackups()
		<-backupsDone
	}
	defer stopBackups()

	serveErr := make(chan error, 1)
	go func() {
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr <- err
			return
		}
		serveErr <- nil
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	// Defer unregistration so BOTH exit paths (clean shutdown OR
	// listener error) drop the signal subscription. Without this the
	// shutdown branch left sigCh registered with the signal package,
	// leaking the channel reference if run() is invoked multiple times
	// in the same process (notably from tests). Idempotent, signal.Stop
	// on an already-stopped channel is a no-op.
	defer signal.Stop(sigCh)

	select {
	case sig := <-sigCh:
		slog.Info("mobile-app: shutting down", "signal", sig.String(), "deadline", httpShutdownTimeout)
		ctx, cancel := context.WithTimeout(context.Background(), httpShutdownTimeout)
		defer cancel()
		if err := srv.Shutdown(ctx); err != nil {
			slog.Error("mobile-app: shutdown error", "err", err)
			return err
		}
		// Drain the listener goroutine so deferred cleanup completes. After a
		// clean Shutdown it reports nil (ListenAndServe returns
		// http.ErrServerClosed); anything else is a real listener failure.
		if err := <-serveErr; err != nil {
			slog.Error("mobile-app: listener error during shutdown", "err", err)
			return err
		}
		// The hourly check is stopped (and a copy it was writing finished)
		// before the shutdown copy, so the two never write at once and the
		// shutdown copy compares against the check's copy.
		stopBackups()
		scheduledBackups.ShutdownCopy(ctx)
		slog.Info("mobile-app: shutdown complete")
		return nil
	case err := <-serveErr:
		// The listener never served, so Shutdown never ran: the deferred
		// stopBackups stops the backup job and waits for it.
		return err
	}
}

func init() {
	rootCmd.AddCommand(newMobileAppCmd())
}
