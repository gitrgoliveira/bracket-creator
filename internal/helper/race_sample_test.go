package helper

import (
	"math/rand/v2"
	"slices"
	"testing"
)

// raceSizeShare is how many sizes in a sweep a -race run visits: one in this
// many.
const raceSizeShare = 16

// sweepSizes is the entrant counts, or pool counts, from..to (both included)
// that a size sweep visits. Without the race detector (make go/test) it is every
// one. Under it (CI's coverage run, -race) the sweeps would run past the package
// timeout, and the detector looks for data races, which any size exercises as
// well as all of them, so it is one in raceSizeShare: a fixed-seed random
// choice, the same on every run, in ascending order. A fixed stride is not used
// because the rules turn on a size's remainder by the minimum pool size, and a
// stride would always land on the same remainders and skip whole families.
// always names sizes inside the range that it visits whatever the sample holds,
// such as the smallest ones a rule makes an exception for. Every size is still
// drawn and checked by make go/test.
func sweepSizes(from, to int, always ...int) []int {
	if to < from {
		return nil
	}
	all := make([]int, 0, to-from+1)
	for n := from; n <= to; n++ {
		all = append(all, n)
	}
	if !raceEnabled {
		return all
	}
	keep := max(1, len(all)/raceSizeShare)
	idx := rand.New(rand.NewPCG(0x5eed, uint64(from)<<32|uint64(to))).Perm(len(all))[:keep]
	out := make([]int, 0, keep+len(always))
	for _, i := range idx {
		out = append(out, all[i])
	}
	for _, n := range always {
		if from <= n && n <= to {
			out = append(out, n)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

func TestSweepSizes_AllWithoutRaceAndAFixedShareWithIt(t *testing.T) {
	got := sweepSizes(10, 209)
	if again := sweepSizes(10, 209); !slices.Equal(got, again) {
		t.Fatalf("sweepSizes is not deterministic: %v then %v", got, again)
	}
	want := 200
	if raceEnabled {
		want = 200 / raceSizeShare
	}
	if len(got) != want || !slices.IsSorted(got) || got[0] < 10 || got[len(got)-1] > 209 {
		t.Fatalf("sweepSizes(10, 209) = %d sizes %v, want %d ascending sizes inside the range", len(got), got, want)
	}
	if len(slices.Compact(slices.Clone(got))) != len(got) {
		t.Fatalf("sweepSizes repeats a size: %v", got)
	}
	if got := sweepSizes(10, 209, 9, 11, 11, 12, 210); !slices.Contains(got, 11) || !slices.Contains(got, 12) ||
		slices.Contains(got, 9) || slices.Contains(got, 210) || len(slices.Compact(slices.Clone(got))) != len(got) {
		t.Fatalf("sweepSizes with named sizes gave %v, want 11 and 12 once each and nothing outside the range", got)
	}
	if got := sweepSizes(5, 4); got != nil {
		t.Fatalf("an empty range gave %v", got)
	}
	if got := sweepSizes(7, 7); !slices.Equal(got, []int{7}) {
		t.Fatalf("a one-size range gave %v", got)
	}
}
