package mobileapp

import (
	"io/fs"
	"testing"
	"testing/fstest"

	"github.com/stretchr/testify/assert"
)

func TestFrontendBundleMissing(t *testing.T) {
	built := func(except string) fstest.MapFS {
		files := fstest.MapFS{}
		for _, name := range frontendBuildFiles {
			if name != except {
				files["web-mobile/"+name] = &fstest.MapFile{Data: []byte("// " + name)}
			}
		}
		return files
	}
	tests := []struct {
		name    string
		fsys    fs.FS
		missing bool
	}{
		{
			name:    "every built file present",
			fsys:    built(""),
			missing: false,
		},
		{
			name:    "no viewer bundle",
			fsys:    built("dist/bundle_viewer.js"),
			missing: true,
		},
		{
			name:    "no operator bundle",
			fsys:    built("dist/bundle_operator.js"),
			missing: true,
		},
		{
			name:    "no vendor runtime",
			fsys:    built("dist/vendor.js"),
			missing: true,
		},
		{
			name:    "no stylesheet",
			fsys:    built("dist/app.css"),
			missing: true,
		},
		{
			// The files the build before the bundles wrote: a page needs the
			// bundles, so a checkout holding only these has not been built.
			name: "an older build's per-module files only",
			fsys: fstest.MapFS{
				"web-mobile/dist/app.js":          &fstest.MapFile{Data: []byte("// app")},
				"web-mobile/vendor/preact.min.js": &fstest.MapFile{Data: []byte("// preact")},
			},
			missing: true,
		},
		{
			name:    "placeholder only, as on a go install checkout",
			fsys:    fstest.MapFS{"web-mobile/dist/keep": &fstest.MapFile{Data: []byte("")}},
			missing: true,
		},
		{
			name:    "no web-mobile directory at all",
			fsys:    fstest.MapFS{},
			missing: true,
		},
		{
			// cmd's TestMain wires resources.NewResources(nil, nil), so the
			// router is built over a nil fs.FS; the check must answer
			// "missing" rather than panic.
			name:    "nil fs.FS",
			fsys:    nil,
			missing: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.missing, FrontendBundleMissing(tt.fsys))
		})
	}
}
