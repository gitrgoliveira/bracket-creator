package engine

import (
	"math"
	"sort"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// scheduleClockLayout is the only time format used here. Wire format
// is HH:MM (24h), with a zero-valued date so we operate purely on
// minutes-of-day arithmetic. T150 / T151.
const scheduleClockLayout = state.ScheduledAtLayout

// defaultPerMatchClockSeconds is the fallback on-clock seconds per
// match when a competition carries no configured per-phase or legacy
// duration (e.g. an unconfigured comp loaded under
// ApplyCompetitionDefaults). 180s (3 minutes) is a reasonable nominal
// value that keeps the slot loop progressing rather than collapsing to
// zero-duration steps; it is only an estimate anchor, not a regulation
// match time.
const defaultPerMatchClockSeconds = 180

// perMatchElapsedMinutes returns the elapsed minutes a single match
// should occupy on a court given the competition/tournament tuning.
// Pool and knockout matches read their own per-phase clock duration
// (FR-053); team matches scale by bout count plus inter-bout
// transitions (FR-058).
//
// The kachinuki branch uses comp.TeamSize as the NOMINAL bout count
// for slot planning. Note this is kachinuki's BEST case (a sweep is
// exactly N bouts; attrition can run to 2N-1), so slots are optimistic
// for kachinuki; EstimateForCounts surfaces the full best/avg/worst
// range via perMatchElapsedMinutesBouts (mp-gmcg). Documented
// trade-off; T150.
func perMatchElapsedMinutes(comp *state.Competition, tournament *state.Tournament, isKnockout bool) int {
	// Team match branch. comp.TeamSize == 0 means individual; >0
	// means a per-bout calculation (see function doc for kachinuki).
	bouts := 0.0
	// Narrower than IsTeam() on purpose: a hand-edited TeamSize on a
	// competition whose Kind is not "team" keeps the individual timing.
	if comp != nil && comp.Kind == "team" && comp.TeamSize > 0 {
		bouts = float64(comp.TeamSize)
	}
	return perMatchElapsedMinutesBouts(comp, tournament, isKnockout, bouts)
}

// SlotMinutes returns the planned minutes one pool-phase match and one
// knockout match of comp occupy on a court; request-time, never stored;
// nil tournament is tolerated (perMatchElapsedMinutes handles it).
func SlotMinutes(comp *state.Competition, tournament *state.Tournament) (pool, knockout int) {
	f := slotMinutesFor(tournament)
	return f(comp, false), f(comp, true)
}

// perMatchElapsedMinutesBouts is perMatchElapsedMinutes with an explicit
// (possibly fractional) bout count, so EstimateForCounts can price the
// kachinuki best/avg/worst scenarios (mp-gmcg) with the exact same
// clock/multiplier/floor rules as the nominal path.
func perMatchElapsedMinutesBouts(comp *state.Competition, tournament *state.Tournament, isKnockout bool, bouts float64) int {
	if comp == nil {
		// No competition to tune from: anchor on the bare default clock,
		// without the multiplier (preserves the pre-seconds behavior).
		return defaultPerMatchClockSeconds / 60
	}

	clockSec := comp.PoolMatchDurationSeconds
	if isKnockout {
		clockSec = comp.KnockoutMatchDurationSeconds
	}
	if clockSec <= 0 {
		clockSec = defaultPerMatchClockSeconds
	}
	// Convert to fractional minutes before the multiplier so sub-minute
	// clock durations (e.g. 150s = 2m30s) survive into the estimate; the
	// final per-match elapsed value is rounded to whole minutes because
	// slot times are minute-granular (HH:MM).
	clockMin := float64(clockSec) / 60.0

	multiplier := tournamentMultiplier(tournament)

	// Delegate to the shared pure core so this function and
	// EstimateSchedule stay in exact agreement (FR-059).
	per := int(math.Round(perMatchElapsedBouts(clockMin, multiplier, bouts)))
	// A configured positive duration must occupy at least one slot minute.
	// Sub-minute clocks (e.g. 15s * 1.5 = 0.375 → rounds to 0) would otherwise
	// advance the court cursor by 0 and stack every match at the same time.
	// clockSec is always > 0 here (defaulted above), so this floor only lifts
	// genuine round-to-zero cases, never the nil/default path (which returns
	// earlier).
	if per < 1 {
		per = 1
	}
	return per
}

// ParseDurationMinutes converts a Go-style duration string ("30m",
// "1h", "1h30m") to whole minutes. Empty string returns 0 (no pause
// configured). Unparseable strings return 0, we treat invalid
// tournament configs as "no pause" rather than failing the whole
// match-generation pipeline; the operator notices the missing skip
// in the rendered schedule. T151.
func ParseDurationMinutes(s string) int {
	if s == "" {
		return 0
	}
	d, err := time.ParseDuration(s)
	if err != nil {
		return 0
	}
	if d <= 0 {
		return 0
	}
	// Round to nearest minute. ParseDuration accepts sub-minute
	// units but we operate at minute resolution on the wire.
	return int(math.Round(d.Minutes()))
}

// ParseClockTime parses a strict 24-hour "HH:MM" (or "H:MM") clock time into time.Time.
func ParseClockTime(s string) (time.Time, error) {
	if len(s) == 4 && s[1] == ':' {
		s = "0" + s
	}
	return time.Parse(scheduleClockLayout, s)
}

// parseClockHHMM parses the "HH:MM" wire format used by
// Competition.StartTime into a time.Time anchored to the zero date.
// The date doesn't matter for the loop, we only consume the time-of-
// day on output via t.Format(scheduleClockLayout). Falls back to
// 09:00 when the input is empty or malformed; this matches the test
// fixture defaults and keeps slot assignment from collapsing.
func parseClockHHMM(s string) time.Time {
	if s == "" {
		return defaultClockStart
	}
	t, err := time.Parse(scheduleClockLayout, s)
	if err != nil {
		return defaultClockStart
	}
	return t
}

// defaultClockStart is 09:00 as time.Parse(scheduleClockLayout, "09:00")
// answers it: a time of day on the zero date, in UTC.
var defaultClockStart = time.Date(0, time.January, 1, 9, 0, 0, 0, time.UTC)

// breakWindow is one pause's window on a day, with the pause it came from, so
// the clock can ask which shiaijo it holds (Tournament.PauseHolds). A window
// built with no pause holds every shiaijo.
type breakWindow struct {
	start, end time.Time
	pause      state.Pause
}

// dayBreaks returns the pauses the schedule works around on the competition's
// day: the drawn windows (pauseWindows) of the pauses that stop matches
// (state.Pause.StopsMatches). A pause whose matches go on through it is drawn
// on the calendar but moves no slot, estimate or retime.
func dayBreaks(tournament *state.Tournament, date string) []breakWindow {
	return pauseWindows(tournament, date, state.Pause.StopsMatches)
}

// pauseWindows returns the drawn windows of the pauses keep accepts on the
// competition's day, sorted by start:
// every pause with Day 0, plus those whose Day equals the day index of date
// (pauseDayIndex: the 1-based position of the trimmed date in tournament.Days();
// an empty date, or any date in an undated tournament, is Day 1; a date not in
// Days() gets only the Day 0 pauses).
// nil tournament gives nil; pausesOnDay says which rows are dropped.
func pauseWindows(tournament *state.Tournament, date string, keep func(state.Pause) bool) []breakWindow {
	if tournament == nil {
		return nil
	}
	return pausesOnDay(tournament.Pauses, pauseDayIndex(tournament.Days(), date), pauseDayCount(tournament), keep)
}

// pauseDayIndex is the day a pause's Day is compared with for date: its 1-based
// position in days (tournament.Days()), trimmed as PlaceCompetition trims it, 1
// for an empty date or an undated tournament (no days, which calendarDays also
// runs as Day 1), and 0 for a date that is not one of the days. The rule is
// state.DayIndex, which the ceremony upgrade shares.
func pauseDayIndex(days []string, date string) int {
	return state.DayIndex(days, date)
}

// pauseDayCount is the tournament's day count as a pause's Day is checked
// against it: at least 1.
func pauseDayCount(tournament *state.Tournament) int {
	if tournament.DurationDays < 1 {
		return 1
	}
	return tournament.DurationDays
}

// pausesOnDay returns, sorted by start, the windows of the pauses keep accepts
// whose Day is 0 or dayIdx. Drop incomplete rows: a Start that is not a strict
// "HH:MM" (or "H:MM") clock, a Length that ParseDurationMinutes turns into 0.
// Pauses with a Day greater than dayCount never match, so they are ignored. The
// times are on the same reference date parseClockHHMM uses so they compare with
// the cursors.
func pausesOnDay(pauses []state.Pause, dayIdx, dayCount int, keep func(state.Pause) bool) []breakWindow {
	var breaks []breakWindow
	for _, p := range pauses {
		if !keep(p) {
			continue
		}
		if p.Day < 0 || p.Day > dayCount {
			continue
		}
		if p.Day != 0 && p.Day != dayIdx {
			continue
		}
		start, err := ParseClockTime(p.Start)
		if err != nil {
			continue
		}
		lengthMin := ParseDurationMinutes(p.Length)
		if lengthMin <= 0 {
			continue
		}
		end := start.Add(time.Duration(lengthMin) * time.Minute)
		breaks = append(breaks, breakWindow{start: start, end: end, pause: p})
	}
	sort.SliceStable(breaks, func(i, j int) bool {
		return breaks[i].start.Before(breaks[j].start)
	})
	return breaks
}

// anyPause is the keep of the windows the calendar draws: every pause, whether
// or not matches stop for it.
func anyPause(state.Pause) bool { return true }

// skipBreaks pushes t past any pause window it falls inside: while t lies
// inside some break (!t.Before(b.start) && t.Before(b.end)), move t to that
// break's end; repeat until no break holds t (a fixed point), so overlapping
// or touching pauses count as one with no merge code.
func skipBreaks(t time.Time, breaks []breakWindow) time.Time {
	return skipWindows(t, breaks, nil)
}

// skipWindows is skipBreaks over the windows holds accepts (every window when
// holds is nil). The fixed point is the first time at or after t that no
// accepted window holds, since t only ever moves to the end of a window it
// lies inside.
func skipWindows(t time.Time, breaks []breakWindow, holds func(breakWindow) bool) time.Time {
	for {
		moved := false
		for _, b := range breaks {
			if holds != nil && !holds(b) {
				continue
			}
			if !t.Before(b.start) && t.Before(b.end) {
				t = b.end
				moved = true
				break
			}
		}
		if !moved {
			return t
		}
	}
}

// dayClock is the day one competition's matches are timed on: the one value
// every slot assigner takes instead of the competition and the tournament. It
// holds the start, the pauses that stop matches on the competition's day (each
// with the shiaijo it holds, Tournament.PauseHolds), and the minutes one pool
// match and one knockout match take.
// Times on it are parseClockHHMM's day, so a time past 24:00 keeps its day.
type dayClock struct {
	start       time.Time
	poolMin     int
	knockoutMin int
	breaks      []breakWindow
	tournament  *state.Tournament
}

// newDayClock is the clock of comp's day. A nil comp starts at 09:00 on the
// bare default match length; a nil tournament has no pauses.
func newDayClock(comp *state.Competition, tournament *state.Tournament) dayClock {
	c := dayClock{
		start:       defaultClockStart,
		poolMin:     perMatchElapsedMinutes(comp, tournament, false /*isKnockout*/),
		knockoutMin: perMatchElapsedMinutes(comp, tournament, true /*isKnockout*/),
		tournament:  tournament,
	}
	date := ""
	if comp != nil {
		c.start = parseClockHHMM(comp.StartTime)
		date = comp.Date
	}
	c.breaks = dayBreaks(tournament, date)
	return c
}

// slot is the length of one match of the given phase.
func (c dayClock) slot(knockout bool) time.Duration {
	if knockout {
		return time.Duration(c.knockoutMin) * time.Minute
	}
	return time.Duration(c.poolMin) * time.Minute
}

// skip is the first time at or after t that shiaijo court is open: t pushed
// past every pause holding court, as skipBreaks does for all of them.
func (c dayClock) skip(court string, t time.Time) time.Time {
	return skipWindows(t, c.breaks, c.holds(court))
}

// holds tells the windows of the pauses that hold shiaijo court.
func (c dayClock) holds(court string) func(breakWindow) bool {
	return func(b breakWindow) bool { return c.tournament.PauseHolds(b.pause, court) }
}

// breaksFor is the windows of the pauses that hold shiaijo court, for a
// replay of that shiaijo alone (replayCourt).
func (c dayClock) breaksFor(court string) []breakWindow {
	held := c.holds(court)
	var out []breakWindow
	for _, b := range c.breaks {
		if held(b) {
			out = append(out, b)
		}
	}
	return out
}

// firstOpen is the first time at or after t that at least one of courts is
// open. With no shiaijo it is the time an unnamed one opens: only the pauses
// for every shiaijo hold it.
func (c dayClock) firstOpen(courts []string, t time.Time) time.Time {
	if len(courts) == 0 {
		return c.skip("", t)
	}
	first := c.skip(courts[0], t)
	for _, court := range courts[1:] {
		if at := c.skip(court, t); at.Before(first) {
			first = at
		}
	}
	return first
}

// clockEnds are where an assigner left the day, on the clock (so an end past
// 24:00 keeps its day): each shiaijo's end, the end of its last match, and for
// pool matches each pool's end too, keyed by PoolNameFromMatchID. A shiaijo or
// pool that holds no match has no entry.
type clockEnds struct {
	courts map[string]time.Time
	pools  map[string]time.Time
}

// note records a match on court (and in pool, when not empty) ending at end.
func (e *clockEnds) note(court, pool string, end time.Time) {
	if e.courts == nil {
		e.courts = map[string]time.Time{}
	}
	if cur, ok := e.courts[court]; !ok || end.After(cur) {
		e.courts[court] = end
	}
	if pool == "" {
		return
	}
	if e.pools == nil {
		e.pools = map[string]time.Time{}
	}
	if cur, ok := e.pools[pool]; !ok || end.After(cur) {
		e.pools[pool] = end
	}
}

// latest is the latest shiaijo end, never before floor (the clock's start for
// a day that holds no match).
func (e clockEnds) latest(floor time.Time) time.Time {
	for _, t := range e.courts {
		if t.After(floor) {
			floor = t
		}
	}
	return floor
}

// assignPoolMatchSlotsFrom walks the pool-match list and writes a per-
// court time slot into each match's ScheduledAt field. Pool matches
// are grouped by Court; matches on the same court are sequential,
// matches on different courts run in parallel.
//
// Each court's cursor starts at the later of the clock's start and
// courtStart[court]; a court absent from the map starts at the clock's start.
// Subsequent matches start at the previous match's end. When a match belongs
// to a pool (poolOfMatch non-empty) and carries a round (Round >= 0), a round
// barrier keeps it from starting before every earlier round of that pool has
// ended on any shiaijo, so a pause on one shiaijo of a multi-shiaijo pool
// never lets another shiaijo drift ahead into later rounds. The barrier applies
// with no pause too, so a round with more matches than shiaijo never lets an
// idle shiaijo start the next round early and double-book a competitor. A match
// whose start would fall inside a pause holding its own shiaijo is pushed past
// that pause before its ScheduledAt is recorded (clock.skip). T150, T151.
//
// Mutates `matches` in place: the slice header is passed by value, but
// element writes via indexing reach the caller's underlying array. Returns
// the same slice for ergonomic chaining, and where the day was left: each
// shiaijo's end and each pool's end on the clock, which keep the day past
// midnight that a stored "HH:MM" loses. ends.latest(clock.start) is the end of
// the busiest shiaijo, and the clock's start when there are no matches,
// consistent with EstimateForCounts(0,…).
func assignPoolMatchSlotsFrom(matches []state.MatchResult, clock dayClock, courtStart map[string]time.Time) ([]state.MatchResult, clockEnds) {
	var ends clockEnds
	courtCursor := map[string]time.Time{}
	type poolRound struct {
		round    int
		roundEnd time.Time
		barrier  time.Time
	}
	poolState := map[string]*poolRound{}
	for i := range matches {
		court := matches[i].Court
		cursor, ok := courtCursor[court]
		if !ok {
			cursor = clock.start
			if t, ok := courtStart[court]; ok && t.After(cursor) {
				cursor = t
			}
		}
		pool := poolOfMatch(matches[i].ID)
		var pr *poolRound
		if pool != "" && matches[i].Round >= 0 {
			r := matches[i].Round
			pr = poolState[pool]
			if pr == nil {
				pr = &poolRound{round: r}
				poolState[pool] = pr
			} else if r > pr.round {
				if !pr.roundEnd.IsZero() && (pr.barrier.IsZero() || pr.roundEnd.After(pr.barrier)) {
					pr.barrier = pr.roundEnd
				}
				pr.round = r
				pr.roundEnd = time.Time{}
			}
			if !pr.barrier.IsZero() && pr.barrier.After(cursor) {
				cursor = pr.barrier
			}
		}
		cursor = clock.skip(court, cursor)
		matches[i].ScheduledAt = cursor.Format(scheduleClockLayout)
		cursor = cursor.Add(clock.slot(false))
		courtCursor[court] = cursor
		if pr != nil && (pr.roundEnd.IsZero() || cursor.After(pr.roundEnd)) {
			pr.roundEnd = cursor
		}
		ends.note(court, pool, cursor)
	}
	return matches, ends
}

// poolOfMatch is the pool a pool match belongs to, "" for any other match (a
// Swiss round's, say).
func poolOfMatch(id string) string {
	if !IsPoolMatchID(id) {
		return ""
	}
	pool, _ := PoolNameFromMatchID(id)
	return pool
}

// storedPoolEnds reads where a pool phase left the day back from its stored
// times: each shiaijo's end and each pool's end (keyed as clockEnds keys them),
// one pool slot after the last start there. A row whose time does not parse is
// left out.
//
// afterMidnight reads a time earlier than the clock's start as the next day's.
// That is exact for a pool phase the draw has just timed from that start, since
// every start then lies within a day after it, and it is what keeps the
// knockout after pools that run past midnight. A phase an operator may have
// re-timed by hand (a time before the start is theirs to set) is read as it is
// stored: the rebuild of a damaged bracket file, Rebuild the knockout and the
// push after an added or moved pool bout pass false.
func storedPoolEnds(matches []state.MatchResult, clock dayClock, afterMidnight bool) clockEnds {
	var ends clockEnds
	for _, m := range matches {
		if m.ScheduledAt == "" {
			continue
		}
		start, err := time.Parse(scheduleClockLayout, m.ScheduledAt)
		if err != nil {
			continue
		}
		if afterMidnight && start.Before(clock.start) {
			start = start.AddDate(0, 0, 1)
		}
		ends.note(m.Court, poolOfMatch(m.ID), start.Add(clock.slot(false)))
	}
	return ends
}

// knockoutWaits is what a knockout is timed from (FR8). courts is each
// shiaijo's earliest start: the end of its pool phase (bc-kosc), raised to the
// floor other competitions sharing it leave (bc-seqc). A shiaijo absent from a
// non-empty map holds no pool bout and waits for the latest start in the map;
// an empty map keeps the clock's start. pools is each pool's end, keyed as
// clockEnds keys it ("Pool A"): a match whose drawn side is a place in that pool
// ("Pool A-1st") waits for it, on whatever shiaijo the pool was fought.
type knockoutWaits struct {
	courts map[string]time.Time
	pools  map[string]time.Time
}

// knockoutWaitsFrom is the waits of a knockout drawn after a pool phase that
// left the day at pools (no pool phase: the zero clockEnds), with the floor of
// the other competitions on each shiaijo (nil for none). With a floor, every
// shiaijo of the competition gets an entry, so a floor on one never moves
// another: a shiaijo with no entry would wait for the latest start in the map,
// which would otherwise be the floor. A shiaijo without pool bouts still waits
// for the latest pool end anywhere, as it does with no floor.
func knockoutWaitsFrom(pools clockEnds, comp *state.Competition, floor map[string]time.Time) knockoutWaits {
	w := knockoutWaits(pools)
	if len(floor) == 0 || comp == nil {
		return w
	}
	latest := pools.latest(parseClockHHMM(comp.StartTime))
	out := make(map[string]time.Time, len(comp.Courts)+len(floor))
	for c, t := range pools.courts {
		out[c] = t
	}
	for _, c := range comp.Courts {
		if _, ok := out[c]; !ok {
			out[c] = latest
		}
	}
	for c, t := range floor {
		cur, ok := out[c]
		if !ok {
			cur = latest
		}
		if t.After(cur) {
			cur = t
		}
		out[c] = cur
	}
	w.courts = out
	return w
}

// sideLabels is the two sides a knockout match was drawn with: PlaceholderA/B
// once the draw has recorded them (recordDrawPlaceholders), SideA/SideB while
// the draw is being built. A pool-fed slot reads "Pool A-1st" on either.
func sideLabels(m *state.BracketMatch) [2]string {
	a, b := m.PlaceholderA, m.PlaceholderB
	if a == "" {
		a = m.SideA
	}
	if b == "" {
		b = m.SideB
	}
	return [2]string{a, b}
}

// labelPools is the pools a knockout match's drawn sides are places in, as
// clockEnds keys them: none for a side that is a competitor, a bye or the
// winner of another match.
func labelPools(m *state.BracketMatch) []string {
	var pools []string
	for _, label := range sideLabels(m) {
		if helper.IsPoolFinalistPlaceholder(label) {
			pools = append(pools, qualifierLabelPool(label))
		}
	}
	return pools
}

// feedersOf is the real matches whose results m waits for: its Feeders, and for
// the match for third place the two semi-finals, which are the final's.
func feedersOf(b *state.Bracket, m *state.BracketMatch) []string {
	if b != nil && m == b.ThirdPlaceMatch && len(b.Rounds) > 0 {
		if last := b.Rounds[len(b.Rounds)-1]; len(last) > 0 {
			return last[0].Feeders
		}
		return nil
	}
	return m.Feeders
}

// pushKnockoutPastPools moves knockout matches later when pool bouts now run
// into them (bc-kosc, FR8): a tie-break or representative bout added after the
// draw (appended at the end of its shiaijo), or a pool bout the operator moved
// onto another shiaijo. changed names the pool bouts this change added or moved.
// A time set by hand moves nothing (UpdateMatchTime). Matches only ever move
// later, and only as far as they must, past their own shiaijo's pauses:
//
//   - per shiaijo, as before: one whose first scheduled knockout match starts
//     before its pool end (a shiaijo with no pool bout: the latest pool end
//     anywhere) has its matches kept in order, each no earlier than the pool
//     end and the end of the match before it, so a later match with slack
//     stays put and a push uses up the gaps first;
//   - a match whose drawn side is a place in a pool changed touched waits for
//     that pool's end, and a match fed by one this push moved (the match for
//     third place is fed by the semi-finals) waits for its new end; a match so
//     moved pushes the ones after it on its shiaijo as above.
//
// Every shiaijo is looked at together, in a fixed order, again and again until
// nothing moves, since a move on one can push a match on another. A shiaijo
// where a knockout match is already running or finished (the match for third
// place counts) is not touched, a time the operator set later stays theirs, a
// row whose time does not parse is left alone, and nothing is carried past
// 23:59. Reports whether anything moved.
func pushKnockoutPastPools(b *state.Bracket, comp *state.Competition, tournament *state.Tournament, poolMatches []state.MatchResult, changed ...string) bool {
	if b == nil {
		return false
	}
	clock := newDayClock(comp, tournament)
	stored := storedPoolEnds(poolMatches, clock, false)
	ends := stored.courts
	if len(ends) == 0 {
		return false
	}
	// IsZero, not After alone: a parsed clock is dated year 0, before the
	// zero time.Time (year 1), so After never moved latest off it and a court
	// with no pool bout was pushed to "00:00".
	var latest time.Time
	for _, t := range ends {
		if latest.IsZero() || t.After(latest) {
			latest = t
		}
	}
	touched := map[string]time.Time{}
	for _, id := range changed {
		if pool := poolOfMatch(id); pool != "" {
			if end, ok := stored.pools[pool]; ok {
				touched[pool] = end
			}
		}
	}

	// A row whose time does not parse is left alone, as storedPoolEnds leaves
	// it out: parseClockHHMM would read it as 09:00 and re-time it.
	type timed struct {
		m  *state.BracketMatch
		at time.Time
	}
	byCourt := map[string][]*timed{}
	started := map[string]bool{}
	visit := func(m *state.BracketMatch, bronze bool) {
		switch {
		case m.Status == state.MatchStatusScheduled && m.ScheduledAt != "":
			if at, err := time.Parse(scheduleClockLayout, m.ScheduledAt); err == nil {
				byCourt[m.Court] = append(byCourt[m.Court], &timed{m, at})
			}
		case m.Status != state.MatchStatusScheduled && (m.MatchNumber > 0 || bronze):
			started[m.Court] = true
		}
	}
	for r := range b.Rounds {
		for i := range b.Rounds[r] {
			visit(&b.Rounds[r][i], false)
		}
	}
	if b.ThirdPlaceMatch != nil {
		visit(b.ThirdPlaceMatch, true)
	}
	courts := make([]string, 0, len(byCourt))
	for court, ms := range byCourt {
		if started[court] {
			continue
		}
		sort.SliceStable(ms, func(i, j int) bool { return ms[i].at.Before(ms[j].at) })
		courts = append(courts, court)
	}
	sort.Strings(courts)

	slot := clock.slot(true)
	// A push past midnight would write "00:0x", which sorts first: a match it
	// would carry there ties for last at 23:59 instead, as a court move's
	// lastInQueueTime does. The date is the one time.Parse gives a bare clock.
	dayEnd := time.Date(0, time.January, 1, 23, 59, 0, 0, time.UTC)
	movedEnd := map[string]time.Time{}
	waitFor := func(m *state.BracketMatch, t time.Time) time.Time {
		for _, pool := range labelPools(m) {
			if end, ok := touched[pool]; ok && end.After(t) {
				t = end
			}
		}
		for _, f := range feedersOf(b, m) {
			if end, ok := movedEnd[f]; ok && end.After(t) {
				t = end
			}
		}
		return t
	}
	moved := false
	for again := true; again; {
		again = false
		for _, court := range courts {
			ms := byCourt[court]
			poolEnd, ok := ends[court]
			if !ok {
				poolEnd = latest
			}
			// The court's own pool end pushes only when its first match is
			// before it (today's rule); otherwise its matches move only for a
			// wait, and once one does, the ones after it follow it.
			active := ms[0].at.Before(poolEnd)
			cursor := poolEnd
			for _, x := range ms {
				earliest := x.at
				if active && cursor.After(earliest) {
					earliest = cursor
				}
				earliest = waitFor(x.m, earliest)
				t := x.at
				// Only a match the push moves is moved past its own shiaijo's
				// pauses: a later time the operator set, even one inside a
				// pause, stays theirs.
				if t.Before(earliest) {
					t = clock.skip(court, earliest)
					if t.After(dayEnd) {
						t = dayEnd
					}
				}
				if !t.Equal(x.at) {
					x.m.ScheduledAt = t.Format(scheduleClockLayout)
					x.at = t
					movedEnd[x.m.ID] = t.Add(slot)
					moved, again, active = true, true, true
				}
				if active {
					cursor = t.Add(slot)
				}
			}
		}
	}
	return moved
}

// savePoolMatchesAndKnockoutTimes saves a pool phase that gained bouts after
// the draw (added, the ids of the new ones) and moves the knockout matches
// those bouts now run into, in the same transaction.
func savePoolMatchesAndKnockoutTimes(tx state.StoreTx, compID string, matches []state.MatchResult, comp *state.Competition, tournament *state.Tournament, added []state.MatchResult) error {
	if err := tx.SavePoolMatches(compID, matches); err != nil {
		return err
	}
	ids := make([]string, len(added))
	for i, m := range added {
		ids[i] = m.ID
	}
	return moveKnockoutPastPools(tx, compID, matches, comp, tournament, ids...)
}

// moveKnockoutPastPools applies pushKnockoutPastPools to the stored bracket of
// a pools + knockout competition, inside the caller's transaction, for the pool
// bouts changed names, and saves it only when something moved.
func moveKnockoutPastPools(tx state.StoreTx, compID string, poolMatches []state.MatchResult, comp *state.Competition, tournament *state.Tournament, changed ...string) error {
	if !comp.IsKnockoutEnabled() {
		return nil
	}
	bracket, err := tx.LoadBracket(compID)
	if err != nil {
		return err
	}
	if !pushKnockoutPastPools(bracket, comp, tournament, poolMatches, changed...) {
		return nil
	}
	return tx.SaveBracket(compID, bracket)
}

// assignKnockoutSlots is the bracket analogue of assignPoolMatchSlotsFrom
// (T150, T151, FR8). Matches are walked in match-number order (see the body).
// A real match starts at the latest of: its shiaijo being free, the end of the
// real matches in its Feeders, and the end of the pools its drawn sides are
// places in (waits.pools); then it is moved past the pauses that hold its own
// shiaijo (clock.skip), and the shiaijo is busy for one knockout slot.
//
// Unnumbered rows (the draw's byes, hidden pass-through matches and empty
// pairs, all Completed at generation time) take their court's opening time,
// ahead of Match 1: nothing is played on them and no surface lists them as
// a match to play. They wait for nothing and the court cursor is NOT advanced
// for them (they consume no court time), so a match fed by one waits only for
// its real feeders.
//
// waits.courts is the per-court earliest start (bc-kosc): a court's cursor
// begins at the later of the clock's start and its entry, so a pools +
// knockout competition schedules each court's knockout after THAT court's last
// pool bout. A court absent from a non-empty map (one that holds no pool bout)
// starts after the latest start in it. A nil or empty map keeps the day start.
//
// Returns each shiaijo's end on the clock, the end of the last match played
// there (a bye plays nothing); ends.latest(clock.start) is the busiest one's.
func assignKnockoutSlots(rounds [][]state.BracketMatch, clock dayClock, waits knockoutWaits) clockEnds {
	var ends clockEnds
	// A court that holds no pool bout still waits for the pool phase: its
	// knockout is fed by qualifiers from other courts, so it starts after
	// the latest pool end anywhere.
	latestPoolEnd := clock.start
	for _, t := range waits.courts {
		if t.After(latestPoolEnd) {
			latestPoolEnd = t
		}
	}
	startFor := func(court string) time.Time {
		if t, ok := waits.courts[court]; ok {
			if t.After(clock.start) {
				return t
			}
			return clock.start
		}
		return latestPoolEnd
	}

	// Order of play follows the match numbers (state.Bracket.NumberMatches:
	// deepest round first, then left to right), so a court plays Match 1
	// before Match 2 and every round before the next. The storage order is
	// not the order of play: a pair beside an empty pair sits in the first
	// storage row but is fought a round later. Unnumbered matches (the draw's
	// byes and empty pairs, and hand-built rounds that carry no numbers) keep
	// storage order and go first; a bye takes no court time. A feeder always
	// carries a lower number than the match it feeds, so it is timed first.
	var ordered, numbered []*state.BracketMatch
	for rIdx := range rounds {
		round := rounds[rIdx]
		for mIdx := range round {
			if m := &round[mIdx]; m.MatchNumber > 0 {
				numbered = append(numbered, m)
			} else {
				ordered = append(ordered, m)
			}
		}
	}
	sort.SliceStable(numbered, func(i, j int) bool { return numbered[i].MatchNumber < numbered[j].MatchNumber })
	ordered = append(ordered, numbered...)

	courtCursor := map[string]time.Time{}
	matchEnd := map[string]time.Time{}
	for _, m := range ordered {
		court := m.Court
		cursor, ok := courtCursor[court]
		if !ok {
			cursor = startFor(court)
		}
		// Don't advance the court cursor for auto-resolved byes.
		// They occupy no real time on the court, the next round
		// would otherwise inherit a phantom delay.
		played := m.Status != state.MatchStatusCompleted
		at := cursor
		if played {
			for _, f := range m.Feeders {
				if end, ok := matchEnd[f]; ok && end.After(at) {
					at = end
				}
			}
			for _, pool := range labelPools(m) {
				if end, ok := waits.pools[pool]; ok && end.After(at) {
					at = end
				}
			}
		}
		at = clock.skip(court, at)
		m.ScheduledAt = at.Format(scheduleClockLayout)
		if played {
			cursor = at.Add(clock.slot(true))
			matchEnd[m.ID] = cursor
			ends.note(court, "", cursor)
		} else {
			cursor = at
		}
		courtCursor[court] = cursor
	}
	return ends
}

// scheduleBronze slots the 3rd-place (bronze) match immediately BEFORE the final
// on its shared court. The knockout assigners only walk Rounds, so the bronze
// -- a sibling of Rounds -- otherwise keeps a blank ScheduledAt and sinks to the
// end of every scheduledAt-ordered surface (court queue, printed schedule,
// find-my-matches), rendering AFTER the final even though it is conventionally
// played first (viewer_awards.jsx: "the bronze is normally played first"; the
// finalists rest while it runs, then the final is the closing bout).
//
// The final is the last round's sole match, hence the last match on its court,
// and it already waits for both semi-finals, which feed the bronze too. So the
// bronze takes the final's slot and the final is pushed one match-duration
// later, past its shiaijo's pauses: ...semifinals, bronze, final. Both carry
// real times, so every downstream scheduledAt sort orders bronze-then-final
// with no special-casing.
//
// Only interleaves when the bronze shares the final's court (the default set by
// bronzeDefaultCourt). If a court-assignment gap placed them on different courts,
// the bronze takes the final's time, past its own shiaijo's pauses, and the
// final's own court timeline is left untouched. A blank final time leaves the
// bronze blank too, matching the rounds.
//
// The final's time is read on the clock's day, a time before the clock's start
// being the next day's (as storedPoolEnds reads a phase it has just timed): it
// was timed by the assigner just before, from that start. It returns the final's
// pushed start on that clock, so a push past 24:00 lands on the next day, or the
// zero time when it pushed nothing. The final's "HH:MM" loses that day, so a
// caller that refuses a competition running past midnight checks this instead.
func scheduleBronze(bracket *state.Bracket, clock dayClock) (finalStart time.Time) {
	finalStart, _ = scheduleBronzeOn(bracket, clock)
	return finalStart
}

// scheduleBronzeOn is scheduleBronze, also returning the bronze's own start on
// the clock (the zero time when it timed none), so timeKnockout can say where
// the bronze left its shiaijo.
func scheduleBronzeOn(bracket *state.Bracket, clock dayClock) (finalStart, bronzeStart time.Time) {
	if bracket == nil || bracket.ThirdPlaceMatch == nil || len(bracket.Rounds) == 0 {
		return time.Time{}, time.Time{}
	}
	lastRound := bracket.Rounds[len(bracket.Rounds)-1]
	if len(lastRound) == 0 {
		return time.Time{}, time.Time{}
	}
	final := &lastRound[0]
	if final.ScheduledAt == "" {
		return time.Time{}, time.Time{}
	}
	bronze := bracket.ThirdPlaceMatch
	finalAt := parseClockHHMM(final.ScheduledAt)
	if finalAt.Before(clock.start) {
		finalAt = finalAt.AddDate(0, 0, 1)
	}
	if bronze.Court != final.Court {
		// Its own shiaijo may be in a pause the final's is not.
		bronzeStart = clock.skip(bronze.Court, finalAt)
		bronze.ScheduledAt = bronzeStart.Format(scheduleClockLayout)
		return time.Time{}, bronzeStart
	}
	bronze.ScheduledAt = final.ScheduledAt
	// Push the final one match-slot later, past its shiaijo's pauses the
	// same way the assigners do.
	cursor := clock.skip(final.Court, finalAt.Add(clock.slot(true)))
	final.ScheduledAt = cursor.Format(scheduleClockLayout)
	return cursor, finalAt
}

// timeKnockout times a built bracket on clock from waits, as the draw times it
// (assignKnockoutSlots, then the match for third place, scheduleBronze), and
// returns where it left each shiaijo on the clock: the end of the last match
// played there, the bronze and the final it pushed included. A bracket built
// by the draw is timed again from scratch here, so it can be built with no
// times (buildBracketFromDraw with nil tournament and waits) and timed on an
// estimate's own clock.
func timeKnockout(bracket *state.Bracket, clock dayClock, waits knockoutWaits) clockEnds {
	ends := assignKnockoutSlots(bracket.Rounds, clock, waits)
	finalStart, bronzeStart := scheduleBronzeOn(bracket, clock)
	slot := clock.slot(true)
	if !bronzeStart.IsZero() {
		ends.note(bracket.ThirdPlaceMatch.Court, "", bronzeStart.Add(slot))
	}
	if !finalStart.IsZero() {
		final := bracket.Rounds[len(bracket.Rounds)-1][0]
		ends.note(final.Court, "", finalStart.Add(slot))
	}
	return ends
}
