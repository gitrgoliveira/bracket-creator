package engine

import (
	"testing"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// callFix is one waiting match on shiaijo A, in a pool or in the knockout, with
// both its competitors known.
type callFix struct {
	*rqFix
	id   string
	base int64 // a time before every write the test makes
}

// onEachHome runs fn on a waiting pool match and on a waiting knockout match:
// the two are stored and written by different code.
func onEachHome(t *testing.T, fn func(t *testing.T, f *callFix)) {
	t.Helper()
	setup := func(t *testing.T) *rqFix {
		f := newRQFixture(t, "court-call", 1, [][]string{{"A1", "A2"}, {"B1", "B2"}},
			func(c *state.Competition) { c.Courts = []string{"A", "B"} })
		ms, err := f.store.LoadPoolMatches(f.compID)
		require.NoError(t, err)
		for i := range ms {
			ms[i].Court = "A"
		}
		require.NoError(t, f.store.SavePoolMatches(f.compID, ms))
		return f
	}
	t.Run("pool", func(t *testing.T) {
		fn(t, &callFix{rqFix: setup(t), id: "Pool A-0", base: serverNowMs() - 1000})
	})
	t.Run("knockout", func(t *testing.T) {
		f := setup(t)
		f.scorePool("Pool A-0", "A1")
		f.scorePool("Pool B-0", "B1")
		f.resolve()
		b := f.bracket()
		id := b.Rounds[0][0].ID
		b.MatchByID(id).Court = "A"
		require.NoError(t, f.store.SaveBracket(f.compID, b))
		fn(t, &callFix{rqFix: f, id: id, base: serverNowMs() - 1000})
	})
}

func (f *callFix) match() *state.MatchResult {
	f.t.Helper()
	var m *state.MatchResult
	require.NoError(f.t, f.store.WithTransaction(f.compID, func(tx state.StoreTx) error {
		found, err := findMatchHome(tx, f.compID, f.id, func(h matchHome) error {
			m = storedMatchOf(h)
			return nil
		})
		require.True(f.t, found)
		return err
	}))
	return m
}

// request is a call (or undo) of the match as it is stored now.
func (f *callFix) request(called bool, at int64) CourtCallRequest {
	m := f.match()
	return CourtCallRequest{Called: called, Court: m.Court, SideAID: m.SideAID, SideBID: m.SideBID, ModifiedAt: at}
}

func (f *callFix) send(req CourtCallRequest) *CourtCallResult {
	f.t.Helper()
	res, err := f.eng.SetCourtCall(f.compID, f.id, req)
	require.NoError(f.t, err)
	require.NotNil(f.t, res.Match)
	assert.Equal(f.t, f.match(), res.Match, "every answer carries the match as stored")
	return res
}

func (f *callFix) call(at int64) {
	f.t.Helper()
	res := f.send(f.request(true, at))
	require.True(f.t, res.Applied, res.Message)
	require.True(f.t, f.match().IsCalled())
}

func (f *callFix) refused(res *CourtCallResult, reason string) {
	f.t.Helper()
	assert.False(f.t, res.Applied)
	assert.False(f.t, res.Changed)
	assert.Equal(f.t, reason, res.Reason)
	assert.Regexp(f.t, `^[A-Z].*\.$`, res.Message, "a whole sentence for the operator")
}

func (f *callFix) start() {
	f.t.Helper()
	r := startWrite()
	r.ModifiedAt = serverNowMs()
	require.NoError(f.t, f.write(f.id, r, ForceOptions{StartOnly: true}))
}

func (f *callFix) finish() {
	f.t.Helper()
	m := f.match()
	require.NoError(f.t, f.write(f.id, &state.MatchResult{
		SideA: m.SideA, SideB: m.SideB, SideAID: m.SideAID, SideBID: m.SideBID,
		Status: state.MatchStatusCompleted, Winner: m.SideA, WinnerID: m.SideAID,
		IpponsA: []string{"M"}, ModifiedAt: serverNowMs(),
	}))
}

func TestSetCourtCall_CallAndUndo(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		req := f.request(true, f.base)
		req.Court = "a" // the shiaijo is compared ignoring letter case
		res := f.send(req)
		assert.True(t, res.Applied)
		assert.True(t, res.Changed)
		assert.Empty(t, res.Reason)
		m := f.match()
		assert.Equal(t, &state.CourtCall{On: true, At: f.base, Court: "A", SideAID: m.SideAID, SideBID: m.SideBID}, m.Call,
			"the shiaijo is kept as the match stores it")
		assert.True(t, m.IsCalled())

		res = f.send(req)
		assert.True(t, res.Applied, "the same call sent again is recorded already")
		assert.False(t, res.Changed)

		undo := f.request(false, f.base+5)
		res = f.send(undo)
		assert.True(t, res.Applied)
		assert.True(t, res.Changed)
		assert.False(t, f.match().IsCalled())
		assert.Equal(t, f.base+5, f.match().Call.At)

		res = f.send(undo)
		assert.True(t, res.Applied, "and so is the same undo")
		assert.False(t, res.Changed)

		f.refused(f.send(req), CourtCallSuperseded)
		assert.False(t, f.match().IsCalled(), "a call sent again after its undo does not mark again")

		f.call(f.base + 10)
	})
}

func TestSetCourtCall_ACallNeverBeatsAnUndoOfTheSameMillisecond(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		f.call(f.base)
		assert.True(t, f.send(f.request(false, f.base)).Applied)
		f.refused(f.send(f.request(true, f.base)), CourtCallSuperseded)
	})
}

func TestSetCourtCall_ARequestForAnotherPairingOrShiaijoIsSuperseded(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		for _, called := range []bool{true, false} {
			for name, change := range map[string]func(*CourtCallRequest){
				"shiaijo": func(r *CourtCallRequest) { r.Court = "B" },
				"side A":  func(r *CourtCallRequest) { r.SideAID = rqID("someone") },
				"side B":  func(r *CourtCallRequest) { r.SideBID = "" },
			} {
				req := f.request(called, f.base)
				change(&req)
				res := f.send(req)
				f.refused(res, CourtCallSuperseded)
				assert.Nil(t, res.Match.Call, "%s: nothing is stored", name)
			}
		}
	})
}

func TestSetCourtCall_NotCallable(t *testing.T) {
	later := func() int64 { return serverNowMs() + 1000 }
	onEachHome(t, func(t *testing.T, f *callFix) {
		f.start()
		f.refused(f.send(f.request(true, later())), CourtCallNotCallable)
		f.finish()
		f.refused(f.send(f.request(true, later())), CourtCallNotCallable)
	})
	t.Run("an undecided side", func(t *testing.T) {
		f := &callFix{rqFix: newRQFixture(t, "call-undecided", 1, [][]string{{"A1", "A2"}, {"B1", "B2"}})}
		f.id = f.bracket().Rounds[0][0].ID
		f.refused(f.send(f.request(true, later())), CourtCallNotCallable)
	})
	t.Run("no shiaijo", func(t *testing.T) {
		onEachHome(t, func(t *testing.T, f *callFix) {
			require.NoError(t, f.store.WithTransaction(f.compID, func(tx state.StoreTx) error {
				_, err := findMatchHome(tx, f.compID, f.id, func(h matchHome) error {
					if h.Pool != nil {
						h.Pool.Court = ""
					} else {
						h.Bracket.Court = ""
					}
					return h.Save()
				})
				return err
			}))
			res := f.send(f.request(true, later()))
			f.refused(res, CourtCallNotCallable)
			assert.Contains(t, res.Message, "Give it a shiaijo first.")
			assert.Nil(t, res.Match.Call)

			undo := f.send(f.request(false, later()+1))
			assert.True(t, undo.Applied, undo.Message)
		})
	})
}

func TestSetCourtCall_ABarredCompetitorIsNotCalledButCanBeUndone(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		f.call(f.base)
		m := f.match()
		require.NoError(t, f.store.SetCompetitorStatus(f.compID, domain.CompetitorStatus{
			PlayerID: m.SideBID, Eligible: false, Reason: "kiken-voluntary", MatchID: "another-match",
		}))
		assert.True(t, f.match().IsCalled(), "a bar recorded after the call leaves it")

		res := f.send(f.request(true, f.base+5))
		f.refused(res, CourtCallNotCallable)
		assert.Contains(t, res.Message, m.SideB)
		assert.Contains(t, res.Message, "fusensho for "+m.SideA)

		assert.True(t, f.send(f.request(false, f.base+6)).Applied)
		assert.False(t, f.match().IsCalled())
	})
}

func TestSetCourtCall_ABarredRefusalSaysWhatToDo(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		m := f.match()
		bar := func(id, decision string) {
			require.NoError(t, f.store.SetCompetitorStatus(f.compID, domain.CompetitorStatus{
				PlayerID: id, Eligible: false, Reinstateable: decision == "kiken-injury",
				Reason: decision + " at Pool B-0", MatchID: "Pool B-0",
			}))
		}
		refusal := func() string {
			res := f.send(f.request(true, f.base))
			f.refused(res, CourtCallNotCallable)
			return res.Message
		}

		bar(m.SideBID, "kiken-injury")
		assert.Contains(t, refusal(), "was not called. "+m.SideB+" withdrew injured in Pool B · Match 1. Reinstate "+
			m.SideB+" if they can fight again, or record the fusensho for "+m.SideA+".")

		drawn, upstream := "record it as drawn.", "correct the earlier withdrawal or the draw."
		remedy := upstream
		if IsPoolMatchID(f.id) {
			remedy = drawn
		}
		bar(m.SideAID, "kiken-voluntary")
		assert.Contains(t, refusal(), "neither "+m.SideA+" nor "+m.SideB+
			" can fight. Reinstate whoever withdrew injured if they can fight again, or "+remedy)

		bar(m.SideBID, "fusenpai")
		assert.Contains(t, refusal(), "can fight. "+SentenceCase(remedy))
	})
}

func TestCourtCallOutdated_AnUndoIsNeverToldToCall(t *testing.T) {
	for court, where := range map[string]string{"B": "is now on shiaijo B", "": "is no longer on a shiaijo"} {
		msg := courtCallOutdated(&state.MatchResult{Court: court}, CourtCallRequest{Court: "A", ModifiedAt: 1}, "match 1")
		assert.Equal(t, "Match 1 "+where+". Check whether it still shows as called.", msg)
	}
}

func TestSetCourtCall_UnknownCompetitionOrMatch(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		var notFound *NotFoundError
		_, err := f.eng.SetCourtCall(f.compID, "no-such-match", CourtCallRequest{Called: true, ModifiedAt: f.base})
		require.ErrorAs(t, err, &notFound)
		_, err = f.eng.SetCourtCall("no-such-comp", f.id, CourtCallRequest{Called: true, ModifiedAt: f.base})
		require.ErrorAs(t, err, &notFound)
	})
}

// callEndings are the writes that end a call. again says the match waits on
// shiaijo A for the same two competitors afterwards, where only the time of the
// ending tells a late call from a new one.
var callEndings = []struct {
	name  string
	again bool
	do    func(t *testing.T, f *callFix)
}{
	{"start", false, func(t *testing.T, f *callFix) { f.start() }},
	{"finish", false, func(t *testing.T, f *callFix) { f.finish() }},
	{"decision while waiting", false, func(t *testing.T, f *callFix) {
		_, _, err := f.eng.RecordDecision(f.compID, f.id, "kiken-voluntary", "shiro", "", nil, serverNowMs())
		require.NoError(t, err)
	}},
	{"move", false, func(t *testing.T, f *callFix) {
		require.NoError(t, f.eng.UpdateMatchCourt(f.compID, f.id, "B", CourtMove{}))
	}},
	{"move and back", true, func(t *testing.T, f *callFix) {
		require.NoError(t, f.eng.UpdateMatchCourt(f.compID, f.id, "B", CourtMove{}))
		require.NoError(t, f.eng.UpdateMatchCourt(f.compID, f.id, "A", CourtMove{}))
	}},
	{"start and send back", true, func(t *testing.T, f *callFix) {
		f.start()
		require.NoError(t, f.eng.RevertMatchToQueue(f.compID, f.id))
	}},
	{"start and a move that stops it", false, func(t *testing.T, f *callFix) {
		f.start()
		require.NoError(t, f.eng.UpdateMatchCourt(f.compID, f.id, "B", CourtMove{StopsRunning: true}))
	}},
	{"undo", true, func(t *testing.T, f *callFix) {
		require.True(t, f.send(f.request(false, f.base+1)).Applied)
	}},
}

func TestSetCourtCall_EndingsAndTheCallsThatArriveAfterThem(t *testing.T) {
	for _, end := range callEndings {
		t.Run(end.name, func(t *testing.T) {
			// On a match that was called, the same call sent again; on one never
			// called, a first call that was on its way.
			for _, called := range []bool{true, false} {
				onEachHome(t, func(t *testing.T, f *callFix) {
					first := f.request(true, f.base)
					if called {
						require.True(t, f.send(first).Applied)
					}
					end.do(t, f)
					m := f.match()
					assert.False(t, m.IsCalled())
					if m.Call != nil {
						assert.False(t, m.Call.On, "the stored mark has ended, not only stopped showing")
					}

					f.refused(f.send(first), CourtCallSuperseded)
					assert.False(t, f.match().IsCalled())

					if end.again {
						f.call(serverNowMs() + 10)
					}
				})
			}
		})
	}
}

// A tablet with a fast clock calls a match the server then ends at an earlier
// time: the ending still orders after the call.
func TestSetCourtCall_AnEndingIsLaterThanACallFromAFastClock(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		req := f.request(true, serverNowMs()+4000)
		require.True(t, f.send(req).Applied)
		f.start()
		require.NoError(t, f.eng.RevertMatchToQueue(f.compID, f.id))
		f.refused(f.send(req), CourtCallSuperseded)
		assert.False(t, f.match().IsCalled())
	})
}

func TestCourtCall_ATimeChangeKeepsIt(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		f.call(f.base)
		require.NoError(t, f.eng.UpdateMatchTime(f.compID, f.id, "11:45"))
		assert.True(t, f.match().IsCalled())
	})
}

// A score write says nothing about the call, so it keeps the stored one and its
// answer, which every open page takes over its own copy, carries it.
func TestCourtCall_AWriteThatLeavesTheMatchWaitingKeepsAndAnswersIt(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		f.call(f.base)
		r := &state.MatchResult{Status: state.MatchStatusScheduled, IpponsA: []string{"M"}, ModifiedAt: serverNowMs()}
		require.NoError(t, f.write(f.id, r))
		stored := f.match()
		assert.Equal(t, []string{"M"}, stored.IpponsA, "the write landed")
		assert.True(t, stored.IsCalled())
		assert.Equal(t, stored.Call, r.Call)
	})
}

func TestCourtCall_ARolledBackWriteRestoresIt(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		f.call(f.base)
		before := f.match()
		var written *state.MatchResult
		require.NoError(t, f.store.WithTransaction(f.compID, func(tx state.StoreTx) error {
			prior, err := f.eng.lookupExistingResult(tx, f.compID, f.id)
			require.NoError(t, err)
			r := startWrite()
			r.ModifiedAt = serverNowMs()
			_, err = f.eng.RecordMatchResultWithIneligibilityTx(tx, f.compID, f.id, r)
			require.NoError(t, err)
			_, err = findMatchHome(tx, f.compID, f.id, func(h matchHome) error {
				written = storedMatchOf(h)
				return nil
			})
			require.NoError(t, err)
			f.eng.rollbackMatchResultTx(tx, f.compID, f.id, prior)
			return nil
		}))
		require.NotNil(t, written.Call)
		assert.False(t, written.Call.On, "the write had ended it")
		assert.Equal(t, before.Call, f.match().Call)
		assert.True(t, f.match().IsCalled())
	})
}

func TestCourtCall_WritesNoHistoryNoScoreEventAndNoStamp(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		logLen := func() int {
			lines, err := f.store.LoadScoreLog(f.compID, f.id)
			require.NoError(t, err)
			return len(lines)
		}
		before, history, log := f.match(), historyLen(t, f.store, f.compID, f.id), logLen()
		f.call(f.base)
		require.True(t, f.send(f.request(false, f.base+1)).Applied)
		after := f.match()
		assert.Equal(t, history, historyLen(t, f.store, f.compID, f.id))
		assert.Equal(t, log, logLen())
		after.Call = before.Call
		assert.Equal(t, before, after, "nothing but the call moved")
	})
}

func TestCourtCall_LeavesADrawReadyCompetitionDrawReady(t *testing.T) {
	for _, format := range []string{state.CompFormatKnockout, state.CompFormatMixed} {
		t.Run(format, func(t *testing.T) {
			eng, store, compID := drawReadyHidden(t, format)
			f := &callFix{rqFix: &rqFix{t: t, eng: eng, store: store, compID: compID}, base: serverNowMs()}
			if format == state.CompFormatKnockout {
				f.id = f.bracket().Rounds[0][0].ID
			} else {
				f.id = loadSwapMatches(t, store, compID)[0].ID
			}
			f.call(f.base)
			_, err := eng.MaybeAutoCompletePools(compID)
			require.NoError(t, err)
			assert.Equal(t, state.CompStatusDrawReady, loadComp(t, store, compID).Status)
		})
	}
}

func TestCourtCall_ADrawSwapEndsIt(t *testing.T) {
	t.Run("pool", func(t *testing.T) {
		eng, store, _ := setupTestEngine(t)
		const compID = "call-swap-pool"
		drawDojoComp(t, eng, store, compID, state.CompFormatMixed, 3, uniqueDojos(6))
		pools := loadSwapPools(t, store, compID)
		a, b := poolSwapSide(pools, 0, 0), poolSwapSide(pools, 1, 1)
		f := &callFix{rqFix: &rqFix{t: t, eng: eng, store: store, compID: compID}, base: serverNowMs() - 1000}
		for _, m := range loadSwapMatches(t, store, compID) {
			if m.SideAID == a.ID || m.SideBID == a.ID {
				f.id = m.ID
			}
		}
		f.call(f.base)
		swap := SwapRequest{A: a, B: b, DryRun: true}
		_, err := eng.SwapDrawPlaces(compID, swap)
		require.NoError(t, err)
		assert.True(t, f.match().IsCalled(), "a dry run changes nothing")
		swap.DryRun = false
		_, err = eng.SwapDrawPlaces(compID, swap)
		require.NoError(t, err)
		assert.False(t, f.match().Call.On)
	})
	t.Run("knockout", func(t *testing.T) {
		eng, store, _ := setupTestEngine(t)
		const compID = "call-swap-ko"
		drawDojoComp(t, eng, store, compID, state.CompFormatKnockout, 3, uniqueDojos(8))
		first := loadBracket(t, store, compID).Rounds[0]
		f := &callFix{rqFix: &rqFix{t: t, eng: eng, store: store, compID: compID}, id: first[0].ID, base: serverNowMs() - 1000}
		f.call(f.base)
		swap := SwapRequest{
			A: SwapSide{ID: first[0].SideAID, Place: swapSlot(0)}, B: SwapSide{ID: first[1].SideAID, Place: swapSlot(2)}, DryRun: true,
		}
		_, err := eng.SwapDrawPlaces(compID, swap)
		require.NoError(t, err)
		assert.True(t, f.match().IsCalled(), "a dry run changes nothing")
		swap.DryRun = false
		_, err = eng.SwapDrawPlaces(compID, swap)
		require.NoError(t, err)
		assert.False(t, f.match().Call.On)
	})
}

func TestCourtCall_AReplacedNameEndsItAndACorrectedDojoDoesNot(t *testing.T) {
	onEachHome(t, func(t *testing.T, f *callFix) {
		comp := loadComp(t, f.store, f.compID)
		comp.Status = state.CompStatusDrawReady // a competitor is replaced before the start
		require.NoError(t, f.store.SaveCompetition(comp))
		f.call(f.base)
		m := f.match()
		dojo := "Dojo " + m.SideB
		_, err := replaceInDraw(f.eng, f.compID, m.SideBID, m.SideB, dojo, "", m.SideB, "Kenshinkan", "NEW ZEKKEN")
		require.NoError(t, err)
		assert.True(t, f.match().IsCalled(), "the same person, spelled right")

		first := f.request(true, f.base)
		_, err = replaceInDraw(f.eng, f.compID, m.SideBID, m.SideB, "Kenshinkan", "", "Carol", "Kenshinkan", "")
		require.NoError(t, err)
		after := f.match()
		assert.Equal(t, "Carol", after.SideB)
		assert.Equal(t, m.SideBID, after.SideBID, "the id says nothing of the change")
		assert.False(t, after.Call.On)
		f.refused(f.send(first), CourtCallSuperseded)
	})
}

// A knockout side saved before sides carried ids is replaced by its name.
func TestCourtCall_AReplacedNameEndsItOnASideWithNoID(t *testing.T) {
	eng, store, _ := setupTestEngine(t)
	const compID = "call-replace-legacy"
	require.NoError(t, store.SaveCompetition(&state.Competition{
		ID: compID, Name: compID, Kind: "individual", Format: state.CompFormatKnockout,
		Courts: []string{"A"}, Status: state.CompStatusDrawReady,
	}))
	require.NoError(t, store.SaveBracket(compID, &state.Bracket{Rounds: [][]state.BracketMatch{{{
		ID: "m-r1-0", SideA: "Alice", SideB: "Bob", Court: "A", Status: state.MatchStatusScheduled,
		Call: &state.CourtCall{On: true, At: 10, Court: "A"},
	}}}}))
	require.True(t, loadBracket(t, store, compID).Rounds[0][0].IsCalled())
	_, err := replaceInDraw(eng, compID, "bob-id", "Bob", "DojoB", "", "Carol", "DojoB", "")
	require.NoError(t, err)
	got := loadBracket(t, store, compID).Rounds[0][0]
	require.Equal(t, "Carol", got.SideB)
	assert.False(t, got.Call.On)
}

// Each of these builds an answer or a live update from a stored match. One that
// left the call out would take the mark off every open page.
func TestCourtCall_EveryResultBuiltFromAMatchCarriesACopy(t *testing.T) {
	call := &state.CourtCall{On: true, At: 10, Court: "A", SideAID: "a", SideBID: "b"}
	bm := state.BracketMatch{ID: "m-r1-0", SideA: "Ann", SideAID: "a", SideB: "Ben", SideBID: "b",
		Court: "A", Status: state.MatchStatusScheduled, Call: call}
	pool := &state.MatchResult{ID: "Pool A-0", SideA: "Ann", SideAID: "a", SideB: "Ben", SideBID: "b",
		Court: "A", Status: state.MatchStatusScheduled, Call: call}
	backfilled := &state.MatchResult{}
	backfillEngiResult(backfilled, pool)
	engi := bm
	draws := cloneBracket(&state.Bracket{Rounds: [][]state.BracketMatch{{bm}}, ThirdPlaceMatch: &bm})
	for name, got := range map[string]*state.CourtCall{
		"a knockout match":                bracketMatchAsResult(&bm).Call,
		"a kachinuki knockout match":      bracketMatchToTeamResult(bm).Call,
		"an engi knockout match":          applyEngiToBracketMatch(&engi, 2, 1, "A", "", "").Call,
		"an engi pool match":              backfilled.Call,
		"a pool match for a swap's plan":  clonePoolMatches([]state.MatchResult{*pool})[0].Call,
		"a first round for a swap's plan": draws.Rounds[0][0].Call,
		"a 3rd place for a swap's plan":   draws.ThirdPlaceMatch.Call,
		"a match for the replay":          cloneMatchForReplay(*pool).Call,
	} {
		assert.Equal(t, call, got, name)
		assert.NotSame(t, call, got, "%s shares the stored call", name)
	}
}

// Ending a call inside the savers must also update the result returned to the
// caller, so answers match what is stored and pushed (including At).
func TestCourtCall_WriteResultCarriesEndedCall(t *testing.T) {
	t.Run("start and finish", func(t *testing.T) {
		onEachHome(t, func(t *testing.T, f *callFix) {
			f.call(f.base)
			r := startWrite()
			r.ModifiedAt = serverNowMs()
			require.NoError(t, f.write(f.id, r))
			stored := f.match()
			require.NotNil(t, stored.Call)
			assert.False(t, stored.Call.On)
			assert.Equal(t, stored.Call, r.Call)
		})
	})
	t.Run("decision", func(t *testing.T) {
		onEachHome(t, func(t *testing.T, f *callFix) {
			f.call(f.base)
			r, _, err := f.eng.RecordDecision(f.compID, f.id, "kiken-voluntary", "shiro", "", nil, serverNowMs())
			require.NoError(t, err)
			stored := f.match()
			require.NotNil(t, stored.Call)
			assert.False(t, stored.Call.On)
			assert.Equal(t, stored.Call, r.Call)
		})
	})
	t.Run("engi", func(t *testing.T) {
		onEachHome(t, func(t *testing.T, f *callFix) {
			comp := loadComp(t, f.store, f.compID)
			comp.Engi = true
			require.NoError(t, f.store.SaveCompetition(comp))
			f.call(f.base)
			rec, err := f.eng.recordEngiMatch(f.store, f.compID, f.id, 2, 1, "", "admin", serverNowMs(), nil, false)
			require.NoError(t, err)
			stored := f.match()
			require.NotNil(t, stored.Call)
			assert.False(t, stored.Call.On)
			assert.Equal(t, stored.Call, rec.Call)
		})
	})
}
