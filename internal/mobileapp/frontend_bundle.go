package mobileapp

import (
	"io/fs"
	"path"
)

// frontendBuildFiles are the files `make frontend/build` writes into
// web-mobile/dist that every page needs: the two app bundles (the viewer one on
// every public page, the operator one under /admin, serveIndexHTML), the
// Preact runtime they run on (vendor.js) and the stylesheet (app.css).
var frontendBuildFiles = []string{
	"dist/" + viewerBundleFile,
	"dist/" + operatorBundleFile,
	"dist/vendor.js",
	"dist/app.css",
}

// FrontendBundleMissing reports whether the built front end is absent from the
// embedded resources. web-mobile/dist is checked in with only a placeholder
// file until the front end is built (make go/build runs make frontend/build),
// so any of frontendBuildFiles missing means a checkout that has not run it. A
// nil root counts as missing: tests wire an empty resources.Resources through
// the same router construction, and nothing can be served from it. fs.Sub
// cannot fail on this constant path, so no Sub call is needed here.
func FrontendBundleMissing(root fs.FS) bool {
	if root == nil {
		return true
	}
	for _, name := range frontendBuildFiles {
		if _, err := fs.Stat(root, path.Join(mobileWebRoot, name)); err != nil {
			return true
		}
	}
	return false
}
