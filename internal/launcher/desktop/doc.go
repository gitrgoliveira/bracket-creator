// Package desktop is launch mode's thin layer over the operating system: it
// starts system programs (the browser and file-manager commands the launcher
// package chooses), shows the system's folder window and error box, and asks
// Windows for the documents folder. It makes no decisions of its own: every
// choice lives in the launcher package, which is tested, behind the small
// interfaces it declares (Starter, FolderPicker). This package needs a
// screen and the system's own programs, so it is intentionally untested.
package desktop
