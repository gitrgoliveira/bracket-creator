package mobileapp

import (
	"bytes"
	"compress/gzip"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"path"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// The built front end (web-mobile/dist, `make frontend/build`) is sent
// gzip-compressed to a browser that accepts it (bc-slim, assumption 6): the
// bundles and the stylesheet are text, and a venue's link is slow. The files
// never change while the server runs (they are embedded in the binary), so each
// is compressed once, at the best level, the first time it is asked for, and the
// compressed bytes are kept in memory for every later request. GzipMiddleware
// stays on /api/ alone: it compresses each answer as it is written, which suits
// answers that change and would redo this work on every request.

// staticGzipExts are the built files worth compressing. The fonts (woff2) and
// the images (jpeg) are compressed formats already.
var staticGzipExts = map[string]bool{
	".js":   true,
	".css":  true,
	".svg":  true,
	".json": true,
	".txt":  true,
}

// staticGzip holds the compressed form of each built file asked for, made once.
type staticGzip struct {
	fsys  fs.FS
	mu    sync.Mutex
	files map[string]*staticGzipFile
}

type staticGzipFile struct {
	once sync.Once
	data []byte
	err  error
}

func newStaticGzip(fsys fs.FS) *staticGzip {
	return &staticGzip{fsys: fsys, files: map[string]*staticGzipFile{}}
}

// compressed answers name's gzip bytes, compressing it on the first call. Two
// requests for one file at once compress it once; requests for different files
// do not wait for each other.
func (g *staticGzip) compressed(name string) ([]byte, error) {
	g.mu.Lock()
	f, ok := g.files[name]
	if !ok {
		f = &staticGzipFile{}
		g.files[name] = f
	}
	g.mu.Unlock()
	f.once.Do(func() { f.data, f.err = gzipFile(g.fsys, name) })
	return f.data, f.err
}

func gzipFile(fsys fs.FS, name string) ([]byte, error) {
	raw, err := fs.ReadFile(fsys, name)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	zw, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
	if err != nil {
		return nil, err
	}
	if _, err := zw.Write(raw); err != nil {
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// serveStaticGzip sends the built file filePath (a path in the front end's
// file system, "dist/...") gzip-compressed when it is worth compressing and the
// request accepts gzip, and reports whether it did; when it did not, the caller
// serves the file as it is. Every answer for a compressible file names
// Accept-Encoding in Vary, the plain one included, so a cache never hands one
// form to a browser that asked for the other. The compressed form carries its
// own validator (gzipETag), as two forms of one file must not share one.
func serveStaticGzip(c *gin.Context, g *staticGzip, filePath, etag string) bool {
	if !staticGzipExts[path.Ext(filePath)] {
		return false
	}
	addVaryAcceptEncoding(c.Writer.Header())
	if !acceptsGzip(c.Request) {
		return false
	}
	data, err := g.compressed(filePath)
	if err != nil {
		log.Printf("mobileapp: compressing %s failed, it is sent uncompressed: %v", filePath, err)
		return false
	}
	if etag != "" {
		c.Header("ETag", gzipETag(etag))
	}
	if ctype := mime.TypeByExtension(path.Ext(filePath)); ctype != "" {
		c.Header("Content-Type", ctype)
	}
	c.Header("Content-Encoding", "gzip")
	http.ServeContent(c.Writer, c.Request, "", time.Time{}, bytes.NewReader(data))
	return true
}

// gzipETag is the validator of a file's compressed form: the build's validator
// (buildAssetETag, a quoted string) with "-gzip" inside the quotes.
func gzipETag(etag string) string {
	if n := len(etag); n >= 2 && etag[0] == '"' && etag[n-1] == '"' {
		return etag[:n-1] + `-gzip"`
	}
	return etag + "-gzip"
}
