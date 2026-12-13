package launcher

import (
	"fmt"
	"os"
	"path/filepath"
)

// appDirName is the folder Bracket Creator keeps its per-user files in, under
// the operating system's user config and cache folders.
const appDirName = "bracket-creator"

// RecentFileName is the remembered-folder file's name inside the user config
// folder.
const RecentFileName = "launcher.json"

// LaunchLogName is the launch log's name inside the user cache folder.
const LaunchLogName = "launch.log"

// RecentFilePath is where this computer's remembered tournament folders are
// kept: os.UserConfigDir()/bracket-creator/launcher.json. The file sits
// outside every tournament folder, so no backup carries it and no installer
// removes it.
func RecentFilePath() (string, error) {
	return recentFilePath(os.UserConfigDir)
}

func recentFilePath(userConfigDir func() (string, error)) (string, error) {
	dir, err := userConfigDir()
	if err != nil {
		return "", fmt.Errorf("finding the user config folder: %w", err)
	}
	return filepath.Join(dir, appDirName, RecentFileName), nil
}

// LaunchLogPath is where a launch writes what it did:
// os.UserCacheDir()/bracket-creator/launch.log. A double-click has no
// terminal, so this file is the one place a failed start can be read.
func LaunchLogPath() (string, error) {
	return launchLogPath(os.UserCacheDir)
}

func launchLogPath(userCacheDir func() (string, error)) (string, error) {
	dir, err := userCacheDir()
	if err != nil {
		return "", fmt.Errorf("finding the user cache folder: %w", err)
	}
	return filepath.Join(dir, appDirName, LaunchLogName), nil
}
