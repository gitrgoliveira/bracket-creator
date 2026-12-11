package mobileapp

import (
	"html"
	"log"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gitrgoliveira/bracket-creator/internal/state"
)

// defaultAppTitle is the fallback <title> / og:site_name used when no
// tournament name is configured. It mirrors the static title baked into
// web-mobile/index.html.
const defaultAppTitle = "Bracket Creator Mobile"

// serveIndexHTML writes web-mobile/index.html with server-rendered Open Graph
// and Twitter Card meta tags injected into <head>, populated from the live
// tournament state.
//
// Link-preview crawlers (Slack, WhatsApp, iMessage, Discord, Facebook, ...) do
// NOT execute JavaScript, so the SPA's client-side title/logo never reaches
// them; without these static tags a shared link resolves to the generic app
// name and bundled icon instead of the tournament's name and logo (mp-p9o8).
//
// index.html is intentionally served uncached here: the injected tags depend on
// mutable tournament state (name, venue, logo), so a renamed tournament must not
// keep surfacing a stale preview.
func serveIndexHTML(c *gin.Context, indexHTML []byte, store *state.Store, assetPrefix string) {
	page := injectPreviewMeta(string(indexHTML), store, requestBaseURL(c))
	page = withAssetPrefix(withBundle(page, isOperatorPath(c.Request.URL.EscapedPath())), assetPrefix)
	// no-store (not no-cache): the injected tags depend on mutable tournament
	// state, so no intermediary should store this response at all, not merely
	// revalidate it, or a crawler could be served a stale preview from a proxy.
	// It also names the build's directory (withAssetPrefix) and the bundle of
	// its path (withBundle), so a reload always brings the page of the build
	// the server runs, with the code that path runs.
	c.Header("Cache-Control", "no-store")
	c.Data(http.StatusOK, "text/html; charset=utf-8", []byte(page))
}

// The two app bundles `make frontend/build` writes into web-mobile/dist
// (bc-slim FR1): the viewer bundle every public page runs, and the operator
// bundle, which carries the viewer code too, for every page under /admin.
// web-mobile/index.html names the viewer bundle; withBundle swaps it.
const (
	viewerBundleFile   = "bundle_viewer.js"
	operatorBundleFile = "bundle_operator.js"
)

// isOperatorPath reports whether a page path is the operator's: one that starts
// with "/admin", the very test the page's own router makes (parsePath in
// web-mobile/js/app.jsx, bundleForPath in router.jsx). Were the two to differ,
// a page would load one bundle while its router asked for the other and load
// again, so this test is never narrowed on one side alone. It reads the path as
// the browser's location.pathname does, still percent-encoded (URL.EscapedPath,
// never the decoded URL.Path), so "/%61dmin" is a viewer page on both sides;
// testdata/operator_path_cases.json is the table both sides are tested against.
func isOperatorPath(urlPath string) bool {
	return strings.HasPrefix(urlPath, "/admin")
}

// withBundle names the operator bundle in the page's one app script tag in
// place of the viewer bundle, for an operator page; a viewer page keeps the
// viewer bundle, so it never downloads the operator's code.
func withBundle(page string, operator bool) string {
	if !operator {
		return page
	}
	return strings.Replace(page, `src="/dist/`+viewerBundleFile+`"`, `src="/dist/`+operatorBundleFile+`"`, 1)
}

// withAssetPrefix names every file of the built front end the page loads (the
// app bundle, vendor.js, app.css, the icon) under the build's own directory,
// /dist/<prefix>/ (bc-evts stage 3 review 3, F3; see staticCacheControlScoped),
// rewriting each src="/dist/ and href="/dist/ attribute. What those files name
// in turn is relative (the stylesheet's fonts), so it resolves under the same
// prefix by itself. An empty prefix (the content hash could not be made)
// leaves the page as it is, served from the plain /dist/ paths.
func withAssetPrefix(page, prefix string) string {
	if prefix == "" {
		return page
	}
	page = strings.ReplaceAll(page, `src="/dist/`, `src="/dist/`+prefix+`/`)
	return strings.ReplaceAll(page, `href="/dist/`, `href="/dist/`+prefix+`/`)
}

// injectPreviewMeta rewrites the <title> and inserts link-preview meta tags into
// the given index.html markup. base is the absolute scheme://host prefix used to
// build absolute image/url values (crawlers require absolute URLs). A nil store
// or an absent tournament yields the default title with no description and the
// bundled favicon as the preview image.
func injectPreviewMeta(pageHTML string, store *state.Store, base string) string {
	title := defaultAppTitle
	description := ""

	var t *state.Tournament
	if store != nil {
		// A load error is non-fatal: fall back to defaults so the page always
		// serves. The preview is cosmetic; a broken tournament read must not
		// take down the SPA shell.
		var err error
		if t, err = store.LoadTournament(); err != nil {
			log.Printf("mobileapp: page preview: tournament unreadable, the default title is used: %v", err)
		}
	}
	if t != nil {
		switch {
		case t.Name != "":
			title = t.Name
		case t.Theme != nil && t.Theme.WindowTitle != "":
			title = t.Theme.WindowTitle
		}
		parts := make([]string, 0, 2)
		if t.Venue != "" {
			parts = append(parts, t.Venue)
		}
		if t.Date != "" {
			parts = append(parts, t.Date)
		}
		description = strings.Join(parts, ", ")
	}

	// Prefer the uploaded tournament logo (served unauthenticated at
	// /api/branding/logo); fall back to the bundled app icon. Guard on the two
	// known filenames so a stale LogoPath never points the preview at a missing
	// image (mirrors RegisterPublicBrandingHandlers).
	imageURL := base + "/favicon.jpeg"
	if t != nil && t.Theme != nil && (t.Theme.LogoPath == "logo.png" || t.Theme.LogoPath == "logo.jpg") {
		imageURL = base + "/api/branding/logo"
	}

	var b strings.Builder
	b.WriteString("\n    <!-- Server-rendered link-preview metadata (mp-p9o8). -->\n")
	writeMeta := func(attrName, attrVal, content string) {
		b.WriteString(`    <meta ` + attrName + `="` + attrVal + `" content="` + html.EscapeString(content) + `">` + "\n")
	}
	writeMeta("property", "og:type", "website")
	writeMeta("property", "og:site_name", defaultAppTitle)
	writeMeta("property", "og:title", title)
	writeMeta("property", "og:url", base+"/")
	writeMeta("property", "og:image", imageURL)
	writeMeta("name", "twitter:card", "summary")
	writeMeta("name", "twitter:title", title)
	writeMeta("name", "twitter:image", imageURL)
	if description != "" {
		writeMeta("property", "og:description", description)
		writeMeta("name", "twitter:description", description)
		writeMeta("name", "description", description)
	}
	b.WriteString(appBuildMeta(AppBuild()))

	pageHTML = replaceTitleContent(pageHTML, title)
	if idx := strings.Index(pageHTML, "</head>"); idx != -1 {
		pageHTML = pageHTML[:idx] + b.String() + pageHTML[idx:]
	}
	return pageHTML
}

// appBuildMeta is the page's own build stamp (bc-evts S2 a, the operator's
// decision: the server writes its build into the served page): the value the
// X-App-Build header and the SSE hello carry (AppBuild, "unknown" without a
// commit), so the bundle can tell a server running a newer build than the one
// it was served with and reload (web-mobile/js/app_version.jsx). The page names
// its modules under the build's own directory (withAssetPrefix), so a reload
// brings the modules of the build this page names.
func appBuildMeta(build string) string {
	return `    <meta name="app-build" content="` + html.EscapeString(build) + `">` + "\n"
}

// replaceTitleContent swaps the text between the first <title> and </title> for
// the (HTML-escaped) newTitle. If either tag is missing the markup is returned
// unchanged.
func replaceTitleContent(pageHTML, newTitle string) string {
	const openTag = "<title>"
	const closeTag = "</title>"
	start := strings.Index(pageHTML, openTag)
	if start == -1 {
		return pageHTML
	}
	rel := strings.Index(pageHTML[start:], closeTag)
	if rel == -1 {
		return pageHTML
	}
	end := start + rel
	return pageHTML[:start+len(openTag)] + html.EscapeString(newTitle) + pageHTML[end:]
}

// requestBaseURL derives the absolute scheme://host prefix for the current
// request. It honors X-Forwarded-Proto / X-Forwarded-Host so absolute preview
// URLs come out as https://<public-host> when the app runs behind a TLS proxy
// (the production deployment), rather than the plaintext internal origin.
func requestBaseURL(c *gin.Context) string {
	scheme := "http"
	if c.Request.TLS != nil {
		scheme = "https"
	}
	if proto := firstCSV(c.GetHeader("X-Forwarded-Proto")); proto != "" {
		scheme = proto
	}
	host := c.Request.Host
	if fwd := firstCSV(c.GetHeader("X-Forwarded-Host")); fwd != "" {
		host = fwd
	}
	return scheme + "://" + host
}

// firstCSV returns the first comma-separated token, trimmed. Forwarded headers
// may carry a proxy chain (e.g. "https, http"); the client-facing value is first.
func firstCSV(v string) string {
	if i := strings.IndexByte(v, ','); i != -1 {
		v = v[:i]
	}
	return strings.TrimSpace(v)
}
