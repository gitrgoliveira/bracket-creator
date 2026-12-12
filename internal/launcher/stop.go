package launcher

import (
	"fmt"
	"log/slog"
	"net/http"
)

// TrayShows reports whether host will show the tray icon: a host that
// exists (a session with a display) and can draw it. Where it cannot (plain
// GNOME on Linux, a macOS copy outside the disk image, a build with no tray)
// the folder page and the organiser page offer the Stop button instead, and
// the terminal line names Ctrl+C and that button rather than the icon's Quit.
func TrayShows(host TrayHost) bool {
	return host != nil && host.Available()
}

// runningWarning is the warning a stop gives while matches run, the same
// words on the tray's Quit and on the Stop button: a stop is at once, and
// every court and screen disconnects. "" while none runs.
func runningWarning(running int) string {
	switch {
	case running == 1:
		return "1 match running: courts disconnect"
	case running > 1:
		return fmt.Sprintf("%d matches running: courts disconnect", running)
	default:
		return ""
	}
}

// stopOffered reports whether the pages offer the Stop button: no tray icon
// shows, so nothing else on this computer stops the app, and the launch gave
// its shutdown.
func (s *Server) stopOffered() bool {
	return !s.cfg.TrayShows && s.cfg.Quit != nil
}

// stop is the launch's shutdown, the one stop path the tray's Quit and the
// Stop button share. A launch that gave none (a test) stops nothing.
func (s *Server) stop() {
	if s.cfg.Quit != nil {
		s.cfg.Quit()
	}
}

// runningMatches counts the open folder's running matches, for the stop's
// warning: 0 while no folder is open, the launch gave no view of one, or the
// count cannot be read (logged; the tray keeps its last count instead, but
// the Stop button reads afresh each time it is used).
func (s *Server) runningMatches() int {
	cur := s.current.Load()
	if cur == nil || s.cfg.Matches == nil {
		return 0
	}
	src := s.cfg.Matches(cur.inst)
	if src == nil {
		return 0
	}
	n, err := src.RunningMatches()
	if err != nil {
		slog.Warn("launch: the running matches could not be counted for the stop warning", "err", err)
		return 0
	}
	return n
}

// The Stop button's refusals.
const (
	stopNotOfferedCode     = "stop_not_offered"
	stopNotOfferedSentence = "Stop Bracket Creator with Quit in its icon's menu."
	stopWarningCode        = "stop_matches_running"
)

// stopRequest is POST /api/launcher/stop's body: how many running matches
// the page warned about before the organiser confirmed.
type stopRequest struct {
	Running int `json:"running"`
}

// handleStop answers POST /api/launcher/stop: the Stop button, offered only
// where no tray icon shows. It stops the app as the tray's Quit does, once
// the organiser has been warned about every match running now: when more run
// than the page warned about, nothing stops and the answer carries the new
// warning, so the page asks again.
func (s *Server) handleStop(w http.ResponseWriter, r *http.Request) error {
	if !s.stopOffered() {
		return &launcherError{status: http.StatusNotFound, code: stopNotOfferedCode, sentence: stopNotOfferedSentence}
	}
	var req stopRequest
	if err := decodeBody(w, r, &req); err != nil {
		return err
	}
	if running := s.runningMatches(); running > req.Running {
		warning := runningWarning(running)
		body := refusalBody(stopWarningCode, "Not stopped: "+warning+". Stop anyway?")
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":       body["error"],
			"code":        body["code"],
			"message":     body["message"],
			"running":     running,
			"stopWarning": warning,
		})
		return nil
	}
	slog.Info("launch: stopping", "by", "the Stop button on this computer")
	writeJSON(w, http.StatusOK, map[string]any{"stopping": true})
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	s.stop()
	return nil
}
