package state

import (
	"bytes"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
)

func (s *Store) ListCompetitions() ([]string, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	entries, err := s.root.readDir(filepath.Join(s.folder, "competitions"))
	if err != nil {
		return nil, err
	}

	var ids []string
	for _, entry := range entries {
		if entry.IsDir() {
			ids = append(ids, entry.Name())
		}
	}
	return ids, nil
}

func (s *Store) LoadCompetition(id string) (*Competition, error) {
	if err := ValidateCompetitionID(id); err != nil {
		return nil, fmt.Errorf("invalid competition ID: %w", err)
	}

	data, err := s.loadCached(id, "config.md", s.parseCompetitionFile)
	if err != nil {
		return nil, err
	}
	if data == nil {
		return nil, nil
	}
	return adoptDirectoryID(s.copyCompetition(data.(*Competition)), id), nil
}

// adoptDirectoryID fills a record's ID from the directory it was loaded from
// when the file itself carries none. Applied to the COPY the loaders hand out,
// never to the cached struct.
//
// The directory IS the identity: ids are name slugs and every other path in the
// store keys off the folder, so a config.md with no `id:` is missing something
// the caller already knows. Without this, such a record reaches callers with an
// empty ID, so anything keyed on comp.ID misbehaves, and the convergence pass
// (upgradeCompetitionFormatLocked) has to skip the file because it cannot tell
// where a save would land.
//
// A MISMATCHED id is deliberately left alone. That is two competing claims, and
// adopting one would silently rewrite a record's identity -- the bug that wrote
// a copied folder's contents over the competition it was copied from. A blank
// id has no competing claim, so adopting the directory is unambiguous.
func adoptDirectoryID(c *Competition, compID string) *Competition {
	if c != nil && c.ID == "" {
		c.ID = compID
	}
	return c
}

// competitionParses counts the parses of a config.md read from disk, for the
// tests that pin the locked loader to the parsed-file cache
// (locked_cache_test.go). parseCompetitionBytes alone (restore's archive check)
// does not count.
var competitionParses atomic.Int64

func (s *Store) parseCompetitionFile(path string) (any, error) {
	raw, err := s.root.readFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	competitionParses.Add(1)
	c, err := parseCompetitionBytes(raw)
	if err != nil {
		return nil, &settingsParseError{err: err}
	}
	return c, nil
}

// settingsParseError marks a config.md that was read but would not parse, so
// a caller can tell the competition's own settings from a fault reading them
// (IsSettingsUnparseable). Its message is the parser's own.
type settingsParseError struct{ err error }

func (e *settingsParseError) Error() string { return e.err.Error() }
func (e *settingsParseError) Unwrap() error { return e.err }

// IsSettingsUnparseable reports whether a LoadCompetition error is the
// competition's config.md itself, read but not parseable, as opposed to any
// other fault (reading the file, the id, the store).
func IsSettingsUnparseable(err error) bool {
	var p *settingsParseError
	return errors.As(err, &p)
}

// parseCompetitionBytes is config.md's parse from bytes, the one the disk
// loader above calls once it has read the file. The restore's archive check
// (restore.go) calls it on an archive's bytes before anything is staged.
func parseCompetitionBytes(raw []byte) (*Competition, error) {
	var c Competition
	if err := parseFrontMatter(raw, &c); err != nil {
		return nil, err
	}
	// Every reader of config.md ON DISK funnels through here -- LoadCompetition,
	// loadCompetitionLocked and UpdateCompetitionChanged all reach it through
	// parseCompetitionFile. The one exception is storeTx.LoadCompetition's
	// read-your-own-writes branch, which parses bytes STAGED EARLIER IN THE SAME
	// TRANSACTION with parseFrontMatter directly (transactions.go). That is safe
	// rather than a hole: those bytes were serialised by
	// saveCompetitionChangedLocked, which folds first, so they cannot carry a
	// retired value. Do not restate it as "every reader" -- if that branch ever
	// starts parsing bytes it did not write, it needs this fold too.
	foldRetiredCompetitionValues(&c)
	// Single funnel for every competition read, so a config.md written before
	// per-phase seconds existed is normalized exactly once, at the boundary,
	// and an out-of-band value hand-edited into the file is pinned rather than
	// served through. See normalizeStoredDurations.
	//
	// NORMALIZATION CONTRACT for the whole codebase: anything handed out by
	// Store.LoadCompetition / loadCompetitionLocked (and, for tournaments,
	// LoadTournament, which calls ApplyTournamentDefaults itself) is already
	// canonical. Consumers must NOT re-apply defaults "just in case": that
	// duplication is what made it unclear where the invariant actually lived.
	// The single exception is a function that is exported AND takes raw structs
	// instead of loading them, which therefore has no store guarantee to lean
	// on; engine.EstimateForCounts is the only one today and says so at its
	// call site.
	normalizeStoredDurations(&c)
	return &c, nil
}

// foldRetiredCompetitionValues folds retired wire values (bc-terminology
// commit 1: playoffs -> knockout) onto their canonical equivalents, in place.
// It is the only place allowed to recognise the literal "playoffs" string for
// config.md. It cannot fail and needs no lock and no I/O. parseCompetitionBytes
// calls it on every read, and saveCompetitionChangedLocked before it writes, so
// the file converges the next time anything saves this record and the body the
// save publishes to the cache equals a fresh parse of the bytes it wrote.
func foldRetiredCompetitionValues(c *Competition) {
	const legacyFormatValue = "playoffs"
	if c.Format == legacyFormatValue {
		c.Format = CompFormatKnockout
	}
	if c.Status == CompetitionStatus(legacyFormatValue) {
		c.Status = CompStatusKnockout
	}
}

// storedCompetition is the copy of c that saveCompetitionChangedLocked
// publishes to the cache: what a fresh parse of the bytes it wrote gives, so a
// reader served from the cache (a transaction included) sees exactly what a
// re-read of the file would. The fields config.md never holds (yaml:"-") are
// left out, a nil Courts is the empty list the file reads back as (`courts`
// has no omitempty, so it is written `[]` either way), and an empty omitempty
// slice or map, which the file omits, reads back as nil. c itself is left as
// the caller has it.
func (s *Store) storedCompetition(c *Competition) *Competition {
	pub := s.copyCompetition(c)
	pub.Players = nil
	pub.RosterVersion = ""
	pub.ConfigVersion = ""
	if pub.Courts == nil {
		pub.Courts = []string{}
	}
	if len(pub.FightingSpiritAwards) == 0 {
		pub.FightingSpiritAwards = nil
	}
	if len(pub.RoundLineupsGiven) == 0 {
		pub.RoundLineupsGiven = nil
	}
	if len(pub.RoundLineupsLegacy) == 0 {
		pub.RoundLineupsLegacy = nil
	}
	return pub
}

func (s *Store) copyCompetition(c *Competition) *Competition {
	if c == nil {
		return nil
	}
	cp := *c
	if c.Courts != nil {
		cp.Courts = make([]string, len(c.Courts))
		copy(cp.Courts, c.Courts)
	}
	if c.Players != nil {
		cp.Players = make([]domain.Player, len(c.Players))
		copy(cp.Players, c.Players)
		for i := range cp.Players {
			cp.Players[i].Metadata = slices.Clone(c.Players[i].Metadata)
		}
	}
	cp.FightingSpiritAwards = slices.Clone(c.FightingSpiritAwards)
	if c.TwoThirdPlaces != nil {
		v := *c.TwoThirdPlaces
		cp.TwoThirdPlaces = &v
	}
	cp.RoundLineupsGiven = cloneRoundLineupsGiven(c.RoundLineupsGiven)
	cp.RoundLineupsLegacy = slices.Clone(c.RoundLineupsLegacy)
	return &cp
}

// SaveCompetitionChanged persists c and reports whether the on-disk content
// actually changed. Use this instead of SaveCompetition when you need to gate
// a broadcast on a real mutation.
func (s *Store) SaveCompetitionChanged(c *Competition) (bool, error) {
	if err := ValidateCompetitionID(c.ID); err != nil {
		return false, fmt.Errorf("invalid competition ID: %w", err)
	}

	mu, lockErr := s.lockCompWrite(c.ID)
	if lockErr != nil {
		return false, lockErr
	}
	defer mu.Unlock()

	return s.saveCompetitionChangedLocked(c, s.directWrite)
}

func (s *Store) SaveCompetition(c *Competition) error {
	_, err := s.SaveCompetitionChanged(c)
	return err
}

// loadCompetitionLocked reads the competition record through the parsed-file
// cache WITHOUT acquiring the per-competition lock. Caller MUST already hold
// the per-comp lock, for writing (typically via WithTransaction) or for
// reading (withZekkenNameLocked's roster loads). It hands out a copy, so a
// caller may change what it gets without reaching the cache.
//
// It used to bypass the cache, on the reasoning that the cache's mtime could
// lag a concurrent writer. Under the competition lock no in-process writer can
// run, and every one publishes its body (saveCompetitionChangedLocked) or
// invalidates before releasing that lock, so the mtime only has to catch an
// edit from outside the app, which it does here exactly as for LoadCompetition
// (loadCachedLocked).
//
// Returns (nil, nil) when no file exists for compID, mirroring
// LoadCompetition's "missing == nil" contract.
func (s *Store) loadCompetitionLocked(compID string) (*Competition, error) {
	if err := ValidateCompetitionID(compID); err != nil {
		return nil, fmt.Errorf("invalid competition ID: %w", err)
	}
	parsed, err := s.loadCachedLocked(compID, "config.md", s.parseCompetitionFile)
	if err != nil {
		return nil, err
	}
	if parsed == nil {
		return nil, nil
	}
	c, _ := parsed.(*Competition)
	return adoptDirectoryID(s.copyCompetition(c), compID), nil
}

// reloadCompetitionLocked parses config.md from disk whatever the cache holds,
// publishes that parse to the cache the way a cache miss in loadCachedLocked
// does (the mtime read before the parse, no version bump), and answers a copy.
// Caller MUST hold the per-comp write lock. Returns (nil, nil) when no file
// exists for compID.
func (s *Store) reloadCompetitionLocked(compID string) (*Competition, error) {
	cache := s.getFileCache(compID, "config.md")
	cache.mu.Lock()
	mtime := s.FileMtime(compID, "config.md")
	parsed, err := s.parseCompetitionFile(s.compPath(compID, "config.md"))
	if err != nil {
		cache.mu.Unlock()
		return nil, err
	}
	cache.data = parsed
	cache.mtime = mtime
	cache.mu.Unlock()
	if parsed == nil {
		return nil, nil
	}
	c, _ := parsed.(*Competition)
	return adoptDirectoryID(s.copyCompetition(c), compID), nil
}

// saveCompetitionLocked persists c WITHOUT acquiring the per-competition
// lock. Caller MUST already hold the per-comp lock. Thin void wrapper
// around saveCompetitionChangedLocked for callers (like WithTransaction)
// that only care about the success-or-error signal, not the changed bool.
//
// The write parameter selects direct-to-disk vs WAL-capturing semantics;
// see saveCompetitionChangedLocked for the contract.
func (s *Store) saveCompetitionLocked(c *Competition, write writeFn) error {
	if err := ValidateCompetitionID(c.ID); err != nil {
		return fmt.Errorf("invalid competition ID: %w", err)
	}
	_, err := s.saveCompetitionChangedLocked(c, write)
	return err
}

// saveCompetitionChangedLocked persists c to disk and refreshes the
// cache. Caller MUST hold the per-competition lock
// (s.getCompLock(c.ID)). Used by both SaveCompetitionChanged (which
// takes the lock) and UpdateCompetitionChanged (which holds the lock
// across load + transform + save).
//
// The write parameter routes the actual file write: directWrite
// (default) goes straight to atomicWriteFile, while a WAL-capturing
// writer (from storeTx) stages the bytes for deferred commit. See
// saveBracketLocked for the cache-refresh rationale that applies
// equally here (T211/T212).
func (s *Store) saveCompetitionChangedLocked(c *Competition, write writeFn) (bool, error) {
	// mkdirAll of a folder that is not there drops its held root first
	// (dataRoot), so a root held on a folder removed by hand never outlives the
	// one made here; a folder already there keeps its root.
	if err := s.root.mkdirAll(s.compPath(c.ID), 0700); err != nil {
		return false, err
	}

	// Normalize in place before serializing. parseCompetitionFile normalizes on
	// read, but the read path is not the only way a competition enters the
	// store: an in-process caller can hand us a struct carrying the retired
	// whole-minute fields or an out-of-band seconds value, and this function
	// both writes the bytes and seeds the cache with them. Normalizing here as
	// well makes "a stored duration is canonical and in band" true at every
	// entry point, rather than only for values that came off disk. Idempotent,
	// so the read-path call is not undone. The retired wire values fold here for
	// the same reason.
	normalizeStoredDurations(c)
	foldRetiredCompetitionValues(c)

	path := s.compPath(c.ID, "config.md")
	newData, err := writeFrontMatter(c)
	if err != nil {
		return false, err
	}

	if existing, rerr := s.root.readFile(path); rerr == nil && bytes.Equal(existing, newData) {
		return false, nil
	}

	if err := write(path, newData, 0600); err != nil {
		return false, err
	}

	cache := s.getFileCache(c.ID, "config.md")
	cache.mu.Lock()
	cache.data = s.storedCompetition(c)
	cache.mtime = s.FileMtime(c.ID, "config.md")
	cache.mu.Unlock()
	// Bumped AFTER the bytes land and the cache is refreshed: the standings
	// cache keys on config.md too (the competition record selects the scoring
	// mode and the format), and mtime alone cannot tell two saves inside one
	// clock tick apart.
	s.bumpFileVersion(c.ID, "config.md")

	// mp-p7n / Copilot PR #185 round-9: the participant loader derives
	// its id-strip decision from Competition.HasParticipantIDs, so a
	// config write (notably the deferred HasParticipantIDs=true flip)
	// must invalidate the participant caches; otherwise a coarse-
	// timestamp filesystem could leave the summed cache mtime unchanged
	// and keep serving a stale "no-IDs" (column-shifted) parse.
	// Deterministic regardless of mtime granularity.
	s.invalidateParticipantCaches(c.ID)

	return true, nil
}

// UpdateCompetitionChanged atomically loads the competition with id,
// calls transform with the loaded record (which may be nil if no file
// exists yet), and if transform returns a non-nil *Competition
// persists it. Returns (changed, err) where changed reports whether
// the on-disk content actually differs from the prior version (same
// semantics as SaveCompetitionChanged). The entire load + transform
// + save sequence runs under the per-competition lock so concurrent
// calls serialize correctly without losing each other's mutations.
//
// transform's return value selects what to save:
//   - return current (after mutating in place), nil → save the mutated
//     record
//   - return a NEW *Competition, nil → save that (use this for the
//     PUT-create case where current is nil and the body becomes the
//     new on-disk state)
//   - return nil, nil → skip the save (no-op, used when the
//     precondition the caller wanted to commit on is no longer true)
//   - return _, err → propagate the error unchanged; no save
//
// Pre-atomic-primitive, handlers and engine code called LoadCompetition
// + SaveCompetitionChanged sequentially with no shared lock between
// the two calls. A concurrent writer could change the on-disk state
// between Load and Save; the late save would clobber that change with
// stale data. Specific failure modes this fix closes:
//   - POST /invalidate vs. concurrent score-save's MaybeAutoCompletePools:
//     admin's "invalid" status overwritten back to "complete" (or
//     vice versa).
//   - PUT /competitions/:id uniqueness-check race: two new competitions
//     with the same name both pass the check and both land.
//   - StartCompetition vs. concurrent edit of the same competition.
//
// IMPORTANT: transform runs while this method holds the per-competition
// lock. It MUST NOT call any other Store method that acquires the same
// lock (SaveCompetition, SaveCompetitionChanged, SaveParticipants,
// SavePools, SaveBracket, SavePoolMatches, recursive
// UpdateCompetitionChanged / UpdateBracket / UpdatePoolMatchByID, etc.);
// `sync.Mutex` is non-recursive and would deadlock. For cross-file
// operations (e.g. participants save), perform them AFTER
// UpdateCompetitionChanged returns.
func (s *Store) UpdateCompetitionChanged(id string, transform func(current *Competition) (*Competition, error)) (bool, error) {
	if err := ValidateCompetitionID(id); err != nil {
		return false, fmt.Errorf("invalid competition ID: %w", err)
	}

	mu, lockErr := s.lockCompWrite(id)
	if lockErr != nil {
		return false, lockErr
	}
	defer mu.Unlock()

	// Load directly under the lock (bypass the cached path; the per-comp lock
	// is what coordinates with the save below). Unlike the locked loader, this
	// load-mutate-save body keeps re-reading the file, so the transform decides
	// from the bytes as they are now, whatever the cache holds. The parse is
	// then published as a cache miss would publish it (no version bump: the
	// bytes did not change here), so a no-op transform leaves the cache
	// agreeing with the file for the readers that follow; the transform gets a
	// copy it may change.
	current, err := s.reloadCompetitionLocked(id)
	if err != nil {
		return false, err
	}

	desired, err := transform(current)
	if err != nil {
		return false, err
	}
	if desired == nil {
		// Transform signaled no-op (either because there's nothing to
		// save or because the precondition fell through). Skip save.
		return false, nil
	}
	// Defensive: ensure ID on the persisted record matches the path
	// we're locking on. Caller may have constructed a new record
	// without setting ID.
	desired.ID = id
	return s.saveCompetitionChangedLocked(desired, s.directWrite)
}

// UpdateCompetitionChangedTx is UpdateCompetitionChanged inside a store
// transaction: transform is handed the transaction handle as well as the
// stored competition, so it can stage other files (a re-timed draw) that
// commit together with the config or not at all. A transform that returns a
// nil competition, or an error, stages nothing it has not already staged
// itself; an error discards everything staged. It reports whether the config
// bytes changed. transform must not call a public Store method.
func (s *Store) UpdateCompetitionChangedTx(id string, transform func(tx StoreTx, current *Competition) (*Competition, error)) (bool, error) {
	changed := false
	err := s.WithTransaction(id, func(tx StoreTx) error {
		current, err := tx.LoadCompetition(id)
		if err != nil {
			return err
		}
		desired, err := transform(tx, current)
		if err != nil || desired == nil {
			return err
		}
		desired.ID = id
		changed, err = tx.SaveCompetitionChanged(desired)
		return err
	})
	return changed, err
}

// allowedDrawFiles is the set of artifact filenames that DiscardDraw may
// delete. The allowlist prevents a future caller from passing a user-
// controlled value and gaining an arbitrary-file-deletion primitive inside
// the data directory.
var allowedDrawFiles = map[string]struct{}{
	"pools.csv":        {},
	"pool-matches.csv": {},
	"bracket.json":     {},
}

// DeleteCompetitionFile removes a single draw artifact from a competition
// directory. Returns nil when the file does not exist (idempotent delete).
// Only filenames in the allowedDrawFiles set are accepted.
func (s *Store) DeleteCompetitionFile(id, filename string) error {
	if err := ValidateCompetitionID(id); err != nil {
		return fmt.Errorf("invalid competition ID: %w", err)
	}
	// Validate filename to prevent path traversal. The allowedDrawFiles
	// allowlist below is the primary guard; this check is a belt-and-
	// suspenders defence that also catches empty strings and dotdot segments
	// before reaching the map lookup.
	if filename == "" || filepath.Base(filename) != filename {
		return fmt.Errorf("invalid filename: %q", filename)
	}
	if _, ok := allowedDrawFiles[filename]; !ok {
		return fmt.Errorf("DeleteCompetitionFile: filename %q is not an allowed draw artifact", filename)
	}
	mu, lockErr := s.lockCompWrite(id)
	if lockErr != nil {
		return lockErr
	}
	defer mu.Unlock()
	path := s.compPath(id, filename)
	if err := s.root.remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	// Discarding a draw artifact (pool-matches.csv among them) changes derived
	// state just as a write does, so move the version counter here too.
	s.bumpFileVersion(id, filename)
	return nil
}

// QuarantineCompetitionFile renames a competition artifact out of the way,
// to "<name>.corrupt-<UTC timestamp>", and reports the name it was given.
//
// It exists so "reset this broken file" never means "delete the operator's
// data". A file that will not parse is the only remaining record of whatever
// it described, and because it will not parse NOTHING can say how much that
// is: a delete would be asking an organiser mid tournament to discard an
// unknown amount of their own tournament record, with no way to warn them how
// much and no way back. Renaming keeps the bytes for a later repair, or for
// someone who can read them by hand, and still unblocks the competition now.
//
// The quarantined copy is deliberately left in the competition directory
// rather than a hidden folder: the organiser is already looking there, and a
// file called bracket.json.corrupt-20260822-140301 explains itself.
//
// Returns the new base name. A missing source file is an error here, unlike
// the idempotent delete above: quarantining nothing means the caller's
// premise (this file is broken) was already false.
func (s *Store) QuarantineCompetitionFile(id, filename string) (string, error) {
	if err := ValidateCompetitionID(id); err != nil {
		return "", fmt.Errorf("invalid competition ID: %w", err)
	}
	// Same two-layer guard as DeleteCompetitionFile: this takes a filename, so
	// it must not become an arbitrary-rename primitive inside the data folder.
	if filename == "" || filepath.Base(filename) != filename {
		return "", fmt.Errorf("invalid filename: %q", filename)
	}
	if _, ok := allowedDrawFiles[filename]; !ok {
		return "", fmt.Errorf("QuarantineCompetitionFile: filename %q is not an allowed draw artifact", filename)
	}

	mu, lockErr := s.lockCompWrite(id)
	if lockErr != nil {
		return "", lockErr
	}
	defer mu.Unlock()

	path := s.compPath(id, filename)
	if _, err := s.root.stat(path); err != nil {
		return "", err
	}
	// Second granularity is enough to name a file an operator will read, but
	// two quarantines inside one second must not collide and silently destroy
	// the first -- the one thing this function exists to prevent. Probe for a
	// free name rather than overwriting.
	stamp := time.Now().UTC().Format("20060102-150405")
	target := filename + ".corrupt-" + stamp
	for i := 2; ; i++ {
		if _, err := s.root.stat(s.compPath(id, target)); os.IsNotExist(err) {
			break
		}
		target = fmt.Sprintf("%s.corrupt-%s-%d", filename, stamp, i)
	}
	if err := s.root.rename(path, s.compPath(id, target)); err != nil {
		return "", err
	}
	// The artifact is gone from its name, which changes derived state exactly
	// as a write or a delete does.
	s.bumpFileVersion(id, filename)
	return target, nil
}

func (s *Store) DeleteCompetition(id string) error {
	if err := ValidateCompetitionID(id); err != nil {
		return fmt.Errorf("invalid competition ID: %w", err)
	}

	mu, lockErr := s.lockCompWrite(id)
	if lockErr != nil {
		return lockErr
	}
	defer mu.Unlock()

	// A recreated same-ID competition must be re-checked for legacy shapes
	// (its files are new); drop the once-per-process upgrade mark with it, and
	// the mark that its bracket's refusal was already logged.
	s.legacyUpgraded.Delete(id)
	s.bracketRoundsRefusalLogged.Delete(id)

	// overrides.json is the one file in this directory whose writers serialize
	// on the store-wide s.mu rather than the per-competition lock, so the lock
	// above does not exclude them. Take s.mu as well, or a SaveRankOverride
	// interleaving with the RemoveAll below leaves competitions/<id>/ holding a
	// lone overrides.json: a competition that ListCompetitions still reports and
	// whose stale overrides a same-named recreation would adopt.
	//
	// Lock order is compLock then s.mu, never the reverse. That is safe because
	// s.mu is a sink: no function that holds it ever acquires a per-competition
	// lock (verified across ListCompetitions, the tournament writers and the
	// overrides paths), so this edge cannot close a cycle.
	//
	// Moving overrides onto the per-competition lock instead would be the
	// tidier-looking fix and is WRONG: computeStandingsFrom runs inside
	// WithTransaction (which already holds that lock) and reads overrides
	// through e.store.LoadOverrides, so it would self-deadlock the live scoring
	// path on a non-reentrant mutex.
	s.mu.Lock()
	defer s.mu.Unlock()

	// Removing the folder itself drops its held root under the entry's write
	// lock (dataRoot.removeAll), so the next call opens whatever is there then.
	if err := s.root.removeAll(s.compPath(id)); err != nil {
		return err
	}
	// Deliberately NOT compCache.Delete(id): that would reset this competition's
	// version counters to 0, and IDs are name slugs, so recreating a competition
	// with the same name would inherit a fresh-looking token set and could match
	// a cache entry left over from the deleted one. Clear the bodies, keep the
	// counters climbing.
	s.discardCompCacheBodies(id)
	s.compMu.Delete(id)

	// Competition ids are name slugs, so a recreated competition with the same
	// name would otherwise inherit the deleted one's print records. Lock order
	// is s.mu then s.tournamentMu.
	s.tournamentMu.Lock()
	dropErr := s.dropPrintRecordsOfLocked(id)
	s.tournamentMu.Unlock()
	if dropErr != nil {
		slog.Warn("state: the print records of a deleted competition were not dropped", "id", id, "error", dropErr)
	}
	return nil
}
