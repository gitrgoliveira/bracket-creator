package launcher

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fakePicker struct {
	available bool
	result    string
	err       error

	mu      sync.Mutex
	titles  []string
	starts  []string
	release chan struct{} // when set, PickFolder waits for it
	entered chan struct{} // when set, PickFolder signals it is open
}

func (f *fakePicker) Available() bool { return f.available }

func (f *fakePicker) PickFolder(ctx context.Context, title, startDir string) (string, error) {
	f.mu.Lock()
	f.titles = append(f.titles, title)
	f.starts = append(f.starts, startDir)
	f.mu.Unlock()
	if f.entered != nil {
		f.entered <- struct{}{}
	}
	if f.release != nil {
		select {
		case <-f.release:
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	return f.result, f.err
}

func TestBrowse_Unavailable(t *testing.T) {
	assert.False(t, NewBrowse(nil).Available(), "no display, no folder window")
	_, err := NewBrowse(nil).Pick(context.Background(), "")
	assert.ErrorIs(t, err, ErrBrowseUnavailable)

	p := &fakePicker{available: false}
	b := NewBrowse(p)
	assert.False(t, b.Available())
	_, err = b.Pick(context.Background(), "")
	assert.ErrorIs(t, err, ErrBrowseUnavailable)
	assert.Empty(t, p.titles, "no window is attempted")
}

func TestBrowse_PicksAndCleans(t *testing.T) {
	dir := t.TempDir()
	p := &fakePicker{available: true, result: dir + string(filepath.Separator)}
	b := NewBrowse(p)
	assert.True(t, b.Available())
	res, err := b.Pick(context.Background(), dir)
	require.NoError(t, err)
	assert.Equal(t, BrowseResult{Path: dir}, res)
	assert.Equal(t, []string{BrowseTitle}, p.titles)
	assert.Equal(t, []string{dir}, p.starts)
}

func TestBrowse_Cancelled(t *testing.T) {
	b := NewBrowse(&fakePicker{available: true})
	res, err := b.Pick(context.Background(), "")
	require.NoError(t, err)
	assert.Equal(t, BrowseResult{Cancelled: true}, res)
}

func TestBrowse_PickerError(t *testing.T) {
	p := &fakePicker{available: true, err: errors.New("osascript failed")}
	_, err := NewBrowse(p).Pick(context.Background(), "")
	assert.ErrorIs(t, err, p.err)
}

func TestBrowse_StartsNearTheTypedPath(t *testing.T) {
	base := t.TempDir()
	file := filepath.Join(base, "a-file")
	require.NoError(t, os.WriteFile(file, []byte("x"), 0o600))
	cases := map[string]struct {
		near string
		want string
	}{
		"empty":            {"", ""},
		"relative":         {"half/typed", ""},
		"existing folder":  {base, base},
		"half-typed child": {filepath.Join(base, "not", "yet"), base},
		"a file":           {file, base},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			p := &fakePicker{available: true}
			_, err := NewBrowse(p).Pick(context.Background(), c.near)
			require.NoError(t, err)
			assert.Equal(t, []string{c.want}, p.starts)
		})
	}
}

func TestStartFolder_RootWhenNothingBelowExists(t *testing.T) {
	root := filepath.VolumeName(t.TempDir()) + string(filepath.Separator)
	got := startFolder(filepath.Join(root, "no-such-folder-bc-launcher", "deeper"))
	assert.Equal(t, root, got, "the disk's root always exists")
}

func TestBrowse_OneWindowAtATime(t *testing.T) {
	p := &fakePicker{
		available: true,
		result:    t.TempDir(),
		release:   make(chan struct{}),
		entered:   make(chan struct{}, 1),
	}
	b := NewBrowse(p)
	done := make(chan error, 1)
	go func() {
		_, err := b.Pick(context.Background(), "")
		done <- err
	}()
	<-p.entered

	_, err := b.Pick(context.Background(), "")
	assert.ErrorIs(t, err, ErrBrowseBusy, "a second press while the window is open")

	close(p.release)
	require.NoError(t, <-done)

	// Once the window is closed, Browse works again.
	p.release = nil
	p.entered = nil
	_, err = b.Pick(context.Background(), "")
	require.NoError(t, err)
}

func TestBrowse_ContextEndsTheWait(t *testing.T) {
	p := &fakePicker{available: true, release: make(chan struct{})}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := NewBrowse(p).Pick(ctx, "")
	assert.ErrorIs(t, err, context.Canceled)
}
