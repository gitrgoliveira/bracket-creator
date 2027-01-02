package engine

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// shortBracket is the bracket.json release 2.8.0 saved for 49 entrants in pools
// of at least 3 on one shiaijo, Oversized send +1: pools A to G are in it, and
// the winners of H to P are not.
const shortBracket = "testdata/bracket_v2_8_0_nine_winners_missing.json"

// setupShortKnockout draws that competition and puts the bracket 2.8.0 saved
// in its place.
func setupShortKnockout(t *testing.T, mutate func(*state.Competition)) (*Engine, *state.Store, string) {
	t.Helper()
	eng, store, dir := setupTestEngine(t)
	const compID = "short"
	drawDojoComp(t, eng, store, compID, state.CompFormatMixed, 3, uniqueDojos(49), func(c *state.Competition) {
		c.PoolWinners, c.ExtraQualifiers = 1, state.ExtraQualifiersLargerPools
		if mutate != nil {
			mutate(c)
		}
	})
	pools, err := store.LoadPools(compID)
	require.NoError(t, err)
	require.Len(t, pools, 16)
	require.Len(t, pools[0].Players, 4, "pool A is the larger one, as it was in 2.8.0")
	raw, err := os.ReadFile(shortBracket)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(dir, "competitions", compID, "bracket.json"), raw, 0o600))
	return eng, store, dir
}

// winPool records every bout of the named pools, each won by whoever stands
// first in pools.csv, then puts the finishers in the knockout as a score does.
func winPool(t *testing.T, eng *Engine, store *state.Store, compID string, names ...string) {
	t.Helper()
	pools, err := store.LoadPools(compID)
	require.NoError(t, err)
	matches, err := store.LoadPoolMatches(compID)
	require.NoError(t, err)
	place := map[string]int{}
	for _, p := range pools {
		for i, pl := range p.Players {
			place[pl.ID] = i
		}
	}
	for i := range matches {
		m := &matches[i]
		if pool, _ := PoolNameFromMatchID(m.ID); !slices.Contains(names, pool) {
			continue
		}
		m.Status, m.Winner, m.WinnerID, m.IpponsA = state.MatchStatusCompleted, m.SideA, m.SideAID, []string{"M"}
		if place[m.SideBID] < place[m.SideAID] {
			m.Winner, m.WinnerID, m.IpponsA, m.IpponsB = m.SideB, m.SideBID, nil, []string{"M"}
		}
	}
	require.NoError(t, store.SavePoolMatches(compID, matches))
	_, _, err = eng.ResolveQualifiedPools(compID)
	require.NoError(t, err)
}

func updateBracket(t *testing.T, store *state.Store, compID string, mutate func(b *state.Bracket)) {
	t.Helper()
	require.NoError(t, store.UpdateBracket(compID, func(b *state.Bracket) error { mutate(b); return nil }))
}

func unseated(t *testing.T, eng *Engine, compID string) *UnseatedReport {
	t.Helper()
	got, err := eng.UnseatedQualifiers(compID)
	require.NoError(t, err)
	return got
}

func TestUnseatedQualifiers_NamesWhoASavedKnockoutLeavesOut(t *testing.T) {
	eng, store, _ := setupShortKnockout(t, nil)

	var want []UnseatedPlace
	for _, letter := range "HIJKLMNOP" {
		want = append(want, UnseatedPlace{Pool: "Pool " + string(letter), Rank: 1, Place: "1st"})
	}
	assert.Equal(t, &UnseatedReport{Missing: want, CanRebuild: true}, unseated(t, eng, "short"))

	// A decided pool names its winner, and one that is in the knockout is
	// found there by id once their name has taken the place's label.
	winPool(t, eng, store, "short", "Pool A", "Pool J")
	pools, err := store.LoadPools("short")
	require.NoError(t, err)
	winner := pools[9].Players[0]
	want[2] = UnseatedPlace{Pool: "Pool J", Rank: 1, Place: "1st", Name: winner.Name, Dojo: winner.Dojo, ID: winner.ID}
	assert.Equal(t, &UnseatedReport{Missing: want, CanRebuild: true}, unseated(t, eng, "short"))

	// Put back by hand, they are no longer missing, and a namesake in their
	// place does not count as them.
	updateBracket(t, store, "short", func(b *state.Bracket) {
		b.Rounds[0][1].SideA, b.Rounds[0][1].SideAID = winner.Name, "someone-else"
	})
	assert.Len(t, unseated(t, eng, "short").Missing, 9)
	updateBracket(t, store, "short", func(b *state.Bracket) { b.Rounds[0][1].SideAID = winner.ID })
	assert.Len(t, unseated(t, eng, "short").Missing, 8)
}

func TestUnseatedQualifiers_ALevelPlaceIsNamedByItsPlace(t *testing.T) {
	eng, store, _ := setupShortKnockout(t, nil)
	matches, err := store.LoadPoolMatches("short")
	require.NoError(t, err)
	for i := range matches {
		if pool, _ := PoolNameFromMatchID(matches[i].ID); pool == "Pool J" {
			matches[i].Status, matches[i].Decision = state.MatchStatusCompleted, "hikiwake"
		}
	}
	require.NoError(t, store.SavePoolMatches("short", matches))
	assert.Equal(t, UnseatedPlace{Pool: "Pool J", Rank: 1, Place: "1st"}, unseated(t, eng, "short").Missing[2],
		"every bout of pool J is fought, but its winner needs a tie-break first")
}

func TestUnseatedQualifiers_SaysNothingAboutAWholeKnockout(t *testing.T) {
	for _, mode := range []string{state.ExtraQualifiersNone, state.ExtraQualifiersLargerPools, state.ExtraQualifiersFillBracket} {
		t.Run("mode "+mode, func(t *testing.T) {
			eng, store, _ := setupTestEngine(t)
			drawDojoComp(t, eng, store, "whole", state.CompFormatMixed, 3, uniqueDojos(23), func(c *state.Competition) {
				c.PoolWinners, c.ExtraQualifiers = 1, mode
				if mode == state.ExtraQualifiersNone {
					c.PoolWinners = 2
				}
			})
			nobody := &UnseatedReport{Missing: []UnseatedPlace{}}
			assert.Equal(t, nobody, unseated(t, eng, "whole"), "draw-ready")
			pools, err := store.LoadPools("whole")
			require.NoError(t, err)
			winPool(t, eng, store, "whole", "Pool A", "Pool B")
			assert.Equal(t, nobody, unseated(t, eng, "whole"), "two pools decided")
			for _, p := range pools {
				winPool(t, eng, store, "whole", p.PoolName)
			}
			assert.Equal(t, nobody, unseated(t, eng, "whole"), "every pool decided")

			// Before 2.6.0 the pool settings of a started competition could be
			// edited. The draw made before the edit leaves nobody out.
			comp, err := store.LoadCompetition("whole")
			require.NoError(t, err)
			comp.PoolWinners, comp.ExtraQualifiers = 3, state.ExtraQualifiersNone
			require.NoError(t, store.SaveCompetition(comp))
			assert.Equal(t, nobody, unseated(t, eng, "whole"), "three winners a pool asked for after the draw")
		})
	}
	t.Run("formats with no pool-fed knockout", func(t *testing.T) {
		eng, store, _ := setupTestEngine(t)
		for _, format := range []string{state.CompFormatLeague, state.CompFormatKnockout} {
			drawDojoComp(t, eng, store, format, format, 3, uniqueDojos(6))
			assert.Empty(t, unseated(t, eng, format).Missing, format)
		}
		_, err := eng.UnseatedQualifiers("nowhere")
		var notFound *NotFoundError
		assert.ErrorAs(t, err, &notFound)
	})
}

func TestRebuildKnockout_SeatsEveryoneAndLeavesThePoolsAlone(t *testing.T) {
	eng, store, dir := setupShortKnockout(t, nil)
	winPool(t, eng, store, "short", "Pool A", "Pool J")
	folder := filepath.Join(dir, "competitions", "short")
	read := func(name string) string {
		raw, err := os.ReadFile(filepath.Join(folder, name))
		require.NoError(t, err)
		return string(raw)
	}
	old, poolsBefore, matchesBefore := read("bracket.json"), read("pools.csv"), read("pool-matches.csv")
	// A result taken back leaves a history; the rebuilt knockout uses its
	// match's id again. The pool bout's stays.
	for _, id := range []string{"m-r1-0", "Pool A-0"} {
		require.NoError(t, store.AppendMatchHistory("short", state.MatchHistoryEntry{MatchID: id}))
		require.NoError(t, store.AppendScoreLog("short", id, state.ScoreLogLine{Baseline: &state.ScoreBaseline{ID: "x", Door: "score"}}))
	}

	got, err := eng.RebuildKnockout("short")
	require.NoError(t, err)

	assert.Contains(t, got.KeptAs, "bracket.json.replaced-")
	assert.Equal(t, old, read(got.KeptAs), "the old knockout is kept as it was")
	assert.Equal(t, poolsBefore, read("pools.csv"))
	assert.Equal(t, matchesBefore, read("pool-matches.csv"))
	assert.Equal(t, &UnseatedReport{Missing: []UnseatedPlace{}}, unseated(t, eng, "short"))

	bracket, err := store.LoadBracket("short")
	require.NoError(t, err)
	pools, err := store.LoadPools("short")
	require.NoError(t, err)
	due := map[string]bool{pools[0].Players[0].Name: true, pools[0].Players[1].Name: true, pools[9].Players[0].Name: true}
	for i, p := range pools {
		if i != 0 && i != 9 {
			due[helper.QualifierLabel(p.PoolName, 1)] = true
		}
	}
	seated := map[string]bool{}
	for _, s := range firstBouts(bracket, currentSides) {
		seated[s.name] = true
	}
	assert.Equal(t, due, seated, "the decided pools' finishers, and the others' places")
	assert.False(t, bracket.Preview, "decided pools are in it")

	history, err := store.LoadMatchHistory("short", "m-r1-0")
	require.NoError(t, err)
	assert.Empty(t, history, "the new match does not inherit the old one's history")
	lines, err := store.LoadScoreLog("short", "m-r1-0")
	require.NoError(t, err)
	assert.Empty(t, lines)
	history, err = store.LoadMatchHistory("short", "Pool A-0")
	require.NoError(t, err)
	assert.Len(t, history, 1, "a pool bout keeps its history")

	_, err = eng.RebuildKnockout("short")
	assert.ErrorIs(t, err, ErrNobodyUnseated, "a second tap finds nobody missing")
}

func TestRebuildKnockout_EndsCallMarksFromOldBracket(t *testing.T) {
	eng, store, _ := setupShortKnockout(t, nil)
	winPool(t, eng, store, "short", "Pool A")

	old, err := store.LoadBracket("short")
	require.NoError(t, err)
	m := old.MatchByID("m-r1-0")
	require.NotNil(t, m)
	require.NotEmpty(t, m.SideAID)
	require.NotEmpty(t, m.SideBID)

	calledAt := serverNowMs()
	callRes, err := eng.SetCourtCall("short", m.ID, CourtCallRequest{
		Called: true, Court: m.Court, SideAID: m.SideAID, SideBID: m.SideBID, ModifiedAt: calledAt,
	})
	require.NoError(t, err)
	require.True(t, callRes.Applied)
	require.NotNil(t, callRes.Match.Call)
	require.True(t, callRes.Match.Call.On)

	_, err = eng.RebuildKnockout("short")
	require.NoError(t, err)

	rebuilt, err := store.LoadBracket("short")
	require.NoError(t, err)
	after := rebuilt.MatchByID("m-r1-0")
	require.NotNil(t, after)
	require.NotNil(t, after.Call, "rebuilt match keeps the old call mark ended so open pages drop it")
	assert.False(t, after.Call.On)
	assert.Greater(t, after.Call.At, calledAt)
	assert.False(t, after.IsCalled())

	other := rebuilt.MatchByID("m-r1-1")
	require.NotNil(t, other)
	assert.Nil(t, other.Call)
}

// The old knockout may have waited for another competition on its shiaijo.
func TestRebuildKnockout_StartsNoEarlierThanTheOldKnockout(t *testing.T) {
	eng, store, _ := setupShortKnockout(t, nil)
	updateBracket(t, store, "short", func(b *state.Bracket) {
		for ri := range b.Rounds {
			for mi := range b.Rounds[ri] {
				b.Rounds[ri][mi].ScheduledAt = "16:30"
			}
		}
	})
	_, err := eng.RebuildKnockout("short")
	require.NoError(t, err)
	bracket, err := store.LoadBracket("short")
	require.NoError(t, err)
	assert.Equal(t, "16:30", knockoutStarts(bracket)["A"].Format("15:04"))
}

func TestRebuildKnockout_RefusesOnceAKnockoutMatchIsFought(t *testing.T) {
	for name, fight := range map[string]func(m *state.BracketMatch){
		"running":                                func(m *state.BracketMatch) { m.Status = state.MatchStatusRunning },
		"finished":                               func(m *state.BracketMatch) { m.Status, m.Winner = state.MatchStatusCompleted, m.SideA },
		"sent back to the queue with its points": func(m *state.BracketMatch) { m.IpponsA = []string{"M"} },
	} {
		t.Run(name, func(t *testing.T) {
			eng, store, dir := setupShortKnockout(t, nil)
			winPool(t, eng, store, "short", "Pool A")
			updateBracket(t, store, "short", func(b *state.Bracket) { fight(&b.Rounds[0][0]) })
			path := filepath.Join(dir, "competitions", "short", "bracket.json")
			before, err := os.ReadFile(path)
			require.NoError(t, err)

			report := unseated(t, eng, "short")
			assert.Len(t, report.Missing, 9, "they are still named")
			assert.False(t, report.CanRebuild)
			_, err = eng.RebuildKnockout("short")
			require.ErrorIs(t, err, ErrKnockoutFought)

			after, err := os.ReadFile(path)
			require.NoError(t, err)
			assert.Equal(t, string(before), string(after))
			kept, err := filepath.Glob(path + ".*")
			require.NoError(t, err)
			assert.Empty(t, kept, "nothing was set aside")
		})
	}
	t.Run("a knockout that holds everyone", func(t *testing.T) {
		eng, store, _ := setupTestEngine(t)
		drawDojoComp(t, eng, store, "whole", state.CompFormatMixed, 3, uniqueDojos(12))
		_, err := eng.RebuildKnockout("whole")
		require.ErrorIs(t, err, ErrNobodyUnseated)
		_, err = eng.RebuildKnockout("nowhere")
		var notFound *NotFoundError
		require.ErrorAs(t, err, &notFound)
	})
}

// A place the old knockout did not hold can be level in a decided pool. The
// rebuilt knockout waits for it, and the pool gets its tie-break bout.
func TestRebuildKnockout_ALevelPlaceWaitsForItsTieBreak(t *testing.T) {
	eng, store, _ := setupShortKnockout(t, nil)
	matches, err := store.LoadPoolMatches("short")
	require.NoError(t, err)
	for i := range matches {
		if pool, _ := PoolNameFromMatchID(matches[i].ID); pool == "Pool J" {
			matches[i].Status, matches[i].Decision = state.MatchStatusCompleted, "hikiwake"
		}
	}
	require.NoError(t, store.SavePoolMatches("short", matches))

	_, err = eng.RebuildKnockout("short")
	require.NoError(t, err)

	bracket, err := store.LoadBracket("short")
	require.NoError(t, err)
	assert.Contains(t, firstBouts(bracket, currentSides), seat{name: "Pool J-1st"})
	matches, err = store.LoadPoolMatches("short")
	require.NoError(t, err)
	ties := 0
	for _, m := range matches {
		if IsTiebreakerMatchID(m.ID) {
			ties++
		}
	}
	assert.Positive(t, ties, "the level places of pool J are fought for")
}

func TestRebuildKnockout_ATeamsLineupFollowsIt(t *testing.T) {
	eng, store, _ := setupShortKnockout(t, swapTeamComp)
	winPool(t, eng, store, "short", "Pool A", "Pool F")
	pools, err := store.LoadPools("short")
	require.NoError(t, err)
	team := pools[5].Players[0].ID
	last := func() string {
		ids := teamMatchIDs(t, store, "short", team)
		require.Len(t, ids, 3, "two pool matches and the knockout one")
		return ids[2]
	}
	was := last()
	saveSwapLineup(t, store, "short", team, was, "knockout fighter")
	saveSwapLineup(t, store, "short", team, "", "starting fighter")

	got, err := eng.RebuildKnockout("short")
	require.NoError(t, err)
	assert.True(t, got.LineupsChanged)

	now := last()
	require.NotEqual(t, was, now, "the fixture must move the team")
	assert.Equal(t, map[[2]string]string{
		{team, now}: "knockout fighter",
		{team, ""}:  "starting fighter",
	}, storedLineups(t, store, "short"))
	inForce, err := eng.LineupInForce("short", team, now)
	require.NoError(t, err)
	assert.Equal(t, "knockout fighter", inForce.Lineup.Positions[domain.PositionNumbered(1)])
}

func TestSummariseUnseated_CountsAndReadsNothingForAWholeKnockout(t *testing.T) {
	eng, store, _ := setupShortKnockout(t, nil)
	load := func() (*state.Competition, *state.Bracket, []helper.Pool) {
		comp, err := store.LoadCompetition("short")
		require.NoError(t, err)
		bracket, err := store.LoadBracket("short")
		require.NoError(t, err)
		pools, err := store.LoadPools("short")
		require.NoError(t, err)
		return comp, bracket, pools
	}
	comp, bracket, pools := load()
	got, err := SummariseUnseated(store, comp, bracket, pools)
	require.NoError(t, err)
	assert.Equal(t, &UnseatedSummary{Count: 9, Winners: true, CanRebuild: true}, got)

	_, err = eng.RebuildKnockout("short")
	require.NoError(t, err)
	comp, bracket, pools = load()
	// A nil store would panic on any read.
	got, err = SummariseUnseated(nil, comp, bracket, pools)
	require.NoError(t, err)
	assert.Nil(t, got)
	got, err = SummariseUnseated(nil, comp, nil, nil)
	require.NoError(t, err)
	assert.Nil(t, got, "a bracket or pools that did not load say nothing")
}

// Rebuild the knockout is a draw of the knockout (FR8): no shiaijo starts
// earlier than the old knockout did there, and each match then waits for the
// matches and pools that feed it and skips its own shiaijo's pauses. Here the
// 2.8.0 bracket ran on A from 13:15, and B is held by a pause until 15:00.
func TestRebuildKnockout_WaitsForItsFeedersAndEachShiaijosPauses(t *testing.T) {
	eng, store, _ := setupShortKnockout(t, func(c *state.Competition) { c.Courts = []string{"A", "B"} })
	tourn := &state.Tournament{
		Courts:                   []string{"A", "B"},
		ClockToElapsedMultiplier: 1,
		Pauses:                   []state.Pause{{Name: "Lunch", Start: "09:00", Length: "6h", Courts: []string{"B"}}},
	}
	require.NoError(t, store.SaveTournament(tourn))
	old, err := store.LoadBracket("short")
	require.NoError(t, err)
	require.Equal(t, map[string]string{"A": "13:15"}, clockStrings(knockoutStarts(old)))

	_, err = eng.RebuildKnockout("short")
	require.NoError(t, err)

	bracket, err := store.LoadBracket("short")
	require.NoError(t, err)
	pm, err := store.LoadPoolMatches("short")
	require.NoError(t, err)
	comp, err := store.LoadCompetition("short")
	require.NoError(t, err)
	assert.Equal(t, map[string]string{"A": "13:15", "B": "15:00"}, clockStrings(knockoutStarts(bracket)),
		"A no earlier than the old knockout, B after its pause")
	assertKnockoutWaits(t, bracket, pm, comp, tourn)
}

// clockStrings shows a per-shiaijo map of clock times as "HH:MM".
func clockStrings(m map[string]time.Time) map[string]string {
	out := map[string]string{}
	for k, v := range m {
		out[k] = v.Format(scheduleClockLayout)
	}
	return out
}
