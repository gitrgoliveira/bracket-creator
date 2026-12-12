//go:build windows

package cmd

import (
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// The console calls golang.org/x/sys/windows does not wrap.
var (
	kernel32                  = windows.NewLazySystemDLL("kernel32.dll")
	procGetConsoleProcessList = kernel32.NewProc("GetConsoleProcessList")
	procGetConsoleWindow      = kernel32.NewProc("GetConsoleWindow")
	procFreeConsole           = kernel32.NewProc("FreeConsole")
)

// consoleRestartedEnv marks the copy of the program that a double-click
// started with no console, so that copy never restarts again.
const consoleRestartedEnv = "BRACKET_CREATOR_CONSOLE_RESTARTED"

// runningMutexName is the named mutex the program holds while it runs. The
// installer (AppMutex) finds it and asks the organiser to quit the app before
// an install, an upgrade or an uninstall goes ahead.
const runningMutexName = "BracketCreatorRunning"

func systemConsole() consoleSystem {
	return consoleSystem{
		state:   windowsConsoleState,
		restart: restartWithoutConsole,
		free:    freeConsole,
		exit:    os.Exit,
		logLine: writeLaunchLogLine,
	}
}

// windowsConsoleState reads the console and takes the restart marker away, so
// nothing the copy starts in turn (the browser, a file window) inherits it.
func windowsConsoleState() consoleState {
	restarted := os.Getenv(consoleRestartedEnv) != ""
	if restarted {
		if err := os.Unsetenv(consoleRestartedEnv); err != nil {
			slog.Debug("console: the restart marker could not be cleared", "err", err)
		}
	}
	return consoleState{
		Procs:     consoleProcessCount(),
		HasWindow: consoleWindow() != 0,
		Restarted: restarted,
	}
}

// consoleProcessCount is GetConsoleProcessList's count: the programs on this
// program's console, 0 when it has none or the count cannot be read. A list
// too small for them all still answers the full count.
func consoleProcessCount() int {
	if err := procGetConsoleProcessList.Find(); err != nil {
		return 0
	}
	var list [4]uint32
	n, _, callErr := procGetConsoleProcessList.Call(uintptr(unsafe.Pointer(&list[0])), uintptr(len(list)))
	if n == 0 {
		slog.Debug("console: the console's programs could not be counted", "err", callErr)
	}
	return int(n)
}

// consoleWindow is GetConsoleWindow's answer, 0 when the console has no
// window (or the program has no console).
func consoleWindow() uintptr {
	if err := procGetConsoleWindow.Find(); err != nil {
		return 0
	}
	h, _, callErr := procGetConsoleWindow.Call()
	if h == 0 {
		slog.Debug("console: the console has no window", "err", callErr)
	}
	return h
}

func freeConsole() error {
	if err := procFreeConsole.Find(); err != nil {
		return err
	}
	if r, _, err := procFreeConsole.Call(); r == 0 {
		return err
	}
	return nil
}

// restartWithoutConsole starts this program again with the same arguments, no
// console (DETACHED_PROCESS) and the marker set, and lets it run on alone.
func restartWithoutConsole() error {
	exe, err := os.Executable()
	if err != nil {
		return fmt.Errorf("finding the program file: %w", err)
	}
	copyCmd := exec.Command(exe, os.Args[1:]...)
	copyCmd.Env = append(os.Environ(), consoleRestartedEnv+"=1")
	copyCmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.DETACHED_PROCESS}
	if err := copyCmd.Start(); err != nil {
		return fmt.Errorf("starting %s: %w", exe, err)
	}
	if err := copyCmd.Process.Release(); err != nil {
		return fmt.Errorf("letting the copy run on: %w", err)
	}
	return nil
}

// holdRunningMutex creates the named mutex the installer looks for. Its handle
// is never closed, so the program holds it until it ends, when Windows lets
// go of it. Another copy of the program holding it already is fine: both keep
// it open.
func holdRunningMutex() {
	name, err := windows.UTF16PtrFromString(runningMutexName)
	if err != nil {
		slog.Debug("console: the running mutex name could not be encoded", "err", err)
		return
	}
	h, err := windows.CreateMutex(nil, false, name)
	if h == 0 {
		slog.Debug("console: the running mutex could not be created", "err", err)
	}
}
