package state

import (
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/backup"
	"github.com/gitrgoliveira/bracket-creator/internal/state/wal"
)

var validIDPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]*$`)

type Store struct {
	folder string
	mu     sync.RWMutex

	// root opens every file the store reads or writes, through an os.Root on
	// folder (data_root.go). Opened by init.
	root *dataRoot

	// walDir is "<folder>/.wal", where WithTransaction parks its
	// intent log files (T210/T211/T212). A committed-but-not-applied
	// WAL here is replayed by init() on every NewStore call so a
	// crash between the WAL commit and the target writes can't
	// silently lose the transaction.
	walDir string

	// clock is the store's wall clock for the stamps it writes (stampMember);
	// nil means time.Now. A test sets it to stand still or to step back.
	clock func() time.Time

	// startLineupKept, when set (OnStartLineupKept), is told of each lineup a
	// kachinuki match started with that a transaction kept, once it commits.
	startLineupKept atomic.Pointer[func(compID, teamID, matchID string)]

	// compMu maps competition ID -> *sync.RWMutex for fine-grained locking.
	compMu sync.Map

	// compWrites maps competition ID -> *atomic.Uint64, counting the times
	// its write lock was released (compWriteLock.Unlock). Never deleted, so it
	// stays monotonic across a competition deleted and made again, as
	// FileVersion does. Read by CompetitionWriteToken.
	compWrites sync.Map

	// lineupArrivals holds, per competition, the last stamp LineupArrivalStamp
	// gave there (an *atomic.Int64 by competition id). Per competition (stage
	// 6 review 9, G4): the stamps one competition's lineups.yaml holds order
	// that competition's changes only, so a stamp far ahead in one (a clock
	// stepped back since, a hand-edited file) never moves another's arrival
	// stamps into the future, where an unstamped change would outrank the
	// device changes made after it. Per store: the stamps belong to this
	// store's data folder, so a store opened on another folder starts from
	// that folder's lineups, never from this one's. Never reset, a deleted
	// and recreated competition included: the counter only climbs for the
	// life of the store.
	lineupArrivals sync.Map

	// configWrites counts the moves of any competition's config.md version
	// (fileCache.bump, through bumpFileVersion and invalidate), store-wide.
	// Never reset. Read by ConfigWritesToken.
	configWrites atomic.Uint64

	// keptWAL marks competitions whose transaction log this process kept in
	// .wal after a commit it could not finish (ErrTxCommitted, or a Done that
	// failed). The next write to that competition, and the next read, finish
	// the kept change first (lockCompWrite, settleKeptWALBeforeRead), so
	// nothing builds on files the log is about to replace. Keyed by
	// competition id only: WithTransaction is the one writer of a log, and it
	// is always scoped to one competition.
	keptWAL sync.Map

	// legacyUpgraded marks competitions whose on-disk legacy shapes have been
	// checked (and converted) this process; see legacy_upgrade.go. Cleared on
	// DeleteCompetition so a recreated same-ID competition is re-checked.
	legacyUpgraded sync.Map

	// bracketRoundsRefusalLogged marks competitions whose bracket.json the
	// rounds upgrade has already logged as unwalkable this process
	// (upgradeBracketRoundsLocked), so a re-armed upgrade pass does not repeat
	// the line after every roster write. Cleared on DeleteCompetition.
	bracketRoundsRefusalLogged sync.Map

	// qrProblemLogged holds the bytes of the qr-address.json whose problem the
	// read path last logged (loadPrintRecordsLocked), so a file that stays as
	// it is logs once, not on every page load, refetch and snapshot. Nil once
	// a read finds the file sound.
	qrProblemLogged atomic.Pointer[string]

	// compRenameMu serializes "uniqueness-check + save" sequences across
	// all competitions. Required because per-comp locks alone can't fix
	// the cross-comp AB-BA race: two concurrent renames of different
	// competitions to the same new name each acquire their own comp's
	// write lock, then need to read OTHER comps to do the uniqueness
	// check, which would deadlock pairwise. This coarser mutex covers
	// only the check+save window, not all comp writes, so per-comp
	// operations (score saves, schedule edits, override-rank, etc.)
	// remain concurrent across competitions.
	compRenameMu sync.Mutex

	// courtCheckMu serializes the "cross-comp court-busy check + per-comp
	// match write" sequence so two concurrent match-starts in different
	// competitions on the same court can't both pass the cross-comp check
	// before either commits (TOCTOU). Same pattern as compRenameMu.
	// Lock ordering: courtCheckMu is always acquired BEFORE any per-comp lock.
	courtCheckMu sync.Mutex

	// backupSaveMu serializes SaveBackupFile's check-then-write so concurrent saves cannot both pass the name check.
	backupSaveMu sync.Mutex

	// cache for tournament configuration to avoid redundant disk I/O.
	tournamentMu sync.RWMutex
	cachedTourn  *Tournament
	tournMtime   int64

	// cache for competition-level files
	compCache sync.Map // map[string]*compCache

	announcementStore *AnnouncementStore
}

type compCache struct {
	files sync.Map // map[string]*fileCache
}

type fileCache struct {
	mu    sync.RWMutex
	data  any
	mtime int64

	// version is a monotonic in-process write counter for this file, bumped by
	// bumpFileVersion after every write. It exists because mtime alone is not a
	// sound cache-validity token: filesystem mtimes come from the kernel coarse
	// clock (measured at 1ms granularity here), so two writes landing in the
	// same tick are indistinguishable and a cache keyed only on mtime serves
	// pre-write data afterwards (mp-n6ke). Read atomically, so callers do not
	// need to hold mu.
	version atomic.Uint64

	// storeWrites, when set, is a store-wide counter moved with version
	// (bump). getFileCache sets it to Store.configWrites for config.md, and
	// for no other file.
	storeWrites *atomic.Uint64
}

// bump advances the version and, for config.md, the store-wide
// ConfigWritesToken with it. Every move of a version goes through here
// (bumpFileVersion and invalidate), so the token can never miss one.
func (f *fileCache) bump() {
	f.version.Add(1)
	if f.storeWrites != nil {
		f.storeWrites.Add(1)
	}
}

// invalidate drops the cached body and then advances the version.
//
// The order is the whole point, and it is the same rule bumpFileVersion
// follows: clear first, bump second. Bumping first would let a reader sample
// the new token, then read the still-cached stale body and stamp it as current.
// Both invalidation sites (whole-competition delete, WAL abort) need exactly
// this sequence, so it lives here rather than being open-coded at each.
func (f *fileCache) invalidate() {
	f.mu.Lock()
	f.data = nil
	f.mtime = 0
	f.mu.Unlock()
	f.bump()
}

func NewStore(folder string) (*Store, error) {
	// The folder is kept absolute (and clean) from here on: every path the
	// store builds, and so every path a transaction log records, then names
	// the same file however the folder was typed (-f, TOURNAMENT_DATA_DIR,
	// the "." default) and whatever folder the process was started in. A
	// relative "." also built paths ("competitions/...") that the inside-
	// the-folder check ("./") refused.
	folder, err := filepath.Abs(folder)
	if err != nil {
		return nil, fmt.Errorf("state: data folder: %w", err)
	}
	s := &Store{
		folder:            folder,
		walDir:            filepath.Join(folder, backup.WALDirName),
		announcementStore: NewAnnouncementStore(),
	}

	if err := s.init(); err != nil {
		if s.root != nil {
			err = errors.Join(err, s.root.close())
		}
		return nil, err
	}

	// Runs AFTER init() has released s.mu (ListCompetitions, which this calls,
	// takes its own RLock; calling it while init still held the write lock
	// would deadlock the non-reentrant mutex). See sweepLegacyUpgrades'
	// own doc comment (legacy_upgrade.go) for why a failure here never
	// prevents NewStore from succeeding.
	s.sweepLegacyUpgrades()

	// Before the ceremony upgrade, so the id derives from the settings as a
	// backup of this folder holds them (a restore derives it from the archive
	// before its own upgrade): the write carries the legacy keys along
	// unchanged, for the upgrade that reads them next. A tournament the store
	// could not give an id is still served: with no id, no request is refused
	// as naming another tournament, and the next start tries again.
	if err := s.ensureTournamentID(); err != nil {
		slog.Warn("state: could not give the tournament its id; it is tried again on the next start", "err", err)
	}

	if err := s.upgradeLegacyCeremonies(); err != nil {
		slog.Warn("state: startup ceremony upgrade failed; it runs again on the next start", "err", err)
	}

	return s, nil
}

// ErrStoreClosed is the error every read and write of a closed Store answers.
var ErrStoreClosed = errors.New("state: the tournament folder has been closed")

// Close closes the store's data folder: its root and the root of every
// competition folder it holds (dataRoot.close). From then on every file the
// store reads or writes through its root answers ErrStoreClosed, so a request
// still running when the app switches to another tournament folder fails
// rather than reaching the next folder. A call that was already inside the
// folder when Close ran finishes on the descriptor it holds, which the system
// releases only once that call returns. Calling Close again does nothing and
// answers nil. Close does not wait for writers: the caller stops taking
// requests and waits for those in flight first.
func (s *Store) Close() error {
	return s.root.close()
}

func (s *Store) AnnouncementStore() *AnnouncementStore {
	return s.announcementStore
}

func (s *Store) init() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	// Ensure folder exists. The one folder made by path: the root that
	// keeps every later open inside it is opened on it.
	if err := os.MkdirAll(s.folder, 0700); err != nil {
		return err
	}
	root, err := openDataRoot(s.folder)
	if err != nil {
		return err
	}
	s.root = root

	// Ensure the competitions folder and the WAL directory exist.
	// WithTransaction stages its intent log files under .wal; creating it
	// up-front means the first transaction doesn't have to worry about it.
	// Only a missing one is made: an entry already there that the root
	// cannot use as a folder (a file, or a link out of the data folder) is
	// named by checkDataWritable below, with the remedy that fits it.
	for _, dir := range []struct {
		path string
		perm fs.FileMode
	}{
		{filepath.Join(s.folder, "competitions"), 0o700},
		{s.walDir, 0o750},
	} {
		if _, err := s.root.stat(dir.path); !errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err := s.root.mkdirAll(dir.path, dir.perm); err != nil {
			return err
		}
	}

	// Refuse to start on data the server cannot write (operator decision
	// 2026-10-04): before the WAL replay, which writes too.
	if err := checkDataWritable(s.root); err != nil {
		return err
	}

	// Replay any committed-but-not-finished transactions left over
	// from a previous process. The WAL package's Scan returns one
	// *wal.WAL per persisted intent file in id-sorted order
	// (uniqueWALID's prefix is unix-nanos, so this is commit-time
	// order). For each, run Apply (idempotent atomic-writes, safe
	// to re-run on a WAL that partially applied before the crash)
	// then Done.
	//
	// A log whose content is damaged is set aside and startup goes on;
	// a log that cannot be read, or whose files cannot be checked, or
	// that a later version wrote, refuses startup until it is fixed
	// (operator decisions 2026-11-12, W2 (b), and 2026-11-13, W2 (d)).
	pending, err := wal.Scan(s.walDir, s.directWriteWAL, s.directRemoveWAL, s.directReadWAL)
	var unchecked *wal.WAL // the log marked Unchecked that refuses startup, if any
	if errors.Is(err, wal.ErrUnknownLogVersion) {
		// A log a later release wrote: replaying the others around it could
		// apply a later transaction before it, and skipping it loses it.
		return fmt.Errorf("state: a pending transaction log in %s was written by a later version of the app; start that version to finish it: %w", s.walDir, err)
	}
	if err == nil {
		// A log whose files Scan could not read to check it is handed back
		// marked; at startup it refuses like one Scan could not read at all,
		// whichever competition it names, before anything is replayed.
		for _, w := range pending {
			if uerr := w.Unchecked(); uerr != nil {
				err = uerr
				unchecked = w
				break
			}
		}
	}
	if errors.Is(err, wal.ErrLogUnchecked) && errors.Is(err, errOutsideDataFolder) {
		// A file it names lies outside the data folder: the log was written
		// while the folder had another path, or (an earlier version's
		// relative log) while the app was started from another folder. No
		// access fix cures that; walRestartRemedy names which folder does.
		return fmt.Errorf("state: a pending transaction log in %s %s; %s, or move that log out of .wal to leave its change unapplied: %w", s.walDir, walRestartCause(unchecked), walRestartRemedy(unchecked), err)
	}
	if errors.Is(err, wal.ErrLogUnchecked) {
		// A log that could not be read, or whose files could not be: replaying
		// it might put older content back and skipping it might lose it, so
		// startup waits until the file is fixed (operator decisions
		// 2026-11-12, W2 (b), and 2026-11-13, W2 (d)).
		return fmt.Errorf("state: a pending transaction log in %s, or a file it names, could not be read; fix access to the file named below and start again: %w", s.walDir, err)
	}
	if err != nil {
		// Otherwise Scan only errors on broken ReadDir; treat as "no WAL
		// to replay" but log so the operator notices.
		slog.Warn("state: WAL scan failed at startup; skipping replay",
			"dir", s.walDir, "err", err)
		pending = nil
	}
	for _, w := range pending {
		if w.Invalid() {
			// Damaged content no build can read, so nothing in it can be
			// applied: set aside once (renamed to end in .invalid, which no
			// later scan reads) so startup goes on and does not say it again.
			// A rename that fails refuses startup, as for a stale log, so the
			// line is never logged at every start for the same file.
			slog.Error("state: a pending transaction log is damaged and cannot be replayed; a change saved just before the restart may not have landed. Check the last results entered before the restart and re-enter any that is missing.",
				"wal", w.ID())
			if err := w.SetAside(); err != nil {
				return fmt.Errorf("state: setting aside the damaged transaction log %s: %w", w.ID(), err)
			}
			continue
		}
		if file := w.Stale(); file != "" {
			// Overtaken: a file it names was written after it (a log kept
			// after its Apply or Done failed while the process went on, or
			// one an older build kept). Replaying it would put older content
			// back, so it is set aside and never replayed (operator decision
			// 2026-11-12, W1 (a)).
			slog.Error("state: WAL transaction not replayed: a file it names was changed after it was written; the log is kept beside the others, renamed to end in .stale",
				"wal", w.ID(), "file", file)
			if err := w.SetAside(); err != nil {
				return fmt.Errorf("state: setting aside the overtaken transaction log %s: %w", w.ID(), err)
			}
			continue
		}
		if comp := s.walCompetition(w); comp != "" {
			if _, kept := s.keptWAL.Load(comp); kept {
				// An earlier log of this competition could not land and is
				// kept: this one waits behind it. Applying it first would
				// leave the earlier log stale, and the next start would set
				// it aside with its change lost. The competition's next
				// write or read settles both, in order.
				slog.Info("state: WAL transaction waits behind an earlier log of its competition that could not be replayed",
					"wal", w.ID(), "comp", comp)
				continue
			}
		}
		slog.Info("state: replaying WAL transaction",
			"wal", w.ID(), "intents", len(w.Intents()))
		if err := w.Apply(); err != nil {
			if s.walCompetition(w) == "" {
				// No competition of this data folder to retry it with: going
				// on would leave it failing unrecorded at every start, its
				// change never landing. It was written under another layout
				// of the folder (an earlier build's relative log started from
				// the data folder itself), so startup refuses as for a log
				// written under another data folder path, naming the start
				// folder for a relative log (walRestartRemedy).
				return fmt.Errorf("state: a pending transaction log in %s names no competition folder of this data folder and could not be replayed; it %s: %s, or move that log out of .wal to leave its change unapplied: %w", s.walDir, walRestartCause(w), walRestartRemedy(w), err)
			}
			slog.Error("state: WAL Apply failed during replay; the competition's next write retries it",
				"wal", w.ID()+".json", "err", err)
			s.noteKeptWALOf(w)
			continue
		}
		if err := w.Done(); err != nil {
			slog.Warn("state: WAL Done failed after successful replay; the competition's next write retries it",
				"wal", w.ID(), "err", err)
			s.noteKeptWALOf(w)
		}
	}

	// Roll forward a restore a crash interrupted (restore_journal.go). Last in
	// init, after the WAL replay and before NewStore lists competitions/ in
	// sweepLegacyUpgrades or anything fills a cache, so the first reader sees
	// the restored folder. init holds s.mu, so this uses s.root only.
	return s.recoverRestoresLocked()
}

func (s *Store) getCompLock(id string) *sync.RWMutex {
	actual, _ := s.compMu.LoadOrStore(id, &sync.RWMutex{})
	return actual.(*sync.RWMutex)
}

func (s *Store) GetFolder() string {
	return s.folder
}

// WithCompetitionRenameLock runs fn while holding the store's
// rename-coordination mutex (s.compRenameMu). Use it to wrap a
// competition uniqueness-check + save sequence so two concurrent
// renames of DIFFERENT competitions to the SAME new name can't both
// pass the check (each seeing the other still has its old name) and
// both land, leaving two competitions with the same effective Name.
//
// The mutex is finer-grained than s.mu (which covers all store state)
// and coarser than getCompLock(id) (which covers a single competition).
// It only serializes "name-uniqueness" operations against each other;
// per-competition score saves, schedule edits, override-rank, etc.
// remain fully concurrent across competitions.
//
// Lock ordering note: fn typically calls LoadCompetition on OTHER
// competitions (via checkUniqueCompName) and SaveCompetitionChanged on
// THIS competition. Both of those take per-comp locks internally,
// safe because s.compRenameMu is a different mutex from any per-comp
// lock, and the per-comp locks are acquired one at a time in fn.
// No AB-BA deadlock is possible because s.compRenameMu serializes the
// outer operation.
//
// IMPORTANT: s.compRenameMu is a sync.Mutex (non-recursive). fn MUST
// NOT recursively call WithCompetitionRenameLock, that would deadlock
// on the second acquire. Same advisory as the Update*Changed family:
// transforms / closures running under a store mutex should perform
// only the load + check + save work for the resource they're locking,
// not invoke other lock-acquiring Store methods for the SAME lock.
// Calls into methods that acquire OTHER locks (per-comp via
// SaveCompetitionChanged / LoadCompetition for different IDs) are
// fine, those locks are independent.
func (s *Store) WithCompetitionRenameLock(fn func() error) error {
	s.compRenameMu.Lock()
	defer s.compRenameMu.Unlock()
	return fn()
}

// WithCourtExclusivityLock runs fn while holding the store's court-exclusivity
// mutex. Use this to wrap a cross-competition court-busy check followed by a
// per-competition WithTransaction call, so two concurrent match-starts on the
// same court in different competitions can't both pass the check before either
// commits (TOCTOU).
//
// Lock ordering: courtCheckMu is acquired BEFORE any per-comp lock.
// fn MUST NOT recursively call WithCourtExclusivityLock, non-reentrant.
func (s *Store) WithCourtExclusivityLock(fn func() error) error {
	s.courtCheckMu.Lock()
	defer s.courtCheckMu.Unlock()
	return fn()
}

func (s *Store) getFileCache(compID, filename string) *fileCache {
	c, _ := s.compCache.LoadOrStore(compID, &compCache{})
	cc := c.(*compCache)
	if f, ok := cc.files.Load(filename); ok {
		return f.(*fileCache)
	}
	fresh := &fileCache{}
	if filename == "config.md" {
		fresh.storeWrites = &s.configWrites
	}
	f, _ := cc.files.LoadOrStore(filename, fresh)
	return f.(*fileCache)
}

// loadCached returns the cached value for (compID, filename): it settles a
// kept log, takes the per-comp read lock and answers loadCachedLocked. See
// loadCachedLocked for the cache rule.
func (s *Store) loadCached(compID, filename string, parse func(path string) (any, error)) (any, error) {
	if err := ValidateCompetitionID(compID); err != nil {
		return nil, err
	}
	s.settleKeptWALBeforeRead(compID)
	mu := s.getCompLock(compID)
	mu.RLock()
	defer mu.RUnlock()
	return s.loadCachedLocked(compID, filename, parse)
}

// loadCachedLocked is loadCached for a caller that already holds the per-comp
// lock, for writing (a transaction, a load-mutate-save body) or for reading.
// On a cache hit (file mtime matches cached mtime) the cached pointer is
// returned directly; callers are responsible for deep-copying before exposing
// it. On a miss, the file-cache write lock is held while parse runs, and the
// cache-mutex double check below keeps two read-locked callers from both
// parsing. The mtime stored in the cache is the value read under the
// file-cache write lock immediately before parse, so a writer outside the app
// that changes the file after we've read it produces a different FileMtime on
// the next call and forces a re-parse (rather than returning stale content).
// The per-comp lock keeps in-process writers out while parse runs, and every
// in-process writer of a cached file publishes the body it wrote, invalidates
// the cache, or removes the file before it releases that lock, so under the
// lock the cached body is never older than the file.
//
// parse receives the on-disk path and must return the value to cache (an empty
// container for "file does not exist", or nil when that's the intended sentinel,
// see LoadCompetition; nil values do not cache-hit and will be re-parsed on
// each call).
func (s *Store) loadCachedLocked(compID, filename string, parse func(path string) (any, error)) (any, error) {
	cache := s.getFileCache(compID, filename)

	cache.mu.RLock()
	mtime := s.FileMtime(compID, filename)
	if cache.data != nil && cache.mtime == mtime {
		data := cache.data
		cache.mu.RUnlock()
		return data, nil
	}
	cache.mu.RUnlock()

	cache.mu.Lock()
	defer cache.mu.Unlock()
	mtime = s.FileMtime(compID, filename)
	if cache.data != nil && cache.mtime == mtime {
		return cache.data, nil
	}

	data, err := parse(s.compPath(compID, filename))
	if err != nil {
		return nil, err
	}
	cache.data = data
	cache.mtime = mtime
	return data, nil
}

// cachedPoolMatches returns the CACHED pool-matches parse WITHOUT copying — the
// no-copy accessor the status/court scans use (callers MUST NOT mutate the
// result; writers replace the cached parse, never mutate in place). It is the
// single place that pairs "pool-matches.csv" with parsePoolMatchesFile and
// asserts the type, so no caller hand-rolls that pairing (mp-gmcg review).
// LoadPoolMatches deep-copies this for callers that need an owned slice.
func (s *Store) cachedPoolMatches(compID string) ([]MatchResult, error) {
	data, err := s.loadCached(compID, "pool-matches.csv", s.parsePoolMatchesFile)
	if err != nil {
		return nil, err
	}
	matches, _ := data.([]MatchResult)
	return matches, nil
}

// cachedBracket is cachedPoolMatches's bracket twin: the no-copy accessor for
// bracket.json, pairing it with parseBracketFile in one place. parseBracketFile
// never returns a nil *Bracket on success (a missing file parses to an empty
// &Bracket{}), so a nil result means a load/parse error surfaced via err.
// LoadBracket deep-copies this for callers that need an owned tree.
func (s *Store) cachedBracket(compID string) (*Bracket, error) {
	data, err := s.loadCached(compID, "bracket.json", s.parseBracketFile)
	if err != nil {
		return nil, err
	}
	bracket, _ := data.(*Bracket)
	return bracket, nil
}

// now is the store's wall clock for the stamps it writes: time.Now, or the clock
// a test has set.
func (s *Store) now() time.Time {
	if s.clock != nil {
		return s.clock()
	}
	return time.Now()
}

// cachedCompetition is cachedPoolMatches's competition twin: the no-copy
// accessor for config.md, pairing it with parseCompetitionFile in one place. The
// result is nil when the competition has no config.md. Callers MUST NOT mutate
// it: writers replace the cached record and never change it in place, and
// LoadCompetition copies it for a caller that needs an owned one.
func (s *Store) cachedCompetition(compID string) (*Competition, error) {
	data, err := s.loadCached(compID, "config.md", s.parseCompetitionFile)
	if err != nil {
		return nil, err
	}
	comp, _ := data.(*Competition)
	return comp, nil
}

// invalidCompDir is where a rejected competition id resolves. No legal id can
// collide with it: validIDPattern requires a leading alphanumeric.
const invalidCompDir = ".invalid"

// compPath builds and cleans the path to a file inside a competition
// directory, and is the ONE place that enforces containment under
// "<folder>/competitions" rather than trusting a caller to have validated
// compID first. filepath.Clean alone collapses "..", but a joined path can
// still resolve outside that base (e.g. compID = "../.."), so every result
// is re-checked against the base after cleaning, covering both compID and
// the variadic parts (a caller-supplied filename can also carry "..").
// A rejected id or an escaping join resolves to invalidCompDir instead: that
// directory does not exist, so a read returns ENOENT and a write fails,
// rather than either touching a path outside the tournament folder.
//
// The competitions directory ITSELF is not a valid answer either, which is
// why the check demands a path strictly below it rather than merely one that
// has not escaped. No legitimate call can land there: every caller names a
// competition, and the file parts are literal filenames. Only parts walking
// back up ("..") reach it, and returning the directory that holds every
// competition to a caller that asked for one file inside one of them is a
// bug worth failing on, not a location worth handing out.
func (s *Store) compPath(compID string, parts ...string) string {
	base := filepath.Clean(filepath.Join(s.folder, "competitions"))
	if ValidateCompetitionID(compID) != nil {
		return filepath.Join(base, invalidCompDir)
	}
	p := filepath.Clean(filepath.Join(append([]string{base, compID}, parts...)...))
	if !strings.HasPrefix(p, base+string(filepath.Separator)) {
		return filepath.Join(base, invalidCompDir)
	}
	return p
}

// FileMtime returns the UnixNano mtime of a file inside a competition directory.
// Returns 0 if the file does not exist or stat fails.
func (s *Store) FileMtime(compID, filename string) int64 {
	info, err := s.root.stat(s.compPath(compID, filename))
	if err != nil {
		return 0
	}
	return info.ModTime().UnixNano()
}

// bumpFileVersion records that (compID, filename) has been written.
//
// It MUST be called AFTER the bytes reach disk (or the WAL) and after any
// in-memory cache refresh for the same file. Ordering is the whole correctness
// argument: bumping before the write would let a concurrent reader sample the
// new version, read the OLD bytes, and cache them under a token that then looks
// current, which is exactly the stale-read this counter exists to prevent.
//
// Bumping is always the safe direction. A spurious bump only forces a
// recompute; a MISSED bump serves stale data. Callers should therefore bump on
// anything that can change the file, including deletes and transaction aborts.
func (s *Store) bumpFileVersion(compID, filename string) {
	s.getFileCache(compID, filename).bump()
}

// ConfigWritesToken returns a store-wide count of config.md writes across
// every competition: it moves whenever any competition's config.md version
// moves (a create, a settings save, a draw generated, published, hidden or
// discarded, a start, a transaction abort, a delete or a restore), and never
// for a score write, a check-in, an overrides save or a read.
//
// A singleflight over a read of several competitions (the viewer list, the
// court feeds) keys on it, so a request made after a config write never joins
// a build begun before it, while live scoring, which writes no config.md,
// keeps sharing builds. Monotonic for the life of the process.
func (s *Store) ConfigWritesToken() uint64 {
	return s.configWrites.Load()
}

// FileVersion returns the monotonic in-process write counter for a file inside
// a competition directory, for use as a cache-validity token.
//
// Pair it with FileMtime rather than replacing it: the version catches
// same-millisecond in-process writes that mtime cannot distinguish, while mtime
// still catches out-of-process edits this counter never observes. A cache entry
// is valid only when BOTH match.
//
// The counter is monotonic for the LIFETIME OF THE PROCESS, including across a
// competition being deleted and recreated under the same ID. Downstream caches
// (engine.standingsCache) are keyed on compID and are not told about deletions,
// so a counter that restarted at 0 would let a recreated competition match a
// stale entry left by its predecessor. See discardCompCacheBodies.
func (s *Store) FileVersion(compID, filename string) uint64 {
	return s.getFileCache(compID, filename).version.Load()
}

// FileToken returns both cache-validity tokens for a file inside a
// competition directory in one call -- its FileMtime and FileVersion, always
// sampled as a pair (see FileVersion's own doc comment) -- so a caller
// building a multi-file cache key issues one call per file instead of two.
func (s *Store) FileToken(compID, filename string) (mtime int64, version uint64) {
	return s.FileMtime(compID, filename), s.FileVersion(compID, filename)
}

// discardCompCacheBodies drops every cached file body for a competition while
// KEEPING the per-file version counters alive, then bumps each one.
//
// This is what DeleteCompetition calls instead of compCache.Delete(compID).
// Dropping the whole map looks tidier but resets every counter to 0, and
// competition IDs are deterministic slugs of the name, so deleting a
// competition and recreating it under the same name reuses the ID and hands the
// new competition the old one's starting tokens. Any downstream cache still
// holding an entry from the deleted competition (nothing invalidates
// engine.standingsCache on delete, and internal/state sits below
// internal/engine so it structurally cannot reach it) would then match on
// (mtime 0, version 0) and serve the dead competition's data.
//
// The bodies MUST still be cleared here. Keeping the fileCache struct but
// leaving cache.data populated would trade one stale-read for another:
// loadCached validates on mtime alone, and mtime is quantized to ~1ms, so a
// recreated competition writing the same filename inside one tick would present
// an identical UnixNano and hit the dead competition's parsed body.
//
// Cost is one small struct per (deleted competition, filename) retained for the
// life of the process. Competitions are few and deletions rare, and the bodies,
// which are the only large part, are released.
//
// config.md is invalidated whether or not it was ever cached: a competition
// deleted or restored before anything loaded it has no cache entry, yet its
// config.md changed, and ConfigWritesToken must move with it.
//
// Caller must hold the per-competition write lock.
func (s *Store) discardCompCacheBodies(compID string) {
	s.getFileCache(compID, "config.md").invalidate()
	c, _ := s.compCache.Load(compID)
	c.(*compCache).files.Range(func(name, v any) bool {
		if name != "config.md" {
			v.(*fileCache).invalidate()
		}
		return true
	})
}

func ValidateCompetitionID(id string) error {
	if id == "" {
		return fmt.Errorf("competition ID cannot be empty")
	}
	if len(id) > 64 {
		return fmt.Errorf("competition ID too long (max 64 characters)")
	}
	if !validIDPattern.MatchString(id) {
		return fmt.Errorf("competition ID contains invalid characters (allowed: alphanumeric, hyphens, underscores)")
	}
	return nil
}
