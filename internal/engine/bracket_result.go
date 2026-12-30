package engine

import (
	"maps"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// bracketMatchAsResult projects a stored BracketMatch into the MatchResult
// shape the eligibility / rollback paths consume. The SubResults slice is
// carried through so a rollback replay restores the full team-bout state;
// LoadBracket deep-copies, so the slice is safe to hand back without aliasing
// the store cache.
//
// This is the engine-internal projection only. The mobileapp handlers
// (handlers_daihyosen.go) build their own projection that additionally carries
// Court / ScheduledAt for scheduling, so they deliberately do NOT use this
// helper.
//
// It must be FAITHFUL, because matchWriteRestore reads it as the truth: an
// empty field in the snapshot means "this was empty", so anything omitted here
// is not preserved on rollback — it is actively cleared. A partial projection
// is therefore silent data loss, not a missing optimisation.
func bracketMatchAsResult(bm *state.BracketMatch) *state.MatchResult {
	// ModifiedAt IS projected, and used not to be. The old omission was
	// justified by a mechanism that does not exist: it claimed a projected
	// stamp would lose the timestamp LWW comparison against the write being
	// rolled back and be dropped. mergeMatchWrite merges nothing under
	// matchWriteRestore, before reading any stamp, so a restore can never lose
	// that comparison whatever it carries — the exemption is stated at the
	// POLICY, not earned by leaving this field 0.
	//
	// What the field actually decides is the stamp LEFT BEHIND, because the
	// write is a whole-struct overwrite. Omitting it zeroed the stored stamp,
	// so after a bracket rollback the NEXT write to that match took
	// ApplyByTimestamp's unstamped bypass and applied unconditionally — the
	// match silently lost its fencing precisely when a contested write had just
	// been rejected on it, which is when fencing matters most.
	//
	// The pool branch never had this hole: its snapshot comes from
	// lookupExistingResult, a straight copy of the stored MatchResult, so it
	// always restored the true prior stamp. This was a branch asymmetry, not a
	// property of "restore", and projecting the field removes it — the same
	// "a match is a match" argument the one merge owner (mergeMatchWrite)
	// makes for refusing to let the pool and the bracket arbitrate differently.
	return &state.MatchResult{
		ID:     bm.ID,
		SideA:  bm.SideA,
		SideB:  bm.SideB,
		Winner: bm.Winner,
		// SideAID/SideBID/WinnerID (bc-brid): projected the same faithful way
		// as every other field on this struct -- "" when bm's own row is
		// unstamped (a bye, an unresolved feeder, or an unrepaired legacy
		// row), never guessed. losingSide (eligibility.go) reads these
		// through this projection to attribute a bracket kiken/fusenpai to
		// the correct competitor even when both sides of the match share a
		// display name.
		SideAID:        bm.SideAID,
		SideBID:        bm.SideBID,
		WinnerID:       bm.WinnerID,
		Status:         bm.Status,
		Decision:       bm.Decision,
		DecisionBy:     bm.DecisionBy,
		DecisionReason: bm.DecisionReason,
		Encho:          bm.Encho,
		// BracketMatch persists ippon arrays natively (the same shape as
		// MatchResult), so this is a direct field copy; defensive so the
		// snapshot never aliases bm's backing arrays.
		IpponsA:  append([]string(nil), bm.IpponsA...),
		IpponsB:  append([]string(nil), bm.IpponsB...),
		HansokuA: bm.HansokuA,
		HansokuB: bm.HansokuB,
		// The operator-audit pair. Carried so a rollback restores the note the
		// match actually held, and — because applyBracketMatchResult assigns
		// them unconditionally under restore — clears one the rejected write
		// added. That matches applyPoolWrite, whose whole-struct overwrite has
		// always done both.
		ResultSource:     bm.ResultSource,
		CorrectionReason: bm.CorrectionReason,
		// FlagsA/FlagsB carry the engi referee-flag counts so a rollback
		// replay of an engi flag-scored bracket match restores them too.
		FlagsA:     bm.FlagsA,
		FlagsB:     bm.FlagsB,
		SubResults: bm.SubResults,
		// See the note above: this restores the match's real prior stamp so a
		// rolled-back bracket match stays fenced, instead of being left at 0
		// and letting the next write through unconditionally.
		ModifiedAt: bm.ModifiedAt,
		// The per-group stamps (bc-mrgc), deep-copied: the merge compares the
		// incoming write against them, and a K3 rollback restores them
		// exactly, so a rolled-back match keeps ordering later writes by the
		// stamps it really had.
		GroupStamps: state.CloneGroupStamps(bm.GroupStamps),
		// The mark ids and the event-log version the score was derived from
		// (bc-evts), so a restore puts back the ids the marks really had.
		MarkIDs:      bm.MarkIDs.Clone(),
		ScoreVersion: bm.ScoreVersion,
		EventSeqs:    state.CloneGroupStamps(bm.EventSeqs),
		TurnedAway:   maps.Clone(bm.TurnedAway),
		// The result the court's result replaced (bc-sseq FR8), the replay's
		// like the turned-away taps.
		ReplacedResult: bm.ReplacedResult.Clone(),
		// When the match started and the answer kept beside it, so a rollback
		// puts back the start the rejected write took away or gave.
		StartedAt:  bm.StartedAt,
		EndedPause: bm.EndedPause,
	}
}

// BracketMatchAsResult is a bracket match as the pool-shaped record every
// write and merge reads (bracketMatchAsResult), for callers outside the engine
// that read a stored bracket match the way they read a pool row (mobileapp's
// matchSnapshot, before and after a score write). The result shares bm's bout
// rows: a caller that changes it clones them first.
func BracketMatchAsResult(bm *state.BracketMatch) *state.MatchResult {
	return bracketMatchAsResult(bm)
}

// bracketMatchCourtAndSchedule returns the Court and ScheduledAt a bracket
// match (a round match or the bronze/3rd-place match) currently holds,
// bypassing bracketMatchAsResult's projection above, which deliberately
// omits them (see its header comment: the mobileapp handlers build their
// own Court/ScheduledAt-carrying projection for scheduling). Scheduling is
// never touched by a decision or score write -- applyBracketMatchResult's
// own comment says so ("does NOT touch bm.Court / bm.ScheduledAt") -- so
// these are simply the match's current values. recordDecisionTx's
// exact-replay branch uses this to echo them onto the answer it returns, the
// same way a fresh write's applyBracketMatchResult pass echoes them onto
// its result: a replay makes no write, so nothing else performs that echo
// for it (bc-cse finding 5).
func bracketMatchCourtAndSchedule(bracket *state.Bracket, matchID string) (court, scheduledAt string, found bool) {
	if bracket == nil {
		return "", "", false
	}
	for _, round := range bracket.Rounds {
		for i := range round {
			if round[i].ID == matchID {
				return round[i].Court, round[i].ScheduledAt, true
			}
		}
	}
	if bracket.ThirdPlaceMatch != nil && bracket.ThirdPlaceMatch.ID == matchID {
		return bracket.ThirdPlaceMatch.Court, bracket.ThirdPlaceMatch.ScheduledAt, true
	}
	return "", "", false
}
