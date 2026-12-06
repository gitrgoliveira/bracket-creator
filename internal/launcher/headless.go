package launcher

// Display says whether this session can show the organiser anything: a
// browser, the tray icon, a folder window. Headless sessions still serve the
// tournament; the launch prints the address instead.
type Display struct {
	Headless bool
	// Reason says why the session is headless, for the terminal and the
	// launch log; empty when it is not.
	Reason string
}

// DetectDisplay judges the session from its environment (os.Getenv in the
// program). An SSH session is headless on every system, since whatever opens
// would open on the remote computer's screen, not the organiser's. On Linux
// and the other Unix systems a session with neither DISPLAY nor
// WAYLAND_DISPLAY has no screen. Windows and macOS sessions otherwise always
// have one. A Linux desktop with no tray host cannot be told apart here; the
// tray's own Available says it (the terminal then names Ctrl+C alone).
func DetectDisplay(goos string, getenv func(string) string) Display {
	for _, name := range []string{"SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"} {
		if getenv(name) != "" {
			return Display{Headless: true, Reason: "this is an SSH session (" + name + " is set)"}
		}
	}
	if goos == "windows" || goos == "darwin" {
		return Display{}
	}
	if getenv("DISPLAY") == "" && getenv("WAYLAND_DISPLAY") == "" {
		return Display{Headless: true, Reason: "there is no display (neither DISPLAY nor WAYLAND_DISPLAY is set)"}
	}
	return Display{}
}
