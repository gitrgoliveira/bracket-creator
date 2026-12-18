package state

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

// setAsideName is a free name for a file kept beside the one that replaces it:
// "<filename>.<why>-<UTC timestamp>", with a counter when that second already
// has one, so no earlier copy is ever written over.
func (s *Store) setAsideName(compID, filename, why string) string {
	stamp := time.Now().UTC().Format("20060102-150405")
	target := fmt.Sprintf("%s.%s-%s", filename, why, stamp)
	for i := 2; ; i++ {
		if _, err := s.root.stat(s.compPath(compID, target)); os.IsNotExist(err) {
			return target
		}
		target = fmt.Sprintf("%s.%s-%s-%d", filename, why, stamp, i)
	}
}

// SetBracketAside makes room for another bracket over the same pools. It keeps
// the stored bracket.json as "bracket.json.replaced-<UTC timestamp>" and
// removes the history and the score event log of each of its matches, since
// the next bracket uses the same match ids (as DiscardDraw does). bracket.json
// itself stays until the caller saves the new one. It returns the copy's name.
func (s *Store) SetBracketAside(compID string) (string, error) {
	if err := ValidateCompetitionID(compID); err != nil {
		return "", err
	}
	mu, lockErr := s.lockCompWrite(compID)
	if lockErr != nil {
		return "", lockErr
	}
	defer mu.Unlock()
	return s.setBracketAsideLocked(compID, s.directWrite, s.directRemoveWAL)
}

func (t *storeTx) SetBracketAside(compID string) (string, error) {
	if err := t.checkCompID(compID); err != nil {
		return "", err
	}
	return t.store.setBracketAsideLocked(compID, t.txWriteFn(), t.txRemoveFn())
}

func (s *Store) setBracketAsideLocked(compID string, write writeFn, remove func(path string) error) (string, error) {
	raw, err := s.root.readFile(s.compPath(compID, "bracket.json"))
	if err != nil {
		return "", err
	}
	bracket, err := parseBracketBytes(raw)
	if err != nil {
		return "", err
	}
	name := s.setAsideName(compID, "bracket.json", "replaced")
	if err := write(s.compPath(compID, name), raw, 0600); err != nil {
		return "", err
	}
	for _, m := range DrawMatchesFrom(nil, bracket) {
		for _, path := range []string{s.matchHistoryPath(compID, m.ID), s.scoreLogPath(compID, m.ID)} {
			if _, err := s.root.stat(path); errors.Is(err, fs.ErrNotExist) {
				continue
			}
			if err := remove(path); err != nil {
				return "", fmt.Errorf("removing %s: %w", filepath.Base(path), err)
			}
		}
	}
	return name, nil
}
