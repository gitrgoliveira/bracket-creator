package mobileapp

import (
	"errors"
	"fmt"
	"log"
	"log/slog"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// tournamentResponse is the wire shape for POST/PUT /api/tournament
// (bc-pnum ruling 3). state.Tournament itself carries no Competitions
// field: competitions are a separate on-disk collection under
// tournament-data/competitions/, not tournament.md front matter, so it has
// no place in that struct. The embedded pointer promotes every Tournament
// field to the JSON top level (the same technique the roster-PUT response
// uses, handlers_competition.go's `struct { *state.Competition; Warnings
// []... }`), so the wire shape is a flat tournament object with
// "competitions" as a sibling key, exactly what a bare state.Tournament
// response looked like except for that one added key.
type tournamentResponse struct {
	versionedTournament
	Competitions []*state.Competition `json:"competitions"`
}

// versionedTournament is a tournament on the wire with the version of its
// settings (state.TournamentVersion) beside its fields: the GET answers, and
// the copy a stale PUT is refused with. A save sends the version back as
// tournamentVersion, so a save made against an older copy is refused
// (tournament_changed) instead of writing over a newer one.
type versionedTournament struct {
	*state.Tournament
	TournamentVersion string `json:"tournamentVersion"`
}

func withTournamentVersion(t *state.Tournament) versionedTournament {
	return versionedTournament{Tournament: t, TournamentVersion: state.TournamentVersion(t)}
}

// errTournamentChanged refuses a PUT /api/tournament whose tournamentVersion
// is not the stored settings' version.
var errTournamentChanged = errors.New("tournament changed")

// buildTournamentResponse wraps t with its competitions list. Every handler
// that returns a tournament object to the SPA builds its response through
// this rather than returning t bare, closing the gap the create flow
// hit: its onCreated used to hand the raw POST
// response straight to setTournament with "competitions" absent from the
// JSON entirely (Go omits a struct with no such field, it does not even
// serialise as null), crashing every render path that reads
// tournament.competitions.length before the next full load() reconciled it
// via app.jsx's OWN separate GET /api/viewer/competitions fetch.
//
// A listing failure degrades to an empty list rather than failing the
// whole response: the tournament write itself already landed by the time
// this runs (both callers build the response AFTER a successful save), and
// the SPA re-derives the authoritative list on its next load() regardless
// -- failing the create/update outright over a secondary listing read
// would be a worse outcome than serving a temporarily-empty list.
func buildTournamentResponse(t *state.Tournament, store *state.Store) tournamentResponse {
	comps, err := loadAllCompetitions(store)
	if err != nil {
		log.Printf("mobileapp: buildTournamentResponse: loadAllCompetitions: %v", err)
		comps = []*state.Competition{}
	}
	return tournamentResponse{versionedTournament: withTournamentVersion(t), Competitions: comps}
}

// validateDateDMY validates that `date` is either empty or a syntactically
// AND semantically valid day in DD-MM-YYYY format. Uses Go's time-parsing
// reference layout `02-01-2006` which catches both shape errors and
// out-of-range days (Feb 31, 32-01-2026, etc.). Also enforces the same
// year range that the frontend validator applies (see admin_helpers.jsx
// MIN_YEAR/MAX_YEAR, kept in lockstep with helper.MinDateYear /
// helper.MaxDateYear) so direct API callers can't persist a year the UI
// then refuses to display or save against. Shared helper used by
// tournament + competition + import write paths to keep the canonical
// format invariant in one place.
func validateDateDMY(date string) error {
	if date == "" {
		return nil
	}
	parsed, err := time.Parse("02-01-2006", date)
	if err != nil {
		return fmt.Errorf("date must be DD-MM-YYYY")
	}
	if year := parsed.Year(); year < helper.MinDateYear || year > helper.MaxDateYear {
		return fmt.Errorf("date year must be between %d and %d", helper.MinDateYear, helper.MaxDateYear)
	}
	return nil
}

// validateCourtLabels checks that each entry in courts is a non-empty
// single character (the spec-documented format, see Tournament.courts
// in specs/openapi.yaml). Used as a shared check for both tournament
// and competition courts. Caller decides whether empty courts is
// acceptable: validateCourts rejects empty (tournament must have at
// least one court to run anything); validateCompetitionCourts accepts
// empty, because for a competition an empty list MEANS "inherit the
// tournament's shiaijo" -- resolveCompetitionCourts materialises it
// before anything validates or stores it.
func validateCourtLabels(courts []string) error {
	if len(courts) > helper.MaxCourts {
		return fmt.Errorf("courts must be <= %d, got %d", helper.MaxCourts, len(courts))
	}
	seen := make(map[string]bool, len(courts))
	for i, label := range courts {
		if label == "" {
			return fmt.Errorf("courts[%d]: court label cannot be empty", i)
		}
		// Reject whitespace-only labels. Pre-fix, the `label == ""`
		// check above and the single-character check below both passed
		// for a label like " " (single space), `label != ""` is true
		// and `len([]rune(" ")) == 1`. The label then propagated to
		// disk and became a React `key={cc}` value, schedule
		// `byCourt[m.court]` bucket key, and filter value. Visually
		// blank but structurally distinct from "", broke the admin's
		// court-filter dropdown and produced an unnamed schedule
		// column. The admin UI's auto-generated A,B,C... labels can't
		// produce whitespace, so this is defense-in-depth against
		// direct API/import payloads.
		if strings.TrimSpace(label) == "" {
			return fmt.Errorf("courts[%d]: court label cannot be whitespace-only", i)
		}
		// Spec: single-character labels. The bracket-generator's
		// CourtLabel helper produces "A"..."Z" exactly. Multi-character
		// labels (e.g. "AA") would break downstream Excel layout and
		// the viewer's "shiaijo" abbreviation.
		// state.IsCourtLabel is the one rule, shared with the posters'
		// court keys; the two checks above only word its blank cases.
		if !state.IsCourtLabel(label) {
			return fmt.Errorf("courts[%d]: court label %q must be a single character", i, label)
		}
		// Reject duplicate labels. The frontend uses court labels as
		// identity keys: `<div key={cc}>` per-court rendering, filter
		// values, the schedule view's `byCourt[m.court]` bucket map.
		// Duplicates collapse the byCourt map (two courts' matches end
		// up in one lane) and trigger React duplicate-key warnings.
		// The admin UI's AdminEditTournament generates courts via
		// `Array.from({length: n}, (_, i) => String.fromCharCode(65 + i))`
		// so duplicates can't arise via the form, but direct API/import
		// payloads bypass that, defense-in-depth at the validator.
		if seen[label] {
			return fmt.Errorf("courts[%d]: duplicate court label %q", i, label)
		}
		seen[label] = true
	}
	return nil
}

// validateCourts is the strict tournament-level check: between 1 and
// helper.MaxCourts entries, each a single
// non-empty character. Direct API callers can't bypass the admin UI's
// per-form checks (admin_setup.jsx AdminEditTournament caps at MAX_COURTS
// client-side, but a hand-crafted POST /tournament with 50 courts or
// multi-character labels was previously persisted as-is).
func validateCourts(courts []string) error {
	if err := helper.ValidateCourts(len(courts)); err != nil {
		return err
	}
	return validateCourtLabels(courts)
}

// compMatchLoader hands the court-removal guard a competition's matches. It is
// a parameter rather than a store call so the guard stays a pure predicate over
// (competitions, matches) and can be tested without a data directory.
type compMatchLoader func(compID string) ([]state.MatchResult, *state.Bracket, error)

// loadCompMatches reads a competition's pool matches and bracket, treating a
// missing file as empty: a competition that has not been drawn yet simply has
// no matches to strand. Both court-removal guards need exactly this pair and
// both used to spell the two not-exist tolerances out themselves.
func loadCompMatches(store *state.Store, compID string) ([]state.MatchResult, *state.Bracket, error) {
	poolMatches, perr := store.LoadPoolMatches(compID)
	if perr != nil && !os.IsNotExist(perr) {
		return nil, nil, fmt.Errorf("load pool matches %s: %w", compID, perr)
	}
	bracket, berr := store.LoadBracket(compID)
	if berr != nil && !os.IsNotExist(berr) {
		return nil, nil, fmt.Errorf("load bracket %s: %w", compID, berr)
	}
	return poolMatches, bracket, nil
}

// compMatchesFrom binds a store into the loader the guard takes.
func compMatchesFrom(store *state.Store) compMatchLoader {
	return func(compID string) ([]state.MatchResult, *state.Bracket, error) {
		return loadCompMatches(store, compID)
	}
}

// courtsRemovedBy returns the shiaijo the incoming list DROPS from the stored
// one, in stored order. It is what makes the shrink guard a guard on the
// REQUEST rather than on the state of the world: a court that is missing from
// both lists was already missing before this request, so no update can be
// blamed for it.
func courtsRemovedBy(stored, incoming []string) []string {
	if len(stored) == 0 {
		return nil
	}
	keep := make(map[string]bool, len(incoming))
	for _, cc := range incoming {
		keep[cc] = true
	}
	var removed []string
	for _, cc := range stored {
		if keep[cc] {
			continue
		}
		removed = append(removed, cc)
	}
	return removed
}

// competitionsBlockingCourtRemoval is the pure half of the shrink guard: it
// reports the competitions that this request would ORPHAN, i.e. those still
// assigned a shiaijo the incoming list REMOVES from the stored one.
//
// Why refuse rather than prune. Dropping a court from tournament.md used to
// leave every competition's own list untouched, so a competition assigned
// A–D silently kept D after the venue shrank to A–C. D then had no operator
// view (/admin/shiaijo/:court is built from the tournament list) while the
// draw and the schedule estimate happily kept using it, and the settings
// screen rendered only the three pills it could find while storing four,
// showing one thing and saving another. Of the three possible mechanisms:
//
//   - prune on read hides the divergence without fixing the stored value,
//     so the draw still uses the orphan;
//   - prune on write silently drops a shiaijo a competition may be actively
//     running on, which is the worst outcome mid-event;
//   - refusing the tournament update tells the operator exactly which
//     competition holds the court and changes nothing behind their back.
//
// The comparison is stored-vs-incoming, never competition-vs-incoming alone.
// A competition can already hold a shiaijo the venue does not have (nothing
// enforced the subset before this rule existed, and tournament-data survives a
// binary upgrade), and such an orphan is not this request's doing. Judging the
// competition against the incoming list alone made EVERY tournament write fail
// while one existed: renaming the tournament, fixing the venue address,
// changing branding, rotating the admin password. validateCourts rejects an
// empty list, so there was not even a partial-PUT escape. The draw gate
// (engine.ValidateCourtsInTournament) is what refuses to USE a pre-existing
// orphan, and the settings screen is where the operator clears it.
//
// Only LIVE competitions block. A completed or invalidated one is history:
// no new draw or schedule can be built for it, and blocking on it would wedge
// the common multi-day case (morning divisions ran on 4 shiaijo, the
// afternoon needs 2) with no remedy but deleting finished results. The engine
// draw gate (engine.ValidateCourtsInTournament) is what guarantees a
// competition can never be DRAWN onto a court the tournament lacks, including
// for records orphaned before this guard existed.
//
// Returns (validationErr, infraErr), the same pair checkCourtRemoval hands its
// caller: reading a competition's matches can fail for reasons that are not the
// operator's fault, and a store failure must 500 with a logged cause rather than
// 400 with the raw error echoed back. Both nil when nothing blocks. The
// validation message names every blocker so the operator can fix them in one
// pass rather than one 400 at a time.
func competitionsBlockingCourtRemoval(comps []*state.Competition, stored, courts []string, matchesOf compMatchLoader) (*courtsInUseError, error) {
	removed := courtsRemovedBy(stored, courts)
	if len(removed) == 0 {
		return nil, nil
	}
	dropped := make(map[string]bool, len(removed))
	for _, cc := range removed {
		dropped[cc] = true
	}
	var blockers []string
	for _, comp := range comps {
		if comp == nil {
			continue
		}
		if comp.Status == state.CompStatusComplete || comp.Status == state.CompStatusInvalid {
			continue
		}
		// CourtsOutsideTournament stays the single "outside the venue"
		// predicate; the filter below narrows its answer to the shiaijo THIS
		// request takes away, leaving pre-existing orphans alone.
		var missing []string
		for _, cc := range engine.CourtsOutsideTournament(comp.Courts, courts) {
			if dropped[cc] {
				missing = append(missing, cc)
			}
		}
		// Where its matches actually ARE, not just where it is allocated: the
		// move-court picker offers the TOURNAMENT's shiaijo, so a live bout can sit
		// on one this competition was never allocated and the check above cannot
		// see it. engine.CourtsStillInUseAmong owns the narrowing and the reason.
		{
			poolMatches, bracket, lerr := matchesOf(comp.ID)
			if lerr != nil {
				return nil, lerr
			}
			for _, cc := range engine.CourtsStillInUseAmong(removed, poolMatches, bracket) {
				if !slices.Contains(missing, cc) {
					missing = append(missing, cc)
				}
			}
		}
		if len(missing) == 0 {
			continue
		}
		name := comp.Name
		if name == "" {
			name = comp.ID
		}
		blockers = append(blockers, fmt.Sprintf("%q uses shiaijo %s", name, strings.Join(missing, ", ")))
	}
	if len(blockers) == 0 {
		return nil, nil
	}
	return &courtsInUseError{courts: courts, blockers: blockers}, nil
}

// courtsInUseError is the shrink guard's refusal. It names each competition
// still running on a shiaijo the write removes, and nothing else (bc-rrsh r9).
type courtsInUseError struct {
	courts   []string
	blockers []string
}

func (e *courtsInUseError) Error() string {
	return fmt.Sprintf("cannot set the tournament's shiaijo to %s: %s",
		strings.Join(e.courts, ", "), strings.Join(e.blockers, "; "))
}

// message is the one refusal whose `message` is not `error` less the field's
// name (respondTournamentRefusal): `error` lists the shiaijo the save asked for,
// `message` says a shiaijo still in use cannot be lost, and both name the
// competitions that still use it. The form puts its own label in front of it,
// and the queue's alert tells `error` whole.
func (e *courtsInUseError) message() string {
	return "cannot lose a shiaijo a competition still uses: " + strings.Join(e.blockers, "; ")
}

// guardCourtRemoval runs checkCourtRemoval and answers the request itself when
// the write must be refused, returning false once it has. Both /tournament
// writers apply the identical guard with the identical status mapping (500 for
// a store failure, 400 for an orphaned shiaijo), so the mapping is stated here
// rather than restated per handler.
//
// Call it BEFORE UpdateTournamentChanged, never inside its transform: that
// primitive holds the store-wide lock, and ListCompetitions / LoadCompetition
// take it too, so checking inside would deadlock on a non-reentrant mutex. The
// resulting TOCTOU window (a competition claiming a court between this check
// and the save) is covered by the engine's draw gate, which re-checks against
// the tournament at the moment a draw is built.
func guardCourtRemoval(c *gin.Context, store *state.Store, courts []string) bool {
	validationErr, infraErr := checkCourtRemoval(store, courts)
	if infraErr != nil {
		internalError(c, infraErr)
		return false
	}
	if validationErr != nil {
		respondTournamentRefusal(c, refuseField("courts", validationErr.Error(), validationErr.message()))
		return false
	}
	return true
}

// fieldRefusal is a refusal of one tournament field whose `error` text was
// worded before the answer named fields: Error() keeps that text, so every
// reader of `error` is unchanged, while Field and Message say which input it
// belongs to and the sentence without the field's name.
type fieldRefusal struct {
	ValidationError
	text string
}

func (e *fieldRefusal) Error() string { return e.text }

// refuseField makes the fieldRefusal for field: text is the `error` the answer
// has always carried and message the sentence without the field name (the
// court-removal refusal words its message differently, see courtsInUseError).
func refuseField(field, text, message string) error {
	return &fieldRefusal{ValidationError: ValidationError{Field: field, Message: message}, text: text}
}

// prefixedRefusal wraps an error worded "<field> must be..." as the refusal of
// field, its message the sentence without the field's name.
func prefixedRefusal(field string, err error) error {
	return refuseField(field, err.Error(), strings.TrimPrefix(err.Error(), field+" "))
}

// refuseNameRequired and refusePasswordRequired are the two refusals POST and
// PUT both give for a missing name or password, so the two doors word them once.
func refuseNameRequired() error {
	return refuseField("name", "tournament name is required", "is required")
}

func refusePasswordRequired() error {
	return refuseField("password", errPasswordRequired.Error(), "is required")
}

// refusePasswordLocked is the PUT refusal of a password change in locked mode,
// where the password comes from the TOURNAMENT_PASSWORD_HASH environment variable.
func refusePasswordLocked() error {
	return prefixedRefusal("password", errors.New("password rotation is disabled in locked mode; restart with a new TOURNAMENT_PASSWORD_HASH"))
}

// courtRefusal wraps a courts refusal (validateCourts words "courts must be..."
// or "courts[i]: ...") as the refusal of the courts field, its message the
// sentence without that prefix.
func courtRefusal(err error) error {
	msg := err.Error()
	if rest, ok := strings.CutPrefix(msg, "courts "); ok {
		msg = rest
	} else if i := strings.Index(msg, "]: "); strings.HasPrefix(msg, "courts[") && i >= 0 {
		msg = msg[i+len("]: "):]
	}
	return refuseField("courts", err.Error(), msg)
}

// respondTournamentRefusal answers a 400 for a tournament save the body of
// which was refused. A refusal that belongs to one field answers
// {error, field, message}: `error` is the sentence it has always been, `field`
// the JSON field name (contacts[i].value and contacts[i].label as given,
// contacts for the list itself) and `message` the sentence without the field's
// name; the court-removal refusal words it differently from `error`
// (courtsInUseError.message). A refusal with no field
// (a pause that names none) keeps {error}. POST and PUT both answer through it,
// so the two never differ.
func respondTournamentRefusal(c *gin.Context, err error) {
	var fr *fieldRefusal
	var ve *ValidationError
	if errors.As(err, &fr) {
		ve = &fr.ValidationError
	} else {
		errors.As(err, &ve)
	}
	if ve != nil && ve.Field != "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error(), "field": ve.Field, "message": ve.Message})
		return
	}
	c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
}

// checkCourtRemoval is the store-walking half of the shrink guard. It returns
// (validationErr, infraErr): infraErr means the
// store could not be queried (caller should 500), validationErr means a live
// competition still depends on a court this request REMOVES (caller should
// 400).
//
// The stored court list is loaded here, not passed in, because both call sites
// (PUT and POST /tournament) run before the write transform and neither has it
// to hand. A tournament that does not exist yet removes nothing.
func checkCourtRemoval(store *state.Store, courts []string) (*courtsInUseError, error) {
	tourn, err := store.LoadTournament()
	if err != nil {
		return nil, fmt.Errorf("load tournament: %w", err)
	}
	var stored []string
	if tourn != nil {
		stored = tourn.Courts
	}
	// Nothing is being taken away, so nothing can be orphaned by this write.
	// Short-circuiting here also keeps the common case (an edit that leaves
	// the venue's shiaijo alone) from walking every competition on disk.
	if len(courtsRemovedBy(stored, courts)) == 0 {
		return nil, nil
	}
	ids, err := store.ListCompetitions()
	if err != nil {
		// No competitions directory yet (fresh data dir) is not a failure:
		// there is nothing to orphan.
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, fmt.Errorf("list competitions: %w", err)
	}
	comps := make([]*state.Competition, 0, len(ids))
	for _, id := range ids {
		comp, lerr := store.LoadCompetition(id)
		if lerr != nil {
			return nil, fmt.Errorf("load competition %s: %w", id, lerr)
		}
		comps = append(comps, comp)
	}
	// Loaded lazily, per competition, and only for the live ones the guard
	// actually reaches: this whole path already short-circuits unless a shiaijo
	// is being removed.
	return competitionsBlockingCourtRemoval(comps, stored, courts, compMatchesFrom(store))
}

// validateCompetitionCourts is the whole gate on a NEWLY AUTHORED competition
// allocation: 0..helper.MaxCourts entries, each (when present) a single
// non-empty character, a legal shiaijo count, and no court the venue lacks.
// The label and cap invariants from validateCourtLabels apply, plus the R9
// count rule, plus engine.ValidateCourtsInTournament.
//
// All three live here rather than at the call sites because the set of rules
// is the thing that must not vary between the two paths that author an
// allocation. It did: the importer ran the first two and not the third, so a
// manifest naming shiaijo the venue lacks persisted cleanly and only failed
// later at the engine's draw gate -- the exact outcome POST /competitions
// added the membership check to prevent. Passing tourn nil skips only the
// membership rule, for the bootstrap case where no tournament is loaded yet.
//
// Used by POST /competitions and the manifest importer, and both call it on
// the RESOLVED court list
// -- after resolveCompetitionCourts has materialised an omitted list from
// the tournament's courts. That ordering is load-bearing: an empty list
// MEANS "inherit the tournament's courts", so validating it before
// resolution validated a value that is never stored and let a 3-shiaijo
// venue smuggle a 3-shiaijo competition in by inheritance, while the
// operator who typed the same three courts out was refused. The value that
// gets persisted is the value that gets validated.
//
// The settings PUT deliberately does NOT call this one: it checks labels up
// front and defers the count check to the update transform, where the
// STORED allocation is known and the check can be limited to an allocation
// actually being changed. See engine.ValidateCompetitionShiaijoCount.
func validateCompetitionCourts(courts []string, format string, tourn *state.Tournament) error {
	if err := validateCourtLabels(courts); err != nil {
		return err
	}
	if err := engine.ValidateCompetitionShiaijoCount(courts, format); err != nil {
		return err
	}
	// On a resolved list this is trivially satisfied when the list was
	// inherited, and still catches an explicit allocation naming a court the
	// venue lacks. The operator UI cannot author an orphan (its pills come from
	// the tournament's list), so this is defense against direct API callers and
	// hand-written manifests. engine.ValidateCourtsInTournament owns the message.
	if tourn == nil {
		return nil
	}
	return engine.ValidateCourtsInTournament(courts, tourn.Courts)
}

// resolveCompetitionCourts guarantees a competition resolves to at least one
// court. Empty competition courts have always *meant* "fall back to the
// tournament-wide courts" (see validateCourtLabels's doc), but that fallback
// was never materialized: bracket/pool generation left such matches with an
// empty Court (engine bracket.go only assigns a label when len(comp.Courts)>0),
// which the per-court Shiaijo operator view (/admin/shiaijo/:court) filters on
// and therefore cannot surface, the matches become invisible. Inheriting the
// tournament's courts makes every match carry a real label and distribute
// across the venue's courts so each court's operator view is populated.
// Tournaments always have >=1 court (validateCourts rejects empty); the
// ["A"] return is pure defense for the no-tournament-yet bootstrap edge.
//
// Call this BEFORE validating a competition's allocation, never after. What
// it returns is what gets persisted, so it is what the shiaijo-count and
// orphaned-shiaijo rules have to see. Validating the pre-resolution list let
// a 3-shiaijo venue inherit an illegal 3-shiaijo allocation while an operator
// who typed the same three courts out was refused (R9: "wherever an
// allocation is DERIVED rather than chosen, the DERIVED value is what gets
// validated").
//
// The resolution itself is engine.InheritedDrawCourts: the HTTP write paths
// resolve here and runDrawPipeline resolves there, on records that never came
// through HTTP (legacy data, imported manifests, hand-edited config files).
// What gets PERSISTED and what gets DRAWN have to be the same allocation, so
// the rule has one owner rather than two bodies that agreed when they were
// written.
func resolveCompetitionCourts(compCourts []string, tourn *state.Tournament) []string {
	return engine.InheritedDrawCourts(compCourts, tourn)
}

// errPasswordRequired is the sentinel the PUT /tournament transform
// returns when the desired Password is empty AND the stored Password
// is also empty (or no record exists yet). It propagates back through
// UpdateTournamentChanged unchanged so the handler can map it to a
// 400 response. Using a typed sentinel rather than an inline error
// keeps the handler's errors.Is check stable across refactors.
var errPasswordRequired = errors.New("admin password is required")

// validateTournamentDurationDays returns an error when durationDays is
// outside the accepted range. 0 is allowed (treated as "default to 1" by
// ApplyTournamentDefaults); values 1–MaxTournamentDurationDays are
// accepted; negative values and values > MaxTournamentDurationDays are
// rejected with a clear 400-bound error.
func validateTournamentDurationDays(durationDays int) error {
	if durationDays < 0 || durationDays > MaxTournamentDurationDays {
		return fmt.Errorf("durationDays must be between 1 and %d", MaxTournamentDurationDays)
	}
	return nil
}

// errModeImmutable is the sentinel the PUT /tournament transform returns
// when the caller tries to change the tournament Mode field after creation
// (mp-7h7). Mode is immutable, flipping it mid-event would either
// suddenly expose the admin surface (officiated → self-run) or lock
// participants out mid-scoring (self-run → officiated).
var errModeImmutable = errors.New("tournament mode cannot be changed after creation")

// changesMode reports whether a save naming mode would change the mode of the
// stored tournament current. An empty mode names none (the stored one is
// kept), and a stored empty mode reads as officiated, so an idempotent save
// sending "officiated" against a legacy tournament is no change. Nothing
// stored means nothing to change.
func changesMode(current *state.Tournament, mode string) bool {
	if current == nil || mode == "" {
		return false
	}
	currentMode := current.Mode
	if currentMode == "" {
		currentMode = state.TournamentModeOfficiated
	}
	return mode != currentMode
}

// trimPublicInfoFields trims all optional public tournament info string fields
// and normalises the Contacts slice: each entry's Label/Value is trimmed and
// all-empty entries are dropped. Called identically by the PUT and POST
// /tournament handlers. Count validation (>MaxTournamentContacts) is enforced
// by validateTournamentLengths as a 400 error rather than silently truncating.
func trimPublicInfoFields(t *state.Tournament) {
	t.PublicURL = strings.TrimSpace(t.PublicURL)
	t.VenueAddress = strings.TrimSpace(t.VenueAddress)
	t.VenueMapURL = strings.TrimSpace(t.VenueMapURL)
	t.OpeningTime = strings.TrimSpace(t.OpeningTime)
	t.ClosingTime = strings.TrimSpace(t.ClosingTime)
	t.WebsiteURL = strings.TrimSpace(t.WebsiteURL)
	t.AwardsNote = strings.TrimSpace(t.AwardsNote)
	t.InfoNotes = strings.TrimSpace(t.InfoNotes)
	if len(t.Contacts) > 0 {
		filtered := make([]state.TournamentContact, 0, len(t.Contacts))
		for _, ct := range t.Contacts {
			ct.Label = strings.TrimSpace(ct.Label)
			ct.Value = strings.TrimSpace(ct.Value)
			if ct.Value != "" {
				filtered = append(filtered, ct)
			}
		}
		t.Contacts = filtered
	}
	for i := range t.Pauses {
		t.Pauses[i].Name = strings.TrimSpace(t.Pauses[i].Name)
		t.Pauses[i].Start = strings.TrimSpace(t.Pauses[i].Start)
		t.Pauses[i].Length = strings.TrimSpace(t.Pauses[i].Length)
		t.Pauses[i].Courts = normalizePauseCourts(t.Pauses[i].Courts)
	}
}

// normalizePauseCourts is a pause's shiaijo as the server stores them:
// trimmed and sorted, an empty list stored as none (every shiaijo). A blank
// entry is kept so validateTournamentPauses refuses it: dropping it would turn
// the pause into one for every shiaijo. A full list is NOT turned into none:
// after a shiaijo is removed, an untouched pause for the others would then
// silently become one for every shiaijo added later.
func normalizePauseCourts(courts []string) []string {
	if len(courts) == 0 {
		return nil
	}
	out := make([]string, len(courts))
	for i, c := range courts {
		out[i] = strings.TrimSpace(c)
	}
	slices.Sort(out)
	return out
}

// Pause caps for tournament-wide schedule breaks.
// A pause's start uses MaxLenPauseLength too.
const (
	MaxPauses         = 20
	MaxLenPauseName   = 60
	MaxLenPauseLength = 16
)

func pauseLabel(name string, index int) string {
	if strings.TrimSpace(name) != "" {
		return fmt.Sprintf("Pause %q", strings.TrimSpace(name))
	}
	return fmt.Sprintf("Pause %d", index+1)
}

// validateTournamentPauses enforces the caps and day range on tournament pauses.
// An incomplete row (e.g. no start) is accepted; the schedule ignores it.
func validateTournamentPauses(pauses []state.Pause) *ValidationError {
	if len(pauses) > MaxPauses {
		return &ValidationError{
			Message: fmt.Sprintf("A tournament can have at most %d pauses.", MaxPauses),
		}
	}
	for i, p := range pauses {
		if utf8.RuneCountInString(p.Name) > MaxLenPauseName {
			return &ValidationError{
				Message: fmt.Sprintf("A pause name can be at most %d characters.", MaxLenPauseName),
			}
		}
		if len(p.Start) > MaxLenPauseLength {
			return &ValidationError{
				Message: fmt.Sprintf("A pause start time can be at most %d characters.", MaxLenPauseLength),
			}
		}
		if len(p.Length) > MaxLenPauseLength {
			return &ValidationError{
				Message: fmt.Sprintf("A pause length can be at most %d characters.", MaxLenPauseLength),
			}
		}
		if p.Day < 0 || p.Day > MaxTournamentDurationDays {
			return &ValidationError{
				Message: fmt.Sprintf("A pause day must be from 0 (every day) to %d.", MaxTournamentDurationDays),
			}
		}
		label := pauseLabel(p.Name, i)
		if verr := validatePauseCourtList(p.Courts, label); verr != nil {
			return verr
		}
		if p.Start != "" {
			if _, err := engine.ParseClockTime(p.Start); err != nil {
				return &ValidationError{
					Message: fmt.Sprintf("%s: start time %s is not a time of day. Use HH:MM, for example 12:00.", label, p.Start),
				}
			}
		}
		if p.Length != "" {
			mins := engine.ParseDurationMinutes(p.Length)
			if mins <= 0 || mins > 24*60 {
				return &ValidationError{
					Message: fmt.Sprintf("%s: length must be between 1 minute and 24 hours, for example 45m or 1h30m.", label),
				}
			}
		}
	}
	return nil
}

// validatePauseDays refuses a new or changed pause on a day the tournament
// does not have (durationDays, after the 0 to 1 default). A pause has no id,
// so "unchanged" is a pause equal in every field to one stored (Pause.Equal):
// a pause left past the end by shortening the tournament stays stored and the
// schedule ignores it, so a save that does not touch it is never refused for
// it. Day 0 (every day) is always accepted.
func validatePauseDays(pauses, stored []state.Pause, durationDays int) *ValidationError {
	if durationDays < 1 {
		durationDays = 1
	}
	for i, p := range pauses {
		if p.Day <= durationDays || slices.ContainsFunc(stored, p.Equal) {
			continue
		}
		days := "1 day"
		if durationDays > 1 {
			days = fmt.Sprintf("%d days", durationDays)
		}
		return &ValidationError{
			Message: fmt.Sprintf("%s: the tournament has %s, so it has no Day %d. Choose a day it has, or Every day.", pauseLabel(p.Name, i), days, p.Day),
		}
	}
	return nil
}

// validatePauseCourtList refuses a pause's shiaijo list that no save can
// hold, stored or not: more entries than a tournament can have, an entry with
// no letter (only another program can send one), or a shiaijo listed more than
// once. courts is the list as normalizePauseCourts left it (trimmed, sorted).
func validatePauseCourtList(courts []string, label string) *ValidationError {
	if len(courts) > helper.MaxCourts {
		return &ValidationError{
			Message: fmt.Sprintf("%s lists more than %d shiaijo.", label, helper.MaxCourts),
		}
	}
	for i, court := range courts {
		if court == "" {
			return &ValidationError{
				Message: fmt.Sprintf("%s lists a shiaijo with no letter.", label),
			}
		}
		if i > 0 && courts[i-1] == court {
			return &ValidationError{
				Message: fmt.Sprintf("%s lists Shiaijo %s twice. List each shiaijo once.", label, court),
			}
		}
	}
	return nil
}

// validatePauseCourts refuses a new or changed pause that names a shiaijo the
// tournament does not have (tourn.Courts, the list this save writes). As for
// the day, a pause equal to one stored (Pause.Equal, the order of its shiaijo
// aside) is always accepted, so removing a shiaijo is never refused because of
// a pause: the pause stays stored and stops nothing there.
func validatePauseCourts(tourn *state.Tournament, stored []state.Pause) *ValidationError {
	for i, p := range tourn.Pauses {
		missing := tourn.MissingPauseCourts(p)
		if len(missing) == 0 || slices.ContainsFunc(stored, p.Equal) {
			continue
		}
		pronoun := "it"
		if len(missing) > 1 {
			pronoun = "them"
		}
		return &ValidationError{
			Message: fmt.Sprintf("%s is for Shiaijo %s, which this tournament does not have. Untick %s and save again.",
				pauseLabel(p.Name, i), joinShiaijo(missing), pronoun),
		}
	}
	return nil
}

// joinShiaijo words a list of shiaijo letters for a sentence: "D", "D and E",
// "D, E and F".
func joinShiaijo(courts []string) string {
	if len(courts) < 2 {
		return strings.Join(courts, "")
	}
	return strings.Join(courts[:len(courts)-1], ", ") + " and " + courts[len(courts)-1]
}

// validateStoredPauses judges the body's pauses against the ones stored: the
// refusals that spare a pause the save leaves as it was (its day, its
// shiaijo). Every save of the tournament (both PUT checks and the POST) asks
// it, so none can store a pause another refuses.
func validateStoredPauses(tourn *state.Tournament, stored *state.Tournament) *ValidationError {
	var storedPauses []state.Pause
	if stored != nil {
		storedPauses = stored.Pauses
	}
	if verr := validatePauseDays(tourn.Pauses, storedPauses, tourn.DurationDays); verr != nil {
		return verr
	}
	return validatePauseCourts(tourn, storedPauses)
}

// validateTournamentLengths enforces the persisted-string caps from
// validation.go on every string field of t. Called after trim and
// after the required-field checks so error messages report the
// post-trim length the client actually persisted. Returns the first
// *ValidationError on failure for direct mapping to HTTP 400.
func validateTournamentLengths(t *state.Tournament) error {
	if err := validateMaxLen("name", t.Name, MaxLenTournamentName); err != nil {
		return err
	}
	if err := validateMaxLen("venue", t.Venue, MaxLenTournamentVenue); err != nil {
		return err
	}
	if err := validateMaxLen("date", t.Date, MaxLenTournamentDate); err != nil {
		return err
	}
	if err := validateMaxLen("password", t.Password, MaxLenTournamentPassword); err != nil {
		return err
	}
	if err := validateTournamentPauses(t.Pauses); err != nil {
		return err
	}
	// mp-s1gl: publicURL, externally-shareable base URL for QR codes / share links.
	if err := validateMaxLen("publicURL", t.PublicURL, MaxLenPublicURL); err != nil {
		return err
	}
	if err := validateHTTPURL("publicURL", t.PublicURL); err != nil {
		return err
	}
	if err := validateURLHasHost("publicURL", t.PublicURL); err != nil {
		return err
	}
	// Normalize trailing slash so callers can always append "/path" without
	// worrying about double slashes. Done post-validation to keep the error
	// message on the pre-trim value.
	t.PublicURL = strings.TrimRight(t.PublicURL, "/")
	// mp-ef3: public tournament info fields.
	if err := validateMaxLen("venueAddress", t.VenueAddress, MaxLenVenueAddress); err != nil {
		return err
	}
	if err := validateMaxLen("venueMapURL", t.VenueMapURL, MaxLenVenueMapURL); err != nil {
		return err
	}
	if err := validateHTTPURL("venueMapURL", t.VenueMapURL); err != nil {
		return err
	}
	if err := validateMaxLen("openingTime", t.OpeningTime, MaxLenDisplayTime); err != nil {
		return err
	}
	if err := validateMaxLen("closingTime", t.ClosingTime, MaxLenDisplayTime); err != nil {
		return err
	}
	if err := validateMaxLen("websiteURL", t.WebsiteURL, MaxLenWebsiteURL); err != nil {
		return err
	}
	if err := validateHTTPURL("websiteURL", t.WebsiteURL); err != nil {
		return err
	}
	if err := validateMaxLen("awardsNote", t.AwardsNote, MaxLenAwardsNote); err != nil {
		return err
	}
	if err := validateMaxLen("infoNotes", t.InfoNotes, MaxLenInfoNotes); err != nil {
		return err
	}
	if len(t.Contacts) > MaxTournamentContacts {
		return &ValidationError{
			Field:   "contacts",
			Message: fmt.Sprintf("must contain <= %d entries", MaxTournamentContacts),
		}
	}
	for i, ct := range t.Contacts {
		prefix := fmt.Sprintf("contacts[%d]", i)
		if err := validateMaxLen(prefix+".label", ct.Label, MaxLenContactLabel); err != nil {
			return err
		}
		if err := validateMaxLen(prefix+".value", ct.Value, MaxLenContactValue); err != nil {
			return err
		}
	}
	return nil
}

// adminTournamentCopy is the tournament as the admin GET serves it. In locked
// mode the on-disk Password is irrelevant (auth comes from the env-var bcrypt
// hash), so it is stripped from a copy: the admin UI must not show a
// stored-but-unused value that would mislead the operator about what
// credential actually authenticates them. Mirrors the public viewer
// handler's password-strip step (handlers_viewer.go). The copy keeps the
// caller's cached tournament untouched.
func adminTournamentCopy(t *state.Tournament, verifier PasswordVerifier) *state.Tournament {
	if verifier != nil && verifier.RedactStoredPassword() {
		publicT := *t
		publicT.Password = ""
		return &publicT
	}
	return t
}

// staleTournamentSave reports whether a save made from settings version `from`
// must be refused because the stored settings moved on. A save whose body
// already is the stored settings is not stale: it is the resend of one that
// landed while its answer was lost, and refusing it would tell a device its
// own earlier save was somebody else's change. A body carrying a different
// password is a change, so it is judged by its version like any other. A
// body that leaves posters out is judged with the stored block, as the save
// will keep it.
func staleTournamentSave(current *state.Tournament, body *state.Tournament, from string) bool {
	if current == nil {
		return false
	}
	stored := state.TournamentVersion(current)
	if stored == from {
		return false
	}
	kept := *body
	kept.Posters = keptPosters(current, body.Posters)
	changesPassword := body.Password != "" && body.Password != current.Password
	return changesPassword || state.TournamentVersion(&kept) != stored
}

// keptPosters is the posters block a tournament save writes: the body's block,
// normalised, when it sent one (an empty object clears the block), else the
// stored one. A body that leaves the key out (the setup form's re-POST, a
// client that never read the block) must never wipe the organiser's poster
// text, and the block is in the version, so the Edit tournament form, which
// sends the copy it read, keeps it too.
func keptPosters(current *state.Tournament, sent *state.Posters) *state.Posters {
	if sent != nil {
		return state.NormalizePosters(sent)
	}
	if current == nil {
		return nil
	}
	return current.Posters
}

// respondTournamentChanged answers a PUT /api/tournament made against an
// older copy of the settings: 409 tournament_changed with the current copy
// (as the admin GET serves it) and its version, as config_changed does for a
// competition, so the open form can show what is stored now.
func respondTournamentChanged(c *gin.Context, store *state.Store, verifier PasswordVerifier) {
	current, err := store.LoadTournament()
	if err != nil {
		internalError(c, err)
		return
	}
	body := gin.H{
		"code":  "tournament_changed",
		"error": "The tournament settings changed, reload them.",
	}
	if current != nil {
		cp := withTournamentVersion(adminTournamentCopy(current, verifier))
		body["tournamentVersion"] = cp.TournamentVersion
		body["tournament"] = cp
	}
	c.JSON(http.StatusConflict, body)
}

// clearFolderStateForNewTournament forgets the court control, print records
// and address checks left behind by a previous tournament in this data
// folder when a new tournament is bootstrapped on it (first POST or first
// PUT). A write over an existing tournament keeps all three.
func clearFolderStateForNewTournament(store *state.Store, hub *Hub, checksOnReplace addressCheckClearer) {
	// Whoever ran a shiaijo of the tournament this one replaced runs nothing
	// now, since shiaijo letters repeat (bc-sseq FR9).
	clearCourtControlAfterReplace(hub.courtControl(), "new tournament")
	// Printouts recorded for a tournament this folder held before are not
	// this one's: the new tournament lists none. A failure is logged and
	// never fails the new tournament, which landed.
	if err := store.ClearQRAddress(); err != nil {
		slog.Warn("mobile-app: the print records were not cleared for the new tournament", "err", err)
	}
	// The phone-test pass and the confirmation describe this computer's
	// network for the tournament it replaced, and a phone-test code made for
	// it must not store a pass for this one.
	clearAddressCheckAfterReplace(checksOnReplace, "new tournament")
}

// RegisterTournamentHandlers mounts the tournament routes. addressChecks is
// what a new tournament forgets of this computer's address checks (the server
// passes the phone-test codes with the stored pass and confirmation,
// addressChecksReset).
func RegisterTournamentHandlers(r *gin.RouterGroup, store *state.Store, hub *Hub, verifier PasswordVerifier, addressChecks addressCheckClearer) {
	r.GET("/tournament", func(c *gin.Context) {
		t, err := store.LoadTournament()
		if err != nil {
			internalError(c, err)
			return
		}
		if t == nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "tournament not initialized"})
			return
		}
		c.JSON(http.StatusOK, withTournamentVersion(adminTournamentCopy(t, verifier)))
	})

	r.PUT("/tournament", func(c *gin.Context) {
		// The body is the tournament plus the version of the copy it was
		// made against. No version is a 400: the client and the server ship
		// in one binary, so every save the app makes carries one.
		var req struct {
			state.Tournament
			TournamentVersion string `json:"tournamentVersion"`
			// ConfirmPublicNames is the organiser's yes to a new default
			// public-names option changing the competitions it lists
			// (public_names_apply_confirm). With it, the save sets every
			// competition but a Swiss one to the default.
			ConfirmPublicNames bool `json:"confirmPublicNames"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		if req.TournamentVersion == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "tournamentVersion is required: send the version of the tournament settings this save was made from"})
			return
		}
		t := req.Tournament
		// Trim string fields so padded input from direct API callers
		// doesn't persist with surrounding whitespace. Date is included
		// for cross-file guard symmetry with handlers_import.go (which
		// trims competition.Date) and handlers_competition.go (which
		// trims the same competition string fields uniformly). Password
		// is NOT trimmed, the user may intentionally use leading/
		// trailing whitespace, and the auth header check is exact-string
		// match.
		t.Name = strings.TrimSpace(t.Name)
		t.Venue = strings.TrimSpace(t.Venue)
		t.Date = strings.TrimSpace(t.Date)
		t.DefaultPublicNames = strings.TrimSpace(t.DefaultPublicNames)
		trimPublicInfoFields(&t)

		// A save made from an older copy is told so before its body is judged:
		// a stale form gets the current settings, not a refusal about values
		// it was never going to write. The same check runs again under the
		// store's lock below.
		stored, err := store.LoadTournament()
		if err != nil {
			internalError(c, err)
			return
		}
		if staleTournamentSave(stored, &t, req.TournamentVersion) {
			respondTournamentChanged(c, store, verifier)
			return
		}

		// Reject non-empty Date that doesn't match the canonical DD-MM-YYYY
		// shape (or semantically invalid days like Feb 31). The frontend
		// converts the HTML date picker's ISO output to DMY before sending;
		// direct API callers must send DMY directly. See validateDateDMY.
		if err := validateDateDMY(t.Date); err != nil {
			respondTournamentRefusal(c, prefixedRefusal("date", err))
			return
		}

		// Reject whitespace-only names. The current EditTournament UI
		// (admin_setup.jsx) validates trimmed name client-side before
		// submit; this is defense-in-depth against direct API callers
		// (curl etc.). Without this guard, the trim above silently
		// persists Name == "", admin UI then shows a blank tournament
		// title and the persisted record fails the documented "tournament
		// has a name" invariant.
		// Cross-file guard symmetry with the POST handler below and
		// the competition write paths in
		// handlers_competition.go + handlers_import.go.
		if t.Name == "" {
			respondTournamentRefusal(c, refuseNameRequired())
			return
		}

		if err := validateTournamentLengths(&t); err != nil {
			respondTournamentRefusal(c, err)
			return
		}

		// Trim windowTitle so whitespace-only input doesn't persist as an
		// effectively-blank browser title instead of falling back to the default.
		// Do NOT nil-out t.Theme here: an explicit client-sent Theme (such as
		// {"logoOnLobby": false} when unticking the lobby-logo checkbox with no
		// colors set) must reach the update callback below as non-nil so the
		// preserve-merge does not mistake it for an omitted Theme and copy the
		// stored Theme back over it. The empty-Theme nil-out runs inside the
		// callback after LogoPath is merged.
		if t.Theme != nil {
			t.Theme.WindowTitle = strings.TrimSpace(t.Theme.WindowTitle)
		}

		// Validate hex color fields on the optional theme block (mp-scf).
		if err := state.ValidateTheme(t.Theme); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// The posters block is judged as sent (lengths after trimming); the
		// transform below keeps the stored block when the body left it out
		// and writes a sent one normalised.
		if err := state.ValidatePosters(t.Posters); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		if err := validateTournamentDurationDays(t.DurationDays); err != nil {
			respondTournamentRefusal(c, prefixedRefusal("durationDays", err))
			return
		}
		// Default 0 → 1 before persisting so round-trips are consistent.
		if t.DurationDays == 0 {
			t.DurationDays = 1
		}

		if err := validateCourts(t.Courts); err != nil {
			respondTournamentRefusal(c, courtRefusal(err))
			return
		}

		// Refuse a court list that would orphan a live competition.
		if !guardCourtRemoval(c, store, t.Courts) {
			return
		}

		// Validate Mode before entering the update transform. Mode is
		// immutable after creation (mp-7h7), the transform enforces that
		// invariant, but it must also be a known value so an invalid string
		// never lands on disk via a direct API call. Empty is accepted here
		// (the transform normalises "" → preserved-stored-value or
		// "officiated" for a new record). ValidateTournamentMode is the
		// canonical check; POST already calls it for the same reason.
		if err := state.ValidateTournamentMode(t.Mode); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// Preserve the stored Password when the incoming body omits it
		// or sends "". The frontend AdminEditTournament uses
		// `password: pass || undefined` (admin_setup.jsx:89) so an
		// admin who edits the name/venue without changing the password
		// sends a JSON body with the password field omitted, Go's
		// ShouldBindJSON then leaves t.Password == "". Without the
		// preserve step, that save would clobber the stored password
		// with "", and AuthMiddleware's `password != t.Password` check
		// would then vacuously pass for an empty `X-Tournament-Password`
		// header, exposing every /api/* endpoint unauthenticated.
		//
		// The load + preserve + save sequence runs under the store's
		// write lock via UpdateTournamentChanged. The earlier
		// implementation (separate LoadTournament + SaveTournamentChanged
		// calls) had a TOCTOU window: two concurrent PUTs, one with
		// empty Password (intent: keep) and one with a new password
		// (intent: change), could race so that the empty-password PUT's
		// late save overwrote the change-password PUT's earlier save,
		// silently losing the password change. The atomic primitive
		// closes that window.
		//
		// Verifiers that mark the on-disk Password as non-authoritative
		// (today: the bcrypt locked verifier) auth from the env-var hash;
		// the on-disk Password field is irrelevant. If the admin sent a
		// non-empty Password in locked mode it would silently never take
		// effect, surface a 400 explaining the situation rather than
		// pretending the rotation worked. Empty Password is fine
		// (the SPA's `password: pass || undefined` pattern hits this
		// path when the operator is just editing name/venue/courts).
		locked := verifier != nil && verifier.RedactStoredPassword()
		if locked && t.Password != "" {
			respondTournamentRefusal(c, refusePasswordLocked())
			return
		}
		// The refusals that do not depend on the competitions are judged before
		// any is asked about or touched, so a save the transform below would
		// refuse is refused first, never after a confirmation the organiser
		// gave for nothing, and leaves the competitions as they were: a mode
		// the tournament does not take, with no tournament stored a missing
		// password, and a pause the tournament's days cannot hold (the
		// transform judges them again under the lock).
		if changesMode(stored, t.Mode) {
			c.JSON(http.StatusBadRequest, gin.H{"error": errModeImmutable.Error()})
			return
		}
		if stored == nil && !locked && t.Password == "" {
			respondTournamentRefusal(c, refusePasswordRequired())
			return
		}
		if verr := validateStoredPauses(&t, stored); verr != nil {
			respondTournamentRefusal(c, verr)
			return
		}
		// The default public-names option (E2). Changing it sets every
		// competition but a Swiss one to it, once the organiser has seen the
		// list: a save that would change any is answered 409 with the list
		// until it carries confirmPublicNames. A save that leaves the default
		// alone changes no competition, so each competition's own choice
		// stands. A confirmed save applies the default even when it did not
		// move, so sending it again finishes one a failure cut short.
		applyPublicNames, refusal, err := judgePublicNamesDefault(store, stored, &t, req.ConfirmPublicNames)
		if answerPublicNames(c, refusal, err) {
			return
		}
		// Track whether the persisted password actually changed so we
		// can fire EventPasswordReset (in addition to
		// EventTournamentUpdated) and other admin sessions log out
		// immediately instead of waiting for their next write to 401.
		passwordChanged := false
		created := false
		changed, err := store.UpdateTournamentChanged(&t, func(current, desired *state.Tournament) error {
			created = current == nil
			// Judged under the store's write lock, against the settings this
			// save would replace, so two saves made from the same copy cannot
			// both land: the second is refused and its device shows the
			// current copy. With no tournament.md yet there is nothing to
			// write over.
			if staleTournamentSave(current, desired, req.TournamentVersion) {
				return errTournamentChanged
			}
			// The tournament id is never the body's: a save over a stored
			// tournament keeps its id, and the bootstrap save (none stored)
			// mints one, as does a save over the unclaimed placeholder (keptTournamentID).
			desired.ID = keptTournamentID(verifier, current)
			// Preserve Theme.LogoPath (mp-scf): LogoPath has json:"-" so the
			// bound body never carries it. The logo is managed via
			// POST/DELETE /api/branding/logo; this PUT must not clear it.
			// When the client omits Theme (nil), preserve the stored Theme
			// whole so a name-only save keeps colors, logo, and logoOnLobby.
			// When the client sends a Theme, it is authoritative for its own
			// fields (including logoOnLobby: false) and only LogoPath is
			// carried over. Then nil-out the merged Theme only when all
			// fields (colors, windowTitle, logoPath, logoOnLobby) are empty/false,
			// so a Theme holding only a logo or only the flag survives while a
			// genuinely empty Theme drops cleanly from tournament.md.
			if current != nil && current.Theme != nil {
				if desired.Theme == nil {
					desired.Theme = &state.Theme{}
					*desired.Theme = *current.Theme
				} else {
					desired.Theme.LogoPath = current.Theme.LogoPath
				}
			}
			if desired.Theme != nil && desired.Theme.IsEmpty() {
				desired.Theme = nil
			}
			// Sponsors are managed via POST/DELETE /api/sponsors, like the
			// logo, and are not part of the version: carry the stored list
			// over so a sponsor change made from the open form is neither
			// a stale save nor overwritten by the form's older copy.
			if current != nil {
				desired.Sponsors = current.Sponsors
			}
			desired.Posters = keptPosters(current, desired.Posters)
			// Publish calendar's own routes write this, never a body.
			desired.CalendarPublished = current != nil && current.CalendarPublished

			// Preserve legacy ceremony block strings (json:"-"): the bound
			// body never carries them. Without this, an Edit tournament save
			// before the startup ceremony upgrade succeeded would drop the old
			// ceremony lengths. The lunch is the exception once the body sends
			// its own pauses: a load shows the old lunch as a pause (one with
			// no length when its length cannot be read), so that
			// list already holds it, or the organiser deleted it, and keeping
			// the old key would add it back on the next load.
			if current != nil {
				if desired.Pauses == nil {
					desired.LunchBlockLegacy = current.LunchBlockLegacy
				}
				desired.OpeningBlockLegacy = current.OpeningBlockLegacy
				desired.ClosingBlockLegacy = current.ClosingBlockLegacy
			}

			// Judged here, against the pauses stored under this lock, so a
			// pause the save leaves as it was is never refused for its day
			// or its shiaijo.
			if verr := validateStoredPauses(desired, current); verr != nil {
				return verr
			}

			// Immutability of Mode (mp-7h7): Mode is chosen once at creation
			// and cannot be changed via PUT. When the incoming body sends Mode == ""
			// (omitempty), preserve the current stored value. When the body
			// sends a non-empty Mode that differs from the stored Mode, reject.
			//
			// Fix 3329406568: normalize current.Mode="" to "officiated" before
			// comparing so an idempotent PUT sending mode:"officiated" against a
			// legacy tournament (empty Mode on disk) is accepted rather than
			// rejected as a mutation ("" != "officiated").
			if changesMode(current, desired.Mode) {
				return errModeImmutable
			}
			if current != nil && desired.Mode == "" {
				// Preserve on omit, backward-compat and "no change" intent.
				desired.Mode = current.Mode
			}
			// Normalize empty Mode so new tournaments always have a canonical value.
			if desired.Mode == "" {
				desired.Mode = state.TournamentModeOfficiated
			}

			if locked {
				// Reset passwordChanged to false defensively, the
				// non-empty case is already rejected above, but keep
				// the bookkeeping consistent in case the guard is
				// ever loosened.
				passwordChanged = false
				if current != nil {
					desired.Password = current.Password
				}
				return nil
			}
			if desired.Password == "" && current != nil {
				desired.Password = current.Password
			}
			// Defense-in-depth: if after the preserve step the password
			// is STILL empty (a fresh PUT against a never-initialized
			// tournament, or an operator who manually edited
			// tournament.md), reject. An empty stored Password is the
			// exact precondition for the AuthMiddleware vacuous-pass
			// scenario described above (also blocked at the middleware
			// itself, see middleware.go).
			if desired.Password == "" {
				return errPasswordRequired
			}
			if current == nil || current.Password != desired.Password {
				passwordChanged = true
			}

			return nil
		})
		if errors.Is(err, errPasswordRequired) {
			respondTournamentRefusal(c, refusePasswordRequired())
			return
		}
		if errors.Is(err, errModeImmutable) {
			c.JSON(http.StatusBadRequest, gin.H{"error": errModeImmutable.Error()})
			return
		}
		if errors.Is(err, errTournamentChanged) {
			respondTournamentChanged(c, store, verifier)
			return
		}
		var pauseErr *ValidationError
		if errors.As(err, &pauseErr) {
			respondTournamentRefusal(c, pauseErr)
			return
		}
		if err != nil {
			internalError(c, err)
			return
		}
		if created {
			clearFolderStateForNewTournament(store, hub, addressChecks)
		}
		// The default landed; now the competitions it was confirmed for. The
		// broadcast below tells open pages and streams either way.
		var publicNamesFailure *publicNamesAnswer
		if applyPublicNames {
			var compsChanged bool
			compsChanged, publicNamesFailure = applyPublicNamesDefault(store, t.DefaultPublicNames)
			if compsChanged && !changed {
				hub.Broadcast(EventTournamentUpdated, nil)
			}
		}
		if changed {
			hub.Broadcast(EventTournamentUpdated, nil)
			// The bootstrap save gave the server its first tournament id.
			hub.AnnounceTournamentID()
			if passwordChanged {
				// Mirror the /reset endpoint: rotating the credential
				// via the admin PUT path must also log other admin
				// sessions out so their cached bc_password isn't
				// silently stale. The originatorId field on the body
				// would be welcome here too (and we'd echo it on the
				// event), but the admin PUT body doesn't carry one,
				// every admin tab including the originator will
				// re-prompt, which is acceptable since the operator
				// just typed the new credential and can type it again.
				hub.Broadcast(EventPasswordReset, passwordResetEventData{})
			}
		}
		if publicNamesFailure != nil {
			answerPublicNames(c, publicNamesFailure, nil)
			return
		}
		// In locked mode the on-disk Password is irrelevant and must not
		// leak through any response surface. GET strips it; apply the
		// same redaction here so an admin GET-after-PUT can't differ
		// from a plain GET. Copy `t` before mutating, the
		// UpdateTournamentChanged transform stashed the same struct in
		// the store's cache, so a direct `t.Password = ""` would also
		// blank the cached password and cause subsequent LoadTournament
		// calls (in tests OR in middleware) to see an empty password
		// where the file on disk still has the real value.
		if locked {
			publicT := t
			publicT.Password = ""
			c.JSON(http.StatusOK, buildTournamentResponse(&publicT, store))
			return
		}
		c.JSON(http.StatusOK, buildTournamentResponse(&t, store))
	})

	r.POST("/tournament", func(c *gin.Context) {
		var t state.Tournament
		// An `adminPassword` field sent by an older client (the removed
		// destructive-ops password) is an unknown key here and is ignored.
		if err := c.ShouldBindBodyWith(&t, binding.JSON); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		// See PUT handler above. The new-tournament form
		// (tournament_create.jsx) trims client-side before submit; this is defense-in-depth
		// against direct API callers (curl etc.) sending padded values,
		// the server-side trim is the canonical defense layer so persisted
		// records are always canonical.
		t.Name = strings.TrimSpace(t.Name)
		t.Venue = strings.TrimSpace(t.Venue)
		t.Date = strings.TrimSpace(t.Date)
		trimPublicInfoFields(&t)

		// Same empty-after-trim guard as the PUT handler.
		if t.Name == "" {
			respondTournamentRefusal(c, refuseNameRequired())
			return
		}

		if err := validateTournamentLengths(&t); err != nil {
			respondTournamentRefusal(c, err)
			return
		}

		// Same DD-MM-YYYY guard as the PUT handler.
		if err := validateDateDMY(t.Date); err != nil {
			respondTournamentRefusal(c, prefixedRefusal("date", err))
			return
		}

		// Same DurationDays guard as the PUT handler.
		if err := validateTournamentDurationDays(t.DurationDays); err != nil {
			respondTournamentRefusal(c, prefixedRefusal("durationDays", err))
			return
		}
		if t.DurationDays == 0 {
			t.DurationDays = 1
		}

		if err := validateCourts(t.Courts); err != nil {
			respondTournamentRefusal(c, courtRefusal(err))
			return
		}

		// Same orphaned-shiaijo refusal as the PUT handler. POST is not
		// create-only (it is re-POSTed against an existing record, see the
		// password-preserve block below), so a court reduction can arrive
		// here too and must be caught by the same guard.
		if !guardCourtRemoval(c, store, t.Courts) {
			return
		}

		// Validate and normalize the Mode field (mp-7h7). POST is the creation
		// endpoint, Mode is accepted here and becomes immutable thereafter.
		// Empty maps to "officiated" (default, backward compat).
		if err := state.ValidateTournamentMode(t.Mode); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		if t.Mode == "" {
			t.Mode = state.TournamentModeOfficiated
		}

		// Trim windowTitle so whitespace-only input doesn't persist as an
		// effectively-blank browser title instead of falling back to the default.
		// Also nil-out a fully-empty Theme so tournament.md stays clean.
		if t.Theme != nil {
			t.Theme.WindowTitle = strings.TrimSpace(t.Theme.WindowTitle)
			if t.Theme.IsEmpty() {
				t.Theme = nil
			}
		}

		if err := state.ValidateTheme(t.Theme); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// Same posters check as the PUT handler; the block is settled against
		// the stored one below.
		if err := state.ValidatePosters(t.Posters); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// Reject empty Password on POST (initial setup) in file mode.
		// AuthMiddleware allows POST /api/tournament unauthenticated
		// when the tournament is uninitialized, this is the bootstrap
		// entry point. If Password == "" lands on disk, AuthMiddleware's
		// `password != t.Password` check vacuously passes for any
		// request with an empty `X-Tournament-Password` header (empty
		// == empty), exposing every /api/* endpoint unauthenticated.
		// The PUT handler's preserve-stored-on-empty guard above
		// can't reach this state on update, but POST is how that
		// state would land in the first place, so block it here.
		// Note: Password is NOT trimmed (passwords may intentionally
		// contain whitespace; auth check is exact-string match).
		//
		// Locked mode: the on-disk Password is irrelevant, auth comes
		// from the env-var bcrypt hash. The SPA's CreateTournament form
		// detects locked mode via /api/auth-config and labels the
		// password field as the env-var credential, sending it as
		// X-Tournament-Password (the middleware verifies the header,
		// the body's password is discarded here). The stored value is
		// read back as empty via GET /tournament so the admin doesn't
		// see a stale credential after bootstrap.
		// Load the existing tournament (if any) for two purposes:
		//   1. Locked mode: preserve the on-disk password so a later
		//      file-mode rollback can recover it.
		//   2. File mode: detect a password change so we can broadcast
		//      EventPasswordReset and clear stale admin sessions.
		existingForPost, loadErrPost := store.LoadTournament()
		if loadErrPost != nil {
			internalError(c, loadErrPost)
			return
		}
		if verr := validateStoredPauses(&t, existingForPost); verr != nil {
			respondTournamentRefusal(c, verr)
			return
		}

		if verifier != nil && verifier.RedactStoredPassword() {
			// Locked mode: the on-disk Password is not authoritative.
			// For a true first bootstrap (no tournament.md on disk yet),
			// store "" so GET /tournament returns empty, no stale
			// credential visible. For re-POSTs against an existing record,
			// preserve whatever is currently stored so a later file-mode
			// rollback can recover the original credential.
			if existingForPost != nil {
				t.Password = existingForPost.Password
			} else {
				t.Password = ""
			}
		} else if t.Password == "" {
			respondTournamentRefusal(c, refusePasswordRequired())
			return
		}

		// Fix 3329416172: Mode is immutable after creation (mp-7h7). On a
		// re-bootstrap POST (existingForPost != nil) preserve the stored Mode
		// so a caller cannot flip an officiated tournament to self-run or vice
		// versa via POST. Normalise legacy empty to "officiated" so the on-disk
		// record gains the canonical value on the next write. On a true first
		// bootstrap (existingForPost == nil), Mode was already validated and
		// normalised above, no change needed.
		if existingForPost != nil {
			existingMode := existingForPost.Mode
			if existingMode == "" {
				existingMode = state.TournamentModeOfficiated
			}
			t.Mode = existingMode
		}
		// The tournament id is never the body's: a re-POST over a stored
		// tournament keeps its competitions, so it is the same tournament and
		// keeps its id; a first POST, or one over the unclaimed placeholder, mints
		// one (keptTournamentID).
		t.ID = keptTournamentID(verifier, existingForPost)

		var confirm struct {
			ConfirmPublicNames bool `json:"confirmPublicNames"`
		}
		if err := c.ShouldBindBodyWith(&confirm, binding.JSON); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		// The default public-names option, judged on the mode just settled and
		// against the tournament POST replaces, as the PUT judges it: a moved
		// default sets the competitions already on disk once the organiser has
		// seen the list.
		t.DefaultPublicNames = strings.TrimSpace(t.DefaultPublicNames)
		// A re-bootstrap that names no default (a self-run create never sends
		// one, nor does an API caller that leaves it out) keeps the stored one,
		// as it keeps the stored mode and password: it is no move to "shown",
		// which would ask for a confirmation such a caller cannot give. The
		// settings PUT is the door that moves a default.
		if existingForPost != nil && t.DefaultPublicNames == "" {
			t.DefaultPublicNames = existingForPost.DefaultPublicNames
		}
		// Likewise a re-bootstrap that leaves `posters` out keeps the stored
		// poster choices (the create flow never sends them).
		t.Posters = keptPosters(existingForPost, t.Posters)
		// Publish calendar's own routes write this, never a body.
		t.CalendarPublished = existingForPost != nil && existingForPost.CalendarPublished
		applyPublicNames, refusal, err := judgePublicNamesDefault(store, existingForPost, &t, confirm.ConfirmPublicNames)
		if answerPublicNames(c, refusal, err) {
			return
		}

		if _, err := store.SaveTournamentChanged(&t); err != nil {
			internalError(c, err)
			return
		}
		// A re-POST over a stored tournament keeps its mode, password, pauses
		// and every competition, so the matches are still on their courts and
		// nobody loses one; only a first bootstrap clears the previous folder
		// state.
		if existingForPost == nil {
			clearFolderStateForNewTournament(store, hub, addressChecks)
		}

		// The default landed; now the competitions it was confirmed for.
		var publicNamesFailure *publicNamesAnswer
		if applyPublicNames {
			_, publicNamesFailure = applyPublicNamesDefault(store, t.DefaultPublicNames)
		}
		hub.Broadcast(EventTournamentUpdated, nil)
		// A first POST gave the server its tournament id.
		hub.AnnounceTournamentID()
		// In file mode, broadcast EventPasswordReset when an existing
		// admin password is OVERWRITTEN (re-bootstrap with a new
		// credential) so other logged-in admin sessions clear their
		// stale cached credentials. Mirrors the PUT handler's behavior.
		//
		// We deliberately do NOT broadcast on the first-time bootstrap
		// (`existingForPost == nil`). The creating tab already subscribed
		// to SSE before submit, and the create-tournament flow calls
		// `onCreated(t, pass)` to mark itself authenticated with the
		// just-typed password. An empty-originator `password_reset`
		// broadcast would race that, and the SPA's SSE handler, which
		// has no originatorId to ignore (the POST body doesn't carry
		// one), would clear the freshly-cached credential and kick
		// the user straight back to AuthModal.
		//
		// In locked mode, t.Password is always set to the pre-existing
		// on-disk value above, so it never changes via POST and we skip
		// the broadcast.
		if (verifier == nil || !verifier.RedactStoredPassword()) &&
			existingForPost != nil &&
			t.Password != existingForPost.Password {
			hub.Broadcast(EventPasswordReset, passwordResetEventData{})
		}
		if publicNamesFailure != nil {
			answerPublicNames(c, publicNamesFailure, nil)
			return
		}
		// In locked mode the on-disk Password is not authoritative; strip it
		// from the response so callers don't cache a stale file-mode credential
		// that would never authenticate against the env-var bcrypt hash.
		// Mirrors the GET and PUT redaction in the same verifier.RedactStoredPassword()
		// branch above.
		if verifier != nil && verifier.RedactStoredPassword() {
			publicT := t
			publicT.Password = ""
			c.JSON(http.StatusCreated, buildTournamentResponse(&publicT, store))
			return
		}
		c.JSON(http.StatusCreated, buildTournamentResponse(&t, store))
	})
}
