// Package resources manages embedded resources for the application
package resources

import "io/fs"

// Resources holds embedded application resources.
// Fields use the fs.FS interface so that both embed.FS (production) and
// fstest.MapFS (tests) can be used.
type Resources struct {
	WebFiles       fs.FS
	MobileWebFiles fs.FS
	// TrayIcons are launch mode's tray and menu-bar pictures, set by
	// main.go after NewResources; empty in tests.
	TrayIcons TrayIcons
}

// TrayIcons are the tray and menu-bar pictures from logo/icons (embedded in
// main.go, since go:embed cannot reach above a package's folder): the navy
// mark on transparency.
type TrayIcons struct {
	// ICO is tray.ico, for the Windows notification area.
	ICO []byte
	// PNG is tray.png, for a Linux panel and beside the macOS template.
	PNG []byte
	// Template is tray-template.png, the black mark the macOS menu bar
	// tints for light and dark menu bars.
	Template []byte
}

// NewResources creates a new resources handler
func NewResources(webFiles, mobileWebFiles fs.FS) *Resources {
	return &Resources{
		WebFiles:       webFiles,
		MobileWebFiles: mobileWebFiles,
	}
}

// GetWebFS returns the embedded web file system
func (r *Resources) GetWebFS() fs.FS {
	return r.WebFiles
}

// GetMobileWebFS returns the embedded mobile web file system
func (r *Resources) GetMobileWebFS() fs.FS {
	return r.MobileWebFiles
}
