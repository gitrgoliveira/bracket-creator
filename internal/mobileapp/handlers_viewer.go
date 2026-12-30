package mobileapp

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sort"
	"sync"
	"sync/atomic"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// mergePoolNumbersIntoPlayersSlice fills each player's ASSIGNED Number (e.g.
// "K1") from pools.csv, in place. participants.csv never persists Number:
// the draw assigns it and persists it only in pools.csv, so every pooled
// payload that shows a number derives it here at read time (mp-13y). A
// knockout-only (knockout) competition's number lives in the bracket's
// DrawOrder instead, merged by engine.NumberKnockoutParticipants -- see
// applyDrawNumbers below, this function's sibling for that format.
//
// Matched by id ONLY (bc-pnum ruling 2: identity is the participant id,
// never bare name or (name, dojo) -- the (name, dojo) fallback this
// function used to carry for legacy id-less rosters was removed under that
// same ruling). A pools.csv row with no id, or a roster row with no id,
// contributes no number; surfacing that gap as an operator-visible notice
// is a separate concern, not this function's job.
//
// players is explicit -- separate from comp.Players -- because the
// court-overlay caller (currentMatchPlayers) loads its OWN roster slice
// rather than mutating the competition's. No-op when comp is nil, its
// NumberPrefix is empty, or the roster/pools list is empty.
func mergePoolNumbersIntoPlayersSlice(comp *state.Competition, players []domain.Player, pools []helper.Pool) {
	if comp == nil || comp.EffectiveNumberPrefix() == "" || len(players) == 0 {
		return
	}
	byID := make(map[string]string)
	for _, pool := range pools {
		for _, pp := range pool.Players {
			if pp.Number != "" && pp.ID != "" {
				byID[pp.ID] = pp.Number
			}
		}
	}
	for i := range players {
		if players[i].Number != "" {
			continue
		}
		if n, ok := byID[players[i].ID]; ok && n != "" {
			players[i].Number = n
		}
	}
}

// applyDrawNumbers is the pure, no-I/O core of "numbers come from the draw"
// (bc-pnum ruling 2): given comp and the caller's own already-loaded pools
// and/or bracket (either or both nil when the caller has neither, or when
// engine.DrawSourceFor(comp) says the competition does not use that file),
// it fills players' Number field exactly as the draw assigned it --
// pools.csv for DrawInPools (mergePoolNumbersIntoPlayersSlice, id-only),
// the bracket's DrawOrder for DrawInBracket
// (engine.NumberKnockoutParticipants). No-op for DrawNone (no draw yet, or
// Swiss): a knockout-only competitor shows NO number before the draw,
// exactly like a pooled one (bc-pnum operator ruling) -- there is
// deliberately no participant-order or name-based fallback of any kind, and
// Swiss never assigns one at all.
func applyDrawNumbers(comp *state.Competition, players []domain.Player, pools []helper.Pool, bracket *state.Bracket) {
	if comp == nil || comp.EffectiveNumberPrefix() == "" {
		return
	}
	switch engine.DrawSourceFor(comp) {
	case engine.DrawInBracket:
		var drawOrder []string
		if bracket != nil {
			drawOrder = bracket.DrawOrder
		}
		engine.NumberKnockoutParticipants(comp, drawOrder, players)
	case engine.DrawInPools:
		mergePoolNumbersIntoPlayersSlice(comp, players, pools)
	}
}

// drawInPoolsFile reports whether comp's draw lives in pools.csv right now.
// Both public viewer payload builders gate their pools.csv read AND its
// error on this one predicate, which is what keeps a corrupt or stray
// pools.csv reported identically on the dashboard list and on the
// competition page: bytes found at that path for any other DrawSource are
// leftovers, not an operator-actionable file.
func drawInPoolsFile(comp *state.Competition) bool {
	return engine.DrawSourceFor(comp) == engine.DrawInPools
}

// numberingApplies is the ONE place that states the guard chain every
// caller of applyDrawNumbers' I/O wrapper must agree on: a nil comp or an
// empty prefix means "do nothing, no I/O, no number" (ok=false), same as a
// DrawNone competition (no draw yet, or Swiss -- see engine.DrawSourceFor).
// Otherwise ok is true and needsBracket says which file the draw actually
// needs: DrawInBracket's DrawOrder, or pools.csv for DrawInPools.
func numberingApplies(comp *state.Competition) (needsBracket, ok bool) {
	if comp == nil || comp.EffectiveNumberPrefix() == "" {
		return false, false
	}
	switch engine.DrawSourceFor(comp) {
	case engine.DrawInBracket:
		return true, true
	case engine.DrawInPools:
		return false, true
	default:
		return false, false
	}
}

// numbersFromDrawWithBracket is applyDrawNumbers' I/O-performing wrapper
// (bc-pnum ruling 2 successor to PR #416 finding 3): a caller that wants
// players' Number field filled from the draw's assignment calls this rather
// than hand-rolling the format switch, the prefix/no-draw-yet skip, and the
// read itself.
//
// bracket is the caller's own already-loaded read when it has one (nil
// otherwise, meaning "load it here only if the format needs it"):
// loadViewerCompetition (below) loads it unconditionally for the
// court-feed match check before numbering is ever computed, and
// currentMatchPlayers (handlers_display.go) holds one on its bracket-branch
// calls but not its pool-branch call. Passing bracket verbatim -- nil
// exactly when the caller's own read failed, which the caller reports
// itself -- means this never retries a failed read: retrying would both
// cost a second bracket.json read and report the identical corrupt-file
// error a second time.
//
// Only the knockout branch can skip an I/O read this way (bracket is the
// ONLY file that format ever needs for numbering); every other format still
// performs its own pools.csv read here. Skips ALL reads (pools or bracket)
// when the competition has no draw yet: pools.csv/bracket.json cannot exist
// yet for a competition that has never drawn, so the read is a
// guaranteed-empty stat -- and, more importantly, any bytes found at that
// path for such a competition are noise (a stray fixture/leftover from
// another run), not an operator-actionable file, so they must never surface
// as a data issue or a log line.
//
// On a genuine read/parse error the merge is skipped (numbers are never
// composed from a partial/corrupt read) and the error is returned so a
// caller that maintains a dataIssues list can fold it in; other callers log
// it directly.
func numbersFromDrawWithBracket(store *state.Store, comp *state.Competition, players []domain.Player, bracket *state.Bracket) error {
	needsBracket, ok := numberingApplies(comp)
	if !ok {
		return nil
	}
	if needsBracket {
		applyDrawNumbers(comp, players, nil, bracket)
		return nil
	}
	pools, err := store.LoadPools(comp.ID)
	if err != nil {
		return err
	}
	applyDrawNumbers(comp, players, pools, nil)
	return nil
}

// viewerLoadCompetition is the store.LoadCompetition call used by the
// public viewer goroutines, the detail view's court queue load
// (loadCourtQueueEntries) included. It is a package-level variable so tests can
// swap it without corrupting on-disk state: panic-recovery tests substitute
// a panicking load (exercising the safeGo wiring end-to-end), and the
// court-feed singleflight test substitutes a slow load to hold a build
// in-flight. The other 8 spawned goroutines also use safeGo, so a panic in
// any of them is caught by the same mechanism; this hook just gives the
// integration tests something deterministic to trip.
var viewerLoadCompetition = func(store *state.Store, compID string) (*state.Competition, error) {
	return store.LoadCompetition(compID)
}

// buildViewerCompetitionPayloads lists competitions and builds each public
// per-comp payload in two passes. The first loads every competition
// concurrently: one safeGo goroutine per comp writing to a unique index of a
// pre-allocated slice (no mutex needed; wg.Wait provides the happens-before),
// so the wall-clock cost is the slowest single load, not the sum. The second
// numbers the court queue from what the first loaded, so each competition is
// read once, and finishes the payloads in listing order. Shared by GET
// /competitions (courtFilter "") and the court feed GET /court/:court/matches.
// Non-nil payloads are returned in listing order; the returned slice is
// non-nil even when empty so callers marshal [] rather than null.
//
// Each competition's payload goes through its mask view for aud (names.view),
// so a competition that hides names answers numbers to the public, its own
// names to a caller holding its links, and a hidden draft (bc-drpb) answers
// the public as the same competition in setup. names nil masks nothing; the
// organiser's audience reads every name and every draw.
func buildViewerCompetitionPayloads(store *state.Store, courtFilter string, names *publicNames, aud audience) ([]any, error) {
	loaded, err := loadViewerCompetitions(store, courtFilter, names, aud)
	if err != nil {
		return nil, err
	}

	tournament := loadTournamentForSlots(store)

	comps := make([]any, 0, len(loaded))
	for _, l := range loaded {
		if l != nil && l.inFeed {
			comps = append(comps, l.payload(tournament))
		}
	}
	return comps, nil
}

// loadViewerCompetitions is buildViewerCompetitionPayloads' first pass, shared
// with the window (GET /window, buildViewerWindowPayload): every competition
// loaded for aud (loadViewerCompetition), in listing order with nil for one
// that did not load, each holding its slice of the one court-wide queue.
func loadViewerCompetitions(store *state.Store, courtFilter string, names *publicNames, aud audience) ([]*viewerCompetition, error) {
	ids, err := store.ListCompetitions()
	if err != nil {
		return nil, err
	}

	loaded := make([]*viewerCompetition, len(ids))
	var wg sync.WaitGroup
	var panicRef atomic.Pointer[recoveredPanic]
	for i, id := range ids {
		idx, compID := i, id
		safeGo(&wg, &panicRef, func() {
			// A nil load (comp failed to load, or is in setup on the court
			// feed) stays a nil pointer, which both passes below skip.
			loaded[idx] = loadViewerCompetition(store, compID, courtFilter, names, aud)
		})
	}
	wg.Wait()
	if p := panicRef.Load(); p != nil {
		return nil, p
	}

	// The queue is court-wide, so a competition the court feed leaves out
	// still counts toward it; state.CourtQueueEntriesOf gives a setup
	// competition none. It is numbered once, and each competition takes its
	// own slice of the positions, rather than every payload re-sorting the
	// whole queue.
	var queue []state.CourtQueueEntry
	spans := make(map[*viewerCompetition][2]int, len(loaded))
	for _, l := range loaded {
		if l == nil {
			continue
		}
		entries := state.CourtQueueEntriesOf(l.comp, l.poolMatches, l.bracket)
		if len(entries) == 0 {
			// No span, so payload stamps nothing: applyQueuePositions needs
			// one position per match, and a setup competition's leftover
			// matches have none.
			continue
		}
		start := len(queue)
		queue = append(queue, entries...)
		spans[l] = [2]int{start, len(queue)}
	}
	positions := state.CourtQueuePositions(queue)
	for l, span := range spans {
		l.queuePositions = positions[span[0]:span[1]]
	}
	return loaded, nil
}

// viewerCompetition is one competition as loadViewerCompetition read it: what
// the court queue is numbered from and what the payload is built from, with the
// matches already stamped with ineligibleSides but not yet with queue positions.
type viewerCompetition struct {
	comp        *state.Competition
	poolMatches []state.MatchResult
	bracket     *state.Bracket
	// inFeed is false for a competition the court feed leaves out: it still
	// counts toward the court-wide queue, but nothing else of it was read.
	inFeed     bool
	isTeamComp bool
	players    []domain.Player
	plErr      error
	pools      []helper.Pool
	poolsErr   error
	pmErr      error
	brErr      error
	squads     map[string][]domain.TeamMember
	// unseated counts who the saved knockout leaves out (viewerUnseated).
	unseated *engine.UnseatedSummary
	// view is what the request's audience may read of the competition,
	// judged once, as the competition loaded (zero for one the court feed
	// leaves out, which no payload is built for): its names and whether its
	// draw is hidden (maskView.drawHidden), which decides what is read below
	// as well as what payload answers.
	view maskView
	// queuePositions are this competition's slice of the one court-wide
	// queue the aggregate numbered (pool matches first, then the bracket in
	// draw order); nil for a setup competition, which has no matches.
	queuePositions []int
}

// loadViewerCompetition reads the public per-competition viewer data shared by
// the aggregate GET /competitions, the window GET /window and the court-scoped
// GET /court/:court/matches.
// It applies the identical participant/number merge, preview-bracket strip and
// ineligibility stamp, so every PUBLIC surface sees the same non-sensitive
// data. Returns nil when the competition cannot be loaded.
//
// courtFilter scopes the result for the court feed: when non-empty, the comp is
// in the feed ONLY if it is not in setup AND has at least one real match
// physically on that court (matchesPresentOnCourt). The gate runs off the same
// poolMatches/bracket this function already loads, no second read. The
// aggregate passes "" (no filter).
//
// names and aud give the request's mask view of the competition once it has
// loaded (viewerMaskView). Whether the draw is hidden from aud
// (publicNames.readsAsSetup, bc-drpb) is judged first, because the court feed
// needs it to drop a competition; the names part of the view is built only
// for a competition that stays in the feed, since a mask build is not free and
// a court feed polls every competition. A hidden draft (maskView.drawHidden)
// reads as the same competition in setup:
// the court feed leaves it out, and the list reads no pools.csv and puts no
// draw numbers on its roster. Its matches and bracket are still read, because
// they take their places on the court-wide queue whoever is asking (the
// court's real order, operator ruling bc-drpb-plan-1 Q1); payload answers
// none of them.
func loadViewerCompetition(store *state.Store, compID, courtFilter string, names *publicNames, aud audience) *viewerCompetition {
	// Per-comp read faults degrade to skipping (or thinning) the comp rather
	// than failing the whole viewer payload — the availability trade for the
	// public list surfaces — but every failed load below is logged so a
	// corrupt competition leaves a server-side breadcrumb instead of
	// silently vanishing from (or thinning on) every board.
	comp, err := viewerLoadCompetition(store, compID)
	if err != nil {
		log.Printf("mobileapp: viewer payload %s: load competition: %v", compID, err)
	}
	if comp == nil {
		return nil
	}
	// A setup competition exposes no public matches (parity with compMatches in
	// viewer_utils.jsx, which returns [] for setup), so it never appears on the
	// court feed. The aggregate (courtFilter == "") still includes it.
	if courtFilter != "" && comp.Status == state.CompStatusSetup {
		return nil
	}
	drawHidden := names != nil && names.readsAsSetup(comp, aud)

	// bc-pnum: "make a team member's label available to the public
	// surfaces". Same gate as the detail endpoint above (isTeamComp,
	// loadViewerCompetition's caller for GET /competitions/:id):
	// Competition.IsTeam, so an individual competition never
	// attempts a team-members.yaml read at all. This matters MORE here than on
	// the detail endpoint: this function runs once per competition in the
	// tournament (buildViewerCompetitionPayloads' safeGo fan-out) on the
	// aggregate GET /competitions and the court feed GET /court/:court/matches,
	// both of which app.jsx polls on every score broadcast for the TV
	// display and the streaming overlay -- an ungated read would multiply
	// an unnecessary stat+parse across every individual competition in the
	// tournament on every such poll, not just cost one extra read.
	isTeamComp := comp.IsTeam()

	// Global views like Scoring/Schedule need matches and brackets.
	poolMatches, pmErr := store.LoadPoolMatches(compID)
	if pmErr != nil {
		log.Printf("mobileapp: viewer payload %s: load pool matches: %v", compID, pmErr)
	}
	bracket, brErr := store.LoadBracket(compID)
	if brErr != nil {
		log.Printf("mobileapp: viewer payload %s: load bracket: %v", compID, brErr)
	}

	// Court feed: drop comps with no real match on the requested court. Checked
	// on the RAW bracket (before the preview strip below) so a preview bracket
	// never qualifies a comp for a court. A hidden draft is dropped as a setup
	// competition is, whatever its matches.
	if courtFilter != "" && (drawHidden || !matchesPresentOnCourt(poolMatches, bracket, courtFilter)) {
		// Left out of this feed but still on the queue: stamp what the queue
		// reads and load nothing else.
		bracket = stampViewerEligibility(store, compID, poolMatches, bracket)
		return &viewerCompetition{comp: comp, poolMatches: poolMatches, bracket: bracket}
	}

	v := viewerMaskViewWithDraw(names, comp, aud, drawHidden)

	// WithSeeds: true, matching the single-competition detail endpoint below.
	// The admin SPA renders AdminCompetition off THIS aggregate object until
	// (and permanently, if) the detail fetch fails (admin.jsx's
	// `detail?.config || c` fallback), and the fill-bracket settings preview
	// derives its supply from the roster's seed ranks -- an aggregate without
	// them briefly showed the UNSEEDED pool cut, a different pool COUNT, not
	// just a missing annotation. Seeds leak nothing the detail endpoint does
	// not already serve publicly, and the load is cached per mtime.
	players, plErr := store.LoadParticipantsOpt(compID, comp.EffectiveWithZekkenName(), state.LoadParticipantsOpts{WithSeeds: true, HasIDs: comp.ParticipantIDsHint()})
	if plErr != nil {
		log.Printf("mobileapp: viewer payload %s: load participants: %v", compID, plErr)
	} else {
		comp.RosterVersion = state.RosterVersion(players)
	}
	comp.ConfigVersion = state.ConfigVersion(comp)
	comp.Players = players
	// One gated pools.csv read serves both the number merge and the pools.csv
	// notice below, and its error is the one poolsErr that joins dataIssues:
	// the SAME shape the detail endpoint reports, so a corrupt pools.csv shows
	// on the dashboard list and on the competition page alike. It used to
	// reach the list only when a number prefix was set, because the read
	// lived inside the number merge, which skips without one, while the
	// detail endpoint reads pools.csv for its own payload regardless.
	// drawInPoolsFile is the one predicate both builders gate on: pools.csv
	// cannot exist before a draw, and a knockout-only or Swiss competition
	// never has one, so in those states any bytes at that path are leftovers
	// (a discarded draw, a hand-placed file), not an operator-actionable
	// file, and are neither read nor reported.
	var (
		pools    []helper.Pool
		poolsErr error
	)
	if drawInPoolsFile(comp) && !v.drawHidden {
		pools, poolsErr = store.LoadPools(compID)
		if poolsErr != nil {
			// Reported, not merged: an unreadable pools.csv must show as
			// MISSING numbers, never as composed ones (D1). bc-pnum C4: only a
			// PARSE failure joins the payload's dataIssues below
			// (dataIssuesFrom -> state.AsCorruptFile, which corruptCSV
			// populates from a csv.ParseError specifically). A raw READ error
			// (permissions, I/O) is not something an operator repairs with a
			// text editor, and its message names the absolute path on disk,
			// which must never reach this PUBLIC payload -- it is logged
			// server-side only, here.
			log.Printf("mobileapp: viewer payload %s: load pools: %v", compID, poolsErr)
		}
	}
	// mp-13y: merge the draw's numbers onto the roster through the one
	// no-I/O owner (applyDrawNumbers, bc-pnum ruling 2): pools.csv for a
	// pooled format, the bracket's DrawOrder for a standalone knockout.
	// bracket is already loaded above for the court-feed check, so a
	// knockout-format competition's number never re-reads (and, on a corrupt
	// file, never re-reports) bracket.json. A hidden draft's numbers are its
	// draw, so its roster carries none, as before the draw.
	if !v.drawHidden {
		applyDrawNumbers(comp, players, pools, bracket)
	}

	// Squads (bc-pnum, continued from the isTeamComp gate above): a
	// SEQUENTIAL read, matching every other load in this function --
	// buildViewerCompetitionPayloads already parallelises at the
	// per-competition level (one safeGo goroutine per comp), so this
	// function has never needed its own internal concurrency. LoadSquads
	// is cache-backed exactly like LoadPools/LoadPoolMatches/LoadBracket
	// above (state.Store.loadCached: an mtime-keyed cache that stats the
	// file on every call but only re-parses when it actually changed), so
	// gating this on isTeamComp keeps the added cost, for a team
	// competition, at one extra stat (a cache hit on every poll where
	// team-members.yaml hasn't changed) -- the same class of cost the three
	// sibling reads already pay here, not a new per-broadcast full read.
	// Tolerant like the detail endpoint's own squad read: a squad label is
	// enrichment (drives no scoring/standings/bracket advancement), so a
	// broken team-members.yaml degrades to no labels rather than dropping the
	// competition from the board, and a missing file is not an error at
	// all (state.LoadSquads' own contract).
	var squads map[string][]domain.TeamMember
	if isTeamComp {
		var squadsErr error
		squads, squadsErr = store.LoadSquads(compID)
		if squadsErr != nil {
			log.Printf("mobileapp: viewer payload %s: load squads: %v", compID, squadsErr)
			squads = nil
		}
	}

	// Judged on the raw bracket: stampViewerEligibility drops a preview one.
	unseated := viewerUnseated(store, names, aud, comp, bracket, pools)
	bracket = stampViewerEligibility(store, compID, poolMatches, bracket)

	return &viewerCompetition{
		comp: comp, poolMatches: poolMatches, bracket: bracket, inFeed: true,
		isTeamComp: isTeamComp, players: players, plErr: plErr,
		pools: pools, poolsErr: poolsErr, pmErr: pmErr, brErr: brErr, squads: squads,
		unseated: unseated, view: v,
	}
}

// viewerUnseated is the `unseated` count of a viewer answer: how many a saved
// knockout leaves out, for the organiser's dashboard card and the question asked
// before the first knockout match. nil (the key is then absent) when nobody is
// missing and, in an officiated tournament, for every caller but the organiser.
// A self-run tournament answers every caller alike (publicNames.judge), so the
// count rides on every answer there, for the public score sheet's question. A
// count that could not be worked out is logged and left out: the competition's
// Overview asks for itself and says when it cannot check.
func viewerUnseated(store *state.Store, names *publicNames, aud audience, comp *state.Competition, bracket *state.Bracket, pools []helper.Pool) *engine.UnseatedSummary {
	if !aud.isOrganiser() && (names == nil || !names.selfRun()) {
		return nil
	}
	summary, err := engine.SummariseUnseated(store, comp, bracket, pools)
	if err != nil {
		log.Printf("mobileapp: viewer payload %s: who the knockout leaves out: %v", comp.ID, err)
		return nil
	}
	return summary
}

// stampViewerEligibility strips a preview bracket and stamps ineligibleSides on
// the matches a viewer payload and the court queue both read, returning the
// bracket to serve.
func stampViewerEligibility(store *state.Store, compID string, poolMatches []state.MatchResult, bracket *state.Bracket) *state.Bracket {
	// mp-9dz: a preview bracket carries pool-origin placeholders ("Pool A-1st")
	// with assigned times. It MUST NOT leak into the public match-list payloads
	// (Find-My-Matches / Watchlist / global schedule / TV / operator console),
	// which treat every bracket match as a real, scheduled bout.
	if bracket != nil && bracket.Preview {
		bracket = nil
	}

	// bc-cse: stamp ineligibleSides BEFORE the queue-position derivation
	// that payload runs, which reads the stamp back to skip a barred scheduled match.
	stampEligibility(store, compID, poolMatches, bracket)
	return bracket
}

// stampEligibility stamps annotateEligibility's annotations on a competition's
// loaded matches, reading its competitor statuses only when a match could take
// one. Statuses that cannot be read are logged and stamp nothing.
func stampEligibility(store matchPushStore, compID string, poolMatches []state.MatchResult, bracket *state.Bracket) {
	if !anyMatchToAnnotate(poolMatches, bracket) {
		return
	}
	statuses, err := store.LoadCompetitorStatus(compID)
	if err != nil {
		log.Printf("mobileapp: %s: load competitor status: %v", compID, err)
		return
	}
	annotateEligibility(poolMatches, bracket, statuses)
}

// loadTournamentForSlots reads the tournament for the slot minutes a viewer
// payload or the calendars' pace carries; an unreadable one is logged and read
// as nil, which engine.SlotMinutes tolerates, so neither fails for it.
func loadTournamentForSlots(store TournamentLoader) *state.Tournament {
	tournament, err := store.LoadTournament()
	if err != nil {
		log.Printf("mobileapp: viewer payload: load tournament: %v", err)
		return nil
	}
	return tournament
}

// stampSlotMinutes sets payload["slotMinutes"] and payload["knockoutSlotMinutes"]
// from engine.SlotMinutes. A mixed competition holds two different slots, so
// the knockout one rides along for the JS to use on knockout matches.
func stampSlotMinutes(payload gin.H, comp *state.Competition, tournament *state.Tournament) {
	if payload == nil {
		return
	}
	poolSlot, koSlot := engine.SlotMinutes(comp, tournament)
	slot := poolSlot
	if comp != nil && comp.EffectiveFormat() == state.CompFormatKnockout {
		slot = koSlot
	}
	payload["slotMinutes"] = slot
	payload["knockoutSlotMinutes"] = koSlot
}

// payload numbers the competition's matches on the court-wide queue, redacts
// operator-only audit fields and builds the public per-competition viewer
// payload ({config, poolMatches, bracket}), masked through the competition's
// view: the roster, the fighting-spirit awards, the matches, the bracket, the
// team members and the dataIssues details of a competition that hides names
// (bc-hnam). The zero view masks nothing. A hidden draft's view (bc-drpb)
// answers the same competition in setup: no matches, no bracket and no data
// issues from the draw's files, beside the drawHidden marker every answer
// carries (stampDrawHidden).
func (l *viewerCompetition) payload(tournament *state.Tournament) gin.H {
	v := l.view
	comp, poolMatches, bracket := l.comp, l.poolMatches, l.bracket
	isTeamComp, squads := l.isTeamComp, l.squads
	players, plErr := l.players, l.plErr
	pools, poolsErr, pmErr, brErr := l.pools, l.poolsErr, l.pmErr, l.brErr

	if v.drawHidden {
		// What a setup competition's files read as (setupDrawFiles), and so
		// nothing of them to number on the queue or to report.
		_, poolMatches, _, bracket = setupDrawFiles()
		pmErr, brErr = nil, nil
	} else if l.queuePositions != nil {
		// Court-wide queuePosition across every competition on that court on the same day.
		applyQueuePositions(poolMatches, bracket, l.queuePositions)
	}

	// Redact operator-only audit fields before this PUBLIC payload.
	stripMatchesAudit(poolMatches)
	stripBracketAudit(bracket)

	// The issues are read from the real roster and rows, before the mask
	// below rewrites them; maskDataIssues then drops the details a masked
	// view may not read.
	issues := viewerDataIssues(comp, players, pools, poolMatches, plErr, pmErr, brErr, poolsErr)
	maskViewerCompetition(v, comp, poolMatches, bracket)
	squads = v.squads(squads)

	payload := gin.H{
		"config":      comp,
		"poolMatches": poolMatches,
		"bracket":     bracket,
	}
	// SAME shape and SAME gate as the detail endpoint's own "teamMembers" key
	// (GET /api/viewer/competitions/:id, above): present only for a team
	// competition, keyed by the team's participant id, matching the admin
	// endpoint's shape. Deliberately identical rather than a leaner variant
	// for this payload -- two endpoints carrying the same concept in
	// different shapes is how a client grows a branch per endpoint, and
	// app.jsx's display route and StreamingOverlay both consume THIS
	// aggregate (via competitions={displayTournament.competitions}), not
	// the detail endpoint, so this is the shape those two surfaces
	// actually see.
	if isTeamComp {
		payload["teamMembers"] = squads
	}
	// Both loads above already SWALLOW their error into a log and carry on with
	// whatever they got, which is right -- one unreadable file must not blank a
	// whole competition view. But it left the operator with a silently
	// half-empty competition and no way to learn why. Carry the located reason
	// so the console can say which file is broken and where, and so "the
	// bracket is missing" and "the bracket file will not parse" stop looking
	// identical. This is the aggregate the admin SPA renders AdminCompetition
	// off (see the comment above the participant load), which is why it is the
	// right place for it despite the endpoint being public: the audience gate
	// is at render time.
	//
	// bc-pnum ruling 1b widened this beyond parser syntax: a legacy
	// participants.csv that predates the id-minting write path loads fine (no
	// parse error) but leaves some rows with no stable id, which is exactly
	// the kind of operator-actionable, per-competition data problem this list
	// exists for. viewerDataIssues folds that in alongside the corrupt-file
	// errors, and is the ONE place both this aggregate and the single-
	// competition detail endpoint build the list from (bc-pnum ruling 1e
	// follow-up), so the two surfaces never disagree about what a given
	// competition's issues are.
	// Whether this competition's roster LOADED, which is a different fact from
	// whether it is empty. A failed read leaves Players nil, and a client that
	// cannot tell the two apart reads "this id is not in the roster" from what
	// is really "this roster is missing" -- the viewer watchlist then turns a
	// perfectly valid entry amber and tells the reader to delete and re-add
	// someone the picker cannot offer back, because the same missing roster is
	// why they are not listed.
	//
	// TWO things this is NOT. A missing file: loadParticipants returns
	// ([], nil) for one, so a competition with no roster yet reports true. And
	// a malformed file: LazyQuotes plus FieldsPerRecord = -1 mean bad bytes
	// parse into garbage rows rather than failing, so what this actually
	// reports is an OS-level read failure, or two rows that are one
	// competitor (D21, which dataIssues names by line; any other failure
	// it names with no position) -- narrow, but previously invisible.
	payload["rosterAvailable"] = plErr == nil
	if len(issues) > 0 {
		payload["dataIssues"] = maskDataIssues(v, issues)
	}
	if l.unseated != nil {
		payload["unseated"] = l.unseated
	}
	stampSlotMinutes(payload, comp, tournament)
	stampNamesHidden(payload, v)
	stampDrawHidden(comp, tournament)
	return payload
}

// setupDrawFiles is what a competition's draw files read as in setup, when
// none of them exists: the pools and the pool matches as empty lists, the
// standings as no pools and the bracket as one with no rounds (the store's
// loaders for a missing file). A hidden draft is answered with them (bc-drpb),
// so its answer is the one it gave before its draw.
func setupDrawFiles() ([]helper.Pool, []state.MatchResult, map[string][]state.PlayerStanding, *state.Bracket) {
	return []helper.Pool{}, []state.MatchResult{}, map[string][]state.PlayerStanding{}, &state.Bracket{Rounds: [][]state.BracketMatch{}}
}

// stampDrawHidden sets the drawHidden marker on a viewer answer's copy of the
// competition (bc-drpb): on the viewer routes it says whether the public may
// not see the draw right now (Competition.DrawHiddenIn), for every audience,
// so the organiser's console reads the same marker the public pages do. The
// stored value says only that a draft was hidden; a started competition or a
// self-run tournament shows its draw whatever is stored.
func stampDrawHidden(comp *state.Competition, tournament *state.Tournament) {
	if comp != nil {
		comp.DrawHidden = comp.DrawHiddenIn(tournament)
	}
}

// viewerMaskView is names' mask view of comp for aud, the zero view (nothing
// masked) when names is nil. A mask that could not be built is logged and
// served anyway: it fails closed, every hidden name reading "?".
func viewerMaskView(names *publicNames, comp *state.Competition, aud audience) maskView {
	if names == nil {
		return maskView{}
	}
	return viewerMaskViewWithDraw(names, comp, aud, names.readsAsSetup(comp, aud))
}

// viewerMaskViewWithDraw is viewerMaskView for a caller that already judged
// whether aud reads comp as a competition in setup (readsAsSetup), so a read
// that judges it first builds the names part only when it needs it.
func viewerMaskViewWithDraw(names *publicNames, comp *state.Competition, aud audience, drawHidden bool) maskView {
	if names == nil {
		return maskView{}
	}
	v, err := names.viewWithDraw(comp, aud, drawHidden)
	if err != nil {
		log.Printf("mobileapp: viewer payload %s: name mask: %v", comp.ID, err)
	}
	return v
}

// maskViewerCompetition masks, in place, what a competition payload carries
// besides its team members, pools and standings: the roster on the config
// (comp.Players, already numbered from the draw), the fighting-spirit awards,
// the pool or league matches and the bracket. Every one is the caller's own
// copy (the store's loads give copies), so nothing cached is changed.
//
// The roster's version goes too: it is an unsalted hash of every name, which
// only the organiser's roster save sends back, and a hash of names lets a
// guess be checked against it.
func maskViewerCompetition(v maskView, comp *state.Competition, poolMatches []state.MatchResult, bracket *state.Bracket) {
	if !v.namesHidden() {
		return
	}
	comp.RosterVersion = ""
	v.players(comp.Players)
	comp.FightingSpiritAwards = v.awards(comp.FightingSpiritAwards)
	v.matches(poolMatches)
	v.bracket(bracket)
}

// maskDataIssues is the dataIssues list a masked view may read: each entry
// without its detail, which can quote a roster row or name the competitors a
// file leaves without an id. The kind, the file and the position stay, so the
// public page can still say which file is damaged. The zero view keeps every
// detail.
func maskDataIssues(v maskView, issues []gin.H) []gin.H {
	if !v.namesHidden() {
		return issues
	}
	out := make([]gin.H, len(issues))
	for i, issue := range issues {
		entry := make(gin.H, len(issue))
		for k, val := range issue {
			if k != "detail" {
				entry[k] = val
			}
		}
		out[i] = entry
	}
	return out
}

// maskStandings is a masked copy of a competition's standings, by pool: each
// row's player as the roster reads it through v. The rows are copied, so the
// engine's own result is left as it was.
func maskStandings(v maskView, standings map[string][]state.PlayerStanding) map[string][]state.PlayerStanding {
	if !v.namesHidden() || standings == nil {
		return standings
	}
	out := make(map[string][]state.PlayerStanding, len(standings))
	for pool, rows := range standings {
		cp := append([]state.PlayerStanding(nil), rows...)
		v.standings(cp)
		out[pool] = cp
	}
	return out
}

// stampNamesHidden sets payload["namesHidden"] on a payload built through a
// masking view, so the public pages can tell a number shown in a name's place
// from a name. It also lists, as "revealedCompetitors", the participants
// whose names the caller's own per-person links reveal (a team's link names the
// team, whose members then read by name), which the reveal page follows: the
// caller already holds the keys that prove each, so the list tells it nothing
// more, and a team with no named members is still told apart.
func stampNamesHidden(payload gin.H, v maskView) {
	if payload == nil || !v.namesHidden() {
		return
	}
	payload["namesHidden"] = true
	if len(v.reveal) > 0 {
		ids := make([]string, 0, len(v.reveal))
		for id, ok := range v.reveal {
			if ok {
				ids = append(ids, id)
			}
		}
		sort.Strings(ids)
		payload["revealedCompetitors"] = ids
	}
}

// dataIssuesFrom collects the located file failures among errs, dropping
// everything else (a missing file, a permissions problem, a nil). The one
// unlocated failure that still gets a banner entry is the roster's, which
// viewerDataIssues adds through rosterUnreadableIssue.
// Each entry carries "kind": "corrupt-file" explicitly (PR #416 finding 9),
// alongside missingIDsIssue's own "missing-ids" kind below, so a
// consumer partitions the list by reading the field rather than by an
// absent-vs-present convention (the SPA still reads an absent kind as
// corrupt-file too, for an older payload's sake; see data_integrity.jsx).
func dataIssuesFrom(errs ...error) []gin.H {
	var issues []gin.H
	for _, err := range errs {
		cf, ok := state.AsCorruptFile(err)
		if !ok {
			continue
		}
		issues = append(issues, gin.H{
			"kind":   "corrupt-file",
			"file":   cf.File,
			"line":   cf.Line,
			"column": cf.Column,
			"detail": cf.Detail,
		})
	}
	return issues
}

// rosterUnreadableDetail is the detail of the participants.csv entry for a
// roster the server could not read at all (a permission problem, a directory at
// the file's path, a link out of the data folder); the read logs the error
// itself. Short on purpose: the banner's own paragraph for such a file says the
// server's log names the reason (data_integrity.jsx DataIssueBanner, D27).
const rosterUnreadableDetail = "could not be opened"

// rosterUnreadableIssue is the corrupt-file entry naming participants.csv for
// a roster read that failed for any reason but a located one, which
// dataIssuesFrom already names (two rows that are one competitor, a row the
// parser refuses and a CSV syntax fault are all located by the store); nil when
// the roster loaded or its failure is located. What is left is a file the
// server could not open, which carries no position. The server owns "the
// roster did not load": every page that would read an empty roster as "no
// roster yet" asks dataIssues for it (data_integrity.jsx rosterUnreadableIssues),
// since every roster save reads the stored file first and is refused alike.
func rosterUnreadableIssue(plErr error) *gin.H {
	if plErr == nil {
		return nil
	}
	if cf, _ := state.AsCorruptFile(plErr); cf != nil {
		return nil // located: dataIssuesFrom names it
	}
	return &gin.H{
		"kind":   "corrupt-file",
		"file":   "participants.csv",
		"line":   0,
		"column": 0,
		"detail": rosterUnreadableDetail,
	}
}

// missingIDsIssue builds a "missing-ids" dataIssues entry naming file, or
// nil when detail is empty. Shared by all three on-disk records that carry
// an id field a side is ever resolved from -- participants.csv (bc-pnum
// ruling 1b: every roster WRITE mints a UUID for an id-less row via
// marshalParticipantsCSV, so a row that still has none was loaded from a
// legacy file that predates that write and has simply never been re-saved),
// pools.csv (drawn pool membership: a member with no id gets no player
// number and is unresolvable by every id-only standings/scoring/eligibility
// consumer), and pool-matches.csv (a row missing a side id, or recording a
// winner with no WinnerID, is not counted in standings) -- all operator
// ruling bc-pnum. Nothing is broken and no write is refused in any of the
// three cases. participants.csv's remedy stays a re-save (marshalParticipantsCSV
// mints ids only on write); pools.csv and pool-matches.csv are instead
// repaired automatically at load time when their rows resolve unambiguously
// against the roster (state.upgradePoolParticipantIDsLocked,
// state.upgradePoolMatchSideIDsLocked), so this issue now only ever
// surfaces for the residue that repair could not resolve, whose remedy is a
// regenerated draw or a re-entered result. This carries its own "kind"
// rather than folding into the corrupt-file entries dataIssuesFrom builds,
// which the console renders with "a file could not be read" framing that
// would misdescribe all three.
//
// The detail message itself is composed by the caller, via
// helper.MissingParticipantIDsMessage (the SAME function the draw
// pre-flight, helper.ValidateNoMissingParticipantIDs, uses to build its
// refusal: this is advance warning of the same condition the draw later
// hard-refuses), helper.PoolsMissingParticipantIDsMessage, or
// engine.PoolMatchesMissingSideIDsMessage.
func missingIDsIssue(file, detail string) *gin.H {
	if detail == "" {
		return nil
	}
	return &gin.H{
		"kind":   "missing-ids",
		"file":   file,
		"detail": detail,
	}
}

// viewerDataIssues is the ONE place that assembles a competition's
// dataIssues list, so the aggregate (loadViewerCompetition) and the
// single-competition detail endpoint (GET /api/viewer/competitions/:id)
// always report the same issues for the same on-disk state (bc-pnum ruling
// 1e follow-up).
//
// It applies the drawInPoolsFile(comp) gate to pools/poolsErr itself:
// pools.csv cannot exist before a real draw and never exists for a
// knockout-only or Swiss competition, so any bytes found at that path in
// those states are leftovers (a discarded draw, a hand-placed file), not an
// operator-actionable pools.csv, and must surface neither a missing-ids
// notice nor a corrupt-file entry. A caller may still gate its OWN read of
// pools.csv on the same predicate as an I/O saving (loadViewerCompetition
// does); that is redundant with, not a substitute for, the gate here.
//
// pools and poolMatches are the RECORDS themselves (not just their load
// errors), since the pools.csv/pool-matches.csv notices need to inspect the
// rows for a missing id; a nil or empty slice reports no issue from that
// record. Deliberately takes only plErr/pmErr/brErr/poolsErr for the
// corrupt-file half (plErr: participants.csv holding two rows that are one
// competitor once canonicalised, operator decision D21, or a row the parser
// refuses, named by their lines like any other damaged file; a roster the
// server could not open is named by rosterUnreadableIssue, with no position): the detail endpoint's own standingsErr is not
// passed in, even though it can carry the identical underlying
// fault as poolsErr (engine.CalculatePoolStandings's own internal LoadPools
// reads the same pools.csv) -- reporting both would either double the entry
// or require a dedup rule this function would then own alone.
func viewerDataIssues(comp *state.Competition, players []domain.Player, pools []helper.Pool, poolMatches []state.MatchResult, plErr, pmErr, brErr, poolsErr error) []gin.H {
	if !drawInPoolsFile(comp) {
		pools, poolsErr = nil, nil
	}
	issues := dataIssuesFrom(plErr, pmErr, brErr, poolsErr)
	if ri := rosterUnreadableIssue(plErr); ri != nil {
		issues = append(issues, *ri)
	}
	if mi := missingIDsIssue("participants.csv", helper.MissingParticipantIDsMessage(players)); mi != nil {
		issues = append(issues, *mi)
	}
	if pi := missingIDsIssue("pools.csv", helper.PoolsMissingParticipantIDsMessage(pools)); pi != nil {
		issues = append(issues, *pi)
	}
	if mmi := missingIDsIssue("pool-matches.csv", engine.PoolMatchesMissingSideIDsMessage(poolMatches)); mmi != nil {
		issues = append(issues, *mmi)
	}
	return issues
}

// viewerDetailAfterConcurrentLoads, when non-nil, runs inside the competition
// detail build once its concurrent loads have finished and before its later
// reads (team members, competitor status). Test-only seam, nil in production:
// it lands a real write between two reads of one build, the window a write
// takes when it commits while a detail read is under way.
var viewerDetailAfterConcurrentLoads func(compID string)

// detailReadAttempts bounds readCompetitionConsistently. A build takes a few
// milliseconds and a competition is written a few times a second at most, so
// a second build is rare and a fourth means writes landing back to back.
const detailReadAttempts = 4

// viewerTournament is the tournament as the public pages read it: hasCalendar
// says whether GET /api/viewer/calendar has a calendar to show.
type viewerTournament struct {
	versionedTournament
	HasCalendar bool `json:"hasCalendar"`
}

// readCompetitionConsistently answers build's result read from one state of
// compID: it reads the competition's write token before and after build and
// builds again when a write landed in between. After detailReadAttempts
// builds that each overlapped a write it answers the last one, logged, rather
// than keep a viewer waiting behind a run of writes.
func readCompetitionConsistently(store *state.Store, compID string, build func() ([]byte, error)) ([]byte, error) {
	for attempt := 1; ; attempt++ {
		before := store.CompetitionWriteToken(compID)
		data, err := build()
		if store.CompetitionWriteToken(compID) == before {
			return data, err
		}
		if attempt == detailReadAttempts {
			log.Printf("mobileapp: viewer payload %s: a write landed during each of %d builds; answering the last", compID, attempt)
			return data, err
		}
	}
}

// RegisterViewerHandlers wires the public viewer reads with a judge of their
// own over the file-mode password (tests mount the viewer alone this way).
// NewRouterWithHub calls registerViewerHandlers with the router's shared
// judge instead, which checks the password the server was started with, and
// its hub, whose head seq the answers name (X-Event-Seq); this form names the
// seq of a hub of its own, on which nothing is broadcast.
func RegisterViewerHandlers(r *gin.RouterGroup, store *state.Store, eng *engine.Engine) {
	registerViewerHandlers(r, store, eng, newPublicNames(store, nil), NewHub())
}

// registerViewerHandlers wires the public viewer reads. Each judges its caller
// first (names.judge: the organiser, a reveal scope or the public; a password
// sent but wrong is 401, and every answer is no-store) and answers for that
// audience, so a competition that hides names (bc-hnam) answers numbers to
// the public. The tournament, list, window and detail answers name the hub's
// event seq their read began at (X-Event-Seq, event_seq.go).
func registerViewerHandlers(r *gin.RouterGroup, store *state.Store, eng *engine.Engine, names *publicNames, hub *Hub) {
	// P2 (mp-9afd): singleflight group for the two expensive viewer read
	// endpoints. Created once per router setup and shared by all requests
	// via closure capture. Collapses concurrent identical builds (e.g. the
	// 1000-viewer SSE fan-out storm on every ippon) to O(1) actual builds
	// per in-flight window without serving stale data, the key is removed
	// as soon as the elected caller's fn returns, so each new wave
	// re-executes.
	sf := newViewerSingleFlight(func() int64 { return headSeq(hub) })

	r.GET("/tournament", func(c *gin.Context) {
		// Judged like every viewer read (a stale password is 401, the answer
		// is no-store), though it is the same for every audience: the
		// tournament carries no competitor's name of its own. Its free text
		// (the awards note, the information notes) is shown as the organiser
		// typed it (E6): the settings page warns while a competition hides
		// names, and nothing here filters it.
		if _, ok := names.judge(c); !ok {
			return
		}
		// Read before the load, so the answer holds every change announced
		// at or below it (X-Event-Seq).
		seq := headSeq(hub)
		t, err := store.LoadTournament()
		if err != nil {
			// Logged (not returned to the caller) so the root cause is still
			// visible in server logs.
			logRequestError(c, err)
			c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
			return
		}
		if t != nil {
			// The app reads the tournament here, so the version a settings
			// save sends back (tournamentVersion) comes from here too. It is
			// a hash that never reads the password.
			publicT := *t
			publicT.Password = ""
			// The public is told hasCalendar, the one answer its pages need.
			publicT.CalendarPublished = false
			versioned := withTournamentVersion(&publicT)
			hasCalendar, err := eng.HasPublicCalendar(t, names.hidesDrawFromPublic)
			if err != nil {
				// The calendar is an extra the public home does without; the read must still answer.
				logRequestError(c, err)
				hasCalendar = false
			}
			// An unclaimed "New Tournament" placeholder names no id here, as
			// auth-config and the X-Tournament-Id guard name none for it
			// (tournament_id.go): the page that learned its derived id would
			// read the id minted for the tournament created over it as another
			// tournament and reload, dropping its sign-in. The version was
			// taken first, from the stored settings.
			if tournamentUnclaimed(names.verifier, t) {
				publicT.ID = ""
			}
			setEventSeq(c, hub, seq)
			c.JSON(http.StatusOK, viewerTournament{versionedTournament: versioned, HasCalendar: hasCalendar})
		} else {
			// No tournament configured yet is a normal bootstrap state, not an
			// error: return 200 with a null body so the SPA opens the create-
			// tournament gate without the browser logging a console 404.
			// fetchTournament (api_client_tournament.jsx) treats a null payload as "no
			// tournament" exactly like it did the old 404.
			setEventSeq(c, hub, seq)
			c.JSON(http.StatusOK, nil)
		}
	})

	r.GET("/competitions", func(c *gin.Context) {
		aud, ok := names.judge(c)
		if !ok {
			return
		}
		// P2 (mp-9afd): collapse concurrent builds to O(1) per in-flight
		// window. Every caller of one audience wants the same payload, so
		// the key is the audience's, at the config write token the request
		// found (viewerFlightKeyAt): a request after a draw is published or
		// hidden again never joins a build begun before it (bc-drpb).
		// On panic inside the elected build, sf.Do returns an error and
		// all waiters receive it; we map that to 500 below.
		res, err := sf.Do(viewerFlightKeyAt("competitions", store.ConfigWritesToken(), aud), acceptsGzip(c.Request), func() ([]byte, error) {
			comps, err := buildViewerCompetitionPayloads(store, "", names, aud)
			if err != nil {
				return nil, err
			}
			return json.Marshal(comps)
		})

		serveSingleFlightJSON(c, hub, res, err)
	})

	// The public home's slim read (handlers_viewer_window.go): every
	// competition in the list's item shape, its matches cut to the window.
	// Judged, masked, collapsed and stamped as the list is, on a key of its
	// own at the config write token the request found.
	r.GET("/window", func(c *gin.Context) {
		aud, ok := names.judge(c)
		if !ok {
			return
		}
		res, err := sf.Do(viewerFlightKeyAt("window", store.ConfigWritesToken(), aud), acceptsGzip(c.Request), func() ([]byte, error) {
			comps, err := buildViewerWindowPayload(store, names, aud, viewerWindowNow())
			if err != nil {
				return nil, err
			}
			return json.Marshal(gin.H{"competitions": comps})
		})
		serveSingleFlightJSON(c, hub, res, err)
	})

	// The public calendar (bc-pcal). Every audience reads the same answer, the
	// organiser included: it is what spectators see, and it names no
	// competitor. It carries today's rows for the expected finishes too, no
	// hidden draw among them. The key carries the head seq beside the config
	// write token, so a request made after the calendar is published or hidden,
	// or a pause is moved (tournament.md, which the token does not count), never
	// joins a build begun before it.
	r.GET("/calendar", func(c *gin.Context) {
		if _, ok := names.judge(c); !ok {
			return
		}
		key := viewerFlightKeyAt(fmt.Sprintf("calendar:%d", headSeq(hub)), store.ConfigWritesToken(), audience{})
		res, err := sf.Do(key, acceptsGzip(c.Request), func() ([]byte, error) {
			cal, err := eng.PublicCalendar(names.hidesDrawFromPublic)
			if err != nil {
				return nil, err
			}
			if cal.Available {
				if cal.Pace, err = loadCalendarPace(store, names.hidesDrawFromPublic, viewerWindowNow()); err != nil {
					return nil, err
				}
			}
			return json.Marshal(cal)
		})
		serveSingleFlightJSON(c, hub, res, err)
	})

	r.GET("/competitions/:id", func(c *gin.Context) {
		// Validate the: id like the admin handlers do, pre-fix, an
		// invalid ID here returned 500 (LoadCompetition's internal
		// ValidateCompetitionID surfaced as a generic error response)
		// while the OpenAPI spec on the CompetitionId parameter
		// documents 400 for invalid IDs. Aligning to 400 makes the
		// spec accurate and matches the path-traversal-defense
		// rationale documented in the spec.
		aud, ok := names.judge(c)
		if !ok {
			return
		}
		id, ok := requireValidCompID(c)
		if !ok {
			return
		}

		// One build reads the competition's files one load at a time, each
		// under its own read lock, so a write landing between two of them
		// would pair data from before it with data from after it.
		// readCompetitionConsistently builds again until no write landed
		// during the build.
		build := func() ([]byte, error) {
			comp, err := store.LoadCompetition(id)
			if err != nil {
				return nil, err
			}
			if comp == nil {
				// Signal not-found so the handler can return 404.
				return nil, errNotFound
			}
			// What this audience may read of the competition's names
			// (bc-hnam), applied below once every real row is in hand, and
			// whether it may see the draw (bc-drpb): a hidden draft is read
			// and answered as the same competition in setup, so none of the
			// draw's files is read for it.
			v := viewerMaskView(names, comp, aud)

			// bc-pnum: "make a team member's label available to the public
			// surfaces". Gated on the same team-competition discriminator the
			// rest of the codebase uses (Competition.IsTeam, whose JS twin is in
			// admin_schedule_lineup.jsx) so an individual competition never
			// attempts a team-members.yaml read at all: this is a hot path (every
			// viewer/TV/streaming-overlay poll), and a file that can only
			// ever be empty for this shape of competition is not worth a
			// stat, let alone a read+parse.
			isTeamComp := comp.IsTeam()

			// Run all independent I/O concurrently.
			var (
				pools       []helper.Pool
				poolMatches []state.MatchResult
				standings   map[string][]state.PlayerStanding
				bracket     *state.Bracket

				playersErr, poolsErr, poolMatchesErr, standingsErr, bracketErr error
			)

			comp.ConfigVersion = state.ConfigVersion(comp)
			var wg sync.WaitGroup
			var panicRef atomic.Pointer[recoveredPanic]
			safeGo(&wg, &panicRef, func() {
				p, e := store.LoadParticipantsOpt(id, comp.EffectiveWithZekkenName(), state.LoadParticipantsOpts{
					WithSeeds: true,
					HasIDs:    comp.ParticipantIDsHint(),
				})
				comp.Players = p
				if e == nil {
					comp.RosterVersion = state.RosterVersion(p)
				}
				playersErr = e
			})
			if v.drawHidden {
				pools, poolMatches, standings, bracket = setupDrawFiles()
			} else {
				safeGo(&wg, &panicRef, func() {
					pools, poolsErr = store.LoadPools(id)
				})
				safeGo(&wg, &panicRef, func() {
					poolMatches, poolMatchesErr = store.LoadPoolMatches(id)
				})
				safeGo(&wg, &panicRef, func() {
					standings, standingsErr = eng.CalculatePoolStandings(id)
				})
				safeGo(&wg, &panicRef, func() {
					bracket, bracketErr = store.LoadBracket(id)
				})
			}
			wg.Wait()

			if p := panicRef.Load(); p != nil {
				return nil, p
			}
			if viewerDetailAfterConcurrentLoads != nil {
				viewerDetailAfterConcurrentLoads(id)
			}

			// Squads: deliberately SEQUENTIAL, run only now that every
			// concurrent read above has finished, not as one more safeGo
			// goroutine alongside them. LoadParticipantsOpt, LoadPools and
			// LoadBracket each call state.EnsureLegacyUpgraded, which can
			// SEED team-members.yaml as a side effect the very first time a team's
			// squad is touched (state.upgradeSquadsFromMetadataLocked pads
			// it to TeamSize plus the reserve slots). Reading team-members.yaml
			// concurrently with those
			// three would race that side effect: whichever goroutine's
			// per-comp lock acquisition the Go runtime happened to schedule
			// first would decide whether THIS request saw the pre-seed or
			// post-seed file, for otherwise-identical on-disk state -- a
			// real flake this file caught under -count=20 during review.
			// Waiting for wg.Wait() first makes the read deterministic: any
			// seeding those three reads could trigger has already landed
			// (under the same per-comp lock) by the time this runs.
			//
			// Not folded into the strict degradedReads loop below
			// (state.AsCorruptFile-gated, everything else aborts the
			// request): unlike pools/poolMatches/bracket/standings, a squad
			// label is pure ENRICHMENT of an already-complete match row (it
			// decorates a fighter's name with "T10.1"; it drives no scoring,
			// standings, or bracket advancement), so a broken team-members.yaml
			// must never be able to take the whole competition page down
			// with it -- the same "one bad cell cannot stop a tournament"
			// principle this file's own read-fault handling already applies
			// elsewhere degrades unconditionally here rather than escalating
			// on an unwrapped YAML parse error (state/squad.go does not wrap
			// its yaml.Unmarshal failures as *state.CorruptFileError the way
			// the JSON/CSV readers do, so treating it like the strict loop
			// below would 500 the whole page over a typo in one YAML file).
			// A MISSING team-members.yaml is not an error at all (state.LoadSquads'
			// own contract, mirroring LoadTeamLineups).
			var squads map[string][]domain.TeamMember
			if isTeamComp {
				var squadsErr error
				squads, squadsErr = store.LoadSquads(id)
				if squadsErr != nil {
					log.Printf("mobileapp: viewer payload %s: load squads: %v", id, squadsErr)
					squads = nil
				}
			}

			// bc-pnum ruling 1e follow-up: a corrupt-file error (pools.csv,
			// pool-matches.csv, bracket.json, or one
			// engine.CalculatePoolStandings' own reads surfaces, e.g.
			// overrides.json) DEGRADES rather than failing the whole
			// detail request -- the aggregate has never failed the whole
			// payload for this class of fault, and the detail endpoint
			// failing here was exactly why the corrupt-pools-csv case
			// this pin covers never reached the operator: the request
			// 500'd before dataIssues (below) ever got a chance to name
			// it. participants.csv joins this class for ONE fault, by
			// operator decision (D21, 2026-11-01): two rows that are one
			// competitor once their text is canonicalised (only a hand edit
			// writes them), which its loader (state.LoadParticipantsOpt)
			// returns as a *state.CorruptFileError naming both lines; the
			// page then degrades like any other damaged file
			// (rosterAvailable false) and dataIssues names the lines. Every
			// other participants.csv failure (a bad-format row from
			// helper.CreatePlayersFromRecords, a file the server cannot open)
			// degrades the same way, as it does on the aggregate: dataIssues
			// names it with no position (rosterUnreadableIssue), so the admin's
			// Reload reads the same entry back rather than a 500. Any OTHER
			// file's error that is not a located corruption (a genuine I/O
			// fault) still aborts, unchanged from before.
			//
			// Every degraded error is logged below, inside the continue branch,
			// naming the competition and which read hit it -- trading a loud
			// failure for a silent one was never the intent, only trading a 500
			// for a 200 that still leaves a server-side breadcrumb.
			//
			// standingsErr is deliberately the ONE of the five never folded into
			// viewerDataIssues (compare the call a few lines down, which passes
			// poolMatchesErr and bracketErr but not standingsErr): this endpoint
			// is the only one that ever computes standings at all -- the
			// aggregate (loadViewerCompetition) never calls
			// engine.CalculatePoolStandings -- so feeding standingsErr into the
			// SHARED viewerDataIssues builder would make the two surfaces report
			// different issues for the identical competition, which
			// viewerDataIssues' own doc comment (above) says they must never do.
			// The fault standingsErr actually carries here (a corrupt
			// overrides.json, via CalculatePoolStandings' own internal
			// LoadOverrides) already has a loud, actionable operator channel of
			// its own: EVERY write path answers 422 naming the file with a
			// repair instruction (respondIfCorruptOverrides, errors.go),
			// including the DELETE .../overrides repair door. This read surface
			// degrading, plus the log line below, is the deliberate answer for a
			// GET -- not an oversight.
			degradedReads := []struct {
				name string
				err  error
			}{
				{"participants", playersErr},
				{"pools", poolsErr},
				{"pool matches", poolMatchesErr},
				{"standings", standingsErr},
				{"bracket", bracketErr},
			}
			for _, dr := range degradedReads {
				if dr.err == nil {
					continue
				}
				if state.IsCorruptFile(dr.err) || dr.name == "participants" {
					log.Printf("mobileapp: viewer payload %s: load %s: %v", id, dr.name, dr.err)
					continue
				}
				return nil, dr.err
			}

			// bc-cse: same gate and ordering as loadViewerCompetition's
			// own ineligibleSides stamp (this endpoint's sibling aggregate);
			// see anyMatchToAnnotate for why the read is gated.
			stampEligibility(store, id, poolMatches, bracket)

			// Court-wide queuePosition across every competition on that court on the same day.
			// A preview bracket's placeholder bouts take no queue place, as in
			// loadCourtQueueEntries; the Bracket tab still serves it.
			queueBracket := bracket
			if queueBracket != nil && queueBracket.Preview {
				queueBracket = nil
			}
			// The other competitions are read only when this one holds an
			// entry of its own, since stampCourtQueuePositions numbers
			// nothing otherwise.
			if len(state.CourtQueueEntriesOf(comp, poolMatches, queueBracket)) > 0 {
				others, qErr := loadCourtQueueEntries(store, comp)
				if qErr != nil {
					return nil, qErr
				}
				stampCourtQueuePositions(comp, poolMatches, queueBracket, others)
			}

			// mp-13y: merge assigned competitor Number from the draw onto
			// comp.Players so the numberPrefix-derived "K1", "K2", … surface
			// on the TV display, streaming overlay, and viewer card. `pools`
			// and `bracket` are already loaded above (both are also this
			// payload's own fields), so this calls the pure, no-I/O
			// applyDrawNumbers directly rather than numbersFromDrawWithBracket
			// (bc-pnum ruling 2 successor to PR #416 finding 3), which would
			// re-read pools.csv/bracket.json a second time. A read error
			// degrades (above) rather than aborting, so `pools`/`bracket` may
			// be empty/nil here; applyDrawNumbers is a no-op over either,
			// matching the aggregate's own tolerance for the same fault. A
			// hidden draft's numbers are its draw, so its roster carries none.
			if !v.drawHidden {
				applyDrawNumbers(comp, comp.Players, pools, bracket)
			}

			// Redact operator-only audit fields before this PUBLIC payload.
			stripMatchesAudit(poolMatches)
			stripBracketAudit(bracket)

			// viewerDataIssues (above) is the SAME function and the SAME
			// three-error shape loadViewerCompetition calls, so this
			// competition's dataIssues read identically here and on the
			// aggregate. Sibling of "config", exactly like the aggregate's
			// own payload shape; the SPA maps it onto detail.config.dataIssues
			// (normalizeCompetitionDetail, api_serializers.jsx) since that is the
			// object AdminCompetitionOverview actually renders.
			//
			// `pools`/`poolsErr` are passed RAW: viewerDataIssues applies the
			// drawInPoolsFile gate itself now, so this endpoint (which, unlike
			// the aggregate, always loads pools.csv unconditionally a few lines
			// up for the "pools" payload field and the number merge) does not
			// need its own gated copy just to keep the two callers' dataIssues
			// output agreeing.
			// Everything that reads the real rows runs before the mask: the
			// data issues (from the roster and the rows) and the pool
			// qualifier cuts (from the pools).
			issues := viewerDataIssues(comp, comp.Players, pools, poolMatches, playersErr, poolMatchesErr, bracketErr, poolsErr)
			var poolQualifiers map[string]int
			if len(pools) > 0 {
				poolQualifiers = engine.PoolQualifierCuts(comp, pools, bracket)
			}
			maskViewerCompetition(v, comp, poolMatches, bracket)
			v.pools(pools)
			squads = v.squads(squads)

			payload := gin.H{
				"config":      comp,
				"pools":       pools,
				"poolMatches": poolMatches,
				"standings":   maskStandings(v, standings),
				"bracket":     bracket,
			}
			// The version an awards save sends back (PUT .../awards), beside
			// "config" as dataIssues is, since state.Competition carries no
			// field for it. Only an unmasked answer carries it: it hashes the
			// recipients' names, and only the organiser saves awards.
			if !v.namesHidden() {
				payload["awardsVersion"] = state.AwardsVersion(comp)
			}
			// How many of each pool's places send a qualifier, by pool name,
			// from the same owner the tie-break bouts are held to
			// (engine.PoolQualifierCuts). Absent before a draw, when there are
			// no pools to count.
			if len(pools) > 0 {
				payload["poolQualifiers"] = poolQualifiers
			}
			// "teamMembers" is present only for a team competition (isTeamComp,
			// above) and omitted entirely for an individual one, rather than
			// carrying an always-empty {} -- a client can treat the key's
			// absence as "this competition has no squads to resolve" without
			// inspecting comp.kind/comp.teamSize itself. Keyed by the TEAM's
			// participant id, matching the admin endpoint's shape
			// (GET /api/competitions/:id/team-members, handlers_squad.go) exactly,
			// so a client resolves a bout row's sideAMemberId/sideBMemberId
			// (state.SubMatchResult) to {id, index, name} without a second,
			// admin-gated call this public surface could never make anyway.
			if isTeamComp {
				payload["teamMembers"] = squads
			}
			// False whenever the roster read failed (a located fault or a file the
			// server could not open; the degradedReads loop above lets every
			// participants failure through) and dataIssues says why. The SPA
			// reads the flag from the aggregate (normalizeViewerCompItem,
			// api_client_requests.jsx) as well.
			payload["rosterAvailable"] = playersErr == nil
			if len(issues) > 0 {
				payload["dataIssues"] = maskDataIssues(v, issues)
			}
			if unseated := viewerUnseated(store, names, aud, comp, bracket, pools); unseated != nil {
				payload["unseated"] = unseated
			}
			tournament := loadTournamentForSlots(store)
			stampSlotMinutes(payload, comp, tournament)
			stampNamesHidden(payload, v)
			stampDrawHidden(comp, tournament)
			return json.Marshal(payload)
		}

		// P2 (mp-9afd): collapse concurrent detail-view builds for the
		// same competition to O(1) per in-flight window. The key holds the
		// comp id, so parallel requests for different competitions are
		// independent, and the competition's write token as this request
		// found it, so a request that arrives after a write never joins a
		// build begun before it, and the audience (viewerFlightKey), so a
		// masked build is never shared with a caller who may read the names.
		key := viewerFlightKeyFor(fmt.Sprintf("competition:%s@%d", id, store.CompetitionWriteToken(id)), id, aud)
		res, err := sf.Do(key, acceptsGzip(c.Request), func() ([]byte, error) {
			return readCompetitionConsistently(store, id, build)
		})

		if errors.Is(err, errNotFound) {
			c.JSON(http.StatusNotFound, gin.H{"error": "not found"})
			return
		}
		serveSingleFlightJSON(c, hub, res, err)
	})
}
