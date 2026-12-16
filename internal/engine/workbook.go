package engine

import (
	"fmt"
	"maps"
	"sort"
	"strconv"
	"strings"

	excelize "github.com/xuri/excelize/v2"

	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// RenderCompetitionWorkbook renders the sheet pipeline shared by both
// workbook exports of one competition (mp-yuy8): Engine.ExportCompetitionXlsx
// (internal/engine/export.go, the stored-draw export behind
// GET /api/competitions/:id/export and the PDF prints) and
// export.BuildResultsWorkbook (internal/export/builder.go, the results-
// archive export). Both used to hand-copy the same sheet sequence; a sheet
// added to one and not the other has already shipped as a real bug (mp-8b1b
// finding R8, the Kachinuki Detail sheet). This is now the single place that
// sequence is spelled out.
//
// Order (mandatory, matches TestExportPipelineSheetParity in
// internal/export/pipeline_parity_test.go):
//
//  1. Data sheet (helper.AddDataToSheetForExport, the ONE writer -- see the
//     namesToPrintPlayers parameter doc below)
//  2. Pool Draw sheet (helper.AddPoolsToSheet)
//  3. Pool Matches sheet (helper.PrintPoolMatches)
//  4. Knockout: Tree pages + Elimination Matches, when the competition has a
//     knockout phase AND a derivable draw (helper.RenderKnockoutPages ->
//     helper.PrintEliminationWithBronze), else ErrBracketDrawMismatch when
//     the persisted bracket already carries knockout content (see
//     bracketHasKnockoutContent) that this call's draw cannot re-derive --
//     see that predicate's comment below for why that state is refused
//     rather than partially rendered.
//  5. Delete the "Tree" template sheet (f.DeleteSheet), and for a
//     knockout-only competition the Pool Draw and Pool Matches sheets its
//     empty pool phase left blank
//  6. Names to Print sheet, one per shiaijo (helper.CreateNamesWithPoolToPrint,
//     or helper.CreateNamesToPrint over namesToPrintPlayers -- same branch as
//     step 1)
//  7. Kachinuki Detail sheet (helper.WriteKachinukiDetailSheet) and
//     Representative Bouts sheet (helper.WriteRepresentativeBoutsSheet)
//
// Every caller-specific extra rides OUTSIDE this function, called by the
// caller before or after: the stored-draw export's Tags sheet (needs the
// tournament's publicURL, which this function deliberately does not take --
// see the parameter doc below), and the results export's score/standings/
// bracket-name literal overlays. The overlays write onto the Pool Matches and
// Elimination Matches sheets, and it is safe for them to run AFTER this
// function returns rather than interleaved where they used to sit: nothing
// this function does past PrintPoolMatches (step 3) and
// PrintEliminationWithBronze (step 4) touches either sheet again. Steps 5-7 write to the Tree, Names to Print,
// Kachinuki Detail and Representative Bouts sheets, none of which any overlay reads or writes.
//
// Parameters are explicit values, not a *state.Store: every strict/best-
// effort load already happened in the caller (mp-yuy8 criterion 6) and must
// stay there, so the two callers cannot silently diverge on how they resolve
// tournament/pools/bracket. Two parameters are themselves the caller's own
// derivation that this function does not repeat:
//
//   - draw is the caller's own EliminationDraw(...) result; both callers
//     already compute it before their call here (they need numCourts, courts
//     derived from comp, for it too).
//   - kachinukiMatches is the caller's own bout-log read: the two callers use
//     different Engine methods over different inputs (collectKachinukiMatches
//     takes an id+comp pair scoped for the stored-draw path;
//     KachinukiDetailMatches takes only the id), so the DATA differs even
//     though the RENDERING (step 7) does not. A competition with no draw has
//     no stored match for that read to list; its blank layout takes the
//     sections from the matches steps 3 and 4 printed instead
//     (renderWorkbook's blank mode, helper.BlankKachinukiSections).
//   - representativeBouts is the caller's own read of the representative bouts
//     (collectRepresentativeBouts; RepresentativeBoutMatches takes only the
//     id), for the same reason: step 7 writes them, whichever way they were
//     read. It is empty for every competition but a fixed-order team one whose
//     matches hold such a bout, and the blank template /create draws has no
//     stored match to hold one, so its sheets are unchanged.
//
// courts is the caller's own CompetitionCourts(comp, tourn) result rather
// than a tournament parameter this function would resolve itself, because
// both callers already need courts (and numCourts, len(courts)) to compute
// draw before calling this function -- recomputing it here would just be a
// second call to the same pure function over the same inputs.
//
// Returns (poolsByCourt, namesToPrintPlayers, error). poolsByCourt is the
// one artifact from PrintPoolMatches a caller's own extras need: the
// results export's overlayPoolScores and keepStandingsLive take it directly
// to map a court's "N-th pool" back to a pool index. Nothing else
// PrintPoolMatches or AddPoolDataToSheet returns (poolCoords, playerCoords,
// matchWinners) is read again once this function's own steps that consume
// them have run, so returning them would be dead weight at every call site.
//
// namesToPrintPlayers is derived internally, via e.KnockoutNamesToPrint(comp,
// pools) -- bc-pnum A8's single guarded branch for a knockout-only
// competition (never has a pools.csv, so nothing above would otherwise
// populate the Data / Names-to-Print sheets at all): non-nil only for that
// one shape, nil for every other competition. Unlike draw,
// kachinukiMatches and representativeBouts (see above), both callers derived this identically from
// arguments this function already takes (comp, pools), so there was nothing
// caller-specific left to preserve by keeping it a parameter -- deriving it
// here instead is what makes it impossible for the two callers' Data /
// Names-to-Print sheets to disagree on whether this shape applies. Before
// this branch existed at all, the stored-draw export called
// helper.AddPoolDataToSheet here (over the empty pools slice, writing only
// headers) and THEN called helper.AddPlayerDataToSheet a second time,
// itself, after this function returned -- two writers of the same sheet,
// which is why "Data added to spreadsheet" used to print twice for the one
// knockout-only shape that needed the second writer at all. Steps 1 and 6
// below are now the ONE place that decides which writer runs, so the sheet
// is written exactly once regardless of caller.
//
// It is also returned as a second value so ExportCompetitionXlsx's Tags-
// sheet extra (which needs the identical numbered roster) reads it off this
// call instead of calling KnockoutNamesToPrint a second time over the same
// comp/pools/bracket; export.BuildResultsWorkbook has no such extra and
// discards it.
func (e *Engine) RenderCompetitionWorkbook(
	f *excelize.File,
	comp *state.Competition,
	pools []helper.Pool,
	bracket *state.Bracket,
	courts []string,
	courtOfPool map[string]string,
	draw *helper.KnockoutDraw,
	kachinukiMatches []helper.KachinukiMatchDetail,
	representativeBouts []helper.KachinukiMatchDetail,
) ([][]int, []helper.Player, error) {
	namesToPrintPlayers, err := e.KnockoutNamesToPrint(comp, pools, bracket)
	if err != nil {
		return nil, nil, err
	}
	return renderWorkbook(f, workbookInput{
		comp:                comp,
		pools:               pools,
		bracket:             bracket,
		courts:              courts,
		courtOfPool:         courtOfPool,
		draw:                draw,
		kachinukiMatches:    kachinukiMatches,
		representativeBouts: representativeBouts,
		roster:              namesToPrintPlayers,
	})
}

// workbookInput is what renderWorkbook renders: RenderCompetitionWorkbook's
// parameters, plus the knockout-only roster it derives (roster, its
// namesToPrintPlayers) and the blank layout's mode.
//
// blank marks the layout of a competition with no draw (blankLayoutXlsx): its
// draw is built in memory over empty places, so there is no stored bracket to
// say whether a 3rd-place match is played (the draw's own rule,
// helper.NeedsBronzeBlock, decides it over the rounds step 4 printed), no
// stored match for a Kachinuki Detail section (each match steps 3 and 4
// printed gets an empty one, helper.BlankKachinukiSections), and nobody to
// print on a Names to Print sheet (there is none).
type workbookInput struct {
	comp                *state.Competition
	pools               []helper.Pool
	bracket             *state.Bracket
	courts              []string
	courtOfPool         map[string]string
	draw                *helper.KnockoutDraw
	kachinukiMatches    []helper.KachinukiMatchDetail
	representativeBouts []helper.KachinukiMatchDetail
	roster              []helper.Player
	blank               bool
}

// renderWorkbook is RenderCompetitionWorkbook's body, the one sheet pipeline
// both exports and the blank layout run.
func renderWorkbook(f *excelize.File, in workbookInput) ([][]int, []helper.Player, error) {
	comp, pools, bracket, courts, courtOfPool, draw := in.comp, in.pools, in.bracket, in.courts, in.courtOfPool, in.draw
	kachinukiMatches, namesToPrintPlayers := in.kachinukiMatches, in.roster
	if fitsKnockout(comp) {
		// A pool with no one shiaijo of its own prints where it was drawn.
		drawn := helper.FillBracketCourtNames(pools, comp.PoolSize, courts)
		maps.Copy(drawn, courtOfPool)
		courtOfPool = drawn
	}

	// 1. Data sheet (Player Name, Dojo, Display Name). AddDataToSheetForExport
	//    is the ONE writer of this sheet: it picks AddPlayerDataToSheet over
	//    the numbered roster when namesToPrintPlayers is non-empty (the
	//    knockout-only shape with no pools.csv), else AddPoolDataToSheet as
	//    before. AddPoolDataToSheet is never ALSO called in the
	//    namesToPrintPlayers branch, which is what used to make "Data added
	//    to spreadsheet" print twice for that one shape (see the doc comment
	//    above).
	poolCoords, playerCoords := helper.AddDataToSheetForExport(f, pools, namesToPrintPlayers, comp.EffectiveWithZekkenName(), comp.Name)

	// 2. Pool Draw sheet (reactive formula references to data sheet).
	if err := helper.AddPoolsToSheet(f, pools, poolCoords, playerCoords); err != nil {
		return nil, nil, err
	}

	// 3. Pool Matches sheet. numCourts is the operator's allocation;
	//    PrintPoolMatches bands the sheet on the shiaijo count the pool phase
	//    actually runs on, clamping it itself. MatchWinnerRanksNeeded (not
	//    EffectivePoolWinners() directly): under bc-qual larger-pools, an
	//    oversized pool's crossed 2nd needs a matchWinners["<pool>-2nd"] entry
	//    too, or the Tree/Elimination sheets print it as inert literal text
	//    instead of a live link to the pool's actual result. comp.TeamBoutRows()
	//    sizes each team block here and on the Elimination Matches sheet.
	matchWinners, poolsByCourt := helper.PrintPoolMatches(
		f, pools, comp.TeamBoutRows(), comp.MatchWinnerRanksNeeded(), courts, courtOfPool,
		poolCoords, playerCoords, comp.Engi,
	)

	// hasBronze: a third-place bout exists only for a competition that cannot
	// award a JOINT third place. Kendo's knockout convention gives both beaten
	// semi-finalists an equal 3rd and plays no bronze match at all; a
	// competition that requires a single 3rd needs one instead. Before bc-3rdp
	// this was encoded as comp.Naginata alone; state.Competition.
	// RequiresSingleThirdPlace / EffectiveTwoThirdPlaces is now the ONE named
	// predicate for "can this competition award a joint third?", answering it
	// for every format (Naginata is one input among several it resolves, not
	// the whole rule).
	//
	// bracket.ThirdPlaceMatch is only ever written when comp.
	// RequiresSingleThirdPlace() was true at generation time (buildBracketFromDraw,
	// gated on helper.NeedsBronzeBlock -- see bracket.go), and TwoThirdPlaces/
	// Naginata are both locked once the competition starts (PUT
	// /api/competitions/:id rejects a change while started; a bracket only
	// exists once started). So a non-nil ThirdPlaceMatch here always implies
	// RequiresSingleThirdPlace() was true at draw time, and testing it directly
	// is equivalent to (comp.RequiresSingleThirdPlace() || isPureKnockout(comp,
	// pools)) && bracket != nil && bracket.ThirdPlaceMatch != nil, the
	// formula the stored-draw export used pre-extraction -- the extra
	// disjunct was redundant against the writer (mp-yuy8 criterion 5). This
	// is also exactly the condition the results export already used
	// unconditionally for its includeBronze flag below, so using it here
	// keeps both callers' PrintEliminationWithBronze call identical to what
	// each already computed.
	hasBronze := bracket != nil && bracket.ThirdPlaceMatch != nil
	// The rounds step 4 prints, for the blank layout's Kachinuki Detail
	// sections; nil for a competition with no knockout.
	var eliminationMatchRounds [][]*helper.Node

	// 4. Knockout: Tree pages + Elimination Matches, in the one mandatory
	//    order RenderKnockoutPages enforces, for a competition with a
	//    knockout phase and a derivable draw. Band each bout by the shiaijo it
	//    is CURRENTLY on, read off the stored bracket, falling back to the
	//    draw's regions where there is none -- the operator reassigns
	//    matches between courts while the competition runs, and these sheets
	//    are what their shiaijo runs off.
	if draw != nil && comp.IsKnockoutEnabled() {
		plan := LiveCourtPlan(draw, courts, bracket)
		rounds, _, err := helper.RenderKnockoutPages(f, plan, false, pools, poolCoords, playerCoords, matchWinners)
		if err != nil {
			return nil, nil, fmt.Errorf("render workbook: %w", err)
		}
		eliminationMatchRounds = rounds
		if in.blank {
			// No stored bracket: the 3rd-place match follows the rule the draw
			// applies when it stores one (buildBracketFromDraw), over the
			// rounds this draw prints.
			hasBronze = helper.NeedsBronzeBlock(comp.RequiresSingleThirdPlace(), len(eliminationMatchRounds))
		}
		// A knockout-only draw's first-round entrants are competitors, not pool
		// places: point each at its name on the data sheet, as the CLI knockout
		// does, or it prints as a broken ''! reference. Added after the Tree
		// pages, which print those leaves as plain names.
		if len(namesToPrintPlayers) > 0 {
			maps.Copy(matchWinners, helper.ConvertPlayersToWinners(namesToPrintPlayers, false, playerCoords))
		}
		helper.PrintEliminationWithBronze(f, matchWinners, eliminationMatchRounds, comp.TeamBoutRows(),
			plan, comp.Engi, hasBronze)
	} else if comp.IsKnockoutEnabled() && bracketHasKnockoutContent(bracket) {
		// The stored bracket already carries knockout content -- a
		// third-place bout, or at least one round-1-or-later match -- but
		// this call's draw came back empty: the bracket and the
		// competition's current settings disagree. Reachable through a real
		// write path, not just a hand-edited bracket.json -- comp.
		// ExtraQualifiers carries no `started` guard in PUT
		// /api/competitions/:id (unlike its Naginata/Engi/Format/Kind/
		// TeamMatchType siblings, which all reject a change once the
		// competition has started), so an operator can flip it after the
		// bracket was already built. EliminationDraw re-derives the draw
		// from the CURRENT pools and comp.ExtraQualifiers at export time
		// (its own doc comment: "equals the persisted bracket only while
		// [pools, poolWinners, courts] are unchanged since the draw"), and
		// buildPoolFedDraw has no fill-bracket draw for some pools, which
		// degrades to nil here -- at which point
		// EliminationDraw returns nil even though the bracket's matches are
		// still on disk from the original draw. The bronze-only shape
		// (mp-yuy8 phase 3) was the first instance found; a stored bracket
		// with real Rounds content and no bronze block falls through the
		// same gap for the identical reason, so both are refused by the one
		// predicate rather than the narrower bronze-only test.
		//
		// Rendering here would produce an Elimination Matches sheet with
		// only whatever fragment of the stored bracket happens to survive
		// (or, for the bronze-only shape, nothing at all but a lone 3rd-
		// place block) -- a silently-partial workbook the operator has no
		// way to tell is partial. Refuse instead: the operator must discard
		// and regenerate the draw, or restore the settings the bracket was
		// built with.
		//
		// comp.IsKnockoutEnabled() is required here, and is a NARROWER gate
		// than "this competition has a knockout": it excludes league and
		// swiss, which never have a bracket to mismatch in the first place.
		//
		// Format == "" is IN scope here, not an exclusion: IsKnockoutEnabled
		// and isPureKnockout (knockout_skeleton.go) both go through
		// state.Competition.EffectiveFormat(), which reads an unset Format as
		// standalone knockout -- matching runDrawPipeline's generation switch,
		// whose `default:` case has always built a real bracket via
		// generateKnockout for "" exactly as it does for the literal
		// "knockout" value. Before EffectiveFormat existed, both predicates
		// compared Format literally and were blind to "", so a stored bracket
		// with real Rounds content but no re-derivable draw for an
		// empty-Format competition fell through this guard unrefused and step
		// 4 rendered nothing -- an empty Elimination Matches sheet with no
		// error. EffectiveFormat is why that shape is now caught here instead.
		return nil, nil, ErrBracketDrawMismatch
	}
	// 5. The bare "Tree" sheet is a layout scaffold, never output. Delete it
	//    whether it was copied into pages above or left unused (a format with
	//    no knockout), so no blank tree page ever reaches the workbook or the
	//    printed booklet.
	if err := f.DeleteSheet(helper.SheetTree); err != nil {
		return nil, nil, fmt.Errorf("render workbook: delete tree template sheet: %w", err)
	}
	// A knockout-only competition has no pool phase, so steps 2 and 3 left
	// the Pool Draw and Pool Matches sheets empty. Delete them, as /create's
	// knockout workbook does (cmd/create-knockout.go), so neither export
	// carries two blank sheets. The results overlays write to Pool Matches
	// only for a competition with pools.
	if isPureKnockout(comp, pools) {
		for _, sheet := range []string{helper.SheetPoolDraw, helper.SheetPoolMatches} {
			if err := f.DeleteSheet(sheet); err != nil {
				return nil, nil, fmt.Errorf("render workbook: delete empty %s sheet: %w", sheet, err)
			}
		}
	}

	// 6. Names to Print sheet, one per shiaijo. Clamps the allocation to the
	//    pool phase's own shiaijo count internally, as step 3 does. Same
	//    namesToPrintPlayers branch as step 1: a knockout-only export routes
	//    through CreateNamesToPrint over the numbered roster instead of
	//    CreateNamesWithPoolToPrint's empty-pools no-op (which used to leave
	//    this sheet missing entirely, see bc-pnum A8). Each sheet opens with
	//    one page of tags printing the competition's name; the tags add no
	//    sheet, so a shiaijo with nobody listed (one that runs only knockout
	//    bouts) has none. The blank layout names nobody, so it prints no such
	//    sheet and only drops the template one.
	if in.blank {
		if err := f.DeleteSheet(helper.SheetNamesToPrint); err != nil {
			return nil, nil, fmt.Errorf("render workbook: delete %s sheet: %w", helper.SheetNamesToPrint, err)
		}
	} else if len(namesToPrintPlayers) > 0 {
		helper.CreateNamesToPrint(f, namesToPrintPlayers, comp.EffectiveWithZekkenName(), courts, playerCoords, comp.EffectiveNumberPrefix(), comp.Name)
	} else {
		helper.CreateNamesWithPoolToPrint(f, pools, comp.EffectiveWithZekkenName(), courts, courtOfPool, playerCoords, comp.EffectiveNumberPrefix(), comp.Name)
	}

	// 7. Kachinuki Detail sheet (T195-T203, CHK037) and Representative Bouts
	//    sheet. Opt-in: the first is only emitted when the competition runs
	//    the kachinuki team-match format and its draw has matches, or for the
	//    blank layout an empty section for every match steps 3 and 4 printed
	//    (the same matches, so the two sheets have one source); the second
	//    only when a fixed-order team competition's draw holds a
	//    representative bout. Each renderer is a no-op for empty input, so
	//    this is safe for every other competition.
	if in.blank && comp.IsKachinuki() {
		kachinukiMatches = helper.BlankKachinukiSections(pools, eliminationMatchRounds, hasBronze, comp.TeamBoutRows())
	}
	if err := helper.WriteKachinukiDetailSheet(f, kachinukiMatches); err != nil {
		return nil, nil, err
	}
	if err := helper.WriteRepresentativeBoutsSheet(f, in.representativeBouts); err != nil {
		return nil, nil, err
	}

	// namesToPrintPlayers is returned as a second value so callers that also
	// need it for their own extras (ExportCompetitionXlsx's Tags sheet)
	// derive it once here rather than calling KnockoutNamesToPrint a second
	// time over the same comp/pools/bracket. export.BuildResultsWorkbook has
	// no such extra and ignores it.
	return poolsByCourt, namesToPrintPlayers, nil
}

// bracketHasKnockoutContent reports whether bracket carries knockout content
// that RenderCompetitionWorkbook's step 4 would need to show: a third-place
// bout, or at least one match in any round. It is the guard for
// ErrBracketDrawMismatch above -- widened from an earlier version that only
// checked ThirdPlaceMatch (the bronze-only shape, mp-yuy8 phase 3) and so
// missed an identical defect one step over: a stored bracket with non-empty
// Rounds but no third-place match, whose draw also cannot be re-derived at
// export time, used to fall through and render an Elimination Matches sheet
// with NO content at all -- a silently-partial workbook, no bronze involved.
//
// A nil bracket, or one with Rounds == [][]BracketMatch{} (parseBracketFile's
// never-nil result for a missing bracket.json, state/bracket.go), correctly
// reads as no content: a competition mid-pools with nothing drawn yet must
// still export past step 4. A Rounds slice whose inner slices are all empty
// reads the same way, for the same reason -- an empty round carries no match
// this sheet would need to show either.
func bracketHasKnockoutContent(bracket *state.Bracket) bool {
	if bracket == nil {
		return false
	}
	if bracket.ThirdPlaceMatch != nil {
		return true
	}
	for _, round := range bracket.Rounds {
		if len(round) > 0 {
			return true
		}
	}
	return false
}

// AttachPoolMatches rebuilds each pool's Matches from the stored pool results,
// the ONE source both workbook exports draw the Pool Matches grid from.
// pools.csv (Store.LoadPools) records pool membership only, so the grid must
// never rely on a Matches slice an earlier call happened to leave in the
// store's cache: that one is gone after a restart, which would leave the
// sheet without a single match block. Any Matches already on pools is replaced.
//
// Because an unresolvable match is SKIPPED (see below), pool.Matches can be
// non-contiguous relative to the stored "<Pool>-<suffix>" IDs, so this returns
// poolOrdinals: poolName -> the original numeric suffix of each KEPT match, in
// grid order. The results overlays use poolOrdinals[pool][i] to rebuild the
// result ID for grid row i, rather than assuming row i == suffix i. Tiebreak/
// daihyosen results (non-numeric suffix, e.g. "Pool A-DH-0") are skipped.
//
// Each side is resolved to its pool Player by the authoritative SideAID/SideBID
// UUID ONLY (operator ruling bc-pnum): a pool-matches.csv row and a pools.csv
// Player both carry an id field, so there is no name fallback. A row with no
// id for a side, or an id this pool's own roster does not carry, resolves to
// no Player at all and the match is skipped below.
func AttachPoolMatches(pools []helper.Pool, matchResults []state.MatchResult) map[string][]int {
	poolOrdinals := make(map[string][]int, len(pools))
	for pi := range pools {
		p := &pools[pi]
		prefix := p.PoolName + "-"

		type idxRes struct {
			idx int
			mr  state.MatchResult
		}
		var mine []idxRes
		for _, mr := range matchResults {
			if !strings.HasPrefix(mr.ID, prefix) {
				continue
			}
			n, err := strconv.Atoi(mr.ID[len(prefix):])
			if err != nil {
				continue // tiebreak/daihyosen or malformed suffix
			}
			mine = append(mine, idxRes{n, mr})
		}
		sort.Slice(mine, func(i, j int) bool { return mine[i].idx < mine[j].idx })

		byID := make(map[string]*helper.Player, len(p.Players))
		for i := range p.Players {
			pl := &p.Players[i]
			if pl.ID != "" {
				byID[pl.ID] = pl
			}
		}
		// ID-only (operator ruling bc-pnum): the side UUID (SideAID/SideBID
		// from pool-matches.csv) is the only resolution path. Names are not
		// unique within a competition (same name, different dojo is
		// allowed), so a name-only lookup could attach the wrong Player and
		// mislabel the grid; an empty or foreign id simply resolves to nil.
		resolve := func(id string) *helper.Player {
			if id == "" {
				return nil
			}
			return byID[id]
		}

		p.Matches = make([]helper.Match, 0, len(mine))
		ords := make([]int, 0, len(mine))
		for _, ir := range mine {
			sideA := resolve(ir.mr.SideAID)
			sideB := resolve(ir.mr.SideBID)
			// A side that resolves to no pool member (e.g. a participant removed
			// after the match was recorded, or partially-written state) would be a
			// nil *Player, which PrintPoolMatches dereferences unconditionally and
			// panics on. Skip the unresolvable match: the skeleton row is simply left
			// without an overlaid score, consistent with the frozen-snapshot semantics.
			// The skip is why we track the original ordinal separately below.
			if sideA == nil || sideB == nil {
				continue
			}
			p.Matches = append(p.Matches, helper.Match{SideA: sideA, SideB: sideB})
			ords = append(ords, ir.idx)
		}
		poolOrdinals[p.PoolName] = ords
	}
	return poolOrdinals
}
