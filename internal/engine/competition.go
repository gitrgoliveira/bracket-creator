package engine

import (
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// poolMatchesSettled reports whether a competition's pool-matches.csv rows
// (pool, league and Swiss matches alike) are all played: every match is
// completed, and a supplementary tie-break or representative bout also names
// a winner, since one decided without a winner (a hikiwake) leaves the tie it
// was played for unresolved. It is the first of the rules a league is
// completed by (PoolsSettledNow) and the one POST /complete asks of a
// competition with no knockout rounds to check. Vacuously true with no rows.
// lots is what a drawn representative bout is judged settled on
// (poolMatchSettled), read once by loadPoolLots.
func poolMatchesSettled(matches []state.MatchResult, lots poolLots) bool {
	for i := range matches {
		if !poolMatchSettled(&matches[i], lots) {
			return false
		}
	}
	return true
}

// PoolsVerdict is what PoolsSettledNow finds of a competition's pool rows.
type PoolsVerdict int

const (
	// PoolsSettled: every row is played and no place in a league's band is
	// left undecided.
	PoolsSettled PoolsVerdict = iota
	// PoolsMatchOpen: a match, or a supplementary bout, is still to be played
	// or was drawn and settles nothing (poolMatchesSettled).
	PoolsMatchOpen
	// PoolsTiebreakOwed: a league tie in the band has no tie-breaker yet
	// (pendingTieBreaks, the injectors' own rule; a team league's operator
	// runs it, an individual league's is injected).
	PoolsTiebreakOwed
	// PoolsChusenOwed: a tie-breaker left a league's tie in the band level
	// (dhCycleExists): a team's only the lots can decide, an individual's
	// another tie-breaker round or the lots, as the operator chooses.
	PoolsChusenOwed
	// PoolsBarredDrawOpen: every row is played except tie-breakers drawn because
	// both their sides are barred (drawnTiebreakOfBarredSides), which settle
	// nothing until the organiser fights one again or enters the lots for it
	// (barredDrawRuns), their choice. It is PoolsMatchOpen named apart, so a
	// refusal can name both ways on.
	PoolsBarredDrawOpen
)

// PoolsSettledNow is the ONE owner of "this competition's pool rows are
// finished", judged on everything a transaction holds now: its pool matches,
// the standings (with the ranks in force, poolRanksInForce) and, for a league,
// its pools and draw, all read through tx. A completion decided under the
// competition's lock asks this and not a scan that preceded it, since a
// correction landing in between can make a new tie, or change the tied group a
// chusen had to rank: the league's own completion (maybeAutoCompletePoolsRunning)
// and POST /complete both ask it. For a league it also requires every tie in
// the band (tieNeedsBreak) to hold its tie-breaker and no tie-breaker, of
// either kind, to have left one level without the lots (dhCycleExists): only
// 3rd can be shared, so a tie at 1st or 2nd (and at 3rd with joint 3rd places
// off) is never left to share its place. A tie-breaker drawn because both its
// sides are barred holds every format open as an unsettled row
// (PoolsBarredDrawOpen) until it is fought again or its lots are entered; a
// league names first a tie-breaker owed, then a circle owed lots beside it
// (chusenOwedBesideBarredDraws), so the answer says what is pending. A
// corrupt overrides.json comes back wrapping state.ErrCorruptOverrides.
func (e *Engine) PoolsSettledNow(tx state.StoreTx, compID string) (PoolsVerdict, error) {
	comp, err := tx.LoadCompetition(compID)
	if err != nil {
		return PoolsMatchOpen, err
	}
	matches, err := tx.LoadPoolMatches(compID)
	if err != nil {
		return PoolsMatchOpen, err
	}
	standings := sync.OnceValues(func() (map[string][]state.PlayerStanding, error) {
		return e.computeStandingsFrom(tx, compID)
	})
	lots, err := loadPoolLots(matches, standings, func() (map[string]domain.CompetitorStatus, error) {
		return tx.LoadCompetitorStatus(compID)
	})
	if err != nil {
		return PoolsMatchOpen, err
	}
	// A row left open only by a tie-breaker drawn because both its sides are
	// barred waits on the organiser, not on a match; a league asks first what else
	// is pending beside it, so the answer names that too.
	barredOpen := false
	if !poolMatchesSettled(matches, lots) {
		if !onlyBarredDrawsOpen(matches, lots) {
			return PoolsMatchOpen, nil
		}
		barredOpen = true
	}
	if comp == nil || comp.Format != state.CompFormatLeague {
		if barredOpen {
			return PoolsBarredDrawOpen, nil
		}
		return PoolsSettled, nil
	}
	pools, err := tx.LoadPools(compID)
	if err != nil {
		return PoolsMatchOpen, err
	}
	bracket, err := tx.LoadBracket(compID)
	if err != nil {
		return PoolsMatchOpen, err
	}
	st, err := standings()
	if err != nil {
		return PoolsMatchOpen, err
	}
	if tieBreakOwed(comp, pools, bracket, st, matches) {
		return PoolsTiebreakOwed, nil
	}
	// Asked per tied group of either kind, and failing closed: a team's
	// daihyosen round, or an individual's ippon-shobu round, that left a group
	// in the band level (a circle) holds the league open until the operator
	// runs another round (an individual's) or records the lots.
	band := newBreakBand(comp, pools, bracket)
	chusen := chusenMatches(comp, matches, lots.statuses)
	if barredOpen {
		// A circle owed beside the barred draw is named first; the barred draw's
		// own run, which dhCycleExists also counts, is the barred verdict's.
		if chusenOwedBesideBarredDraws(st, chusen, lots.statuses, band) {
			return PoolsChusenOwed, nil
		}
		return PoolsBarredDrawOpen, nil
	}
	if dhCycleExists(st, chusen, lots.statuses, band) {
		return PoolsChusenOwed, nil
	}
	return PoolsSettled, nil
}

// chusenOwedBesideBarredDraws reports whether a tied group in the band owes the
// lots (or, an individual's, another round) for a run that holds no side of a
// tie-breaker drawn because both its sides are barred (barredDrawnSides): a
// circle the bouts left level, pending beside the barred draw rather than
// because of it. Arguments as dhCycleExists.
func chusenOwedBesideBarredDraws(standings map[string][]state.PlayerStanding, allMatches []state.MatchResult, statuses map[string]domain.CompetitorStatus, band breakBand) bool {
	for poolName, poolStandings := range standings {
		for _, positions := range detectPoolTies(poolStandings) {
			group := standingsAt(poolStandings, positions)
			inBand := func(runPositions []int, members []state.PlayerStanding) bool {
				return band(poolName, runPositions, members)
			}
			owed, _ := chusenOfRuns(group, positions, allMatches, statuses, inBand)
			barred := barredDrawnSides(group, allMatches, statuses)
			for _, run := range owed {
				if !holdsDrawnSide(run.members, barred) {
					return true
				}
			}
		}
	}
	return false
}

// onlyBarredDrawsOpen reports whether every row poolMatchSettled leaves open is
// a tie-breaker drawn because both its sides are barred
// (drawnTiebreakOfBarredSides, judged on lots.statuses): the rows that wait for
// the organiser to fight one again or enter its lots, not for a match to be
// played. Asked only once some row is open.
func onlyBarredDrawsOpen(matches []state.MatchResult, lots poolLots) bool {
	for i := range matches {
		if rowAwaitsPlay(&matches[i], lots) {
			return false
		}
	}
	return true
}

// rowAwaitsPlay is the one owner of "this pool row is open because a bout is
// still to be played": it is not settled (poolMatchSettled) and is not a
// tie-breaker drawn because both its sides are barred
// (drawnTiebreakOfBarredSides, judged on lots.statuses), which waits on the
// organiser, to fight it again or enter its lots, and not on a court. Such a
// draw blocks neither a league's other ties from getting their bouts (the
// auto-complete scan) nor names itself a match to play (PoolsSettledNow).
func rowAwaitsPlay(m *state.MatchResult, lots poolLots) bool {
	return !poolMatchSettled(m, lots) && !drawnTiebreakOfBarredSides(m, lots.statuses)
}

// tieBreakOwed reports whether a pool still owes a supplementary bout for a tie
// in its band: a daihyosen round in a team competition, an ippon-shobu one in an
// individual one (pendingTieBreaks, the injectors' own rule, so it is owed
// exactly while an injection or the operator's tie-breaker would still add a
// bout). standings are the competition's computed pool standings.
func tieBreakOwed(comp *state.Competition, pools []helper.Pool, bracket *state.Bracket, standings map[string][]state.PlayerStanding, matches []state.MatchResult) bool {
	daihyosen := comp.IsTeam()
	for _, p := range pools {
		var existing []state.MatchResult
		for _, m := range matches {
			if pn, ok := PoolNameFromMatchID(m.ID); !ok || pn != p.PoolName {
				continue
			}
			if (daihyosen && IsPoolDaihyosenMatchID(m.ID)) || (!daihyosen && IsTiebreakerMatchID(m.ID)) {
				existing = append(existing, m)
			}
		}
		cut := poolTieBreakCut(comp, pools, bracket, p.PoolName)
		if len(pendingTieBreaks(comp, p.PoolName, cut, standings[p.PoolName], existing, "", daihyosen)) > 0 {
			return true
		}
	}
	return false
}

// poolMatchSettled reports whether one pool-matches.csv row is played: it is
// completed and is not a drawn supplementary bout, unless a chusen in force
// ranks every competitor of the group a drawn representative or tie-break bout
// was fought for (drawnSupplementaryRuledByChusen, which reads the pool's standings to find the
// group), or a correction has since split its two sides (drawnSupplementaryMoot):
// either way that place is decided, and the bout, which settled nothing, may
// stay drawn. A tie-break bout whose two sides are both barred is no exception,
// in any format: it waits for the lots (barredDrawRuns) or to be fought again,
// the organiser's choice, unless the fought bouts already put each side in a run
// of its own (drawnBarredDecidesNoPlace). It is the one owner of that rule, so the league's completion
// (poolMatchesSettled), a mixed pool's (poolCompletion), the auto-complete scan
// (MaybeAutoCompletePools) and the engi self-heal (isBlockingEngiTBRow) cannot
// drift inside Go; the reopen gate (drawnSupplementaryBout) stays on the raw
// draw, since a rematch is always allowed. The Pools tab's notice reads the same
// rule from the wire in admin_pools.jsx (drawnSupplementaryBouts); both are
// pinned to the one table testdata/drawn_supplementary_cases.json, so a change
// here changes the table.
func poolMatchSettled(m *state.MatchResult, lots poolLots) bool {
	return m.Status == state.MatchStatusCompleted && (!drawnSupplementaryBout(m) || drawnSupplementaryRuledByChusen(m, lots.standings) || drawnSupplementaryMoot(m, lots.standings) || drawnBarredDecidesNoPlace(m, lots))
}

// drawnBarredDecidesNoPlace reports a tie-breaker drawn because both its sides
// are barred (drawnTiebreakOfBarredSides) whose two sides the fought bouts have
// already put each in a run of its own (lotsGroup: still level on Points, but no
// run of two or more holds either side). Neither can fight it, so its result
// cannot move them, and it owes no lots (barredDrawRuns lists no run for it): it
// decides no place and settles as it stands. A fightable drawn bout with both
// sides alone is not excused: fought again, it could put them level with a run.
func drawnBarredDecidesNoPlace(m *state.MatchResult, lots poolLots) bool {
	if !drawnTiebreakOfBarredSides(m, lots.statuses) {
		return false
	}
	group, level := lotsGroup(lots.standings, m)
	return level && len(group) == 0
}

// drawnSupplementaryBout reports a pool tie-break ("-TB-") or representative
// ("-DH-") bout that was finished with no winner. It settles nothing, so the
// pool keeps its tie and the operator is pointed at it (admin_pools.jsx); a
// reopen is how it is fought again.
func drawnSupplementaryBout(m *state.MatchResult) bool {
	return m.Status == state.MatchStatusCompleted && state.IsPoolSupplementaryMatchID(m.ID) && m.Winner == ""
}

// SwissRoundsToDraw reports how many of a Swiss competition's configured
// rounds have not been drawn yet: the inverse of the bound AdvanceSwissRound
// refuses a further round by. 0 for any other format, and for a Swiss
// competition with no configured round count.
func SwissRoundsToDraw(comp *state.Competition) int {
	if comp == nil || comp.Format != state.CompFormatSwiss || comp.SwissRounds <= 0 || comp.SwissCurrentRound >= comp.SwissRounds {
		return 0
	}
	return comp.SwissRounds - comp.SwissCurrentRound
}

// courtsEqual returns true when two court-label slices are
// element-wise equal (used by StartCompetition's mid-pipeline
// settings-drift check). nil and empty slices are treated as
// equivalent, both mean "no courts" from the config's POV.
func courtsEqual(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// AutoCompleteOutcome is the result of a MaybeAutoCompletePools call.
type AutoCompleteOutcome int

const (
	// AutoCompleteNoChange means no transition occurred (matches still pending).
	AutoCompleteNoChange AutoCompleteOutcome = 0
	// AutoCompleteTransitioned means all matches finished and the competition
	// moved to CompStatusComplete. Callers should broadcast EventCompetitionCompleted.
	AutoCompleteTransitioned AutoCompleteOutcome = 1
	// AutoCompleteTiebreakInjected means all regular pool matches finished but
	// tied competitors were found. Supplementary ippon-shobu matches were injected
	// and the competition remains in CompStatusPools. Callers should broadcast
	// EventMatchUpdated and EventScheduleUpdated.
	AutoCompleteTiebreakInjected AutoCompleteOutcome = 2
	// AutoCompleteKnockoutStarted means the LAST pool of a mixed competition was
	// just seeded into the knockout bracket: every pool is now resolved, so the
	// competition moved CompStatusPools → CompStatusKnockout (only knockout
	// matches remain). Callers should broadcast EventCompetitionStarted and
	// EventScheduleUpdated.
	AutoCompleteKnockoutStarted AutoCompleteOutcome = 3
	// AutoCompletePoolsResolved means one or more (but not all) pools of a mixed
	// competition were just seeded into the knockout bracket, OR tiebreaker/DH
	// matches were injected. The competition stays in CompStatusPools while the
	// remaining pools run, but the bracket changed and knockout matches whose
	// both sides are now resolved have become SCOREABLE (scheduling is never
	// gated, court/time can be set on a placeholder match at any time). Callers
	// should broadcast EventMatchUpdated and EventScheduleUpdated.
	AutoCompletePoolsResolved AutoCompleteOutcome = 4
	// AutoCompleteAwaitingLeagueTiebreak means all regular team-league matches are
	// done and there is at least one consequential tie (a group of tied teams whose
	// position range intersects [1..3], adjusted for the two-joint-3rd-places
	// convention). The competition stays in CompStatusPools; the engine did NOT
	// auto-inject any DH matches. The operator runs the tie-breaker through the
	// league-tiebreak endpoint; until it has a winner (or the lots settle it),
	// the competition cannot transition to CompStatusComplete.
	// Callers should broadcast both EventMatchUpdated (reload standings) and
	// EventScheduleUpdated (so the UI shows the "awaiting tie-breaker" banner).
	AutoCompleteAwaitingLeagueTiebreak AutoCompleteOutcome = 5
	// AutoCompleteStarted means the competition was still draw-ready when a
	// RECORDED result (a match left running or completed) reached it, so it
	// was started on the spot (draw-ready → CompStatusPools or
	// CompStatusKnockout by format, exactly what StartCompetition does) and
	// nothing else changed. Operator ruling (bc-prow): the shiaijo operator
	// view lists a draw-ready competition's matches, and scoring one of them
	// IS the start. A write that CLEARS a result (status back to scheduled)
	// is not a start, see MaybeAutoCompletePools' result gate. It also reports
	// a finished league put back into match play (leagueBackInPlay: a
	// correction left its table unsettled, or a match on it was reopened),
	// which is running again just the same. Callers should broadcast
	// EventCompetitionStarted and EventScheduleUpdated.
	AutoCompleteStarted AutoCompleteOutcome = 6
)

// MaybeAutoCompletePools advances a competition past its pool phase after a pool
// score:
//
//   - League format (individual) → transitions to CompStatusComplete once every
//     pool match is recorded as completed, with supplementary ippon-shobu
//     tiebreaker matches auto-injected for tied competitors.
//   - League format (team) → transitions to CompStatusComplete once every pool
//     match is done AND there are no consequential ties requiring a tie-breaker. If
//     there are consequential ties, AutoCompleteAwaitingLeagueTiebreak is returned
//     and the competition stays in CompStatusPools; NO DH matches are auto-injected.
//     The operator decides whether to run a tie-breaker (Phase 3b). If all ties are
//     non-consequential (below the tie-break band or covered by the two-thirds rule),
//     the league completes with those ties sharing their place.
//   - Mixed format → delegates to advanceMixedPools, which seeds each COMPLETED
//     pool's finishers into the in-place knockout bracket incrementally (no
//     separate knockout competition, no manual "start knockout" step), and flips
//     the competition to CompStatusKnockout once the LAST pool has been seeded.
//     Knockout matches become scoreable per-match as their feeder pools finish,
//     there is no wait for the whole pool phase.
//
// The function is a no-op for any other format or status, with one
// exception that runs FIRST: a competition still in CompStatusDrawReady is
// started (the same transition StartCompetition performs), because every
// caller reaches here right after a match write and a RESULT is the start
// (operator ruling bc-prow). When nothing else follows, the outcome is
// AutoCompleteStarted; when the same result also completed a pool, that
// richer outcome is returned instead (its broadcasts make clients reload the
// competition, status included).
//
// Result gate: not every write is a result. Both score editors undo a result
// by writing it back as status "scheduled", and an undo must not start the
// competition, so the draw-ready branch starts only when some match of the
// competition actually HOLDS a result (running or completed; see
// hasRecordedResult, which discounts the byes a knockout draw resolves at
// generation time). No result means the competition is left draw-ready.
//
// Losing the start race is NOT an error: two courts scoring a draw-ready
// competition at the same moment both reach here, and the one whose
// transform finds the status already moved simply reports "not started" and
// goes on to the pool check below with the rest of ITS result's work intact
// (pool completion, knockout seeding, tiebreak injection).
//
// Atomic: the league status flip runs inside state.Store.UpdateCompetitionChanged.
// The mixed path delegates to advanceMixedPools, which takes its own per-comp
// locks; that is safe because MaybeAutoCompletePools is NOT inside an open
// transform at that point.
func (e *Engine) MaybeAutoCompletePools(compID string) (AutoCompleteOutcome, error) {
	return e.maybeAutoCompletePools(compID, true)
}

// MaybeAutoCompletePoolsAfterWrite is MaybeAutoCompletePools for a door that
// has just written the given matches (a score, a decision, a bulk batch), and
// the one such doors call. The difference is the knockout-status pool pass
// (advanceMixedPools once a mixed competition is in its knockout): it re-reads
// every pool's matches and standings, runs both tie-break injectors and parses
// the bracket, under the per-competition lock, and only a write that can move
// who holds a qualifying place needs it (poolWriteCanMoveQualifiers: a pool
// match, tie-break and pool daihyosen rows included, left completed). Every
// knockout write and every autosave in knockout status therefore skips it. A
// door that moves standings WITHOUT a match write (a pool-rank override) calls
// MaybeAutoCompletePools, which always runs it.
func (e *Engine) MaybeAutoCompletePoolsAfterWrite(compID string, written ...state.MatchResult) (AutoCompleteOutcome, error) {
	poolsMayHaveMoved := false
	for i := range written {
		if poolWriteCanMoveQualifiers(written[i].ID, written[i].Status) {
			poolsMayHaveMoved = true
			break
		}
	}
	return e.maybeAutoCompletePools(compID, poolsMayHaveMoved)
}

// maybeAutoCompletePools is the shared body of both doors above.
// poolsMayHaveMoved gates only the knockout-status pool pass.
func (e *Engine) maybeAutoCompletePools(compID string, poolsMayHaveMoved bool) (AutoCompleteOutcome, error) {
	started, comp, err := e.autoStartOnFirstResult(compID)
	if err != nil {
		return AutoCompleteNoChange, err
	}
	reopened, comp, err := e.leagueBackInPlay(compID, comp)
	if err != nil {
		return startOutcome(started, reopened, AutoCompleteNoChange), err
	}
	outcome, err := e.maybeAutoCompletePoolsRunning(compID, comp, poolsMayHaveMoved)
	return startOutcome(started, reopened, outcome), err
}

// startOutcome reports a start this pass made: a draw-ready competition
// started by its first result, or a finished league back in match play.
// Either is reported as a start, whatever else this pass did (an awaited
// tie-breaker, injected or healed bouts, a seeded pool), since every surface
// reloads the whole competition on it. A competition the same pass finished
// reports that instead, and a knockout the same pass started is already
// reported as a start.
func startOutcome(started, reopened bool, outcome AutoCompleteOutcome) AutoCompleteOutcome {
	if !started && !reopened {
		return outcome
	}
	if outcome == AutoCompleteTransitioned || outcome == AutoCompleteKnockoutStarted {
		return outcome
	}
	return AutoCompleteStarted
}

// leagueBackInPlay reports whether a finished league is in match play again
// after the write this pass follows: reopened by the write's own transaction
// (reconcileLeagueAfterWrite, which leaves a note), or here, when one of its
// pool rows is no longer played or its tie is no longer decided
// (reopenFinishedLeagueIfOpen: a reopen, a send back to the queue, a side
// reinstated that a drawn tie-break bout settled on, or lots cleared). comp is the caller's read; the competition is read again whenever it
// moved.
//
// A note is taken only once the committed competition shows the league in match
// play: a note is made inside a transaction that has not committed yet, so a
// pass that finds the league still finished cannot tell that transaction from
// one that rolled back, and taking the note then would lose the report when
// the transaction commits an instant later (the pass of the door that wrote it
// would find no note). Such a note stays for the pass that reads the league
// after the commit; one a rolled-back transaction left reports a reopen at
// most once, when the league is next found in match play.
func (e *Engine) leagueBackInPlay(compID string, comp *state.Competition) (bool, *state.Competition, error) {
	if comp == nil || comp.Format != state.CompFormatLeague {
		return false, comp, nil
	}
	var noted bool
	if comp.Status == state.CompStatusComplete {
		reopened, err := e.reopenFinishedLeagueIfOpen(compID)
		if err != nil || !reopened {
			return false, comp, err
		}
		noted = true
		// This reopen is the report; a note beside it would report it twice.
		e.takeLeagueReopenNote(compID)
	} else {
		noted = e.takeLeagueReopenNote(compID)
	}
	if !noted {
		return false, comp, nil
	}
	fresh, err := e.store.LoadCompetition(compID)
	if err != nil {
		return false, comp, err
	}
	return fresh != nil && fresh.Status == state.CompStatusPools, fresh, nil
}

// autoStartOnFirstResult moves a draw-ready competition holding a recorded
// result to its running status. Any other status, and a draw-ready
// competition nobody has scored yet, is left alone.
//
// Returns (started, comp, err), where started reports whether THIS call
// performed the transition and comp is the competition the pool check should
// work from: the pre-check's own read when nothing was attempted (no write
// happened, so that read is still current and the caller is spared a second
// one), and a fresh read when the draw-ready branch ran, whether this call
// won the start or lost it to a concurrent one.
func (e *Engine) autoStartOnFirstResult(compID string) (bool, *state.Competition, error) {
	comp, err := e.store.LoadCompetition(compID)
	if err != nil {
		return false, nil, err
	}
	if comp == nil || comp.Status != state.CompStatusDrawReady {
		return false, comp, nil
	}

	// The result gate. This extra read is NOT on the hot path: it only runs
	// while the competition is still draw-ready, i.e. at most until the first
	// result starts it, and never again for the rest of the competition.
	hasResult, err := e.hasRecordedResult(compID)
	if err != nil {
		return false, nil, err
	}
	if !hasResult {
		return false, comp, nil
	}

	started, err := e.startIfDrawReady(compID)
	if err != nil {
		return false, nil, err
	}
	comp, err = e.store.LoadCompetition(compID)
	if err != nil {
		return false, nil, err
	}
	return started, comp, nil
}

// hasRecordedResult reports whether any match of the competition carries a
// result: a pool match or a bracket match left running or completed.
//
// A bracket match with an EMPTY side does not count. Those are the byes a
// knockout draw resolves at generation time (buildBracketFromDraw marks a
// walkover, a dead ""-vs-"" slot and a latent bye completed before anybody
// has fought), so counting them would let an undo start a competition whose
// draw happens to contain a bye. A fought match always names both sides.
func (e *Engine) hasRecordedResult(compID string) (bool, error) {
	matches, err := e.store.LoadPoolMatches(compID)
	if err != nil {
		return false, err
	}
	bracket, err := e.store.LoadBracket(compID)
	if err != nil {
		return false, err
	}
	return recordedResultIn(matches, bracket), nil
}

// recordedResultIn is the pure rule hasRecordedResult applies to what the store
// holds: any pool match running or completed, or any bracket match (a round's or
// the bronze match) running or completed with both sides named. A nil bracket
// holds none. The browser mirrors it (competitionHasRecordedResult), and the two
// are pinned by one case table, testdata/recorded_result_cases.json.
func recordedResultIn(poolMatches []state.MatchResult, bracket *state.Bracket) bool {
	for i := range poolMatches {
		if poolMatches[i].ResultRecorded() {
			return true
		}
	}
	if bracket == nil {
		return false
	}
	for _, round := range bracket.Rounds {
		for i := range round {
			if round[i].ResultRecorded() {
				return true
			}
		}
	}
	return bracket.ThirdPlaceMatch != nil && bracket.ThirdPlaceMatch.ResultRecorded()
}

// maybeAutoCompletePoolsRunning is MaybeAutoCompletePools' pool-phase half.
// comp is the caller's already-loaded competition (possibly nil when no such
// competition exists), so the two halves share one read. poolsMayHaveMoved
// is false only when the caller knows its write cannot have moved pool
// standings (MaybeAutoCompletePoolsAfterWrite).
func (e *Engine) maybeAutoCompletePoolsRunning(compID string, comp *state.Competition, poolsMayHaveMoved bool) (outcome AutoCompleteOutcome, err error) {
	// The injector can write with nothing to show for it in the outcome: the
	// engi pre-heal below removes rows (and may inject while it does), and the
	// injection pass's own heal saves the healed rows with zero injected. A
	// pass that then ends with no change reports what it wrote, so the doors
	// announce it (answerAutoComplete): the bouts it injected, else the rows
	// it removed.
	var tbInjected, tbHealed bool
	defer func() {
		if err != nil || outcome != AutoCompleteNoChange {
			return
		}
		switch {
		case tbInjected:
			outcome = AutoCompleteTiebreakInjected
		case tbHealed:
			outcome = AutoCompletePoolsResolved
		}
	}()
	// A competition deleted between the write and this pass has nothing to complete.
	if comp == nil {
		return AutoCompleteNoChange, nil
	}

	// MIXED (Pools + Knockout): resolve incrementally, pool finishers drop into
	// their knockout slots the moment each pool completes, with NO wait for the
	// rest of the pool phase. Short-circuit BEFORE the comp-wide "all pools done"
	// gate below (which is only meaningful for league completion).
	//
	// KNOCKOUT status too, not just pools: a pool correction made after the
	// last pool was seeded can leave a place tied (its slot back on its draw
	// label, pool_requalify.go), and the tie-break that settles it is injected
	// and then seated only here. Stopping at the pools->knockout flip left that
	// slot a placeholder for the rest of the competition. Everything this does
	// is idempotent, and resolveSlots never repaints a running or played match.
	//
	// In knockout status it runs only when pool standings may have moved: it
	// costs a full re-read of the pools, standings, both injectors and the
	// bracket under the per-competition lock, and once the pools are seeded
	// almost every write is a knockout match (or its autosave), which can move
	// nothing here. Such a write returns NoChange rather than falling through
	// to the league path below, which a mixed competition has no use for.
	if comp.Format == state.CompFormatMixed {
		switch {
		case comp.Status == state.CompStatusPools:
			return e.advanceMixedPools(compID, comp)
		case comp.Status == state.CompStatusKnockout && poolsMayHaveMoved:
			return e.advanceMixedPools(compID, comp)
		case comp.Status == state.CompStatusKnockout:
			return AutoCompleteNoChange, nil
		}
	}

	// Optional fast-path outside the lock, avoids taking the
	// per-comp write lock for the common "still in progress" case.
	matches, err := e.store.LoadPoolMatches(compID)
	if err != nil {
		return AutoCompleteNoChange, err
	}

	// Engi pre-heal: an engine that ranked engi with no tie measure saw every
	// pool as tied and injected a TB row for every pair (orphanedEngiTBRow).
	// Such a row would set hasIncompleteTB below, and the early return at that
	// guard would leave the competition stuck forever, never reaching the
	// injection block that performs the heal. Heal first, then partition the
	// healed slice. Only a row the tie rule does not hold is removed: a
	// tie-break bout at a place that counts is played like any other format's
	// (engiHealOwed), and while one waits the guard below holds the pools open
	// with no extra transaction.
	if comp.Engi {
		owed, healErr := e.engiHealOwed(compID, comp, matches)
		if healErr != nil {
			return AutoCompleteNoChange, healErr
		}
		if owed {
			injectedNow, healedNow, healErr := e.injectTiebreakerMatches(compID)
			if healErr != nil {
				return AutoCompleteNoChange, healErr
			}
			tbInjected = len(injectedNow) > 0
			tbHealed = healedNow
			matches, err = e.store.LoadPoolMatches(compID)
			if err != nil {
				return AutoCompleteNoChange, err
			}
		}
	}

	isTeamComp := comp.IsTeam()
	isTeamLeague := isTeamComp && comp.Format == state.CompFormatLeague

	// A drawn supplementary bout counts settled once a chusen in force has
	// ranked its teams or a correction has split its sides (poolMatchSettled),
	// which the standings carry, so they are computed for the scan only when
	// such a bout exists. The decision
	// itself is taken under the lock below (PoolsSettledNow), on what the
	// transaction holds then.
	// The statuses too: a tie-breaker drawn because both its sides are barred,
	// each side in a run of its own, is settled (drawnBarredDecidesNoPlace), and
	// any other such draw waits on the organiser rather than on play
	// (rowAwaitsPlay).
	lots, err := loadPoolLots(matches, func() (map[string][]state.PlayerStanding, error) {
		return e.CalculatePoolStandings(compID)
	}, func() (map[string]domain.CompetitorStatus, error) {
		return e.store.LoadCompetitorStatus(compID)
	})
	if err != nil {
		return AutoCompleteNoChange, err
	}

	// Partition matches into regular vs tiebreaker vs pool-daihyosen. A
	// tie-breaker drawn because both its sides are barred waits on the
	// organiser, not on play (rowAwaitsPlay): it does not hold back the bouts of
	// a new tie elsewhere, and the completion below still waits for it
	// (PoolsSettledNow answers PoolsBarredDrawOpen).
	allComplete := true
	hasIncompleteTB := false
	hasCompleteTB := false
	hasIncompleteDH := false
	hasCompleteDH := false
	for _, m := range matches {
		switch { // not state.IsPoolSupplementaryMatchID: TB and DH are counted apart
		case IsTiebreakerMatchID(m.ID):
			// A TB match without a winner (malformed payload) leaves standings
			// still tied, so treat it as unresolved just like DH.
			if rowAwaitsPlay(&m, lots) {
				hasIncompleteTB = true
			} else {
				hasCompleteTB = true
			}
		case IsPoolDaihyosenMatchID(m.ID):
			// A DH match without a winner (e.g. hikiwake) leaves standings
			// still tied, so it must not count as resolved.
			if rowAwaitsPlay(&m, lots) {
				hasIncompleteDH = true
			} else {
				hasCompleteDH = true
			}
		default:
			if m.Status != state.MatchStatusCompleted {
				allComplete = false
			}
		}
	}

	if !allComplete {
		return AutoCompleteNoChange, nil
	}
	if hasIncompleteTB || hasIncompleteDH {
		return AutoCompleteNoChange, nil
	}

	// All regular matches (and any existing TB/DH matches) are complete.
	//
	// Team-league path: the operator decides whether to run supplementary
	// tie-breaker matches, we do NOT auto-inject DH matches. Completion is
	// blocked under the lock below while a tie in the band still lacks its
	// tie-breaker (PoolsSettledNow answers PoolsTiebreakOwed, and the outcome
	// is AwaitingLeagueTiebreak so the UI can surface the decision), or while a
	// tie-breaker left one level that only the lots can decide (PoolsChusenOwed).
	// Ties outside the band (below 3rd, or at 3rd under the two joint 3rd
	// places exemption) share their place.
	//
	// Other competitions auto-inject: DH matches for a team one, TB matches
	// for an individual one. The injectors are idempotent (pendingTieBreaks
	// skips a pair already held), so an individual league asks on every scan:
	// a correction can make a new tie after an earlier one was broken, and the
	// completion below would wait for its bouts forever. Elsewhere existing
	// supplementary matches still skip the call (hasCompleteDH / hasCompleteTB).
	if !isTeamLeague {
		isLeague := comp.Format == state.CompFormatLeague
		if (isTeamComp && !hasCompleteDH) || (!isTeamComp && (!hasCompleteTB || isLeague)) {
			if isTeamComp {
				injected, injErr := e.InjectPoolDaihyosenMatches(compID)
				if injErr != nil {
					return AutoCompleteNoChange, injErr
				}
				if len(injected) > 0 {
					return AutoCompleteTiebreakInjected, nil
				}
			} else {
				injected, healedNow, injErr := e.injectTiebreakerMatches(compID)
				if injErr != nil {
					return AutoCompleteNoChange, injErr
				}
				if len(injected) > 0 {
					return AutoCompleteTiebreakInjected, nil
				}
				tbHealed = tbHealed || healedNow
			}
		}
	}

	// Advance past pools, decided under the lock (PoolsSettledNow) on the
	// matches, standings and ranks in force as they stand then: a correction or
	// a chusen landing since the scan above would otherwise be judged against
	// the old ones. A tie-breaker that went in a circle (A>B, B>C, C>A, or a
	// team's all-drawn round) leaves the order undecided; per the rules it goes
	// ultimately to chusen / drawing lots (running_a_kendo_tournament.md:181),
	// or for an individual to another round the operator runs, so the league is
	// not completed on an arbitrary order (PoolsChusenOwed).
	//
	// Only league reaches here (mixed short-circuited at the top to
	// advanceMixedPools; other formats are no-ops). League flips to
	// CompStatusComplete once its pool rows are settled.
	if e.beforePoolsCompleteLock != nil {
		e.beforePoolsCompleteLock(compID)
	}
	verdict := PoolsSettled
	changed, err := e.store.UpdateCompetitionChangedTx(compID, func(tx state.StoreTx, comp *state.Competition) (*state.Competition, error) {
		if comp == nil || comp.Format != state.CompFormatLeague || comp.Status != state.CompStatusPools {
			return nil, nil
		}
		v, ferr := e.PoolsSettledNow(tx, compID)
		if ferr != nil {
			return nil, ferr
		}
		verdict = v
		if v != PoolsSettled {
			return nil, nil
		}
		comp.Status = state.CompStatusComplete
		return comp, nil
	})
	if err != nil {
		return AutoCompleteNoChange, err
	}
	if changed {
		return AutoCompleteTransitioned, nil
	}
	if verdict == PoolsTiebreakOwed && isTeamLeague {
		// A consequential tie with no tie-breaker yet: the operator must act.
		return AutoCompleteAwaitingLeagueTiebreak, nil
	}
	return AutoCompleteNoChange, nil
}

// advanceMixedPools drives the incremental Pools → Knockout flow for a mixed
// competition after a pool score. It is gate-free: each pool's finishers are
// seeded into their knockout slots as soon as that pool completes, regardless of
// whether the other pools are still running. Concretely:
//
//  1. Inject tiebreaker/DH matches for any newly-tied pools (idempotent).
//  2. Seed every COMPLETED pool's finishers into the bracket placeholders
//     (ResolveQualifiedPools), newly-playable knockout matches were already
//     scheduled at draw time, so they become live immediately.
//  3. When the final pool has been seeded (no pool placeholders remain), flip
//     CompStatusPools → CompStatusKnockout (informational, knockout matches are
//     already playable per-match during "pools").
//
// Outcomes: AutoCompleteKnockoutStarted (last pool seeded, status flipped),
// AutoCompletePoolsResolved (some pools seeded and/or tiebreakers injected,
// bracket/schedule changed), or AutoCompleteNoChange (nothing new this score).
func (e *Engine) advanceMixedPools(compID string, comp *state.Competition) (AutoCompleteOutcome, error) {
	// 1. Inject tie-break matches for tied pools (idempotent; per-tied-pool).
	// An engi self-heal that removed rows and injected none is a write too
	// (healed), reported below like an injection.
	injected := 0
	healed := false
	if comp.IsTeam() {
		m, err := e.InjectPoolDaihyosenMatches(compID)
		if err != nil {
			return AutoCompleteNoChange, err
		}
		injected = len(m)
	} else {
		m, h, err := e.injectTiebreakerMatches(compID)
		if err != nil {
			return AutoCompleteNoChange, err
		}
		injected = len(m)
		healed = h
	}

	// 2. Seed every completed pool into the bracket (no all-pools gate).
	resolvedNow, allResolved, err := e.ResolveQualifiedPools(compID)
	if err != nil {
		return AutoCompleteNoChange, err
	}

	// 3. Flip pools → knockout once every pool is seeded.
	if allResolved {
		changed, cerr := e.store.UpdateCompetitionChanged(compID, func(c *state.Competition) (*state.Competition, error) {
			if c == nil || c.Format != state.CompFormatMixed || c.Status != state.CompStatusPools {
				return nil, nil
			}
			c.Status = state.CompStatusKnockout
			return c, nil
		})
		if cerr != nil {
			return AutoCompleteNoChange, cerr
		}
		if changed {
			return AutoCompleteKnockoutStarted, nil
		}
	}

	if resolvedNow > 0 || injected > 0 || healed {
		return AutoCompletePoolsResolved, nil
	}
	return AutoCompleteNoChange, nil
}

// dhCycleExists reports whether any tied group in the band (band, the same
// tieNeedsBreak ChusenStatus offers a chusen in) is still unresolved after its
// tie-breaker: a team's daihyosen bouts (a cycle / all-drawn) or an
// individual's finished ippon-shobu round (a circle, tieBreakLeftLevel), i.e.
// it needs the lots, or for an individual another round. Delegates the
// per-group check to groupNeedsChusen (the same predicate ChusenStatus uses to
// surface those groups to the operator), so every group that blocks here is
// offered its chusen there. A tie outside the band never blocks, even over the
// rows of an old round a correction moved out of it. The operator resolves the
// group via the chusen (drawing lots) panel, which writes poolRanks (pool name
// -> helper.CompetitorKey(id, "", "") -> rank, i.e. participant id only,
// bc-pnum); a group whose every member has a rank in force (IsOverridden on the
// standings) is resolved and no longer blocks completion. statuses are the
// competitors' statuses now (nil reads none), for the drawn bout nobody can fight.
func dhCycleExists(standings map[string][]state.PlayerStanding, allMatches []state.MatchResult, statuses map[string]domain.CompetitorStatus, band breakBand) bool {
	for poolName, poolStandings := range standings {
		for _, positions := range detectPoolTies(poolStandings) {
			group := standingsAt(poolStandings, positions)
			inBand := func(runPositions []int, members []state.PlayerStanding) bool {
				return band(poolName, runPositions, members)
			}
			if groupNeedsChusen(group, positions, allMatches, statuses, inBand) {
				return true
			}
		}
	}
	return false
}

// StartCompetition starts a competition. When called on a draw-ready
// competition it transitions directly to running (no regeneration).
// When called on a setup competition it generates the draw first then
// transitions, preserving the single-click "Start" UX.
//
// See runDrawPipeline for pipeline limitations (pre-existing).
func (e *Engine) StartCompetition(id string) error {
	comp, err := e.store.LoadCompetition(id)
	if err != nil {
		return err
	}
	if comp == nil {
		return notFoundErrorf("competition %s not found", id)
	}
	if !state.CanStart(comp.Status) {
		// A person reads this, on the dashboard's toast and beside the name
		// in Start all's failure list, so it names neither the competition
		// nor its id (bc-ofln).
		return validationErrorf("This competition has already started.")
	}
	if comp.Status == state.CompStatusDrawReady {
		// Draw already exists; only flip status.
		return e.transitionDrawToRunning(id)
	}
	// One-click path: generate draw then transition. The draft is stored as
	// hidden like any other, so a transition that fails leaves no public
	// draft; the transition clears the flag.
	if err := e.runDrawPipeline(id); err != nil {
		return err
	}
	return e.transitionDrawToRunning(id)
}

// GenerateDraw generates pools/bracket/Swiss-r1 for a Setup competition
// and transitions it to CompStatusDrawReady without starting the competition.
// The operator can preview, discard, and regenerate the draw before calling
// StartCompetition to enter the running state.
func (e *Engine) GenerateDraw(id string) error {
	comp, err := e.store.LoadCompetition(id)
	if err != nil {
		return err
	}
	if comp == nil {
		return notFoundErrorf("competition %s not found", id)
	}
	switch {
	case state.CanGenerateDraw(comp.Status):
		return e.runDrawPipeline(id)
	case comp.Status == state.CompStatusDrawReady:
		return validationErrorf("This competition already has a draw. Discard it first to make a new one.")
	default:
		return validationErrorf("This competition has started, so its draw cannot be made again.")
	}
}

// DiscardDraw discards the generated draw for a draw-ready competition,
// deleting the draw artifacts, the match histories and the lineups saved for
// the matches, and resetting the competition to Setup.
// Returns an error when the competition is not in draw-ready state.
//
// Ordering rationale: files are deleted BEFORE the status flip. While the
// competition is still draw-ready, GenerateDraw rejects new requests, so no
// concurrent caller can generate fresh artifacts during the deletion window.
// If we flipped to Setup first, a concurrent GenerateDraw could start,
// write new artifacts, commit draw-ready, and then our deferred deletes
// would erase the freshly generated files, leaving draw-ready with no
// artifacts.
//
// Accepted window (bc-prow): since a score write can also flip draw-ready →
// running (MaybeAutoCompletePools' auto-start), a competition started between
// our deletes and our status CAS ends up running with no draw files. The CAS
// then fails and reports it, so nothing is silently corrupted, but the files
// are already gone. This is the SAME window a concurrent POST .../start has
// always had, it needs the operator to discard and score at the very same
// moment, and the repair is to generate the draw again. It is accepted as-is:
// do NOT reorder the deletes to "fix" it, that trades this window for the
// worse one above (a fresh draw erased by a late delete).
func (e *Engine) DiscardDraw(id string) error {
	// Pre-check: verify draw-ready status before touching the filesystem.
	// This prevents deleting artifacts from a running competition when the
	// caller is wrong. The authoritative check is the status CAS below; this
	// early return is the common-case guard.
	comp, err := e.store.LoadCompetition(id)
	if err != nil {
		return err
	}
	if comp == nil {
		return notFoundErrorf("competition %s not found", id)
	}
	if comp.Status != state.CompStatusDrawReady {
		return validationErrorf("competition %s is not in draw-ready state (status: %s)", id, comp.Status)
	}

	// Delete draw artifacts while status is still draw-ready (verified above).
	// GenerateDraw rejects draw-ready state, so no concurrent GenerateDraw can
	// write new artifacts here. The final status CAS below is the authoritative
	// guard.
	for _, f := range []string{"pools.csv", "pool-matches.csv", "bracket.json"} {
		if err := e.store.DeleteCompetitionFile(id, f); err != nil {
			return fmt.Errorf("DiscardDraw: failed to delete %s: %w", f, err)
		}
	}
	// The matches' histories go with them (bc-mrgc): a draw generated again
	// reuses the match ids, and its matches must not inherit these.
	if err := e.store.DeleteMatchHistory(id); err != nil {
		return fmt.Errorf("DiscardDraw: failed to delete the match history: %w", err)
	}
	// And their score event logs (bc-evts), for the same reason.
	if err := e.store.DeleteScoreLog(id); err != nil {
		return fmt.Errorf("DiscardDraw: failed to delete the score event logs: %w", err)
	}
	// So do the lineups saved for those matches, and the record of the pairs the
	// round-lineup conversion settled in them: the next draw reuses the match ids,
	// so a lineup left behind would become a team's own lineup at the reused id
	// and be carried to every later match, and a pair left in the record would keep
	// the new match from being given its lineup. The round lineups (the starting
	// lineup is round 0) stay.
	if err := e.store.ClearDrawLineups(id); err != nil {
		return fmt.Errorf("DiscardDraw: failed to clear the match lineups: %w", err)
	}
	_, err = e.store.UpdateCompetitionChanged(id, func(current *state.Competition) (*state.Competition, error) {
		if current == nil {
			return nil, notFoundErrorf("competition %s not found", id)
		}
		if current.Status != state.CompStatusDrawReady {
			return nil, validationErrorf("competition %s is not in draw-ready state (status: %s)", id, current.Status)
		}
		current.Status = state.CompStatusSetup
		current.SwissCurrentRound = 0 // reset so a fresh GenerateDraw can re-initialise it
		current.DrawHidden = false    // the next GenerateDraw hides its own draft
		return current, nil
	})
	return err
}

// runningStatusFor is the one owner of "which running status does a started
// competition of this format take": the pool-phase formats open in
// CompStatusPools, everything else goes straight to the knockout. Shared by
// the two starters (transitionDrawToRunning and startIfDrawReady) so the
// explicit POST .../start and the auto-start on a first result can never
// disagree about where a format lands.
func runningStatusFor(format string) state.CompetitionStatus {
	switch format {
	case state.CompFormatMixed, state.CompFormatLeague, state.CompFormatSwiss:
		return state.CompStatusPools
	default:
		return state.CompStatusKnockout
	}
}

// transitionDrawToRunning atomically moves a draw-ready competition to
// the appropriate running status (Pools or Knockout) based on its format.
//
// Strict twin of startIfDrawReady: a current status other than draw-ready is
// an ERROR here, because the caller (StartCompetition) is serving an explicit
// operator request that the state moved out from under, which is worth
// reporting. Do not soften it; use startIfDrawReady for a caller whose work
// must continue regardless.
func (e *Engine) transitionDrawToRunning(id string) error {
	_, err := e.store.UpdateCompetitionChanged(id, func(current *state.Competition) (*state.Competition, error) {
		if current == nil {
			return nil, notFoundErrorf("competition %s not found (deleted during start)", id)
		}
		if current.Status != state.CompStatusDrawReady {
			return nil, validationErrorf("competition %s not in draw-ready state (status: %s); concurrent modification?", id, current.Status)
		}
		current.Status = runningStatusFor(current.Format)
		current.DrawHidden = false // a started competition is public
		return current, nil
	})
	return err
}

// startIfDrawReady is the tolerant twin of transitionDrawToRunning, used by
// the auto-start on a first result. It performs the same transition and
// reports whether THIS call did it; a competition that is no longer
// draw-ready returns (false, nil) with nothing written, because a start the
// desk or another court's score write already performed is a race this caller
// merely lost, not a failure of the result it was called for. A missing
// competition is still an error: there is nothing to score.
func (e *Engine) startIfDrawReady(id string) (bool, error) {
	return e.store.UpdateCompetitionChanged(id, func(current *state.Competition) (*state.Competition, error) {
		if current == nil {
			return nil, notFoundErrorf("competition %s not found (deleted during start)", id)
		}
		if current.Status != state.CompStatusDrawReady {
			return nil, nil
		}
		current.Status = runningStatusFor(current.Format)
		current.DrawHidden = false // a started competition is public
		return current, nil
	})
}

// filterCheckedIn applies the mp-w7x check-in filter with opt-in semantics:
// if at least one player is checked in, return only the checked-in players;
// if nobody is checked in, the operator never used check-in for this
// competition, so return the roster unchanged. This guarantees the filter can
// never silently empty the field. The input slice is not mutated.
func filterCheckedIn(players []domain.Player) []domain.Player {
	anyCheckedIn := false
	for _, p := range players {
		if p.CheckedIn {
			anyCheckedIn = true
			break
		}
	}
	if !anyCheckedIn {
		return players
	}
	eligible := make([]domain.Player, 0, len(players))
	for _, p := range players {
		if p.CheckedIn {
			eligible = append(eligible, p)
		}
	}
	return eligible
}

// checkInExcludedKeys returns the domain.SeedKey(name, dojo) identities of
// players that filterCheckedIn would remove under opt-in semantics: the
// non-checked-in players when at least one is checked in, else nil. Used to
// prune their seed assignments so ApplySeeds doesn't fail on an absent
// player.
//
// Keyed on (name, dojo), not the bare name: names are not unique within a
// competition (helper.CheckDuplicateEntriesByNameDojo allows two same-named
// competitors from different dojos), so a bare-name key excluded BOTH
// namesakes' seeds whenever only one of them failed to check in -- dropping a
// checked-in, correctly-seeded competitor's seed for no reason (reproduced:
// "John Smith"/Wakaba checked in + seeded rank 1, "John Smith"/Tora not
// checked in -> the Wakaba row was silently dropped). dropSeedAssignments
// below resolves each seed assignment against the FULL roster via
// domain.RosterIndex before testing membership here, so this set only ever
// needs to name the ACTUAL excluded player, never a name shared with someone
// else.
func checkInExcludedKeys(players []domain.Player) map[string]bool {
	anyCheckedIn := false
	for _, p := range players {
		if p.CheckedIn {
			anyCheckedIn = true
			break
		}
	}
	if !anyCheckedIn {
		return nil
	}
	excluded := make(map[string]bool)
	for _, p := range players {
		if !p.CheckedIn {
			excluded[domain.SeedKey(p.Name, p.Dojo)] = true
		}
	}
	return excluded
}

// dropSeedAssignments removes seed assignments whose participant is in the
// excluded set (checkInExcludedKeys, keyed on domain.SeedKey(name, dojo)).
// players is the FULL roster (before filterCheckedIn), used to resolve each
// seed assignment to the specific participant it names via
// domain.RosterIndex -- the same exact-key-then-unique-bare-name-fallback
// rule every other seed matcher in the codebase shares, so a legacy row with
// an empty dojo is still droppable when its unique-name owner is excluded,
// while a dojo-qualified row can never drop the WRONG same-named
// participant's seed. A nil/empty excluded set returns the input unchanged.
// A seed assignment that resolves to nobody on the full roster (a ghost
// name) is left in place, unexcluded, so it still flows through to
// ApplySeeds and surfaces the same error as before.
//
// AMBIGUOUS dojo-less rows (a legacy row whose bare name matches TWO OR MORE
// players on the full roster -- RosterIndex.Lookup refuses to guess and
// returns not-found) need a THIRD outcome beyond keep/drop, not just the two
// above. This roster (the FULL one) is not the roster helper.ApplySeeds
// resolves against: the caller applies this function's output against
// filterCheckedIn's narrower roster (players.go / bracket.go), and filtering
// can turn a name that was ambiguous HERE into a name that is unique THERE.
// Keeping an ambiguous row unconditionally -- the plain Lookup-fails-so-keep
// rule above -- would let ApplySeeds silently attach the rank to WHICHEVER
// namesake happens to survive check-in, which may not be the one the
// operator meant to seed at all (reachable in production: a dojo-less row is
// written verbatim by the tournament-import seeds parser, and separately can
// be stranded dojo-less forever by the legacy upgrade's once-per-process
// gate, which never revisits a row once stamped, so a namesake registering
// later leaves it ambiguous for the rest of the process). So: when a row is
// ambiguous on the full roster AND at least one of the players sharing that
// name is excluded, drop it -- we cannot safely resolve it to a single
// participant, and keeping it either wrong-attaches the rank (if exactly one
// namesake survives) or degrades ApplySeeds' plain "not found" into a 500 if
// none do (both namesakes failed to check in). An ambiguous row where NO
// candidate is excluded is untouched by check-in and stays kept: filtering
// doesn't change the ambiguity, so ApplySeeds fails on it exactly as it
// would have before check-in was a factor at all.
func dropSeedAssignments(players []domain.Player, seeds []domain.SeedAssignment, excluded map[string]bool) []domain.SeedAssignment {
	if len(excluded) == 0 {
		return seeds
	}
	roster := domain.NewRosterIndex(players)
	out := make([]domain.SeedAssignment, 0, len(seeds))
	for _, a := range seeds {
		if p, ok := roster.Lookup(a.Name, a.Dojo); ok {
			if excluded[domain.SeedKey(p.Name, p.Dojo)] {
				continue
			}
			out = append(out, a)
			continue
		}
		// Lookup failed. A dojo-qualified row that doesn't resolve is a ghost
		// (the exact competitor it names doesn't exist) -- the fallback below
		// only ever applies to dojo-less rows, so this can never be the
		// ambiguous case, and it keeps flowing through unexcluded (unchanged
		// behavior).
		if a.Dojo != "" {
			out = append(out, a)
			continue
		}
		// Dojo-less and unresolved: distinguish a genuine ghost (nobody on
		// the full roster shares this name) from an ambiguous row (2+ do).
		// Ambiguity is the index's own rule, so read it off the index rather
		// than recounting: a failed Lookup on a dojo-less row means the name
		// was not unique, so count 0 is a genuine ghost and 2+ is ambiguous.
		if roster.NameCount(a.Name) < 2 {
			out = append(out, a) // genuine ghost
			continue
		}
		anyCandidateExcluded := false
		for i := range players {
			if players[i].Name == a.Name && excluded[domain.SeedKey(players[i].Name, players[i].Dojo)] {
				anyCandidateExcluded = true
				break
			}
		}
		if anyCandidateExcluded {
			continue // ambiguous, and at least one namesake didn't check in: drop
		}
		out = append(out, a) // ambiguous with nobody excluded
	}
	return out
}

// defaultTeamSize is the size of a team competition whose config names none
// (Kendo's five).
const defaultTeamSize = 5

// applyDefaultTeamSize gives a team competition with no team size the default,
// in place: the one owner of that rule for the draw, its blank layout and the
// schedule estimate.
func applyDefaultTeamSize(c *state.Competition) {
	if c.IsTeam() && c.TeamSize == 0 {
		c.TeamSize = defaultTeamSize
	}
}

// applyLeagueSinglePool enforces a league's single-pool invariant for n
// competitors, in place: one round-robin pool holding all of them. The viewer
// relies on pools[0] being the only pool, and PoolSize and RoundRobin may hold
// any admin-configured value, so the draw and its blank layout override them.
func applyLeagueSinglePool(c *state.Competition, n int) {
	if c.Format == state.CompFormatLeague {
		c.PoolSize = n
		c.RoundRobin = true
	}
}

func errSettingsChangedDuringDraw() error {
	return validationErrorf("The settings changed while the draw was being made. Make the draw again.")
}

// runDrawPipeline runs the full draw-generation pipeline for a Setup
// competition and commits CompStatusDrawReady. The commit stores the
// competition's DrawHidden as true: every new draft is kept off the public
// pages until it is published, in every tournament mode
// (state.Competition.DrawHiddenIn judges self-run at read time); the
// one-click start's status transition clears the flag, so a failed start
// never leaves a public draft.
//
// Pipeline limitations (pre-existing):
//   - Pool/bracket generation (writes pools.csv / bracket.json) runs
//     OUTSIDE the comp-config lock. Two concurrent GenerateDraw calls
//     could overwrite each other's pools.csv before the atomic Status
//     commit serializes them. Left as a follow-up.
//   - SaveParticipants also has its own lock acquisition. A failure
//     mid-pipeline leaves partial state on disk.
func (e *Engine) runDrawPipeline(id string) error {
	comp, err := e.store.LoadCompetition(id)
	if err != nil {
		return err
	}
	if comp == nil {
		return notFoundErrorf("competition %s not found", id)
	}

	tourn, terr := e.store.LoadTournament()
	if terr != nil {
		return terr
	}

	// The RAW stored allocation, captured before the inheritance resolution
	// below, which may materialise a list that was never on disk. The atomic
	// commit compares it against the freshly reloaded current.Courts to detect
	// a concurrent settings save; comparing a materialised list against the
	// empty one still on disk would report drift on every inherited draw.
	loadedCourts := append([]string(nil), comp.Courts...)

	// Materialise an omitted shiaijo allocation. An empty list has always
	// MEANT "inherit the tournament's shiaijo" (it is what every HTTP write
	// path resolves it to), but the generators never materialised it: they
	// read the empty list as one UNNAMED court and stamped every generated
	// match with Court "". The per-court operator view is built from the
	// tournament's labels and filters on that field, so those matches were
	// invisible for the whole event, which is the exact failure the HTTP-side
	// resolution exists to prevent. Records with no courts key are reachable
	// from legacy data, an imported manifest and a hand-edited config.md, so
	// the resolution has to live here as well, on the one path both
	// GenerateDraw and StartCompetition take.
	//
	// Resolve BEFORE the two gates below, never after: what gets validated has
	// to be what the draw actually runs on (R9: "wherever an allocation is
	// DERIVED rather than chosen, the DERIVED value is what R9 validates").
	// The inherited list is NOT trimmed to a legal count here, deliberately.
	// Choosing WHICH two of a venue's three shiaijo a competition runs on is
	// the operator's call, not the server's, which is the same ruling the
	// create path already applies: omitting the courts must reach the same
	// outcome as stating them.
	courtsInherited := len(comp.Courts) == 0
	comp.Courts = InheritedDrawCourts(comp.Courts, tourn)

	// Shiaijo-count gate. runDrawPipeline is the single path both
	// GenerateDraw and StartCompetition take to build a draw, so checking
	// here covers every caller, including callers that never touch the HTTP
	// layer (the API validators cannot see those).
	//
	// Scoped to formats that actually build a bracket: the rule exists
	// because the draw's per-shiaijo blocks merge in pairs, and a league or
	// Swiss competition has no blocks to merge.
	//
	// This is a write-time check, not a read-time one: an already-drawn or
	// already-running competition is untouched and keeps serving its
	// matches. Only a NEW draw on an invalid allocation is refused, and the
	// operator clears it by reassigning shiaijo in competition settings.
	//
	// The exemptions and the rule both live in ValidateCompetitionShiaijoCount,
	// which the HTTP write paths call too, so the CLI, the API, the engine and
	// the operator UI all reject exactly the same allocations with exactly the
	// same wording. Only the framing below is this path's own.
	if err := ValidateCompetitionShiaijoCount(comp.Courts, comp.Format); err != nil {
		// Name the inheritance when that is where the count came from, or the
		// operator is handed a count they never chose with no clue how the
		// competition acquired it.
		if courtsInherited {
			return validationErrorf(
				"The draw cannot be made: %s. This competition has no shiaijo of its own, so the draw would run on all %d of the tournament's; assign it its own shiaijo in the competition's settings",
				err.Error(), len(comp.Courts))
		}
		return validationErrorf("The draw cannot be made: %s", err.Error())
	}

	// Orphaned-shiaijo gate. Same placement and the same write-time logic as
	// the shiaijo-count gate above, for the same reason: this is the one path both
	// GenerateDraw and StartCompetition take, so it catches every caller.
	//
	// A competition may only be drawn onto shiaijo the tournament actually
	// has. Without this, shrinking the venue's court count (PUT /tournament)
	// left the competition's stored list untouched, and the draw happily
	// scheduled matches onto a court with no operator view: invisible matches
	// for the whole event. The tournament-side refusal in
	// handlers_tournament.go stops that happening through the UI; this gate
	// covers records that are ALREADY orphaned (saved before the guard
	// existed, imported, or hand-edited) and any caller below the HTTP layer.
	//
	// Unlike the shiaijo-count rule this one applies to EVERY format: a league
	// or Swiss competition has no bracket blocks to merge, but its matches still
	// need a court an operator can open. It reads comp.Courts, the same list
	// the generators below assign from, so what is validated is what is used.
	if tourn != nil {
		if err := ValidateCourtsInTournament(comp.Courts, tourn.Courts); err != nil {
			return validationErrorf("The draw cannot be made: %s", err.Error())
		}
	}

	// runDrawPipeline is the ONE path every non-HTTP caller of
	// StartCompetition/GenerateDraw reaches too (a future CLI/import
	// auto-start, and the many engine-level tests that build a Competition
	// directly), so the never-empty-prefix invariant (G2) is enforced here as
	// well as at the HTTP handler's own pre-flight (mobileapp.
	// ensureNumberPrefix): both now route through the same
	// engine.EnsureNumberPrefix (PR #416 finding 1), so this backstop
	// validates a derived prefix against sibling competitions exactly like
	// the HTTP path does, rather than deriving and persisting inline with no
	// such check.
	//
	// This runs OUTSIDE any transaction/lock (see the pipeline-limitations
	// note on this function: pool/bracket generation runs outside the
	// comp-config lock, and the only lock this function ever takes is the
	// brief one inside the atomic commit below), so EnsureNumberPrefix's own
	// WithCompetitionRenameLock acquire here cannot deadlock against
	// anything this function already holds.
	//
	// allowed is state.CanGenerateDraw: by the time execution reaches this
	// point, both StartCompetition's one-click path and GenerateDraw have
	// already confirmed state.CanGenerateDraw(comp.Status) against their own
	// outer load, so this restates the same precondition rather than
	// introducing a new one.
	//
	// comp.NumberPrefix is re-read after the call rather than assumed,
	// because EnsureNumberPrefix operates on its OWN freshly loaded copy: a
	// concurrent assignment (e.g. two draws racing on the same never-yet-
	// prefixed competition) may land a different prefix than this call
	// derived, and comp (and the loadedNumberPrefix snapshot captured just
	// below) must reflect whichever prefix is actually now on disk.
	if strings.TrimSpace(comp.NumberPrefix) == "" {
		if _, err := e.EnsureNumberPrefix(id, state.CanGenerateDraw, true); err != nil {
			return fmt.Errorf("assign default number prefix for %s: %w", id, err)
		}
		current, err := e.store.LoadCompetition(id)
		if err != nil {
			return fmt.Errorf("reload number prefix for %s: %w", id, err)
		}
		if current != nil {
			comp.NumberPrefix = current.NumberPrefix
		}
	}

	// Snapshot the loaded config BEFORE the pipeline mutates anything.
	// The atomic-commit transform below compares `current` (freshly
	// reloaded under the lock) to THESE snapshots, not to the
	// post-pipeline `comp`. Why: the pipeline applies an auto-default
	// to comp.TeamSize (0 → 5 for team competitions) below. Comparing
	// current.TeamSize to comp.TeamSize would falsely report "admin
	// changed TeamSize during start" whenever the default was applied.
	// Comparing current.TeamSize to the SNAPSHOT (loaded value before
	// the default) correctly distinguishes "admin's concurrent change"
	// from "our pipeline's default". Same shape for any future field
	// the pipeline mutates pre-commit.
	loadedFormat := comp.Format
	loadedPoolSize := comp.PoolSize
	loadedPoolSizeMode := comp.PoolSizeMode
	loadedNumberPrefix := comp.NumberPrefix
	loadedStartTime := comp.StartTime
	loadedDate := comp.Date
	loadedRoundRobin := comp.RoundRobin
	loadedKind := comp.Kind
	loadedWithZekken := comp.WithZekkenName
	// loadedCourts is captured further up, before the inheritance resolution.
	loadedTeamSize := comp.TeamSize
	loadedCheckInEnabled := comp.CheckInEnabled
	loadedPoolWinners := comp.PoolWinners
	loadedExtraQualifiers := comp.ExtraQualifiers
	// Note: PoolWinners and ExtraQualifiers drive generatePoolPreviewBracket
	// for mixed-format competitions (mp-9dz: PoolWinners sets the base
	// qualifier count per pool, and ExtraQualifiers drives how many qualifiers
	// each pool sends and the knockout skeleton, so a change during the draw
	// would commit a bracket drawn under the old choice). Both are therefore
	// snapshotted and validated in the atomic commit below, but ONLY for mixed
	// format; for other formats they do not drive generation, so admin's
	// concurrent change is preserved by leaving current alone. Date is
	// snapshotted because the court floor (courtFloorFor) reads it to find the
	// same-day competitions on shared courts. Name and Venue are still NOT
	// snapshotted (UI-only, never read during generation).
	//
	// Roster/seed mtimes. Settings drift is detected via the field-by-
	// field snapshot above; participants and seeds live in separate
	// files and have no per-field snapshot, so use the file mtime as a
	// fingerprint. A concurrent AdminParticipants PUT between our outer
	// Load and the atomic commit below changes participants.csv mtime,
	// if we don't detect it, our generated pools.csv / bracket.json
	// reflect a stale roster while participants.csv on disk has the new
	// one. The transform below aborts the start with a validation error
	// when either file's mtime changed; the operator retries against
	// the fresh roster. FileMtime returns 0 if the file does not exist,
	// which is a valid "no participants yet" state, we snapshot the
	// same 0 and the comparison still works.
	// ParticipantsFingerprint runs the legacy upgrades (state/
	// legacy_upgrade.go, which owns the list and adds to it over time)
	// BEFORE stat'ing, so these mtimes are the post-upgrade files rather
	// than a snapshot the load below could still convert between here and
	// the re-check, which would then read our own one-time rewrite as a
	// concurrent operator write. The upgrade ordering is folded into the
	// store method itself so this call site cannot get it wrong by
	// omission.
	loadedParticipantsMtime, loadedSeedsMtime := e.store.ParticipantsFingerprint(id)

	applyDefaultTeamSize(comp)

	players, err := e.store.LoadParticipantsOpt(id, comp.EffectiveWithZekkenName(), state.LoadParticipantsOpts{
		WithSeeds: true,
		HasIDs:    comp.ParticipantIDsHint(),
	})
	if err != nil {
		return err
	}
	// Exclude participants who have not checked in (mp-w7x), but ONLY when
	// check-in applies to the competition (comp.CheckInApplies: its setting is
	// on and the tournament is not self-run, which has no check-in). The rest
	// of the stack masks checkedIn behind this flag (the viewer derives
	// checkedIn as `checkInEnabled && p.checkedIn`), so a stale/imported
	// checked_in marker on a competition that doesn't use check-in must not
	// silently shrink the field (PR #199 review). When enabled, opt-in
	// semantics still apply (see filterCheckedIn): if nobody is checked in,
	// everyone is included.
	//
	// excludedByCheckIn captures the (name, dojo) identities check-in removes
	// so we can drop their seed assignments too: helper.ApplySeeds errors with
	// "seeded participant not found in main list" for a seed whose player is
	// absent, which would make a competition with a non-checked-in seeded
	// player undrawable.
	//
	// fullRoster is snapshotted BEFORE filterCheckedIn narrows players, so
	// dropSeedAssignments below can resolve a seed assignment against every
	// candidate (checked-in and not), the only way to disambiguate two
	// same-named participants by dojo.
	var excludedByCheckIn map[string]bool
	fullRoster := players
	if comp.CheckInApplies(tourn) {
		excludedByCheckIn = checkInExcludedKeys(players)
		players = filterCheckedIn(players)
	}

	if len(players) == 0 {
		return validationErrorf("There is nobody to draw. Add participants first.")
	}

	seeds, err := e.store.LoadSeeds(id)
	if err != nil {
		// A malformed seed list is the operator's input, not our failure, so it
		// has to reach them as a 400 carrying the reason. Reported as a 500 it
		// reads as "the tool is broken" at exactly the moment they can fix it
		// themselves: the seeding panel saves each rank as it is typed, so
		// entering seed 4 before seeds 1 to 3 leaves a gapped seeds.csv that
		// this refuses to load.
		if errors.Is(err, domain.ErrInvalidSeedAssignments) {
			return wrapValidationErrorf(err, "%s", e.seedingProblem(id, err))
		}
		return err
	}
	// Drop seed assignments for participants removed by check-in (PR #199
	// review) so ApplySeeds doesn't fail on an absent seeded player. Remaining
	// seeds keep their ranks; sparse ranks are handled by the seeding pass.
	seeds = dropSeedAssignments(fullRoster, seeds, excludedByCheckIn)

	// Blank-dojo pre-flight (bc-drwx item 8). helper.ValidateNoBlankIdentity used
	// to be reachable only through the pool distributor (generatePools ->
	// BuildPoolPhaseTreeAware*), so a standalone knockout or Swiss
	// competition over a legacy blank-dojo roster drew silently: neither
	// generateKnockout (helper.StandardSeeding has no dojo opinion at all)
	// nor GenerateSwissRound goes anywhere near the distributor. This is the
	// ONE roster pre-flight, ahead of the format switch below, that covers
	// every format runDrawPipeline can generate -- the distributor's own
	// call to the same function (buildPoolPhaseTreeAwareCore) becomes the
	// assert its doc comment always claimed it was for every caller that
	// reaches it through here.
	if err := helper.ValidateNoBlankIdentity(players); err != nil {
		return validationErrorf("The draw cannot be made: %s", err.Error())
	}

	// Duplicate-team-member pre-flight (bc-tmdup). state.checkTeamMemberNameCollisions
	// (the participant-WRITE floor) grandfathers a pre-existing on-disk
	// duplicate so a live event's check-ins keep working against data that
	// predates the rule -- but that means a duplicate roster could otherwise
	// start cleanly and only surface later, on the first check-in after the
	// competition goes live. This pre-flight is the other half of that pair:
	// the roster reaching here is still fully editable (the competition has
	// not started), so refusing it is always actionable, and no NEW
	// competition can start holding a duplicate in the first place. isTeam
	// mirrors the same Kind/TeamSize discriminator the write-floor check
	// uses (comp.TeamSize is already defaulted above when Kind=="team").
	isTeam := comp.IsTeam()
	if err := helper.ValidateNoDuplicateTeamMembers(players, isTeam); err != nil {
		return validationErrorf("The draw cannot be made: %s", err.Error())
	}

	// Missing-id pre-flight (bc-pnum ruling 1c). Ids are the roster's stable
	// identity for the draw's own output (pools.csv's ID column,
	// SideAID/SideBID on every match, sub-bout winner attribution); the draw
	// is a one-time roster snapshot, so drawing over an id-less row would
	// stamp a blank into those columns permanently. A legacy roster only
	// reaches this state when it predates the id-minting write path and has
	// never been re-saved (helper.ValidateNoMissingParticipantIDs's own doc
	// comment); the remedy is exactly that re-save, named in the message.
	if err := helper.ValidateNoMissingParticipantIDs(players); err != nil {
		return validationErrorf("The draw cannot be made: %s", err.Error())
	}

	// Reserved-name pre-flight (operator decision D22, 2026-11-01). The roster
	// save refuses a name that reads as a bracket placeholder in any case
	// (state.RefuseReservedNames), but a roster written before that rule, or by
	// hand, reaches here without a save: a legacy "pool a-1st" now reads
	// "Pool A-1st", the exact shape the bracket rule
	// (helper.IsReservedParticipantName) takes for an unresolved slot, so the
	// draw would seat a competitor that scoring and advancement read as a
	// placeholder. Like the blank-dojo pre-flight above, it is refused here,
	// naming the competitor, while the roster can still be edited.
	if err := state.RefuseReservedNames(players); err != nil {
		return wrapValidationErrorf(err, "The draw cannot be made: %s; rename this competitor on the Participants page", err.Error())
	}

	// League format: generatePools must produce exactly one pool containing
	// all participants; set it here so the pipeline and the atomic commit
	// below agree.
	applyLeagueSinglePool(comp, len(players))

	// Generate Pools, Bracket, or Swiss round-1. These calls write to other
	// files (pools.csv / bracket.json / pool-matches.csv) via their own
	// per-comp lock acquisitions, so they run OUTSIDE the
	// UpdateCompetitionChanged transform below (re-entering the lock would
	// deadlock).
	//
	// A draw generated from Setup starts with none of an earlier draw's lineups:
	// a competition in Setup holds no draw that stands, so whatever is on disk is
	// the leftover of an attempt that failed after it wrote its matches (the
	// refusal and the drift check below both come after the writes), and the write
	// that saved those matches gave the legacy teams lineups at them and recorded
	// the pairs. This draw reuses the match ids with other pairings, so neither may
	// outlive its draw, as DiscardDraw leaves things. Cleared just before the
	// first write, after every refusal that leaves the files alone.
	clearEarlierDraw := func() error {
		if err := e.store.ClearDrawLineups(id); err != nil {
			return fmt.Errorf("competition %s: failed to clear the lineups of an earlier draw: %w", id, err)
		}
		return nil
	}
	switch comp.Format {
	case state.CompFormatMixed, state.CompFormatLeague:
		// One scan of the other same-day competitions serves the pools and
		// the preview bracket alike. Read before the first write: a court
		// planned past midnight refuses the draw and leaves the files alone.
		courtFloor, err := e.courtFloorFor(comp, tourn)
		if err != nil {
			return err
		}
		if err := clearEarlierDraw(); err != nil {
			return err
		}
		poolMatches, err := e.generatePools(comp, players, seeds, courtFloor)
		if err != nil {
			return err
		}
		// mp-9dz: a mixed (Pools + Knockout) competition feeds a knockout
		// bracket. Generate a PREVIEW bracket (pool-origin placeholder
		// leaves) so the operator sees the elimination structure on the
		// source competition at draw time, mirroring the Excel Tree sheet.
		// League has no knockout stage, so skip it there.
		// Its matches wait for their shiaijo's pools and for the pools they
		// are fed from (FR8), read off the times just given: all lie within a
		// day of the start, so one before it is past midnight.
		if comp.Format == state.CompFormatMixed {
			poolEnds := storedPoolEnds(poolMatches, newDayClock(comp, tourn), true)
			if err := e.generatePoolPreviewBracket(e.store, comp, tourn, knockoutWaitsFrom(poolEnds, comp, courtFloor)); err != nil {
				return err
			}
		}
		comp.Status = state.CompStatusDrawReady
	case state.CompFormatSwiss:
		// Guard 1: SwissCurrentRound already bumped, AdvanceSwissRound ran to
		// completion before StartCompetition was called.
		if comp.SwissCurrentRound != 0 {
			return validationErrorf("Swiss round %d is already made, so this draw cannot be made again.", comp.SwissCurrentRound)
		}
		// Guard 2: pool-matches.csv has matches that have already been acted on
		// (at least one is non-scheduled). AdvanceSwissRound may have written
		// round-1 matches before its UpdateCompetitionChanged round-bump failed,
		// leaving SwissCurrentRound=0 while the CSV has scored/running content.
		// We only block when scoring has started, purely-scheduled entries are
		// safe to overwrite on a retry (StartCompetition itself could have written
		// them in a previous call that then failed inside UpdateCompetitionChanged,
		// and the operator retrying should not be permanently stuck).
		if existing, loadErr := e.store.LoadPoolMatches(id); loadErr != nil {
			return loadErr
		} else {
			for _, m := range existing {
				if m.Status != "" && m.Status != state.MatchStatusScheduled {
					return validationErrorf("This competition already has Swiss matches started or scored, so its draw cannot be made again.")
				}
			}
		}
		r1, err := e.GenerateSwissRound(id, 1)
		if err != nil {
			return err
		}
		if err := clearEarlierDraw(); err != nil {
			return err
		}
		if err := e.store.SavePoolMatches(id, r1); err != nil {
			return err
		}
		comp.SwissCurrentRound = 1
		comp.Status = state.CompStatusDrawReady
	default:
		// A standalone knockout competition (the only remaining knockout case
		// after the derived-knockout path was removed in mp-turx) uses standalone
		// seeding, there is no pool-preview topology to mirror.
		courtFloor, err := e.courtFloorFor(comp, tourn)
		if err != nil {
			return err
		}
		if err := clearEarlierDraw(); err != nil {
			return err
		}
		if err := e.generateKnockout(comp, players, seeds, tourn, courtFloor); err != nil {
			return err
		}
		comp.Status = state.CompStatusDrawReady
	}

	// Atomic commit of the modified competition. The transform
	// re-validates Status under the per-comp lock, if a concurrent
	// StartCompetition won the race and already moved Status to
	// Pools/Knockout, we abort here with a validation error rather
	// than clobbering their result with ours.
	//
	// The transform ALSO re-validates the generation-relevant fields
	// (Format, PoolSize, PoolSizeMode, NumberPrefix, StartTime, Date,
	// RoundRobin, Kind, WithZekkenName, Courts, the exact set
	// listed in the validation block below). If a concurrent settings
	// save changed any of those between our outer Load (the basis
	// for the pools/knockout files we just generated) and this atomic
	// commit, the generated artifacts no longer match the new config,
	// e.g. a Format change from "mixed" to "knockout" would leave
	// pools.csv on disk while Status committed to "knockout". Better
	// to abort with a 409-style conflict than to commit inconsistent
	// state. Note: TeamSize and PoolWinners are deliberately NOT in
	// this set, see the inline comment on the validation block for
	// the rationale.
	//
	// Note: our generated pools.csv / bracket.json have already been
	// written by this point (see pipeline limitations in the function
	// comment), aborting here leaves them as orphaned artifacts that
	// the next successful start overwrites. So are the lineups the
	// round-lineup settlement gave the legacy teams at those matches, and
	// its record of the pairs: the next start clears them before it
	// generates (clearEarlierDraw above). Pre-existing partial-
	// atomicity issue; the fix here only guarantees comp-config
	// consistency.
	if e.beforeStartCommit != nil {
		e.beforeStartCommit(id)
	}
	_, err = e.store.UpdateCompetitionChanged(id, func(current *state.Competition) (*state.Competition, error) {
		if current == nil {
			return nil, notFoundErrorf("competition %s not found (deleted during start)", id)
		}
		if current.Status != state.CompStatusSetup && current.Status != "" {
			return nil, validationErrorf("Somebody else made this competition's draw at the same moment.")
		}
		// Generation-relevant fields must match the SNAPSHOT we
		// generated from (loaded* values captured before the pipeline
		// mutated anything). The list is EXACTLY what
		// generatePools / generateKnockout read:
		//   - Format (decides which generator)
		//   - PoolSize, PoolSizeMode, RoundRobin (pools structure)
		//   - NumberPrefix (player numbering in generatePools; generateKnockout
		//     composes none, its tree is built from names alone)
		//   - StartTime (initial ScheduledAt for generated matches)
		//   - Date (the same-day competitions whose courts set the floor)
		//   - Courts (court labels assigned to generated matches)
		//   - Kind / WithZekkenName (participants loading)
		//   - CheckInEnabled (decides which participants are included)
		// Other config fields (TeamSize, Name, Venue) are NOT
		// validated, they don't drive generation, so admin's concurrent
		// change to them doesn't invalidate the pools.csv / bracket.json we
		// just wrote. Their values are preserved by leaving `current.X` alone
		// in the transform (except TeamSize, see below).
		//
		// PoolWinners and ExtraQualifiers are validated below for mixed format
		// only: they drive how many qualifiers each pool sends and the knockout
		// skeleton (generatePoolPreviewBracket, mp-9dz), so a concurrent change
		// would produce a bracket.json whose shape disagrees with the committed
		// competition settings. For other formats they remain
		// non-generation-relevant and are left unvalidated.
		if current.Format != loadedFormat ||
			current.PoolSize != loadedPoolSize ||
			current.PoolSizeMode != loadedPoolSizeMode ||
			current.NumberPrefix != loadedNumberPrefix ||
			current.StartTime != loadedStartTime ||
			current.Date != loadedDate ||
			current.RoundRobin != loadedRoundRobin ||
			current.Kind != loadedKind ||
			current.WithZekkenName != loadedWithZekken ||
			current.CheckInEnabled != loadedCheckInEnabled ||
			!courtsEqual(current.Courts, loadedCourts) {
			return nil, errSettingsChangedDuringDraw()
		}
		if loadedFormat == state.CompFormatMixed && (current.PoolWinners != loadedPoolWinners || current.ExtraQualifiers != loadedExtraQualifiers) {
			return nil, errSettingsChangedDuringDraw()
		}
		// Participants / seeds drift: detected via file mtime captured
		// at outer Load. A concurrent AdminParticipants PUT between our
		// outer Load and this point would change the file mtime; without
		// this check our generated pools/bracket reflect the stale roster
		// while participants.csv on disk has the new one. Stat is
		// lock-free, so calling FileMtime inside the transform is safe
		// (no deadlock against the per-comp lock UpdateCompetitionChanged
		// holds).
		//
		// Serialization vs concurrent writers: both SaveParticipants and
		// SaveSeeds now acquire the per-comp write lock that
		// UpdateCompetitionChanged holds, so a concurrent write of
		// either file BLOCKS until the transform commits. That closes
		// the race between mtime-check and status-commit (previously
		// SaveSeeds took the store-wide s.mu, a different mutex from
		// the per-comp lock, leaving a microsecond window where a seed
		// save could land between our check and our commit, persisting
		// status=Pools alongside seeds.csv content the engine never
		// read). See seeds.go for the locking-strategy rationale.
		//
		// Remaining caveat: a write that lands AFTER this check but
		// BEFORE the transform commit still races with our pipeline.
		// The mtime check shrinks the window from "outer Load → commit"
		// which is acceptable in practice (microseconds of CPU +
		// filesystem latency).
		if e.store.FileMtime(id, "participants.csv") != loadedParticipantsMtime ||
			e.store.FileMtime(id, "seeds.csv") != loadedSeedsMtime {
			return nil, validationErrorf("The participants or the seeds changed while the draw was being made. Make the draw again.")
		}
		// TeamSize handling: not in the drift validation above
		// because it doesn't drive generation. If admin DIDN'T
		// concurrently change it (current == loaded), apply our
		// pipeline's value, which may be the loaded value unchanged
		// OR the auto-default 5 for team comps that started with 0.
		// If admin DID concurrently change it (current != loaded),
		// preserve their change, leaving current.TeamSize alone.
		// Pre-fix this line was `current.TeamSize = comp.TeamSize`
		// unconditionally, which clobbered admin's concurrent change
		// AND the validation list (including TeamSize) rejected the
		// race instead of merging. Both were wrong: the right answer
		// is to merge admin's concurrent change with our pipeline's
		// default in the no-drift direction only.
		if current.TeamSize == loadedTeamSize {
			current.TeamSize = comp.TeamSize
		}
		// League format: mirror the single-pool invariant applied above
		// (comp.PoolSize = len(players), comp.RoundRobin = true) into the
		// persisted config. Same merge logic as TeamSize: if admin didn't
		// concurrently change the field (current == loaded), apply our
		// pipeline's overridden value; if they did, the conflict check
		// above already returned an error before we reach this block, so
		// the guard is always true here, it's kept for symmetry.
		if comp.Format == state.CompFormatLeague {
			if current.PoolSize == loadedPoolSize {
				current.PoolSize = comp.PoolSize
			}
			if current.RoundRobin == loadedRoundRobin {
				current.RoundRobin = true
			}
		}
		// Persist a materialised allocation. When the stored list was empty the
		// pipeline inherited the tournament's shiaijo and stamped every
		// generated match with those labels; leaving config.md empty would
		// leave the settings screen claiming the competition has no shiaijo
		// while its matches name three, and the next draw would silently
		// re-derive against whatever the venue looks like by then. The drift
		// check above already established current.Courts == loadedCourts (the
		// RAW stored list), so this only ever writes the resolution of a list
		// nobody changed underneath us. It is a no-op when courts were stored.
		current.Courts = comp.Courts
		current.Status = comp.Status
		current.DrawHidden = true
		if comp.Format == state.CompFormatSwiss {
			current.SwissCurrentRound = comp.SwissCurrentRound
		}
		// HasParticipantIDs is auto-managed (saveCompetitionWithPlayers
		// sets it to true when Players is non-empty) and not exposed in
		// the admin UI as an editable field. Pre-fix this was an
		// UNCONDITIONAL restore from the outer-Load snapshot
		// (current.HasParticipantIDs = comp.HasParticipantIDs), which
		// reverted any concurrent PUT that flipped the flag to true
		// (e.g. AdminParticipants persisting a UUID roster in parallel
		// with this start). Combined with the no-roster-rewrite path
		// NOT rewriting participants.csv, the result was a UUID file
		// on disk paired with a HasParticipantIDs=false metadata flag,
		// and the list-view's HasIDs hint would then misparse the
		// UUID as part of each player's Name.
		//
		// The participants/seeds drift check above already aborts the
		// start when participants.csv mtime changed, so a concurrent
		// PUT is rejected before we reach this point. Defense in depth:
		// preserve the fresh `current.HasParticipantIDs` (loaded inside
		// the transform) by NOT overwriting it from the snapshot.
		return current, nil
	})
	if err != nil {
		return err
	}

	return nil
}
