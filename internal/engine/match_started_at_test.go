package engine

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// The rule on its own, for every status a match can have had and can be left at.
func TestStartState_After(t *testing.T) {
	const (
		scheduled = state.MatchStatusScheduled
		running   = state.MatchStatusRunning
		completed = state.MatchStatusCompleted
	)
	for _, tc := range []struct {
		name      string
		was       startState
		now       state.MatchStatus
		endsPause bool
		at        int64
		ended     bool
	}{
		{name: "a start", was: startState{status: scheduled}, now: running, at: 50},
		{name: "a start with the answer", was: startState{status: scheduled}, now: running, endsPause: true, at: 50, ended: true},
		{name: "a start of a match with no status yet", was: startState{}, now: running, at: 50},
		{name: "a start of a waiting match that carried one", was: startState{scheduled, 7, true}, now: running, at: 50},
		{name: "a result on a waiting match", was: startState{status: scheduled}, now: completed, endsPause: true},
		{name: "a result on a waiting match that carried a start", was: startState{scheduled, 7, true}, now: completed},
		{name: "a score on a waiting match", was: startState{scheduled, 7, true}, now: scheduled, endsPause: true},
		{name: "a finish", was: startState{running, 7, true}, now: completed, at: 7, ended: true},
		{name: "a finish that says the pause is over", was: startState{running, 7, false}, now: completed, endsPause: true, at: 7},
		{name: "a change while running", was: startState{running, 7, false}, now: running, endsPause: true, at: 7},
		{name: "a change while running with no start kept", was: startState{status: running}, now: running},
		{name: "a send back", was: startState{running, 7, true}, now: scheduled},
		{name: "a correction", was: startState{completed, 7, true}, now: completed, at: 7, ended: true},
		{name: "a reopen", was: startState{completed, 7, true}, now: running, at: 7, ended: true},
		{name: "a reopen of a result entered without a start", was: startState{status: completed}, now: running, endsPause: true, at: 50},
		{name: "a reopen that waits in the queue", was: startState{completed, 7, true}, now: scheduled},
	} {
		t.Run(tc.name, func(t *testing.T) {
			at, ended := tc.was.after(tc.now, func() int64 { return 50 }, tc.endsPause)
			assert.Equal(t, tc.at, at)
			assert.Equal(t, tc.ended, ended)
		})
	}
}

func TestStartStampOf_FallsBackToTheClock(t *testing.T) {
	assert.Equal(t, int64(7), startStampOf(map[string]int64{state.GroupResult: 7}, 9))
	before := serverNowMs()
	assert.GreaterOrEqual(t, startStampOf(nil, 0), before)
}

// startedMatch is one match in one of the two stores.
type startedMatch struct {
	t     *testing.T
	eng   *Engine
	store *state.Store
	comp  string
	id    string
}

func (s startedMatch) read() state.MatchResult {
	s.t.Helper()
	ms, err := s.store.LoadPoolMatches(s.comp)
	require.NoError(s.t, err)
	for _, m := range ms {
		if m.ID == s.id {
			return m
		}
	}
	b, err := s.store.LoadBracket(s.comp)
	require.NoError(s.t, err)
	bm := b.MatchByID(s.id)
	require.NotNil(s.t, bm)
	return *bracketMatchAsResult(bm)
}

// is asserts the status, the start and the answer the match keeps.
func (s startedMatch) is(what string, status state.MatchStatus, at int64, ended bool) {
	s.t.Helper()
	m := s.read()
	assert.Equal(s.t, status, m.Status, "%s: status", what)
	assert.Equal(s.t, at, m.StartedAt, "%s: startedAt", what)
	assert.Equal(s.t, ended, m.EndedPause, "%s: endedPause", what)
}

// write records r and asserts its answer says what is stored.
func (s startedMatch) write(r *state.MatchResult, opts ForceOptions) {
	s.t.Helper()
	r.WriteDoor = DoorScore
	_, err := s.eng.RecordMatchResultWithIneligibility(s.comp, s.id, r, opts)
	require.NoError(s.t, err)
	m := s.read()
	assert.Equal(s.t, m.StartedAt, r.StartedAt, "the answer says the stored start")
	assert.Equal(s.t, m.EndedPause, r.EndedPause, "the answer says the stored answer")
}

func (s startedMatch) start(at int64, endsPause bool) {
	s.t.Helper()
	r := startWrite()
	r.ModifiedAt, r.Changed = at, []string{state.GroupResult}
	s.write(r, ForceOptions{StartOnly: true, EndsPause: endsPause})
}

func (s startedMatch) finish(at int64, opts ForceOptions) {
	s.t.Helper()
	s.write(&state.MatchResult{
		Status: state.MatchStatusCompleted, Winner: "Alice", WinnerID: "alice",
		IpponsA: []string{"M"}, IpponsB: []string{}, ModifiedAt: at,
	}, opts)
}

func (s startedMatch) withdraw(at int64) {
	s.t.Helper()
	_, _, err := s.eng.RecordDecision(s.comp, s.id, string(domain.DecisionKikenVoluntary), "shiro", "", nil, at)
	require.NoError(s.t, err)
}

// inBothStores runs the case on a league match and on a knockout one, the
// knockout one being the final, which feeds nothing.
func inBothStores(t *testing.T, run func(t *testing.T, m startedMatch)) {
	t.Helper()
	setup := func(t *testing.T, comp string, format string) startedMatch {
		eng, store, _ := setupTestEngine(t)
		require.NoError(t, store.SaveTournament(&state.Tournament{Name: "T", Courts: []string{"A", "B"}}))
		require.NoError(t, store.SaveCompetition(&state.Competition{ID: comp, Name: comp, Kind: "individual", Format: format, Courts: []string{"A", "B"}}))
		require.NoError(t, store.SaveParticipants(comp, []domain.Player{
			{ID: "alice", Name: "Alice", Dojo: "D1"}, {ID: "bob", Name: "Bob", Dojo: "D2"},
		}))
		return startedMatch{t: t, eng: eng, store: store, comp: comp}
	}
	t.Run("pool match", func(t *testing.T) {
		m := setup(t, "league", state.CompFormatLeague)
		m.id = "Pool A-0"
		require.NoError(t, m.store.SavePoolMatches(m.comp, []state.MatchResult{{
			ID: m.id, SideA: "Alice", SideAID: "alice", SideB: "Bob", SideBID: "bob", Court: "A", ScheduledAt: "10:00", Status: state.MatchStatusScheduled,
		}}))
		run(t, m)
	})
	t.Run("knockout match", func(t *testing.T) {
		m := setup(t, "knockout", state.CompFormatKnockout)
		m.id = "m-r1-0"
		require.NoError(t, m.store.SaveBracket(m.comp, &state.Bracket{Rounds: [][]state.BracketMatch{{{
			ID: m.id, SideA: "Alice", SideAID: "alice", SideB: "Bob", SideBID: "bob", Court: "A", ScheduledAt: "10:00", Status: state.MatchStatusScheduled,
		}}}}))
		run(t, m)
	})
}

func TestStartedAt_StartFinishCorrectReopen(t *testing.T) {
	inBothStores(t, func(t *testing.T, m startedMatch) {
		at := serverNowMs() - 60_000
		m.is("waiting", state.MatchStatusScheduled, 0, false)
		m.start(at, true)
		m.is("started", state.MatchStatusRunning, at, true)

		m.write(&state.MatchResult{Status: state.MatchStatusRunning, IpponsA: []string{"M"}, IpponsB: []string{}, ModifiedAt: at + 1000, Changed: []string{state.GroupPoints}}, ForceOptions{})
		m.is("a point", state.MatchStatusRunning, at, true)
		m.finish(at+2000, ForceOptions{})
		m.is("finished", state.MatchStatusCompleted, at, true)

		m.write(&state.MatchResult{
			Status: state.MatchStatusCompleted, Winner: "Bob", WinnerID: "bob", IpponsA: []string{}, IpponsB: []string{"K"},
			ModifiedAt: at + 3000, CorrectionReason: "wrong side",
		}, ForceOptions{})
		m.is("corrected", state.MatchStatusCompleted, at, true)
	})
	// Only a match a decision ended reopens.
	inBothStores(t, func(t *testing.T, m startedMatch) {
		at := serverNowMs() - 60_000
		m.start(at, true)
		m.withdraw(at + 1000)
		m.is("ended by a withdrawal", state.MatchStatusCompleted, at, true)
		require.NoError(t, reopenErr(m.eng, m.comp, m.id, "again"))
		m.is("reopened", state.MatchStatusRunning, at, true)

		// A restart reads both back.
		fresh, err := state.NewStore(m.store.GetFolder())
		require.NoError(t, err)
		m.store = fresh
		m.is("after a restart", state.MatchStatusRunning, at, true)
	})
}

func TestStartedAt_EndsPauseCountsOnlyOnTheStart(t *testing.T) {
	inBothStores(t, func(t *testing.T, m startedMatch) {
		at := serverNowMs() - 60_000
		m.start(at, false)
		m.write(&state.MatchResult{Status: state.MatchStatusRunning, IpponsA: []string{"M"}, IpponsB: []string{}, ModifiedAt: at + 1000}, ForceOptions{EndsPause: true})
		m.is("an answer on a score", state.MatchStatusRunning, at, false)
		m.finish(at+2000, ForceOptions{EndsPause: true})
		m.is("an answer on the finish", state.MatchStatusCompleted, at, false)
	})
}

func TestStartedAt_SendBackDropsBoth(t *testing.T) {
	inBothStores(t, func(t *testing.T, m startedMatch) {
		m.start(serverNowMs()-60_000, true)
		require.NoError(t, m.eng.RevertMatchToQueue(m.comp, m.id))
		m.is("sent back", state.MatchStatusScheduled, 0, false)

		again := serverNowMs() + 1000
		m.start(again, false)
		m.is("started again without the answer", state.MatchStatusRunning, again, false)
		require.NoError(t, m.eng.RevertMatchToQueue(m.comp, m.id))
		again = serverNowMs() + 2000
		m.start(again, true)
		m.is("started again with it", state.MatchStatusRunning, again, true)
	})
}

func TestStartedAt_CourtMove(t *testing.T) {
	inBothStores(t, func(t *testing.T, m startedMatch) {
		at := serverNowMs() - 60_000
		m.start(at, true)
		m.finish(at+1000, ForceOptions{})
		require.NoError(t, m.eng.UpdateMatchCourt(m.comp, m.id, "B", CourtMove{}))
		m.is("a finished match moved", state.MatchStatusCompleted, at, true)
	})
	inBothStores(t, func(t *testing.T, m startedMatch) {
		m.start(serverNowMs()-60_000, true)
		require.NoError(t, m.eng.UpdateMatchCourt(m.comp, m.id, "B", CourtMove{StopsRunning: true}))
		m.is("a running match moved", state.MatchStatusScheduled, 0, false)
	})
}

func TestStartedAt_ResultEnteredWithoutAStart(t *testing.T) {
	inBothStores(t, func(t *testing.T, m startedMatch) {
		m.finish(serverNowMs()-60_000, ForceOptions{EndsPause: true})
		m.is("entered on a waiting match", state.MatchStatusCompleted, 0, false)
	})
	inBothStores(t, func(t *testing.T, m startedMatch) {
		m.withdraw(serverNowMs() - 60_000)
		m.is("a withdrawal in a waiting match", state.MatchStatusCompleted, 0, false)

		before := serverNowMs()
		require.NoError(t, reopenErr(m.eng, m.comp, m.id, "not over"))
		got := m.read()
		assert.Equal(t, state.MatchStatusRunning, got.Status)
		assert.GreaterOrEqual(t, got.StartedAt, before, "it starts with the reopen")
		assert.Equal(t, got.GroupStamp(state.GroupResult), got.StartedAt, "at the reopen's own stamp")
		assert.False(t, got.EndedPause)
	})
}

func TestStartedAt_Decision(t *testing.T) {
	inBothStores(t, func(t *testing.T, m startedMatch) {
		at := serverNowMs() - 60_000
		m.start(at, true)
		got, _, err := m.eng.RecordDecision(m.comp, m.id, string(domain.DecisionKikenVoluntary), "shiro", "", nil, at+1000)
		require.NoError(t, err)
		m.is("a withdrawal in a started match", state.MatchStatusCompleted, at, true)
		assert.Equal(t, at, got.StartedAt, "the answer says it")
		assert.True(t, got.EndedPause)
	})
	inBothStores(t, func(t *testing.T, m startedMatch) {
		_, _, err := m.eng.RecordDecision(m.comp, m.id, string(domain.DecisionFusenpai), "shiro", "", nil, serverNowMs()-1000)
		require.NoError(t, err)
		m.is("a no-show in a waiting match", state.MatchStatusCompleted, 0, false)
	})
}

// The rollback of a refused write puts back what the match kept before it.
func TestStartedAt_Rollback(t *testing.T) {
	inBothStores(t, func(t *testing.T, m startedMatch) {
		at := serverNowMs() - 60_000
		restore := func(prior state.MatchResult) {
			require.NoError(t, m.store.WithTransaction(m.comp, func(tx state.StoreTx) error {
				m.eng.rollbackMatchResultTx(tx, m.comp, m.id, &prior)
				return nil
			}))
		}
		waiting := m.read()
		m.start(at, true)
		started := m.read()
		restore(waiting)
		m.is("a start rolled back", state.MatchStatusScheduled, 0, false)
		restore(started)
		m.is("a send back rolled back", state.MatchStatusRunning, at, true)
	})
}

// A client's write never carries the stored fields in, whatever built it.
func TestStartedAt_ThePayloadIsNeverStored(t *testing.T) {
	inBothStores(t, func(t *testing.T, m startedMatch) {
		at := serverNowMs() - 60_000
		r := startWrite()
		r.ModifiedAt, r.StartedAt, r.EndedPause = at, 12, true
		m.write(r, ForceOptions{StartOnly: true})
		m.is("a start naming its own", state.MatchStatusRunning, at, false)
		m.write(&state.MatchResult{
			Status: state.MatchStatusCompleted, Winner: "Alice", WinnerID: "alice", IpponsA: []string{"M"}, IpponsB: []string{},
			ModifiedAt: at + 1000, StartedAt: 13, EndedPause: true,
		}, ForceOptions{})
		m.is("a finish naming its own", state.MatchStatusCompleted, at, false)
	})
}

// The reopen that lands a match back in the queue (reopenTargetStatus) and the
// next-round match a correction reopens keep neither.
func TestStartedAt_ReopenIntoTheQueueDropsBoth(t *testing.T) {
	pool := state.MatchResult{Status: state.MatchStatusCompleted, StartedAt: 7, EndedPause: true}
	reopenPoolMatch(&pool, "", state.MatchStatusScheduled)
	assert.Zero(t, pool.StartedAt)
	assert.False(t, pool.EndedPause)

	ko := state.BracketMatch{Status: state.MatchStatusCompleted, StartedAt: 7, EndedPause: true}
	reopenBracketMatchKeepingTheFight(&ko, "", state.MatchStatusScheduled)
	assert.Zero(t, ko.StartedAt)
	assert.False(t, ko.EndedPause)
}

func TestStartedAt_CorrectionReopensTheNextRound(t *testing.T) {
	const compID = "started-next-round"
	eng, store, _ := setupTestEngine(t)
	require.NoError(t, store.SaveCompetition(&state.Competition{ID: compID, Name: compID, Kind: "individual", Format: state.CompFormatKnockout, Status: state.CompStatusKnockout}))
	played := func(id, a, b string) state.BracketMatch {
		return state.BracketMatch{
			ID: id, SideA: a, SideAID: a, SideB: b, SideBID: b, Winner: a, WinnerID: a, IpponsA: []string{"M"},
			Status: state.MatchStatusCompleted, ModifiedAt: 1000, StartedAt: 500, EndedPause: true,
		}
	}
	require.NoError(t, store.SaveBracket(compID, &state.Bracket{Rounds: [][]state.BracketMatch{
		{played("m-r1-0", "alice", "bob"), played("m-r1-1", "carol", "dave")},
		{played("m-r2-0", "alice", "carol")},
	}}))

	_, err := eng.RecordMatchResultWithIneligibility(compID, "m-r1-0", &state.MatchResult{
		Status: state.MatchStatusCompleted, Winner: "bob", WinnerID: "bob", IpponsA: []string{}, IpponsB: []string{"K"},
		ModifiedAt: 2000, CorrectionReason: "wrong side",
	}, ForceOptions{Force: true})
	require.NoError(t, err)

	b, err := store.LoadBracket(compID)
	require.NoError(t, err)
	assert.Equal(t, int64(500), b.Rounds[0][0].StartedAt, "the corrected match keeps its start")
	assert.True(t, b.Rounds[0][0].EndedPause)
	final := b.Rounds[1][0]
	require.Equal(t, state.MatchStatusScheduled, final.Status, "the final is reopened, waiting")
	assert.Zero(t, final.StartedAt)
	assert.False(t, final.EndedPause)
}

// Engi finishes through a recorder of its own.
func TestStartedAt_Engi(t *testing.T) {
	inBothStores(t, func(t *testing.T, m startedMatch) {
		comp, err := m.store.LoadCompetition(m.comp)
		require.NoError(t, err)
		comp.Engi = true
		require.NoError(t, m.store.SaveCompetition(comp))
		at := serverNowMs() - 60_000
		flags := func(stamp int64) *state.MatchResult {
			return &state.MatchResult{Status: state.MatchStatusCompleted, FlagsA: 3, FlagsB: 2, ModifiedAt: stamp}
		}
		waiting := m.read()

		m.start(at, true)
		m.is("started", state.MatchStatusRunning, at, true)
		m.write(flags(at+1000), ForceOptions{})
		m.is("finished on the flags", state.MatchStatusCompleted, at, true)

		require.NoError(t, m.store.WithTransaction(m.comp, func(tx state.StoreTx) error {
			m.eng.rollbackMatchResultTx(tx, m.comp, m.id, &waiting)
			return nil
		}))
		m.write(flags(serverNowMs()), ForceOptions{EndsPause: true})
		m.is("flags entered without a start", state.MatchStatusCompleted, 0, false)
	})
}

// The next kachinuki bout moves the result group's stamp, never the start.
func TestStartedAt_NextKachinukiBoutKeepsIt(t *testing.T) {
	for _, knockout := range []bool{false, true} {
		name, matchID := "pool match", "Pool A-0"
		if knockout {
			name, matchID = "knockout match", "m-r1-0"
		}
		t.Run(name, func(t *testing.T) {
			eng, store, comp := setupKachinukiComp(t, "started-kachinuki", 3)
			saveOwnMatchLineup(t, store, comp.ID, matchID, "ta", 3, "A1", "A2", "A3")
			saveOwnMatchLineup(t, store, comp.ID, matchID, "tb", 3, "B1", "B2", "B3")
			bouts := []state.SubMatchResult{{Position: 1, SideA: "A1", SideB: "B1", IpponsA: []string{"M"}, Winner: "A1"}}
			if knockout {
				require.NoError(t, store.SaveBracket(comp.ID, &state.Bracket{Rounds: [][]state.BracketMatch{{{
					ID: matchID, SideA: "Tora", SideAID: "ta", SideB: "Washi", SideBID: "tb", Status: state.MatchStatusRunning,
					SubResults: bouts, ModifiedAt: 1000, StartedAt: 500, EndedPause: true,
				}}}}))
			} else {
				require.NoError(t, store.SavePoolMatches(comp.ID, []state.MatchResult{{
					ID: matchID, SideA: "Tora", SideAID: "ta", SideB: "Washi", SideBID: "tb", Status: state.MatchStatusRunning,
					SubResults: bouts, ModifiedAt: 1000, StartedAt: 500, EndedPause: true,
				}}))
			}
			advanced, _, err := eng.MaybeAdvanceKachinuki(comp.ID, matchID)
			require.NoError(t, err)
			require.True(t, advanced)
			m := startedMatch{t: t, eng: eng, store: store, comp: comp.ID, id: matchID}
			got := m.read()
			require.Len(t, got.SubResults, 2)
			assert.Greater(t, got.GroupStamp(state.GroupResult), int64(1000), "the advance stamps the result group")
			m.is("the next bout", state.MatchStatusRunning, 500, true)
		})
	}
}
