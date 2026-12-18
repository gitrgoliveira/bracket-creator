//go:build race

package helper

// raceEnabled says the tests run under the race detector, which slows the
// code about ten times, so the size sweeps visit a sample of the sizes (see
// sweepSizes in race_sample_test.go).
const raceEnabled = true
