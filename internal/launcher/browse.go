package launcher

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
)

// FolderPicker is the computer's own folder window: the desktop package's
// Dialogs, or a fake in tests.
type FolderPicker interface {
	// Available reports whether the computer has a folder window to offer.
	// On Linux that needs one of the qarma, zenity or matedialog programs;
	// Windows and macOS always have one.
	Available() bool
	// PickFolder opens the folder window at startDir ("" for its own choice)
	// and waits for it. It returns the chosen folder, or "" and no error when
	// the organiser closes the window without choosing.
	PickFolder(ctx context.Context, title, startDir string) (string, error)
}

// BrowseTitle is the folder window's title.
const BrowseTitle = "Choose the tournament folder"

// ErrBrowseUnavailable is returned by Pick when the computer has no folder
// window to offer; the page then greys its Browse button and asks for the
// path to be pasted.
var ErrBrowseUnavailable = errors.New("this computer has no folder window to offer")

// ErrBrowseBusy is returned by Pick while a folder window is already open, so
// a second press of Browse never stacks a second window behind the first.
var ErrBrowseBusy = errors.New("the folder window is already open")

// Browse runs the folder page's Browse button: one folder window at a time,
// opened near the folder the page already names. Safe for concurrent use.
type Browse struct {
	picker FolderPicker
	mu     sync.Mutex
	busy   bool
}

// NewBrowse returns the Browse button's runner over picker. A nil picker (a
// session with no display) is a computer with no folder window.
func NewBrowse(picker FolderPicker) *Browse {
	return &Browse{picker: picker}
}

// Available reports whether Browse can open a folder window at all.
func (b *Browse) Available() bool {
	return b.picker != nil && b.picker.Available()
}

// BrowseResult is what the folder window gave back. Cancelled is set when it
// was closed without a choice; the page then leaves its path box as it was.
type BrowseResult struct {
	Path      string
	Cancelled bool
}

// Pick opens the folder window and waits for the organiser's choice. near is
// the path the page's box holds: the window opens at it, or at the closest
// folder above it that exists, so a half-typed path still starts somewhere
// useful. ctx ends the wait (the window is dismissed with it).
func (b *Browse) Pick(ctx context.Context, near string) (BrowseResult, error) {
	if !b.Available() {
		return BrowseResult{}, ErrBrowseUnavailable
	}
	b.mu.Lock()
	if b.busy {
		b.mu.Unlock()
		return BrowseResult{}, ErrBrowseBusy
	}
	b.busy = true
	b.mu.Unlock()
	defer func() {
		b.mu.Lock()
		b.busy = false
		b.mu.Unlock()
	}()

	chosen, err := b.picker.PickFolder(ctx, BrowseTitle, startFolder(near))
	if err != nil {
		return BrowseResult{}, fmt.Errorf("the folder window: %w", err)
	}
	if chosen == "" {
		return BrowseResult{Cancelled: true}, nil
	}
	return BrowseResult{Path: filepath.Clean(chosen)}, nil
}

// startFolder is the existing folder closest to near: near itself when it is
// a folder, else the nearest folder above it, else "" (the window's own
// choice). Only a full path is followed.
func startFolder(near string) string {
	if near == "" || !filepath.IsAbs(near) {
		return ""
	}
	dir := filepath.Clean(near)
	for {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return ""
		}
		dir = parent
	}
}
