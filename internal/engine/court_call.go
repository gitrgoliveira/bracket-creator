package engine

import (
	"fmt"
	"strings"

	"github.com/gitrgoliveira/bracket-creator/internal/domain"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// Why a call to court, or its undo, changed nothing (CourtCallResult.Reason).
const (
	// CourtCallSuperseded: the match changed after the request was made, or is
	// no longer the pairing or on the shiaijo the request names.
	CourtCallSuperseded = "superseded"
	// CourtCallNotCallable: the match cannot be called as it stands.
	CourtCallNotCallable = "not_callable"
)

// CourtCallRequest is one call of a match to its shiaijo, or (Called false) the
// undo of one, as the console that made it saw the match.
type CourtCallRequest struct {
	Called           bool
	Court            string
	SideAID, SideBID string
	// ModifiedAt is when the call was made, in unix milliseconds of server
	// time. The caller has checked that it is set and not ahead of the server.
	ModifiedAt int64
}

// CourtCallResult is what a CourtCallRequest came to. Nothing here is an error:
// a call that no longer fits the match can never win by being sent again.
type CourtCallResult struct {
	// Applied: the match stands as the request asked.
	Applied bool
	// Changed: this request is what made it so. False for the same call sent
	// again, which there is nothing to announce about.
	Changed bool
	// Reason and Message say why Applied is false; Message is a whole sentence
	// for the operator.
	Reason, Message string
	// Match is the match as stored now.
	Match *state.MatchResult
}

// SetCourtCall marks a match as called to its shiaijo, or takes the mark back.
// A request is ordered by when it was made: one older than the last call, undo
// or end of a call, or than the match's result, changes nothing. An undo is
// never refused for the state of the match. An unknown competition or match is
// a *NotFoundError.
//
// A call is not part of the fight, so it writes no history line, no score event
// and no result stamp, and never starts a draw-ready competition.
func (e *Engine) SetCourtCall(compID, matchID string, req CourtCallRequest) (*CourtCallResult, error) {
	// A load inside the transaction skips the first-read legacy conversion.
	e.store.EnsureLegacyUpgraded(compID)
	var res *CourtCallResult
	err := e.store.WithTransaction(compID, func(tx state.StoreTx) error {
		comp, err := tx.LoadCompetition(compID)
		if err != nil {
			return err
		}
		if comp == nil {
			return notFoundErrorf("competition %s not found", compID)
		}
		found, err := findMatchHome(tx, compID, matchID, func(h matchHome) error {
			m := storedMatchOf(h)
			res = &CourtCallResult{Match: m}
			if c := m.Call; c != nil && c.At == req.ModifiedAt && c.On == req.Called {
				res.Applied = true
				return nil
			}
			label := OperatorMatchLabel(comp, h.BracketRoot, matchID)
			if msg := courtCallOutdated(m, req, label); msg != "" {
				res.Reason, res.Message = CourtCallSuperseded, msg
				return nil
			}
			if req.Called {
				statuses, err := tx.LoadCompetitorStatus(compID)
				if err != nil {
					return err
				}
				if msg := notCallable(m, statuses, label); msg != "" {
					res.Reason, res.Message = CourtCallNotCallable, msg
					return nil
				}
			}
			call := &state.CourtCall{
				On: req.Called, At: req.ModifiedAt,
				Court: m.Court, SideAID: m.SideAID, SideBID: m.SideBID,
			}
			if h.Pool != nil {
				h.Pool.Call = call
			} else {
				h.Bracket.Call = call
			}
			if err := h.Save(); err != nil {
				return err
			}
			m.Call = call.Clone()
			res.Applied, res.Changed = true, true
			return nil
		})
		if err != nil {
			return err
		}
		if !found {
			return notFoundErrorf("match %s not found in competition %s", matchID, compID)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return res, nil
}

// storedMatchOf is the match h holds as an answer carries it, with a knockout
// match's shiaijo and time, which bracketMatchAsResult leaves out.
func storedMatchOf(h matchHome) *state.MatchResult {
	if h.Pool != nil {
		m := *h.Pool
		m.Call = h.Pool.Call.Clone()
		return &m
	}
	m := bracketMatchAsResult(h.Bracket)
	m.Court, m.ScheduledAt = h.Bracket.Court, h.Bracket.ScheduledAt
	return m
}

// courtCallOutdated says why req was made for the match as it no longer is, or
// "" when it still fits. A call and an undo made in the same millisecond end as
// undone whichever arrives first, so a call never comes back over its undo.
func courtCallOutdated(m *state.MatchResult, req CourtCallRequest, label string) string {
	was, again := "called", "Check the match, and call it again if it is still waiting."
	if !req.Called {
		was, again = "un-called", "Check whether it still shows as called."
	}
	older := req.ModifiedAt < m.GroupStamp(state.GroupResult)
	if c := m.Call; c != nil {
		older = older || req.ModifiedAt < c.At || (req.ModifiedAt == c.At && req.Called)
	}
	switch {
	case older:
		return fmt.Sprintf("%s changed after it was %s here. %s", SentenceCase(label), was, again)
	case !strings.EqualFold(req.Court, m.Court) && m.Court == "":
		return fmt.Sprintf("%s is no longer on a shiaijo. Give it one first.", SentenceCase(label))
	case !strings.EqualFold(req.Court, m.Court):
		return fmt.Sprintf("%s is now on shiaijo %s. Call it from there.", SentenceCase(label), m.Court)
	case req.SideAID != m.SideAID || req.SideBID != m.SideBID:
		return fmt.Sprintf("%s now has different competitors. Check who fights. %s", SentenceCase(label), again)
	}
	return ""
}

// notCallable says why m cannot be called to its shiaijo, or "" when it can.
func notCallable(m *state.MatchResult, statuses map[string]domain.CompetitorStatus, label string) string {
	switch {
	case m.Status == state.MatchStatusRunning:
		return fmt.Sprintf("%s has already started, so there is no need to call it.", SentenceCase(label))
	case m.Status != state.MatchStatusScheduled:
		return fmt.Sprintf("%s is already finished. Call the next match instead.", SentenceCase(label))
	case !state.BothSidesResolved(m.SideA, m.SideAID, m.SideB, m.SideBID):
		return fmt.Sprintf("%s does not have both competitors yet. Call it once the matches before it are finished.", SentenceCase(label))
	}
	a, b := BarredSides(statuses, m.ID, m.SideAID, m.SideBID)
	switch {
	case a != nil && b != nil:
		return fmt.Sprintf("%s was not called: %s and %s cannot fight any more. Record its result instead.", SentenceCase(label), m.SideA, m.SideB)
	case a != nil:
		return fmt.Sprintf("%s was not called: %s cannot fight any more. Record the fusensho for %s instead.", SentenceCase(label), m.SideA, m.SideB)
	case b != nil:
		return fmt.Sprintf("%s was not called: %s cannot fight any more. Record the fusensho for %s instead.", SentenceCase(label), m.SideB, m.SideA)
	}
	return ""
}
