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

	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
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

type mobileAppOptions struct {
	folder      string
	bindAddress string
	port        int
	lockedMode  bool
	// noUpdateCheck is --no-update-check.
	noUpdateCheck bool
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

	cmd.Flags().BoolVar(&o.noUpdateCheck, noUpdateCheckFlag, false, noUpdateCheckUsage)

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

func (o *mobileAppOptions) run(cmd *cobra.Command, args []string) (runErr error) {
	lockedMode, err := resolveLockedMode(cmd, o.lockedMode)
	if err != nil {
		return err
	}
	o.lockedMode = lockedMode

	// TRUSTED_PROXIES and SSE_MAX_CLIENTS (readServerEnv). A bad proxy entry
	// stops startup here, before the data folder is touched, rather than
	// being silently ignored.
	env, err := readServerEnv()
	if err != nil {
		return err
	}

	// NO_UPDATE_CHECK and UPDATE_CHECK_URL: a bad value stops startup here too.
	updates, err := buildUpdateCheck(o.noUpdateCheck, os.Getenv)
	if err != nil {
		return err
	}

	slog.Info("mobile-app: initializing",
		"tournamentDataDir", o.folder,
		"bind", o.bindAddress,
		"port", o.port,
		"lockedMode", o.lockedMode,
		"updateCheck", updates.Enabled(),
	)

	// ENABLE_TOURNAMENT_SCHEDULE feature flag (mp-fwce). Default OFF;
	// truthy values ("1", "true", "yes", "on") enable the admin schedule card.
	scheduleEnabled := parseScheduleEnabled(os.Getenv(ScheduleEnabledEnv))
	slog.Info("mobile-app: schedule feature flag", "scheduleEnabled", scheduleEnabled)

	// The folder is opened (and locked: a second server on it stops here),
	// checked and migrated before the server binds, so a folder it cannot
	// serve is refused before anything listens.
	app, err := openApp(o.folder, appOptions{
		lockedMode:   o.lockedMode,
		passwordHash: os.Getenv("TOURNAMENT_PASSWORD_HASH"),
		env:          env,
		router: mobileapp.RouterOptions{
			ScheduleEnabled: scheduleEnabled,
			ListenAddress:   o.bindAddress,
			Port:            o.port,
			Updates:         updates,
		},
	})
	if err != nil {
		return err
	}
	// Close the folder on every way out of run: the scheduled backup's first
	// check runs at once and may be writing a copy into the data folder,
	// which must be settled before run returns (a test's TempDir cleanup
	// found it still writing), and the folder lock must be let go. A clean
	// shutdown closes it first, with its closing copy; this one then returns
	// that close's stored error. A failed close that run already returns
	// (cobra prints it) is not logged again; any other is logged here.
	defer func() {
		if closeErr := app.abandon(); closeErr != nil && !errors.Is(runErr, closeErr) {
			slog.Error("mobile-app: closing the data folder failed", "err", closeErr)
		}
	}()
	defer updates.start(context.Background())()
	slog.Info("mobile-app: starting", "bind", o.bindAddress, "port", o.port, "tournamentDataDir", app.Store().GetFolder())
	slog.Info("mobile-app: trusted proxies", "trustedProxies", env.trustedProxies)

	srv := newHTTPServer(app.Handler())
	srv.Addr = o.bindAddress + ":" + strconv.Itoa(o.port)
	// Shutdown waits for active requests to finish, but SSE handlers loop
	// forever on the per-client channel and on the request context.
	// StopTaking closes the hub, which closes each client channel, so the
	// per-connection streaming goroutine returns (the `case msg, ok:= <-ch`
	// arm sees !ok). Without this, Shutdown hangs until httpShutdownTimeout
	// elapses on every SIGTERM.
	srv.RegisterOnShutdown(app.StopTaking)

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
		// Every request has finished: close the folder, with its closing
		// copy (appInstance.Close).
		if err := app.Close(ctx); err != nil {
			return err
		}
		slog.Info("mobile-app: shutdown complete")
		return nil
	case err := <-serveErr:
		// The listener never served, so Shutdown never ran: the deferred
		// abandon closes the folder, taking no closing copy.
		return err
	}
}

func init() {
	rootCmd.AddCommand(newMobileAppCmd())
}
