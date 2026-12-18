package engine

import (
	"fmt"
	"math/rand"
	"sort"
	"strings"
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// mixedShape is the part of a pools + knockout competition the form's table
// depends on.
type mixedShape struct {
	people, poolSize, winners, courts, seeds int
	mode                                     string
	roundRobin                               bool
}

func (s mixedShape) String() string {
	return fmt.Sprintf("%d people, %s %d, %d through, %d shiaijo, %d seeds, round robin %t",
		s.people, s.mode, s.poolSize, s.winners, s.courts, s.seeds, s.roundRobin)
}

func (s mixedShape) apply(c *state.Competition) {
	c.Format = state.CompFormatMixed
	c.PoolSize = s.poolSize
	c.PoolSizeMode = s.mode
	c.PoolWinners = s.winners
	c.RoundRobin = s.roundRobin
	c.Courts = courtLabels(s.courts)
}

func (s mixedShape) ranks() []int {
	ranks := make([]int, s.seeds)
	for i := range ranks {
		ranks[i] = i + 1
	}
	return ranks
}

func (s mixedShape) draft(t *testing.T, eng *Engine) DraftKnockout {
	t.Helper()
	comp := &state.Competition{}
	s.apply(comp)
	got, err := eng.DraftKnockout(comp, s.people, s.ranks())
	require.NoError(t, err, s.String())
	require.Len(t, got.Choices, 3)
	assert.Equal(t, state.ExtraQualifiersNone, got.Choices[0].ExtraQualifiers)
	assert.Equal(t, state.ExtraQualifiersLargerPools, got.Choices[1].ExtraQualifiers)
	assert.Equal(t, state.ExtraQualifiersFillBracket, got.Choices[2].ExtraQualifiers)
	return got
}

// realDraw makes the draw of the competition the shape describes, over a roster
// with shared dojos in a shuffled order, and returns what was saved.
func (s mixedShape) realDraw(t *testing.T, choice string) ([]helper.Pool, []state.MatchResult, *state.Bracket, error) {
	t.Helper()
	eng, store, _ := setupTestEngine(t)
	const id = "real"
	comp := &state.Competition{ID: id, Name: id, Status: state.CompStatusSetup, StartTime: "09:00", HasParticipantIDs: true}
	s.apply(comp)
	comp.ExtraQualifiers = choice
	require.NoError(t, store.SaveCompetition(comp))
	roster := make([]domain.Player, s.people)
	for i := range roster {
		roster[i] = domain.Player{Name: fmt.Sprintf("P%04d", i+1), Dojo: fmt.Sprintf("Dojo %02d", i%7)}
	}
	seeds := make([]domain.SeedAssignment, s.seeds)
	for i := range seeds {
		seeds[i] = domain.SeedAssignment{Name: roster[i].Name, Dojo: roster[i].Dojo, SeedRank: i + 1}
	}
	rand.New(rand.NewSource(int64(s.people))).Shuffle(len(roster), func(i, j int) { roster[i], roster[j] = roster[j], roster[i] })
	require.NoError(t, store.SaveParticipants(id, roster))
	require.NoError(t, store.SaveSeeds(id, seeds))
	if err := eng.GenerateDraw(id); err != nil {
		return nil, nil, nil, err
	}
	pools, err := store.LoadPools(id)
	require.NoError(t, err)
	matches, err := store.LoadPoolMatches(id)
	require.NoError(t, err)
	bracket, err := store.LoadBracket(id)
	require.NoError(t, err)
	return pools, matches, bracket, nil
}

// assertChoiceIsTheDraw counts everything the table shows from the saved draw
// itself.
func assertChoiceIsTheDraw(t *testing.T, got DraftKnockoutChoice, pools []helper.Pool, matches []state.MatchResult, b *state.Bracket) {
	t.Helper()
	sizes := map[int]int{}
	for _, p := range pools {
		sizes[len(p.Players)]++
	}
	gotSizes := map[int]int{}
	for _, s := range got.PoolSizes {
		gotSizes[s.Size] = s.Pools
	}
	assert.Equal(t, sizes, gotSizes, "pool sizes")
	assert.Equal(t, len(pools), got.Pools, "pools")
	assert.Equal(t, len(matches), got.PoolFights, "pool fights")

	// Everybody stands once, from the top down, with byes for whoever does not
	// fight in the first round the bracket shows.
	var order []string
	through := map[string]bool{}
	for _, m := range b.Rounds[0] {
		for _, side := range []string{m.SideA, m.SideB} {
			if side != "" {
				require.False(t, through[side], "%s stands twice", side)
				through[side] = true
				order = append(order, side)
			}
		}
	}
	byes, knockoutFights := 0, 0
	for _, first := range firstFights(b) {
		if first < len(b.Rounds) {
			byes++
		}
	}
	// A knockout loses one competitor a fight, so its fights are one fewer than
	// the people in it, and the 3rd place match.
	knockoutFights = len(through) - 1
	if b.ThirdPlaceMatch != nil {
		knockoutFights++
	}
	assert.Equal(t, byes, got.Byes, "byes")
	assert.Equal(t, len(b.Rounds), got.Rounds, "rounds")
	assert.Equal(t, knockoutFights, got.KnockoutFights, "knockout fights")
	assert.Equal(t, b.ThirdPlaceMatch != nil, got.ThirdPlaceMatch, "3rd place match")
	assert.Equal(t, len(matches)+knockoutFights, got.Fights, "fights in all")
	var gotOrder, gotPlaces []string
	for _, p := range got.Places {
		gotPlaces = append(gotPlaces, p.Label)
		if p.Label != "" {
			gotOrder = append(gotOrder, p.Label)
		}
	}
	assert.Len(t, gotPlaces, 1<<len(b.Rounds), "places")
	if alone := sizes[1]; alone == 0 {
		assert.Equal(t, order, gotOrder, "from the top down")
		assert.Equal(t, savedFights(b), drawnFights(gotPlaces), "who meets whom, and in which round")
	} else {
		// An odd number of people in pools of at most two leaves somebody alone.
		// Which pool that is depends on the dojos, so in a few draws two pool
		// winners stand in each other's place.
		assert.ElementsMatch(t, order, gotOrder, "everyone in it")
	}

	byRank := make([]int, len(got.Qualifiers))
	for label := range through {
		for rank := 1; rank <= len(byRank); rank++ {
			if strings.HasSuffix(label, "-"+helper.GetOrdinal(rank)) {
				byRank[rank-1]++
			}
		}
	}
	assert.Equal(t, byRank, got.Qualifiers, "who goes through")
	for _, p := range pools {
		assert.True(t, through[p.PoolName+"-1st"], "%s's winner has a place", p.PoolName)
	}
}

// firstFights is the round each person in the knockout first fights in, the
// final being 1, as the bracket shows it.
func firstFights(b *state.Bracket) map[string]int {
	first := map[string]int{}
	for _, round := range b.Rounds {
		for _, m := range round {
			if m.MatchNumber == 0 {
				continue
			}
			for _, side := range []string{m.SideA, m.SideB} {
				if _, seen := first[side]; !seen && side != "" && !helper.IsWinnerOfPlaceholder(side) {
					first[side] = m.DisplayRound
				}
			}
		}
	}
	return first
}

// savedFights writes each fight of a saved bracket as its round and the people
// who can reach it from each side.
func savedFights(b *state.Bracket) []string {
	byID := map[string]state.BracketMatch{}
	for _, round := range b.Rounds {
		for _, m := range round {
			byID[m.ID] = m
		}
	}
	var fights []string
	var reach func(m state.BracketMatch) string
	reach = func(m state.BracketMatch) string {
		sides := [2]string{m.SideA, m.SideB}
		for i, feeder := range m.Feeders {
			if feeder != "" {
				sides[i] = reach(byID[feeder])
			}
		}
		who := "(" + sides[0] + " v " + sides[1] + ")"
		fights = append(fights, fmt.Sprintf("round %d: %s", m.DisplayRound, who))
		return who
	}
	reach(b.Rounds[len(b.Rounds)-1][0])
	sort.Strings(fights)
	return fights
}

// drawnFights is the same list read off the places the form draws its tree from.
func drawnFights(places []string) []string {
	var fights []string
	var reach func(places []string, round int) string
	reach = func(places []string, round int) string {
		if len(places) == 1 {
			return places[0]
		}
		half := len(places) / 2
		top, bottom := reach(places[:half], round+1), reach(places[half:], round+1)
		if top == "" || bottom == "" {
			return top + bottom
		}
		who := "(" + top + " v " + bottom + ")"
		fights = append(fights, fmt.Sprintf("round %d: %s", round, who))
		return who
	}
	reach(places, 1)
	sort.Strings(fights)
	return fights
}

// draftSweep is every shape the table is compared over: the sizes around each
// doubling, both pool size modes, one to four shiaijo, with and without seeds.
// Winners per pool runs one past what the save's own rule allows, so the limit
// is read from that rule and never written here.
func draftSweep() []mixedShape {
	var shapes []mixedShape
	for _, people := range []int{4, 5, 6, 7, 9, 11, 13, 17, 23, 26, 33, 34, 41, 50, 67, 100} {
		for _, mode := range []string{"min", "max"} {
			for _, size := range []int{2, 3, 4, 5} {
				for winners := 1; winners <= 3; winners++ {
					courts := []int{1, 2, 4}[(people+size+winners)%3]
					seeds := []int{0, 4, 2}[(people+size)%3]
					shapes = append(shapes, mixedShape{
						people: people, mode: mode, poolSize: size, winners: winners,
						courts: courts, seeds: seeds, roundRobin: (people+size)%2 == 0,
					})
				}
			}
		}
	}
	return shapes
}

// TestDraftKnockout_IsTheDraw: what the form shows for a choice is what making
// the draw then saves, and a choice it says cannot be drawn is one the draw
// refuses.
func TestDraftKnockout_IsTheDraw(t *testing.T) {
	eng, _, _ := setupTestEngine(t)
	for _, s := range draftSweep() {
		t.Run(s.String(), func(t *testing.T) {
			t.Parallel()
			for _, choice := range s.draft(t, eng).Choices {
				pools, matches, bracket, err := s.realDraw(t, choice.ExtraQualifiers)
				if choice.CanDraw {
					require.NoError(t, err, "choice %q", choice.ExtraQualifiers)
					assertChoiceIsTheDraw(t, choice, pools, matches, bracket)
					assert.Empty(t, choice.Reason)
					assert.Nil(t, choice.Fix)
					continue
				}
				require.Error(t, err, "choice %q: the draw makes what the form says cannot be drawn", choice.ExtraQualifiers)
				assert.NotEmpty(t, choice.Reason, "choice %q", choice.ExtraQualifiers)
				assert.Empty(t, choice.Places)
				if choice.Fix != nil {
					assertFixWorks(t, s, choice)
				}
			}
		})
	}
}

func (s mixedShape) with(f DraftKnockoutFix) mixedShape {
	if f.PoolSizeMode != "" {
		s.mode = f.PoolSizeMode
	}
	if f.PoolSize > 0 {
		s.poolSize = f.PoolSize
	}
	if f.PoolWinners > 0 {
		s.winners = f.PoolWinners
	}
	return s
}

// assertFixWorks applies the fix the form's button applies and makes the draw.
func assertFixWorks(t *testing.T, s mixedShape, choice DraftKnockoutChoice) {
	t.Helper()
	fixed := s.with(*choice.Fix)
	require.NotEqual(t, s, fixed, "a fix changes something")
	_, _, bracket, err := fixed.realDraw(t, choice.ExtraQualifiers)
	require.NoError(t, err, "%s: the fix for %q must work", fixed, choice.ExtraQualifiers)
	assert.NotEmpty(t, bracket.Rounds)
}

// mostWinners is the most winners per pool the save allows for a choice, read
// from the rule that owns it.
func mostWinners(choice string) int {
	n := 0
	for state.ValidateExtraQualifiers(choice, "min", n+1) == nil && n < 20 {
		n++
	}
	return n
}

// TestDraftKnockout_OnePool: five people in pools of at least three make one
// pool, which no choice can draw. A minimum of two makes two pools, and then
// every one of them can.
func TestDraftKnockout_OnePool(t *testing.T) {
	eng, _, _ := setupTestEngine(t)
	s := mixedShape{people: 5, mode: "min", poolSize: 3, winners: 1, courts: 2}
	for _, choice := range s.draft(t, eng).Choices {
		assert.False(t, choice.CanDraw, "choice %q", choice.ExtraQualifiers)
		assert.Equal(t, "Needs at least two pools, and 5 people make one.", choice.Reason)
		require.Equal(t, &DraftKnockoutFix{PoolSize: 2}, choice.Fix)
		assertFixWorks(t, s, choice)
	}
}

// TestDraftKnockout_TooFewPeople: three people cannot make two pools of two, so
// nothing is offered.
func TestDraftKnockout_TooFewPeople(t *testing.T) {
	eng, _, _ := setupTestEngine(t)
	for people, want := range map[int]string{
		1: "Needs at least two pools, and 1 person does not fill one. Add more people.",
		3: "Needs at least two pools, and 3 people make one. Add more people.",
	} {
		s := mixedShape{people: people, mode: "min", poolSize: 3, winners: 1, courts: 1}
		for _, choice := range s.draft(t, eng).Choices {
			assert.False(t, choice.CanDraw)
			assert.Equal(t, want, choice.Reason)
			assert.Nil(t, choice.Fix)
		}
	}
}

// TestDraftKnockout_TooManyWinners: the two choices that send extra people work
// up to a number of winners per pool, and one more is refused with the button
// that goes back to it. Standard sends any number.
func TestDraftKnockout_TooManyWinners(t *testing.T) {
	eng, _, _ := setupTestEngine(t)
	for i, choice := range []string{state.ExtraQualifiersLargerPools, state.ExtraQualifiersFillBracket} {
		most := mostWinners(choice)
		require.Positive(t, most)
		s := mixedShape{people: 60, mode: "min", poolSize: 5, winners: most + 1, courts: 2}
		draft := s.draft(t, eng)
		assert.True(t, draft.Choices[0].CanDraw, "Standard")
		got := draft.Choices[i+1]
		assert.False(t, got.CanDraw)
		assert.Equal(t, fmt.Sprintf("Does not work with %d going through from every pool.", most+1), got.Reason)
		require.Equal(t, &DraftKnockoutFix{PoolWinners: most}, got.Fix)
		assertFixWorks(t, s, got)
	}
}

// TestDraftKnockout_PoolSmallerThanItsWinners: seven people in pools of at most
// three leave a pool of two.
func TestDraftKnockout_PoolSmallerThanItsWinners(t *testing.T) {
	eng, _, _ := setupTestEngine(t)
	s := mixedShape{people: 7, mode: "max", poolSize: 3, winners: 3, courts: 1}
	got := s.draft(t, eng).Choices[0]
	assert.False(t, got.CanDraw)
	assert.Equal(t, "The smallest pool has 2 people, and 3 would go through.", got.Reason)
	require.Equal(t, &DraftKnockoutFix{PoolWinners: 2}, got.Fix)
	assertFixWorks(t, s, got)
}

// TestDraftKnockout_Maximum: with a maximum the other two choices cannot be
// drawn. The minimum named is one that gives pools of the same sizes, and when
// no minimum does, none is named.
func TestDraftKnockout_Maximum(t *testing.T) {
	eng, _, _ := setupTestEngine(t)
	named, unnamed := 0, 0
	for people := 4; people <= 60; people++ {
		for size := 3; size <= 6; size++ {
			s := mixedShape{people: people, mode: "max", poolSize: size, winners: 1, courts: 1}
			draft := s.draft(t, eng)
			if !draft.Choices[0].CanDraw {
				continue
			}
			same := 0
			for minimum := 2; minimum <= size; minimum++ {
				pools, _, _, err := mixedShape{people: people, mode: "min", poolSize: minimum, winners: 1, courts: 1}.realDraw(t, "")
				if err == nil && assert.ObjectsAreEqual(draft.Choices[0].PoolSizes, poolSizeCounts(pools)) {
					same = minimum
				}
			}
			for _, choice := range draft.Choices[1:] {
				assert.False(t, choice.CanDraw)
				assert.Equal(t, "Needs a minimum pool size.", choice.Reason)
				if same == 0 {
					assert.Zero(t, draft.SameSizesMinimum, s.String())
					assert.Nil(t, choice.Fix, s.String())
					unnamed++
					continue
				}
				require.NotNil(t, choice.Fix, s.String())
				assert.Equal(t, draft.SameSizesMinimum, choice.Fix.PoolSize, s.String())
				assert.Equal(t, "min", choice.Fix.PoolSizeMode)
				pools, _, _, err := s.with(*choice.Fix).realDraw(t, "")
				require.NoError(t, err)
				assert.Equal(t, draft.Choices[0].PoolSizes, poolSizeCounts(pools), s.String())
				assertFixWorks(t, s, choice)
				named++
			}
		}
	}
	assert.Positive(t, named)
	assert.Positive(t, unnamed)
}

// TestDraftKnockout_Teams: a team competition's reasons speak of teams.
func TestDraftKnockout_Teams(t *testing.T) {
	eng, _, _ := setupTestEngine(t)
	comp := &state.Competition{Format: state.CompFormatMixed, Kind: "team", TeamSize: 3, PoolSize: 3, PoolSizeMode: "min", PoolWinners: 1, Courts: []string{"A"}}
	got, err := eng.DraftKnockout(comp, 5, nil)
	require.NoError(t, err)
	assert.Equal(t, "Needs at least two pools, and 5 teams make one.", got.Choices[0].Reason)
}

// TestDraftKnockout_Refusals: a question that is not about the three choices is
// refused whole, as the draw refuses it.
func TestDraftKnockout_Refusals(t *testing.T) {
	eng, _, _ := setupTestEngine(t)
	ok := func() *state.Competition {
		c := &state.Competition{}
		mixedShape{mode: "min", poolSize: 3, winners: 1, courts: 2}.apply(c)
		return c
	}
	three := ok()
	three.Courts = courtLabels(3)
	league := ok()
	league.Format = state.CompFormatLeague
	for name, tc := range map[string]struct {
		comp   *state.Competition
		people int
		seeds  []int
	}{
		"no competition":         {nil, 10, nil},
		"not pools + knockout":   {league, 10, nil},
		"nobody":                 {ok(), 0, nil},
		"too many people":        {ok(), MaxEstimateParticipants + 1, nil},
		"three shiaijo":          {three, 10, nil},
		"more seeds than people": {ok(), 4, []int{1, 2, 3, 4, 5}},
		"a seed twice":           {ok(), 10, []int{1, 1}},
		"a seed of zero":         {ok(), 10, []int{0}},
	} {
		_, err := eng.DraftKnockout(tc.comp, tc.people, tc.seeds)
		var ve *ValidationError
		assert.ErrorAs(t, err, &ve, name)
	}
}

// TestDraftKnockout_ChangesNothing: asking leaves the competition it was asked
// about alone.
func TestDraftKnockout_ChangesNothing(t *testing.T) {
	eng, _, _ := setupTestEngine(t)
	comp := &state.Competition{ID: "c"}
	mixedShape{mode: "max", poolSize: 4, winners: 2, courts: 2}.apply(comp)
	before := *comp
	_, err := eng.DraftKnockout(comp, 30, nil)
	require.NoError(t, err)
	assert.Equal(t, before, *comp)
}
