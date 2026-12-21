package engine

import (
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	bctest "github.com/gitrgoliveira/bracket-creator/internal/test"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Operator ruling: "all results must be recorded into storage" — a recorded
// daihyosen hantei must never be erased by a writer that did not address it.
// preserveSubHantei guards each forward SubResults replacement: the bracket
// writes call it via preserveDaihyosenOutcome, the pool writes via
// applyPoolWrite (see that function for why it is shared). These tests are the
// unit truth table plus an end-to-end run through BOTH pool paths; the shared
// merge makes that parity structural, but the end-to-end runs stay because they
// pin the behaviour the operator sees, not the arrangement of the code.
//
// The verdict is the domain.HanteiMark entry in the WINNER's ippon slice (the
// mark IS the record, operator ruling 2026-08-21). preserveSubHantei restores
// it onto a SCORELINE-silent row (no winner, no scoring ippons, no mark, nil
// legacy flag) by copying prior's ippons wholesale — the mark travels in the
// copy, so there is no separate flag left to raise.
func TestPreserveSubHantei(t *testing.T) {
	dh := state.DaihyosenSubPosition
	storedSubs := func() []state.SubMatchResult {
		return []state.SubMatchResult{
			{Position: 1, SideA: "K1", SideB: "O1", IpponsA: []string{"M"}, Winner: "K1", Decision: "fought"},
			{Position: dh, SideA: "Kyoto", SideB: "Osaka", IpponsA: []string{domain.HanteiMark}, IpponsB: []string{},
				Winner: "Kyoto", Decision: "daihyosen"},
		}
	}

	t.Run("verdict-silent stale snapshot preserves the stored verdict", func(t *testing.T) {
		incoming := []state.SubMatchResult{
			{Position: 1, SideA: "K1", SideB: "O1", IpponsA: []string{"M", "K"}, Winner: "K1", Decision: "fought"},
			{Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen"}, // no verdict, no winner
		}
		preserveSubHantei(storedSubs(), incoming)
		require.True(t, incoming[1].HanteiDecided())
		assert.Equal(t, "Kyoto", incoming[1].Winner)
		// The unrelated bout correction is untouched.
		assert.Equal(t, []string{"M", "K"}, incoming[0].IpponsA)
	})

	t.Run("a row recording no ippons inherits the stored scoreline too", func(t *testing.T) {
		// A writer silent about the verdict is silent about the SCORELINE the
		// verdict rests on, so both travel. Without this the 1-1 hantei would
		// persist as 0-0, which moves the Ht to the other slot and drops (E).
		stored := []state.SubMatchResult{{
			Position: dh, SideA: "Kyoto", SideB: "Osaka",
			IpponsA: []string{"M", domain.HanteiMark}, IpponsB: []string{"K"},
			Encho:  &state.EnchoMetadata{PeriodCount: 1},
			Winner: "Kyoto", Decision: "daihyosen",
		}}
		incoming := []state.SubMatchResult{{Position: dh, SideA: "Kyoto", SideB: "Osaka"}}
		preserveSubHantei(stored, incoming)
		require.True(t, incoming[0].HanteiDecided())
		assert.Equal(t, []string{"M", domain.HanteiMark}, incoming[0].IpponsA)
		assert.Equal(t, []string{"K"}, incoming[0].IpponsB)
		require.NotNil(t, incoming[0].Encho)
		assert.Equal(t, 1, incoming[0].Encho.PeriodCount)
		assert.Equal(t, "daihyosen", incoming[0].Decision)
		// Deep copy: mutating the restored row must not reach back into store state.
		incoming[0].IpponsA[0] = "K"
		assert.Equal(t, []string{"M", domain.HanteiMark}, stored[0].IpponsA)
		incoming[0].Encho.PeriodCount = 9
		assert.Equal(t, 1, stored[0].Encho.PeriodCount)
	})

	t.Run("a row that supplies its own markless ippons clears the verdict", func(t *testing.T) {
		// Semantic flip (rule 4): this used to read "a row that records its own
		// ippons keeps them" and asserted the verdict survived. The ippons ARE
		// the verdict channel now: preserveSubHantei only restores onto a row
		// that is scoreline-silent too (the copy branch above). A row that
		// supplies its own scoreline — even one that happens to still be tied —
		// has spoken for itself and gets no verdict it did not carry.
		stored := []state.SubMatchResult{{
			Position: dh, SideA: "Kyoto", SideB: "Osaka",
			IpponsA: []string{"M", domain.HanteiMark}, IpponsB: []string{"K"},
			Winner: "Kyoto", Decision: "daihyosen",
		}}
		incoming := []state.SubMatchResult{{
			Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen",
			IpponsA: []string{"D"}, IpponsB: []string{"T"},
		}}
		preserveSubHantei(stored, incoming)
		assert.False(t, incoming[0].HanteiDecided(), "own markless ippons carry no verdict")
		assert.Equal(t, []string{"D"}, incoming[0].IpponsA, "the writer's own scoreline is untouched")
		assert.Equal(t, []string{"T"}, incoming[0].IpponsB)
		// The verdict and its consequence move as ONE atomic unit: a row that
		// supplied its own scoreline (even a tied one, as here — "D"/"T" is
		// 1-1) gets no mark, so it must get no winner either. Before the fix
		// this still fell through to `in.Winner = prior.Winner`, so a stale
		// second-device replay would silently persist "Kyoto" as the winner
		// on a row with no referee record backing it, and the mark could
		// never be recovered by a later preserve once this write landed as
		// the new stored row.
		assert.Equal(t, "", incoming[0].Winner, "no mark means no winner stamp either")
	})

	t.Run("a stale replay of the pre-hantei tied scoreline inherits neither mark nor winner", func(t *testing.T) {
		// The exact reachable shape the finding describes: a second device (or
		// the offline write queue) queued its request BEFORE the hantei was
		// recorded, while the bout still read a plain tied 1-1 with no mark and
		// no winner. That request is replayed hours later, after `stored` above
		// already carries the referees' verdict. The replayed row supplies its
		// OWN scoreline (1-1, markless), so per the atomic-pairing rule it must
		// come out exactly as it went in: no mark, no winner.
		stored := []state.SubMatchResult{{
			Position: dh, SideA: "Kyoto", SideB: "Osaka",
			IpponsA: []string{"M", domain.HanteiMark}, IpponsB: []string{"K"},
			Winner: "Kyoto", Decision: "daihyosen",
		}}
		incoming := []state.SubMatchResult{{
			Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen",
			IpponsA: []string{"M"}, IpponsB: []string{"K"}, // pre-hantei 1-1, no mark
		}}
		preserveSubHantei(stored, incoming)
		assert.False(t, incoming[0].HanteiDecided(), "own tied markless scoreline carries no verdict")
		assert.Equal(t, "", incoming[0].Winner, "and therefore no winner stamp")
		assert.Equal(t, []string{"M"}, incoming[0].IpponsA, "the replay's own scoreline is untouched")
		assert.Equal(t, []string{"K"}, incoming[0].IpponsB)
	})

	t.Run("a scoreline-silent row still restores mark and winner together", func(t *testing.T) {
		// The mirror image of the two cases above, restated here so the
		// atomic-pairing rule is pinned by a single test alongside them: a row
		// that supplies NO ippons of its own (true scoreline silence, not just
		// a winner omission) inherits the stored scoreline wholesale, mark
		// included, and the winner it names travels with it in the same call.
		stored := []state.SubMatchResult{{
			Position: dh, SideA: "Kyoto", SideB: "Osaka",
			IpponsA: []string{"M", domain.HanteiMark}, IpponsB: []string{"K"},
			Winner: "Kyoto", Decision: "daihyosen",
		}}
		incoming := []state.SubMatchResult{{Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen"}}
		preserveSubHantei(stored, incoming)
		assert.True(t, incoming[0].HanteiDecided(), "the copied scoreline carries the mark")
		assert.Equal(t, "Kyoto", incoming[0].Winner, "and the winner it names travels with it")
	})

	t.Run("a decision incompatible with hantei blocks the preserve", func(t *testing.T) {
		// preserveSubHantei runs AFTER validateSubBout, so a row it mutates is
		// never re-validated. Stamping a verdict onto a withdrawal would persist
		// a bout that is both a kiken and a judges' decision, and SideMarksLR
		// would then emit Kiken and Ht together.
		for _, dec := range []string{"kiken-voluntary", "kiken-injury", "fusenpai", "hikiwake"} {
			incoming := []state.SubMatchResult{
				{Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: dec},
			}
			preserveSubHantei(storedSubs(), incoming)
			assert.False(t, incoming[0].HanteiDecided(), "decision %q must not inherit a verdict", dec)
			assert.Nil(t, incoming[0].DecidedByHantei, "decision %q: the legacy flag is never raised by a writer", dec)
			assert.Equal(t, "", incoming[0].Winner, "decision %q must not inherit a winner", dec)
		}
	})

	t.Run("a dropped daihyosen row is NOT resurrected", func(t *testing.T) {
		// DELETE /daihyosen removes the row deliberately and writes through this
		// same path; re-appending would make an unscored rep bout undeletable.
		incoming := []state.SubMatchResult{
			{Position: 1, SideA: "K1", SideB: "O1", IpponsA: []string{"M"}, Winner: "K1", Decision: "fought"},
		}
		preserveSubHantei(storedSubs(), incoming)
		assert.Len(t, incoming, 1, "no row is appended")
	})

	t.Run("explicit false (withdrawal) is left untouched", func(t *testing.T) {
		// bctest.HanteiExplicit, because a plain nil pointer cannot
		// express the withdrawal this case is about. DecidedByHantei is a
		// LEGACY READ-ONLY channel on SubMatchResult, but preserveSubHantei
		// still reads a non-nil value as "the writer addressed the verdict" —
		// an explicit false is one of the ways a payload can say so (offline
		// queue replay of a pre-ruling withdrawal), and it must short-circuit
		// exactly like a mark or a named winner would.
		incoming := []state.SubMatchResult{
			{Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen",
				DecidedByHantei: bctest.HanteiExplicit(false)},
		}
		preserveSubHantei(storedSubs(), incoming)
		require.NotNil(t, incoming[0].DecidedByHantei)
		assert.False(t, *incoming[0].DecidedByHantei)
		assert.False(t, incoming[0].HanteiDecided())
		// Non-mutation check: the withdrawal names no winner, and the stored
		// "Kyoto" must NOT be pulled across to fill the gap.
		assert.Equal(t, "", incoming[0].Winner)
	})

	t.Run("a named winner on the incoming row stands", func(t *testing.T) {
		incoming := []state.SubMatchResult{
			{Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen", Winner: "Osaka"},
		}
		preserveSubHantei(storedSubs(), incoming)
		assert.False(t, incoming[0].HanteiDecided())
		assert.Equal(t, "Osaka", incoming[0].Winner)
	})

	t.Run("an untied incoming row cannot inherit the verdict", func(t *testing.T) {
		incoming := []state.SubMatchResult{
			{Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen",
				IpponsA: []string{"M"}, IpponsB: []string{}},
		}
		preserveSubHantei(storedSubs(), incoming)
		assert.False(t, incoming[0].HanteiDecided())
	})

	t.Run("a stored untied hantei prior does not stamp a winner on a silent row", func(t *testing.T) {
		// PR review mutation-survival gap: the test above ("an untied incoming
		// row cannot inherit the verdict") supplies its OWN non-nil ippons
		// (IpponsB: []string{}), so it returns at the EARLIER "the writer
		// addressed the verdict" guard (in.IpponsA != nil || in.IpponsB !=
		// nil) and never reaches the post-copy HanteiTiedScoreline recheck
		// near the bottom of the function at all. That recheck only fires
		// for a STORED daihyosen prior whose own scoreline carries the mark
		// on an UNTIED count -- drifted/hand-edited data no validated write
		// can ever persist (validateSubBout/the tied-scoreline check refuse
		// it on the way in) -- copied wholesale onto a row that supplies
		// NOTHING of its own (nil IpponsA/IpponsB, not empty slices: the
		// nil-vs-empty distinction is load-bearing throughout this file).
		stored := []state.SubMatchResult{{
			Position: dh, SideA: "Kyoto", SideB: "Osaka",
			// Untied by construction: 2 scoring ippons (M, M) plus the
			// non-scoring hantei mark on the A side, only 1 (K) on B.
			IpponsA: []string{"M", "M", domain.HanteiMark}, IpponsB: []string{"K"},
			Winner: "Kyoto", Decision: "daihyosen",
		}}
		incoming := []state.SubMatchResult{
			{Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen"},
			// IpponsA/IpponsB left as their zero value (nil), never assigned:
			// a fully silent row, not an explicit `[]string{}`.
		}
		require.Nil(t, incoming[0].IpponsA, "the incoming row must be nil, not an empty slice, to reach the copy branch")
		require.Nil(t, incoming[0].IpponsB)

		preserveSubHantei(stored, incoming)

		assert.Equal(t, "", incoming[0].Winner,
			"the copied scoreline is untied, so the recheck must block the winner stamp even though prior named one")
	})

	t.Run("no stored verdict: nothing to preserve", func(t *testing.T) {
		stored := []state.SubMatchResult{{Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen"}}
		incoming := []state.SubMatchResult{{Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen"}}
		preserveSubHantei(stored, incoming)
		assert.False(t, incoming[0].HanteiDecided())
	})
}

// End-to-end through the pool write path: device B's stale snapshot (opened
// before the verdict was recorded, its SSE adoption never landing) saves a
// correction and the stored verdict survives in storage.
//
// The incoming patch below hand-builds the exact wire shape
// web-mobile/js/admin_scoring_team_writes.jsx buildPatch now sends for a daihyosen
// row that is untouched THIS session and carries nothing known locally (its
// `daihyosenSilent` gate): ipponsA/ipponsB simply absent from the JSON, which
// decodes to nil. Before that gate existed, buildPatch stated the row's
// ippons unconditionally (an explicit `[]`), so this exact shape was reached
// only by a hand-built Go payload, never a real client — see the sibling
// TestPreserveSubHantei_ZeroZeroWithdrawalIsNotSilence for the payload a real
// (pre-gate) client DID send, and how that shape must still clear the
// verdict rather than restore it.
func TestPoolWrite_StaleSnapshotKeepsHantei(t *testing.T) {
	// setupTestEngine (engine_test.go) already owns this preamble, with
	// t.Cleanup rather than defer; 380+ tests in this package use it.
	eng, store, _ := setupTestEngine(t)

	compID := "sh1"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID, Name: "SH", Kind: "team", TeamSize: 3}))
	require.NoError(t, store.SavePoolMatches(compID, []state.MatchResult{{
		ID: "P1-1", SideA: "Kyoto", SideB: "Osaka", Status: state.MatchStatusRunning,
		SubResults: []state.SubMatchResult{
			{Position: 1, SideA: "K1", SideB: "O1", IpponsA: []string{"M"}, Winner: "K1", Decision: "fought"},
			{Position: state.DaihyosenSubPosition, SideA: "Kyoto", SideB: "Osaka",
				IpponsA: []string{domain.HanteiMark}, IpponsB: []string{},
				Winner: "Kyoto", Decision: "daihyosen"},
		},
	}}))

	// Device B never saw the verdict: its snapshot's daihyosen row is
	// verdict-silent; it corrects bout 1 only.
	patch := &state.MatchResult{
		SideA: "Kyoto", SideB: "Osaka", Status: state.MatchStatusRunning,
		SubResults: []state.SubMatchResult{
			{Position: 1, SideA: "K1", SideB: "O1", IpponsA: []string{"M", "K"}, Winner: "K1", Decision: "fought"},
			{Position: state.DaihyosenSubPosition, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen"},
		},
	}
	require.NoError(t, eng.RecordMatchResult(compID, "P1-1", patch))

	stored, err := store.LoadPoolMatches(compID)
	require.NoError(t, err)
	require.Len(t, stored, 1)
	var dhRow *state.SubMatchResult
	for i := range stored[0].SubResults {
		if stored[0].SubResults[i].Position == state.DaihyosenSubPosition {
			dhRow = &stored[0].SubResults[i]
		}
	}
	require.NotNil(t, dhRow)
	assert.True(t, dhRow.HanteiDecided(), "stored verdict must survive the stale write")
	assert.Equal(t, "Kyoto", dhRow.Winner)
	// The correction itself landed.
	assert.Equal(t, []string{"M", "K"}, stored[0].SubResults[0].IpponsA)
}

// F2: the verdict names a winner, so the ENCOUNTER must record one too.
// deriveDaihyosenWinner runs BEFORE the preserve in every writer, when the
// incoming row is still silent, so without the second pass the stored state
// contradicts itself and pool standings credit a draw.
func TestPreserveDaihyosenOutcome_DerivesMatchWinner(t *testing.T) {
	dh := state.DaihyosenSubPosition
	stored := []state.SubMatchResult{{
		Position: dh, SideA: "Kyoto", SideB: "Osaka",
		IpponsA: []string{"M", domain.HanteiMark}, IpponsB: []string{"K"},
		Winner: "Kyoto", Decision: "daihyosen",
	}}
	result := &state.MatchResult{
		SideA: "Kyoto", SideB: "Osaka", Winner: "",
		SubResults: []state.SubMatchResult{{Position: dh, SideA: "Kyoto", SideB: "Osaka"}},
	}
	preserveDaihyosenOutcome(stored, result)
	require.True(t, result.SubResults[0].HanteiDecided())
	assert.Equal(t, "Kyoto", result.Winner, "the encounter must not read as a draw")

	t.Run("an explicit winner is never overridden", func(t *testing.T) {
		r := &state.MatchResult{
			SideA: "Kyoto", SideB: "Osaka", Winner: "Osaka",
			SubResults: []state.SubMatchResult{{Position: dh, SideA: "Kyoto", SideB: "Osaka"}},
		}
		preserveDaihyosenOutcome(stored, r)
		assert.Equal(t, "Osaka", r.Winner)
	})

	t.Run("nil result is a no-op", func(t *testing.T) {
		assert.NotPanics(t, func() { preserveDaihyosenOutcome(stored, nil) })
	})
}

// F9: IpponsA/IpponsB are POSITIONAL, so the scoreline may only travel onto a
// row naming the same sides in the same order.
func TestPreserveSubHantei_SideGuardsTheScoreline(t *testing.T) {
	dh := state.DaihyosenSubPosition
	stored := []state.SubMatchResult{{
		Position: dh, SideA: "Kyoto", SideB: "Osaka",
		IpponsA: []string{"M", domain.HanteiMark}, IpponsB: []string{"K"},
		Winner: "Kyoto", Decision: "daihyosen",
	}}

	t.Run("swapped sides do not inherit a mirrored scoreline", func(t *testing.T) {
		incoming := []state.SubMatchResult{{Position: dh, SideA: "Osaka", SideB: "Kyoto"}}
		preserveSubHantei(stored, incoming)
		assert.Empty(t, incoming[0].IpponsA, "Kyoto's men must not be credited to Osaka")
		assert.Empty(t, incoming[0].IpponsB)
	})

	t.Run("an unnamed row inherits the names with the scoreline", func(t *testing.T) {
		incoming := []state.SubMatchResult{{Position: dh}}
		preserveSubHantei(stored, incoming)
		assert.Equal(t, "Kyoto", incoming[0].SideA)
		assert.Equal(t, []string{"M", domain.HanteiMark}, incoming[0].IpponsA)
		assert.Equal(t, []string{"K"}, incoming[0].IpponsB)
	})
}

// Same scenario through the TX pool path, which is the one POST
// /competitions/:id/matches/:mid/score and the bulk-score endpoint actually
// take. This pins the policy the single shared closure passes: pass
// matchWriteRestore instead of matchWriteForward at the writeToPoolOrBracket
// call in internal/engine/scoring.go and this goes red while the unit table
// stays green.
func TestPoolWriteTx_StaleSnapshotKeepsHantei(t *testing.T) {
	// setupTestEngine (engine_test.go) already owns this preamble, with
	// t.Cleanup rather than defer; 380+ tests in this package use it.
	eng, store, _ := setupTestEngine(t)

	compID := "shtx1"
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID, Name: "SHTX", Kind: "team", TeamSize: 3}))
	require.NoError(t, store.SavePoolMatches(compID, []state.MatchResult{{
		ID: "P1-1", SideA: "Kyoto", SideB: "Osaka", Status: state.MatchStatusRunning,
		SubResults: []state.SubMatchResult{
			{Position: 1, SideA: "K1", SideB: "O1", IpponsA: []string{"M"}, Winner: "K1", Decision: "fought"},
			{Position: state.DaihyosenSubPosition, SideA: "Kyoto", SideB: "Osaka",
				IpponsA: []string{"M", domain.HanteiMark}, IpponsB: []string{"K"},
				Winner: "Kyoto", Decision: "daihyosen"},
		},
	}}))

	patch := &state.MatchResult{
		SideA: "Kyoto", SideB: "Osaka", Status: state.MatchStatusRunning,
		SubResults: []state.SubMatchResult{
			{Position: 1, SideA: "K1", SideB: "O1", IpponsA: []string{"M", "K"}, Winner: "K1", Decision: "fought"},
			{Position: state.DaihyosenSubPosition, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen"},
		},
	}
	require.NoError(t, store.WithTransaction(compID, func(tx state.StoreTx) error {
		_, terr := eng.RecordMatchResultWithIneligibilityTx(tx, compID, "P1-1", patch)
		return terr
	}))

	stored, err := store.LoadPoolMatches(compID)
	require.NoError(t, err)
	require.Len(t, stored, 1)
	var dhRow *state.SubMatchResult
	for i := range stored[0].SubResults {
		if stored[0].SubResults[i].Position == state.DaihyosenSubPosition {
			dhRow = &stored[0].SubResults[i]
		}
	}
	require.NotNil(t, dhRow)
	assert.True(t, dhRow.HanteiDecided(), "the /score tx path must not erase a recorded verdict")
	assert.Equal(t, "Kyoto", dhRow.Winner)
	// The scoreline the verdict rests on travels with it, so the bout does not
	// silently become 0-0.
	assert.Equal(t, []string{"M", domain.HanteiMark}, dhRow.IpponsA)
	assert.Equal(t, []string{"K"}, dhRow.IpponsB)
	assert.Equal(t, []string{"M", "K"}, stored[0].SubResults[0].IpponsA)
}

// A bracket rollback must UNDO the write, not re-apply it. Every nil in a
// captured snapshot (SubResults, and the sub-bout hantei mark) is a PRESERVE
// trigger on the forward path, so replaying one forward leaves the partial
// write standing. matchWriteRestore is what inverts that reading; these cases
// pin each nil separately.
//
// This replaces a unit test of normalizePriorForRollback, the caller-side shim
// that used to pre-mangle the snapshot into "explicit clear" shape. Asserting
// on the write's OUTCOME rather than on the shim's mechanics is what makes the
// test survive the fields moving into the primitive.
//
// The match-level BracketMatch.DecidedByHantei *bool this test used to pin is
// gone: it is a LEGACY READ-ONLY field production code never writes (the
// verdict lives in bm.IpponsA/IpponsB via the mark). assert.False on it below
// is kept only as a "never written" pin; the real assertions are on the
// ippon array.
func TestBracketRollbackDoesNotReapplyTheWrite(t *testing.T) {
	// The staged forward write: a daihyosen won on hantei.
	forward := func() *state.BracketMatch {
		return &state.BracketMatch{
			ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Winner: "Kyoto", Status: state.MatchStatusCompleted,
			IpponsA: []string{domain.HanteiMark},
			SubResults: []state.SubMatchResult{{
				Position: state.DaihyosenSubPosition, SideA: "Kyoto", SideB: "Osaka",
				Winner: "Kyoto", Decision: "daihyosen",
				IpponsA: []string{domain.HanteiMark}, IpponsB: []string{},
			}},
		}
	}

	// The snapshot as lookupExistingResult hands it back: an unscored match,
	// with all fields collapsed to nil.
	snapshot := func() *state.MatchResult {
		return &state.MatchResult{
			ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Status: state.MatchStatusScheduled,
		}
	}

	t.Run("restore clears the sub-results the write added", func(t *testing.T) {
		bm := forward()
		applied, err := applyBracketMatchResult(bm, snapshot(), matchWriteRestore)
		require.NoError(t, err)
		require.True(t, applied)
		assert.Empty(t, bm.SubResults, "a nil snapshot means the match HAD no bouts")
	})

	t.Run("restore clears the hantei verdict at match level", func(t *testing.T) {
		bm := forward()
		_, err := applyBracketMatchResult(bm, snapshot(), matchWriteRestore)
		require.NoError(t, err)
		assert.False(t, bm.DecidedByHantei, "production code never writes this legacy field")
		assert.Empty(t, bm.IpponsA, "the verdict being rolled back must not survive")
		assert.NotContains(t, bm.IpponsA, domain.HanteiMark)
	})

	t.Run("restore does not re-derive a winner from the rolled-back bout", func(t *testing.T) {
		bm := forward()
		_, err := applyBracketMatchResult(bm, snapshot(), matchWriteRestore)
		require.NoError(t, err)
		assert.Empty(t, bm.Winner)
		assert.Equal(t, state.MatchStatusScheduled, bm.Status)
	})

	t.Run("the SAME snapshot forward would restore the write instead", func(t *testing.T) {
		// The mirror image, stated as a test so the policy's necessity is not
		// prose-only: the nil SubResults inverts under matchWriteForward.
		bm := forward()
		_, err := applyBracketMatchResult(bm, snapshot(), matchWriteForward)
		require.NoError(t, err)
		assert.Len(t, bm.SubResults, 1, "forward reads nil as 'omitted, keep stored'")
		// The match-level MARK does not invert on this particular snapshot,
		// and that is a second rule rather than a hole in the first: the
		// snapshot reverts the match to scheduled with no winner and no
		// ippons, and a nil array copies through as nil — there is nothing
		// left to carry the mark even if there were a restore mechanism for
		// it (there is not; see the file doc comment).
		assert.Empty(t, bm.IpponsA,
			"a reversion to scheduled cannot carry the verdict, under either policy")
	})

	t.Run("forward writes the payload's own scoreline; there is nothing left to inherit", func(t *testing.T) {
		// Semantic flip (rule 4): this used to pin "forward inherits the
		// stored flag when the write could still carry it" via
		// BracketMatch.DecidedByHantei. That inheritance mechanism
		// (preserveMatchHantei) was removed and replaced by
		// stripInvalidHantei, which only VALIDATES/STRIPS a mark the
		// incoming payload already carries — it never restores one the
		// payload omitted. A forward write that supplies its own markless
		// ippons therefore persists a markless score, whatever the stored
		// sub-bout verdict was (mirrors TestPoolWrite_HanteiTravelsWithTheScoreline
		// for the pool branch).
		bm := forward()
		silent := snapshot()
		silent.Status = state.MatchStatusCompleted
		silent.Winner = "Kyoto"
		silent.IpponsA, silent.IpponsB = []string{"M"}, []string{"K"}
		_, err := applyBracketMatchResult(bm, silent, matchWriteForward)
		require.NoError(t, err)
		assert.False(t, bm.DecidedByHantei, "production code never writes this legacy field")
		assert.NotContains(t, bm.IpponsA, domain.HanteiMark)
		assert.NotContains(t, bm.IpponsB, domain.HanteiMark)
	})

	t.Run("restore applies an explicit verdict the snapshot really held", func(t *testing.T) {
		bm := &state.BracketMatch{ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka"}
		prior := snapshot()
		prior.Status = state.MatchStatusCompleted
		prior.Winner = "Kyoto"
		prior.IpponsA = []string{"M", domain.HanteiMark}
		prior.IpponsB = []string{"K"}
		prior.SubResults = []state.SubMatchResult{{
			Position: state.DaihyosenSubPosition, SideA: "Kyoto", SideB: "Osaka",
			Winner: "Kyoto", Decision: "daihyosen",
			IpponsA: []string{domain.HanteiMark}, IpponsB: []string{},
		}}
		_, err := applyBracketMatchResult(bm, prior, matchWriteRestore)
		require.NoError(t, err)
		assert.False(t, bm.DecidedByHantei, "production code never writes this legacy field")
		assert.Contains(t, bm.IpponsA, domain.HanteiMark, "restore replays what the snapshot captured")
		assert.Len(t, bm.SubResults, 1)
	})
}

// A rollback must put the match BACK, not blank it.
//
// bracketMatchAsResult is what captures the "prior" snapshot the K3 rollback
// replays. It used to omit the score entirely: a bracket match stored each
// side as one formatted string, MatchResult carried ippon arrays, and nothing
// decoded one into the other. So the snapshot arrived with nil ippons, and the
// restore wrote a blank score over a real scoreline. Silent data loss on the
// one path whose whole job is to preserve state. Both now carry ippon arrays
// natively, so the projection is a direct (defensive-copy) field read; this
// test still pins the OUTCOME, not the mechanism, so a future regression that
// drops the ippons on the way through is still caught.
func TestBracketRollbackRestoresTheScore(t *testing.T) {
	// A match as it stands before the rejected write: 2-1 with an outstanding
	// hansoku against Osaka.
	scored := func() *state.BracketMatch {
		return &state.BracketMatch{
			ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Winner: "Kyoto", Status: state.MatchStatusCompleted,
			IpponsA: []string{"M", "K"}, IpponsB: []string{"D"}, HansokuB: 1,
			ResultSource: "admin",
		}
	}

	t.Run("the snapshot carries the scoreline", func(t *testing.T) {
		snap := bracketMatchAsResult(scored())
		assert.Equal(t, []string{"M", "K"}, snap.IpponsA)
		assert.Equal(t, []string{"D"}, snap.IpponsB)
		assert.Equal(t, 0, snap.HansokuA)
		assert.Equal(t, 1, snap.HansokuB)
	})

	t.Run("replaying it restores the score rather than blanking it", func(t *testing.T) {
		prior := bracketMatchAsResult(scored())
		// The state after a rejected write: a different scoreline on disk.
		bm := scored()
		bm.IpponsA = []string{"M", "K", "D"}
		bm.IpponsB = nil
		bm.HansokuB = 0
		applied, err := applyBracketMatchResult(bm, prior, matchWriteRestore)
		require.NoError(t, err)
		require.True(t, applied)
		assert.Equal(t, []string{"M", "K"}, bm.IpponsA)
		assert.Equal(t, []string{"D"}, bm.IpponsB)
		assert.Equal(t, 1, bm.HansokuB)
	})

	t.Run("a genuinely unscored match still restores as unscored", func(t *testing.T) {
		// The nil-means-empty half of matchWriteRestore: a snapshot with no
		// score must CLEAR one the rejected write added, not preserve it.
		unscored := &state.BracketMatch{ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Status: state.MatchStatusScheduled}
		prior := bracketMatchAsResult(unscored)
		bm := scored()
		_, err := applyBracketMatchResult(bm, prior, matchWriteRestore)
		require.NoError(t, err)
		assert.Empty(t, bm.IpponsA)
		assert.Empty(t, bm.IpponsB)
	})

	// ModifiedAt IS projected. This test used to assert the opposite, on the
	// theory that a projected stamp would make the restore lose the LWW
	// comparison (1000 >= 9000000) and be discarded. That never happens:
	// applyMatchWrite exempts matchWriteRestore before it reads any stamp, so
	// the guarantee below holds regardless of what the snapshot carries — which
	// is exactly why the old assertion could pin the omission without the
	// omission doing any work.
	//
	// Both properties are pinned here now: the rollback still applies, AND it
	// leaves the match's real prior stamp behind so the match stays fenced.
	t.Run("the rollback applies and restores the prior stamp", func(t *testing.T) {
		// The snapshot is taken from a match stamped EARLIER than the rejected
		// write that followed it, which is the real ordering.
		before := scored()
		before.ModifiedAt = 1_000
		prior := bracketMatchAsResult(before)
		require.Equal(t, int64(1_000), prior.ModifiedAt,
			"the projection must carry the match's real stamp")

		bm := scored()
		bm.ModifiedAt = 9_000_000 // stamped by the write being rolled back
		applied, err := applyBracketMatchResult(bm, prior, matchWriteRestore)
		require.NoError(t, err)
		assert.True(t, applied, "a rollback must never lose to the write it undoes")
		assert.Equal(t, []string{"M", "K"}, bm.IpponsA, "and it actually landed")
		assert.Equal(t, int64(1_000), bm.ModifiedAt,
			"the rejected write's stamp must not survive its own rollback")
	})

	// The point of restoring the stamp: without it the match was left at 0, and
	// ApplyByTimestamp treats 0 on either side as unstamped and applies. So a
	// rolled-back bracket match silently lost its fencing, and the next write
	// landed unconditionally however stale it was.
	t.Run("a rolled-back match is still fenced against a stale write", func(t *testing.T) {
		before := scored()
		before.ModifiedAt = 5_000
		bm := scored()
		bm.ModifiedAt = 9_000_000
		_, err := applyBracketMatchResult(bm, bracketMatchAsResult(before), matchWriteRestore)
		require.NoError(t, err)

		stale := &state.MatchResult{
			ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Winner: "Osaka", Status: state.MatchStatusCompleted, ModifiedAt: 4_000,
		}
		// Through the merge, where the ordering lives since bc-mrgc.
		applied, err := bracketWrite(bm, stale, matchWriteForward)
		require.NoError(t, err)
		assert.False(t, applied,
			"a write older than the restored result must be dropped, not waved through")
		assert.Equal(t, "Kyoto", bm.Winner, "the restored result stands")
	})

	// The other half of "the snapshot is authoritative": an UNSTAMPED snapshot
	// must put the match back to unstamped. The snapshot is taken BEFORE the
	// forward write, so an unstamped one means "this match had never been
	// written before" — every match's first score. The assignment used to be
	// gated on `result.ModifiedAt != 0` under both policies, so a rolled-back
	// first write left the match carrying a stamp it never earned, and a later
	// write stamped earlier (a queued offline result) was refused as superseded
	// when nothing newer was ever recorded.
	t.Run("an unstamped snapshot restores the match to unstamped", func(t *testing.T) {
		never := &state.BracketMatch{ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Status: state.MatchStatusScheduled}
		prior := bracketMatchAsResult(never)
		require.Zero(t, prior.ModifiedAt, "a never-written match projects an unstamped snapshot")

		bm := scored()
		bm.ModifiedAt = 9_000_000 // stamped by the write being rolled back
		applied, err := applyBracketMatchResult(bm, prior, matchWriteRestore)
		require.NoError(t, err)
		require.True(t, applied)
		assert.Zero(t, bm.ModifiedAt,
			"the rolled-back write's stamp must not be left behind on a match that never had one")

		// And the point of it: an offline result stamped before the rejected
		// write must still be accepted, because nothing newer is recorded.
		queued := &state.MatchResult{
			ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Winner: "Osaka", Status: state.MatchStatusCompleted, ModifiedAt: 1_000,
		}
		applied, err = applyBracketMatchResult(bm, queued, matchWriteForward)
		require.NoError(t, err)
		assert.True(t, applied, "nothing newer was ever recorded, so this must land")
		assert.Equal(t, "Osaka", bm.Winner)
	})

	// The counter-case the forward guard exists for, kept adjacent so the
	// restore exemption above cannot be widened into it: an unstamped FORWARD
	// write is a correction from a server-built path (quick-score, /decision,
	// the daihyosen writers), not an instruction to clear the fence. Zeroing
	// the stamp there would reopen the match to stale writes.
	t.Run("an unstamped forward write preserves the stored stamp", func(t *testing.T) {
		bm := scored()
		bm.ModifiedAt = 7_000
		applied, err := applyBracketMatchResult(bm, &state.MatchResult{
			ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Winner: "Osaka", Status: state.MatchStatusCompleted,
		}, matchWriteForward)
		require.NoError(t, err)
		require.True(t, applied, "the unstamped bypass still lets the correction through")
		assert.Equal(t, int64(7_000), bm.ModifiedAt,
			"an unstamped correction must not reset the fence to 0")
	})

	// The audit pair: restore is authoritative, so it both restores a note the
	// match held and clears one the rejected write added. applyPoolWrite has
	// always done this through its whole-struct overwrite.
	t.Run("the rejected write's correction note does not survive", func(t *testing.T) {
		bm := scored()
		bm.CorrectionReason = "typo in round 1"
		bm.ResultSource = "self-run"
		_, err := applyBracketMatchResult(bm, bracketMatchAsResult(scored()), matchWriteRestore)
		require.NoError(t, err)
		assert.Empty(t, bm.CorrectionReason, "the note belonged to the write being undone")
		assert.Equal(t, "admin", bm.ResultSource)
	})

	t.Run("a forward write still inherits an omitted note", func(t *testing.T) {
		bm := scored()
		bm.CorrectionReason = "kept"
		_, err := applyBracketMatchResult(bm, &state.MatchResult{
			ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Winner: "Kyoto", Status: state.MatchStatusCompleted,
		}, matchWriteForward)
		require.NoError(t, err)
		assert.Equal(t, "kept", bm.CorrectionReason, "forward omission means inherit")
	})
}

// A verdict-silent forward write over a stored daihyosen verdict must reach
// bm.Winner on the BRACKET branch, exactly as it does on the pool one.
//
// applyBracketMatchResult assigns bm field by field (the pool twin overwrites
// the whole struct at the end), so the merge has to run before the winner is
// derived, validated and assigned. It used to run ~30 lines after all three:
// the restored verdict landed in bm.SubResults, but the winner deriving FROM it
// could no longer reach bm, and validateBracketCompletion had already rejected
// the write for having no winner at all.
func TestBracketForwardWrite_PreservedVerdictReachesTheWinner(t *testing.T) {
	stored := func() *state.BracketMatch {
		return &state.BracketMatch{
			ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Status: state.MatchStatusRunning,
			SubResults: []state.SubMatchResult{{
				Position: state.DaihyosenSubPosition, SideA: "Kyoto", SideB: "Osaka",
				Winner: "Kyoto", Decision: "daihyosen",
				IpponsA: []string{domain.HanteiMark}, IpponsB: []string{},
			}},
		}
	}

	// A second editor that mounted before the verdict existed: it re-sends the
	// rep bout saying nothing about hantei, and names no match winner.
	silent := func() *state.MatchResult {
		return &state.MatchResult{
			ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			Status: state.MatchStatusCompleted,
			SubResults: []state.SubMatchResult{{
				Position: state.DaihyosenSubPosition, SideA: "Kyoto", SideB: "Osaka",
				Decision: "daihyosen",
			}},
		}
	}

	t.Run("the completed write is accepted, not rejected as winner-less", func(t *testing.T) {
		bm := stored()
		applied, err := applyBracketMatchResult(bm, silent(), matchWriteForward)
		require.NoError(t, err, "the preserved rep bout supplies the winner the completion gate needs")
		require.True(t, applied)
	})

	t.Run("the preserved verdict decides the stored match winner", func(t *testing.T) {
		bm := stored()
		_, err := applyBracketMatchResult(bm, silent(), matchWriteForward)
		require.NoError(t, err)
		assert.Equal(t, "Kyoto", bm.Winner, "derived from the rep bout the merge restored")
		// The rep bout keeps its verdict; the match-level score string is a
		// separate rendering this payload says nothing about beyond the rep
		// bout, and the fixture never set it.
		require.Len(t, bm.SubResults, 1)
		assert.True(t, bm.SubResults[0].HanteiDecided())
		assert.Equal(t, "Kyoto", bm.SubResults[0].Winner)
	})

	t.Run("the pool branch agrees on the same payload", func(t *testing.T) {
		// Pins the two branches together: this is the behaviour the bracket
		// half was missing, so a future divergence fails here too.
		poolStored := &state.MatchResult{
			ID: "m-r1-0", SideA: "Kyoto", SideB: "Osaka",
			SubResults: stored().SubResults,
		}
		result := silent()
		mismatch, _, _, _ := applyPoolWrite(poolStored, result, matchWriteForward, nil)
		require.False(t, mismatch)
		assert.Equal(t, "Kyoto", poolStored.Winner)
	})
}

// The side guard abandons rather than mis-attributing. IpponsA/IpponsB are
// POSITIONAL and Winner is a NAME, so a row naming a different pair can take
// neither: the guard used to skip only the scoreline copy and fall through to
// the stamp, and the tie check could not catch that because the row it was
// left holding was still empty (0 == 0 passes vacuously).
func TestPreserveSubHanteiAbandonsOnASideMismatch(t *testing.T) {
	dh := state.DaihyosenSubPosition
	stored := []state.SubMatchResult{
		{Position: dh, SideA: "Kyoto", SideB: "Osaka", IpponsA: []string{"M", domain.HanteiMark}, IpponsB: []string{"K"},
			Winner: "Kyoto", Decision: "daihyosen"},
	}

	t.Run("a row naming a different pair gets no verdict and no scoreline", func(t *testing.T) {
		incoming := []state.SubMatchResult{
			{Position: dh, SideA: "Nara", SideB: "Kobe", Decision: "daihyosen"},
		}
		preserveSubHantei(stored, incoming)
		assert.False(t, incoming[0].HanteiDecided(),
			"a verdict naming Kyoto cannot be stamped onto a Nara-vs-Kobe row")
		assert.Empty(t, incoming[0].Winner,
			"the stored winner names neither competitor on this row")
		assert.Empty(t, incoming[0].IpponsA, "positional ippons must not cross a renamed pair")
		assert.Empty(t, incoming[0].IpponsB)
	})

	t.Run("one drifted side is enough to abandon", func(t *testing.T) {
		incoming := []state.SubMatchResult{
			{Position: dh, SideA: "Kyoto", SideB: "Kobe", Decision: "daihyosen"},
		}
		preserveSubHantei(stored, incoming)
		assert.False(t, incoming[0].HanteiDecided())
		assert.Empty(t, incoming[0].Winner)
	})

	t.Run("matching sides still preserve, so the guard is not blanket", func(t *testing.T) {
		incoming := []state.SubMatchResult{
			{Position: dh, SideA: "Kyoto", SideB: "Osaka", Decision: "daihyosen"},
		}
		preserveSubHantei(stored, incoming)
		require.True(t, incoming[0].HanteiDecided())
		assert.Equal(t, "Kyoto", incoming[0].Winner)
	})
}

// Hansoku is part of the scoreline the verdict rests on, so it travels with the
// ippons. Restoring the letters but not the counts left prior's discharged "H"
// beside an incoming zero: the referee's outstanding foul silently vanished and
// the next foul on that side no longer discharged into an ippon.
func TestPreserveSubHanteiRestoresOutstandingHansoku(t *testing.T) {
	dh := state.DaihyosenSubPosition
	stored := []state.SubMatchResult{
		{Position: dh, SideA: "Kyoto", SideB: "Osaka",
			IpponsA: []string{"M", domain.HanteiMark}, IpponsB: []string{"K"}, HansokuA: 0, HansokuB: 1,
			Winner: "Kyoto", Decision: "daihyosen"},
	}
	incoming := []state.SubMatchResult{
		{Position: dh, Decision: "daihyosen"}, // verdict-silent, scoreline-silent
	}
	preserveSubHantei(stored, incoming)
	require.True(t, incoming[0].HanteiDecided())
	assert.Equal(t, []string{"M", domain.HanteiMark}, incoming[0].IpponsA)
	assert.Equal(t, 1, incoming[0].HansokuB,
		"the outstanding foul is part of the restored scoreline")
	assert.Equal(t, 0, incoming[0].HansokuA)
}

// A review finding on PR #389: withdrawing a 0-0 daihyosen hantei was
// impossible because the verdict resurrected on save. The team editor's
// withdrawal reaches the wire as an EXPLICIT empty ippon array on both
// sides (web-mobile/js/admin_scoring_team_writes.jsx buildPatch builds
// ipponsA/ipponsB from the bout's own point totals whenever the operator has
// touched the daihyosen row or its verdict/score is already known locally,
// and api_serializers.jsx's toBackendMatchResult folds decidedByHantei into
// the ippons rather than forwarding the flag), not as an omitted key.
// preserveSubHantei used to judge scoreline-silence by scoring-ippon COUNT
// (countScoringIppons == 0 for both an omitted key and an explicit `[]`), so
// a 0-0 withdrawal was indistinguishable from a genuinely silent
// stale-snapshot write and the stored verdict was copied straight back onto
// the row the operator had just cleared. The fix judges silence on nil-ness
// instead: a present `[]` decodes to a non-nil empty slice
// (SubMatchResult.IpponsA/IpponsB carry no `omitempty`), so it is now
// treated as the writer speaking for the scoreline, exactly like a 1-1
// withdrawal already was. buildPatch's own genuine-silence gate
// (daihyosenSilent) is the second review round's fix: it omits the arrays
// entirely - the only shape this nil-ness check restores from - when the
// row is untouched AND nothing is known about it locally.
func TestPreserveSubHantei_ZeroZeroWithdrawalIsNotSilence(t *testing.T) {
	dh := state.DaihyosenSubPosition
	stored := func() []state.SubMatchResult {
		return []state.SubMatchResult{
			{Position: dh, SideA: "Taro", SideB: "Jiro",
				IpponsA: []string{}, IpponsB: []string{domain.HanteiMark},
				Winner: "Taro", Decision: "daihyosen"},
		}
	}

	t.Run("explicit empty arrays + cleared winner is a withdrawal: verdict and winner gone", func(t *testing.T) {
		// This is exactly the wire shape toBackendMatchResult produces for the
		// team editor's 0-0 daihyosen "cancel": both sides present, both
		// empty, no winner named.
		incoming := []state.SubMatchResult{
			{Position: dh, SideA: "Taro", SideB: "Jiro", Decision: "daihyosen",
				Winner: "", IpponsA: []string{}, IpponsB: []string{}},
		}
		require.NotNil(t, incoming[0].IpponsA, "the wire sends an explicit [], never a nil, for this row")
		require.NotNil(t, incoming[0].IpponsB)
		preserveSubHantei(stored(), incoming)
		assert.False(t, incoming[0].HanteiDecided(), "the withdrawal must not resurrect the mark")
		assert.Equal(t, "", incoming[0].Winner, "the withdrawal must not resurrect the winner")
	})

	t.Run("omitted (nil) arrays + no winner still restores the mark and winner: the stale-snapshot case must not regress", func(t *testing.T) {
		// A genuinely silent writer omits the ippons keys entirely, which
		// decodes to nil, not []. This is now a REAL client shape, not just a
		// hand-built one: web-mobile/js/admin_scoring_team_writes.jsx buildPatch
		// sends exactly this (daihyosenSilent gate) for a daihyosen row that
		// is untouched THIS session and carries nothing known locally (no
		// recorded verdict, no score, no fouls, no overtime) - the case of a
		// stale second-device snapshot opened before the verdict existed,
		// whose SSE adoption never landed.
		incoming := []state.SubMatchResult{
			{Position: dh, SideA: "Taro", SideB: "Jiro", Decision: "daihyosen"},
		}
		require.Nil(t, incoming[0].IpponsA)
		require.Nil(t, incoming[0].IpponsB)
		preserveSubHantei(stored(), incoming)
		require.True(t, incoming[0].HanteiDecided(), "a genuinely silent write must not erase the recorded verdict")
		assert.Equal(t, "Taro", incoming[0].Winner)
	})

	t.Run("the existing 1-1 withdrawal (own markless scoreline) still clears the verdict", func(t *testing.T) {
		tiedStored := []state.SubMatchResult{{
			Position: dh, SideA: "Taro", SideB: "Jiro",
			IpponsA: []string{"M", domain.HanteiMark}, IpponsB: []string{"K"},
			Winner: "Taro", Decision: "daihyosen",
		}}
		incoming := []state.SubMatchResult{{
			Position: dh, SideA: "Taro", SideB: "Jiro", Decision: "daihyosen",
			Winner: "", IpponsA: []string{"M"}, IpponsB: []string{"K"},
		}}
		preserveSubHantei(tiedStored, incoming)
		assert.False(t, incoming[0].HanteiDecided(), "a row supplying its own (still-tied) scoreline spoke for itself")
		assert.Equal(t, "", incoming[0].Winner)
		assert.Equal(t, []string{"M"}, incoming[0].IpponsA, "the writer's own scoreline is untouched")
		assert.Equal(t, []string{"K"}, incoming[0].IpponsB)
	})
}

// The winner's member id is derived again from the restored winner. The
// restored hantei winner is the stored one, so an incoming winner id must not
// outlive it: an empty one would lose the id, and a stale one naming the
// other side's pick would credit the wrong side, id-first, were it not derived
// again from the winner's name by ReconcileWinnerMemberID.
func TestPreserveSubHanteiRestoresTheWinnersMemberIDWithTheWinner(t *testing.T) {
	dh := state.DaihyosenSubPosition
	stored := func() []state.SubMatchResult {
		return []state.SubMatchResult{{
			Position: dh, SideA: "Kyoto", SideB: "Osaka",
			SideAMemberID: "member-a", SideBMemberID: "member-b",
			IpponsA: []string{domain.HanteiMark}, IpponsB: []string{},
			Winner: "Kyoto", WinnerMemberID: "member-a", Decision: "daihyosen",
		}}
	}
	for name, incomingWinnerID := range map[string]string{
		"an empty incoming id restores the stored one":                          "",
		"a stale id naming the other side's pick is replaced by the stored one": "member-b",
	} {
		t.Run(name, func(t *testing.T) {
			incoming := []state.SubMatchResult{{
				Position: dh, SideA: "Kyoto", SideB: "Osaka",
				SideAMemberID: "member-a", SideBMemberID: "member-b",
				WinnerMemberID: incomingWinnerID, Decision: "daihyosen",
			}}
			preserveSubHantei(stored(), incoming)
			require.True(t, incoming[0].HanteiDecided())
			assert.Equal(t, "Kyoto", incoming[0].Winner)
			assert.Equal(t, "member-a", incoming[0].WinnerMemberID)
		})
	}

	t.Run("a stored id naming a pick the merge replaced is derived again", func(t *testing.T) {
		incoming := []state.SubMatchResult{{
			Position: dh, SideA: "Kyoto", SideB: "Osaka",
			SideAMemberID: "member-a2", SideBMemberID: "member-b", Decision: "daihyosen",
		}}
		preserveSubHantei(stored(), incoming)
		assert.Equal(t, "member-a2", incoming[0].WinnerMemberID, "the winner id names a standing pick")
	})
}
