package main

import (
	"embed"
	// The zone database, so TZ names a zone in the FROM scratch image too, where
	// no /usr/share/zoneinfo exists (Go would otherwise fall back to UTC unseen).
	_ "time/tzdata"

	// The public certificate roots, for the same image: it has none, and the
	// check for a newer release would fail there. Used only where the system
	// has no roots of its own.
	_ "golang.org/x/crypto/x509roots/fallback"

	"github.com/gitrgoliveira/bracket-creator/cmd"
	"github.com/gitrgoliveira/bracket-creator/internal/helper"
	"github.com/gitrgoliveira/bracket-creator/internal/resources"
)

// Excel CLI web wrapper assets. List explicit patterns so the npm
// artefacts created by `cd web && npm install` (node_modules,
// package.json, package-lock.json, vitest.config.js) and the vitest
// spec files (web/tests/*.spec.js) stay OUT of the production binary;
// previously `all:web` recursed into them and the binary ballooned by
// ~36 MB while publicly serving every npm dependency at /static/.
// When adding new top-level files under web/, extend this list.
//
//go:embed web/index.html web/favicon.jpeg web/logo.jpeg
//go:embed web/css web/js
var webFiles embed.FS

// Mobile-app assets; only the files the HTTP server actually serves.
// web-mobile/js (JSX sources), web-mobile/css and the Preact files in
// web-mobile/vendor are the build's inputs, not served: `make frontend/build`
// turns them into web-mobile/dist (the two bundles, vendor.js, app.css, the
// fonts, the icon and the default logo), which the page loads under
// /dist/<content hash>/. The root favicon.jpeg and logo.jpeg stay, at stable
// URLs, for link-preview crawlers and the logo fallbacks; web-mobile/vendor/fonts
// stays for the CLI's web page (cmd/serve.go serves it at /fonts/). The tracked
// "keep" placeholder in dist/ ensures the directory exists on clean checkouts
// so this directive compiles before the front end is built.
//
//go:embed web-mobile/index.html
//go:embed web-mobile/favicon.jpeg
//go:embed web-mobile/logo.jpeg
//go:embed web-mobile/dist
//go:embed web-mobile/vendor/fonts
var mobileWebFiles embed.FS

// Launch mode's tray and menu-bar pictures (scripts/icons/gen.go writes
// them), handed down through internal/resources.
var (
	//go:embed logo/icons/tray.ico
	trayICO []byte
	//go:embed logo/icons/tray.png
	trayPNG []byte
	//go:embed logo/icons/tray-template.png
	trayTemplate []byte
)

func main() {
	// First, before any command is read: a double-click on Windows must not
	// leave a command window open (cmd/console.go).
	cmd.PrepareConsole()

	res := resources.NewResources(webFiles, mobileWebFiles)
	res.TrayIcons = resources.TrayIcons{ICO: trayICO, PNG: trayPNG, Template: trayTemplate}

	helper.WebFs = webFiles
	helper.MobileWebFs = mobileWebFiles

	cmd.ExecuteWithResources(res)
}
