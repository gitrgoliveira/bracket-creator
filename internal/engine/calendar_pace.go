package engine

import (
	"strings"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// The calendars' PACE (bc-late): today's matches as the browser's estimate
// reads them (projectCourtPace, web-mobile/js/court_pace.jsx), so both calendars
// can say when a competition is now expected to finish. The rule itself lives in
// the browser alone. The rows reach anyone on the public calendar, so a row
// holds no name, no match id and no side, and does not say which decision ended
// a match. testdata/calendar_pace_rows.json pins the shape for the Go and the
// browser tests.

// CalendarPace is today's rows. Date is the server's today (DD-MM-YYYY), so a
// page left open past midnight can drop them.
type CalendarPace struct {
	Date string            `json:"date"`
	Rows []CalendarPaceRow `json:"rows"`
}

// CalendarPaceRow is one match. The first fields, up to ScheduledAt, are what the
// court queue is keyed and ordered by (state.CourtOrderLess).
type CalendarPaceRow struct {
	CompetitionID        string            `json:"competitionId"`
	CompetitionStartTime string            `json:"competitionStartTime"`
	DrawIndex            int               `json:"drawIndex"`
	Court                string            `json:"court"`
	ScheduledAt          string            `json:"scheduledAt"`
	Status               state.MatchStatus `json:"status"`
	// Barred: a waiting match that cannot be played, so it takes no time.
	Barred      bool `json:"barred,omitempty"`
	SlotMinutes int  `json:"slotMinutes"`
	// ModifiedAt is the match's last-write stamp (for a finished match, when it
	// finished) and StartedAt is when the match began, both in milliseconds.
	ModifiedAt int64 `json:"modifiedAt,omitempty"`
	StartedAt  int64 `json:"startedAt,omitempty"`
	// EndedPause: the match was started with the answer that the pause was over.
	EndedPause bool `json:"endedPause,omitempty"`
	// NoBout: the result is a kiken, fusenpai or fusensho on a match never started.
	NoBout bool `json:"noBout,omitempty"`
	// Preview: a knockout match still waiting for its pools, which the match
	// screens do not hold.
	Preview bool `json:"preview,omitempty"`
}

// CalendarPaceDay is the day the rows are for: now's date in now's zone, as
// competitions are dated.
func CalendarPaceDay(now time.Time) string {
	return now.Format(viewerWindowDateLayout)
}

// NewCalendarPace builds today's rows, today being now's date in now's zone and
// never the viewer window's day, which can be a later one. A row is made for
// every waiting and running match, and for the finished ones the estimate reads
// (keepPaceFinished), of the competitions dated today whose draw the audience
// may see. A competition with no date has a court queue of its own, so leaving
// it out changes no other. Left out too: a match on no shiaijo, which has no
// queue, and a finished one with no stamp at all, a bye the draw resolved.
//
// The matches must already carry the eligibility stamp (IneligibleSides), and a
// preview bracket must still be there.
func NewCalendarPace(comps []ViewerWindowCompetition, now time.Time) *CalendarPace {
	today := CalendarPaceDay(now)
	pace := &CalendarPace{Date: today, Rows: []CalendarPaceRow{}}

	var dated []ViewerWindowCompetition
	for _, c := range comps {
		if c.Comp != nil && state.SameQueueDay(c.Comp.Date, today) {
			dated = append(dated, c)
		}
	}
	entries := viewerWindowEntries(dated)
	finished := make(ViewerWindowMatches)
	keepPaceFinished(entries, func(string) bool { return true }, now.Location(), finished)

	for _, e := range entries {
		if strings.TrimSpace(e.Court) == "" {
			continue
		}
		if e.Status != state.MatchStatusScheduled && e.Status != state.MatchStatusRunning {
			if !finished.Keeps(e.CompetitionID, e.MatchID) || (e.modifiedAt <= 0 && e.startedAt <= 0) {
				continue
			}
		}
		pace.Rows = append(pace.Rows, CalendarPaceRow{
			CompetitionID:        e.CompetitionID,
			CompetitionStartTime: e.CompetitionStartTime,
			DrawIndex:            e.DrawIndex,
			Court:                e.Court,
			ScheduledAt:          e.ScheduledAt,
			Status:               e.Status,
			Barred:               e.Barred,
			SlotMinutes:          e.slot,
			ModifiedAt:           e.modifiedAt,
			StartedAt:            e.startedAt,
			EndedPause:           e.endedPause,
			NoBout:               e.noBout,
			Preview:              e.preview,
		})
	}
	return pace
}
