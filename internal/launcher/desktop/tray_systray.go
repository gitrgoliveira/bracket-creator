//go:build !darwin || cgo

package desktop

import (
	"sync"

	"fyne.io/systray"
)

// Tray is the system's tray icon and its menu, through fyne.io/systray: the
// Windows notification area, the macOS menu bar and a Linux panel
// (StatusNotifierItem over D-Bus). It satisfies launcher.TrayHost. What the
// menu says, and what a click does, is the launcher package's.
//
// Importing systray locks the main goroutine to the main OS thread (its
// init), which the macOS menu bar needs: Run must be called from the main
// goroutine.
type Tray struct {
	mu    sync.Mutex
	items []*systray.MenuItem
}

// NewTray returns the system's tray, not yet shown.
func NewTray() *Tray { return &Tray{} }

// Available reports whether this build can show a tray icon: always, except on
// a Linux session with no D-Bus session bus. A Linux desktop with a bus but no
// tray host still shows nothing, which cannot be told from the program.
func (*Tray) Available() bool { return trayBusAvailable() }

// Run shows the icon and blocks until Quit. icon is the picture for this
// system (an ICO on Windows, a PNG elsewhere); a non-nil templateIcon is the
// macOS menu-bar template image the system tints for light and dark menu
// bars. The menu holds the groups' entries in order, a separator between two
// groups, every entry blank until Set. ready is called once the menu exists;
// clicked is called with an entry's index, counted across the groups, on a
// goroutine of the entry's own, for every click.
func (t *Tray) Run(icon, templateIcon []byte, tooltip string, groups []int, ready func(), clicked func(int)) {
	systray.Run(func() {
		if templateIcon != nil {
			systray.SetTemplateIcon(templateIcon, icon)
		} else {
			systray.SetIcon(icon)
		}
		systray.SetTooltip(tooltip)
		t.mu.Lock()
		for g, n := range groups {
			if g > 0 {
				systray.AddSeparator()
			}
			for range n {
				item := systray.AddMenuItem("", "")
				index := len(t.items)
				t.items = append(t.items, item)
				go func() {
					for range item.ClickedCh {
						clicked(index)
					}
				}()
			}
		}
		t.mu.Unlock()
		ready()
	}, nil)
}

// Set shows entry i reading title, clickable when enabled, and drawn only
// when visible. An entry the menu does not hold is left alone.
func (t *Tray) Set(i int, title string, enabled, visible bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if i < 0 || i >= len(t.items) {
		return
	}
	item := t.items[i]
	item.SetTitle(title)
	if enabled {
		item.Enable()
	} else {
		item.Disable()
	}
	if visible {
		item.Show()
	} else {
		item.Hide()
	}
}

// Quit removes the icon and makes Run return.
func (*Tray) Quit() { systray.Quit() }
