package cmd

import (
	"context"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"github.com/gitrgoliveira/bracket-creator/internal/cmd/version"
	"github.com/gitrgoliveira/bracket-creator/internal/launcher"
	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
	"github.com/gitrgoliveira/bracket-creator/internal/update"
)

// How the check for a newer release is switched off when the program starts:
// the option for a person, the variable for a container. It applies to
// `mobile-app` and to launch mode.
const (
	noUpdateCheckFlag  = "no-update-check"
	noUpdateCheckUsage = "never ask GitHub whether a newer release exists (env: NO_UPDATE_CHECK)"
	// NoUpdateCheckEnv is the variable; any true value switches the check off.
	NoUpdateCheckEnv = "NO_UPDATE_CHECK"
	// UpdateCheckURLEnv names another address to read the releases from, on
	// this computer only. It is for capturing screenshots and for tests.
	UpdateCheckURLEnv = "UPDATE_CHECK_URL"
)

// newUpdateChecker makes the checker that asks api ("" for GitHub). The tests
// replace it (TestMain), so none of them reaches the network.
var newUpdateChecker = func(api string) *update.Checker {
	return &update.Checker{API: api, Running: version.GetVersion()}
}

// updateCheck is the process's one update check: every folder it opens reads
// it (mobileapp.RouterOptions.Updates) and the tray switches it
// (launcher.TrayConfig.Updates).
type updateCheck struct {
	*update.Checker
	// locked is set when a start option switched the check off: it then never
	// starts, so no request leaves whatever is switched later.
	locked bool
}

var (
	_ launcher.UpdateSwitch  = (*updateCheck)(nil)
	_ mobileapp.UpdateSource = (*updateCheck)(nil)
)

// buildUpdateCheck makes the update check from the start option (off) and the
// environment; it asks nothing before start. A NO_UPDATE_CHECK or
// UPDATE_CHECK_URL that cannot be used is an error, so startup stops rather
// than go on asking GitHub against the host's wish without a word.
func buildUpdateCheck(off bool, getenv func(string) string) (*updateCheck, error) {
	if raw := getenv(NoUpdateCheckEnv); raw != "" {
		v, err := strconv.ParseBool(raw)
		if err != nil {
			return nil, fmt.Errorf("%s=%q: unrecognised boolean value (accepted: 1/t/T/TRUE/true/True or 0/f/F/FALSE/false/False)", NoUpdateCheckEnv, raw)
		}
		off = off || v
	}
	api, err := updateCheckAPI(getenv(UpdateCheckURLEnv))
	if err != nil {
		return nil, err
	}
	u := &updateCheck{Checker: newUpdateChecker(api), locked: off}
	if off {
		u.SetEnabled(false)
	}
	return u, nil
}

// updateCheckAPI reads UPDATE_CHECK_URL: "" (GitHub) when it is not set, else
// an http or https address on this computer. Any other address is refused, so
// the app never asks anyone but GitHub.
func updateCheckAPI(raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	u, err := url.Parse(raw)
	if err == nil && (u.Scheme == "http" || u.Scheme == "https") {
		switch u.Hostname() {
		case "127.0.0.1", "::1", "localhost":
			return strings.TrimRight(raw, "/"), nil
		}
	}
	return "", fmt.Errorf("%s=%q: only an http or https address on this computer is accepted (127.0.0.1, [::1] or localhost)", UpdateCheckURLEnv, raw)
}

// Locked reports whether a start option switched the check off for this run.
func (u *updateCheck) Locked() bool { return u.locked }

// start runs the check beside the server until ctx ends or stop is called;
// stop waits for it to end.
func (u *updateCheck) start(ctx context.Context) (stop func()) {
	if u.locked {
		return func() {}
	}
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		u.Run(ctx)
	}()
	return func() {
		cancel()
		<-done
	}
}
