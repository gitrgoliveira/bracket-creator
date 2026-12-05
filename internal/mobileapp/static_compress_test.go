package mobileapp

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"testing/fstest"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// bc-slim (assumption 6): the built front end goes gzip-compressed to a browser
// that accepts it, each file compressed once and kept in memory, with Vary:
// Accept-Encoding; the fonts and images, compressed formats already, go as
// they are.

func getWith(r http.Handler, path string, header map[string]string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	for k, v := range header {
		req.Header.Set(k, v)
	}
	r.ServeHTTP(w, req)
	return w
}

func TestStaticFilesAreServedCompressed(t *testing.T) {
	bundle := strings.Repeat("window.someLongName = function () { return 1; };\n", 200)
	files := fstest.MapFS{
		"web-mobile/index.html":                 {Data: []byte(`<script type="module" src="/dist/bundle_viewer.js"></script>`)},
		"web-mobile/dist/bundle_viewer.js":      {Data: []byte(bundle)},
		"web-mobile/dist/app.css":               {Data: []byte(strings.Repeat(".a{color:red}", 100))},
		"web-mobile/dist/fonts/archivo/a.woff2": {Data: []byte("wOF2-font-bytes")},
		"web-mobile/dist/logo.jpeg":             {Data: []byte("jpeg-bytes")},
	}
	r := newAssetRouter(t, files)
	prefix := prefixOf(t, files)
	gz := map[string]string{"Accept-Encoding": "gzip, deflate, br"}

	t.Run("a bundle goes compressed to a browser that takes gzip, immutable", func(t *testing.T) {
		w := getWith(r, "/dist/"+prefix+"/bundle_viewer.js", gz)
		require.Equal(t, http.StatusOK, w.Code)
		assert.Equal(t, "gzip", w.Header().Get("Content-Encoding"))
		assert.Contains(t, w.Header().Get("Vary"), "Accept-Encoding")
		assert.Contains(t, w.Header().Get("Content-Type"), "javascript")
		assert.Equal(t, "public, max-age=31536000, immutable", w.Header().Get("Cache-Control"))
		assert.Less(t, w.Body.Len(), len(bundle)/4, "and much smaller")
		assert.Equal(t, bundle, string(gunzip(t, w.Body.Bytes())), "the same bytes once unpacked")
	})

	t.Run("the stylesheet too", func(t *testing.T) {
		w := getWith(r, "/dist/"+prefix+"/app.css", gz)
		require.Equal(t, http.StatusOK, w.Code)
		assert.Equal(t, "gzip", w.Header().Get("Content-Encoding"))
		assert.Contains(t, w.Header().Get("Content-Type"), "text/css")
	})

	t.Run("a browser that does not take gzip gets the plain bytes, told it varies", func(t *testing.T) {
		for _, header := range []map[string]string{nil, {"Accept-Encoding": "identity"}, {"Accept-Encoding": "gzip;q=0"}} {
			w := getWith(r, "/dist/"+prefix+"/bundle_viewer.js", header)
			require.Equal(t, http.StatusOK, w.Code)
			assert.Empty(t, w.Header().Get("Content-Encoding"))
			assert.Contains(t, w.Header().Get("Vary"), "Accept-Encoding")
			assert.Equal(t, bundle, w.Body.String())
		}
	})

	t.Run("the two forms have their own validators, and each revalidates to a 304", func(t *testing.T) {
		plain := getWith(r, "/dist/"+prefix+"/bundle_viewer.js", nil).Header().Get("ETag")
		packed := getWith(r, "/dist/"+prefix+"/bundle_viewer.js", gz).Header().Get("ETag")
		require.NotEmpty(t, plain)
		require.NotEmpty(t, packed)
		assert.NotEqual(t, plain, packed)
		w := getWith(r, "/dist/"+prefix+"/bundle_viewer.js", map[string]string{"Accept-Encoding": "gzip", "If-None-Match": packed})
		assert.Equal(t, http.StatusNotModified, w.Code)
		assert.Empty(t, w.Body.String())
	})

	t.Run("fonts and images go as they are", func(t *testing.T) {
		for path, body := range map[string]string{
			"/dist/" + prefix + "/fonts/archivo/a.woff2": "wOF2-font-bytes",
			"/dist/" + prefix + "/logo.jpeg":             "jpeg-bytes",
		} {
			w := getWith(r, path, gz)
			require.Equal(t, http.StatusOK, w.Code, path)
			assert.Empty(t, w.Header().Get("Content-Encoding"), path)
			assert.Equal(t, body, w.Body.String(), path)
		}
	})

	t.Run("the page itself is left to its own policy", func(t *testing.T) {
		w := getWith(r, "/", gz)
		require.Equal(t, http.StatusOK, w.Code)
		assert.Empty(t, w.Header().Get("Content-Encoding"))
		assert.Equal(t, "no-store", w.Header().Get("Cache-Control"))
	})
}

func TestStaticGzipCompressesEachFileOnce(t *testing.T) {
	reads := 0
	var mu sync.Mutex
	fsys := countingFS{files: fstest.MapFS{"dist/a.js": {Data: []byte(strings.Repeat("a", 4096))}}, onOpen: func() {
		mu.Lock()
		reads++
		mu.Unlock()
	}}
	g := newStaticGzip(fsys)
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			data, err := g.compressed("dist/a.js")
			assert.NoError(t, err)
			assert.Equal(t, strings.Repeat("a", 4096), string(gunzip(t, data)))
		}()
	}
	wg.Wait()
	assert.Equal(t, 1, reads, "eight requests, one compression")

	_, err := g.compressed("dist/missing.js")
	assert.Error(t, err)
}

// countingFS counts the opens of its files; it offers Open alone, so every
// read goes through it.
type countingFS struct {
	files  fstest.MapFS
	onOpen func()
}

func (c countingFS) Open(name string) (fs.File, error) {
	c.onOpen()
	return c.files.Open(name)
}

func TestGzipETag(t *testing.T) {
	assert.Equal(t, `"0123456789abcdef-gzip"`, gzipETag(`"0123456789abcdef"`))
	assert.Equal(t, `x-gzip`, gzipETag(`x`))
}
