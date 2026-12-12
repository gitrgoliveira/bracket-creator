package mobileapp

import (
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"slices"
	"sync"
	"time"
)

// The phone test (bc-qrpt): the organiser's page shows a test QR code that
// carries <base address>/check/<code>; a phone that opens it proves the
// address reaches this server from the phone's network. The codes live in
// memory only: a restart forgets them, and the page shows a code as expired
// once its time is over, with New code beside it.

// EventAddressChecked announces that a phone test passed. It carries only
// {tested: true} and is organiser only (sseEventCatalogue): the organiser's
// pages read the address status again on its type alone, which a self-run
// tournament's public stream still delivers, with no data.
const EventAddressChecked EventType = "address_checked"

// EventAddressStatusUpdated announces that the stored address confirmation or
// print records changed. It carries no data (never an address) and is
// organiser only (sseEventCatalogue): the organiser's pages read the address
// status again on its type alone, which a self-run tournament's public stream
// still delivers, with no data.
const EventAddressStatusUpdated EventType = "address_status_updated"

const (
	// checkCodeBytes is a code's randomness: 128 bits.
	checkCodeBytes = 16
	// checkCodeTTL is how long a code can pass.
	checkCodeTTL = 10 * time.Minute
	// maxCheckCodes caps the registry: a new code past it drops the oldest.
	// One page shows one code at a time, so the cap only bounds a page that
	// asks again and again.
	maxCheckCodes = 32
)

// checkCode is one code: the base address it was made for, this computer's
// current addresses then (the set a pass is stored with), and when it stops
// passing.
type checkCode struct {
	address   string
	addresses []string
	expires   time.Time
}

// checkCodeRegistry holds the live codes. One per router.
type checkCodeRegistry struct {
	mu    sync.Mutex
	codes map[string]checkCode
	// order is the codes in the order they were made, oldest first, for the
	// cap.
	order []string
	now   func() time.Time
	// read makes the randomness; tests stub it.
	read func([]byte) (int, error)
}

func newCheckCodeRegistry() *checkCodeRegistry {
	return &checkCodeRegistry{codes: map[string]checkCode{}, now: time.Now, read: rand.Read}
}

// mint makes a code bound to address and addresses, dropping expired codes
// and, past the cap, the oldest.
func (r *checkCodeRegistry) mint(address string, addresses []string) (string, time.Time, error) {
	buf := make([]byte, checkCodeBytes)
	if _, err := r.read(buf); err != nil {
		return "", time.Time{}, fmt.Errorf("check code randomness: %w", err)
	}
	code := base64.RawURLEncoding.EncodeToString(buf)
	r.mu.Lock()
	defer r.mu.Unlock()
	now := r.now()
	r.dropExpiredLocked(now)
	for len(r.order) >= maxCheckCodes {
		delete(r.codes, r.order[0])
		r.order = r.order[1:]
	}
	expires := now.Add(checkCodeTTL)
	r.codes[code] = checkCode{address: address, addresses: slices.Clone(addresses), expires: expires}
	r.order = append(r.order, code)
	return code, expires, nil
}

func (r *checkCodeRegistry) dropExpiredLocked(now time.Time) {
	kept := r.order[:0]
	for _, c := range r.order {
		if entry, ok := r.codes[c]; ok && now.Before(entry.expires) {
			kept = append(kept, c)
			continue
		}
		delete(r.codes, c)
	}
	r.order = kept
}

// pass runs record for a live code and, when record succeeds, spends the
// code, so it passes once. An unknown, expired or spent code runs nothing
// and reports false. The registry stays locked across record, so two opens
// of one code record once, and a clear (a restore, a new tournament) never
// lands between the check and the record. A record that fails leaves the
// code live: the phone can scan it again.
func (r *checkCodeRegistry) pass(code string, record func(address string, addresses []string) error) (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	entry, ok := r.codes[code]
	if !ok {
		return false, nil
	}
	if !r.now().Before(entry.expires) {
		r.removeLocked(code)
		return false, nil
	}
	if err := record(entry.address, slices.Clone(entry.addresses)); err != nil {
		return false, err
	}
	r.removeLocked(code)
	return true, nil
}

func (r *checkCodeRegistry) removeLocked(code string) {
	delete(r.codes, code)
	if i := slices.Index(r.order, code); i >= 0 {
		r.order = slices.Delete(r.order, i, i+1)
	}
}

// clear drops every code: the whole tournament was replaced, and a code
// made for the old one must not store a pass for the new one.
func (r *checkCodeRegistry) clear() {
	r.mu.Lock()
	defer r.mu.Unlock()
	clear(r.codes)
	r.order = nil
}

// addressChecksReset forgets everything this computer knows of its
// addresses when the whole tournament is replaced: the live phone-test codes
// first, so none can store a pass after the file is gone, then the stored
// pass and confirmation (address-check.json).
type addressChecksReset struct {
	codes  *checkCodeRegistry
	checks addressCheckClearer
}

func (a addressChecksReset) ClearAddressCheck() error {
	a.codes.clear()
	return a.checks.ClearAddressCheck()
}
