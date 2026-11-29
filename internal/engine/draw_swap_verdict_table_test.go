package engine

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type swapVerdictCasesFile struct {
	About string            `json:"about"`
	Cases []swapVerdictCase `json:"cases"`
}

type swapVerdictCase struct {
	Name       string `json:"name"`
	Separation struct {
		Before []DojoMeeting `json:"before"`
		After  []DojoMeeting `json:"after"`
	} `json:"separation"`
	Verdict string   `json:"verdict"`
	Dojos   []string `json:"dojos"`
}

func loadSwapVerdictCases(t *testing.T) swapVerdictCasesFile {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("testdata", "swap_verdict_cases.json"))
	require.NoError(t, err)
	var cf swapVerdictCasesFile
	require.NoError(t, json.Unmarshal(data, &cf))
	require.NotEmpty(t, cf.Cases)
	return cf
}

func TestSwapVerdictTable(t *testing.T) {
	cf := loadSwapVerdictCases(t)
	for _, tc := range cf.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			afterByPair := make(map[[2]string]DojoMeeting, len(tc.Separation.After))
			for _, row := range tc.Separation.After {
				afterByPair[pairIDs(row.A.ID, row.B.ID)] = row
			}
			var tallies []dojoTally
			for _, row := range tc.Separation.Before {
				next, ok := afterByPair[pairIDs(row.A.ID, row.B.ID)]
				if !ok {
					continue
				}
				key := strings.ToLower(strings.Join(strings.Fields(row.Dojo), " "))
				idx := tallyIndex(&tallies, key, row.Dojo)
				tallies[idx].before = append(tallies[idx].before, rankMeeting(row))
				tallies[idx].after = append(tallies[idx].after, rankMeeting(next))
			}

			verdict, _, dojos := judgeDojos(tallies)
			assert.Equal(t, tc.Verdict, verdict)
			if len(tc.Dojos) == 0 {
				assert.Empty(t, dojos)
			} else {
				assert.Equal(t, tc.Dojos, dojos)
			}
		})
	}
}
