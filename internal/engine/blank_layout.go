package engine

import (
	"bytes"
	"errors"
	"fmt"
	"log"
	"strconv"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/excel"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// The blank layout: the workbook a competition with no draw gets from
// ExportCompetitionXlsx, so the "Download blank template" button and the
// Export PDFs prints have something to print before the draw (operator
// decisions E2 and E3, 2026-11-18). It is the layout the draw would print for
// the same number of places, with every place empty: no name, no dojo, no seed,
// no number. Nothing is written to the store.
//
// How many places is blankPlaceCount's. Their shape is the draw's own: the
// places go through the same pool, pool-match and knockout generators the draw
// runs (blankDraw), and the workbook through the same sheet pipeline the stored
// draw prints through (renderWorkbook, in its blank mode), then finishTemplate.

// ErrBlankLayoutTooFew is returned by ExportCompetitionXlsx for a competition
// with no draw and fewer than two places to print: no expected number of
// participants above that, and fewer than two registered. It is one of the
// IsUnexportable sentinels, so the export door answers it as a refusal naming
// the fix and Export PDFs leaves the competition out with it. Its text is
// operator copy.
var ErrBlankLayoutTooFew = errors.New("no draw yet, and fewer than 2 places to print: set the expected number of participants in this competition's Settings, or add participants")

// ErrBlankLayoutUnbuildable is returned, wrapped with the number of places and
// the reason, when the competition's settings cannot form a draw for the places
// blankPlaceCount gives (a pools + knockout competition that would form one
// pool, a pool smaller than the number it sends on). The draw would refuse the
// same settings. Also an IsUnexportable sentinel, and also operator copy.
var ErrBlankLayoutUnbuildable = errors.New("no draw yet, and this competition's settings cannot form a draw")

// minBlankPlaces is the fewest places a blank layout prints: the fewest a draw
// can pair.
const minBlankPlaces = 2

// blankPlaceCount is how many empty places the blank layout prints: the
// schedule estimate's count rule (countForEstimate), the larger of the
// organiser's expected number and everyone registered. Everyone registered,
// checked in or not, even where check-in applies (operator decision Q4 (a),
// 2026-11-18): the template is printed ahead of the day, so it may be larger
// than the schedule estimate, which counts check-ins. No seeds are read: the
// layout places nobody. Fewer than minBlankPlaces is ErrBlankLayoutTooFew
// (operator decision Q1 (a)).
func (e *Engine) blankPlaceCount(comp *state.Competition) (int, error) {
	players, err := e.store.LoadParticipantsOpt(comp.ID, comp.EffectiveWithZekkenName(), state.LoadParticipantsOpts{WithSeeds: false, HasIDs: comp.ParticipantIDsHint()})
	if err != nil {
		return 0, err
	}
	n, _ := countForEstimate(comp.ExpectedParticipants, len(players))
	if n < minBlankPlaces {
		return 0, ErrBlankLayoutTooFew
	}
	return n, nil
}

// blankLayoutXlsx renders the blank layout of a competition with no draw.
// tourn is the caller's strict load (it may be nil when there is no
// tournament.md), read for the competition's shiaijo by name.
//
// No Names to Print sheet and no Tags sheet: there is nobody to name.
func (e *Engine) blankLayoutXlsx(comp *state.Competition, tourn *state.Tournament) ([]byte, error) {
	n, err := e.blankPlaceCount(comp)
	if err != nil {
		return nil, err
	}
	courts := CompetitionCourts(comp, tourn)
	// The floors the draw would start from, so a league is dealt in the
	// draw's order. A shiaijo another competition holds past midnight refuses
	// the draw, never the template, which prints no times: it is laid out
	// without the floors then.
	onCourts := *comp
	onCourts.Courts = courts
	floor, err := e.courtFloorFor(&onCourts, tourn)
	if errors.Is(err, state.ErrCourtFloorPastMidnight) {
		floor = nil
	} else if err != nil {
		return nil, err
	}
	layout, err := blankDraw(comp, tourn, courts, n, floor, nil, nil)
	if err != nil {
		return nil, err
	}

	f, err := excel.NewFileFromScratch()
	if err != nil {
		return nil, err
	}
	defer func() {
		if err := f.Close(); err != nil {
			log.Printf("engine: blank layout %q: closing the workbook failed: %v", comp.ID, err)
		}
	}()

	if _, _, err := renderWorkbook(f, workbookInput{
		comp:        layout.comp,
		pools:       layout.pools,
		courts:      courts,
		courtOfPool: PoolCourtByName(layout.poolMatches),
		draw:        layout.draw,
		roster:      layout.roster,
		blank:       true,
	}); err != nil {
		return nil, err
	}
	if err := helper.BlankCellsHolding(f, placeTexts(layout.places)); err != nil {
		return nil, err
	}
	finishTemplate(f, layout.comp, layout.pools, layout.draw, len(courts))

	var buf bytes.Buffer
	if err := f.Write(&buf); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// blankLayout is a draw of empty places, held in memory.
type blankLayout struct {
	// comp is the copy of the competition the draw ran on: its shiaijo
	// materialised, no number prefix, and the draw's own defaults applied (a
	// team competition's team size, a league's single round-robin pool).
	comp *state.Competition
	// places are the empty places, in the order they were drawn from.
	places []helper.Player
	// pools carry their matches (AttachPoolMatches), as the stored-draw
	// export's do; poolMatches are those matches as the draw would store them.
	pools       []helper.Pool
	poolMatches []state.MatchResult
	draw        *helper.KnockoutDraw
	// roster is a knockout-only draw's places, top of the bracket to the
	// bottom: its Data sheet rows, which the first round refers to.
	roster []helper.Player
	// clock is the day the pool matches were timed on, and poolEnds where
	// they left it (each shiaijo's and each pool's end, on the clock).
	clock    dayClock
	poolEnds clockEnds
	// knockout is the draw the stored bracket is built from
	// (buildBracketFromDraw): the pool-fed draw, or a standalone knockout's
	// seeded draw. nil for a league.
	knockout *helper.KnockoutDraw
}

// blankDraw draws n empty places over comp's settings, the way runDrawPipeline
// draws a roster, and stores nothing. The pool matches are timed on comp's day
// in tourn (nil for none) from courtFloor (nil for none), as generatePools
// times them: a league's order depends on the pauses and the floors.
//
// seedRanks are given to the first places, one rank each, as a roster's seeds
// are (the estimate passes the competition's own, since seeds decide where a
// block's byes fall; the blank template passes none, as it places nobody).
// minutes, when not nil, are the lengths of one pool and one knockout match
// the day is timed with instead of the competition's own: a kachinuki
// estimate times its best, average and worst case each with its own.
func blankDraw(comp *state.Competition, tourn *state.Tournament, courts []string, n int, courtFloor map[string]time.Time, seedRanks []int, minutes *schedScenario) (*blankLayout, error) {
	// The real draw's own court rule (generateDraw refuses the same count).
	if err := ValidateCompetitionShiaijoCount(courts, comp.Format); err != nil {
		return nil, blankUnbuildable(n, err.Error())
	}
	c := *comp
	c.Courts = courts
	c.NumberPrefix = ""
	applyDefaultTeamSize(&c)
	applyLeagueSinglePool(&c, n)
	places := blankPlaces(&c, n)
	for i, rank := range seedRanks {
		if i < len(places) {
			places[i].Seed = rank
		}
	}
	clock := newDayClock(&c, tourn)
	if minutes != nil {
		clock.poolMin, clock.knockoutMin = minutes.poolPerMatch, minutes.knockoutPerMatch
	}
	layout := &blankLayout{comp: &c, places: places, clock: clock}

	switch c.Format {
	case state.CompFormatMixed, state.CompFormatLeague:
		// The draw's own pool phase (formPools, createPoolMatches,
		// layoutAndTimePoolMatches), refusals included, minus the numbering and the
		// store.
		pools, drawCourts, err := formPools(&c, places)
		if err != nil {
			return nil, blankUnbuildable(n, err.Error())
		}
		hasRounds := createPoolMatches(&c, pools)
		layout.poolMatches, layout.poolEnds = layoutAndTimePoolMatches(&c, pools, drawCourts, hasRounds, clock, courtFloor)
		numberPoolMatchesInPlayingOrder(layout.poolMatches)
		AttachPoolMatches(pools, layout.poolMatches)
		layout.pools = pools
		if c.Format == state.CompFormatMixed {
			// The draw's knockout, refused as generatePoolPreviewBracket
			// refuses it: never a workbook without the Tree sheets, or with a
			// place missing from them.
			layout.draw, err = newPoolFedDraw(&c, pools, len(courts))
			if err != nil {
				return nil, blankUnbuildable(n, err.Error())
			}
			layout.knockout = layout.draw
		}
	default:
		// A standalone knockout, drawn as generateKnockout draws one
		// (seededKnockoutDraw), then the pow2 slot list it stores
		// (buildBracketFromDraw), printed as EliminationDraw prints a stored
		// bracket's first round.
		seeded, stored := seededKnockoutDraw(places, len(courts))
		keyOf := make(map[string]string, len(seeded))
		for _, p := range seeded {
			keyOf[p.Name] = helper.PlayerKey(p)
		}
		if stored == nil || stored.Root == nil {
			return nil, blankUnbuildable(n, blankKnockoutUndrawable)
		}
		leaves := helper.SlotArray(stored.Root)
		keys := make([]string, len(leaves))
		for i, leaf := range leaves {
			keys[i] = keyOf[leaf]
		}
		layout.draw = knockoutDrawFromLeaves(leaves, keys, len(courts))
		due := make([]string, len(places))
		for i, p := range places {
			due[i] = p.Name
		}
		// The check's own words name the missing, who here are stand-ins.
		if helper.CheckEveryoneSeated(due, helper.TreeLeafLabels(layout.draw.Root)) != nil {
			return nil, blankUnbuildable(n, blankKnockoutUndrawable)
		}
		layout.roster = seeded
		layout.knockout = stored
	}
	return layout, nil
}

// blankPlaces makes n empty places: each a stand-in with a distinct id, name
// and dojo (and display name when the competition prints one), so the
// generators, which refuse a blank name or dojo and read an empty bracket side
// as a bye, draw them as competitors, and no two share a dojo, so the dojo
// spread has nothing to move. No seed, no number. The stand-in text never
// reaches the workbook: helper.BlankCellsHolding blanks every cell that prints
// it (placeTexts).
func blankPlaces(comp *state.Competition, n int) []helper.Player {
	places := make([]helper.Player, n)
	for i := range places {
		places[i] = helper.Player{
			ID:           "blank-" + strconv.Itoa(i+1),
			Name:         fmt.Sprintf("Blank place %d", i+1),
			Dojo:         fmt.Sprintf("Blank dojo %d", i+1),
			PoolPosition: int64(i),
		}
		if comp.EffectiveWithZekkenName() {
			places[i].DisplayName = fmt.Sprintf("Blank display %d", i+1)
		}
	}
	return places
}

// placeTexts is every stand-in text the places carry, the set
// helper.BlankCellsHolding blanks.
func placeTexts(places []helper.Player) map[string]bool {
	texts := make(map[string]bool, 3*len(places))
	for _, p := range places {
		for _, t := range []string{p.Name, p.Dojo, p.DisplayName} {
			if t != "" {
				texts[t] = true
			}
		}
	}
	return texts
}

const blankKnockoutUndrawable = "the knockout could not be drawn; change the expected number of participants or the pool settings in this competition's Settings"

// blankUnbuildable is ErrBlankLayoutUnbuildable for n places, with the reason.
// The reason is operator wording that already names its own remedy (the draw's
// refusals do); blankKnockoutUndrawable is the one that needs this file's.
func blankUnbuildable(n int, reason string) error {
	return fmt.Errorf("%w for %d places: %s", ErrBlankLayoutUnbuildable, n, reason)
}
