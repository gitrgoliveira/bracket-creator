package engine

import (
	"fmt"
	"math/rand/v2"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// buildLeagueMatches builds a []state.MatchResult for all n*(n-1)/2 pairs
// using CircleMethodRounds so each match carries its Round number. Players
// are named "P0".."P{n-1}" and carry a matching participant id
// ("id-P0".."id-P{n-1}"): dealLeague resolves the rest guarantee by
// SideAID/SideBID (operator ruling bc-pnum), so a fixture with no ids would
// have every player collapse onto the same empty-string bucket.
func buildLeagueMatches(n int) []state.MatchResult {
	rounds := helper.CircleMethodRounds(n)
	var matches []state.MatchResult
	k := 0
	for ri, round := range rounds {
		for _, pair := range round {
			matches = append(matches, state.MatchResult{
				ID:      fmt.Sprintf("m%03d", k),
				SideA:   fmt.Sprintf("P%d", pair.A),
				SideB:   fmt.Sprintf("P%d", pair.B),
				SideAID: fmt.Sprintf("id-P%d", pair.A),
				SideBID: fmt.Sprintf("id-P%d", pair.B),
				Round:   ri,
				Status:  state.MatchStatusScheduled,
			})
			k++
		}
	}
	return matches
}

// courtLabels returns the first n shiaijo labels ("A", "B", ...). The labels
// come from helper.CourtLabel, which is what the workbook and the scheduler
// print, so a test's court names and a rendered sheet's compare directly.
func courtLabels(n int) []string {
	labels := make([]string, n)
	for i := range n {
		labels[i] = helper.CourtLabel(i)
	}
	return labels
}

// verifyCompleteness checks that every (i,j) pair with i<j appears exactly
// once in the output and that the total match count equals n*(n-1)/2.
func verifyCompleteness(t *testing.T, ordered []state.MatchResult, n int) {
	t.Helper()
	expected := n * (n - 1) / 2
	require.Len(t, ordered, expected, "total match count: want %d, got %d", expected, len(ordered))

	type pair struct{ a, b string }
	seen := make(map[pair]int, expected)
	for _, m := range ordered {
		a, b := m.SideA, m.SideB
		if a > b {
			a, b = b, a
		}
		seen[pair{a, b}]++
	}
	assert.Len(t, seen, expected, "unique pairs count mismatch")
	for p, count := range seen {
		assert.Equal(t, 1, count, "pair (%s,%s) appears %d times, want 1", p.a, p.b, count)
	}
}

// verifyG1 checks that within every slot no player appears in two matches.
func verifyG1(t *testing.T, ordered []state.MatchResult, slots []int) {
	t.Helper()
	// group match indices by slot
	bySlot := make(map[int][]int)
	for i, s := range slots {
		bySlot[s] = append(bySlot[s], i)
	}
	for s, idxs := range bySlot {
		seen := make(map[string]bool)
		for _, idx := range idxs {
			m := ordered[idx]
			assert.Falsef(t, seen[m.SideA], "slot %d: player %q appears in multiple matches (G1 violation)", s, m.SideA)
			assert.Falsef(t, seen[m.SideB], "slot %d: player %q appears in multiple matches (G1 violation)", s, m.SideB)
			seen[m.SideA] = true
			seen[m.SideB] = true
		}
	}
}

// verifyG2 checks that no player has matches in two adjacent slots.
func verifyG2(t *testing.T, ordered []state.MatchResult, slots []int) {
	t.Helper()
	// lastSlot[player] -> the most recent slot index seen
	lastSlot := make(map[string]int)
	// Walk in slot order so we can detect adjacency.
	// Build (slot, matchIdx) pairs sorted by slot.
	type entry struct {
		slot int
		idx  int
	}
	entries := make([]entry, len(slots))
	for i, s := range slots {
		entries[i] = entry{s, i}
	}
	// Sort by slot asc, then by original index for determinism.
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].slot != entries[j].slot {
			return entries[i].slot < entries[j].slot
		}
		return entries[i].idx < entries[j].idx
	})

	for _, e := range entries {
		m := ordered[e.idx]
		for _, player := range []string{m.SideA, m.SideB} {
			if prev, ok := lastSlot[player]; ok {
				assert.NotEqual(t, e.slot-1, prev,
					"G2 violation: player %q is in slot %d and slot %d (adjacent)", player, prev, e.slot)
			}
			lastSlot[player] = e.slot
		}
	}
}

// --- Completeness + G1 + G2 at SuggestedMaxCourts ---

func TestDealLeague_CompletenessG1G2(t *testing.T) {
	t.Parallel()

	sizes := []int{2, 3, 5, 6, 7, 8, 10, 12, 16}
	for _, n := range sizes {
		t.Run(fmt.Sprintf("n=%d", n), func(t *testing.T) {
			t.Parallel()
			numCourts := SuggestedMaxCourts(n)
			courts := courtLabels(numCourts)
			matches := buildLeagueMatches(n)

			ordered, slots := dealPlain(matches, courts)

			require.Len(t, slots, len(ordered), "slots and ordered must be same length")

			verifyCompleteness(t, ordered, n)
			verifyG1(t, ordered, slots)
			verifyG2(t, ordered, slots)
		})
	}
}

// --- Warning zone: numCourts = floor(n/2) (one above SuggestedMaxCourts) ---
// G2 is a hard invariant (idle slots are inserted when needed), so it holds
// here too regardless of court count. This test asserts correctness (G1/G2),
// not schedule length; the court count changes how the matches pack into slots
// but never whether the rest guarantee holds.

func TestDealLeague_WarningZone_StillG2(t *testing.T) {
	t.Parallel()

	sizes := []int{4, 6, 8, 10, 12, 16}
	for _, n := range sizes {
		t.Run(fmt.Sprintf("n=%d_courts=%d", n, n/2), func(t *testing.T) {
			t.Parallel()
			numCourts := n / 2 // warning zone: one more than SuggestedMaxCourts
			courts := courtLabels(numCourts)
			matches := buildLeagueMatches(n)

			ordered, slots := dealPlain(matches, courts)

			require.Len(t, slots, len(ordered), "slots and ordered must be same length")
			verifyCompleteness(t, ordered, n)
			verifyG1(t, ordered, slots)
			verifyG2(t, ordered, slots)
		})
	}
}

// --- numCourts == 1 ---

func TestDealLeague_SingleCourt(t *testing.T) {
	t.Parallel()

	// With one court each slot holds one match, so ordering alone must space
	// every player out: G1 is trivial and G2 (no back-to-back) still holds
	// for all n via idle-slot insertion.
	for _, n := range []int{3, 4, 5, 6, 8} {
		t.Run(fmt.Sprintf("n=%d_singlecourt", n), func(t *testing.T) {
			t.Parallel()
			courts := []string{"A"}
			matches := buildLeagueMatches(n)

			ordered, slots := dealPlain(matches, courts)

			require.Len(t, slots, len(ordered))
			verifyCompleteness(t, ordered, n)
			verifyG1(t, ordered, slots) // trivially holds with 1 court
			verifyG2(t, ordered, slots)
		})
	}
}

// --- Empty input ---

func TestDealLeague_Empty(t *testing.T) {
	ordered, slots := dealPlain(nil, []string{"A"})
	assert.Empty(t, ordered)
	assert.Empty(t, slots)
}

// TestScheduleLeagueSlots_IDlessMatchesFailClosed pins bc-pnum review
// finding 10: getLastSlot/used are keyed by SideAID/SideBID, so every
// id-less match (a hand-built fixture that predates the draw -- production
// matches always carry ids, see this function's own doc comment) shares
// the SAME "" bucket regardless of which real players it names. Two
// UNRELATED id-less matches (no player in common) therefore cannot be
// placed in the same slot even on a two-court schedule: the first one
// placed sets used[""], which then reads as a G1 violation for the second.
// This is the safe (fails CLOSED) direction -- it denies a legitimate
// simultaneous pairing rather than risking two matches that actually DO
// share a player colliding -- so this test pins that behavior rather than
// treating it as a bug to fix.
func TestDealLeague_IDlessMatchesFailClosed(t *testing.T) {
	matches := []state.MatchResult{
		{ID: "m0", SideA: "Alice", SideB: "Bob", Round: 0, Status: state.MatchStatusScheduled},
		{ID: "m1", SideA: "Carol", SideB: "Dave", Round: 0, Status: state.MatchStatusScheduled},
	}
	ordered, slots := dealPlain(matches, []string{"A", "B"})

	require.Len(t, slots, 2)
	require.Len(t, ordered, 2, "both matches must still appear exactly once (completeness)")
	assert.NotEqual(t, slots[0], slots[1],
		"two unrelated id-less matches must NOT share a slot: used[\"\"] fails closed rather than "+
			"risking two matches that actually share a player colliding")
}

// --- timing the deal ---

// dealPlain deals a league on courts from 09:00 with no pause and no floor.
func dealPlain(matches []state.MatchResult, courts []string) ([]state.MatchResult, []int) {
	ordered, slots, _ := dealLeague(matches, courts, newDayClock(&state.Competition{StartTime: "09:00", Courts: courts}, nil), nil)
	return ordered, slots
}

func TestDealLeague_ASlotSharesOneTimeAndTheNextFollowsOneMatchLater(t *testing.T) {
	comp := &state.Competition{StartTime: "09:00", PoolMatchDurationSeconds: 180, Courts: []string{"A", "B"}}
	tournament := &state.Tournament{ClockToElapsedMultiplier: 1.5}
	clock := newDayClock(comp, tournament)

	ordered, slots, ends := dealLeague(buildLeagueMatches(6), comp.Courts, clock, nil)

	perMatch := perMatchElapsedMinutes(comp, tournament, false)
	require.Equal(t, 0, slots[0])
	require.Equal(t, 0, slots[1])
	assert.Equal(t, ordered[0].ScheduledAt, ordered[1].ScheduledAt, "both slot-0 matches start together")
	assert.Equal(t, []string{"A", "B"}, []string{ordered[0].Court, ordered[1].Court}, "a slot fills the shiaijo in order")
	for i := 1; i < len(ordered); i++ {
		gap := minutesBetween(t, ordered[i-1].ScheduledAt, ordered[i].ScheduledAt)
		assert.Equal(t, (slots[i]-slots[i-1])*perMatch, gap, "slot %d starts %d matches after slot %d", slots[i], slots[i]-slots[i-1], slots[i-1])
	}
	last := ordered[len(ordered)-1]
	assert.Equal(t, parseClockHHMM(last.ScheduledAt).Add(time.Duration(perMatch)*time.Minute), ends.latest(clock.start), "the day ends one match after the last slot starts")
}

func TestDealLeague_EmptyMatches(t *testing.T) {
	comp := &state.Competition{StartTime: "09:00", PoolMatchDurationSeconds: 180}
	out, slots, ends := dealLeague(nil, nil, newDayClock(comp, nil), nil)
	assert.Empty(t, out)
	assert.Empty(t, slots)
	assert.Empty(t, ends.courts, "no match, no end")
	assert.True(t, ends.latest(parseClockHHMM("09:00")).Equal(parseClockHHMM("09:00")))
}

func TestDealLeague_APauseForEveryShiaijoHoldsTheSlot(t *testing.T) {
	// Start at 11:57, 3-minute matches: slot 0 at 11:57, and slot 1 would be at
	// 12:00, inside the lunch, so it waits until 13:00.
	comp := &state.Competition{StartTime: "11:57", PoolMatchDurationSeconds: 180, Courts: []string{"A"}}
	tournament := &state.Tournament{
		ClockToElapsedMultiplier: 1.0,
		Pauses:                   []state.Pause{{Name: "Lunch", Start: "12:00", Length: "1h"}},
	}
	out, _, _ := dealLeague(buildLeagueMatches(4), comp.Courts, newDayClock(comp, tournament), nil)
	assert.Equal(t, "11:57", out[0].ScheduledAt)
	assert.Equal(t, "13:00", out[1].ScheduledAt, "the slot after the first waits for the lunch to end")
}

// --- Integration: generatePools produces G1/G2-compliant League schedule ---

func TestGeneratePools_League_G1G2(t *testing.T) {
	t.Parallel()

	// Every case must satisfy G1 and G2: G2 is a hard invariant at any court
	// count, so a 1-court league is included alongside the SuggestedMaxCourts
	// cases. Court count only changes schedule length, not the guarantee. The
	// lunch case exercises the pause skip so a lunch break between two
	// of a player's matches never reads as a false adjacency.
	tests := []struct {
		n         int
		courts    []string
		startTime string
		lunch     bool
	}{
		{n: 6, courts: courtLabels(SuggestedMaxCourts(6)), startTime: "09:00"},
		{n: 8, courts: courtLabels(SuggestedMaxCourts(8)), startTime: "09:00"},
		{n: 10, courts: courtLabels(SuggestedMaxCourts(10)), startTime: "09:00"},
		{n: 6, courts: []string{"A"}, startTime: "09:00"},              // single court still gets G2 via idle slots
		{n: 8, courts: []string{"A"}, startTime: "11:50", lunch: true}, // slots straddle the noon lunch pause
	}

	for _, tt := range tests {
		t.Run(fmt.Sprintf("n=%d_courts=%d_lunch=%v", tt.n, len(tt.courts), tt.lunch), func(t *testing.T) {
			t.Parallel()

			eng, store, _ := setupTestEngine(t)
			compID := fmt.Sprintf("league-g1g2-%d-%d-%v", tt.n, len(tt.courts), tt.lunch)

			if tt.lunch {
				require.NoError(t, store.SaveTournament(&state.Tournament{
					Pauses: []state.Pause{{Name: "Lunch", Start: "12:00", Length: "1h"}},
				}))
			}

			comp := &state.Competition{
				ID:           compID,
				Name:         "League G1G2 Test",
				Kind:         "individual",
				Format:       state.CompFormatLeague,
				PoolSize:     tt.n,
				PoolSizeMode: "min",
				PoolWinners:  1,
				RoundRobin:   true,
				Courts:       tt.courts,
				StartTime:    tt.startTime,
				Status:       "setup",
			}
			require.NoError(t, store.SaveCompetition(comp))

			saveTestParticipants(t, store, compID, names(tt.n))

			require.NoError(t, eng.StartCompetition(compID))

			matches, err := store.LoadPoolMatches(compID)
			require.NoError(t, err)
			require.NotEmpty(t, matches)

			expectedTotal := tt.n * (tt.n - 1) / 2
			assert.Len(t, matches, expectedTotal, "wrong total match count")

			// G1: matches sharing a start time (one slot) must not share a player.
			byTime := make(map[string][]state.MatchResult)
			for _, m := range matches {
				byTime[m.ScheduledAt] = append(byTime[m.ScheduledAt], m)
			}
			for timeStr, group := range byTime {
				seen := make(map[string]bool)
				for _, m := range group {
					assert.Falsef(t, seen[m.SideA], "time %s: player %q in multiple simultaneous matches (G1)", timeStr, m.SideA)
					assert.Falsef(t, seen[m.SideB], "time %s: player %q in multiple simultaneous matches (G1)", timeStr, m.SideB)
					seen[m.SideA] = true
					seen[m.SideB] = true
				}
			}

			// G2: no player appears in two adjacent slots. Wall-clock minute gaps
			// cannot detect this across a pause boundary (a skip inflates
			// the gap of an adjacent pair), so map each ScheduledAt back to its
			// slot INDEX by replaying the same cursor loop dealLeague
			// uses (the day's clock: firstOpen + perMatch steps),
			// then assert no player has two matches in consecutive slot indices.
			loadedComp, err := store.LoadCompetition(compID)
			require.NoError(t, err)
			tournament, err := store.LoadTournament()
			require.NoError(t, err)
			state.ApplyTournamentDefaults(tournament)
			state.ApplyCompetitionDefaults(loadedComp)
			perMatch := perMatchElapsedMinutes(loadedComp, tournament, false)
			require.Positive(t, perMatch)

			clock := newDayClock(loadedComp, tournament)
			timeToSlot := make(map[string]int)
			cursor := clock.start
			for k := 0; k < len(matches)*3+2; k++ { // generous bound: idle slots at most ~1 per match
				cursor = clock.firstOpen(loadedComp.Courts, cursor)
				timeToSlot[cursor.Format(scheduleClockLayout)] = k
				cursor = cursor.Add(time.Duration(perMatch) * time.Minute)
			}

			byPlayer := make(map[string][]int)
			for _, m := range matches {
				s, ok := timeToSlot[m.ScheduledAt]
				require.Truef(t, ok, "match time %s not found in replayed slot grid", m.ScheduledAt)
				byPlayer[m.SideA] = append(byPlayer[m.SideA], s)
				byPlayer[m.SideB] = append(byPlayer[m.SideB], s)
			}
			for player, slotIdxs := range byPlayer {
				sort.Ints(slotIdxs)
				for i := 1; i < len(slotIdxs); i++ {
					assert.Greaterf(t, slotIdxs[i]-slotIdxs[i-1], 1,
						"G2 violation: player %q in adjacent slots %d and %d", player, slotIdxs[i-1], slotIdxs[i])
				}
			}
		})
	}
}

// Each pool's bouts are numbered in the order they are played (operator
// ruling 2026-10-04: "Should be in playing order and both ids should be in
// sync"). The draw reorders a league so nobody fights twice in a row; the
// ids are given after that, so "Pool A-0" is the first bout played, and the
// id's number, the console's "Match N of M", the server's label and the
// workbook all name a bout alike. A mixed draw's pools keep the same rule.
func TestGeneratePools_BoutsAreNumberedInPlayingOrder(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		name     string
		format   string
		poolSize int
		courts   []string
	}{
		{"league", state.CompFormatLeague, 6, []string{"A", "B"}},
		{"two pools", state.CompFormatMixed, 3, []string{"A", "B"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			eng, store, _ := setupTestEngine(t)
			compID := "play-order-" + strings.ReplaceAll(tt.name, " ", "-")
			comp := &state.Competition{
				ID: compID, Name: "Play order", Kind: "individual", Format: tt.format,
				PoolSize: tt.poolSize, PoolSizeMode: "min", PoolWinners: 1, RoundRobin: true,
				Courts: tt.courts, StartTime: "09:00", Status: "setup",
			}
			require.NoError(t, store.SaveCompetition(comp))
			saveTestParticipants(t, store, compID, names(6))
			require.NoError(t, eng.StartCompetition(compID))

			matches, err := store.LoadPoolMatches(compID)
			require.NoError(t, err)
			require.NotEmpty(t, matches)
			next := map[string]int{}
			for i, m := range matches {
				pool := m.ID[:strings.LastIndex(m.ID, "-")]
				assert.Equalf(t, fmt.Sprintf("%s-%d", pool, next[pool]), m.ID, "row %d is numbered by its place in the playing order", i)
				next[pool]++
				if i > 0 && matches[i-1].Court == m.Court {
					assert.LessOrEqualf(t, matches[i-1].ScheduledAt, m.ScheduledAt, "a court's rows are saved in the playing order (row %d)", i)
				}
			}
		})
	}
}

// A pause on one of a league's shiaijo holds that shiaijo only: the league goes
// on on the others, and the one in the pause takes matches again once it ends.
// Lunches on both hold the slot until the first one ends.
func TestDealLeague_GoesOnOnTheShiaijoAPauseLeavesOpen(t *testing.T) {
	comp := &state.Competition{StartTime: "11:30", PoolMatchDurationSeconds: 600, Courts: []string{"A", "B"}}
	tournament := &state.Tournament{
		Courts: []string{"A", "B"}, ClockToElapsedMultiplier: 1.0,
		Pauses: []state.Pause{{Name: "Lunch", Start: "12:00", Length: "1h", Courts: []string{"B"}}},
	}
	clock := newDayClock(comp, tournament)
	ordered, slots, _ := dealLeague(buildLeagueMatches(8), comp.Courts, clock, nil)
	checkLeagueDeal(t, ordered, slots, 8, clock, nil)

	lunchOnA := 0
	for _, m := range ordered {
		at := parseClockHHMM(m.ScheduledAt)
		inLunch := !at.Before(parseClockHHMM("12:00")) && at.Before(parseClockHHMM("13:00"))
		if inLunch {
			assert.Equalf(t, "A", m.Court, "%s starts at %s, inside B's lunch", m.ID, m.ScheduledAt)
			lunchOnA++
		}
	}
	assert.Positive(t, lunchOnA, "A keeps going through B's lunch")

	tournament.Pauses = []state.Pause{
		{Name: "Lunch A", Start: "12:00", Length: "30m", Courts: []string{"A"}},
		{Name: "Lunch B", Start: "12:00", Length: "1h", Courts: []string{"B"}},
	}
	clock = newDayClock(comp, tournament)
	ordered, slots, _ = dealLeague(buildLeagueMatches(8), comp.Courts, clock, nil)
	checkLeagueDeal(t, ordered, slots, 8, clock, nil)
	for _, m := range ordered {
		at := parseClockHHMM(m.ScheduledAt)
		assert.Falsef(t, !at.Before(parseClockHHMM("12:00")) && at.Before(parseClockHHMM("12:30")), "%s starts at %s, while both shiaijo are in a pause", m.ID, m.ScheduledAt)
	}
}

// checkLeagueDeal checks what every deal and replay must hold: every pairing
// once (when n > 0), nobody in two matches of a slot or in two slots in a row,
// one match per shiaijo in a slot, one time per slot and later times for later
// slots, no start inside a pause that holds the match's shiaijo, and no start
// before the clock's start or the floor of the match's shiaijo.
func checkLeagueDeal(t *testing.T, ordered []state.MatchResult, slots []int, n int, clock dayClock, floor map[string]time.Time) {
	t.Helper()
	require.Len(t, slots, len(ordered))
	if n > 0 {
		verifyCompleteness(t, ordered, n)
	}
	verifyG1(t, ordered, slots)
	verifyG2(t, ordered, slots)
	slotTime := map[int]time.Time{}
	slotCourts := map[int]map[string]bool{}
	for i, m := range ordered {
		at := parseClockHHMM(m.ScheduledAt)
		s := slots[i]
		if prev, ok := slotTime[s]; ok {
			assert.Truef(t, prev.Equal(at), "slot %d has two times: %s and %s", s, prev.Format("15:04"), m.ScheduledAt)
		}
		slotTime[s] = at
		if slotCourts[s] == nil {
			slotCourts[s] = map[string]bool{}
		}
		assert.Falsef(t, slotCourts[s][m.Court], "slot %d has two matches on shiaijo %s", s, m.Court)
		slotCourts[s][m.Court] = true
		assert.Truef(t, clock.skip(m.Court, at).Equal(at), "%s starts at %s on %s, inside a pause", m.ID, m.ScheduledAt, m.Court)
		assert.Falsef(t, at.Before(clock.start), "%s starts at %s, before the day's start", m.ID, m.ScheduledAt)
		if f, ok := floor[m.Court]; ok {
			assert.Falsef(t, at.Before(f), "%s starts at %s on %s, before its floor %s", m.ID, m.ScheduledAt, m.Court, f.Format("15:04"))
		}
	}
	keys := make([]int, 0, len(slotTime))
	for s := range slotTime {
		keys = append(keys, s)
	}
	sort.Ints(keys)
	for i := 1; i < len(keys); i++ {
		assert.Truef(t, slotTime[keys[i]].After(slotTime[keys[i-1]]), "slot %d (%s) is not after slot %d (%s)", keys[i], slotTime[keys[i]].Format("15:04"), keys[i-1], slotTime[keys[i-1]].Format("15:04"))
	}
}

// leagueCase is one random league with pauses on some of its shiaijo and
// floors on some.
type leagueCase struct {
	n          int
	comp       *state.Competition
	tournament *state.Tournament
	floor      map[string]time.Time
}

func randomLeagueCase(r *rand.Rand, withFloors bool) leagueCase {
	all := []string{"A", "B", "C", "D", "E"}
	courts := all[:1+r.IntN(4)]
	hhmm := func(m int) string { return fmt.Sprintf("%02d:%02d", m/60, m%60) }
	c := leagueCase{
		n: 2 + r.IntN(11),
		comp: &state.Competition{
			StartTime:                hhmm(8*60 + 5*r.IntN(36)),
			PoolMatchDurationSeconds: 180,
			Courts:                   courts,
		},
		tournament: &state.Tournament{Courts: all, ClockToElapsedMultiplier: 1.0},
	}
	for range r.IntN(4) {
		p := state.Pause{Name: "Pause", Start: hhmm(8*60 + 5*r.IntN(60)), Length: fmt.Sprintf("%dm", 5+5*r.IntN(12))}
		if r.IntN(3) > 0 { // most pauses hold only some shiaijo
			for _, court := range all {
				if r.IntN(2) == 0 {
					p.Courts = append(p.Courts, court)
				}
			}
		}
		c.tournament.Pauses = append(c.tournament.Pauses, p)
	}
	if withFloors {
		c.floor = map[string]time.Time{}
		for _, court := range courts {
			if r.IntN(2) == 0 {
				c.floor[court] = parseClockHHMM(hhmm(8*60 + 5*r.IntN(48)))
			}
		}
	}
	return c
}

// The deal around pauses on some shiaijo and floors on some holds every rule,
// and replaying it in its stored order at the same clock gives it back; moved
// to another start with other pauses, the replay keeps every match's shiaijo
// and place in the order and still holds every rule.
func TestDealLeague_RandomPausesAndFloors(t *testing.T) {
	r := rand.New(rand.NewPCG(22, 9))
	for i := range 600 {
		c := randomLeagueCase(r, i%2 == 1)
		moved := randomLeagueCase(r, i%3 == 1)
		t.Run(fmt.Sprintf("case_%d_n%d_courts%d", i, c.n, len(c.comp.Courts)), func(t *testing.T) {
			clock := newDayClock(c.comp, c.tournament)
			matches := buildLeagueMatches(c.n)
			ordered, slots, ends := dealLeague(matches, c.comp.Courts, clock, c.floor)
			checkLeagueDeal(t, ordered, slots, c.n, clock, c.floor)
			assert.Equal(t, len(ordered), len(slots))
			if len(ordered) > 0 {
				last := parseClockHHMM(ordered[len(ordered)-1].ScheduledAt)
				assert.True(t, ends.latest(clock.start).Equal(last.Add(clock.slot(false))), "the day ends one match after the last slot")
			}

			// The replay gives the deal back whenever the deal's start is the
			// one the replay reads, the latest floor of the shiaijo it used
			// (the deal only moves its start later, so a start a shiaijo it no
			// longer uses set is kept).
			anchor := clock.start
			for court := range ends.courts {
				if f, ok := c.floor[court]; ok && f.After(anchor) {
					anchor = f
				}
			}
			fromAnchor, _, _ := dealLeagueFrom(matches, newLeagueKeys(matches), c.comp.Courts, clock, anchor)
			if timesOf(fromAnchor) == timesOf(ordered) {
				replayed, replaySlots, _, err := replayLeague(copyMatches(ordered), c.comp.Courts, clock, c.floor)
				require.NoError(t, err)
				assert.Equal(t, timesOf(ordered), timesOf(replayed), "replaying the deal gives its times back")
				assert.Equal(t, slots, replaySlots)
			}

			// Moved to another start, with other pauses and floors.
			moveComp := *c.comp
			moveComp.StartTime = moved.comp.StartTime
			moveClock := newDayClock(&moveComp, moved.tournament)
			again, againSlots, _, err := replayLeague(copyMatches(ordered), c.comp.Courts, moveClock, moved.floor)
			require.NoError(t, err)
			checkLeagueDeal(t, again, againSlots, c.n, moveClock, moved.floor)
			for k := range ordered {
				assert.Equal(t, ordered[k].ID, again[k].ID, "the replay keeps the order")
				assert.Equal(t, ordered[k].Court, again[k].Court, "the replay keeps the shiaijo")
			}
		})
	}
}

// With no pause, or only pauses for every shiaijo, the deal is today's: the
// same order, shiaijo and times as dealing first and timing after.
func TestDealLeague_WithNoPartialPauseIsTodaysDeal(t *testing.T) {
	r := rand.New(rand.NewPCG(7, 11))
	for i := range 300 {
		c := randomLeagueCase(r, i%2 == 1)
		for k := range c.tournament.Pauses {
			c.tournament.Pauses[k].Courts = nil
		}
		if i%5 == 0 {
			c.tournament.Pauses = nil
		}
		t.Run(fmt.Sprintf("case_%d_n%d_courts%d", i, c.n, len(c.comp.Courts)), func(t *testing.T) {
			clock := newDayClock(c.comp, c.tournament)
			got, gotSlots, _ := dealLeague(buildLeagueMatches(c.n), c.comp.Courts, clock, c.floor)
			want, wantSlots := todaysLeagueDeal(buildLeagueMatches(c.n), c.comp.Courts, clock, c.floor)
			assert.Equal(t, wantSlots, gotSlots)
			require.Len(t, got, len(want))
			for k := range want {
				assert.Equal(t, want[k].ID, got[k].ID)
				assert.Equal(t, want[k].Court, got[k].Court)
				assert.Equal(t, want[k].ScheduledAt, got[k].ScheduledAt)
			}
		})
	}
}

// todaysLeagueDeal is the league scheduler as it was before a pause could hold
// some shiaijo: deal every slot onto every shiaijo, sorting whole matches,
// then time the slots on one cursor from the latest floor of the shiaijo used.
func todaysLeagueDeal(matches []state.MatchResult, courts []string, clock dayClock, courtStart map[string]time.Time) ([]state.MatchResult, []int) {
	lastSlot := map[string]int{}
	getLast := func(p string) int {
		if v, ok := lastSlot[p]; ok {
			return v
		}
		return absentSlot
	}
	var ordered []state.MatchResult
	var slots []int
	remaining := append([]state.MatchResult(nil), matches...)
	for slot := 0; len(remaining) > 0; slot++ {
		sorted := append([]state.MatchResult(nil), remaining...)
		sort.SliceStable(sorted, func(i, j int) bool {
			li := min(getLast(sorted[i].SideAID), getLast(sorted[i].SideBID))
			lj := min(getLast(sorted[j].SideAID), getLast(sorted[j].SideBID))
			if li != lj {
				return li < lj
			}
			if sorted[i].Round != sorted[j].Round {
				return sorted[i].Round < sorted[j].Round
			}
			return sorted[i].ID < sorted[j].ID
		})
		var picked []state.MatchResult
		used := map[string]bool{}
		for _, m := range sorted {
			if len(picked) == len(courts) {
				break
			}
			if used[m.SideAID] || used[m.SideBID] || getLast(m.SideAID) == slot-1 || getLast(m.SideBID) == slot-1 {
				continue
			}
			picked = append(picked, m)
			used[m.SideAID], used[m.SideBID] = true, true
		}
		placed := map[string]bool{}
		for i, m := range picked {
			m.Court = courts[i]
			placed[m.ID] = true
			lastSlot[m.SideAID], lastSlot[m.SideBID] = slot, slot
			ordered = append(ordered, m)
			slots = append(slots, slot)
		}
		next := remaining[:0]
		for _, m := range remaining {
			if !placed[m.ID] {
				next = append(next, m)
			}
		}
		remaining = next
	}

	anchor := clock.start
	var used []string
	for _, m := range ordered {
		if !slices.Contains(used, m.Court) {
			used = append(used, m.Court)
			if f, ok := courtStart[m.Court]; ok && f.After(anchor) {
				anchor = f
			}
		}
	}
	var slotTimes []time.Time
	cursor := anchor
	for i := range ordered {
		for len(slotTimes) <= slots[i] {
			cursor = clock.firstOpen(used, cursor)
			slotTimes = append(slotTimes, cursor)
			cursor = cursor.Add(clock.slot(false))
		}
		ordered[i].ScheduledAt = slotTimes[slots[i]].Format(scheduleClockLayout)
	}
	return ordered, slots
}

// A league starts after what other competitions leave on the shiaijo it uses.
// With a pause on some of its shiaijo the deal decides which it uses, so the
// start can only move later, and no match starts before its shiaijo's floor.
func TestDealLeague_FloorsAndAPauseOnSomeShiaijo(t *testing.T) {
	comp := &state.Competition{StartTime: "09:00", PoolMatchDurationSeconds: 300, Courts: []string{"A", "B"}}
	tournament := &state.Tournament{
		Courts: []string{"A", "B"}, ClockToElapsedMultiplier: 1.0,
		Pauses: []state.Pause{{Name: "Briefing", Start: "09:00", Length: "1h30m", Courts: []string{"A"}}},
	}
	clock := newDayClock(comp, tournament)
	floor := map[string]time.Time{"B": parseClockHHMM("10:00")}

	ordered, slots, _ := dealLeague(buildLeagueMatches(6), comp.Courts, clock, floor)
	checkLeagueDeal(t, ordered, slots, 6, clock, floor)
	assert.Equal(t, "10:00", ordered[0].ScheduledAt, "B is the only open shiaijo at 09:00, so the league waits for B's floor")
	assert.Equal(t, "B", ordered[0].Court)
	sawA := false
	for _, m := range ordered {
		if m.Court == "A" {
			sawA = true
			assert.GreaterOrEqual(t, m.ScheduledAt, "10:30", "A opens after its briefing")
		}
	}
	assert.True(t, sawA, "A takes matches once its briefing ends")
}

// A league of 32 on one shiaijo, the largest an estimate lays out, is dealt in
// under 20 ms.
func TestDealLeague_ThirtyTwoOnOneShiaijoIsFast(t *testing.T) {
	if raceEnabled {
		t.Skip("the race detector slows the deal about ten times")
	}
	comp := &state.Competition{StartTime: "08:00", PoolMatchDurationSeconds: 60, Courts: []string{"A"}}
	clock := newDayClock(comp, &state.Tournament{Courts: []string{"A"}, ClockToElapsedMultiplier: 1.0})
	matches := buildLeagueMatches(32)
	best := time.Hour
	for range 5 {
		began := time.Now()
		ordered, _, _ := dealLeague(matches, comp.Courts, clock, nil)
		best = min(best, time.Since(began))
		require.Len(t, ordered, 32*31/2)
	}
	assert.Less(t, best, 20*time.Millisecond)
}

func TestReplayLeague_RefusesASideWithNoParticipantId(t *testing.T) {
	_, _, _, err := replayLeague([]state.MatchResult{
		{ID: "Pool A-0", SideAID: "p0", SideBID: "", Court: "A"},
	}, []string{"A"}, newDayClock(&state.Competition{StartTime: "09:00"}, nil), nil)
	assert.ErrorIs(t, err, ErrRetimeUnavailable)
}

// A match moved by hand to another shiaijo, the league's own or one outside
// it, keeps it: the replay times it there, after a match already on it in
// the same slot, and the league's rules still hold.
func TestReplayLeague_AMatchMovedToAnotherShiaijo(t *testing.T) {
	comp := &state.Competition{StartTime: "09:00", PoolMatchDurationSeconds: 300, Courts: []string{"A", "B"}}
	clock := newDayClock(comp, &state.Tournament{Courts: []string{"A", "B", "C"}, ClockToElapsedMultiplier: 1.0})
	ordered, _, _ := dealLeague(buildLeagueMatches(6), comp.Courts, clock, nil)
	for _, to := range []string{"B", "C"} {
		moved := copyMatches(ordered)
		require.Equal(t, "A", moved[2].Court)
		moved[2].Court = to
		got, slots, _, err := replayLeague(moved, comp.Courts, clock, nil)
		require.NoError(t, err)
		checkLeagueDeal(t, got, slots, 6, clock, nil)
		assert.Equal(t, to, got[2].Court)
	}
}

func timesOf(matches []state.MatchResult) string {
	parts := make([]string, len(matches))
	for i, m := range matches {
		parts[i] = m.ID + "@" + m.Court + "@" + m.ScheduledAt
	}
	return strings.Join(parts, " ")
}

func copyMatches(matches []state.MatchResult) []state.MatchResult {
	return append([]state.MatchResult(nil), matches...)
}
