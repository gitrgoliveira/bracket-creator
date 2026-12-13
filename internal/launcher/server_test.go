package launcher

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
)

// fakeInstance is an open folder in these tests: it answers every request
// with its name, and counts its closes.
type fakeInstance struct {
	name     string
	holds    bool
	holdsErr error
	password string
	pwErr    error
	closes   atomic.Int32
	// closeGate, when set, holds Close until it is closed; closeStarted
	// tells a test Close was reached.
	closeGate    chan struct{}
	closeStarted chan struct{}
}

func (f *fakeInstance) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, "instance:"+f.name)
	})
}
func (f *fakeInstance) HoldsTournament() (bool, error) { return f.holds, f.holdsErr }
func (f *fakeInstance) CheckPassword(p string) (bool, error) {
	return p == f.password, f.pwErr
}
func (f *fakeInstance) Close(context.Context) error {
	if f.closeGate != nil {
		close(f.closeStarted)
		<-f.closeGate
	}
	f.closes.Add(1)
	return nil
}

// fakeOpener opens a fakeInstance per folder, or fails with failWith, and
// remembers every instance it made.
type fakeOpener struct {
	mu       sync.Mutex
	made     []*fakeInstance
	byFolder map[string]*fakeInstance
	holds    bool
	password string
	failWith error
	// leaves is a file the failing open writes into its folder first, as
	// the lock the real checks take.
	leaves string
}

func (o *fakeOpener) open(folder string) (Instance, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.failWith != nil {
		if o.leaves != "" {
			if err := os.WriteFile(filepath.Join(folder, o.leaves), nil, 0o600); err != nil {
				return nil, err
			}
		}
		return nil, o.failWith
	}
	inst := &fakeInstance{name: filepath.Base(folder), holds: o.holds, password: o.password}
	o.made = append(o.made, inst)
	if o.byFolder == nil {
		o.byFolder = map[string]*fakeInstance{}
	}
	o.byFolder[folder] = inst
	return inst, nil
}

func (o *fakeOpener) count() int {
	o.mu.Lock()
	defer o.mu.Unlock()
	return len(o.made)
}

// routePicker is the folder window in these tests.
type routePicker struct {
	available bool
	// startDir is where the window was last opened.
	startDir string
	chosen   string
	err      error
	block    chan struct{}
	started  chan struct{}
}

func (p *routePicker) Available() bool { return p.available }
func (p *routePicker) PickFolder(ctx context.Context, _, startDir string) (string, error) {
	p.startDir = startDir
	if p.block != nil {
		close(p.started)
		select {
		case <-p.block:
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
	return p.chosen, p.err
}

type serverFixture struct {
	srv    *Server
	opener *fakeOpener
	home   string
}

func newServerFixture(t *testing.T, mutate func(*Config)) *serverFixture {
	t.Helper()
	home := t.TempDir()
	opener := &fakeOpener{}
	cfg := Config{
		Open:   opener.open,
		Recent: NewRecentFolders(filepath.Join(t.TempDir(), RecentFileName)),
		Suggest: SuggestEnv{
			HomeDir: func() (string, error) { return home, nil },
			Now:     func() time.Time { return time.Date(2026, 12, 4, 10, 0, 0, 0, time.UTC) },
		},
		HomeDir: func() (string, error) { return home, nil },
		Assets: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprint(w, "assets")
		}),
	}
	if mutate != nil {
		mutate(&cfg)
	}
	srv, err := NewServer(cfg)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	return &serverFixture{srv: srv, opener: opener, home: home}
}

// localRequest is a folder page request from this computer.
func localRequest(method, path string, body any) *http.Request {
	var r *http.Request
	if body == nil {
		r = httptest.NewRequest(method, path, nil)
	} else {
		data, err := json.Marshal(body)
		if err != nil {
			panic(err)
		}
		r = httptest.NewRequest(method, path, bytes.NewReader(data))
		r.Header.Set("Content-Type", "application/json")
	}
	r.RemoteAddr = "127.0.0.1:50123"
	r.Host = "localhost:8080"
	r.Header.Set(LauncherHeader, "1")
	return r
}

func (f *serverFixture) do(r *http.Request) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	f.srv.ServeHTTP(rec, r)
	return rec
}

func decodeMap(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("answer is not JSON (%d): %q", rec.Code, rec.Body.String())
	}
	return m
}

func expectRefusal(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) map[string]any {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("status %d, want %d: %s", rec.Code, status, rec.Body.String())
	}
	m := decodeMap(t, rec)
	if m["code"] != code {
		t.Fatalf("code %v, want %s: %v", m["code"], code, m)
	}
	if m["error"] == "" || m["error"] != m["message"] {
		t.Fatalf("refusal should carry its sentence as error and message: %v", m)
	}
	return m
}

func (f *serverFixture) openPath(t *testing.T, path string, create bool, password string) *httptest.ResponseRecorder {
	t.Helper()
	r := localRequest(http.MethodPost, "/api/launcher/open", map[string]any{"path": path, "create": create})
	if password != "" {
		r.Header.Set(passwordHeader, password)
	}
	return f.do(r)
}

func TestNewServerNeedsOpenAndRecent(t *testing.T) {
	if _, err := NewServer(Config{Recent: NewRecentFolders("x")}); err == nil {
		t.Fatal("a launcher with no way to open a folder was made")
	}
	if _, err := NewServer(Config{Open: (&fakeOpener{}).open}); err == nil {
		t.Fatal("a launcher with no remembered list was made")
	}
}

func TestNoFolderOpenAnswersAuthConfigTimeAndVersion(t *testing.T) {
	f := newServerFixture(t, func(c *Config) { c.ScheduleEnabled = true })

	rec := f.do(localRequest(http.MethodGet, "/api/auth-config", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("auth-config: %d", rec.Code)
	}
	m := decodeMap(t, rec)
	launch, _ := m["launch"].(map[string]any)
	if m["mode"] != "file" || m["scheduleEnabled"] != true || m["tournamentId"] != "" ||
		launch["folderOpen"] != false || launch["canChooseFolder"] != true {
		t.Fatalf("auth-config from this computer: %v", m)
	}
	if rec.Header().Get(mobileapp.BuildHeader) == "" {
		t.Fatal("the launcher's answer does not name the build")
	}

	remote := httptest.NewRequest(http.MethodGet, "/api/auth-config", nil)
	remote.RemoteAddr = "192.168.1.20:40000"
	remote.Host = "192.168.1.5:8080"
	m = decodeMap(t, f.do(remote))
	if launch, _ := m["launch"].(map[string]any); launch["canChooseFolder"] != false || launch["folder"] != nil {
		t.Fatalf("auth-config from a hall device: %v", m)
	}

	for _, path := range []string{"/api/time", "/api/version"} {
		if rec := f.do(httptest.NewRequest(http.MethodGet, path, nil)); rec.Code != http.StatusOK {
			t.Fatalf("%s: %d", path, rec.Code)
		}
	}
}

func TestNoFolderOpenRefusesOtherAPIAndServesTheAppFiles(t *testing.T) {
	f := newServerFixture(t, nil)
	for _, path := range []string{"/api/competitions", "/api/events", "/api"} {
		rec := f.do(httptest.NewRequest(http.MethodGet, path, nil))
		expectRefusal(t, rec, http.StatusServiceUnavailable, tournamentNotOpenCode)
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: a not-open answer may be cached", path)
		}
	}
	if rec := f.do(httptest.NewRequest(http.MethodGet, "/admin", nil)); rec.Body.String() != "assets" {
		t.Fatalf("the app's files are not served before a folder is open: %q", rec.Body.String())
	}

	bare := newServerFixture(t, func(c *Config) { c.Assets = nil })
	if rec := bare.do(httptest.NewRequest(http.MethodGet, "/", nil)); rec.Code != http.StatusNotFound {
		t.Fatalf("no assets: %d", rec.Code)
	}
}

// TestOrganiserPagesAreNeverFramed pins that a page of another site cannot put
// an organiser page in a frame and have its buttons pressed unseen, before and
// after a folder is open, while a venue may still embed the public pages. The
// paths are the app's own table of operator pages, so the launcher's test for
// one cannot drift from the app's.
func TestOrganiserPagesAreNeverFramed(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "mobileapp", "testdata", "operator_path_cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Cases []struct {
			Path     string `json:"path"`
			Operator bool   `json:"operator"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(raw, &table); err != nil || len(table.Cases) == 0 {
		t.Fatalf("the table of operator pages: %d cases, %v", len(table.Cases), err)
	}

	f := newServerFixture(t, nil)
	check := func(state, body string) {
		t.Helper()
		for _, tc := range table.Cases {
			wantPolicy, wantOptions := "", ""
			if tc.Operator {
				wantPolicy, wantOptions = "frame-ancestors 'none'", "DENY"
			}
			rec := f.do(httptest.NewRequest(http.MethodGet, tc.Path, nil))
			if rec.Body.String() != body {
				t.Errorf("%s: %s answered %q", state, tc.Path, rec.Body.String())
			}
			if got := rec.Header().Get("Content-Security-Policy"); got != wantPolicy {
				t.Errorf("%s: %s: Content-Security-Policy %q, want %q", state, tc.Path, got, wantPolicy)
			}
			if got := rec.Header().Get("X-Frame-Options"); got != wantOptions {
				t.Errorf("%s: %s: X-Frame-Options %q, want %q", state, tc.Path, got, wantOptions)
			}
		}
	}
	check("no folder open", "assets")
	folder := t.TempDir()
	if rec := f.openPath(t, folder, false, ""); rec.Code != http.StatusOK {
		t.Fatalf("open: %d %s", rec.Code, rec.Body.String())
	}
	check("a folder open", "instance:"+filepath.Base(folder))
}

// TestTheFolderPageIsNeverFramedAtAnyAddress: until a folder is open, this
// computer gets the folder page at every address, so none of them may be
// framed there; another device gets a page with nothing to press. Once a folder
// is open, a public page is a public page again.
func TestTheFolderPageIsNeverFramedAtAnyAddress(t *testing.T) {
	f := newServerFixture(t, nil)
	framing := func(r *http.Request) string { return f.do(r).Header().Get("X-Frame-Options") }
	if got := framing(localRequest(http.MethodGet, "/", nil)); got != "DENY" {
		t.Errorf("no folder open, this computer: X-Frame-Options %q", got)
	}
	if got := framing(httptest.NewRequest(http.MethodGet, "/", nil)); got != "" {
		t.Errorf("no folder open, another device: X-Frame-Options %q", got)
	}
	if rec := f.openPath(t, t.TempDir(), false, ""); rec.Code != http.StatusOK {
		t.Fatalf("open: %d %s", rec.Code, rec.Body.String())
	}
	if got := framing(localRequest(http.MethodGet, "/", nil)); got != "" {
		t.Errorf("a folder open, this computer: X-Frame-Options %q", got)
	}
}

func TestLauncherRoutesAnswerTheFolderPageOnThisComputerOnly(t *testing.T) {
	f := newServerFixture(t, nil)
	cases := []struct {
		name   string
		adjust func(*http.Request)
	}{
		{"another device", func(r *http.Request) { r.RemoteAddr = "192.168.1.20:40000" }},
		{"a rebound name", func(r *http.Request) { r.Host = "evil.example:8080" }},
		{"a page of another site", func(r *http.Request) { r.Header.Set("Origin", "http://evil.example") }},
		{"another scheme", func(r *http.Request) { r.Header.Set("Origin", "https://localhost:8080") }},
		{"an Origin that does not parse", func(r *http.Request) { r.Header.Set("Origin", "null") }},
		{"no launcher header", func(r *http.Request) { r.Header.Del(LauncherHeader) }},
		{"a wrong launcher header", func(r *http.Request) { r.Header.Set(LauncherHeader, "yes") }},
		{"a preflight", func(r *http.Request) {
			r.Method = http.MethodOptions
			r.Header.Set("Origin", "http://evil.example")
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := localRequest(http.MethodGet, "/api/launcher/state", nil)
			tc.adjust(r)
			rec := f.do(r)
			expectRefusal(t, rec, http.StatusForbidden, localOnlyCode)
			if rec.Header().Get("Access-Control-Allow-Origin") != "" {
				t.Fatal("a folder route answered with a CORS grant")
			}
		})
	}

	same := localRequest(http.MethodGet, "/api/launcher/state", nil)
	same.Header.Set("Origin", "http://localhost:8080")
	if rec := f.do(same); rec.Code != http.StatusOK {
		t.Fatalf("the app's own page was refused: %d %s", rec.Code, rec.Body.String())
	}
}

// TestLauncherRoutesComeBeforeTheOpenFolder pins that the folder routes are
// the launcher's whatever the state: once a folder is open, its app (whose
// CORS answers every origin) never sees them, so their guards still hold and
// another device cannot switch the folder.
func TestLauncherRoutesComeBeforeTheOpenFolder(t *testing.T) {
	f := newServerFixture(t, nil)
	first := filepath.Join(t.TempDir(), "first")
	if rec := f.openPath(t, first, true, ""); rec.Code != http.StatusOK {
		t.Fatalf("open: %d %s", rec.Code, rec.Body.String())
	}

	remote := localRequest(http.MethodPost, "/api/launcher/open", map[string]any{"path": filepath.Join(t.TempDir(), "second"), "create": true})
	remote.RemoteAddr = "192.168.1.20:40000"
	remote.Host = "192.168.1.5:8080"
	expectRefusal(t, f.do(remote), http.StatusForbidden, localOnlyCode)

	rebound := localRequest(http.MethodGet, "/api/launcher/state", nil)
	rebound.Host = "evil.example:8080"
	expectRefusal(t, f.do(rebound), http.StatusForbidden, localOnlyCode)

	if f.opener.count() != 1 || f.srv.Folder() != first {
		t.Fatalf("a refused request changed the folder: %d opened, %q open", f.opener.count(), f.srv.Folder())
	}
	if rec := f.do(localRequest(http.MethodGet, "/api/launcher/state", nil)); rec.Code != http.StatusOK || decodeMap(t, rec)["folder"] != first {
		t.Fatalf("the folder page's state did not come from the launcher: %d %s", rec.Code, rec.Body.String())
	}
	if rec := f.do(httptest.NewRequest(http.MethodGet, "/api/tournament", nil)); rec.Body.String() != "instance:first" {
		t.Fatalf("the open folder did not answer its own route: %q", rec.Body.String())
	}
}

func TestLauncherRoutesTakeOneSmallJSONBody(t *testing.T) {
	f := newServerFixture(t, nil)

	expectRefusal(t, f.do(localRequest(http.MethodGet, "/api/launcher/nope", nil)), http.StatusNotFound, notFoundCode)
	expectRefusal(t, f.do(localRequest(http.MethodGet, "/api/launcher", nil)), http.StatusNotFound, notFoundCode)

	rec := f.do(localRequest(http.MethodGet, "/api/launcher/open", nil))
	expectRefusal(t, rec, http.StatusMethodNotAllowed, methodNotAllowedCode)
	if rec.Header().Get("Allow") != http.MethodPost {
		t.Fatalf("Allow: %q", rec.Header().Get("Allow"))
	}

	plain := localRequest(http.MethodPost, "/api/launcher/open", map[string]any{"path": "/x"})
	plain.Header.Set("Content-Type", "text/plain")
	expectRefusal(t, f.do(plain), http.StatusUnsupportedMediaType, badRequestCode)

	huge := localRequest(http.MethodPost, "/api/launcher/open", map[string]any{"path": strings.Repeat("a", maxLauncherBody)})
	expectRefusal(t, f.do(huge), http.StatusRequestEntityTooLarge, badRequestCode)

	for _, body := range []string{"{", `{"path":"/x"} {"path":"/y"}`, `["/x"]`} {
		r := localRequest(http.MethodPost, "/api/launcher/open", nil)
		r.Body = httptestBody(body)
		r.Header.Set("Content-Type", "application/json; charset=utf-8")
		expectRefusal(t, f.do(r), http.StatusBadRequest, badRequestCode)
	}
	if f.opener.count() != 0 {
		t.Fatal("a refused request opened a folder")
	}
}

func httptestBody(s string) *readCloser { return &readCloser{strings.NewReader(s)} }

type readCloser struct{ *strings.Reader }

func (readCloser) Close() error { return nil }

func TestOpenMakesOrFindsTheFolderAndServesIt(t *testing.T) {
	f := newServerFixture(t, nil)
	folder := filepath.Join(t.TempDir(), "Spring Taikai")

	expectRefusal(t, f.openPath(t, folder, false, ""), http.StatusNotFound, "folder_missing")

	rec := f.openPath(t, folder, true, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	if m := decodeMap(t, rec); m["folder"] != folder || m["alreadyOpen"] != false {
		t.Fatalf("create answer: %v", m)
	}
	if info, err := os.Stat(folder); err != nil || !info.IsDir() {
		t.Fatalf("the folder was not made: %v", err)
	}
	if f.srv.Folder() != folder {
		t.Fatalf("Folder() = %q", f.srv.Folder())
	}
	if rec := f.do(httptest.NewRequest(http.MethodGet, "/api/competitions", nil)); rec.Body.String() != "instance:Spring Taikai" {
		t.Fatalf("an open folder's request was not served by it: %q", rec.Body.String())
	}
	if rec := f.do(httptest.NewRequest(http.MethodGet, "/api/auth-config", nil)); rec.Body.String() != "instance:Spring Taikai" {
		t.Fatalf("auth-config of an open folder is not the folder's: %q", rec.Body.String())
	}
	entries, err := f.srv.cfg.Recent.List()
	if err != nil || len(entries) != 1 || entries[0].Path != folder {
		t.Fatalf("the opened folder is not remembered: %v %v", entries, err)
	}

	// The folder already open, under another spelling, does nothing.
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(folder, link); err != nil {
		t.Skipf("no symlinks here: %v", err)
	}
	rec = f.openPath(t, link, false, "")
	if m := decodeMap(t, rec); rec.Code != http.StatusOK || m["alreadyOpen"] != true || m["folder"] != folder {
		t.Fatalf("the open folder again: %d %v", rec.Code, m)
	}
	if f.opener.count() != 1 || f.opener.made[0].closes.Load() != 0 {
		t.Fatal("opening the open folder again reopened or closed it")
	}
}

func TestOpenCreateRefusesAFolderThatHoldsSomething(t *testing.T) {
	f := newServerFixture(t, nil)
	held := filepath.Join(t.TempDir(), "Last Year")
	if err := os.MkdirAll(held, 0o755); err != nil {
		t.Fatal(err)
	}
	note := filepath.Join(held, "notes.txt")
	if err := os.WriteFile(note, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	expectRefusal(t, f.openPath(t, held, true, ""), http.StatusConflict, "folder_exists")
	if f.opener.count() != 0 {
		t.Fatal("a folder with things in it was opened as a new tournament")
	}
	if _, err := os.Stat(note); err != nil {
		t.Fatalf("the refused folder was changed: %v", err)
	}

	// An empty folder the organiser made in the file manager is accepted, and
	// is theirs to keep if the checks fail.
	empty := filepath.Join(t.TempDir(), "Empty")
	if err := os.MkdirAll(empty, 0o755); err != nil {
		t.Fatal(err)
	}
	if rec := f.openPath(t, empty, true, ""); rec.Code != http.StatusOK {
		t.Fatalf("an empty folder: %d %s", rec.Code, rec.Body.String())
	}
}

func TestOpenCreateAcceptsAFolderHoldingOnlyFileManagerFiles(t *testing.T) {
	f := newServerFixture(t, nil)
	viewed := filepath.Join(t.TempDir(), "Viewed")
	if err := os.MkdirAll(viewed, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{".DS_Store", "desktop.ini", "Thumbs.db"} {
		if err := os.WriteFile(filepath.Join(viewed, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if rec := f.openPath(t, viewed, true, ""); rec.Code != http.StatusOK {
		t.Fatalf("a folder with only the file manager's files: %d %s", rec.Code, rec.Body.String())
	}

	// Anything else beside them still makes it a folder with things in it.
	held := filepath.Join(t.TempDir(), "Held")
	if err := os.MkdirAll(held, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{".DS_Store", "notes.txt"} {
		if err := os.WriteFile(filepath.Join(held, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	expectRefusal(t, f.openPath(t, held, true, ""), http.StatusConflict, "folder_exists")

	// A directory carrying one of those names is content, not a file-manager file.
	dirNamed := filepath.Join(t.TempDir(), "DirNamed")
	if err := os.MkdirAll(filepath.Join(dirNamed, ".DS_Store"), 0o755); err != nil {
		t.Fatal(err)
	}
	expectRefusal(t, f.openPath(t, dirNamed, true, ""), http.StatusConflict, "folder_exists")
}

func TestOpenTakesAPathAsTheOrganiserPastesIt(t *testing.T) {
	f := newServerFixture(t, nil)
	folder := filepath.Join(f.home, "Tournaments", "Autumn")
	if err := os.MkdirAll(folder, 0o755); err != nil {
		t.Fatal(err)
	}
	expectRefusal(t, f.openPath(t, "Tournaments/Autumn", false, ""), http.StatusBadRequest, "folder_path_not_full")
	expectRefusal(t, f.openPath(t, filepath.Join(f.home, "Tournaments", "..", "Tournaments", "Autumn")+"/../Autumn", false, ""), http.StatusBadRequest, "folder_path_not_full")

	rec := f.openPath(t, `  "~/Tournaments/Autumn"  `, false, "")
	if m := decodeMap(t, rec); rec.Code != http.StatusOK || m["folder"] != folder {
		t.Fatalf("a quoted path from home: %d %v", rec.Code, m)
	}

	file := filepath.Join(t.TempDir(), "notes.txt")
	if err := os.WriteFile(file, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	m := expectRefusal(t, f.openPath(t, file, false, ""), http.StatusUnprocessableEntity, "folder_check_failed")
	if m["folder"] != file {
		t.Fatalf("the failed check does not name the path: %v", m)
	}
	expectRefusal(t, f.openPath(t, filepath.Join(file, "inside"), true, ""), http.StatusUnprocessableEntity, "folder_check_failed")
}

func TestExpandHomeLeavesAPathAsWrittenWhenNoHomeIsKnown(t *testing.T) {
	f := newServerFixture(t, func(c *Config) { c.HomeDir = nil })
	if got := f.srv.expandHome("~/x"); got != "~/x" {
		t.Fatalf("expandHome = %q", got)
	}
	g := newServerFixture(t, func(c *Config) { c.HomeDir = func() (string, error) { return "", errors.New("none") } })
	if got := g.srv.expandHome("~"); got != "~" {
		t.Fatalf("expandHome = %q", got)
	}
	if got := g.srv.expandHome("/abs"); got != "/abs" {
		t.Fatalf("expandHome = %q", got)
	}
}

func TestAFolderThatFailsItsChecksLeavesTheOpenOneOpen(t *testing.T) {
	f := newServerFixture(t, nil)
	first := t.TempDir()
	if rec := f.openPath(t, first, false, ""); rec.Code != http.StatusOK {
		t.Fatalf("first open: %d", rec.Code)
	}
	f.opener.failWith = errors.New("This folder is already open in another Bracket Creator on this computer.")
	second := t.TempDir()
	m := expectRefusal(t, f.openPath(t, second, false, ""), http.StatusUnprocessableEntity, "folder_check_failed")
	if m["error"] != "This folder is already open in another Bracket Creator on this computer." || m["folder"] != second {
		t.Fatalf("the folder lock's sentence is not shown as the failed check: %v", m)
	}
	if f.srv.Folder() != first || f.opener.made[0].closes.Load() != 0 {
		t.Fatal("a folder that failed its checks closed the open one")
	}
}

func TestAFolderMadeForAFailedOpenIsTakenAwayAgain(t *testing.T) {
	f := newServerFixture(t, nil)
	f.opener.failWith = errors.New("not this one")
	made := filepath.Join(t.TempDir(), "Spring Taikai")
	expectRefusal(t, f.openPath(t, made, true, ""), http.StatusUnprocessableEntity, "folder_check_failed")
	if pathTaken(made) {
		t.Fatal("the folder this request made was left behind by the failed open")
	}
	// A missing parent the request made goes with it; the folder it sat in stays.
	parent := filepath.Join(t.TempDir(), "Bracket Creator")
	expectRefusal(t, f.openPath(t, filepath.Join(parent, "Spring Taikai"), true, ""), http.StatusUnprocessableEntity, "folder_check_failed")
	if pathTaken(parent) {
		t.Fatal("the parent folder this request made was left behind by the failed open")
	}
	if !pathTaken(filepath.Dir(parent)) {
		t.Fatal("a folder that was already there was removed by the failed open")
	}
	kept := t.TempDir()
	expectRefusal(t, f.openPath(t, kept, true, ""), http.StatusUnprocessableEntity, "folder_check_failed")
	if !pathTaken(kept) {
		t.Fatal("a folder that was already there was removed by the failed open")
	}
}

func TestAnEmptyFolderIsLeftEmptyByAFailedOpenSoARetryIsNotRefused(t *testing.T) {
	f := newServerFixture(t, nil)
	f.opener.failWith = errors.New("not this one")
	f.opener.leaves = ".server.lock"
	empty := filepath.Join(t.TempDir(), "Made in the file manager")
	if err := os.MkdirAll(empty, 0o755); err != nil {
		t.Fatal(err)
	}
	expectRefusal(t, f.openPath(t, empty, true, ""), http.StatusUnprocessableEntity, "folder_check_failed")
	if entries, err := os.ReadDir(empty); err != nil || len(entries) != 0 {
		t.Fatalf("the failed open left %d entries in the folder (err %v)", len(entries), err)
	}
	f.opener.failWith = nil
	if rec := f.openPath(t, empty, true, ""); rec.Code != http.StatusOK {
		t.Fatalf("the retry on the same folder: %d %s", rec.Code, rec.Body.String())
	}

	// An existing tournament folder opened with Another folder is never emptied.
	held := t.TempDir()
	note := filepath.Join(held, "notes.txt")
	if err := os.WriteFile(note, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	f.opener.failWith = errors.New("not this one")
	expectRefusal(t, f.openPath(t, held, false, ""), http.StatusUnprocessableEntity, "folder_check_failed")
	if _, err := os.Stat(note); err != nil {
		t.Fatalf("a failed open of an existing folder removed its files: %v", err)
	}
}

func TestAFailedOpenKeepsFileManagerFilesAndRemovesWhatItWrote(t *testing.T) {
	f := newServerFixture(t, nil)
	f.opener.failWith = errors.New("not this one")
	f.opener.leaves = ".server.lock"
	viewed := filepath.Join(t.TempDir(), "Viewed in Finder")
	if err := os.MkdirAll(viewed, 0o755); err != nil {
		t.Fatal(err)
	}
	dsStore := filepath.Join(viewed, ".DS_Store")
	if err := os.WriteFile(dsStore, []byte("finder"), 0o600); err != nil {
		t.Fatal(err)
	}
	expectRefusal(t, f.openPath(t, viewed, true, ""), http.StatusUnprocessableEntity, "folder_check_failed")
	if _, err := os.Stat(dsStore); err != nil {
		t.Fatalf("the failed open removed the file manager's file: %v", err)
	}
	if _, err := os.Stat(filepath.Join(viewed, ".server.lock")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("the failed open left .server.lock behind: err %v", err)
	}
	f.opener.failWith = nil
	if rec := f.openPath(t, viewed, true, ""); rec.Code != http.StatusOK {
		t.Fatalf("the retry on the same folder: %d %s", rec.Code, rec.Body.String())
	}
}

func TestAFolderAnotherServerHoldsIsLeftAsItIsByAFailedOpen(t *testing.T) {
	f := newServerFixture(t, nil)
	empty := filepath.Join(t.TempDir(), "Made in the file manager")
	if err := os.MkdirAll(empty, 0o755); err != nil {
		t.Fatal(err)
	}
	f.opener.failWith = fmt.Errorf("%w: %s", ErrFolderInUse, empty)
	f.opener.leaves = ".server.lock"
	expectRefusal(t, f.openPath(t, empty, true, ""), http.StatusUnprocessableEntity, "folder_check_failed")
	if _, err := os.Stat(filepath.Join(empty, ".server.lock")); err != nil {
		t.Fatalf("the failed open removed the other server's lock: %v", err)
	}
	if info, err := os.Stat(empty); err != nil || !info.IsDir() {
		t.Fatalf("the failed open removed the folder: %v", err)
	}

	made := filepath.Join(t.TempDir(), "New one")
	f.opener.failWith = fmt.Errorf("%w: %s", ErrFolderInUse, made)
	expectRefusal(t, f.openPath(t, made, true, ""), http.StatusUnprocessableEntity, "folder_check_failed")
	if info, err := os.Stat(made); err != nil || !info.IsDir() {
		t.Fatalf("the failed open removed the folder another server holds: %v", err)
	}
	if _, err := os.Stat(filepath.Join(made, ".server.lock")); err != nil {
		t.Fatalf("the failed open removed the other server's lock in the new folder: %v", err)
	}
}

func TestSwitchingAwayFromATournamentAsksItsPassword(t *testing.T) {
	f := newServerFixture(t, nil)
	f.opener.holds = true
	f.opener.password = "s3cret"
	first, second := t.TempDir(), t.TempDir()
	if rec := f.openPath(t, first, false, ""); rec.Code != http.StatusOK {
		t.Fatalf("first open: %d", rec.Code)
	}
	old := f.opener.made[0]

	expectRefusal(t, f.openPath(t, second, false, ""), http.StatusUnauthorized, "password_required")
	expectRefusal(t, f.openPath(t, second, false, "guess"), http.StatusUnauthorized, "wrong_password")
	if f.srv.Folder() != first || f.opener.count() != 1 {
		t.Fatal("a switch without the password opened the other folder")
	}

	old.pwErr = errors.New("tournament.md unreadable")
	if rec := f.openPath(t, second, false, "s3cret"); rec.Code != http.StatusInternalServerError {
		t.Fatalf("a password that cannot be checked: %d", rec.Code)
	}
	old.pwErr = nil

	rec := f.openPath(t, second, false, "s3cret")
	if rec.Code != http.StatusOK || f.srv.Folder() != second {
		t.Fatalf("switch with the password: %d %s", rec.Code, rec.Body.String())
	}
	if old.closes.Load() != 1 {
		t.Fatalf("the folder switched from closed %d times", old.closes.Load())
	}
	if rec := f.do(httptest.NewRequest(http.MethodGet, "/", nil)); rec.Body.String() != "instance:"+filepath.Base(second) {
		t.Fatalf("after the switch: %q", rec.Body.String())
	}
}

// openWarned asks to make and open path, from a page that warned about running
// matches.
func (f *serverFixture) openWarned(path string, running int, password string) *httptest.ResponseRecorder {
	r := localRequest(http.MethodPost, "/api/launcher/open", map[string]any{"path": path, "create": true, "running": running})
	r.Header.Set(passwordHeader, password)
	return f.do(r)
}

// TestSwitchingWarnsAgainWhenMoreMatchesRunThanThePageSaid pins that a switch
// closes no running match the organiser was not warned about, and that a
// refused one leaves nothing on disk.
func TestSwitchingWarnsAgainWhenMoreMatchesRunThanThePageSaid(t *testing.T) {
	f := newStopFixture(t, true)
	old := &fakeInstance{name: "Spring", holds: true, password: "s3cret"}
	first := f.srv.Folder()
	f.srv.current.Store(&openFolder{path: first, inst: old})
	parent := filepath.Join(t.TempDir(), "not made yet")
	next := filepath.Join(parent, "Autumn")

	refused := func(said, runningNow int, sentence string) {
		t.Helper()
		f.src.set("Spring Taikai", runningNow, nil)
		m := expectRefusal(t, f.openWarned(next, said, "s3cret"), http.StatusConflict, openWarningCode)
		if m["running"] != float64(runningNow) || m["error"] != sentence {
			t.Fatalf("refusal with %d running, %d said: %v", runningNow, said, m)
		}
		if _, err := os.Stat(parent); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("a refused switch made the folder: %v", err)
		}
		if f.opener.count() != 0 || f.srv.Folder() != first || old.closes.Load() != 0 {
			t.Fatal("a refused switch opened the new folder or closed the open one")
		}
	}
	refused(0, 1, "Not opened: 1 match running: courts disconnect. Open the folder anyway?")
	refused(1, 3, "Not opened: 3 matches running: courts disconnect. Open the folder anyway?")

	// The password is asked first: the count is told to no one without it.
	m := expectRefusal(t, f.openWarned(next, 0, "guess"), http.StatusUnauthorized, "wrong_password")
	if _, told := m["running"]; told {
		t.Fatalf("a wrong password was told the running matches: %v", m)
	}

	// Fewer run than the page said: the organiser was warned of them all.
	f.src.set("Spring Taikai", 2, nil)
	if rec := f.openWarned(next, 3, "s3cret"); rec.Code != http.StatusOK || f.srv.Folder() != next {
		t.Fatalf("switch after the warning: %d %s", rec.Code, rec.Body.String())
	}
	if old.closes.Load() != 1 {
		t.Fatalf("the folder switched from closed %d times", old.closes.Load())
	}
}

func TestOpeningAsksNothingAboutMatchesItDoesNotClose(t *testing.T) {
	t.Run("the folder already open", func(t *testing.T) {
		f := newStopFixture(t, true)
		f.src.set("Spring Taikai", 2, nil)
		rec := f.openWarned(f.srv.Folder(), 0, "")
		if m := decodeMap(t, rec); rec.Code != http.StatusOK || m["alreadyOpen"] != true {
			t.Fatalf("back to the open folder: %d %v", rec.Code, m)
		}
	})
	t.Run("no folder open", func(t *testing.T) {
		f := newStopFixture(t, true)
		f.src.set("Spring Taikai", 2, nil)
		f.srv.current.Store(nil)
		if rec := f.openWarned(filepath.Join(t.TempDir(), "Autumn"), 0, ""); rec.Code != http.StatusOK {
			t.Fatalf("a first open: %d %s", rec.Code, rec.Body.String())
		}
	})
}

func TestSwitchingAwayFromAnEmptyFolderAsksNoPassword(t *testing.T) {
	f := newServerFixture(t, nil)
	first, second := t.TempDir(), t.TempDir()
	f.openPath(t, first, false, "")
	if rec := f.openPath(t, second, false, ""); rec.Code != http.StatusOK {
		t.Fatalf("switch from an empty folder: %d %s", rec.Code, rec.Body.String())
	}
}

func TestAFolderThatCannotSayAsksNoPassword(t *testing.T) {
	f := newServerFixture(t, nil)
	first := t.TempDir()
	f.openPath(t, first, false, "")
	f.opener.made[0].holdsErr = errors.New("unreadable")
	if m := decodeMap(t, f.do(localRequest(http.MethodGet, "/api/launcher/state", nil))); m["holdsTournament"] != false {
		t.Fatalf("state: %v", m)
	}
	if rec := f.openPath(t, t.TempDir(), false, ""); rec.Code != http.StatusOK {
		t.Fatalf("switch from a folder that cannot say: %d %s", rec.Code, rec.Body.String())
	}
}

func TestConcurrentSwitchesLeaveOneFolderOpenAndCloseEveryOther(t *testing.T) {
	f := newServerFixture(t, nil)
	const n = 8
	folders := make([]string, n)
	for i := range folders {
		folders[i] = t.TempDir()
	}
	var wg sync.WaitGroup
	for _, folder := range folders {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := httptest.NewRecorder()
			f.srv.ServeHTTP(rec, localRequest(http.MethodPost, "/api/launcher/open", map[string]any{"path": folder}))
			if rec.Code != http.StatusOK {
				t.Errorf("open %s: %d %s", folder, rec.Code, rec.Body.String())
			}
		}()
	}
	wg.Wait()
	if f.opener.count() != n {
		t.Fatalf("opened %d folders, want %d", f.opener.count(), n)
	}
	open := f.opener.byFolder[f.srv.Folder()]
	for _, inst := range f.opener.made {
		want := int32(1)
		if inst == open {
			want = 0
		}
		if got := inst.closes.Load(); got != want {
			t.Fatalf("%s closed %d times, want %d", inst.name, got, want)
		}
	}
}

func TestCloseClosesTheOpenFolderAndOpensNoOther(t *testing.T) {
	f := newServerFixture(t, nil)
	if err := f.srv.Close(context.Background()); err != nil {
		t.Fatalf("closing with no folder open: %v", err)
	}

	g := newServerFixture(t, nil)
	g.openPath(t, t.TempDir(), false, "")
	if err := g.srv.Close(context.Background()); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if g.srv.Folder() != "" || g.opener.made[0].closes.Load() != 1 {
		t.Fatal("Close left the folder open")
	}
	expectRefusal(t, g.openPath(t, t.TempDir(), false, ""), http.StatusServiceUnavailable, "launcher_closing")
	expectRefusal(t, g.do(httptest.NewRequest(http.MethodGet, "/api/competitions", nil)), http.StatusServiceUnavailable, tournamentNotOpenCode)
}

func TestCloseGivesUpWhenAFolderChangeOutlastsItsContext(t *testing.T) {
	f := newServerFixture(t, nil)
	f.srv.swap <- struct{}{} // a folder change under way
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := f.srv.Close(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("Close = %v, want the context's end", err)
	}
	r := localRequest(http.MethodPost, "/api/launcher/open", map[string]any{"path": t.TempDir()})
	r = r.WithContext(ctx)
	if rec := f.do(r); rec.Code != http.StatusInternalServerError {
		t.Fatalf("an open whose caller went away: %d", rec.Code)
	}
}

func TestCloseClosesTheNewFolderWhileASwitchStillClosesTheOldOne(t *testing.T) {
	f := newServerFixture(t, nil)
	f.openPath(t, t.TempDir(), false, "")
	old := f.opener.made[0]
	old.closeGate, old.closeStarted = make(chan struct{}), make(chan struct{})

	switched := make(chan *httptest.ResponseRecorder, 1)
	go func() { switched <- f.openPath(t, t.TempDir(), false, "") }()
	<-old.closeStarted // the new folder is open and the switch is closing the old one

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := f.srv.Close(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Close = %v, want the wait for the switch to end", err)
	}
	if f.srv.Folder() != "" || f.opener.made[1].closes.Load() != 1 {
		t.Fatal("quitting during a switch left the new folder open")
	}
	close(old.closeGate)
	if rec := <-switched; rec.Code != http.StatusOK {
		t.Fatalf("the switch: %d %s", rec.Code, rec.Body.String())
	}
}

func TestAFolderOpenedWhileCloseRunsIsClosedAgain(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	var made *fakeInstance
	f := newServerFixture(t, func(cfg *Config) {
		cfg.Open = func(folder string) (Instance, error) {
			close(started)
			<-release
			made = &fakeInstance{name: filepath.Base(folder)}
			return made, nil
		}
	})
	opened := make(chan *httptest.ResponseRecorder, 1)
	go func() { opened <- f.openPath(t, t.TempDir(), false, "") }()
	<-started
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := f.srv.Close(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("Close = %v, want the wait for the open to end", err)
	}
	close(release)
	expectRefusal(t, <-opened, http.StatusServiceUnavailable, "launcher_closing")
	if f.srv.Folder() != "" || made.closes.Load() != 1 {
		t.Fatal("a folder opened as the program closed was left open")
	}
}

func TestANewFolderIsMadeForItsOwnerAlone(t *testing.T) {
	f := newServerFixture(t, nil)
	folder := filepath.Join(t.TempDir(), "Spring Taikai")
	if rec := f.openPath(t, folder, true, ""); rec.Code != http.StatusOK {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	info, err := os.Stat(folder)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o700 {
		t.Fatalf("the new folder's permission is %o, want 700", info.Mode().Perm())
	}
}

func TestStateTellsTheFolderPageWhatToDraw(t *testing.T) {
	picker := &routePicker{available: true}
	f := newServerFixture(t, func(c *Config) {
		c.Browse = NewBrowse(picker)
		c.LockedModeIgnored = true
	})
	gone := filepath.Join(t.TempDir(), "Unplugged")
	if err := f.srv.cfg.Recent.Remember(gone); err != nil {
		t.Fatal(err)
	}
	m := decodeMap(t, f.do(localRequest(http.MethodGet, "/api/launcher/state", nil)))
	recent, _ := m["recent"].([]any)
	if len(recent) != 1 {
		t.Fatalf("recent: %v", m)
	}
	entry := recent[0].(map[string]any)
	if entry["path"] != gone || entry["name"] != "Unplugged" || entry["missing"] != true {
		t.Fatalf("a gone folder: %v", entry)
	}
	sug, _ := m["suggestion"].(map[string]any)
	if m["folderOpen"] != false || m["browseAvailable"] != true || m["lockedModeIgnored"] != true ||
		sug["name"] != "Tournament 4 Dec 2026" || sug["path"] != filepath.Join(f.home, SuggestParentName, "Tournament 4 Dec 2026") {
		t.Fatalf("state: %v", m)
	}

	folder := t.TempDir()
	f.opener.holds = true
	f.openPath(t, folder, false, "")
	m = decodeMap(t, f.do(localRequest(http.MethodGet, "/api/launcher/state", nil)))
	if m["folderOpen"] != true || m["folder"] != folder || m["holdsTournament"] != true {
		t.Fatalf("state with a folder open: %v", m)
	}
}

func TestStateStillAnswersWhenNothingCanBeSuggestedOrRemembered(t *testing.T) {
	f := newServerFixture(t, func(c *Config) {
		c.Suggest = SuggestEnv{HomeDir: func() (string, error) { return "", errors.New("no home") }}
	})
	if err := os.WriteFile(f.srv.cfg.Recent.file, []byte("not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	rec := f.do(localRequest(http.MethodGet, "/api/launcher/state", nil))
	m := decodeMap(t, rec)
	if rec.Code != http.StatusOK || m["suggestion"] != nil || len(m["recent"].([]any)) != 0 {
		t.Fatalf("state: %d %v", rec.Code, m)
	}
}

func TestBrowseOpensTheFolderWindow(t *testing.T) {
	chosen := t.TempDir()
	f := newServerFixture(t, func(c *Config) { c.Browse = NewBrowse(&routePicker{available: true, chosen: chosen}) })
	m := decodeMap(t, f.do(localRequest(http.MethodPost, "/api/launcher/browse", map[string]any{"near": "~"})))
	if m["path"] != chosen || m["cancelled"] != false {
		t.Fatalf("browse: %v", m)
	}

	cancelled := newServerFixture(t, func(c *Config) { c.Browse = NewBrowse(&routePicker{available: true}) })
	if m := decodeMap(t, cancelled.do(localRequest(http.MethodPost, "/api/launcher/browse", map[string]any{}))); m["cancelled"] != true {
		t.Fatalf("a closed window: %v", m)
	}

	none := newServerFixture(t, nil)
	expectRefusal(t, none.do(localRequest(http.MethodPost, "/api/launcher/browse", map[string]any{})), http.StatusConflict, "browse_unavailable")

	failing := newServerFixture(t, func(c *Config) {
		c.Browse = NewBrowse(&routePicker{available: true, err: errors.New("osascript failed")})
	})
	if rec := failing.do(localRequest(http.MethodPost, "/api/launcher/browse", map[string]any{})); rec.Code != http.StatusInternalServerError {
		t.Fatalf("a failing window: %d", rec.Code)
	}

	expectRefusal(t, none.do(localRequest(http.MethodPost, "/api/launcher/browse", nil)), http.StatusUnsupportedMediaType, badRequestCode)
}

// TestBrowseIgnoresAStartFolderThatGoesUp: the box's path only says where the
// window starts, so one that goes up with ".." opens the window at its own
// choice, and that path reaches no file call.
func TestBrowseIgnoresAStartFolderThatGoesUp(t *testing.T) {
	picker := &routePicker{available: true, chosen: t.TempDir()}
	f := newServerFixture(t, func(c *Config) { c.Browse = NewBrowse(picker) })
	browse := func(near string) {
		t.Helper()
		rec := f.do(localRequest(http.MethodPost, "/api/launcher/browse", map[string]any{"near": near}))
		if m := decodeMap(t, rec); rec.Code != http.StatusOK || m["path"] != picker.chosen {
			t.Fatalf("browse near %q: %d %v", near, rec.Code, m)
		}
	}
	browse("~")
	if picker.startDir != f.home {
		t.Fatalf("near the home folder the window started at %q, want %q", picker.startDir, f.home)
	}
	browse("~/../" + filepath.Base(f.home))
	if picker.startDir != "" {
		t.Fatalf("a path that goes up started the window at %q", picker.startDir)
	}
}

func TestDotDotStepIsAStepNotAName(t *testing.T) {
	for in, want := range map[string]bool{
		`/a/../b`:      true,
		`..`:           true,
		`../a`:         true,
		`C:\a\..`:      true,
		`/a/..`:        true,
		`/a/Cup..2026`: false,
		`/a/..b/c`:     false,
		`/a/b../c`:     false,
		`/a/.../c`:     false,
		``:             false,
	} {
		if got := dotDotStep.MatchString(in); got != want {
			t.Errorf("dotDotStep.MatchString(%q) = %v, want %v", in, got, want)
		}
	}
}

func TestBrowseOpensOneWindowAtATime(t *testing.T) {
	picker := &routePicker{available: true, block: make(chan struct{}), started: make(chan struct{})}
	f := newServerFixture(t, func(c *Config) { c.Browse = NewBrowse(picker) })
	done := make(chan int)
	go func() {
		rec := httptest.NewRecorder()
		f.srv.ServeHTTP(rec, localRequest(http.MethodPost, "/api/launcher/browse", map[string]any{}))
		done <- rec.Code
	}()
	<-picker.started
	expectRefusal(t, f.do(localRequest(http.MethodPost, "/api/launcher/browse", map[string]any{})), http.StatusConflict, "browse_busy")
	close(picker.block)
	if code := <-done; code != http.StatusOK {
		t.Fatalf("the first window: %d", code)
	}
}

func TestCloseEndsAFolderWindowThatIsStillOpen(t *testing.T) {
	picker := &routePicker{available: true, block: make(chan struct{}), started: make(chan struct{})}
	f := newServerFixture(t, func(c *Config) { c.Browse = NewBrowse(picker) })
	done := make(chan int)
	go func() {
		rec := httptest.NewRecorder()
		f.srv.ServeHTTP(rec, localRequest(http.MethodPost, "/api/launcher/browse", map[string]any{}))
		done <- rec.Code
	}()
	<-picker.started
	if err := f.srv.Close(context.Background()); err != nil {
		t.Fatalf("Close: %v", err)
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the folder window request was still waiting after Close")
	}
}

func TestACancelledFolderWindowIsAClosedWindowNotAFailure(t *testing.T) {
	picker := &routePicker{available: true, block: make(chan struct{}), started: make(chan struct{})}
	f := newServerFixture(t, func(c *Config) { c.Browse = NewBrowse(picker) })
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req := localRequest(http.MethodPost, "/api/launcher/browse", map[string]any{}).WithContext(ctx)
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rec := httptest.NewRecorder()
		f.srv.ServeHTTP(rec, req)
		done <- rec
	}()
	<-picker.started
	cancel()
	var rec *httptest.ResponseRecorder
	select {
	case rec = <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("the cancelled folder window request did not return")
	}
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d, want %d: %s", rec.Code, http.StatusOK, rec.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if body["cancelled"] != true {
		t.Fatalf("body = %v, want cancelled true", body)
	}
}

func TestForgetRemovesAFolderFromTheList(t *testing.T) {
	f := newServerFixture(t, nil)
	keep, drop := t.TempDir(), t.TempDir()
	for _, p := range []string{keep, drop} {
		if err := f.srv.cfg.Recent.Remember(p); err != nil {
			t.Fatal(err)
		}
	}
	m := decodeMap(t, f.do(localRequest(http.MethodPost, "/api/launcher/forget", map[string]any{"path": drop})))
	recent, _ := m["recent"].([]any)
	if len(recent) != 1 || recent[0].(map[string]any)["path"] != keep {
		t.Fatalf("forget: %v", m)
	}
	if _, err := os.Stat(drop); err != nil {
		t.Fatal("forgetting a folder touched it on disk")
	}
	expectRefusal(t, f.do(localRequest(http.MethodPost, "/api/launcher/forget", map[string]any{"path": "relative"})), http.StatusBadRequest, "folder_path_not_full")
	expectRefusal(t, f.do(localRequest(http.MethodPost, "/api/launcher/forget", map[string]any{"path": drop + "/../" + filepath.Base(drop)})), http.StatusBadRequest, "folder_path_not_full")
	expectRefusal(t, f.do(localRequest(http.MethodPost, "/api/launcher/forget", nil)), http.StatusUnsupportedMediaType, badRequestCode)

	if err := os.WriteFile(f.srv.cfg.Recent.file, []byte("not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if rec := f.do(localRequest(http.MethodPost, "/api/launcher/forget", map[string]any{"path": keep})); rec.Code != http.StatusInternalServerError {
		t.Fatalf("forget over an unreadable list: %d", rec.Code)
	}
}

func TestCleanPathInput(t *testing.T) {
	for in, want := range map[string]string{
		`  /a/b  `:        "/a/b",
		`"C:\Tournament"`: `C:\Tournament`,
		`" /a "`:          "/a",
		`"`:               `"`,
		``:                ``,
	} {
		if got := cleanPathInput(in); got != want {
			t.Errorf("cleanPathInput(%q) = %q, want %q", in, got, want)
		}
	}
}
