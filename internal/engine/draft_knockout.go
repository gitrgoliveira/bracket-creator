package engine

import (
	"fmt"
	"log/slog"
	"sort"
	"strings"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// What each "Knockout qualifiers" choice gives a pools + knockout competition,
// for the form's table and the tree under it. Every number is counted from the
// draw itself, made over stand-in people and stored nowhere, so the form cannot
// promise a knockout the draw does not make.

// DraftKnockout answers for the three choices, in the order the form shows them.
type DraftKnockout struct {
	Participants int                   `json:"participants"`
	Choices      []DraftKnockoutChoice `json:"choices"`
	// SameSizesMinimum is, for a maximum pool size, the minimum that gives
	// pools of the same sizes with this many people. 0 when none does, and for
	// a minimum.
	SameSizesMinimum int `json:"sameSizesMinimum,omitempty"`
}

// DraftKnockoutChoice is one choice: the draw it makes, or why it makes none.
type DraftKnockoutChoice struct {
	ExtraQualifiers string `json:"extraQualifiers"`
	CanDraw         bool   `json:"canDraw"`
	// Reason says, in the form's words, why this choice cannot be drawn. Fix is
	// the change to the pool settings after which it can: the draw was made
	// with it before it was offered. nil when no change of settings helps.
	Reason string            `json:"reason,omitempty"`
	Fix    *DraftKnockoutFix `json:"fix,omitempty"`

	Pools     int                  `json:"pools"`
	PoolSizes []DraftKnockoutPools `json:"poolSizes"`
	// Qualifiers is how many go through by the place they took in their pool:
	// winners, then runners-up, then third places.
	Qualifiers []int `json:"qualifiers"`
	Byes       int   `json:"byes"`
	Rounds     int   `json:"rounds"`
	// Fights is PoolFights and KnockoutFights together. KnockoutFights counts
	// the 3rd place match when there is one.
	Fights          int  `json:"fights"`
	PoolFights      int  `json:"poolFights"`
	KnockoutFights  int  `json:"knockoutFights"`
	ThirdPlaceMatch bool `json:"thirdPlaceMatch"`
	// Places is the first round from the top, two places to a fight.
	Places []DraftKnockoutPlace `json:"places"`
}

// DraftKnockoutPools is how many pools have Size people.
type DraftKnockoutPools struct {
	Size  int `json:"size"`
	Pools int `json:"pools"`
}

// DraftKnockoutPlace is a place in the first round: who holds it, or nobody
// where the person opposite has a bye.
type DraftKnockoutPlace struct {
	Label string `json:"label"` // "Pool A-1st", as in the bracket the draw saves
	Pool  string `json:"pool"`  // "A"
	Rank  int    `json:"rank"`  // 1 for the pool's winner; 0 for nobody
}

// DraftKnockoutFix holds the pool settings to change; a zero field stays as it
// is.
type DraftKnockoutFix struct {
	PoolSizeMode string `json:"poolSizeMode,omitempty"`
	PoolSize     int    `json:"poolSize,omitempty"`
	PoolWinners  int    `json:"poolWinners,omitempty"`
}

// The two values state.ValidatePoolSizeMode allows.
const (
	poolSizeModeMin = "min"
	poolSizeModeMax = "max"
)

// minSuggestedPoolSize is the smallest pool a fix names: one where somebody
// fights.
const minSuggestedPoolSize = 2

// DraftKnockout makes the draw of comp with each choice, for this many people
// and these seed ranks. comp.ExtraQualifiers is ignored and comp is not changed.
func (e *Engine) DraftKnockout(comp *state.Competition, participants int, seedRanks []int) (DraftKnockout, error) {
	if comp == nil || comp.Format != state.CompFormatMixed {
		return DraftKnockout{}, validationErrorf("Only a Pools + Knockout competition has knockout qualifiers to choose.")
	}
	if participants < 1 || participants > MaxEstimateParticipants {
		return DraftKnockout{}, validationErrorf("Participants must be a whole number from 1 to %d.", MaxEstimateParticipants)
	}
	if err := ValidateCompetitionShiaijoCount(comp.Courts, comp.Format); err != nil {
		return DraftKnockout{}, wrapValidationErrorf(err, "%s", err)
	}
	seeded := make(map[int]bool, len(seedRanks))
	for _, rank := range seedRanks {
		if rank < 1 || seeded[rank] {
			return DraftKnockout{}, validationErrorf("Seeds must be different whole numbers from 1.")
		}
		seeded[rank] = true
	}
	if len(seedRanks) > participants {
		return DraftKnockout{}, validationErrorf("There are more seeds than participants.")
	}

	d := knockoutDrafter{e: e, comp: *comp, people: participants, seedRanks: seedRanks}
	d.comp.NumberPrefix = ""
	applyDefaultTeamSize(&d.comp)
	answer := DraftKnockout{Participants: participants, SameSizesMinimum: d.sameSizesMinimum()}
	for _, choice := range []string{state.ExtraQualifiersNone, state.ExtraQualifiersLargerPools, state.ExtraQualifiersFillBracket} {
		answer.Choices = append(answer.Choices, d.choice(choice, answer.SameSizesMinimum))
	}
	return answer, nil
}

// knockoutDrafter makes the draws of one answer.
type knockoutDrafter struct {
	e         *Engine
	comp      state.Competition
	people    int
	seedRanks []int
}

func (d knockoutDrafter) choice(extraQualifiers string, sameSizesMinimum int) DraftKnockoutChoice {
	d.comp.ExtraQualifiers = extraQualifiers
	drawn, err := d.draw()
	if err == nil {
		return drawn
	}
	refused := DraftKnockoutChoice{ExtraQualifiers: extraQualifiers, PoolSizes: []DraftKnockoutPools{}, Qualifiers: []int{}, Places: []DraftKnockoutPlace{}}
	refused.Reason, refused.Fix = d.reasonAndFix(err, sameSizesMinimum)
	return refused
}

// draw makes the draw runDrawPipeline makes, in the same steps, and counts it.
func (d knockoutDrafter) draw() (DraftKnockoutChoice, error) {
	comp := d.comp
	people := blankPlaces(&comp, d.people)
	for i, rank := range d.seedRanks {
		people[i].Seed = rank
	}
	pools, _, err := formPools(&comp, people)
	if err != nil {
		return DraftKnockoutChoice{}, err
	}
	createPoolMatches(&comp, pools)
	draw, sends, err := buildPoolFedDraw(&comp, pools, len(comp.Courts))
	if err != nil {
		return DraftKnockoutChoice{}, err
	}
	bracket, err := d.e.buildBracketFromDraw(&comp, draw, nil, nil, nil)
	if err != nil {
		return DraftKnockoutChoice{}, err
	}
	due := helper.QualifierLabels(pools, sends)
	if err := checkEveryoneSeated(bracket, due, func(s seat) string { return s.name }); err != nil {
		return DraftKnockoutChoice{}, err
	}

	c := DraftKnockoutChoice{
		ExtraQualifiers: comp.ExtraQualifiers,
		CanDraw:         true,
		Pools:           len(pools),
		PoolSizes:       poolSizeCounts(pools),
		Rounds:          len(bracket.Rounds),
		ThirdPlaceMatch: bracket.ThirdPlaceMatch != nil,
	}
	place := make(map[string]DraftKnockoutPlace, len(due))
	for i, p := range pools {
		c.PoolFights += len(p.Matches)
		for rank := 1; rank <= sends[i]; rank++ {
			if rank > len(c.Qualifiers) {
				c.Qualifiers = append(c.Qualifiers, 0)
			}
			c.Qualifiers[rank-1]++
			label := helper.QualifierLabel(p.PoolName, rank)
			place[label] = DraftKnockoutPlace{Label: label, Pool: strings.TrimPrefix(p.PoolName, "Pool "), Rank: rank}
		}
	}
	var slots []string
	for _, m := range bracket.Rounds[0] {
		slots = append(slots, m.SideA, m.SideB)
	}
	slots = inTheRoundTheyFight(slots)
	for i, label := range slots {
		c.Places = append(c.Places, place[label])
		if label != "" && slots[i^1] == "" {
			c.Byes++
		}
	}
	for _, round := range bracket.Rounds {
		for _, m := range round {
			if m.MatchNumber > 0 {
				c.KnockoutFights++
			}
		}
	}
	if c.ThirdPlaceMatch {
		c.KnockoutFights++
	}
	c.Fights = c.PoolFights + c.KnockoutFights
	return c, nil
}

// inTheRoundTheyFight moves a fight whose winner has nobody to meet next into
// that next round, where the bracket and the workbook show it
// (state.BracketMatch.DisplayRound): the bracket stores J against K as
// [J K "" ""], and both of them have a bye, [J "" K ""].
func inTheRoundTheyFight(slots []string) []string {
	// Two people who meet take a half each, and each side does the same within
	// its half.
	for side := slots; ; {
		if len(side) == 1 {
			return padded(side, len(slots))
		}
		half := len(side) / 2
		top, bottom := side[:half], side[half:]
		switch {
		case !anybody(bottom):
			side = top
		case !anybody(top):
			side = bottom
		default:
			return append(
				inTheRoundTheyFight(padded(top, len(slots)/2)),
				inTheRoundTheyFight(padded(bottom, len(slots)/2))...)
		}
	}
}

// padded is slots with nobody after them, size places in all.
func padded(slots []string, size int) []string {
	return append(append(make([]string, 0, size), slots...), make([]string, size-len(slots))...)
}

func anybody(slots []string) bool {
	for _, s := range slots {
		if s != "" {
			return true
		}
	}
	return false
}

// reasonAndFix says why the draw refused d's settings, and what to change. The
// draw's own rules decide both: which one refused is read by asking them, and a
// fix is offered only once the draw has been made with it.
func (d knockoutDrafter) reasonAndFix(refusal error, sameSizesMinimum int) (string, *DraftKnockoutFix) {
	isMax := d.comp.PoolSizeMode == poolSizeModeMax
	winners := d.comp.EffectivePoolWinners()
	pools := helper.PoolCount(d.people, d.comp.PoolSize, isMax)
	var reason string
	var fix *DraftKnockoutFix
	switch {
	case isMax && state.ValidateExtraQualifiers(d.comp.ExtraQualifiers, d.comp.PoolSizeMode, 1) != nil:
		reason = "Needs a minimum pool size."
		if sameSizesMinimum > 0 {
			fix = d.firstThatWorks(DraftKnockoutFix{PoolSizeMode: poolSizeModeMin, PoolSize: sameSizesMinimum})
		}
	case pools < 2:
		reason = fmt.Sprintf("Needs at least two pools, and %s.", d.poolsTheyMake(pools))
		size := d.people / 2
		if isMax {
			size = (d.people + 1) / 2
		}
		if size >= minSuggestedPoolSize {
			fix = d.firstThatWorks(DraftKnockoutFix{PoolSize: size})
		}
		if fix == nil {
			reason += fmt.Sprintf(" Add more %s.", d.word(2))
		}
	case state.ValidateExtraQualifiers(d.comp.ExtraQualifiers, d.comp.PoolSizeMode, winners) != nil:
		reason = fmt.Sprintf("Does not work with %d going through from every pool.", winners)
		fix = d.firstThatWorks(DraftKnockoutFix{})
	default:
		if smallest := d.people / pools; smallest < winners {
			reason = fmt.Sprintf("The smallest pool has %d %s, and %d would go through.", smallest, d.word(smallest), winners)
		} else {
			// A refusal none of the rules above explain names things the form
			// does not show, so the log keeps its words.
			slog.Warn("engine: the knockout preview cannot be drawn", "err", refusal,
				"extraQualifiers", d.comp.ExtraQualifiers, "people", d.people, "poolSize", d.comp.PoolSize,
				"poolSizeMode", d.comp.PoolSizeMode, "poolWinners", winners, "courts", len(d.comp.Courts))
			reason = "The draw cannot be made with these settings."
		}
		fix = d.firstThatWorks(DraftKnockoutFix{})
	}
	return reason, fix
}

// firstThatWorks returns fix, with the fewest fewer winners per pool the draw
// needs on top of it, or nil when the draw refuses every number.
func (d knockoutDrafter) firstThatWorks(fix DraftKnockoutFix) *DraftKnockoutFix {
	if fix.PoolSizeMode != "" {
		d.comp.PoolSizeMode = fix.PoolSizeMode
	}
	if fix.PoolSize > 0 {
		d.comp.PoolSize = fix.PoolSize
	}
	now := d.comp.EffectivePoolWinners()
	most := now
	if pools := helper.PoolCount(d.people, d.comp.PoolSize, d.comp.PoolSizeMode == poolSizeModeMax); pools > 0 {
		most = min(now, d.people/pools)
	}
	for winners := most; winners >= 1; winners-- {
		d.comp.PoolWinners = winners
		if _, err := d.draw(); err != nil {
			continue
		}
		if winners != now {
			fix.PoolWinners = winners
		}
		if fix == (DraftKnockoutFix{}) {
			return nil
		}
		return &fix
	}
	return nil
}

// sameSizesMinimum finds the minimum that forms pools of the sizes the maximum
// forms (DraftKnockout.SameSizesMinimum).
func (d knockoutDrafter) sameSizesMinimum() int {
	if d.comp.PoolSizeMode != poolSizeModeMax {
		return 0
	}
	want := d.poolSizes()
	if len(want) == 0 {
		return 0
	}
	// Sizes that differ in number of pools cannot be the same sizes, so only a
	// minimum forming as many is worth a draw.
	pools := helper.PoolCount(d.people, d.comp.PoolSize, true)
	d.comp.PoolSizeMode = poolSizeModeMin
	for size := d.comp.PoolSize; size >= minSuggestedPoolSize; size-- {
		if helper.PoolCount(d.people, size, false) != pools {
			continue
		}
		d.comp.PoolSize = size
		got := d.poolSizes()
		if len(got) == len(want) {
			same := true
			for i := range got {
				same = same && got[i] == want[i]
			}
			if same {
				return size
			}
		}
	}
	return 0
}

// poolSizes is the sizes of the pools d's settings form under Standard, nil when
// they form none.
func (d knockoutDrafter) poolSizes() []DraftKnockoutPools {
	d.comp.ExtraQualifiers = state.ExtraQualifiersNone
	d.comp.PoolWinners = 1
	pools, _, err := formPools(&d.comp, blankPlaces(&d.comp, d.people))
	if err != nil {
		return nil
	}
	return poolSizeCounts(pools)
}

// poolSizeCounts counts the pools of each size, smallest first.
func poolSizeCounts(pools []helper.Pool) []DraftKnockoutPools {
	bySize := map[int]int{}
	for _, p := range pools {
		bySize[len(p.Players)]++
	}
	counts := make([]DraftKnockoutPools, 0, len(bySize))
	for size, n := range bySize {
		counts = append(counts, DraftKnockoutPools{Size: size, Pools: n})
	}
	sort.Slice(counts, func(i, j int) bool { return counts[i].Size < counts[j].Size })
	return counts
}

func (d knockoutDrafter) poolsTheyMake(pools int) string {
	who := fmt.Sprintf("%d %s", d.people, d.word(d.people))
	one := d.people == 1
	switch {
	case pools == 0 && one:
		return who + " does not fill one"
	case pools == 0:
		return who + " do not fill one"
	case one:
		return who + " makes one"
	default:
		return who + " make one"
	}
}

// word is what n of those entered are called.
func (d knockoutDrafter) word(n int) string {
	switch {
	case d.comp.IsTeam() && n == 1:
		return "team"
	case d.comp.IsTeam():
		return "teams"
	case n == 1:
		return "person"
	default:
		return "people"
	}
}
