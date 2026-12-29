package mobileapp

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// Body-size caps for mp-663 Phase 3. The MaxBodyBytes middleware
// enforces the actual request-size cap; the import handler's existing
// ParseMultipartForm(64<<20) is only a memory threshold for form parsing
// (parts above the threshold spill to disk rather than RAM) and does
// not by itself limit total request size. Keeping MaxImportBodyBytes
// at the same numeric value just lets the two layers reason about
// "64 MB" consistently, but the request-size cap lives here, in the
// MaxBodyBytes middleware applied to the import group in server.go.
const (
	// AnnouncementMaxBodyBytes caps POST /api/tournament/announce.
	// Worst-case JSON encoding: 200-char message × 6 bytes/escape + keys
	// ≈ 1242 bytes; 4096 gives ≈3× headroom. Applied via MaxBodyBytes
	// before AuthMiddleware on the /api announce route group in server.go.
	AnnouncementMaxBodyBytes int64 = 4096

	// ResetMaxBodyBytes caps POST /api/tournament/reset.
	// Worst-case JSON: password 256 chars × 6 bytes/escape + originatorId
	// 128 × 6 + overhead ≈ 2344 bytes; 4096 gives ≈1.7× headroom. Applied
	// inside the handler (not as group middleware) to preserve the locked-mode
	// 404 response before any body is read, a per-group cap would reveal the
	// route's existence via 413 vs 404 on locked deployments.
	ResetMaxBodyBytes int64 = 4096

	// DefaultMaxBodyBytes caps non-import admin request bodies. 1 MB is
	// far above any legitimate JSON payload on this server (the largest
	// is a competition with embedded roster ~ a few KB per player ×
	// thousands of players = low hundreds of KB) and well below the
	// point where streaming the body to BindJSON becomes a memory-
	// exhaustion vector.
	DefaultMaxBodyBytes int64 = 1 << 20 // 1 MB

	// MaxImportBodyBytes is the request-size cap for /tournament/import.
	// The handler's ParseMultipartForm(64<<20) is a memory threshold, not
	// a request-size cap, without this middleware-level limit a client
	// could stream a 10 GB body that the form parser would happily spill
	// to disk. 64 MB is sized for a worst-case full-roster CSV plus
	// metadata; raise here if real tournaments outgrow it.
	MaxImportBodyBytes int64 = 64 << 20 // 64 MB

	// SponsorMaxBodyBytes caps POST /api/sponsors (multipart logo upload).
	// The sponsor logo file itself is capped at 1 MB by in-handler check;
	// this envelope cap (2 MB) gives generous headroom for the multipart
	// boundary, form-field overhead, and the optional link/name fields
	// without letting a client stream gigabytes through the parser.
	SponsorMaxBodyBytes int64 = 2 << 20 // 2 MB

	// BrandingMaxBodyBytes caps POST /api/branding/logo (tournament logo
	// upload, mp-scf). Same rationale and size as SponsorMaxBodyBytes.
	BrandingMaxBodyBytes int64 = 2 << 20 // 2 MB
)

// SponsorMaxFileBytes is the in-handler cap on the sponsor logo file itself
// (the multipart `file` field), distinct from the envelope cap above.
// See mp-c38 plan.
const SponsorMaxFileBytes int64 = 1 << 20 // 1 MB

// BrandingMaxFileBytes is the in-handler cap on the tournament branding
// logo file itself. Kept separate from SponsorMaxFileBytes so the two
// limits can evolve independently.
const BrandingMaxFileBytes int64 = 1 << 20 // 1 MB

// MaxBodyBytes returns a Gin middleware that rejects requests whose
// body exceeds n bytes. Two checks, in order of cost:
//
//  1. Fast path, if Content-Length is set and > n, return 413 before
//     reading a single byte (defends against malicious clients that
//     truthfully advertise a huge body so we can drop them cheaply).
//  2. Defensive wrap, replace c.Request.Body with http.MaxBytesReader
//     so handlers that don't trust Content-Length (or where the client
//     lied / used chunked encoding) still trip the limit during
//     reading. Handlers that read past n get an *http.MaxBytesError
//     surfaced via c.ShouldBindJSON; a handler maps it to the same 413
//     with respondBodyTooLarge (a handler that does not answers with
//     its own error status for it).
//
// Skips GET/HEAD/OPTIONS, which carry no body a handler reads, and a DELETE
// without a body, since wrapping a missing body would surface false errors.
// A DELETE that carries one (the daihyosen and league tie-break removals read
// JSON) is capped like a POST.
func MaxBodyBytes(n int64) gin.HandlerFunc {
	return func(c *gin.Context) {
		switch c.Request.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			c.Next()
			return
		case http.MethodDelete:
			if c.Request.Body == nil || c.Request.Body == http.NoBody {
				c.Next()
				return
			}
		}
		if c.Request.ContentLength > n {
			c.AbortWithStatusJSON(http.StatusRequestEntityTooLarge, gin.H{
				"error": "request body too large",
			})
			return
		}
		c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, n)
		c.Next()
	}
}

// respondBodyTooLarge answers 413, the status MaxBodyBytes gives an honest
// Content-Length, when err is the *http.MaxBytesError a handler's body read
// hit (chunked, or a Content-Length that understated the body). It reports
// whether it answered, so a bind failure reads:
//
//	if err := c.ShouldBindJSON(&req); err != nil {
//		if respondBodyTooLarge(c, err) {
//			return
//		}
//		...
func respondBodyTooLarge(c *gin.Context, err error) bool {
	var tooLarge *http.MaxBytesError
	if !errors.As(err, &tooLarge) {
		return false
	}
	c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "request body too large"})
	return true
}

// adminGroup creates an /api route group with MaxBodyBytes(capBytes) wired
// BEFORE AuthMiddleware, enforcing the cap→auth ordering that prevents an
// unauthenticated attacker from consuming auth overhead before hitting 413.
// Use this for every protected admin sub-group so the ordering can't be
// accidentally reversed when adding new groups.
//
// In launch mode (launch true) the tournament of an empty folder is created
// from this computer only: launchBootstrapGuard sits between the cap and the
// sign-in.
func adminGroup(r *gin.Engine, capBytes int64, verifier PasswordVerifier, store *state.Store, launch bool) *gin.RouterGroup {
	g := r.Group("/api")
	g.Use(MaxBodyBytes(capBytes))
	if launch {
		g.Use(launchBootstrapGuard(verifier, store))
	}
	g.Use(AuthMiddleware(verifier, store))
	return g
}

// launchCreateLocalOnlyCode and launchCreateLocalOnlySentence are the refusal
// of a request to create the tournament of an empty folder, in launch mode,
// that does not come from the computer running the app. The SPA shows the
// sentence when it sees the code.
const (
	launchCreateLocalOnlyCode     = "create_local_only"
	launchCreateLocalOnlySentence = "Create the tournament on the computer running Bracket Creator. Other devices join it once it is created."
)

// FromThisComputer reports whether r comes from the computer running the
// server, judged as the password reset judges it: a loopback TCP peer
// (isLoopbackPeer, never a forwarded header) that addressed the server by a
// loopback name (isLoopbackHost, so a DNS-rebound page is refused). Both
// servers of a launch ask it: the router (auth-config, the bootstrap guard)
// and the launcher (its folder routes).
func FromThisComputer(r *http.Request) bool {
	return isLoopbackPeer(r) && isLoopbackHost(r)
}

// launchBootstrapGuard keeps the tournament of an empty folder for the
// computer running a launch. A launch listens on the hall network before the
// organiser has created the tournament, and AuthMiddleware lets the first
// POST or PUT /api/tournament through with no password (that request sets
// it), so without this a device in the hall could set the admin password
// first. The request must come from this computer (FromThisComputer) AND
// from the app's own page (IsSameOrigin): CORS answers every origin, so
// any web page open in the organiser's browser could otherwise post to
// localhost and claim the folder. Every other request, and the same request
// once the tournament exists, passes untouched to AuthMiddleware.
func launchBootstrapGuard(verifier PasswordVerifier, store *state.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		if !isBootstrapWrite(c) {
			c.Next()
			return
		}
		t, err := store.LoadTournament()
		if err != nil {
			c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": "failed to load tournament config"})
			return
		}
		if !tournamentUnclaimed(verifier, t) {
			c.Next()
			return
		}
		if !FromThisComputer(c.Request) || !IsSameOrigin(c.Request) {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
				"error":   launchCreateLocalOnlySentence,
				"code":    launchCreateLocalOnlyCode,
				"message": launchCreateLocalOnlySentence,
			})
			return
		}
		c.Next()
	}
}

// isBootstrapWrite reports whether c is the request that creates the
// tournament: POST or PUT /api/tournament.
func isBootstrapWrite(c *gin.Context) bool {
	return (c.Request.Method == http.MethodPut || c.Request.Method == http.MethodPost) && c.FullPath() == "/api/tournament"
}

// tournamentUnclaimed reports whether no tournament has been created yet, so
// the only request AuthMiddleware lets through is the one creating it. In
// locked mode the stored Password is always empty (auth is bcrypt from env)
// so the name+password sentinel must be suppressed, otherwise a
// legitimately-named "New Tournament" record written during locked bootstrap
// would permanently appear uninitialized (Password == "" matches).
// EnforceEmptyStoredGuard() is true only in file mode, so the compound check
// is safe in all cases: in locked mode only t == nil is unclaimed.
func tournamentUnclaimed(verifier PasswordVerifier, t *state.Tournament) bool {
	return t == nil || (verifier.EnforceEmptyStoredGuard() && t.Name == "New Tournament" && t.Password == "")
}

// requireValidCompID extracts the `:id` URL parameter and validates it
// via state.ValidateCompetitionID. Rejects:
//   - empty
//   - > 64 chars
//   - any character outside [a-zA-Z0-9_-]
//   - a leading non-alphanumeric character (so "_foo", "-foo" are
//     rejected even though "_" and "-" are allowed elsewhere in the
//     string, the regex is ^[a-zA-Z0-9][a-zA-Z0-9_-]*$)
//
// On invalid input, writes a 400 response and returns ("", false); the
// caller should `return` immediately.
//
// Every handler that reads `c.Param("id")` and passes it to
// store.compPath(id, ...) should still use this helper: compPath itself
// now enforces containment under the competitions dir (an id like
// "../../../etc/passwd" resolves to a fixed, nonexistent sentinel
// directory rather than escaping it), but doing the check here turns a
// bad id into a clear 400 instead of a confusing not-found. This is no
// longer the only thing standing between a route parameter and the
// filesystem, just the earlier and more legible one.
//
// Called from BOTH authenticated routes (handlers_competition.go gated
// by AuthMiddleware via X-Tournament-Password) AND the public viewer
// detail route (handlers_viewer.go GET /api/viewer/competitions/:id,
// no auth). Path-traversal defense therefore matters on unauthenticated
// inputs too, anyone on the network can hit the viewer route. Keep
// the regex narrow and apply at every handler entry point.
func requireValidCompID(c *gin.Context) (string, bool) {
	id := c.Param("id")
	if err := state.ValidateCompetitionID(id); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return "", false
	}
	return id, true
}

// requireExistingCompetition 404s when compID names no competition, and
// 500s on an unreadable config.md. compID has already passed
// requireValidCompID (format only), so this is the existence check that
// turns a bad id into "competition not found" instead of falling through
// to a store write that would fail with a bare, unmappable I/O error (no
// competition directory to write team-members.yaml into) -- or, for the
// public lineup GETs (bc-k404), instead of a lineup read silently
// answering an empty "nothing saved" lineup for a competition that does
// not exist at all.
func requireExistingCompetition(c *gin.Context, comps CompetitionStore, compID string) bool {
	_, ok := loadExistingCompetition(c, comps, compID)
	return ok
}

// competitionLoader is the one store method loadExistingCompetition needs, so a
// handler family whose own store interface is narrower can ask it too.
type competitionLoader interface {
	LoadCompetition(id string) (*state.Competition, error)
}

// loadExistingCompetition is requireExistingCompetition for a caller that
// also needs the competition it found.
func loadExistingCompetition(c *gin.Context, comps competitionLoader, compID string) (*state.Competition, bool) {
	comp, err := comps.LoadCompetition(compID)
	if err != nil {
		internalError(c, err)
		return nil, false
	}
	if comp == nil {
		respondCompetitionNotFound(c)
		return nil, false
	}
	return comp, true
}

// respondCompetitionNotFound answers the 404 for a competition id that names
// no competition.
func respondCompetitionNotFound(c *gin.Context) {
	c.JSON(http.StatusNotFound, gin.H{"error": "competition not found"})
}

// isSelfRunMainGatedConfigRoute reports whether the given (method, route)
// is an organiser-owned configuration/setup mutation that must remain behind
// the main-password gate even in self-run mode (mp-7h7 / Copilot #203).
//
// Self-run makes the OPERATIONAL play surface public (scoring, start, draw
// generation, and completing a competition; check-in does not exist) because there is no
// table operator. Organiser actions are NOT operational play, so the self-run
// pass-through would otherwise let an anonymous client tamper with them: the
// routes below mutate tournament setup (name/password/courts/check-in
// windows), competition setup (creation + config, seeds, a draw's swaps), make
// corrections, or destroy data (delete or invalidate a competition, discard a
// draw, reset overrides, import a tournament). There is no second password
// for any of them (operator ruling 2026-10-12: the destructive-ops password
// was removed; an admin-level action needs the admin sign-in alone), so this
// list is the ONE thing keeping each of them off the public surface. They are
// keyed by the param-free FullPath so the match is stable across path
// parameters.
//
// Completing a competition (POST /api/competitions/:id/complete) is
// deliberately NOT here: in self-run it is open like starting one (operator
// ruling 2026-10-12, "For self managed, no admin password necessary"). Nor
// are the roster add and edit (POST .../participants, PUT
// .../participants/:pid): in self-run anyone can edit the roster (operator
// ruling 2026-10-12).
//
// IMPORTANT: any NEW admin route that is not operational play MUST be added
// here, otherwise it becomes anonymously writable in self-run mode.
//
// Three team writes are deliberately public in self-run (operator decision,
// bc-dhas): the ones the public score sheet makes when a competitor names a
// bout's fighter. They are the match lineup PUT and naming a team member
// (POST .../teams/:tid/members, PUT .../members/:memberId). Their handlers
// guard an anonymous caller the way the score path does (selfRunAnonymous):
// no lineup change once the match has finished, and no renaming a member who
// already has a name. The Lineups page's other writes stay gated below.
func isSelfRunMainGatedConfigRoute(method, fullPath string) bool {
	switch method + " " + fullPath {
	case http.MethodGet + " /api/tournament", // Fix 3329406556: password field in full Tournament struct; viewer uses /api/viewer/tournament
		http.MethodPost + " /api/tournament",                                               // Fix 3329416167: re-bootstrap overwrite when tournament already exists
		http.MethodPut + " /api/tournament",                                                // tournament name/password/courts
		http.MethodPost + " /api/tournament/publish-calendar",                              // bc-pcal: showing every competition on the public calendar, organiser
		http.MethodPost + " /api/tournament/unpublish-calendar",                            // bc-pcal: taking that back, organiser
		http.MethodPost + " /api/competitions",                                             // create a competition (category), setup
		http.MethodPut + " /api/competitions/:id",                                          // edit competition config, setup
		http.MethodPost + " /api/tournament/announce",                                      // Fix 3329416176: organiser config, not operational play
		http.MethodDelete + " /api/announcements/:id",                                      // Fix 3329416176: organiser config, not operational play
		http.MethodDelete + " /api/announcements",                                          // Fix 3329416176: organiser config, not operational play
		http.MethodDelete + " /api/competitions/:id",                                       // bc-cmpw: deleting a competition, organiser, destructive
		http.MethodPost + " /api/competitions/:id/invalidate",                              // bc-cmpw: invalidating a competition, organiser, irreversible
		http.MethodDelete + " /api/competitions/:id/draw",                                  // bc-cmpw: discarding a draw, organiser, destructive
		http.MethodPost + " /api/competitions/:id/draw/swap",                               // bc-drev: two competitors trade draw places, organiser review before the start
		http.MethodGet + " /api/competitions/:id/draw/swap-candidates",                     // bc-drev: takes the competition lock and reads the draw to score every competitor against the pick
		http.MethodGet + " /api/competitions/:id/draw/swap-suggestions",                    // bc-drev: the organiser's draw review before the start, as its OpenAPI entry says
		http.MethodGet + " /api/competitions/:id/dojo-separation",                          // bc-drev: the organiser's draw review before the start, as its OpenAPI entry says
		http.MethodPost + " /api/competitions/:id/publish-draw",                            // bc-drpb: showing a draft's draw on the public pages, organiser (a self-run caller who signs in gets the route's own 409)
		http.MethodPost + " /api/competitions/:id/unpublish-draw",                          // bc-drpb: hiding it again, organiser
		http.MethodPost + " /api/competitions/:id/bracket/quarantine",                      // bc-cmpw: setting aside a damaged bracket file, organiser repair
		http.MethodGet + " /api/competitions/:id/knockout/unseated",                        // who a saved knockout leaves out, with their names, organiser
		http.MethodPost + " /api/competitions/:id/knockout/rebuild",                        // laying that knockout out again, organiser repair
		http.MethodDelete + " /api/competitions/:id/overrides",                             // bc-cmpw: resetting manual ranking overrides, organiser correction
		http.MethodPut + " /api/competitions/:id/awards",                                   // bc-cmpw: fighting-spirit awards, organiser
		http.MethodGet + " /api/competitions/:id/reveal-links",                             // the reveal keys unlock competitor names on the public pages, organiser only
		http.MethodGet + " /api/competitions/:id/reveal-links/:participantId",              // a competitor's own reveal key, organiser only, logged
		http.MethodPost + " /api/tournament/import",                                        // bc-cmpw: importing a tournament replaces its data, organiser, destructive
		http.MethodPost + " /api/competitions/:id/matches/:mid/reopen",                     // mp-gmcg: reopen a finalized kachinuki result, an organiser correction
		http.MethodPost + " /api/competitions/:id/matches/:mid/requeue-blocker-and-reopen", // mp-gmcg A4: destructive (requeues a blocker) organiser correction; same class as reopen
		http.MethodPut + " /api/competitions/:id/pools/:poolId/override-rank",              // Fix 3330080949: standings correction, organiser, not participant play
		http.MethodPost + " /api/competitions/:id/pools/:poolId/tiebreak-round",            // another individual tie-breaker round over a tie a round left level, organiser decision, the other way on beside the lots (override-rank)
		http.MethodPost + " /api/competitions/:id/competitor-status",                       // Fix 3331033814: eligibility mutation, organiser decision, not operational play
		http.MethodPost + " /api/competitions/:id/league-tiebreak",                         // a team league's supplementary tie-break bouts, organiser decision, same class as override-rank
		http.MethodDelete + " /api/competitions/:id/league-tiebreak",                       // removing them, organiser decision
		http.MethodGet + " /api/competitions/:id/export",                                   // Fix 3332740291: xlsx export, admin/CPU-heavy, not operational play
		http.MethodGet + " /api/tournament/backup",                                         // bc-bkrs: a backup holds every competition's data, organiser only
		http.MethodGet + " /api/competitions/:id/backup",                                   // bc-bkrs: same, one competition
		http.MethodPost + " /api/tournament/restore/plan",                                  // bc-bkrs: the restore's dry run, organiser only
		http.MethodPost + " /api/tournament/restore",                                       // bc-bkrs: a restore replaces the tournament's data, organiser, destructive
		http.MethodGet + " /api/tournament/backups",                                        // bc-bkrs: the kept copies, organiser only
		http.MethodGet + " /api/tournament/backups/:name",                                  // bc-bkrs: downloading a kept copy, organiser only
		http.MethodDelete + " /api/tournament/backups/:name",                               // bc-bkrs: removing a kept copy, organiser, destructive
		http.MethodGet + " /api/competitions/:id/export-results",                           // mp-i96p: results xlsx export, admin/CPU-heavy, keep gated like /export
		http.MethodPut + " /api/competitions/:id/matches/:mid/court",                       // court assignment, organiser coordination
		http.MethodPut + " /api/competitions/:id/matches/:mid/called",                      // mp-pk7t: calling a match to its shiaijo or undoing the call, organiser coordination
		http.MethodGet + " /api/competitions/:id/matches/:mid/history",                     // bc-mrgc: a match's write history, held values included; the score editors' organiser view
		http.MethodPut + " /api/competitions/:id/matches/:mid/time",                        // match time, organiser coordination
		http.MethodPost + " /api/competitions/:id/matches/bulk-score",                      // bc-dhas: organiser tooling; it skips the participant score path's self-run rules (enforceSelfRunPolicy, holdSelfReportedWriteUnderTx), so a public one would bypass them
		http.MethodPut + " /api/competitions/:id/matches/:mid/quick-score",                 // bc-dhas: same, and it replaces a match's bouts outright, finished or not
		http.MethodPut + " /api/competitions/:id/seeds",                                    // seeding, organiser pre-draw setup
		http.MethodPost + " /api/competitions/:id/competitors/:pid/reinstate",              // kiken-injury reinstatement, organiser decision
		// Self-run mode has no check-in (operator ruling 2026-10-13): the three
		// check-in writes (PUT, POST /checkin-bulk, DELETE) answer 409
		// check_in_not_in_self_run there for every caller
		// (refuseCheckInInSelfRun). Forward check-in is ungated here, so that 409
		// is what an anonymous PUT or bulk POST gets; the reversal below stays on
		// this list, so an anonymous DELETE gets the gate's 401 first. In an
		// officiated tournament the main gate covers all three.
		http.MethodDelete + " /api/competitions/:id/participants/:pid/checkin", // check-in reversal, organiser correction
		// The score sheet's own lineup and member writes are NOT here (see the
		// doc comment above); these are the Lineups page's, which the public
		// page never makes.
		http.MethodPut + " /api/competitions/:id/teams/:tid/lineups/:round",            // round lineup, Lineups page
		http.MethodDelete + " /api/competitions/:id/teams/:tid/lineups/:round",         // round lineup, Lineups page
		http.MethodDelete + " /api/competitions/:id/teams/:tid/match-lineups/:matchId", // the score sheet clears a position with the PUT, never this
		http.MethodGet + " /api/competitions/:id/team-members",                         // the public page reads team members from the viewer payload
		http.MethodDelete + " /api/competitions/:id/teams/:tid/members/:memberId",      // bc-pnum: clearing a member's name, Lineups page only
		http.MethodPost + " /api/write-sequence",                                       // bc-cdrn: a court console's waiting writes in one request, organiser only (it carries decisions too)
		http.MethodPost + " /api/competitions/:id/matches/:mid/decision",               // mp-ba3: kiken/fusenpai/fusensho/daihyosen rulings are the organiser's; a participant adds the representative bout via POST .../daihyosen and scores it on /score (bc-dhas)
		http.MethodDelete + " /api/competitions/:id/matches/:mid/kachinuki-bout",       // mp-gmcg: removing a bout is an organiser correction, same class as reopen; the participant score path gates itself via enforceSelfRunPolicy, this route does not
		http.MethodPost + " /api/sponsors",                                             // mp-c38: sponsor logo upload, organiser setup, not operational play
		http.MethodDelete + " /api/sponsors/:index",                                    // mp-c38: sponsor deletion, organiser setup, not operational play
		http.MethodPost + " /api/branding/logo",                                        // mp-scf: tournament logo upload, organiser setup, not operational play
		http.MethodDelete + " /api/branding/logo",                                      // mp-scf: tournament logo removal, organiser setup, not operational play
		// The caller picks N, so an anonymous caller could make the server build large synthetic draws on demand.
		http.MethodGet + " /api/schedule/draft-estimate",
		http.MethodGet + " /api/schedule/draft-knockout",
		http.MethodGet + " /api/schedule/calendar",                  // the calendar is the organiser planning view, and each call places every competition once (one estimate per competition), so an anonymous self-run caller must not be able to trigger it
		http.MethodGet + " /api/schedule/calendar/preview",          // the calendar is the organiser planning view, and each call places every competition once (one estimate per competition), so an anonymous self-run caller must not be able to trigger it
		http.MethodGet + " /api/competitions/:id/schedule/estimate", // bc-pcal: the organiser's estimate, whose assumed entry count no public page may show
		http.MethodGet + " /api/competitions/:id/schedule/clashes",  // the organiser's clash warning; no public page reads it
		http.MethodGet + " /api/courts/:court/control",              // bc-sseq FR9: who runs each shiaijo is the court consoles', organiser only
		http.MethodPut + " /api/courts/:court/control",              // bc-sseq FR9: claiming or taking a shiaijo, organiser only
		http.MethodDelete + " /api/courts/:court/control",           // bc-sseq FR9: releasing it, organiser only
		http.MethodGet + " /api/network/addresses",                  // the court address dialog: the server's own addresses on the hall network, organiser only
		http.MethodGet + " /api/update",                             // bc-updn: whether a newer release is out or this one was withdrawn, organiser only
		http.MethodGet + " /api/tournament/address-status",          // bc-qrmv: names this computer's network addresses, organiser only
		http.MethodPost + " /api/tournament/address-confirm",        // bc-qrmv: "This address is right", organiser only
		http.MethodPost + " /api/tournament/print-records",          // bc-qrpr: recording a posters print, organiser only
		http.MethodDelete + " /api/tournament/print-records",        // bc-qrpr: "I have reprinted them", organiser only
		http.MethodPost + " /api/tournament/check-codes",            // bc-qrpt: a phone-test code, bound to this computer's addresses, organiser only
		http.MethodPost + " /api/print/:type":                       // mp-w87e: PDF export, admin/CPU-heavy, not operational play
		return true
	default:
		return false
	}
}

// selfRunAnonymous reports whether a request reaching a write that is public
// in self-run comes from a participant: the tournament is self-run and the
// request's X-Tournament-Password is EMPTY, as the public page always sends
// it. The handlers that call it hold such a caller to the self-run limits and
// leave an organiser, who sends the password, free of them. A password that is
// sent but wrong is neither: it is an organiser holding a stale one, answered
// 401 as AuthMiddleware answers it on a gated route (respondInvalidPassword),
// rather than refused with a participant's sentence telling them to ask the
// tournament organizer. ok is false when the response has been written (that
// 401, or an answer that could not be worked out), so the caller stops. Fails
// closed on a tournament that cannot be loaded.
func selfRunAnonymous(c *gin.Context, tl TournamentLoader, verifier PasswordVerifier) (anonymous, ok bool) {
	t, err := tl.LoadTournament()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "failed to load tournament config"})
		return false, false
	}
	if t == nil || t.Mode != state.TournamentModeSelfRun {
		return false, true
	}
	password := c.GetHeader("X-Tournament-Password")
	if password == "" {
		return true, true
	}
	valid, verr := verifier.Verify(password)
	if verr != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "auth verification failed"})
		return false, false
	}
	if !valid {
		respondInvalidPassword(c)
		return false, false
	}
	return false, true
}

// respondInvalidPassword answers a request whose X-Tournament-Password is
// wrong, on a gated route (AuthMiddleware) and on one that is public in
// self-run (selfRunAnonymous) alike.
func respondInvalidPassword(c *gin.Context) {
	c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "invalid admin password"})
}

// AuthMiddleware gates admin endpoints behind the X-Tournament-Password
// header. The actual credential check is delegated to the PasswordVerifier
// so file-based and locked (bcrypt-env-var) modes share a single middleware.
//
// The store reference is needed for the "uninitialized tournament"
// bootstrap branch, that gate fires when no tournament.md exists and we
// must let through the very first POST /api/tournament. The verifier
// owns the policy: file verifier allows anonymous bootstrap (no
// credential exists yet); bcrypt verifier requires the env-var password
// even at bootstrap so an internet-exposed fresh deployment can't be
// race-claimed by a network-reachable attacker.
func AuthMiddleware(verifier PasswordVerifier, store *state.Store) gin.HandlerFunc {
	return func(c *gin.Context) {
		t, err := store.LoadTournament()
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "failed to load tournament config"})
			c.Abort()
			return
		}

		// If no tournament config exists yet (or it's the default blank one in file mode),
		// only allow creating one (tournamentUnclaimed).
		if tournamentUnclaimed(verifier, t) {
			if !isBootstrapWrite(c) {
				c.JSON(http.StatusForbidden, gin.H{"error": "tournament not configured yet"})
				c.Abort()
				return
			}
			if verifier.AllowsFileBootstrap() {
				// File mode: no credential exists on disk yet; let the
				// CreateTournament POST through unauthenticated and the
				// operator picks the password as part of the body.
				c.Next()
				return
			}
			// Locked mode: the env-var hash IS the credential from
			// request 1. Require the header even at bootstrap so a
			// network-reachable attacker can't race-claim the initial
			// tournament record on a fresh deployment.
			ok, verr := verifier.Verify(c.GetHeader("X-Tournament-Password"))
			if verr != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "auth verification failed"})
				c.Abort()
				return
			}
			if !ok {
				respondInvalidPassword(c)
				return
			}
			c.Next()
			return
		}

		// Self-run mode (mp-7h7): skip the main-password gate for operational
		// routes (scoring, check-in, start, generate draw, etc.),
		// there is no dedicated table operator, so participants drive their own
		// flow.
		//
		// Exception, organiser routes stay main-gated even in self-run mode
		// (see isSelfRunMainGatedConfigRoute). These routes mutate
		// organiser-owned setup (tournament name/password/courts/check-in
		// windows; competition creation and config), make corrections,
		// or destroy data (delete/invalidate a competition, discard a draw,
		// reset overrides, import), as opposed to the operational play surface
		// participants drive. Without this carve-out the pass-through would
		// expose them to anonymous callers in self-run (Copilot #203). The SPA
		// always sends the main password as X-Tournament-Password on admin
		// mutations, so for the organiser who created the tournament this is
		// transparent; only an anonymous client (no main password) is blocked.
		//
		// Officiated mode (the default) skips this block entirely → no regression.
		//
		// Note: LoadTournament already calls ApplyTournamentDefaults and
		// normalises unknown values, so t.Mode is always a canonical value
		// ("officiated" or "self-run") at this point. Comparing explicitly
		// against TournamentModeSelfRun is both necessary and sufficient.
		if t.Mode == state.TournamentModeSelfRun && !isSelfRunMainGatedConfigRoute(c.Request.Method, c.FullPath()) {
			c.Next()
			return
		}

		// Defense-in-depth for the F4 sentinel-into-auth-field scenario
		// (file mode only). The plaintext comparison done by the file
		// verifier is satisfied vacuously when both sides are "", an
		// unauthenticated client sending no `X-Tournament-Password`
		// header would match an empty stored password and reach c.Next().
		// The POST + PUT handlers in handlers_tournament.go block writes
		// that would land an empty Password through the API, but an
		// operator who manually edits tournament.md (or any out-of-band
		// write bypassing the handlers) could still land an empty
		// Password on disk. The uninitialized branch above only covers
		// the literal "New Tournament" + empty case, a real-named
		// tournament with empty Password is a misconfiguration, and
		// refusing to authorize is the safer fail-closed choice. The
		// 403 message tells the operator to fix the password rather than
		// the misleading 401 ("invalid admin password", which
		// would imply the request is wrong, not the server state).
		//
		// In locked mode the stored Password is irrelevant (auth comes
		// from the bcrypt env-var hash), so this guard is suppressed via
		// verifier.EnforceEmptyStoredGuard(), otherwise it would 403
		// every request whenever the operator leaves the on-disk
		// password empty (or migrates from a fresh install).
		//
		// Recovery (file mode): since this branch returns 403 BEFORE
		// the password check OR the uninitialized-bootstrap branch can
		// run, there's no API path to fix the password (the bootstrap
		// exception only matches the literal "New Tournament" default
		// name). Operator can either repair the file out-of-band, OR
		// use the new POST /api/tournament/reset endpoint (added with
		// the locked-password mode work) which is unauthenticated by
		// design and writes a new Password to the existing record.
		if verifier.EnforceEmptyStoredGuard() && t.Password == "" {
			c.JSON(http.StatusForbidden, gin.H{"error": "tournament misconfigured: password is not set"})
			c.Abort()
			return
		}

		ok, verr := verifier.Verify(c.GetHeader("X-Tournament-Password"))
		if verr != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "auth verification failed"})
			c.Abort()
			return
		}
		if !ok {
			respondInvalidPassword(c)
			return
		}

		c.Next()
	}
}
