package state

import "testing"

// ClearDerivedScoreFields drops everything only the server writes, the
// per-session event seqs included (stage 3 review 11, Y9): a client binding a
// whole MatchResult must not be able to claim which taps the log holds, or mark
// a match as called.
func TestClearDerivedScoreFields_DropsEveryDerivedField(t *testing.T) {
	m := MatchResult{
		MarkIDs:        &MarkIDs{A: []string{"x"}},
		ScoreVersion:   4,
		EventSeqs:      map[string]int64{"dev": 9},
		TurnedAway:     map[string]string{"dev.1": "beforeBaseline"},
		ReplacedResult: &ReplacedResult{WriteID: "w-1", Stamp: 5},
		Call:           &CourtCall{On: true, At: 6, Court: "A", SideAID: "p1", SideBID: "p2"},
		SubResults:     []SubMatchResult{{Position: 1, MarkIDs: &MarkIDs{B: []string{"y"}}}},
	}
	m.ClearDerivedScoreFields()
	if m.MarkIDs != nil || m.ScoreVersion != 0 || m.EventSeqs != nil || m.TurnedAway != nil || m.ReplacedResult != nil || m.Call != nil || m.SubResults[0].MarkIDs != nil {
		t.Fatalf("derived fields kept: marks %v, version %d, seqs %v, turned away %v, replaced %v, call %v, bout marks %v",
			m.MarkIDs, m.ScoreVersion, m.EventSeqs, m.TurnedAway, m.ReplacedResult, m.Call, m.SubResults[0].MarkIDs)
	}
}
