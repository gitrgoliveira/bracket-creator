package state

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// newClosableStore opens a store on a fresh folder holding one competition
// whose folder root the store already holds.
func newClosableStore(t *testing.T, name string) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	s, err := NewStore(dir)
	require.NoError(t, err)
	require.NoError(t, s.SaveCompetition(&Competition{ID: "c1", Name: name}))
	got, err := s.LoadCompetition("c1")
	require.NoError(t, err)
	require.Equal(t, name, got.Name)
	return s, dir
}

// heldCompRoots counts the competition folder roots the store holds.
func heldCompRoots(s *Store) int {
	n := 0
	s.root.comps.entries.Range(func(_, _ any) bool { n++; return true })
	return n
}

// After Close every read and write of the store answers ErrStoreClosed, and
// nothing is written to the folder.
func TestStoreClose_LaterCallsAnswerErrStoreClosed(t *testing.T) {
	s, dir := newClosableStore(t, "Before")
	require.Positive(t, heldCompRoots(s), "the store holds the competition folder's root before Close")

	require.NoError(t, s.Close())
	assert.Zero(t, heldCompRoots(s), "Close closes and forgets every competition folder root")

	_, err := s.LoadCompetition("c1")
	assert.ErrorIs(t, err, ErrStoreClosed, "a read of a competition")
	_, err = s.ListCompetitions()
	assert.ErrorIs(t, err, ErrStoreClosed, "the competition list")
	_, err = s.LoadTournament()
	assert.ErrorIs(t, err, ErrStoreClosed, "the tournament")
	err = s.SaveCompetition(&Competition{ID: "c1", Name: "After"})
	assert.ErrorIs(t, err, ErrStoreClosed, "a write of a competition")
	err = s.SaveCompetition(&Competition{ID: "c2", Name: "New"})
	assert.ErrorIs(t, err, ErrStoreClosed, "a new competition")
	err = s.WithTransaction("c1", func(tx StoreTx) error {
		_, err := tx.LoadCompetition("c1")
		return err
	})
	assert.ErrorIs(t, err, ErrStoreClosed, "a transaction")

	_, statErr := os.Stat(filepath.Join(dir, "competitions", "c2"))
	assert.ErrorIs(t, statErr, fs.ErrNotExist, "a closed store makes no folder")
	reopened, err := NewStore(dir)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, reopened.Close()) })
	got, err := reopened.LoadCompetition("c1")
	require.NoError(t, err)
	assert.Equal(t, "Before", got.Name, "the write after Close never landed")
}

// Close can be called again: the second call does nothing and answers nil.
func TestStoreClose_IsIdempotent(t *testing.T) {
	s, _ := newClosableStore(t, "C")
	require.NoError(t, s.Close())
	require.NoError(t, s.Close())
	_, err := s.LoadCompetition("c1")
	assert.ErrorIs(t, err, ErrStoreClosed)
}

// A closed store never reaches the descriptors a store opened after it was
// handed: it reads nothing of the next folder, even where the system has
// reused the closed store's descriptor numbers for the new one.
func TestStoreClose_NeverReachesTheNextStoresFolder(t *testing.T) {
	old, _ := newClosableStore(t, "Old folder")
	require.NoError(t, old.Close())

	next, _ := newClosableStore(t, "Next folder")
	t.Cleanup(func() { require.NoError(t, next.Close()) })

	_, err := old.LoadCompetition("c1")
	require.ErrorIs(t, err, ErrStoreClosed)
	got, err := next.LoadCompetition("c1")
	require.NoError(t, err)
	assert.Equal(t, "Next folder", got.Name)
}

// Reads running while Close runs either finish or answer ErrStoreClosed;
// none fails any other way (run with -race for the lock side).
func TestStoreClose_ReadsRacingCloseAnswerErrStoreClosed(t *testing.T) {
	s, _ := newClosableStore(t, "C")
	start := make(chan struct{})
	var wg sync.WaitGroup
	errs := make(chan error, 64)
	for i := range 8 {
		wg.Go(func() {
			<-start
			for range 50 {
				var err error
				if i%2 == 0 {
					_, err = s.LoadCompetition("c1")
				} else {
					_, err = s.root.readFile(s.compPath("c1", "config.md"))
				}
				if err != nil && !errors.Is(err, ErrStoreClosed) {
					errs <- fmt.Errorf("reader %d: %w", i, err)
					return
				}
			}
		})
	}
	close(start)
	require.NoError(t, s.Close())
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Error(err)
	}
}

// A call Close overtook is answered fs.ErrClosed by os.Root; closedErr
// reports it as ErrStoreClosed, keeping the cause, and leaves every other
// error, and every error of an open store, as it is.
func TestDataRoot_ClosedErrReportsAnOvertakenCall(t *testing.T) {
	d, err := openDataRoot(t.TempDir())
	require.NoError(t, err)

	overtaken := &fs.PathError{Op: "open", Path: "x", Err: fs.ErrClosed}
	assert.Same(t, overtaken, d.closedErr(overtaken), "an open store leaves fs.ErrClosed alone")

	require.NoError(t, d.close())
	got := d.closedErr(overtaken)
	assert.ErrorIs(t, got, ErrStoreClosed)
	assert.ErrorIs(t, got, fs.ErrClosed, "the cause is kept")
	assert.Same(t, got, d.closedErr(got), "an error already naming the closed store is not wrapped again")

	missing := &fs.PathError{Op: "open", Path: "x", Err: fs.ErrNotExist}
	assert.Same(t, missing, d.closedErr(missing), "any other error is left as it is")
	assert.NoError(t, d.closedErr(nil))

	_, err = d.readFile(filepath.Join(d.folder, "tournament.md"))
	var pe *fs.PathError
	require.ErrorAs(t, err, &pe, "a call after close is refused as a PathError naming the path")
	assert.ErrorIs(t, err, ErrStoreClosed)
	assert.Equal(t, filepath.Join(d.folder, "tournament.md"), pe.Path)
}
