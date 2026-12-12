package mobileapp

import (
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gitrgoliveira/bracket-creator/internal/engine"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// bc-evts stage 3 review 3, F3, and bc-slim FR4: the built front end is served
// from a build-scoped directory. The page (no-store) names every file it loads
// (the app bundle, vendor.js, app.css, the icon) under /dist/<hash>/, the
// content hash of the whole built front end (buildAssetETag, never commit.txt,
// which two development builds of one commit share), and those files are
// served there "immutable", so a second load asks for nothing but the page
// (mp-6o1a: 69 conditional requests per load on a slow link) and the page and
// its code are still always one build (S2 a). What a file names in turn is
// relative (the stylesheet's fonts), so it resolves under the same prefix. A
// prefix that is not the current build's is a 404.
func newAssetRouter(t *testing.T, files fstest.MapFS) http.Handler {
	t.Helper()
	dir, err := os.MkdirTemp("", "assets-*")
	require.NoError(t, err)
	t.Cleanup(func() { os.RemoveAll(dir) })
	store, err := state.NewStore(dir)
	require.NoError(t, err)
	hub := NewHub()
	t.Cleanup(hub.Close)
	r, _, limiter := NewRouterWithHub(store, engine.New(store), resources.NewResources(nil, files), nil, hub, RouterOptions{})
	t.Cleanup(limiter.Close)
	return r
}

func getPath(r http.Handler, path string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	r.ServeHTTP(w, req)
	return w
}

// builtFrontEnd is the real page over a stand-in of what `make frontend/build`
// writes, the folder holding fonts/ included.
func builtFrontEnd(t *testing.T) fstest.MapFS {
	t.Helper()
	page, err := os.ReadFile("../../web-mobile/index.html")
	require.NoError(t, err)
	return fstest.MapFS{
		"web-mobile/index.html":                 {Data: page},
		"web-mobile/favicon.jpeg":               {Data: []byte("root-favicon")},
		"web-mobile/logo.jpeg":                  {Data: []byte("root-logo")},
		"web-mobile/dist/bundle_viewer.js":      {Data: []byte(`window.viewer = 1;`)},
		"web-mobile/dist/bundle_operator.js":    {Data: []byte(`window.operator = 1;`)},
		"web-mobile/dist/vendor.js":             {Data: []byte(`window.preact = {};`)},
		"web-mobile/dist/app.css":               {Data: []byte(`@font-face{src:url("fonts/archivo/a.woff2")}`)},
		"web-mobile/dist/favicon.jpeg":          {Data: []byte("favicon")},
		"web-mobile/dist/logo.jpeg":             {Data: []byte("logo")},
		"web-mobile/dist/fonts/archivo/a.woff2": {Data: []byte("font")},
		"web-mobile/dist/fonts/archivo/OFL.txt": {Data: []byte("licence")},
	}
}

// prefixOf is the build directory the router names for files.
func prefixOf(t *testing.T, files fstest.MapFS) string {
	t.Helper()
	dist := fstest.MapFS{}
	for name, f := range files {
		if rest, ok := strings.CutPrefix(name, "web-mobile/"); ok && strings.HasPrefix(rest, "dist/") {
			dist[rest] = f
		}
	}
	prefix := strings.Trim(buildAssetETag(dist), `"`)
	require.Len(t, prefix, 16)
	return prefix
}

// assetURLs are the src and href values of the served page that name files.
var assetURLRE = regexp.MustCompile(`(?:src|href)="(/[^"]*)"`)

func TestBuildScopedAssets(t *testing.T) {
	files := builtFrontEnd(t)
	r := newAssetRouter(t, files)
	prefix := prefixOf(t, files)

	t.Run("a viewer page names the viewer bundle, vendor.js, app.css and the icon under the build's prefix", func(t *testing.T) {
		w := getPath(r, "/")
		require.Equal(t, http.StatusOK, w.Code)
		body := w.Body.String()
		assert.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		for _, want := range []string{
			`src="/dist/` + prefix + `/bundle_viewer.js"`,
			`src="/dist/` + prefix + `/vendor.js"`,
			`href="/dist/` + prefix + `/app.css"`,
			`href="/dist/` + prefix + `/favicon.jpeg"`,
		} {
			assert.Contains(t, body, want)
		}
		assert.False(t, strings.Contains(body, `/bundle_operator.js"`), "a viewer page never downloads the operator's code")
		assert.Equal(t, 1, strings.Count(body, `<script type="module"`), "one app script")
	})

	t.Run("an operator page names the operator bundle in its place", func(t *testing.T) {
		for _, path := range []string{"/admin", "/admin/shiaijo/A", "/admin/competition/x/settings"} {
			w := getPath(r, path)
			require.Equal(t, http.StatusOK, w.Code, path)
			body := w.Body.String()
			assert.Contains(t, body, `src="/dist/`+prefix+`/bundle_operator.js"`, path)
			assert.False(t, strings.Contains(body, `/bundle_viewer.js"`), path)
			assert.Contains(t, body, `href="/dist/`+prefix+`/app.css"`, "the same stylesheet")
			assert.Contains(t, body, `src="/dist/`+prefix+`/vendor.js"`, "and the same vendor file")
		}
		for _, path := range []string{"/display", "/competition/x", "/reset"} {
			assert.Contains(t, getPath(r, path).Body.String(), `/bundle_viewer.js"`, path)
		}
	})

	t.Run("a second load asks for nothing but the page", func(t *testing.T) {
		// Every file the page names is under the build's directory and served
		// immutable, so a browser holding them sends no request for any; the
		// page itself is no-store and always comes fresh.
		for _, path := range []string{"/", "/admin"} {
			page := getPath(r, path).Body.String()
			urls := assetURLRE.FindAllStringSubmatch(page, -1)
			require.NotEmpty(t, urls, path)
			for _, m := range urls {
				url := m[1]
				if url == "/" {
					continue // <base href="/">
				}
				require.True(t, strings.HasPrefix(url, "/dist/"+prefix+"/"), "%s names %s outside the build's directory", path, url)
				w := getPath(r, url)
				require.Equal(t, http.StatusOK, w.Code, url)
				assert.Equal(t, "public, max-age=31536000, immutable", w.Header().Get("Cache-Control"), url)
			}
		}
	})

	t.Run("the stylesheet's fonts resolve under the same prefix, immutable", func(t *testing.T) {
		w := getPath(r, "/dist/"+prefix+"/fonts/archivo/a.woff2")
		require.Equal(t, http.StatusOK, w.Code)
		assert.Equal(t, "font", w.Body.String())
		assert.Equal(t, "public, max-age=31536000, immutable", w.Header().Get("Cache-Control"))
	})

	t.Run("a prefix that is not the current build's is a 404, never the page", func(t *testing.T) {
		for _, path := range []string{"/dist/0123456789abcdef/bundle_viewer.js", "/dist/0123456789abcdef/app.css", "/dist/0123456789abcdef/gone"} {
			w := getPath(r, path)
			assert.Equal(t, http.StatusNotFound, w.Code, path)
			assert.NotContains(t, w.Body.String(), "<html", path)
		}
	})

	t.Run("a module name the build does not have is a 404, with no .jsx rewrite", func(t *testing.T) {
		// The modules are bundled: no page asks for one module on its own, so
		// a /dist/X.jsx name is no longer served as the compiled dist/X.js.
		for _, path := range []string{"/dist/" + prefix + "/app.jsx", "/dist/app.jsx", "/dist/" + prefix + "/bundle_viewer.jsx"} {
			w := getPath(r, path)
			assert.Equal(t, http.StatusNotFound, w.Code, path)
			assert.NotContains(t, w.Body.String(), "<html", path)
		}
	})

	t.Run("a folder under /dist/ is a 404, never a listing", func(t *testing.T) {
		for _, path := range []string{"/dist/" + prefix + "/fonts/", "/dist/" + prefix + "/fonts", "/dist/fonts/archivo"} {
			w := getPath(r, path)
			assert.Equal(t, http.StatusNotFound, w.Code, path)
			assert.NotContains(t, w.Body.String(), "a.woff2", path)
		}
	})

	t.Run("an unprefixed file still loads, revalidated after five minutes", func(t *testing.T) {
		w := getPath(r, "/dist/bundle_viewer.js")
		require.Equal(t, http.StatusOK, w.Code)
		assert.Equal(t, "public, max-age=300", w.Header().Get("Cache-Control"))
	})

	t.Run("the root icon and logo stay where crawlers and the logo fallbacks find them", func(t *testing.T) {
		assert.Equal(t, "root-favicon", getPath(r, "/favicon.jpeg").Body.String())
		assert.Equal(t, "root-logo", getPath(r, "/logo.jpeg").Body.String())
	})

	t.Run("with no logo uploaded, the default logo is the build's own copy", func(t *testing.T) {
		w := getPath(r, "/api/branding/logo")
		assert.Equal(t, http.StatusFound, w.Code)
		assert.Equal(t, "/dist/"+prefix+"/logo.jpeg", w.Header().Get("Location"))
		assert.Equal(t, "logo", getPath(r, w.Header().Get("Location")).Body.String())
	})
}

// maxColdStaticFiles is the budget of static files a cold load may fetch
// (bc-slim): the page, its scripts, its stylesheet, its icon, the fonts and the
// default logo. scripts/netfault/measure-load.mjs counts what a browser really
// fetched; this is the ceiling the source allows, so a file added to the page
// or a font added to the stylesheet fails here and not only when someone reruns
// the script.
const maxColdStaticFiles = 12

var fontURLRE = regexp.MustCompile(`url\("(fonts/[^"]+)"\)`)

func TestColdLoadStaticFileBudget(t *testing.T) {
	for _, path := range []string{"/", "/admin"} {
		files := builtFrontEnd(t)
		page := getPath(newAssetRouter(t, files), path).Body.String()
		count := 1 // the page itself
		for _, m := range assetURLRE.FindAllStringSubmatch(page, -1) {
			if m[1] != "/" { // <base href="/">
				count++
			}
		}
		css, err := os.ReadFile("../../web-mobile/css/styles.css")
		require.NoError(t, err)
		fonts := map[string]bool{}
		for _, m := range fontURLRE.FindAllStringSubmatch(string(css), -1) {
			fonts[m[1]] = true
		}
		count += len(fonts)
		count++ // the default logo
		assert.LessOrEqual(t, count, maxColdStaticFiles, "%s: a cold load may fetch up to %d static files; raise the budget only on purpose", path, maxColdStaticFiles)
	}
}

// With no hash (an unreadable dist tree) the page keeps its plain /dist/ paths:
// a prefix nothing could serve would leave the page without its code. The
// default logo is then the root copy.
func TestBuildScopedAssets_NoHashNoPrefix(t *testing.T) {
	r := newAssetRouter(t, fstest.MapFS{
		"web-mobile/index.html": {Data: []byte(`<link rel="stylesheet" href="/dist/app.css"><script type="module" src="/dist/bundle_viewer.js"></script>`)},
	})
	w := getPath(r, "/")
	require.Equal(t, http.StatusOK, w.Code)
	assert.Contains(t, w.Body.String(), `src="/dist/bundle_viewer.js"`)
	assert.Contains(t, w.Body.String(), `href="/dist/app.css"`)
	assert.Equal(t, "/logo.jpeg", getPath(r, "/api/branding/logo").Header().Get("Location"))
}

// A router built over no front end at all (resources.NewResources(nil, nil), as
// the CLI tests wire it) has nothing to hash, so the default logo is the root
// copy and the route redirects there instead of failing.
func TestBuildScopedAssets_NilFrontEndRedirectsTheDefaultLogo(t *testing.T) {
	store, err := state.NewStore(t.TempDir())
	require.NoError(t, err)
	hub := NewHub()
	t.Cleanup(hub.Close)
	r, _, limiter := NewRouterWithHub(store, engine.New(store), resources.NewResources(nil, nil), nil, hub, RouterOptions{})
	t.Cleanup(limiter.Close)

	w := getPath(r, "/api/branding/logo")
	assert.Equal(t, http.StatusFound, w.Code)
	assert.Equal(t, "/logo.jpeg", w.Header().Get("Location"))
}
