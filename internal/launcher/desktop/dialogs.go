package desktop

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"strings"

	"github.com/ncruces/zenity"
)

// Dialogs is the system's own folder window and error box, through zenity:
// Win32 on Windows, osascript on macOS (brought to the front), and the
// qarma, zenity or matedialog program on Linux. It satisfies
// launcher.FolderPicker.
type Dialogs struct{}

// Available reports whether the computer can show the dialogs. Always true
// on Windows and macOS; on Linux, true when one of qarma, zenity or
// matedialog is installed.
func (Dialogs) Available() bool {
	return zenity.IsAvailable()
}

// PickFolder opens the folder window at startDir ("" for the window's own
// choice) and waits. It returns "" and no error when the window is closed
// without a choice.
func (Dialogs) PickFolder(ctx context.Context, title, startDir string) (string, error) {
	opts := []zenity.Option{zenity.Directory(), zenity.Title(title), zenity.Context(ctx)}
	if startDir != "" {
		// On Linux a path without a trailing slash makes the window open at
		// the folder's parent with the folder selected, not inside it.
		if runtime.GOOS == "linux" && !strings.HasSuffix(startDir, "/") {
			startDir += "/"
		}
		opts = append(opts, zenity.Filename(startDir))
	}
	path, err := zenity.SelectFile(opts...)
	if errors.Is(err, zenity.ErrCanceled) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("showing the folder window: %w", err)
	}
	return path, nil
}

// ShowError shows text in the system's error box with title and waits for
// it to be closed.
func (Dialogs) ShowError(title, text string) error {
	err := zenity.Error(text, zenity.Title(title), zenity.ErrorIcon)
	if err != nil && !errors.Is(err, zenity.ErrCanceled) {
		return fmt.Errorf("showing the error box: %w", err)
	}
	return nil
}
