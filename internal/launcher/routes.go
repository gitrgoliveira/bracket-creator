package launcher

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
)

// LauncherHeader is the header every folder-page request carries, with the
// value "1". A page of another site cannot send a custom header without a
// preflight, and the launcher never grants one, so with the JSON body it
// keeps every other web page on this computer away from the folder routes.
const LauncherHeader = "X-Bracket-Launcher"

// maxLauncherBody caps a folder-page request's JSON body: a path or two.
const maxLauncherBody = 16 << 10

// passwordHeader carries the admin password of the open tournament when a
// switch to another folder asks for it, the header the app's sign-in uses.
const passwordHeader = "X-Tournament-Password"

// The folder page's refusals. Each sentence is shown on the page as it is.
const (
	localOnlyCode     = "launcher_local_only"
	localOnlySentence = "The tournament folder is chosen on the computer running Bracket Creator."
	// stopLocalOnlySentence is the refusal of the stop route, which stops the
	// app rather than choosing a folder.
	stopLocalOnlySentence = "Bracket Creator is stopped on the computer running it."

	badRequestCode = "launcher_bad_request"

	notFoundCode         = "launcher_not_found"
	methodNotAllowedCode = "launcher_method_not_allowed"
)

// launcherError is a folder-page refusal: its status, code and sentence, the
// folder it concerns when it names one, and, for a stop or a switch the
// organiser was not warned enough about, the matches running now (with the
// Stop button's new warning on a stop).
type launcherError struct {
	status      int
	code        string
	sentence    string
	folder      string
	running     int
	stopWarning string
}

func (e *launcherError) Error() string { return e.sentence }

// serveLauncher answers the folder page's routes, after the guards every one
// of them shares: this computer only, never a preflight, the launcher header,
// and on a POST a JSON body under the cap.
func (s *Server) serveLauncher(w http.ResponseWriter, r *http.Request) {
	if err := launcherGuard(r); err != nil {
		writeRefusal(w, err)
		return
	}
	route := strings.TrimPrefix(r.URL.Path, LauncherPathPrefix)
	type handler struct {
		method string
		serve  func(http.ResponseWriter, *http.Request) error
	}
	routes := map[string]handler{
		"state":  {http.MethodGet, s.handleState},
		"browse": {http.MethodPost, s.handleBrowse},
		"open":   {http.MethodPost, s.handleOpen},
		"forget": {http.MethodPost, s.handleForget},
		"stop":   {http.MethodPost, s.handleStop},
	}
	h, ok := routes[route]
	if !ok {
		writeRefusal(w, &launcherError{status: http.StatusNotFound, code: notFoundCode, sentence: "There is no such folder page request."})
		return
	}
	if r.Method != h.method {
		w.Header().Set("Allow", h.method)
		writeRefusal(w, &launcherError{status: http.StatusMethodNotAllowed, code: methodNotAllowedCode, sentence: "This folder page request takes " + h.method + "."})
		return
	}
	if err := h.serve(w, r); err != nil {
		writeRefusal(w, err)
	}
}

// launcherGuard refuses a request that does not come from the folder page on
// this computer: another device (a peer that is not loopback), a page that
// reached this computer under another name (a Host that is not loopback, so
// DNS rebinding is refused), a page of another site (its Origin is not this
// server), a preflight (never granted, so a page of another site never sends
// the request it asked about), and a request without the launcher header.
// The refusal's sentence is the stop route's own on that route.
func launcherGuard(r *http.Request) error {
	sentence := localOnlySentence
	if r.URL.Path == LauncherPathPrefix+"stop" {
		sentence = stopLocalOnlySentence
	}
	refuse := &launcherError{status: http.StatusForbidden, code: localOnlyCode, sentence: sentence}
	if !mobileapp.FromThisComputer(r) {
		return refuse
	}
	if r.Method == http.MethodOptions {
		return refuse
	}
	if !mobileapp.IsSameOrigin(r) {
		return refuse
	}
	if r.Header.Get(LauncherHeader) != "1" {
		return refuse
	}
	return nil
}

// decodeBody reads r's JSON body into v: application/json only, at most
// maxLauncherBody bytes, one object.
func decodeBody(w http.ResponseWriter, r *http.Request, v any) error {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return &launcherError{status: http.StatusUnsupportedMediaType, code: badRequestCode, sentence: "A folder page request is sent as JSON."}
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxLauncherBody))
	if err := dec.Decode(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			return &launcherError{status: http.StatusRequestEntityTooLarge, code: badRequestCode, sentence: "The folder page request is too long."}
		}
		return &launcherError{status: http.StatusBadRequest, code: badRequestCode, sentence: "The folder page request could not be read."}
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return &launcherError{status: http.StatusBadRequest, code: badRequestCode, sentence: "The folder page request could not be read."}
	}
	return nil
}

// writeJSON writes v with status, never stored by a cache, naming the build
// that answered as every answer of the app does.
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set(mobileapp.BuildHeader, mobileapp.AppBuild())
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Warn("launch: a folder page answer could not be written", "err", err)
	}
}

// writeRefusal writes err as the app's refusal shape; an error that is not a
// launcherError is a 500 whose detail goes to the log, not the page.
func writeRefusal(w http.ResponseWriter, err error) {
	var le *launcherError
	if !errors.As(err, &le) {
		slog.Error("launch: a folder page request failed", "err", err)
		le = &launcherError{status: http.StatusInternalServerError, code: "launcher_failed", sentence: "Something went wrong on the computer running Bracket Creator. Try again; the launch log says what."}
	}
	body := map[string]any{}
	for k, v := range refusalBody(le.code, le.sentence) {
		body[k] = v
	}
	if le.folder != "" {
		body["folder"] = le.folder
	}
	if le.running > 0 {
		body["running"] = le.running
	}
	if le.stopWarning != "" {
		body["stopWarning"] = le.stopWarning
	}
	writeJSON(w, le.status, body)
}

// recentEntryView is a remembered folder as the page draws it.
type recentEntryView struct {
	Path       string    `json:"path"`
	Name       string    `json:"name"`
	LastOpened time.Time `json:"lastOpened"`
	Missing    bool      `json:"missing"`
}

// suggestionView is the suggested new tournament folder.
type suggestionView struct {
	Parent string `json:"parent"`
	Name   string `json:"name"`
	Path   string `json:"path"`
}

// stateView is everything the folder page draws itself from.
type stateView struct {
	FolderOpen        bool              `json:"folderOpen"`
	Folder            string            `json:"folder,omitempty"`
	HoldsTournament   bool              `json:"holdsTournament"`
	Recent            []recentEntryView `json:"recent"`
	Suggestion        *suggestionView   `json:"suggestion,omitempty"`
	BrowseAvailable   bool              `json:"browseAvailable"`
	LockedModeIgnored bool              `json:"lockedModeIgnored"`
	// StopOffered: no tray icon shows, so the page offers the Stop button.
	// RunningMatches is what the Stop button and the switch to another
	// folder warn about (sent whenever a folder is open); StopWarning is the
	// Stop button's own sentence (sent only with StopOffered).
	StopOffered    bool   `json:"stopOffered"`
	RunningMatches int    `json:"runningMatches,omitempty"`
	StopWarning    string `json:"stopWarning,omitempty"`
}

// handleState answers GET /api/launcher/state.
func (s *Server) handleState(w http.ResponseWriter, _ *http.Request) error {
	view := stateView{
		Recent:            s.recentView(),
		BrowseAvailable:   s.cfg.Browse.Available(),
		LockedModeIgnored: s.cfg.LockedModeIgnored,
		StopOffered:       s.stopOffered(),
	}
	if cur := s.current.Load(); cur != nil {
		view.RunningMatches = s.runningMatches()
		if view.StopOffered {
			view.StopWarning = runningWarning(view.RunningMatches)
		}
		view.FolderOpen = true
		view.Folder = cur.path
		view.HoldsTournament = holdsTournament(cur.inst)
	}
	if sug, err := SuggestNewFolder(s.cfg.Suggest); err != nil {
		slog.Warn("launch: no new folder can be suggested", "err", err)
	} else {
		view.Suggestion = &suggestionView{Parent: sug.Parent, Name: sug.Name, Path: sug.Path()}
	}
	writeJSON(w, http.StatusOK, view)
	return nil
}

// recentView is the remembered list as the page draws it; an unreadable file
// is an empty list, logged.
func (s *Server) recentView() []recentEntryView {
	entries, err := s.cfg.Recent.List()
	if err != nil {
		s.logRecentUnreadable(err)
	}
	out := make([]recentEntryView, 0, len(entries))
	for _, e := range entries {
		out = append(out, recentEntryView{Path: e.Path, Name: filepath.Base(e.Path), LastOpened: e.LastOpened, Missing: e.Missing})
	}
	return out
}

// holdsTournament asks inst whether a switch away must be given its admin
// password. A folder that cannot say has no password that can be checked
// either, so it counts as holding none: asking would leave the organiser
// unable to switch without quitting.
func holdsTournament(inst Instance) bool {
	holds, err := inst.HoldsTournament()
	if err != nil {
		slog.Warn("launch: whether the open folder holds a tournament cannot be read; no password is asked", "err", err)
		return false
	}
	return holds
}

// browseRequest is POST /api/launcher/browse's body: the path the page's box
// holds, where the folder window opens.
type browseRequest struct {
	Near string `json:"near"`
}

// handleBrowse answers POST /api/launcher/browse: it opens the computer's own
// folder window and waits for the organiser.
func (s *Server) handleBrowse(w http.ResponseWriter, r *http.Request) error {
	var req browseRequest
	if err := decodeBody(w, r, &req); err != nil {
		return err
	}
	// The window closes when the page goes away or the program starts to
	// close, so quitting never waits for it.
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	defer context.AfterFunc(s.closing, cancel)()
	near, err := s.folderFromRequest(req.Near)
	if err != nil {
		// The path only says where the window starts. One this server does
		// not follow must not keep the organiser from the window that picks
		// a good one, so the window starts where the system puts it.
		near = ""
	}
	res, err := s.cfg.Browse.Pick(ctx, near)
	switch {
	case errors.Is(err, ErrBrowseUnavailable):
		return &launcherError{status: http.StatusConflict, code: "browse_unavailable", sentence: "This computer has no folder window to offer. Paste the folder's path into the box instead."}
	case errors.Is(err, ErrBrowseBusy):
		return &launcherError{status: http.StatusConflict, code: "browse_busy", sentence: "The folder window is already open. It may be behind the browser."}
	case errors.Is(err, context.Canceled):
		// A cancelled window is a closed window; the client is usually gone.
		writeJSON(w, http.StatusOK, map[string]any{"path": "", "cancelled": true})
		return nil
	case err != nil:
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": res.Path, "cancelled": res.Cancelled})
	return nil
}

// openRequest is POST /api/launcher/open's body: the folder, whether to make
// it first ("A new tournament"), and how many running matches the page warned
// about before the organiser pressed Open.
type openRequest struct {
	Path    string `json:"path"`
	Create  bool   `json:"create"`
	Running int    `json:"running"`
}

// handleOpen answers POST /api/launcher/open: it opens the folder, or
// switches to it from the one open.
func (s *Server) handleOpen(w http.ResponseWriter, r *http.Request) error {
	var req openRequest
	if err := decodeBody(w, r, &req); err != nil {
		return err
	}
	path, err := s.folderFromRequest(req.Path)
	if err != nil {
		return err
	}
	res, err := s.openFolder(r.Context(), path, req.Create, r.Header.Get(passwordHeader), req.Running)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"folder": res.folder, "alreadyOpen": res.alreadyOpen})
	return nil
}

// forgetRequest is POST /api/launcher/forget's body.
type forgetRequest struct {
	Path string `json:"path"`
}

// handleForget answers POST /api/launcher/forget: the folder leaves the
// remembered list (nothing on disk is touched), and the list is answered.
func (s *Server) handleForget(w http.ResponseWriter, r *http.Request) error {
	var req forgetRequest
	if err := decodeBody(w, r, &req); err != nil {
		return err
	}
	path, err := s.folderFromRequest(req.Path)
	if err != nil {
		return err
	}
	if !filepath.IsAbs(path) {
		return errPathNotFull(path)
	}
	if err := s.cfg.Recent.Forget(path); err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"recent": s.recentView()})
	return nil
}

// cleanPathInput is a path as the organiser pasted it: surrounding spaces
// and one pair of surrounding quotes (Windows' "Copy as path" adds them)
// dropped.
func cleanPathInput(path string) string {
	path = strings.TrimSpace(path)
	if len(path) >= 2 && path[0] == '"' && path[len(path)-1] == '"' {
		path = strings.TrimSpace(path[1 : len(path)-1])
	}
	return path
}

// dotDotStep matches a path with a ".." step in it, as in "/a/../b" or "..\x".
// A name that only contains two dots ("Cup..2026") is not a step.
var dotDotStep = regexp.MustCompile(`(^|[/\\])\.\.([/\\]|$)`)

// folderFromRequest is a folder path from the page, ready to use: pasted
// quotes and spaces dropped, a leading "~" expanded, and refused when it goes
// up a folder with "..". The folder page can open any folder on this
// computer, but only by the path the organiser names, never by one that
// reaches it by backing out of another; every folder this server reads, makes
// or removes from a request has passed this check. "" (no path) is accepted.
func (s *Server) folderFromRequest(text string) (string, error) {
	path := cleanPathInput(text)
	if dotDotStep.MatchString(path) {
		return "", errPathNotFull(path)
	}
	return s.expandHome(path), nil
}

// expandHome turns a leading "~" into the home folder, as a terminal would.
func (s *Server) expandHome(path string) string {
	if s.cfg.HomeDir == nil || (path != "~" && !strings.HasPrefix(path, "~/") && !strings.HasPrefix(path, `~\`)) {
		return path
	}
	home, err := s.cfg.HomeDir()
	if err != nil || home == "" {
		return path
	}
	return filepath.Join(home, path[1:])
}

// errPathNotFull refuses a path that does not start at the top of a drive, or
// that goes up a folder with "..".
func errPathNotFull(path string) error {
	return &launcherError{
		status:   http.StatusBadRequest,
		code:     "folder_path_not_full",
		sentence: "Write the folder's full path, as the file manager shows it, with no \"..\" in it, or use Browse.",
		folder:   path,
	}
}
