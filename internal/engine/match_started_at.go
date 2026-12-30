package engine

import "github.com/gitrgoliveira/bracket-creator/internal/state"

// startState is what a match kept of its start BEFORE a write, with the status
// it had then. Every write that sets a match's status reads it first
// (startStateOf, bracketStartStateOf) and settles the match with it afterwards
// (settle, settleBracket), so StartedAt and EndedPause follow the status by
// one rule (after) in both match stores, whatever the write's payload said.
// A bye is the exception: the draw (bracket.go, swiss.go), the resolver of pool
// places (knockout.go) and winner propagation (scoring_bracket.go) mark it
// completed directly, since nobody starts a bye and it has no start to keep.
type startState struct {
	status     state.MatchStatus
	startedAt  int64
	endedPause bool
}

func startStateOf(m *state.MatchResult) startState {
	return startState{status: m.Status, startedAt: m.StartedAt, endedPause: m.EndedPause}
}

func bracketStartStateOf(bm *state.BracketMatch) startState {
	return startState{status: bm.Status, startedAt: bm.StartedAt, endedPause: bm.EndedPause}
}

// after is the start a match keeps once a write has left it at status now.
//
//   - A match left waiting has neither: a send back, a confirmed court move, a
//     reopen that puts it back in the queue.
//   - A match taken from waiting to running starts then, whatever it carried:
//     the write's stamp, and the operator's answer on it (endsPause).
//   - A finished match that runs again with no start kept (its result was
//     entered without being started) starts then too, with no answer.
//   - Anything else keeps both: a finish, a kiken, a correction, a reopen of a
//     started match, the next kachinuki bout, a representative bout. A result
//     entered straight on a waiting match has nothing to keep.
//
// stamp is only asked when a match starts, since it may read the clock.
func (w startState) after(now state.MatchStatus, stamp func() int64, endsPause bool) (startedAt int64, endedPause bool) {
	fought := w.status == state.MatchStatusRunning || w.status == state.MatchStatusCompleted
	switch {
	case now == state.MatchStatusScheduled:
		return 0, false
	case now == state.MatchStatusRunning && !fought:
		return stamp(), endsPause
	case !fought:
		return 0, false
	case now == state.MatchStatusRunning && w.status != now && w.startedAt == 0:
		return stamp(), false
	}
	return w.startedAt, w.endedPause
}

// settle gives m, as a write has left it (status and stamps set), its start.
func (w startState) settle(m *state.MatchResult, endsPause bool) {
	m.StartedAt, m.EndedPause = w.after(m.Status, func() int64 { return startStamp(m) }, endsPause)
}

// settleBracket is settle for a knockout match.
func (w startState) settleBracket(bm *state.BracketMatch, endsPause bool) {
	bm.StartedAt, bm.EndedPause = w.after(bm.Status, func() int64 { return startStampOf(bm.GroupStamps, bm.ModifiedAt) }, endsPause)
}

// startStamp is the stamp of the write that moved m out of scheduled.
func startStamp(m *state.MatchResult) int64 {
	return startStampOf(m.GroupStamps, m.ModifiedAt)
}

// startStampOf is the stamp of the write that put a match on the court, from
// the stamps that write left (state.StoredStartStamp), else the server's now.
func startStampOf(groupStamps map[string]int64, modifiedAt int64) int64 {
	if s := state.StoredStartStamp(groupStamps, modifiedAt); s > 0 {
		return s
	}
	return serverNowMs()
}
