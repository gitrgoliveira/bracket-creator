package mobileapp

import (
	"net/http"
	"os"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// bc-evts stage 3 review 4, G6, and bc-slim FR5: in the deploy window a page
// served by the previous build names its files under that build's directory,
// which the new server answers 404 (staticCacheControlScoped), so the page runs
// nothing. Every /dist/ script tag of the real page (vendor.js and the one app
// bundle, the viewer's or, under /admin, the operator's) carries
// onerror="bcModuleFailed(this)", defined inline before the first of them,
// which reloads the page once per build directory (sessionStorage), and the
// attribute survives the server's rewrite of each src to /dist/<hash>/. No
// Content-Security-Policy is set on the page, so the inline handler needs none.
// web-mobile/js/__tests__/module_reload_script.test.jsx runs the handler
// itself: one reload, never a loop.
func TestServedPageReloadsOnceWhenItsModulesCannotBeFetched(t *testing.T) {
	page, err := os.ReadFile("../../web-mobile/index.html")
	require.NoError(t, err)
	files := fstest.MapFS{
		"web-mobile/index.html":              {Data: page},
		"web-mobile/dist/bundle_viewer.js":   {Data: []byte(`window.viewer = 1;`)},
		"web-mobile/dist/bundle_operator.js": {Data: []byte(`window.operator = 1;`)},
		"web-mobile/dist/vendor.js":          {Data: []byte(`window.preact = {};`)},
	}
	r := newAssetRouter(t, files)
	prefix := prefixOf(t, files)

	for path, bundle := range map[string]string{"/": viewerBundleFile, "/admin/shiaijo/A": operatorBundleFile} {
		w := getPath(r, path)
		require.Equal(t, http.StatusOK, w.Code, path)
		served := w.Body.String()
		assert.Empty(t, w.Header().Get("Content-Security-Policy"), "no policy forbids the inline handler")

		tags := regexp.MustCompile(`<script[^>]* src="/dist/[^"]+"[^>]*>`).FindAllString(served, -1)
		require.Len(t, tags, 2, "%s names vendor.js and one app bundle under /dist/", path)
		assert.Contains(t, tags[0], `src="/dist/`+prefix+`/vendor.js"`, path)
		assert.Contains(t, tags[1], `<script type="module" src="/dist/`+prefix+`/`+bundle+`"`, path)
		for _, tag := range tags {
			assert.Contains(t, tag, `onerror="bcModuleFailed(this)"`, "every script tag reloads the page when it cannot be fetched: %s", tag)
		}
		define := strings.Index(served, "window.bcModuleFailed = function")
		require.GreaterOrEqual(t, define, 0, "the handler is defined inline")
		assert.Less(t, define, strings.Index(served, tags[0]), "before the first script tag")
		assert.Contains(t, served, "sessionStorage", "once per build directory per tab")

		// The stale tab's own request: its build's directory is gone, and the
		// answer is a 404, never the page, so the tag's onerror fires.
		stale := getPath(r, "/dist/0123456789abcdef/"+bundle)
		assert.Equal(t, http.StatusNotFound, stale.Code, path)
		assert.NotContains(t, stale.Body.String(), "<html", path)
	}
}
