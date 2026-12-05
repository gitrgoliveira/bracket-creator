package cmd

// PrepareConsole readies the program's console before any command is read,
// and is the first thing main does. It does nothing on any system yet: the
// Windows part (a double-click leaves no command window open, while a run
// typed in a command window keeps it and prints there) is filled in once
// that behaviour has been tried on real Windows.
func PrepareConsole() {}
