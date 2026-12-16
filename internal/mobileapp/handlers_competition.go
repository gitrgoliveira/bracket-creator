package mobileapp

import (
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// flipHasParticipantIDs sets Competition.HasParticipantIDs=true after a
// successful non-empty roster save. It's a package var (not an inline
// closure) so tests can inject a deterministic failure without relying
// on filesystem-race timing, see
// TestPUTCompetition_RosterPUT_FlagFlipFailureReturns500. mp-p7n /
// Copilot PR #185 round-9.
var flipHasParticipantIDs = func(store *state.Store, id string) error {
	_, err := store.UpdateCompetitionChanged(id, func(current *state.Competition) (*state.Competition, error) {
		if current == nil {
			return nil, nil
		}
		current.HasParticipantIDs = true
		return current, nil
	})
	return err
}

// markRosterShuffled records Competition.RosterShuffled=true once a roster
// PUT that says `rosterShuffled: true` has landed its roster (the Shuffle
// unseeded button). It runs in its own step after the roster save, so a
// refused roster (roster_changed, a validation error) records nothing, and a
// marker already set writes nothing (every later roster PUT echoes the page's
// `rosterShuffled`). Once set it stays set: no write clears it. A package var,
// like flipHasParticipantIDs, so a test can inject a failure.
var markRosterShuffled = func(store *state.Store, id string) error {
	_, err := store.UpdateCompetitionChanged(id, func(current *state.Competition) (*state.Competition, error) {
		if current == nil || current.RosterShuffled {
			return nil, nil
		}
		current.RosterShuffled = true
		return current, nil
	})
	return err
}

// slugifyID derives a valid competition ID from a name: lowercase, non-alphanumeric
// runs become a single hyphen, leading/trailing hyphens stripped, max 64 chars.
func slugifyID(name string) string {
	return state.SlugifyID(name)
}

// errSaveParticipants marks a participants-save failure from
// saveCompetitionWithPlayers, so the POST handler can surface the safe
// "failed to save participants" label to the client (the wrapped cause, which
// may include a filesystem path, is logged, not returned).
var errSaveParticipants = errors.New("failed to save participants")

// sentenceError is an error whose text is a whole sentence the person reads,
// capital and full stop included, as the client shows the same sentence.
type sentenceError string

func (e sentenceError) Error() string { return string(e) }

// errEngiShapeRequired refuses an engi create, or a settings PUT that turns
// engi on, whose body does not say whether each side is single competitors or
// a pair (engiSolo): neither is the default (operator decision S1). The
// sentence is the one the Add competition and Settings forms show
// (ENGI_SHAPE_REQUIRED, competition_shape.jsx).
var errEngiShapeRequired error = sentenceError("Choose single competitors or two competitors (pairs).")

// saveCompetitionWithPlayers persists the competition config and, when players
// are present, saves participants and extracts seed assignments.
// Returns (true, nil) when the on-disk content changed, so callers can decide
// whether to broadcast.
//
// IMPORTANT: this function is intended for CREATE paths only (POST
// /competitions). On a SaveParticipants failure AFTER SaveCompetitionChanged
// succeeded, it rolls back by calling DeleteCompetition, without that
// rollback, the ID-collision check at the top of POST /competitions would
// block retries because the orphaned config.md is on disk but
// participants.csv isn't. Calling this on an UPDATE path would delete the
// existing record on participants-save failure, so callers updating an
// existing competition must use store.SaveParticipants directly (see the
// PUT /competitions/:id handler, which writes participants after the
// transform commits and treats save errors as retriable since PUT is
// idempotent, no ID-collision trap).
func saveCompetitionWithPlayers(comp *state.Competition, store *state.Store) (bool, error) {
	if len(comp.Players) > 0 {
		comp.HasParticipantIDs = true // participants.csv always written with UUID IDs
	}
	changed, err := store.SaveCompetitionChanged(comp)
	if err != nil {
		return false, err
	}
	if len(comp.Players) == 0 {
		return changed, nil
	}
	if err := store.SaveParticipants(comp.ID, comp.Players); err != nil {
		// Rollback: SaveCompetitionChanged wrote config.md, but
		// participants.csv didn't land. Without removing config.md the
		// caller's ID-collision check on retry would 400 "ID already
		// exists" even though the prior attempt failed. Mirror the
		// import handler's rollback pattern (handlers_import.go).
		return false, fmt.Errorf("%w: %w", errSaveParticipants, rollBackCreatedCompetition(store, comp.ID, err))
	}
	assignments := extractSeeds(comp.Players)
	if err := store.SaveSeeds(comp.ID, assignments); err != nil {
		// SaveSeeds is best-effort by historical contract (the same
		// Printf-warning pattern is used in the PUT handler's
		// participants block). seeds.csv missing is recoverable,
		// the operator can re-set seeds without re-creating the
		// competition. No rollback to avoid surprising the caller
		// with a deleted record over a non-critical write.
		fmt.Printf("Warning: failed to save seeds: %v\n", err)
	}
	return changed, nil
}

// errRollbackFailed marks a create whose rollback could not remove the
// competition it had half written (rollBackCreatedCompetition).
var errRollbackFailed = errors.New("rollback failed")

// rollBackCreatedCompetition removes the competition a create path wrote
// before a later save of it failed, and answers cause, the error to report.
// When the removal fails as well, the competition's folder is left on disk and
// blocks a retry under the same id ("ID already exists"), so the failure is
// logged and joined to cause (wrapping errRollbackFailed): the operator must be
// told to remove the folder before trying again.
func rollBackCreatedCompetition(store *state.Store, id string, cause error) error {
	if err := store.DeleteCompetition(id); err != nil {
		// The one log line for the failure, cause included. The removal's
		// own error names filesystem paths, so it stays here and is left out
		// of the returned error, which reaches the client.
		log.Printf("mobileapp: rolling back competition %q failed, its folder is left on disk and blocks a retry under this id: %v (after: %v)", id, err, cause)
		return fmt.Errorf("%w; %w%s", cause, errRollbackFailed, rollbackRemedy(id))
	}
	return cause
}

// rollbackRemedy is what follows "rollback failed" when a create could not
// remove the competition it half wrote: which folder is left, and what the
// operator does about it. It names no path.
func rollbackRemedy(id string) string {
	return fmt.Sprintf(": competition %q could not be removed, delete its folder before trying again", id)
}

// codeCompetitionIDUnreadable is the code of a create (POST /competitions, or
// an import row) refused because a competition whose settings cannot be read
// already holds the id: saving over it would destroy what it holds.
const codeCompetitionIDUnreadable = "competition_id_unreadable"

// competitionIDUnreadableMessage is that refusal's sentence. It names no path;
// the read error itself goes to the server log.
func competitionIDUnreadableMessage(id string) string {
	return fmt.Sprintf("competition ID %q is held by a competition whose settings cannot be read; repair or remove it", id)
}

func extractSeeds(players []domain.Player) []domain.SeedAssignment {
	var out []domain.SeedAssignment
	for _, p := range players {
		if p.Seed > 0 {
			// Dojo is half of the seed's identity (domain.SeedKey): without it
			// a seed for either of two same-named players cannot be resolved
			// after a reload, which is exactly the case the seeds.csv Dojo
			// column exists for.
			//
			// BOTH halves are written in the CANONICAL form the roster will
			// read back as, because seeds.csv is resolved against the roster by
			// exact key. These players are the request's, as typed, and the
			// roster save stores them title-cased (helper.CanonicalizePlayerText;
			// helper.CanonicalizeSeedText gives a seed row the same form, for
			// the name and the dojo alike), so writing the raw text here
			// produces a seed row that no longer resolves against its own
			// participant: an operator who retypes a seeded competitor's name
			// or dojo in different casing in the roster box gets a 200 and
			// silently loses the seed, with only "0 seeded" in the panel to
			// show for it.
			seed := domain.SeedAssignment{Name: p.Name, Dojo: p.Dojo, SeedRank: p.Seed}
			helper.CanonicalizeSeedText(&seed)
			out = append(out, seed)
		}
	}
	return out
}

// defaultCompetitionDate gives a competition that states no date the
// tournament's Day 1, the one rule every door that creates a competition
// shares (POST /competitions and the folder import). It leaves an explicit
// date alone and reports whether the date is set afterwards, so a door that
// cannot accept a dateless competition can refuse it (a tournament with no
// date gives it nothing to take).
func defaultCompetitionDate(comp *state.Competition, tourn *state.Tournament) bool {
	if comp.Date == "" && tourn != nil && tourn.Date != "" {
		comp.Date = tourn.Date
	}
	return comp.Date != ""
}

// DefaultCompetitionStartTime is the start time a competition takes when it
// is created or imported with none (bc-pcal operator ruling: every
// competition has a start time). The browser's copy is
// COMPETITION_DEFAULTS.startTime (web-mobile/js/competition_shape.jsx), which
// the Add competition form fills in; testdata/default_competition_start_time.json
// pins the two equal (TestDefaultCompetitionStartTime_SharedTable and
// competition_start_time_default_table.test.jsx).
const DefaultCompetitionStartTime = "09:00"

// Refusal of a settings save that empties a start time the competition
// already has. A competition saved with none before the default existed
// keeps none until it is given one, so only the emptying is refused.
const (
	codeStartTimeRequired = "start_time_required"
	msgStartTimeRequired  = "A start time is needed."
)

// defaultCompetitionStartTime gives a competition that states no start time
// DefaultCompetitionStartTime, on the same doors as defaultCompetitionDate
// (POST /competitions and the folder import). It leaves an explicit start
// time alone. Competitions already saved with none are never filled in.
func defaultCompetitionStartTime(comp *state.Competition) {
	if comp.StartTime == "" {
		comp.StartTime = DefaultCompetitionStartTime
	}
}

// validateCompetitionDateInTournament checks that the competition's Date
// falls within the tournament's day range [Day 1 .. Day N]. When:
//   - comp.Date is empty (optional field) → skip, return nil.
//   - tourn is nil or tourn.Date is empty → skip (can't derive day list yet).
//   - comp.Date is in the derived day list → return nil.
//   - comp.Date is NOT in the derived day list → return a descriptive error.
//
// errcheck: no bare ignored returns, always propagated by callers.
func validateCompetitionDateInTournament(comp *state.Competition, tourn *state.Tournament) error {
	if comp.Date == "" || tourn == nil || tourn.Date == "" {
		return nil
	}
	days := tourn.Days()
	if len(days) == 0 {
		// Tournament date unparseable or DurationDays < 1, skip range check.
		return nil
	}
	for _, d := range days {
		if d == comp.Date {
			return nil
		}
	}
	return fmt.Errorf("date must be one of the tournament days (%s to %s)", days[0], days[len(days)-1])
}

// validateCompetitionDurations enforces the band on the per-phase clock
// durations of an INBOUND request body. Zero means "unset, use the scheduler
// default" and is allowed. Out of band is rejected, never clamped: silently
// rewriting a duration the operator typed is the failure mode this whole
// control exists to prevent.
//
// It is a flat check with no comparison to the stored value, because the store
// pins every duration into this same band as it loads and saves it (see
// normalizeStoredDurations in internal/state). No stored duration can be out of
// band, so there is nothing to grandfather. The bounds live in the state package
// precisely so that normalization and this validator cannot drift apart.
func validateCompetitionDurations(comp *state.Competition) error {
	for _, secs := range []int{comp.PoolMatchDurationSeconds, comp.KnockoutMatchDurationSeconds} {
		if secs == 0 {
			continue
		}
		if secs < state.MinMatchDurationSeconds || secs > state.MaxMatchDurationSeconds {
			return fmt.Errorf("match duration must be between %d and %d seconds", state.MinMatchDurationSeconds, state.MaxMatchDurationSeconds)
		}
	}
	return nil
}

// validateCompetitionFormat returns an HTTP status code + error
// message for an invalid Format value. An empty value is accepted
// (defaults applied on load). An unknown value returns 400.
//
// FR-050a: swiss is now accepted; the caller must ALSO run
// validateSwissConfig when format == swiss to enforce swissRounds >= 1.
func validateCompetitionFormat(format string) (int, error) {
	switch format {
	case "", state.CompFormatKnockout,
		state.CompFormatMixed, state.CompFormatLeague, state.CompFormatSwiss:
		return 0, nil
	default:
		return http.StatusBadRequest, fmt.Errorf("unknown format %q", format)
	}
}

// validateCompetitionShape groups the four shape checks that both the POST
// (create) and PUT (update) competition handlers run: duration bounds,
// format validation, pool-config normalization, and swiss config validation.
func validateCompetitionShape(comp *state.Competition) error {
	if err := validateCompetitionDurations(comp); err != nil {
		return err
	}
	if _, err := validateCompetitionFormat(comp.Format); err != nil {
		return err
	}
	normalizePoolConfig(comp)
	if err := validateSwissConfig(comp); err != nil {
		return err
	}
	return nil
}

// normalizePoolConfig silently zeroes PoolSize and PoolWinners for formats
// that have no pool phase. League has a single implicit pool containing all
// participants (engine overrides PoolSize at start time); knockout is a direct
// elimination bracket with no pools at all. Keeping these fields set for those
// formats is misleading and inconsistent, so we discard them on ingest rather
// than rejecting the request (the engine already ignores them at runtime, and
// the mixed format is the only one where they carry meaning).
//
// Called in both the POST (create) and PUT (update/merge) paths so the API is
// consistent regardless of how the client sends the competition.
func normalizePoolConfig(comp *state.Competition) {
	switch comp.Format {
	case state.CompFormatLeague, state.CompFormatKnockout:
		comp.PoolSize = 0
		comp.PoolWinners = 0
	}
	normalizeExtraQualifiers(comp)
}

// validateMixedPoolSize rejects a competition that lands on mixed format
// with no usable pool size. normalizePoolConfig above only zeroes PoolSize
// for league/knockout; nothing on the way TO mixed requires one, so
// without this a competition could persist a combination the draw can
// never build, and the only failure would surface much later at draw
// time (engine/pools.go: "pool size must be at least 1"), far from the
// request that caused it.
//
// Shared by POST and PUT so both doors read the same message. The two
// callers apply it under different scoping rules (see each call site):
// POST runs it unconditionally, since a create authors a brand-new
// record with nothing to inherit; PUT runs it only when format or
// poolSize is actually CHANGING, so a competition already carrying this
// combination (hand-edited config.md, or one saved before this guard
// existed) stays editable for unrelated fields.
//
// The <= 0 threshold here is DELIBERATELY looser than the client's: both
// admin_setup.jsx and admin_competition_settings.jsx refuse a "Players per
// pool" value below 3 (poolSettingsError, web-mobile/js/
// competition_shape.jsx) before a save ever reaches this handler. The gap
// is intentional, not a mismatch to close -- 3 is a UI-only PRODUCT floor
// (the smallest pool a round-robin is worth running), while this function
// stays at the engine's actual functional minimum ("pool size must be at
// least 1", internal/engine/pools.go) so a hand-edited config.md or an
// imported competition is not retroactively rejected by a rule the client
// invented for its own form, not one the draw itself needs. A maintainer
// tightening this bound to match the client's 3 should re-read
// poolSettingsError's comment first: the two are meant to stay apart.
func validateMixedPoolSize(comp *state.Competition) error {
	if comp.Format == state.CompFormatMixed && comp.PoolSize <= 0 {
		return fmt.Errorf("mixed format requires a pool size of at least 1")
	}
	return nil
}

// defaultPoolSize is the pool size an authoring door fills in when the
// caller omits one. Shared by POST /api/competitions and
// /api/tournament/import so the two doors cannot answer the same body
// differently: import has defaulted an omitted pool size to this number
// for as long as it has existed, and a create that refused the identical
// omission would mean a manifest imported fine while the same competition
// authored over REST took a 400.
//
// Scoped to "mixed" at the POST call site and unscoped at the import one,
// which is a real difference and a deliberately unchanged one: POST runs
// normalizePoolConfig first, so a league/knockout competition has already
// had PoolSize zeroed by the time the default is considered and must stay
// that way. Import does not normalize, so it has always stored this number
// on every format; that is inert (nothing reads PoolSize for a bare
// bracket) and predates this constant, so it is left alone rather than
// changed under cover of a shared name.
const defaultPoolSize = 4

// competitionUpdateRequest is the PUT /competitions/:id body.
//
// It exists for ONE field. Every other setting can be merged from the decoded
// state.Competition directly, because either its zero value is not a value an
// operator can choose, or a sibling sentinel already distinguishes the two
// (TeamMatchType's legacy "" is equivalent to "fixed"). ExtraQualifiers has
// neither property: "" IS the Standard selection, so an omitted key and a
// deliberate switch back to Standard decode identically.
//
// Embedding state.Competition and re-declaring the field at the outer level
// shadows it during decode -- encoding/json prefers the shallower tag -- so
// Competition.ExtraQualifiers stays empty and the pointer carries the truth:
// nil means the key was absent, non-nil means the client sent a value
// (including an explicit ""). The handler resolves the two immediately after
// binding and again against the stored record inside the transform.
type competitionUpdateRequest struct {
	state.Competition
	ExtraQualifiers *string `json:"extraQualifiers"`
	// ExpectedParticipants carries the key's presence the same way: a PUT that
	// omits it (a page that predates the field, or any partial body) keeps the
	// stored count, and an explicit 0 clears it. Without this a settings save
	// that never mentions the field would silently drop the organiser's
	// expected count and shrink every estimate built on it.
	ExpectedParticipants *int `json:"expectedParticipants"`

	// EngiSolo carries the key's presence the same way: a PUT that omits it
	// on a competition that is already engi keeps the stored shape, while a
	// PUT that turns engi on must say single competitors or pairs, since
	// neither is the default (errEngiShapeRequired, operator decision S1).
	EngiSolo *bool `json:"engiSolo"`

	// PublicNames and RevealUntil carry the key's presence the same way: ""
	// is a real value for both (names shown; the end of the tournament), so
	// a body that omits them (a partial body, a page from before the
	// setting) keeps the stored values rather than showing every name again
	// or moving the links' expiry.
	PublicNames *string `json:"publicNames"`
	RevealUntil *string `json:"revealUntil"`

	// RestoreMatchTimes is the exact Undo of a re-time (DR3): the previousTimes
	// the move answered with, sent back with the configVersion that answer
	// carried. A PRESENT list, even an empty one, means "write these times and
	// run no re-time"; an absent one means re-time as the date change asks, so
	// the field is a pointer.
	RestoreMatchTimes *[]engine.MatchTimeChange `json:"restoreMatchTimes"`

	// RetiredKnockoutMatchDurationSeconds exists ONLY to detect a client still
	// sending the pre-rename key and refuse it. It is never read as a value.
	//
	// The rename (playoffs -> knockout) left this body with two retired inputs
	// that behaved in opposite ways: `format: "playoffs"` 400s via
	// validateCompetitionFormat, while an unrecognised JSON key was simply
	// dropped by the decoder -- and because the transform assigns
	// KnockoutMatchDurationSeconds unconditionally, the decoder's zero then
	// overwrote whatever the operator had stored. So the same stale client got
	// a loud refusal for one retired input and silent data loss for the other.
	// Refusing here makes the whole retired-input surface behave one way.
	//
	// Reachable in practice: compiled assets are served with a 5 minute
	// max-age and an already-loaded tab never re-fetches them, so a console
	// left open across an upgrade keeps sending this key.
	RetiredKnockoutMatchDurationSeconds *int `json:"playoffMatchDurationSeconds"`
}

// normalizeExtraQualifiers zeroes ExtraQualifiers (bc-qual LP-5a) for the
// formats it cannot mean anything for: league has no knockout stage,
// knockout has no pool stage, and swiss pairs each round by standings --
// internal/engine's own gate (poolFedKnockout in pools.go) is mixed-only,
// so it never reaches any of them. Zeroing keeps stored config.md
// consistent with what the engine actually uses, and means
// ValidateExtraQualifiers always sees "" for these formats rather than
// depending on the admin UI to have hidden/reset the field itself. Swiss
// was missing from this switch at first (review finding): a swiss record
// carrying a stale non-standard value -- e.g. a mixed larger-pools
// competition later switched to swiss -- then failed
// ValidateExtraQualifiers on every settings PUT over a field the UI hides
// for swiss, so the operator had no way to clear it.
//
// Split out of normalizePoolConfig so the tournament-import path can apply
// THIS rule without also applying the PoolSize/PoolWinners zeroing: that path
// has always defaulted PoolSize for every format (handlers_import.go), and
// changing what it stores for a league is not this rule's business. Both
// callers therefore share one statement of what ExtraQualifiers means per
// format instead of each carrying its own switch.
func normalizeExtraQualifiers(comp *state.Competition) {
	switch comp.Format {
	case state.CompFormatLeague, state.CompFormatKnockout, state.CompFormatSwiss:
		comp.ExtraQualifiers = state.ExtraQualifiersNone
	}
}

// validateSwissConfig enforces FR-050a: when Format == swiss, SwissRounds
// must be at least 1. Returns nil for non-swiss competitions. The caller
// surfaces the error as HTTP 400.
func validateSwissConfig(comp *state.Competition) error {
	if comp.Format != state.CompFormatSwiss {
		return nil
	}
	if comp.SwissRounds < 1 {
		return fmt.Errorf("swiss format requires swissRounds >= 1")
	}
	return nil
}

// validateSwissRoundsCap bounds swissRounds by engine.MaxSwissRounds. It is
// kept out of validateSwissConfig (which every PUT runs) because the cap is
// newer than the field: a stored round count past it must stay editable for
// unrelated fields, since the settings page echoes it back on every save. So
// create and import run it unconditionally and the settings PUT only when
// the format or the round count changes, like the pool-winners and team-size
// caps.
func validateSwissRoundsCap(comp *state.Competition) error {
	if comp.Format == state.CompFormatSwiss && comp.SwissRounds > engine.MaxSwissRounds {
		return fmt.Errorf("swissRounds must be at most %d", engine.MaxSwissRounds)
	}
	return nil
}

// validateNewCompetition is the one chain that judges a competition being
// authored from nothing: the create POST and the draft estimate both ask it,
// so the estimate never accepts a shape the create would refuse. It also
// normalizes, as the create stores: the pool config for formats with no pool
// phase, and an omitted mixed pool size.
func validateNewCompetition(comp *state.Competition) error {
	// Reject invalid competition shape (durations, format, swiss config)
	// and normalize pool config for formats with no pool phase.
	if err := validateCompetitionShape(comp); err != nil {
		return err
	}
	if err := validateSwissRoundsCap(comp); err != nil {
		return err
	}
	// bc-symm: an omitted pool size is DEFAULTED, not refused, and it is
	// defaulted to the same number /api/tournament/import has always
	// used (see defaultPoolSize). Refusing it instead made
	// `POST {"name":"X","format":"mixed","courts":["A"]}` -- a body that
	// returned 201 for the whole life of the endpoint -- start returning
	// 400, while the identical competition arriving through the import door
	// landed fine. Runs after normalizePoolConfig above, so it can only ever
	// fire for "mixed": league and knockout have had PoolSize zeroed by then
	// and must keep it.
	if comp.Format == state.CompFormatMixed && comp.PoolSize == 0 {
		comp.PoolSize = defaultPoolSize
	}
	// PoolSizeMode must be "", "max" or "min" (state.ValidatePoolSizeMode).
	// Checked before ValidatePoolWinners and ValidateExtraQualifiers below,
	// which both read any value but "max" as minimum sizing. A new record
	// inherits nothing, so unlike the change-scoped PUT guard this runs
	// unconditionally.
	if err := state.ValidatePoolSizeMode(comp.PoolSizeMode); err != nil {
		return fmt.Errorf("poolSizeMode: %w", err)
	}
	// What remains for the guard is the value a caller STATED and that the
	// draw could never build (a negative). Unlike the PUT twin
	// (change-scoped, see its call site) a new record inherits nothing, so
	// there is no stored value to protect and no lockout risk in checking
	// unconditionally.
	if err := validateMixedPoolSize(comp); err != nil {
		return err
	}
	if err := comp.ValidatePoolWinners(); err != nil {
		return err
	}
	// TeamMatchType enum-style validation. Empty == fixed (default);
	// "kachinuki" requires TeamSize >= 2. FR-044.
	if err := state.ValidateTeamMatchType(comp.TeamMatchType, comp.TeamSize); err != nil {
		return err
	}
	// Kind must be one of the values the server recognises ("",
	// "individual" or "team"; see state.ValidateCompetitionKind for why ""
	// belongs in that set). A new record has nothing to inherit, so unlike
	// the PUT guard (change-scoped to avoid locking an operator out of an
	// already-stored illegal value) this check runs unconditionally.
	if err := state.ValidateCompetitionKind(comp.Kind); err != nil {
		return fmt.Errorf("kind: %w", err)
	}
	// Team competitions require at least 2 members per team.
	if err := state.ValidateCompetitionTeamSize(comp.Kind, comp.TeamSize); err != nil {
		return err
	}
	// Knockout qualifiers (bc-qual LP-5a): "" is always valid;
	// larger-pools/fill-bracket additionally require minimum-players-per-pool
	// sizing and one or two winners per pool. normalizePoolConfig above already zeroed
	// ExtraQualifiers for league/knockout, so this only ever rejects a
	// genuinely invalid combination for "mixed" (or a hand-crafted request
	// for another format). EffectivePoolWinners() resolves an unset/<=0
	// PoolWinners to the same default of 2 the draw/schedule layers use, so a
	// request that omits poolWinners is judged on the value it will actually
	// run with (see ValidateExtraQualifiers's own doc comment).
	return state.ValidateExtraQualifiers(comp.ExtraQualifiers, comp.PoolSizeMode, comp.EffectivePoolWinners())
}

// validateCompetitionLengths enforces the persisted-string caps from
// validation.go on the settings-relevant string fields of comp. Called
// after trim. Returns the first *ValidationError on failure.
func validateCompetitionLengths(comp *state.Competition) error {
	if err := validateMaxLen("name", comp.Name, MaxLenCompetitionName); err != nil {
		return err
	}
	// rune count, not byte count -- see helper.ValidateNumberPrefix.
	if _, err := helper.ValidateNumberPrefix(comp.NumberPrefix); err != nil {
		return &ValidationError{
			Field:   "numberPrefix",
			Message: fmt.Sprintf("must be <= %d characters", MaxLenCompetitionNumberPrefix),
		}
	}
	if err := validateMaxLen("startTime", comp.StartTime, MaxLenCompetitionStartTime); err != nil {
		return err
	}
	if err := validateMaxLen("date", comp.Date, MaxLenCompetitionDate); err != nil {
		return err
	}
	return nil
}

// validateExpectedParticipants refuses an expected entry count outside 0 to
// engine.MaxEstimateParticipants (0 clears it). The answer is the sentence
// alone, not "field: message", because the operator reads it as it stands.
func validateExpectedParticipants(comp *state.Competition) error {
	if comp.ExpectedParticipants < 0 || comp.ExpectedParticipants > engine.MaxEstimateParticipants {
		return &ValidationError{
			Message: fmt.Sprintf("Expected participants must be a whole number from 0 to %d.", engine.MaxEstimateParticipants),
		}
	}
	return nil
}

// assignDefaultNumberPrefix gives comp a number prefix when the request did not
// carry one, derived from the competition's name and avoiding every prefix
// already in use. It is the app-side twin of the CLI's own defaulting (see
// cmd/create-pools.go): the field is optional to SEND, but a competition never
// ends up without one, because an unprefixed draw would mint bare "1", "2"
// that collide with every sibling competition's numbers and are not tags
// anyone can call at the desk.
//
// Assigning rather than rejecting is deliberate. A 400 would block an operator
// editing an unrelated setting on a competition created before this rule, which
// is precisely when they can least afford to be blocked. The create and
// settings forms pre-fill the same suggestion, so in practice the operator sees
// the value before it is saved rather than having it appear behind them.
//
// Returns an infrastructure error only; a derived prefix is always within the
// length cap (helper.MaxNumberPrefixLen matches MaxLenCompetitionNumberPrefix).
func assignDefaultNumberPrefix(eng *engine.Engine, comp *state.Competition, excludeID string) error {
	if strings.TrimSpace(comp.NumberPrefix) != "" {
		return nil
	}
	prefix, err := eng.DefaultNumberPrefixFor(comp.Name, excludeID)
	if err != nil {
		return err
	}
	comp.NumberPrefix = prefix
	return nil
}

// ensureNumberPrefix is the R7 pre-flight for POST .../start and
// POST .../generate-draw: either can be reached by a legacy competition that
// predates this rule and still carries an empty NumberPrefix on disk (G7),
// and G2 requires the app never draw one without a prefix.
//
// allowed is the engine's OWN precondition for the action (state.CanStart or
// state.CanGenerateDraw), so the gate cannot drift from the switch it
// guards: a competition in any other status is left completely untouched
// (no assignment, no renumber) and the caller's engine call, immediately
// after, rejects it on the engine's own terms.
//
// A competition that already has a prefix skips only the assignment step;
// the renumber still always runs (a cheap read-compare-discard when nothing
// differs), so a retry after an earlier renumber failure actually retries.
//
// Returns (assigned, err): assigned is true only once a NEW prefix has
// actually been SAVED this call, so a caller whose subsequent engine action
// then fails still knows config.md/pools.csv may have already changed and
// must broadcast EventTournamentUpdated even on the error path.
//
// The whole derive -> validate -> persist -> renumber sequence, including
// the rename-lock + atomic-update mechanics and the uniqueness check against
// sibling competitions, is engine.EnsureNumberPrefix (PR #416 finding 1):
// runDrawPipeline's own backstop for non-HTTP callers shares that same
// function, so the two paths cannot drift. Always tolerant of an unreadable
// sibling here: a start/generate-draw request has no "retry with a
// different value" recourse the way create/import do.
func ensureNumberPrefix(eng *engine.Engine, id string, allowed func(state.CompetitionStatus) bool) (bool, error) {
	return eng.EnsureNumberPrefix(id, allowed, true)
}

// respondNumberPrefixPreflightError renders ensureNumberPrefix's OWN failure
// for the start/generate-draw handlers (bc-pnum A5(b)). assigned is true
// only once a prefix has actually been SAVED this call, so config.md (and
// possibly pools.csv, via the unconditional renumber) may have already
// changed even though this request is failing: a broadcast fires so open
// clients refetch rather than show stale state until reload.
//
// The default branch's special wording is scoped correctly BECAUSE it only
// ever fires from ensureNumberPrefix's own error, never a later engine call:
// the one way to reach `default` with `assigned` true here is
// RenumberCompetitors failing right after the save it just made (see
// ensureNumberPrefix's own comment), so naming that explicitly is accurate,
// not a guess. It replaces internalError, which would classify a corrupt
// pools.csv into a generic "corrupt_file" body and drop this specific
// message, the same reason the settings PUT handler avoids internalError for
// its own renumber-failure branch.
func respondNumberPrefixPreflightError(c *gin.Context, hub *Hub, assigned bool, err error) {
	if assigned {
		hub.Broadcast(EventTournamentUpdated, nil)
	}
	var notFound *engine.NotFoundError
	var validation *engine.ValidationError
	if assigned && !errors.As(err, &notFound) && !errors.As(err, &validation) {
		c.JSON(http.StatusInternalServerError, gin.H{
			"error": "a number prefix was assigned but competitors could not be renumbered; retry once pools.csv is repaired",
		})
		return
	}
	respondEngineError(c, err)
}

// runWithNumberPrefixPreflight is the shared
// ensureNumberPrefix -> engineCall -> error-classification sequence common to
// POST .../start and POST .../generate-draw: the pre-flight's OWN failure is
// handled by respondNumberPrefixPreflightError (never conflated with an
// unrelated engineCall failure's wording, see that function's own doc
// comment); once the pre-flight succeeds, engineCall runs and any failure
// there still broadcasts EventTournamentUpdated when the pre-flight had
// itself assigned/saved a prefix -- those writes already landed even though
// THIS call is now failing for an unrelated reason (an empty roster, an
// invalid court allocation, ...), so open clients must be told to refetch
// rather than show stale state until reload -- before classifying the error
// through the shared NotFound/Validation/internal switch.
//
// Returns true only when engineCall itself succeeded, so the caller
// continues with its own load/broadcast/response tail; on false the
// response has already been written and the caller must return immediately.
func runWithNumberPrefixPreflight(c *gin.Context, eng *engine.Engine, hub *Hub, id string, allowed func(state.CompetitionStatus) bool, engineCall func(id string) error) bool {
	assigned, err := ensureNumberPrefix(eng, id, allowed)
	if err != nil {
		respondNumberPrefixPreflightError(c, hub, assigned, err)
		return false
	}
	if err := engineCall(id); err != nil {
		if assigned {
			hub.Broadcast(EventTournamentUpdated, nil)
		}
		respondEngineError(c, err)
		return false
	}
	return true
}

// inheritOrAssignNumberPrefix ensures target carries a non-empty NumberPrefix
// before a competition record is saved: an omitted (empty) value inherits
// stored, and a value still empty after that (G7's legacy shape, or an
// out-of-band edit that left the field blank) is assigned the derived
// default via assignDefaultNumberPrefix.
//
// Shared by BOTH branches of the settings/roster PUT (bc-pnum A3): the
// roster-only branch used to skip this step entirely and return `current`
// straight to save, so a competition whose stored prefix was blank reached
// the unconditional RenumberCompetitors call below with an empty prefix and
// wrote bare "1","2","3" (no letters at all) into pools.csv. RenumberCompetitors
// also now refuses an empty prefix outright as a second line of defense, but
// this is what actually heals the record instead of merely failing loudly.
func inheritOrAssignNumberPrefix(eng *engine.Engine, target *state.Competition, stored, excludeID string) error {
	if target.NumberPrefix == "" {
		target.NumberPrefix = stored
	}
	return assignDefaultNumberPrefix(eng, target, excludeID)
}

// resolvePutNumberPrefix is the PUT /competitions/:id transform's shared
// inherit -> moved -> validate-if-moved sequence, extracted from the
// two near-identical bodies the roster-only and settings-only branches used
// to carry: inheritOrAssignNumberPrefix mutates target's NumberPrefix in
// place, moved reports whether THIS call actually changed it away from
// stored (bc-pnum [blocker]: a write validates only what it moves), and the
// uniqueness/ambiguity check runs against validateName (the roster branch
// always passes "", since a roster-only PUT never changes Name; the
// settings branch passes comp.Name only when it differs from current.Name)
// and the prefix ONLY when moved is true.
//
// when neither applies (the common already-set-prefix roster save),
// this skips CheckUniqueCompFields entirely rather than call it with two
// empty fields to no-op on -- engine.CheckUniqueCompFields's own early
// return covers any OTHER caller that reaches it with both fields empty,
// but skipping the call altogether here also skips paying for building the
// (empty) arguments and keeps the "nothing to validate" case visible at the
// call site, not just inside the callee.
func resolvePutNumberPrefix(eng *engine.Engine, target *state.Competition, storedPrefix, validateName, id string) (moved bool, infraErr, validationErr error) {
	if err := inheritOrAssignNumberPrefix(eng, target, storedPrefix, id); err != nil {
		return false, err, nil
	}
	moved = target.NumberPrefix != storedPrefix
	if !moved && validateName == "" {
		return moved, nil, nil
	}
	validatePrefix := ""
	if moved {
		validatePrefix = target.NumberPrefix
	}
	err := eng.CheckUniqueCompFields(validateName, validatePrefix, id)
	var validation *engine.ValidationError
	if errors.As(err, &validation) {
		return moved, nil, validation
	}
	return moved, err, nil
}

// validateRankOverrides checks a pool-rank override request's ranks (the
// group form, or the single form as a one-entry group) against what the
// request alone can show: every entry names a player and a positive rank, and
// no player or rank appears twice. The cap is an absolute overflow guard,
// defense-in-depth against weird stale-pool or LoadPools-error edge cases;
// the rank is checked against the pool's actual size, and the id against its
// roster (poolHasPlayerID), once the pool is loaded.
func validateRankOverrides(ranks []engine.RankOverride) error {
	players := make(map[string]bool, len(ranks))
	places := make(map[int]bool, len(ranks))
	for _, r := range ranks {
		switch {
		case r.PlayerID == "":
			return fmt.Errorf("playerId is required")
		case r.Rank <= 0:
			return fmt.Errorf("rank must be a positive integer")
		case r.Rank > helper.MaxRankOverride:
			return fmt.Errorf("rank must be a positive integer ≤ %d", helper.MaxRankOverride)
		case players[r.PlayerID]:
			return fmt.Errorf("playerId %q is given more than one rank", r.PlayerID)
		case places[r.Rank]:
			return fmt.Errorf("rank %d is given to more than one player", r.Rank)
		}
		players[r.PlayerID], places[r.Rank] = true, true
	}
	return nil
}

// poolHasPlayerID validates the pool-rank override request's target id
// against the pool's OWN roster rather than trusting it verbatim from the
// request. playerID is REQUIRED (operator ruling bc-pnum): a pool-rank
// override is a record resolved by id only, so there is no
// playerName/playerDojo narrowing path left to fall back to. playerID must
// name a player actually in this pool; a wrong/foreign/blank id is a 400,
// never a silent name-based guess. The override is then saved keyed by
// playerID alone (SaveRankOverridesChanged), so no name/dojo lookup is
// needed once this check passes.
func poolHasPlayerID(players []domain.Player, playerID string) error {
	if playerID == "" {
		return fmt.Errorf("playerId is required")
	}
	for _, p := range players {
		if p.ID == playerID {
			return nil
		}
	}
	return fmt.Errorf("playerId %q not found in this pool", playerID)
}

// loadAllCompetitions lists every competition id on disk and loads its
// config, skipping (not failing on) an id whose own load errors -- one
// unreadable competition record must not blank the whole list, matching
// the viewer aggregate's own per-competition degrade-and-log policy
// (loadViewerCompetition, handlers_viewer.go). Shared by the admin
// GET /competitions listing below and the tournament response builder
// (buildTournamentResponse, handlers_tournament.go) so both surfaces list
// competitions the same way rather than reimplementing the id-then-load
// loop twice.
func loadAllCompetitions(store *state.Store) ([]*state.Competition, error) {
	ids, err := store.ListCompetitions()
	if err != nil {
		return nil, err
	}
	comps := make([]*state.Competition, 0, len(ids))
	for _, id := range ids {
		comp, err := store.LoadCompetition(id)
		if err != nil {
			// A missing config.md returns (nil, nil), never here -- only a
			// genuine load error (unparseable YAML, an I/O fault) reaches
			// this branch, and the doc comment above promises exactly this
			// breadcrumb: keep the competition list available, but log which
			// one silently vanished from it.
			log.Printf("mobileapp: loadAllCompetitions %s: load competition: %v", id, err)
			continue
		}
		if comp != nil {
			comps = append(comps, comp)
		}
	}
	return comps, nil
}

// migrateMissingNumberPrefixes runs the load-time number-prefix migration
// when the set just read off disk contains a competition without one, and
// returns the set to serve.
//
// The mobile-app command runs the same migration once at startup, which
// covers every competition present when the process began. It does not cover
// one that appears afterwards, and on a laptop at a venue that happens: an
// operator restores a folder from a backup, or copies a competition across
// from another machine, while the app is running. Measured before this
// existed, such a competition was listed with no prefix at all and stayed
// that way until the next restart or until someone tried to draw it.
//
// This is a WRITE reached from a read, deliberately, and it is the operator
// ruling of 2026-09-03 applied where the load actually happens: migrate on
// load, not on the next save. It is safe in the way the participants.csv
// id migration is NOT: an absent number_prefix is an absent YAML field with
// exactly one meaning, so nothing here has to guess what the stored bytes
// were -- contrast internal/state/legacy_upgrade.go's header, where a
// no-id roster and a non-UUID-id roster are byte-identical and a read-side
// rewrite corrupted both.
//
// Gated on something actually being missing, so the steady state pays one
// loop over structs already in memory. Idempotent and safe to race: the
// migration takes the competition-rename lock and re-reads under it, so a
// second caller that saw the same gap assigns nothing. A failure is logged
// and the competitions are served as they were -- a listing must not fail
// over a repair.
func migrateMissingNumberPrefixes(store *state.Store, eng *engine.Engine, comps []*state.Competition) []*state.Competition {
	missing := false
	for _, comp := range comps {
		if comp != nil && strings.TrimSpace(comp.NumberPrefix) == "" {
			missing = true
			break
		}
	}
	if !missing {
		return comps
	}
	migrated, err := eng.MigrateNumberPrefixes()
	if err != nil {
		log.Printf("mobileapp: number-prefix migration on load: %v", err)
		return comps
	}
	if len(migrated) == 0 {
		return comps
	}
	log.Printf("mobileapp: assigned number prefixes on load to competitions saved elsewhere: %v", migrated)
	reloaded, err := loadAllCompetitions(store)
	if err != nil {
		log.Printf("mobileapp: number-prefix migration on load: re-list: %v", err)
		return comps
	}
	return reloaded
}

func RegisterCompetitionHandlers(r *gin.RouterGroup, store *state.Store, eng *engine.Engine, hub *Hub) {
	// A chusen's order and a reset of the overrides are ordered by arrival: a
	// request the outbox gave up on can land after its resend and after the
	// next write, so a late duplicate of one already applied is answered as
	// recorded (writeOnce, Z3).
	poolRanksOnce := newWriteOnce()
	r.GET("/competitions", func(c *gin.Context) {
		comps, err := loadAllCompetitions(store)
		if err != nil {
			internalError(c, err)
			return
		}
		migrated := migrateMissingNumberPrefixes(store, eng, comps)
		for _, comp := range migrated {
			if comp != nil {
				comp.ConfigVersion = state.ConfigVersion(comp)
			}
		}
		c.JSON(http.StatusOK, migrated)
	})

	// GET /number-prefix-default?name=, previews the number prefix
	// assignDefaultNumberPrefix would pick for a NEW competition named name.
	// Read-only, over the engine's one derivation
	// (engine.DefaultNumberPrefixFor, R6/R9), the same call every assigning
	// path makes, so the value previewed here is the value a save would
	// actually assign.
	//
	// deliberately NOT under /competitions/ (moved from
	// /competitions/number-prefix-default). gin v1.12 resolves a static
	// segment before a wildcard, so a competition whose id slugs to
	// "number-prefix-default" (e.g. name "Number Prefix Default", or an
	// explicit id on POST /competitions) could never be fetched via
	// GET /competitions/:id -- this static route always won the match
	// first. Same auth posture as before: still registered on the
	// AuthMiddleware-gated admin `r` group, just one path segment up.
	//
	// The CREATE form (admin_setup.jsx AdminCreateCompetition) is the only
	// caller: the competition doesn't exist yet, so there is nothing to
	// exclude from the taken set. bc-pnum B5: an `exclude` query param used
	// to exist for a settings-screen pre-fill caller that was built (20edcb0f)
	// and retired (bf0a4635) before this endpoint's first release; it never
	// had a second caller and is removed, not merely unused, so it cannot
	// silently come back as dead residue. A blank name is a valid query (the
	// operator hasn't typed one yet) and resolves through
	// helper.DefaultNumberPrefix's own fallback, same as every other caller.
	r.GET("/number-prefix-default", func(c *gin.Context) {
		prefix, err := eng.DefaultNumberPrefixFor(c.Query("name"), "")
		if err != nil {
			internalError(c, err)
			return
		}
		c.JSON(http.StatusOK, gin.H{"numberPrefix": prefix})
	})

	r.POST("/competitions", func(c *gin.Context) {
		// publicNames carries the key's presence, as the settings PUT's
		// extraQualifiers does: "" is a real value (names shown), and an
		// omitted key means "start with the tournament default" (E2).
		var req struct {
			state.Competition
			PublicNames *string `json:"publicNames"`
			// EngiSolo carries the key's presence too: an engi competition
			// must say whether its sides are single competitors or pairs,
			// and an omitted key is neither (errEngiShapeRequired).
			EngiSolo *bool `json:"engiSolo"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		comp := req.Competition
		// The reveal secret is the server's to mint (json:"-" keeps it off
		// the wire both ways); zeroed here so no path into this record can
		// carry one in.
		comp.RevealSecret = ""
		// A new competition's list was never shuffled, whatever the body says:
		// only a roster PUT records a shuffle (markRosterShuffled).
		comp.RosterShuffled = false
		// Whether a draft is public is the draw routes' to say; a new
		// competition has no draw, whatever the body says.
		comp.DrawHidden = false

		comp.Name = strings.TrimSpace(comp.Name)
		// Trim NumberPrefix too so untrimmed input from the SETTINGS edit
		// path can't land as "  A" / participants becoming "  A1" / etc.
		// Mirrors the comp.Name trim above (and the frontend trim in
		// admin_competition.jsx saveNow + admin_setup.jsx create).
		comp.NumberPrefix = strings.TrimSpace(comp.NumberPrefix)
		// Trim the remaining string fields too. Cross-file guard symmetry
		// with handlers_import.go (which trims all 7 string fields). The
		// admin UI sends these via dropdowns / time / date inputs that
		// don't pad, but a hand-crafted POST could send "  individual  "
		// as Kind, downstream switch statements would silently fall
		// through to "unknown kind" semantics.
		comp.Kind = strings.TrimSpace(comp.Kind)
		comp.Format = strings.TrimSpace(comp.Format)
		comp.PoolSizeMode = strings.TrimSpace(comp.PoolSizeMode)
		// bc-qual LP-5a: same defense-in-depth trim as the other enum-style
		// fields above/below. The admin UI (admin_setup.jsx) only ever sends
		// one of the three canonical values via radio buttons, but a
		// hand-crafted request could pad it (" larger-pools ") and get an
		// "unknown extraQualifiers" 400 from ValidateExtraQualifiers below
		// instead of silently mismatching the switch on the engine side.
		comp.ExtraQualifiers = strings.TrimSpace(comp.ExtraQualifiers)
		comp.StartTime = strings.TrimSpace(comp.StartTime)
		comp.Date = strings.TrimSpace(comp.Date)

		// Reject whitespace-only Name. The admin_setup.jsx Create form
		// validates this client-side (deriveCompetitionName + the
		// empty-name check), but hand-crafted POSTs with an explicit
		// `id` bypass the slugifyID empty-name fallback below, so
		// without this guard, an explicit-ID request with Name="   "
		// lands as Name="" on disk and renders a blank competition
		// card. Cross-file guard symmetry with handlers_tournament.go
		// (which rejects empty Name on PUT and POST).
		if comp.Name == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "competition name is required"})
			return
		}

		if err := validateCompetitionLengths(&comp); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		if err := validateExpectedParticipants(&comp); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// Engi is mutually exclusive with team competitions: engi is never a
		// team, whether each side is one competitor or a pair (the score
		// editor skips the team check for engi and the scoring backend treats
		// engi as non-team). The
		// admin UI hides the Engi toggle unless kind=individual, but reject the
		// contradictory combination here so a hand-crafted POST can't create a
		// team comp with engi=true and route its matches to the wrong scorer.
		if comp.Engi && comp.IsTeam() {
			c.JSON(http.StatusBadRequest, gin.H{"error": "engi is only valid for individual competitions, not team"})
			return
		}
		// EngiSolo (single competitors per engi side) means something only
		// with Engi, so a competition created without engi stores it off. An
		// engi competition must choose (operator decision S1): neither shape
		// is the default.
		if comp.Engi && req.EngiSolo == nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": errEngiShapeRequired.Error()})
			return
		}
		comp.EngiSolo = comp.Engi && req.EngiSolo != nil && *req.EngiSolo

		// POST /competitions can land with an embedded roster via
		// saveCompetitionWithPlayers, same required-field and length
		// caps as the roster-PUT branch and POST /participants.
		for i, p := range comp.Players {
			if err := validatePlayerRequired(p.Name, p.Dojo); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("players[%d]: %s", i, err.Error())})
				return
			}
			if err := validatePlayerLengths(p.Name, p.DisplayName, p.Dojo, p.Source, p.Metadata); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("players[%d]: %s", i, err.Error())})
				return
			}
			comp.Players[i].Source = helper.CanonicalRegistrationSource(p.Source)
		}

		// Reject non-canonical Date format. See validateDateDMY in
		// handlers_tournament.go for the canonical-format rationale.
		if err := validateDateDMY(comp.Date); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// Load the tournament to (a) default the competition date to Day 1
		// and (b) enforce the date-in-range constraint. Tournament load can
		// return nil when no tournament.md exists yet (new setup); both steps
		// skip gracefully in that case.
		createTourn, err := store.LoadTournament()
		if err != nil {
			internalError(c, err)
			return
		}
		// Default the competition date to the tournament's Day 1 when the
		// client sends an empty date. Pre-fix: the frontend seeded the date
		// from tournament.date directly (JS), but the backend defaulted to
		// today when it was empty, using Day 1 is the correct multi-day
		// behaviour and also keeps server and client in sync.
		defaultCompetitionDate(&comp, createTourn)
		defaultCompetitionStartTime(&comp)

		// Reject a competition date that falls outside the tournament's day
		// range. Skipped when tournament has no date configured.
		if err := validateCompetitionDateInTournament(&comp, createTourn); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// Guarantee >=1 court: empty competition courts inherit the
		// tournament's courts so every match carries a real court label
		// (otherwise the per-court Shiaijo operator view can't surface them).
		//
		// Resolved BEFORE the court validators below, not after. An omitted
		// court list is not "no allocation", it is "the tournament's
		// allocation", and that is the list this handler persists, so that is
		// the list the rules have to see. Validating first let a 3-shiaijo
		// venue create a 3-shiaijo competition simply by leaving `courts` out
		// of the body, while the operator who spelled ["A","B","C"] out was
		// refused: the operator who states their intent lost to the one who
		// said nothing. R9 requires the DERIVED value to be validated wherever
		// an allocation is derived rather than chosen.
		comp.Courts = resolveCompetitionCourts(comp.Courts, createTourn)

		// Cross-file guard symmetry with POST/PUT /tournament: same
		// label + cap check via validateCompetitionCourts (looser than
		// the tournament version only in that it accepts an empty list,
		// which by this point resolution has already ruled out). Defense
		// against direct API callers sending multi-character labels.
		//
		// The full gate, since a create authors a brand-new allocation and has
		// no stored value to preserve. The settings PUT defers it instead; see
		// the comment on its call site.
		if err := validateCompetitionCourts(comp.Courts, comp.Format, createTourn); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "courts: " + err.Error()})
			return
		}

		if err := validateNewCompetition(&comp); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// What the public pages show for this competition's competitors. A
		// new competition starts with the tournament default when the body
		// does not choose (E2, state.NewCompetitionPublicNames), except a
		// Swiss one and in a self-run tournament, where it starts with names
		// shown rather than being refused for a choice the organiser never
		// made here.
		publicNames := state.NewCompetitionPublicNames(createTourn, comp.Format)
		if req.PublicNames != nil {
			publicNames = strings.TrimSpace(*req.PublicNames)
		}
		comp.RevealUntil = strings.TrimSpace(comp.RevealUntil)
		if msg := validatePublicNamesValue("publicNames", publicNames); msg != "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": msg})
			return
		}
		if msg := validateRevealUntilValue(comp.RevealUntil); msg != "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": msg})
			return
		}
		if status, code, msg := publicNamesRefusal(publicNames, comp.Format, true, true, createTourn); status != 0 {
			c.JSON(status, gin.H{"error": msg, "code": code})
			return
		}
		if err := setPublicNames(&comp, publicNames); err != nil {
			internalError(c, err)
			return
		}

		// Derive ID from name BEFORE acquiring the rename lock, the ID
		// derivation has no concurrency concern (pure function of Name)
		// and an empty derived ID should fast-fail without holding the
		// global mutex.
		if comp.ID == "" {
			comp.ID = slugifyID(comp.Name)
			if comp.ID == "" {
				c.JSON(http.StatusBadRequest, gin.H{"error": "competition ID is required (could not derive one from name)"})
				return
			}
		}
		// Validate the derived OR caller-supplied ID upfront with a 400.
		// Without this, a non-empty but invalid ID (e.g. "../../etc/passwd"
		// or "foo bar") would skip the derive block, then LoadCompetition
		// would silently drop the validation error (`_, _:=`), and the
		// SaveCompetitionChanged inside saveCompetitionWithPlayers would
		// surface "invalid competition ID" as a 500, masking malformed
		// input as a server failure. The middleware.requireValidCompID
		// helper does the equivalent check for routes that take: id in
		// the URL; this is the body-supplied-id sibling.
		if err := state.ValidateCompetitionID(comp.ID); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}

		// Atomic uniqueness-check + save under the global
		// competition-rename mutex. Closes the AB-BA window where two
		// concurrent POSTs (or PUT renames) to the same new name both
		// passed CheckUniqueCompFields (each seeing the other still had
		// its old name) and both landed. See state.Store
		// WithCompetitionRenameLock for full rationale.
		//
		// Also checks ID uniqueness: pre-fix, a POST with an existing
		// `id` but different `name` passed CheckUniqueCompFields (the
		// name was unique) and then SaveCompetitionChanged silently
		// overwrote the existing competition. POST is documented as
		// CREATE, so an existing ID is a 409 / 400 case.
		// A new kachinuki competition has no encounter overtime for the load
		// repair to clear, since every write strips it, so it starts marked
		// rather than having its config.md rewritten on the next start.
		comp.KachinukiEncounterEnchoCleared = comp.IsKachinuki()
		// Likewise it has no lineup for a round to give to its matches, and no
		// writer left that creates one.
		comp.RoundLineupsConverted = true
		var validationErr, idErr, unreadableErr error
		lockErr := store.WithCompetitionRenameLock(func() error {
			existing, loadErr := store.LoadCompetition(comp.ID)
			if loadErr != nil {
				loadErr = fmt.Errorf("check competition ID %q: %w", comp.ID, loadErr)
				if !state.IsSettingsUnparseable(loadErr) {
					return loadErr // a read fault, not the competition's own settings
				}
				// An unreadable config.md under this id is not a free id:
				// saving over it would destroy whatever it holds.
				unreadableErr = loadErr
				return nil
			}
			if existing != nil {
				idErr = fmt.Errorf("competition ID %q already exists", comp.ID)
				return nil
			}
			if dErr := assignDefaultNumberPrefix(eng, &comp, ""); dErr != nil {
				return dErr
			}
			if err := eng.CheckUniqueCompFields(comp.Name, comp.NumberPrefix, ""); err != nil {
				var validation *engine.ValidationError
				if errors.As(err, &validation) {
					validationErr = validation
					return nil
				}
				return err
			}
			_, saveErr := saveCompetitionWithPlayers(&comp, store)
			return saveErr
		})
		err = lockErr
		if unreadableErr != nil {
			logRequestError(c, unreadableErr)
			c.JSON(http.StatusConflict, gin.H{
				"error": competitionIDUnreadableMessage(comp.ID),
				"code":  codeCompetitionIDUnreadable,
			})
			return
		}
		if idErr != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": idErr.Error()})
			return
		}
		if validationErr != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": validationErr.Error()})
			return
		}
		if err != nil {
			// Checked BEFORE the errSaveParticipants branch below, which would
			// otherwise bury any of these as a generic 500: a duplicate/
			// reserved/blank-dojo roster entry is the operator's to fix, and
			// the message names the offending row. Without this the create
			// path answered 500 "failed to save participants" (after rolling
			// the competition back) for input the PUT roster path answers
			// with a specific 4xx naming the row -- same rule, two different
			// verdicts. respondRosterWriteError (errors.go) is the one shared
			// classifier for these sentinels; err.Error() is safe to return
			// verbatim for all of them (see its doc for why ErrDuplicateName
			// specifically must not go through errors.Unwrap instead).
			if errors.Is(err, errRollbackFailed) {
				// Ahead of the roster classifier too: whatever failed the
				// save, the operator must hear that the half-saved
				// competition is still on disk, since it blocks the retry.
				// rollBackCreatedCompetition has already logged both
				// failures, so this answers without logging them again; the
				// causes (filesystem paths) stay in that log line.
				c.JSON(http.StatusInternalServerError, gin.H{
					"error": fmt.Sprintf("failed to save participants, and competition %q could not be removed: delete its folder before trying again", comp.ID),
				})
				return
			}
			if respondRosterWriteError(c, err) {
				return
			}
			if errors.Is(err, errSaveParticipants) {
				// Safe label to the client; the wrapped cause is logged, not returned.
				internalError(c, err, "failed to save participants")
				return
			}
			internalError(c, err)
			return
		}

		if loaded, lerr := store.LoadCompetition(comp.ID); lerr == nil && loaded != nil {
			comp.ConfigVersion = state.ConfigVersion(loaded)
		} else {
			// Reload failed. The save normalised comp in place before writing
			// it (saveCompetitionChangedLocked), so comp is the record written
			// and its version is the stored one: the next save stays checked.
			comp.ConfigVersion = state.ConfigVersion(&comp)
		}
		if comp.Players != nil {
			comp.RosterVersion = state.RosterVersion(comp.Players)
		}

		hub.Broadcast(EventTournamentUpdated, nil)
		c.JSON(http.StatusCreated, comp)
	})

	r.GET("/competitions/:id", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		comp, err := store.LoadCompetition(id)
		if err != nil {
			internalError(c, err)
			return
		}
		if comp == nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "competition not found"})
			return
		}
		comp.ConfigVersion = state.ConfigVersion(comp)
		c.JSON(http.StatusOK, withAwardsVersion(comp))
	})

	// GET /competitions/:id/draw-warnings, the seed-placement warnings for the
	// competition's draw (R2/D7). Read-only and admin-gated: it is advice to
	// the operator about a constraint the seeding rules had to relax, not
	// something a spectator needs, so it is deliberately NOT on the viewer
	// endpoints the public surfaces read.
	//
	// It exists as its own endpoint because the operator console loads a
	// competition through the public viewer detail, so a field on the admin
	// competition record would never reach the page that has to show it.
	// Always 200 with a (possibly empty) list for a competition that exists:
	// no seeds, no draw and nothing to relax are all normal, and none of them
	// is an error.
	r.GET("/competitions/:id/draw-warnings", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		comp, err := store.LoadCompetition(id)
		if err != nil {
			internalError(c, err)
			return
		}
		if comp == nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "competition not found"})
			return
		}
		warnings := eng.SeedWarningsFor(comp)
		if warnings == nil {
			warnings = []string{}
		}
		c.JSON(http.StatusOK, gin.H{"warnings": warnings})
	})

	// GET /competitions/:id/schedule/estimate, pre-draw schedule estimate
	// for a specific competition. Read-only; main-password gated (registered
	// under adminGroup via RegisterCompetitionHandlers). Returns a ScheduleEstimate JSON body; 404 for unknown
	// competition. mp-zoh Phase 3.
	r.GET("/competitions/:id/schedule/estimate", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		estimate, err := eng.EstimateScheduleForCompetition(id)
		if err != nil {
			respondEngineError(c, err)
			return
		}
		courtEnds, err := eng.CourtEnds(id)
		if err != nil {
			log.Printf("mobileapp: competition %s: court ends: %v", id, err)
		} else {
			estimate.CourtEnds = courtEnds
		}
		c.JSON(http.StatusOK, estimate)
	})

	// GET /competitions/:id/schedule/clashes, court (shiaijo) scheduling
	// conflicts between this competition and every other one (same day, shared
	// court, overlapping time windows). Read-only, main-password gated. Returns
	// a (possibly empty) ClashWarning array; 404 for an unknown competition.
	// Non-blocking by design: the SPA surfaces these as a warning after a
	// settings save / create, it does not reject the save. (mp-4a52)
	r.GET("/competitions/:id/schedule/clashes", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		clashes, err := eng.DetectClashesForCompetition(id)
		if err != nil {
			respondEngineError(c, err)
			return
		}
		c.JSON(http.StatusOK, clashes)
	})

	r.PUT("/competitions/:id", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		var req competitionUpdateRequest
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		comp := req.Competition
		// rosterShuffled in the body is a request to record a shuffle, never
		// the value to store: it is taken out of the record here and acted on
		// only after the roster save lands (markRosterShuffled below).
		recordShuffle := comp.RosterShuffled
		comp.RosterShuffled = false
		if req.ExtraQualifiers != nil {
			comp.ExtraQualifiers = *req.ExtraQualifiers
		}
		if req.ExpectedParticipants != nil {
			comp.ExpectedParticipants = *req.ExpectedParticipants
		}
		if req.PublicNames != nil {
			trimmed := strings.TrimSpace(*req.PublicNames)
			req.PublicNames = &trimmed
		}
		if req.RevealUntil != nil {
			trimmed := strings.TrimSpace(*req.RevealUntil)
			req.RevealUntil = &trimmed
		}
		// Refuse the pre-rename duration key rather than letting the decoder
		// drop it and the transform zero the stored value. See the field's
		// comment on competitionUpdateRequest.
		if req.RetiredKnockoutMatchDurationSeconds != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "playoffMatchDurationSeconds was renamed to knockoutMatchDurationSeconds; reload the page to pick up the current version"})
			return
		}
		// Reject mismatched body.ID rather than silently overriding it.
		// Pre-fix, a caller doing `PUT /api/competitions/comp-a` with
		// `{"id":"comp-b",...}` would have its body.ID silently ignored
		// (the line below set comp.ID = id from the URL). That accepted
		// malformed input as valid; the safer contract is to surface
		// the mismatch.
		if comp.ID != "" && comp.ID != id {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("competition ID mismatch: URL %q vs body %q", id, comp.ID)})
			return
		}
		comp.ID = id // ensure ID matches URL (also for empty-body case)
		// An Undo restores times under the version of the answer it undoes, so
		// a restore without one could overwrite a later change.
		if req.RestoreMatchTimes != nil && comp.ConfigVersion == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "restoreMatchTimes needs the configVersion of the save it undoes"})
			return
		}

		// This handler doubles as a roster writer (a non-nil Players field
		// below triggers SaveParticipants/SaveSeeds). It needs no second
		// password: the admin sign-in is enough (operator ruling 2026-10-12),
		// and in self-run the route is organiser-only
		// (isSelfRunMainGatedConfigRoute).

		comp.Name = strings.TrimSpace(comp.Name)
		// See POST handler comment, same trim is needed here so the
		// SETTINGS edit path can't persist whitespace-padded prefixes.
		comp.NumberPrefix = strings.TrimSpace(comp.NumberPrefix)
		// Cross-file guard symmetry with handlers_import.go and the POST
		// handler above. The admin UI uses dropdowns for Kind/Format/
		// PoolSizeMode and date/time pickers for StartTime/Date, none
		// of which produce padded values, but defense-in-depth against
		// hand-crafted PUT requests.
		comp.Kind = strings.TrimSpace(comp.Kind)
		comp.Format = strings.TrimSpace(comp.Format)
		comp.PoolSizeMode = strings.TrimSpace(comp.PoolSizeMode)
		// bc-qual LP-5a: same defense-in-depth trim as the other enum-style
		// fields above/below. The admin UI (admin_setup.jsx) only ever sends
		// one of the three canonical values via radio buttons, but a
		// hand-crafted request could pad it (" larger-pools ") and get an
		// "unknown extraQualifiers" 400 from ValidateExtraQualifiers below
		// instead of silently mismatching the switch on the engine side.
		comp.ExtraQualifiers = strings.TrimSpace(comp.ExtraQualifiers)
		comp.StartTime = strings.TrimSpace(comp.StartTime)
		comp.Date = strings.TrimSpace(comp.Date)

		// Roster-PUT length caps. Settings-only PUT's caps are gated
		// below behind `comp.Players == nil`; the roster-PUT path takes
		// the other branch in the transform and skips them, so check
		// player fields here unconditionally when a roster is being
		// saved. Mirrors the POST /participants validation in
		// handlers_participants.go.
		if comp.Players != nil {
			for i, p := range comp.Players {
				if err := validatePlayerRequired(p.Name, p.Dojo); err != nil {
					c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("players[%d]: %s", i, err.Error())})
					return
				}
				if err := validatePlayerLengths(p.Name, p.DisplayName, p.Dojo, p.Source, p.Metadata); err != nil {
					c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("players[%d]: %s", i, err.Error())})
					return
				}
				comp.Players[i].Source = helper.CanonicalRegistrationSource(p.Source)
			}
		}

		// Settings-specific validations, gate on comp.Players == nil
		// (settings-only PUT). Roster-only PUTs (comp.Players != nil)
		// carry a stale-snapshot of settings fields from the frontend
		// (AdminParticipants spreads `{ ...c, players: np }` over a
		// possibly outdated `c`), and those fields are IGNORED downstream
		// of the transform branch decision. Pre-fix, an on-disk
		// legacy/stale settings value (e.g. a pre-DMY-canonical Date
		// like `2026-05-12`) made the roster save fail with
		// "date must be DD-MM-YYYY" even though the date wasn't being
		// edited, the validators ran before the branch decision and
		// rejected on a field the request was about to ignore. Moving
		// these behind `comp.Players == nil` keeps the defense-in-depth
		// against bad settings PUTs and unblocks roster saves on legacy
		// state.
		// Declared out here (not in the settings branch that loads it) so the
		// update transform below can read it for the orphaned-shiaijo check,
		// which needs the STORED allocation and therefore runs inside the
		// transform. Stays nil on the roster-only path, where no court is
		// being written.
		var putTourn *state.Tournament
		if comp.Players == nil {
			// Reject whitespace-only Name (see POST handler above). The
			// admin SETTINGS edit path (AdminSettings.saveNow in
			// admin_competition.jsx) empty-checks the name client-side
			// first, defense-in-depth for direct API callers.
			if comp.Name == "" {
				c.JSON(http.StatusBadRequest, gin.H{"error": "competition name is required"})
				return
			}

			if err := validateCompetitionLengths(&comp); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
			if err := validateExpectedParticipants(&comp); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}

			// Reject non-canonical Date format.
			if err := validateDateDMY(comp.Date); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}

			// Enforce the competition-date-in-tournament-range constraint.
			// Load tournament outside the rename lock to avoid holding the
			// lock during I/O. Tournament load is read-only and idempotent,
			// so the window between load and the lock acquisition is safe
			// (the worst case is a missed tournament date update, which
			// would just skip the range check, a harmless skip vs. a
			// deadlock is the right trade-off).
			loadedTourn, putTournErr := store.LoadTournament()
			if putTournErr != nil {
				internalError(c, putTournErr)
				return
			}
			putTourn = loadedTourn
			if err := validateCompetitionDateInTournament(&comp, putTourn); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}

			// Cross-file guard symmetry with POST handler + POST/PUT /tournament:
			// label + cap check (empty allowed because it MEANS "inherit the
			// tournament's shiaijo", which resolveCompetitionCourts
			// materialises just below).
			//
			// This is validateCourtLabels, NOT validateCompetitionCourts:
			// the count and membership halves of that validator need the STORED
			// allocation to decide, so it runs inside the update transform
			// below, where `current` is loaded. A PUT that leaves an already-invalid allocation
			// alone must SUCCEED, otherwise a competition saved before the
			// rule existed could never have its name, date or durations
			// edited again. Only a change TO an invalid allocation is
			// rejected. The count check downstream sees the RESOLVED list,
			// since resolveCompetitionCourts runs just below.
			if err := validateCourtLabels(comp.Courts); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": "courts: " + err.Error()})
				return
			}

			// Guarantee >=1 court: a settings PUT that clears courts (or a
			// direct API caller sending none) inherits the tournament's
			// courts so every match carries a real court label. The transform
			// below copies comp.Courts onto current for settings-only PUTs.
			comp.Courts = resolveCompetitionCourts(comp.Courts, putTourn)

			// Reject invalid competition shape (durations, format, swiss config)
			// and normalize pool config for formats with no pool phase.
			if err := validateCompetitionShape(&comp); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}

			// TeamMatchType enum-style validation. Empty == fixed (default);
			// "kachinuki" requires TeamSize >= 2. FR-044. Settings-only PUT
			// (comp.Players == nil): roster-only PUTs carry a stale
			// snapshot of TeamMatchType from the frontend which is
			// ignored downstream (the transform only copies whitelisted
			// settings fields), matching the gate logic for the other
			// validators in this block.
			if err := state.ValidateTeamMatchType(comp.TeamMatchType, comp.TeamSize); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}

			// Team competitions require at least 2 members per team. The
			// MaxTeamSize cap is judged in the transform below, on a change only.
			if err := state.ValidateTeamSizeShape(comp.Kind, comp.TeamSize); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}

			// Knockout qualifiers (bc-qual LP-5a). Same rule/rationale as
			// the POST handler above; settings-only PUT (comp.Players ==
			// nil) gate matches the other validators in this block.
			if err := state.ValidateExtraQualifiers(comp.ExtraQualifiers, comp.PoolSizeMode, comp.EffectivePoolWinners()); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}

			// The public-names option and the reveal links' expiry, as
			// sent. Whether the option may land (self-run, Swiss) is judged
			// in the transform, against the stored option and format.
			if req.PublicNames != nil {
				if msg := validatePublicNamesValue("publicNames", *req.PublicNames); msg != "" {
					c.JSON(http.StatusBadRequest, gin.H{"error": msg})
					return
				}
			}
			if req.RevealUntil != nil {
				if msg := validateRevealUntilValue(*req.RevealUntil); msg != "" {
					c.JSON(http.StatusBadRequest, gin.H{"error": msg})
					return
				}
			}
		}

		// Atomic uniqueness-check + 404-on-missing + settings-only merge
		// + save under the global competition-rename mutex.
		//
		// Three invariants enforced here:
		//
		// 1. AB-BA rename race closure: two concurrent PUTs renaming
		//    different competitions to the same new name both passed
		//    CheckUniqueCompFields pre-fix (each seeing the other still
		//    had its old name) and both landed. The dedicated rename
		//    mutex (different from any per-comp lock) serializes the
		//    check+save for uniqueness. An earlier attempt folded the
		//    check into UpdateCompetitionChanged's per-comp transform,
		//    deadlocked AB-BA because each goroutine held its own
		//    comp's per-comp write lock and tried to read-lock the
		//    other to do the check.
		//
		// 2. 404 on missing: pre-fix, saveCompetitionWithPlayers
		//    would CREATE the record if id didn't exist on disk,
		//    contradicting the OpenAPI-documented 404 response and
		//    surprising clients that expected idempotent "edit only".
		//    UpdateCompetitionChanged's transform now returns
		//    notFoundFlag for current == nil.
		//
		// 3. Settings-only merge for non-participants fields: pre-fix,
		//    the PUT body REPLACED the whole config, including
		//    Status / HasParticipantIDs that AdminSettings doesn't
		//    manage. If the JSON omitted Status (e.g. the new
		//    admin_competition.jsx saveNow whitelist that genuinely
		//    sends settings-only), the saved record would have
		//    status="" / hasParticipantIDs=false, reverting server-side
		//    start / participant changes. The transform copies ONLY the
		//    settings fields from the body onto current, so Status /
		//    HasParticipantIDs stay as they are on disk regardless of
		//    body contents. Defense-in-depth for direct API callers too.
		//
		// AdminParticipants STILL uses this same PUT to save the roster
		// (`{ ...c, players: np }`): when the body has Players, we run
		// the participants/seeds save AFTER the transform commits and
		// set HasParticipantIDs=true (saveParticipants writes UUID rows).
		var validationErr error
		var notFoundFlag bool
		var startTimeRequiredFlag bool
		var configChangedFlag bool
		var staleCurrent *state.Competition
		var drawReadyFlag bool
		var teamMatchTypeStartedFlag bool
		// bc-symm: format and kind repoint pool-vs-bracket generation and
		// team-vs-individual scoring while results already exist (see
		// comp.Format read live in engine/scoring_tx.go's mixed-pool
		// rescoring gate, and comp.Kind read throughout internal/engine's
		// scheduling/scoring/PDF paths). Sibling of teamMatchTypeStartedFlag
		// below, same 409 class: both fields are already members of the
		// draw-ready output-affecting set, so a started-state conflict on
		// them is that same refusal, not a validation error.
		var formatOrKindStartedFlag bool
		// drawShapeStartedFlag: a started competition asked to change the
		// shape its draw was made with (see drawShapeChanged below) or its
		// shiaijo.
		var drawShapeStartedFlag bool
		// A public-names refusal judged in the transform (publicNamesRefusal):
		// its status, code and sentence; status 0 when there is none.
		var publicNamesStatus int
		var publicNamesCode, publicNamesMsg string
		var changed bool
		// numberPrefixMoved records whether THIS PUT actually changed the
		// stored NumberPrefix (computed inside the transform below, comparing
		// the post-inheritance EFFECTIVE prefix against the on-disk value
		// captured before inheritOrAssignNumberPrefix ran). It drives two
		// things: the uniqueness/ambiguity check below validates the prefix
		// ONLY when it moved (a write validates only what it moves; an
		// already-set stored prefix, even one ambiguous with a sibling from
		// before that rule existed, is grandfathered until one of the two
		// competitions actually changes its own), and it drives the
		// RenumberCompetitors error policy after the transform commits: a
		// renumber failure following a prefix THIS write moved is damage this
		// write caused (500, the operator must retry); a renumber failure
		// with the prefix unchanged is inherited damage from something else
		// (logged, 200, healed by the next save). Set on BOTH branches (bc-pnum
		// [blocker]): a roster-only PUT that just healed a blank stored prefix
		// is as much "this write moved it" as a settings PUT that retypes the
		// field.
		var numberPrefixMoved bool
		// Moving a drawn competition's date or start moves its matches with it
		// (DR1), saved in the same transaction as the settings. What the re-time
		// reads from the store is read here, before the lock, see readPendingRetime.
		var pending *pendingRetime
		// saved is the record the transform hands the save, which normalises it
		// in place before writing it, so once the transaction commits it is
		// the record written. Its version answers when the reload below fails.
		var saved *state.Competition
		if comp.Players == nil && req.RestoreMatchTimes == nil {
			var rerr error
			if pending, rerr = readPendingRetime(store, eng, id, &comp); rerr != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "failed to read the schedule for the new time"})
				return
			}
		}
		var times drawnTimes
		err := store.WithCompetitionRenameLock(func() error {
			var updateErr error
			changed, updateErr = store.UpdateCompetitionChangedTx(id, func(tx state.StoreTx, current *state.Competition) (*state.Competition, error) {
				if current == nil {
					notFoundFlag = true
					return nil, nil
				}
				// Roster-only PUT: when the body carries a Players field
				// (present, possibly empty), treat the request as
				// participants-only and DON'T touch settings. The
				// AdminParticipants flow sends `{ ...c, players: np }`
				// where `c` is a (potentially stale) frontend snapshot
				// of the competition; copying every settings field from
				// that snapshot onto a fresh `current` would revert any
				// concurrent settings change that landed after the
				// participants page loaded its `c` snapshot (e.g. an
				// admin in another tab adjusts poolSize / courts /
				// startTime). The trailing SaveParticipants block runs
				// regardless via the post-transform gate
				// `if comp.Players != nil`.
				//
				// Settings updates use AdminSettings which OMITS the
				// players field (decodes to nil in Go) and takes the
				// settings-merge branch below. With this branch split,
				// settings-PUT and roster-PUT no longer step on each
				// other's writes.
				if comp.Players != nil {
					if current.Status == state.CompStatusDrawReady {
						drawReadyFlag = true
						return nil, nil
					}
					// bc-pnum A3: heal a blank stored NumberPrefix (or assign
					// one for the first time) on the roster-only path too, the
					// same inherit+assign step the settings branch runs below.
					// A no-op when current already carries a prefix
					// (assignDefaultNumberPrefix's own guard). bc-pnum
					// [blocker]: a write validates only what it moves -- a
					// roster-only PUT never changes Name (see the comment
					// above this branch), so "" is passed for validateName,
					// the same exemption CheckUniqueCompFields already gives
					// an untouched/empty field, and resolvePutNumberPrefix
					// validates the prefix only when THIS call moved it: an
					// already-set stored prefix -- even one ambiguous with a
					// sibling from before that rule existed, a legacy K/K2
					// pair that was legal when both were saved -- is
					// grandfathered until one of the two competitions
					// actually changes its own prefix. Re-validating an
					// unmoved stored value on every future roster save would
					// refuse an operator's roster edit forever over a field
					// this write never touched. Shared with the settings
					// branch below via resolvePutNumberPrefix (the roster branch's own
					// helper, its doc comment covers the target/excludeID
					// choice here).
					var infraErr error
					numberPrefixMoved, infraErr, validationErr = resolvePutNumberPrefix(eng, current, current.NumberPrefix, "", id)
					if infraErr != nil {
						return nil, infraErr
					}
					if validationErr != nil {
						return nil, nil
					}
					// Roster-only PUT, do NOT flip HasParticipantIDs
					// here. Pre-fix, the transform committed the flag
					// (HasParticipantIDs=true) BEFORE the post-transform
					// SaveParticipants call. If that save failed (disk
					// full, EISDIR, etc.) the config on disk would carry
					// HasParticipantIDs=true while participants.csv
					// retained the OLD non-UUID format, and the
					// list-view's HasIDs hint would then misparse the
					// file (trying to extract UUID prefix from each
					// non-UUID row). Defer the flag flip to the
					// post-transform block AFTER SaveParticipants
					// succeeds; see the participants/seeds save block
					// below for the deferred flip.
					saved = current
					return current, nil
				}

				if comp.ConfigVersion != "" && comp.ConfigVersion != state.ConfigVersion(current) {
					configChangedFlag = true
					cp := *current
					staleCurrent = &cp
					return nil, nil
				}

				// formatChanged / kindChanged: the same "is this PUT actually
				// changing Format / Kind?" question this closure used to spell
				// out independently at every guard that cares (the draw-ready
				// output-affecting set, the courts-format re-check, the
				// mixed-pool-size re-check, the started-state 409, and the
				// illegal-Kind check) -- mirrors this file's own
				// formatChanged/courtsChanged hoisting in
				// admin_competition_settings.jsx, which exists for the same
				// reason: two independent spellings of the same question are
				// how one of them ends up answering differently. Safe to
				// compute here, ahead of every guard below: unlike TeamMatchType
				// and ExtraQualifiers (inherited from `current` just below when
				// the client omits them), neither Format nor Kind has an
				// inherit-if-omitted step anywhere in this closure -- comp.Format
				// and comp.Kind are compared against current.Format/current.Kind
				// as-sent, all the way down to the current.Format = comp.Format /
				// current.Kind = comp.Kind merge far below, so the answer cannot
				// change between here and there.
				formatChanged := comp.Format != current.Format
				kindChanged := comp.Kind != current.Kind
				poolSizeModeChanged := comp.PoolSizeMode != current.PoolSizeMode
				// poolSizeMode follows Kind's change-scoped rule (below), for the
				// same lockout reason: the settings page echoes the stored value
				// back on every save, so a hand-edited illegal value must not
				// block unrelated saves. Only a save that CHANGES the mode is
				// judged, and it is judged first, so a bad mode is the answer
				// rather than the draw-ready or started 409 a valid one would
				// get.
				if poolSizeModeChanged {
					if err := state.ValidatePoolSizeMode(comp.PoolSizeMode); err != nil {
						validationErr = fmt.Errorf("poolSizeMode: %w", err)
						return nil, nil
					}
				}

				// Settings-only PUT (Players field absent in body).
				// Team match format (FR-044) wire contract, applied BEFORE the
				// draw-ready guard below so both it and the started guard
				// compare the same EFFECTIVE value: an omitted value ("" on
				// the wire, json omitempty) means "keep the stored value",
				// never "reset to fixed", and a stored legacy "" is
				// equivalent to "fixed". Without this a client omitting the
				// field on a draw-ready kachinuki competition trips a false
				// 409 (the draw-ready comment promises effective-value
				// comparison; "" is an omission, not a value).
				inheritedTeamMatchType := comp.TeamMatchType == ""
				if inheritedTeamMatchType {
					comp.TeamMatchType = current.TeamMatchType
				}
				// bc-symm: re-validate the EFFECTIVE (teamMatchType, teamSize)
				// pair. The settings block above validated the WIRE
				// teamMatchType ("" passes ValidateTeamMatchType vacuously)
				// against the WIRE teamSize, which says nothing about a value
				// just inherited from storage. A PUT that omits teamMatchType
				// while switching kind/teamSize to individual (0) -- exactly
				// what a kind editor does -- would otherwise persist a stored
				// "kachinuki" alongside teamSize 0, the pair
				// ValidateTeamMatchType exists to forbid. That pair is inert at
				// runtime (IsKachinuki() requires teamSize >= 2), but every
				// later settings PUT echoes it straight back on the wire and
				// fails the WIRE-value check above, locking the operator out of
				// the settings screen entirely.
				//
				// It COERCES rather than rejects, and the distinction is whose
				// fault the bad pair is. This check is reachable only for a
				// value the write INHERITED: a client that SENDS an illegal
				// pairing is already refused by the wire-value check above,
				// which runs in the same settings-only branch, so by the time
				// control reaches here comp.TeamMatchType is either a value
				// that just passed that check or one copied off disk a moment
				// ago. Rejecting the second case answers an operator's PUT
				// with a 400 naming a field their request never mentioned,
				// forever, with nothing on the settings screen able to repair
				// it -- the same trap stripInvalidHantei (engine)
				// is written to avoid, and the same rule: a write answers for
				// what it introduces, not for what it inherited. Resetting to
				// the fixed default changes no behaviour (the pair was already
				// inert) and leaves the record legal, so the NEXT save is a
				// normal one.
				if err := state.ValidateTeamMatchType(comp.TeamMatchType, comp.TeamSize); err != nil {
					if !inheritedTeamMatchType {
						validationErr = fmt.Errorf("teamMatchType: %w", err)
						return nil, nil
					}
					log.Printf("competition %s: stored teamMatchType %q is invalid for teamSize %d (%v); resetting to %q",
						id, comp.TeamMatchType, comp.TeamSize, err, state.TeamMatchTypeFixed)
					comp.TeamMatchType = state.TeamMatchTypeFixed
				}
				// ExtraQualifiers (bc-qual LP-5a) needs the same "omitted
				// keeps stored" contract as TeamMatchType above, but cannot
				// detect an omission the same way: "" is a REAL value here
				// (Standard), not a legacy blank, so a client switching a
				// competition back to Standard sends exactly what a client
				// that never heard of the field sends. competitionUpdateRequest
				// therefore carries the presence of the JSON key itself, and
				// this is the one place that distinguishes the two.
				//
				// Without it, an omitting client (a non-SPA API caller on the
				// pre-LP-5a contract, or a browser tab cached from before the
				// field shipped) silently cleared a stored larger-pools /
				// fill-bracket to Standard -- the next generate-draw quietly
				// ran the uniform builder -- and, while draw-ready, tripped a
				// spurious 409 from the comparison below for a PUT that
				// changed nothing.
				if req.ExtraQualifiers == nil {
					comp.ExtraQualifiers = current.ExtraQualifiers
					// Re-validate the EFFECTIVE pair. The settings block above
					// validated the incoming "" against this PUT's pool sizing,
					// which says nothing about the value just restored: a PUT
					// that omits extraQualifiers while switching poolSizeMode
					// to "max" would otherwise store a non-standard mode with
					// maximum sizing, a combination ValidateExtraQualifiers
					// exists to forbid and that no path validated.
					if err := state.ValidateExtraQualifiers(comp.ExtraQualifiers, comp.PoolSizeMode, comp.EffectivePoolWinners()); err != nil {
						validationErr = fmt.Errorf("extraQualifiers: %w", err)
						return nil, nil
					}
				}
				sameTeamMatchType := comp.TeamMatchType == current.TeamMatchType ||
					(comp.TeamMatchType == state.TeamMatchTypeFixed && current.TeamMatchType == "")
				// The stored allocation, resolved the same way the incoming one
				// was. comp.Courts went through resolveCompetitionCourts in the
				// settings-validation block above, so comparing it against the
				// RAW current.Courts compares two different things: a record
				// saved with no `courts` key at all (legacy, imported, or
				// hand-edited) has current.Courts == nil, which never equals the
				// materialised list, so every "did the courts change?" test below
				// answered yes for a PUT that changed nothing about courts. On a
				// 3-shiaijo venue that turned a plain rename into a 400 naming a
				// count the operator never chose, and on a draw-ready competition
				// into a spurious 409. Both guards use this value so they agree.
				// Empty means the same thing on both sides of the comparison
				// ("inherit the venue"), which is exactly what makes them
				// comparable.
				currentCourts := resolveCompetitionCourts(current.Courts, putTourn)
				// Both guards below ask the same question -- "is this PUT actually
				// reassigning shiaijo?" -- so it is asked once. Two independent
				// spellings of it is how one of them ends up answering differently.
				courtsChanged := strings.Join(comp.Courts, ",") != strings.Join(currentCourts, ",")
				// The shape a draw is made with: who fights whom, pool sizing,
				// winners and qualifiers, and team size. Asked once
				// here for the draw-ready gate and the started gate below. A
				// league or knockout draw stores the pool size it drew with,
				// while normalizePoolConfig has already zeroed the request's, so
				// the stored pair is read the way the request is: otherwise any
				// save of a drawn league was refused as a pool-size change.
				storedPools := *current
				normalizePoolConfig(&storedPools)
				drawShapeChanged := comp.PoolSize != storedPools.PoolSize ||
					comp.PoolWinners != storedPools.PoolWinners ||
					comp.PoolSizeMode != current.PoolSizeMode ||
					// bc-qual LP-5a: ExtraQualifiers selects which draw builder
					// runs (standard/larger-pools/fill-bracket) and, for
					// fill-bracket, changes how many pools are even CUT
					// (helper.FillBracketPoolCount vs helper.PoolCount), the same
					// "changes what the draw builds" reasoning as the pool fields.
					comp.ExtraQualifiers != current.ExtraQualifiers ||
					comp.RoundRobin != current.RoundRobin ||
					comp.TeamSize != current.TeamSize
				// Draw-ready gate: the draw artifacts (pools.csv /
				// bracket.json) were generated from the current config.
				// Mutating output-affecting fields while draw-ready would
				// leave config.md inconsistent with those artifacts when
				// StartCompetition runs. Fields that do NOT reach the Excel
				// generator (Name, Date, StartTime, CheckInEnabled) stay
				// editable in draw-ready and are applied below. NOTE:
				// WithZekkenName reaches the generator (name columns) and IS
				// gated below (outputAffectingChanged). NumberPrefix
				// deliberately is NOT: it only labels competitors, and
				// RenumberCompetitors rewrites pools.csv in place after the
				// save, so changing it is always editable, at any status,
				// and never trips this gate (bc-pnum G4b).
				// Naginata and Engi are NOT editable in draw-ready either: the
				// `started` guard below (current.Status != setup) treats
				// draw-ready as started, so a change to them is rejected. This
				// mirrors the participant/seed 409s in handlers_participants.go.
				if current.Status == state.CompStatusDrawReady {
					// Compare the EFFECTIVE (about-to-be-applied) values
					// directly, no zero/empty sentinels. The settings merge
					// below is a full replace, so a caller that sets an
					// output-affecting field TO its zero/empty value (e.g.
					// format:"", accepted by
					// validateCompetitionFormat) would otherwise slip past a
					// sentinel guard and corrupt the draw. The real client
					// (admin_competition_settings.jsx finalNext) always PUTs
					// the full config with current values for untouched fields,
					// so a cosmetic-only edit never trips this. comp.Courts was
					// already defaulted to >=1 court (tournament fallback) in the
					// settings-validation block above. Match durations are
					// deliberately absent from the comparison set below: they do
					// not reach the draw, so editing them while draw-ready is
					// allowed and must not force a regenerate.
					// ExpectedParticipants is absent for the same reason: only
					// the estimate reads it, so it is editable in every status
					// and a draw-ready save of it alone is a 200.
					outputAffectingChanged :=
						drawShapeChanged ||
							courtsChanged ||
							formatChanged ||
							kindChanged ||
							// TeamMatchType selects fixed vs kachinuki bout sequencing; changing
							// it after draw-ready desyncs the match structure from config.
							// sameTeamMatchType is the normalized effective-value comparison
							// computed above (omitted keeps stored; legacy "" equals fixed).
							!sameTeamMatchType ||
							// WithZekkenName reaches the Excel generator (name
							// columns), so changing it while draw-ready desyncs config
							// from the generated output. NumberPrefix deliberately is
							// NOT in this set: it only labels competitors, and
							// RenumberCompetitors rewrites pools.csv in place after the
							// save, so changing it never invalidates the draw (bc-pnum).
							comp.WithZekkenName != current.WithZekkenName
					if outputAffectingChanged {
						drawReadyFlag = true
						return nil, nil
					}
				}
				// started: the competition has left setup (a legacy record with no
				// status counts as setup). Asked once, before the settings merge
				// below changes current, and reused by every started guard.
				started := current.Status != state.CompStatusSetup && current.Status != ""
				// Once started, the draw's shape stays locked as it does while
				// draw-ready (operator decision bc-rrsh r5, 2026-11-22): the
				// pools and bracket being fought were drawn from it, and winners
				// per pool is read live while the pools run, so a change would
				// alter who qualifies. Format, kind, team match type, naginata,
				// engi and joint 3rd places keep their own started guards below;
				// the zekken name option and match durations stay editable. The
				// shiaijo stay as drawn too (bc-rrsh r7): a bout changes court by
				// a court move, never by this list. A format or kind change is
				// left to its own started guard below: changing either
				// renormalises the pool pair and team size, so this one would
				// fire too and name fields the caller never touched.
				if started && (drawShapeChanged || courtsChanged) && !formatChanged && !kindChanged {
					drawShapeStartedFlag = true
					return nil, nil
				}
				// Existence first, uniqueness second. Pre-fix order ran
				// CheckUniqueCompFields BEFORE the transform, so a PUT to
				// a missing: id whose body Name happened to collide with
				// an existing competition would 400 "name already exists"
				// instead of the documented 404 missing. Folding the
				// check into the transform, after current == nil, is
				// safe under WithCompetitionRenameLock: the rename mutex
				// serializes rename ops, so the LoadCompetition calls on
				// OTHER comp IDs that CheckUniqueCompFields performs can't
				// race a concurrent rename of those comps (see store.go
				// "Lock ordering note" on WithCompetitionRenameLock).
				// A blank/omitted numberPrefix on a settings PUT means "keep the
				// stored value", exactly like TeamMatchType and ExtraQualifiers
				// above -- never "this competition has no prefix". inheritOrAssignNumberPrefix
				// (inside resolvePutNumberPrefix) inherits BEFORE
				// assignDefaultNumberPrefix runs, so that helper only ever
				// derives a value for a competition that truly has none stored
				// (the legacy shape). Without this, any settings save that
				// simply omits the field would invent a NEW prefix for a
				// competition that already had one, renumbering every competitor
				// and invalidating printed tags for no reason the operator asked
				// for. Shared with the roster-only branch above (bc-pnum A3).
				//
				// bc-pnum [blocker]: numberPrefixMoved is computed HERE, right
				// after the prefix is resolved and before `current.NumberPrefix`
				// is overwritten by the merge further down, so BOTH the
				// validation gate and the post-transform renumber-failure report
				// (numberPrefixMoved's own declaration comment) read the
				// identical answer. A write validates only what it moves: the
				// name is checked only when this request's Name differs from
				// the stored one, and the prefix only when it actually moved --
				// an already-set stored prefix (even one ambiguous with a
				// sibling from before that rule existed) is grandfathered until
				// one of the two competitions actually changes its own.
				validateName := ""
				if comp.Name != current.Name {
					validateName = comp.Name
				}
				var infraErr error
				numberPrefixMoved, infraErr, validationErr = resolvePutNumberPrefix(eng, &comp, current.NumberPrefix, validateName, id)
				if infraErr != nil {
					return nil, infraErr
				}
				if validationErr != nil {
					return nil, nil
				}
				// Shiaijo-count rule, deferred here from the settings
				// validation block above because it is the one court check
				// that needs the STORED allocation to decide.
				//
				// A competition must run on a power of two of shiaijo (1,
				// 2, 4, 8 or 16): the knockout draw gives each shiaijo its
				// own block of the bracket and the blocks merge in pairs,
				// so the count has to halve cleanly
				// (helper.ValidateShiaijoCount owns the message). Existing
				// data is validated on WRITE ONLY, so this fires only when
				// the allocation is actually being CHANGED. A competition
				// already saved with an invalid allocation stays editable:
				// an unrelated edit (name, date, durations, check-in) that
				// leaves courts as they are must SUCCEED, otherwise the
				// operator is locked out of the settings screen entirely
				// and cannot even rename the competition. The operator UI
				// surfaces a persistent warning on that screen instead, and
				// the engine refuses to build a draw on an invalid
				// allocation.
				//
				// comp.Courts is the RESOLVED list here (the handler ran
				// resolveCompetitionCourts before taking the lock), so a
				// PUT that omits courts on a 3-shiaijo venue is judged on
				// the [A B C] it would actually store, exactly like the
				// create path. The comparison against currentCourts (the
				// stored list put through the SAME resolution, see above) is
				// what keeps that from breaking a legacy record: a stored
				// [A B C] round-tripped, inherited unchanged, or materialised
				// from no stored list at all, is not a change, so it still
				// saves.
				//
				// Any change to the list must land on a valid count, on the
				// same courtsChanged the draw-ready guard above uses. The
				// FORMAT is part of the trigger too: the
				// rule is scoped to bracket-drawing formats, so switching a
				// league on 3 shiaijo to mixed makes a stored-and-valid
				// allocation illegal without the court list changing at
				// all. Checking only the court list would let that through
				// and leave the operator with a competition that cannot
				// draw and no message saying why.
				//
				// The orphaned-shiaijo rule rides on the same trigger and for
				// the same reason: a competition left holding a court the
				// tournament no longer has must stay editable (that is exactly
				// the operator's route back to a valid allocation, and the
				// settings screen renders the orphan as a deselectable pill),
				// so only a CHANGE that still names a missing court is
				// refused. It is NOT scoped to bracket formats: a league's
				// matches need an operator view just as much.
				//
				// The same gate the two authoring paths run, through the same
				// function: what is DEFERRED here is WHEN it runs, not which
				// rules it applies, and listing the rules again by hand is how
				// a fourth one would reach POST and the importer but not this
				// path. The label check inside it is redundant (line 823 ran it
				// on this same list) and idempotent.
				if courtsChanged || formatChanged {
					if err := validateCompetitionCourts(comp.Courts, comp.Format, putTourn); err != nil {
						validationErr = fmt.Errorf("courts: %w", err)
						return nil, nil
					}
				}
				// bc-symm: a flip into (or an edit that lands on) mixed format
				// with no usable pool size persists a competition draw time can
				// never build. See validateMixedPoolSize for the shared check
				// (and its POST twin, which runs unconditionally). Scoped here
				// to an actual CHANGE (format or poolSize), same as every other
				// guard in this handler: a competition already carrying this
				// combination (hand-edited config.md, or one saved before this
				// guard existed) must stay editable for unrelated fields, or
				// the operator is locked out of settings entirely.
				if formatChanged || comp.PoolSize != current.PoolSize {
					if err := validateMixedPoolSize(&comp); err != nil {
						validationErr = err
						return nil, nil
					}
				}
				// The same change scoping for the pool-winners bound: a
				// stored value past it stays editable for unrelated fields.
				if formatChanged || comp.PoolSize != current.PoolSize || comp.PoolWinners != current.PoolWinners || comp.PoolSizeMode != current.PoolSizeMode {
					if err := comp.ValidatePoolWinners(); err != nil {
						validationErr = err
						return nil, nil
					}
				}
				// The team-size cap, scoped to a change the same way: a team
				// size stored past MaxTeamSize before the cap existed (create and
				// import had none) stays editable for unrelated fields, since the
				// settings page echoes it back on every save.
				if kindChanged || comp.TeamSize != current.TeamSize {
					if err := state.ValidateTeamSizeCap(comp.TeamSize); err != nil {
						validationErr = err
						return nil, nil
					}
				}
				// The Swiss round cap, scoped to a change the same way.
				if formatChanged || comp.SwissRounds != current.SwissRounds {
					if err := validateSwissRoundsCap(&comp); err != nil {
						validationErr = err
						return nil, nil
					}
				}
				// The public-names option and its expiry: an omitted key keeps
				// the stored value. Judged against the stored option and the
				// format this save lands on, so switching a hiding competition
				// to Swiss is refused like choosing a hiding option on one, and
				// a stored option the save leaves alone is never refused. Any
				// status: the option changes what the public pages show, never
				// the draw.
				publicNames := current.PublicNames
				if req.PublicNames != nil {
					publicNames = *req.PublicNames
				}
				revealUntil := current.RevealUntil
				if req.RevealUntil != nil {
					revealUntil = *req.RevealUntil
				}
				// Settings-only merge. Status, Players, and
				// HasParticipantIDs are deliberately not copied from
				// the body. Status is managed via dedicated endpoints
				// (start/complete/invalidate). Players is persisted
				// separately to participants.csv (see post-transform
				// block below). HasParticipantIDs is auto-managed,
				// only set to true in the roster-only branch above when
				// participants are being saved.
				// A start time already set cannot be emptied; one never set
				// may stay empty, so the rest of an old competition's
				// settings stay editable.
				if comp.StartTime == "" && current.StartTime != "" {
					startTimeRequiredFlag = true
					return nil, nil
				}
				before := *current
				current.Name = comp.Name
				current.Date = comp.Date
				current.StartTime = comp.StartTime
				// A drawn or started competition keeps the pool size and winners
				// it drew with: the guards above have already refused any change
				// to them, and a league's request was zeroed by
				// normalizePoolConfig, which must not overwrite the stored pair.
				if !started {
					current.PoolSize = comp.PoolSize
					current.PoolWinners = comp.PoolWinners
				}
				current.PoolSizeMode = comp.PoolSizeMode
				// bc-qual LP-5a: sibling of PoolSize/PoolWinners/PoolSizeMode
				// immediately above. Already validated (ValidateExtraQualifiers,
				// settings-validation block above) and, while draw-ready, gated
				// by outputAffectingChanged just above this merge.
				// comp.ExtraQualifiers is the EFFECTIVE value by now: an
				// omitted key was resolved to the stored one, and re-validated,
				// where TeamMatchType is resolved above.
				current.ExtraQualifiers = comp.ExtraQualifiers
				// comp.Courts was already defaulted to >=1 court (tournament
				// fallback) in the settings-validation block above.
				current.Courts = comp.Courts
				current.RoundRobin = comp.RoundRobin
				current.WithZekkenName = comp.WithZekkenName
				current.TeamSize = comp.TeamSize
				// numberPrefixMoved already computed above, against the SAME
				// still-stored current.NumberPrefix this overwrites; nothing
				// between there and here touches either side of that
				// comparison, so recomputing it would only restate it.
				current.NumberPrefix = comp.NumberPrefix
				// started (above) was taken before this merge, ahead of the
				// Format/Kind gate that needs it: the Naginata/Engi guards below
				// run AFTER their own field's merge and compare against the
				// FRESH current value, but Format/Kind are merged right here, so
				// the comparison has to happen before these two assignments or
				// it would compare a value against itself.
				// Format and Kind repoint pool-vs-bracket generation and
				// team-vs-individual scoring while results already exist (see
				// comp.Format read live in engine/scoring_tx.go's mixed-pool
				// rescoring gate, and comp.Kind read throughout
				// internal/engine's scheduling/scoring/PDF paths): a
				// competition already in pools / knockout / completed cannot
				// safely change either after the fact. Surfaced as a 409
				// (matching teamMatchTypeStartedFlag below), not the 400
				// validationErr path Naginata/Engi use just below: format and
				// kind are already members of the draw-ready output-affecting
				// set above, so a started-state conflict on them is that same
				// class of refusal.
				//
				// Gated on an actual CHANGE, like every guard in this handler: a
				// settings save that leaves format/kind untouched (the common
				// case even now that both screens have Format/Kind editors --
				// the SPA always PUTs the full config, including fields the
				// operator did not touch this save) must not 409 just because
				// the competition happens to be started.
				if started && (formatChanged || kindChanged) {
					formatOrKindStartedFlag = true
					return nil, nil
				}
				// Judged after the started format and kind refusal above, so a
				// save that breaks both is told the started one first and not
				// one refusal after another.
				if status, code, msg := publicNamesRefusal(publicNames, comp.Format, publicNames != current.PublicNames, formatChanged, putTourn); status != 0 {
					publicNamesStatus, publicNamesCode, publicNamesMsg = status, code, msg
					return nil, nil
				}
				// bc-symm: reject an illegal Kind ("banana"), but ONLY when
				// it is actually CHANGING. Kind selects team-vs-individual
				// scoring and generation throughout internal/engine (see
				// ValidateCompetitionTeamSize's doc comment above), and
				// nothing checked it against the values the server
				// recognises, so a hand-crafted request could persist an
				// unrecognised kind that silently ran as individual with no
				// error anywhere.
				//
				// The scoping is deliberate and NOT tied to `started`: a
				// competition whose STORED kind is already illegal (a
				// hand-edited config.md, or a record written before this
				// guard existed) must stay editable for every unrelated
				// field on every future save, because the settings page
				// echoes the stored kind back verbatim on every save. An
				// unconditional check here would 400 every subsequent save
				// and lock the operator out of the settings screen
				// entirely -- the same lockout shape CLAUDE.md's "a write
				// answers for what it introduces, not for what it
				// inherited" rule exists to prevent (and the same shape
				// this codebase has already had to fix twice). A write
				// that actually changes Kind to something illegal is the
				// caller's own new input, so it is judged normally, ahead
				// of the started-state 409 above having already ruled out
				// the "started and changing" case.
				if kindChanged {
					if err := state.ValidateCompetitionKind(comp.Kind); err != nil {
						validationErr = fmt.Errorf("kind: %w", err)
						return nil, nil
					}
				}
				current.Format = comp.Format
				current.Kind = comp.Kind
				// Seconds are the only duration representation that crosses the
				// wire. The retired whole-minute fields are not merged: `current`
				// was migrated to seconds when it was loaded, and its legacy
				// fields are already zero.
				current.PoolMatchDurationSeconds = comp.PoolMatchDurationSeconds
				current.KnockoutMatchDurationSeconds = comp.KnockoutMatchDurationSeconds
				// FR-050a: the swiss round budget is admin-editable at ANY
				// status, deliberately and with no `started` guard. This
				// comment used to claim the field went "read-only via the
				// same Status gate" after start; that was never true (there
				// is no such guard here, and the Status=setup gate it
				// pointed at governs StartCompetition, not this write), and
				// it contradicted both the settings screen
				// (admin_competition_settings.jsx: "changing rounds after
				// start is allowed too") and the published behaviour in
				// docs/user-guide/organisers/formats.md ("You can change
				// this number later, including after rounds have started").
				// Editing mid-competition is the POINT: the next "Generate
				// next round" call respects the new cap, which is how an
				// operator shortens or extends a Swiss competition already
				// in progress. Do not "restore" a guard here.
				current.SwissRounds = comp.SwissRounds
				// Naginata (3rd-place play-off) is only settable before the
				// competition starts. Changing it after start would add or remove a
				// bronze match while results are already in flight. Reject rather than
				// silently ignoring it (Finding 8; mirrors the Engi guard below).
				// started was computed earlier, ahead of the Format/Kind gate.
				if started && comp.Naginata != current.Naginata {
					validationErr = fmt.Errorf("naginata can only be changed before the competition starts")
					return nil, nil
				}
				current.Naginata = comp.Naginata
				// Engi (flag-scoring paradigm) is only settable before the
				// competition starts. Flipping it mid-tournament switches the
				// scoring paradigm and corrupts recorded results. Reject a
				// change rather than silently ignoring it.
				if started && comp.Engi != current.Engi {
					validationErr = fmt.Errorf("engi can only be changed before the competition starts")
					return nil, nil
				}
				// Engi is mutually exclusive with team competitions (engi is
				// never a team, one competitor or a pair per side alike).
				// Kind/TeamSize were already applied above, so reject rather
				// than persist a contradictory team+engi state that would route
				// matches to the wrong scorer.
				if comp.Engi && comp.IsTeam() {
					validationErr = fmt.Errorf("engi is only valid for individual competitions, not team")
					return nil, nil
				}
				// EngiSolo (single competitors per engi side) means something
				// only with Engi: a save that turns engi off clears it. A PUT
				// that omits it keeps the stored shape on a competition that is
				// already engi, and is refused when it turns engi on, since
				// neither shape is the default (operator decision S1).
				// Locked after the draw like Engi (operator decision D8): the
				// draw-ready status counts as started here, so the operator
				// discards the draw to change it before the start. Only a
				// draw-ready competition can discard its draw, so a running or
				// finished one is told it cannot be changed. The stored value is
				// read as the save derives it (beside Engi), so a config.md that
				// holds engi_solo without engi is no change: the save stores it off.
				storedEngiSolo := current.Engi && current.EngiSolo
				engiSolo := storedEngiSolo
				if req.EngiSolo != nil {
					engiSolo = *req.EngiSolo
				} else if comp.Engi && !current.Engi {
					validationErr = errEngiShapeRequired
					return nil, nil
				}
				engiSolo = comp.Engi && engiSolo
				if started && engiSolo != storedEngiSolo {
					if current.Status == state.CompStatusDrawReady {
						validationErr = errors.New("competitors per side can only be changed before the draw is made; discard the draw to change it")
					} else {
						validationErr = errors.New("competitors per side cannot be changed once the competition has started")
					}
					return nil, nil
				}
				current.Engi = comp.Engi
				current.EngiSolo = engiSolo
				// Team match format (FR-044) is only settable before the
				// competition starts (sibling of the Naginata/Engi guards):
				// flipping fixed <-> kachinuki mid-tournament would desync the
				// recorded bout structure from the scoring/advancement paradigm.
				// Surfaced as 409 (started-state conflict), matching the
				// draw-ready lock the settings UI pairs this control with.
				// comp.TeamMatchType was normalized and sameTeamMatchType
				// computed before the draw-ready guard above.
				if started && !sameTeamMatchType {
					teamMatchTypeStartedFlag = true
					return nil, nil
				}
				current.TeamMatchType = comp.TeamMatchType
				current.CheckInEnabled = comp.CheckInEnabled
				// The reveal secret is minted here the first time the option
				// gives links and kept from then on (setPublicNames); the
				// body never carries one (json:"-"), and the merge copies
				// fields one by one, so a save keeps the stored one.
				if err := setPublicNames(current, publicNames); err != nil {
					return nil, err
				}
				current.RevealUntil = revealUntil
				// LeagueTwoThirdPlaces is NOT compared or written here (bc-3rdp):
				// it is legacy read-only (see its doc comment on
				// state.Competition), superseded by TwoThirdPlaces below, which
				// carries its own started-guard.
				// TwoThirdPlaces (bc-3rdp) decides whether the knockout stage plays
				// a bronze/decider match and (for leagues) whether standings show a
				// shared 3rd rank; both are built/computed at draw/scoring time, the
				// same point Naginata is locked at above (Naginata used to be this
				// rule's only knockout-side encoding), so it is locked the same way
				// with the same wording pattern. Pointer identity can't be compared
				// directly: nil and non-nil pointers to equal values must compare
				// equal, so this dereferences before comparing.
				// A competition that never stored the field resolves it from its
				// format (EffectiveTwoThirdPlaces), and the Settings page and the
				// calendar send that resolved value back, so an explicit value
				// that equals the effective one is no change. An omitted value
				// keeps the stored one, as an omitted teamMatchType does.
				if comp.TwoThirdPlaces == nil {
					comp.TwoThirdPlaces = current.TwoThirdPlaces
				}
				sameTwoThirdPlaces := (comp.TwoThirdPlaces == nil && current.TwoThirdPlaces == nil) ||
					(comp.TwoThirdPlaces != nil && *comp.TwoThirdPlaces == current.EffectiveTwoThirdPlaces())
				if started && !sameTwoThirdPlaces {
					validationErr = fmt.Errorf("twoThirdPlaces can only be changed before the competition starts")
					return nil, nil
				}
				// A field never stored stays unset when the body only echoes
				// what it resolves to after this save's format and naginata,
				// so it keeps following the format rule (a later switch to
				// naginata still gets the single 3rd place) and an untouched
				// save leaves ConfigVersion alone.
				if current.TwoThirdPlaces == nil && comp.TwoThirdPlaces != nil &&
					*comp.TwoThirdPlaces == current.EffectiveTwoThirdPlaces() {
					comp.TwoThirdPlaces = nil
				}
				current.TwoThirdPlaces = comp.TwoThirdPlaces
				if req.ExpectedParticipants != nil {
					current.ExpectedParticipants = comp.ExpectedParticipants
				}
				var terr error
				if times, terr = applyDrawnTimes(tx, &before, current, req.RestoreMatchTimes, pending); terr != nil || times.refusal != nil {
					return nil, terr
				}
				saved = current
				return current, nil
			})
			return updateErr
		})
		// 404 before 400, with the uniqueness check now inside the
		// transform (after current == nil), notFoundFlag and validationErr
		// are mutually exclusive. Order kept defensive in case either flag
		// escapes the transform unexpectedly.
		if notFoundFlag {
			c.JSON(http.StatusNotFound, gin.H{"error": "competition not found"})
			return
		}
		if times.refusal != nil {
			writeTxResponse(c, times.refusal)
			return
		}
		if configChangedFlag {
			loadOpts := state.LoadParticipantsOpts{WithSeeds: true, HasIDs: staleCurrent.ParticipantIDsHint()}
			if players, lerr := store.LoadParticipantsOpt(id, staleCurrent.EffectiveWithZekkenName(), loadOpts); lerr == nil {
				staleCurrent.Players = players
				staleCurrent.RosterVersion = state.RosterVersion(players)
			} else {
				staleCurrent.Players = []domain.Player{}
				staleCurrent.RosterVersion = state.RosterVersion(staleCurrent.Players)
			}
			staleCurrent.ConfigVersion = state.ConfigVersion(staleCurrent)
			c.JSON(http.StatusConflict, gin.H{
				"code":          "config_changed",
				"error":         "This competition changed, reload it.",
				"configVersion": staleCurrent.ConfigVersion,
				"competition":   staleCurrent,
			})
			return
		}
		if drawReadyFlag {
			c.JSON(http.StatusConflict, gin.H{"error": "cannot modify output-affecting settings (format, courts, pool size/winners/mode, extra qualifiers, round-robin, team size, kind, team match type, zekken display) while a draw is pending; discard the draw first"})
			return
		}
		if teamMatchTypeStartedFlag {
			c.JSON(http.StatusConflict, gin.H{"error": "teamMatchType can only be changed before the competition starts"})
			return
		}
		if drawShapeStartedFlag {
			c.JSON(http.StatusConflict, gin.H{"error": "who fights whom, pool size and type, winners per pool, knockout qualifiers, team size and shiaijo can only be changed before the competition starts"})
			return
		}
		if formatOrKindStartedFlag {
			c.JSON(http.StatusConflict, gin.H{"error": "format and kind can only be changed before the competition starts"})
			return
		}
		if publicNamesStatus != 0 {
			c.JSON(publicNamesStatus, gin.H{"error": publicNamesMsg, "code": publicNamesCode})
			return
		}
		if startTimeRequiredFlag {
			c.JSON(http.StatusBadRequest, gin.H{"error": msgStartTimeRequired, "code": codeStartTimeRequired})
			return
		}
		if validationErr != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": validationErr.Error()})
			return
		}
		if err != nil {
			internalError(c, err)
			return
		}
		// Participants/seeds save (separate file), runs whenever the
		// PUT body PRESENT (non-nil) Players field, including an
		// explicit empty `players: []` payload to CLEAR the roster.
		// AdminParticipants uses `{ ...c, players: np }` to either
		// populate or clear; AdminSettings's saveNow allowlist OMITS
		// the players field entirely (decodes to nil in Go), so it
		// skips this block.
		//
		// nil vs empty matters: a `null` / omitted players field
		// (settings-only PUT) decodes to nil and must NOT touch
		// participants.csv. An explicit `[]` from "clear roster"
		// decodes to a non-nil zero-length slice and DOES need to
		// land an empty participants.csv + clear seeds.csv. Pre-fix
		// `len > 0` collapsed both into "skip," leaving the prior
		// roster on disk even though the UI reported "Saved 0
		// participants."
		participantsChanged := false
		// Tier-2 near-duplicate warnings (non-blocking). Computed server-side
		// so the PUT roster path, the SPA's primary import flow, is the
		// authoritative source; attached to the response below.
		nearDupWarnings := []helper.NearDupWarning{}
		if comp.Players != nil {
			entries := make([][2]string, len(comp.Players))
			for i, p := range comp.Players {
				entries[i] = [2]string{p.Name, p.Dojo}
			}
			nearDupWarnings = helper.FindNearDupWarnings(entries)
			// The roster and its seeds land as ONE locked step (SaveRoster):
			// a PUT built from a roster that is no longer the stored one (the
			// rosterVersion it sends back) is refused 409 roster_changed with
			// the roster as it stands and nothing written, so a competitor
			// another desk added, removed or seeded meanwhile is never lost
			// to it; the page lays its change on that roster and sends it
			// again. A check-in is never written here: every competitor keeps
			// the one stored for them, so another desk's check-in made while
			// this PUT was out stands (stage 6 review 12, C1).
			seedsErr, err := store.SaveRoster(id, comp.Players, extractSeeds(comp.Players), comp.RosterVersion)
			if err != nil {
				var changed *state.RosterChangedError
				if errors.As(err, &changed) {
					c.JSON(http.StatusConflict, gin.H{
						"error":         "The competitor list was changed on another device after this one was read, so nothing was saved. The list as it stands is included.",
						"code":          "roster_changed",
						"players":       changed.Players,
						"rosterVersion": changed.Version,
					})
					return
				}
				// A perfect (name, dojo) duplicate, a reserved-pattern name,
				// or a blank dojo is a client error naming the offending row,
				// not a server fault; respondRosterWriteError (errors.go) is
				// the one shared classifier for these.
				if respondRosterWriteError(c, err) {
					return
				}
				internalError(c, err, "failed to save participants")
				return
			}
			if seedsErr != nil {
				fmt.Printf("Warning: failed to save seeds: %v\n", seedsErr)
			}
			// Deferred HasParticipantIDs flip, runs ONLY after the
			// participants file lands successfully. See the roster-only
			// branch in the transform above for the pre-fix bug shape
			// (flag committed before save → mismatch on disk when save
			// failed). A second transform here is cheap (metadata-only)
			// and runs under the per-comp lock, so subsequent loads see
			// a consistent (flag, file) pair.
			//
			// mp-p7n / Copilot PR #185 round-6: this flip is now part
			// of the roster-write contract, not best-effort. With
			// loadParticipantsNoLock's default branch keyed off
			// Competition.HasParticipantIDs, a stale `false` flag on
			// disk causes every subsequent no-hint reader (viewer
			// list/detail, engine StartCompetition, etc.) to fall back
			// to uuidRE-on-row-0 and mis-classify preserved non-UUID
			// ids as "no ids" → column shift. The previous "log and
			// continue" rationale was based on the older readers that
			// derived the hint per-record from uuidRE; that's no
			// longer how the load works. If the flip fails, return
			// 500 so the operator retries (idempotent, the same body
			// re-applied will re-save the file and re-attempt the
			// flip).
			if len(comp.Players) > 0 {
				if fierr := flipHasParticipantIDs(store, id); fierr != nil {
					internalError(c, fierr, "roster saved but failed to update HasParticipantIDs flag; retry the request (idempotent)")
					return
				}
			}
			// The shuffle marker, in its own step once the roster has landed
			// (a refused roster returned above, so it records nothing).
			if recordShuffle && len(comp.Players) > 0 {
				if merr := markRosterShuffled(store, id); merr != nil {
					internalError(c, merr, "The shuffled list was saved, but recording the shuffle failed. Shuffle again to record it.")
					return
				}
			}
			participantsChanged = true
		}
		// Runs after EVERY successful settings save, not only when the prefix
		// moved (G4): RenumberCompetitors is idempotent (it writes pools.csv
		// only when a number actually differs), so a save that didn't touch
		// the prefix costs one no-op read-compare here, and a save that DID
		// move it is what makes the change take effect. Unconditional also
		// makes every later save a retry of a renumber that failed on a prior
		// save, and heals a legacy pools.csv whose Number column was never
		// populated (G7) with no extra code.
		//
		// It runs AFTER the settings transaction (and after the participants
		// save above) rather than inside the transform: UpdateCompetitionChanged
		// already holds the per-competition lock and the locked pool helpers
		// are unexported, so the rewrite takes its own lock through the engine
		// (which is the layer that owns numbering). It runs after participants
		// so that whatever the PUT actually asked to persist (settings, or a
		// roster) lands regardless of what this derived, secondary rewrite
		// does. Between the settings save and this there is a brief window
		// where config.md carries the new prefix and pools.csv still holds the
		// old numbers; the broadcast below is emitted after both, so no
		// surface is told to repaint until they agree.
		//
		// A failure here is reported by whether THIS PUT is the one that moved
		// the prefix (numberPrefixMoved, computed above where `current` was
		// known): if it did, the operator's save is only half landed --
		// config.md carries the new prefix but pools.csv does not reflect it
		// -- and that is worth a 500 naming the situation so they know to
		// retry rather than assume the change took. If it did not, the
		// failure is INHERITED damage (an already-broken pools.csv, or a
		// prefix change from an earlier save that never healed) that this
		// unrelated save just happened to notice; reporting it as though this
		// save broke something would block an operator editing e.g. the
		// competition date from a competition whose pools.csv was already
		// corrupt. It is logged instead, and the very next save retries
		// (RenumberCompetitors is idempotent and unconditional, G4).
		renumbered, rErr := eng.RenumberCompetitors(id)
		if rErr != nil {
			if numberPrefixMoved {
				// internalError is deliberately NOT used here: it special-cases a
				// corrupt pools.csv into a generic "corrupt_file" body, which would
				// drop this specific "were saved" message the operator needs to
				// know the retry is what fixes it, not that the save itself was
				// refused.
				log.Printf("mobileapp: PUT /api/competitions/%s: settings saved but renumber failed after a prefix change: %v", id, rErr)
				// The settings DID land (config.md carries the new prefix), so
				// open clients must still be told to refetch: without this
				// broadcast they keep showing the old prefix until a reload, and
				// the operator's own retry would look like it changed nothing.
				// The retry itself takes the non-fatal branch above (the prefix
				// no longer moves) and heals pools.csv once it is repaired.
				hub.Broadcast(EventTournamentUpdated, nil)
				// name what THIS PUT actually persisted. comp.Players != nil
				// is the roster-only branch (bc-pnum A3's own healed-prefix case
				// included, since numberPrefixMoved is set on BOTH branches): a
				// "settings were saved" 500 answering a roster-only PUT told the
				// operator the wrong thing landed. The wording is the only
				// difference; the 500 itself, the broadcast, and the non-fatal
				// retry on the next save are unchanged either way.
				msg := "settings were saved but competitors could not be renumbered; save again once pools.csv is repaired"
				if comp.Players != nil {
					msg = "the roster was saved but competitors could not be renumbered; save again once pools.csv is repaired"
				}
				c.JSON(http.StatusInternalServerError, gin.H{"error": msg})
				return
			}
			log.Printf("mobileapp: competition %s: renumber failed on an unrelated settings save (prefix unchanged, retried on next save): %v", id, rErr)
			renumbered = false
		}
		if changed || participantsChanged || renumbered {
			hub.Broadcast(EventTournamentUpdated, nil)
		}
		if times.restored || (times.retime != nil && times.retime.AnyChange) {
			hub.Broadcast(EventScheduleUpdated, nil)
		}
		// Re-load to return the actual on-disk state (with non-settings
		// fields preserved from current) rather than the partial body.
		// LoadCompetition doesn't repopulate Players from participants.csv,
		// so we ALWAYS need to populate Players on the response, otherwise
		// admin.jsx's updateCompetition merges `{ ...c, ...updated }` with
		// `updated.players: null` (Go nil slice → JSON null), wiping the
		// frontend's local roster and crashing render paths that read
		// `c.players.length`.
		updated, reloadErr := store.LoadCompetition(id)
		if reloadErr != nil {
			// The save has landed; answer with what was sent rather than
			// report a failure the client would retry.
			logRequestError(c, fmt.Errorf("re-read competition %q after its settings save: %w", id, reloadErr))
		}
		if updated == nil {
			// Reload failed: answer the version of the record the save wrote,
			// never "", which would send the page's next save unchecked.
			comp.ConfigVersion = state.ConfigVersion(saved)
			// The body's shuffle flag was zeroed above and recorded to disk
			// with the roster; the answer says so, or the client merges a
			// false over its own copy.
			comp.RosterShuffled = recordShuffle && len(comp.Players) > 0
			c.JSON(http.StatusOK, comp)
			return
		}
		if comp.Players != nil {
			// Roster-PUT: re-load from disk so the response reflects what
			// actually landed in participants.csv, the canonical on-disk
			// shape after the save round-trip (merged seeds, tag column,
			// any empty-id rows that the saver minted a fresh UUID for).
			// mp-p7n: client-supplied ids (UUID or not) are preserved
			// verbatim on save, and the loader strips column 0 by trusting
			// HasParticipantIDs, so the re-loaded ids match what the client
			// sent, no normalisation churn.
			//
			// AdminParticipants's clear-roster path sends [] and the
			// re-loaded roster will also be [] (LoadParticipants returns
			// an empty slice for an empty file), so the cleared-roster
			// contract still holds.
			//
			// mp-p7n: pass HasIDs=&true explicitly when we just
			// persisted a non-empty roster. We can rely on the
			// HasParticipantIDs flag being already set on disk by
			// this point (round-6 made the flip part of the contract,
			// flip failures return 500 above and never reach this
			// reload), so the loader's default branch would resolve
			// the same way. The explicit hint is purely declarative:
			// it pins the call-site invariant ("we just wrote a non-
			// empty roster, every row has an id in column 0") at
			// the reader, so future refactors that move or weaken
			// the flip guarantee can't silently regress this reload
			// to the no-hint auto-detect path.
			loadOpts := state.LoadParticipantsOpts{WithSeeds: true}
			if len(comp.Players) > 0 {
				trueP := true
				loadOpts.HasIDs = &trueP
			}
			if players, lerr := store.LoadParticipantsOpt(id, updated.EffectiveWithZekkenName(), loadOpts); lerr == nil {
				updated.Players = players
				updated.RosterVersion = state.RosterVersion(players)
			} else {
				fmt.Printf("Warning: PUT /api/competitions/%s, failed to re-load participants for roster-PUT response (falling back to request body): %v\n", id, lerr)
				updated.Players = comp.Players // fallback: echo body
				// The version of what is echoed, never "": a page given none
				// would send its next save unchecked. The echo lacks the ids
				// the save minted, so that save is refused roster_changed
				// and the page lays its change on the stored roster.
				updated.RosterVersion = state.RosterVersion(comp.Players)
			}
		} else {
			// Settings-only PUT, load the on-disk roster for the
			// response so the merge doesn't push null into local state.
			// Falling back to an empty slice on load failure is safer
			// than nil (which JSON-encodes as null).
			if players, lerr := store.LoadParticipantsOpt(id, updated.EffectiveWithZekkenName(), state.LoadParticipantsOpts{WithSeeds: true, HasIDs: updated.ParticipantIDsHint()}); lerr == nil {
				updated.Players = players
				updated.RosterVersion = state.RosterVersion(players)
			} else {
				fmt.Printf("Warning: failed to load participants for settings-PUT response: %v\n", lerr)
				updated.Players = []domain.Player{}
				// Named for what is answered (see the roster-PUT fallback above).
				updated.RosterVersion = state.RosterVersion(updated.Players)
			}
		}
		updated.ConfigVersion = state.ConfigVersion(updated)
		// Embed the competition fields inline and add the near-duplicate
		// warnings (empty array on the settings-only path). The embedded
		// pointer promotes the competition's JSON fields to the top level,
		// so existing clients see the same shape plus a `warnings` field.
		answer := struct {
			*state.Competition
			Warnings []helper.NearDupWarning `json:"warnings"`
			// A save that re-timed a drawn competition answers with every match
			// whose time changed (the exact Undo's input, present even when
			// empty), how many matches no longer held the time a fresh draw
			// would give, and whether any time changed.
			PreviousTimes *[]engine.MatchTimeChange `json:"previousTimes,omitempty"`
			NotFreshCount *int                      `json:"notFreshCount,omitempty"`
			TimesChanged  *bool                     `json:"timesChanged,omitempty"`
		}{Competition: updated, Warnings: nearDupWarnings}
		if times.retime != nil {
			previous := times.retime.Changes
			if previous == nil {
				previous = []engine.MatchTimeChange{}
			}
			answer.PreviousTimes = &previous
			answer.NotFreshCount = &times.retime.NotFreshCount
			answer.TimesChanged = &times.retime.AnyChange
		}
		c.JSON(http.StatusOK, answer)
	})

	r.DELETE("/competitions/:id", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		// If the config loads cleanly, gate on status. If it doesn't load
		// (corrupt or unparseable config.md), fall through to delete so the
		// operator can recover from a broken competition.
		if comp, err := store.LoadCompetition(id); err == nil && comp != nil {
			switch comp.Status {
			case state.CompStatusPools, state.CompStatusKnockout:
				c.JSON(http.StatusConflict, gin.H{"error": "competition is in progress; mark it invalid before deleting"})
				return
			}
		}
		if err := store.DeleteCompetition(id); err != nil {
			internalError(c, err)
			return
		}

		hub.Broadcast(EventTournamentUpdated, nil)
		c.Status(http.StatusNoContent)
	})

	r.POST("/competitions/:id/invalidate", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}

		// Atomic Load + Status check + Save. Pre-fix, the
		// LoadCompetition + saveCompetitionWithPlayers sequence had
		// a TOCTOU window: a concurrent
		// MaybeAutoCompletePools (triggered by a score-save from the
		// last pool match) could move Status to "complete" between
		// our read and write, admin's "invalidate" would then
		// silently revert to "complete".
		var compOut *state.Competition
		var statusErr error
		var notFoundFlag bool
		changed, err := store.UpdateCompetitionChanged(id, func(current *state.Competition) (*state.Competition, error) {
			if current == nil {
				notFoundFlag = true
				return nil, nil
			}
			if current.Status != state.CompStatusPools && current.Status != state.CompStatusKnockout {
				statusErr = fmt.Errorf("only in-progress competitions can be invalidated (current status: %q)", current.Status)
				return nil, nil
			}
			current.Status = state.CompStatusInvalid
			compOut = current
			return current, nil
		})
		if notFoundFlag {
			c.JSON(http.StatusNotFound, gin.H{"error": "competition not found"})
			return
		}
		if statusErr != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": statusErr.Error()})
			return
		}
		if err != nil {
			internalError(c, err)
			return
		}
		if changed {
			hub.Broadcast(EventTournamentUpdated, nil)
		}
		c.JSON(http.StatusOK, compOut)
	})

	r.POST("/competitions/:id/start", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		// bc-pnum A5(b): the shared pre-flight -> engine call ->
		// error-classification sequence, see runWithNumberPrefixPreflight's
		// doc comment. A false return means the response is already written.
		if !runWithNumberPrefixPreflight(c, eng, hub, id, state.CanStart, eng.StartCompetition) {
			return
		}

		comp, err := store.LoadCompetition(id)
		if err != nil {
			internalError(c, err, "competition started but failed to load updated state")
			return
		}

		// A pools competition that generated zero matches (e.g. single
		// participant) has nothing to score, so trip the auto-complete check
		// at start time. The non-zero case will trip via score handlers.
		// The outcome is announced by answerAutoComplete, the one owner the
		// score doors use, so every outcome that writes (an injected
		// tie-break, a seated or started knockout, a league waiting on its
		// tie-breaker) is followed by its event here too, not only the
		// completion; its error arm sets the same sanitized header.
		outcome, acErr := eng.MaybeAutoCompletePools(id)
		// competition_started goes out once: a knockout the pass just seeded
		// is announced by answerAutoComplete itself.
		if outcome != engine.AutoCompleteKnockoutStarted || acErr != nil {
			hub.Broadcast(EventCompetitionStarted, gin.H{"competitionId": id})
		}
		answerAutoComplete(c, hub, id, outcome, acErr)
		if acErr == nil {
			// Reflect what the pass did in the response body so the caller doesn't
			// see a stale "pools" status: the persisted file already holds the
			// finished competition or the seeded knockout.
			switch outcome {
			case engine.AutoCompleteTransitioned:
				comp.Status = state.CompStatusComplete
			case engine.AutoCompleteKnockoutStarted:
				comp.Status = state.CompStatusKnockout
			}
		}

		c.JSON(http.StatusOK, comp)
	})

	r.POST("/competitions/:id/generate-draw", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		// Same shared handling as POST .../start (see runWithNumberPrefixPreflight).
		if !runWithNumberPrefixPreflight(c, eng, hub, id, state.CanGenerateDraw, eng.GenerateDraw) {
			return
		}
		comp, err := store.LoadCompetition(id)
		if err != nil {
			internalError(c, err, "draw generated but failed to load updated state")
			return
		}
		if comp == nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "draw generated but competition no longer exists"})
			return
		}
		hub.Broadcast(EventDrawGenerated, gin.H{"competitionId": id})
		// The competition record alone. The draw's seeding warnings (R2/D7: a
		// relaxed seed constraint is reported, never refused) are NOT folded in
		// here -- they have one surface, GET /competitions/:id/draw-warnings,
		// which the console fetches after this call returns and again on the
		// detail screen. Recomputed on read there, so they cannot go stale
		// against a redrawn competition the way a copy embedded in this
		// response would.
		c.JSON(http.StatusOK, comp)
	})

	r.DELETE("/competitions/:id/draw", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		if err := eng.DiscardDraw(id); err != nil {
			respondEngineError(c, err)
			return
		}
		hub.Broadcast(EventDrawDiscarded, gin.H{"competitionId": id})
		c.Status(http.StatusNoContent)
	})

	// Publish draw and Unpublish (bc-drpb): organiser-only in self-run too
	// (isSelfRunMainGatedConfigRoute), where they answer 409.
	registerDrawVisibilityHandlers(r, store, eng, hub)

	// Who a saved knockout leaves out, and laying it out again.
	registerUnseatedHandlers(r, eng, hub)

	// Organiser-only in self-run (isSelfRunMainGatedConfigRoute), like DELETE
	// /draw above: it discards recorded results. It does NOT delete the
	// operator's file, but the knockout results inside it become unreachable
	// through the app, so it is as consequential as a discard from the
	// console's point of view.
	r.POST("/competitions/:id/bracket/quarantine", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		res, err := eng.QuarantineCorruptBracket(id)
		if err != nil {
			// A validation failure here covers both "there is nothing wrong
			// with this bracket" and the refusal for a competition that draws
			// its bracket directly, whose message explains why rebuilding
			// would invent a draw rather than restore one -- both are
			// operator-answerable, hence respondEngineError's 400.
			respondEngineError(c, err)
			return
		}
		hub.Broadcast(EventBracketQuarantined, gin.H{"competitionId": id})
		c.JSON(http.StatusOK, gin.H{
			"quarantinedAs": res.QuarantinedAs,
			"rebuilt":       res.Rebuilt,
			"resolvedPools": res.ResolvedPools,
		})
	})

	// Completing a competition is IRREVERSIBLE (invalidate rejects a completed
	// comp), but it asks for no second password (operator ruling 2026-10-12:
	// "Completing a competition must not require an admin password"). It needs
	// what starting a competition needs: the sign-in in officiated mode, and
	// nothing in self-run, where it is deliberately NOT in
	// isSelfRunMainGatedConfigRoute. The bracket guard below is what stops a
	// competition being sealed early.
	r.POST("/competitions/:id/complete", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}

		// Full-bracket-completion gate + atomic status transition, all under ONE
		// per-comp write lock via WithTransaction. A bracket-format competition
		// (a knockout competition, or a mixed comp's knockout stage) must have
		// EVERY must-play match completed -- all rounds plus the single-3rd bronze (ThirdPlaceMatch, a
		// sibling of Rounds) -- before it can be sealed, else the Awards podium
		// would show an unplayed final/bronze. The JS "Complete competition"
		// button enforces this (bracketFullyComplete), but a direct API call
		// would bypass it, so the server is the authority.
		//
		// Reading the bracket via tx.LoadBracket INSIDE the transaction closes a
		// TOCTOU window: a bare LoadBracket + a separate status write could
		// otherwise observe a stale "incomplete" snapshot (a concurrent
		// final-match score landing between the two) and spuriously reject
		// completion. tx.LoadBracket reuses the already-held lock; the public
		// Store.LoadBracket would deadlock the non-reentrant mutex.
		//
		// A bracketless format (league/swiss/pools: no bracket.json, which
		// LoadBracket maps to an empty bracket + nil error) is held to its own
		// matches instead (engine.PoolsSettledNow, plus the Swiss round
		// count). Completion is IRREVERSIBLE, so a genuine I/O/parse fault
		// fails CLOSED (500) rather than sealing with unknown state.
		var compOut *state.Competition
		var statusErr, bracketFault, matchesFault error
		var conflict gin.H
		var addTiebreakBouts, notFoundFlag bool
		// tx.LoadPoolMatches skips the first-read legacy conversion the
		// store's own read runs; run it first, as AdvanceSwissRound does.
		store.EnsureLegacyUpgraded(id)
		txErr := store.WithTransaction(id, func(tx state.StoreTx) error {
			current, lerr := tx.LoadCompetition(id)
			if lerr != nil {
				return lerr
			}
			if current == nil {
				notFoundFlag = true
				return nil
			}
			if current.Status != state.CompStatusPools && current.Status != state.CompStatusKnockout {
				statusErr = fmt.Errorf("competition cannot be completed from status %q", current.Status)
				return nil
			}
			bracket, berr := tx.LoadBracket(id)
			if berr != nil {
				bracketFault = berr
				return nil
			}
			if bracket != nil && len(bracket.Rounds) > 0 && !bracketFullyComplete(bracket) {
				statusErr = fmt.Errorf("all bracket matches must be completed before this competition can be finished")
				return nil
			}
			if bracket == nil || len(bracket.Rounds) == 0 {
				// No knockout rounds to check (a league, a Swiss competition,
				// a pools-only one): the competition is finished only once its
				// own matches are, by the rule a league completes by itself
				// (engine.PoolsSettledNow: for a league, no tie in the band
				// without its tie-breaker and none a tie-breaker left level
				// without the lots), and a Swiss competition only once every
				// configured round has been drawn. Every caller is held to it,
				// the anonymous self-run caller included.
				// Fails closed: a read fault, or a corrupt overrides.json
				// (the recorded chusen ranks settle a drawn representative
				// bout), refuses the completion.
				verdict, serr := eng.PoolsSettledNow(tx, id)
				if serr != nil {
					matchesFault = serr
					return nil
				}
				switch verdict {
				case engine.PoolsMatchOpen:
					statusErr = fmt.Errorf("all matches must be completed before this competition can be finished")
					return nil
				case engine.PoolsTiebreakOwed:
					if current.IsTeam() {
						conflict = gin.H{"code": "league_tiebreak_pending", "error": "Some places are still tied. Run the tie-breaker on the Pools tab before this competition can be finished."}
					} else {
						// An individual league has no tie-breaker control: the
						// scan adds its bouts, so add them once the lock is released.
						addTiebreakBouts = true
						conflict = gin.H{"code": "league_tiebreak_pending", "error": "Some places are still tied. Their tie-break bouts have been added to the schedule: play them before this competition can be finished."}
					}
					return nil
				case engine.PoolsChusenOwed:
					if current.IsTeam() {
						conflict = gin.H{"code": "league_chusen_pending", "error": "A tie-breaker left some places tied. Draw lots for them on the Pools tab before this competition can be finished."}
					} else {
						conflict = gin.H{"code": "league_chusen_pending", "error": "A tie-breaker round left some places tied. Run another tie-breaker round, or draw lots, on the Pools tab before this competition can be finished."}
					}
					return nil
				case engine.PoolsBarredDrawOpen:
					// The organiser chooses (operator ruling 2026-11-16): the
					// sentence names both ways on and ranks neither.
					conflict = gin.H{"code": "barred_tiebreak_draw_pending", "error": "A tie-breaker was saved as a draw because both sides withdrew earlier. On the Pools tab, fight it again or enter the lots before this competition can be finished."}
					return nil
				}
				if n := engine.SwissRoundsToDraw(current); n > 0 {
					statusErr = fmt.Errorf("%d Swiss round(s) remain to be drawn and played before this competition can be finished", n)
					return nil
				}
			}
			current.Status = state.CompStatusComplete
			compOut = current
			return tx.SaveCompetition(current)
		})
		if notFoundFlag {
			c.JSON(http.StatusNotFound, gin.H{"error": "competition not found"})
			return
		}
		if bracketFault != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "failed to load bracket"})
			return
		}
		if matchesFault != nil {
			if !respondIfCorruptOverrides(c, matchesFault) {
				c.JSON(http.StatusInternalServerError, gin.H{"error": "failed to load matches"})
			}
			return
		}
		if statusErr != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": statusErr.Error()})
			return
		}
		if conflict != nil {
			if addTiebreakBouts {
				answerCompleteRefusedByIndividualLeagueTie(c, eng, hub, store, id, conflict)
				return
			}
			c.JSON(http.StatusConflict, conflict)
			return
		}
		if txErr != nil {
			internalError(c, txErr)
			return
		}
		// Reaching here means the status transitioned (pools/knockout -> complete),
		// always a real content change, so broadcast unconditionally.
		hub.Broadcast(EventTournamentUpdated, nil)
		c.JSON(http.StatusOK, compOut)
	})

	// The workbook download, with the `qr` option and the tags-workbook
	// record: see exportCompetitionWorkbook (handlers_export.go).
	r.GET("/competitions/:id/export", exportCompetitionWorkbook(store, eng, hub))

	r.PUT("/competitions/:id/pools/:poolId/override-rank", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		poolId := c.Param("poolId")
		var req struct {
			// PlayerName is DEPRECATED: bound for older clients that still
			// send it, but accepted and ignored entirely -- it is never
			// validated, never used to select or disambiguate a competitor,
			// and never persisted. A pool-rank override is a record
			// resolved by id only (operator ruling bc-pnum).
			PlayerName string `json:"playerName"`
			// PlayerID is REQUIRED (bc-pnum): a pool-rank override is a
			// record resolved by id only, so there is no playerName/
			// playerDojo narrowing path left. The candidates returned by
			// GET .../chusen-candidates and GET .../league-tiebreak/candidates
			// both carry an id for every competitor, so every caller has one
			// to send.
			PlayerID string `json:"playerId"`
			Rank     int    `json:"rank"`
			// Ranks is the group form, sent instead of playerId/rank: every
			// rank of a chusen's order at once, recorded and answered for as
			// ONE change (engine.OverridePoolRanks), so the knockout check
			// sees only the order the operator entered. Sent one rank at a
			// time, the order passed through states nobody chose, and a
			// knockout match whose place the final order keeps was named and
			// reopened. Each entry is resolved by id only, as the single form.
			Ranks []struct {
				PlayerID string `json:"playerId"`
				Rank     int    `json:"rank"`
			} `json:"ranks"`
			// ForceDownstreamReopen is the operator's confirmation of a 409
			// downstream_knockout_played refusal: the new order moves a
			// qualifier out of a knockout match the old one already fought,
			// and confirming reopens that match with the new qualifier seated
			// (engine.OverridePoolRanks). Never past downstream_knockout_running.
			ForceDownstreamReopen bool `json:"forceDownstreamReopen"`
			// WriteID is the client's id for the write (Z3): one already
			// applied is answered as recorded, never applied again.
			WriteID string `json:"writeId,omitempty"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		if err := validWriteID(req.WriteID); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		// The single form is a one-entry group, so both forms go through the
		// same checks and the same engine call.
		var ranks []engine.RankOverride
		if len(req.Ranks) > 0 {
			if strings.TrimSpace(req.PlayerID) != "" || req.Rank != 0 {
				c.JSON(http.StatusBadRequest, gin.H{"error": "send either ranks or playerId and rank, not both"})
				return
			}
			for _, r := range req.Ranks {
				ranks = append(ranks, engine.RankOverride{PlayerID: strings.TrimSpace(r.PlayerID), Rank: r.Rank})
			}
		} else {
			ranks = []engine.RankOverride{{PlayerID: strings.TrimSpace(req.PlayerID), Rank: req.Rank}}
		}
		if err := validateRankOverrides(ranks); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		comp, err := store.LoadCompetition(id)
		if err != nil {
			internalError(c, err, "failed to load competition")
			return
		}
		if comp == nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "competition not found"})
			return
		}
		// A pools + knockout competition takes one after its knockout has
		// started too: a pool correction made then can leave a tie only a
		// chusen settles, and a wrong chusen must stay fixable. What the new
		// order does to the knockout is answered below, as for any override.
		// A finished league takes one as well: its lots are
		// corrected in place, the table and podium follow, and it stays
		// finished (the auto-complete below finds nothing to do).
		if !comp.AcceptsPoolRankOverride() {
			c.JSON(http.StatusConflict, gin.H{"error": "rank overrides only accepted while competition is in pools stage, in knockout stage for a pools + knockout competition, or for a finished league"})
			return
		}
		// Pool-size validation: rank within a pool is bounded by the
		// number of players in that pool. Load the comp's pools and
		// look up the target pool by name (the URL: poolId matches
		// Pool.PoolName). Pre-fix, the only check was an absolute 1000
		// cap which let a stale/hand-crafted request store
		// rank=500 against a 4-player pool, meaningless override
		// values were silently accepted. Cost: one LoadPools per
		// override request. Rank overrides are rare admin actions, so
		// the extra read is negligible.
		pools, err := store.LoadPools(id)
		if err != nil {
			internalError(c, err, "failed to load pools")
			return
		}
		var targetPool *helper.Pool
		for i := range pools {
			if pools[i].PoolName == poolId {
				targetPool = &pools[i]
				break
			}
		}
		if targetPool == nil {
			c.JSON(http.StatusNotFound, gin.H{"error": fmt.Sprintf("pool %q not found in competition %q", poolId, id)})
			return
		}
		poolSize := len(targetPool.Players)
		for _, r := range ranks {
			if r.Rank > poolSize {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("rank %d exceeds pool size %d", r.Rank, poolSize)})
				return
			}
			// poolHasPlayerID's own doc comment has the id-only rationale.
			if err := poolHasPlayerID(targetPool.Players, r.PlayerID); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
				return
			}
		}

		// Lots are drawn over a team tie a daihyosen left level, and over an
		// individual tie only once a finished ippon-shobu round has gone in a
		// circle, where the operator may choose them over another round:
		// both are what ChusenStatus reports. Any other
		// individual tie is decided by an ippon-shobu, so no rank is set by
		// hand there. The engine judges it under the competition's lock, with
		// the write (engine.ErrRankOverrideNotLevel).
		//
		// A rank override moves the pool's order without a match write, so it
		// answers for the knockout the pool feeds exactly as a pool result
		// correction does: the same 409s, the same confirmation, the same
		// reopen (engine.OverridePoolRanks), once, for the whole group.
		var reopened []engine.ReopenedMatch
		var changed, applied bool
		ran := poolRanksOnce.do(poolRanksTarget(id), req.WriteID, func() bool {
			var err error
			changed, err = eng.OverridePoolRanks(id, poolId, ranks, engine.ForceOptions{
				Force:    req.ForceDownstreamReopen,
				Reopened: &reopened,
			})
			if err != nil {
				switch {
				case errors.Is(err, engine.ErrRankOverrideNotLevel):
					c.JSON(http.StatusConflict, gin.H{"code": "rank_override_not_level", "error": "Lots are drawn for an individual tie only after a tie-breaker round has left it level. Until then it is decided by an ippon-shobu."})
				case respondIfDownstreamKnockoutRunning(c, err):
				case respondIfDownstreamKnockoutPlayed(c, err):
				case respondIfEngineWriteError(c, err):
				default:
					internalError(c, err)
				}
				return false
			}
			applied = true
			return true
		})
		if !ran {
			// A late duplicate of an order already applied: nothing is
			// recorded again, nothing reopened, nothing announced.
			c.JSON(http.StatusOK, gin.H{"reopenedMatches": blockedMatchesPayload(nil)})
			return
		}
		if !applied {
			return
		}
		if changed {
			hub.Broadcast(EventTournamentUpdated, nil)
		}
		broadcastReopenedDownstream(hub, store, id, reopened)
		if changed && (comp.Format == state.CompFormatMixed || comp.Format == state.CompFormatLeague) {
			// A new order can complete a pool (a chusen settles its last
			// tie, or the drawn daihyosen that only the lots can settle):
			// seating a pool's slots for the first time, or finishing a
			// league, is the auto-complete's job, which otherwise waited for
			// the next score write. The full door, not the after-write one: no
			// match was written, but the pool's standings moved. A league the
			// order leaves unsettled is a no-op.
			tryAutoCompletePools(c, eng, hub, id)
		}
		c.JSON(http.StatusOK, gin.H{"reopenedMatches": blockedMatchesPayload(reopened)})
	})

	// GET /competitions/:id/chusen-candidates
	// Consequential pool ties a tie-breaker left undetermined (a team's
	// daihyosen cycle / all-drawn round, an individual's ippon-shobu round that
	// went in a circle); the operator settles each by chusen (drawing lots),
	// recorded via the override-rank endpoint, or an individual one by another
	// tie-breaker round over each run its "stillLevel" names. "recorded" lists the ties a chusen already
	// settled, with the recorded ranks, so a wrong order can be changed. Admin-gated: RegisterCompetitionHandlers is
	// mounted under the authenticated router group, so callers must send the
	// admin password header (unlike the public league-tiebreak candidates).
	r.GET("/competitions/:id/chusen-candidates", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		report, err := eng.ChusenStatus(id)
		if err != nil {
			// ChusenStatus loads overrides.json directly. A corrupt file
			// is operator-recoverable state (repair via DELETE .../overrides),
			// not a server fault, so it gets the same terminal 422 every other
			// LoadOverrides-reaching endpoint answers with.
			if respondIfCorruptOverrides(c, err) {
				return
			}
			respondEngineError(c, err)
			return
		}
		groupsJSON := func(groups []engine.ChusenGroup) []gin.H {
			out := make([]gin.H, 0, len(groups))
			for _, g := range groups {
				names := make([]string, len(g.Teams))
				for i, t := range g.Teams {
					names[i] = t.Player.Name
				}
				// teams carries id/dojo alongside each name (bc-cse), via the
				// same competitorRef shape GET /league-tiebreak/candidates emits
				// (PR #416 finding 6), so the SPA's chusen resolver can record
				// the order through PUT .../override-rank's ranks group, each
				// team by playerId, the same identity disambiguation the
				// operator rule requires. Team names are supposed to be unique even
				// across dojos (checkNewTeamNameCollisions), but that check has
				// one documented hole -- an unreadable config.md disables it for
				// that write, logged and allowed through (engine/chusen.go) --
				// so a same-name collision can exist on disk. teamNames alone
				// (kept for older clients) cannot tell such a pair apart; this
				// hardens the wire format for that hole and keeps it consistent
				// with the individual override path.
				group := gin.H{"poolName": g.PoolName, "teamNames": names, "teams": competitorRefsFrom(g.Teams), "minPosition": g.MinPosition}
				if g.Ranks != nil {
					// A recorded group carries each team's recorded rank,
					// parallel to teams, so the SPA shows and pre-fills the
					// order that was recorded without inferring it from the
					// array position.
					group["ranks"] = g.Ranks
				}
				if len(g.StillLevel) > 0 {
					// An individual group a finished ippon-shobu round left
					// level: each run is one "Run another tie-breaker round"
					// (engine.RunTiebreakerRound), the main way on; the lots
					// over the whole group are the operator's other choice.
					runs := make([][]competitorRef, len(g.StillLevel))
					for i, run := range g.StillLevel {
						runs[i] = competitorRefsFrom(run)
					}
					group["stillLevel"] = runs
				}
				out = append(out, group)
			}
			return out
		}
		// recorded lists the groups a chusen already settled, so a chusen
		// recorded in the wrong order can be changed from the UI through the
		// same override-rank door.
		c.JSON(http.StatusOK, gin.H{"candidates": groupsJSON(report.Pending), "recorded": groupsJSON(report.Recorded)})
	})

	// POST /competitions/:id/pools/:poolId/tiebreak-round
	// "Run another tie-breaker round": a fresh
	// round of ippon-shobu bouts among one run of an individual tie a finished
	// tie-breaker round left level (a circle, A beat B, B beat C, C beat A).
	// Body {playerIds}: the run, by participant id only, exactly as one entry
	// of GET .../chusen-candidates' "stillLevel" names it. Organiser only, in
	// self-run too (isSelfRunMainGatedConfigRoute), as the lots it is the
	// other way to are. Answers 201 {matches}: the bouts added. A selection
	// that is no longer such a run (a double tap, another device ran it first,
	// the lots already ordered the group), a team competition, or one whose
	// pools are over is a 400 with the sentence to show. An engi competition
	// runs the round too, its bouts decided on flags.
	r.POST("/competitions/:id/pools/:poolId/tiebreak-round", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		poolName := c.Param("poolId")
		var req struct {
			PlayerIDs []string `json:"playerIds"`
		}
		if err := c.ShouldBindJSON(&req); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		ids := make([]string, len(req.PlayerIDs))
		for i, pid := range req.PlayerIDs {
			ids[i] = strings.TrimSpace(pid)
		}
		added, err := eng.RunTiebreakerRound(id, poolName, ids)
		if err != nil {
			if respondIfCorruptOverrides(c, err) {
				return
			}
			respondEngineError(c, err)
			return
		}
		hub.Broadcast(EventMatchUpdated, gin.H{"competitionId": id})
		hub.Broadcast(EventScheduleUpdated, nil)
		c.JSON(http.StatusCreated, gin.H{"matches": added})
	})

	r.DELETE("/competitions/:id/overrides", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}
		// The optional {writeId, confirmFinished} body (Z3), ordered with the
		// chusen's orders.
		reset, ok := bindOptionalOverridesReset(c)
		if !ok {
			return
		}
		tag := reset.writeTag
		// Clearing the lots of a finished league can put it back into match play
		// (the auto-complete pass below), which every result door warns about
		// first: the same 409 league_finished until the request confirms.
		if err := refuseFinishedLeagueLotsReset(store, store, eng, id, reset.ConfirmFinished); err != nil {
			if respondIfLeagueFinished(c, err) {
				return
			}
			internalError(c, err)
			return
		}
		var changed, applied bool
		ran := poolRanksOnce.do(poolRanksTarget(id), tag.WriteID, func() bool {
			var err error
			changed, err = store.ResetOverridesChanged(id)
			if err != nil {
				// ResetOverridesChanged goes through modifyOverridesChanged, which
				// LOADS the file first -- so it fails identically on the very
				// corrupt overrides.json this endpoint exists to repair. This IS
				// that repair door: fall back to Store.ResetOverridesForce, the
				// load-free primitive (state/overrides.go) that writes a fresh
				// empty value directly, and treat it as a change (an unreadable
				// file is never "already empty"). Any OTHER load/save error still
				// falls through to internalError below.
				if errors.Is(err, state.ErrCorruptOverrides) {
					if forceErr := store.ResetOverridesForce(id); forceErr != nil {
						internalError(c, forceErr)
						return false
					}
					changed, applied = true, true
					return true
				}
				internalError(c, err)
				return false
			}
			applied = true
			return true
		})
		if !ran {
			c.Status(http.StatusNoContent)
			return
		}
		if !applied {
			return
		}
		if changed {
			hub.Broadcast(EventTournamentUpdated, nil)
			// Removing the lots can unsettle a pool or a finished league they
			// had decided, exactly as a new order can settle one: the
			// auto-complete pass reopens or completes to match, as the PUT door
			// does after its own change. The reset is already written and
			// announced, so nothing here may answer an error for it: the pass
			// is general (a competition with nothing to settle is a no-op) and
			// reports its own failure as a header on this 204.
			tryAutoCompletePools(c, eng, hub, id)
		}
		c.Status(http.StatusNoContent)
	})

	r.PUT("/competitions/:id/awards", func(c *gin.Context) {
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}

		// Pointer slice distinguishes "field omitted" (nil) from "explicit
		// empty array" ([]). The field is documented required (OpenAPI
		// required: [fightingSpiritAwards]); a body of `{}` must 400 rather
		// than silently clear the list, while an explicit [] clears it.
		// AwardsVersion is the version of the list this save was made from
		// (state.AwardsVersion); no version is a 400, since the client and
		// the server ship in one binary.
		var body struct {
			FightingSpiritAwards *[]state.FightingSpiritAward `json:"fightingSpiritAwards"`
			AwardsVersion        string                       `json:"awardsVersion"`
		}
		if err := c.ShouldBindJSON(&body); err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
			return
		}
		if body.FightingSpiritAwards == nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "fightingSpiritAwards is required (use an empty array to clear all awards)"})
			return
		}
		if body.AwardsVersion == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "awardsVersion is required: send the version of the awards this save was made from"})
			return
		}
		// A save made from an older list is told so before its entries are
		// judged: a stale form gets the current list, not a refusal about
		// entries it was never going to write. The same check runs again under
		// the competition's lock below.
		stored, err := store.LoadCompetition(id)
		if err != nil {
			internalError(c, err)
			return
		}
		// Each award is trimmed before it is judged or stored. The recipient's
		// name and dojo are free text, stored title-cased like a competitor's
		// (operator decision D15).
		awards := *body.FightingSpiritAwards
		trimmed := make([]state.FightingSpiritAward, 0, len(awards))
		for _, a := range awards {
			trimmed = append(trimmed, state.FightingSpiritAward{
				Title:         strings.TrimSpace(a.Title),
				RecipientName: helper.TitleCaseName(a.RecipientName),
				RecipientDojo: helper.TitleCaseName(a.RecipientDojo),
			})
		}
		if staleAwardsSave(stored, trimmed, body.AwardsVersion) {
			respondAwardsChanged(c, stored)
			return
		}

		if len(awards) > MaxFightingSpiritAwards {
			c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("fightingSpiritAwards must not exceed %d entries", MaxFightingSpiritAwards)})
			return
		}

		// Validate each award before persisting.
		for i, a := range trimmed {
			title, recipientName, recipientDojo := a.Title, a.RecipientName, a.RecipientDojo

			if title == "" {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("fightingSpiritAwards[%d]: title is required", i)})
				return
			}
			if recipientName == "" {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("fightingSpiritAwards[%d]: recipientName is required", i)})
				return
			}
			if err := validateMaxLen("title", title, MaxLenPlayerName); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("fightingSpiritAwards[%d]: %s", i, err.Error())})
				return
			}
			if err := validateMaxLen("recipientName", recipientName, MaxLenPlayerName); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("fightingSpiritAwards[%d]: %s", i, err.Error())})
				return
			}
			if err := validateMaxLen("recipientDojo", recipientDojo, MaxLenPlayerDojo); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("fightingSpiritAwards[%d]: %s", i, err.Error())})
				return
			}
		}

		var compOut, staleCurrent *state.Competition
		var notFoundFlag bool
		changed, err := store.UpdateCompetitionChanged(id, func(current *state.Competition) (*state.Competition, error) {
			if current == nil {
				notFoundFlag = true
				return nil, nil
			}
			// Judged under the competition's lock, against the list this
			// save would replace: a save made from an older copy is refused
			// and nothing is written.
			if staleAwardsSave(current, trimmed, body.AwardsVersion) {
				staleCurrent = current
				return nil, nil
			}
			current.FightingSpiritAwards = trimmed
			compOut = current
			return current, nil
		})
		if notFoundFlag {
			c.JSON(http.StatusNotFound, gin.H{"error": "competition not found"})
			return
		}
		if err != nil {
			internalError(c, err)
			return
		}
		if staleCurrent != nil {
			respondAwardsChanged(c, staleCurrent)
			return
		}
		if changed {
			hub.Broadcast(EventTournamentUpdated, nil)
		}
		c.JSON(http.StatusOK, withAwardsVersion(compOut))
	})
}

// staleAwardsSave reports whether an awards save made from list version `from`
// must be refused because the stored list moved on. A save whose list already
// is the stored one is not stale: it is the resend of one that landed while its
// answer was lost, and refusing it would tell a device its own earlier save
// was somebody else's change.
func staleAwardsSave(current *state.Competition, awards []state.FightingSpiritAward, from string) bool {
	if current == nil {
		return false
	}
	stored := state.AwardsVersion(current)
	return stored != from && state.AwardsVersion(&state.Competition{FightingSpiritAwards: awards}) != stored
}

// respondAwardsChanged answers a PUT .../awards made from an older list: 409
// awards_changed with the current list (always an array) and its version, so
// the open awards panel can show what is stored now.
func respondAwardsChanged(c *gin.Context, current *state.Competition) {
	stored := current.FightingSpiritAwards
	if stored == nil {
		stored = []state.FightingSpiritAward{}
	}
	c.JSON(http.StatusConflict, gin.H{
		"code":                 "awards_changed",
		"error":                "The awards changed, reload them.",
		"awardsVersion":        state.AwardsVersion(current),
		"fightingSpiritAwards": stored,
	})
}

// versionedCompetition is a competition on the wire with the version of its
// fighting-spirit awards (state.AwardsVersion) beside its fields, which an
// awards save sends back as awardsVersion. state.Competition carries no field
// for it, so it is added here, as the roster PUT adds its warnings.
type versionedCompetition struct {
	*state.Competition
	AwardsVersion string `json:"awardsVersion"`
}

func withAwardsVersion(comp *state.Competition) versionedCompetition {
	return versionedCompetition{Competition: comp, AwardsVersion: state.AwardsVersion(comp)}
}

// bracketFullyComplete reports whether every must-play match in the bracket --
// all round matches plus the single-3rd bronze (ThirdPlaceMatch, a sibling of
// Rounds) -- is completed. It mirrors the JS bracketFullyComplete /
// isRequiredBracketMatch gate (web-mobile/js/admin_helpers.jsx) so the server is
// the authority for POST /complete: a direct API call can't seal a competition
// with an unplayed final/bronze even if a client shows the button prematurely
// (an SSE match_updated carries only the scored match, so a downstream match can
// transiently still hold a "Winner of rX-mY" placeholder side). Returns false for
// a bracket with no must-play matches, so callers guard on len(Rounds) > 0 to
// skip bracketless formats (league/swiss/pools complete via their own path).
func bracketFullyComplete(b *state.Bracket) bool {
	if b == nil {
		return false
	}
	required := 0
	for ri := range b.Rounds {
		for mi := range b.Rounds[ri] {
			m := &b.Rounds[ri][mi]
			if !isRequiredBracketMatch(m) {
				continue
			}
			required++
			if m.Status != state.MatchStatusCompleted {
				return false
			}
		}
	}
	if isRequiredBracketMatch(b.ThirdPlaceMatch) {
		required++
		if b.ThirdPlaceMatch.Status != state.MatchStatusCompleted {
			return false
		}
	}
	return required > 0
}

// isRequiredBracketMatch reports whether a bracket match must be played before
// the competition is complete: both sides are named -- INCLUDING an unresolved
// "Winner of rX-mY" / "Pool A-1st" placeholder that propagation hasn't filled in
// yet (required, just not yet playable) -- and it is not a structural bye (one
// empty side) or a Hidden empty-vs-empty phantom. Keeping placeholder-sided
// matches is what stops the completion gate firing while a downstream match is
// still waiting on its feeder.
func isRequiredBracketMatch(m *state.BracketMatch) bool {
	if m == nil || m.Hidden {
		return false
	}
	return strings.TrimSpace(m.SideA) != "" && strings.TrimSpace(m.SideB) != ""
}
