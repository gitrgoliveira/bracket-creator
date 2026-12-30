package engine

import (
	"sort"
	"strings"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// The VIEWER WINDOW: the ONE owner of which matches the public home's slim
// read (GET /api/viewer/window) carries. Built on the court queue
// (state.CourtQueues), so the window and every queuePosition agree on a
// court's order. The window keeps, over every competition whose draw the
// audience may see:
//
//  1. Every running match.
//  2. Every waiting (scheduled) match of a competition dated today whose
//     planned time (ScheduledAt, HH:MM) is at most ViewerWindowEdgeMinutes
//     after now, overdue ones included (29 and 30 minutes are in, 31 out). An
//     untimed match never enters this way.
//  3. Per court of the window's day, the first ViewerWindowWaitingPerCourt
//     waiting matches in queue order that are not barred (a barred match is
//     skipped, as the court console skips it) and that the board can list (both
//     sides known, the competition's matches called: a "Winner of ..." or "Pool
//     A-1st" match, and one of a competition in setup or draw-ready in an
//     officiated tournament, are skipped); an untimed match counts here in
//     its queue place. With the running match this is the court's Now, Next,
//     Get ready and Go to court. The timed matches it steps over because the
//     board cannot list them are kept too when a match it keeps comes after
//     them: the home's pace estimate (projectCourtPace, court_pace.jsx) walks
//     the court's waiting matches in queue order, each starting no sooner than
//     the one before it ends, and lets the free time the plan leaves between
//     them make up a delay, so a stepped-over match left out would read as free
//     time. The home lists none of them (viewer_home.jsx), and they do not
//     count toward the three. A barred or an untimed match takes no time in
//     that walk, so it is not kept for it.
//  4. The next-round bracket match a match kept by 1 to 3 feeds (the match
//     whose Feeders name it, with its "Winner of ..." sides), and the bronze
//     when a kept match feeds the final; nothing further down the tree, and
//     nothing for a match rule 3 only stepped over.
//  5. Per court of the window's day, the finished matches the home's pace
//     estimate reads: how late the court runs, and whether a pause is over
//     there. The window keeps the court's finished matches from the last in
//     court order back to and including the first that had a bout, a finish
//     stamp (ModifiedAt, time of day) at or after its planned start, no start
//     stamp (StartedAt, time of day) before its planned start, and a positive
//     slot, and all of them when none does. A kiken, fusenpai or fusensho of
//     a match that was never started had no bout: it says nothing about a
//     pause, so the walk goes on past it. A match started before its planned
//     start may have begun before a pause its plan comes after, so the walk
//     goes on past it too. A match that ended a pause (EndedPause) is kept
//     however many finished after it, or the pause would come back on the home
//     alone. The estimate over the window then equals the one over the full
//     data (testdata/pace_finished_cases.json, read by the Go and the JS
//     tests). A finished match kept here is never a stage and does not count
//     toward rule 3.
//
// The window's DAY: queues are keyed by (Competition.Date, court), and the
// window reads the earliest date, today or later, that still holds a running
// match or a waiting match a viewer could be shown; else the latest date,
// today or later, holding a finished match of a competition whose matches are
// called (so the last result of the day does not empty the window, and a
// later day's uncalled draw byes do not take it); else the earliest earlier
// date holding a running or listable waiting match; else the latest earlier
// date holding a finished match of a called competition. Thus a multi-day
// tournament never puts tomorrow's first matches in today's window, nor a
// match left waiting on an earlier day in place of today's. A blank or
// unreadable competition date belongs to no day the window can tell apart, so
// it is always in the window's day, as the pace projects an undated court-day.
// Now and the start and finish stamps are read in now's time zone (the server's,
// time.Local, as state.RevealExpiry reads it).
const (
	// ViewerWindowEdgeMinutes: a waiting match of today planned at most this
	// many minutes from now is in the window (rule 2).
	ViewerWindowEdgeMinutes = 30
	// ViewerWindowWaitingPerCourt: how many waiting, unbarred, listable
	// matches (both sides known, competition called) each court of the
	// window's day keeps whatever their time (rule 3).
	ViewerWindowWaitingPerCourt = 3
)

// viewerWindowDateLayout is the layout of Competition.Date (DD-MM-YYYY).
const viewerWindowDateLayout = "02-01-2006"

// ViewerWindowCompetition is one competition as the window reads it. Its
// matches must already carry the request-time eligibility stamp
// (IneligibleSides), which is what makes a waiting match barred.
type ViewerWindowCompetition struct {
	Comp        *state.Competition
	PoolMatches []state.MatchResult
	Bracket     *state.Bracket
	// Hidden: the draw is hidden from the audience the window is read for
	// (Competition.DrawHiddenIn for the public, false for the organiser). A
	// hidden draw contributes no match, no count and no court.
	Hidden bool
	// PoolSlotMinutes and KnockoutSlotMinutes are the slots the pace reads:
	// a pool match's and a bracket match's (SlotMinutes, as the viewer payload
	// stamps them).
	PoolSlotMinutes     int
	KnockoutSlotMinutes int
	// SelfRun: the tournament is self-run, where a draw-ready competition's
	// competitors start it themselves, so its matches are called already.
	SelfRun bool
}

// matchesCalled reports whether the competition's matches are called to a
// shiaijo yet: not while it is in setup, and not while it is draw-ready in an
// officiated tournament, where it waits for the organiser. Pinned to
// competitionUnderWay (web-mobile/js/competition_shape.jsx) by
// testdata/competition_under_way_cases.json, which the Go and JS tests both
// read.
func (c ViewerWindowCompetition) matchesCalled() bool {
	switch c.Comp.Status {
	case state.CompStatusSetup, "":
		return false
	case state.CompStatusDrawReady:
		return c.SelfRun
	}
	return true
}

// NewViewerWindowCompetition builds a competition's window input, its slots
// worked out by SlotMinutes.
func NewViewerWindowCompetition(comp *state.Competition, poolMatches []state.MatchResult, bracket *state.Bracket, tournament *state.Tournament, hidden bool) ViewerWindowCompetition {
	pool, knockout := SlotMinutes(comp, tournament)
	return ViewerWindowCompetition{
		Comp:                comp,
		PoolMatches:         poolMatches,
		Bracket:             bracket,
		Hidden:              hidden,
		PoolSlotMinutes:     pool,
		KnockoutSlotMinutes: knockout,
		SelfRun:             tournament != nil && tournament.Mode == state.TournamentModeSelfRun,
	}
}

// ViewerWindowMatches is the set of matches the window keeps, by competition
// id then match id.
type ViewerWindowMatches map[string]map[string]bool

// Keeps reports whether the window keeps the match.
func (w ViewerWindowMatches) Keeps(compID, matchID string) bool {
	return w[compID][matchID]
}

func (w ViewerWindowMatches) keep(compID, matchID string) {
	set := w[compID]
	if set == nil {
		set = make(map[string]bool)
		w[compID] = set
	}
	set[matchID] = true
}

// windowEntry is one court queue entry with what the pace reads beside it.
type windowEntry struct {
	state.CourtQueueEntry
	startedAt  int64
	modifiedAt int64
	slot       int
	// called: the competition's matches are called to a shiaijo, so its
	// finished matches are real results and not a draw's structural byes.
	called bool
	// listable: the page can list the match as next on its shiaijo, because
	// its competition's matches are called and both its sides are known.
	// Rule 3 counts only these, so the three it keeps are three the board shows.
	listable bool
	// noBout: the result is a kiken, fusenpai or fusensho recorded on a match
	// that was never started.
	noBout bool
	// endedPause: the match was started with the answer that the pause was over
	// (EndedPause).
	endedPause bool
	// preview: a knockout match of a bracket still waiting for its pools
	// (Bracket.Preview), which the match screens do not hold.
	preview bool
}

// ViewerWindow returns the matches the window keeps at now (rules above).
func ViewerWindow(comps []ViewerWindowCompetition, now time.Time) ViewerWindowMatches {
	kept := make(ViewerWindowMatches)
	entries := viewerWindowEntries(comps)
	if len(entries) == 0 {
		return kept
	}

	day := viewerWindowDay(entries, now)
	inDay := func(date string) bool {
		d := strings.TrimSpace(date)
		if _, err := time.ParseInLocation(viewerWindowDateLayout, d, now.Location()); err != nil {
			return true
		}
		return d == day
	}
	today := now.Format(viewerWindowDateLayout)
	nowMinutes := now.Hour()*60 + now.Minute()

	queueEntries := make([]state.CourtQueueEntry, len(entries))
	for i, e := range entries {
		queueEntries[i] = e.CourtQueueEntry
		switch e.Status {
		case state.MatchStatusRunning:
			kept.keep(e.CompetitionID, e.MatchID)
		case state.MatchStatusScheduled:
			if strings.TrimSpace(e.Date) != today {
				continue
			}
			if planned, ok := state.ParseClockMinutes(e.ScheduledAt); ok && planned-nowMinutes <= ViewerWindowEdgeMinutes {
				kept.keep(e.CompetitionID, e.MatchID)
			}
		}
	}

	// The matches rule 3 steps over, kept only after rule 4 has run: they feed
	// nothing into the window.
	var steppedOver []windowEntry
	for key, queue := range state.CourtQueues(queueEntries) {
		if !inDay(key.Date) || strings.TrimSpace(key.Court) == "" {
			continue
		}
		waiting := 0
		// Stepped over since the last match kept; they matter only once another
		// is kept after them.
		var pending []windowEntry
		for _, idx := range queue {
			e := entries[idx]
			if e.Status != state.MatchStatusScheduled || e.Barred {
				continue
			}
			if !e.listable {
				if _, timed := state.ParseClockMinutes(e.ScheduledAt); timed {
					pending = append(pending, e)
				}
				continue
			}
			waiting++
			kept.keep(e.CompetitionID, e.MatchID)
			steppedOver = append(steppedOver, pending...)
			pending = nil
			if waiting == ViewerWindowWaitingPerCourt {
				break
			}
		}
	}

	keepFedMatches(comps, kept)
	for _, e := range steppedOver {
		kept.keep(e.CompetitionID, e.MatchID)
	}
	keepPaceFinished(entries, inDay, now.Location(), kept)
	return kept
}

// viewerWindowEntries lays out every visible competition's matches as court
// queue entries (state.CourtQueueEntriesOf: pool matches, then the bracket in
// draw order), each with what the pace reads of its result and its slot.
func viewerWindowEntries(comps []ViewerWindowCompetition) []windowEntry {
	var entries []windowEntry
	for _, c := range comps {
		if c.Hidden || c.Comp == nil {
			continue
		}
		own := state.CourtQueueEntriesOf(c.Comp, c.PoolMatches, c.Bracket)
		if len(own) == 0 {
			continue
		}
		bracketMatches := state.BracketMatchesInDrawOrder(c.Bracket)
		called := c.matchesCalled()
		for i, e := range own {
			we := windowEntry{CourtQueueEntry: e, called: called}
			var decision string
			if i < len(c.PoolMatches) {
				m := &c.PoolMatches[i]
				we.modifiedAt = m.ModifiedAt
				we.slot = c.PoolSlotMinutes
				we.listable = called && state.BothSidesResolved(m.SideA, m.SideAID, m.SideB, m.SideBID)
				decision, we.startedAt, we.endedPause = m.Decision, m.StartedAt, m.EndedPause
			} else {
				m := bracketMatches[i-len(c.PoolMatches)]
				we.preview = c.Bracket.Preview
				we.modifiedAt = m.ModifiedAt
				we.slot = c.KnockoutSlotMinutes
				we.listable = called && state.BothSidesResolved(m.SideA, m.SideAID, m.SideB, m.SideBID)
				decision, we.startedAt, we.endedPause = m.Decision, m.StartedAt, m.EndedPause
			}
			we.noBout = we.startedAt <= 0 && domain.IsDefaultWinDecisionStr(decision)
			entries = append(entries, we)
		}
	}
	return entries
}

// viewerWindowDay is the window's day: the earliest readable date, today or
// later, that holds a running match or a waiting match a viewer could be shown
// (not barred and listable), else the latest date at today or later holding a
// finished match of a competition whose matches are called (before an earlier
// day's left-over waiting match, so today's finished matches stay in the
// window), else the earliest earlier date holding a running or listable
// waiting match, else the latest earlier date holding a finished match of a
// called competition; "" when no such match carries a readable date.
func viewerWindowDay(entries []windowEntry, now time.Time) string {
	loc := now.Location()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	var ahead, behind, last string
	var aheadAt, behindAt, lastAt time.Time
	for _, e := range entries {
		d := strings.TrimSpace(e.Date)
		at, err := time.ParseInLocation(viewerWindowDateLayout, d, loc)
		if err != nil {
			continue
		}
		switch e.Status {
		case state.MatchStatusRunning:
		case state.MatchStatusScheduled:
			if e.Barred || !e.listable {
				continue
			}
		default:
			if !e.called {
				continue
			}
			if last == "" || at.After(lastAt) {
				last, lastAt = d, at
			}
			continue
		}
		if !at.Before(today) {
			if ahead == "" || at.Before(aheadAt) {
				ahead, aheadAt = d, at
			}
		} else if behind == "" || at.Before(behindAt) {
			behind, behindAt = d, at
		}
	}
	if ahead != "" {
		return ahead
	}
	if last != "" && !lastAt.Before(today) {
		return last
	}
	if behind != "" {
		return behind
	}
	return last
}

// keepFedMatches keeps the next-round match each kept bracket match feeds
// (rule 4), judged on the matches kept before it runs, so a match it adds
// feeds nothing further.
func keepFedMatches(comps []ViewerWindowCompetition, kept ViewerWindowMatches) {
	for _, c := range comps {
		if c.Hidden || c.Comp == nil || c.Bracket == nil {
			continue
		}
		byRule := kept[c.Comp.ID]
		if len(byRule) == 0 {
			continue
		}
		fedByKept := func(m *state.BracketMatch) bool {
			for _, fid := range m.Feeders {
				if fid != "" && byRule[fid] {
					return true
				}
			}
			return false
		}
		var fed []string
		rounds := c.Bracket.Rounds
		for r := range rounds {
			for i := range rounds[r] {
				if m := &rounds[r][i]; !m.Hidden && fedByKept(m) {
					fed = append(fed, m.ID)
				}
			}
		}
		if bronze := c.Bracket.ThirdPlaceMatch; bronze != nil && len(rounds) > 0 && len(rounds[len(rounds)-1]) > 0 &&
			fedByKept(&rounds[len(rounds)-1][0]) {
			fed = append(fed, bronze.ID)
		}
		for _, id := range fed {
			kept.keep(c.Comp.ID, id)
		}
	}
}

// keepPaceFinished keeps, per court of the window's day, the finished matches
// the pace estimate reads (rule 5).
func keepPaceFinished(entries []windowEntry, inDay func(string) bool, loc *time.Location, kept ViewerWindowMatches) {
	groups := make(map[state.CourtKey][]int)
	for i, e := range entries {
		if e.Status == state.MatchStatusRunning || e.Status == state.MatchStatusScheduled {
			continue
		}
		// The court is keyed as stored, as state.CourtQueues keys it; only a blank one is skipped.
		if strings.TrimSpace(e.Court) == "" || !inDay(e.Date) {
			continue
		}
		key := state.CourtKey{Date: strings.TrimSpace(e.Date), Court: e.Court}
		groups[key] = append(groups[key], i)
	}
	for _, group := range groups {
		sort.SliceStable(group, func(i, j int) bool {
			return state.CourtOrderLess(entries[group[i]].CourtQueueEntry, entries[group[j]].CourtQueueEntry)
		})
		found := false
		for k := len(group) - 1; k >= 0; k-- {
			e := entries[group[k]]
			if !found || e.endedPause {
				kept.keep(e.CompetitionID, e.MatchID)
			}
			found = found || paceReadsFinished(e, loc)
		}
	}
}

// paceStampMinutes returns the time of day of a millisecond stamp in loc, in
// minutes (seconds included).
func paceStampMinutes(ms int64, loc *time.Location) float64 {
	at := time.UnixMilli(ms).In(loc)
	return float64(at.Hour()*60+at.Minute()) + float64(at.Second())/60
}

// paceReadsFinished reports whether the walk back over a court's finished
// matches may end at e: a match with a bout, a planned start, a positive slot,
// a finish stamp whose time of day (seconds included) is at or after the
// planned start, and, when it carries a start stamp, a start stamp at or after
// the planned start too.
func paceReadsFinished(e windowEntry, loc *time.Location) bool {
	planned, ok := state.ParseClockMinutes(e.ScheduledAt)
	if !ok || e.noBout || e.slot <= 0 || e.modifiedAt <= 0 {
		return false
	}
	if paceStampMinutes(e.modifiedAt, loc) < float64(planned) {
		return false
	}
	return e.startedAt <= 0 || paceStampMinutes(e.startedAt, loc) >= float64(planned)
}
