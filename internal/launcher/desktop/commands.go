package desktop

import (
	"fmt"
	"log/slog"
	"os/exec"
)

// Commands starts system programs. It satisfies launcher.Starter.
type Commands struct{}

// Start runs name with args and returns once it has started, without waiting
// for it to finish; the program is reaped in the background so it never
// lingers as a zombie. Its exit status is only logged: Explorer, for one,
// ends with status 1 after opening a folder successfully.
func (Commands) Start(name string, args ...string) error {
	cmd := exec.Command(name, args...) // #nosec G204 -- the system's own open command (open, xdg-open, rundll32, explorer) chosen by the launcher package, given an http(s) address it parsed or a folder it checked exists; no shell is involved
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("starting %s: %w", name, err)
	}
	go func() {
		if err := cmd.Wait(); err != nil {
			slog.Debug("system command ended with an error", "command", name, "error", err)
		}
	}()
	return nil
}
