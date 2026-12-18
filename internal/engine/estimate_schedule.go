package engine

import (
	"errors"
	"math"
	"slices"
	"sort"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// MaxEstimateParticipants is the largest entry count an estimate is asked
// for: the cap on a competition's ExpectedParticipants.
const MaxEstimateParticipants = 1024

// MaxSwissRounds is the most rounds a Swiss competition may be set to: the
// largest field an estimate takes has that many opponents for each entrant,
// and an unbounded count made an estimate schedule that many rounds.
const MaxSwissRounds = MaxEstimateParticipants - 1

// defaultEstimateParticipants is the entry count an estimate assumes for a
// competition in setup with nobody registered and no expected count, so every
// competition has a length to plan with (operator decisions on bc-pcal,
// 2026-12-16). The first registration replaces it, and no screen names it.
const defaultEstimateParticipants = 10

// Where the count on ScheduleEstimate.Participants came from.
const (
	// ParticipantsSourceRoster: the roster (checked in, when check-in applies).
	ParticipantsSourceRoster = "roster"
	// ParticipantsSourceExpected: the organiser's expected count.
	ParticipantsSourceExpected = "expected"
	// ParticipantsSourceDefault: defaultEstimateParticipants.
	ParticipantsSourceDefault = "default"
)

// DraftBreak describes a scheduled pause window during the competition day.
// Start and End are formatted as "HH:MM". Courts names the competition's
// shiaijo the pause holds when it holds only some of them, in the
// competition's order; it is left out when the pause holds all of them.
type DraftBreak struct {
	Name   string   `json:"name"`
	Start  string   `json:"start"`
	End    string   `json:"end"`
	Courts []string `json:"courts,omitempty"`
	// Index is the pause's place in the tournament's list, as the calendar's
	// CalendarBreak.Index, so a pause with no name is "Pause N" on both.
	Index int `json:"index"`
}

// DraftTiming holds the timing configuration applied to a draft schedule estimate.
type DraftTiming struct {
	Multiplier   float64      `json:"multiplier"`
	AllowancePct int          `json:"allowancePct"`
	Breaks       []DraftBreak `json:"breaks"`
}

// DraftEstimate holds the schedule estimate for a draft competition along with
// match counts and timing parameters. ScheduleEstimate is embedded so its JSON
// fields are inlined.
type DraftEstimate struct {
	ScheduleEstimate
	PoolMatches     int         `json:"poolMatches"`
	KnockoutMatches int         `json:"knockoutMatches"`
	Timing          DraftTiming `json:"timing"`
}

// EstimateScheduleForCompetition returns a pre-draw ScheduleEstimate for the
// competition identified by compID. It loads the competition and participant
// roster, takes the entry count from estimateParticipantCount, delegates to
// estimateForPlayers, and records the source. The answer carries the count it
// used and its source (Participants, ParticipantsSource) whenever that count
// is above 0.
func (e *Engine) EstimateScheduleForCompetition(compID string) (ScheduleEstimate, error) {
	// Step 1: load competition.
	comp, err := e.store.LoadCompetition(compID)
	if err != nil {
		return ScheduleEstimate{}, err
	}
	if comp == nil {
		return ScheduleEstimate{}, notFoundErrorf("competition %s not found", compID)
	}

	// Step 2: load tournament (nil is safe, EstimateForCounts handles it).
	tournament, err := e.store.LoadTournament()
	if err != nil {
		return ScheduleEstimate{}, err
	}

	// Step 3: derive participant count and counted roster seed ranks.
	playerCount, source, seedRanks, err := e.estimateParticipantCount(comp, tournament)
	if err != nil {
		return ScheduleEstimate{}, err
	}

	est, _, _, err := e.estimateForPlayers(comp, tournament, playerCount, seedRanks)
	if err != nil {
		return ScheduleEstimate{}, err
	}
	if playerCount > 0 {
		est.ParticipantsSource = source
	}
	return est, nil
}

// EstimateDraft computes a schedule estimate for an unstored draft competition
// with the given participant count and tournament configuration.
func (e *Engine) EstimateDraft(comp *state.Competition, tournament *state.Tournament, participants int) (DraftEstimate, error) {
	if comp == nil {
		return DraftEstimate{}, validationErrorf("competition is required")
	}
	if participants < 1 || participants > MaxEstimateParticipants {
		return DraftEstimate{}, validationErrorf("Participants must be a whole number from 1 to %d.", MaxEstimateParticipants)
	}

	// Normalize tournament defaults so PauseHolds sees defaulted shiaijo when Courts is empty.
	_, normTourn := normalizedEstimateInputs(comp, tournament)

	est, poolMatches, knockoutMatches, err := e.estimateForPlayers(comp, tournament, participants, nil)
	if err != nil {
		return DraftEstimate{}, err
	}

	return DraftEstimate{
		ScheduleEstimate: est,
		PoolMatches:      poolMatches,
		KnockoutMatches:  knockoutMatches,
		Timing: DraftTiming{
			Multiplier:   tournamentMultiplier(tournament),
			AllowancePct: tournamentAllowancePct(tournament),
			Breaks:       draftBreaks(normTourn, comp.Date, InheritedDrawCourts(comp.Courts, normTourn)),
		},
	}, nil
}

// maxLaidOutLeague is the largest league an estimate lays out: past it the
// deal is too slow for a read the public calendar makes, and the even share
// differs from the draw by 5 minutes at most from 25 entrants on.
const maxLaidOutLeague = 32

// estimateForPlayers derives match counts and a ScheduleEstimate for n
// players. The counts are helper.EstimateMatchCounts's; the times come from
// laying out an empty draw of n places with the draw's own code
// (laidOutEstimate), or, for the kinds that cannot be laid out, from sharing
// the counts evenly over the shiaijo (EstimateForCounts).
func (e *Engine) estimateForPlayers(comp *state.Competition, tournament *state.Tournament, n int, seedRanks []int) (est ScheduleEstimate, poolMatches, knockoutMatches int, err error) {
	if n == 0 {
		return EstimateForCounts(0, 0, comp, tournament), 0, 0, nil
	}
	poolCount, knockoutCount, err := estimateMatchCounts(comp, tournament, n, seedRanks)
	if err != nil {
		return ScheduleEstimate{}, 0, 0, err
	}

	laid, ok := e.laidOutEstimate(comp, tournament, n, seedRanks)
	if ok {
		est = laid
	} else {
		est = EstimateForCounts(poolCount, knockoutCount, comp, tournament)
	}
	est.Participants = n
	return est, poolCount, knockoutCount, nil
}

// estimateMatchCounts is the number of pool and knockout matches an estimate
// of n places shows: helper.EstimateMatchCounts's.
func estimateMatchCounts(comp *state.Competition, tournament *state.Tournament, n int, seedRanks []int) (poolCount, knockoutCount int, err error) {
	in := helper.EstimateMatchCountsInput{
		Format:           comp.Format,
		PlayerCount:      n,
		PoolSize:         comp.PoolSize,
		PoolSizeMode:     comp.PoolSizeMode,
		PoolWinners:      comp.EffectivePoolWinners(),
		RoundRobin:       comp.RoundRobin,
		SwissRounds:      comp.SwissRounds,
		ExtraQualifiers:  comp.ExtraQualifiers,
		SeedRanks:        seedRanks,
		SingleThirdPlace: comp.RequiresSingleThirdPlace(),
		NumCourts:        estimateCourtCount(comp, tournament),
	}
	poolCount, knockoutCount, err = helper.EstimateMatchCounts(in)
	if err != nil {
		// EstimateMatchCounts errors are config-caused (unknown format, zero
		// pool size, player count < pool size), surface as ValidationError
		// so the HTTP handler returns 400, not 500, while preserving the cause
		// for errors.As / errors.Is detection.
		return 0, 0, wrapValidationErrorf(err, "%s", err)
	}
	return poolCount, knockoutCount, nil
}

// laidOutEstimate is the estimate of n places laid out as the draw would lay
// them out (blankDraw, with the competition's seed ranks) and timed with the
// draw's own code: the pool matches as the draw times them, the knockout
// built and timed as the draw builds and times it (waiting for its feeders
// and the pools that feed it, past each shiaijo's own pauses). Nothing is
// stored and the other competitions' floors are not read: an estimate is the
// competition's own length from its start.
//
// A shiaijo's minutes are the end of its last match less the start, pauses
// and waits included, plus the slowest-court allowance on its match minutes
// alone, as EstimateForCounts adds it; a shiaijo that holds no match is 0. The
// headline is the longest. A kachinuki competition is laid out and timed once
// per case (best, average, worst), each with its own match length.
//
// It answers false, for the caller to share the counts evenly instead, for a
// Swiss competition (a round is paired only from the one before it, and
// blankDraw would lay one out as a knockout), a league above
// maxLaidOutLeague, and settings the draw refuses.
func (e *Engine) laidOutEstimate(comp *state.Competition, tournament *state.Tournament, n int, seedRanks []int) (ScheduleEstimate, bool) {
	if comp == nil {
		return ScheduleEstimate{}, false
	}
	switch comp.EffectiveFormat() {
	case state.CompFormatSwiss:
		return ScheduleEstimate{}, false
	case state.CompFormatLeague:
		if n > maxLaidOutLeague {
			return ScheduleEstimate{}, false
		}
	}
	courts := InheritedDrawCourts(comp.Courts, tournament)
	normComp, normTourn := normalizedEstimateInputs(comp, tournament)
	bufferPct := max(normTourn.SlowestCourtBufferPct, 0)

	scenarios := estimateScenarios(normComp, normTourn)
	perCourts := make([][]int, len(scenarios))
	longest := make([]int, len(scenarios))
	for s := range scenarios {
		layout, err := blankDraw(normComp, normTourn, courts, n, nil, seedRanks, &scenarios[s])
		if err != nil {
			return ScheduleEstimate{}, false
		}
		buffered, err := e.timeBlankLayout(layout, courts, bufferPct)
		if err != nil {
			return ScheduleEstimate{}, false
		}
		perCourts[s] = make([]int, len(courts))
		top := 0.0
		for ci, m := range buffered {
			perCourts[s][ci] = int(math.Round(m))
			top = max(top, m)
		}
		longest[s] = int(math.Round(top))
	}

	if normComp.IsKachinuki() {
		return ScheduleEstimate{
			BestCaseMinutes:      longest[0],
			TotalDurationMinutes: longest[1], // the AVERAGE is the headline
			WorstCaseMinutes:     longest[2],
			PerCourtMinutes:      perCourts[1],
		}, true
	}
	return ScheduleEstimate{
		TotalDurationMinutes: longest[0],
		BestCaseMinutes:      longest[0],
		WorstCaseMinutes:     longest[0],
		PerCourtMinutes:      perCourts[0],
	}, true
}

// timeBlankLayout times a blank layout's knockout (its pool matches are timed
// already, blankDraw) and returns each of courts' buffered minutes from the
// clock's start: the end of its last match less the start, plus bufferPct of
// the minutes its matches take. A shiaijo with no match is 0.
func (e *Engine) timeBlankLayout(layout *blankLayout, courts []string, bufferPct int) ([]float64, error) {
	clock := layout.clock
	ends := map[string]time.Time{}
	matchMin := map[string]float64{}
	noteEnds := func(c clockEnds) {
		for court, t := range c.courts {
			if cur, ok := ends[court]; !ok || t.After(cur) {
				ends[court] = t
			}
		}
	}
	for _, m := range layout.poolMatches {
		matchMin[m.Court] += float64(clock.poolMin)
	}
	noteEnds(layout.poolEnds)
	if layout.knockout != nil {
		bracket, err := e.buildBracketFromDraw(layout.comp, layout.knockout, nil, nil, nil)
		if err != nil {
			return nil, err
		}
		noteEnds(timeKnockout(bracket, clock, knockoutWaitsFrom(layout.poolEnds, layout.comp, nil)))
		for _, round := range bracket.Rounds {
			for _, m := range round {
				if m.Status != state.MatchStatusCompleted {
					matchMin[m.Court] += float64(clock.knockoutMin)
				}
			}
		}
		if b := bracket.ThirdPlaceMatch; b != nil {
			matchMin[b.Court] += float64(clock.knockoutMin)
		}
	}
	out := make([]float64, len(courts))
	for ci, court := range courts {
		end, ok := ends[court]
		if !ok {
			continue
		}
		out[ci] = end.Sub(clock.start).Minutes() + matchMin[court]*float64(bufferPct)/100
	}
	return out, nil
}

// tournamentMultiplier returns tournament.ClockToElapsedMultiplier when set
// and positive, or 1.5 (the default).
func tournamentMultiplier(tournament *state.Tournament) float64 {
	if tournament != nil && tournament.ClockToElapsedMultiplier > 0 {
		return tournament.ClockToElapsedMultiplier
	}
	return 1.5
}

// tournamentAllowancePct mirrors tournamentMultiplier for the slowest-court allowance: with no tournament configured the estimate still applies the default buffer.
func tournamentAllowancePct(tournament *state.Tournament) int {
	var t state.Tournament
	if tournament != nil {
		t = *tournament
	}
	state.ApplyTournamentDefaults(&t)
	return t.SlowestCourtBufferPct
}

// draftBreaks returns the list of draft breaks for the given date that hold at
// least one of the competition's shiaijo, preserving pause names while
// filtering day and duration by dayBreaks' rule (the day is worked out once
// for the date). A break that holds only some of the shiaijo names them.
func draftBreaks(tournament *state.Tournament, date string, courts []string) []DraftBreak {
	if tournament == nil || len(tournament.Pauses) == 0 {
		return []DraftBreak{}
	}
	out := make([]DraftBreak, 0, len(tournament.Pauses))
	dayIdx, dayCount := pauseDayIndex(tournament.Days(), date), pauseDayCount(tournament)
	for pi, p := range tournament.Pauses {
		held := slices.DeleteFunc(slices.Clone(courts), func(court string) bool { return !tournament.PauseHolds(p, court) })
		if len(held) == 0 {
			continue
		}
		windows := pausesOnDay([]state.Pause{p}, dayIdx, dayCount, state.Pause.StopsMatches)
		if len(windows) == 1 {
			w := windows[0]
			b := DraftBreak{
				Name:  p.Name,
				Start: w.start.Format(scheduleClockLayout),
				End:   w.end.Format(scheduleClockLayout),
				Index: pi,
			}
			if len(held) < len(courts) {
				b.Courts = held
			}
			out = append(out, b)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Start != out[j].Start {
			return out[i].Start < out[j].Start
		}
		return out[i].End < out[j].End
	})
	return out
}

// estimateSeedRanks returns the seed ranks of the counted roster for a mixed
// competition, whose laid-out estimate places them as the draw would: seeds
// decide which pools get a block's byes (helper's draw_qualifier_paths), and so
// which shiaijo plays what. Other formats' estimates do not depend on them (a
// standalone knockout's byes fall on the same leaves whoever is seeded), so
// seeds are not loaded for them.
func (e *Engine) estimateSeedRanks(comp *state.Competition, players []domain.Player) ([]int, error) {
	if comp.EffectiveFormat() != state.CompFormatMixed {
		return nil, nil
	}
	seeds, err := e.store.LoadSeeds(comp.ID)
	if err != nil {
		if errors.Is(err, domain.ErrInvalidSeedAssignments) {
			return nil, wrapValidationErrorf(err, "%s", e.seedingProblem(comp.ID, err))
		}
		return nil, err
	}

	idx := domain.NewRosterIndex(players)
	var seedRanks []int
	for _, s := range seeds {
		if p, ok := idx.LookupSeed(s); ok && p != nil {
			seedRanks = append(seedRanks, s.SeedRank)
		}
	}
	return seedRanks, nil
}

// estimateParticipantCount returns the entry count a competition's estimate
// uses, where it came from, and the seed ranks of the counted roster (for a mixed
// competition only). The counted roster is the participants file, filtered to those
// checked in when check-in applies (mirroring runDrawPipeline's filterCheckedIn
// opt-in semantics). While the competition is in setup, countForEstimate weighs the
// organiser's expected count against it, and defaultEstimateParticipants stands in
// when both are 0; from draw ready on the draw's entrants are
// the count and the source is the roster, whatever the expected number. A team
// competition's rows are teams, so the same rule counts teams.
func (e *Engine) estimateParticipantCount(comp *state.Competition, tournament *state.Tournament) (int, string, []int, error) {
	players, err := e.store.LoadParticipants(comp.ID, comp.EffectiveWithZekkenName())
	if err != nil {
		return 0, "", nil, err
	}
	if comp.CheckInApplies(tournament) {
		players = filterCheckedIn(players)
	}
	counted := len(players)

	seedRanks, err := e.estimateSeedRanks(comp, players)
	if err != nil {
		return 0, "", nil, err
	}

	if comp.Status != state.CompStatusSetup && comp.Status != "" {
		return counted, ParticipantsSourceRoster, seedRanks, nil
	}
	n, source := countForEstimate(comp.ExpectedParticipants, counted)
	if n == 0 {
		// Settings with no estimate for the assumed count (a pool minimum above 10) keep
		// the 0: the assumption must not read as a fault in the organiser's settings.
		if _, _, err := estimateMatchCounts(comp, tournament, defaultEstimateParticipants, nil); err == nil {
			return defaultEstimateParticipants, ParticipantsSourceDefault, seedRanks, nil
		}
	}
	return n, source, seedRanks, nil
}

// countForEstimate is the one rule for the entry count a setup competition's
// estimate uses: the larger of the organiser's expected count and the counted
// roster, so the estimate does not collapse while registrations (or check-ins)
// trickle in, and the real count once more than expected have come. The
// source is ParticipantsSourceExpected only while the expected count is the
// larger; an equal count is the roster's.
//
// The blank layout of a competition with no draw is sized by the same rule
// (blankPlaceCount), over everyone registered rather than the checked-in
// roster this estimate counts. defaultEstimateParticipants is the estimate's
// alone and is not applied here: nobody to count still prints no layout.
func countForEstimate(expected, counted int) (int, string) {
	if expected > counted {
		return expected, ParticipantsSourceExpected
	}
	return counted, ParticipantsSourceRoster
}
