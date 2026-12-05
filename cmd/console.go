package cmd

import (
	"fmt"
	"os"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/launcher"
)

// PrepareConsole readies the program's console before any command is read,
// and is the first thing main does. On Windows a double-click must leave no
// command window open, while a run typed into a command window keeps that
// window, waits and prints there. Windows 11 24H2 and later do the first part
// themselves, from the manifest in rsrc_windows_*.syso (winres/app.manifest);
// on older Windows the program finds it is alone in a window Windows made for
// it, starts a copy of itself with no console and ends, so the window closes.
// The choice looks only at the console, never at the command: any start that
// gets a console window of its own is detached, as the manifest does on 24H2,
// so a Win+R or shortcut run of mobile-app or of a CLI command is too.
// It also holds the mutex the installer looks for. Elsewhere it does nothing.
func PrepareConsole() {
	prepareConsoleOn(systemConsole())
	holdRunningMutex()
}

// consoleState is what the program finds about its console as it starts.
type consoleState struct {
	// Procs is the number of programs on the console: 0 with no console at
	// all (or when the count could not be read), 1 when the program is
	// alone on it, 2 or more when it shares it with the shell it was typed
	// into.
	Procs int
	// HasWindow says the console has a window on screen.
	HasWindow bool
	// Restarted says this is the copy a first run started with no console.
	Restarted bool
}

// shouldRestartDetached is the one choice: restart with no console only when
// Windows made a console window for this program alone (a double-click, the
// Start menu, a shortcut, the installer's last page, on Windows before 24H2),
// and never in the copy such a restart started. It does not look at which
// command runs, because the manifest that does the same on 24H2 cannot: a
// server started this way has no window and no Ctrl+C, so a start that must
// keep its window is typed into a command window.
func shouldRestartDetached(s consoleState) bool {
	return !s.Restarted && s.Procs == 1 && s.HasWindow
}

// consoleSystem is what PrepareConsole asks of the operating system, so the
// steps can be tried on any computer with fakes.
type consoleSystem struct {
	// state reads the console as the program starts.
	state func() consoleState
	// restart starts a copy of the program, with the same arguments and no
	// console, marked with consoleRestartedEnv.
	restart func() error
	// free lets go of the console, for when the copy could not be started.
	free func() error
	// exit ends this run once the copy is started.
	exit func(code int)
	// logLine writes a line to the launch log (a double-click has no
	// terminal to say it in).
	logLine func(line string)
}

func prepareConsoleOn(sys consoleSystem) {
	if !shouldRestartDetached(sys.state()) {
		return
	}
	err := sys.restart()
	if err == nil {
		sys.exit(0)
		return
	}
	line := fmt.Sprintf("Bracket Creator could not start again without its command window (%v); it lets go of the window and carries on.", err)
	if ferr := sys.free(); ferr != nil {
		line = fmt.Sprintf("Bracket Creator could not start again without its command window (%v), nor let go of it (%v); it carries on, and closing that window stops the app.", err, ferr)
	}
	sys.logLine(line)
}

// writeLaunchLogLine adds line, with the time, to the launch log that a
// launch writes later in the same file. When the log cannot be written the
// line goes to stderr, which a console the program kept still shows.
func writeLaunchLogLine(line string) {
	err := appendLaunchLog(line)
	if err != nil {
		fmt.Fprintf(os.Stderr, "%s (the launch log could not be written: %v)\n", line, err)
	}
}

func appendLaunchLog(line string) error {
	path, err := launcher.LaunchLogPath()
	if err != nil {
		return err
	}
	f, err := launcher.OpenLaunchLog(path)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(f, "%s %s\n", time.Now().Format(time.RFC3339), line)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	return err
}
