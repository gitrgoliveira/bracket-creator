package engine

import (
	"fmt"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// winnerOfFormat / winnerOfPlaceholder are the ONE producer of the
// generation-time "not yet decided" slot value: depth is 1-based from the
// final (matching parseWinnerOf's contract), matchIdx is 0-based
// within that round. Before this, three independent fmt.Sprintf("Winner of
// r%d-m%d", ...) call sites (here x2, and retractPropagatedWinner in
// kachinuki.go) and one fmt.Sscanf parser (parseWinnerOf) each hard-coded the
// same literal — a wording change had to touch all four to keep
// propagateBracketWinner able to re-resolve a reopened match's downstream
// slot; missing even one would silently break re-propagation on that one
// path only (mp-gmcg review).
const winnerOfFormat = "Winner of r%d-m%d"

func winnerOfPlaceholder(depth, matchIdx int) string {
	return fmt.Sprintf(winnerOfFormat, depth, matchIdx)
}

// seededKnockoutDraw is the ONE owner of a standalone knockout's shape: the
// players in StandardSeeding order and the balanced tree over their names,
// cut into one region per shiaijo exactly as the Excel pagination cuts it
// (helper.NewKnockoutDraw, R2-R7 leave a knockout bracket alone but its
// matches still need courts). generateKnockout stores it; the blank layout
// prints it. The draw is nil when the tree is empty.
func seededKnockoutDraw(players []domain.Player, courts int) ([]domain.Player, *helper.KnockoutDraw) {
	seeded := helper.StandardSeeding(players)
	names := make([]string, len(seeded))
	for i, p := range seeded {
		names[i] = p.Name
	}
	return seeded, helper.NewKnockoutDraw(helper.CreateBalancedTree(names), courts)
}

// generateKnockout builds and saves an elimination bracket for a standalone
// (direct-elimination) knockout competition. StandardSeeding → CreateBalancedTree
// → TreeToLeafArray mirrors the Excel create-knockout path exactly (mp-5ng7);
// the unbalanced tree's structural byes are embedded as "" slots in the pow2
// array. (A mixed competition's pool-fed knockout is NOT built here, it is the
// preview bracket from generatePoolPreviewBracket, filled in by
// ResolveQualifiedPools as each pool finishes.)
func (e *Engine) generateKnockout(comp *state.Competition, players []domain.Player, seeds []domain.SeedAssignment, courtFloor map[string]time.Time) error {
	// helper.Player is a type alias for domain.Player (NFR-007); the
	// Excel-coupled helpers accept domain values directly.
	if len(seeds) > 0 {
		if err := helper.ApplySeeds(players, seeds); err != nil {
			return fmt.Errorf("applying seeds: %w", err)
		}
	}

	// No AssignPlayerNumbers call here (bc-pnum review, F11): traced end to
	// end and confirmed dead. Only p.Name is read below to build the tree's
	// leaves; buildBracketFromDraw works entirely off those leaf STRINGS
	// (helper.CreateBalancedTree(names), SlotArray, ...), never off the
	// players slice or its Number field, and the bracket it saves stores
	// competitor NAMES on each side (state.BracketMatch.SideA/SideB), not a
	// Number. Because players is a slice parameter, mutating players[i].Number
	// here would also alias back into the caller's own slice (runDrawPipeline
	// in competition.go), but that caller never reads it again either -- the
	// generation-relevant re-validation after this call checks comp fields
	// only. A knockout-only competitor's Number is composed at READ time by
	// engine.NumberKnockoutParticipants (bc-pnum ruling 2), from the
	// DrawOrder stamped below, so nothing here needs to write Number.
	seededPlayers, draw := seededKnockoutDraw(players, len(comp.Courts))
	drawOrder := make([]string, len(seededPlayers))
	for i, p := range seededPlayers {
		drawOrder[i] = p.ID
	}
	// drawOrder is StandardSeeding's own placement, participant ids in
	// bracket-position order top to bottom (bc-pnum ruling 2): "a number
	// belongs to a position in the draw". Passed straight into
	// buildBracketFromDraw, which stamps it onto bracket.DrawOrder AND uses
	// it to stamp round-0 SideAID/SideBID (bc-brid) before its own
	// bye-propagation pass runs, so a walkover's WinnerID cascades too. This
	// is the ONE place that produces it -- a mixed (Pools + Knockout)
	// bracket never carries it, its competitors are numbered pool by pool
	// instead, and generatePoolPreviewBracket passes nil for exactly that
	// reason.
	bracket, err := e.buildBracketFromDraw(comp, draw, drawOrder, nil, courtFloor)
	if err != nil {
		return err
	}

	// By name first, which says who is missing, then with the id, which tells
	// namesakes apart.
	for _, nameOf := range []func(seat) string{
		func(s seat) string { return s.name },
		func(s seat) string { return s.name + " (" + s.id + ")" },
	} {
		due := make([]string, len(players))
		for i, p := range players {
			due[i] = nameOf(seat{p.Name, p.ID})
		}
		if err := checkEveryoneSeated(comp.ID, bracket, due, nameOf); err != nil {
			return err
		}
	}
	return e.store.SaveBracket(comp.ID, bracket)
}

// generatePoolPreviewBracket builds the in-place knockout bracket for a mixed
// (Pools + Knockout) competition at draw time. Its leaves start as pool-origin
// placeholders ("Pool A-1st", "Pool B-2nd", …) produced by the court-first draw
// (helper.BuildKnockoutDraw), the same labels the Excel Tree sheet uses, and the bracket is
// scheduled here so knockout matches have court/time slots from the start. As
// each pool finishes, ResolveQualifiedPools replaces that pool's placeholders
// with the real finishers IN PLACE (no separate knockout competition, no manual
// start step); a knockout match becomes scoreable once both its sides resolve.
// The Preview flag is set here and cleared by ResolveQualifiedPools on the first
// seeding; scoring playability is per-match (bracketMatchPlayable), not gated on
// this flag.
//
// No-ops (returns nil without writing bracket.json) when there are no pools
// (nothing to seed a tree from).
// PoolWinners <= 0 is coerced to 2 (matching the same default in
// ResolveQualifiedPools) rather than treated as "skip", a mixed source with the
// field unset still has a knockout to preview, and matching the resolver default
// ensures the preview shape equals the live knockout bracket.
//
// bc-qual LP-3c: this is the "generate-draw" boundary (runDrawPipeline ->
// generatePools -> generatePoolPreviewBracket) that actually PERSISTS
// bracket.json, so it is where a fill-bracket draw that cannot be built must
// become a clean, operator-facing error rather than silently writing no
// bracket at all (a mixed competition would otherwise reach CompStatusPools
// with pools.csv on disk and no knockout to score into), and where a bracket
// that does not hold every qualifier once is refused. Draw building goes
// through buildPoolFedDraw (knockout_skeleton.go), shared with the export
// path's poolDraw, so both agree on which builder a given competition uses.
//
// poolMatches is the saved pool phase (the draw passes what generatePools
// saved, a rebuild what is on disk): each court's knockout is timed after that
// court's last pool bout (bc-kosc). h is where the pools are read and the
// bracket saved: the store, or the transaction of RebuildKnockout.
func (e *Engine) generatePoolPreviewBracket(h state.StoreTx, comp *state.Competition, poolMatches []state.MatchResult, courtFloor map[string]time.Time) error {
	pools, err := h.LoadPools(comp.ID)
	if err != nil {
		return fmt.Errorf("loading pools for preview bracket: %w", err)
	}
	if len(pools) == 0 {
		return nil
	}

	// Mirror the Excel create-pools path exactly: the SAME court-first draw
	// builds both, so the preview bracket has the same topology, the same
	// region-to-shiaijo mapping and the same byes as the printed Excel bracket
	// (mp-5ng7). Flattening to a pow2 leaf array is TreeToLeafArray's job, done
	// inside buildBracketFromDraw, and re-pads the regions' structural byes as
	// "" slots.
	draw, sends, err := buildPoolFedDraw(comp, pools, len(comp.Courts))
	if err != nil {
		// NEVER fall back to the uniform builder here (bc-qual LP-3a review item
		// (b)): that would seat the wrong number of qualifiers per pool without
		// telling anyone. The reason is one the organiser can act on.
		return validationErrorf("competition %s: the %s qualifier draw could not be built for %d pools across %d court(s): %s", comp.ID, comp.ExtraQualifiers, len(pools), len(comp.Courts), err)
	}

	// nil drawOrder: a pool-fed bracket's leaves are pool-origin placeholders,
	// never resolved competitors at draw time, so there is nothing to stamp
	// (see buildBracketFromDraw's own doc comment). ResolveQualifiedPools
	// stamps ids as each placeholder resolves to a real pool finisher.
	bracket, err := e.buildBracketFromDraw(comp, draw, nil, poolMatches, courtFloor)
	if err != nil {
		return err
	}
	bracket.Preview = true

	due := helper.QualifierLabels(pools, sends)
	if err := checkEveryoneSeated(comp.ID, bracket, due, func(s seat) string { return s.name }); err != nil {
		return err
	}
	return h.SaveBracket(comp.ID, bracket)
}

// seat is one competitor's place in a bracket: their name, or the pool place
// that stands for them until the pool is decided, and their participant id.
type seat struct{ name, id string }

// sidesOf reads the two sides of a bracket match: as it stands now
// (currentSides) or as it was drawn (drawnSides).
type sidesOf func(m *state.BracketMatch) [2]seat

func currentSides(m *state.BracketMatch) [2]seat {
	return [2]seat{{m.SideA, m.SideAID}, {m.SideB, m.SideBID}}
}

func drawnSides(m *state.BracketMatch) [2]seat {
	return [2]seat{{name: m.PlaceholderA}, {name: m.PlaceholderB}}
}

// firstBouts lists who a bracket holds, each from the first bout they fight: a
// side with nobody opposite moves on to the next round and is counted there, so
// a competitor whose free round led nowhere is not listed. Once results are in,
// currentSides lists a winner again in each round they reached.
func firstBouts(b *state.Bracket, sides sidesOf) []seat {
	var seats []seat
	for ri := range b.Rounds {
		for mi := range b.Rounds[ri] {
			both := sides(&b.Rounds[ri][mi])
			if both[0].name == "" || both[1].name == "" {
				continue
			}
			for _, s := range both {
				if !helper.IsWinnerOfPlaceholder(s.name) {
					seats = append(seats, s)
				}
			}
		}
	}
	return seats
}

// checkEveryoneSeated refuses a bracket about to be saved that does not hold
// everyone due, each once (helper.CheckEveryoneSeated). No input causes it, but
// it is a ValidationError so that the organiser reads who is missing.
func checkEveryoneSeated(compID string, b *state.Bracket, due []string, nameOf func(seat) string) error {
	if len(due) < 2 {
		return nil // nobody to fight, so a bracket with no bout is right
	}
	var seated []string
	for _, s := range firstBouts(b, currentSides) {
		seated = append(seated, nameOf(s))
	}
	if err := helper.CheckEveryoneSeated(due, seated); err != nil {
		return wrapValidationErrorf(err, "competition %s: the draw was not saved because %s", compID, err)
	}
	return nil
}

// buildBracketFromDraw builds a balanced single-elimination bracket from a
// built draw. Labels may be resolved player names (live knockout) or
// pool-origin placeholders (preview bracket); the tree shape, court
// assignment, bye resolution and scheduling are identical either way. The
// caller persists the result (and sets Preview when appropriate).
//
// It takes the DRAW rather than a leaf array plus a span slice because the two
// are one object's two faces and are only correct together: the leaves are
// helper.TreeToLeafArray(draw.Root) (which mirrors the Excel bracket topology)
// and the spans are draw.RegionSpans(). Passing them separately admitted
// leaves from one tree with spans from another, which nothing detects -- the
// bracket would carry correct sides and wrong courts, and helper.CourtForLeafSlot
// never errors because it always returns a real court.
//
// The spans are what make each match's COURT exact: a region is a contiguous,
// aligned span of the pow2 leaf array (R3), so a match's court is the region
// containing its first-round slot. The court used to be derived by dividing the
// round-1 slot count by the court count, which is only right when every court
// holds the same number of pools, and which silently clamped every overflow
// slot onto the last court. A draw with no regions falls back to court 0.
//
// drawOrder is the participant-id twin of the leaves this draw was built
// from, in the SAME order (bc-brid): generateKnockout passes StandardSeeding's
// own id ordering so round-0 SideAID/SideBID (and a walkover's WinnerID) can
// be stamped from it (see state.Bracket.StampRoundZeroSideIDsFromDrawOrder);
// generatePoolPreviewBracket passes nil, since a pool-fed bracket's leaves are
// unresolved pool placeholders, not competitors, at draw time.
//
// poolMatches is the competition's stored pool phase (bc-kosc): when non-nil,
// each court's knockout slots start after that court's last pool slot
// (poolPhaseEndByCourt), the same pools-then-knockout sequencing the estimator
// uses. generateKnockout passes nil, so a knockout-only competition keeps the
// day start.
//
// courtFloor is the earliest start per court that the other competitions
// sharing a court on the same day leave; nil means no floor. The quarantine
// rebuild passes nil, so a repair never moves times against competitions
// drawn later.
func (e *Engine) buildBracketFromDraw(comp *state.Competition, draw *helper.KnockoutDraw, drawOrder []string, poolMatches []state.MatchResult, courtFloor map[string]time.Time) (*state.Bracket, error) {
	if draw == nil || draw.Root == nil {
		return nil, fmt.Errorf("buildBracketFromDraw: no draw to build from")
	}
	// SlotArray, not TreeToLeafArray: the pow2 bracket must hold every bout at
	// the slots the draw tree gives it. The flat array tail-pads a vacancy
	// block's bye pair into adjacency ([H10,C6,"",""] for the true
	// [H10,"",C6,""]), which would store H10 v C6 in the first pow2 row
	// although the sheet prints it in round 2, so the stored rows would not be
	// the draw tree's. Region widths are identical under both readings, so the
	// spans and every court derivation are unaffected.
	leaves := helper.SlotArray(draw.Root)
	regionSpans := draw.RegionSpans()

	// NextPow2 ensures we have a balanced tree with enough slots
	pow2 := helper.NextPow2(len(leaves))
	leafValues := make([]string, pow2)
	for i := range pow2 {
		if i < len(leaves) {
			leafValues[i] = leaves[i]
		} else {
			leafValues[i] = "" // Bye
		}
	}

	tree := helper.CreateBalancedTree(leafValues)
	maxDepth := helper.CalculateDepth(tree)

	var rounds [][]state.BracketMatch
	// Round 1 is the first level of matches (just above leaves)
	// Depth starts at 1 (root). Leaves are at maxDepth.
	// We want rounds from maxDepth-1 down to 1.
	for d := maxDepth - 1; d >= 1; d-- {
		rIdx := (maxDepth - 1) - d // 0 = first round, increases toward final
		nodes := helper.TraverseRounds(tree, 1, d)
		var roundMatches []state.BracketMatch
		for i, n := range nodes {
			sideA := ""
			if n.Left != nil {
				if n.Left.LeafNode {
					sideA = n.Left.LeafVal
				} else {
					// Placeholder for winner of previous round match
					sideA = winnerOfPlaceholder(d+1, i*2)
				}
			}
			sideB := ""
			if n.Right != nil {
				if n.Right.LeafNode {
					sideB = n.Right.LeafVal
				} else {
					sideB = winnerOfPlaceholder(d+1, i*2+1)
				}
			}

			// If both sides are empty (byes), we might still want to show the match
			// but marked as completed/skipped.

			// Derive the court from the leaf slots this match covers. A match
			// inside one region takes that region's court; the half-finals and
			// the final take the centre-most court they span, which is where a
			// hall runs its closing bouts. helper.CourtForSpan owns both rules
			// and the Excel side asks it the same question (NodeCourts), so the
			// operator's screen and the printed handout cannot disagree.
			courtIdx := helper.CourtForSpan(regionSpans, state.BracketMatchLeafSlot(rIdx, i), 1<<(rIdx+1))
			court := ""
			if len(comp.Courts) > 0 {
				if courtIdx >= len(comp.Courts) {
					courtIdx = len(comp.Courts) - 1
				}
				court = comp.Courts[courtIdx]
			}

			match := state.BracketMatch{
				ID:     fmt.Sprintf("m-r%d-%d", maxDepth-d, i),
				SideA:  sideA,
				SideB:  sideB,
				Status: state.MatchStatusScheduled,
				Court:  court,
				// ScheduledAt is populated below by
				// assignBracketMatchSlots, uniform start times
				// were retired in T150.
			}

			// Auto-resolve byes
			if sideA == "" && sideB != "" {
				match.Winner = sideB
				match.Status = state.MatchStatusCompleted
			} else if sideA != "" && sideB == "" {
				match.Winner = sideA
				match.Status = state.MatchStatusCompleted
			} else if sideA == "" && sideB == "" {
				match.Status = state.MatchStatusCompleted
			}

			roundMatches = append(roundMatches, match)
		}
		rounds = append(rounds, roundMatches)
	}

	bracket := &state.Bracket{
		Rounds:    rounds,
		DrawOrder: drawOrder,
	}
	// Stamp round-0 SideAID/SideBID (and a resolved bye's WinnerID) from
	// DrawOrder BEFORE the propagation pass below runs, so a walkover's
	// winner id cascades into later rounds along with its name (bc-brid).
	// No-op when drawOrder is nil (the pool-fed preview bracket).
	bracket.StampRoundZeroSideIDsFromDrawOrder()

	// Post-process: Propagate auto-resolved winners across all rounds
	for rIdx := 0; rIdx < len(bracket.Rounds)-1; rIdx++ {
		for mIdx := 0; mIdx < len(bracket.Rounds[rIdx]); mIdx++ {
			m := &bracket.Rounds[rIdx][mIdx]
			if m.Status == state.MatchStatusCompleted {
				e.propagateBracketWinner(bracket, rIdx, mIdx)
			}
		}
	}

	// Latent byes: when TreeToLeafArray clusters structural byes
	// (e.g. 5 players → ["A","B","","","C","","D","E"]), a "" vs ""
	// dead match propagates "" into a round where the other feeder is
	// a real "Winner of…" placeholder. That match will auto-resolve at
	// runtime but at generation time it looks Scheduled. Mark it
	// Completed so the real-match count stays N-1.
	for rIdx := range bracket.Rounds {
		for mIdx := range bracket.Rounds[rIdx] {
			m := &bracket.Rounds[rIdx][mIdx]
			if m.Status != state.MatchStatusScheduled {
				continue
			}
			aEmpty := m.SideA == ""
			bEmpty := m.SideB == ""
			aPlaceholder := helper.IsWinnerOfPlaceholder(m.SideA)
			bPlaceholder := helper.IsWinnerOfPlaceholder(m.SideB)
			if (aEmpty && bPlaceholder) || (bEmpty && aPlaceholder) {
				m.Status = state.MatchStatusCompleted
			}
		}
	}

	// Tournament load failures abort the start so the operator notices the
	// missing schedule data rather than silently shipping a uniform-start
	// bracket (the slots are assigned below, once the matches are numbered).
	tournament, err := e.store.LoadTournament()
	if err != nil {
		return nil, err
	}

	// Display metadata (mp-7f2w): label each match with its effective round and
	// real feeders so the viewer renders the same effective-round columns as the
	// Excel Tree sheet (structural byes skip a column). Computed once here, while
	// the "Winner of rX-mY" placeholders are still intact, it must NOT be
	// recomputed after results resolve those placeholders into player names.
	computeBracketDisplayMetadata(bracket)

	// Rounds and match numbers (AC8), from the Feeders just stamped: each real
	// bout's round is its distance from the final, the column the workbook
	// prints it in, and the numbers follow helper.AssignMatchNumbers' walk
	// (Hidden or both-sides-empty here = the Excel nil-node skip). The ONE
	// body lives on state.Bracket so the load-time restamp
	// (RestampRoundsFromFeeders) runs it too, and so a stored bracket and a
	// fresh one cannot be stamped by different rules. It reads the Feeders and
	// Hidden stamped above, never the sides' contents beyond whether both are
	// empty (state.BracketMatch.numbered says why that does not change after
	// the draw in any supported flow), so it walks a bracket in play exactly
	// as it walked this one. A
	// refusal here means the draw built a bracket its own feeders cannot
	// describe: an internal fault, never an operator's.
	if err := bracket.StampRoundsFromFeeders(); err != nil {
		return nil, fmt.Errorf("buildBracketFromDraw: stamping rounds and match numbers: %w", err)
	}

	// Per-court slot assignment (T150) + ceremony-block skipping (T151), in
	// match-number order, so it runs after the numbering above. See pools.go
	// for the same wiring. Scheduled in number order, so the load-time repair
	// of the old storage-order scheduling owes it nothing (TimesSettled).
	// A pools + knockout draw starts each court's knockout after that court's
	// last pool bout (bc-kosc) and any court floor; knockout-only (nil poolMatches)
	// gets the floor alone.
	assignBracketMatchSlots(bracket.Rounds, comp, tournament, knockoutCourtStart(poolMatches, comp, tournament, courtFloor))
	bracket.TimesSettled = true

	// Bronze (3rd-place) knockout: only when this competition's format
	// requires a single 3rd place (comp.RequiresSingleThirdPlace, the
	// generalised per-format rule -- see its and EffectiveTwoThirdPlaces's
	// doc comments, bc-3rdp), and only when a real semifinal round exists
	// (len(Rounds) >= 2; a 2-player bracket has a single round and no
	// semifinal, so no bronze). Modelled
	// as a sibling field rather than a row in Rounds to preserve the
	// power-of-two advancement geometry (see state.Bracket.ThirdPlaceMatch).
	// Sides start empty and are filled from the two semifinal losers by
	// propagateBracketWinner. DisplayRound -1 is a sentinel telling
	// renderers to label this "3rd Place".
	if helper.NeedsBronzeBlock(comp.RequiresSingleThirdPlace(), len(bracket.Rounds)) {
		// Default the bronze to the FINAL's court: the final and the 3rd-place
		// knockout are conventionally run on the same shiaijo, so the bronze
		// shows up in that court's queue out of the box. The final is the sole
		// match in the last round. Operators can still reassign it via
		// UpdateMatchCourt like any other bracket match.
		finalCourt := ""
		if last := bracket.Rounds[len(bracket.Rounds)-1]; len(last) > 0 {
			finalCourt = last[0].Court
		}
		bracket.ThirdPlaceMatch = &state.BracketMatch{
			ID:           state.BronzeMatchID,
			Status:       state.MatchStatusScheduled,
			DisplayRound: -1,
			Court:        bronzeDefaultCourt(finalCourt, comp.Courts),
		}
		// Give the bronze a real time slot just before the final on its court:
		// assignBracketMatchSlots above only walked Rounds, so the bronze would
		// otherwise stay blank and sort AFTER the final everywhere. Must run
		// after the bronze's court is set above.
		scheduleBronze(bracket, comp, tournament)
	}

	// Freeze the draw-time slot labels (bc-draw). Runs LAST, after byes have
	// resolved, winners have propagated and the bronze exists, so what is
	// recorded is exactly the sides this draw produced.
	recordDrawPlaceholders(bracket, leaves)

	return bracket, nil
}

// recordDrawPlaceholders copies each match's draw-time SideA/SideB/Winner into
// its PlaceholderA/B/Winner fields, so ResolveQualifiedPools can later tell which
// pool finisher owns a slot WITHOUT recomputing the draw (see the field comments
// on state.BracketMatch, and legacy_template_v1.go for why that recompute was a
// live-event hazard).
//
// Only for a pool-fed knockout: a standalone knockout bracket's leaves are real
// competitors, nothing ever "resolves" into it, and recording player names under
// a field called "placeholder" would both mislead and double the size of every
// bracket.json for no reader. Sniffing the leaves rather than taking a flag keeps
// the single-signature builder its three call sites already share; a leaf array
// either came from the pool-fed draw or it did not.
//
// It is NOT a general "original sides" snapshot: it is written once at draw and
// never updated, which is precisely what makes it a stable resolution key.
func recordDrawPlaceholders(bracket *state.Bracket, leaves []string) {
	if bracket == nil || !leavesCarryPoolPlaceholders(leaves) {
		return
	}
	stamp := func(m *state.BracketMatch) {
		m.PlaceholderA = m.SideA
		m.PlaceholderB = m.SideB
		m.PlaceholderWinner = m.Winner
	}
	for ri := range bracket.Rounds {
		for mi := range bracket.Rounds[ri] {
			stamp(&bracket.Rounds[ri][mi])
		}
	}
	if bracket.ThirdPlaceMatch != nil {
		// Empty in every current draw (the bronze is fed by semifinal losers
		// long after this runs); stamped anyway so the bronze can never become
		// the one match whose placeholder silently went missing.
		stamp(bracket.ThirdPlaceMatch)
	}
}

// leavesCarryPoolPlaceholders reports whether a leaf array is a pool-fed draw,
// i.e. holds at least one "Pool X-Nth" finalist placeholder. Byes ("") and
// resolved player names are not placeholders.
func leavesCarryPoolPlaceholders(leaves []string) bool {
	for _, l := range leaves {
		if helper.IsPoolFinalistPlaceholder(l) {
			return true
		}
	}
	return false
}

// bronzeDefaultCourt chooses the 3rd-place (bronze) match's default court. The
// bronze conventionally shares the FINAL's court, so that wins when set. If the
// final's court is unset (a court-assignment gap) but the competition has
// courts, fall back to the first court so the bronze still lands on a shiaijo
// queue and doesn't render an empty "Shiaijo" label. A genuinely court-less
// competition keeps "" — consistent with every other match; don't invent a
// court. Operators can reassign via UpdateMatchCourt.
func bronzeDefaultCourt(finalCourt string, courts []string) string {
	if finalCourt != "" {
		return finalCourt
	}
	if len(courts) > 0 {
		return courts[0]
	}
	return ""
}

// computeBracketDisplayMetadata fills Hidden / Feeders on every match (and
// clears DisplayRound, which state.Bracket.StampRoundsFromFeeders then derives
// from those Feeders) so the viewer can render effective-round columns
// identical to the Excel Tree sheet (matches grouped by depth-from-root;
// structural byes skip a column rather than appearing as empty cards). It is
// purely additive, the positional
// ID + "Winner of rX-mY" resolution scheme used by scoring/scheduling/the pool
// resolver is untouched.
//
// A match is REAL iff both sides are non-empty (a structural bye always leaves
// one side ""). Phantom matches (empty-vs-empty dead matches and one-sided latent
// byes) are marked Hidden. For each real match, Feeders holds the IDs of the two
// REAL feeder matches whose winners meet here ([A, B] order); a side fed by a
// seeded entrant / pool placeholder / bye carries "" (no connector). DisplayRound
// counts from the final (1 = Final): StampRoundsFromFeeders walks this real
// feeder graph outward from the lone real match in the last round.
//
// Must run after bye winners have been auto-resolved and propagated (so resolved
// names already sit in their feeder slots), i.e. at the end of bracket build.
func computeBracketDisplayMetadata(bracket *state.Bracket) {
	rounds := bracket.Rounds
	numRounds := len(rounds)
	if numRounds == 0 {
		return
	}

	at := func(r, m int) *state.BracketMatch {
		if r < 0 || r >= numRounds || m < 0 || m >= len(rounds[r]) {
			return nil
		}
		return &rounds[r][m]
	}
	isReal := func(m *state.BracketMatch) bool {
		return m != nil && m.SideA != "" && m.SideB != ""
	}

	// realFeederID follows a "Winner of rX-mY" side through any phantom (bye)
	// matches to the underlying REAL feeder match's ID, or "" when the side is a
	// seeded entrant / resolved name / dead end (no connector line).
	var realFeederID func(side string) string
	realFeederID = func(side string) string {
		if !helper.IsWinnerOfPlaceholder(side) {
			return "" // resolved name, pool placeholder, or empty → no feeder
		}
		r, m := parseWinnerOf(side, numRounds)
		f := at(r, m)
		if f == nil {
			return ""
		}
		if isReal(f) {
			return f.ID
		}
		// Phantom: descend through whichever side carries a competitor.
		if f.SideA != "" {
			return realFeederID(f.SideA)
		}
		if f.SideB != "" {
			return realFeederID(f.SideB)
		}
		return "" // dead match (both empty)
	}

	for r := range rounds {
		for i := range rounds[r] {
			mm := &rounds[r][i]
			// DisplayRound is cleared on every match: the real ones take
			// theirs from these Feeders (state.Bracket.StampRoundsFromFeeders),
			// the Hidden ones carry none.
			mm.DisplayRound = 0
			if isReal(mm) {
				mm.Hidden = false
				mm.Feeders = []string{realFeederID(mm.SideA), realFeederID(mm.SideB)}
			} else {
				mm.Hidden = true
				mm.Feeders = nil
			}
		}
	}
}
