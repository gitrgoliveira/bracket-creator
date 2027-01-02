package state

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// notPersistedInPoolCSV lists the MatchResult fields a pool/league match does
// NOT keep on disk, each with the reason it is legitimately transient. Every
// other field must survive a save/reload, and TestPoolMatchRoundTripIsComplete
// fails on any field that is neither.
//
// This exists because the two match stores persist by different mechanisms and
// only one of them fails loudly. bracket.json is json.Marshal over the struct,
// so a new BracketMatch field is persisted the moment it is declared. A pool
// match is written column by column from poolMatchColumns, so a new
// MatchResult field is persisted only if someone appends an entry for it, and
// NOTHING breaks when they do not. The table removed the drift BETWEEN the
// header, the row and the read; it cannot notice a field that never got a
// column at all, which is what this guard is for.
//
// That is not hypothetical: DecisionBy, DecisionReason, Encho and ModifiedAt
// were all lost on restart for pool matches while the bracket kept them. The
// withdrawal audit trail (who called the kiken, and why) survived until the
// next restart and no further; a match fought on in overtime came back with no
// record of it; and ModifiedAt's absence is why the timestamp last-write-wins
// guard could not run on the pool path at all, since it had no stored stamp to
// compare against.
//
// Adding a field to MatchResult now forces a decision here, in the open.
var notPersistedInPoolCSV = map[string]string{
	"Rev": "per-session write counter: orders writes WITHIN one client session " +
		"to discard an out-of-order reconnect flush. It is meaningless once the " +
		"result has landed, and meaningless to a different session.",
	"RevSession": "identifies the client session Rev counts within; same reason.",
	"QueuePosition": "derived on read from court and scheduled time " +
		"(CourtQueuePositions), never authored, so persisting it would create a " +
		"second source of truth that could disagree with the schedule.",
	"IneligibleSides": "request-time-only annotation (bc-cse), stamped by " +
		"mobileapp.annotateEligibility on the served copy from the " +
		"competitor-status store, never authored onto the object a write " +
		"persists -- same discipline as QueuePosition above.",
	"WithdrawnStatus": "request-time-only annotation stamped with IneligibleSides " +
		"by mobileapp.annotateEligibility on the served copy, from the " +
		"competitor-status store; never persisted, same discipline.",
	"WinnerSide": "derived: the winner name compared against SideA/SideB.",
	"ClearsWithdrawal": "request-only flag set by the /score handler from the " +
		"body's clearWithdrawal: it tells THIS write to replace a recorded " +
		"withdrawal (engine.KeepsWithdrawalRuling). Once the write lands the " +
		"stored decision says what happened, so persisting the flag would " +
		"make a later write read as a removal it never asked for.",
	"SubResultsRaw": "the SubResults cell's UNPARSED bytes, retained only when " +
		"that cell failed to parse so the whole-file rewrite cannot destroy an " +
		"organiser's malformed edit. It has no column of its own because it IS " +
		"the SubResults column: the put writes it back into that cell while the " +
		"encounter is empty. A round trip of a VALID fixture therefore never " +
		"carries it, which is the point.",
	"SubResultsUnreadable": "derived on read from the same parse failure that " +
		"fills SubResultsRaw, and carried to the SPA so the operator sees which " +
		"match lost its bouts. Derived state, not a column, exactly like " +
		"QueuePosition and WinnerSide.",
	"Changed": "request-only (bc-mrgc): the groups THIS write changes, the " +
		"merge's input (engine.mergeMatchWrite). Once the write lands the " +
		"stored match and its GroupStamps say what changed; persisting it " +
		"would make a later write that names nothing read as one that does.",
	"WriteDoor": "request-only (bc-mrgc): the endpoint a write came through, " +
		"for its match history entry, which is where it is kept.",
	"WriteID": "request-only (bc-evts F1): the client's id for this write, kept " +
		"on the baseline it leaves in the score event log, which is where a " +
		"resend is recognised.",
	"Basis": "request-only (bc-evts): what the writer had in view, kept on the " +
		"baseline it leaves in the score event log.",
	"WriteSession": "request-only (bc-evts S8 b): the writer's event session, " +
		"kept on the baseline it leaves in the score event log.",
	"CourtStanding": "request-only (bc-sseq FR8): the court's standing, judged " +
		"by the door on arrival; the baseline the write leaves keeps it " +
		"(ScoreBaseline.Court), and ClearRequestFields drops it from every " +
		"stored copy.",
	"Merge": "the merge's report on THIS write (bc-mrgc), read by the history " +
		"writer and the handlers' heldGroups; the history file keeps it.",
	"HeldTeamResult": "a served copy's held summary (MatchResult.HoldTeamResult): " +
		"the public name mask fixes it before rewriting the bout rows, on the " +
		"copy a viewer read serves; every marshal of a stored match recomputes " +
		"it from the stored rows, so a stored copy would only go stale.",
	"TeamResultHeld": "says HeldTeamResult is set; served copies only, never stored.",
	"LineupWarning": "request-only (bc-evts stage 6 review 9, G1): what the " +
		"write's door tells the operator when a kachinuki start's kept lineup " +
		"could not be followed by a later match's carried lineup; answered as " +
		"`warning`, never stored.",
	"DecidedByHantei": "LEGACY READ-ONLY compatibility channel (models.go doc " +
		"comment above the field): the verdict is the domain.HanteiMark entry " +
		"in the winner's IpponsA/IpponsB, and writers must never set this flag. " +
		"It has no CSV column; a legacy YAML/pre-ruling load is the only path " +
		"that ever populates it, and normalization folds it into the mark on " +
		"read, so a fresh save/reload round trip legitimately never sees it " +
		"persist.",
}

// TestPoolMatchRoundTripIsComplete sweeps every exported MatchResult field,
// gives it a distinctive value, and checks it survives a save and a reload from
// a FRESH store (a reload through the same store would read the write-through
// cache and prove nothing).
func TestPoolMatchRoundTripIsComplete(t *testing.T) {
	dir := t.TempDir()
	s, err := NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, s.SaveCompetition(&Competition{ID: "c", Name: "C"}))

	// The fully-populated fixture is shared with the golden-bytes test, which
	// documents the "every persisted field non-zero" contract both rely on:
	// one fixture to update when a column is appended, not two that must agree.
	in := poolMatchesGoldenInput()[0]
	require.NoError(t, s.SavePoolMatches("c", []MatchResult{in}))

	fresh, err := NewStore(dir)
	require.NoError(t, err)
	loaded, err := fresh.LoadPoolMatches("c")
	require.NoError(t, err)
	require.Len(t, loaded, 1)
	got := loaded[0]

	// sweepFields (file_roundtrip_guards_test.go) is the shared sweep every CSV
	// guard uses, and it also asserts the allow-list names only real fields, so
	// a rename that strands an entry fails here rather than silently narrowing
	// what this test covers.
	sweepFields(t, "pool-matches.csv", in, got, notPersistedInPoolCSV)
}

// Files written before the columns existed must still load. The parser reads
// each trailing column behind a length guard, so an older row simply leaves the
// newer fields at their zero values rather than failing to parse.
func TestPoolMatchesReadsPreColumnFiles(t *testing.T) {
	dir := t.TempDir()
	s, err := NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, s.SaveCompetition(&Competition{ID: "c", Name: "C"}))

	// A 25-column row: the layout before DecisionBy/DecisionReason/Encho/ModifiedAt.
	legacy := "PoolName,MatchIdx,SideA,SideB,Winner,IpponsA,IpponsB,HansokuA,HansokuB," +
		"Decision,Status,Court,SubResults,ScheduledAt,ResultSource,Round,SideAID,SideBID," +
		"WinnerID,CorrectionReason,RepPlayerA,RepPlayerB,FlagsA,FlagsB,ReopenPending\n" +
		"Pool A,1,Kyoto,Osaka,Kyoto,M,K,0,0,,completed,B,,09:45,admin,3,id-a,id-b,id-a,,,,0,0,false\n"
	require.NoError(t, s.atomicWrite(s.compPath("c", "pool-matches.csv"), []byte(legacy), 0600))

	fresh, err := NewStore(dir)
	require.NoError(t, err)
	loaded, err := fresh.LoadPoolMatches("c")
	require.NoError(t, err)
	require.Len(t, loaded, 1)
	assert.Equal(t, "Kyoto", loaded[0].Winner, "the pre-existing columns still parse")
	assert.Empty(t, loaded[0].DecisionBy)
	assert.Nil(t, loaded[0].Encho)
	assert.Nil(t, loaded[0].Call, "a row from before the mark reads as not called")
	assert.Zero(t, loaded[0].ModifiedAt,
		"an unstamped legacy row must read as 0, which ApplyByTimestamp treats as always-applies")
}
