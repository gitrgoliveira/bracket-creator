package helper

import (
	"errors"
	"strings"
)

// QualifierLabel is the place a pool's rank holds in the draw ("Pool A-1st")
// until the pool is decided.
func QualifierLabel(poolName string, rank int) string {
	return poolName + "-" + GetOrdinal(rank)
}

// QualifierLabels lists the places the knockout owes the pools: sends[i] is how
// many finishers pools[i] sends on.
func QualifierLabels(pools []Pool, sends []int) []string {
	var labels []string
	for i, p := range pools {
		for rank := 1; rank <= sends[i]; rank++ {
			labels = append(labels, QualifierLabel(p.PoolName, rank))
		}
	}
	return labels
}

// CheckEveryoneSeated compares who a knockout must hold with who it holds, and
// names everyone missing, seated more than once, or seated without a claim.
//
// It stays although the builders are right: a draw that dropped pool winners
// shipped in twelve releases because nothing compared the two lists. So due must
// come from the pools and their qualifier counts, or from the roster, and never
// from the code that built the draw.
//
// A name may be due twice, since two competitors from different dojos can share
// one.
func CheckEveryoneSeated(due, seated []string) error {
	seats := map[string]int{}
	for _, s := range seated {
		seats[s]++
	}
	owed := map[string]int{}
	var missing, twice, foreign []string
	for _, d := range due {
		owed[d]++
		if owed[d] > seats[d] {
			missing = append(missing, d)
		}
	}
	reported := map[string]bool{}
	for _, s := range seated {
		switch {
		case reported[s] || seats[s] <= owed[s]:
			continue
		case owed[s] == 0:
			foreign = append(foreign, s)
		default:
			twice = append(twice, s)
		}
		reported[s] = true
	}

	var faults []string
	for _, f := range []struct {
		what string
		who  []string
	}{
		{"no place for ", missing},
		{"more than one place for ", twice},
		{"a place for someone who should not be in it: ", foreign},
	} {
		if len(f.who) > 0 {
			faults = append(faults, f.what+strings.Join(f.who, ", "))
		}
	}
	if len(faults) == 0 {
		return nil
	}
	return errors.New("the knockout has " + strings.Join(faults, "; and "))
}
