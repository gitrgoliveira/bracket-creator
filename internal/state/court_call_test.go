package state

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	courtCallMadeAt = int64(1_798_500_000_000)
	courtCallNow    = int64(1_798_500_060_000)
)

// newCourtCallStore is a store whose clock stands at courtCallNow, a minute
// after the calls these tests make.
func newCourtCallStore(t *testing.T) *Store {
	t.Helper()
	s := newLockedCacheStore(t, &Competition{ID: "c", Name: "Open"})
	s.clock = func() time.Time { return time.UnixMilli(courtCallNow) }
	return s
}

func standingCall() *CourtCall {
	return &CourtCall{On: true, At: courtCallMadeAt, Court: "A", SideAID: "p1", SideBID: "p2"}
}

// courtCallMatch is what a call's ending depends on, for the pool and the
// knockout store alike.
type courtCallMatch struct {
	Status  MatchStatus `json:"status"`
	Court   string      `json:"court"`
	SideAID string      `json:"sideAId"`
	SideBID string      `json:"sideBId"`
	Call    *CourtCall  `json:"call"`
	// ScheduledAt is the match's time, which a call does not depend on.
	ScheduledAt string `json:"-"`
}

func calledMatch() courtCallMatch {
	return courtCallMatch{
		Status: MatchStatusScheduled, Court: "A", SideAID: "p1", SideBID: "p2",
		Call: standingCall(), ScheduledAt: "09:00",
	}
}

func (m courtCallMatch) pool() MatchResult {
	return MatchResult{
		ID: "Pool A-0", SideA: "Sato", SideB: "Mori", SideAID: m.SideAID, SideBID: m.SideBID,
		Status: m.Status, Court: m.Court, ScheduledAt: m.ScheduledAt, Call: m.Call,
	}
}

func (m courtCallMatch) bracket(id string) BracketMatch {
	return BracketMatch{
		ID: id, SideA: "Sato", SideB: "Mori", SideAID: m.SideAID, SideBID: m.SideBID,
		Status: m.Status, Court: m.Court, ScheduledAt: m.ScheduledAt, Call: m.Call,
	}
}

// courtCallDoor is one place a match is stored: a pool row, a knockout round
// match or the third-place match beside the rounds.
type courtCallDoor struct {
	name string
	file string
	save func(tx StoreTx, m courtCallMatch) error
	load func(s *Store) (*CourtCall, error)
}

func courtCallDoors() []courtCallDoor {
	bracketDoor := func(name string, put func(BracketMatch) *Bracket, id string) courtCallDoor {
		return courtCallDoor{
			name: name, file: "bracket.json",
			save: func(tx StoreTx, m courtCallMatch) error { return tx.SaveBracket("c", put(m.bracket(id))) },
			load: func(s *Store) (*CourtCall, error) {
				b, err := s.LoadBracket("c")
				if err != nil {
					return nil, err
				}
				bm := b.MatchByID(id)
				if bm == nil {
					return nil, errors.New("no match " + id)
				}
				return bm.Call, nil
			},
		}
	}
	return []courtCallDoor{
		{
			name: "pool", file: "pool-matches.csv",
			save: func(tx StoreTx, m courtCallMatch) error {
				return tx.SavePoolMatches("c", []MatchResult{m.pool()})
			},
			load: func(s *Store) (*CourtCall, error) {
				ms, err := s.LoadPoolMatches("c")
				if err != nil {
					return nil, err
				}
				if len(ms) != 1 {
					return nil, errors.New("want one pool match")
				}
				return ms[0].Call, nil
			},
		},
		bracketDoor("knockout", func(m BracketMatch) *Bracket {
			return &Bracket{Rounds: [][]BracketMatch{{m}}}
		}, "m-r1-0"),
		bracketDoor("third place", func(m BracketMatch) *Bracket {
			return &Bracket{Rounds: [][]BracketMatch{{}}, ThirdPlaceMatch: &m}
		}, BronzeMatchID),
	}
}

// requireStoredCall checks the call in memory and, through a store opened anew
// on the same folder, on disk.
func requireStoredCall(t *testing.T, s *Store, d courtCallDoor, want *CourtCall) {
	t.Helper()
	inMemory, err := d.load(s)
	require.NoError(t, err)
	require.Equal(t, want, inMemory, "the copy published in memory")
	reopened, err := NewStore(s.folder)
	require.NoError(t, err)
	onDisk, err := d.load(reopened)
	require.NoError(t, err)
	require.Equal(t, want, onDisk, "the copy on disk")
}

func saveCourtCall(t *testing.T, s *Store, d courtCallDoor, m courtCallMatch) {
	t.Helper()
	require.NoError(t, s.WithTransaction("c", func(tx StoreTx) error { return d.save(tx, m) }))
}

// The table is read by the browser's test too (called_mark.jsx), so the server
// and every screen agree on when a match reads as called.
func TestCourtCall_SharedTable(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "court_call_cases.json"))
	require.NoError(t, err)
	var table struct {
		Cases []struct {
			Name   string         `json:"name"`
			Match  courtCallMatch `json:"match"`
			Called bool           `json:"called"`
		} `json:"cases"`
	}
	require.NoError(t, json.Unmarshal(raw, &table))
	require.NotEmpty(t, table.Cases)
	for _, c := range table.Cases {
		t.Run(c.Name, func(t *testing.T) {
			pool, knockout := c.Match.pool(), c.Match.bracket("m-r1-0")
			assert.Equal(t, c.Called, pool.IsCalled(), "pool")
			assert.Equal(t, c.Called, knockout.IsCalled(), "knockout")

			// The savers keep exactly the calls the table says stand.
			for _, d := range courtCallDoors() {
				s := newCourtCallStore(t)
				saveCourtCall(t, s, d, c.Match)
				got, err := d.load(s)
				require.NoError(t, err)
				assert.Equal(t, c.Called, got != nil && got.On, d.name)
			}
		})
	}
}

func TestCourtCall_SurvivesAReopen(t *testing.T) {
	for _, d := range courtCallDoors() {
		t.Run(d.name, func(t *testing.T) {
			s := newCourtCallStore(t)
			saveCourtCall(t, s, d, calledMatch())
			requireStoredCall(t, s, d, standingCall())
		})
	}
}

func TestCourtCall_ATimeChangeKeepsIt(t *testing.T) {
	for _, d := range courtCallDoors() {
		t.Run(d.name, func(t *testing.T) {
			s := newCourtCallStore(t)
			saveCourtCall(t, s, d, calledMatch())
			moved := calledMatch()
			moved.ScheduledAt = "11:30"
			saveCourtCall(t, s, d, moved)
			requireStoredCall(t, s, d, standingCall())
		})
	}
}

// Whatever write stops a match from waiting for the two competitors who were
// called ends the call, on disk and in memory, and leaves the caller's own mark
// as it was.
func TestCourtCall_EndedByTheSavers(t *testing.T) {
	changes := map[string]func(m *courtCallMatch){
		"started":            func(m *courtCallMatch) { m.Status = MatchStatusRunning },
		"finished":           func(m *courtCallMatch) { m.Status = MatchStatusCompleted },
		"another shiaijo":    func(m *courtCallMatch) { m.Court = "B" },
		"another first side": func(m *courtCallMatch) { m.SideAID = "p3" },
		"another other side": func(m *courtCallMatch) { m.SideBID = "p3" },
	}
	ended := standingCall()
	ended.On, ended.At = false, courtCallNow
	for _, d := range courtCallDoors() {
		for name, change := range changes {
			t.Run(d.name+"/"+name, func(t *testing.T) {
				s := newCourtCallStore(t)
				m := calledMatch()
				saveCourtCall(t, s, d, m)
				change(&m)
				saveCourtCall(t, s, d, m)
				requireStoredCall(t, s, d, ended)
				require.Equal(t, standingCall(), m.Call, "the caller's mark is not changed")
			})
		}
	}
}

// An ended call is history: later saves leave its time alone, so a call made
// after it is not judged against the time of an unrelated write.
func TestCourtCall_AnEndedCallIsNotEndedAgain(t *testing.T) {
	for _, d := range courtCallDoors() {
		t.Run(d.name, func(t *testing.T) {
			s := newCourtCallStore(t)
			m := calledMatch()
			m.Status = MatchStatusRunning
			m.Call.On = false
			saveCourtCall(t, s, d, m)
			want := standingCall()
			want.On = false
			requireStoredCall(t, s, d, want)
		})
	}
}

// Rows saved twice in one transaction (a writer that keeps its own rows) end
// the call both times.
func TestCourtCall_TheSameRowsSavedTwiceInOneTransaction(t *testing.T) {
	ended := standingCall()
	ended.On, ended.At = false, courtCallNow
	for _, d := range courtCallDoors() {
		t.Run(d.name, func(t *testing.T) {
			s := newCourtCallStore(t)
			m := calledMatch()
			m.Status = MatchStatusRunning
			require.NoError(t, s.WithTransaction("c", func(tx StoreTx) error {
				if err := d.save(tx, m); err != nil {
					return err
				}
				return d.save(tx, m)
			}))
			requireStoredCall(t, s, d, ended)
			require.Equal(t, standingCall(), m.Call)
		})
	}
}

// A tablet with a fast clock can stamp a call later than the server's time; the
// end is later still, so that call sent again never reads as newer.
func TestCourtCall_TheEndIsLaterThanAFastClocksCall(t *testing.T) {
	ahead := courtCallNow + 4_000
	for _, d := range courtCallDoors() {
		t.Run(d.name, func(t *testing.T) {
			s := newCourtCallStore(t)
			m := calledMatch()
			m.Call.At = ahead
			m.Status = MatchStatusRunning
			saveCourtCall(t, s, d, m)
			want := standingCall()
			want.On, want.At = false, ahead+1
			requireStoredCall(t, s, d, want)
		})
	}
}

func TestCourtCall_Ended(t *testing.T) {
	now := time.UnixMilli(courtCallNow)

	call := standingCall()
	want := standingCall()
	want.On, want.At = false, courtCallNow
	assert.Equal(t, want, call.Ended(now))
	assert.Equal(t, standingCall(), call, "the call it was asked of is not changed")

	// Ending what has already ended moves the time on, never back.
	want.At = courtCallNow + 1
	assert.Equal(t, want, call.Ended(now).Ended(now))
	assert.Equal(t, want, call.Ended(now).Ended(now.Add(-time.Hour)))

	// A match never called still gets the time, so a call made before it and
	// arriving after it is recognised as late.
	var none *CourtCall
	assert.Equal(t, &CourtCall{At: courtCallNow}, none.Ended(now))
	assert.Nil(t, none.Clone())
}

// A file written before the mark reads as not called, and still parses.
func TestCourtCall_AFileWithNoMarkReadsAsNotCalled(t *testing.T) {
	old := map[string]string{
		"pool": "PoolName,MatchIdx,SideA,SideB,Winner,IpponsA,IpponsB,HansokuA,HansokuB,Decision,Status,Court," +
			"SubResults,ScheduledAt,ResultSource,Round,SideAID,SideBID,WinnerID,CorrectionReason,RepPlayerA,RepPlayerB," +
			"FlagsA,FlagsB,ReopenPending,DecisionBy,DecisionReason,Encho,ModifiedAt,GroupStamps,MarkIDs,ScoreVersion," +
			"EventSeqs,TurnedAway,ReplacedResult\n" +
			"Pool A,0,Sato,Mori,,,,0,0,,scheduled,A,,09:00,,0,p1,p2,,,,,0,0,false,,,0,0,,,,,,\n",
		"knockout":    `{"rounds":[[{"id":"m-r1-0","sideA":"Sato","sideB":"Mori","sideAId":"p1","sideBId":"p2","status":"scheduled","court":"A"}]]}`,
		"third place": `{"rounds":[[]],"thirdPlaceMatch":{"id":"m-bronze","sideA":"Sato","sideB":"Mori","sideAId":"p1","sideBId":"p2","status":"scheduled","court":"A"}}`,
	}
	for _, d := range courtCallDoors() {
		t.Run(d.name, func(t *testing.T) {
			s := newCourtCallStore(t)
			require.NoError(t, s.atomicWrite(s.compPath("c", d.file), []byte(old[d.name]), 0600))
			requireStoredCall(t, s, d, nil)

			// Called and read back: the old file takes the mark on its next save.
			saveCourtCall(t, s, d, calledMatch())
			requireStoredCall(t, s, d, standingCall())
		})
	}
}

// A cell damaged by hand reads as not called, and the rest of the row is good.
func TestCourtCall_ADamagedCellReadsAsNotCalled(t *testing.T) {
	m := calledMatch().pool()
	raw, err := encodePoolMatchesCSV([]MatchResult{m})
	require.NoError(t, err)
	records, err := parsePoolMatchesBytes(raw)
	require.NoError(t, err)
	require.Equal(t, standingCall(), records[0].Call)

	column := poolMatchColumns[len(poolMatchColumns)-1]
	require.Equal(t, "Call", column.name, "the mark is the last column")
	var damaged MatchResult
	column.take(&damaged, `{"on":true,"at":"soon"`)
	assert.Nil(t, damaged.Call)
}

func TestBracket_CarryEndedCalls(t *testing.T) {
	now := time.UnixMilli(courtCallNow)
	fastAt := courtCallNow + 4_000
	fastStanding := &CourtCall{On: true, At: fastAt, Court: "A", SideAID: "p1", SideBID: "p2"}
	alreadyEnded := &CourtCall{On: false, At: courtCallMadeAt, Court: "A", SideAID: "p1", SideBID: "p2"}
	bronzeStanding := standingCall()
	oldBronze := BracketMatch{ID: BronzeMatchID, Call: bronzeStanding}
	old := &Bracket{
		Rounds: [][]BracketMatch{{
			{ID: "m-r1-0", Call: fastStanding},
			{ID: "m-r1-1", Call: alreadyEnded},
			{ID: "m-r1-2"},
		}},
		ThirdPlaceMatch: &oldBronze,
	}
	newBronze := BracketMatch{ID: BronzeMatchID}
	rebuilt := &Bracket{
		Rounds: [][]BracketMatch{{
			{ID: "m-r1-0"},
			{ID: "m-r1-1"},
			{ID: "m-r1-2"},
		}},
		ThirdPlaceMatch: &newBronze,
	}

	rebuilt.CarryEndedCalls(old, now)

	assert.Equal(t, fastStanding.Ended(now), rebuilt.Rounds[0][0].Call)
	assert.Equal(t, fastAt+1, rebuilt.Rounds[0][0].Call.At)
	assert.Equal(t, alreadyEnded.Ended(now), rebuilt.Rounds[0][1].Call)
	assert.Nil(t, rebuilt.Rounds[0][2].Call)
	assert.Equal(t, bronzeStanding.Ended(now), rebuilt.ThirdPlaceMatch.Call)
}
