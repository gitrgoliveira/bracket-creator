// Package state, transactions.go owns Store.WithTransaction, the
// per-competition-lock primitive that lets a handler perform several
// load + mutate + save operations against multiple files (config.md,
// pool-matches.csv, bracket.json, lineups.yaml, …) under a single
// acquire of the per-comp write lock. T155, NFR-010.
//
// Why this exists. The pre-T155 handler pattern was to call
// Update*Changed / UpdatePoolMatchByID / UpdateBracket in sequence.
// each one acquires the per-comp lock, does its work, and releases.
// Concurrent writers can sneak in between the calls and clobber a
// half-committed cross-file mutation (e.g. score writes a pool match
// AND propagates a competitor-status update AND auto-completes the
// competition: three load+save pairs that should be serialised against
// each other as one operation, not three).
//
// What "transaction" means here. Lock-level atomicity AND cross-file
// crash-atomicity via a write-ahead log (T210/T211/T212). Each save
// invoked through tx is STAGED into a per-transaction WAL instead of
// landing on disk; after fn returns nil, WithTransaction commits the
// WAL (atomic-rename of the intent file into <data>/.wal/), applies
// the staged writes to their target files, then deletes the WAL.
//
// Failure modes:
//   - fn returns an error → no WAL on disk (Commit never ran);
//     intents discarded; on-disk state unchanged.
//   - Crash after fn returns but before Commit → same as fn-error:
//     intents discarded; on-disk state unchanged.
//   - Crash after Commit, before Apply completes → WAL on disk;
//     Store.NewStore Scan replays on next start; targets land.
//   - Apply returns an error mid-way → WAL stays on disk for the
//     next-start replay to finish; caller sees the error.
//
// The contract callers MUST honour is "do your validation FIRST then
// stage writes via tx", once a tx method writes, that write enters
// the WAL and will land (either at Apply time or at replay time). A
// validation failure AFTER a write returns the error AND leaves the
// staged-but-uncommitted intent to be discarded; the on-disk state
// stays unchanged. There is still NO undo log: an already-committed
// WAL can't be rolled back after Apply has partially run; the only
// recovery is forward-completion via replay.
//
// Read-your-own-writes within a tx IS supported via the WAL's
// in-memory intent map: tx-internal reads (tx.LoadCompetition,
// tx.LoadBracket, etc.) check the pending intents BEFORE going to
// disk, so a tx that saves pool-matches and then re-loads them sees
// the just-saved data, not the stale on-disk version (which won't
// update until Apply runs after fn returns). Without this, the
// existing TestWithTransaction_NestedCallDoesNotDeadlock contract
// (load-save-load round-trip) would silently see stale data.
//
// Lock ordering. The per-comp lock is a sync.RWMutex; WithTransaction
// holds the WRITE lock for fn's entire duration. fn MUST call the
// load/save methods on the supplied StoreTx, those bypass re-locking.
// Calling any Store method directly from fn (e.g. s.LoadCompetition,
// s.SavePoolMatches) would deadlock because RWMutex is non-recursive.
// This mirrors the same advisory that already attaches to
// UpdateCompetitionChanged, UpdateBracket, UpdatePoolMatchByID.
package state

import (
	"bytes"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state/wal"
)

// ErrMismatchedTxCompID is returned by StoreTx methods when the
// supplied compID (or c.ID on SaveCompetition) does not match the
// competition the transaction was opened on. The transaction holds
// the per-comp lock for one ID only, so dispatching the locked
// helpers for any other ID would perform unlocked I/O.
var ErrMismatchedTxCompID = errors.New("compID does not match transaction's competition")

// ErrTxCommitted marks a WithTransaction error returned AFTER the
// transaction's WAL was committed: its Apply then failed part-way. Such a
// transaction is not dropped. The next startup replays the WAL, so its
// staged writes land. Every other WithTransaction error means nothing was
// committed. The difference matters to a caller that did work OUTSIDE the
// WAL inside fn (overrides.json, which serializes on the store-wide lock, see
// engine.OverridePoolRanks) and undoes it when the transaction fails: undoing
// it after a commit would leave the replayed files describing a change the
// undone file no longer holds. Test with errors.Is.
var ErrTxCommitted = errors.New("transaction committed; its writes are replayed on restart")

// StoreTx is the transactional handle passed to fn in WithTransaction.
// Methods mirror the corresponding *Store methods but DO NOT re-acquire
// the per-competition lock, that's already held by WithTransaction.
//
// The compID parameter on each method is intentional duplication: it
// keeps StoreTx methods source-compatible with their *Store siblings,
// so the migration path for a handler is "wrap in WithTransaction +
// replace `store.` with `tx.`" with no further rewrites. The transaction
// is bound to a single competition (passed to WithTransaction); every
// StoreTx method guards the supplied compID against the bound one and
// returns ErrMismatchedTxCompID on mismatch, so a stale or wrong ID
// surfaces as a normal error instead of silently doing unlocked I/O
// against another competition's files.
type StoreTx interface {
	LoadCompetition(compID string) (*Competition, error)
	SaveCompetition(c *Competition) error
	// SaveCompetitionChanged is Store.SaveCompetitionChanged under the held
	// lock: it stages the config and reports whether its bytes differ.
	SaveCompetitionChanged(c *Competition) (bool, error)
	LoadPools(compID string) ([]helper.Pool, error)
	SavePools(compID string, pools []helper.Pool) error
	LoadPoolMatches(compID string) ([]MatchResult, error)
	SavePoolMatches(compID string, matches []MatchResult) error
	LoadBracket(compID string) (*Bracket, error)
	SaveBracket(compID string, b *Bracket) error
	// SetBracketAside keeps the stored bracket.json under another name and
	// clears its matches' history and score logs, before a new bracket over
	// the same pools reuses their ids.
	SetBracketAside(compID string) (string, error)
	LoadCompetitorStatus(compID string) (map[string]domain.CompetitorStatus, error)
	SetCompetitorStatus(compID string, status domain.CompetitorStatus) error
	LoadTeamLineups(compID string) (map[string]domain.TeamLineup, error)
	LoadTeamLineupsWithRemoved(compID string) (map[string]domain.TeamLineup, error)
	SetTeamLineup(compID string, l domain.TeamLineup, teamSize int) error
	SetTeamLineups(compID string, ls []domain.TeamLineup, teamSize int) error
	DeleteTeamLineup(compID, teamID string, round int) error
	DeleteTeamLineupForMatch(compID, teamID, matchID string) error
	// RemoveTeamLineupAt takes a lineup slot away, ordered by the removal's
	// own stamp (0: stamped as it lands); removed says a lineup was taken.
	RemoveTeamLineupAt(compID, teamID, matchID string, round int, at int64) (bool, error)
	// LineupArrivalStamp is Store.LineupArrivalStamp: the server's time for
	// a lineup change of compID ordered by its arrival, from the store's own
	// per-competition counter.
	LineupArrivalStamp(compID string) int64
	// LineupChangeStamp is Store.LineupChangeStamp: the stamp a lineup change
	// of compID is ordered by, the device's own (at) when it sent one, never
	// after the server's time as it lands.
	LineupChangeStamp(compID string, at int64) int64
	// ReplaceTeamLineupSlot sets every record of one lineup slot, the live
	// one and the removed ones, in one staged write.
	ReplaceTeamLineupSlot(compID, teamID, matchID string, round int, records []domain.TeamLineup, teamSize int) error
	LoadParticipants(compID string, withZekkenName bool) ([]domain.Player, error)
	// LoadSquads is Store.LoadSquads under the held lock, read-your-own-writes
	// over a team-members file this transaction already staged.
	LoadSquads(compID string) (map[string][]domain.TeamMember, error)
	// LoadPoolRanks is Store.LoadPoolRanks read inside the transaction, so a
	// decision judged on the matches the lock holds reads the recorded ranks
	// beside them. A chusen (OverridePoolRanks) writes inside a transaction, so
	// it holds the competition's lock and cannot land between the two reads. The
	// reset door can: DELETE .../overrides (ResetOverridesChanged,
	// ResetOverridesForce) takes only the store-wide lock, so the window is the
	// gap between the two reads, not the whole request.
	LoadPoolRanks(compID string) (map[string]map[string]int, error)

	// UpdatePoolMatchByID is the tx-aware twin of
	// Store.UpdatePoolMatchByID. Same semantics, same return values; the
	// only difference is that it skips re-acquiring the per-comp lock
	// (already held by WithTransaction). Score / decision handlers (T156)
	// use this to keep their match-result write under the SAME lock
	// acquire as the competitor-status side effects.
	UpdatePoolMatchByID(compID, matchID string, mutate func(*MatchResult) error) (bool, error)
	// UpdateBracketMatchByID is the tx-aware twin of
	// Store.UpdateBracketMatchByID: find one bracket match by id (rounds +
	// bronze sibling), mutate, save; found=false and no write on a miss.
	UpdateBracketMatchByID(compID, matchID string, mutate func(*BracketMatch)) (bool, error)
	// UpdateBracket is the tx-aware twin of Store.UpdateBracket. The
	// mutate closure may modify the bracket arbitrarily and signal "match
	// not found" by returning an error (typically wrapping the engine's
	// match-not-found sentinel, see engine.withBracketMatch).
	UpdateBracket(compID string, mutate func(*Bracket) error) error
	// UpdateParticipant is the tx-aware twin of
	// Store.updateParticipantNoLock. Applies transform to the target
	// participant while the transaction lock is held, so the caller
	// can serialise a competition-status pre-check (via LoadCompetition
	// in the same tx body) and the participant write under one lock
	// acquire. participants.csv and seeds.csv are staged through the WAL
	// (operator decision D5 (a), 2026-11-12) with the transaction's other
	// files, so a participant edit and the draw cascade beside it
	// (engine.ReplaceParticipantInDrawTx) commit or abort as one;
	// LoadParticipants reads them back, read-your-own-writes.
	UpdateParticipant(compID, pid string, withZekkenName bool, transform func(*domain.Player) error) (*domain.Player, error)
	// AppendMatchHistory stages one entry onto a match's history file
	// (match_history.go) in this transaction, so the entry lands exactly when
	// the write it describes does. LoadMatchHistory reads it back,
	// read-your-own-writes over an append this transaction staged.
	AppendMatchHistory(compID string, entry MatchHistoryEntry) error
	LoadMatchHistory(compID, matchID string) ([]MatchHistoryEntry, error)
	// AppendScoreLog stages lines onto a match's score event log
	// (score_log.go) in this transaction, so they land exactly when the
	// write they belong to does. LoadScoreLog reads it back,
	// read-your-own-writes over lines this transaction staged.
	AppendScoreLog(compID, matchID string, lines ...ScoreLogLine) error
	LoadScoreLog(compID, matchID string) ([]ScoreLogLine, error)
}

// WithTransaction runs fn under the per-competition write lock for
// compID. fn receives a StoreTx that can call multiple load/save
// methods without re-acquiring the lock, the lock is held for the
// entire fn body and released exactly once on return (success OR
// error).
//
// Crash-atomicity. Most saves invoked through tx are STAGED into a
// per-transaction write-ahead log (see internal/state/wal) instead
// of going straight to disk. After fn returns nil, this method
// Commits the WAL (atomic-renames the intent file into <data>/.wal/),
// then Applies the staged writes one-by-one to their target files,
// then deletes the WAL file. A crash after Commit but before all
// Applies finish leaves the WAL on disk for replay on next start
// (Store.NewStore scans the directory); a crash before Commit
// leaves no on-disk trace and the partial in-memory work is dropped.
// Multi-file transactions that previously could land file A but not
// file B now either land both or replay both, cross-file atomicity
// across a process crash (closing the v3 review A1 finding).
// Exception: UpdateParticipant is NOT WAL-staged (see WAL caveat
// below); it writes immediately and is not rolled back on error.
//
// Lock semantics. Per-comp lock is held for the entire fn body AND
// across Commit + Apply, so other writers see the WAL transition
// from "absent" → "applied" → "absent" as an atomic event.
//
// fn MUST call methods on tx, NOT on the underlying *Store directly.
// The per-comp mutex is a non-recursive sync.RWMutex; a direct
// s.Save* call from inside fn would re-acquire and deadlock.
//
// WAL caveat. StoreTx.UpdateParticipant writes directly via atomic
// rename (not through the WAL). It is crash-safe per-file but is NOT
// staged, so if fn returns an error after calling UpdateParticipant
// the participant write is NOT rolled back. Do not mix
// UpdateParticipant with WAL-staged tx saves (e.g. tx.SaveCompetition)
// and expect cross-file crash-atomicity, each write lands
// independently.
//
// fn read-after-write within the same tx. This IS supported, and the
// engine now depends on it: tx-internal reads (tx.LoadCompetition,
// tx.LoadPoolMatches, tx.LoadBracket, ...) consult the WAL's pending
// intents BEFORE falling through to the *Locked disk helpers, so a tx
// sees its own staged writes even though the on-disk file is not
// updated until Apply runs after fn returns. See pendingFor and its
// call sites below, and the package header above, which has always
// documented it this way.
//
// This is load-bearing, not incidental: the pool requalification check
// inside RecordMatchResultWithIneligibilityTx (engine/pool_requalify.go)
// re-reads pool-matches.csv via computeStandingsFrom AFTER staging the
// forward write, to compare the corrected finishers with the knockout slots
// they feed. If that read fell through to
// disk it would compute post-write standings from pre-write bytes,
// which is the stale-standings class the cache-invalidation notes
// describe. The K3 rollback likewise re-enters UpdatePoolMatchByID
// after the forward write.
//
// T155, NFR-010, T210/T211/T212 (A1 WAL).
func (s *Store) WithTransaction(compID string, fn func(tx StoreTx) error) error {
	if err := ValidateCompetitionID(compID); err != nil {
		return err
	}
	// lockCompWrite first finishes a change an earlier transaction left in
	// the log, so this one reads and stages on top of it. When that still
	// fails, fn never runs and nothing is staged.
	mu, err := s.lockCompWrite(compID)
	if err != nil {
		return fmt.Errorf("WithTransaction %q: %w", compID, err)
	}
	// The lineups a kachinuki match started with are announced once the
	// transaction has committed, after its lock is released (this defer runs
	// after the unlock below).
	var kept []keptLineup
	defer func() { s.announceKeptLineups(compID, kept) }()
	defer mu.Unlock()

	// Begin a fresh WAL for this transaction. The WAL has no on-disk
	// footprint until Commit runs; if fn returns an error we just
	// drop the in-memory intents and return.
	w, err := wal.BeginTx(s.walDir, wal.NewWALID(), s.directWriteWAL, s.directRemoveWAL, s.directReadWAL)
	if err != nil {
		return fmt.Errorf("WithTransaction %q: BeginTx: %w", compID, err)
	}

	tx := &storeTx{store: s, compID: compID, wal: w}
	if ferr := fn(tx); ferr != nil {
		// Abort path: the WAL is in-memory only at this point
		// (Commit was never called), so there's nothing to clean
		// up on disk. But the savers DID update the file caches
		// with the staged (uncommitted) data, those caches now
		// hold a phantom value that didn't land on disk. Invalidate
		// every cache the would-be intents touched so the next
		// reader re-parses from the (untouched) on-disk file and
		// sees the pre-tx state.
		s.invalidateCachesForWALIntents(compID, w.Intents())
		return ferr
	}

	// A transaction that wrote the draw also moves the round lineups that
	// write seated a team for, staged here beside it so they commit together
	// (round_lineups.go). After fn returns nil, so a transaction that does not
	// commit settles nothing.
	tx.settleRoundLineupsAtCommit()

	// Fast path: a tx that called nothing through the WAL writer
	// (e.g., pure read-only or a no-op save like
	// SaveCompetitionChanged returning false-changed) has no
	// intents. Skip Commit/Apply/Done, they'd just write and
	// remove an empty WAL file for nothing.
	if len(w.Intents()) == 0 {
		return nil
	}

	if err := w.Commit(); err != nil {
		if errors.Is(err, wal.ErrCommitLeftLog) {
			// The log is on disk after all and could not be removed: the next
			// start replays it, so the change is committed, as after a failed
			// Apply (operator decision 2026-11-12, W3 (a)). The next write
			// or read of this competition finishes it first (lockCompWrite).
			s.noteKeptWAL(compID)
			return fmt.Errorf("WithTransaction %q: Commit: %w (%w)", compID, err, ErrTxCommitted)
		}
		// Nothing landed and Commit removed any log it wrote, so this is an
		// abort: the savers published their staged bodies into the caches
		// (pools.csv, pool-matches.csv, ...), which must not outlive the
		// transaction.
		s.invalidateCachesForWALIntents(compID, w.Intents())
		return fmt.Errorf("WithTransaction %q: Commit: %w", compID, err)
	}
	if err := w.Apply(); err != nil {
		// Apply failed mid-way. The WAL is committed and remains on
		// disk; the next Store.NewStore startup will replay it.
		// Surface the error so the caller can react (e.g., HTTP
		// 500), the next process startup is what guarantees
		// completion. Marked ErrTxCommitted so a caller holding work
		// done outside the WAL can tell this from a dropped
		// transaction.
		//
		// The caches keep the staged bodies: they are the committed
		// change, and nothing builds on them before it lands, because the
		// next write or read of this competition finishes the kept log
		// first (lockCompWrite, settleKeptWALBeforeRead), and that settle
		// drops the caches once the files are written.
		s.noteKeptWAL(compID)
		return fmt.Errorf("WithTransaction %q: Apply: %w (%w)", compID, err, ErrTxCommitted)
	}

	// Cache reconciliation. In WAL mode, the savers populated the
	// file caches with the in-memory result BEFORE Apply landed the
	// bytes, so cache.mtime was captured from the OLD file (or 0
	// if absent). After Apply the on-disk file has a NEW mtime, and
	// the next reader would see mtime != cache.mtime and re-parse
	// from disk for nothing. Every MatchResult field a reader needs,
	// DecisionBy and Encho included, is a pool-matches.csv column now
	// (poolMatchColumns, pools.go), so that parse loses nothing; the
	// refresh only saves it.
	// Walk the WAL intents and refresh each touched cache's mtime
	// to match the now-final file mtime so the in-memory snapshot
	// continues to win cache hits.
	s.refreshCachesAfterWALApply(compID, w.Intents())

	if err := w.Done(); err != nil {
		// Done failed but Apply succeeded, target files are in
		// the right state, the WAL file is stale. Next startup
		// will see the WAL, re-Apply (no-op for identical bytes),
		// and re-attempt Done. The transaction is effectively
		// complete; surface the error for observability but the
		// caller can treat it as success.
		// Recorded so the next write or read removes it: left in place,
		// that write would leave it stale and the next start would set it
		// aside with an error for a change that did land.
		s.noteKeptWAL(compID)
		slog.Warn("WithTransaction: WAL Done failed; the next write retries it",
			"comp", compID, "wal", w.ID(), "err", err)
	}
	kept = tx.kept
	return nil
}

// directWriteWAL is the WriteFn the WAL uses for both its OWN file
// (during Commit) and the target files (during Apply). Both go
// through Store.atomicWrite, which validates that the path stays
// inside the store's data folder before delegating to
// atomicWriteFile, so the WAL writes inherit the same write-tmp +
// fsync + rename dance AND the same path-injection sanitiser the
// rest of the package uses. Routing through s.atomicWrite (rather
// than calling atomicWriteFile directly) keeps the CodeQL
// path-injection analysis happy: the sanitiser is visible at every
// caller boundary.
func (s *Store) directWriteWAL(path string, data []byte, perm os.FileMode) error {
	return s.atomicWrite(path, data, perm)
}

// directRemoveWAL is the RemoveFn the WAL replays a delete step with, the
// counterpart of directWriteWAL: the same inside-the-data-folder check, then
// a removal through the store's root (s.root, data_root.go). A file already
// gone is success, so a replay of a log that partly applied stays idempotent.
func (s *Store) directRemoveWAL(path string) error {
	cleanPath, err := s.insideDataFolder("remove of", path)
	if err != nil {
		return err
	}
	if err := s.root.remove(cleanPath); err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

// directReadWAL is the ReadFn the WAL records what a target held with (at
// Commit) and checks a log against (Scan): through the data folder's root, as
// the WAL writes and removes, so a competition folder that links out of the
// data folder is refused rather than followed.
func (s *Store) directReadWAL(path string) ([]byte, error) {
	cleanPath, err := s.insideDataFolder("read of", path)
	if err != nil {
		return nil, err
	}
	return s.root.readFile(cleanPath)
}

// invalidateCachesForWALIntents zeroes out the file caches the
// staged-but-aborted intents would have updated, so the next reader
// re-parses from the (untouched) on-disk file. Used on the abort
// path: the savers populated the caches optimistically when fn was
// running, but Commit never happened, so the on-disk file still
// holds the pre-tx state and the cache value is now phantom.
func (s *Store) invalidateCachesForWALIntents(compID string, intents []wal.FileIntent) {
	for _, in := range intents {
		base := filepath.Base(in.Path)
		switch base {
		case "config.md",
			// pools.csv joined when storeTx.SavePools started staging it
			// (operator decision 2026-11-12): savePoolsLocked publishes into
			// cache.data at stage time like the other savers.
			"pools.csv",
			"pool-matches.csv",
			"bracket.json",
			competitorStatusFilename,
			teamLineupFilename,
			// team-members.yaml joined this list when RenameTeamMember and
			// ClearTeamMemberName started staging BOTH of their files through
			// one transaction (bc-dnst). saveSquadsLocked publishes into
			// cache.data at save time like every other saver, so without it an
			// aborted rename left the new name live in the cache while the
			// file on disk still held the old one.
			teamMembersFilename:
			// An aborted transaction rolls the file back to content that
			// downstream caches may already have derived state from (the staged
			// results were published into cache.data at save time), so the
			// version has to move here as well as the body being dropped.
			s.getFileCache(compID, base).invalidate()
		case "participants.csv", "seeds.csv":
			// Staged by storeTx.UpdateParticipant (operator decision D5 (a),
			// 2026-11-12). The roster is cached under per-parse-mode keys
			// (participantsCacheKey), not under the file name, so those are
			// dropped too; the file's own entry carries the version.
			s.getFileCache(compID, base).invalidate()
			s.invalidateParticipantCaches(compID)
		}
	}
}

// refreshCachesAfterWALApply walks each WAL intent and re-stamps the
// matching file cache's mtime to the post-Apply on-disk mtime. Only
// touches caches that already exist (the saver populated them during
// the staged write), never creates a new cache entry from scratch.
//
// Why this is necessary. The savers update the cache with the
// in-memory struct immediately when they're called, capturing the
// PRE-write mtime. In WAL mode the actual disk write happens later
// (in Apply, after fn returns), so the recorded mtime is stale by
// the time Apply finishes. Without this refresh, the next reader
// sees cache.mtime ≠ file.mtime and re-parses from disk. That parse
// reads back every field the save wrote (DecisionBy and Encho are
// pool-matches.csv columns, poolMatchColumns in pools.go), so the
// refresh saves a parse; it no longer guards fields the file lacks.
func (s *Store) refreshCachesAfterWALApply(compID string, intents []wal.FileIntent) {
	for _, in := range intents {
		if in.Delete {
			// The file is gone: nothing to re-stamp, so drop whatever a cache
			// holds for it, as the abort does. (The one file a delete names
			// today, squads.yaml, has no cache; this keeps a later one right.)
			s.invalidateCachesForWALIntents(compID, []wal.FileIntent{in})
			continue
		}
		base := filepath.Base(in.Path)
		// The cache keys we know how to refresh; if a WAL intent
		// targets a path we don't recognize, skip it (no cache to
		// refresh, the saver didn't populate one).
		switch base {
		case "config.md",
			// pools.csv joined when storeTx.SavePools started staging it
			// (operator decision 2026-11-12): savePoolsLocked publishes into
			// cache.data at stage time like the other savers.
			"pools.csv",
			"pool-matches.csv",
			"bracket.json",
			competitorStatusFilename,
			teamLineupFilename,
			// team-members.yaml joined this list when RenameTeamMember and
			// ClearTeamMemberName started staging BOTH of their files through
			// one transaction (bc-dnst). saveSquadsLocked publishes into
			// cache.data at save time like every other saver, so without it an
			// aborted rename left the new name live in the cache while the
			// file on disk still held the old one.
			teamMembersFilename:
			cache := s.getFileCache(compID, base)
			cache.mu.Lock()
			if cache.data != nil {
				cache.mtime = s.FileMtime(compID, base)
			}
			cache.mu.Unlock()
		case "participants.csv", "seeds.csv":
			// The roster caches are mtime-keyed and saveParticipantsNoLock
			// dropped them at stage time; drop them again so nothing a read
			// filled between the stage and the apply (same mtime tick) is
			// served over the applied bytes.
			s.invalidateParticipantCaches(compID)
		}
	}
}

// storeTx implements StoreTx by delegating to the store's *Locked
// helpers, the ones that DO NOT acquire the per-comp lock. Caller
// (WithTransaction) is responsible for the lock; this type just
// dispatches.
//
// The wal field is the per-transaction intent log: every save method
// passes wal.WriteFn() to the underlying *Locked saver, so the
// staged bytes get captured instead of landing on disk. After fn
// returns, WithTransaction Commits + Applies + Dones the WAL.
type storeTx struct {
	store  *Store
	compID string
	wal    *wal.WAL
	// kept is the lineups kachinuki matches started with that this
	// transaction wrote, announced once it commits (OnStartLineupKept).
	kept []keptLineup
	// lineups is lineups.yaml as this transaction holds it, parsed ONCE
	// (stage 6 review 8, m4: a lineup save parsed it four to five times):
	// every read answers a copy of it, a write through this transaction's
	// own lineup writers replaces it with what it wrote, and any other staged
	// write of the file (txWriteFn) drops it, to be parsed again. nil until
	// first read.
	lineups map[string]domain.TeamLineup
	// pools is the pools.csv this transaction staged, parsed once
	// (poolsParsed): every LoadPools answers a copy of it, and a staged write
	// or delete of the file (txWriteFn, txRemoveFn) drops it, to be parsed
	// again.
	pools       []helper.Pool
	poolsParsed bool
}

// stagedPoolsParses counts the parses of a staged pools.csv, for the test
// that pins one per staged write (storeTx.pools).
var stagedPoolsParses atomic.Int64

// IsTransactional reports whether h is a LIVE transaction handle rather than
// the bare *Store.
//
// It exists because StoreTx is satisfied by both, deliberately: that is what
// lets one body serve the transactional and non-transactional doors. The cost
// of that convenience is that a caller whose correctness DEPENDS on the handle
// being a real transaction cannot tell, and the compiler cannot tell either.
// The engine's K2 check-and-set is such a caller: its load/check/set is only
// atomic while the per-competition lock is held across all three, which is true
// of a tx handle and false of the bare store, where each call takes and
// releases its own lock and the TOCTOU window reopens.
//
// Exported so that invariant can be ENFORCED rather than merely commented. It
// was previously unpinnable: replacing the engine's WithTransaction shims with
// a bare handle passed the entire test suite, including the tests written for
// the property it broke, because the difference only shows under an
// interleaving no test can schedule. Asking the handle what it is turns an
// unobservable property into an observable one.
//
// Use it for guards, never for behaviour: no code should DO something different
// based on this. A caller that needs a transaction and did not get one is a
// bug, not a case to handle.
func IsTransactional(h StoreTx) bool {
	_, ok := h.(*storeTx)
	return ok
}

// txWriteFn adapts the WAL package's WriteFn (which uses os.FileMode)
// to the state package's writeFn (which uses fs.FileMode). The two
// types are identical at the value level, fs.FileMode is an alias
// of os.FileMode, but Go's strict named-function-type rule won't
// let one pass directly where the other is expected. A trivial
// shim closure converts.
func (t *storeTx) txWriteFn() writeFn {
	walWrite := t.wal.WriteFn()
	lineupsPath := t.store.compPath(t.compID, teamLineupFilename)
	poolsPath := t.store.compPath(t.compID, "pools.csv")
	return func(path string, data []byte, perm os.FileMode) error {
		switch path {
		case lineupsPath:
			// The parsed copy no longer says what is staged (m4).
			t.lineups = nil
		case poolsPath:
			t.pools, t.poolsParsed = nil, false
		}
		return walWrite(path, data, perm)
	}
}

// txRemoveFn is txWriteFn's delete counterpart: a removal staged in the WAL,
// applied on commit in order with the writes and on replay, and read back by
// the transaction as the file being absent (removedFor).
func (t *storeTx) txRemoveFn() func(path string) error {
	walRemove := t.wal.RemoveFn()
	lineupsPath := t.store.compPath(t.compID, teamLineupFilename)
	poolsPath := t.store.compPath(t.compID, "pools.csv")
	return func(path string) error {
		switch path {
		case lineupsPath:
			t.lineups = nil
		case poolsPath:
			t.pools, t.poolsParsed = nil, false
		}
		return walRemove(path)
	}
}

// keepLineups records lineups as what this transaction just staged for
// lineups.yaml (its own lineup writers, after their write), so the next read
// answers a copy of it rather than parsing the bytes again (m4). A lineup
// read back is the shape the file gives: Positions never nil.
func (t *storeTx) keepLineups(lineups map[string]domain.TeamLineup) {
	for k, l := range lineups {
		if l.Positions == nil {
			l.Positions = map[domain.Position]string{}
			lineups[k] = l
		}
	}
	t.lineups = lineups
}

// pendingFor returns the WAL-staged bytes for the file `filename`
// under this transaction's competition directory, and ok=true; if
// no intent has been staged, ok=false. Used by the storeTx loaders
// to support read-your-own-writes within a tx body.
func (t *storeTx) pendingFor(filename string) ([]byte, bool) {
	return t.wal.PendingBytes(t.store.compPath(t.compID, filename))
}

// removedFor reports whether this transaction staged a delete of the
// competition's file: a read inside it must see the file as absent.
func (t *storeTx) removedFor(filename string) bool {
	return t.wal.PendingRemove(t.store.compPath(t.compID, filename))
}

// checkCompID enforces the transaction-bound-compID invariant. Wraps
// ErrMismatchedTxCompID with both IDs so error messages identify the
// programmer mistake unambiguously.
func (t *storeTx) checkCompID(compID string) error {
	if compID != t.compID {
		return fmt.Errorf("%w: tx=%q, got=%q", ErrMismatchedTxCompID, t.compID, compID)
	}
	return nil
}

func (t *storeTx) LoadCompetition(compID string) (*Competition, error) {
	if err := t.checkCompID(compID); err != nil {
		return nil, err
	}
	// Read-your-own-writes: if this tx has staged a config.md write,
	// parse the staged bytes instead of reading from disk (which
	// still holds the pre-Apply state).
	if pending, ok := t.pendingFor("config.md"); ok {
		var c Competition
		if perr := parseFrontMatter(pending, &c); perr != nil {
			return nil, perr
		}
		return t.store.copyCompetition(&c), nil
	}
	return t.store.loadCompetitionLocked(compID)
}

func (t *storeTx) SaveCompetition(c *Competition) error {
	if err := t.checkCompID(c.ID); err != nil {
		return err
	}
	return t.store.saveCompetitionLocked(c, t.txWriteFn())
}

func (t *storeTx) SaveCompetitionChanged(c *Competition) (bool, error) {
	if err := t.checkCompID(c.ID); err != nil {
		return false, err
	}
	return t.store.saveCompetitionChangedLocked(c, t.txWriteFn())
}

func (t *storeTx) LoadPools(compID string) ([]helper.Pool, error) {
	if err := t.checkCompID(compID); err != nil {
		return nil, err
	}
	// Read-your-own-writes: pools.csv is staged in the WAL, so the pools this
	// transaction saved are what it loads next, parsed once per staged write
	// (t.pools).
	if t.poolsParsed {
		return t.store.copyPools(t.pools), nil
	}
	if pending, ok := t.pendingFor("pools.csv"); ok {
		stagedPoolsParses.Add(1)
		pools, err := parsePoolsReader(t.store.compPath(compID, "pools.csv"), bytes.NewReader(pending))
		if err != nil {
			return nil, err
		}
		t.pools, t.poolsParsed = pools, true
		return t.store.copyPools(pools), nil
	}
	return t.store.loadPoolsLocked(compID)
}

func (t *storeTx) SavePools(compID string, pools []helper.Pool) error {
	if err := t.checkCompID(compID); err != nil {
		return err
	}
	return t.store.savePoolsLocked(compID, pools, t.txWriteFn())
}

func (t *storeTx) LoadPoolMatches(compID string) ([]MatchResult, error) {
	if err := t.checkCompID(compID); err != nil {
		return nil, err
	}
	if pending, ok := t.pendingFor("pool-matches.csv"); ok {
		results, err := parsePoolMatchesBytes(pending)
		if err != nil {
			return nil, err
		}
		return t.store.copyMatchResults(results), nil
	}
	return t.store.LoadPoolMatchesLocked(compID)
}

func (t *storeTx) SavePoolMatches(compID string, matches []MatchResult) error {
	if err := t.checkCompID(compID); err != nil {
		return err
	}
	if err := ValidateCompetitionID(compID); err != nil {
		return err
	}
	return t.store.savePoolMatchesLocked(compID, matches, t.txWriteFn())
}

func (t *storeTx) LoadBracket(compID string) (*Bracket, error) {
	if err := t.checkCompID(compID); err != nil {
		return nil, err
	}
	if pending, ok := t.pendingFor("bracket.json"); ok {
		b, err := parseBracketBytes(pending)
		if err != nil {
			return nil, err
		}
		return t.store.copyBracket(b), nil
	}
	return t.store.loadBracketLocked(compID)
}

func (t *storeTx) SaveBracket(compID string, b *Bracket) error {
	if err := t.checkCompID(compID); err != nil {
		return err
	}
	if err := ValidateCompetitionID(compID); err != nil {
		return err
	}
	return t.store.saveBracketLocked(compID, b, t.txWriteFn())
}

func (t *storeTx) LoadCompetitorStatus(compID string) (map[string]domain.CompetitorStatus, error) {
	if err := t.checkCompID(compID); err != nil {
		return nil, err
	}
	if pending, ok := t.pendingFor(competitorStatusFilename); ok {
		return parseCompetitorStatusBytes(pending)
	}
	return t.store.loadCompetitorStatusLocked(compID)
}

func (t *storeTx) SetCompetitorStatus(compID string, status domain.CompetitorStatus) error {
	if err := t.checkCompID(compID); err != nil {
		return err
	}
	// Read-your-own-writes: if competitor-status.yaml is already
	// staged, merge into the staged map. Without this, two
	// SetCompetitorStatus calls in the same tx would have the
	// second one re-load the disk state (missing the first write)
	// and effectively lose the first.
	if pending, ok := t.pendingFor(competitorStatusFilename); ok {
		if err := status.Validate(); err != nil {
			return err
		}
		current, perr := parseCompetitorStatusBytes(pending)
		if perr != nil {
			return perr
		}
		if status.RecordedAt.IsZero() {
			status.RecordedAt = time.Now().UTC()
		}
		current[status.PlayerID] = status
		return t.store.saveCompetitorStatusLocked(compID, current, t.txWriteFn())
	}
	return t.store.setCompetitorStatusLocked(compID, status, t.txWriteFn())
}

func (t *storeTx) LoadTeamLineups(compID string) (map[string]domain.TeamLineup, error) {
	all, err := t.LoadTeamLineupsWithRemoved(compID)
	if err != nil {
		return nil, err
	}
	return liveTeamLineups(all), nil
}

// LoadTeamLineupsWithRemoved is Store.LoadTeamLineupsWithRemoved inside the
// transaction: every record, the removed ones included, read-your-own-writes.
func (t *storeTx) LoadTeamLineupsWithRemoved(compID string) (map[string]domain.TeamLineup, error) {
	if err := t.checkCompID(compID); err != nil {
		return nil, err
	}
	if t.lineups == nil {
		var parsed map[string]domain.TeamLineup
		var err error
		if pending, ok := t.pendingFor(teamLineupFilename); ok {
			parsed, err = t.store.parseTeamLineupsBytes(compID, pending)
		} else {
			parsed, err = t.store.loadTeamLineupsLocked(compID)
		}
		if err != nil {
			return nil, err
		}
		t.lineups = parsed
	}
	return copyTeamLineups(t.lineups), nil
}

func (t *storeTx) SetTeamLineup(compID string, l domain.TeamLineup, teamSize int) error {
	if err := t.checkCompID(compID); err != nil {
		return err
	}
	if err := ValidateCompetitionID(compID); err != nil {
		return err
	}
	if err := l.ValidatePositions(teamSize); err != nil {
		return err
	}
	// Read-your-own-writes: merged into what this transaction holds (the
	// staged map when lineups.yaml is already staged), parsed once (m4).
	current, err := t.LoadTeamLineupsWithRemoved(compID)
	if err != nil {
		return err
	}
	l.CompetitionID = compID
	current[lineupStorageKey(l)] = l.Clone()
	if err := t.store.saveTeamLineupsLocked(compID, current, t.txWriteFn()); err != nil {
		return err
	}
	t.keepLineups(current)
	t.noteStartLineup(l)
	return nil
}

// SetTeamLineups is SetTeamLineup for several lineups in ONE staged write of
// lineups.yaml: one parse and one save however many lineups it sets (the
// carry's follow sets every lineup it moved through it, stage 6 review 7). A
// lineup the domain refuses sets none of them.
func (t *storeTx) SetTeamLineups(compID string, ls []domain.TeamLineup, teamSize int) error {
	if len(ls) == 0 {
		return nil
	}
	if err := t.checkCompID(compID); err != nil {
		return err
	}
	if err := ValidateCompetitionID(compID); err != nil {
		return err
	}
	for _, l := range ls {
		if err := l.ValidatePositions(teamSize); err != nil {
			return err
		}
	}
	current, err := t.LoadTeamLineupsWithRemoved(compID)
	if err != nil {
		return err
	}
	for _, l := range ls {
		l.CompetitionID = compID
		current[lineupStorageKey(l)] = l.Clone()
	}
	if err := t.store.saveTeamLineupsLocked(compID, current, t.txWriteFn()); err != nil {
		return err
	}
	t.keepLineups(current)
	for _, l := range ls {
		t.noteStartLineup(l)
	}
	return nil
}

// DeleteTeamLineupForMatch removes the lineup stored for teamID at matchID
// itself (an operator's, or the one the match started with), staged in the
// transaction; nothing stored there is no error.
func (t *storeTx) DeleteTeamLineupForMatch(compID, teamID, matchID string) error {
	_, err := t.RemoveTeamLineupAt(compID, teamID, matchID, 0, 0)
	return err
}

// DeleteTeamLineup is Store.DeleteTeamLineup inside the transaction.
func (t *storeTx) DeleteTeamLineup(compID, teamID string, round int) error {
	_, err := t.RemoveTeamLineupAt(compID, teamID, "", round, 0)
	return err
}

// RemoveTeamLineupAt is Store.RemoveTeamLineupAt inside the transaction:
// the removal ordered by its own stamp (removeTeamLineup in team_lineup.go).
func (t *storeTx) RemoveTeamLineupAt(compID, teamID, matchID string, round int, at int64) (bool, error) {
	if err := t.checkCompID(compID); err != nil {
		return false, err
	}
	current, err := t.LoadTeamLineupsWithRemoved(compID)
	if err != nil {
		return false, err
	}
	removed, changed := removeTeamLineup(current, teamID, matchID, round, t.store.arrivalOrStamp(compID, at))
	if !changed {
		return false, nil
	}
	if err := t.store.saveTeamLineupsLocked(compID, current, t.txWriteFn()); err != nil {
		return false, err
	}
	t.keepLineups(current)
	return removed, nil
}

// LineupArrivalStamp is Store.LineupArrivalStamp inside the transaction: the
// counter is the store's, so it reads nothing the transaction staged.
func (t *storeTx) LineupArrivalStamp(compID string) int64 {
	return t.store.LineupArrivalStamp(compID)
}

// LineupChangeStamp is Store.LineupChangeStamp inside the transaction, on the
// same counter as LineupArrivalStamp.
func (t *storeTx) LineupChangeStamp(compID string, at int64) int64 {
	return t.store.LineupChangeStamp(compID, at)
}

// ReplaceTeamLineupSlot sets the records of one lineup slot (a team's
// starting lineup or a match's own lineup: the live one and the removed ones)
// to records, in ONE staged write: what a save landed on the epochs of the
// slot (engine.LandMatchLineupSave, stage 6 review 8, m1). A lineup the domain
// refuses sets none of them.
func (t *storeTx) ReplaceTeamLineupSlot(compID, teamID, matchID string, round int, records []domain.TeamLineup, teamSize int) error {
	if err := t.checkCompID(compID); err != nil {
		return err
	}
	for _, l := range records {
		if err := l.ValidatePositions(teamSize); err != nil {
			return err
		}
	}
	current, err := t.LoadTeamLineupsWithRemoved(compID)
	if err != nil {
		return err
	}
	for k, l := range current {
		if l.TeamID == teamID && l.MatchID == matchID && (matchID != "" || l.Round == round) {
			delete(current, k)
		}
	}
	for _, l := range records {
		l.CompetitionID = compID
		current[lineupStorageKey(l)] = l.Clone()
	}
	if err := t.store.saveTeamLineupsLocked(compID, current, t.txWriteFn()); err != nil {
		return err
	}
	// No pin is noted: a save never makes one (it turns one it lands on into
	// the operator's own), and a pin it leaves untouched was announced when
	// the start kept it.
	t.keepLineups(current)
	return nil
}

// keptLineup names a lineup a kachinuki match started with that the
// transaction wrote.
type keptLineup struct{ teamID, matchID string }

// noteStartLineup records a lineup a kachinuki match started with (its pin,
// engine/kachinuki_opener.go) for the announcement made once the transaction
// commits (OnStartLineupKept).
func (t *storeTx) noteStartLineup(l domain.TeamLineup) {
	if l.IsStartPin() {
		t.kept = append(t.kept, keptLineup{teamID: l.TeamID, matchID: l.MatchID})
	}
}

// OnStartLineupKept sets fn to be told, after the transaction that wrote it
// commits and its lock is released, of each lineup a kachinuki match started
// with (the server keeps it as the match's own, engine/kachinuki_opener.go),
// so the lineup screens that show the match read it again. One fn per store;
// a later call replaces it.
func (s *Store) OnStartLineupKept(fn func(compID, teamID, matchID string)) {
	s.startLineupKept.Store(&fn)
}

// announceKeptLineups tells the OnStartLineupKept listener of kept.
func (s *Store) announceKeptLineups(compID string, kept []keptLineup) {
	fn := s.startLineupKept.Load()
	if fn == nil || *fn == nil {
		return
	}
	for _, k := range kept {
		(*fn)(compID, k.teamID, k.matchID)
	}
}

func (t *storeTx) LoadPoolRanks(compID string) (map[string]map[string]int, error) {
	if err := t.checkCompID(compID); err != nil {
		return nil, err
	}
	// overrides.json is never staged through the WAL (modifyOverridesChanged
	// writes it directly under s.mu), so there is no pending copy to prefer.
	// s.mu is taken after the competition lock this transaction holds, the
	// order the store keeps everywhere (see overrides.go).
	return t.store.LoadPoolRanks(compID)
}

func (t *storeTx) LoadSquads(compID string) (map[string][]domain.TeamMember, error) {
	if err := t.checkCompID(compID); err != nil {
		return nil, err
	}
	return t.store.loadSquadsVia(t.rosterIO(), compID)
}

func (t *storeTx) LoadParticipants(compID string, withZekkenName bool) ([]domain.Player, error) {
	if err := t.checkCompID(compID); err != nil {
		return nil, err
	}
	// Read-your-own-writes: participants.csv and seeds.csv are staged in the
	// WAL, so the roster this transaction updated is what it loads next.
	return t.store.loadParticipantsVia(t.rosterIO(), compID, withZekkenName, LoadParticipantsOpts{WithSeeds: true})
}

// rosterIO is the transaction's view of the roster files: writes staged
// through txWriteFn, reads answering what was staged.
func (t *storeTx) rosterIO() rosterIO {
	return rosterIO{write: t.txWriteFn(), remove: t.txRemoveFn(), pending: t.pendingFor, removed: t.removedFor}
}

func (t *storeTx) UpdateParticipant(compID, pid string, withZekkenName bool, transform func(*domain.Player) error) (*domain.Player, error) {
	if err := t.checkCompID(compID); err != nil {
		return nil, err
	}
	// nil comp: see Store.UpdateParticipant — the ungated check-in path.
	return t.store.updateParticipantNoLock(t.rosterIO(), compID, pid, withZekkenName, nil, transform)
}

// UpdatePoolMatchByID dispatches to a lock-free body that mirrors
// Store.UpdatePoolMatchByID's load + find + mutate + save sequence.
// Caller (WithTransaction) is responsible for the per-comp lock.
//
// Read-your-own-writes: if pool-matches.csv has been staged earlier
// in this tx (e.g., the K3 rollback path that writes the new score,
// fails eligibility, and rolls back), this load + mutate + save sees
// the staged version, not the stale on-disk version.
func (t *storeTx) UpdatePoolMatchByID(compID, matchID string, mutate func(*MatchResult) error) (bool, error) {
	if err := t.checkCompID(compID); err != nil {
		return false, err
	}
	if err := ValidateCompetitionID(compID); err != nil {
		return false, err
	}
	if pending, ok := t.pendingFor("pool-matches.csv"); ok {
		results, perr := parsePoolMatchesBytes(pending)
		if perr != nil {
			return false, perr
		}
		for i := range results {
			if results[i].ID == matchID {
				// Abort skips the save on the staged path too. Both branches of
				// this method must honour it or a dropped write would leave no
				// footprint outside a transaction and a WAL entry inside one.
				if merr := mutate(&results[i]); merr != nil {
					return true, merr
				}
				return true, t.store.savePoolMatchesLocked(compID, results, t.txWriteFn())
			}
		}
		return false, nil
	}
	return t.store.updatePoolMatchByIDLocked(compID, matchID, mutate, t.txWriteFn())
}

// UpdateBracketMatchByID dispatches to a lock-free body that mirrors
// Store.UpdateBracketMatchByID's load + find + mutate + save sequence. Caller
// (WithTransaction) is responsible for the per-comp lock.
//
// Read-your-own-writes: if bracket.json has been staged earlier in this tx,
// this load + mutate + save sees the staged version, not the stale on-disk
// one (same rationale as UpdatePoolMatchByID / UpdateBracket).
func (t *storeTx) UpdateBracketMatchByID(compID, matchID string, mutate func(*BracketMatch)) (bool, error) {
	if err := t.checkCompID(compID); err != nil {
		return false, err
	}
	if err := ValidateCompetitionID(compID); err != nil {
		return false, err
	}
	if pending, ok := t.pendingFor("bracket.json"); ok {
		b, perr := parseBracketBytes(pending)
		if perr != nil {
			return false, perr
		}
		if bm := findBracketMatchByID(b, matchID); bm != nil {
			mutate(bm)
			return true, t.store.saveBracketLocked(compID, b, t.txWriteFn())
		}
		return false, nil
	}
	return t.store.updateBracketMatchByIDLocked(compID, matchID, mutate, t.txWriteFn())
}

// UpdateBracket dispatches to a lock-free body that mirrors
// Store.UpdateBracket's load + mutate + save sequence. Caller
// (WithTransaction) is responsible for the per-comp lock.
//
// Read-your-own-writes: see UpdatePoolMatchByID for the same
// staged-vs-disk rationale.
func (t *storeTx) UpdateBracket(compID string, mutate func(*Bracket) error) error {
	if err := t.checkCompID(compID); err != nil {
		return err
	}
	if err := ValidateCompetitionID(compID); err != nil {
		return err
	}
	if pending, ok := t.pendingFor("bracket.json"); ok {
		b, perr := parseBracketBytes(pending)
		if perr != nil {
			return perr
		}
		if err := mutate(b); err != nil {
			return err
		}
		return t.store.saveBracketLocked(compID, b, t.txWriteFn())
	}
	return t.store.updateBracketLocked(compID, mutate, t.txWriteFn())
}
