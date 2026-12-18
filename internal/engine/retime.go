package engine

import (
	"errors"
	"fmt"
	"slices"
	"sort"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// Re-timing a drawn competition (DR1, DR2, DR3). When the organiser changes
// the date or the start time of a competition that is already drawn, its
// matches move with it: every pool, league, bracket and bronze match is
// re-slotted by the draw's own assigners at the new day and start, in the
// order they are stored, so pairings, courts and ids never change and only
// ScheduledAt does. The transaction body calls no public Store method (they
// would deadlock); what it needs from the store (the tournament and the
// court floors) is read by the caller beforehand, see ReadRetimeInputs.

var (
	// ErrRetimeNotDrawReady is returned for a competition that is not in the
	// draw-ready state: a started competition is never re-timed.
	ErrRetimeNotDrawReady = errors.New("only a competition that is drawn and not started can be re-timed")
	// ErrRetimeUnavailable is returned when a league's stored match order
	// cannot be replayed: a match has a side with no participant id, so who
	// rests when cannot be told (replayLeague). Nothing is written.
	ErrRetimeUnavailable = errors.New("this competition's match order could not be read back, so its matches were not moved")
	// ErrUndoStale is returned by a restore when a listed match no longer
	// holds the time the move gave it. Nothing is written.
	ErrUndoStale = errors.New("changed since the move; undo not applied")
	// ErrRestoreUnknownMatch is returned by a restore that names a match the
	// competition does not hold. Nothing is written.
	ErrRestoreUnknownMatch = errors.New("restore names a match this competition does not hold")
	// ErrRestoreBadTime is returned by a restore whose time to put back is
	// neither empty nor an "HH:MM" clock. Nothing is written.
	ErrRestoreBadTime = errors.New("restore names a match time that is not HH:MM")
	// ErrRestoreDuplicateMatch is returned by a restore that names one match
	// twice: which of its times to put back would be ambiguous. Nothing is
	// written.
	ErrRestoreDuplicateMatch = errors.New("restore names a match more than once")
	// ErrRetimePastMidnight is returned when the new day and start would carry a
	// match past midnight: a match time is a bare "HH:MM", so it would read as
	// an early-morning time and sort first in the court queue. Nothing is
	// written.
	ErrRetimePastMidnight = errors.New("the new day and start would run some matches past midnight")
	// ErrRetimeFloorChanged is returned when another competition changed
	// between reading the court floors and the re-time's transaction, or a
	// match of this one was moved to a shiaijo whose floor was not read, so the
	// floors it would schedule from may be stale. Nothing is written.
	ErrRetimeFloorChanged = errors.New("another competition changed while this one was being moved")
)

// MatchTimeChange is one match whose ScheduledAt a re-time changed. Was and
// Now are ScheduledAt strings.
type MatchTimeChange struct {
	MatchID string `json:"matchId"`
	Was     string `json:"was"`
	Now     string `json:"now"`
}

// RetimeCourt is one shiaijo's span before and after a re-time, in minutes
// from midnight (an end can be 1440 or more for a finish past midnight).
type RetimeCourt struct {
	Court    string `json:"court"`
	OldStart int    `json:"oldStart"`
	OldEnd   int    `json:"oldEnd"`
	NewStart int    `json:"newStart"`
	NewEnd   int    `json:"newEnd"`
}

// RetimeOutcome is what a re-time, or its dry run, found.
type RetimeOutcome struct {
	// AnyChange is true when at least one match time differs.
	AnyChange bool `json:"anyChange"`
	// MatchCount is the number of matches still to be played in the draw.
	MatchCount int `json:"matchCount"`
	// NotFreshCount is the number of matches whose stored time differs from
	// what a re-time at the competition's CURRENT day and start would give:
	// a time set by hand, a pause added or changed, or another competition
	// moved since the draw (DR2: nothing is stored to tell them apart).
	NotFreshCount int `json:"notFreshCount"`
	// Courts holds one span per shiaijo that has a match to play, sorted by
	// label.
	Courts []RetimeCourt `json:"courts"`
	// Changes lists every match whose time changed, with its time before and
	// after. The save carries it back as the exact Undo (DR3).
	Changes []MatchTimeChange `json:"-"`
}

// NewWindows gives each shiaijo's span after the re-time as a court window, so
// the move preview judges a clash where the matches would go (ClashingCourts).
func (o RetimeOutcome) NewWindows() map[string]state.CourtWindow {
	windows := make(map[string]state.CourtWindow, len(o.Courts))
	for _, c := range o.Courts {
		windows[c.Court] = state.CourtWindow{Start: c.NewStart, End: c.NewEnd}
	}
	return windows
}

// RetimeInputs is what a re-time reads from the store. It is read BEFORE the
// store lock is taken, because a transaction may not call a public Store
// method.
type RetimeInputs struct {
	Tournament *state.Tournament
	// OldFloor is the court floor for the competition as it is stored now
	// (its current day, start and shiaijo). It is used only to count the
	// matches that no longer hold a fresh time.
	OldFloor map[string]time.Time
	// NewFloor is the court floor for the competition as it will be (the new
	// day, start and shiaijo).
	NewFloor map[string]time.Time
	// Courts are the shiaijo NewFloor was read for: the competition's own
	// and every one its matches were on at the read, a match moved there by
	// hand included. A match found on any other is ErrRetimeFloorChanged.
	Courts []string
	// Floor is taken before the floors are read; RetimeDrawTx asks it under
	// the competition's lock and refuses when another competition changed.
	Floor state.FloorToken
}

// ReadRetimeInputs reads the tournament and both court floors for a re-time
// of oldComp (as stored) into newComp (as it will be). The floors are read on
// the competition's shiaijo and on every shiaijo its stored matches are on, so
// a match moved by hand to another shiaijo is timed after whatever else runs
// there.
func (e *Engine) ReadRetimeInputs(oldComp, newComp *state.Competition) (RetimeInputs, error) {
	// Taken before anything is read, so a change landing during the reads is
	// seen by the transaction's check.
	token, err := e.store.TakeFloorToken(oldComp.ID)
	if err != nil {
		return RetimeInputs{}, err
	}
	tournament, err := e.store.LoadTournament()
	if err != nil {
		return RetimeInputs{}, err
	}
	pool, err := e.store.LoadPoolMatches(oldComp.ID)
	if err != nil {
		return RetimeInputs{}, err
	}
	var bracket *state.Bracket
	if newComp.IsKnockoutEnabled() {
		if bracket, err = e.store.LoadBracket(oldComp.ID); err != nil {
			return RetimeInputs{}, err
		}
	}
	drawn := matchCourts(scheduledRows(pool, bracket))
	oldFloor, _, err := e.floorOnCourts(oldComp, tournament, drawn)
	if err != nil {
		return RetimeInputs{}, err
	}
	newFloor, newCourts, err := e.floorOnCourts(newComp, tournament, drawn)
	if err != nil {
		return RetimeInputs{}, err
	}
	return RetimeInputs{Tournament: tournament, OldFloor: oldFloor, NewFloor: newFloor, Courts: newCourts, Floor: token}, nil
}

// floorOnCourts is comp's court floor on its own shiaijo (as the draw
// resolves them) and on drawn, and the shiaijo it was read for.
func (e *Engine) floorOnCourts(comp *state.Competition, tournament *state.Tournament, drawn []string) (map[string]time.Time, []string, error) {
	onCourts := *comp
	onCourts.Courts = withCourts(InheritedDrawCourts(comp.Courts, tournament), drawn)
	floor, err := e.courtFloorFor(&onCourts, tournament)
	return floor, onCourts.Courts, err
}

// withCourts returns a new slice with courts followed by each shiaijo in extra
// that is not already there.
func withCourts(courts, extra []string) []string {
	out := append([]string(nil), courts...)
	for _, c := range extra {
		if !slices.Contains(out, c) {
			out = append(out, c)
		}
	}
	return out
}

// matchCourts is every shiaijo the rows are on, in order, each once.
func matchCourts(rows []scheduledRow) []string {
	var courts []string
	for _, r := range rows {
		if r.court != "" && !slices.Contains(courts, r.court) {
			courts = append(courts, r.court)
		}
	}
	return courts
}

// RetimePreview is the dry run of RetimeDrawTx: what a save would change,
// with nothing written.
func (e *Engine) RetimePreview(oldComp, newComp *state.Competition) (RetimeOutcome, error) {
	in, err := e.ReadRetimeInputs(oldComp, newComp)
	if err != nil {
		return RetimeOutcome{}, err
	}
	pool, err := e.store.LoadPoolMatches(oldComp.ID)
	if err != nil {
		return RetimeOutcome{}, err
	}
	var bracket *state.Bracket
	if newComp.IsKnockoutEnabled() {
		if bracket, err = e.store.LoadBracket(oldComp.ID); err != nil {
			return RetimeOutcome{}, err
		}
	}
	_, _, out, err := planRetime(pool, bracket, oldComp, newComp, in)
	return out, err
}

// RetimeDrawTx re-times the drawn competition's matches from oldComp's day and
// start to newComp's, inside the caller's transaction, and saves them only
// when a time changed. Ids, pairings, courts and order are never touched.
func RetimeDrawTx(tx state.StoreTx, oldComp, newComp *state.Competition, in RetimeInputs) (RetimeOutcome, error) {
	// The floors were read before this competition's lock was taken: another
	// competition re-timed or drawn onto the same shiaijo since would leave
	// them stale, and the matches written from them would overlap its own.
	current, err := in.Floor.Current()
	if err != nil {
		return RetimeOutcome{}, err
	}
	if !current {
		return RetimeOutcome{}, ErrRetimeFloorChanged
	}
	pool, err := tx.LoadPoolMatches(newComp.ID)
	if err != nil {
		return RetimeOutcome{}, err
	}
	var bracket *state.Bracket
	if newComp.IsKnockoutEnabled() {
		if bracket, err = tx.LoadBracket(newComp.ID); err != nil {
			return RetimeOutcome{}, err
		}
	}
	newPool, newBracket, out, err := planRetime(pool, bracket, oldComp, newComp, in)
	if err != nil {
		return RetimeOutcome{}, err
	}
	if !out.AnyChange {
		return out, nil
	}
	// A file the draw never made (no pool matches in a knockout, no bracket in a
	// league) is not created by a re-time.
	if len(newPool) > 0 {
		if err := tx.SavePoolMatches(newComp.ID, newPool); err != nil {
			return RetimeOutcome{}, err
		}
	}
	if newBracket != nil {
		if err := tx.SaveBracket(newComp.ID, newBracket); err != nil {
			return RetimeOutcome{}, err
		}
	}
	return out, nil
}

// RestoreMatchTimesTx puts back the times a move changed (the exact Undo,
// DR3). It checks every listed match first: each must exist, be listed once, still hold the
// time the move gave it, and have a time to put back that is empty or an
// "HH:MM" clock, else nothing is written.
func RestoreMatchTimesTx(tx state.StoreTx, comp *state.Competition, restore []MatchTimeChange) error {
	if comp.Status != state.CompStatusDrawReady {
		return ErrRetimeNotDrawReady
	}
	if len(restore) == 0 {
		return nil
	}
	pool, err := tx.LoadPoolMatches(comp.ID)
	if err != nil {
		return err
	}
	var bracket *state.Bracket
	if comp.IsKnockoutEnabled() {
		if bracket, err = tx.LoadBracket(comp.ID); err != nil {
			return err
		}
	}
	slots := map[string]*string{}
	for i := range pool {
		slots[pool[i].ID] = &pool[i].ScheduledAt
	}
	if bracket != nil {
		for r := range bracket.Rounds {
			for i := range bracket.Rounds[r] {
				slots[bracket.Rounds[r][i].ID] = &bracket.Rounds[r][i].ScheduledAt
			}
		}
		if bracket.ThirdPlaceMatch != nil {
			slots[bracket.ThirdPlaceMatch.ID] = &bracket.ThirdPlaceMatch.ScheduledAt
		}
	}
	seen := make(map[string]bool, len(restore))
	for _, ch := range restore {
		at, ok := slots[ch.MatchID]
		if !ok {
			return fmt.Errorf("%w: %q", ErrRestoreUnknownMatch, ch.MatchID)
		}
		if seen[ch.MatchID] {
			return fmt.Errorf("%w: %q", ErrRestoreDuplicateMatch, ch.MatchID)
		}
		seen[ch.MatchID] = true
		// Every re-time gives every match a time, so a change it answered
		// always names a clock time as Now. An empty Now would match a match
		// holding no time and schedule it.
		if _, ok := state.ParseClockMinutes(ch.Now); !ok {
			return fmt.Errorf("%w: %q", ErrRestoreBadTime, ch.Now)
		}
		if *at != ch.Now {
			return ErrUndoStale
		}
		if _, ok := state.ParseClockMinutes(ch.Was); ch.Was != "" && !ok {
			return fmt.Errorf("%w: %q", ErrRestoreBadTime, ch.Was)
		}
	}
	for _, ch := range restore {
		*slots[ch.MatchID] = ch.Was
	}
	if len(pool) > 0 {
		if err := tx.SavePoolMatches(comp.ID, pool); err != nil {
			return err
		}
	}
	if bracket != nil {
		return tx.SaveBracket(comp.ID, bracket)
	}
	return nil
}

// planRetime is the one body behind the dry run and the save. It works on
// copies of what it is given and returns the re-timed pool matches and
// bracket (nil when there is none) with the outcome.
func planRetime(pool []state.MatchResult, bracket *state.Bracket, oldComp, newComp *state.Competition, in RetimeInputs) ([]state.MatchResult, *state.Bracket, RetimeOutcome, error) {
	if oldComp.Status != state.CompStatusDrawReady || newComp.Status != state.CompStatusDrawReady {
		return nil, nil, RetimeOutcome{}, ErrRetimeNotDrawReady
	}
	// A match moved since the floors were read to a shiaijo they were not read
	// for would be timed with no regard to what runs there.
	for _, c := range matchCourts(scheduledRows(pool, bracket)) {
		if !slices.Contains(in.Courts, c) {
			return nil, nil, RetimeOutcome{}, ErrRetimeFloorChanged
		}
	}
	newPool, newBracket, newWraps, err := freshTimes(pool, bracket, newComp, in.Tournament, in.NewFloor)
	if err != nil {
		return nil, nil, RetimeOutcome{}, err
	}
	oldPool, oldBracket, _, err := freshTimes(pool, bracket, oldComp, in.Tournament, in.OldFloor)
	if err != nil {
		return nil, nil, RetimeOutcome{}, err
	}

	stored := scheduledRows(pool, bracket)
	moved := scheduledRows(newPool, newBracket)
	if newWraps || wrapsPastMidnight(moved, newComp) {
		return nil, nil, RetimeOutcome{}, ErrRetimePastMidnight
	}
	fresh := scheduledRows(oldPool, oldBracket)

	var out RetimeOutcome
	for i := range stored {
		if stored[i].at != moved[i].at {
			out.Changes = append(out.Changes, MatchTimeChange{MatchID: stored[i].id, Was: stored[i].at, Now: moved[i].at})
		}
		if stored[i].at != fresh[i].at {
			out.NotFreshCount++
		}
	}
	out.AnyChange = len(out.Changes) > 0
	poolMin, knockoutMin := SlotMinutes(newComp, in.Tournament)
	out.MatchCount, out.Courts = retimeCourts(stored, moved, poolMin, knockoutMin)
	return newPool, newBracket, out, nil
}

// freshTimes copies the stored matches and gives the copies the times a draw
// at comp's day and start would give them, by the draw's own assigners and in
// the draw's own order, on the shiaijo the draw used (InheritedDrawCourts, as
// runDrawPipeline resolves them). wraps reports whether some match would start
// on the next day: the assigners' cursors keep the day a bare "HH:MM" loses.
func freshTimes(pool []state.MatchResult, bracket *state.Bracket, comp *state.Competition, tournament *state.Tournament, floor map[string]time.Time) (newPool []state.MatchResult, newBracket *state.Bracket, wraps bool, err error) {
	drawn := *comp
	drawn.Courts = InheritedDrawCourts(comp.Courts, tournament)
	comp = &drawn
	clock := newDayClock(comp, tournament)
	nextDay := time.Date(clock.start.Year(), clock.start.Month(), clock.start.Day()+1, 0, 0, 0, 0, clock.start.Location())
	// Every assigner returns each court's end after its last slot: a court's
	// last match starts one slot before it.
	startsNextDay := func(ends clockEnds, knockout bool) bool {
		return !ends.latest(clock.start).Add(-clock.slot(knockout)).Before(nextDay)
	}

	newPool = append([]state.MatchResult(nil), pool...)
	var poolEnds clockEnds
	if comp.Format == state.CompFormatLeague {
		newPool, _, poolEnds, err = replayLeague(newPool, comp.Courts, clock, floor)
		if err != nil {
			return nil, nil, false, err
		}
	} else {
		newPool, poolEnds = assignPoolMatchSlotsFrom(newPool, clock, floor)
	}
	wraps = len(newPool) > 0 && startsNextDay(poolEnds, false)
	if bracket == nil || len(bracket.Rounds) == 0 {
		return newPool, nil, wraps, nil
	}
	newBracket = copyBracketForRetime(bracket)
	// The knockout waits for each shiaijo's pools and for the matches and pools
	// that feed each match (FR8), on the clock the pools were just timed on, so
	// pools that run past midnight keep it after them. The shiaijo the knockout
	// matches are on each wait too, so a match moved by hand to an idle shiaijo
	// is not held by another shiaijo's floor.
	waitsFor := *comp
	waitsFor.Courts = withCourts(comp.Courts, matchCourts(scheduledRows(nil, newBracket)))
	bracketEnds := assignKnockoutSlots(newBracket.Rounds, clock, knockoutWaitsFrom(poolEnds, &waitsFor, floor))
	wraps = wraps || (len(bracketEnds.courts) > 0 && startsNextDay(bracketEnds, true))
	if newBracket.ThirdPlaceMatch != nil {
		// On the final's shiaijo the bronze pushes the final one slot later,
		// past any pause; on its own shiaijo the bronze skips that shiaijo's
		// pauses. Either start can leave the day after the rounds check above.
		finalStart, bronzeStart := scheduleBronzeOn(newBracket, clock)
		if (!finalStart.IsZero() && !finalStart.Before(nextDay)) || (!bronzeStart.IsZero() && !bronzeStart.Before(nextDay)) {
			wraps = true
		}
	}
	return newPool, newBracket, wraps, nil
}

// copyBracketForRetime copies the parts of a bracket a re-time writes (the
// matches' ScheduledAt) so the original stays as it was.
func copyBracketForRetime(b *state.Bracket) *state.Bracket {
	cp := *b
	cp.Rounds = make([][]state.BracketMatch, len(b.Rounds))
	for r := range b.Rounds {
		cp.Rounds[r] = append([]state.BracketMatch(nil), b.Rounds[r]...)
	}
	if b.ThirdPlaceMatch != nil {
		bronze := *b.ThirdPlaceMatch
		cp.ThirdPlaceMatch = &bronze
	}
	return &cp
}

// scheduledRow is a match's id, court, time and whether it is still to be
// played, in the order the store keeps them: pool matches, bracket rounds,
// then the bronze match.
type scheduledRow struct {
	id        string
	court     string
	at        string
	toPlay    bool
	inBracket bool
}

// wrapsPastMidnight reports whether a re-timed match reads earlier than the
// day's first possible start. The assigners only move a time forward from that
// start, so such a time is one that ran past 24:00 and wrapped to "00:xx".
func wrapsPastMidnight(rows []scheduledRow, comp *state.Competition) bool {
	dayStart := parseClockHHMM(comp.StartTime)
	first := dayStart.Hour()*60 + dayStart.Minute()
	for _, r := range rows {
		if mins, ok := state.ParseClockMinutes(r.at); ok && mins < first {
			return true
		}
	}
	return false
}

func scheduledRows(pool []state.MatchResult, bracket *state.Bracket) []scheduledRow {
	rows := make([]scheduledRow, 0, len(pool))
	for _, m := range pool {
		rows = append(rows, scheduledRow{id: m.ID, court: m.Court, at: m.ScheduledAt, toPlay: m.Status == state.MatchStatusScheduled})
	}
	if bracket != nil {
		for _, round := range bracket.Rounds {
			for _, m := range round {
				rows = append(rows, scheduledRow{id: m.ID, court: m.Court, at: m.ScheduledAt, toPlay: m.Status == state.MatchStatusScheduled, inBracket: true})
			}
		}
		if m := bracket.ThirdPlaceMatch; m != nil {
			rows = append(rows, scheduledRow{id: m.ID, court: m.Court, at: m.ScheduledAt, toPlay: m.Status == state.MatchStatusScheduled, inBracket: true})
		}
	}
	return rows
}

// retimeCourts counts the matches still to be played and gives each shiaijo's
// span before (old) and after (moved), in minutes from midnight. old and moved
// list the same matches in the same order.
func retimeCourts(old, moved []scheduledRow, poolMin, knockoutMin int) (int, []RetimeCourt) {
	type span struct {
		set              bool
		oldStart, oldEnd int
		newStart, newEnd int
	}
	spans := map[string]*span{}
	count := 0
	for i := range old {
		if !old[i].toPlay {
			continue
		}
		before, okBefore := state.ParseClockMinutes(old[i].at)
		after, okAfter := state.ParseClockMinutes(moved[i].at)
		if !okBefore || !okAfter {
			continue
		}
		count++
		length := poolMin
		if old[i].inBracket {
			length = knockoutMin
		}
		s := spans[old[i].court]
		if s == nil {
			s = &span{oldStart: before, oldEnd: before + length, newStart: after, newEnd: after + length, set: true}
			spans[old[i].court] = s
			continue
		}
		s.oldStart = min(s.oldStart, before)
		s.oldEnd = max(s.oldEnd, before+length)
		s.newStart = min(s.newStart, after)
		s.newEnd = max(s.newEnd, after+length)
	}
	courts := make([]RetimeCourt, 0, len(spans))
	for court, s := range spans {
		courts = append(courts, RetimeCourt{Court: court, OldStart: s.oldStart, OldEnd: s.oldEnd, NewStart: s.newStart, NewEnd: s.newEnd})
	}
	sort.Slice(courts, func(i, j int) bool { return courts[i].Court < courts[j].Court })
	return count, courts
}
