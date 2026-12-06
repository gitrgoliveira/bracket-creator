package cmd

import (
	"log/slog"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
)

// Server tuning constants for the tournament app's HTTP listener, in launch
// mode and `mobile-app` alike. mp-663 Phase 2, closes slowloris and
// never-drains-connection vectors that the default (zero-timeout)
// http.Server inherits from r.Run.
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
	// finish before force-closing connections (and, when a folder closes,
	// before its store is closed under them). Long enough for a typical
	// CSV import to land safely, short enough that container restarts
	// don't hang.
	httpShutdownTimeout = 30 * time.Second
)

// newHTTPServer is the one http.Server the tournament app runs on, in both
// modes: it owns the timeouts and the header cap. The caller sets Addr (or
// serves a listener it opened) and starts it.
//
// Explicit timeouts (mp-663 Phase 2): r.Run uses a zero-value http.Server,
// which has no read/write/idle timeouts and no graceful-shutdown hook, so a
// single slowloris client could pin a goroutine and a descriptor forever.
// WriteTimeout is intentionally left at 0 because the SSE stream is
// unbounded; per-request write cancellation happens via
// Request.Context().Done(), which the SSE handler already selects on.
func newHTTPServer(handler http.Handler) *http.Server {
	return &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: httpReadHeaderTimeout,
		ReadTimeout:       httpReadTimeout,
		IdleTimeout:       httpIdleTimeout,
		MaxHeaderBytes:    httpMaxHeaderBytes,
	}
}

// serverEnv is what the environment sets for the app's server, in both
// modes, read once before any folder is opened.
type serverEnv struct {
	// trustedProxies (TRUSTED_PROXIES) names the proxies allowed to set a
	// request's client address (X-Forwarded-For / X-Real-IP), which the
	// per-address rate limit keys on. Empty trusts no one.
	trustedProxies []string
	// maxSSEClients (SSE_MAX_CLIENTS) caps the live event streams.
	maxSSEClients int
}

// readServerEnv reads serverEnv from the environment. A bad TRUSTED_PROXIES
// entry is an error, so startup stops before the data folder is touched
// rather than leaving the proxy untrusted (or every peer trusted) without a
// word. SSE_MAX_CLIENTS that is not a positive integer falls back to the
// default with a warning: the cap is a soft DoS mitigation, not a
// correctness gate.
func readServerEnv() (serverEnv, error) {
	proxies, err := mobileapp.ParseTrustedProxies(os.Getenv(mobileapp.TrustedProxiesEnv))
	if err != nil {
		return serverEnv{}, err
	}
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
			slog.Warn("SSE_MAX_CLIENTS not a positive integer; using default",
				"value", raw, "default", maxClients)
		}
	}
	return serverEnv{trustedProxies: proxies, maxSSEClients: maxClients}, nil
}
