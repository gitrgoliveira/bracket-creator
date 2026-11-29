// Package engine, scoring_tx.go owns the tx-run flows of the scoring family:
// RecordMatchResultWithIneligibilityTx, RecordDecisionTx, StartMatchTx, the K3
// rollback, and the tx court/eligibility checks. They accept a state.StoreTx
// so a caller (typically a HTTP handler) can run them inside a single
// Store.WithTransaction acquire of the per-comp write lock.
//
// Why the tx flows exist. Pre-T156 the score and decision handlers called
// engine methods that each acquired their own per-comp lock via
// UpdatePoolMatchByID / UpdateBracket / SetCompetitorStatus.
// The handler's logical "score this match" operation translated to
// 3-5 separate lock acquires, with concurrent writers free to land
// mutations in the gaps. Running under one tx collapses all of those into
// ONE acquire so the entire match-write + ineligibility-write sequence
// is indivisible.
//
// Why this file no longer holds twin BODIES (bc-twin). It used to carry a
// hand-copied tx variant of each write primitive (withPoolMatchTx,
// writeToPoolOrBracketTx, recordBracketMatchResultTx, lookupExistingResultTx,
// recordIneligibilityFromDecisionTx, recordMatchResultTx), differing from the
// non-tx bodies only in the store handle. Twin drift produced real bugs three
// separate times, so the primitives now exist ONCE, taking an
// `h state.StoreTx` handle — *state.Store satisfies state.StoreTx, so the
// same body serves both doors, and the non-tx entry points are
// WithTransaction shims (see RecordMatchResult /
// RecordMatchResultWithIneligibility in scoring.go). What remains here is the
// tx-shaped orchestration, not duplicated persistence.
//
// A follow-up pass collapsed four more twins the same way: lookupMatchSides,
// checkConcurrentIneligibility, and (at the time)
// restoreCompetitorEligibility, all taking `h`. restoreCompetitorEligibility
// itself was later removed outright (second-Opus-pass item 3):
// RecordDecisionTx's restore-on-rescore no longer re-derives the prior
// loser's identity from the match's side names/ids at all -- it restores
// whichever competitor-status entry carries this exact MatchID and is still
// Eligible:false, which is exact by construction and needs no roster lookup.
// lookupMatchSides and checkConcurrentIneligibility
// remain, living in eligibility.go, taking `h`.
// RecordDecisionTx below is the last of the original hand-copied pairs to be
// resolved — unlike the others it keeps ITS name (mobileapp's ScoringEngine
// interface calls it directly), and RecordDecision (eligibility.go) is now
// the WithTransaction shim over it, the same direction as every other pair.
//
// Constraint, unchanged. Flows running under a tx MUST call only the tx
// handle, NEVER e.store directly. The per-comp lock is non-reentrant
// (sync.RWMutex is not recursive on Lock by Lock); a direct e.store.Save*
// call from inside the closure passed to WithTransaction would deadlock.
//
// T156, NFR-010, bc-twin.
package engine

import (
	"errors"
	"fmt"
	"log"
	"slices"
	"sort"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// RecordMatchResultWithIneligibilityTx is the tx-aware twin of
// RecordMatchResultWithIneligibility. The K3/CHK047 partial-write
// rollback path replays the prior result via the same tx so the
// rollback also runs inside the single lock acquire.
//
// On AlreadyIneligibleError the caller's WithTransaction body should
// propagate the error through to the handler, there's no need (and no
// way) to roll back via a separate tx here because the rollback write
// is part of THIS tx's mutations.
//
// T156.
//
// opts (bc-kcdg) is variadic ForceOptions purely to keep every pre-existing
// call site source-compatible; see ForceOptions' doc comment.
//
// K3 runs in two halves. The pre-write half (refuseConcurrentWithdrawal)
// resolves the loser from the stored pairing exactly as the post-write half
// (recordIneligibilityFromDecision) does, so a withdrawal the post-write check
// would refuse is refused BEFORE anything is written: no downstream match is
// reopened or re-seated and no history line is recorded. The post-write arm and
// its rollback stay as a backstop, reached only if the two halves ever
// disagree (a merge that works the winner out again differently from the
// payload). That rollback (rollbackMatchResultTx replays `prior` through this
// same match id) restores the corrected match ONLY: the downstream matches
// forceReopenDownstreamChain reopened or propagateBracketWinner re-seated stay
// as written, and so do the knockout matches a forced POOL correction reopens
// (requalifyAfterPoolWrite; the rollback restores the pool match, not the
// bracket). A whole-bracket restore is deliberately not attempted: the
// eligibility restores those reopens made (restoreForceReopened) are
// competitor-status writes made before K3, and a bracket-only restore would put
// a downstream match back to a verdict whose competitor stays restored.
func (e *Engine) RecordMatchResultWithIneligibilityTx(tx state.StoreTx, compID, matchID string, result *state.MatchResult, opts ...ForceOptions) (*domain.CompetitorStatus, error) {
	// The write's own id and stamp, read before an answer as recorded
	// replaces result with the stored match (afterMatchWrite tells a resend
	// of the start by its logged line, resentStartWarning).
	door, stamp, writeID := result.WriteDoor, result.ModifiedAt, result.WriteID
	if writeID == "" {
		writeID = firstForceOptions(opts).WriteID
	}
	before := e.storedStatus(tx, compID, matchID)
	// Whether a league had finished before this write, for the reconcile
	// below (nil unless the write can move a finished league).
	comp, err := tx.LoadCompetition(compID)
	if err != nil {
		return nil, fmt.Errorf("RecordMatchResultWithIneligibilityTx: load competition %s: %w", compID, err)
	}
	league := leagueStateBeforeWrite(comp, matchID)
	status, err := e.recordMatchResultWithIneligibilityTx(tx, compID, matchID, comp, result, opts...)
	// A kachinuki match keeps the lineups it started with, and bout 1 is
	// brought to what its lineup says (operator decision K1 (c),
	// kachinuki_opener.go), only once the write stands.
	if err == nil {
		result.LineupWarning, err = e.afterMatchWrite(tx, compID, matchID, result, before, door, writeID, stamp)
	}
	if err == nil {
		err = e.reconcileLeagueAfterWrite(tx, compID, league)
	}
	return status, err
}

// errTiebreakNeedsWinnerSentence is the operator sentence a league
// tie-breaker saved with no winner is refused with.
const errTiebreakNeedsWinnerSentence = "A tie-breaker needs a winner: continue with encho, then decide by hantei."

// ErrTiebreakNeedsWinner is the cause of the ValidationError (400) a
// completed write with no winner on a league's tie-breaker bout is refused
// with (refuseDrawnLeagueTiebreak), so a caller can tell it from other client
// errors with errors.Is.
var ErrTiebreakNeedsWinner = errors.New("tiebreak_needs_winner")

// refuseDrawnLeagueTiebreak is the ONE check that a league's tie-breaker bout
// (an ippon-shobu "-TB-" or a representative "-DH-" bout,
// state.IsPoolSupplementaryMatchID) is finished with a winner (a league
// tie-breaker must have a winner, and lots are the operator's rare exception,
// never the app's): the pool twin of
// validateBracketCompletion. It runs before the write, so a refused write
// stages nothing on any door: /score, quick-score, bulk-score, the score-event
// replay, /decision and its both-sides-barred hikiwake, all of which reach
// RecordMatchResultWithIneligibilityTx. A pools + knockout competition's pool
// tie-breaker may still be saved drawn (decided apart, see the plan's note on
// mixed pools), and so may a tie-breaker between two barred competitors (see
// the decision-door case below).
func refuseDrawnLeagueTiebreak(comp *state.Competition, matchID string, result *state.MatchResult) error {
	if comp == nil || comp.Format != state.CompFormatLeague || !state.IsPoolSupplementaryMatchID(matchID) {
		return nil
	}
	if result.Status != state.MatchStatusCompleted || result.Winner != "" || result.WinnerID != "" {
		return nil
	}
	if result.WriteDoor == DoorDecision && result.Decision == string(domain.DecisionHikiwake) {
		// The both-sides-barred hikiwake (handleBothSidesBarredHikiwake, the
		// one door a decision reaches the engine as a hikiwake by): nobody can
		// fight the bout, so encho and hantei are no remedy. The draw is
		// recorded as a draw nobody fought, for a team's representative bout
		// and an individual's ippon-shobu bout alike. Like any drawn
		// tie-breaker it settles nothing (drawnTiebreakOfBarredSides): the
		// place it was for, which cannot be shared, goes to the bout fought
		// again (the reopen) or to the lots the organiser enters on the
		// chusen panel (barredDrawRuns), their choice.
		return nil
	}
	return wrapValidationErrorf(ErrTiebreakNeedsWinner, "%s", errTiebreakNeedsWinnerSentence)
}

// recordMatchResultWithIneligibilityTx is RecordMatchResultWithIneligibilityTx
// before bout 1 of a kachinuki encounter is seated, on the competition its
// caller loaded.
func (e *Engine) recordMatchResultWithIneligibilityTx(tx state.StoreTx, compID, matchID string, comp *state.Competition, result *state.MatchResult, opts ...ForceOptions) (*domain.CompetitorStatus, error) {
	fo := firstForceOptions(opts)
	result.ID = matchID
	if result.WriteID == "" && fo.WriteID != "" {
		result.WriteID, result.Basis, result.WriteSession = fo.WriteID, fo.Basis, fo.Session
	}
	// The court's standing rides like the tag (bc-sseq FR8): a door that
	// builds the write on the server carries it in the options.
	result.CourtStanding = result.CourtStanding || fo.CourtStanding

	// comp is the competition the caller loaded in this same transaction.
	// An exact resend of a finish already recorded (a queued write whose
	// first send landed but whose answer was lost) answers as recorded and
	// writes nothing, before anything else judges it (bc-xrpl).
	// The score replay's derived write (bc-evts) is built by the server from
	// the stored match and the event log: it is never a resend, it owns the
	// hansoku fold and the bout rows it carries, and an engi count reaches it
	// through flag events, so it skips the client-write shaping below.
	replayedWrite := result.WriteDoor == DoorEvent
	if !replayedWrite {
		// A resend of a write the score event log already holds (its writeId,
		// bc-evts F1) answers as recorded with no history line for anyone (Q6).
		if logged, err := e.answerLoggedWrite(tx, compID, matchID, result); err != nil || logged {
			return nil, err
		}
		if replayed, err := e.answerExactScoreReplay(tx, compID, matchID, result, comp, fo.NoReplayHistory); err != nil || replayed {
			return nil, err
		}
	}
	// Only a COMPLETING write goes through the engi recorder. Engi's flag-total
	// rule (odd, in {1,3,5}: a 3- or 5-referee panel cannot draw) can only be
	// satisfied by a real result, so routing every engi write through it
	// rejected the one write that opens a match: "Start match" sends
	// status:"running" with no flags at all, which arrived as 0+0=0 and came
	// back a 400. The effect was total -- an engi competition could not be run
	// from the court console, because its first match could never start.
	//
	// Same scoping rule as applyHansokuIppons below: a write answers for what
	// it INTRODUCES. A start write introduces no flags, so it has no flag total
	// to be judged on, and it falls through to the ordinary path that records
	// the status transition.
	// A START write is the one shape with no flag total to judge: no flags at
	// all AND not completing. Everything else still goes through the recorder,
	// including a scoring write that omits Status entirely (the engine's own
	// callers do, so gating on Status == completed would have silently stopped
	// stamping winners -- caught by TestWinnerIDInvariant_EveryWritePathStampsASideID).
	engiStartWrite := result.FlagsA == 0 && result.FlagsB == 0 && result.Status != state.MatchStatusCompleted
	// A RUNNING write is not judged either: it carries the flags entered so
	// far, which are saved as entered (operator ruling 2026-09-26) so a match
	// sent back to the queue or switched away from keeps them, and a panel
	// part-way through its count has no valid total yet.
	engiRunningWrite := result.Status == state.MatchStatusRunning
	if comp != nil && comp.Engi && !engiStartWrite && !engiRunningWrite && !replayedWrite {
		// A pool write in a mixed engi competition answers for the knockout
		// its pool feeds exactly as a kendo one does (below): prior is read
		// first, so a refusal can put the pool row back. Only a pool write in
		// a mixed competition needs it, so no other engi write pays the read.
		// A prior it cannot read is the write's error, never a nil prior: a
		// nil prior leaves the refusal below nothing to roll back to.
		//
		// The finish is ordered by its stamp like every other write (bc-mrgc
		// phase 3): judged by the merge owner first, it is held whole, kept
		// in the match's history and answered superseded when a newer change
		// to its result or flags is stored, BEFORE the downstream guard, so a
		// stale replay is never misreported as a knockout correction.
		engiPrior, inPool, lerr := e.lookupExistingResultIn(tx, compID, matchID)
		if lerr != nil {
			return nil, lerr
		}
		engiLines := e.snapshotScoreLog(tx, compID, matchID, &state.MatchResult{WriteDoor: doorEngi}, matchWriteForward)
		engiRival := false
		// The values a held pool finish keeps in the history: the finish as
		// the merge judged it (flags and the verdict they decide).
		var engiValues *state.MatchResult
		if engiValidTotal(result.FlagsA, result.FlagsB) {
			if engiFinishHeld(engiPrior, result, comp, !inPool, engiLines) {
				e.recordSupersededWriteHistory(tx, compID, matchID, result)
				return nil, supersededBy(result)
			}
			// The result lock (K1, result_lock.go): an engi finish that
			// displaced the stored result without having seen it is held, never
			// refused, once the next knockout match was played or started. A
			// pool finish is judged by the requalification below.
			engiRival = displacesUnseenResult(result.Merge)
			if engiRival {
				probe := engiFinishProbe(engiPrior, result)
				engiValues = &probe
				if !inPool {
					if code := e.knockoutLockCode(tx, compID, matchID); code != "" {
						holdAsLocked(result, engiValues, code)
						e.recordSupersededWriteHistory(tx, compID, matchID, result)
						return nil, supersededBy(result)
					}
				}
			}
			// Flags that give a bout the lots ruled a winner replace the lots, so
			// the organiser is warned first, as for a fought bout (below). After
			// the hold, so a stale replay is never misreported.
			if err := e.refuseOverRecordedLots(tx, compID, engiPrior, fo.ConfirmLots); err != nil {
				return nil, err
			}
		}
		if comp.Format != state.CompFormatMixed || !IsPoolMatchID(matchID) {
			engiPrior = nil
		}
		// fo carries bc-kcdg's downstream-correction confirmation through the
		// engi seam. Without it an engi knockout correction could neither be
		// refused nor confirmed: the guard lives past this early return.
		// skipDirectHistory: true. engiFinishHeld has already built this
		// write's full merge report (result.Merge), per-group outcomes
		// included, so recordWriteHistory below is the one history entry
		// for it; recordEngiMatch's own blunt "every changed group
		// applied" entry would contradict it whenever a group (the flags)
		// was genuinely held rather than applied. That call also covers what
		// recordDisplacedHistory used to be called for separately here (a
		// newer count the finish closed out), since recordWriteHistory
		// appends it too.
		rec, recErr := e.recordEngiMatch(tx, compID, matchID, result.FlagsA, result.FlagsB, result.CorrectionReason, result.ResultSource, result.ModifiedAt, result.GroupStamps, true, fo)
		if recErr != nil {
			return nil, recErr
		}
		backfillEngiResult(result, rec)
		// History is written AFTER requalification succeeds, never before: a
		// refusal (e.g. DownstreamKnockoutPlayedError without the operator's
		// confirmation) rolls the pool row back to prior, and a history
		// entry staged ahead of that would claim "applied" for a write that
		// was, in the end, refused (bc-cse). The displaced-history behaviour
		// recordWriteHistory already carries rides along at its new site.
		if err := e.requalifyMixedPoolWriteLocked(tx, compID, comp, matchID, rec, engiPrior, result, engiValues, fo, engiRival && inPool); err != nil {
			return nil, err
		}
		e.recordLandedWriteHistory(tx, compID, matchID, result)
		return nil, nil
	}

	if !replayedWrite {
		if err := applyHansokuIppons(result); err != nil {
			return nil, err
		}
	}

	// Capture the prior result so we can roll back the score on
	// AlreadyIneligibleError. lookupExistingResult reads directly from
	// the tx so it sees the state INSIDE the lock (the on-disk state
	// hasn't moved under us, we hold the lock). A prior it cannot read is
	// the write's error: every guard below (the kachinuki merge, K3, the
	// rollback, the pool requalification refusal) reads a nil prior as
	// "nothing stored", which would let the write through unguarded.
	prior, inPool, err := e.lookupExistingResultIn(tx, compID, matchID)
	if err != nil {
		return nil, err
	}
	if fo.StartOnly {
		keepQueuedScore(prior, result)
	}
	// After the start's swap, so the winner comes from the bouts this write
	// stores: a start's own representative-bout row is discarded above, and a
	// winner derived from it would stand beside a stored bout that says
	// otherwise.
	//
	// The score log is read ONCE here and carried to the write below, which
	// the merge replays from (bc-evts review round 11: a second read cost a
	// full LoadScoreLog per /score write).
	lines := e.snapshotScoreLog(tx, compID, matchID, result, matchWriteForward)
	if !replayedWrite {
		if err := shapeScoreWrite(comp, prior, result, matchID, lines); err != nil {
			return nil, err
		}
	}
	refusal := refuseDrawnLeagueTiebreak(comp, matchID, result)
	// A write that would take a drawn bout out of its draw (a fight, a decision,
	// a reopen by score) while the lots rule it replaces the lots, which the
	// organiser entered: it is warned about first (refuseOverRecordedLots). Only a
	// write that changes the result group can do that: a client's running write
	// over the finished bout has the group removed by the merge
	// (effectiveChangedGroups), so it never touches the drawn result or the lots.
	if refusal == nil && prior != nil && slices.Contains(effectiveChangedGroups(prior, result, inPool), state.GroupResult) &&
		(result.Status != state.MatchStatusCompleted || result.Winner != "" || result.WinnerID != "") {
		refusal = e.refuseOverRecordedLots(tx, compID, prior, fo.ConfirmLots)
	}
	// A write the merge holds whole lands nothing, so neither refusal applies to
	// it: it goes on to the merge, which keeps it in the match's history.
	if refusal != nil && !writeHeldWhole(prior, result, comp, inPool, lines) {
		return nil, refusal
	}

	// K3 ahead of the write: a withdrawal whose loser a DIFFERENT match has
	// already made ineligible is refused before anything is written. The
	// post-write check (recordIneligibilityFromDecision, below) still refuses
	// it and rolls the match back, but that rollback restores the match row
	// ONLY: what the write set off in the same transaction (a mixed
	// competition's requalification reopening and repainting the knockout
	// matches the old qualifier fought, and restoring the eligibility their
	// verdicts recorded) stayed staged and committed with the refusal.
	if err := e.refuseConcurrentWithdrawal(tx, compID, matchID, result, prior); err != nil {
		return nil, err
	}

	sideMismatch, reopened, inheritedRuling, err := e.writeToPoolOrBracketLog(tx, compID, matchID, result, matchWriteForward, fo.Force, comp, lines)
	if errors.Is(err, ErrMatchSuperseded) {
		// Every change this write makes is outranked by a newer stored one:
		// nothing of it lands on the match, and all of it is kept in the
		// match's history (bc-mrgc). The callers commit the transaction on
		// this error, so the entry lands.
		e.recordSupersededWriteHistory(tx, compID, matchID, result)
		return nil, supersededBy(result)
	}
	if err != nil {
		return nil, err
	}
	if fo.Reopened != nil {
		*fo.Reopened = reopened
	}
	if sideMismatch {
		// Match identity is fixed at generation; a score payload naming
		// different competitors is rejected (HTTP 409) rather than allowed to
		// overwrite the stored pairing. Returns before any side-effect write.
		return nil, ErrMatchSideMismatch
	}

	// A pool write in a mixed competition answers for what it does to the
	// knockout its pool feeds (pool_requalify.go): a place whose occupant
	// moves is repainted, a knockout match the old qualifier already fought is
	// named for the operator to confirm (force reopens it), and a match being
	// fought now refuses the write. Any refusal restores prior first. Runs for
	// every pool write, a first completion included: it only ever acts on a
	// slot that is already occupied, and ignores a pool that is not complete.
	//
	// The result lock (K1, result_lock.go): a pool result that displaced the
	// stored one without having seen it is held, never refused or forced,
	// when a seated knockout match was played or started (the refusal rolls
	// the match back); force belongs to an explicit correction only.
	if err := e.requalifyMixedPoolWriteLocked(tx, compID, comp, matchID, result, prior, result, nil, fo, displacesUnseenResult(result.Merge)); err != nil {
		return nil, err
	}

	// The write has landed and nothing below can roll it back except the K3
	// refusal, which returns before this runs again: record it in the
	// match's history now, in this transaction (bc-mrgc). The K3 path
	// restores the match AND leaves no entry, since the write it refuses
	// never happened.
	historyRecorded := false
	recordHistory := func() {
		if !historyRecorded {
			historyRecorded = true
			e.recordLandedWriteHistory(tx, compID, matchID, result)
		}
	}

	// A bout-row correction that kept a recorded withdrawal
	// (preserveWithdrawalRuling) changed no ruling, so it has no eligibility
	// consequence: re-recording the withdrawal would rewrite the competitor's
	// status (its RecordedAt, and undo a kiken-injury reinstatement) and
	// broadcast a change nobody made. Deliberately keyed on the helper's own
	// report, never on comparing result with prior: an unchanged
	// (decision, loser) test would also swallow a genuine re-decision.
	//
	// The same holds for a write whose merge left the verdict where it was
	// (the result group held or not changed, and no winner worked out again):
	// the stored verdict is copied into result, and recording it again would
	// do exactly that rewrite (bc-mrgc).
	if inheritedRuling || (result.Merge != nil && !result.Merge.ResultChanged) {
		recordHistory()
		return nil, nil
	}
	status, err := e.recordIneligibilityFromDecision(tx, compID, matchID, result)
	if err != nil {
		var alreadyErr *AlreadyIneligibleError
		if errors.As(err, &alreadyErr) {
			// K3/CHK047: roll back the partial score-write within the
			// same tx. The pool/bracket mutation already landed on disk,
			// but the intended loser is already ineligible from a
			// different match, revert before returning 409.
			if prior != nil {
				e.rollbackMatchResultTx(tx, compID, matchID, prior)
			}
			return nil, err
		}
		log.Printf("engine: recordIneligibilityFromDecision compId=%s matchId=%s: %v", compID, matchID, err)
		recordHistory()
		return nil, nil
	}
	recordHistory()
	// The eligibility record follows the ruling (operator ruling 2026-09-24:
	// "Everything should be able to be fixed, in case of a wrong entry").
	// This write landed (a superseded, mismatched or rolled-back write
	// returned above) and REPLACED a recorded withdrawal (a kept ruling
	// returned above, via inheritedRuling): with a result that is not one
	// (fusensho or daihyosen through recordDecisionTx, or any decision
	// KeepsWithdrawalRuling does not keep the ruling for), or with a
	// withdrawal by the OTHER side. The withdrawal it replaced never
	// happened, so the competitor it barred is restored, keeping the one
	// this write barred (status), on every door alike: /score, bulk-score
	// and /decision. The restored status takes priority in the return, so
	// the handler broadcasts competitor_status_updated for it: the new
	// withdrawer's status is already carried by the match's own decision.
	// result is the post-merge value, i.e. what is now stored.
	if prior != nil {
		if restored := e.restoreIfWithdrawalRemoved(tx, compID, matchID, prior.Decision, result.Decision, status); restored != nil {
			status = restored
		}
	}
	return status, nil
}

// keepQueuedScore makes a StartOnly write carry the score the stored match
// already holds, so starting a match never wipes it (operator ruling
// 2026-09-26, bc-sbq: a match sent back to the queue keeps its score, and
// starting it again carries on from there). What it copies is exactly what a
// running write can carry and RevertMatchToQueue keeps: points, penalties,
// overtime, bouts, flags and rep-bout fighters.
//
// Any stored status but completed: a court list a moment behind can show as
// scheduled a match another device has already started and scored, and the
// start must not wipe those points either. A completed match is left to the
// write as it always was.
func keepQueuedScore(prior, result *state.MatchResult) {
	if prior.Status == state.MatchStatusCompleted {
		return
	}
	result.IpponsA = append([]string(nil), prior.IpponsA...)
	result.IpponsB = append([]string(nil), prior.IpponsB...)
	result.HansokuA, result.HansokuB = prior.HansokuA, prior.HansokuB
	// Deep copies: prior is also the rollback snapshot.
	result.Encho = prior.Encho.Clone()
	result.SubResults = state.CloneSubResults(prior.SubResults)
	result.FlagsA, result.FlagsB = prior.FlagsA, prior.FlagsB
	result.RepPlayerA, result.RepPlayerB = prior.RepPlayerA, prior.RepPlayerB
}

// refuseConcurrentWithdrawal is K3's pre-write half: for a withdrawal decision
// it names the loser the write would record and refuses with
// AlreadyIneligibleError when a different match has already made them
// ineligible and the decision is a kiken (checkConcurrentIneligibility, the
// check recordDecisionTx makes before its own write; a fusenpai there chains
// onto the existing bar instead, alreadyBarredRefusal). The loser is read off a
// scratch copy with the stored pairing folded in the way the write folds it, so
// it is the loser the post-write check would name: the sides' NAMES first (what
// reconcileSides gives an empty payload name inside the write), then the ids
// (backfillMatchIdentity). Both matter. A hand-built /score or bulk payload
// that names a winner but no sides, no winnerSide and no winnerId carries the
// loser only as "the side the winner is not", which resolveWinnerIDFromSides can
// read only against side names; a probe with the names still empty found no
// loser here, so the write went on, re-seated the next round's side (its
// representative pick cleared, its stamp moved), and the post-write check then
// refused it with a rollback that restores the written match row alone (the
// SPA's /decision sets winnerSide and its /score sends the sides, so only a
// payload built by hand reaches this). A payload that fold rejects, or whose
// losing side cannot be attributed, is left to the write and the post-write
// check, which answer it as before.
func (e *Engine) refuseConcurrentWithdrawal(tx state.StoreTx, compID, matchID string, result, prior *state.MatchResult) error {
	if prior == nil || !domain.IsWithdrawalDecisionStr(result.Decision) {
		return nil
	}
	probe := *result
	if probe.SideA == "" {
		probe.SideA = prior.SideA
	}
	if probe.SideB == "" {
		probe.SideB = prior.SideB
	}
	if err := backfillMatchIdentity(&probe, prior, matchWriteForward); err != nil {
		return nil
	}
	loserID, loserName, ok := losingSide(&probe)
	if !ok {
		return nil
	}
	return e.checkConcurrentIneligibility(tx, compID, matchID, result.Decision, loserID, loserName)
}

// restoreIfWithdrawalRemoved is the one statement of "the eligibility record
// follows the ruling" for a write that replaced a recorded withdrawal (kiken,
// fusenpai). It restores every competitor-status entry this match recorded
// (restoreEligibilityRecordedByMatch) except the one the write itself has just
// recorded, loser:
//   - the decision now stored is not a withdrawal: the withdrawal was
//     removed, so nobody this match barred stays barred (loser is nil);
//   - it is a withdrawal again: it may have MOVED to the other side, so the
//     competitor the first entry barred is restored and loser, the one this
//     write barred, is kept. When the write could not resolve a loser (nil)
//     no entry is provably stale, so nothing is restored (PR #416 finding 1:
//     re-recording a withdrawal whose side name drifted must not free the
//     competitor who still withdrew).
//
// Returns the last restored status, or nil when nothing was restored. Every
// door that replaces a withdrawal calls it after its write landed:
// RecordMatchResultWithIneligibilityTx (PUT /score, bulk-score and, through
// it, POST /decision) and writeMatchResult. The reopen (reopenUnderCourtLock)
// and restoreForceReopened call it too, after their save, since clearing the
// decision removes a withdrawal just as a rescore does.
func (e *Engine) restoreIfWithdrawalRemoved(tx state.StoreTx, compID, matchID, priorDecision, storedDecision string, loser *domain.CompetitorStatus) *domain.CompetitorStatus {
	if !domain.IsWithdrawalDecisionStr(priorDecision) {
		return nil
	}
	keep := ""
	if domain.IsWithdrawalDecisionStr(storedDecision) {
		if loser == nil {
			log.Printf("engine: restoreIfWithdrawalRemoved compId=%s matchId=%s: the write recorded %q but resolved no loser; restoring nobody (no entry this match recorded is provably stale)",
				compID, matchID, storedDecision)
			return nil
		}
		keep = loser.PlayerID
	}
	return e.restoreEligibilityRecordedByMatch(tx, compID, matchID, keep)
}

// rollbackMatchResultTx restores prior over a partial score-write within the
// same transaction. Shared by the reject paths in
// RecordMatchResultWithIneligibilityTx: K3 (AlreadyIneligible) and the pool
// requalification refusals (requalifyAfterPoolWrite: a knockout match the
// move reaches is being fought, or was already fought and the operator has not
// confirmed). Within a tx, writes are in-memory WAL
// intents coalesced last-write-wins, so this restore supersedes the forward
// write before Commit applies the final state. prior must be non-nil.
//
// The nil-collision fields (SubResults, and the hantei flag at both match and
// sub-bout level) need no pre-mangling here: the snapshot replays under
// matchWriteRestore, which reads a nil as "there was nothing" rather than as
// "the writer said nothing". See matchWriteRestore for why the distinction is
// what keeps a rollback from re-applying the write it is undoing.
//
// The snapshot is restored byte-for-byte, so applyHansokuIppons is
// intentionally NOT applied; writeMatchResult is the post-hansoku write. A
// restore can never trip its ErrMatchSideMismatch return (the identity check
// is forward-only), so the replay path this used to take through a dedicated
// mismatch-discarding twin is now the shared body with nothing discarded.
func (e *Engine) rollbackMatchResultTx(tx state.StoreTx, compID, matchID string, prior *state.MatchResult) {
	prior.ID = matchID
	if rerr := e.writeMatchResult(tx, compID, matchID, prior, matchWriteRestore); rerr != nil {
		log.Printf("engine: RecordMatchResultWithIneligibilityTx rollback failed compId=%s matchId=%s: %v", compID, matchID, rerr)
	}
}

// StartMatchTx is the tx-aware FR-035 gate. Same contract as
// StartMatch: returns *IneligibleCompetitorError when any participant
// in matchID is marked ineligible from a *different* match or is
// currently Running in a different match (Phase 2c simultaneity gate).
// The undo-path is permitted (status with MatchID==matchID is skipped).
//
// The score handler wraps RecordMatchResultWithIneligibilityTx with
// this check so a fought / hikiwake score on a match whose
// participants include someone previously ineligible is rejected
// before any disk write. Kiken/fusenpai decisions go through
// RecordDecisionTx, which intentionally bypasses this gate, they ARE
// the act of recording a new withdrawal.
//
// skipCourtGate (bc-adna) leaves the court half out and runs the sides gate
// alone: the score handler passes true for a write that does not move the
// match into running (the court is judged only on a start) and for an
// organiser's forceCourt start; false judges the court as normal.
func (e *Engine) StartMatchTx(tx state.StoreTx, compID, matchID string, skipCourtGate bool) error {
	if !skipCourtGate {
		if err := e.checkCourtExclusivityTx(tx, compID, matchID); err != nil {
			return err
		}
	}
	return e.startSidesGateTx(tx, compID, matchID, "")
}

// startSidesGateTx is the part of the start gate that judges the match's
// SIDES rather than its court: a side fighting now in another match of the
// competition (simultaneity), then a side barred by a withdrawal. It is the
// ONE owner of "would these sides be refused" for the real start
// (StartMatchTx) and the start check (CheckStartAfterSendBack), bc-twin.
//
// With skip != "", the simultaneity scan leaves out the running matches on
// skip: the bout the console sends back before the start. An empty court
// skips nothing. The barred-side check is the same either way: a send back
// changes no competitor's status.
func (e *Engine) startSidesGateTx(h state.StoreTx, compID, matchID string, skip skipCourt) error {
	if err := e.checkSimultaneousMatchTx(h, compID, matchID, skip); err != nil {
		return err
	}
	ids, err := e.matchSideParticipantIDs(h, compID, matchID)
	if err != nil {
		return err
	}

	statuses, err := h.LoadCompetitorStatus(compID)
	if err != nil {
		return err
	}
	return eligibilityErrorForSides(statuses, matchID, ids)
}

// MatchNotScheduledError is CheckStartAfterSendBack's refusal for a pick that
// is no longer waiting in the queue: another device started or finished it
// meanwhile, so the console must not send its running bout back for it.
type MatchNotScheduledError struct {
	MatchID string
	Status  state.MatchStatus
}

func (e *MatchNotScheduledError) Error() string {
	return fmt.Sprintf("match %q is %s, not scheduled", e.MatchID, e.Status)
}

// MatchOnOtherCourtError is CheckStartAfterSendBack's refusal when the
// picked match is assigned to a court other than the one the console is
// operating: the console sends back the bout on its own court, so if the
// pick was moved elsewhere, sending back the local bout leaves the pick
// still blocked.
type MatchOnOtherCourtError struct {
	MatchID      string
	Court        string // the pick's stored court
	ConsoleCourt string
}

func (e *MatchOnOtherCourtError) Error() string {
	return fmt.Sprintf("match %q is on court %q, not %q", e.MatchID, e.Court, e.ConsoleCourt)
}

// CheckStartAfterSendBack answers whether starting matchID would be refused
// for its status, its court or its competitors once the bout now running on
// its court is sent back to the queue (bc-stpf). The court console asks it
// before it sends that bout back, so a start the server would refuse leaves
// the running bout running.
//
// It writes nothing and takes no lock: it reads through the store as
// StartMatch does, and the real start re-runs the full gate under the
// competition's lock, so a check never queues behind score writes. Answers:
// nil (not refused by these checks), *NotFoundError (unknown match),
// *MatchNotScheduledError (the pick is running or finished),
// *MatchOnOtherCourtError (the pick is assigned to another court), the
// *IneligibleCompetitorError startSidesGateTx gives, or a store load error
// returned as it is. Both court checks are skipped by design: the court is
// taken only by the bout being sent back. It does not run the gates only the
// real start has (the cross-competition court-busy check, the self-run judge,
// the team-finish refusal), so nil is not a promise that the start succeeds;
// the real start judges again.
func (e *Engine) CheckStartAfterSendBack(compID, matchID, court string) error {
	status, found, err := e.store.MatchStatusByID(compID, matchID)
	if err != nil {
		return err
	}
	if !found {
		return notFoundErrorf("match %q not found in competition %q", matchID, compID)
	}
	if status != state.MatchStatusScheduled {
		return &MatchNotScheduledError{MatchID: matchID, Status: status}
	}
	storedCourt, err := lookupMatchCourtTx(e.store, compID, matchID)
	if err != nil {
		return err
	}
	if storedCourt != court {
		return &MatchOnOtherCourtError{MatchID: matchID, Court: storedCourt, ConsoleCourt: court}
	}
	return e.startSidesGateTx(e.store, compID, matchID, skipCourt(court))
}

// skipCourt names the court whose running matches the simultaneity scan leaves
// out (the bout the console sends back). "" skips nothing; an empty court is
// never skipped.
type skipCourt string

// skips reports whether the scan leaves out a running match on court.
func (s skipCourt) skips(court string) bool {
	return s != "" && court == string(s)
}

// checkSimultaneousMatchTx returns *IneligibleCompetitorError if either
// participant in matchID is currently Running in a different match within the
// same competition (pool and bracket matches both checked). It is the ONE body
// of the simultaneity gate (bc-twin): startSidesGateTx calls it, with "" for a
// real start (StartMatch and StartMatchTx) and with the console's court for the
// start check.
//
// matchID's own identity is resolved from the pool-matches slice FIRST, via
// findPoolMatch: a pool row already carries its own SideAID/SideBID, so
// reading them directly is strictly better than a roster name scan, which
// two different competitors can share (operator ruling bc-pnum). When
// matchID is instead a bracket row, its own SideAID/SideBID are now read the
// same direct way (bc-brid, findBracketMatchInBracket); the roster scan
// (resolvePlayerIDs) only fills a side the row itself did not stamp -- a
// bye, an unresolved "Winner of ..." feeder, or an unrepaired legacy bracket
// row (a tx read bypasses EnsureLegacyUpgraded by design, see
// legacy_upgrade.go's header, so a bracket mid-repair can still reach here
// unstamped).
//
// The pool-vs-pool comparison below stays id-only: a side with no resolvable
// id (rawIDA/rawIDB == "") never matches any other pool match, there is no
// name fallback for it (every pool match is repaired at load). The
// bracket-vs-bracket comparison (matchesBracketSide) prefers id but keeps a
// name fallback for a CANDIDATE match whose own row is still unrepaired --
// it never falls back to name once this side's id AND both of the
// candidate's ids are known and none of them match, which is exactly the
// false "already fighting" block two same-named, different-dojo competitors
// used to trip on (the live defect bc-brid fixes).
//
// Phase 2c simultaneity gate.
func (e *Engine) checkSimultaneousMatchTx(h state.StoreTx, compID, matchID string, skip skipCourt) error {
	var sideA, sideB, rawIDA, rawIDB string
	isPoolMatch := false
	// Load errors are returned as they are (see lookupExistingResult): an
	// unreadable pool-matches.csv/bracket.json must not silently drop out of
	// this check -- swallowing it let a corrupt file pass the simultaneity
	// gate and start a competitor on a second court while their first match
	// was still running.
	poolMatches, poolErr := h.LoadPoolMatches(compID)
	if poolErr != nil {
		return poolErr
	}
	if m, ok := findPoolMatch(poolMatches, matchID); ok {
		isPoolMatch = true
		sideA, sideB = m.SideA, m.SideB
		rawIDA, rawIDB = m.SideAID, m.SideBID
	}

	// Loaded once, reused below both for this match's OWN identity (bracket
	// half only) and for the bracket-vs-bracket comparison loop.
	bracket, berr := h.LoadBracket(compID)
	if berr != nil {
		return berr
	}

	if !isPoolMatch {
		if bm := findBracketMatchInBracket(bracket, matchID); bm != nil {
			sideA, sideB = bm.SideA, bm.SideB
			rawIDA, rawIDB = bm.SideAID, bm.SideBID
		}
		if sideA == "" && sideB == "" {
			// Not found in the bracket read above (a genuinely unknown
			// matchID): fall back to the general resolver, matching the
			// previous behaviour.
			var err error
			sideA, sideB, err = e.lookupMatchSides(h, compID, matchID)
			if err != nil {
				return err
			}
		}
		// The row's OWN ids are preferred (above); the roster name scan only
		// fills a side this match's own row did not stamp.
		if rawIDA == "" || rawIDB == "" {
			fallbackA, fallbackB := resolvePlayerIDs(h, compID, sideA, sideB)
			if rawIDA == "" {
				rawIDA = fallbackA
			}
			if rawIDB == "" {
				rawIDB = fallbackB
			}
		}
	}
	if sideA == "" && sideB == "" {
		return nil
	}

	// playerIDFor is the IneligibleCompetitorError.PlayerID reporting value:
	// the resolved id when there is one, else the bare name -- preferring
	// SOME identifier over a blank one.
	playerIDFor := func(raw, name string) string {
		if raw != "" {
			return raw
		}
		return name
	}

	// bc-cse: the operator sentence for the gate itself (comp/bracket are
	// already the ones this call needs to name the OTHER match, m/bm below,
	// not matchID). comp is loaded LAZILY, inside the closure, not above:
	// every caller of checkSimultaneousMatchTx returns immediately on the
	// first conflict found, so this closure runs AT MOST ONCE per call, and
	// loading comp here means the common case (no conflict) never pays for
	// it at all. comp is still best-effort: OperatorMatchLabel degrades to
	// the pool's own name on a nil comp (no League-heading override), so a
	// load failure still gates the write correctly, only the sentence's
	// match name gets plainer -- but the error is logged rather than
	// discarded, per the errcheck rule.
	simultaneousReason := func(name, otherMatchID, court string) string {
		comp, err := h.LoadCompetition(compID)
		if err != nil {
			log.Printf("engine: checkSimultaneousMatchTx: LoadCompetition compId=%s: %v (label degrades to pool-phase-only)", compID, err)
		}
		label := OperatorMatchLabel(comp, bracket, otherMatchID)
		return fmt.Sprintf("%s is fighting now in %s on Shiaijo %s. Finish that match first.", name, label, court)
	}

	for _, m := range poolMatches {
		if m.ID == matchID || m.Status != state.MatchStatusRunning || skip.skips(m.Court) {
			continue
		}
		if rawIDA != "" && (m.SideAID == rawIDA || m.SideBID == rawIDA) {
			return &IneligibleCompetitorError{
				PlayerID:     playerIDFor(rawIDA, sideA),
				Reason:       simultaneousReason(sideA, m.ID, m.Court),
				Simultaneous: true,
			}
		}
		if rawIDB != "" && (m.SideAID == rawIDB || m.SideBID == rawIDB) {
			return &IneligibleCompetitorError{
				PlayerID:     playerIDFor(rawIDB, sideB),
				Reason:       simultaneousReason(sideB, m.ID, m.Court),
				Simultaneous: true,
			}
		}
	}

	if bracket != nil {
		checkBracketMatch := func(bm *state.BracketMatch) error {
			if sideA != "" && matchesBracketSide(rawIDA, sideA, bm) {
				return &IneligibleCompetitorError{
					PlayerID:     playerIDFor(rawIDA, sideA),
					Reason:       simultaneousReason(sideA, bm.ID, bm.Court),
					Simultaneous: true,
				}
			}
			if sideB != "" && matchesBracketSide(rawIDB, sideB, bm) {
				return &IneligibleCompetitorError{
					PlayerID:     playerIDFor(rawIDB, sideB),
					Reason:       simultaneousReason(sideB, bm.ID, bm.Court),
					Simultaneous: true,
				}
			}
			return nil
		}
		for ri := range bracket.Rounds {
			for mi := range bracket.Rounds[ri] {
				bm := &bracket.Rounds[ri][mi]
				if bm.ID == matchID || bm.Status != state.MatchStatusRunning || skip.skips(bm.Court) {
					continue
				}
				if err := checkBracketMatch(bm); err != nil {
					return err
				}
			}
		}
		if bm := bracket.ThirdPlaceMatch; bm != nil && bm.ID != matchID && bm.Status == state.MatchStatusRunning && !skip.skips(bm.Court) {
			if err := checkBracketMatch(bm); err != nil {
				return err
			}
		}
	}

	return nil
}

// findBracketMatchInBracket returns a pointer to the bracket match with the
// given ID -- rounds first, then the ThirdPlaceMatch sibling -- or nil. The
// engine package's own copy of the same walk state.findBracketMatchByID does
// internally (unexported there, so this package cannot reach it).
func findBracketMatchInBracket(bracket *state.Bracket, matchID string) *state.BracketMatch {
	if bracket == nil {
		return nil
	}
	for ri := range bracket.Rounds {
		for mi := range bracket.Rounds[ri] {
			if bracket.Rounds[ri][mi].ID == matchID {
				return &bracket.Rounds[ri][mi]
			}
		}
	}
	if bracket.ThirdPlaceMatch != nil && bracket.ThirdPlaceMatch.ID == matchID {
		return bracket.ThirdPlaceMatch
	}
	return nil
}

// matchesBracketSide reports whether a running bracket match candidate bm
// includes the competitor identified by (rawID, name) on either of its own
// sides -- checkSimultaneousMatchTx's bracket-vs-bracket comparison
// (bc-brid).
//
// Prefers an id match when rawID and at least one of bm's own side ids are
// known. When rawID is known AND BOTH of bm's side ids are known but neither
// equals it, the two are PROVABLY different competitors and this returns
// false outright -- it never falls through to a name comparison in that
// case, which is exactly the false "already fighting" block two same-named,
// different-dojo competitors used to trip (the defect bc-brid fixes). Only
// when there is not enough id information to be sure (this side's id is
// unknown, or bm's row is not fully stamped -- an unrepaired legacy row, or
// a side that is a bye/unresolved feeder) does it fall back to comparing
// names, the same tolerance every other identity-critical bracket reader
// keeps for an unrepaired row.
func matchesBracketSide(rawID, name string, bm *state.BracketMatch) bool {
	if rawID != "" && (bm.SideAID == rawID || bm.SideBID == rawID) {
		return true
	}
	if rawID != "" && bm.SideAID != "" && bm.SideBID != "" {
		return false
	}
	return bm.SideA == name || bm.SideB == name
}

// checkCourtExclusivityTx is the court-exclusivity entry point for callers that
// know only the match id: it resolves the court via the tx, then runs the gate.
// Callers that already HOLD the court (and often the loaded slices too) skip
// this and call courtFreeInCompTxWith directly — an in-tx lookupMatchCourtTx
// walk is cheaper than it was (a stat and a copy on a cache hit) but still a
// stat plus a copy of the pool and bracket data, taken under the write lock.
func (e *Engine) checkCourtExclusivityTx(tx state.StoreTx, compID, matchID string) error {
	court, err := lookupMatchCourtTx(tx, compID, matchID)
	if err != nil {
		return err
	}
	return courtFreeInCompTxWith(tx, compID, matchID, court, nil, nil)
}

// courtFreeInCompTxWith is the same-competition half of the court-exclusivity
// gate: it reports whether any match in compID's own pool or bracket OTHER than
// matchID is already running on court. Returns *CourtBusyError (HTTP 409
// court_busy) when the court is taken; a match with no court assigned is never
// gated.
//
// The cross-competition check is intentionally omitted here: calling
// store.RunningMatchOnCourt (which acquires read locks on other competitions)
// while holding compID's write lock via WithTransaction risks a circular-wait
// deadlock if another competition is simultaneously in its own WithTransaction.
// The cross-competition check is performed by CheckCrossCompCourtBusy before
// WithTransaction is entered.
//
// It REUSES pool matches and/or a bracket the caller already loaded in the same
// transaction, loading only the slice it wasn't handed (mp-gmcg review E4: the
// reopen path's findMatchHome has already loaded these under the same lock, so
// re-loading them for the court scan is pure waste). A nil argument means "load
// it" — and crucially, findMatchHome SWALLOWS a pool-load error (it still tries
// the bracket), so a nil poolMatches here forces an authoritative reload that
// SURFACES a genuine load failure rather than silently skipping pool matches in
// the scan.
//
// The reopen path needs this gate for a specific reason: reopening flips the
// match back to running, so a court that already has a running match would end
// up with TWO, wedging the exclusivity check for BOTH (the re-End of the
// reopened match and every further score write to the genuinely live bout).
// See ReopenMatch's COURT GATE note.
func courtFreeInCompTxWith(tx state.StoreTx, compID, matchID, court string, poolMatches []state.MatchResult, bracket *state.Bracket) error {
	if court == "" {
		return nil
	}
	if poolMatches == nil {
		var err error
		if poolMatches, err = tx.LoadPoolMatches(compID); err != nil {
			return err
		}
	}
	if bracket == nil {
		var err error
		if bracket, err = tx.LoadBracket(compID); err != nil {
			return err
		}
	}
	if occ := courtOccupied(poolMatches, bracket, court, matchID); occ != nil {
		// The scan is same-competition, so the occupant is in compID.
		return &CourtBusyError{Court: court, MatchID: occ.MatchID, CompID: compID}
	}
	return nil
}

func lookupMatchCourtAndStatusTx(tx state.StoreTx, compID, matchID string) (string, state.MatchStatus, error) {
	poolMatches, err := tx.LoadPoolMatches(compID)
	if err != nil {
		return "", "", err
	}
	if m, ok := findPoolMatch(poolMatches, matchID); ok {
		return m.Court, m.Status, nil
	}
	bracket, err := tx.LoadBracket(compID)
	if err != nil {
		return "", "", err
	}
	if bracket != nil {
		for _, round := range bracket.Rounds {
			for _, bm := range round {
				if bm.ID == matchID {
					return bm.Court, bm.Status, nil
				}
			}
		}
		if bracket.ThirdPlaceMatch != nil && bracket.ThirdPlaceMatch.ID == matchID {
			return bracket.ThirdPlaceMatch.Court, bracket.ThirdPlaceMatch.Status, nil
		}
	}
	return "", "", notFoundErrorf("match %q not found in competition %q", matchID, compID)
}

func lookupMatchCourtTx(tx state.StoreTx, compID, matchID string) (string, error) {
	court, _, err := lookupMatchCourtAndStatusTx(tx, compID, matchID)
	return court, err
}

// courtOccupied is the PURE court-occupancy scan (mp-gmcg review E4): given
// already-loaded pool matches and bracket, return the RUNNING match on `court`
// other than skipMatchID (pool first, then bracket rounds, then the bronze
// sibling), or nil. No I/O, so callers that already hold the loaded slices —
// the reopen path via findMatchHome — reuse them instead of re-loading. compID
// is only stamped onto the CourtOccupancy result, so it is not needed for the
// scan and is not a parameter here (the caller carries it).
func courtOccupied(poolMatches []state.MatchResult, bracket *state.Bracket, court, skipMatchID string) *state.CourtOccupancy {
	for i := range poolMatches {
		m := &poolMatches[i]
		if m.ID == skipMatchID || m.Status != state.MatchStatusRunning {
			continue
		}
		if m.Court == court {
			return &state.CourtOccupancy{MatchID: m.ID}
		}
	}
	if bracket != nil {
		for rIdx := range bracket.Rounds {
			for mIdx := range bracket.Rounds[rIdx] {
				bm := &bracket.Rounds[rIdx][mIdx]
				if bm.ID == skipMatchID || bm.Status != state.MatchStatusRunning {
					continue
				}
				if bm.Court == court {
					return &state.CourtOccupancy{MatchID: bm.ID}
				}
			}
		}
		if bm := bracket.ThirdPlaceMatch; bm != nil && bm.ID != skipMatchID && bm.Status == state.MatchStatusRunning && bm.Court == court {
			return &state.CourtOccupancy{MatchID: bm.ID}
		}
	}
	return nil
}

// resolvePlayerIDs resolves sideA/sideB (display names) against the
// competition's roster, returning "" for either side with no participant
// match (no name fallback: checkSimultaneousMatchTx's pool-vs-pool
// comparison is id-only by operator ruling bc-pnum, since a name silently
// substituted for a missing id could never legitimately equal a real
// SideAID/SideBID anyway).
func resolvePlayerIDs(h state.StoreTx, compID, sideA, sideB string) (rawIDA, rawIDB string) {
	comp, err := h.LoadCompetition(compID)
	if err != nil || comp == nil {
		return "", ""
	}
	// Engi forces the zekken layout; make the effective flag explicit (Finding 10).
	participants, err := h.LoadParticipants(compID, comp.EffectiveWithZekkenName())
	if err != nil {
		return "", ""
	}
	pool := combinedPlayerPool(comp.Players, participants)
	return lookupPlayerID(pool, sideA), lookupPlayerID(pool, sideB)
}

// clientWriteStamp is the caller's server-relative write stamp, or 0 when the
// caller has none to give. Variadic because the ONE caller that must always
// stamp is the /decision HTTP handler: the engine-internal pass-through and the
// suite's decision tests have no client clock, and a required parameter would
// have them all pass a meaningless 0. A stamped decision competes on timestamps
// like a score write instead of taking ApplyByTimestamp's unstamped bypass.
func clientWriteStamp(stamp []int64) int64 {
	if len(stamp) == 0 {
		return 0
	}
	return stamp[0]
}

// RecordDecisionTx auto-fills the scoreline from decision/decisionBy/encho
// and persists the result via RecordMatchResultWithIneligibilityTx. The
// canonical SideA=Aka / SideB=Shiro mapping (CLAUDE.md) is used to
// translate decisionBy → which side loses/forfeits: the winner gets the
// maru default-win fill (○○ regulation, ○ encho); the loser keeps any
// points it had already struck (FIK Art. 32, via preserveLoserScore).
//
// When the match already has a kiken/fusenpai decision recorded (the
// "undo" path) the write is never refused for what the competitors have
// done since: recording the withdrawal on the other side applies with no
// confirm and changes no other match (operator ruling 2026-09-27, "do not
// cascade"). On a successful overwrite where the prior loser is no longer
// the new loser, the prior loser's CompetitorStatus is restored to
// Eligible: true and surfaced as the returned status so the handler can
// broadcast the change.
//
// Runs the sides lookup, the T105 concurrent-kiken check, the match write,
// and the prior-loser eligibility restore on undo, ALL through the supplied
// tx, so the whole sequence commits under ONE per-comp lock acquire (T156).
//
// This is the canonical body: RecordDecision (eligibility.go) is a thin
// WithTransaction shim over this function (bc-twin, mirroring the
// RecordMatchResultWithIneligibility / RecordMatchResultWithIneligibilityTx
// pair in scoring.go / scoring_tx.go). Call this directly when already
// inside a WithTransaction closure (e.g. the decision HTTP handler); call
// RecordDecision otherwise.
//
// T090, T156, contracts/match-decisions.md §POST /decision, bc-twin.
//
// The underlying write applies the bc-kcdg downstream-knockout-correction
// guard with an EMPTY ForceOptions here; RecordDecisionTxWithOptions is the
// twin that carries the operator's bc-kcdg answer and surfaces Reopened.
func (e *Engine) RecordDecisionTx(tx state.StoreTx, compID, matchID, decision, decisionBy, decisionReason string, encho *state.EnchoMetadata, modifiedAt ...int64) (*state.MatchResult, *domain.CompetitorStatus, error) {
	return e.recordDecisionTx(tx, compID, matchID, decision, decisionBy, decisionReason, encho, ForceOptions{}, clientWriteStamp(modifiedAt))
}

// RecordDecisionTxWithOptions is RecordDecisionTx's bc-kcdg-aware twin
// (bc-cse finding 5). `kcdgOpts` is the authorization for
// the bc-kcdg downstream-knockout-correction guard the underlying bracket
// write applies, and its Reopened field, when non-nil, is populated with
// the ids of every bracket match the write forced open -- the same contract
// RecordMatchResultWithIneligibility(Tx) already
// gives its callers, so this decision entry point no longer silently drops
// the list and leaves the caller unable to broadcast match_updated for the
// reopened matches. A caller with no bc-kcdg answer to give calls
// RecordDecisionTx, which passes an empty ForceOptions.
func (e *Engine) RecordDecisionTxWithOptions(tx state.StoreTx, compID, matchID, decision, decisionBy, decisionReason string, encho *state.EnchoMetadata, kcdgOpts ForceOptions, modifiedAt ...int64) (*state.MatchResult, *domain.CompetitorStatus, error) {
	return e.recordDecisionTx(tx, compID, matchID, decision, decisionBy, decisionReason, encho, kcdgOpts, clientWriteStamp(modifiedAt))
}

// recordDecisionTx is the canonical body RecordDecisionTx and
// RecordDecisionTxWithOptions both delegate to, so the two never drift
// (bc-cse finding 5, mirroring bc-twin's own reasoning for keeping one write
// body per concern). kcdgOpts is the bc-kcdg ForceOptions threaded to the
// underlying RecordMatchResultWithIneligibilityTx call; modifiedAtStamp is
// the resolved clientWriteStamp value (a plain int64, since a private
// function need not preserve the exported variadic ergonomics its two
// public callers offer for their own source compatibility).
func (e *Engine) recordDecisionTx(tx state.StoreTx, compID, matchID, decision, decisionBy, decisionReason string, encho *state.EnchoMetadata, kcdgOpts ForceOptions, modifiedAtStamp int64) (*state.MatchResult, *domain.CompetitorStatus, error) {
	if decisionBy != "shiro" && decisionBy != "aka" {
		return nil, nil, validationErrorf("decisionBy must be 'shiro' or 'aka', got %q", decisionBy)
	}
	// Look up the prior result FIRST (ahead of the T105 concurrent
	// check below, which needs it): for a pool match this already carries
	// the generation-time SideAID/SideBID (stamped once at draw time,
	// present even before the match is ever scored, mirrors pools.go), which
	// is the identity data every id-based resolution below needs -- the
	// concurrent-kiken check, the eligibility write, and the undo-path
	// restore. Since bc-brid a bracket match's own row carries the SAME ids
	// once stamped (lookupExistingResult's bracket branch projects them via
	// bracketMatchAsResult), so this id-based resolution now applies to a
	// stamped bracket match too; only an UNSTAMPED row (a bye, an unresolved
	// feeder, or an unrepaired legacy row) still has every id below come
	// back "", falling through to each consumer's documented name-only
	// fallback.
	prior, inPool, err := e.lookupExistingResultIn(tx, compID, matchID)
	if err != nil {
		return nil, nil, err
	}
	sideA, sideB := prior.SideA, prior.SideB
	sideAID, sideBID := prior.SideAID, prior.SideBID
	// The colour a decision names is whoever holds it now: a writer that saw
	// other competitors in this match (a draw swap since) is refused, like a
	// score write that names the old pairing.
	if kcdgOpts.Seen.Differ(sideAID, sideBID) {
		return nil, nil, ErrMatchSideMismatch
	}

	// The decision's write is built FIRST, from prior alone, so it can be
	// judged by the merge before anything else judges it (below).
	// A kachinuki encounter carries no match-level overtime, so it is dropped
	// before the circles are counted: the chokepoint that strips it runs later.
	comp, err := tx.LoadCompetition(compID)
	if err != nil {
		return nil, nil, fmt.Errorf("recordDecisionTx: load competition %s: %w", compID, err)
	}
	comp.ClearKachinukiEncounterEncho(matchID, &encho)
	result := buildDecisionResult(prior, matchID, decision, decisionBy, decisionReason, encho, modifiedAtStamp)
	// A resend of a decision the score event log already holds (its writeId,
	// bc-evts F1) is answered as recorded before anything judges it.
	result.WriteID, result.Basis, result.WriteSession = kcdgOpts.WriteID, kcdgOpts.Basis, kcdgOpts.Session
	result.CourtStanding = kcdgOpts.CourtStanding
	if kcdgOpts.ReopenReason != "" && prior.CorrectionReason == "" {
		result.CorrectionReason = kcdgOpts.ReopenReason
	}
	if logged, err := e.answerLoggedWrite(tx, compID, matchID, result); err != nil || logged {
		if err != nil {
			return nil, nil, err
		}
		// The decision that last moved a kachinuki match out of
		// scheduled, sent again, is told what its first answer said
		// (stage 6 review 11, item 6).
		if result.LineupWarning, err = e.resentStartWarning(tx, comp, matchID, kcdgOpts.WriteID, modifiedAtStamp, DoorDecision); err != nil {
			return nil, nil, err
		}
		return result, nil, nil
	}

	// A stale decision (an offline replay older than the stored match) is
	// superseded before anything judges it: the write below would hold it by
	// this same rule (the merge, mergeMatchWrite), so the refusals that follow
	// (already barred, a running later match) would only
	// misreport it as something to resolve and send again, when a newer
	// change is already stored. It is kept in the match's history (bc-mrgc).
	// The probes judge the write as the real one will: the branch it lands
	// on and the score log it replays onto.
	probeCtx := mergeCtx{comp: comp, knockout: !inPool, lines: e.snapshotScoreLog(tx, compID, matchID, result, matchWriteForward)}
	if decisionHeldByMerge(comp, prior, result, matchID, probeCtx) {
		// Kept in the history and in the log: a decision older than the
		// stored result still closes the match for what is stamped after it.
		e.recordSupersededWriteHistory(tx, compID, matchID, result)
		return nil, nil, supersededBy(result)
	}

	// An exact replay of the decision already recorded (the same decision,
	// side and stamp: a queued write whose first send landed but whose answer
	// was lost) is that same write landing again, so it answers as recorded,
	// before any refusal below (the running-match refusal would otherwise
	// refuse the replay of a withdrawal whose competitor has a later match
	// under way, and the client would report a recorded result as refused). It changes
	// nothing; its history entry says so (bc-mrgc phase 3).
	if exactDecisionReplay(prior, decision, decisionBy, modifiedAtStamp) {
		probe := *result
		result.Merge = mergeMatchWrite(prior, &probe, matchWriteForward, probeCtx)
		e.recordWriteHistory(tx, compID, matchID, result)
		// The replay makes no write, so nothing echoes Court/ScheduledAt onto
		// prior the way a fresh decision's applyPoolWrite/applyBracketMatchResult
		// pass echoes them onto its own result (bc-cse finding 5): a pool
		// match's prior already carries them, a direct copy of the stored
		// row, but a bracket match's prior came through bracketMatchAsResult,
		// which deliberately omits them. Fill them in here, directly from
		// the bracket, when still empty.
		if prior.Court == "" || prior.ScheduledAt == "" {
			if bracket, berr := tx.LoadBracket(compID); berr == nil {
				if court, scheduledAt, ok := bracketMatchCourtAndSchedule(bracket, matchID); ok {
					if prior.Court == "" {
						prior.Court = court
					}
					if prior.ScheduledAt == "" {
						prior.ScheduledAt = scheduledAt
					}
				}
			}
		}
		// The decision that last moved a kachinuki match out of
		// scheduled, sent again, is told what its first answer said
		// (stage 6 review 11, item 6).
		warning, werr := e.resentStartWarning(tx, comp, matchID, kcdgOpts.WriteID, modifiedAtStamp, DoorDecision)
		if werr != nil {
			return nil, nil, werr
		}
		prior.LineupWarning = warning
		return prior, nil, nil
	}

	// T105/CHK047: reject concurrent kiken, if the intended loser is
	// already ineligible from a *different* match, two operators are
	// trying to kiken the same player simultaneously. Return 409 so the
	// second operator sees the conflict before any write happens. A
	// fusenpai against such a loser is not refused: it is the default loss
	// that closes their remaining match (bc-kfup; alreadyBarredRefusal owns
	// which decision is refused).
	//
	// Only kiken and fusenpai actually mark the loser ineligible; for
	// fusensho/daihyosen this check would surface a misleading
	// "already_ineligible" 409, the StartMatch eligibility gate is the
	// right place to reject those cases.
	//
	// loserID is resolved from the match's OWN side ids (never a name-based
	// roster scan): the shiro/aka choice already tells us definitively
	// WHICH side is withdrawing, so there is no ambiguity left to resolve --
	// unlike a name-only lookup, which would pick the first roster namesake
	// regardless of which one is actually in this match (bc-idfx repro:
	// roster Tanaka@DojoB registered before Tanaka@DojoA; Tanaka@DojoA
	// withdraws here, but a name-only check would inspect Tanaka@DojoB's
	// status instead).
	loserName := sideB
	loserID := sideBID
	if decisionBy == "aka" {
		loserName = sideA
		loserID = sideAID
	}
	if domain.IsWithdrawalDecisionStr(decision) {
		if cerr := e.checkConcurrentIneligibility(tx, compID, matchID, decision, loserID, loserName); cerr != nil {
			return nil, nil, cerr
		}
	}
	// bc-rfsw: a decision reaching a later match already being fought is
	// refused outright (terminal, not confirmable).
	// A decision that is a RIVAL displacing the stored result is not refused
	// here: the result lock holds it when the next match is under way
	// (applyBracketResultIn), kept in the history, where this 409 lost it.
	if !displacesUnseenResult(decisionProbeMerge(comp, prior, result, matchID, probeCtx)) {
		if err := refuseDecisionReachingRunningMatch(tx, compID, matchID, decisionBy, prior); err != nil {
			return nil, nil, err
		}
	}
	// kcdgOpts is the caller's own bc-kcdg authorization (confirming the
	// clearing of an already-played later match). RecordDecisionTx passes an
	// EMPTY ForceOptions; only RecordDecisionTxWithOptions callers, which have
	// the operator's actual answer, can set it, and they read back the
	// reopened ids via kcdgOpts.Reopened.
	status, err := e.RecordMatchResultWithIneligibilityTx(tx, compID, matchID, result, kcdgOpts)
	if err != nil {
		return nil, nil, err
	}
	// Undo: the write above already restored whoever the withdrawal it
	// replaced had barred (restoreIfWithdrawalRemoved, called by
	// RecordMatchResultWithIneligibilityTx for every door), keeping the new
	// withdrawer, and returned the restored status in priority. A second
	// restore here read that RESTORED status as the current loser and freed
	// the new withdrawer, so there is none: the rule has one owner.
	return result, status, nil
}

// decisionChangedGroups is what a decision write changes (bc-mrgc): its
// verdict, the scoreline its default-win circles are written into, and the
// overtime those circles are counted for. Never the bouts: the encounter
// keeps its prior bouts (preserveLoserScore), and the default-win padding
// names its own rows (noteServerBoutChanges).
func decisionChangedGroups() []string {
	return []string{state.GroupResult, state.GroupPoints, state.GroupEncho}
}

// buildDecisionResult is the write a decision makes, built from the stored
// match alone. The winner gets the maru default-win fill; the withdrawing
// side keeps whatever it had struck and the encounter keeps its prior
// sub-bouts (FIK Art. 32, preserveLoserScore).
// matchAsOf is the match the score log held at a decision's stamp: what was
// stamped before it and nothing after. A decision keeps the loser's struck
// points (FIK Art. 32) and the bouts already fought, and that is what it
// stood on when it was made: a tap stamped after it is turned away by the
// closed-match rule, so its mark must not ride in on the decision's own
// scoreline just because the tap reached the server first. A match with no
// log yet is read as its migration baseline reads it, group by group at the
// stamps it holds. An unstamped decision is ordered after everything, so it
// stands on the match as stored.
func buildDecisionResult(prior *state.MatchResult, matchID, decision, decisionBy, decisionReason string, encho *state.EnchoMetadata, modifiedAtStamp int64) *state.MatchResult {
	winIppons := domain.DefaultWinIppons(encho.On())
	result := &state.MatchResult{
		ID:             matchID,
		SideA:          prior.SideA,
		SideB:          prior.SideB,
		SideAID:        prior.SideAID,
		SideBID:        prior.SideBID,
		Decision:       decision,
		DecisionBy:     decisionBy,
		DecisionReason: decisionReason,
		Encho:          encho,
		Status:         state.MatchStatusCompleted,
		ModifiedAt:     modifiedAtStamp,
		Changed:        decisionChangedGroups(),
		WriteDoor:      DoorDecision,
	}
	// shiro=SideB (White, left), aka=SideA (Red, right). The surviving side
	// gets the ○ default-win fill and becomes Winner. WinnerSide/WinnerID are
	// set DIRECTLY from decisionBy/the side's own id -- never inferred from
	// name or scoreline comparison -- so a same-name pairing (two "Tanaka
	// Kenji" from different dojos) is attributed by SIDE, not by a name or
	// ippon-count heuristic that goes ambiguous the instant both sides share
	// a display name (repro: Tokyo vs Osaka, 1-1 into encho, Tokyo withdraws;
	// the winner's default-win maru and the loser's one preserved struck
	// point tie the inferred ippon counts, so the old name/scoreline
	// inference credited Tokyo, the WITHDRAWER, with the win).
	if decisionBy == "shiro" {
		result.IpponsA = winIppons
		result.Winner = prior.SideA
		result.WinnerSide = "A"
		result.WinnerID = prior.SideAID
	} else {
		result.IpponsB = winIppons
		result.Winner = prior.SideB
		result.WinnerSide = "B"
		result.WinnerID = prior.SideBID
	}
	preserveLoserScore(result, prior, decisionBy)
	return result
}

// decisionHeldByMerge asks the merge owner, on a copy, whether every change
// the decision makes would be held, and leaves that report on result for
// the history entry when it would. It is the merge's own rule, not a second
// statement of it: the write itself is judged by the same mergeMatchWrite.
func decisionHeldByMerge(comp *state.Competition, prior, result *state.MatchResult, matchID string, mc mergeCtx) bool {
	rep := decisionProbeMerge(comp, prior, result, matchID, mc)
	if rep == nil || !rep.Superseded() {
		return false
	}
	result.Merge = rep
	return true
}

// decisionProbeMerge asks the merge how the decision would land, on a copy,
// judged as the real write will be: shaped as it is (the default-win bout
// padding is part of what the decision writes), so a decision older than the
// stored result is answered superseded only when it changes nothing. nil when
// the write cannot be shaped.
func decisionProbeMerge(comp *state.Competition, prior, result *state.MatchResult, matchID string, mc mergeCtx) *state.MergeReport {
	probe := *result
	probe.SubResults = state.CloneSubResults(result.SubResults)
	probe.Changed = slices.Clone(result.Changed)
	if err := shapeScoreWrite(comp, prior, &probe, matchID, mc.lines); err != nil {
		return nil
	}
	return mergeMatchWrite(prior, &probe, matchWriteForward, mc)
}

// exactDecisionReplay reports a decision write the stored match already
// holds exactly: finished with this decision against this side, its result
// group stamped with this write's own stamp. Only a stamped write can be one.
func exactDecisionReplay(prior *state.MatchResult, decision, decisionBy string, stamp int64) bool {
	return stamp > 0 &&
		prior.Status == state.MatchStatusCompleted &&
		prior.Decision == decision &&
		prior.DecisionBy == decisionBy &&
		prior.GroupStamp(state.GroupResult) == stamp
}

// shapeScoreWrite makes the server's own changes to a score write before the
// pool or bracket write merges it: the representative bout's winner, the
// kachinuki bout-log merge, the default-win bout padding, and the bout groups
// those changes add to a write that named its groups. One function, shared by
// RecordMatchResultWithIneligibilityTx and the exact-replay probe
// (exactScoreReplayProbe), so the probe reads a write exactly as it would land
// (bc-xrpl). prior is the stored match (never nil here); matchID the match's id.
func shapeScoreWrite(comp *state.Competition, prior, result *state.MatchResult, matchID string, lines []state.ScoreLogLine) error {
	deriveDaihyosenWinner(result)

	// The bout rows as the writer sent them, before the server's own changes
	// below (the kachinuki merge, the default-win padding). A writer that
	// named its groups did not name those: noteServerBoutChanges adds them,
	// or the merge would put the stored rows back over them.
	writerSubs := state.CloneSubResults(result.SubResults)

	// Kachinuki bout logs merge BY POSITION rather than replace wholesale
	// (ACID: a client whose local log is behind the server must never
	// destroy server-appended bouts). Applied here at the entry point,
	// BEFORE the pool/bracket write primitives, so the rollback path in
	// RecordMatchResultWithIneligibilityTx (which replays `prior` through those primitives) still
	// restores the pre-write state exactly. A merge-time rejection (e.g. a
	// kachinuki-exhaustion write ending on a tied bout, mp-gmcg review R2)
	// returns BEFORE any write primitive, so nothing is persisted.
	if merr := applyKachinukiMerge(comp, prior, result); merr != nil {
		return merr
	}

	// Default-win bout padding (bc-tmfn follow-up): a non-kachinuki team
	// match a default-win ruling (any kiken, fusenpai, or fusensho:
	// domain.IsDefaultWinDecisionStr) closes before every numbered bout has
	// a result of its own -- most commonly a kiken declared before the
	// match's first bout was ever scored -- gets an empty SubMatchResult row
	// (Position only) for every missing position 1..TeamSize, via
	// state.NeedsDefaultWinBoutPadding / state.PadDefaultWinBoutPositions, the
	// SAME predicate and function the legacy-load repair uses
	// (state.EnsureLegacyUpgraded). Without a row for every position,
	// state.DefaultWinCreditSide's readers (TeamResultFrom,
	// accrueTeamSubResults, the Excel export) have nothing to range over for
	// the positions nobody fought and silently credit them zero.
	//
	// Gated on PRIOR's sides and unreadable flag, never result's: a client
	// score payload commonly omits SideA/SideB and relies on reconcileSides
	// (inside applyPoolWrite/applyBracketResultIn, called later via
	// writeToPoolOrBracket) to backfill them from the stored row -- reading
	// result.SideA/SideB here would skip padding on exactly that common case
	// (a bare kiken payload). Likewise a stored SubResults cell that failed
	// to parse must never be padded over: NeedsDefaultWinBoutPadding's
	// subResultsUnreadable check keeps this branch from turning an empty
	// result.SubResults into a non-empty padded one, which would defeat
	// applyPoolWrite's own raw-bytes preservation (it only keeps
	// SubResultsRaw when the incoming SubResults is still empty) and destroy
	// the only copy of the corrupt cell. prior is guaranteed non-nil here:
	// the caller's lookupExistingResult error already returned on a miss.
	//
	// The decision tested is result's own, OR -- covering a CORRECTION that
	// KEEPS a stored withdrawal ruling -- prior's: such a write's own
	// Decision is either empty (a score sheet states no decision) or an
	// explicit "hikiwake" (KeepsWithdrawalRuling's own two accepted shapes),
	// and applyPoolWrite/applyBracketResultIn only reinstate the stored
	// decision AFTER this point (preserveWithdrawalRuling), so testing
	// result.Decision alone would miss it here -- and nothing downstream
	// pads again once this function returns. A correction can legitimately
	// send fewer SubResults rows than TeamSize (e.g. a bout-level edit that
	// only touches the rows it corrects), so this is the one place that
	// still needs to catch it up.
	//
	// Excluded: a bye (either side empty -- a bye never carries a
	// default-win decision in practice, but the padding shape assumes two
	// real teams either way) and a pool daihyosen/tiebreaker row
	// (IsPoolDaihyosenMatchID / IsTiebreakerMatchID), which is scored as a
	// single individual representative bout, never the team's own numbered
	// positions. Both checked inside NeedsDefaultWinBoutPadding.
	if comp != nil && comp.TeamSize >= 2 && !comp.IsKachinuki() {
		// KeepsWithdrawalRuling is checked UNCONDITIONALLY, not only when
		// result.Decision == "": it is also true for an explicit incoming
		// "hikiwake" over a stored default win (its own definition allows
		// incoming.Decision to be "" OR "hikiwake"), and that write must
		// still pad, since preserveWithdrawalRuling reinstates prior.Decision
		// downstream regardless of which of the two the correction sent.
		padDecision := result.Decision
		// A finish that names no correction is a rival of the ruling, not a
		// correction of it (rivalResult): it either loses to the ruling or
		// displaces it, so it keeps nothing and pads nothing of its own.
		if KeepsWithdrawalRuling(prior.Status, prior.Decision, result) && !writesAsRival(result, prior, lines, comp, !IsPoolMatchID(matchID)) {
			padDecision = prior.Decision
		}
		if state.NeedsDefaultWinBoutPadding(result.Status, padDecision, prior.SideA, prior.SideB, matchID,
			result.SubResults, prior.SubResultsUnreadable, comp.TeamSize) {
			result.SubResults = state.PadDefaultWinBoutPositions(result.SubResults, comp.TeamSize)
		}
	}
	noteServerBoutChanges(result, writerSubs, prior.SubResults, comp.IsKachinuki())
	return nil
}

// ExactScoreReplay reports whether incoming is a completing score write the
// stored match has already recorded: the score counterpart of
// exactDecisionReplay (bc-xrpl). A Finish whose first send landed but whose
// answer was lost (the page went away, the connection dropped, the fetch
// timed out) is sent again by the offline queue with the stamp it was sent
// with; that resend is the same write, so it answers as recorded, with no
// correction reason asked and nothing written. Exact means: both the stored
// match and the write are completed, the write is stamped, its stamp is the
// stored result group's, and, with the write shaped as the write path shapes
// it (shapeScoreWrite and the side and id backfill; engiFinishProbe for an
// engi write), the merge owner (mergeMatchWrite) would land its verdict and
// every group it lands equals the stored value, as sent and as landed. A
// group the merge would hold because its stored stamp is newer (a later
// point from another board, turned away if stamped after it) lands nothing and is not compared. A
// same-stamp write that differs where it would land is a correction and
// still needs its reason. comp names a kachinuki or engi competition (nil
// for neither); nilSubsClear is the branch's (true for a pool match, false
// for a knockout one, see mergeCtx).
func ExactScoreReplay(stored, incoming *state.MatchResult, comp *state.Competition, nilSubsClear bool, lines []state.ScoreLogLine) bool {
	_, ok := exactScoreReplayProbe(stored, incoming, comp, nilSubsClear, lines)
	return ok
}

// mayBeExactScoreReplay is the probe's cheap precondition: a stamped finish
// over a finished match, stamped exactly as the stored result. Only a write
// that passes it costs the probe its read of the score log.
func mayBeExactScoreReplay(stored, incoming *state.MatchResult) bool {
	return stored != nil && incoming != nil && incoming.ModifiedAt > 0 &&
		incoming.Status == state.MatchStatusCompleted &&
		stored.Status == state.MatchStatusCompleted &&
		incoming.ModifiedAt == stored.GroupStamp(state.GroupResult)
}

// probeCopy is a write the merge may be run over without changing the
// original: every slice and map the merge touches is copied, keeping nil apart
// from empty (a nil list is a writer with nothing to say, an empty one says
// zero).
func probeCopy(incoming *state.MatchResult) state.MatchResult {
	probe := *incoming
	if incoming.IpponsA != nil {
		probe.IpponsA = append(make([]string, 0, len(incoming.IpponsA)), incoming.IpponsA...)
	}
	if incoming.IpponsB != nil {
		probe.IpponsB = append(make([]string, 0, len(incoming.IpponsB)), incoming.IpponsB...)
	}
	probe.SubResults = state.CloneSubResults(incoming.SubResults)
	probe.GroupStamps = state.CloneGroupStamps(incoming.GroupStamps)
	probe.Changed = slices.Clone(incoming.Changed)
	return probe
}

// writeHeldWhole reports whether the merge owner would hold every change of a
// shaped write over the stored match, so it lands nothing and is answered
// superseded. A refusal that judges what the write would put on the match
// (refuseDrawnLeagueTiebreak, refuseOverRecordedLots) must not turn such a
// write away: a stale resend is kept in the match's history, not misreported
// as a refusal. nilSubsClear is the branch's, as in mergeCtx. The write is not
// changed.
func writeHeldWhole(stored, incoming *state.MatchResult, comp *state.Competition, nilSubsClear bool, lines []state.ScoreLogLine) bool {
	if stored == nil {
		return false
	}
	probe := probeCopy(incoming)
	return mergeMatchWrite(stored, &probe, matchWriteForward, mergeCtx{comp: comp, knockout: !nilSubsClear, nilSubsClear: nilSubsClear, lines: lines}).Superseded()
}

// exactScoreReplayProbe is ExactScoreReplay's judgement, handing back the
// write as the merge would land it (a copy: incoming is not changed), its
// MergeReport on probe.Merge, which the replay's history entry records.
func exactScoreReplayProbe(stored, incoming *state.MatchResult, comp *state.Competition, nilSubsClear bool, lines []state.ScoreLogLine) (*state.MatchResult, bool) {
	if !mayBeExactScoreReplay(stored, incoming) {
		return nil, false
	}
	probe := probeCopy(incoming)
	if probe.CorrectionReason == "" {
		probe.CorrectionReason = stored.CorrectionReason
	}
	if comp != nil && comp.Engi {
		// An engi finish lands as the write the engi recorder builds on the
		// stored match from the flags (engiFinishHeld merges this probe).
		probe = engiFinishProbe(stored, &probe)
	} else {
		if applyHansokuIppons(&probe) != nil {
			return nil, false
		}
		if shapeScoreWrite(comp, stored, &probe, stored.ID, lines) != nil {
			return nil, false
		}
		if reconcileSides(&probe, storedSides{A: stored.SideA, B: stored.SideB, AID: stored.SideAID, BID: stored.SideBID}) {
			return nil, false
		}
		if backfillMatchIdentity(&probe, stored, matchWriteForward) != nil {
			return nil, false
		}
	}
	// A reasoned correction over a kept kiken or fusenpai lands with the
	// stored ruling inherited (applyPoolWrite and the bracket twin do this
	// after the merge), so the result group is compared as it would land: the
	// resend of one is the finish already recorded (bc-evts review round 13).
	preserveWithdrawalRuling(rulingOfMatch(stored), &probe, matchWriteForward)
	// The merge owner decides which groups of the write would land: a group
	// whose stored stamp is newer is held and lands nothing (a later point
	// from another board, or one stamped after the result), and every
	// whole-write rule applies as it would to the write. Exact means the
	// verdict lands, and every group that lands equals the stored value both
	// as the write sent it and as it would land.
	sent := probe
	sent.IpponsA, sent.IpponsB = slices.Clone(probe.IpponsA), slices.Clone(probe.IpponsB)
	sent.SubResults = state.CloneSubResults(probe.SubResults)
	rep := mergeMatchWrite(stored, &probe, matchWriteForward, mergeCtx{comp: comp, knockout: !nilSubsClear, nilSubsClear: nilSubsClear, lines: lines})
	if rep == nil || !slices.Contains(rep.Applied, state.GroupResult) || len(rep.Displaced) > 0 {
		return nil, false
	}
	for _, g := range rep.Applied {
		if !slices.Contains(rep.Unchanged, g) || state.GroupDiffers(stored, &sent, g) {
			return nil, false
		}
	}
	return &probe, true
}

// answerExactScoreReplay answers an exact resend of a recorded finish
// (ExactScoreReplay) as recorded: result becomes the stored match, exactly
// as a landed write leaves it, and nothing is written to the match file. Its
// history entry says the write arrived and changed nothing, as an exact
// decision replay's does (a group changed since it was made is listed as
// held, as the merge holds it). It runs before anything else judges the write, as
// the decision replay runs before the decision's refusals: a downstream or
// eligibility refusal would only misreport a result already recorded as one
// to resolve and send again. false, with result untouched, for any other
// write.
func (e *Engine) answerExactScoreReplay(tx state.StoreTx, compID, matchID string, result *state.MatchResult, comp *state.Competition, noHistory bool) (bool, error) {
	if result.Status != state.MatchStatusCompleted || result.ModifiedAt <= 0 {
		return false, nil
	}
	prior, inPool, err := e.lookupExistingResultIn(tx, compID, matchID)
	if err != nil {
		return false, err
	}
	if !mayBeExactScoreReplay(prior, result) {
		return false, nil
	}
	// The probe replays the match's own log, as the write would (bc-evts
	// review round 11: it replayed onto the stored match alone).
	lines := e.snapshotScoreLog(tx, compID, matchID, result, matchWriteForward)
	probe, ok := exactScoreReplayProbe(prior, result, comp, inPool, lines)
	if !ok {
		return false, nil
	}
	// The probe's merge is the history entry's: what of the resend would
	// land (echoes) and what would be held (groups changed since).
	result.Merge = probe.Merge
	if !noHistory {
		e.recordWriteHistory(tx, compID, matchID, result)
	}
	answerAsStored(tx, compID, matchID, prior, inPool, result)
	return true, nil
}

// answerAsStored makes result the stored match prior, for a write answered as
// recorded with nothing written (an exact resend, a logged writeId). A bracket
// match's prior came through bracketMatchAsResult, which omits the court and
// the schedule a landed write echoes (the decision replay's fill, bc-cse
// finding 5).
func answerAsStored(tx state.StoreTx, compID, matchID string, prior *state.MatchResult, inPool bool, result *state.MatchResult) {
	if !inPool && (prior.Court == "" || prior.ScheduledAt == "") {
		if bracket, berr := tx.LoadBracket(compID); berr == nil {
			if court, scheduledAt, found := bracketMatchCourtAndSchedule(bracket, matchID); found {
				if prior.Court == "" {
					prior.Court = court
				}
				if prior.ScheduledAt == "" {
					prior.ScheduledAt = scheduledAt
				}
			}
		}
	}
	*result = *prior
	result.ClearRequestFields()
}

// refuseDecisionReachingRunningMatch is the decision path's early answer to
// the running-downstream rule the bracket write enforces anyway
// (guardDownstreamKnockoutCorrection): a decision on a knockout ROUND match
// whose winner (the side decisionBy does not name, exactly as
// recordDecisionTx assigns it) differs from the one already propagated, while
// a later match it fed is being fought, is a *DownstreamKnockoutRunningError.
// Asked before the write so no confirm precedes a write that
// would be refused (operator decision 2026-09-27). It asks the score door's
// own rules (propagatedWinnerOf, winnerDiffers, downstreamCorrectionRefusal
// with force, so only the running half applies) rather than a copy of them.
// A stale decision never reaches it: recordDecisionTx answers one superseded
// before any of its refusals.
func refuseDecisionReachingRunningMatch(tx state.StoreTx, compID, matchID, decisionBy string, prior *state.MatchResult) error {
	if IsPoolMatchID(matchID) {
		return nil
	}
	bracket, err := tx.LoadBracket(compID)
	if err != nil {
		return err
	}
	if bracket == nil {
		return nil
	}
	for rIdx := range bracket.Rounds {
		for mIdx := range bracket.Rounds[rIdx] {
			bm := &bracket.Rounds[rIdx][mIdx]
			if bm.ID != matchID {
				continue
			}
			winner, winnerID := prior.SideB, prior.SideBID
			if decisionBy == "shiro" {
				winner, winnerID = prior.SideA, prior.SideAID
			}
			priorName, priorID := propagatedWinnerOf(bracket, rIdx, mIdx, bm)
			if !winnerDiffers(winner, winnerID, priorName, priorID) {
				return nil
			}
			return downstreamCorrectionRefusal(bracket, rIdx, mIdx, bm, true)
		}
	}
	return nil
}

// restoreEligibilityRecordedByMatch restores eligibility for every
// competitor-status ENTRY this exact match wrote (st.MatchID == matchID,
// st.Eligible == false) except keepPlayerID, the player the current write
// has just (re)confirmed ineligible for this match ("" when it confirmed
// nobody). It returns the last status it restored, or nil when it restored
// none. Its one caller is restoreIfWithdrawalRemoved, which every door that
// replaces a recorded withdrawal goes through: a withdrawal moved to the
// other side or replaced by another outcome, on /decision, /score and
// bulk-score alike, and a reopen that clears it.
//
// Restoring by the record's own MatchID -- not by re-deriving identity from
// the match's side names/ids the way an earlier version did -- is exact for
// every shape the write can take, including a same-name pairing:
// recordIneligibilityFromDecision already resolved and wrote this exact
// entry once, correctly, at kiken/fusenpai time (or refused to, for a row it
// could not resolve), so there is nothing left here to re-derive or guess.
// It also closes a starvation bug the old name/id-comparison version had:
// for a same-name pairing, the old ambiguity skip fired on every rescore of
// that match, so the prior loser stayed permanently ineligible --
// ReinstateCompetitor refuses unless Reinstateable, and neither
// kiken-voluntary nor fusenpai ever are.
//
// Every kind of withdrawal is restored, kiken-voluntary included, even
// though FIK Art. 31 bars a voluntary withdrawer from following shiai: a
// withdrawal the operator replaces or removes was a wrong entry, and a
// withdrawal that never happened bars nobody (operator ruling 2026-09-24:
// "Everything should be able to be fixed, in case of a wrong entry").
//
// PR #416 finding 2: players are visited in sorted playerID order so the
// returned status is deterministic rather than depending on Go's randomized
// map iteration order once more than one stale entry is restored in one
// call. The RESTORED player's status is what the caller returns because it
// is what the operator's UI most needs surfaced: a new loser's withdrawal is
// already conveyed by the returned MatchResult's own Decision/DecisionBy/
// Winner fields, while the restoration has no other channel.
//
// Best effort, like the eligibility write it undoes: a load or write error
// is logged and the entry skipped, never failing the score write that has
// already landed.
func (e *Engine) restoreEligibilityRecordedByMatch(tx state.StoreTx, compID, matchID, keepPlayerID string) *domain.CompetitorStatus {
	statuses, serr := tx.LoadCompetitorStatus(compID)
	if serr != nil {
		log.Printf("engine: restoreEligibilityRecordedByMatch compId=%s matchId=%s: LoadCompetitorStatus: %v", compID, matchID, serr)
		return nil
	}
	playerIDs := make([]string, 0, len(statuses))
	for playerID := range statuses {
		playerIDs = append(playerIDs, playerID)
	}
	sort.Strings(playerIDs)
	var last *domain.CompetitorStatus
	for _, playerID := range playerIDs {
		st := statuses[playerID]
		if st.MatchID != matchID || st.Eligible || playerID == keepPlayerID {
			continue
		}
		restored := restoredStatus(tx, compID, playerID, matchID)
		if werr := tx.SetCompetitorStatus(compID, restored); werr != nil {
			log.Printf("engine: restoreEligibilityRecordedByMatch compId=%s matchId=%s: restoring playerId=%s: %v", compID, matchID, playerID, werr)
			continue
		}
		last = &restored
	}
	return last
}

// restoredStatus is what the restore writes for a competitor whose bar
// matchID recorded, once that withdrawal is removed: eligible again, unless a
// fusenpai chained onto the bar (bc-kfup) is still on record, which then
// carries it (standingWithdrawalOf). The reopen asks it too
// (reopenTargetStatusTx), so it judges the bars the restore will leave.
func restoredStatus(tx state.StoreTx, compID, playerID, matchID string) domain.CompetitorStatus {
	if rebar, ok := standingWithdrawalOf(tx, compID, playerID, matchID); ok {
		return rebar
	}
	// A fresh minimal status, not the stale record with Eligible flipped:
	// Reason/Reinstateable describe why the player WAS ineligible, which no
	// longer applies once restored.
	return domain.CompetitorStatus{
		PlayerID:   playerID,
		Eligible:   true,
		MatchID:    matchID,
		RecordedAt: time.Now().UTC(),
	}
}

// standingWithdrawalOf finds a completed match OTHER than excludeMatchID that
// still records a fusenpai against playerID, and returns the status that
// fusenpai bars them with. One status is kept per competitor, and a fusenpai
// chained onto an earlier bar (bc-kfup, alreadyBarredRefusal) records none of
// its own, so when the match that DID record the bar is cleared, the bar moves
// to the fusenpai still on record instead of lapsing: the eligibility record
// follows the rulings on disk.
//
// Only a fusenpai, never a kiken: a second kiken is refused while a bar
// stands, so a kiken still on record beside the bar being cleared was lifted
// before that bar was recorded (the operator reinstated an injury withdrawal),
// and moving the bar onto it would undo the reinstatement. The one shape this
// cannot see is a fusenpai chained onto an injury bar that the operator
// reinstated afterwards: clearing a LATER withdrawal then moves the bar onto it.
//
// The loser is attributed by losingSide, pool and bracket alike (a bracket row through
// bracketMatchAsResult); a legacy row with neither a winner nor side ids
// cannot be attributed and is not counted. ok is false when there is none, or
// the matches cannot be read (logged; the caller then restores as before).
func standingWithdrawalOf(tx state.StoreTx, compID, playerID, excludeMatchID string) (domain.CompetitorStatus, bool) {
	barsPlayer := func(r *state.MatchResult) bool {
		if r.ID == excludeMatchID || r.Status != state.MatchStatusCompleted || r.Decision != string(domain.DecisionFusenpai) {
			return false
		}
		id, _, ok := losingSide(r)
		return ok && id == playerID
	}
	var found *state.MatchResult
	pool, err := tx.LoadPoolMatches(compID)
	if err != nil {
		log.Printf("engine: standingWithdrawalOf compId=%s playerId=%s: LoadPoolMatches: %v", compID, playerID, err)
		return domain.CompetitorStatus{}, false
	}
	for i := range pool {
		if barsPlayer(&pool[i]) {
			found = &pool[i]
			break
		}
	}
	if found == nil {
		bracket, err := tx.LoadBracket(compID)
		if err != nil {
			log.Printf("engine: standingWithdrawalOf compId=%s playerId=%s: LoadBracket: %v", compID, playerID, err)
			return domain.CompetitorStatus{}, false
		}
		if bracket != nil {
			found = firstBracketResult(bracket, barsPlayer)
		}
	}
	if found == nil {
		return domain.CompetitorStatus{}, false
	}
	return withdrawalStatus(playerID, found.Decision, found.ID), true
}

// firstBracketResult returns the first bracket match, round by round and then
// the 3rd-place match, whose result projection satisfies want, or nil.
func firstBracketResult(b *state.Bracket, want func(*state.MatchResult) bool) *state.MatchResult {
	for r := range b.Rounds {
		for i := range b.Rounds[r] {
			if res := bracketMatchAsResult(&b.Rounds[r][i]); want(res) {
				return res
			}
		}
	}
	if b.ThirdPlaceMatch != nil {
		if res := bracketMatchAsResult(b.ThirdPlaceMatch); want(res) {
			return res
		}
	}
	return nil
}
