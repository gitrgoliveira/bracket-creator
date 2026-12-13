// Package launcher holds the decisions of launch mode, the bare
// `bracket-creator` run that a double-click starts: which tournament folders
// this computer remembers, the folder a new tournament is suggested in, how
// the browser and the file manager are opened, the folder window behind the
// page's Browse button, whether the session has a display at all, and the
// launch log a double-click leaves behind instead of a terminal.
//
// Everything that talks to the operating system itself (running the system's
// open command, the folder window, the Windows known-folder lookup) lives in
// the desktop subpackage behind the small interfaces declared here, so every
// decision stays in this package and is tested; the program wires the two
// together.
package launcher
