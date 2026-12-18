package engine

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// numberedKnockoutTimes returns the ScheduledAt of every numbered knockout
// match, by court.
func numberedKnockoutTimes(b *state.Bracket) map[string][]time.Time {
	out := map[string][]time.Time{}
	for _, r := range b.Rounds {
		for _, m := range r {
			if m.MatchNumber > 0 && m.ScheduledAt != "" {
				out[m.Court] = append(out[m.Court], parseClockHHMM(m.ScheduledAt))
			}
		}
	}
	return out
}

func drawSchedule(t *testing.T, format string, courts []string, names []string) ([]state.MatchResult, *state.Bracket, *state.Competition, *state.Tournament) {
	t.Helper()
	eng, store, _ := setupTestEngine(t)
	id := "bc-kosc-" + format
	createTestCompetition(t, store, id, format, 3, func(c *state.Competition) { c.Courts = courts })
	saveTestParticipants(t, store, id, names)
	require.NoError(t, eng.GenerateDraw(id))
	pm, err := store.LoadPoolMatches(id)
	require.NoError(t, err)
	b, err := store.LoadBracket(id)
	require.NoError(t, err)
	require.NotNil(t, b)
	comp, err := store.LoadCompetition(id)
	require.NoError(t, err)
	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	return pm, b, comp, tourn
}

var kosc6 = []string{"Alice", "Bob", "Charlie", "Dave", "Eve", "Frank"}

// bc-kosc: in a pools + knockout draw every knockout bout is timed after its
// court's last pool bout.
func TestGenerateDraw_Mixed_KnockoutScheduledAfterPools(t *testing.T) {
	for name, courts := range map[string][]string{"one court": {"A"}, "two courts": {"A", "B"}} {
		t.Run(name, func(t *testing.T) {
			pm, b, comp, tourn := drawSchedule(t, state.CompFormatMixed, courts, kosc6)
			ends := storedPoolEnds(pm, newDayClock(comp, tourn), false).courts
			require.NotEmpty(t, ends)
			ko := numberedKnockoutTimes(b)
			require.NotEmpty(t, ko)
			for court, times := range ko {
				end, ok := ends[court]
				require.Truef(t, ok, "court %s has knockout bouts but no pool bouts", court)
				for _, ts := range times {
					assert.Falsef(t, ts.Before(end), "court %s knockout at %s starts before its pools end at %s", court, ts.Format("15:04"), end.Format("15:04"))
				}
			}
			assert.Lenf(t, ends, len(courts), "every court should hold pool bouts")
		})
	}
}

// Knockout-only competitions keep the day start.
func TestGenerateDraw_KnockoutOnly_StartsAtDayStart(t *testing.T) {
	_, b, _, _ := drawSchedule(t, state.CompFormatKnockout, []string{"A"}, kosc6)
	first := ""
	for _, r := range b.Rounds {
		for _, m := range r {
			if m.MatchNumber == 1 {
				first = m.ScheduledAt
			}
		}
	}
	assert.Equal(t, "09:00", first)
}

// bc-kosc: a tie-break bout added after the draw is appended after its
// court's last pool bout, where the knockout used to start; the knockout
// moves past it.
func TestInjectTiebreaker_MovesTheKnockoutPastTheNewBout(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	id := "bc-kosc-tb"
	createTestCompetition(t, store, id, state.CompFormatMixed, 3, func(c *state.Competition) { c.Courts = []string{"A"} })
	saveTestParticipants(t, store, id, kosc6)
	require.NoError(t, eng.GenerateDraw(id))

	pm, err := store.LoadPoolMatches(id)
	require.NoError(t, err)
	pool := ""
	for _, m := range pm {
		pn, ok := PoolNameFromMatchID(m.ID)
		require.True(t, ok)
		if pool == "" {
			pool = pn
		}
		if pn != pool {
			continue
		}
		found, err := store.UpdatePoolMatchByID(id, m.ID, func(r *state.MatchResult) error {
			r.Status = state.MatchStatusCompleted
			r.Decision = "hikiwake"
			return nil
		})
		require.NoError(t, err)
		require.True(t, found)
	}

	injected, err := eng.InjectTiebreakerMatches(id)
	require.NoError(t, err)
	require.NotEmpty(t, injected, "a three-way draw for first needs a tie-break")

	pm, err = store.LoadPoolMatches(id)
	require.NoError(t, err)
	comp, err := store.LoadCompetition(id)
	require.NoError(t, err)
	tourn, err := store.LoadTournament()
	require.NoError(t, err)
	end := storedPoolEnds(pm, newDayClock(comp, tourn), false).courts["A"]
	b, err := store.LoadBracket(id)
	require.NoError(t, err)
	times := numberedKnockoutTimes(b)["A"]
	require.NotEmpty(t, times)
	for _, ts := range times {
		assert.Falsef(t, ts.Before(end), "knockout at %s starts before the tie-break ends at %s", ts.Format("15:04"), end.Format("15:04"))
	}
}

// pushKnockoutPastPools leaves a court alone when its knockout already starts
// after its pools (a time the operator set survives) and when a knockout
// match there has started; otherwise it moves a match later only as far as it
// must, so a later match with slack stays put and the gaps shrink.
func TestPushKnockoutPastPools(t *testing.T) {
	comp := &state.Competition{StartTime: "09:00", KnockoutMatchDurationSeconds: 240, PoolMatchDurationSeconds: 240, Courts: []string{"A", "B", "C"}}
	pool := func(court, at string) state.MatchResult {
		return state.MatchResult{ID: "p", Court: court, ScheduledAt: at}
	}
	ko := func(id, court, at string, n int, st state.MatchStatus) state.BracketMatch {
		return state.BracketMatch{ID: id, Court: court, ScheduledAt: at, MatchNumber: n, Status: st}
	}
	b := &state.Bracket{Rounds: [][]state.BracketMatch{{
		ko("a2", "A", "10:30", 2, state.MatchStatusScheduled),
		ko("a1", "A", "10:00", 1, state.MatchStatusScheduled),
		ko("b1", "B", "11:00", 3, state.MatchStatusScheduled),
		ko("c1", "C", "09:30", 4, state.MatchStatusRunning),
		ko("c2", "C", "09:36", 5, state.MatchStatusScheduled),
	}}}
	// One pool slot is 4 * 1.5 = 6 minutes: A's pools end 10:06, B's 10:06.
	pm := []state.MatchResult{pool("A", "10:00"), pool("B", "10:00"), pool("C", "10:00")}
	require.True(t, pushKnockoutPastPools(b, comp, nil, pm))
	got := map[string]string{}
	for _, m := range b.Rounds[0] {
		got[m.ID] = m.ScheduledAt
	}
	assert.Equal(t, "10:06", got["a1"], "moved to the pool end")
	assert.Equal(t, "10:30", got["a2"], "already clear of a1, keeps its time")
	assert.Equal(t, "11:00", got["b1"], "already after its pools: left as set")
	assert.Equal(t, "09:36", got["c2"], "a court whose knockout has started is not touched")

	assert.False(t, pushKnockoutPastPools(b, comp, nil, pm), "nothing left to move")
}

// The push moves only what it must: a later time the operator set, even one
// inside lunch, stays as set, and a row whose time does not parse is left
// alone rather than read as 09:00 and re-timed.
func TestPushKnockoutPastPools_LeavesWhatItNeedNotMove(t *testing.T) {
	comp := &state.Competition{StartTime: "09:00", KnockoutMatchDurationSeconds: 240, PoolMatchDurationSeconds: 240, Courts: []string{"A", "B"}}
	tournament := &state.Tournament{Pauses: []state.Pause{{Name: "Lunch", Start: "12:00", Length: "1h"}}}
	ko := func(id, court, at string, n int) state.BracketMatch {
		return state.BracketMatch{ID: id, Court: court, ScheduledAt: at, MatchNumber: n, Status: state.MatchStatusScheduled}
	}
	b := &state.Bracket{Rounds: [][]state.BracketMatch{{
		ko("a1", "A", "11:30", 1),
		ko("a2", "A", "12:30", 2),
		ko("b1", "B", "9.30", 3),
		ko("b2", "B", "09:00", 4),
	}}}
	// One pool slot is 6 minutes: A's pools end 11:50, B's 10:06.
	pm := []state.MatchResult{
		{ID: "p1", Court: "A", ScheduledAt: "11:44"},
		{ID: "p2", Court: "B", ScheduledAt: "10:00"},
	}
	require.True(t, pushKnockoutPastPools(b, comp, tournament, pm))
	got := map[string]string{}
	for _, m := range b.Rounds[0] {
		got[m.ID] = m.ScheduledAt
	}
	assert.Equal(t, "11:50", got["a1"], "moved to the pool end")
	assert.Equal(t, "12:30", got["a2"], "already clear of a1: the operator's time inside lunch stays")
	assert.Equal(t, "10:06", got["b2"], "moved to the pool end")
	assert.Equal(t, "9.30", got["b1"], "a time that does not parse is left as it is")
}

// A court with no pool bout waits for the latest pool end on any court, never
// for "00:00", and a push that would run past midnight ties for last at 23:59
// rather than wrapping to a time that sorts first.
func TestPushKnockoutPastPools_NoPoolCourtAndEndOfDay(t *testing.T) {
	comp := &state.Competition{StartTime: "09:00", KnockoutMatchDurationSeconds: 240, PoolMatchDurationSeconds: 240, Courts: []string{"A", "B"}}
	ko := func(id, court, at string, n int) state.BracketMatch {
		return state.BracketMatch{ID: id, Court: court, ScheduledAt: at, MatchNumber: n, Status: state.MatchStatusScheduled}
	}
	b := &state.Bracket{Rounds: [][]state.BracketMatch{{
		ko("a1", "A", "09:00", 1),
		ko("a2", "A", "09:06", 2),
		ko("b1", "B", "09:00", 3),
	}}}
	// One pool slot is 6 minutes: A's pools end 23:58 + 6 = 00:04 the next day.
	pm := []state.MatchResult{{ID: "p1", Court: "A", ScheduledAt: "23:58"}}
	require.True(t, pushKnockoutPastPools(b, comp, nil, pm))
	got := map[string]string{}
	for _, m := range b.Rounds[0] {
		got[m.ID] = m.ScheduledAt
	}
	assert.Equal(t, "23:59", got["a1"], "pushed to the end of the day, not past it")
	assert.Equal(t, "23:59", got["a2"], "ties for last behind a1")
	assert.Equal(t, "23:59", got["b1"], "a court with no pool bout waits for the latest pool end")

	b = &state.Bracket{Rounds: [][]state.BracketMatch{{ko("b1", "B", "09:00", 1)}}}
	pm = []state.MatchResult{{ID: "p1", Court: "A", ScheduledAt: "10:00"}}
	require.True(t, pushKnockoutPastPools(b, comp, nil, pm))
	assert.Equal(t, "10:06", b.Rounds[0][0].ScheduledAt, "a court with no pool bout waits for the latest pool end")
}

// bc-kosc: a pool bout moved onto another court moves that court's knockout
// past it. A time set by hand moves nothing: it is the operator ordering the
// court, and the queue's up/down is two of them.
func TestPoolScheduleEdit_CourtMoveMovesTheKnockout(t *testing.T) {
	setup := func(t *testing.T, courts []string) (*Engine, *state.Store, string) {
		eng, store, _ := setupTestEngine(t)
		id := "bc-kosc-edit"
		createTestCompetition(t, store, id, state.CompFormatMixed, 3, func(c *state.Competition) { c.Courts = courts })
		saveTestParticipants(t, store, id, kosc6)
		require.NoError(t, eng.GenerateDraw(id))
		return eng, store, id
	}
	bracket := func(t *testing.T, store *state.Store, id string) *state.Bracket {
		b, err := store.LoadBracket(id)
		require.NoError(t, err)
		return b
	}
	pool := func(t *testing.T, store *state.Store, id string) []state.MatchResult {
		pm, err := store.LoadPoolMatches(id)
		require.NoError(t, err)
		require.NotEmpty(t, pm)
		return pm
	}

	t.Run("a court move", func(t *testing.T) {
		eng, store, id := setup(t, []string{"A", "B"})
		m := pool(t, store, id)[0]
		other := "A"
		if m.Court == "A" {
			other = "B"
		}
		// Give the bout a time inside the other court's knockout, on its own
		// court first (a time edit, which moves nothing), then move it across.
		ko := numberedKnockoutTimes(bracket(t, store, id))[other]
		require.NotEmpty(t, ko)
		require.NoError(t, eng.UpdateMatchTime(id, m.ID, ko[0].Format(scheduleClockLayout)))
		require.NoError(t, eng.UpdateMatchCourt(id, m.ID, other, CourtMove{}))
		comp, err := store.LoadCompetition(id)
		require.NoError(t, err)
		tourn, err := store.LoadTournament()
		require.NoError(t, err)
		end := storedPoolEnds(pool(t, store, id), newDayClock(comp, tourn), false).courts[other]
		for _, ts := range numberedKnockoutTimes(bracket(t, store, id))[other] {
			assert.Falsef(t, ts.Before(end), "court %s knockout at %s before the moved bout ends at %s", other, ts.Format("15:04"), end.Format("15:04"))
		}
	})

	t.Run("a court move with the tournament unreadable keeps the move", func(t *testing.T) {
		eng, store, dir := setupTestEngine(t)
		id := "bc-kosc-tourn"
		createTestCompetition(t, store, id, state.CompFormatMixed, 3, func(c *state.Competition) { c.Courts = []string{"A", "B"} })
		saveTestParticipants(t, store, id, kosc6)
		require.NoError(t, eng.GenerateDraw(id))
		before := numberedKnockoutTimes(bracket(t, store, id))
		m := pool(t, store, id)[0]
		other := "A"
		if m.Court == "A" {
			other = "B"
		}
		// A directory where tournament.md belongs: the read fails.
		path := filepath.Join(dir, "tournament.md")
		require.NoError(t, os.RemoveAll(path))
		require.NoError(t, os.Mkdir(path, 0o755))
		require.NoError(t, eng.UpdateMatchCourt(id, m.ID, other, CourtMove{}))
		for _, r := range pool(t, store, id) {
			if r.ID == m.ID {
				assert.Equal(t, other, r.Court, "the court move is saved")
			}
		}
		assert.Equal(t, before, numberedKnockoutTimes(bracket(t, store, id)), "the knockout times are left as they were")
	})

	t.Run("a time set by hand", func(t *testing.T) {
		eng, store, id := setup(t, []string{"A"})
		before := numberedKnockoutTimes(bracket(t, store, id))
		last := before["A"][len(before["A"])-1]
		require.NoError(t, eng.UpdateMatchTime(id, pool(t, store, id)[0].ID, last.Add(time.Hour).Format(scheduleClockLayout)))
		assert.Equal(t, before, numberedKnockoutTimes(bracket(t, store, id)))
	})

	t.Run("up on the first knockout match stays", func(t *testing.T) {
		eng, store, id := setup(t, []string{"A"})
		pm := pool(t, store, id)
		lastPool := pm[0]
		for _, m := range pm {
			if parseClockHHMM(m.ScheduledAt).After(parseClockHHMM(lastPool.ScheduledAt)) {
				lastPool = m
			}
		}
		var first state.BracketMatch
		for _, r := range bracket(t, store, id).Rounds {
			for _, m := range r {
				if m.MatchNumber == 1 {
					first = m
				}
			}
		}
		require.NotEmpty(t, first.ID)
		// The queue's swap: the moved match first, then its neighbour.
		require.NoError(t, eng.UpdateMatchTime(id, first.ID, lastPool.ScheduledAt))
		require.NoError(t, eng.UpdateMatchTime(id, lastPool.ID, first.ScheduledAt))
		got := ""
		for _, r := range bracket(t, store, id).Rounds {
			for _, m := range r {
				if m.ID == first.ID {
					got = m.ScheduledAt
				}
			}
		}
		assert.Equal(t, lastPool.ScheduledAt, got, "the knockout match the operator moved up stays ahead of the pool bout")
	})
}

// The push moves a knockout match past the pauses of its own shiaijo only: a
// lunch for B holds B's moved match and not A's.
func TestPushKnockoutPastPools_FollowsEachShiaijosPauses(t *testing.T) {
	comp := &state.Competition{StartTime: "09:00", KnockoutMatchDurationSeconds: 600, PoolMatchDurationSeconds: 600, Courts: []string{"A", "B"}}
	tournament := &state.Tournament{
		Courts:                   []string{"A", "B"},
		ClockToElapsedMultiplier: 1.0,
		Pauses:                   []state.Pause{{Name: "Lunch", Start: "12:00", Length: "1h", Courts: []string{"B"}}},
	}
	ko := func(id, court, at string, n int) state.BracketMatch {
		return state.BracketMatch{ID: id, Court: court, ScheduledAt: at, MatchNumber: n, Status: state.MatchStatusScheduled}
	}
	b := &state.Bracket{Rounds: [][]state.BracketMatch{{ko("a1", "A", "11:30", 1), ko("b1", "B", "11:30", 2)}}}
	// Both shiaijo's pools now end at 12:00.
	pm := []state.MatchResult{{ID: "p1", Court: "A", ScheduledAt: "11:50"}, {ID: "p2", Court: "B", ScheduledAt: "11:50"}}
	require.True(t, pushKnockoutPastPools(b, comp, tournament, pm))
	assert.Equal(t, "12:00", b.Rounds[0][0].ScheduledAt, "A has no lunch")
	assert.Equal(t, "13:00", b.Rounds[0][1].ScheduledAt, "B waits for its lunch")
}

// assertKnockoutWaits checks FR8 on a bracket a draw or a rebuild timed: every
// real match starts outside the pauses of its own shiaijo, and no earlier than
// the end of the real matches that feed it (for the match for third place, the
// semi-finals) and of the pools its drawn sides are places in. Times are read
// on the clock's day, as the draw gave them.
func assertKnockoutWaits(t *testing.T, b *state.Bracket, pm []state.MatchResult, comp *state.Competition, tourn *state.Tournament) {
	t.Helper()
	clock := newDayClock(comp, tourn)
	pools := storedPoolEnds(pm, clock, true).pools
	at := func(m *state.BracketMatch) time.Time {
		ts := parseClockHHMM(m.ScheduledAt)
		if ts.Before(clock.start) {
			ts = ts.AddDate(0, 0, 1)
		}
		return ts
	}
	byID := map[string]*state.BracketMatch{}
	var all []*state.BracketMatch
	for ri := range b.Rounds {
		for mi := range b.Rounds[ri] {
			m := &b.Rounds[ri][mi]
			byID[m.ID] = m
			all = append(all, m)
		}
	}
	if b.ThirdPlaceMatch != nil {
		all = append(all, b.ThirdPlaceMatch)
	}
	checked := 0
	for _, m := range all {
		if m.Status == state.MatchStatusCompleted || m.ScheduledAt == "" {
			continue
		}
		checked++
		start := at(m)
		assert.Truef(t, clock.skip(m.Court, start).Equal(start), "%s on %s at %s is inside a pause of its shiaijo", m.ID, m.Court, m.ScheduledAt)
		for _, f := range feedersOf(b, m) {
			if fm := byID[f]; fm != nil && fm.Status != state.MatchStatusCompleted {
				end := at(fm).Add(clock.slot(true))
				assert.Falsef(t, start.Before(end), "%s at %s starts before its feeder %s ends at %s", m.ID, m.ScheduledAt, f, end.Format("15:04"))
			}
		}
		for _, p := range labelPools(m) {
			if end, ok := pools[p]; ok {
				assert.Falsef(t, start.Before(end), "%s at %s starts before %s ends at %s", m.ID, m.ScheduledAt, p, end.Format("15:04"))
			}
		}
	}
	require.Positive(t, checked, "the bracket holds matches to play")
}

// drawWithTournament draws a competition on a tournament with no allowance and
// five-minute matches, and returns what the draw saved.
func drawWithTournament(t *testing.T, tourn *state.Tournament, format string, poolSize int, players int, mutate func(*state.Competition)) ([]state.MatchResult, *state.Bracket, *state.Competition) {
	t.Helper()
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveTournament(tourn))
	const id = "fr8"
	createTestCompetition(t, store, id, format, poolSize, func(c *state.Competition) {
		c.Courts = tourn.Courts
		c.KnockoutMatchDurationSeconds, c.PoolMatchDurationSeconds = 300, 300
		mutate(c)
	})
	roster := make([]domain.Player, players)
	for i, dojo := range uniqueDojos(players) {
		roster[i] = domain.Player{Name: fmt.Sprintf("P%02d", i+1), Dojo: dojo}
	}
	require.NoError(t, store.SaveParticipants(id, roster))
	require.NoError(t, eng.GenerateDraw(id))
	pm, err := store.LoadPoolMatches(id)
	require.NoError(t, err)
	b, err := store.LoadBracket(id)
	require.NoError(t, err)
	require.NotNil(t, b)
	comp, err := store.LoadCompetition(id)
	require.NoError(t, err)
	return pm, b, comp
}

// latestKnockoutEnd is when the last knockout match ends, on the clock's day.
func latestKnockoutEnd(b *state.Bracket, clock dayClock) time.Time {
	end := clock.start
	visit := func(m state.BracketMatch) {
		if m.Status == state.MatchStatusCompleted || m.ScheduledAt == "" {
			return
		}
		at := parseClockHHMM(m.ScheduledAt)
		if at.Before(clock.start) {
			at = at.AddDate(0, 0, 1)
		}
		if e := at.Add(clock.slot(true)); e.After(end) {
			end = e
		}
	}
	for _, r := range b.Rounds {
		for _, m := range r {
			visit(m)
		}
	}
	if b.ThirdPlaceMatch != nil {
		visit(*b.ThirdPlaceMatch)
	}
	return end
}

// FR8's example, to the minute: a 16-person knockout on A and B from 11:30, a
// lunch 12:00 to 13:00 on B only, five-minute matches. B's semi-final waits
// for B's lunch (13:00), and the final on A waits for it: 13:05, ending 13:10.
func TestDraw_KnockoutWaitsForItsFeeders_FR8Example(t *testing.T) {
	tourn := &state.Tournament{
		Courts:                   []string{"A", "B"},
		ClockToElapsedMultiplier: 1,
		Pauses:                   []state.Pause{{Name: "Lunch", Start: "12:00", Length: "1h", Courts: []string{"B"}}},
	}
	pm, b, comp := drawWithTournament(t, tourn, state.CompFormatKnockout, 3, 16, func(c *state.Competition) { c.StartTime = "11:30" })
	require.Len(t, b.Rounds, 4)
	semis := b.Rounds[2]
	final := b.Rounds[3][0]
	got := map[string]string{}
	for _, m := range semis {
		got[m.Court] = m.ScheduledAt
	}
	assert.Equal(t, map[string]string{"A": "12:00", "B": "13:00"}, got, "B's semi-final waits for B's lunch")
	assert.Equal(t, "A", final.Court)
	assert.Equal(t, "13:05", final.ScheduledAt, "the final waits for both semi-finals")
	assert.Equal(t, "13:10", latestKnockoutEnd(b, newDayClock(comp, tourn)).Format(scheduleClockLayout))
	assertKnockoutWaits(t, b, pm, comp, tourn)
}

// A knockout match waits for the pools its sides come from, on any shiaijo: a
// lunch on B holds B's pools past A's, and A's knockout waits for them.
func TestDraw_KnockoutWaitsForAPoolOnAnotherShiaijo(t *testing.T) {
	tourn := &state.Tournament{
		Courts:                   []string{"A", "B"},
		ClockToElapsedMultiplier: 1,
		Pauses:                   []state.Pause{{Name: "Lunch", Start: "09:10", Length: "1h", Courts: []string{"B"}}},
	}
	pm, b, comp := drawWithTournament(t, tourn, state.CompFormatMixed, 3, 12, func(c *state.Competition) {})
	assertKnockoutWaits(t, b, pm, comp, tourn)
	clock := newDayClock(comp, tourn)
	ends := storedPoolEnds(pm, clock, true)
	require.True(t, ends.courts["A"].Before(ends.courts["B"]), "B's lunch holds its pools later")
	waited := false
	for _, r := range b.Rounds {
		for _, m := range r {
			for _, p := range labelPools(&m) {
				if m.Court == "A" && ends.pools[p].After(ends.courts["A"]) {
					waited = true
					assert.Equal(t, ends.pools[p].Format(scheduleClockLayout), m.ScheduledAt, "%s waits for %s on B, not for A's pools", m.ID, p)
				}
			}
		}
	}
	assert.True(t, waited, "a match on A takes a place in a pool on B")
}

// Pools that run past midnight keep the knockout after them: the draw reads the
// times it has just given on their clock, so "00:05" ends after "23:55".
func TestDraw_KnockoutAfterPoolsThatRunPastMidnight(t *testing.T) {
	tourn := &state.Tournament{Courts: []string{"A"}, ClockToElapsedMultiplier: 1}
	pm, b, comp := drawWithTournament(t, tourn, state.CompFormatMixed, 3, 6, func(c *state.Competition) { c.StartTime = "23:40" })
	var poolTimes []string
	for _, m := range pm {
		poolTimes = append(poolTimes, m.ScheduledAt)
	}
	assert.ElementsMatch(t, []string{"23:40", "23:45", "23:50", "23:55", "00:00", "00:05"}, poolTimes)
	var koTimes []string
	for _, r := range b.Rounds {
		for _, m := range r {
			if m.MatchNumber > 0 {
				koTimes = append(koTimes, m.ScheduledAt)
			}
		}
	}
	assert.Equal(t, []string{"00:10", "00:15", "00:20"}, koTimes, "the semi-finals and the final, after the last pool bout")
	assertKnockoutWaits(t, b, pm, comp, tourn)
}

// pushBracket is a knockout on A, B and C whose matches carry their drawn
// places, for the push after a pool bout is added or moved.
func pushBracket() *state.Bracket {
	ko := func(id, court, at string, n int, a, b string, feeders ...string) state.BracketMatch {
		return state.BracketMatch{ID: id, Court: court, ScheduledAt: at, MatchNumber: n, Status: state.MatchStatusScheduled,
			PlaceholderA: a, PlaceholderB: b, Feeders: feeders}
	}
	return &state.Bracket{Rounds: [][]state.BracketMatch{
		{
			ko("a1", "A", "09:15", 1, "Pool A-1st", "Pool C-2nd"),
			ko("a2", "A", "09:20", 2, "Pool A-2nd", "Pool B-1st"),
			ko("b1", "B", "09:25", 3, "Pool B-2nd", "Pool A-3rd"),
		},
		{ko("c1", "C", "09:20", 4, "", "", "a1", "a2")},
		{ko("c2", "C", "09:25", 5, "", "", "c1", "b1")},
	}}
}

func pushTimes(b *state.Bracket) map[string]string {
	got := map[string]string{}
	for _, r := range b.Rounds {
		for _, m := range r {
			got[m.ID] = m.ScheduledAt
		}
	}
	if b.ThirdPlaceMatch != nil {
		got[b.ThirdPlaceMatch.ID] = b.ThirdPlaceMatch.ScheduledAt
	}
	return got
}

// A bout added to a pool after the draw (a tie-break on B) moves the knockout
// matches that take a place in that pool, on any shiaijo, and the matches they
// feed, across shiaijo; each pushes the ones after it on its shiaijo. Nothing
// else moves.
func TestPushKnockoutPastPools_AnAddedBoutPushesAcrossShiaijo(t *testing.T) {
	comp, tourn := fiveMinuteKnockout("09:00")
	pm := []state.MatchResult{
		{ID: "Pool A-0", Court: "A", ScheduledAt: "09:00"},
		{ID: "Pool A-1", Court: "A", ScheduledAt: "09:05"},
		{ID: "Pool A-2", Court: "A", ScheduledAt: "09:10"},
		{ID: "Pool B-0", Court: "B", ScheduledAt: "09:00"},
		{ID: "Pool C-0", Court: "B", ScheduledAt: "09:05"},
		{ID: "Pool C-TB-0", Court: "B", ScheduledAt: "09:10"},
		{ID: "Pool C-TB-1", Court: "B", ScheduledAt: "09:15"},
	}
	b := pushBracket()
	require.True(t, pushKnockoutPastPools(b, comp, tourn, pm, "Pool C-TB-0", "Pool C-TB-1"))
	assert.Equal(t, map[string]string{
		"a1": "09:20", // waits for pool C's tie-break on B (09:20)
		"a2": "09:25", // follows a1 on A
		"b1": "09:25", // B's own pools end 09:20: left as set
		"c1": "09:30", // waits for a2, moved on A
		"c2": "09:35", // follows c1 on C, and b1 is over by then
	}, pushTimes(b))
	assert.False(t, pushKnockoutPastPools(b, comp, tourn, pm, "Pool C-TB-0", "Pool C-TB-1"), "nothing left to move")
}

// With no pool bout named, only each shiaijo's own pool end moves its
// knockout, as before: a time set by hand that waits on a pool somewhere else
// is the operator's.
func TestPushKnockoutPastPools_LeavesATimeSetByHand(t *testing.T) {
	comp, tourn := fiveMinuteKnockout("09:00")
	pm := []state.MatchResult{
		{ID: "Pool A-0", Court: "A", ScheduledAt: "09:10"},
		{ID: "Pool C-0", Court: "B", ScheduledAt: "09:15"},
	}
	b := pushBracket()
	assert.False(t, pushKnockoutPastPools(b, comp, tourn, pm))
	assert.Equal(t, map[string]string{"a1": "09:15", "a2": "09:20", "b1": "09:25", "c1": "09:20", "c2": "09:25"}, pushTimes(b))
}

// A pool bout moved to another shiaijo (C) moves the matches there, as before,
// and the matches on other shiaijo that take a place in its pool.
func TestPushKnockoutPastPools_APoolBoutMovedToAnotherShiaijo(t *testing.T) {
	comp, tourn := fiveMinuteKnockout("09:00")
	pm := []state.MatchResult{
		{ID: "Pool A-0", Court: "A", ScheduledAt: "09:00"},
		{ID: "Pool A-1", Court: "A", ScheduledAt: "09:05"},
		{ID: "Pool A-2", Court: "C", ScheduledAt: "09:20"},
		{ID: "Pool B-0", Court: "B", ScheduledAt: "09:00"},
	}
	b := pushBracket()
	require.True(t, pushKnockoutPastPools(b, comp, tourn, pm, "Pool A-2"))
	assert.Equal(t, map[string]string{
		"a1": "09:25", // waits for pool A, now ending on C at 09:25
		"a2": "09:30", // follows a1 on A
		"b1": "09:25", // takes Pool A-3rd: already at 09:25
		"c1": "09:35", // waits for a2
		"c2": "09:40", // follows c1 on C, which C's own pool end moved first
	}, pushTimes(b))
}

// A shiaijo where a knockout match has started is not touched, the match for
// third place included, whatever it waits for.
func TestPushKnockoutPastPools_LeavesAStartedShiaijo(t *testing.T) {
	comp, tourn := fiveMinuteKnockout("09:00")
	pm := []state.MatchResult{
		{ID: "Pool A-0", Court: "A", ScheduledAt: "09:00"},
		{ID: "Pool C-0", Court: "B", ScheduledAt: "09:05"},
		{ID: "Pool C-TB-0", Court: "B", ScheduledAt: "09:20"},
	}
	b := pushBracket()
	b.ThirdPlaceMatch = &state.BracketMatch{ID: "bronze", Court: "C", ScheduledAt: "09:05", Status: state.MatchStatusRunning}
	require.True(t, pushKnockoutPastPools(b, comp, tourn, pm, "Pool C-TB-0"))
	got := pushTimes(b)
	assert.Equal(t, "09:25", got["a1"], "A has not started: a1 waits for pool C")
	assert.Equal(t, "09:20", got["c1"], "C's match for third place is running: C is left alone")
	assert.Equal(t, "09:25", got["c2"])
}
