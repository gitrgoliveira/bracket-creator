package state

import (
	"encoding/json"
	"log/slog"
	"maps"
	"os"
	"sync/atomic"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
)

func (s *Store) LoadBracket(compID string) (*Bracket, error) {
	if err := ValidateCompetitionID(compID); err != nil {
		return nil, err
	}

	// Before the read lock: legacy shapes convert on first read, under the
	// WRITE lock (legacy_upgrade.go). No-op after the first call per comp.
	// Must NOT run from loadBracketLocked or any caller that already holds
	// the per-comp lock (e.g. storeTx.LoadBracket, WithTransaction bodies) --
	// same rule as LoadPools/LoadPoolMatches, whose own EnsureLegacyUpgraded
	// calls carry the full explanation.
	s.EnsureLegacyUpgraded(compID)

	bracket, err := s.cachedBracket(compID)
	if err != nil {
		return nil, err
	}
	return s.copyBracket(bracket), nil
}

// StampRoundZeroSideIDsFromDrawOrder assigns SideAID/SideBID (and, for an
// already-resolved bye, WinnerID) on every round-0 match from b.DrawOrder,
// which is positional: DrawOrder[k] is the k-th non-empty round-0 leaf,
// walking Rounds[0] in array order and SideA before SideB within each match
// (helper.CreateBalancedTree/SlotArray are order-preserving, so a bare
// left-to-right count reconstructs the mapping exactly -- see DrawOrder's own
// field comment). Exact even when two leaves share a display name, because it
// never compares names.
//
// Shared by the two producers that can reconstruct round-0 identity this way:
// engine.buildBracketFromDraw calls it once at generation time (before the
// bye-propagation pass runs, so a walkover's WinnerID propagates too), and
// EnsureLegacyUpgraded's bracket-repair step (legacy_upgrade.go) calls it on
// a legacy bracket.json that already carries DrawOrder but predates these
// fields. One implementation, two callers, so the positional rule cannot
// drift between "stamp on generation" and "repair on load".
//
// No-op when DrawOrder or Rounds is empty: a pool-fed (mixed) bracket never
// carries DrawOrder (its competitors are numbered pool by pool instead, see
// DrawOrder's own comment), and a not-yet-drawn bracket has no rounds to
// stamp.
//
// Idempotent: a side that already carries an id is skipped for assignment
// but still advances the positional counter, so calling this twice, or over
// a bracket some of whose round-0 sides are already stamped, changes nothing
// further and never double-consumes a DrawOrder entry.
//
// Reports whether anything changed, so a caller with a "no-op means don't
// save" contract (the legacy repair) can skip the rewrite.
func (b *Bracket) StampRoundZeroSideIDsFromDrawOrder() bool {
	if b == nil || len(b.DrawOrder) == 0 || len(b.Rounds) == 0 {
		return false
	}
	changed := false
	k := 0
	consume := func(sideEmpty bool, id *string) {
		if sideEmpty {
			return
		}
		if *id == "" {
			if k < len(b.DrawOrder) {
				*id = b.DrawOrder[k]
				changed = true
			}
		}
		k++
	}
	for i := range b.Rounds[0] {
		m := &b.Rounds[0][i]
		consume(m.SideA == "", &m.SideAID)
		consume(m.SideB == "", &m.SideBID)
		// A round-0 bye is auto-resolved (Winner set) before this runs, so its
		// winner id is derivable from the sides just stamped above. Uses the
		// row's OWN resolved sides, never a fresh lookup, and only when they
		// are distinguishable (domain.AttributeWinnerSide's name branch, the
		// same rule the pool-matches legacy repair applies) -- gated on
		// SideA != SideB exactly like deriveWinner's sibling guard in
		// legacy_upgrade.go (bc-brid: this call used to skip
		// that guard, so a completed round-0 match between two same-name
		// competitors -- legal per CheckDuplicateEntriesByNameDojo -- had
		// AttributeWinnerSide's name path fall back to crediting SideA
		// unconditionally, inventing a coin-flip WinnerID for whichever
		// competitor happened to be seated there rather than leaving it empty
		// like every other unresolvable same-name row in this file).
		if m.Winner != "" && m.WinnerID == "" && (m.SideA == "" || m.SideA != m.SideB) {
			switch domain.AttributeWinnerSide(domain.WinnerAttribution{Winner: m.Winner, SideA: m.SideA, SideB: m.SideB}) {
			case domain.MatchSideA:
				if m.SideAID != "" {
					m.WinnerID = m.SideAID
					changed = true
				}
			case domain.MatchSideB:
				if m.SideBID != "" {
					m.WinnerID = m.SideBID
					changed = true
				}
			}
		}
	}
	return changed
}

// bracketParses counts the parses of a bracket.json read from disk, for the
// tests that pin the locked loader to the parsed-file cache
// (locked_cache_test.go). parseBracketBytes alone (a transaction's staged
// bytes) does not count.
var bracketParses atomic.Int64

func (s *Store) parseBracketFile(path string) (any, error) {
	raw, err := s.root.readFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return &Bracket{Rounds: [][]BracketMatch{}}, nil
		}
		return nil, err
	}
	bracketParses.Add(1)
	b, err := parseBracketBytes(raw)
	if err != nil {
		return nil, err
	}
	return b, nil
}

// parseBracketBytes parses a bracket.json blob from in-memory bytes.
// Used by tx-internal read-your-own-writes: the storeTx loader peeks
// at WAL-staged bytes (via wal.PendingBytes) and falls through to
// this parser. Same never-nil contract as parseBracketFile: an empty
// or absent slice deserializes to `&Bracket{Rounds: [][]BracketMatch{}}`.
func parseBracketBytes(raw []byte) (*Bracket, error) {
	if len(raw) == 0 {
		return &Bracket{Rounds: [][]BracketMatch{}}, nil
	}
	var b Bracket
	if err := json.Unmarshal(raw, &b); err != nil {
		// Located, so the operator is told which line and column to look at
		// rather than being handed a generic failure. Nothing is written on
		// this path: both bracket write paths abort before saving, so the file
		// stays exactly as it was left, which is what makes a hand repair the
		// right advice here.
		return nil, corruptJSON("bracket.json", raw, err)
	}
	// Clamp negative engi flag counts to 0 on load, symmetric with the pool CSV
	// parser (pools.go parsePoolMatchesRecords): flags are validated
	// non-negative at the HTTP boundary, so a corrupted / hand-edited
	// bracket.json must not load negative counts that would break engi
	// standings / score rendering.
	b.eachMatch(func(m *BracketMatch) {
		clampBracketMatchFlags(m)
		// Legacy score strings fold into ippon arrays, and legacy
		// decidedByHantei flags fold into the mark inside them, on load
		// (legacy_hantei.go).
		m.NormalizeLegacy()
	})
	return &b, nil
}

// asStoredBracket gives b, a copy saveBracketLocked has just written, the shape
// a read of that file gives, so the body it publishes is the body a read would
// give (the locked loader serves that body to transactions): the empty lists
// and maps the file omits (omitempty) read back as nil, and the read's own
// folds (clampBracketMatchFlags, NormalizeLegacy) run as parseBracketBytes runs
// them. copyBracket already gives an empty IpponsA, IpponsB, Feeders and
// DrawOrder as nil. The round trip in locked_cache_test.go pins it.
func asStoredBracket(b *Bracket) {
	b.eachMatch(func(m *BracketMatch) {
		if len(m.SubResults) == 0 {
			m.SubResults = nil
		}
		if len(m.GroupStamps) == 0 {
			m.GroupStamps = nil
		}
		if len(m.EventSeqs) == 0 {
			m.EventSeqs = nil
		}
		if len(m.TurnedAway) == 0 {
			m.TurnedAway = nil
		}
		clampBracketMatchFlags(m)
		m.NormalizeLegacy()
	})
}

// eachMatch calls fn with every match of b, to change in place: the rounds in
// order, then the bronze beside them.
func (b *Bracket) eachMatch(fn func(*BracketMatch)) {
	for i := range b.Rounds {
		for j := range b.Rounds[i] {
			fn(&b.Rounds[i][j])
		}
	}
	if b.ThirdPlaceMatch != nil {
		fn(b.ThirdPlaceMatch)
	}
}

// clampBracketMatchFlags forces negative engi flag counts to 0 (see
// parseBracketBytes). Non-negative values pass through unchanged.
//
// Logged, because a clamp DISCARDS a recorded figure and the next save writes
// the 0 back, so the original is gone: the same silent-loss shape the sub-bout
// cell had. The value clamped is nonsense (a negative count of referee flags)
// so there is nothing recoverable to preserve, but an organiser who typed it
// deserves to learn that the file no longer says what they wrote.
func clampBracketMatchFlags(m *BracketMatch) {
	if m.FlagsA < 0 {
		slog.Warn("state: bracket match flag count clamped to 0",
			"matchID", m.ID, "side", "A", "value", m.FlagsA)
		m.FlagsA = 0
	}
	if m.FlagsB < 0 {
		slog.Warn("state: bracket match flag count clamped to 0",
			"matchID", m.ID, "side", "B", "value", m.FlagsB)
		m.FlagsB = 0
	}
}

func (s *Store) copyBracket(b *Bracket) *Bracket {
	if b == nil {
		return nil
	}
	res := &Bracket{
		Rounds:       make([][]BracketMatch, len(b.Rounds)),
		Preview:      b.Preview,
		TimesSettled: b.TimesSettled,
	}
	if b.DrawOrder != nil {
		res.DrawOrder = append([]string(nil), b.DrawOrder...)
	}
	for i, round := range b.Rounds {
		res.Rounds[i] = make([]BracketMatch, len(round))
		copy(res.Rounds[i], round)
		// The shallow copy above aliases the Encho pointer, SubResults slice
		// (and its nested IpponsA/B/Encho), the Feeders slice, and the match's
		// own IpponsA/IpponsB slices with the cached bracket; so a caller
		// mutating a returned match could corrupt cached state without going
		// through SaveBracket/UpdateBracket. Deep-copy them to match the pool
		// match copy path (copyMatchResults).
		for j := range res.Rounds[i] {
			res.Rounds[i][j].Encho = round[j].Encho.Clone()
			res.Rounds[i][j].SubResults = CloneSubResults(round[j].SubResults)
			res.Rounds[i][j].GroupStamps = CloneGroupStamps(round[j].GroupStamps)
			res.Rounds[i][j].MarkIDs = round[j].MarkIDs.Clone()
			res.Rounds[i][j].EventSeqs = CloneGroupStamps(round[j].EventSeqs)
			res.Rounds[i][j].TurnedAway = maps.Clone(round[j].TurnedAway)
			res.Rounds[i][j].ReplacedResult = round[j].ReplacedResult.Clone()
			res.Rounds[i][j].Call = round[j].Call.Clone()
			res.Rounds[i][j].IneligibleSides = clonePtr(round[j].IneligibleSides)
			res.Rounds[i][j].WithdrawnStatus = clonePtr(round[j].WithdrawnStatus)
			if round[j].Feeders != nil {
				res.Rounds[i][j].Feeders = append([]string(nil), round[j].Feeders...)
			}
			if round[j].IpponsA != nil {
				res.Rounds[i][j].IpponsA = append([]string(nil), round[j].IpponsA...)
			}
			if round[j].IpponsB != nil {
				res.Rounds[i][j].IpponsB = append([]string(nil), round[j].IpponsB...)
			}
		}
	}
	// Deep-copy the optional bronze match so a returned bracket never aliases the
	// cached ThirdPlaceMatch pointer (or its nested Encho/SubResults/Feeders/
	// IpponsA/B).
	if b.ThirdPlaceMatch != nil {
		tpm := *b.ThirdPlaceMatch
		tpm.Encho = b.ThirdPlaceMatch.Encho.Clone()
		tpm.SubResults = CloneSubResults(b.ThirdPlaceMatch.SubResults)
		tpm.GroupStamps = CloneGroupStamps(b.ThirdPlaceMatch.GroupStamps)
		tpm.MarkIDs = b.ThirdPlaceMatch.MarkIDs.Clone()
		tpm.EventSeqs = CloneGroupStamps(b.ThirdPlaceMatch.EventSeqs)
		tpm.TurnedAway = maps.Clone(b.ThirdPlaceMatch.TurnedAway)
		tpm.ReplacedResult = b.ThirdPlaceMatch.ReplacedResult.Clone()
		tpm.Call = b.ThirdPlaceMatch.Call.Clone()
		tpm.IneligibleSides = clonePtr(b.ThirdPlaceMatch.IneligibleSides)
		tpm.WithdrawnStatus = clonePtr(b.ThirdPlaceMatch.WithdrawnStatus)
		if b.ThirdPlaceMatch.Feeders != nil {
			tpm.Feeders = append([]string(nil), b.ThirdPlaceMatch.Feeders...)
		}
		if b.ThirdPlaceMatch.IpponsA != nil {
			tpm.IpponsA = append([]string(nil), b.ThirdPlaceMatch.IpponsA...)
		}
		if b.ThirdPlaceMatch.IpponsB != nil {
			tpm.IpponsB = append([]string(nil), b.ThirdPlaceMatch.IpponsB...)
		}
		res.ThirdPlaceMatch = &tpm
	}
	return res
}

func (s *Store) SaveBracket(compID string, b *Bracket) error {
	// Defense-in-depth: validate compID before acquiring the lock and
	// writing via compPath. StartCompetition can reach this path via
	// generateKnockout(comp.ID, ...), a corrupted or out-of-band edit
	// to config.md with a traversal-shaped ID could otherwise make
	// bracket.json land outside the competition directory. Sibling
	// LoadBracket and UpdateBracket already validate; align with them.
	if err := ValidateCompetitionID(compID); err != nil {
		return err
	}
	mu, lockErr := s.lockCompWrite(compID)
	if lockErr != nil {
		return lockErr
	}
	defer mu.Unlock()

	if err := s.saveBracketLocked(compID, b, s.directWrite); err != nil {
		return err
	}
	s.settleRoundLineupsAfterWrite(compID)
	return nil
}

// loadBracketLocked reads the bracket through the parsed-file cache
// (loadCachedLocked) WITHOUT acquiring the per-competition lock, and answers a
// copy the caller may change. Caller MUST already hold the per-comp lock
// (typically via WithTransaction). The cache is never behind the file under
// that lock: every in-process writer publishes its body (or invalidates, or
// removes the file) before it releases the lock, and the mtime check catches
// an edit made outside the app.
//
// Returns an empty `&Bracket{Rounds: [][]BracketMatch{}}` when no file
// exists, matching LoadBracket's never-nil contract.
func (s *Store) loadBracketLocked(compID string) (*Bracket, error) {
	if err := ValidateCompetitionID(compID); err != nil {
		return nil, err
	}
	parsed, err := s.loadCachedLocked(compID, "bracket.json", s.parseBracketFile)
	if err != nil {
		return nil, err
	}
	bracket, _ := parsed.(*Bracket)
	return s.copyBracket(bracket), nil
}

// saveBracketLocked persists the bracket to disk and refreshes the
// cache. Caller MUST hold the per-competition lock
// (s.getCompLock(compID)). Used by both SaveBracket (which takes the
// lock) and UpdateBracket (which holds the lock across
// load + mutate + save).
//
// The write parameter routes the actual file write; directWrite
// (default) goes straight to atomicWriteFile, while a WAL-capturing
// writer (from storeTx) stages the bytes in the transaction's
// intent log for deferred commit. The cache refresh runs in BOTH
// modes, readers within the same tx body need to see the staged
// bytes via the cache because the on-disk file hasn't moved yet;
// and the cache mtime is updated using the LOCAL file's mtime which
// is unchanged in WAL mode (so a follow-up cache-aware Load will
// re-parse from the cached copy without going to disk). T211/T212.
func (s *Store) saveBracketLocked(compID string, b *Bracket, write writeFn) error {
	path := s.compPath(compID, "bracket.json")
	// The copy is what is written and published: it holds Rounds as a list
	// even when b holds none, so the file reads back as the body published,
	// and a call this write ends is ended in both, never in the caller's b.
	published := s.copyBracket(b)
	if published != nil {
		published.endStaleCalls(s.now())
	}
	data, err := json.MarshalIndent(published, "", "  ")
	if err != nil {
		return err
	}

	if err := write(path, data, 0600); err != nil {
		return err
	}

	// No bracket publishes nothing (the next read parses the file), never a
	// nil *Bracket the cache would serve.
	var body any
	if published != nil {
		asStoredBracket(published)
		body = published
	}
	cache := s.getFileCache(compID, "bracket.json")
	cache.mu.Lock()
	cache.data = body
	cache.mtime = s.FileMtime(compID, "bracket.json")
	cache.mu.Unlock()

	// Bump last, mirroring savePoolMatchesLocked: this is the single chokepoint
	// every bracket writer funnels through (SaveBracket, UpdateBracket,
	// UpdateBracketMatchByID, and the storeTx variants), so any future cache
	// keyed on FileVersion("bracket.json") invalidates by construction rather
	// than depending on a new writer remembering to bump (mp-gmcg review R4; per
	// CLAUDE.md an extra bump only costs a recompute, a missed one serves stale
	// data). No version-keyed consumer reads the bracket token today, so this is
	// hardening against the asymmetry, not a live-bug fix.
	s.bumpFileVersion(compID, "bracket.json")

	return nil
}

// UpdateBracket atomically loads the bracket for compID, calls mutate
// with the loaded bracket (always non-nil, parseBracketFile returns an
// empty `&Bracket{Rounds: [][]BracketMatch{}}` when no file exists yet;
// so callers can rely on a non-nil receiver and an empty Rounds slice
// as the "no bracket yet" sentinel), and, if mutate returns nil,
// persists the bracket. The entire load + mutate + save sequence runs
// under the per-competition lock so concurrent calls serialize
// correctly.
//
// mutate may modify the bracket arbitrarily (e.g. update one match AND
// propagate the winner to the next round), this is the more general
// primitive that supports recordBracketMatchResult's
// propagateBracketWinner behavior. For single-match mutations, see
// also engine.withBracketMatch which delegates to this.
//
// If mutate returns a non-nil error, no write happens and the error
// is returned unchanged (callers can use errors.Is to discriminate
// not-found vs validation vs I/O). Importantly, returning errors from
// mutate is how callers signal "match not found, don't save the
// unchanged bracket back", the alternative ("found" bool) would
// either save unnecessarily or duplicate the not-found error path
// at every caller.
//
// IMPORTANT: mutate runs while this method holds the per-competition
// lock. It MUST NOT call any other Store method that acquires the
// same lock (SavePoolMatches, SaveBracket, SaveCompetitionChanged,
// recursive UpdateBracket / UpdatePoolMatchByID / UpdateBracket calls,
// etc.), `sync.Mutex` is non-recursive and would deadlock.
func (s *Store) UpdateBracket(compID string, mutate func(*Bracket) error) error {
	if err := ValidateCompetitionID(compID); err != nil {
		return err
	}

	mu, lockErr := s.lockCompWrite(compID)
	if lockErr != nil {
		return lockErr
	}
	defer mu.Unlock()

	if err := s.updateBracketLocked(compID, mutate, s.directWrite); err != nil {
		return err
	}
	s.settleRoundLineupsAfterWrite(compID)
	return nil
}

// updateBracketLocked is the lock-free body of UpdateBracket. Caller
// MUST already hold the per-comp write lock. Used by the tx-aware
// path so the same load + mutate + save sequence runs without
// re-acquiring the lock from inside a WithTransaction closure
// (T156, NFR-010). The write parameter selects direct-to-disk vs
// WAL-capturing semantics (see saveBracketLocked).
func (s *Store) updateBracketLocked(compID string, mutate func(*Bracket) error, write writeFn) error {
	// Through the locked loader, which answers a copy, so mutate never edits
	// the cached body (see loadBracketLocked for why the cache is current
	// under the lock).
	bracket, err := s.loadBracketLocked(compID)
	if err != nil {
		return err
	}

	if err := mutate(bracket); err != nil {
		return err
	}

	// bracket is always non-nil here, parseBracketFile returns an empty
	// `&Bracket{...}` on missing file (never nil). The nil-check would be
	// dead code; trust the contract from parseBracketFile.
	return s.saveBracketLocked(compID, bracket, write)
}

// findBracketMatchByID returns a pointer to the bracket match with the given
// ID — searching the rounds FIRST, then the ThirdPlaceMatch sibling — or nil.
// The bronze (3rd-place) match is a SIBLING of Rounds, not an element, so a
// rounds-only loop never reaches it: forgetting that branch is the recurring
// bug this shared walk exists to prevent (mp-gmcg). It walks a bracket only;
// callers that also need pool matches wrap it (e.g. MatchStatusByID below).
func findBracketMatchByID(b *Bracket, matchID string) *BracketMatch {
	if b == nil {
		return nil
	}
	for rIdx := range b.Rounds {
		for mIdx := range b.Rounds[rIdx] {
			if b.Rounds[rIdx][mIdx].ID == matchID {
				return &b.Rounds[rIdx][mIdx]
			}
		}
	}
	if b.ThirdPlaceMatch != nil && b.ThirdPlaceMatch.ID == matchID {
		return b.ThirdPlaceMatch
	}
	return nil
}

// MatchByID is findBracketMatchByID for a caller outside this package that
// mutates a bracket match inside UpdateBracket and may need to abort the
// write (UpdateBracketMatchByID's mutate cannot): rounds first, then the
// bronze sibling, or nil.
func (b *Bracket) MatchByID(matchID string) *BracketMatch {
	return findBracketMatchByID(b, matchID)
}

// MatchStatusByID returns the status of the match with the given ID, searching
// pool matches FIRST, then the bracket (rounds, then the bronze sibling), or
// found=false. It reads the CACHED parse directly and copies NOTHING: the
// caller wants only the status enum, so this avoids the deep SubResults/bracket
// clone that LoadPoolMatches / LoadBracket make on every call (mp-gmcg review
// E5). Only VALUES are returned — the cached slices are never exposed or
// mutated, so reading them without a defensive copy is safe (writers replace
// the cached parse, never mutate it in place). The no-copy read is the whole
// reason this exists as a separate traversal rather than a status projection
// over a fuller snapshot reader.
func (s *Store) MatchStatusByID(compID, matchID string) (MatchStatus, bool, error) {
	if err := ValidateCompetitionID(compID); err != nil {
		return "", false, err
	}
	results, err := s.cachedPoolMatches(compID)
	if err != nil {
		return "", false, err
	}
	for i := range results {
		if results[i].ID == matchID {
			return results[i].Status, true, nil
		}
	}
	b, err := s.cachedBracket(compID)
	if err != nil {
		return "", false, err
	}
	if b != nil {
		if bm := findBracketMatchByID(b, matchID); bm != nil {
			return bm.Status, true, nil
		}
	}
	return "", false, nil
}

// MatchSidesByID returns the STORED pairing (sideA, sideB, sideAID, sideBID)
// for the match with the given ID, searching pool matches first then the
// bracket (rounds, then the bronze sibling), or found=false. Same no-copy
// cached-read shape as MatchStatusByID and for the same reason: a caller
// that only wants the side identity should not pay for a deep
// SubResults/bracket clone.
//
// Purpose: a score payload is allowed to omit sideA/sideB (the engine's
// reconcileSides backfills them from the stored pairing before any write
// lands), but the request-boundary legacy-hantei fold
// (state.MatchResult.NormalizeLegacyHantei) runs BEFORE that backfill and
// needs to know the real sides to attribute a flagged verdict to a
// competitor. Handlers call this to backfill the payload's sides for
// attribution purposes only, ahead of validation; the engine's own
// reconcileSides still runs its normal (redundant, idempotent) backfill
// and mismatch check afterwards, so this read cannot weaken that guard.
//
// sideAID/sideBID are the bc-dmsr follow-up (mobileapp review): the SPA
// sends winnerId but never sideAId/sideBId (it computes them locally for its
// own mark placement and discards them - api_serializers.jsx), so
// validateHanteiMarkPlacement never saw all three ids and fell back to a
// name comparison the engine's later id-aware stripInvalidHantei could
// disagree with. Handlers backfill the omitted ids from here the same way
// they already backfill the omitted names, so the validator and the engine
// attribute by the SAME triple. Pool matches carry ids (SideAID/SideBID);
// since bc-brid a bracket match does too (stamped by every bracket writer,
// see BracketMatch.SideAID's own comment), so sideAID/sideBID are only ""
// for a bracket result when the match's own row was never stamped -- a bye,
// an unresolved feeder, or a legacy row a repair could not resolve -- in
// which case the caller's existing name fallback still applies unchanged.
func (s *Store) MatchSidesByID(compID, matchID string) (sideA, sideB, sideAID, sideBID string, found bool, err error) {
	if err := ValidateCompetitionID(compID); err != nil {
		return "", "", "", "", false, err
	}
	results, err := s.cachedPoolMatches(compID)
	if err != nil {
		return "", "", "", "", false, err
	}
	for i := range results {
		if results[i].ID == matchID {
			return results[i].SideA, results[i].SideB, results[i].SideAID, results[i].SideBID, true, nil
		}
	}
	b, err := s.cachedBracket(compID)
	if err != nil {
		return "", "", "", "", false, err
	}
	if b != nil {
		if bm := findBracketMatchByID(b, matchID); bm != nil {
			return bm.SideA, bm.SideB, bm.SideAID, bm.SideBID, true, nil
		}
	}
	return "", "", "", "", false, nil
}

// UpdateBracketMatchByID finds the bracket match with the given ID (via
// findBracketMatchByID, so rounds AND the bronze sibling), applies mutate, and
// saves. Returns found=false with NO write when no match has that ID. This is
// the bracket-match analogue of UpdatePoolMatchByID (mp-gmcg review): a
// consumer mutating one bracket match by id no longer hand-rolls the
// load → walk-rounds → bronze-sibling → save sequence, so the bronze branch
// can't be forgotten in a copy of it.
//
// IMPORTANT: mutate runs under the per-competition lock; it MUST NOT call any
// other Store method that acquires the same lock (the non-recursive mutex
// deadlocks). Same contract as UpdateBracket.
func (s *Store) UpdateBracketMatchByID(compID, matchID string, mutate func(*BracketMatch)) (bool, error) {
	if err := ValidateCompetitionID(compID); err != nil {
		return false, err
	}
	mu, lockErr := s.lockCompWrite(compID)
	if lockErr != nil {
		return false, lockErr
	}
	defer mu.Unlock()
	found, err := s.updateBracketMatchByIDLocked(compID, matchID, mutate, s.directWrite)
	if found && err == nil {
		s.settleRoundLineupsAfterWrite(compID)
	}
	return found, err
}

// updateBracketMatchByIDLocked is the lock-free body of UpdateBracketMatchByID
// (caller holds the per-comp write lock), mirroring updatePoolMatchByIDLocked.
// It saves ONLY when the match is found, so a miss costs a load but no write.
func (s *Store) updateBracketMatchByIDLocked(compID, matchID string, mutate func(*BracketMatch), write writeFn) (bool, error) {
	// Through the locked loader, which answers a copy (see updateBracketLocked).
	bracket, err := s.loadBracketLocked(compID)
	if err != nil {
		return false, err
	}
	if bm := findBracketMatchByID(bracket, matchID); bm != nil {
		mutate(bm)
		return true, s.saveBracketLocked(compID, bracket, write)
	}
	return false, nil
}
