package mobileapp

import (
	"encoding/base64"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// newTestCheckCodes is a registry on a clock the test moves.
func newTestCheckCodes(clock *time.Time) *checkCodeRegistry {
	r := newCheckCodeRegistry()
	r.now = func() time.Time { return *clock }
	return r
}

func TestCheckCodes_MintIs128BitURLSafeAndBound(t *testing.T) {
	clock := time.UnixMilli(1_800_000_000_000)
	r := newTestCheckCodes(&clock)
	code, expires, err := r.mint("http://192.168.1.20:8080", []string{"192.168.1.20"})
	require.NoError(t, err)
	raw, err := base64.RawURLEncoding.DecodeString(code)
	require.NoError(t, err, "a code is URL-safe base64 with no padding")
	assert.Len(t, raw, 16, "128 bits")
	assert.Equal(t, clock.Add(10*time.Minute), expires)

	other, _, err := r.mint("http://192.168.1.20:8080", []string{"192.168.1.20"})
	require.NoError(t, err)
	assert.NotEqual(t, code, other)

	var gotAddress string
	var gotAddresses []string
	passed, err := r.pass(code, func(address string, addresses []string) error {
		gotAddress, gotAddresses = address, addresses
		return nil
	})
	require.NoError(t, err)
	assert.True(t, passed)
	assert.Equal(t, "http://192.168.1.20:8080", gotAddress)
	assert.Equal(t, []string{"192.168.1.20"}, gotAddresses)
}

func TestCheckCodes_PassesOnce(t *testing.T) {
	clock := time.UnixMilli(1_800_000_000_000)
	r := newTestCheckCodes(&clock)
	code, _, err := r.mint("http://a", nil)
	require.NoError(t, err)
	calls := 0
	record := func(string, []string) error { calls++; return nil }
	passed, err := r.pass(code, record)
	require.NoError(t, err)
	assert.True(t, passed)
	passed, err = r.pass(code, record)
	require.NoError(t, err)
	assert.False(t, passed, "a spent code passes no more")
	assert.Equal(t, 1, calls)
}

func TestCheckCodes_ExpiredOrUnknownRecordsNothing(t *testing.T) {
	clock := time.UnixMilli(1_800_000_000_000)
	r := newTestCheckCodes(&clock)
	code, _, err := r.mint("http://a", nil)
	require.NoError(t, err)
	record := func(string, []string) error { t.Fatal("an expired or unknown code records nothing"); return nil }
	passed, err := r.pass("unknown", record)
	require.NoError(t, err)
	assert.False(t, passed)

	clock = clock.Add(10 * time.Minute)
	passed, err = r.pass(code, record)
	require.NoError(t, err)
	assert.False(t, passed, "a code passes until, not at, its expiry")
}

func TestCheckCodes_AFailedRecordLeavesTheCodeLive(t *testing.T) {
	clock := time.UnixMilli(1_800_000_000_000)
	r := newTestCheckCodes(&clock)
	code, _, err := r.mint("http://a", nil)
	require.NoError(t, err)
	passed, err := r.pass(code, func(string, []string) error { return errors.New("disk full") })
	require.Error(t, err)
	assert.False(t, passed)
	passed, err = r.pass(code, func(string, []string) error { return nil })
	require.NoError(t, err)
	assert.True(t, passed, "the phone can scan the code again")
}

func TestCheckCodes_CapDropsTheOldest(t *testing.T) {
	clock := time.UnixMilli(1_800_000_000_000)
	r := newTestCheckCodes(&clock)
	first, _, err := r.mint("http://a", nil)
	require.NoError(t, err)
	var last string
	for range maxCheckCodes {
		last, _, err = r.mint("http://a", nil)
		require.NoError(t, err)
	}
	assert.Len(t, r.codes, maxCheckCodes)
	assert.Len(t, r.order, maxCheckCodes)
	ok := func(string, []string) error { return nil }
	passed, err := r.pass(first, ok)
	require.NoError(t, err)
	assert.False(t, passed, "the oldest code was dropped")
	passed, err = r.pass(last, ok)
	require.NoError(t, err)
	assert.True(t, passed)
}

func TestCheckCodes_MintDropsExpiredCodes(t *testing.T) {
	clock := time.UnixMilli(1_800_000_000_000)
	r := newTestCheckCodes(&clock)
	_, _, err := r.mint("http://a", nil)
	require.NoError(t, err)
	clock = clock.Add(11 * time.Minute)
	_, _, err = r.mint("http://a", nil)
	require.NoError(t, err)
	assert.Len(t, r.codes, 1)
	assert.Len(t, r.order, 1)
}

func TestCheckCodes_RandomnessFailure(t *testing.T) {
	r := newCheckCodeRegistry()
	r.read = func([]byte) (int, error) { return 0, errors.New("no entropy") }
	_, _, err := r.mint("http://a", nil)
	require.Error(t, err)
	assert.Empty(t, r.codes)
}

type countingClearer struct{ calls int }

func (c *countingClearer) ClearAddressCheck() error { c.calls++; return nil }

func TestAddressChecksReset_DropsTheCodesAndTheStoredChecks(t *testing.T) {
	clock := time.UnixMilli(1_800_000_000_000)
	r := newTestCheckCodes(&clock)
	code, _, err := r.mint("http://a", nil)
	require.NoError(t, err)
	checks := &countingClearer{}
	require.NoError(t, addressChecksReset{codes: r, checks: checks}.ClearAddressCheck())
	assert.Equal(t, 1, checks.calls)
	passed, err := r.pass(code, func(string, []string) error { return nil })
	require.NoError(t, err)
	assert.False(t, passed, "a code made for the replaced tournament stores no pass")
}
