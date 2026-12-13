//go:build !windows

package cmd

// systemConsole on any system but Windows reports no console to act on, so
// PrepareConsole leaves the terminal as it is.
func systemConsole() consoleSystem {
	return consoleSystem{state: func() consoleState { return consoleState{} }}
}

// holdRunningMutex has nothing to hold outside Windows: only the Windows
// installer looks for a running copy.
func holdRunningMutex() {}
