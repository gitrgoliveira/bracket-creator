// Package mobileapp; see deps.go for the consumer-boundary interfaces
// that handlers depend on. The intent (per Slice 0 / NFR-002) is that
// handler code reaches the store, engine, and SSE hub through these
// minimal interfaces rather than the concrete `*state.Store`,
// `*engine.Engine`, and `*Hub` types; which makes handler-level tests
// cheap (no temp dirs, no real engine wiring) and confines the
// concrete-type blast radius to the constructor.
//
// The interface methods are deliberately the SMALLEST set each handler
// family needs; adding a method here is a deliberate "I want this
// callable from an unrelated handler" signal, not a default. Handler
// families that take these interfaces get methods added narrowly; the
// others take the concrete `*state.Store` directly. Concrete types in `internal/state` and
// `internal/engine` already satisfy these interfaces by structural
// match, so wiring stays drop-in (see server.go for the constructor).
package mobileapp

import (
	"os"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/gitrgoliveira/bracket-creator/internal/update"
)

// TournamentLoader is the consumer-boundary view of state.Store used by
// handlers that need to inspect the tournament-level configuration (e.g.
// Mode) without taking a dependency on the full store. *state.Store
// satisfies this interface by structural match.
type TournamentLoader interface {
	LoadTournament() (*state.Tournament, error)
}

// UpdateSource is what GET /api/update asks the update checker, one per
// process and shared by every open folder. *update.Checker satisfies it.
type UpdateSource interface {
	Status() update.Status
}

// DraftEstimator is the consumer-boundary view of engine.Engine used by the
// draft schedule estimator handler. *engine.Engine satisfies this interface.
type DraftEstimator interface {
	EstimateDraft(comp *state.Competition, tournament *state.Tournament, participants int) (engine.DraftEstimate, error)
}

// KnockoutDrafter is the consumer-boundary view of engine.Engine used by the
// handler behind the Knockout qualifiers table. *engine.Engine satisfies it.
type KnockoutDrafter interface {
	DraftKnockout(comp *state.Competition, participants int, seedRanks []int) (engine.DraftKnockout, error)
}

// CompetitionLoader is the consumer-boundary view of state.Store for a
// handler that reads only the competition record (the draw review's routes,
// to answer 404 for an unknown competition). *state.Store satisfies it.
type CompetitionLoader interface {
	LoadCompetition(id string) (*state.Competition, error)
}

// DrawReviewEngine is the consumer-boundary view of engine.Engine used by the
// draw review handlers (handlers_draw_review.go): the dojo separation summary,
// the swap suggestions, the swap candidates and the swap itself.
// *engine.Engine satisfies it.
type DrawReviewEngine interface {
	DojoSeparationFor(comp *state.Competition) ([]engine.DojoMeeting, error)
	SwapSuggestionsFor(comp *state.Competition) (*engine.SwapSuggestions, error)
	SwapCandidatesFor(compID, pickID string) (*engine.SwapCandidates, error)
	SwapDrawPlaces(compID string, req engine.SwapRequest) (*engine.SwapResult, error)
}

// CalendarPlanner is the consumer-boundary view of engine.Engine used by the
// tournament schedule calendar handlers. *engine.Engine satisfies this interface.
type CalendarPlanner interface {
	TournamentCalendar() (*engine.TournamentCalendarResult, error)
	PlaceCompetition(comp *state.Competition, tournament *state.Tournament) engine.CompetitionPlacement
	// PlacementsOnDate places every other competition on the same day as date.
	PlacementsOnDate(tournament *state.Tournament, date, excludeID string) ([]engine.CalendarCompetition, error)
	// RetimePreview is the dry run of moving a drawn competition's matches.
	RetimePreview(oldComp, newComp *state.Competition) (engine.RetimeOutcome, error)
}

// CalendarStore is the consumer-boundary view of state.Store used by the
// tournament schedule calendar handlers and by loadCalendarPace, which reads
// today's matches for both calendars. *state.Store satisfies this interface.
type CalendarStore interface {
	LoadTournament() (*state.Tournament, error)
	ListCompetitions() ([]string, error)
	LoadCompetition(id string) (*state.Competition, error)
	LoadPoolMatches(id string) ([]state.MatchResult, error)
	LoadBracket(id string) (*state.Bracket, error)
	LoadCompetitorStatus(compID string) (map[string]domain.CompetitorStatus, error)
}

// CompetitionStore is the consumer-boundary view of state.Store used by
// handler families that need to read/write competition-level data
// (config.md, pools, brackets, schedule). Methods are added here only as
// real handler call sites need them; see server.go for the constructor
// that wires `*state.Store` through this interface.
//
// Consumers: handlers_match*.go (the score endpoint included), handlers_decision.go,
// handlers_lineup.go, handlers_squad.go and handlers_score_events.go. The
// other handler families take the concrete `*state.Store` directly;
// `*state.Store` also implements this interface, so either can be passed.
type CompetitionStore interface {
	// LoadCompetition returns the competition record, or (nil, nil) when
	// no record exists for this ID. Mirrors state.Store.LoadCompetition.
	LoadCompetition(id string) (*state.Competition, error)
	// LoadPoolMatches returns the pool-match results for compID.
	LoadPoolMatches(id string) ([]state.MatchResult, error)
	// LoadBracket returns the elimination bracket for compID.
	LoadBracket(id string) (*state.Bracket, error)
	// MatchStatusByID returns the status of one match (pool → bracket →
	// bronze) without the deep copy the Load* methods make. Mirrors
	// state.Store.MatchStatusByID.
	MatchStatusByID(compID, matchID string) (state.MatchStatus, bool, error)
	// MatchSidesByID returns the stored (sideA, sideB, sideAID, sideBID)
	// pairing for one match (pool → bracket → bronze) without the deep copy
	// the Load* methods make. Mirrors state.Store.MatchSidesByID. Used to
	// backfill a score payload's sides/ids ahead of the request-boundary
	// legacy-hantei fold and the hantei mark-placement validation, both of
	// which run before the engine's own reconcileSides/backfillMatchIdentity
	// backfill. sideAID/sideBID are "" for a bracket side that is not a
	// resolved competitor yet (a bye slot or an unresolved feeder).
	MatchSidesByID(compID, matchID string) (sideA, sideB, sideAID, sideBID string, found bool, err error)
	// LoadCompetitorStatus returns the competition's eligibility records,
	// keyed by participant id. Mirrors state.Store.LoadCompetitorStatus; a
	// match write reads it to stamp the withdrawal it pushes
	// (stampWithdrawnStatus).
	LoadCompetitorStatus(compID string) (map[string]domain.CompetitorStatus, error)
}

// MatchHistoryStore is what the match-history read needs (bc-mrgc,
// RegisterMatchHistoryHandler): the competition and the match, to answer 404
// for one that does not exist, and the match's history itself. Mirrors
// state.Store.
type MatchHistoryStore interface {
	LoadCompetition(id string) (*state.Competition, error)
	MatchStatusByID(compID, matchID string) (state.MatchStatus, bool, error)
	LoadMatchHistory(compID, matchID string) ([]state.MatchHistoryEntry, error)
}

// ScoringEngine is the consumer-boundary view of engine.Engine used by
// the match-score handler family. Pre-Slice-0 the handlers held a
// concrete `*engine.Engine`, which forced any handler test to spin up
// the full engine + store stack. The interface lets handler tests stub
// these calls independently.
//
// Consumers (current): handlers_match*.go, handlers_decision.go.
type ScoringEngine interface {
	// RecordMatchResult applies the given result to the pool match (or
	// falls through to the bracket match) for compID/matchID. Mirrors
	// engine.Engine.RecordMatchResult.
	RecordMatchResult(compID string, matchID string, result *state.MatchResult) error
	// RecordMatchResultWithIneligibility is the variant used by the
	// score handler when the request may have recorded a kiken or
	// fusenpai decision. The returned CompetitorStatus is non-nil only
	// when a new ineligibility was persisted; the handler uses that to
	// drive the competitor-status-updated SSE broadcast (T085/T092).
	// opts is variadic engine.ForceOptions (bc-kcdg): omit it for the
	// pre-existing behaviour (force=false, no reopen list wanted), or pass
	// one to bypass the downstream-knockout-correction guard
	// (engine.DownstreamKnockoutPlayedError, raised by a knockout correction
	// or by a pool correction that moves a qualifier the knockout already
	// played) and collect the IDs of any bracket match reopened as a result.
	RecordMatchResultWithIneligibility(compID string, matchID string, result *state.MatchResult, opts ...engine.ForceOptions) (*domain.CompetitorStatus, error)
	// RecordMatchResultWithIneligibilityTx is the tx-aware twin used by
	// the score handler under WithTransaction (T156). Same return shape
	// as RecordMatchResultWithIneligibility; calls flow through the
	// supplied StoreTx so the match-write + ineligibility-write +
	// lineup-freeze all commit under one lock acquire. opts: see
	// RecordMatchResultWithIneligibility above.
	RecordMatchResultWithIneligibilityTx(tx state.StoreTx, compID, matchID string, result *state.MatchResult, opts ...engine.ForceOptions) (*domain.CompetitorStatus, error)
	// StartMatchTx is the FR-035 eligibility gate for the
	// scheduled → running transition. Returns
	// *engine.IneligibleCompetitorError when a participant is marked
	// ineligible by a *different* match. The undo path (re-scoring a
	// match that itself created the ineligibility) is permitted.
	// Score handler wraps fought/hikiwake submissions with this.
	// skipCourtGate (bc-adna) leaves the in-competition court check out
	// when true (a write that does not move the match into running, or a
	// forceCourt start), while the sides gate still runs.
	StartMatchTx(tx state.StoreTx, compID, matchID string, skipCourtGate bool) error
	// CheckStartAfterSendBack is the start check (bc-stpf, GET
	// .../start-check): would starting matchID be refused for its status,
	// court or competitors once the bout running on court is sent back? It
	// runs the same sides gate as StartMatchTx with that court's running
	// bout left out, writes nothing and takes no lock. Returns nil when none
	// of those checks refuses it; the real start still judges again; typed
	// errors *engine.NotFoundError, *engine.MatchNotScheduledError,
	// *engine.MatchOnOtherCourtError, or *engine.IneligibleCompetitorError
	// on refusal; any other error (a store load error) comes back as it is
	// and the handler answers it as a 500.
	CheckStartAfterSendBack(compID, matchID, court string) error
	// RecordScoreEventsTx is the score-events door (bc-evts): it logs the
	// taps it takes, replays the match's log and writes the derived match,
	// under the caller's transaction. Mirrors engine.Engine.RecordScoreEventsTx.
	RecordScoreEventsTx(tx state.StoreTx, compID, matchID string, req engine.ScoreEventsRequest) (*engine.ScoreEventsResult, error)
	// CheckCrossCompCourtBusyOnStart checks whether the court for matchID
	// is already occupied by a running match in a different competition,
	// for a score write that moves matchID into running (writeStatus
	// running, stored status not running; any other write is not judged,
	// bc-adna). Must be called before entering WithTransaction to avoid a
	// deadlock (store.RunningMatchOnCourt acquires read locks on other
	// competitions; calling it while holding a write lock risks a circular
	// wait), under the court-exclusivity lock.
	CheckCrossCompCourtBusyOnStart(compID, matchID string, writeStatus state.MatchStatus) error
	// RecordDecision auto-fills the scoreline + winner from the
	// decision/decisionBy/encho triple and persists the result. When the
	// prior result on the match already carried a kiken/fusenpai decision
	// the write replaces it with no confirm and changes no other match.
	// Since bc-twin this is a thin WithTransaction shim over
	// RecordDecisionTx (the canonical body); NEVER call it from inside an
	// existing WithTransaction, the per-comp lock is not reentrant.
	RecordDecision(compID, matchID, decision, decisionBy, decisionReason string, encho *state.EnchoMetadata, modifiedAt ...int64) (*state.MatchResult, *domain.CompetitorStatus, error)
	// RecordDecisionTx is the canonical implementation RecordDecision
	// delegates to. Used directly by the decision handler under
	// WithTransaction (T156) so the sides lookup, T105 check, match
	// write, and eligibility-restore-on-undo all commit under ONE per-comp
	// lock acquire. Same contract as RecordDecision; calls flow through the
	// supplied StoreTx.
	RecordDecisionTx(tx state.StoreTx, compID, matchID, decision, decisionBy, decisionReason string, encho *state.EnchoMetadata, modifiedAt ...int64) (*state.MatchResult, *domain.CompetitorStatus, error)
	// RecordDecisionTxWithOptions is RecordDecisionTx's bc-kcdg-aware twin
	// (bc-cse finding 5): kcdgOpts is the authorization for the
	// bc-kcdg downstream-knockout-correction guard the underlying bracket
	// write applies (engine.DownstreamKnockoutPlayedError, HTTP 409
	// downstream_knockout_played) -- the decision handler's
	// forceDownstreamReopen field maps to kcdgOpts.Force.
	// kcdgOpts.Reopened, when non-nil, is populated with the ids of every
	// bracket match the write forced open, mirroring
	// RecordMatchResultWithIneligibility(Tx).
	RecordDecisionTxWithOptions(tx state.StoreTx, compID, matchID, decision, decisionBy, decisionReason string, encho *state.EnchoMetadata, kcdgOpts engine.ForceOptions, modifiedAt ...int64) (*state.MatchResult, *domain.CompetitorStatus, error)
	// MaybeAutoCompletePools transitions the competition's status to
	// "complete" when every pool match is done, or injects supplementary
	// ippon-shobu tiebreaker matches when ties are detected. It runs one
	// check BEFORE those: a competition still draw-ready that now holds a
	// recorded result (a match left running or completed) is STARTED, and
	// returns engine.AutoCompleteStarted when nothing else followed, so a
	// score from the shiaijo view starts the competition just as
	// POST .../start does. Mirrors engine.Engine.MaybeAutoCompletePools.
	MaybeAutoCompletePools(compID string) (engine.AutoCompleteOutcome, error)
	// MaybeAutoCompletePoolsAfterWrite is the same check for a door that has
	// just written the given matches: once a mixed competition is in its
	// knockout it skips the pool pass unless one of them is a completed pool
	// match. Mirrors engine.Engine.MaybeAutoCompletePoolsAfterWrite.
	MaybeAutoCompletePoolsAfterWrite(compID string, written ...state.MatchResult) (engine.AutoCompleteOutcome, error)
	// UpdateMatchCourt reassigns a match to a different court. Mirrors
	// engine.Engine.UpdateMatchCourt.
	UpdateMatchCourt(compID string, matchID string, newCourt string, mv engine.CourtMove) error
	// UpdateMatchTime updates a match's scheduledAt. Mirrors
	// engine.Engine.UpdateMatchTime.
	UpdateMatchTime(compID string, matchID string, scheduledAt string) error
	// MaybeAdvanceKachinuki runs the post-score advancement for a
	// kachinuki ("winner-stays-on") team match. No-op for non-kachinuki
	// competitions. Returns (advanced, postLog, err): postLog is the full
	// bout log AFTER the appended pairing when advanced is true, so the
	// caller echoes it, with the stamps the advance left, without re-reading
	// the match. Mirrors engine.Engine.MaybeAdvanceKachinuki. FR-044, T135.
	MaybeAdvanceKachinuki(compID, matchID string) (bool, *engine.KachinukiAdvance, error)
}

// CompetitorStatusStore is the consumer-boundary view of state.Store
// used by handlers_eligibility.go. Mirrors the LoadCompetitorStatus /
// SetCompetitorStatus methods on *state.Store.
type CompetitorStatusStore interface {
	LoadCompetitorStatus(compID string) (map[string]domain.CompetitorStatus, error)
	SetCompetitorStatus(compID string, status domain.CompetitorStatus) error
}

// EligibilityEngine is the consumer-boundary view of engine.Engine
// used by the reinstate handler. Separated from ScoringEngine because
// reinstatement is an eligibility concern, not a scoring concern.
type EligibilityEngine interface {
	ReinstateCompetitor(compID, playerID string) (*domain.CompetitorStatus, error)
	// MaybeAutoCompletePools is the general auto-complete pass, which a lifted
	// bar owes every competition because it can change who qualifies from a
	// pool. It reopens only a finished league, whose drawn tie-break bout
	// decided no place only because both its sides, each alone in its run, were
	// barred and owes its fight again once one can fight, so the league goes
	// back into match play.
	MaybeAutoCompletePools(compID string) (engine.AutoCompleteOutcome, error)
}

// TeamLineupStore is the consumer-boundary view of state.Store used by
// handlers_lineup.go (Slice 7.B / T127). Mirrors the LoadTeamLineups /
// SetTeamLineup / DeleteTeamLineup methods on *state.Store.
//
// The handler also needs the competition's TeamSize to drive
// TeamLineup.ValidatePositions (position-key validity only, no
// completeness/vacancy rule), so it composes this interface with
// CompetitionStore at the registration site rather than promoting
// LoadCompetition into this minimal store interface; same pattern
// the other handler families use.
type TeamLineupStore interface {
	LoadTeamLineups(compID string) (map[string]domain.TeamLineup, error)
	SetTeamLineup(compID string, lineup domain.TeamLineup, teamSize int) error
	DeleteTeamLineup(compID, teamID string, round int) error
	// DeleteTeamLineupForMatch is the match-scoped twin added for
	// per-match lineups (mp-825).
	DeleteTeamLineupForMatch(compID, teamID, matchID string) error
	// RemoveTeamLineupAt takes a lineup away ordered by the removal's own
	// stamp (0: as it lands), reporting whether one was taken (m1, m8).
	RemoveTeamLineupAt(compID, teamID, matchID string, round int, at int64) (bool, error)
}

// LineupEngine is the consumer-boundary view of engine.Engine used by the
// public lineup reads in handlers_lineup.go: which lineup a team fields at a
// match, and where it was saved (engine.Engine.LineupInForce, which owns the
// rule); and a kachinuki encounter's two queues of fighters not yet retired
// (engine.Engine.KachinukiRoster, read through the same call the advance
// appends the next pairing from); and, for the lineup panel, the places of a
// kachinuki lineup form the server would fill by member number
// (engine.Engine.KachinukiFieldedPlaces, the same fill every kachinuki reader
// seats from).
type LineupEngine interface {
	LineupInForce(compID, teamID, matchID string) (engine.InForceLineup, error)
	KachinukiRoster(compID, matchID string) (engine.KachinukiRoster, error)
	KachinukiFieldedPlaces(compID, teamID, matchID string, form domain.TeamLineup) (map[domain.Position]string, error)
	// The two reads as a draft whose draw is hidden from the caller answers
	// them (bc-drpb): the same competition in setup, where no match is held.
	KachinukiRosterBeforeDraw(compID, matchID string) (engine.KachinukiRoster, error)
	KachinukiFieldedPlacesBeforeDraw(compID string, form domain.TeamLineup) (map[domain.Position]string, error)
}

// SquadStore is the consumer-boundary view of state.Store used by
// handlers_squad.go (bc-tmid pass 1, clearing added bc-pnum): a team's
// squad, the people on it, each with a stable id and a display index
// (domain.TeamMember), kept in its own per-competition file rather than in
// Player.Metadata. Mirrors the LoadSquads / AddTeamMemberAs /
// RenameTeamMember / ClearTeamMemberName methods on *state.Store.
type SquadStore interface {
	LoadSquads(compID string) (map[string][]domain.TeamMember, error)
	// The adds take the member's id the device minted ("" mints one) and
	// report whether they created it: false for a resend of an add that
	// landed, answered as stored (bc-evts stage 3 review 2, R1).
	AddTeamMemberAs(compID, teamID, memberID, name string) (domain.TeamMember, bool, error)
	AddTeamMemberAsUpTo(compID, teamID, memberID, name string, limit int) (domain.TeamMember, bool, error)
	// The three name writers answer with the member as written, carrying the
	// server stamp that write gave it (domain.TeamMember.ModifiedAt).
	RenameTeamMember(compID, teamID, memberID, newName string) (domain.TeamMember, error)
	NameUnnamedTeamMember(compID, teamID, memberID, newName string) (domain.TeamMember, error)
	ClearTeamMemberName(compID, teamID, memberID string) (domain.TeamMember, error)
}

// Broadcaster is the consumer-boundary view of *Hub used by handlers
// that fire SSE events on successful mutations. Defined as an interface
// so handler tests can supply a recording stub instead of running a
// real SSE hub with subscriber goroutines.
//
// Consumers: the decision, daihyosen, eligibility, league tie-break,
// lineup, match, participants, registration, score-events and squad
// handler files. *Hub satisfies this interface by structural match.
type Broadcaster interface {
	// Broadcast publishes the given event payload to every active SSE
	// subscriber. Mirrors Hub.Broadcast.
	Broadcast(eventType EventType, data any)
}

// CourtControlStore is the consumer-boundary view of state.Store the court
// control registry (court_control.go) reads court-control.json and the
// tournament's shiaijo through (bc-sseq FR9). *state.Store satisfies it.
type CourtControlStore interface {
	TournamentLoader
	LoadCourtControl() state.CourtControl
	SaveCourtControl(c state.CourtControl, listed []string) error
	ClearCourtControl() error
}

// CourtControls is the consumer-boundary view of the court control registry:
// which court console tab runs each shiaijo, and whether a court console's
// write has the court's standing. The claim routes (handlers_court_control.go),
// the score and decision doors (which call WriteStanding through
// judgeCourtStanding in write_tag.go), and the whole-tournament replacements
// (a new tournament, a full restore) reach it through this.
// *courtControlRegistry satisfies it.
type CourtControls interface {
	// Look is the shiaijo's control as any caller sees it.
	Look(court string) (CourtControlAnswer, error)
	// Claim is the claim route's PUT: a claim, a heartbeat or a take.
	Claim(req CourtClaim) (CourtControlAnswer, error)
	// Release is the claim route's DELETE: it frees the shiaijo only when
	// the tab holds it and names the current page load.
	Release(court, tabID, pageID string) (CourtControlAnswer, error)
	// WriteStanding reports whether a court console's write has the court's
	// standing: true when the write's tablet runs the shiaijo and the write was
	// made at or after the standing's start. A write naming a shiaijo nobody
	// holds, from a tab and a tablet on neither displaced list, claims it
	// first when the tab holds no other shiaijo, or answers true without
	// recording a hold when the tab already holds another shiaijo. Called by
	// the score and decision doors (judgeCourtStanding, write_tag.go) in the
	// write's transaction.
	WriteStanding(court, tabID, deviceID string, stamp int64) (bool, error)
	// Clear frees every shiaijo and forgets both displaced lists: the whole
	// tournament was replaced.
	Clear() error
}

// CompetitionTransactor is the consumer-boundary view of
// state.Store.WithTransaction used by handler families that need to
// commit multiple file mutations under one per-comp lock acquire
// (T155/T156). Kept as a single-method interface deliberately;
// handlers that ALSO need read access compose this with the
// CompetitionStore / TeamLineupStore / etc. interfaces at the
// registration site, same pattern the other handler families use.
//
// Consumers: handlers_lineup.go (the PUT, T156); handlers_match*.go
// (score, mp-95mg, wraps WithCourtExclusivityLock + WithTransaction);
// handlers_decision.go (decision, T156); handlers_score_events.go.
type CompetitionTransactor interface {
	// WithTransaction runs fn under the per-competition write lock for
	// compID. fn receives a state.StoreTx handle whose methods skip
	// re-locking; the lock is released on return (success or error).
	// Mirrors state.Store.WithTransaction.
	WithTransaction(compID string, fn func(tx state.StoreTx) error) error
	// WithCourtExclusivityLock runs fn under the store's court-exclusivity
	// mutex, which must be acquired BEFORE any per-comp lock. Use this to
	// wrap a cross-competition court-busy check + WithTransaction pair so
	// two concurrent match-starts on the same court in different
	// competitions can't both pass the check before either commits (TOCTOU).
	// Mirrors state.Store.WithCourtExclusivityLock.
	WithCourtExclusivityLock(fn func() error) error
}

// KachinukiOpenerSeater seats bout 1 of a team's running kachinuki matches with
// the fighters its lineup in force names, after a lineup or team-member write
// (operator decision K1 (c), engine/kachinuki_opener.go), and returns the ids of
// the matches it changed. *engine.Engine satisfies it.
type KachinukiOpenerSeater interface {
	ReseatKachinukiOpeners(compID, teamID string) ([]string, error)
}

// KachinukiLineupKeeper is a KachinukiOpenerSeater that also carries a lineup
// save, in the save's transaction, onto the lineups kachinuki matches started
// with: a change stamped before a match's start reaches it whenever it arrives
// (engine/kachinuki_opener.go). *engine.Engine satisfies it.
type KachinukiLineupKeeper interface {
	KachinukiOpenerSeater
	FollowLineupSave(tx state.StoreTx, comp *state.Competition, saved domain.TeamLineup, changed []domain.Position) ([]string, error)
	// UsePreviousLineupAt takes a match's own lineup away, ordered by the
	// removal's own stamp (0: as it lands); on a kachinuki match that has
	// started it keeps the lineup in force then as the match's own. It
	// reports whether anything in force changed.
	UsePreviousLineupAt(compID, teamID, matchID string, at int64) (bool, error)
}

// PrefixStore is what ReassignRestoredPrefixes reads and writes: a restored
// competition's settings, saved under the rename lock like every other
// uniqueness check. *state.Store satisfies it.
type PrefixStore interface {
	WithCompetitionRenameLock(fn func() error) error
	LoadCompetition(id string) (*state.Competition, error)
	SaveCompetition(comp *state.Competition) error
}

// PrefixEngine is what a number prefix reassignment asks the engine: whether
// a prefix collides, a fresh one, and the renumbering that follows it.
// *engine.Engine satisfies it.
type PrefixEngine interface {
	CheckUniqueCompFields(name, numberPrefix, excludeID string) error
	DefaultNumberPrefixFor(name, id string) (string, error)
	RenumberCompetitors(compID string) (bool, error)
}

// RequeueEngine is what ResolveRestoredRequeues calls on the engine to send
// a restored running match back to the queue.
// *engine.Engine satisfies it.
type RequeueEngine interface {
	RevertMatchToQueue(compID, matchID string, opts ...engine.ForceOptions) error
}

// LotsResetEngine is what the lots reset's finished-league warning asks of the
// engine: a dry run of whether clearing the lots would reopen the league.
// *engine.Engine satisfies it.
type LotsResetEngine interface {
	LotsResetReopensLeague(tx state.StoreTx, compID string) (bool, error)
}

// RestoreEngine combines what restore needs from the engine: number prefix
// reassignment and returning restored running matches to the queue.
// *engine.Engine satisfies it.
type RestoreEngine interface {
	PrefixEngine
	RequeueEngine
}

// PendingPrefixStore adds prefixes-pending.json, the list a restore leaves of
// the competitions still waiting for a new prefix (ResolveRestoredPrefixes).
type PendingPrefixStore interface {
	PrefixStore
	PrefixesPending() ([]string, error)
	RemovePrefixesPending(ids []string) error
}

// PendingRequeueStore adds requeue-pending.json, the list a restore leaves of
// matches that were running in the backup and must be returned to the queue.
// *state.Store satisfies it.
type PendingRequeueStore interface {
	RequeuePending() (map[string][]string, error)
	RemoveRequeuePending(compID string, matchIDs []string) error
}

// BackupStore is what handlers_backup.go reaches in the store: snapshots,
// the restore and its plan, and the copies kept in backups/.
// *state.Store satisfies it.
type BackupStore interface {
	PendingPrefixStore
	PendingRequeueStore
	Snapshot(scope state.SnapshotScope, compID string) (state.Snapshot, error)
	PlanRestore(req state.RestoreRequest) (state.RestorePlan, error)
	Restore(req state.RestoreRequest) (state.RestorePlan, error)
	SaveBackupFile(kind state.BackupKind, scope state.SnapshotScope, at time.Time, data []byte) (string, error)
	ListBackupFiles() ([]state.BackupFile, error)
	OpenBackupFile(name string) (*os.File, error)
	DeleteBackupFile(name string) error
	// LoadTournament names a competition backup after its tournament.
	LoadTournament() (*state.Tournament, error)
}
