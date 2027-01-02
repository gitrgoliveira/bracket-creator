package state

import "testing"

// ClearDerivedScoreFields drops everything only the server settles: what the
// score replay derives, the per-session event seqs included (stage 3 review 11,
// Y9), and when the match started with the answer kept beside it. A client
// binding a whole MatchResult must not be able to claim any of it.
func TestClearDerivedScoreFields_DropsEveryDerivedField(t *testing.T) {
	m := MatchResult{
		MarkIDs:        &MarkIDs{A: []string{"x"}},
		ScoreVersion:   4,
		EventSeqs:      map[string]int64{"dev": 9},
		TurnedAway:     map[string]string{"dev.1": "beforeBaseline"},
		ReplacedResult: &ReplacedResult{WriteID: "w-1", Stamp: 5},
		StartedAt:      6,
		EndedPause:     true,
		SubResults:     []SubMatchResult{{Position: 1, MarkIDs: &MarkIDs{B: []string{"y"}}}},
	}
	m.ClearDerivedScoreFields()
	if m.MarkIDs != nil || m.ScoreVersion != 0 || m.EventSeqs != nil || m.TurnedAway != nil || m.ReplacedResult != nil || m.SubResults[0].MarkIDs != nil {
		t.Fatalf("derived fields kept: marks %v, version %d, seqs %v, turned away %v, replaced %v, bout marks %v",
			m.MarkIDs, m.ScoreVersion, m.EventSeqs, m.TurnedAway, m.ReplacedResult, m.SubResults[0].MarkIDs)
	}
	if m.StartedAt != 0 || m.EndedPause {
		t.Fatalf("a client's start kept: startedAt %d, endedPause %v", m.StartedAt, m.EndedPause)
	}
}
