package engine

import (
	"cmp"
	"fmt"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// boutsFought counts, for every side of the stored bracket, the bouts with
// somebody on both sides that hold it. A competitor the draw seated once is in
// exactly one: nothing has been fought yet, so nobody has moved past their first.
func boutsFought(b *state.Bracket, key func(name, id string) string) map[string]int {
	bouts := map[string]int{}
	for _, round := range b.Rounds {
		for _, m := range round {
			if m.SideA != "" && m.SideB != "" {
				bouts[key(m.SideA, m.SideAID)]++
				bouts[key(m.SideB, m.SideBID)]++
			}
		}
	}
	for side := range bouts {
		if helper.IsWinnerOfPlaceholder(side) {
			delete(bouts, side)
		}
	}
	return bouts
}

// TestStoredBracketHoldsEveryQualifierOnce draws competitions as the app does,
// through GenerateDraw, and reads back what it stored. Who must be there is
// worked out from the stored pools and the settings, never from the draw.
func TestStoredBracketHoldsEveryQualifierOnce(t *testing.T) {
	t.Parallel()
	const maxEntrants = 200
	roster := make([]domain.Player, maxEntrants)
	for i := range roster {
		roster[i] = domain.Player{
			ID:   fmt.Sprintf("00000000-0000-4000-8000-%012d", i),
			Name: fmt.Sprintf("Entrant %03d", i),
			Dojo: fmt.Sprintf("Dojo %02d", i%23),
		}
	}

	for _, mode := range []struct {
		extras  string
		winners int
	}{
		{state.ExtraQualifiersNone, 1}, {state.ExtraQualifiersNone, 2},
		{state.ExtraQualifiersNone, 3}, {state.ExtraQualifiersNone, 4},
		{state.ExtraQualifiersLargerPools, 1}, {state.ExtraQualifiersFillBracket, 1},
	} {
		for minimum := max(2, mode.winners); minimum <= 8; minimum++ {
			t.Run(fmt.Sprintf("%s/%d winners/minimum %d", cmp.Or(mode.extras, "standard"), mode.winners, minimum), func(t *testing.T) {
				t.Parallel()
				eng, store, _ := setupTestEngine(t)
				allSeeds := []int{1, 2, 3, 4, 5, 6, 7, 8}
				const id = "comp" // drawn again at every size, as a discarded draw is
				fit := mode.extras == state.ExtraQualifiersFillBracket
				drawn, sizes := 0, 0
				for _, courts := range []int{1, 2, 4, 8, 16} { // the app draws on no other count
					for _, seeds := range []int{0, 1, 2, 3, 4, 8} {
						// Each combination draws a few sizes, and its neighbours others.
						const stride = 113
						for entrants := max(minimum*max(2, courts), seeds) + sizes*13%stride; entrants <= maxEntrants; entrants += stride {
							sizes++
							createTestCompetition(t, store, id, state.CompFormatMixed, minimum, func(c *state.Competition) {
								c.ExtraQualifiers, c.PoolWinners, c.Courts = mode.extras, mode.winners, courtLabels(courts)
								if sizes%2 == 1 {
									c.Kind, c.TeamSize = "team", 5
								}
							})
							require.NoError(t, store.SaveParticipants(id, roster[:entrants]))
							ranks := make([]domain.SeedAssignment, seeds)
							for s := range ranks {
								p := roster[s*37%entrants]
								ranks[s] = domain.SeedAssignment{ID: p.ID, Name: p.Name, Dojo: p.Dojo, SeedRank: s + 1}
							}
							require.NoError(t, store.SaveSeeds(id, ranks))
							what := fmt.Sprintf("%d shiaijo, %d seeds, %d entrants", courts, seeds, entrants)

							err := eng.GenerateDraw(id)
							if fit {
								// The one mode with no draw for some sizes: those whose
								// pools cannot supply the drafts at any pool count.
								if _, _, unsupplied := helper.FillBracketPoolCount(entrants, minimum, allSeeds[:seeds]); unsupplied != nil {
									var refused *ValidationError
									require.ErrorAs(t, err, &refused, what)
									continue
								}
							}
							require.NoError(t, err, what)
							requireEveryQualifierOnce(t, store, id, what)
							drawn++
						}
					}
				}
				assert.Greater(t, drawn, 20, "the sweep must draw, not skip")
			})
		}
	}
}

// requireEveryQualifierOnce reads the stored pools and bracket of a competition
// nothing has been fought in, and checks the bracket holds who the pools send.
func requireEveryQualifierOnce(t *testing.T, store *state.Store, id, what string) {
	t.Helper()
	comp, err := store.LoadCompetition(id)
	require.NoError(t, err)
	pools, err := store.LoadPools(id)
	require.NoError(t, err)
	bracket, err := store.LoadBracket(id)
	require.NoError(t, err)
	require.NotNil(t, bracket, what)
	got := boutsFought(bracket, func(name, _ string) string { return name })

	want := map[string]int{}
	for _, p := range pools {
		for rank := 1; rank <= comp.PoolWinners; rank++ {
			want[p.PoolName+"-"+helper.GetOrdinal(rank)] = 1
		}
		second := p.PoolName + "-2nd"
		switch comp.ExtraQualifiers {
		case state.ExtraQualifiersLargerPools:
			if len(p.Players) > comp.PoolSize {
				want[second] = 1
			}
		case state.ExtraQualifiersFillBracket:
			// Which pools are drafted from is the draft's own choice; how many
			// are is not, and the size of the bracket below settles it.
			if _, drafted := got[second]; drafted {
				want[second] = 1
			}
		}
	}
	if comp.ExtraQualifiers == state.ExtraQualifiersFillBracket {
		require.Len(t, want, helper.NextPow2(len(pools)), what)
	}
	require.Equal(t, want, got, what)
}

// TestStoredKnockoutHoldsEveryEntrantOnce is the same for a knockout with no
// pools, at every size up to 70 and by participant id: two entrants share each
// name, from different dojos.
func TestStoredKnockoutHoldsEveryEntrantOnce(t *testing.T) {
	t.Parallel()
	eng, store, _ := setupTestEngine(t)
	for entrants := 2; entrants <= 70; entrants++ {
		roster := make([]domain.Player, entrants)
		want := map[string]int{}
		for i := range roster {
			roster[i] = domain.Player{
				ID:   fmt.Sprintf("00000000-0000-4000-8000-%012d", i),
				Name: fmt.Sprintf("Entrant %02d", i/2),
				Dojo: fmt.Sprintf("Dojo %d", i%2),
			}
			want[roster[i].ID] = 1
		}
		for _, courts := range []int{1, 2, 4, 8, 16} {
			if courts > entrants/2 {
				continue
			}
			createTestCompetition(t, store, "ko", state.CompFormatKnockout, 3, func(c *state.Competition) {
				c.Courts = courtLabels(courts)
			})
			require.NoError(t, store.SaveParticipants("ko", roster))
			require.NoError(t, eng.GenerateDraw("ko"))
			bracket, err := store.LoadBracket("ko")
			require.NoError(t, err)
			got := boutsFought(bracket, func(name, id string) string { return cmp.Or(id, name) })
			require.Equal(t, want, got, "%d entrants on %d shiaijo", entrants, courts)
		}
	}
}

// TestCheckEveryoneSeatedReadsTheStoredRounds breaks a right bracket by hand,
// as a fault between the tree and the stored rounds would, and expects the save
// to be refused with the name of who it concerns.
func TestCheckEveryoneSeatedReadsTheStoredRounds(t *testing.T) {
	t.Parallel()
	pools := uniformTestPools(5, 3)
	comp := &state.Competition{ID: "c", PoolWinners: 1, PoolSize: 3, Courts: []string{"A"}, StartTime: "09:00"}
	due := helper.QualifierLabels(pools, []int{1, 1, 1, 1, 1})

	for _, tc := range []struct {
		name  string
		spoil func(b *state.Bracket)
		want  string
	}{
		{"a right bracket", func(*state.Bracket) {}, ""},
		{"a free round that leads nowhere", func(b *state.Bracket) {
			replaceSide(b.Rounds[1:], "Pool A-1st", "")
		}, "competition c: the draw was not saved because the knockout has no place for Pool A-1st"},
		{"one in another's place", func(b *state.Bracket) {
			replaceSide(b.Rounds, "Pool A-1st", "Pool B-1st")
		}, "competition c: the draw was not saved because the knockout has no place for Pool A-1st; and more than one place for Pool B-1st"},
		{"a finisher who did not qualify", func(b *state.Bracket) {
			replaceSide(b.Rounds, "Pool A-1st", "Pool A-2nd")
		}, "competition c: the draw was not saved because the knockout has no place for Pool A-1st; and a place for someone who should not be in it: Pool A-2nd"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			eng, _, _ := setupTestEngine(t)
			draw, _, err := buildPoolFedDraw(comp, pools, 1)
			require.NoError(t, err)
			b, err := eng.buildBracketFromDraw(comp, draw, nil, nil, nil)
			require.NoError(t, err)
			tc.spoil(b)
			err = checkEveryoneSeated(comp.ID, b, due, func(s seat) string { return s.name })
			if tc.want == "" {
				require.NoError(t, err)
				return
			}
			require.EqualError(t, err, tc.want)
			var refused *ValidationError
			require.ErrorAs(t, err, &refused, "the organiser must read who is missing")
		})
	}
}

func replaceSide(rounds [][]state.BracketMatch, from, to string) {
	for _, round := range rounds {
		for i := range round {
			for _, side := range []*string{&round[i].SideA, &round[i].SideB} {
				if *side == from {
					*side = to
				}
			}
		}
	}
}
