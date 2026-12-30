package state

import (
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

// callMarks reads the call mark, standing or ended, of every match in a live
// pool-matches.csv or bracket.json, by match id. A file that does not parse
// answers none, so a broken competition can still be restored over.
func callMarks(name string, raw []byte) map[string]*CourtCall {
	marks := map[string]*CourtCall{}
	keep := func(id string, c *CourtCall) {
		if c != nil {
			marks[id] = c
		}
	}
	switch name {
	case "pool-matches.csv":
		ms, err := parsePoolMatchesBytes(raw)
		if err != nil {
			return nil
		}
		for i := range ms {
			keep(ms[i].ID, ms[i].Call)
		}
	case "bracket.json":
		b, err := parseBracketBytes(raw)
		if err != nil {
			return nil
		}
		b.eachMatch(func(m *BracketMatch) { keep(m.ID, m.Call) })
	}
	return marks
}

// endCallsInBackup returns a backup's file, named inside its competition's
// folder, with every standing call ended: a backup says nothing about who is
// called now. A match the live folder holds a mark for (live, by match id)
// takes that mark, ended, which is later than anything an open page holds, so
// the page drops its mark. A file with nothing to end, or that holds no
// matches, is returned as it is, byte for byte.
func endCallsInBackup(name string, raw []byte, live map[string]*CourtCall, now time.Time) ([]byte, error) {
	ended := false
	end := func(id string, call **CourtCall) {
		if c := live[id]; c != nil {
			*call, ended = c.Ended(now), true
		} else if *call != nil && (*call).On {
			*call, ended = (*call).Ended(now), true
		}
	}
	switch name {
	case "pool-matches.csv":
		ms, err := parsePoolMatchesBytes(raw)
		if err != nil {
			return nil, err
		}
		for i := range ms {
			end(ms[i].ID, &ms[i].Call)
		}
		if ended {
			return encodePoolMatchesCSV(ms)
		}
	case "bracket.json":
		b, err := parseBracketBytes(raw)
		if err != nil {
			return nil, err
		}
		b.eachMatch(func(m *BracketMatch) { end(m.ID, &m.Call) })
		if ended {
			return json.MarshalIndent(b, "", "  ")
		}
	}
	return raw, nil
}
