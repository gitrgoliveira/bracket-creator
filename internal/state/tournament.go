package state

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/google/uuid"
	"gopkg.in/yaml.v3"
)

func (s *Store) LoadTournament() (*Tournament, error) {
	s.tournamentMu.RLock()
	path := filepath.Clean(filepath.Join(s.folder, "tournament.md"))
	info, err := s.root.stat(path)
	if err != nil {
		if os.IsNotExist(err) {
			s.tournamentMu.RUnlock()
			s.tournamentMu.Lock()
			defer s.tournamentMu.Unlock()
			s.cachedTourn = nil
			s.tournMtime = 0
			return nil, nil
		}
		s.tournamentMu.RUnlock()
		return nil, err
	}

	mtime := info.ModTime().UnixNano()
	if s.cachedTourn != nil && s.tournMtime == mtime {
		t := s.copyTournament(s.cachedTourn)
		s.tournamentMu.RUnlock()
		return t, nil
	}
	s.tournamentMu.RUnlock()

	s.tournamentMu.Lock()
	defer s.tournamentMu.Unlock()

	// Re-check after acquiring write lock
	info, err = s.root.stat(path)
	if err != nil {
		if os.IsNotExist(err) {
			s.cachedTourn = nil
			s.tournMtime = 0
			return nil, nil
		}
		return nil, err
	}
	mtime = info.ModTime().UnixNano()
	if s.cachedTourn != nil && s.tournMtime == mtime {
		return s.copyTournament(s.cachedTourn), nil
	}

	data, err := s.root.readFile(path)
	if err != nil {
		return nil, err
	}

	var t Tournament
	if err := parseFrontMatter(data, &t); err != nil {
		// If it's not a front-matter file, return a default tournament with
		// well-known field values. ApplyTournamentDefaults below will
		// normalise any remaining zero-valued fields (Mode, schedule tuning).
		t = Tournament{
			Name:  "New Tournament",
			Date:  time.Now().Format("02-01-2006"),
			Venue: "Venue TBA",
		}
	}
	// Apply canonical defaults for both the successful-parse and fallback
	// branches so the returned tournament is always fully normalised:
	// Mode="officiated", DurationDays=1, ClockToElapsedMultiplier=1.5,
	// SlowestCourtBufferPct=10. ApplyTournamentDefaults is idempotent and
	// safe to call even when the fields already carry explicit values.
	// Fix 3332701952: previously only the successful-parse branch called
	// this, leaving the fallback tournament with Mode=="" and zero schedule
	// fields that would omit mode from JSON responses.
	normalizeCachedTournament(&t)

	s.cachedTourn = &t
	s.tournMtime = mtime

	return s.copyTournament(s.cachedTourn), nil
}

// normalizeCachedTournament is what every tournament put in the cache goes
// through, so a cache hit answers what a disk parse would: the canonical
// defaults, and an unknown Mode (a manual edit of tournament.md that
// ApplyTournamentDefaults, which only fills an empty one, leaves alone)
// read as officiated, so an unsupported string never leaks into a JSON
// response and breaks the enum contract.
func normalizeCachedTournament(t *Tournament) {
	ApplyTournamentDefaults(t)
	if t.Mode != TournamentModeOfficiated && t.Mode != TournamentModeSelfRun {
		t.Mode = TournamentModeOfficiated
	}
}

func (s *Store) copyTournament(t *Tournament) *Tournament {
	if t == nil {
		return nil
	}
	cp := *t
	if t.Courts != nil {
		cp.Courts = make([]string, len(t.Courts))
		copy(cp.Courts, t.Courts)
	}
	if t.Contacts != nil {
		cp.Contacts = make([]TournamentContact, len(t.Contacts))
		copy(cp.Contacts, t.Contacts)
	}
	if t.Pauses != nil {
		cp.Pauses = make([]Pause, len(t.Pauses))
		for i, p := range t.Pauses {
			p.Courts = slices.Clone(p.Courts)
			cp.Pauses[i] = p
		}
	}
	cp.Posters = t.Posters.Clone()
	return &cp
}

// seedTournamentCache refreshes the in-memory tournament cache after a
// successful write. Caller MUST hold s.tournamentMu.
//
// It seeds a NORMALIZED COPY and bumps the mtime in one step, because the two
// must move together. The mtime bump is what makes the next LoadTournament a
// cache hit, and LoadTournament serves s.cachedTourn verbatim on a hit; so
// seeding the raw struct while bumping the mtime is precisely the bug this
// pairing exists to prevent. That combination made the next load return
// ClockToElapsedMultiplier=0 / Mode="" / Courts=nil, while the SAME file read
// after a restart returned the canonical values, because the disk-parse path
// applies defaults. Two readers, same bytes, different answers. A zero
// multiplier collapses perMatchElapsed to 0, which the scheduler's 1-minute
// floor then pins at 1 minute per match: silently wrong estimates, no error.
// Keeping both halves here means a third save path cannot bump one without
// the other.
//
// A copy, not the caller's pointer: the cache must not alias a struct the
// caller can still mutate, and normalizing must not be a side effect of Save.
// The on-disk bytes are deliberately left alone; the disk-parse path already
// normalizes, so both readers agree without rewriting files.
func (s *Store) seedTournamentCache(t *Tournament, path string) {
	cp := s.copyTournament(t)
	normalizeCachedTournament(cp)
	s.cachedTourn = cp
	if info, err := s.root.stat(path); err == nil && info != nil {
		s.tournMtime = info.ModTime().UnixNano()
	}
}

// SaveTournamentChanged persists t and reports whether the on-disk content
// actually changed. Use this instead of SaveTournament when you need to gate
// a broadcast on a real mutation.
func (s *Store) SaveTournamentChanged(t *Tournament) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.tournamentMu.Lock()
	defer s.tournamentMu.Unlock()

	path := filepath.Clean(filepath.Join(s.folder, "tournament.md"))
	newData, err := writeFrontMatter(t)
	if err != nil {
		return false, err
	}

	if existing, rerr := s.root.readFile(path); rerr == nil && bytes.Equal(existing, newData) {
		return false, nil
	}

	if err := s.atomicWrite(path, newData, 0600); err != nil {
		return false, err
	}

	s.seedTournamentCache(t, path)

	return true, nil
}

func (s *Store) SaveTournament(t *Tournament) error {
	_, err := s.SaveTournamentChanged(t)
	return err
}

// NewTournamentID mints a tournament id: a lowercase UUID v4, the shape
// IsClientUUID accepts.
func NewTournamentID() string {
	return helper.NewUUID4()
}

// derivedTournamentID is the id the load-time migration gives a tournament
// saved before Tournament.ID, at a store's start (ensureTournamentID) and at a
// restore of a backup made before it (stageTournamentMD): a lowercase UUID v4
// made from the tournament's settings, its password and id left out, rather
// than drawn at random. So every copy of one tournament is given the same id:
// a folder copied before the update and opened on two computers, a folder and
// a backup taken from it, one backup restored twice or a restore rolled
// forward after a crash. Two tournaments saved before the id whose settings
// are exactly the same are given the same id; any difference (name, date,
// venue, shiaijo, pauses, ...) gives another.
func derivedTournamentID(t *Tournament) string {
	// A round trip through the front matter is a deep copy, and reads a
	// tournament as it is stored, whichever way it was read.
	data, err := writeFrontMatter(t)
	if err != nil {
		return NewTournamentID()
	}
	var cp Tournament
	if err := parseFrontMatter(data, &cp); err != nil {
		return NewTournamentID()
	}
	ApplyTournamentDefaults(&cp)
	cp.ID = ""
	cp.Password = ""
	norm, err := writeFrontMatter(&cp)
	if err != nil {
		return NewTournamentID()
	}
	sum := sha256.Sum256(append([]byte("bracket-creator tournament id\n"), norm...))
	var b uuid.UUID
	copy(b[:], sum[:16])
	b[6] = (b[6] & 0x0f) | 0x40 // version 4
	b[8] = (b[8] & 0x3f) | 0x80 // RFC 4122 variant
	return b.String()
}

// ensureTournamentID gives a stored tournament that has no id the one its
// settings derive (derivedTournamentID), the load-time migration of
// Tournament.ID: NewStore runs it, so the server, the CLI backup and the CLI
// restore all open a tournament that carries one. No tournament.md, one that
// already names an id, or one whose front matter does not parse
// (LoadTournament answers its default record) is left as it is; a settings
// save rewrites the last, and the next start gives it its id.
func (s *Store) ensureTournamentID() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.tournamentMu.Lock()
	defer s.tournamentMu.Unlock()

	path := filepath.Clean(filepath.Join(s.folder, "tournament.md"))
	data, err := s.root.readFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	var t Tournament
	if perr := parseFrontMatter(data, &t); perr != nil || t.ID != "" {
		return nil
	}
	// The file as it was read, with its id: the legacy keys and every other
	// value are written back unchanged, for the upgrades that own them.
	t.ID = derivedTournamentID(&t)
	newData, err := writeFrontMatter(&t)
	if err != nil {
		return err
	}
	if err := s.atomicWrite(path, newData, 0600); err != nil {
		return err
	}
	s.seedTournamentCache(&t, path)
	return nil
}

// UpdateTournamentChanged atomically loads the current tournament under
// the store's write lock, calls transform(current, desired) which may
// modify desired in place (e.g. to preserve fields from current), and
// - if transform returns nil, persists desired. Returns (changed, err)
// like SaveTournamentChanged.
//
// This is the race-free primitive for "load the existing record, copy
// some fields forward, save the result." Without it, a handler that
// calls LoadTournament + SaveTournamentChanged sequentially has a
// TOCTOU window between the two calls during which a concurrent
// writer can land changes that the load-modify-save then clobbers.
//
// Specifically motivated by the PUT /api/tournament password-preserve
// semantics: when the incoming body sends Password == "", the handler
// must copy the stored Password into the desired record. Two
// concurrent PUTs, one with empty Password (intent: keep), one with
// a new password (intent: change), could race in the old code so
// that the empty-Password PUT's late save clobbers the
// change-Password PUT's earlier save. With this method, the load +
// transform + save sequence is serialized under the store's lock.
//
// `current` is nil ONLY when the tournament.md file does not exist
// yet (first-ever save). When the file exists but parses cleanly,
// `current` holds the parsed record. When the file exists but the
// front matter is corrupt, the load below falls back to a default
// Tournament record (matching LoadTournament's behavior) and that
// default is passed to `transform`,`current` is still non-nil in
// that case. transform must handle both cases. If transform returns
// a non-nil error, no write happens and the error is returned to
// the caller as-is (callers can use errors.Is to discriminate
// validation vs. I/O).
//
// IMPORTANT: transform runs while this method holds both s.mu and
// s.tournamentMu (non-recursive locks). It MUST NOT call back into
// any Store method that acquires either lock, that includes
// LoadTournament, SaveTournament, SaveTournamentChanged, and a
// recursive UpdateTournamentChanged. Deadlock would result. The
// transform should only mutate `desired` (possibly by copying fields
// from `current`) and return; for any cross-resource coordination
// (e.g. updating a competition during a tournament update), perform
// the load BEFORE calling this method and pass the resulting data
// in via a closure over local variables.
func (s *Store) UpdateTournamentChanged(desired *Tournament, transform func(current *Tournament, desired *Tournament) error) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.tournamentMu.Lock()
	defer s.tournamentMu.Unlock()

	path := filepath.Clean(filepath.Join(s.folder, "tournament.md"))

	// Load current under the lock. Mirror LoadTournament's parse
	// fallback so the transform sees the same "default record" view
	// that the rest of the system gets, except return nil when the
	// file doesn't exist (so callers can distinguish "first save" from
	// "subsequent save"; LoadTournament also returns nil in that case).
	var current *Tournament
	if data, rerr := s.root.readFile(path); rerr == nil {
		var t Tournament
		if perr := parseFrontMatter(data, &t); perr == nil {
			migrateLegacyTournament(&t)
			current = &t
		} else {
			// Parse failure: fall back to the same default record
			// LoadTournament constructs, so transform's view is
			// consistent.
			current = &Tournament{
				Name:         "New Tournament",
				Date:         time.Now().Format("02-01-2006"),
				Venue:        "Venue TBA",
				DurationDays: 1,
			}
		}
	} else if !os.IsNotExist(rerr) {
		return false, rerr
	}

	if err := transform(current, desired); err != nil {
		return false, err
	}

	newData, err := writeFrontMatter(desired)
	if err != nil {
		return false, err
	}

	if existing, rerr := s.root.readFile(path); rerr == nil && bytes.Equal(existing, newData) {
		return false, nil
	}

	if err := s.atomicWrite(path, newData, 0600); err != nil {
		return false, err
	}

	s.seedTournamentCache(desired, path)

	return true, nil
}

func parseFrontMatter(data []byte, v interface{}) error {
	content := string(data)
	if !strings.HasPrefix(content, "---") {
		return fmt.Errorf("missing front matter delimiter")
	}

	parts := strings.SplitN(content, "---", 3)
	if len(parts) < 3 {
		return fmt.Errorf("invalid front matter format")
	}

	return yaml.Unmarshal([]byte(parts[1]), v)
}

func writeFrontMatter(v interface{}) ([]byte, error) {
	y, err := yaml.Marshal(v)
	if err != nil {
		return nil, err
	}

	return []byte(fmt.Sprintf("---\n%s---\n", string(y))), nil
}
