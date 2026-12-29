package mobileapp

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"log"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// retiredAdminPasswordHashEnv held the bcrypt hash of the destructive-ops
// password in locked mode. That password was removed (operator ruling
// 2026-10-12: an admin-level action needs the admin sign-in alone), so the
// variable is read only to say it is ignored: a deployment that still sets
// it starts and works exactly as one that does not.
const retiredAdminPasswordHashEnv = "TOURNAMENT_ADMIN_PASSWORD_HASH"

// mobileWebRoot is the embedded-resources subdirectory the mobile-app SPA is
// served from. Shared between the fs.Sub call below and FrontendBundleMissing
// (frontend_bundle.go) so the two can't drift on which root they check.
const mobileWebRoot = "web-mobile"

// noteRetiredAdminPasswordHash logs, once per router, that
// TOURNAMENT_ADMIN_PASSWORD_HASH is set but no longer used. It never fails
// startup: the value is simply ignored.
func noteRetiredAdminPasswordHash() {
	if os.Getenv(retiredAdminPasswordHashEnv) != "" {
		slog.Info("mobile-app: " + retiredAdminPasswordHashEnv +
			" is set but no longer used; admin actions need only the admin password")
	}
}

// NewRouter wires the mobile-app gin engine. The returned *gin.Engine
// is the HTTP handler; the returned *Hub is exposed so the caller
// (cmd/mobile_app.go) can call Hub.Close() from a graceful-shutdown
// hook, without that, http.Server.Shutdown would block forever on
// the long-lived SSE goroutines. The returned *APIRateLimiter should
// also be closed on shutdown to stop the per-IP cleanup goroutine.
func NewRouter(store *state.Store, eng *engine.Engine, res *resources.Resources, verifier PasswordVerifier) (*gin.Engine, *Hub, *APIRateLimiter) {
	return NewRouterWithHub(store, eng, res, verifier, NewHub(), RouterOptions{})
}

// RouterOptions is how the server the router runs in is set up, as far as
// the router's own routes need to know it. The zero value is a `mobile-app`
// whose address is not known, with the schedule feature off.
type RouterOptions struct {
	// ScheduleEnabled is sourced from ENABLE_TOURNAMENT_SCHEDULE (mp-fwce)
	// and reported by GET /api/auth-config.
	ScheduleEnabled bool
	// ListenAddress is the host the server listens on (`--bind`, or
	// "0.0.0.0" in launch mode); empty means every interface, as net.Listen
	// reads it. GET /api/network/addresses judges from it whether another
	// device can reach the server.
	ListenAddress string
	// Port is the port the server listens on, which every address
	// GET /api/network/addresses answers carries.
	Port int
	// Launch is true when the server was started by a bare run (the
	// double-click launch) rather than by `mobile-app`: the page is told so
	// before any request (the bc-launch meta tag, WithLaunchMeta) and by
	// auth-config's launch block, and only this computer may create the
	// tournament of an empty folder (launchBootstrapGuard).
	Launch bool
	// OpenFolder is the tournament folder a launch has open, told only to a
	// page on this computer (auth-config's launch block).
	OpenFolder string
	// Updates is the process's update checker, which GET /api/update reads;
	// nil (no checker) answers that the check is off.
	Updates UpdateSource

	// tournamentIDs reads the open tournament's id for auth-config; set by
	// NewRouterWithHub, nil (no id told) where a test registers the route
	// on its own.
	tournamentIDs tournamentIDSource
}

// NewRouterWithHub is the testable / configurable variant, pass a
// pre-built Hub (e.g. one with NewHubWithLimits) instead of constructing
// the default. cmd/mobile_app.go uses this to apply the SSE_MAX_CLIENTS
// override; tests use it to inject a small-capacity hub. opts says how the
// server is set up (RouterOptions).
func NewRouterWithHub(store *state.Store, eng *engine.Engine, res *resources.Resources, verifier PasswordVerifier, hub *Hub, opts RouterOptions) (*gin.Engine, *Hub, *APIRateLimiter) {
	gin.SetMode(gin.ReleaseMode)
	r := gin.Default()
	// Trust no proxy by default: gin.Default() trusts every peer's
	// X-Forwarded-For / X-Real-IP, which let any device claim a new address
	// on each request and slip past the per-address rate limit.
	// cmd/mobile_app.go names the trusted proxies from TRUSTED_PROXIES
	// (ApplyTrustedProxies).
	if err := r.SetTrustedProxies(nil); err != nil {
		slog.Error("mobile-app: clearing trusted proxies failed", "err", err)
	}

	if verifier == nil {
		verifier = NewFileVerifier(store)
	}

	noteRetiredAdminPasswordHash()

	// A restore a crash stopped before its last step left
	// prefixes-pending.json: give those competitions their new number
	// prefixes before the server serves (bc-bkrs). On a failure the file
	// stays and the next start tries again.
	if warnings, err := ResolveRestoredPrefixes(store, eng); err != nil {
		slog.Warn("mobile-app: restored competitions' number prefixes not reassigned; retried at the next start", "err", err)
	} else {
		for _, w := range warnings {
			slog.Warn("mobile-app: restored competition: "+w.Message, "competition", w.CompetitionID)
		}
	}
	if err := ResolveRestoredRequeues(store, eng); err != nil {
		slog.Warn("mobile-app: restored running matches not returned to queue; retried at the next start", "err", err)
	}

	// Enable CORS
	r.Use(func(c *gin.Context) {
		c.Writer.Header().Set("Access-Control-Allow-Origin", "*")
		c.Writer.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		c.Writer.Header().Set("Access-Control-Allow-Headers", "Origin, Content-Type, Content-Length, Accept-Encoding, X-CSRF-Token, Authorization, X-Tournament-Password, X-Confirm-Password, "+tournamentIDHeader+", "+revealKeyHeader)
		// Every answer names the build that gave it (bc-evts F2).
		c.Writer.Header().Set(BuildHeader, AppBuild())
		// The viewer reads name the newest event they already hold
		// (bc-sseq FR3), which a page reads to skip a refetch.
		c.Writer.Header().Set("Access-Control-Expose-Headers", BuildHeader+", "+eventSeqHeader+", "+eventRunHeader)

		if c.Request.Method == "OPTIONS" {
			c.AbortWithStatus(204)
			return
		}
		c.Next()
	})

	// Compress the JSON answers of /api/* for callers that accept gzip
	// (bc-sseq FR2). Registered after CORS so a preflight never reaches it;
	// the event stream is skipped by path inside.
	r.Use(GzipMiddleware())

	// Health check
	r.GET("/health", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok"})
	})

	rateLimitVal := 5000.0
	if val, exists := os.LookupEnv("API_RATE_LIMIT"); exists {
		if parsed, err := strconv.ParseFloat(val, 64); err == nil && parsed > 0 {
			rateLimitVal = parsed
		} else {
			slog.Warn("mobile-app: invalid API_RATE_LIMIT (must be > 0), falling back to default", "val", val)
		}
	}

	burstVal := 10000
	if val, exists := os.LookupEnv("API_RATE_LIMIT_BURST"); exists {
		if parsed, err := strconv.Atoi(val); err == nil && parsed > 0 {
			burstVal = parsed
		} else {
			slog.Warn("mobile-app: invalid API_RATE_LIMIT_BURST (must be > 0), falling back to default", "val", val)
		}
	}

	slog.Info("mobile-app: api rate limit configured", "globalRate", rateLimitVal, "globalBurst", burstVal, "perIPRate", DefaultPerIPRate, "perIPBurst", DefaultPerIPBurst)

	// Two-layer rate limiting for API endpoints:
	//   1. Per-IP: prevents a single client from starving others (100 req/s default)
	//   2. Global: circuit breaker for total server capacity (5000 req/s default)
	// Both layers are zero-config with automatic cleanup of idle IP entries.
	// The phone test's public link (/check/:code) is limited the same way,
	// so its codes cannot be guessed at speed.
	apiLimiter := NewAPIRateLimiter(rateLimitVal, burstVal)
	apiRateLimiter := apiLimiter.Middleware()
	r.Use(func(c *gin.Context) {
		if p := c.Request.URL.Path; strings.HasPrefix(p, "/api/") || strings.HasPrefix(p, "/check/") {
			apiRateLimiter(c)
		} else {
			c.Next()
		}
	})

	// A request naming another tournament than the one open here
	// (X-Tournament-Id) is refused other_tournament, on every /api route,
	// reads and the event ticket included, and before the sign-in, so a
	// device holding another tournament's password is told which is wrong
	// rather than asked to sign in (tournament_id.go). The hub's hello and
	// auth-config read the same id.
	tournamentIDs := storeTournamentIDs{store: store, verifier: verifier}
	r.Use(tournamentIDGuard(tournamentIDs))
	hub.attachTournamentIDs(tournamentIDs)
	opts.tournamentIDs = tournamentIDs

	// The audience judge and the name masks (bc-hnam), one instance shared
	// by every public read and the event stream, so a competition's mask is
	// built once for all of them. It checks the password with the verifier
	// the server was started with (in locked mode behind a digest cache).
	names := newPublicNames(store, verifier)
	hub.attachPublicNames(names)
	// Who runs each shiaijo: one registry per router, reached by the claim
	// routes and, through the hub and restore handler, by the whole-tournament
	// replacements that free every shiaijo, and by the score and decision
	// doors, which judge a court console's write for the court's standing
	// (judgeCourtStanding, write_tag.go).
	courts := newCourtControlRegistry(store, hub)
	hub.attachCourtControl(courts)

	// SSE Events endpoint. Each stream is answered for the audience of the
	// single-use ticket it is opened with (POST /api/events/ticket, which
	// judges the caller's headers), or for the public without one.
	r.GET("/api/events", hub.HandleEvents())
	r.POST("/api/events/ticket", hub.HandleEventTicket())

	// Public viewer endpoints
	viewer := r.Group("/api/viewer")
	{
		registerViewerHandlers(viewer, store, eng, names, hub)
		registerDisplayHandlers(viewer, store, names, hub)
	}

	// Stateless schedule estimator, no auth, no state-store access.
	// Registered directly under /api so the path matches the canonical
	// CLI web-server route exactly (T147a, T152a). Shared by both
	// `make run` and `make run-mobile` frontends.
	api := r.Group("/api")
	RegisterScheduleHandlers(api)
	RegisterVersionHandlers(api)
	// GET /api/time: server clock for offset learning (timestamp reconciliation).
	RegisterTimeHandlers(api)

	// Public read-only endpoints for resources whose GET is unauthenticated
	// (same contract as /api/viewer/*). The write paths for each are on the
	// admin group below.
	//
	// GET /competitions/:id/competitor-status, eligibility state is
	// derivable from public match results; viewer/display surfaces need it
	// without admin credentials.
	// GET /competitions/:id/teams/:tid/lineups/:round,
	// .../match-lineups/:matchId and .../lineup-in-force/:matchId, lineup
	// assignments are visible to coaches and spectators; AdminLineup loads
	// them before the operator has entered the admin password.
	// The reads that name competitors take the audience judge (bc-hnam).
	registerPublicEligibilityHandlers(api, store, names)
	registerPublicLineupHandlers(api, store, store, eng, names)
	registerPublicSwissHandlers(api, store, eng, names)
	registerPublicLeagueHandlers(api, eng, names)
	RegisterPublicAnnouncementHandlers(api, store)
	RegisterPublicRegistrationHandlers(api, store, hub)
	RegisterPublicSponsorHandlers(api, store)
	// The built front end (web-mobile/dist) and the content hash that names
	// its directory, /dist/<hash>/. One validator per ROUTER, computed on
	// first use rather than at startup, and captured by the handlers that
	// need it (the default logo's redirect here, the static files below).
	// sync.OnceValue keeps the laziness (nothing hashes unless something
	// asks) without the package-level Once+string this used to need: those
	// made a per-router value process-global, so a second FS root or an
	// alternate asset dir would silently share one validator, and every test
	// touching the headers had to reset package state or leak a consumed memo
	// into whatever ran next.
	mobileFS := res.GetMobileWebFS()
	subFS, subErr := fs.Sub(mobileFS, mobileWebRoot)
	assetETag := sync.OnceValue(func() string {
		// A nil FS has nothing to hash, and fs.Sub accepts it without error.
		if mobileFS == nil || subErr != nil {
			return ""
		}
		return buildAssetETag(subFS)
	})
	RegisterPublicBrandingHandlers(api, store, func() string { return builtAssetPath(assetPrefix(assetETag()), "logo.jpeg") })
	registerPublicLeagueTiebreakHandlers(api, eng, store, names)

	// Public password-reset + auth-config endpoints. Both must live
	// outside the admin group; /reset is the recovery path for a
	// forgotten admin password (so requiring the password to use it
	// would be useless), and /auth-config lets the SPA discover whether
	// reset is enabled (locked mode disables it). Both 404 / return
	// inert payloads when locked mode is active, see handlers_reset.go
	// and handlers_auth_config.go.
	RegisterResetHandlers(api, store, verifier, hub)
	RegisterAuthConfigHandlers(api, verifier, opts)

	// Admin API endpoints (protected). Split into three sub-groups by
	// expected body size so the body cap fires BEFORE AuthMiddleware at
	// the right granularity for each endpoint tier:
	//
	//   adminTinyBody  (4 KB), /tournament/announce
	//   adminSmallBody (1 MB), all other admin JSON endpoints
	//   adminLargeBody (64 MB), /tournament/import (CSV upload)
	//
	// Use adminGroup() to wire each group; it enforces the cap→auth ordering
	// so new groups can't accidentally reverse it.
	adminTinyBody := adminGroup(r, AnnouncementMaxBodyBytes, verifier, store, opts.Launch)
	RegisterAnnouncementHandlers(adminTinyBody, store, hub)

	// The address status: whether the printed QR codes still reach this
	// server (bc-qrmv, bc-qrpr), and the phone test's live codes (bc-qrpt).
	// Both are held here so a whole-tournament replacement (a new tournament,
	// a restore) forgets this computer's address checks, codes included.
	addresses := newAddressStatus(store, listInterfaceAddresses, hub)
	checkCodes := newCheckCodeRegistry()
	addressChecks := addressChecksReset{codes: checkCodes, checks: addresses}
	registerCheckRoute(r, checkCodes, store, hub)

	adminSmallBody := adminGroup(r, DefaultMaxBodyBytes, verifier, store, opts.Launch)
	RegisterTournamentHandlers(adminSmallBody, store, hub, verifier, addressChecks)
	registerCalendarVisibilityHandlers(adminSmallBody, store, hub)
	RegisterCourtControlHandlers(adminSmallBody, courts)
	RegisterAddressStatusHandlers(adminSmallBody, addresses)
	RegisterCheckCodeHandlers(adminSmallBody, addresses, checkCodes)
	// The addresses other devices in the hall open (the court address
	// dialog); organiser only, and on the self-run gated list.
	RegisterNetworkHandlers(adminSmallBody, opts)
	// What the update check knows; organiser only, unlike GET /api/version,
	// and on the self-run gated list.
	RegisterUpdateHandlers(adminSmallBody, opts.Updates)
	// Deleting a competition or a kept backup asks for the password again
	// (X-Confirm-Password); this middleware judges only the routes in
	// confirmedRoutes, after the sign-in, and covers only the routes below.
	adminSmallBody.Use(RequireConfirmPassword(verifier))
	RegisterCompetitionHandlers(adminSmallBody, store, eng, hub)
	RegisterDrawReviewHandlers(adminSmallBody, store, eng, hub)
	RegisterRevealLinkHandlers(adminSmallBody, store)
	RegisterDraftEstimateHandlers(adminSmallBody, store, eng)
	RegisterDraftKnockoutHandlers(adminSmallBody, store, eng)
	RegisterCalendarHandlers(adminSmallBody, store, eng)
	RegisterParticipantHandlers(adminSmallBody, store, eng, hub)
	RegisterMatchHandlers(adminSmallBody, eng, store, store, hub, verifier, store)
	RegisterMatchHistoryHandler(adminSmallBody, store)
	RegisterCourtCallHandler(adminSmallBody, eng, store, hub)
	RegisterDecisionHandlers(adminSmallBody, eng, store, store, hub)
	// A court's waiting writes in one request (bc-cdrn): each part is
	// replayed through r, so it passes every middleware above as a request
	// of its own.
	registerWriteSequenceHandler(adminSmallBody, r)
	RegisterEligibilityHandlers(adminSmallBody, store, eng, hub)
	RegisterReinstateHandler(adminSmallBody, eng, hub)
	RegisterLineupHandlers(adminSmallBody, store, store, store, hub, store, verifier, eng)
	// The lineup a kachinuki match started with is kept as the match's own
	// (engine/kachinuki_opener.go): announced like every lineup write, so the
	// lineup screens showing the match read it again.
	store.OnStartLineupKept(func(compID, teamID, matchID string) {
		hub.Broadcast(EventLineupUpdated, lineupUpdatedPayload(compID, teamID, matchID))
	})
	RegisterSquadHandlers(adminSmallBody, store, store, hub, store, verifier, eng)
	RegisterDaihyosenHandlers(adminSmallBody, eng, store, hub, store, verifier)
	RegisterLeagueTiebreakHandlers(adminSmallBody, eng, store, hub)
	RegisterSwissHandlers(adminSmallBody, store, eng, hub)

	// PDF export, POST body is effectively empty (type in URL param only);
	// uses DefaultMaxBodyBytes for consistency with the other admin JSON tier.
	RegisterPrintHandlers(adminSmallBody, store, eng, hub)
	RegisterExportResultsHandlers(adminSmallBody, store, eng)
	// Backups (bc-bkrs): after the confirm middleware above, so the delete is judged.
	RegisterBackupHandlers(adminSmallBody, store)

	adminLargeBody := adminGroup(r, MaxImportBodyBytes, verifier, store, opts.Launch)
	RegisterImportHandlers(adminLargeBody, store, eng, hub)
	// The restore asks for the password again; Use covers only the routes
	// registered after it, so the import above is not judged.
	adminLargeBody.Use(RequireConfirmPassword(verifier))
	RegisterRestoreHandlers(adminLargeBody, store, eng, hub, verifier, courts, addressChecks)

	// Sponsor uploads (mp-c38), multipart logo upload needs envelope
	// headroom for the file plus boundary/form-field overhead; so it gets
	// its own 2 MB group separate from the 1 MB JSON tier. DELETE rides
	// on the same group; a DELETE sends no body, and one that did would be
	// capped like a POST (MaxBodyBytes).
	adminSponsorBody := adminGroup(r, SponsorMaxBodyBytes, verifier, store, opts.Launch)
	RegisterSponsorHandlers(adminSponsorBody, store, hub)

	// Tournament branding logo (mp-scf), same 2 MB envelope as sponsors.
	adminBrandingBody := adminGroup(r, BrandingMaxBodyBytes, verifier, store, opts.Launch)
	RegisterBrandingHandlers(adminBrandingBody, store, hub)

	// Static files & SPA Fallback
	if spa := spaHandler(res, store, opts.Launch); spa != nil {
		r.NoRoute(spa)
	}

	return r, hub, apiLimiter
}

// NewSPAHandler serves the app's own files: index.html with its preview tags
// (and the launch tag when launch is true), the built files under /dist/
// with their caching policy (gzip-compressed to a browser that takes it),
// and index.html for any other page path (the SPA fallback). It is what the
// router answers for a path no route holds, and what the launcher serves
// before a folder is open, where store is nil (the page then carries the
// default preview). A path under /api/ is a 404 here, never the page.
// With no web-mobile files embedded every path is a 404.
func NewSPAHandler(res *resources.Resources, store *state.Store, launch bool) http.Handler {
	e := gin.New()
	if err := e.SetTrustedProxies(nil); err != nil {
		slog.Error("mobile-app: clearing trusted proxies failed", "err", err)
	}
	if spa := spaHandler(res, store, launch); spa != nil {
		e.NoRoute(spa)
	}
	return e
}

// spaHandler is NewSPAHandler's handler as the router registers it; nil
// (logged) when the web-mobile files are not embedded.
func spaHandler(res *resources.Resources, store *state.Store, launch bool) gin.HandlerFunc {
	mobileFS := res.GetMobileWebFS()
	subFS, err := fs.Sub(mobileFS, mobileWebRoot)
	if err != nil {
		log.Printf("Warning: web-mobile directory not found: %v", err)
		return nil
	}
	// One validator per handler, computed on first use rather than at
	// startup, and captured by the handler below. sync.OnceValue keeps the
	// laziness (nothing hashes unless a static asset is actually requested)
	// without the package-level Once+string this used to need: those made a
	// per-router value process-global, so a second FS root or an alternate
	// asset dir would silently share one validator, and every test touching
	// the headers had to reset package state or leak a consumed memo into
	// whatever ran next.
	assetETag := sync.OnceValue(func() string { return buildAssetETag(subFS) })
	// The built files' gzip forms, made once each (static_compress.go).
	gz := newStaticGzip(subFS)
	// A launch tells the page so in the page itself (WithLaunchMeta), so
	// it knows before any request answers.
	indexPage := func(data []byte) []byte {
		if launch {
			return WithLaunchMeta(data)
		}
		return data
	}
	// Custom handler to serve from embedded FS with SPA fallback
	return func(c *gin.Context) {
		path := c.Request.URL.Path

		// API routes should not fallback to index.html
		if strings.HasPrefix(path, "/api/") {
			c.JSON(http.StatusNotFound, gin.H{"error": "API route not found"})
			return
		}

		// Try to serve file from embedded FS
		filePath := strings.TrimPrefix(path, "/")
		if filePath == "" {
			filePath = "index.html"
		}

		// index.html gets server-rendered link-preview meta tags injected
		// from live tournament state (mp-p9o8). Handle it before the generic
		// file server so the static bytes are never served bare.
		if filePath == "index.html" {
			if data, rerr := fs.ReadFile(subFS, "index.html"); rerr == nil {
				serveIndexHTML(c, indexPage(data), store, assetPrefix(assetETag()))
				return
			}
		}

		// A module under a build's own directory, /dist/<prefix>/ (see
		// staticCacheControlScoped): the current build's is served from
		// dist/ with the prefix stripped, and any other is a 404, never the
		// page, which a module import cannot use.
		scoped := false
		if rest, ok := strings.CutPrefix(filePath, "dist/"); ok {
			if seg, tail, found := strings.Cut(rest, "/"); found && isAssetPrefixSegment(seg) {
				if current := assetPrefix(assetETag()); current == "" || seg != current {
					c.String(http.StatusNotFound, "Not found")
					return
				}
				filePath, scoped = "dist/"+tail, true
				c.Request.URL.Path = "/" + filePath
			}
		}

		// Check if file exists in FS
		info, err := fs.Stat(subFS, filePath)
		if err == nil && !info.IsDir() {
			// File exists, serve it. http.ServeContent honours the ETag we
			// set here against the request's If-None-Match, so an unchanged
			// build answers 304 without a body. A built file goes
			// compressed to a browser that takes gzip.
			setStaticCacheHeaders(c, assetETag(), filePath, scoped)
			if strings.HasPrefix(filePath, "dist/") && serveStaticGzip(c, gz, filePath, assetETag()) {
				return
			}
			fileServer := http.FileServer(http.FS(subFS))
			fileServer.ServeHTTP(c.Writer, c.Request)
			return
		}

		// Anything else under /dist/ (a file the build does not have, a
		// folder such as fonts/) is a 404, never the page and never a
		// folder listing: a script, stylesheet or font cannot use either.
		if strings.HasPrefix(filePath, "dist/") {
			c.String(http.StatusNotFound, "Not found")
			return
		}

		// If it's a sub-route (SPA), serve index.html
		// (but only if it doesn't look like a file request with an extension)
		ext := filepath.Ext(filePath)
		if ext == "" || ext == ".html" {
			data, err := fs.ReadFile(subFS, "index.html")
			if err == nil {
				serveIndexHTML(c, indexPage(data), store, assetPrefix(assetETag()))
				return
			}
		}

		c.String(http.StatusNotFound, "Not found")
	}
}

// LaunchMetaTag is the tag a launch's page carries in its <head>: the page
// reads it before it sends a request, so it knows it is in launch mode (the
// folder page, the "not open yet" page) even while no request has answered.
const LaunchMetaTag = `<meta name="bc-launch" content="1">`

// WithLaunchMeta returns index.html with LaunchMetaTag added to its <head>.
// Both servers of a launch use it: the router once a folder is open, and the
// launcher before one is. A page with no </head> is returned unchanged.
func WithLaunchMeta(page []byte) []byte {
	head := strings.Index(string(page), "</head>")
	if head == -1 {
		return page
	}
	out := make([]byte, 0, len(page)+len(LaunchMetaTag)+5)
	out = append(out, page[:head]...)
	out = append(out, "    "+LaunchMetaTag+"\n"...)
	return append(out, page[head:]...)
}

// buildAssetETag is the validator for the compiled front-end under /dist/.
//
// Derived from the CONTENT of the embedded assets, not from the build version.
// version.GetVersion() reads an embedded string that on a development branch is
// the branch name: it does not change when you rebuild, so using it here would
// serve a developer stale JavaScript after every recompile — the exact failure
// this policy exists to prevent. Hashing the bytes is correct in development
// and in release alike, and stays stable across restarts of the same binary.
//
// Computed once per process, lazily, on the first /dist/ request: one walk and
// SHA-256 over ~1.2 MB, single-digit milliseconds, off the startup path.
//
// It also names the build's own module directory (assetPrefix), served
// immutable (staticCacheControlScoped); the ETag turns any revalidation into a
// 0-byte 304.
//
// Before this, http.FileServer over embed.FS emitted no Cache-Control, no ETag
// and no Last-Modified (embed's zero modtime makes ServeContent omit it), so a
// browser had nothing to revalidate against and re-downloaded the whole
// front-end on EVERY page load — measured at 1.17 MB across 69 files, none
// served from cache. The "?v=N" query strings on some script tags were busting
// a cache that never existed.
func buildAssetETag(subFS fs.FS) string {
	h := sha256.New()
	// WalkDir is deterministic (lexical order), so the same tree always
	// hashes to the same value.
	err := fs.WalkDir(subFS, "dist", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, rerr := fs.ReadFile(subFS, path)
		if rerr != nil {
			return rerr
		}
		// hash.Hash.Write never returns an error (its documented contract).
		h.Write([]byte(path))
		h.Write(b)
		return nil
	})
	if err != nil {
		// No validator is better than a wrong one: returning "" makes
		// setStaticCacheHeaders skip the ETag, so responses simply go back
		// to being uncacheable rather than cacheable-and-stale.
		log.Printf("mobileapp: hashing /dist for the asset ETag failed, assets will not be cacheable: %v", err)
		return ""
	}
	return fmt.Sprintf("%q", hex.EncodeToString(h.Sum(nil))[:16])
}

// staticCacheControlScoped is the caching policy for a compiled module served
// from the build's own directory, /dist/<prefix>/, where <prefix> is the content
// hash of the whole front-end (assetPrefix, buildAssetETag: never commit.txt,
// which two development builds of one commit share). The page is no-store and
// names every module there (withAssetPrefix), and every import inside a module
// is relative, so a module's imports resolve under the same prefix: a module at
// such a path never changes, and a load makes no request for one it holds
// (bc-evts stage 3 review 3, F3). That keeps both rulings: the page and its code
// always come from one build (operator decision S2 a; within the old five-minute
// window a reload paired the new page with the previous build's modules, review
// 2 R7), and a load costs no round of conditional requests (mp-6o1a, 34d358a2:
// "no-cache" made one per module, 69 per load, on a slow link). A prefix that is
// not the current build's is a 404 (NewRouterWithHub), never the page.
//
// staticCacheControlUnscoped is the policy for a plain /dist/ path, which only a
// page whose content hash could not be made names: the old five-minute window.

// setStaticCacheHeaders applies the caching policy to a compiled asset: scoped
// when it was asked for under the build's own directory.
// Only /dist/ is covered: index.html is deliberately no-store (it carries
// server-rendered meta tags), and uploaded branding/sponsor images set their
// own policy in their handlers.
func setStaticCacheHeaders(c *gin.Context, etag, filePath string, scoped bool) {
	if !strings.HasPrefix(filePath, "dist/") {
		return
	}
	if etag == "" {
		return
	}
	if scoped {
		c.Header("Cache-Control", staticCacheControlScoped)
	} else {
		c.Header("Cache-Control", staticCacheControlUnscoped)
	}
	c.Header("ETag", etag)
}

// assetPrefixSegmentLen is the length of a build-scoped module directory's
// name: buildAssetETag's 16 hex characters.
const assetPrefixSegmentLen = 16

// builtAssetPath is the URL of a file of the built front end (web-mobile/dist)
// under the build's own directory, /dist/<prefix>/<name>, which is served
// immutable. With no prefix (the content hash could not be made) it is the
// copy the binary keeps at the root, /<name>, which only the favicon and the
// default logo have.
func builtAssetPath(prefix, name string) string {
	if prefix == "" {
		return "/" + name
	}
	return "/dist/" + prefix + "/" + name
}

// assetPrefix is the name of the build's own module directory, /dist/<prefix>/:
// the content hash of the compiled front-end (buildAssetETag) without its
// quotes, "" when it could not be made.
func assetPrefix(etag string) string {
	return strings.Trim(etag, `"`)
}

// isAssetPrefixSegment reports whether a path segment under /dist/ has the
// shape of a build's module directory (16 lowercase hex characters). The one
// folder web-mobile/dist holds is fonts/, so such a segment is never a real one.
func isAssetPrefixSegment(seg string) bool {
	if len(seg) != assetPrefixSegmentLen {
		return false
	}
	for _, r := range seg {
		if (r < '0' || r > '9') && (r < 'a' || r > 'f') {
			return false
		}
	}
	return true
}

const (
	staticCacheControlScoped   = "public, max-age=31536000, immutable"
	staticCacheControlUnscoped = "public, max-age=300"
)
