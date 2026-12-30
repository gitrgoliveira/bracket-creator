package state

import (
	"testing"

	bctest "github.com/gitrgoliveira/bracket-creator/internal/test"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestStoredStartStamp(t *testing.T) {
	assert.Equal(t, int64(7), StoredStartStamp(map[string]int64{GroupResult: 7, GroupPoints: 9}, 9), "the result group's stamp is the start's")
	assert.Equal(t, int64(9), StoredStartStamp(map[string]int64{GroupPoints: 9}, 9), "no result stamp: the match's")
	assert.Equal(t, int64(9), StoredStartStamp(nil, 9), "a match written before groups had stamps")
	assert.Zero(t, StoredStartStamp(nil, 0), "no stamp at all, and never the clock")
}

// startedAtRow is one match of a file from before startedAt was stored, and
// the start the load gives it.
type startedAtRow struct {
	id     string
	status MatchStatus
	stamps map[string]int64
	at     int64
	had    int64
	want   int64
}

var startedAtRows = []startedAtRow{
	{id: "Pool A-0", status: MatchStatusRunning, stamps: map[string]int64{GroupResult: 1000, GroupPoints: 2000}, at: 2000, want: 1000},
	{id: "Pool A-1", status: MatchStatusRunning, at: 3000, want: 3000},
	{id: "Pool A-2", status: MatchStatusRunning, want: 0},
	{id: "Pool A-3", status: MatchStatusScheduled, stamps: map[string]int64{GroupResult: 4000}, at: 4000, want: 0},
	{id: "Pool A-4", status: MatchStatusCompleted, stamps: map[string]int64{GroupResult: 5000}, at: 5000, want: 0},
	{id: "Pool A-5", status: MatchStatusRunning, stamps: map[string]int64{GroupResult: 7000}, at: 7000, had: 6000, want: 6000},
}

func TestUpgradeStartedAt_PoolMatches(t *testing.T) {
	dir := t.TempDir()
	s, err := NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, s.SaveCompetition(&Competition{ID: "c", Name: "C"}))
	var rows []MatchResult
	for _, r := range startedAtRows {
		rows = append(rows, MatchResult{
			ID: r.id, SideA: "Sato", SideB: "Mori", SideAID: "p1", SideBID: "p2", Status: r.status, Court: "A",
			ModifiedAt: r.at, GroupStamps: r.stamps, StartedAt: r.had,
		})
	}
	require.NoError(t, s.SavePoolMatches("c", rows))

	load := func() []byte {
		fresh, err := NewStore(dir)
		require.NoError(t, err)
		got, err := fresh.LoadPoolMatches("c")
		require.NoError(t, err)
		require.Len(t, got, len(startedAtRows))
		for i, r := range startedAtRows {
			assert.Equal(t, r.want, got[i].StartedAt, "%s (%s)", r.id, r.status)
			assert.False(t, got[i].EndedPause, "%s: no answer was ever given", r.id)
		}
		b, err := bctest.ReadFile(fresh.compPath("c", "pool-matches.csv"))
		require.NoError(t, err)
		return b
	}
	first := load()
	assert.Equal(t, string(first), string(load()), "loading twice gives the same file")
}

func TestUpgradeStartedAt_Bracket(t *testing.T) {
	dir := t.TempDir()
	s, err := NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, s.SaveCompetition(&Competition{ID: "c", Name: "C"}))
	round := func() []BracketMatch {
		var ms []BracketMatch
		for _, r := range startedAtRows {
			ms = append(ms, BracketMatch{
				ID: r.id, SideA: "Sato", SideB: "Mori", SideAID: "p1", SideBID: "p2", Status: r.status, Court: "A",
				ModifiedAt: r.at, GroupStamps: r.stamps, StartedAt: r.had,
			})
		}
		return ms
	}
	require.NoError(t, s.SaveBracket("c", &Bracket{
		Rounds: [][]BracketMatch{round()},
		ThirdPlaceMatch: &BracketMatch{
			ID: BronzeMatchID, SideA: "Ito", SideB: "Doi", SideAID: "p3", SideBID: "p4", Status: MatchStatusRunning, Court: "A",
			ModifiedAt: 8000, GroupStamps: map[string]int64{GroupResult: 8000},
		},
		TimesSettled: true,
	}))

	load := func() []byte {
		fresh, err := NewStore(dir)
		require.NoError(t, err)
		got, err := fresh.LoadBracket("c")
		require.NoError(t, err)
		for i, r := range startedAtRows {
			assert.Equal(t, r.want, got.Rounds[0][i].StartedAt, "%s (%s)", r.id, r.status)
			assert.False(t, got.Rounds[0][i].EndedPause)
		}
		require.NotNil(t, got.ThirdPlaceMatch)
		assert.Equal(t, int64(8000), got.ThirdPlaceMatch.StartedAt, "the 3rd-place match too")
		b, err := bctest.ReadFile(fresh.compPath("c", "bracket.json"))
		require.NoError(t, err)
		return b
	}
	first := load()
	assert.Equal(t, string(first), string(load()), "loading twice gives the same file")
}

// One store that cannot be read does not keep the other from its start.
func TestUpgradeStartedAt_OneUnreadableStoreDoesNotStopTheOther(t *testing.T) {
	s, err := NewStore(t.TempDir())
	require.NoError(t, err)
	require.NoError(t, s.SaveCompetition(&Competition{ID: "c", Name: "C"}))
	require.NoError(t, s.SaveBracket("c", &Bracket{Rounds: [][]BracketMatch{{{ID: "m", Status: MatchStatusRunning, ModifiedAt: 9}}}, TimesSettled: true}))
	require.NoError(t, s.atomicWrite(s.compPath("c", "pool-matches.csv"), []byte("a,\"b\nc"), 0600))

	require.Error(t, s.upgradeStartedAtLocked("c"))
	got, err := s.parseBracketFile(s.compPath("c", "bracket.json"))
	require.NoError(t, err)
	assert.Equal(t, int64(9), got.(*Bracket).Rounds[0][0].StartedAt)
}

// A pool-matches.csv written before the columns existed loads, and its running
// match takes the start from the stamps it holds.
func TestUpgradeStartedAt_FileWithoutTheColumns(t *testing.T) {
	dir := t.TempDir()
	s, err := NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, s.SaveCompetition(&Competition{ID: "c", Name: "C"}))
	old := "PoolName,MatchIdx,SideA,SideB,Winner,IpponsA,IpponsB,HansokuA,HansokuB,Decision,Status,Court,SubResults,ScheduledAt,ResultSource,Round,SideAID,SideBID,WinnerID,CorrectionReason,RepPlayerA,RepPlayerB,FlagsA,FlagsB,ReopenPending,DecisionBy,DecisionReason,Encho,ModifiedAt,GroupStamps,MarkIDs,ScoreVersion,EventSeqs,TurnedAway,ReplacedResult\n" +
		"Pool A,1,Kyoto,Osaka,,,,0,0,,running,B,,09:45,,0,id-a,id-b,,,,,0,0,false,,,0,2000,\"{\"\"result\"\":1500}\",,0,,,\n"
	require.NoError(t, s.atomicWrite(s.compPath("c", "pool-matches.csv"), []byte(old), 0600))

	fresh, err := NewStore(dir)
	require.NoError(t, err)
	got, err := fresh.LoadPoolMatches("c")
	require.NoError(t, err)
	require.Len(t, got, 1)
	assert.Equal(t, int64(1500), got[0].StartedAt)
}
