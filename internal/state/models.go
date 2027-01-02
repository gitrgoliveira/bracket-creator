package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
)

// Pause is a named stop in the day (an opening ceremony, lunch, a grading,
// a closing ceremony); Start is a clock "HH:MM"; Length uses the duration text
// format ("1h", "45m", "1h30m"); Day is the 1-based tournament day index, 0
// meaning every day; a row with no start or an unreadable length is kept but
// skipped by the schedule.
//
// MatchesGoOn is the setup page's "Matches stop for this pause" box, unticked
// (operator ruling 2026-11-06): the pause is drawn on the calendar but moves
// no match. The zero value stops matches, so a pause saved before the box
// existed loads as ticked and a save writes no key for it (no write-back).
// Ask StopsMatches, never the field.
//
// Courts names the shiaijo the pause is for, stored sorted. No list means
// every shiaijo, so a pause saved before the field, and one saved with every
// shiaijo ticked, holds every shiaijo, a shiaijo added later included;
// a save writes no key for it, so an old tournament.md needs no write-back and
// keeps its version. Ask Tournament.PauseHolds, never the field. A slice keeps
// Pause from being compared with ==: compare with Equal.
type Pause struct {
	Name        string   `yaml:"name" json:"name"`
	Start       string   `yaml:"start,omitempty" json:"start"`
	Length      string   `yaml:"length,omitempty" json:"length"`
	Day         int      `yaml:"day,omitempty" json:"day"`
	MatchesGoOn bool     `yaml:"matches_go_on,omitempty" json:"matchesGoOn,omitempty"`
	Courts      []string `yaml:"courts,omitempty" json:"courts,omitempty"`
}

// StopsMatches reports whether the schedule works around this pause: the one
// owner of that question for every slot, estimate and retime.
func (p Pause) StopsMatches() bool {
	return !p.MatchesGoOn
}

// Equal reports whether two pauses are the same in every field, the order of
// their shiaijo aside (no list and an empty one are the same: every shiaijo).
// A pause has no id, so this is how a save tells a pause it left alone from
// one it changed.
func (p Pause) Equal(o Pause) bool {
	return p.Name == o.Name && p.Start == o.Start && p.Length == o.Length &&
		p.Day == o.Day && p.MatchesGoOn == o.MatchesGoOn &&
		slices.Equal(p.sortedCourts(), o.sortedCourts())
}

// sortedCourts is a sorted copy of the pause's shiaijo, nil for none.
func (p Pause) sortedCourts() []string {
	if len(p.Courts) == 0 {
		return nil
	}
	return slices.Sorted(slices.Values(p.Courts))
}

// PauseHolds reports whether pause p holds shiaijo court: the one owner of
// that question. A pause with no list holds every shiaijo; one with a list
// holds a shiaijo it names that is one of the tournament's, so a pause naming
// only shiaijo the tournament no longer has holds none, even where a drawn
// competition still has matches. Holding says where the pause applies, not
// whether it stops matches there, which is StopsMatches.
func (t *Tournament) PauseHolds(p Pause, court string) bool {
	if len(p.Courts) == 0 {
		return true
	}
	return t != nil && slices.Contains(p.Courts, court) && slices.Contains(t.Courts, court)
}

// MissingPauseCourts lists, sorted and once each, the shiaijo pause p names
// that the tournament does not have; nil when there are none.
func (t *Tournament) MissingPauseCourts(p Pause) []string {
	var missing []string
	for _, court := range p.sortedCourts() {
		if slices.Contains(missing, court) || (t != nil && slices.Contains(t.Courts, court)) {
			continue
		}
		missing = append(missing, court)
	}
	return missing
}

type Tournament struct {
	// ID names this tournament for as long as it exists (a lowercase UUID
	// v4, NewTournamentID). A device ties each change it saves offline to
	// it, and a request carrying X-Tournament-Id that names another is
	// refused (other_tournament), so a change saved for one tournament is
	// never recorded in another that holds a competition of the same name.
	// Minted when the tournament is created (POST, or the bootstrap PUT when
	// none is stored); a POST or PUT over a stored tournament and the
	// password reset keep it; a whole-tournament backup carries it and its
	// restore takes it. A tournament.md saved before the field gets one when
	// the store opens (ensureTournamentID) or when a restore stages it
	// (stageTournamentMD): the load-time migration.
	ID       string   `yaml:"id,omitempty" json:"id,omitempty"`
	Name     string   `yaml:"name" json:"name"`
	Date     string   `yaml:"date" json:"date"`
	Venue    string   `yaml:"venue" json:"venue"`
	Courts   []string `yaml:"courts" json:"courts"`
	Password string   `yaml:"password" json:"password"`

	// DurationDays is the number of consecutive calendar days this
	// tournament spans, starting from Date (Day 1). Default 1 (single-day).
	// Maximum 30. Use Days() to obtain the derived per-day DD-MM-YYYY list.
	//
	// omitempty drops the field only when the value is 0 (Go's zero value),
	// never when it is 1; so tournaments saved by this code always persist
	// an explicit duration_days. The omitempty matters in the reverse
	// direction: legacy tournament.md files predating this field carry no
	// duration_days key, so they deserialize to 0 and are migrated to 1 by
	// the load path (and ApplyTournamentDefaults).
	DurationDays int `yaml:"duration_days,omitempty" json:"durationDays,omitempty"`

	// No admin_password field: the separate destructive-ops password was
	// removed (operator ruling 2026-10-12, "not re enter admin password to
	// change something"). A tournament.md written by an earlier release may
	// still carry admin_password; front-matter decoding ignores unknown keys,
	// so it loads, and the next save drops it.

	Pauses []Pause `yaml:"pauses,omitempty" json:"pauses,omitempty"`

	// LunchBlockLegacy, OpeningBlockLegacy, and ClosingBlockLegacy capture the
	// pre-rename/pre-pauses `lunch_block`, `opening_block`, and `closing_block`
	// YAML keys from tournament.md files written before pauses were introduced.
	// They are migrated into Pauses and are never emitted on the wire (json:"-")
	// nor re-persisted once carried (the migrations clear them, so omitempty
	// drops the old keys on the next save). A value time.ParseDuration cannot
	// read becomes a pause with no length named with that text, so the
	// organiser sees it and gives it one (legacyBlockPause).
	LunchBlockLegacy   string `yaml:"lunch_block,omitempty" json:"-"`
	OpeningBlockLegacy string `yaml:"opening_block,omitempty" json:"-"`
	ClosingBlockLegacy string `yaml:"closing_block,omitempty" json:"-"`

	// ClockToElapsedMultiplier scales the on-clock match duration to
	// "real elapsed minutes"; coin tosses, scoring transitions, salutes
	// and crossings, etc. Defaults to 1.5 via ApplyTournamentDefaults
	// when zero. FR-055, R9.
	ClockToElapsedMultiplier float64 `yaml:"clock_to_elapsed_multiplier,omitempty" json:"clockToElapsedMultiplier,omitempty"`

	// SlowestCourtBufferPct is the % buffer added when distributing total
	// elapsed minutes across N parallel courts; the slowest court usually
	// runs longer than the mean. Defaults to 10 via ApplyTournamentDefaults
	// when zero. FR-057, R9.
	SlowestCourtBufferPct int `yaml:"slowest_court_buffer_pct,omitempty" json:"slowestCourtBufferPct,omitempty"`

	// Mode selects the auth posture for the whole tournament, chosen at
	// creation and IMMUTABLE thereafter (mp-7h7). "officiated" (default)
	// gates the full admin surface behind X-Tournament-Password.
	// "self-run" inverts the boundary: constructive actions (scoring,
	// start/complete) are public and there is no check-in; organiser actions (setup,
	// corrections and every destructive action) still require
	// X-Tournament-Password (isSelfRunMainGatedConfigRoute). omitempty means older tournament.md
	// files (Mode == "") normalise to "officiated" via ApplyTournamentDefaults.
	Mode string `yaml:"mode,omitempty" json:"mode,omitempty"`

	// DefaultPublicNames is the tournament-wide choice of what the public
	// pages show for a competitor (one of the PublicNames* values, see
	// Competition.PublicNames). New competitions start with it, and saving it
	// sets every competition but a Swiss one after the organiser confirms the
	// list. "" (and an absent key, so no load-time migration) shows names.
	DefaultPublicNames string `yaml:"default_public_names,omitempty" json:"defaultPublicNames,omitempty"`

	// CalendarPublished shows every competition on the public calendar, drawn
	// or not (bc-pcal). Only publish-calendar and unpublish-calendar write it:
	// a settings save keeps the stored value, and it is not in
	// TournamentVersion, so publishing never makes an open form stale. An
	// absent key reads as not published, so it needs no migration.
	CalendarPublished bool `yaml:"calendar_published,omitempty" json:"calendarPublished,omitempty"`

	// Public tournament info fields (mp-ef3). All optional (omitempty).
	// Rendered read-only on the viewer home page; editable in the admin setup form.
	// PublicURL is the externally-shareable base URL for this tournament (mp-s1gl).
	// When set it overrides window.location.origin for QR codes and share links.
	PublicURL    string              `yaml:"public_url,omitempty" json:"publicURL,omitempty"`
	VenueAddress string              `yaml:"venue_address,omitempty" json:"venueAddress,omitempty"`
	VenueMapURL  string              `yaml:"venue_map_url,omitempty" json:"venueMapURL,omitempty"`
	OpeningTime  string              `yaml:"opening_time,omitempty" json:"openingTime,omitempty"`
	ClosingTime  string              `yaml:"closing_time,omitempty" json:"closingTime,omitempty"`
	WebsiteURL   string              `yaml:"website_url,omitempty" json:"websiteURL,omitempty"`
	AwardsNote   string              `yaml:"awards_note,omitempty" json:"awardsNote,omitempty"`
	InfoNotes    string              `yaml:"info_notes,omitempty" json:"infoNotes,omitempty"`
	Contacts     []TournamentContact `yaml:"contacts,omitempty" json:"contacts,omitempty"`

	// RulesURLLegacy captures the pre-rename `rules_url` YAML key from
	// tournament.md files written before the field was renamed to
	// website_url. It is migrated into WebsiteURL by ApplyTournamentDefaults
	// and is never emitted on the wire (json:"-") nor re-persisted (the
	// migration clears it, so omitempty drops the old key on the next save).
	// Field-based capture + migrate keeps the change additive: no custom
	// Tournament.UnmarshalYAML that would have to enumerate every field.
	RulesURLLegacy string `yaml:"rules_url,omitempty" json:"-"`

	// Sponsors is the ordered list of sponsor banners shown on the public
	// viewer home page only (the /display TV/lobby surfaces intentionally
	// omit them; mp-c38/mp-vb3u). Stored as omitempty so legacy tournament.md
	// files without sponsors round-trip cleanly (no `sponsors: []` key emitted).
	Sponsors []Sponsor `yaml:"sponsors,omitempty" json:"sponsors,omitempty"`

	// Theme holds optional branding overrides: custom accent colors and a
	// tournament logo (mp-scf). All fields are omitempty so existing
	// tournament.md files without a theme block round-trip cleanly.
	Theme *Theme `yaml:"theme,omitempty" json:"theme,omitempty"`

	// Posters: the printed QR-code posters' choices (posters.go).
	Posters *Posters `yaml:"posters,omitempty" json:"posters,omitempty"`
}

// TournamentContact is a single contact entry for attendees (mp-ef3).
// Label is a short description (e.g. "Email", "Phone") and Value is the
// contact detail (email address, phone number, URL, etc.).
type TournamentContact struct {
	Label string `yaml:"label" json:"label"`
	Value string `yaml:"value" json:"value"`
}

// Sponsor is a single sponsor logo entry. File is the server-generated
// random filename under tournament-data/sponsors/; Name is the alt text;
// Link is optional and, when set, makes the logo clickable on the viewer
// surface only (display surfaces never render anchors). See mp-c38.
type Sponsor struct {
	Name string `yaml:"name" json:"name"`
	File string `yaml:"file" json:"file"`
	Link string `yaml:"link,omitempty" json:"link,omitempty"`
}

// MaxSponsors is the per-tournament sponsor count cap (mp-c38). Realistic
// count is 1–4; 6 leaves headroom without enabling abuse.
const MaxSponsors = 6

// MaxSponsorNameLen and MaxSponsorLinkLen bound the metadata fields.
const (
	MaxSponsorNameLen = 80
	MaxSponsorLinkLen = 500
)

// Sentinel errors returned by ValidateSponsor so handlers can map them
// to specific HTTP status codes without string-matching.
var (
	ErrSponsorNameRequired = errors.New("name is required (1–80 chars)")
	ErrSponsorNameTooLong  = errors.New("name must be ≤80 chars")
	ErrSponsorLinkTooLong  = errors.New("link must be ≤500 chars")
	ErrSponsorLinkInvalid  = errors.New("link must be a valid http(s) URL")
)

// ValidateSponsor checks name length and link format. Centralises the
// rules so handlers, tests, and future import paths agree. Name/link
// must already be trimmed by the caller.
func ValidateSponsor(s Sponsor) error {
	if s.Name == "" {
		return ErrSponsorNameRequired
	}
	if len([]rune(s.Name)) > MaxSponsorNameLen {
		return ErrSponsorNameTooLong
	}
	if s.Link == "" {
		return nil
	}
	if len(s.Link) > MaxSponsorLinkLen {
		return ErrSponsorLinkTooLong
	}
	u, err := url.Parse(s.Link)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil {
		return ErrSponsorLinkInvalid
	}
	return nil
}

// Theme holds per-tournament branding overrides (mp-scf). PrimaryColor and
// AccentSoftColor are CSS hex values (#rrggbb). WindowTitle overrides the
// browser tab/window title; it defaults to "Bracket Creator Mobile" when
// empty. LogoPath stores the uploaded logo filename under
// tournament-data/branding/; it is NOT exposed in JSON responses (the logo
// is served via GET /api/branding/logo instead). LogoOnLobby opts in to
// showing the uploaded logo on the lobby TV display.
// All fields are optional; omit the whole block for the default styling.
type Theme struct {
	PrimaryColor    string `yaml:"primary_color,omitempty"    json:"primaryColor,omitempty"`
	AccentSoftColor string `yaml:"accent_soft_color,omitempty" json:"accentSoftColor,omitempty"`
	WindowTitle     string `yaml:"window_title,omitempty"      json:"windowTitle,omitempty"`
	LogoPath        string `yaml:"logo_path,omitempty"         json:"-"` // disk filename; served via /api/branding/logo
	LogoOnLobby     bool   `yaml:"logo_on_lobby,omitempty"     json:"logoOnLobby,omitempty"`
}

// IsEmpty reports whether no field of the theme is set, so a handler drops the
// block instead of persisting a bare "theme: {}" to tournament.md.
func (t Theme) IsEmpty() bool {
	return t == Theme{}
}

// MarshalJSON adds hasLogo (true when a custom logo is uploaded) to the wire
// shape, derived from LogoPath, which stays off the wire. A client learns
// whether a logo exists from the tournament it already holds, so it never
// probes /api/branding/logo and meets a 404 while none is set (bc-lgnf).
// Absent when false, so a theme without a logo serialises exactly as before.
func (t Theme) MarshalJSON() ([]byte, error) {
	type plain Theme
	return json.Marshal(struct {
		plain
		HasLogo bool `json:"hasLogo,omitempty"`
	}{plain(t), t.LogoPath != ""})
}

const maxWindowTitleLen = 100

var hexColorRE = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// ValidateTheme returns an error when any non-empty color field is not a
// valid 6-digit CSS hex value, or when WindowTitle exceeds 100 characters.
// An entirely nil/empty Theme is always valid.
func ValidateTheme(theme *Theme) error {
	if theme == nil {
		return nil
	}
	if theme.PrimaryColor != "" && !hexColorRE.MatchString(theme.PrimaryColor) {
		return errors.New("primaryColor must be a 6-digit hex color (e.g. #1d3557)")
	}
	if theme.AccentSoftColor != "" && !hexColorRE.MatchString(theme.AccentSoftColor) {
		return errors.New("accentSoftColor must be a 6-digit hex color (e.g. #e7eaf3)")
	}
	if len([]rune(theme.WindowTitle)) > maxWindowTitleLen {
		return fmt.Errorf("windowTitle must be %d characters or fewer", maxWindowTitleLen)
	}
	return nil
}

// Tournament mode constants (mp-7h7).
const (
	TournamentModeOfficiated = "officiated" // default: main-gate on all admin routes
	TournamentModeSelfRun    = "self-run"   // main-gate skipped except on organiser routes
)

// ValidateTournamentMode reports whether the given mode value is acceptable.
// Empty string is treated as "officiated" (backward compatibility). Only
// the two defined constants are accepted; any other value returns an error.
func ValidateTournamentMode(mode string) error {
	switch mode {
	case "", TournamentModeOfficiated, TournamentModeSelfRun:
		return nil
	default:
		return fmt.Errorf("unknown tournament mode %q (expected %q or %q)",
			mode, TournamentModeOfficiated, TournamentModeSelfRun)
	}
}

// migrateLegacyTournament holds the load-time migrations from older tournament
// schema versions and applies no defaults:
//   - DurationDays == 0 becomes 1
//   - RulesURLLegacy is migrated to WebsiteURL and cleared
//   - When len(Pauses) == 0, LunchBlockLegacy becomes a Lunch pause at 12:00
//     on every day (legacyBlockPause: a length it cannot read gives the pause
//     no length and puts the text in its name)
func migrateLegacyTournament(t *Tournament) {
	if t == nil {
		return
	}
	if t.DurationDays == 0 {
		t.DurationDays = 1
	}
	if t.WebsiteURL == "" && t.RulesURLLegacy != "" {
		t.WebsiteURL = t.RulesURLLegacy
	}
	t.RulesURLLegacy = ""
	if len(t.Pauses) == 0 {
		if lunch, ok := legacyBlockPause("Lunch", t.LunchBlockLegacy); ok {
			lunch.Start = "12:00"
			t.Pauses = append(t.Pauses, lunch)
		}
	}
}

// ApplyTournamentDefaults fills zero-valued schedule-estimator tuning
// fields on t with their canonical defaults: ClockToElapsedMultiplier=1.5,
// SlowestCourtBufferPct=10, and DurationDays=1 (via migrateLegacyTournament).
// Idempotent; safe to call repeatedly.
// Also normalizes empty Mode to TournamentModeOfficiated so that
// tournament.md files predating mp-7h7 behave as officiated tournaments.
// FR-055, FR-057, R9.
func ApplyTournamentDefaults(t *Tournament) {
	if t == nil {
		return
	}
	migrateLegacyTournament(t)
	if t.ClockToElapsedMultiplier == 0 {
		t.ClockToElapsedMultiplier = 1.5
	}
	if t.SlowestCourtBufferPct == 0 {
		t.SlowestCourtBufferPct = 10
	}
	if t.Mode == "" {
		t.Mode = TournamentModeOfficiated
	}
	if len(t.Courts) == 0 {
		// Default to at least one court ("A") for legacy or malformed configs
		t.Courts = []string{"A"}
	}
}

// IsSelfRun reports whether the tournament runs in self-run mode. A nil
// tournament (none created yet) is not self-run. This is the one Go spelling
// of the question for engine code; the HTTP layer compares t.Mode against
// TournamentModeSelfRun directly where it already holds the tournament.
func (t *Tournament) IsSelfRun() bool {
	return t != nil && t.Mode == TournamentModeSelfRun
}

// Days returns the ordered list of DD-MM-YYYY calendar day strings
// covered by the tournament, derived from Date + DurationDays. The list
// has exactly DurationDays entries (Day 1 = Date, Day 2 = Date+1, …).
//
// Edge cases; never panics:
//   - If Date is empty or unparseable, returns nil (no day list available).
//   - If DurationDays < 1, returns nil.
//
// Consumers should call ApplyTournamentDefaults before Days() to ensure
// DurationDays has its correct minimum of 1.
func (t *Tournament) Days() []string {
	if t == nil || t.DurationDays < 1 || t.Date == "" {
		return nil
	}
	base, err := time.Parse("02-01-2006", t.Date)
	if err != nil {
		return nil
	}
	days := make([]string, t.DurationDays)
	for i := range days {
		days[i] = base.AddDate(0, 0, i).Format("02-01-2006")
	}
	return days
}

// DayIndex is the day a pause's Day is compared with for a competition dated
// date: its 1-based position in days (Tournament.Days()) once trimmed, 1 for
// an empty date or an undated tournament (no days, which the calendar runs as
// Day 1), and 0 for a date that is not one of the days. The engine's
// pauseDayIndex and the ceremony upgrade both ask it.
func DayIndex(days []string, date string) int {
	date = strings.TrimSpace(date)
	if date == "" || len(days) == 0 {
		return 1
	}
	for i, d := range days {
		if d == date {
			return i + 1
		}
	}
	return 0
}

// FightingSpiritAward is an optional, per-competition individual honour
// (敢闘賞 / kantōshō) independent of the placement podium. Recipient is a
// plain name string for parity with the rest of the system (no UUID ref);
// it is display-only and matches nothing.
type FightingSpiritAward struct {
	Title         string `yaml:"title" json:"title"`
	RecipientName string `yaml:"recipient_name" json:"recipientName"`
	RecipientDojo string `yaml:"recipient_dojo,omitempty" json:"recipientDojo,omitempty"`
}

type Competition struct {
	ID           string `yaml:"id" json:"id"`
	Name         string `yaml:"name" json:"name"`
	Kind         string `yaml:"kind" json:"kind"`
	Format       string `yaml:"format" json:"format"`
	TeamSize     int    `yaml:"team_size" json:"teamSize"`
	PoolSize     int    `yaml:"pool_size" json:"poolSize"`
	PoolSizeMode string `yaml:"pool_size_mode" json:"poolSizeMode"`
	PoolWinners  int    `yaml:"pool_winners" json:"poolWinners"`
	// ExtraQualifiers selects how many finishers a pool sends to the
	// knockout stage beyond the standard EffectivePoolWinners() count
	// (bc-qual, successor to bc-draw's Phase 0). "" (default, ExtraQualifiersNone)
	// is today's behaviour, unchanged: every pool sends EffectivePoolWinners(),
	// unfilled bracket slots become byes. Old config.md files predating this
	// field have no extra_qualifiers key and load with the zero value, which
	// IS the default, so no migration is needed (additive-only).
	// See ExtraQualifiersLargerPools / ExtraQualifiersFillBracket,
	// ValidateExtraQualifiers, and QualifiersForPool below. Valid for BOTH
	// team and individual competitions (operator ruling 2, bc-qual); only
	// meaningful under minimum-players-per-pool sizing (PoolSizeMode != "max"),
	// which ValidateExtraQualifiers enforces.
	ExtraQualifiers   string            `yaml:"extra_qualifiers,omitempty" json:"extraQualifiers,omitempty"`
	RoundRobin        bool              `yaml:"round_robin" json:"roundRobin"`
	Courts            []string          `yaml:"courts" json:"courts"`
	StartTime         string            `yaml:"start_time" json:"startTime"`
	Date              string            `yaml:"date" json:"date"`
	Status            CompetitionStatus `yaml:"status" json:"status"`
	WithZekkenName    bool              `yaml:"with_zekken_name" json:"withZekkenName"`
	NumberPrefix      string            `yaml:"number_prefix,omitempty" json:"numberPrefix,omitempty"`
	HasParticipantIDs bool              `yaml:"has_participant_ids,omitempty" json:"hasParticipantIDs,omitempty"`
	// RosterShuffled records that the competitor list was shuffled at least
	// once ("Shuffle unseeded" on Participants), so the Export tab can warn
	// that the draw places competitors in list order while it was never
	// shuffled. The server sets it only on a competition PUT whose body says
	// `rosterShuffled: true`, carries players, and whose roster save lands
	// (markRosterShuffled in handlers_competition.go); create zeroes it, the
	// settings merge never copies it, and once set it stays set. Not a
	// setting, so ConfigVersion leaves it out. No load-time migration is
	// possible: an absent key reads as not recorded as shuffled, which is all
	// that can be said of a file an earlier release wrote (its Shuffle
	// unseeded button recorded nothing, so a shuffled roster cannot be told
	// from an unshuffled one). The Export tab's wording for a draw says so.
	RosterShuffled bool `yaml:"roster_shuffled,omitempty" json:"rosterShuffled,omitempty"`
	// DrawHidden records that the draw of a draw-ready competition is kept
	// off the public pages until the organiser publishes it. Generate draw
	// sets it (the commit in engine.runDrawPipeline, in every tournament
	// mode), Publish clears it and Unpublish sets it (engine.SetDrawHidden),
	// and Discard draw and every start clear it in the same write that moves
	// the status. It is server-managed: create zeroes it,
	// the settings merge never copies it, and ConfigVersion leaves it out.
	// A public read goes through DrawHiddenIn, which says whether the public
	// may see the draw now: a stored true on a started competition, or in a
	// self-run tournament, hides nothing. The organiser's own records carry
	// the stored flag as it is, so a self-run draft answers true there. No load-time migration: an absent
	// key reads as published, so a competition drawn before the field
	// existed stays public by the stored shape itself.
	DrawHidden bool `yaml:"draw_hidden,omitempty" json:"drawHidden,omitempty"`
	// PoolMatchDuration / KnockoutMatchDuration are the retired WHOLE-MINUTE
	// per-phase clock durations. They carry `json:"-"`: they are NOT part of
	// the API in either direction. The only reason they still exist is that
	// old config.md files on disk contain them, and ApplyCompetitionDefaults
	// needs to read them once to migrate the value into the canonical seconds
	// fields. It then zeroes them, so `omitempty` drops the keys on the next
	// save and the file converges on the seconds-only schema.
	//
	// KnockoutMatchDuration's yaml tag is DELIBERATELY still the pre-rename
	// "playoff_match_duration": old config.md files on disk carry those exact
	// bytes forever, and this is a legacy READ key, not part of the knockout/
	// playoffs wire-value rename (bc-terminology commit 1). Only the Go symbol
	// changed, for consistency with its sibling; do not "fix" the tag to
	// match.
	//
	// Never read these directly; read PoolMatchDurationSeconds /
	// KnockoutMatchDurationSeconds below, which the store guarantees are
	// already populated and in band.
	PoolMatchDuration     int `yaml:"pool_match_duration,omitempty" json:"-"`
	KnockoutMatchDuration int `yaml:"playoff_match_duration,omitempty" json:"-"`

	// KnockoutMatchDurationSecondsLegacy is the retired pre-rename SECONDS key
	// (bc-terminology commit 1). Same shape as KnockoutMatchDuration above:
	// the yaml tag deliberately stays "playoff_match_duration_seconds" because
	// old config.md bytes on disk carry it forever; only the Go symbol is
	// named for the current field it feeds. Read once by
	// ApplyCompetitionDefaults to backfill KnockoutMatchDurationSeconds, then
	// zeroed so omitempty drops the key on the next save.
	KnockoutMatchDurationSecondsLegacy int `yaml:"playoff_match_duration_seconds,omitempty" json:"-"`

	// PoolMatchDurationSeconds / KnockoutMatchDurationSeconds are THE per-phase
	// clock durations, in SECONDS, allowing sub-minute granularity (e.g. 150 =
	// 2m30s). This is the only duration representation on the wire and the only
	// one written to new config.md files.
	PoolMatchDurationSeconds     int `yaml:"pool_match_duration_seconds,omitempty" json:"poolMatchDurationSeconds,omitempty"`
	KnockoutMatchDurationSeconds int `yaml:"knockout_match_duration_seconds,omitempty" json:"knockoutMatchDurationSeconds,omitempty"`

	// TeamMatchType selects the team-match format (FR-044). Empty value
	// is treated as TeamMatchTypeFixed for backward compatibility; all
	// N×1 bouts are pre-scheduled by position. TeamMatchTypeKachinuki
	// schedules only the first bout; subsequent bouts are derived
	// dynamically from prior bout outcomes ("winner stays on"). See
	// engine/kachinuki.go for the advancement semantics. Ignored when
	// TeamSize is 0 (individual competitions).
	TeamMatchType TeamMatchType `yaml:"team_match_type,omitempty" json:"teamMatchType,omitempty"`

	// Retired single-phase whole-minute duration. Same status as
	// PoolMatchDuration above: read once from old YAML by
	// ApplyCompetitionDefaults, then zeroed. Not on the API (`json:"-"`).
	MatchDuration int `yaml:"match_duration,omitempty" json:"-"`

	// SwissRounds is the number of rounds played in a Swiss-format
	// competition (FR-050a). Ignored when Format != CompFormatSwiss.
	// Persisted so resuming a Swiss tournament reads the same round
	// budget on subsequent loads.
	SwissRounds int `yaml:"swiss_rounds,omitempty" json:"swissRounds,omitempty"`

	// SwissCurrentRound tracks which round has been generated so far
	// (FR-050d). 0 = not started; the value increments after each
	// successful GenerateSwissRound. Used by the "Generate next round"
	// gate to refuse re-generation of an in-progress round.
	SwissCurrentRound int `yaml:"swiss_current_round,omitempty" json:"swissCurrentRound,omitempty"`

	// Naginata selects the Naginata ippon set for this competition.
	// When true, the score editor offers an extra "S" (Sune) button
	// in addition to the standard M/K/D/T/H set. Default false = Kendo.
	Naginata bool `yaml:"naginata,omitempty" json:"naginata"`

	// Engi selects flag-scoring (Engi-kyogi / kata competition) mode for this
	// competition. When true, bouts are decided by referee flag counts
	// (FlagsA/FlagsB) instead of ippon waza letters, and standings rank by
	// wins then accumulated own-side flags. Independent of the Naginata flag;
	// engi has no ippons or Sune. Supports all formats (pools, league, knockout,
	// mixed). Locked after draw like Naginata. Default false = ippon-scored.
	//
	// An engi side is one competitor or a pair, chosen by EngiSolo. A pair
	// (two member names, one shared dojo) is a single competitor on the Go
	// side whose Player.Name holds BOTH member names combined as
	// "Name 1 - Name 2"; Player.Dojo holds the shared dojo. Engi does not
	// alter the participant CSV layout: when WithZekkenName is set,
	// Player.DisplayName carries the combined pair zekken
	// ("ZEKKEN1 - ZEKKEN2") exactly like any other competition. Go never
	// checks either shape: the name is kept whole.
	Engi bool `yaml:"engi,omitempty" json:"engi"`

	// EngiSolo makes each engi side ONE competitor (solo kata, such as
	// iaido) instead of a pair. It means something only with Engi: the
	// create POST and the settings PUT store it only when Engi is true, so
	// a save that turns engi off clears it. False (or absent, as in every
	// config.md written before it existed) means pairs, so no load-time
	// migration is needed. It changes only which roster rows the app's
	// entry rule accepts and which header a table shows, never scoring, the
	// draw or a stored result; it is locked after the draw like Engi (the
	// settings PUT refuses a change once the competition is draw-ready or
	// later; discarding the draw makes it editable again). The forms ask it
	// as Competitors per side, with neither choice picked until the
	// organiser picks one; the create POST, and a settings PUT that turns
	// engi on, refuse a body without the key (the handlers read it as their
	// own *bool), so the stored field stays this plain bool.
	EngiSolo bool `yaml:"engi_solo,omitempty" json:"engiSolo"`

	CheckInEnabled bool `yaml:"check_in_enabled,omitempty" json:"checkInEnabled,omitempty"`

	FightingSpiritAwards []FightingSpiritAward `yaml:"fighting_spirit_awards,omitempty" json:"fightingSpiritAwards,omitempty"`

	// LeagueTwoThirdPlaces is LEGACY READ-ONLY (bc-3rdp): no writer sets it any
	// longer (mirrors how BracketMatch.ScoreA/ScoreB were retired in the same
	// branch). It is superseded by TwoThirdPlaces / EffectiveTwoThirdPlaces,
	// which answer the same question for EVERY format, not just leagues. This
	// field is kept, unmodified, purely so EffectiveTwoThirdPlaces can resolve
	// a league record that predates TwoThirdPlaces to its ORIGINAL value --
	// see that method's doc comment for the exact fallback order. Do not read
	// it directly anywhere else; do not write it anywhere.
	//
	// What it used to mean (still true of the value already on disk): two (or
	// more) joint 3rd places awarded when competitors tie at the 3rd-position
	// boundary, applying to ALL leagues (team AND individual) -- the standard
	// kendo convention enables it, naginata leaves it off (single 3rd). Two
	// effects, both still driven by this stored value via EffectiveTwoThirdPlaces:
	//   - Standings rank (all leagues): a genuine tied group whose best position
	//     is 3rd or lower is given a SHARED rank (e.g. 3,3) rather than arbitrary
	//     sequential ranks, so the standings table and the closing-ceremony podium
	//     show joint 3rd places instead of relabeling the 4th finisher. See
	//     applyJointThirdRanks (engine).
	//   - League tie-breaker gating: a tied group whose ENTIRE position range
	//     falls at position ≥ 3 is treated as non-consequential (both receive 3rd
	//     place, no tie-breaker). See isConsequentialTie (engine).
	LeagueTwoThirdPlaces bool `yaml:"league_two_third_places,omitempty" json:"leagueTwoThirdPlaces,omitempty"`

	// TwoThirdPlaces is the ONE named rule for "does this competition award a
	// joint (shared) 3rd place instead of deciding a single 3rd with a
	// bronze/decider match", for EVERY format (bc-3rdp). It replaces two
	// separate spellings of the same question: the knockout side used to infer
	// it from Naginata (RequiresSingleThirdPlace, helper.NeedsBronzeBlock), and
	// leagues had their own explicit field (LeagueTwoThirdPlaces, above). See
	// EffectiveTwoThirdPlaces for the resolution order and RequiresSingleThirdPlace
	// for the knockout-facing predicate that reads it.
	//
	// A *bool, not a bool: "operator explicitly chose false" must be
	// distinguishable from "never set". A knockout competition saved before
	// this field existed must keep resolving via its ORIGINAL rule (!Naginata),
	// not silently gain a bronze match because an absent value reads as Go's
	// bool zero value -- see EffectiveTwoThirdPlaces. `omitempty` on a pointer
	// omits the key only when the pointer itself is nil; an explicit *false is
	// always written, so the "never set" vs "explicitly off" distinction
	// survives a save/load round trip.
	//
	// New competitions default this to true (the kendo joint-3rd convention);
	// the create form sends it explicitly for every format, the same pattern
	// LeagueTwoThirdPlaces used and for the same reason: the Go zero value
	// (false, i.e. "unset" would misread as "off") must never be the value a
	// fresh competition is judged by.
	TwoThirdPlaces *bool `yaml:"two_third_places,omitempty" json:"twoThirdPlaces,omitempty"`

	// ExpectedParticipants is the organiser's expected entry count, used by the
	// schedule estimate while the competition is in setup (engine
	// countForEstimate). For a team competition it counts teams, since a team
	// is one entry in the estimate. 0 or absent means not set. The draw never
	// reads it, so it is editable in every status. It needs no load-time
	// migration: no earlier release writes the key, so an older config.md
	// loads as "not set" and estimates exactly as before.
	ExpectedParticipants int `yaml:"expected_participants,omitempty" json:"expectedParticipants,omitempty"`

	// PublicNames is what the public pages (viewer, court boards, overlay,
	// event stream) show for this competition's competitors: "" names
	// (PublicNamesShown), or their numbers with one kind of reveal link at a
	// time: PublicNamesPerson (each competitor's own link reveals their own
	// name, a team's reveals its members' names), PublicNamesCompetition (one
	// link reveals every name in the competition) or PublicNamesHidden (no
	// link; only the signed-in organiser sees names). Organiser screens,
	// exports and the stored data never change. A setting, so ConfigVersion
	// hashes it. Additive: an absent key reads as "", so no migration.
	PublicNames string `yaml:"public_names,omitempty" json:"publicNames,omitempty"`

	// RevealUntil is when this competition's reveal links stop revealing:
	// a local date and time "YYYY-MM-DDTHH:MM" (RevealUntilLayout) read in
	// the server's time zone, or "" for the end of the tournament (one hour
	// after the tournament's Closing time on its last day, or 01:00 the
	// morning after it with no Closing time). RevealOpen judges it on every
	// read, so moving it later makes the same links work again. A setting,
	// so ConfigVersion hashes it.
	RevealUntil string `yaml:"reveal_until,omitempty" json:"revealUntil,omitempty"`

	// RevealSecret is the key the reveal links are derived from
	// (CompetitionRevealKey, CompetitorRevealKey): 32 random bytes as
	// lowercase hex (NewRevealSecret), minted the first time PublicNames
	// moves to a kind with links and kept for the competition's whole life,
	// so switching links off and on again gives back the same links. Never
	// on the wire (`json:"-"`), not in ConfigVersion, and not in the
	// settings PUT's field set, so a PUT keeps it and nothing a client sends
	// can set it.
	RevealSecret string `yaml:"reveal_secret,omitempty" json:"-"`

	// KachinukiEncounterEnchoCleared records that the one-time load repair
	// (upgradeKachinukiEncounterEnchoLocked, legacy_upgrade.go) has cleared the
	// match-level overtime an older release stored on this competition's
	// kachinuki encounters (bc-kheb). The repair runs only while it is false,
	// and sets it once both match files are saved; POST /competitions sets it
	// on a competition created as kachinuki, which has nothing to repair. Server-managed: `json:"-"`
	// keeps it off the wire, and the settings PUT copies onto the stored
	// record, so nothing a client sends can clear it.
	KachinukiEncounterEnchoCleared bool `yaml:"kachinuki_encounter_encho_cleared,omitempty" json:"-"`

	// RoundLineupsConverted records that no lineup of this competition waits
	// on a round: releases up to v2.1.1 let the Lineups page save a lineup for
	// round r, and a team now carries the lineup of its previous match
	// instead, so a team with such a lineup is given a lineup of its own for
	// every match it is seated in, equal to what v2.1.1 showed there
	// (settleRoundLineups, round_lineups.go). The load repair and the writes
	// that seat a team in the draw run only while it is false, and set it as
	// soon as nothing waits: at once for a competition with no team that has
	// such a lineup, and for one that has, when the competition is completed
	// (the round lineups are removed then);
	// POST /competitions sets it on a new competition, which has nothing to
	// convert and no writer left that creates a round lineup. Server-managed:
	// `json:"-"` keeps it off the wire, and the settings PUT copies onto the
	// stored record, so nothing a client sends can clear it.
	RoundLineupsConverted bool `yaml:"round_lineups_converted,omitempty" json:"-"`

	// RoundLineupsGiven records which (team, match) pairs that conversion has
	// settled, while RoundLineupsConverted is false: it maps a team's
	// participant id to the ids of the matches settled for it, each list sorted
	// and without duplicates, so config.md (which people read and edit) shows
	//
	//	round_lineups_given:
	//	    <team id>:
	//	        - r0-m0
	//	        - r1-m0
	//
	// A pair listed here is never given a lineup again, whatever lineups.yaml
	// holds, so a lineup the operator removes from a match ("Use the previous
	// match's lineup") stays removed; a pair seated and not listed is given the
	// lineup v2.1.1 showed there when it has none, and listed either way. The
	// conversion clears it when it sets the marker, and DiscardDraw clears it,
	// because the next draw reuses the match ids and is given its lineups
	// again. Server-managed like the marker: `json:"-"` keeps it off the wire,
	// and the settings PUT copies onto the stored record, so nothing a client
	// sends can change it.
	RoundLineupsGiven map[string][]string `yaml:"round_lineups_given,omitempty" json:"-"`

	// RoundLineupsLegacy records, while RoundLineupsConverted is false, the teams
	// the conversion's FIRST settlement of this competition found to be legacy:
	// the participant ids, sorted, of every team with a lineup for a round r >= 1
	// or with a match lineup, stored under its id, for a match of the draw that
	// seats it (v2.1.1 read a match's own lineup and never carried it to another
	// match, so such a team is shown, at its other matches, what v2.1.1 showed
	// and not what a team now carries). Later settlements read the list, plus any
	// team with a lineup for a later round, so a match lineup saved by this
	// release never makes a team legacy. It is also how a later settlement tells
	// the first one is done: after it a competition is either marked or has a
	// legacy team to wait for, so the list is not empty. The conversion clears it
	// with the marker, and ClearDrawLineups drops from it every team with no lineup
	// for a later round, whose match lineups went with the draw. Server-managed
	// like the marker: `json:"-"` keeps it off the wire, and the settings PUT
	// copies onto the stored record, so nothing a client sends can change it.
	RoundLineupsLegacy []string `yaml:"round_lineups_legacy,omitempty" json:"-"`

	Players []domain.Player `yaml:"-" json:"players"`

	// RosterVersion names the roster Players holds (RosterVersion, the
	// function), on every answer that carries one. A roster PUT sends back
	// the version of the roster it was built from; the server refuses it
	// with 409 roster_changed when the stored roster is no longer that one
	// (SaveRoster). Never stored: it is worked out from the roster.
	RosterVersion string `yaml:"-" json:"rosterVersion,omitempty"`

	// ConfigVersion names the version of this competition's settings (ConfigVersion,
	// the function), on every answer that carries one. A settings PUT sends back
	// the version it was built from; the server refuses it with 409 config_changed
	// when the stored settings are no longer that one. Never stored: it is worked
	// out from the allowlisted settings fields.
	ConfigVersion string `yaml:"-" json:"configVersion,omitempty"`
}

// ParticipantIDsHint returns the LoadParticipantsOpts.HasIDs hint for this
// competition: true when it records UUID-prefixed participants, nil (unset)
// otherwise so the reader's auto-detect still runs -- for competitions
// created before the flag existed AND for the narrow window where a deferred
// HasParticipantIDs flip fails after SaveParticipants succeeded (the file
// has UUIDs but the flag is still false on disk). Only ever true-or-nil: an
// explicit false would suppress auto-detect and misclassify those files.
// One owner for a rule that was hand-derived at every LoadParticipantsOpt
// call site.
func (c *Competition) ParticipantIDsHint() *bool {
	if !c.HasParticipantIDs {
		return nil
	}
	t := true
	return &t
}

// EffectiveWithZekkenName reports whether the participant CSV reader/writer
// must use the 4-column [id, Name, DisplayName, Dojo] layout. It is currently
// identical to WithZekkenName (an engi side, one competitor or a pair chosen
// by EngiSolo, is stored in the Name field, a pair's two names combined, so
// engi does not force the zekken layout); kept as a method
// so any future layout modifier has a single seam.
func (c *Competition) EffectiveWithZekkenName() bool {
	return c.WithZekkenName
}

// EffectiveFormat returns CompFormatKnockout when Format is unset ("") and
// Format unchanged otherwise. Every reader that asks "what format does this
// competition run" must go through this rather than comparing c.Format
// directly, for two reasons that both point the same way:
//
//   - Generation has always treated "" as standalone knockout: runDrawPipeline's
//     generation switch (internal/engine/competition.go) falls to its `default:`
//     case for "", which calls generateKnockout, exactly as it does for the
//     literal "knockout" value. A predicate that reads Format literally and
//     disagrees with that is answering a different question than the one
//     generation already answered.
//   - "" is a legitimate STORED value, not a hand-edited corner case:
//     validateCompetitionFormat (internal/mobileapp/handlers_competition.go)
//     explicitly accepts it, so a real competition can persist it indefinitely.
//
// Introduced to close the gap where IsKnockoutEnabled and isPureKnockout
// (internal/engine/knockout_skeleton.go) compared Format literally and were
// blind to "", while generation was not -- see IsKnockoutEnabled's doc comment.
func (c Competition) EffectiveFormat() string {
	if c.Format == "" {
		return CompFormatKnockout
	}
	return c.Format
}

// IsTeam reports whether c is a team competition: its Kind is "team" or its
// TeamSize is positive. The single spelling of this predicate: it was written
// out at a dozen call sites, since the engine identifies a team competition by
// Kind in some paths and by TeamSize in others (ValidateCompetitionTeamSize
// keeps the two in step for a competition that was created or edited through
// the API, so for one the two readings agree).
func (c *Competition) IsTeam() bool {
	return c != nil && (c.Kind == "team" || c.TeamSize > 0)
}

// CheckInApplies reports whether check-in decides anything for this
// competition in tournament t: its CheckInEnabled setting, except in a
// self-run tournament, which has no check-in (operator ruling 2026-10-13).
// This is the ONE owner of that rule: the draw filter, the Swiss field and the
// schedule estimate ask it, and nothing reads CheckInEnabled to decide
// behaviour. The stored setting is never rewritten.
func (c *Competition) CheckInApplies(t *Tournament) bool {
	return c != nil && c.CheckInEnabled && !t.IsSelfRun()
}

// DrawHiddenIn reports whether the public may NOT see this competition's
// draw now in tournament t: the competition is draw-ready, its draw is
// stored as hidden (DrawHidden), and the tournament is officiated. This is
// the ONE owner of that rule: a started competition is public whatever is stored,
// and a self-run tournament shows its draw as soon as it is made, judged
// here at read time with the stored field left alone. It says nothing of
// who is asking; the organiser's answers never hide the draw.
func (c *Competition) DrawHiddenIn(t *Tournament) bool {
	return c != nil && c.Status == CompStatusDrawReady && c.DrawHidden && !t.IsSelfRun()
}

// IsKachinuki reports whether c is a kachinuki (winner-stays-on) team
// competition. The single spelling of this predicate (mp-gmcg review): before
// this method it was reimplemented inline at 7 call sites across
// internal/engine, internal/mobileapp and internal/state, and two of those
// copies disagreed on the TeamSize threshold (most required >= 2, one
// required only > 0) — a TeamSize == 1 competition with TeamMatchType ==
// kachinuki was "kachinuki" to one caller and not to another. >= 2 is the
// correct threshold: kachinuki is specifically about a bout winner staying on
// to face the LOSING team's next fighter, which is meaningless with a single
// fighter per side.
func (c *Competition) IsKachinuki() bool {
	return c != nil && c.TeamSize >= 2 && c.TeamMatchType == TeamMatchTypeKachinuki
}

// ClearKachinukiEncounterEncho clears a match-level overtime record from one
// of c's encounters when c is kachinuki, and reports whether it cleared one.
// The ONE owner of the rule (operator ruling 2026-09-24, bc-kheb): one bout
// fought on in encho does not put a kachinuki encounter in overtime, so (E)
// lives on that bout's own row (SubMatchResult.Encho, never touched here) and
// the encounter carries none. Called by the engine's kachinuki write
// chokepoint (applyKachinukiMerge), by its decision write before the
// default-win circles are counted (recordDecisionTx), and by the load repair,
// so a write and an old file converge on the same shape. encho points at a MatchResult's or a
// BracketMatch's Encho field, and matchID is that match's id.
//
// A pool representative bout or tie-break bout (IsPoolDaihyosenMatchID,
// IsTiebreakerMatchID) is not an encounter: it is ONE individual bout, whose
// overtime lives at match level because the match is the bout. Its encho is
// never cleared, in a kachinuki competition too (the same exclusion
// NeedsDefaultWinBoutPadding makes for those ids).
func (c *Competition) ClearKachinukiEncounterEncho(matchID string, encho **EnchoMetadata) bool {
	if !c.IsKachinuki() || encho == nil || *encho == nil {
		return false
	}
	if IsPoolSupplementaryMatchID(matchID) {
		return false
	}
	*encho = nil
	return true
}

// TeamBoutRows is the number of numbered bout rows a team match's block has
// on the score sheets, and the ONE owner of that count: 0 for an individual
// competition, TeamSize for a team match, and domain.KachinukiMaxBouts for
// kachinuki. Every workbook asks here, the app's exports and the blank
// template the /create generator draws alike: the Pool Matches and
// Elimination Matches blocks (the 3rd-place block included), their IV/PW
// formula ranges, the results overlay's row mapping, and the Kachinuki
// Detail sheet's empty rows for hand entry.
func (c *Competition) TeamBoutRows() int {
	switch {
	case c == nil || c.TeamSize <= 0:
		return 0
	case c.IsKachinuki():
		return domain.KachinukiMaxBouts(c.TeamSize)
	default:
		return c.TeamSize
	}
}

// MinMatchDurationSeconds / MaxMatchDurationSeconds bound a per-match clock to
// a plausible range: 1:00 to 60:00. Match duration drives auto-scheduling for
// the whole event, so a fat-fingered 0:03 would collapse the day's timetable.
// They live here rather than in the HTTP layer because the legacy-duration
// migration below clamps into the same band, which is what lets every other
// layer assume a stored duration is always in range. Mirrored client-side by
// MIN_DURATION_SECONDS / MAX_DURATION_SECONDS in web-mobile/js/duration.jsx.
const (
	MinMatchDurationSeconds = 60      // 1:00
	MaxMatchDurationSeconds = 60 * 60 // 3600 (60:00)
)

// ClampMatchSeconds pins a positive duration into the shiai band. Zero (unset,
// "use the scheduler default") passes through untouched.
func ClampMatchSeconds(seconds int) int {
	switch {
	case seconds <= 0:
		return 0
	case seconds < MinMatchDurationSeconds:
		return MinMatchDurationSeconds
	case seconds > MaxMatchDurationSeconds:
		return MaxMatchDurationSeconds
	default:
		return seconds
	}
}

// ApplyCompetitionDefaults migrates a competition off the retired whole-minute
// duration fields, and the retired pre-rename knockout seconds key, onto the
// canonical seconds fields. Idempotent; safe to call repeatedly. Called from
// parseCompetitionFile, so every read is migrated.
//
// FR-054, NFR-025, R9: config.md files predating per-phase durations carry only
// `match_duration`, and their schedule estimates MUST be preserved rather than
// silently reset to the default.
//
// The migrated value is clamped into the band. That clamp is load-bearing well
// beyond this function: because no stored duration can be out of band, nothing
// downstream needs to special-case one. An earlier design instead grandfathered
// out-of-band legacy values, which forced the API to compare against the
// previous value on every write and left the settings form able to wedge itself
// on a value it could display but not re-submit.
//
// In practice the clamp almost never fires. The retired fields are whole
// MINUTES, so the smallest value they can express (1) already sits exactly on
// the 60s floor, and the 60:00 ceiling is far above any real match. Only an
// absurd stored value (say 90 minutes) is pinned, and pinning it is preferred
// over both dropping it (a silent reset to 3:00) and keeping it (a value the UI
// can display but not re-submit).
func ApplyCompetitionDefaults(c *Competition) {
	if c == nil {
		return
	}
	if c.PoolMatchDurationSeconds == 0 {
		if m := firstPositive(c.PoolMatchDuration, c.MatchDuration); m > 0 {
			c.PoolMatchDurationSeconds = ClampMatchSeconds(m * 60)
		}
	}
	if c.KnockoutMatchDurationSeconds == 0 {
		// The retired SECONDS key beats the whole-minute fields: it is the
		// precise value an operator configured (e.g. 150 = 2m30s), whereas
		// the whole-minute path can only reconstruct a rounded multiple of 60.
		// A config.md carrying both must not let the coarser value win.
		if c.KnockoutMatchDurationSecondsLegacy > 0 {
			c.KnockoutMatchDurationSeconds = ClampMatchSeconds(c.KnockoutMatchDurationSecondsLegacy)
		} else if m := firstPositive(c.KnockoutMatchDuration, c.MatchDuration); m > 0 {
			c.KnockoutMatchDurationSeconds = ClampMatchSeconds(m * 60)
		}
	}
	// Drop the retired fields so `omitempty` removes them from the next save
	// and the on-disk file converges on the seconds-only schema.
	c.PoolMatchDuration = 0
	c.KnockoutMatchDuration = 0
	c.KnockoutMatchDurationSecondsLegacy = 0
	c.MatchDuration = 0
}

// normalizeStoredDurations is the STORE-BOUNDARY duration normalization: it
// migrates the retired fields and then pins the canonical seconds into the band
// unconditionally, including a value that was already populated rather than
// derived from a legacy field.
//
// This is what actually makes "no stored duration is out of band" true, and it
// is deliberately NOT part of ApplyCompetitionDefaults. Handlers call that on an
// inbound request body, and POST does so BEFORE validateCompetitionDurations
// runs; clamping there would silently rewrite an out-of-band value the API is
// supposed to reject with 400, turning a refusal into a quiet mutation. Refusing
// what a client sends and pinning what is already on disk are different jobs, so
// they get different functions:
//
//   - inbound (handlers)  -> validateCompetitionDurations: reject, never clamp
//   - stored (this file)  -> normalizeStoredDurations: clamp, never reject
//
// Without the unconditional clamp, a hand-edited config.md carrying
// `pool_match_duration_seconds: 99999` would load as-is, and every subsequent
// settings save (a rename, a court change) would fail the flat band check with
// 400: the competition would become uneditable. That is the same failure the
// grandfathering design was introduced and then deleted to avoid, arriving
// through a different door.
func normalizeStoredDurations(c *Competition) {
	if c == nil {
		return
	}
	ApplyCompetitionDefaults(c)
	c.PoolMatchDurationSeconds = ClampMatchSeconds(c.PoolMatchDurationSeconds)
	c.KnockoutMatchDurationSeconds = ClampMatchSeconds(c.KnockoutMatchDurationSeconds)
}

// firstPositive returns the first value greater than zero, or 0.
func firstPositive(vals ...int) int {
	for _, v := range vals {
		if v > 0 {
			return v
		}
	}
	return 0
}

// IsKnockoutEnabled reports whether this competition runs a knockout phase.
// League and pure-pools formats do not; mixed and knockout do. An unset
// Format ("") counts as knockout, via EffectiveFormat -- generation has
// always treated it that way, so this predicate must agree.
//
// FR-050, FR-051: when Format == "league", the UI must hide knockout-bracket
// affordances and present pool standings as final.
func (c Competition) IsKnockoutEnabled() bool {
	switch c.EffectiveFormat() {
	case CompFormatKnockout, CompFormatMixed:
		return true
	default:
		return false
	}
}

// EffectiveTwoThirdPlaces reports whether c awards a joint (shared) 3rd place
// rather than deciding a single 3rd with a bronze/decider match, for ANY
// format (bc-3rdp). This is the ONE named rule the whole codebase asks that
// question through. Resolution order:
//
//  1. TwoThirdPlaces != nil  -> *TwoThirdPlaces: the operator's explicit
//     choice, via the unified "Award two joint 3rd places" control.
//  2. EffectiveFormat() is league -> LeagueTwoThirdPlaces: the legacy
//     league-only field (see its own doc comment; it is read-only here,
//     never written).
//  3. otherwise -> !Naginata: the knockout side's ORIGINAL encoding
//     (RequiresSingleThirdPlace used to just return c.Naginata).
//
// The format-dependent fallback is not elegance, it is correctness: it
// reproduces TODAY's behaviour EXACTLY, on both sides, for every competition
// record written before this field existed -- a stored knockout with no
// TwoThirdPlaces value keeps resolving through Naginata precisely as it
// always did, and a stored league keeps resolving through LeagueTwoThirdPlaces
// precisely as it always did. A record with TwoThirdPlaces set skips both
// legacy branches regardless of format.
func (c Competition) EffectiveTwoThirdPlaces() bool {
	if c.TwoThirdPlaces != nil {
		return *c.TwoThirdPlaces
	}
	if c.EffectiveFormat() == CompFormatLeague {
		return c.LeagueTwoThirdPlaces
	}
	return !c.Naginata
}

// RequiresSingleThirdPlace reports whether this competition's knockout stage
// must decide a SINGLE 3rd place, via a bronze/decider match, rather than
// kendo's standard convention of awarding JOINT 3rd to both beaten
// semi-finalists with no decider played at all. The sole caller is
// buildBracketFromDraw (internal/engine/bracket.go), gating
// helper.NeedsBronzeBlock.
//
// It is the exact negation of EffectiveTwoThirdPlaces: a joint 3rd being
// awarded is precisely a single 3rd NOT being required. Before bc-3rdp this
// method just returned c.Naginata (naginata was the only knockout-side
// encoding of the rule); EffectiveTwoThirdPlaces's fallback chain reproduces
// that exact behaviour for every record that predates the unified field, so
// this remains a rename for existing data, not a behaviour change.
func (c Competition) RequiresSingleThirdPlace() bool {
	return !c.EffectiveTwoThirdPlaces()
}

// EffectivePoolWinners returns the number of finishers each pool promotes to the
// knockout, defaulting to 2 when unset (<=0). Single source of truth for the
// qualifier count so the draw-time validation (pools.go), preview-bracket build
// (bracket.go), incremental seeding (knockout.go), and schedule estimation
// (estimate_schedule.go) cannot drift from one another.
func (c Competition) EffectivePoolWinners() int {
	if c.PoolWinners > 0 {
		return c.PoolWinners
	}
	return 2
}

// EffectiveNumberPrefix returns NumberPrefix trimmed of surrounding
// whitespace, the ONE fold every reader of the field compares/composes
// under (PR #416 finding 2): a stored prefix is always assigned already
// trimmed, but a boundary that only trims on WRITE leaves every reader
// exposed to a record written before that boundary existed, or edited by
// hand. Readers route through this rather than comp.NumberPrefix directly.
func (c Competition) EffectiveNumberPrefix() string {
	return strings.TrimSpace(c.NumberPrefix)
}

// Competition.ExtraQualifiers values (bc-qual). Only meaningful under
// minimum-players-per-pool sizing (PoolSizeMode != "max"); see
// ValidateExtraQualifiers.
const (
	// ExtraQualifiersNone is the default / standard mode: every pool sends
	// EffectivePoolWinners() qualifiers to the knockout; unfilled bracket
	// slots become byes. Today's behaviour, unchanged.
	ExtraQualifiersNone = ""

	// ExtraQualifiersLargerPools ("Oversized pools send one extra"): pools
	// are cut exactly as in standard mode, but a pool that is OVERSIZED
	// sends EffectivePoolWinners()+1 qualifiers. See QualifiersForPool for
	// the oversized test this layer uses. Crossing/placement of the extra
	// qualifier is a draw-time (helper/engine) concern, not modeled here.
	// ValidateExtraQualifiers additionally requires EffectivePoolWinners()
	// to be 1 or 2, the layouts the draw has.
	ExtraQualifiersLargerPools = "larger-pools"

	// ExtraQualifiersFillBracket ("Fit the knockout exactly", bc-qual LP-4):
	// a different pool-formation objective (helper.FillBracketPoolCount)
	// plus drafted second qualifiers from the seeded pools in seed order,
	// with oversized pools as the fallback for a roster without enough seeds
	// (helper.SelectFillBracketDrafts -- WKC's own rule, decoded from its
	// sheets' footnotes), so the qualifiers exactly fill a
	// power-of-two knockout bracket, with a bye or two at the few small sizes
	// no pool count can fill (helper.BuildKnockoutDrawFillBracket). At two
	// winners per pool every pool sends its 1st and 2nd and the drafts are 3rds.
	// Same gate as ExtraQualifiersLargerPools above (minimum-players-per-pool
	// sizing, 1 or 2 winners per pool).
	ExtraQualifiersFillBracket = "fill-bracket"
)

// ValidateExtraQualifiers reports whether value is an acceptable
// Competition.ExtraQualifiers setting given the competition's PoolSizeMode
// and its pool-winners count.
//
//   - "" (ExtraQualifiersNone) is always valid, regardless of PoolSizeMode or
//     poolWinners.
//   - ExtraQualifiersLargerPools and ExtraQualifiersFillBracket both require
//     minimum-players-per-pool sizing: poolSizeMode must not be "max"
//     (empty or any value other than "max" is minimum mode, mirroring the
//     `isMax := PoolSizeMode == "max"` check used throughout
//     internal/helper and internal/engine). Both ALSO require one or two
//     winners per pool, the layouts helper.DrawPoolKnockout has: at one the
//     extra finisher is a 2nd, at two a 3rd (operator ruling 2026-12-16; three
//     or more stays refused). Refusing here, in the one function every layer
//     (state, engine, CLI) calls, means no caller has to find out from a
//     builder that draws nothing.
//   - Any other value is unknown and rejected.
//
// poolWinners should be the competition's EFFECTIVE pool-winners count (i.e.
// Competition.EffectivePoolWinners(), which coerces an unset/<=0 PoolWinners
// to the default of 2) -- callers that have not yet resolved a default
// should pass that, not the raw possibly-zero field, or an unset PoolWinners
// would read as poolWinners=0 and pass this check without having been judged.
//
// This is a pure function over the three relevant scalar fields, matching
// the style of ValidateTeamMatchType/ValidateCompetitionTeamSize above: it
// does not read or mutate a Competition, so handlers can validate a proposed
// value before it is merged into a stored record.
func ValidateExtraQualifiers(value, poolSizeMode string, poolWinners int) error {
	switch value {
	case ExtraQualifiersNone:
		return nil
	case ExtraQualifiersLargerPools, ExtraQualifiersFillBracket:
		if poolSizeMode == "max" {
			return errors.New("a minimum number of players per pool is needed for Oversized send +1 and Fit the knockout: set the pool size to a minimum, or choose Standard")
		}
		if poolWinners > helper.MostExtraQualifierWinners {
			return fmt.Errorf("%d winners per pool is too many for Oversized send +1 and Fit the knockout, which take 1 or %d: lower the winners per pool, or choose Standard", poolWinners, helper.MostExtraQualifierWinners)
		}
		return nil
	default:
		return fmt.Errorf("unknown extraQualifiers %q (expected %q, %q, or %q)",
			value, ExtraQualifiersNone, ExtraQualifiersLargerPools, ExtraQualifiersFillBracket)
	}
}

// ValidatePoolWinners refuses a stated poolWinners that no pool of a mixed
// competition can hold: poolSize under max sizing, one more under min sizing,
// whose remainder can add a seat. It is the save-time twin of the draw's own
// bound (helper.BuildPoolPhaseTreeAwareWithMode), so the operator hears it at
// the field rather than from the estimate or the draw. An unset value (<= 0)
// is not judged: it runs as the default, and a body that omits it has always
// been accepted.
func (c Competition) ValidatePoolWinners() error {
	if c.Format != CompFormatMixed || c.PoolWinners <= 0 || c.PoolSize <= 0 {
		return nil
	}
	most := c.PoolSize
	if c.PoolSizeMode != "max" {
		most++
	}
	if c.PoolWinners > most {
		return fmt.Errorf("poolWinners must be at most %d for pools of %d (got %d)", most, c.PoolSize, c.PoolWinners)
	}
	return nil
}

// QualifiersForPool returns the number of finishers pool promotes to the
// knockout stage, extending EffectivePoolWinners() per c.ExtraQualifiers:
//
//   - ExtraQualifiersNone (default): always EffectivePoolWinners().
//   - ExtraQualifiersLargerPools: EffectivePoolWinners()+1 when pool is
//     OVERSIZED, else EffectivePoolWinners().
//
// ExtraQualifiersFillBracket (bc-qual LP-4) is deliberately NOT handled
// here: whether a pool's 2nd (its 3rd at two winners per pool) is drafted is not a per-pool-independent
// decision. Drafts go to the SEEDED pools in seed order -- a drafted pool
// need not be oversized at all -- with oversized pools as the fallback,
// and the scan stops once D = NextPow2(numPools)-numPools drafts are
// chosen, so the answer for one pool depends on every other pool's seeds
// and on the running count; no per-pool test this method's single-pool
// signature could express exists. Callers building a fill-bracket draw use
// helper.DrawPoolKnockout (over the WHOLE pool set) instead of this method.
//
// The oversized test AT THIS LAYER is by participant count alone:
// len(pool.Players) > c.PoolSize, where c.PoolSize is the competition's
// minimum pool size under minimum-players-per-pool sizing. This is a
// simpler proxy than the draw engine's eventual D1 metric (oversized = the
// pool's qualifier would play more pool matches than the lightest pool's;
// bc-qual plan LP-3) — state only holds the roster (pools.csv, via
// Store.LoadPools), not match schedules, so match-count-based oversizing is
// out of reach here. Callers that need the D1 metric compute it themselves
// (e.g. from LoadPoolMatches) rather than relying on this helper for that.
//
// pool is a helper.Pool exactly as returned by Store.LoadPools /
// LoadPoolsLocked, so a caller iterating a loaded []helper.Pool can pass
// each element straight through without reshaping — the least-surprising
// signature given what this package already holds pool data as.
//
// Does not itself check PoolSizeMode or re-validate ExtraQualifiers; callers
// are expected to have gone through ValidateExtraQualifiers first (draw-time
// code only reaches ExtraQualifiersLargerPools on an already-validated
// Competition, since minimum-mode is a precondition of the value existing
// at all).
func (c Competition) QualifiersForPool(pool helper.Pool) int {
	base := c.EffectivePoolWinners()
	if c.ExtraQualifiers != ExtraQualifiersLargerPools {
		return base
	}
	// helper.QualifiersForOversizedPool (bc-drwx item 13) owns the
	// "oversized pool sends one extra qualifier" rule itself, shared with
	// extraQualifierOverridesFromSizes (internal/helper/
	// pool_distribution_tree_aware.go), which used to be a second,
	// independent implementation of the identical arithmetic. PoolSize <= 0
	// means there is no minimum to be over -- without a baseline the
	// oversized test would mark EVERY pool oversized, so
	// QualifiersForOversizedPool degrades to the uniform count instead.
	// Unreachable for a started competition (the engine rejects starting
	// with an unset PoolSize) but cheap to make safe against drifted or
	// hand-edited config.md data.
	return helper.QualifiersForOversizedPool(len(pool.Players), c.PoolSize, base)
}

// MatchWinnerRanksNeeded returns the highest per-pool qualifier rank the
// Excel renderer's matchWinners lookup map (helper.PrintPoolMatches'
// numWinners parameter) must cover for c, so an oversized pool's crossed
// EXTRA qualifier (bc-qual, ExtraQualifiersLargerPools) or a drafted one
// (bc-qual LP-4, ExtraQualifiersFillBracket) gets a live CONCATENATE formula
// link to the pool's actual result instead of the literal placeholder text
// "Pool X-2nd" frozen forever on the printed sheet.
//
// helper.PrintPoolMatches (excel.go) only registers a
// matchWinners["<pool>-<ordinal>"] entry for ranks 1..numWinners, PER POOL,
// regardless of that pool's own size -- the loop is bounded by numWinners,
// not by whether the pool actually sends that many qualifiers. QualifiersForPool
// (above) computes the PER-POOL count for the draw itself, but the Excel
// renderer needs one GLOBAL numWinners bound covering every pool at once
// (helper.PrintPoolMatches takes a single int, not a per-pool map), so this
// is deliberately NOT "QualifiersForPool for the worst pool" -- it is
// EffectivePoolWinners()+1 whenever ExtraQualifiers is
// ExtraQualifiersLargerPools OR ExtraQualifiersFillBracket, unconditionally:
// helper.DrawPoolKnockout gives every pool AT MOST one extra beyond the uniform
// count, so +1 always covers the worst case (fill-bracket's ANY pool could in
// principle be the one drafted, so the bound cannot be narrower than "every
// pool might need one entry more"), and registering an unused rank+1 entry
// for a pool that isn't actually oversized/drafted is harmless: nothing
// ever looks it up (no leaf label references it), and printSinglePool's
// ranking table already lists every player regardless of numWinners.
//
// Standard mode (ExtraQualifiersNone) returns EffectivePoolWinners()
// unchanged: this method exists so the CLI (cmd/create-pools.go, via its own
// mirrored logic since it has no state.Competition) and both Excel export
// paths (internal/engine/export.go, internal/export/builder.go) compute the
// SAME numWinners for a given competition, rather than three call sites
// separately reasoning about the +1.
func (c Competition) MatchWinnerRanksNeeded() int {
	base := c.EffectivePoolWinners()
	if c.ExtraQualifiers == ExtraQualifiersLargerPools || c.ExtraQualifiers == ExtraQualifiersFillBracket {
		return base + 1
	}
	return base
}

type CompetitionStatus string

const (
	CompStatusSetup     CompetitionStatus = "setup"
	CompStatusDrawReady CompetitionStatus = "draw-ready"
	CompStatusPools     CompetitionStatus = "pools"
	CompStatusKnockout  CompetitionStatus = "knockout"
	CompStatusComplete  CompetitionStatus = "completed"
	CompStatusInvalid   CompetitionStatus = "invalid"
)

// CanStart reports whether StartCompetition accepts a competition in status:
// setup (and the legacy empty status) take the one-click draw-then-run path,
// draw-ready only flips status over an already-generated draw. It is the ONE
// statement of that precondition: engine.StartCompetition gates on it, and so
// does the mobileapp start handler's pre-flight (ensureNumberPrefix), which
// must act on exactly the statuses the engine will then accept and on no
// other.
//
// Lives here rather than in internal/engine because internal/state sits
// BELOW internal/engine in the layering (state persists, engine drives), and
// a squad write (Store.ClearTeamMemberName) needs this same precondition to
// refuse clearing a member's name once the competition has started -- a
// state-package function cannot import engine without an upward/circular
// dependency.
func CanStart(status CompetitionStatus) bool {
	return status == CompStatusDrawReady || CanGenerateDraw(status)
}

// CanGenerateDraw reports whether GenerateDraw accepts a competition in
// status: only setup (and the legacy empty status). Shared with the mobileapp
// generate-draw pre-flight for the same reason as CanStart.
func CanGenerateDraw(status CompetitionStatus) bool {
	return status == CompStatusSetup || status == ""
}

// AcceptsPoolRankOverride reports whether a competition's pool order may be
// set by hand (a chusen, recorded as a pool-rank override): in its pools
// stage; for a pools + knockout competition, after the knockout has started
// as well; and for a league, once it has finished too. A pool result
// corrected after the knockout started can leave a qualifying tie that the
// daihyosen cannot settle, and a chusen recorded by mistake has to stay
// fixable (operator ruling: "Everything should be able to be fixed, in case
// of a wrong entry"); what the new order does to the knockout is answered by
// engine.OverridePoolRanks' requalification. A finished league's lots are
// corrected in place: the new order moves its table and
// podium at once and the league stays finished, since no match was written
// and nothing is left to play. The one statement of this rule, shared by the
// override-rank door and engine.ChusenStatus, so the chusen panel is never
// offered a tie the door would refuse.
func (c Competition) AcceptsPoolRankOverride() bool {
	switch c.Status {
	case CompStatusPools:
		return true
	case CompStatusKnockout:
		return c.Format == CompFormatMixed
	case CompStatusComplete:
		return c.Format == CompFormatLeague
	}
	return false
}

type MatchStatus string

const (
	MatchStatusScheduled MatchStatus = "scheduled"
	MatchStatusRunning   MatchStatus = "running"
	MatchStatusCompleted MatchStatus = "completed"
)

// Competition.Format values.
const (
	CompFormatKnockout = "knockout"
	CompFormatMixed    = "mixed"  // FR-050
	CompFormatLeague   = "league" // FR-050
	CompFormatSwiss    = "swiss"  // FR-050, FR-050a (US13)
)

// TeamMatchType selects the team-match format. FR-044.
//
//   - TeamMatchTypeFixed: every N×1 bout is scheduled up-front by
//     position (Senpo×Senpo, Jiho×Jiho, …). This is the historical
//     default and the empty value resolves to it for backward compat.
//   - TeamMatchTypeKachinuki: only the first bout is scheduled. After
//     each bout, the winner stays on and faces the next un-retired
//     player from the losing side; on a hikiwake both retire. The team
//     match ends when one side has no remaining un-retired players.
//     See engine/kachinuki.go.
type TeamMatchType string

const (
	TeamMatchTypeFixed     TeamMatchType = "fixed"
	TeamMatchTypeKachinuki TeamMatchType = "kachinuki"
)

// ValidateTeamMatchType returns nil when the value is acceptable on the
// given Competition (empty == fixed default, kachinuki requires
// TeamSize >= 2). FR-044.
func ValidateTeamMatchType(t TeamMatchType, teamSize int) error {
	switch t {
	case "", TeamMatchTypeFixed:
		return nil
	case TeamMatchTypeKachinuki:
		if teamSize < 2 {
			return fmt.Errorf("kachinuki requires teamSize >= 2")
		}
		return nil
	default:
		return fmt.Errorf("unknown teamMatchType %q (expected %q or %q)",
			t, TeamMatchTypeFixed, TeamMatchTypeKachinuki)
	}
}

// MaxTeamSize is a defensive upper bound on a team size (members per team).
// It is NOT a domain rule (team sizes are unregulated; standard kendo teams
// are 3/5/7, and 12 is about the largest seen), but an unbounded value
// overflows the bout math (`worst = 2n-1`, `bouts * clock`) and sizes
// per-team allocations. 30 is a guard well past any real team (operator
// ruling 2026-11-07). engine.MaxTeamSize is this constant.
const MaxTeamSize = 30

// ValidateCompetitionTeamSize rejects invalid teamSize values. Engine code
// uses both TeamSize > 0 and Kind == "team" in different paths; an inconsistent
// pair (e.g. kind="individual" with teamSize=3) causes misclassification:
//   - negative values are always invalid
//   - teamSize == 1 is always invalid (would flag as team via TeamSize > 0)
//   - non-team kinds require teamSize == 0
//   - kind == "team" requires teamSize >= 2
//   - teamSize above MaxTeamSize is invalid (ValidateTeamSizeCap)
//
// It is ValidateTeamSizeCap then ValidateTeamSizeShape, for a new record (the
// create, its draft estimate and the import). The settings PUT runs the two
// apart: the shape on every save, the cap only on a save that changes the team
// size or kind, so a record stored past the cap before it existed stays
// editable for its other settings.
func ValidateCompetitionTeamSize(kind string, teamSize int) error {
	if err := ValidateTeamSizeCap(teamSize); err != nil {
		return err
	}
	return ValidateTeamSizeShape(kind, teamSize)
}

// ValidateTeamSizeCap rejects a teamSize above MaxTeamSize.
func ValidateTeamSizeCap(teamSize int) error {
	if teamSize > MaxTeamSize {
		return fmt.Errorf("teamSize must be at most %d (got %d)", MaxTeamSize, teamSize)
	}
	return nil
}

// ValidateTeamSizeShape is ValidateCompetitionTeamSize without the cap: the
// sign, the size 1, and the kind/teamSize pairing.
func ValidateTeamSizeShape(kind string, teamSize int) error {
	if teamSize < 0 {
		return fmt.Errorf("teamSize must be non-negative")
	}
	if teamSize == 1 {
		return fmt.Errorf("teamSize 1 is invalid: use 0 for individual competitions or >= 2 for teams")
	}
	if kind != "team" && teamSize > 0 {
		return fmt.Errorf("non-team competitions require teamSize == 0 (got %d)", teamSize)
	}
	if kind == "team" && teamSize < 2 {
		return fmt.Errorf("team competitions require teamSize >= 2")
	}
	return nil
}

// ValidateCompetitionKind rejects a Kind outside the set the server
// recognises. Engine code identifies a team competition by Kind == "team"
// in some paths and TeamSize > 0 in others (ValidateCompetitionTeamSize's
// doc comment above names the same split); nothing checked Kind against a
// set of legal values anywhere, so an unrecognised kind such as "banana"
// silently fell through every one of those checks and ran as an
// individual competition with no error at any layer.
//
// "" is a first-class member of the set, not merely tolerated: an
// omitted `kind:` key in an import manifest (handlers_import.go,
// ImportManifestComp.Kind has no required tag) decodes to "", and
// state.Competition's Go zero value stores the same "", so both the
// legacy import path and any hand-seeded record depend on "" meaning
// individual.
func ValidateCompetitionKind(kind string) error {
	switch kind {
	case "", "individual", "team":
		return nil
	default:
		return fmt.Errorf("unknown kind %q (expected \"individual\" or \"team\")", kind)
	}
}

// ValidatePoolSizeMode rejects a PoolSizeMode outside the set the server
// recognises. Every reader asks only `PoolSizeMode == "max"`, so before this
// check any other value ("maxx", "MAX") was silently run as minimum sizing
// (operator decision 2026-11-08: refuse it instead).
//
// "" is a member of the set, as it is for ValidateCompetitionKind: an
// omitted value means minimum sizing on create and the draft estimate, and
// the import defaults it to "max" before validating.
func ValidatePoolSizeMode(mode string) error {
	switch mode {
	case "", "max", "min":
		return nil
	default:
		return fmt.Errorf("unknown poolSizeMode %q (expected \"max\" or \"min\")", mode)
	}
}

// DecisionDraw is the canonical value for a tied (hikiwake) match.
const DecisionDraw = "hikiwake"

// DaihyosenSubPosition is the sentinel Position value marking a
// SubMatchResult as the daihyosen (representative bout) rather than a
// numbered roster bout (real bouts are numbered from 1 in BOTH formats: the
// team editor sends idx+1, quick-score counts up from 1, and kachinuki
// appends LastBout.Position+1). It is negative so it never collides with a
// real bout index. Use this constant instead of a bare -1.
//
// An earlier revision of this comment claimed fixed-format was 0-based. It
// is not, and no writer has ever emitted a 0: the Excel export places a bout
// at subStartExcelRow+(Position-1), so a real 0 would land one row ABOVE the
// sub-match grid and the first bout of every fixed-order team match would be
// missing from the sheet.
const DaihyosenSubPosition = -1

// DaihyosenSubIndex returns the index of the representative-bout row in subs,
// the first row at DaihyosenSubPosition, or -1 when there is none. It is the
// one answer to "which row is the representative bout": an encounter holds
// one, and where a hand-edited or legacy file holds two, it is the first.
func DaihyosenSubIndex(subs []SubMatchResult) int {
	for i := range subs {
		if subs[i].Position == DaihyosenSubPosition {
			return i
		}
	}
	return -1
}

// IsDraw reports whether a match decision string represents a draw.
func IsDraw(decision string) bool {
	return domain.IsDrawDecisionStr(decision)
}

type SubMatchResult struct {
	Position int      `json:"position"`
	SideA    string   `json:"sideA"`
	SideB    string   `json:"sideB"`
	IpponsA  []string `json:"ipponsA"`
	IpponsB  []string `json:"ipponsB"`
	HansokuA int      `json:"hansokuA"`
	HansokuB int      `json:"hansokuB"`
	Winner   string   `json:"winner"`
	Decision string   `json:"decision"`
	// DecidedByHantei is a LEGACY READ-ONLY channel. The verdict is recorded
	// as domain.HanteiMark in the WINNER's ippon slice (the mark IS the
	// record; see legacy_hantei.go for the ruling and the conversion). This
	// field exists so files and queued payloads written before that ruling
	// still read: normalizeLegacyHantei folds it into the mark at every read
	// boundary. Writers must never set it. The old tri-state maps onto the
	// unified shape: true → the mark; explicit false → no mark; nil → the
	// ippons say whatever they say, and a writer that omits the ippons has
	// said nothing about the verdict either (the verdict travels WITH the
	// scoreline it rests on, so verdict-silence and scoreline-silence are
	// the same thing — which is what lets the preserve machinery treat them
	// uniformly).
	DecidedByHantei *bool          `json:"decidedByHantei,omitempty" yaml:"decided_by_hantei,omitempty"`
	Encho           *EnchoMetadata `json:"encho,omitempty"           yaml:"encho,omitempty"`
	// SideAMemberID/SideBMemberID/WinnerMemberID carry the squad MEMBER id
	// (domain.TeamMember.ID, bc-tmid pass 2) for each side and the winner
	// of this bout, mirroring MatchResult's SideAID/SideBID/WinnerID triple
	// for the TEAM participants one level up. SideA/SideB/Winner above stay
	// bare fighter NAMES, written and read exactly as before; these three
	// fields are the id half, added BESIDE them. A record that carries an
	// id field is resolved BY ID ONLY (operator ruling bc-pnum): kachinuki
	// retirement (engine.RetiredPlayersFromBoutLog / IsMemberRetired) keys
	// on the member id whenever a fighter's slot carries one, falling back
	// to the NAME only for a row a repair has not yet reached -- which is
	// what closes the rename defect this pass exists for (renaming a
	// member mid-match no longer re-queues someone who already fought and
	// lost, because the id, unlike the name, does not change under them).
	// omitempty keeps a file written before these fields existed, and every
	// reader of one, fully compatible; a legacy row is repaired on load
	// (state.upgradePoolMatchSideIDsLocked / upgradeBracketSideIDsLocked,
	// extended in the same pass that already resolves the match-level
	// triple) against the two teams' own squads.
	//
	// WinnerMemberID HAS TWO PRODUCERS AND YOU SHOULD KNOW WHICH ONE FILLED
	// A GIVEN ROW. The score editor stamps it from the SIDE the operator
	// picked, so it is a record of who they said won. ResolveMemberWinnerID
	// derives it from the row's NAMES for a row that arrived without one,
	// and deliberately refuses when both sides hold the same name.
	//
	// That refusal is why the editor has to be the producer. A derived
	// value is present exactly where the names already agree, and absent
	// exactly where an id would have settled the question, so a consumer
	// reading a derived-only value can never change an outcome. A change
	// that read it "to fix same-name attribution" was written, gated green,
	// and reverted for precisely that reason (bc-pnum) before the editor
	// began stamping it.
	//
	// Consumers read it through domain.SubBoutAttribution /
	// AttributeWinnerSide rather than by hand; grep WinnerMemberID for the
	// current set, because naming them here is what makes a comment rot.
	// A row where two opposing fighters share a display name and no id was
	// ever recorded counts for NEITHER side: see state.SubBoutWinnerSide
	// for why refusing beats the aka-first coin flip it replaced.
	SideAMemberID  string `json:"sideAMemberId,omitempty" yaml:"side_a_member_id,omitempty"`
	SideBMemberID  string `json:"sideBMemberId,omitempty" yaml:"side_b_member_id,omitempty"`
	WinnerMemberID string `json:"winnerMemberId,omitempty" yaml:"winner_member_id,omitempty"`
	// Recorded marks a kachinuki bout the operator closed with Record bout
	// (operator decision 2026-10-11, bc-kfnl). Only the server writes it:
	// engine.advanceKachinukiOnce sets it on the bout Record bout closes, in the
	// same locked write as the next pairing (or alone, when no pairing is
	// appended). It is its own merge group, GroupRecorded (match_groups.go), a
	// server group no client write names: the merge copies the stored marks over
	// whatever a client's rows say, takes one off when a write raises that bout's
	// encho (the bout being fought again), and RemoveTrailingKachinukiBout takes
	// it off the bout whose appended pairing it removes; each stamps the group,
	// never the bout's. It tells a recorded bout from the one being fought, which the
	// row's result cannot: the running autosave writes a winner at a one-point
	// lead and a hikiwake at 1-1. engine.KachinukiRoster reads the last numbered
	// bout's result only when it is set. omitempty: absent on every row written
	// before it, which reads as not recorded, so old data needs no migration.
	Recorded bool `json:"recorded,omitempty" yaml:"recorded,omitempty"`
	// MarkIDs names each mark of the bout, as MatchResult.MarkIDs does for a
	// match (bc-evts). Derived by the replay; not part of the bout's group
	// value.
	MarkIDs *MarkIDs `json:"markIds,omitempty" yaml:"mark_ids,omitempty"`
}

// HanteiDecided reports whether a hantei verdict stands on this sub-bout:
// the judges'-decision mark is present in an ippon slice. Validation pins
// the mark to the winner's side, at most once.
func (s *SubMatchResult) HanteiDecided() bool {
	return domain.ContainsHantei(s.IpponsA) || domain.ContainsHantei(s.IpponsB)
}

// HasResult reports whether this bout carries a result: a winner, a decision
// (a Tie is "hikiwake", a default win "fusensho"), a struck point or the
// hantei mark on either side, a foul, or an overtime. A row with none of
// those was never fought. It is the Go twin of subBoutHasBeenPlayed
// (web-mobile/js/admin_scoring_team_bouts.jsx), and the finish gate for a team
// match (every bout is fought, operator ruling 2026-09-24) asks it of each
// numbered bout. Placeholder and empty cells are not points, the same rule
// CountScoringIppons applies everywhere else, so a row of unfilled slots
// reads as unfought exactly as it does in the editor.
func (s *SubMatchResult) HasResult() bool {
	return s.Winner != "" || s.Decision != "" ||
		domain.CountScoringIppons(s.IpponsA) > 0 || domain.CountScoringIppons(s.IpponsB) > 0 ||
		s.HanteiDecided() ||
		s.HansokuA > 0 || s.HansokuB > 0 ||
		s.Encho.On()
}

// Attribution reads this row's six identity fields into the shape every
// "which side won" owner takes (domain.AttributeWinnerSide, and
// domain.SubBoutAttribution for the sub-bout rule). It exists so that no
// caller hand-builds the literal: all six fields are the same type, and the
// struct is what stops a transposed pair from silently marking the wrong
// competitor.
func (s *SubMatchResult) Attribution() domain.WinnerAttribution {
	return domain.WinnerAttribution{
		Winner: s.Winner, SideA: s.SideA, SideB: s.SideB,
		WinnerID: s.WinnerMemberID, SideAID: s.SideAMemberID, SideBID: s.SideBMemberID,
	}
}

// MissingMemberID reports whether s has a side or winner NAMED but not
// member-id-stamped: SideA/SideB non-empty with SideAMemberID/
// SideBMemberID empty, or Winner non-empty with WinnerMemberID empty. The
// sub-bout twin of MatchResult.MissingSideOrWinnerID, used by the
// legacy-upgrade repair's "does this row still need work" scan (bc-tmid
// pass 2).
func (s *SubMatchResult) MissingMemberID() bool {
	return (s.SideA != "" && s.SideAMemberID == "") ||
		(s.SideB != "" && s.SideBMemberID == "") ||
		(s.Winner != "" && s.WinnerMemberID == "")
}

// ResolveMemberWinnerID derives WinnerMemberID from s's OWN already-resolved
// side member ids (SideAMemberID/SideBMemberID) and its Winner NAME, routed
// through domain.AttributeWinnerSide -- the same "which side won" owner the
// match-level SideAID/SideBID/WinnerID triple already routes through
// (state/legacy_upgrade.go's pool-matches/bracket.json upgrades). WinnerID
// is deliberately left empty in the WinnerAttribution literal: nothing here
// carries a separately-submitted "chosen winner id" to compare against, only
// the two side ids and the winner's own recorded name, so the call always
// takes AttributeWinnerSide's NAME-comparison branch; this function's whole
// contribution is picking the side's member id once that branch names one.
//
// No-op (returns false) when WinnerMemberID is already set, Winner is
// empty, or the two sides can't be told apart by name (SideA == SideB, or a
// name matching neither) -- the same residue every id-repair in this
// package accepts rather than guesses at. Reused by the live kachinuki
// merge (engine.mergeKachinukiSubResults) so the rule has exactly one
// owner between the legacy-load path and the live-write path.
func (s *SubMatchResult) ResolveMemberWinnerID() bool {
	if s.WinnerMemberID != "" || s.Winner == "" {
		return false
	}
	// A row where BOTH sides hold the SAME non-empty name can never be told
	// apart by name alone (two competitors may legally share a display
	// name), the same guard upgradePoolMatchSideIDsLocked/
	// upgradeBracketSideIDsLocked apply before deriving the match-level
	// WinnerID (legacy_upgrade.go). Skipping derivation here is the only
	// safe choice: AttributeWinnerSide's own name path would otherwise
	// default to side A regardless of which one actually won (its
	// documented aka-first convention -- correct for a genuinely
	// unattributable winner, wrong here, where the ambiguity is in the
	// SIDES, not the winner).
	if s.SideA != "" && s.SideA == s.SideB {
		return false
	}
	switch domain.AttributeWinnerSide(domain.WinnerAttribution{Winner: s.Winner, SideA: s.SideA, SideB: s.SideB}) {
	case domain.MatchSideA:
		if s.SideAMemberID != "" {
			s.WinnerMemberID = s.SideAMemberID
			return true
		}
	case domain.MatchSideB:
		if s.SideBMemberID != "" {
			s.WinnerMemberID = s.SideBMemberID
			return true
		}
	}
	return false
}

// ReconcileWinnerMemberID keeps a representative-bout row's WinnerMemberID
// consistent with the two representatives it names: WinnerMemberID belongs to
// the bout's result and each representative to its own change
// (GroupRepPickA, GroupRepPickB), so a merge can leave a winner id that
// disagrees with them.
// The id is always cleared and derived again by ResolveMemberWinnerID, from
// the winner's NAME alone and the side's stored pick, so afterwards it is
// exactly the pick of the side the Winner name names, or empty. It is empty
// when there is no Winner, when the Winner names neither side, when the
// winning side has no pick, and when the two side names are equal (two
// same-named teams are forbidden by rule, so that row is legacy data and the
// name cannot say who won; there is no special case for it).
//
// A stored id is never consulted to decide the winning side: SubBoutWinnerSide
// and Attribution read WinnerMemberID first, so a stale id would decide its own
// verdict, and an id naming the LOSING side's pick, which a test of "is it one
// of the two picks" accepts, would credit the wrong side id-first. It reports
// whether the id changed.
//
// The rule is the representative bout's only. The numbered and kachinuki rows
// are not reconciled here: their winner id is the editor's (a same-name fighter
// pair cannot be told apart by name, see ResolveMemberWinnerID).
func (s *SubMatchResult) ReconcileWinnerMemberID() bool {
	before := s.WinnerMemberID
	s.WinnerMemberID = ""
	s.ResolveMemberWinnerID()
	return s.WinnerMemberID != before
}

// IneligibleSidesAnnotation names which side(s) of a SCHEDULED match are
// currently barred by a withdrawal recorded on a DIFFERENT match (bc-cse). A
// pool tie-break bout (ippon-shobu or representative) finished with no winner
// carries it too, since two barred sides make that draw one nobody fought
// (engine.drawnTiebreakOfBarredSides).
// Both fields are optional and independent: either, both, or neither may be
// set. The value is the barring status's decision string (domain.Decision,
// e.g. "kiken-voluntary"), never the reason sentence -- a client that wants
// prose reads the 409 a write attempt against this match would get
// (reasonHumanForBarredCompetitor, mobileapp/errors.go); this annotation
// exists so a match LIST can grey the row without attempting the write
// first. See MatchResult.IneligibleSides / BracketMatch.IneligibleSides for
// how it is stamped and kept off disk.
type IneligibleSidesAnnotation struct {
	A string `json:"a,omitempty"`
	B string `json:"b,omitempty"`
}

// WithdrawnStatusAnnotation is where the withdrawn side of a COMPLETED match
// that a withdrawal or default win decided stands now: its competitor status
// (eligible, the match that bars it, whether it can be reinstated). The
// editor's clear control words its consequence from it (a bar recorded by
// another match, eligible again, reinstateable) without a status fetch of its
// own. Request-time only, like IneligibleSidesAnnotation.
type WithdrawnStatusAnnotation struct {
	Eligible      bool   `json:"eligible"`
	MatchID       string `json:"matchId,omitempty"`
	Reinstateable bool   `json:"reinstateable,omitempty"`
}

type MatchResult struct {
	ID     string `json:"id"`
	SideA  string `json:"sideA"` // Player/Team Name
	SideB  string `json:"sideB"`
	Winner string `json:"winner"`
	// SideAID/SideBID/WinnerID carry the participant UUID for each side and
	// the winner when available. Sides are stored by NAME too (SideA/SideB
	// above), but a name is not unique within a competition; two
	// participants from different dojos may share a name
	// (CheckDuplicateEntriesByNameDojo only rejects same-name AND
	// same-dojo). A record that carries an id field is resolved BY ID ONLY
	// (operator ruling bc-pnum): every standings/tie-break/eligibility/
	// export/league-matrix consumer resolves a side or winner through these
	// three fields, never through SideA/SideB/Winner directly, and an empty
	// id resolves to NOTHING rather than falling back to the name -- a
	// legacy row missing them (written before this field existed) is
	// repaired automatically at load time when its side names resolve
	// unambiguously against the roster (state.upgradePoolMatchSideIDsLocked);
	// a row that repair could not resolve is not counted in standings until
	// it is re-entered (see engine.PoolMatchesMissingSideIDsMessage, the
	// operator-facing notice for exactly this residue). omitempty +
	// append-only CSV columns keep old files/readers fully compatible on
	// read; they no longer keep old BEHAVIOR compatible, which is the point.
	SideAID  string `json:"sideAId,omitempty"`
	SideBID  string `json:"sideBId,omitempty"`
	WinnerID string `json:"winnerId,omitempty"`
	// WinnerSide is a transient hint ("A"/"B") set by scoring handlers that
	// know the winning SIDE unambiguously (e.g. quick-score, where the
	// winner is decided by ippon counts, not a name). writeMatchResult uses
	// it to resolve WinnerID from the stored side ids even when both sides
	// share a name. Never persisted (json/CSV omit); it only carries the
	// side decision from the handler to the id-resolution step.
	WinnerSide string `json:"-" yaml:"-"`
	// ClearsWithdrawal is a transient flag set by the score handler from the
	// request's `clearWithdrawal`: the operator removed a withdrawal or
	// default win recorded by mistake and this completed write is the real
	// result, so it replaces the stored ruling rather than keeping it
	// (engine.KeepsWithdrawalRuling). Never written to disk or the wire
	// (json/CSV omit), and never kept on a stored copy either
	// (ClearRequestFields): a writer that builds its write from a stored
	// match (the daihyosen add, `u := *match`) must not inherit another
	// write's instruction to replace a ruling.
	ClearsWithdrawal bool `json:"-" yaml:"-"`
	// Changed names the GROUPS this write changes (match_groups.go: points,
	// result, encho, flags, rep, bout:<position>), the input to the merge
	// owner engine.mergeMatchWrite (bc-mrgc). Transient like ClearsWithdrawal:
	// the score handler reads it from the request's `changed`, and every
	// server-built write (decision, daihyosen add/remove, quick-score, a
	// start) sets it explicitly. nil means "the writer stated nothing", which
	// the merge reads as every group the payload carries (see
	// engine.defaultChangedGroups). Never written to disk or the wire.
	Changed []string `json:"-" yaml:"-"`
	// WriteDoor names the endpoint a write came through ("score", "decision",
	// "daihyosen-add", ...), for the match history entry the write leaves.
	// Transient, set by the handler; "" reads as "engine" in the history.
	WriteDoor string `json:"-" yaml:"-"`
	// WriteID is the client's id for this write, when it sent one (bc-evts
	// F1): the baseline the write leaves in the match's score event log
	// carries it, so a resend of a write already logged is answered as
	// recorded. Request-only, like Changed.
	WriteID string `json:"-" yaml:"-"`
	// Basis is what the writer had in view when it built the write (the
	// score events it had seen and its own still unacknowledged ones), for
	// the baseline the write leaves. nil: the server judges the write saw
	// every line already logged. Request-only.
	Basis *ScoreBasis `json:"-" yaml:"-"`
	// WriteSession is the writing device's event session (bc-evts S8 b), for
	// the baseline the write leaves: with it, the basis's Seq counts that
	// device's own events up to Seq as seen. Request-only.
	WriteSession string `json:"-" yaml:"-"`
	// CourtStanding is the court's standing (bc-sseq FR8): set by the /score
	// handler once it has judged that the write came from a court console of
	// the tablet that runs the match's shiaijo, never bound from a body. The
	// baseline the write leaves carries it (ScoreBaseline.Court): a court
	// result displaces an ordinary result it never saw instead of being its
	// rival. Request-only, cleared by ClearRequestFields, so no stored copy
	// and no server-built write inherits it.
	CourtStanding bool `json:"-" yaml:"-"`
	// Merge is what engine.mergeMatchWrite decided for THIS write: which
	// groups applied, which were held (kept in the match history because a
	// newer change to them is stored), and the held values. Set on the
	// incoming result only, read by the history writer and the handlers'
	// heldGroups; never persisted.
	Merge *MergeReport `json:"-" yaml:"-"`
	// HeldTeamResult is the team-match summary the caller fixed before it
	// rewrote the bout rows (TeamResultHeld says it is set): the public name
	// mask rewrites fighter names, and a summary recomputed from the masked
	// names would count differently from the organiser's. Set on the copy a
	// viewer read serves only, through HoldTeamResult; never persisted.
	HeldTeamResult TeamResultLine `json:"-" yaml:"-"`
	TeamResultHeld bool           `json:"-" yaml:"-"`
	// LineupWarning is what the write's door tells the operator when a
	// kachinuki start kept the match's own lineup at the start and a later
	// match's carried lineup could not follow it (engine.DerivedLineupError,
	// stage 6 review 9, G1): the start stands, the refused lineup stays as
	// stored. Set on the incoming result only, answered as `warning`; never
	// persisted.
	LineupWarning  string           `json:"-" yaml:"-"`
	IpponsA        []string         `json:"ipponsA"` // waza letters M/K/D/T/H/S (naginata), or ○ (FIK default-win marker)
	IpponsB        []string         `json:"ipponsB"`
	HansokuA       int              `json:"hansokuA"`
	HansokuB       int              `json:"hansokuB"`
	Decision       string           `json:"decision"`
	DecisionBy     string           `json:"decisionBy,omitempty"`
	DecisionReason string           `json:"decisionReason,omitempty"`
	Status         MatchStatus      `json:"status"`
	Court          string           `json:"court"`
	Round          int              `json:"round" yaml:"round"`
	ScheduledAt    string           `json:"scheduledAt"`
	SubResults     []SubMatchResult `json:"subResults,omitempty"`
	// SubResultsRaw holds the sub-bout cell EXACTLY as it was read, and only
	// when it failed to parse as JSON. It is the repair copy. The reader
	// degrades a malformed cell to an empty encounter rather than failing the
	// row (docs/architecture/data-model.md, "When a file is wrong") and the
	// writer rewrites the WHOLE file on every match write, so without this the
	// first score entered on any OTHER match in the competition overwrote the
	// organiser's broken cell with an empty one and destroyed the bouts it
	// described -- along with every IV/PW figure they fed. The SubResults
	// column's put writes it back verbatim while the encounter is still empty,
	// which is what makes the documented remedy (fix the cell, reload)
	// reachable at all. It has no column of its own because it IS the
	// SubResults column, unparsed.
	SubResultsRaw string `json:"-" yaml:"-"`
	// SubResultsUnreadable is the wire companion to SubResultsRaw, derived on
	// read from the same parse failure. MatchResult marshals straight to the
	// SPA, so the operator-facing warning needs a field rather than a method;
	// QueuePosition below is the precedent for a derived field that is
	// deliberately not a CSV column.
	//
	// It is deliberately NOT stripped in public_projection.go, unlike the audit
	// free-text there. The admin console reads the same PUBLIC aggregate
	// (handlers_viewer.go, whose comment records that AdminCompetition renders
	// off it) and the same public SSE stream, so the server cannot tell the two
	// audiences apart on this path: stripping would blank the flag for the
	// operator too, and make it vanish again on the next broadcast. The
	// audience gate is therefore at RENDER time -- the admin callers of
	// PoolsViewer opt in, the viewer does not -- which is sound because the
	// field carries no competitor detail, only "this cell would not parse".
	SubResultsUnreadable bool           `json:"subResultsUnreadable,omitempty" yaml:"-"`
	Encho                *EnchoMetadata `json:"encho,omitempty" yaml:"encho,omitempty"`
	QueuePosition        int            `json:"queuePosition,omitempty" yaml:"-"`
	// IneligibleSides is a READ-ONLY, request-time annotation (bc-cse),
	// exactly like QueuePosition above: stamped only on the copy a viewer
	// endpoint serves (mobileapp.annotateEligibility), never on an
	// object bound for a write, so it never reaches pool-matches.csv (no
	// entry in poolMatchColumns, pools.go) the same way QueuePosition does
	// not. Non-nil only for a SCHEDULED match whose stamped SideAID/SideBID
	// are currently barred (engine.BarredSides) by a withdrawal recorded on
	// a DIFFERENT match, so the SPA can grey the row / skip it in "next up"
	// without a second round trip. Omitted on the wire entirely when
	// neither side is barred.
	IneligibleSides *IneligibleSidesAnnotation `json:"ineligibleSides,omitempty" yaml:"-"`
	// WithdrawnStatus is a READ-ONLY, request-time annotation stamped with
	// IneligibleSides (mobileapp.annotateEligibility) and kept off disk the
	// same way. Non-nil only on a COMPLETED match a withdrawal or default win
	// decided whose withdrawn side has a competitor status.
	WithdrawnStatus *WithdrawnStatusAnnotation `json:"withdrawnStatus,omitempty" yaml:"-"`
	// DecidedByHantei is a LEGACY READ-ONLY channel, exactly as on
	// SubMatchResult (see there and legacy_hantei.go): the verdict is the
	// domain.HanteiMark entry in the winner's IpponsA/IpponsB. A hantei on a
	// tied bout (FIK Article 7-5 / 29-6; overtime NOT a precondition) is
	// recorded by the mark alone; this field only remains so pre-ruling
	// payloads and files normalise on read. Writers must never set it.
	DecidedByHantei *bool `json:"decidedByHantei,omitempty" yaml:"decided_by_hantei,omitempty"`
	// ResultSource records how the result was submitted: "admin" (operator with
	// password), "self-reported" (participant in self-run mode), or "" (legacy/
	// unset). Set by the score handler; omitted from wire when empty.
	ResultSource string `json:"resultSource,omitempty" yaml:"result_source,omitempty"`
	// CorrectionReason is a mandatory audit justification when an operator
	// overwrites a completed match result. Format: "<category>: <note>" (e.g.
	// "Scoring error: wrong waza entered"). Only required on corrections
	// (completed → completed); omitted on first completions. Append-only CSV
	// column (rec index 19, the 20th column, after the original 19) and the
	// bracket.json field keep older files fully compatible.
	CorrectionReason string `json:"correctionReason,omitempty" yaml:"correction_reason,omitempty"`
	// RepPlayerA / RepPlayerB name the individual competitor each TEAM fields
	// for a pool/league daihyosen or tiebreaker rep bout ("Pool X-DH-N" /
	// "Pool X-TB-N"). For those bouts SideA/SideB hold the TEAM names (the
	// standings entries are teams), so the actual fighters can't be recovered
	// from the sides alone. The operator records them in the rep-bout scorer
	// (picked from each team's roster) and the per-court display shows the rep
	// player above the team name. Empty for every non-supplementary match.
	// Append-only CSV columns (rec index 20/21, after CorrectionReason at 19)
	// keep older pool-matches.csv files fully compatible. (mp-62vr)
	RepPlayerA string `json:"repPlayerA,omitempty" yaml:"rep_player_a,omitempty"`
	RepPlayerB string `json:"repPlayerB,omitempty" yaml:"rep_player_b,omitempty"`
	// FlagsA / FlagsB are the referee flag counts per side for engi (kata
	// demonstration) bouts. Storage only; kendo scoring never reads or writes
	// them. For pool matches they survive a restart via append-only trailing CSV
	// columns (rec index 22/23, after RepPlayerB at 20/21); older files with the
	// columns absent load as 0. Bracket matches persist fine via bracket.json.
	FlagsA int `json:"flagsA,omitempty" yaml:"flags_a,omitempty"`
	FlagsB int `json:"flagsB,omitempty" yaml:"flags_b,omitempty"`
	// ReopenPending marks a match that was reopened (engine.ReopenMatch: a
	// kachinuki match, or one a withdrawal decided) WITHOUT an audit reason
	// and not yet ended again. Nothing is refused for it: a match can be
	// reopened without any reason, and ending it again works like ending any
	// match (operator ruling 2026-09-25, which retired mp-gmcg's rule that the
	// next completion must carry a reason). What it still does: a reason the
	// ending write does carry is kept as the correction reason, since that
	// completion replaces a result the reopen discarded, and the ending write
	// clears it.
	//
	// SERVER-OWNED. MatchResult binds straight from the score request body, so
	// a client could otherwise plant or clear the flag; the handler overwrites
	// it from the STORED value on every write (see applyCorrectionReason in
	// mobileapp) and is the only thing that moves it.
	//
	// Append-only CSV column (rec index 24, after FlagsB at 22/23); older files
	// with the column absent load as false. Bracket matches mirror it on
	// BracketMatch, persisted via bracket.json.
	ReopenPending bool `json:"reopenPending,omitempty" yaml:"reopen_pending,omitempty"`
	// Rev is a client-monotonic revision counter carried on "running"-status
	// autosave writes. The server uses it (scoped to RevSession) to drop stale
	// in-flight writes that arrive out of order after a reconnect flush
	// (C2 rev-guard). It is wire-only: never serialized to CSV (no column) nor
	// to bracket.json (which uses BracketMatch), and yaml:"-" keeps it out of
	// config persistence. A plain value copy of MatchResult carries it in
	// memory, which is harmless. Defaulting to 0 (omitempty) means a payload
	// without the field is treated as unversioned and always proceeds.
	Rev int64 `json:"rev,omitempty" yaml:"-"`
	// RevSession identifies the client scoring session (one per page load,
	// random). The rev-guard compares Rev ONLY within the same RevSession; a
	// write from a new session (page reload / different device) always takes
	// over rather than being dropped as stale against a high-water mark left
	// by a prior session. Same wire-only persistence guarantees as Rev.
	RevSession string `json:"revSession,omitempty" yaml:"-"`
	// ModifiedAt is the SERVER-RELATIVE unix-millis timestamp of the last change
	// to this match's result-bearing fields (mp-y3nk timestamp reconciliation).
	// Clients stamp each score/override write with server-relative time (learned
	// via GET /api/time), and a write whose ModifiedAt is older than the stored
	// value is dropped, so a reconnecting offline court's stale change never
	// overwrites a newer one recorded elsewhere.
	//
	// It applies to BOTH match stores and is persisted by both: bracket.json
	// via BracketMatch.ModifiedAt, pool-matches.csv via its own column. The
	// guard needs a STORED stamp to compare against, so persistence is not a
	// detail here, it is the precondition; this was bracket-only for exactly as
	// long as the pool file had nowhere to put it. engine.mergeMatchWrite is the
	// one owner both branches call (bc-mrgc), comparing per group.
	//
	// A running write never reverts a completed match regardless (it never
	// carries the result group, engine.runningOverFinished). 0
	// (absent/legacy) means "unstamped": it is treated as arrival-order and still
	// APPLIES (it does NOT lose to a stamped write), so old files and un-stamped
	// clients behave exactly as before rather than having a legitimate change
	// silently dropped. See domain.ApplyByTimestamp.
	//
	// Since bc-mrgc the comparison is made PER GROUP (GroupStamps below);
	// ModifiedAt stays the newest of the group stamps, which is what recency
	// (result_recency.jsx) and the SPA's keepNewerMatches read.
	ModifiedAt int64 `json:"modifiedAt,omitempty" yaml:"-"`
	// GroupStamps is the stamp of the last applied change to each group
	// (match_groups.go), the per-group form of ModifiedAt that
	// engine.mergeMatchWrite orders writes by (bc-mrgc). nil on a match
	// written before groups existed: every group then reads as stamped at
	// ModifiedAt (GroupStamp), so a legacy file behaves exactly as the
	// whole-match guard did. A bout group whose row is gone keeps its stamp
	// (a tombstone), so an older write still carrying the row cannot bring it
	// back. Persisted as the last pool-matches.csv column and in bracket.json
	// (BracketMatch.GroupStamps).
	GroupStamps map[string]int64 `json:"groupStamps,omitempty" yaml:"-"`
	// MarkIDs names each mark in IpponsA/IpponsB (bc-evts): the id of the
	// score event that struck it, the foul event's for an H a second foul
	// landed, b:<lineID>:<pos>:<side>:<i> for a mark a baseline brought. A
	// removal names its mark by this id. Derived by engine.ReplayScoring,
	// never part of a group's value (a write is not "changed" for lacking
	// it); persisted after GroupStamps in pool-matches.csv and in
	// bracket.json so a reader shows ids without replaying.
	MarkIDs *MarkIDs `json:"markIds,omitempty" yaml:"-"`
	// ScoreVersion is the number of lines in the match's score event log
	// (state.ScoreLogLine) the stored match was derived from. It only ever
	// grows, so a client orders two copies of a running match by it before
	// their stamps: a late older event changes a match without moving its
	// ModifiedAt. 0 for a match with no log. Persisted after MarkIDs.
	ScoreVersion int `json:"scoreVersion,omitempty" yaml:"-"`
	// EventSeqs is, per device event session, the highest Seq of that
	// session's tap events the match's score log holds (bc-evts), whatever
	// each tap's outcome: a board folding its own pending taps over this copy
	// skips a tap whose seq is at or below it, since the server copy already
	// holds it (an echo that lands before the tap's own answer). Every session
	// with a seq'd event is listed. Derived by engine.ReplayScoring like
	// ScoreVersion; persisted after ScoreVersion.
	EventSeqs map[string]int64 `json:"eventSeqs,omitempty" yaml:"-"`
	// TurnedAway names, by event id, every device tap the match's score log
	// holds that the server does not apply now, with its outcome (the
	// outcomes domain.ScoreOutcome* names other than applied, recorded and
	// duplicate). A tap answered as applied can be turned away later, when a
	// finish that never saw it, or one stamped before it, arrives after it
	// (the closed-match rule): its own answer said applied, so the device
	// that made it learns of the change from here, on whatever copy of the
	// match reaches it next (a push, a fetch, an answer), and tells its
	// operator. The server's own events are never listed. The latest
	// logged, at most MaxTurnedAwayPerSession of each device session and
	// MaxTurnedAway in all, shared fairly between sessions. Derived by
	// engine.ReplayScoring like EventSeqs; persisted after EventSeqs.
	TurnedAway map[string]string `json:"turnedAway,omitempty" yaml:"-"`
	// ReplacedResult names the newest result the court's result replaced
	// (bc-sseq FR8): a finish or a decision another device recorded, applied
	// on arrival, that a later-stamped result from the court console of the
	// tablet running the match's shiaijo displaced without having seen it.
	// Its own answer said applied, so the device that made it learns of the
	// change from here, on whatever copy of the match reaches it next, by
	// the write id it kept, and tells its operator once. Carries no name.
	// nil when no court result displaced one, or the one displaced was sent
	// without a write id. Derived by engine.ReplayScoring like TurnedAway;
	// persisted after TurnedAway.
	ReplacedResult *ReplacedResult `json:"replacedResult,omitempty" yaml:"-"`
	// StartedAt is when the match started, unix millis in the frame of
	// ModifiedAt: the stamp of the write that put it on the court. The result
	// group's stamp cannot say it, since a finish, a kachinuki bout or a
	// reopen moves that stamp. A waiting match has none, and a finished one
	// without it had its result entered without being started. A running match
	// without it comes from a file that held no stamp at all. Settled by
	// the engine on every status change (match_started_at.go) and never by a client
	// (ClearDerivedScoreFields); not a merge group. Persisted after
	// ReplacedResult in pool-matches.csv and in bracket.json.
	StartedAt int64 `json:"startedAt,omitempty" yaml:"-"`
	// EndedPause is the operator's answer, given as they started this match,
	// that the pause on the shiaijo is over (the request's endsPause). True or
	// absent. It lives and dies with StartedAt, and has the same owner.
	EndedPause bool `json:"endedPause,omitempty" yaml:"-"`
}

// ReplacedResult is MatchResult.ReplacedResult: the write id of the result
// the court's result replaced and the stamp that result was recorded at.
type ReplacedResult struct {
	WriteID string `json:"writeId,omitempty"`
	Stamp   int64  `json:"stamp,omitempty"`
}

// Clone returns a copy of r that shares nothing with it (nil stays nil).
func (r *ReplacedResult) Clone() *ReplacedResult {
	if r == nil {
		return nil
	}
	c := *r
	return &c
}

// MaxTurnedAwayPerSession and MaxTurnedAway bound MatchResult.TurnedAway:
// the latest taps logged that the server does not apply, at most
// MaxTurnedAwayPerSession of each device event session (one page of one
// device), and at most MaxTurnedAway on the match. Past MaxTurnedAway every
// session keeps the same share, the largest that fits (engine.turnedAwayOf),
// so each session keeps at least MaxTurnedAway divided by the sessions that
// have any (a device with fewer keeps every one of its own) and another
// device's later taps never push a device's own out (stage 6 review 7: four
// sessions of 128 pushed a fifth's ten out entirely). A session reaches its bound only
// past 128 of its own taps turned away on one match, about twice every tap
// one device makes on a five-person team match and its representative bout
// with corrections, and many times an individual match's; the match's
// bound is four such sessions, about 30 KB at most (each entry an event id
// and an outcome), and a handful of entries in practice.
const (
	MaxTurnedAwayPerSession = 128
	MaxTurnedAway           = 512
)

// MarkIDs carries one id per entry of a side's ippon slice, index for index
// (A names IpponsA[i], B names IpponsB[i]; "" for a placeholder slot).
type MarkIDs struct {
	A []string `json:"a,omitempty"`
	B []string `json:"b,omitempty"`
}

// Clone deep-copies the ids; nil stays nil.
func (m *MarkIDs) Clone() *MarkIDs {
	if m == nil {
		return nil
	}
	return &MarkIDs{A: cloneStrings(m.A), B: cloneStrings(m.B)}
}

// HanteiDecided reports whether a hantei verdict stands on this match: the
// judges'-decision mark is present in an ippon slice. The sub-bout twin's
// doc has the winner-side pin.
func (m *MatchResult) HanteiDecided() bool {
	return domain.ContainsHantei(m.IpponsA) || domain.ContainsHantei(m.IpponsB)
}

// CarriesSideIDs reports whether m is a record with a per-side id field
// stamped (SideAID or SideBID non-empty), resolved BY ID ONLY (operator
// ruling bc-pnum). Both the pool class and, since bc-brid, a repaired/freshly
// stamped bracket class carry these; a record with neither (an UNREPAIRED
// legacy bracket row, or a pool row from a competition drawn before ids were
// minted, so a MatchResult projected from one, e.g. bracketMatchAsResult,
// leaves both empty) is the one legitimate case a caller may fall back to
// comparing SideA/SideB by name instead: comparing two empty-string ids would
// look like a match but proves nothing.
func (m *MatchResult) CarriesSideIDs() bool {
	return m.SideAID != "" || m.SideBID != ""
}

// MissingSideOrWinnerID reports whether m has a side or winner named but not
// id-stamped: SideA/SideB non-empty with SideAID/SideBID empty, or Winner
// non-empty (a non-draw result) with WinnerID empty. Promoted here (bc-pnum
// review) as the ONE owner of "does this row still need an id fixed",
// shared by the load-time legacy repair's own "does this row need work"
// scan (state.upgradePoolMatchSideIDsLocked) and
// engine.PoolMatchesMissingSideIDsMessage's "is this row still a problem"
// notice -- previously hand-duplicated in both places and kept in sync only
// by a comment.
func (m *MatchResult) MissingSideOrWinnerID() bool {
	return (m.SideA != "" && m.SideAID == "") ||
		(m.SideB != "" && m.SideBID == "") ||
		(m.Winner != "" && m.WinnerID == "")
}

// Attribution reads this match's six identity fields into the shape every
// "which side won" owner takes (domain.AttributeWinnerSide), mirroring
// SubMatchResult.Attribution above. It exists so a caller never hand-builds
// the domain.WinnerAttribution literal at each call site: all six fields
// are the same type and mutually assignable, so a transposed pair compiles
// clean and silently marks the wrong competitor (the same hazard
// WinnerAttribution's own doc comment names).
func (m *MatchResult) Attribution() domain.WinnerAttribution {
	return domain.WinnerAttribution{
		Winner: m.Winner, SideA: m.SideA, SideB: m.SideB,
		WinnerID: m.WinnerID, SideAID: m.SideAID, SideBID: m.SideBID,
	}
}

// EnchoMetadata records overtime / sudden-death periods played in a
// match. It is persisted with the match result; the score endpoint accepts
// it (validation bounds PeriodCount) and engine.RecordDecision takes it
// for a decision write.
//
// FR-032
type EnchoMetadata struct {
	PeriodCount int `json:"periodCount" yaml:"periodCount"`
}

// On reports whether the block records overtime that was actually fought:
// non-nil with a positive PeriodCount. THE single predicate for "did this
// result happen in encho" — the (E) label (domain.EnchoLabel, pinned by the
// golden table), the default-win maru count (domain.DefaultWinIppons
// callers), and decision validation all key on it, so a degenerate
// {periodCount: 0} block can never make one surface claim overtime while
// another denies it. Mirrors enchoOn in web-mobile/js/bracket.jsx.
func (e *EnchoMetadata) On() bool {
	return e != nil && e.PeriodCount > 0
}

// Clone returns a deep copy of the encho metadata, or nil if e is nil.
// Used by the match/bracket copy paths so cached state never shares an
// Encho pointer with a returned value.
func (e *EnchoMetadata) Clone() *EnchoMetadata {
	if e == nil {
		return nil
	}
	c := *e
	return &c
}

// CloneSubResults deep-copies a sub-result slice so cached state never shares
// the IpponsA/IpponsB slices or nested Encho pointers with a returned value.
// Used by both the pool match copy path (copyMatchResults) and the bracket
// copy path (copyBracket); keep them aligned. The engine's keepQueuedScore
// uses it to copy a stored bout log onto a start. Returns nil for a nil input so
// the omitempty/preserve semantics round-trip unchanged.
func CloneSubResults(subs []SubMatchResult) []SubMatchResult {
	if subs == nil {
		return nil
	}
	out := make([]SubMatchResult, len(subs))
	for i, sr := range subs {
		out[i] = sr
		if sr.IpponsA != nil {
			out[i].IpponsA = make([]string, len(sr.IpponsA))
			copy(out[i].IpponsA, sr.IpponsA)
		}
		if sr.IpponsB != nil {
			out[i].IpponsB = make([]string, len(sr.IpponsB))
			copy(out[i].IpponsB, sr.IpponsB)
		}
		out[i].Encho = sr.Encho.Clone()
		out[i].MarkIDs = sr.MarkIDs.Clone()
		// Clone the tri-state hantei pointer too: a caller mutating a
		// returned sub through *DecidedByHantei must not corrupt cache.
		if sr.DecidedByHantei != nil {
			v := *sr.DecidedByHantei
			out[i].DecidedByHantei = &v
		}
	}
	return out
}

type PlayerStanding struct {
	Player           domain.Player `json:"player"`
	Wins             int           `json:"wins"`
	Losses           int           `json:"losses"`
	Draws            int           `json:"draws"`
	IpponsGiven      int           `json:"ipponsGiven"`
	IpponsTaken      int           `json:"ipponsTaken"`
	Points           int           `json:"points"`
	ScoreSummary     string        `json:"scoreSummary,omitempty"`
	Rank             int           `json:"rank"`
	IsOverridden     bool          `json:"isOverridden"`
	IndividualWins   int           `json:"individualWins,omitempty"`
	IndividualLosses int           `json:"individualLosses,omitempty"`
	IndividualDraws  int           `json:"individualDraws,omitempty"`
	PointsWon        int           `json:"pointsWon,omitempty"`
	PointsLost       int           `json:"pointsLost,omitempty"`
	// Tied marks a row in a tie still to be broken (the amber standings
	// row): equal Points, and not yet settled by a recorded chusen or by its
	// supplementary bouts (engine.markTiedStandings).
	Tied bool `json:"tied,omitempty"`
	// TieOutOfBand marks a row whose run of the tied group (equal Points, TieRun)
	// lies outside the band a tie is broken in (engine.tieNeedsBreak, judged on the
	// run's own places), so no bout or lots are owed for it. The zero value, in the band or not tied at all, is what a row nobody
	// stamped reads as. A drawn supplementary bout fought for such a tie decides no
	// place, so the pool settles with it as it stands (engine.drawnSupplementaryMoot).
	TieOutOfBand bool `json:"tieOutOfBand,omitempty"`
	// TieRun numbers, from 0, the stretch of its tied group (equal Points) that
	// the fought tie-breaker bouts left level around this row (engine.tieBreakRuns):
	// rows of one group with the same TieRun are still level, a lower TieRun
	// finished ahead. The value comes from the bouts, and the table follows it:
	// lots the organiser entered rank a run alone and never move a row out of its
	// run (engine.applyPoolRanksInForce). A group no bout has separated is one
	// run, so every row reads 0, which is also what a row nobody stamped reads as.
	// A drawn supplementary bout is judged on the run holding both its sides
	// (engine.lotsGroup).
	TieRun int `json:"tieRun,omitempty"`
	// Flags is the total accumulated own-side referee flags for engi (kata
	// demonstration) standings. A dedicated field, NOT an overload of
	// IpponsGiven, so the wire stays self-describing (wins vs flags as distinct
	// columns). Zero for non-engi competitions (omitempty drops it).
	Flags int `json:"flags,omitempty"`
}

type BracketMatch struct {
	ID          string      `json:"id"`
	SideA       string      `json:"sideA"`
	SideB       string      `json:"sideB"`
	Winner      string      `json:"winner"`
	Status      MatchStatus `json:"status"`
	Court       string      `json:"court"`
	ScheduledAt string      `json:"scheduledAt"`
	// SideAID/SideBID/WinnerID carry the participant UUID for each side and
	// the winner when available, MatchResult's SideAID/SideBID/WinnerID twin
	// (bc-brid). A bracket match used to persist names only, so two
	// competitors sharing a display name from different dojos (legal:
	// CheckDuplicateEntriesByNameDojo only rejects same-name AND same-dojo)
	// could not be told apart once seated in the same knockout -- the
	// simultaneity gate, a bracket kiken's ineligibility target, a
	// participant rename, and MatchSidesByID all degraded to a first-match
	// name guess. Stamped by every bracket writer (buildBracketFromDraw's
	// round 0 from Bracket.DrawOrder, ResolveQualifiedPools' pool-finisher
	// resolver, propagateBracketWinner's advancement + bronze feed, and
	// applyBracketMatchResult's winner-id resolution) IFF the side is a
	// resolved competitor: a bye (empty), a "Winner of ..." feeder, and an
	// unresolved "Pool A-1st" placeholder carry none
	// (the roster rule, helper.IsReservedRosterName, already stops a real
	// person taking those strings, in any case, as a name). omitempty keeps a bracket.json
	// written before this field existed, and every reader of one, fully
	// compatible: state.EnsureLegacyUpgraded repairs a legacy row's ids on
	// load (DrawOrder positionally for a standalone knockout, else a unique
	// roster name match), and every identity-critical reader keeps its
	// pre-existing name path as the fallback for a row repair could not
	// resolve.
	SideAID  string `json:"sideAId,omitempty"`
	SideBID  string `json:"sideBId,omitempty"`
	WinnerID string `json:"winnerId,omitempty"`
	// Additional fields from design
	//
	// ScoreA/ScoreB are LEGACY READ-ONLY channels (see legacy_hantei.go): a
	// pre-array bracket.json rendered each side's scoreline as one string via
	// the (now-removed) domain.FormatScore codec. NormalizeLegacy folds a
	// non-empty string into IpponsA/IpponsB/HansokuA/HansokuB on every read
	// boundary and clears both strings; writers must never set them.
	ScoreA string `json:"scoreA,omitempty"`
	ScoreB string `json:"scoreB,omitempty"`
	// IpponsA/IpponsB carry each side's ippons as waza letters (M/K/D/T/H,
	// plus S for naginata), and may include the non-scoring domain.HanteiMark
	// entry. HansokuA/HansokuB carry each side's outstanding (undischarged)
	// hansoku count. These mirror SubMatchResult's shape so a bracket match
	// needs no codec to move between the two.
	IpponsA       []string `json:"ipponsA,omitempty"`
	IpponsB       []string `json:"ipponsB,omitempty"`
	HansokuA      int      `json:"hansokuA,omitempty"`
	HansokuB      int      `json:"hansokuB,omitempty"`
	IsOverridden  bool     `json:"isOverridden"`
	QueuePosition int      `json:"queuePosition,omitempty"`
	// HeldTeamResult mirrors MatchResult.HeldTeamResult for a bracket match:
	// set on the copy a viewer read serves only (HoldTeamResult), never
	// persisted (json:"-" keeps it out of bracket.json).
	HeldTeamResult TeamResultLine `json:"-" yaml:"-"`
	TeamResultHeld bool           `json:"-" yaml:"-"`
	// IneligibleSides mirrors MatchResult.IneligibleSides for a bracket
	// match (bc-cse): a request-time-only annotation, stamped by
	// mobileapp.annotateEligibility on the copy a viewer endpoint
	// serves, never on the object a write persists to bracket.json (the
	// same discipline QueuePosition above already relies on -- see its own
	// doc comment on MatchResult for why that is safe without a json:"-"
	// tag: BracketMatch's own MarshalJSON, below, is a straight struct
	// marshal, so what keeps a derived field off disk is WHEN it is set,
	// not a wire/disk type split).
	IneligibleSides *IneligibleSidesAnnotation `json:"ineligibleSides,omitempty"`
	// WithdrawnStatus mirrors MatchResult.WithdrawnStatus for a bracket
	// match, set only on the copy a viewer endpoint serves (see
	// IneligibleSides above for why that keeps it off bracket.json).
	WithdrawnStatus *WithdrawnStatusAnnotation `json:"withdrawnStatus,omitempty"`
	// MatchNumber is the sequential bracket match number, matching the
	// "Match N" label printed on the Excel tree sheet. 0 means unset; for a
	// BracketMatch that is a hidden/bye placeholder, or a legacy bracket saved
	// before numbering was assigned. Stamped together with DisplayRound, by
	// the one producer DisplayRound's comment below names.
	MatchNumber int `json:"matchNumber,omitempty"`
	// Decision-type metadata mirrors MatchResult so an elimination-stage
	// kiken/fusenpai/encho is reconstructable from bracket.json alone
	// (label rendering, Excel export, SSE replays).
	Decision       string         `json:"decision,omitempty"`
	DecisionBy     string         `json:"decisionBy,omitempty"`
	DecisionReason string         `json:"decisionReason,omitempty"`
	Encho          *EnchoMetadata `json:"encho,omitempty"`
	// DecidedByHantei is a LEGACY READ-ONLY channel, exactly as on MatchResult
	// (see there and legacy_hantei.go): the verdict is the domain.HanteiMark
	// entry in the winner's IpponsA/IpponsB. Kept only so pre-ruling
	// bracket.json files normalise on read; writers must never set it.
	// YAML tag included for parity with MatchResult and future YAML-serialised contexts.
	DecidedByHantei bool `json:"decidedByHantei,omitempty" yaml:"decided_by_hantei,omitempty"`
	// SubResults persists per-bout results for team bracket matches so the
	// score editor can restore hantei state and bout-level detail on re-open.
	SubResults []SubMatchResult `json:"subResults,omitempty"`
	// ResultSource mirrors MatchResult.ResultSource for bracket matches.
	ResultSource string `json:"resultSource,omitempty"`
	// CorrectionReason mirrors MatchResult.CorrectionReason for bracket
	// matches, persisted in bracket.json for audit. Set when an operator
	// overwrites a completed result (correction), omitted on first completion.
	CorrectionReason string `json:"correctionReason,omitempty"`
	// FlagsA / FlagsB mirror MatchResult.FlagsA/FlagsB for engi (kata
	// demonstration) bracket bouts, persisted in bracket.json so the flag
	// counts survive a restart. Zero for non-engi matches.
	FlagsA int `json:"flagsA,omitempty"`
	FlagsB int `json:"flagsB,omitempty"`
	// ReopenPending mirrors MatchResult.ReopenPending for bracket matches: the
	// match was reopened with no audit reason and has not been ended again.
	// Nothing is refused for it (see MatchResult.ReopenPending). Persisted in
	// bracket.json. Server-owned: the score write deliberately does NOT copy
	// this field off the client-supplied MatchResult (unlike ResultSource /
	// CorrectionReason), so only the reopen path and the handler's
	// dischargeReopenPendingUnderTx ever move it.
	ReopenPending bool `json:"reopenPending,omitempty"`
	// Display metadata (mp-7f2w); additive, computed at generation time so the
	// viewer can render the bracket with the SAME effective-round columns as the
	// printed Excel Tree sheet (matches grouped by depth-from-root, structural
	// byes skipping a column) instead of the balanced pow2 rounds. These fields
	// are purely for rendering; the resolution/scoring/scheduling logic continues
	// to use the positional ID + "Winner of rX-mY" scheme unchanged.
	//
	// DisplayRound is the effective round counted from the final (1 = Final,
	// 2 = Semifinal, …). 0 means unset; either a legacy bracket generated before
	// this field existed (viewer falls back to positional rendering) or a Hidden
	// phantom match. Hidden marks a structural-bye match (empty-vs-empty dead
	// match, or a latent bye where one side never had an opponent) that is not a
	// real bout and must not be drawn as a match card. Feeders holds the IDs of
	// the two real feeder matches whose winners meet here, in [A, B] order; an
	// empty string means that side is a seeded entrant / bye (no connector line).
	// DisplayRound and MatchNumber have ONE producer,
	// Bracket.StampRoundsFromFeeders (a real match's round is its distance
	// from the final along Feeders), run when the draw is generated and again
	// on load (Bracket.RestampRoundsFromFeeders, via Store.EnsureLegacyUpgraded).
	// The load pass recomputes any stored bracket whose rounds or numbers
	// differ from that rule: in practice one drawn by v2.0.0 or v2.1.0 (rounds
	// misclassified) or an older one with byes numbered before the leaf-slot
	// tie-break (v2.0.0). It changes nothing on one the current generator drew.
	DisplayRound int      `json:"displayRound,omitempty"`
	Hidden       bool     `json:"hidden,omitempty"`
	Feeders      []string `json:"feeders,omitempty"`
	// ModifiedAt mirrors MatchResult.ModifiedAt (mp-y3nk): the server-relative
	// unix-millis timestamp of the last change to this bracket match's result,
	// persisted in bracket.json so timestamp reconciliation survives a restart.
	// 0 = unstamped/legacy: arrival-order, still applies (never dropped). See
	// domain.ApplyByTimestamp.
	ModifiedAt int64 `json:"modifiedAt,omitempty"`
	// GroupStamps mirrors MatchResult.GroupStamps (bc-mrgc): the stamp of the
	// last applied change to each group of this match, persisted in
	// bracket.json. nil on a legacy match (every group reads ModifiedAt).
	GroupStamps map[string]int64 `json:"groupStamps,omitempty"`
	// MarkIDs, ScoreVersion, EventSeqs and TurnedAway mirror MatchResult's
	// (bc-evts), persisted in bracket.json, and ReplacedResult (bc-sseq FR8)
	// with them.
	MarkIDs        *MarkIDs          `json:"markIds,omitempty"`
	ScoreVersion   int               `json:"scoreVersion,omitempty"`
	EventSeqs      map[string]int64  `json:"eventSeqs,omitempty"`
	TurnedAway     map[string]string `json:"turnedAway,omitempty"`
	ReplacedResult *ReplacedResult   `json:"replacedResult,omitempty"`
	// StartedAt and EndedPause mirror MatchResult's, persisted in
	// bracket.json: when the match started, and that the operator said the
	// pause was over as they started it.
	StartedAt  int64 `json:"startedAt,omitempty"`
	EndedPause bool  `json:"endedPause,omitempty"`
	// PlaceholderA / PlaceholderB / PlaceholderWinner record what SideA / SideB /
	// Winner held at DRAW time, before any pool resolved. They are written once,
	// by engine.buildBracketFromDraw, for a pool-fed (mixed) knockout whose
	// leaves are pool-origin placeholders ("Pool A-1st", …), and are NEVER
	// rewritten afterwards, unlike the live sides, which
	// engine.ResolveQualifiedPools overwrites in place with real competitor
	// names as each pool finishes.
	//
	// They exist so the resolver can map "which pool finisher belongs in this
	// slot" WITHOUT recomputing the draw. Before this, it rebuilt the whole
	// placeholder template from the live draw algorithm on every pool completion
	// and matched it against the running bracket BY POSITION, which is correct
	// only while the placement algorithm never changes; an operator upgrading
	// between a competition's draw and the end of its pool phase would have had
	// qualifiers written into the wrong slots of a live knockout, undetected
	// (the structural guards only catch differing round/match counts).
	//
	// Additive and backward compatible in BOTH directions: omitempty keeps them
	// out of every non-pool bracket (standalone knockout leaves are real names,
	// so nothing is recorded), an older binary ignores them, and a bracket drawn
	// before they existed carries none, which is exactly how the resolver detects
	// a legacy file (see engine/legacy_template_v1.go). The bronze
	// (ThirdPlaceMatch) carries them too for uniformity; in every current draw
	// they are empty there, because its sides are filled from the semifinal
	// losers well after the bracket is built.
	PlaceholderA      string `json:"placeholderA,omitempty"`
	PlaceholderB      string `json:"placeholderB,omitempty"`
	PlaceholderWinner string `json:"placeholderWinner,omitempty"`
}

// Attribution reads this bracket match's six identity fields into the shape
// every "which side won" owner takes (domain.AttributeWinnerSide), mirroring
// MatchResult.Attribution above.
func (m *BracketMatch) Attribution() domain.WinnerAttribution {
	return domain.WinnerAttribution{
		Winner: m.Winner, SideA: m.SideA, SideB: m.SideB,
		WinnerID: m.WinnerID, SideAID: m.SideAID, SideBID: m.SideBID,
	}
}

// BronzeMatchID is the id every 3rd-place match carries. It hangs off
// Bracket.ThirdPlaceMatch rather than sitting in Rounds (see that field), so
// code that must recognise the bronze compares against this rather than
// re-spelling the literal.
const BronzeMatchID = "m-bronze"

type Bracket struct {
	Rounds [][]BracketMatch `json:"rounds"`
	// Preview marks a bracket whose leaves are pool-origin PLACEHOLDERS
	// (e.g. "Pool A 1st") rather than resolved players. It is generated on a
	// mixed (Pools + Knockout) competition at draw time so the operator can
	// see the elimination structure that the pools feed, mirroring the Excel
	// Tree sheet. A preview bracket is read-only: the actual knockout is
	// played in the separate knockout competition created from this source.
	Preview bool `json:"preview,omitempty"`
	// ThirdPlaceMatch is the optional 3rd-place (bronze) knockout match. It is a
	// SIBLING field rather than a row in Rounds: Rounds is power-of-two,
	// position-encoded (propagateBracketWinner advances winner i into
	// Rounds[rIdx+1][i/2]), so splicing a bronze match into that geometry would
	// corrupt advancement math. The pointer + omitempty keeps bracket.json
	// backward-compatible: nil for every existing/kendo bracket. Generated only
	// for naginata competitions with a real semifinal round (len(Rounds) >= 2);
	// its ID is always BronzeMatchID, and its sides are filled from the two
	// semifinal losers by propagateBracketWinner.
	ThirdPlaceMatch *BracketMatch `json:"thirdPlaceMatch,omitempty"`
	// DrawOrder holds participant ids in bracket-position order, top of the
	// tree to the bottom (shiaijo A's block first), byes skipped: a number
	// belongs to a position in the draw, and index+1 is that position's
	// counter. Stamped ONLY by a standalone knockout draw (generateKnockout,
	// bracket.go), from the order helper.StandardSeeding returns; a mixed
	// (Pools + Knockout) competition's bracket never carries it, since its
	// competitors are already numbered pool by pool at the pool draw
	// (helper.NumberPools) and this field would be a second, redundant
	// numbering of the same roster. engine.NumberKnockoutParticipants is the
	// one reader (bc-pnum ruling 2): a legacy bracket.json written before
	// this field existed has no draw order and yields NO numbers, by design;
	// there is no name-based fallback.
	DrawOrder []string `json:"drawOrder,omitempty"`
	// TimesSettled records that the load-time repair of old scheduling
	// (Bracket.RestampRoundsFromFeeders) owes this bracket's times nothing:
	// the draw that built it scheduled every court in match-number order
	// (engine.buildBracketFromDraw), or the repair has already run on it
	// once, handing the times out again or, when play had already started,
	// leaving them as they were. The repair runs only while it is false, so
	// a time the operator moves afterwards is never taken back: moving a
	// match up the court queue only swaps two times, and without this record
	// the repair could not tell that swap from the old scheduler's storage
	// order. Absent on a bracket written before it existed, which is exactly
	// the bracket the repair is for.
	TimesSettled bool `json:"timesSettled,omitempty"`
}

type Announcement struct {
	ID        string    `json:"id" yaml:"id"`
	Message   string    `json:"message" yaml:"message"`
	SentAt    time.Time `json:"sentAt" yaml:"sent_at"`
	ExpiresAt time.Time `json:"expiresAt" yaml:"expires_at"`
}

// HeldReasonCourtResult is the wire code (heldReason) of a result held because
// the court's result replaced it (bc-sseq FR8): a later-stamped result from the
// court console of the tablet that runs the match's shiaijo, which never saw
// it. The result is kept in the match's history.
const HeldReasonCourtResult = "court_result"

// HeldReasonBuiltOn is the wire code (heldReason) of a court result held
// because other matches were already built on the result it would replace
// (bc-sseq FR8, engine.holdBuiltOnResult): a later Swiss round was paired from
// it, a tie-break or representative row was added from the standings it fed,
// or the competition has finished. The court's result is kept in the match's
// history, and the operator corrects from the note. Only a write with the
// court's standing is held so; an ordinary device's late result keeps today's
// rules.
const HeldReasonBuiltOn = "downstream_built_on"

// ClearRequestFields drops the fields that belong to ONE write and never to
// the match it is stored as: Changed, WriteDoor, Merge, ClearsWithdrawal, the
// write's tag (WriteID, Basis, WriteSession) and the court's standing.
// The ONE list of them, called on every stored copy (the pool write's
// whole-struct overwrite and every pool-match copy the store hands out), so a
// writer building its write from a stored match never inherits another
// write's groups, door, merge report or instruction to replace a ruling.
func (m *MatchResult) ClearRequestFields() {
	m.Changed, m.WriteDoor, m.Merge, m.LineupWarning = nil, "", nil, ""
	m.ClearsWithdrawal = false
	m.WriteID, m.Basis, m.WriteSession = "", nil, ""
	m.CourtStanding = false
}

// ClearDerivedScoreFields drops what only the score replay derives (bc-evts):
// the mark ids, the match's and every bout's, the event-log version and the
// highest event seq the log holds per device session, the taps it turned
// away and the result the court's result replaced; and what only the engine
// settles, when the match started and the answer kept beside it. The HTTP
// doors that bind a whole MatchResult from a body (/score, each bulk-score
// entry) call it as they bind, so no client can name a mark, claim a version
// or a seq, or say when a match started; the engine stores the first group only
// from the replay's own write, and the start from the match's status.
func (m *MatchResult) ClearDerivedScoreFields() {
	m.MarkIDs, m.ScoreVersion, m.EventSeqs, m.TurnedAway = nil, 0, nil, nil
	m.ReplacedResult = nil
	m.StartedAt, m.EndedPause = 0, false
	for i := range m.SubResults {
		m.SubResults[i].MarkIDs = nil
	}
}
