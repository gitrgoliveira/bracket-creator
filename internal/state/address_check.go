package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"path/filepath"
	"slices"
)

// AddressCheckFilename is the file at the data folder's root that keeps the
// last phone test that passed and the organiser's "This address is right"
// confirmation. Both describe this computer's network, not the tournament,
// so, like court-control.json, no backup lists it (snapshotTournamentFilesLocked
// never reads it, so it never moves the backup fingerprint), no restore swaps
// it, and it is removed when the whole tournament is replaced.
const AddressCheckFilename = "address-check.json"

// AddressPass is the last phone test that passed: the base address the test
// QR code carried, this computer's addresses when the code was made (sorted),
// and when it passed (unix milliseconds).
type AddressPass struct {
	Address   string   `json:"address"`
	Addresses []string `json:"addresses"`
	At        int64    `json:"at"`
}

// AddressConfirmation is the organiser's "This address is right": the Public
// URL confirmed, this computer's addresses then (sorted), and when (unix
// milliseconds).
type AddressConfirmation struct {
	PublicURL string   `json:"publicURL"`
	Addresses []string `json:"addresses"`
	At        int64    `json:"at"`
}

// AddressCheck is the whole file. A nil part was never recorded.
type AddressCheck struct {
	Pass         *AddressPass         `json:"pass,omitempty"`
	Confirmation *AddressConfirmation `json:"confirmation,omitempty"`
}

func (s *Store) addressCheckPath() string {
	return filepath.Clean(filepath.Join(s.folder, AddressCheckFilename))
}

// LoadAddressCheck reads address-check.json. A missing file holds neither
// part. A file that cannot be read or parsed is logged at WARN and read as
// holding neither, so the organiser is asked to test again rather than
// refused anything. Every read goes to the disk.
func (s *Store) LoadAddressCheck() AddressCheck {
	s.mu.RLock()
	defer s.mu.RUnlock()
	s.tournamentMu.RLock()
	defer s.tournamentMu.RUnlock()
	return s.loadAddressCheckLocked()
}

func (s *Store) loadAddressCheckLocked() AddressCheck {
	path := s.addressCheckPath()
	raw, err := s.root.readFile(path)
	if err != nil {
		if !errors.Is(err, fs.ErrNotExist) {
			slog.Warn("state: address-check.json cannot be read; the address is read as not tested", "path", path, "error", err)
		}
		return AddressCheck{}
	}
	var stored AddressCheck
	if err := json.Unmarshal(raw, &stored); err != nil {
		slog.Warn("state: address-check.json cannot be parsed; the address is read as not tested", "path", path, "error", err)
		return AddressCheck{}
	}
	if stored.Pass != nil {
		stored.Pass.Addresses = sortedAddresses(stored.Pass.Addresses)
	}
	if stored.Confirmation != nil {
		stored.Confirmation.Addresses = sortedAddresses(stored.Confirmation.Addresses)
	}
	return stored
}

// sortedAddresses is a sorted copy of list without repeats, never nil, so
// two sets compare equal however they were listed.
func sortedAddresses(list []string) []string {
	out := slices.Clone(list)
	slices.Sort(out)
	out = slices.Compact(out)
	if out == nil {
		out = []string{}
	}
	return out
}

// saveAddressCheckLocked writes c. The caller holds s.mu and s.tournamentMu
// for writing.
func (s *Store) saveAddressCheckLocked(c AddressCheck) error {
	data, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return fmt.Errorf("encode %s: %w", AddressCheckFilename, err)
	}
	data = append(data, '\n')
	return s.atomicWrite(s.addressCheckPath(), data, 0o600)
}

// SaveAddressPass records a phone test that passed, keeping the
// confirmation. It reports whether the file changed: a pass for the address
// and the addresses already stored writes nothing and keeps the stored time.
func (s *Store) SaveAddressPass(p AddressPass) (bool, error) {
	p.Addresses = sortedAddresses(p.Addresses)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tournamentMu.Lock()
	defer s.tournamentMu.Unlock()
	c := s.loadAddressCheckLocked()
	if c.Pass != nil && c.Pass.Address == p.Address && slices.Equal(c.Pass.Addresses, p.Addresses) {
		return false, nil
	}
	c.Pass = &p
	return true, s.saveAddressCheckLocked(c)
}

// SaveAddressConfirmation records "This address is right", keeping the pass.
// It reports whether the file changed: a confirmation of the Public URL and
// the addresses already stored writes nothing and keeps the stored time.
func (s *Store) SaveAddressConfirmation(conf AddressConfirmation) (bool, error) {
	conf.Addresses = sortedAddresses(conf.Addresses)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tournamentMu.Lock()
	defer s.tournamentMu.Unlock()
	c := s.loadAddressCheckLocked()
	if c.Confirmation != nil && c.Confirmation.PublicURL == conf.PublicURL && slices.Equal(c.Confirmation.Addresses, conf.Addresses) {
		return false, nil
	}
	c.Confirmation = &conf
	return true, s.saveAddressCheckLocked(c)
}

// ClearAddressCheck removes address-check.json, forgetting the pass and the
// confirmation: the whole tournament was replaced (a new tournament, a full
// restore). A file already gone is no error.
func (s *Store) ClearAddressCheck() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tournamentMu.Lock()
	defer s.tournamentMu.Unlock()
	if err := s.root.remove(s.addressCheckPath()); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}
