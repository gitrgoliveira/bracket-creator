package state

import (
	"cmp"
	"encoding/json"
	"time"
)

// CourtCall is the mark a call to court leaves on a match (mp-pk7t): who was
// called, to which shiaijo and when. It stands from the call until the match
// stops waiting for those two competitors there, or the operator undoes it, so
// every console, hall screen and phone can show it. nil on a match never
// called.
//
// A call that has ended stays as On false with its time, so a call made before
// the end and arriving after it can be told from a new one. It carries no name,
// so hiding competitors' names has nothing to hide in it.
type CourtCall struct {
	On bool `json:"on"`
	// At is when the match was last called, undone or ended, in unix
	// milliseconds. It only ever grows (Ended).
	At int64 `json:"at"`
	// Court is the shiaijo the match was called to, spelled as the match
	// stores it.
	Court string `json:"court"`
	// SideAID and SideBID are the two competitors it was called for.
	SideAID string `json:"sideAId"`
	SideBID string `json:"sideBId"`
	// AnnouncementID names the announcement made with the call
	// (AnnouncementStore), so any court console can take it down once the call
	// is undone or the match starts. Empty when none was made.
	AnnouncementID string `json:"announcementId,omitempty"`
}

// Clone returns a copy of c that shares nothing with it (nil stays nil).
func (c *CourtCall) Clone() *CourtCall { return clonePtr(c) }

// Ended returns the mark c leaves once its call is over: a new value, never a
// change to c, which a caller may still hold. Its time is now, or one more than
// c's when a device with a fast clock made the call, so a call sent again after
// the end always reads as older. A match never called (nil) gets one too: a
// call made before an ending event may still be on its way.
func (c *CourtCall) Ended(now time.Time) *CourtCall {
	var ended CourtCall
	if c != nil {
		ended = *c
	}
	ended.On = false
	ended.At = max(now.UnixMilli(), ended.At+1)
	return &ended
}

// stands is the one rule for "this match is called": the match still waits, on
// the shiaijo it was called to, for the two competitors who were called.
// called_mark.jsx is its twin in the browser; both are pinned by
// testdata/court_call_cases.json.
func (c *CourtCall) stands(status MatchStatus, court, sideAID, sideBID string) bool {
	return c != nil && c.On && status == MatchStatusScheduled &&
		c.Court == court && c.SideAID == sideAID && c.SideBID == sideBID
}

// IsCalled reports whether the match is called to its shiaijo and has not
// started.
func (m *MatchResult) IsCalled() bool {
	return m.Call.stands(m.Status, m.Court, m.SideAID, m.SideBID)
}

// IsCalled reports whether the match is called to its shiaijo and has not
// started.
func (m *BracketMatch) IsCalled() bool {
	return m.Call.stands(m.Status, m.Court, m.SideAID, m.SideBID)
}

// endStaleCalls ends the call of every match that no longer waits for the
// competitors it called. savePoolMatchesLocked and saveBracketLocked, which
// every match write goes through, run it on the copy they write and publish, so
// no writer has to remember to end a call.
func endStaleCalls(ms []MatchResult, now time.Time) {
	for i := range ms {
		if m := &ms[i]; m.Call != nil && m.Call.On && !m.IsCalled() {
			m.Call = m.Call.Ended(now)
		}
	}
}

// endStaleCalls is the pool endStaleCalls for a knockout.
func (b *Bracket) endStaleCalls(now time.Time) {
	b.eachMatch(func(m *BracketMatch) {
		if m.Call != nil && m.Call.On && !m.IsCalled() {
			m.Call = m.Call.Ended(now)
		}
	})
}

// CarryEndedCalls gives each match of b the call mark the match with its id
// holds in old, ended. A knockout rebuild generates a fresh bracket reusing the
// match ids: the ended mark refuses a call made before the rebuild, and an open
// page takes it over the call it holds (laterCall in data.jsx).
func (b *Bracket) CarryEndedCalls(old *Bracket, now time.Time) {
	b.eachMatch(func(m *BracketMatch) {
		if o := old.MatchByID(m.ID); o != nil && o.Call != nil {
			m.Call = o.Call.Ended(now)
		}
	})
}

// callsIn reads a live or backed-up pool-matches.csv or bracket.json for its
// calls to court: each walks every match's mark, to change in place, and encode
// writes the file back. Any other name holds no matches: all three are nil.
func callsIn(name string, raw []byte) (each func(func(id string, call **CourtCall)), encode func() ([]byte, error), err error) {
	switch name {
	case "pool-matches.csv":
		ms, err := parsePoolMatchesBytes(raw)
		if err != nil {
			return nil, nil, err
		}
		each = func(fn func(string, **CourtCall)) {
			for i := range ms {
				fn(ms[i].ID, &ms[i].Call)
			}
		}
		return each, func() ([]byte, error) { return encodePoolMatchesCSV(ms) }, nil
	case "bracket.json":
		b, err := parseBracketBytes(raw)
		if err != nil {
			return nil, nil, err
		}
		each = func(fn func(string, **CourtCall)) {
			b.eachMatch(func(m *BracketMatch) { fn(m.ID, &m.Call) })
		}
		return each, func() ([]byte, error) { return json.MarshalIndent(b, "", "  ") }, nil
	}
	return nil, nil, nil
}

// callMarks reads the call mark, standing or ended, of every match in a live
// pool-matches.csv or bracket.json, by match id. A file that does not parse
// answers none, so a broken competition can still be restored over.
func callMarks(name string, raw []byte) map[string]*CourtCall {
	each, _, err := callsIn(name, raw)
	if err != nil || each == nil {
		return nil
	}
	marks := map[string]*CourtCall{}
	each(func(id string, call **CourtCall) {
		if *call != nil {
			marks[id] = *call
		}
	})
	return marks
}

// redateCallsInBackup returns a backup's file, named inside its competition's
// folder, with its calls to court dated after anything an open page holds. A
// match the live folder holds a mark for (live, by match id) takes that mark,
// ended, and every other standing call is ended: a backup says nothing about
// who is called now. An Undo puts the folder back, so a call standing in its
// safety copy stays on, dated anew. A file with nothing to change, or that
// holds no matches, is returned byte for byte.
func redateCallsInBackup(name string, raw []byte, live map[string]*CourtCall, undo bool, now time.Time) ([]byte, error) {
	changed := false
	redate := func(id string, call **CourtCall) {
		held := live[id]
		switch {
		case undo && *call != nil && (*call).On:
			kept := **call
			kept.At = cmp.Or(held, *call).Ended(now).At
			*call, changed = &kept, true
		case held != nil:
			*call, changed = held.Ended(now), true
		case *call != nil && (*call).On:
			*call, changed = (*call).Ended(now), true
		}
	}
	each, encode, err := callsIn(name, raw)
	if err != nil {
		return nil, err
	}
	if each != nil {
		each(redate)
	}
	if changed {
		return encode()
	}
	return raw, nil
}
