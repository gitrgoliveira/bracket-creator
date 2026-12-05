package launcher

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gitrgoliveira/bracket-creator/internal/mobileapp"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
)

// appFiles is a small web-mobile tree: the page and one compiled module.
func appFiles() fstest.MapFS {
	return fstest.MapFS{
		"web-mobile/index.html":  {Data: []byte("<html><head><title>t</title></head><body></body></html>")},
		"web-mobile/dist/app.js": {Data: []byte("console.log('app')")},
	}
}

// The launcher serves the app's own files through mobileapp.NewSPAHandler
// before a folder is open: the page carries the launch tag on every page
// path, a compiled module is served with its caching policy, a browser's
// ".jsx" import reaches its compiled module, and an /api/ path is still the
// launcher's "not open yet" answer, never the page.
func TestLauncherServesTheAppThroughTheSPAHandler(t *testing.T) {
	spa := mobileapp.NewSPAHandler(resources.NewResources(nil, appFiles()), nil, true)
	f := newServerFixture(t, func(c *Config) { c.Assets = spa })

	for _, path := range []string{"/", "/index.html", "/admin", "/court/A"} {
		rec := f.do(httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: status %d: %s", path, rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), mobileapp.LaunchMetaTag) {
			t.Fatalf("%s: the page does not carry the launch tag: %q", path, rec.Body.String())
		}
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: the page may be stored: %q", path, rec.Header().Get("Cache-Control"))
		}
	}

	rec := f.do(httptest.NewRequest(http.MethodGet, "/dist/app.js", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "console.log('app')" {
		t.Fatalf("module: %d %q", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("ETag") == "" {
		t.Fatal("a compiled module is served with no ETag")
	}

	rec = f.do(httptest.NewRequest(http.MethodGet, "/dist/app.jsx", nil))
	if rec.Code != http.StatusOK || rec.Body.String() != "console.log('app')" {
		t.Fatalf("a .jsx import does not reach its compiled module: %d %q", rec.Code, rec.Body.String())
	}

	if rec := f.do(httptest.NewRequest(http.MethodGet, "/missing.png", nil)); rec.Code != http.StatusNotFound {
		t.Fatalf("a missing file: %d, want 404", rec.Code)
	}

	rec = f.do(httptest.NewRequest(http.MethodGet, "/api/viewer/tournament", nil))
	expectRefusal(t, rec, http.StatusServiceUnavailable, tournamentNotOpenCode)
}

// NewSPAHandler on its own: no launch tag outside a launch, an /api/ path is
// a 404 and never the page, and with no page embedded every path is a 404.
func TestSPAHandlerOutsideALaunch(t *testing.T) {
	spa := mobileapp.NewSPAHandler(resources.NewResources(nil, appFiles()), nil, false)

	rec := httptest.NewRecorder()
	spa.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), mobileapp.LaunchMetaTag) {
		t.Fatalf("mobile-app page: %d %q", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	spa.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/anything", nil))
	if rec.Code != http.StatusNotFound || strings.Contains(rec.Body.String(), "<html>") {
		t.Fatalf("an /api/ path: %d %q", rec.Code, rec.Body.String())
	}

	empty := mobileapp.NewSPAHandler(resources.NewResources(nil, fstest.MapFS{}), nil, true)
	rec = httptest.NewRecorder()
	empty.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("no page embedded: %d, want 404", rec.Code)
	}
}
