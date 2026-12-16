# Project configuration
BIN_NAME := bracket-creator
GH_REPOSITORY ?= gitrgoliveira/bracket-creator
IMAGE_NAME := ghcr.io/$(GH_REPOSITORY)
BIN_PATH := ./bin
GO_VERSION := 1.27.5
# The test runs give way to other work; empty it to run at full priority:
# make go/test NICE=
# The two `go test` lines and the two JS test runs (js/test, web-mobile and web)
# use it (the heavy phases); lint and the security scans run at normal priority.
NICE ?= nice -n 10
# The test runs collect garbage less often, trading memory for CPU: measured
# on 8 cores, the Go step 61 s to 49 s, the race step 239 s to 201 s, with the
# same tests passing and the same coverage. Empty it for Go's default:
# make go/test GOGC_TEST=
GOGC_TEST ?= 400
# Each package's test binary may run this long. Go's own default is 10 minutes,
# which the engine package passed (897 s) when the machine was busy with other
# sessions and the run was niced. A hung test still ends the run, later.
GO_TEST_TIMEOUT ?= 30m
# The own-status permutation gate (web-mobile) runs about 1 in this many of its
# combinations under js/test, which go/test runs: every value of every field
# still appears, and the run is that much shorter (above about 50 it stops getting
# shorter, and the banner prints the real ratio). The default is 4, or 1 when
# CI is set to anything other than empty, 0 or false; a plain `npm test` runs
# all of them. Run all of them here with:
# make js/test OWN_STATUS_SAMPLE=1   (empty works too)
OWN_STATUS_SAMPLE ?= $(if $(filter-out 0 false FALSE False,$(strip $(CI))),1,4)
# goreleaser is pinned so a release is built with the version it was tested
# with; keep it in lockstep with .github/workflows/release.yaml.
# Security and linting tools are the opposite: they always run their newest
# release (operator ruling 2026-11-11), here (golangci-lint, gosec,
# govulncheck, oxlint, audit-ci) and in CI (the same, plus grype and CodeQL).
# Pin one to a named version only while a new release breaks the gate, and
# remove the pin with the fix.
GORELEASER_VERSION := v2.20.3
GO_SOURCES := $(shell find . -name "*.go" -type f)
# web-mobile/dist is left out: frontend/build empties and rebuilds it (and is
# phony, so the binary is always relinked after it). Listed here, an old dist
# file would be a prerequisite make found at read time and frontend/build
# deleted, and the first build after a front-end change failed on it.
EMBEDDED_ASSETS := $(shell find ./web ./web-mobile -path ./web-mobile/dist -prune -o -type f -print 2>/dev/null)

# Build metadata (used by docker/build and make version; release uses VERSION)
# Version stamping uses //go:embed in internal/cmd/version, not LDFLAGS.
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo "dev")
COMMIT ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo "unknown")
BUILD_TIME ?= $(shell date -u +"%Y-%m-%dT%H:%M:%SZ")
# BUILD_DATE matches the format embedded by get_build_info.sh (git %ci style:
# "2006-01-02 15:04:05 -0700") so docker/build stamps the version page correctly.
BUILD_DATE ?= $(shell date -u +"%Y-%m-%d %H:%M:%S %z")

# OS detection
UNAME_S := $(shell uname -s)
ifeq ($(UNAME_S),Darwin)
	SED_CMD := sed -i ''
else
	SED_CMD := sed -i
endif
# macOS ships shasum but not sha256sum; both read `<hash>  <file>` lines.
SHA256_CHECK := $(if $(shell command -v sha256sum 2>/dev/null),sha256sum,shasum -a 256) -c --quiet -

# Define phony targets
.PHONY: default help clean local/deps hooks/install go/fmt go/generate go/test go/build go/lint go/sec go/sec-tests go/vuln go/security js/deps js/lint js/sec js/outdated js/security js/check-imports js/validate examples docker/build docker/run pre-commit docs/deps docs/serve docs/open docs/build docs/prose docs/clean docs/screenshots docs/videos docs/media docs/media-copies docs/samples e2e e2e/deps run run-mobile frontend/build vendor-frontend goreleaser/test package/macos windows/resources windows/resources-check release version

default: help ## Show help information (default)

clean: ## Clean build artifacts
	@echo "Cleaning build artifacts..."
	rm -rf $(BIN_PATH)
	rm -rf dist/
	@echo "Done!"

local/deps: hooks/install js/deps ## Install project dependencies
	@echo "Installing dependencies..."
	go mod tidy
	go install github.com/spf13/cobra-cli@v1.3.0
	go install github.com/goreleaser/goreleaser/v2@$(GORELEASER_VERSION)
	# /v2/ is required in the module path for golangci-lint 2.x (Go module major-
	# version convention); the path used to omit it and silently resolved anyway
	# because GOPATH/bin already held an older cached binary (see the note above
	# go/lint). So the install asks GitHub for the newest release, as CI's
	# resolve step does (validate.yaml), and takes the major for the path from
	# its tag: a v3 lands here and in CI alike. A local green run predicts CI as
	# long as the local install is refreshed (rerun local/deps). The tag is
	# checked because a failed curl is hidden by the sed after it.
	# GOTOOLCHAIN=go$(GO_VERSION): these analysers embed the go/types of the Go
	# that BUILT them, and golangci-lint refuses to run when that is older than
	# go.mod's go directive ("the Go language version (go1.26) used to build
	# golangci-lint is lower than the targeted Go version"). `go install pkg@ver`
	# runs outside this module, so it would otherwise use whatever `go` is on
	# PATH rather than the toolchain go.mod asks for.
	# A Go bump can also need a newer analyser: each reads the standard
	# library's export data through its bundled golang.org/x/tools, and go1.27.3
	# wrote a newer export-data version than x/tools v0.49 could read ("export
	# data version 5 is greater than maximum supported version 4").
	tag=$$(curl -fsSL https://api.github.com/repos/golangci/golangci-lint/releases/latest \
		| sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p'); \
	test -n "$$tag" || { echo "local/deps: cannot resolve golangci-lint's newest release" >&2; exit 1; }; \
	GOTOOLCHAIN=go$(GO_VERSION) go install github.com/golangci/golangci-lint/$${tag%%.*}/cmd/golangci-lint@$$tag
	GOTOOLCHAIN=go$(GO_VERSION) go install github.com/securego/gosec/v2/cmd/gosec@latest
	GOTOOLCHAIN=go$(GO_VERSION) go install golang.org/x/vuln/cmd/govulncheck@latest

hooks/install: ## Wire scripts/hooks/ as the git hooks dir for this clone
	@chmod +x scripts/hooks/*
	@git config core.hooksPath scripts/hooks
	@echo "Git hooks: core.hooksPath=$$(git config --get core.hooksPath)"

go/fmt: ## Format Go code
	@echo "Formatting Go code..."
	go fmt ./...

go/generate: ## Generate embedded build metadata and glossary data
	@echo "Running go generate..."
	@# internal/cmd/version //go:embed's commit.txt / version.txt / build_date.txt,
	@# which are gitignored, so without this gosec cannot parse the package on a
	@# fresh checkout and exits 1 reporting zero findings. The single definition
	@# of "how to generate": the binary build depends on this target too.
	go generate ./...

# The Go tool binaries (golangci-lint, gosec, govulncheck) stay on local/deps by
# design: they install into GOPATH/bin, which is machine-global and survives a
# fresh worktree, unlike node_modules and the generated embeds below.
go/lint: go/fmt go/generate ## Run linters
	@echo "Running linters..."
	golangci-lint run ./cmd/... ./internal/... ./tests/... .
	@# The embedded app and tray icons are generated from the logo; fail when
	@# the committed ones have drifted from it or from the generator.
	go run scripts/icons/gen.go -check
	@# The Windows resource files embed that icon and the manifest; the same
	@# check for them.
	$(MAKE) windows/resources-check

# G204 (a subprocess launched with a non-constant argument) is excluded for
# three files alone, the tree's three subprocess launches. internal/pdf/soffice.go
# runs LibreOffice at the path LocateSoffice resolves ($LIBREOFFICE_PATH,
# PATH, or a fixed install location) converting a workbook this process wrote
# to its own temp folder. internal/launcher/desktop/commands.go runs the
# system's own open command (open, xdg-open, rundll32, explorer) that
# internal/launcher chose, on an address it parsed or a folder it checked.
# cmd/console_windows.go starts the program's own file again, with its own
# arguments and no console, after a Windows double-click (G702 too, the same
# call seen as taint from os.Args, and G103 for the one unsafe pointer that
# GetConsoleProcessList's buffer needs).
# gosec flags every non-constant argument, so no rewrite of any of them
# satisfies it. G703 (path traversal by taint) is excluded for two files
# alone: xdgDocuments (internal/launcher/suggest.go) stats the
# absolute Documents folder the desktop's own user-dirs.dirs names, and
# lockFolder (cmd/folder_lock.go) makes the data folder the person running the
# server chose. Both are their whole job.
# .golangci.yml carries the same exclusions, path-scoped alike.
GOSEC_EXCLUDE_RULES := internal/pdf/soffice\.go:G204;internal/launcher/desktop/commands\.go:G204;cmd/console_windows\.go:G103,G204,G702;internal/launcher/suggest\.go:G703;cmd/folder_lock\.go:G703

go/sec: go/generate ## Run security scans (gosec)
	@echo "Running security scans..."
	gosec -exclude-rules='$(GOSEC_EXCLUDE_RULES)' ./cmd/... ./internal/... ./tests/... .

go/sec-tests: go/generate ## Run gosec over test files too (audit, not a gate)
	@# gosec skips _test.go by default and golangci-lint excludes gosec from
	@# tests as well, so test code is scanned by nothing. That is the right
	@# DEFAULT: test scaffolding trips ~500 findings, essentially all of them
	@# unhandled errors, temp-file permissions and small int-to-rune
	@# conversions, and gating on it would mean suppressing every one and
	@# burying real signal. It is the wrong thing to never look at, though, so
	@# the scan lives here and can be run on demand. Audited 2026-09-02: no
	@# finding outside a _test.go file, and every HIGH was scaffolding (two
	@# were table cases asserting that a URL carrying credentials is REJECTED).
	@echo "Auditing test files with gosec (not part of the gate)..."
	gosec -tests -exclude-rules='$(GOSEC_EXCLUDE_RULES)' ./cmd/... ./internal/... ./tests/... .

go/vuln: ## Run vulnerability check (govulncheck)
	@echo "Running vulnerability check..."
	govulncheck ./...

go/security: go/sec go/vuln ## Run all security checks

# Each worktree installs its own node_modules. Worktrees are short-lived and
# removed after their PR merges, so the disk cost is transient, and a private
# tree always matches that branch's package.json. Sharing one install across
# branches is what made js/lint die with "oxlint: not found": the shared tree
# predated the branch that added oxlint.
#
# npm maintains node_modules/.package-lock.json to describe the installed tree,
# so it is a reliable staleness stamp. Keying the rule on it means npm runs only
# when the lockfile is newer, and costs nothing on an up-to-date tree.
web-mobile/node_modules/.package-lock.json: web-mobile/package-lock.json
	@echo "Installing web-mobile Javascript dependencies..."
	@# Remove a legacy shared symlink first, the LINK ONLY, never its target:
	@# npm ci deletes node_modules by recursing into the symlink target, which
	@# would wipe the main checkout's install and every other worktree's.
	@if [ -L web-mobile/node_modules ]; then rm web-mobile/node_modules; fi
	@cd web-mobile && npm ci --no-audit --no-fund

js/deps: web-mobile/node_modules/.package-lock.json ## Install this worktree's JS dependencies
	@# web/ takes vitest (its four spec files are part of the gate), so unlike
	@# web-mobile this is not keyed on a stamp file: it is cheap enough to run
	@# unconditionally and stays correct if web/'s dependencies change again.
	@if [ -L web/node_modules ]; then rm web/node_modules; fi
	@cd web && npm ci --no-audit --no-fund

js/lint: js/deps ## Run Javascript linters
	@echo "Running Javascript linters..."
	@cd web-mobile && npm run lint
	@# docs/assets/javascripts sits outside web-mobile, so the line above never
	@# saw it and the docs widgets were linted by nothing at all. oxlint refuses
	@# a path containing "..", so it is run from the repo root rather than by
	@# cd-ing and reaching back. oxlint runs as the newest release through npx
	@# (see the tool note at the top), as web-mobile's lint script does.
	@# -c points it at web-mobile's config explicitly: run from the repo root
	@# with no -c, oxlint does not discover .oxlintrc.json upward from
	@# web-mobile/, so the react/unicorn/oxc plugins and project rules it
	@# configures never applied and this line silently exited 0 (bc-appx item 4).
	@npx --yes oxlint@latest --deny-warnings --report-unused-disable-directives -c web-mobile/.oxlintrc.json docs/assets/javascripts/
	@# web/ (the CLI's web UI) was linted by nothing either. It is plain browser
	@# JS with Bootstrap loaded as a global, so it has its own config with no
	@# React plugin, run from the repo root for the same reasons as above.
	@npx --yes oxlint@latest --deny-warnings --report-unused-disable-directives -c web/.oxlintrc.json web/js/ web/tests/
	@# scripts/e2e (the Playwright journeys, run by make e2e) was linted by
	@# nothing, so a name used but never imported surfaced only on the day a
	@# fixme-gated step first ran. Its config turns every rule off but no-undef.
	@npx --yes oxlint@latest --deny-warnings --report-unused-disable-directives -c scripts/e2e/.oxlintrc.json scripts/e2e/fixtures/ scripts/e2e/journeys/ scripts/e2e/playwright.config.mjs

js/sec: js/deps ## Run Javascript security scans (audit-ci)
	@echo "Running Javascript security scans..."
	@# Both trees use audit-ci so a proven-unfixable advisory can be allowlisted
	@# (web-mobile/audit-ci.jsonc, web/audit-ci.jsonc) without disabling the
	@# whole scan. web/ used a bare `npm audit --audit-level=high` until bc-jsec:
	@# that calls npm's legacy quick-audit endpoint, which reports itself as
	@# being retired and intermittently answers 400 or 503, so the gate failed
	@# over a registry blip rather than over this repository's dependencies.
	@cd web-mobile && npm run --silent audit
	@cd web && npm run --silent audit

js/outdated: ## Check for outdated npm packages
	@echo "Checking for outdated npm packages..."
	@echo "=== web-mobile ===" && cd web-mobile && npm outdated || true
	@echo "=== web ===" && cd web && npm outdated || true

js/security: js/sec ## Run all Javascript security checks

js/test: js/deps ## Run JavaScript unit tests
	@echo "Running JavaScript tests..."
	@cd web-mobile && OWN_STATUS_SAMPLE='$(OWN_STATUS_SAMPLE)' node own-status-sample.mjs
	@cd web-mobile && OWN_STATUS_SAMPLE='$(OWN_STATUS_SAMPLE)' NODE_NO_WARNINGS=1 $(NICE) npm test
	@cd web && NODE_NO_WARNINGS=1 $(NICE) npm test

js/check-imports: web-mobile/node_modules/.package-lock.json ## Check named imports of every web-mobile module resolve, CHECK_MODULES matches the folder, the two bundles and index.html's one app script agree, no module reads a cycle sibling while it loads
	@echo "Checking cross-module imports..."
	@node web-mobile/check-imports.mjs
	@echo "Checking no module reads a cycle sibling's binding while it loads..."
	@node web-mobile/check-load-cycles.mjs
	@echo "Checking the write-result rule is asked, not re-derived..."
	@node web-mobile/check-write-result.mjs
	@echo "Checking the competitor-number match rule is asked, not re-derived..."
	@node web-mobile/check-competitor-search.mjs
	@echo "Checking every request header is built by its one owner..."
	@node web-mobile/check-request-headers.mjs
	@echo "Checking no lint-disable comments exist in tracked Go or JS sources..."
	@node web-mobile/check-no-disable-comments.mjs

js/validate: js/lint js/check-imports js/test js/security ## Run all Javascript checks

# Tests FIRST, security scans last. Prerequisites run in order, so a scan
# listed ahead of the tests aborts the chain before a single test runs: an
# outage at an advisory service then reads as "the suite failed" when the suite
# never executed. That is not hypothetical, it is bc-jsec. Ordering the scans
# last keeps the gate exactly as strict (a real advisory still fails it) while
# making sure the test results are already on screen when it happens.
go/test: go/lint js/lint js/check-imports js/test ## Run tests, then the security scans
	@echo "Running tests..."
	GOGC=$(GOGC_TEST) $(NICE) go test -timeout $(GO_TEST_TIMEOUT) -cover . ./cmd/... ./internal/... ./tests/...
	@$(MAKE) go/security js/security

go/test-race: go/lint ## Run tests with race detection
	@echo "Running tests with race detection..."
	GOGC=$(GOGC_TEST) $(NICE) go test -timeout $(GO_TEST_TIMEOUT) -race -cover . ./cmd/... ./internal/... ./tests/...
	
go/build: $(BIN_PATH)/$(BIN_NAME) ## Build the application locally

# The four Preact files the page runs, concatenated in this order into
# dist/vendor.js. The binary embeds what they become, so a file unpkg serves
# changed under the same version must fail the build rather than ship: each is
# checked against its hash. Bump the hashes with the URLs (and the Homebrew
# formula's resources).
VENDOR_JS := web-mobile/vendor/preact.min.js web-mobile/vendor/hooks.umd.js web-mobile/vendor/compat.umd.js web-mobile/vendor/preact-router.umd.js
VENDOR_SUMS := printf '%s  %s\n' \
	25aa00978fef96e4fd0020cc723a41c3b1a1e81c9c087eff26a77e07a4867e8e web-mobile/vendor/preact.min.js \
	5c29238e5dc99df306d7f7fff038591a397cfcfabb59f81fbdef43d670aa0566 web-mobile/vendor/hooks.umd.js \
	a4a23b4cbe4d8062a9c1ccddc09386357bce3168a12f917fbef1a4543b88d4fa web-mobile/vendor/compat.umd.js \
	4807939f589eb35ce3e8d907361789ac835dc3f809bef3cda06df13b762a4d0a web-mobile/vendor/preact-router.umd.js

# Downloads the Preact files only when the staged ones do not match their
# hashes, so a build with them already in place (a packager that staged them,
# a second build) needs no network. On a mismatch after the download the files
# are removed, so a later plain `go build` cannot embed them.
vendor-frontend: ## Stage the Preact files in web-mobile/vendor/ (downloads only what is missing or wrong)
	@if $(VENDOR_SUMS) | $(SHA256_CHECK) >/dev/null 2>&1; then \
		echo "Frontend dependencies already staged."; \
	else \
		echo "Downloading frontend dependencies..."; \
		mkdir -p web-mobile/vendor && \
		curl -fsSL https://unpkg.com/preact@10.29.8/dist/preact.min.js -o web-mobile/vendor/preact.min.js && \
		curl -fsSL https://unpkg.com/preact@10.29.8/hooks/dist/hooks.umd.js -o web-mobile/vendor/hooks.umd.js && \
		curl -fsSL https://unpkg.com/preact@10.29.8/compat/dist/compat.umd.js -o web-mobile/vendor/compat.umd.js && \
		curl -fsSL https://unpkg.com/preact-router@4.1.2/dist/preact-router.umd.js -o web-mobile/vendor/preact-router.umd.js && \
		$(VENDOR_SUMS) | $(SHA256_CHECK) || { rm -f $(VENDOR_JS); echo "vendor-frontend: download failed or checksum mismatch, downloads removed" >&2; exit 1; }; \
	fi

# The esbuild program frontend/build runs, pinned so the front end the release
# workflow tests and the one GoReleaser ships come from the same esbuild. A
# packager with no npx sets it to a staged esbuild:
#   make frontend/build ESBUILD=/path/to/esbuild
ESBUILD ?= npx --yes esbuild@0.28.2

# frontend/build: the one build of web-mobile/dist/, which the binary embeds
# whole and the server serves under /dist/<content hash>/ (bc-slim FR1, FR4,
# FR6). .goreleaser.yaml and the Homebrew formula call this target rather than
# carrying their own esbuild line.
#   bundle_viewer.js    every public page (js/bundle_viewer.jsx)
#   bundle_operator.js  every page under /admin (js/bundle_operator.jsx)
#   vendor.js           the four Preact files above, in order
#   app.css             css/styles.css then css/posters.css, minified
#   fonts/              vendor/fonts, which app.css names relatively
#   favicon.jpeg, logo.jpeg  the page's icon and default logo, hashed with the rest
# go/generate runs first, so a regenerated glossary is in the bundles. The
# folder is emptied first (all but the tracked placeholder): a file an older
# build left would be embedded, hashed and served.
frontend/build: vendor-frontend go/generate ## Build the front end into web-mobile/dist/ (two bundles, vendor.js, app.css, fonts)
	@echo "Building the front end..."
	@mkdir -p web-mobile/dist
	@find web-mobile/dist -mindepth 1 -maxdepth 1 ! -name keep -exec rm -rf {} +
	$(ESBUILD) web-mobile/js/bundle_viewer.jsx web-mobile/js/bundle_operator.jsx \
		--bundle --format=esm --minify --keep-names --log-level=warning \
		--outdir=web-mobile/dist --loader:.jsx=jsx \
		--jsx-factory=React.createElement --jsx-fragment=React.Fragment
	@# Each vendor file ends with a source-map comment naming a map that is not
	@# shipped; the comments go, and a newline keeps the files apart.
	@# grep exits 1 for a file with nothing left to print and 2 for a file it cannot
	@# read; only the first is fine. A pipe's status is its last command's, so the
	@# stylesheets go through a file and a failed cat stops the build.
	@for f in $(VENDOR_JS); do grep -v '^//# sourceMappingURL=' "$$f" || [ $$? -eq 1 ] || exit 1; echo; done > web-mobile/dist/vendor.js
	@cat web-mobile/css/styles.css web-mobile/css/posters.css > web-mobile/dist/app.src.css \
		&& $(ESBUILD) --loader=css --minify --log-level=warning < web-mobile/dist/app.src.css > web-mobile/dist/app.css \
		&& rm web-mobile/dist/app.src.css
	@cp -R web-mobile/vendor/fonts web-mobile/dist/fonts
	@cp web-mobile/favicon.jpeg web-mobile/logo.jpeg web-mobile/dist/

$(BIN_PATH)/$(BIN_NAME): frontend/build $(GO_SOURCES) $(EMBEDDED_ASSETS)
	@echo "Building $(BIN_NAME) version $(VERSION)..."
	@mkdir -p $(BIN_PATH)
	@# -buildvcs=false: version/commit/build-date are already embedded via `go generate`
	@# (internal/cmd/version/get_build_info.sh writes commit.txt/version.txt/build_date.txt
	@# consumed by //go:embed), so Go's auto VCS stamp is redundant. Go 1.26's default
	@# -buildvcs=auto fails in git worktrees with "error obtaining VCS status: exit status 128".
	go build -buildvcs=false -o $(BIN_PATH)/$(BIN_NAME) .

examples: go/build ## Build locally and create example files
	@echo "Cleaning previous examples..."
	rm -f pools-example-*.xlsx playoffs-example-*.xlsx knockout-example-*.xlsx
	@echo "Building examples..."
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -r -t 5 -f ./test-data/mock_data_small.csv --title-prefix "Pools Example Small" -n K -o ./pools-example-small.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -r -p 3 -w 2 -c 1 -t 3 -f ./test-data/mock_data_small_3_teams.csv --title-prefix "Pools Example Small 3 Teams" -n K -o ./pools-example-small-3-teams.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -p 8 -w 2 -c 1 -f ./test-data/mock_data_single_pool_8.csv --title-prefix "Pools Example Single Pool 8" -n K -o ./pools-example-single-pool-8.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -r -p 8 -w 2 -c 1 -f ./test-data/mock_data_single_pool_8.csv --title-prefix "Pools Example Single Pool 8 Round Robin" -n K -o ./pools-example-single-pool-8-round-robin.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -r -p 3 -w 2 -c 1 -t 3 -f ./test-data/mock_data_teams_of_3_pool_3.csv --title-prefix "Pools Example Teams Of 3 Round Robin" -n K -o ./pools-example-teams-of-3-round-robin.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-knockout -d -t 5 -f ./test-data/mock_data_small.csv --title-prefix "Knockout Example Small" -n K -o ./knockout-example-small.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -z -r -p 3 -w 2 -c 2 -f ./test-data/mock_data_medium_zekken.csv --title-prefix "Pools Example Medium" -n K -o ./pools-example-medium.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-knockout -d -z -c 2 -f ./test-data/mock_data_medium_zekken.csv --title-prefix "Knockout Example Medium" -n K -o ./knockout-example-medium.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -p 3 -w 2 -t 5 -c 2 -f ./test-data/mock_data_medium_teams.csv --title-prefix "Pools Example Medium Teams" -n K -o ./pools-example-medium-teams.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -z -p 3 -w 2 -t 5 -c 2 -f ./test-data/mock_data_large_zekken.csv --title-prefix "Pools Example Large Teams" -n K -o ./pools-example-large-teams.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -z -m 3 -w 2 -t 5 -c 2 -f ./test-data/mock_data_large_zekken.csv --title-prefix "Pools Example Large Teams Max Size" -n K -o ./pools-example-large-teams-max-size.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -z -m 3 -w 2 -c 2 -f ./test-data/mock_data_large_zekken.csv --title-prefix "Pools Example Large Max Size" -n K -o ./pools-example-large-max-size.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-knockout -d -z -c 2 -f ./test-data/mock_data_large_zekken.csv --title-prefix "Knockout Example Large" -n K -o ./knockout-example-large.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -z -p 3 -w 2 -c 2 --seeds ./test-data/seeds_medium.csv -f ./test-data/mock_data_medium_zekken.csv --title-prefix "Pools Example Medium Seeded" -n K -o ./pools-example-medium-seeded.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-knockout -d -z -c 2 --seeds ./test-data/seeds_medium.csv -f ./test-data/mock_data_medium_zekken.csv --title-prefix "Knockout Example Medium Seeded" -n K -o ./knockout-example-medium-seeded.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -z -p 3 -w 2 -c 2 --seeds ./test-data/seeds_large.csv -f ./test-data/mock_data_large_zekken.csv --title-prefix "Pools Example Large Seeded" -n K -o ./pools-example-large-seeded.xlsx
	$(BIN_PATH)/$(BIN_NAME) create-knockout -d -z -c 2 --seeds ./test-data/seeds_large.csv -f ./test-data/mock_data_large_zekken.csv --title-prefix "Knockout Example Large Seeded" -n K -o ./knockout-example-large-seeded.xlsx
# 5 pools sending ONE qualifier each, seeded, on two shiaijo. Every other
# example uses -w 2, and no 2-qualifier draw changed shape in the pool-to-
# knockout rework, so without this the workbooks exercise none of it. Here
# shiaijo A runs pools A, B and C (seeds 1 and 3) and its bye must fall on
# Pool A, seed 1's pool; it used to fall on Pool C for being last in the block.
	$(BIN_PATH)/$(BIN_NAME) create-pools -d -z -m 5 -w 1 -c 2 --seeds ./test-data/seeds_medium.csv -f ./test-data/mock_data_medium_zekken.csv --title-prefix "Pools Example Medium Seeded One Qualifier" -n K -o ./pools-example-medium-seeded-one-qualifier.xlsx
	@echo "Examples successfully created!"

docker/build: ## Build Docker image
	@echo "Building Docker image $(IMAGE_NAME)..."
	docker build \
		--build-arg GO_VERSION=$(GO_VERSION) \
		--build-arg VERSION=$(VERSION) \
		--build-arg GIT_COMMIT=$(COMMIT) \
		--build-arg "BUILD_DATE=$(BUILD_DATE)" \
		-t $(IMAGE_NAME):latest \
		-t $(IMAGE_NAME):$(VERSION) \
		.

docker/run: docker/build ## Run the application in Docker
	docker run -p 8080:8080 $(IMAGE_NAME):latest

pre-commit: docs/prose go/test go/security ## Run pre-commit checks
	@echo "Code is ready to commit!"

# Documentation (Zensical, classic look): pinned toolchain.
# `make docs/*` builds and serves through a local venv created from the pinned
# docs/requirements.txt, so local output matches the deployed GitHub Pages site
# regardless of any system-wide install. Zensical reads mkdocs.yaml. A drifting
# system-wide docs tool is what once made theme features (grid-card layout,
# code-copy, ...) silently degrade locally.
PYTHON     ?= python3
DOCS_PORT  ?= 8000
DOCS_VENV  := .venv-docs
DOCS_BIN   := $(DOCS_VENV)/bin
DOCS_REQS  := docs/requirements.txt
DOCS_STAMP := $(DOCS_VENV)/.installed

# Recreate the venv from scratch whenever the pinned requirements change.
# pip install only adds or upgrades, so refreshing a venv in place would keep
# a package dropped from requirements.txt; starting empty means the venv holds
# exactly the pinned set.
$(DOCS_STAMP): $(DOCS_REQS)
	@$(PYTHON) -c 'import sys; sys.exit(sys.version_info < (3, 11))' || { echo "Zensical needs Python 3.11 or newer; $(PYTHON) is older. Set PYTHON=/path/to/python3.11 (or newer)." >&2; exit 1; }
	@echo "Installing pinned docs toolchain into $(DOCS_VENV)..."
	@rm -rf $(DOCS_VENV)
	@$(PYTHON) -m venv $(DOCS_VENV)
	@$(DOCS_BIN)/python -m pip install --quiet -r $(DOCS_REQS)
	@touch $@

docs/deps: $(DOCS_STAMP) ## Install the pinned docs toolchain (Zensical) into .venv-docs

docs/serve: $(DOCS_STAMP) ## Locally serve the documentation with Zensical (pinned toolchain)
	@echo "Serving docs at http://localhost:$(DOCS_PORT)/bracket-creator/ (Ctrl-C to stop)..."
	$(DOCS_BIN)/zensical serve -f mkdocs.yaml --dev-addr localhost:$(DOCS_PORT)

docs/open: $(DOCS_STAMP) ## Serve the documentation with Zensical and open it in a browser
	@echo "Serving docs and opening http://localhost:$(DOCS_PORT)/bracket-creator/..."
	$(DOCS_BIN)/zensical serve -f mkdocs.yaml --dev-addr localhost:$(DOCS_PORT) --open

# The gate: prose rules on the sources, a strict Zensical build (fails on a
# missing page or anchor in the Markdown), then the link checker over the
# built site, which also sees template links and the rendered anchors.
docs/build: $(DOCS_STAMP) docs/prose ## Build the docs with Zensical (strict) and check the built site's links (output: site/)
	@echo "Building documentation..."
	$(DOCS_BIN)/zensical build -f mkdocs.yaml --strict
	@echo "Checking internal documentation links..."
	$(DOCS_BIN)/python docs/check_links.py site

docs/prose: ## Check the docs sources and theme templates against the public-prose rules (stdlib-only, no venv needed)
	$(PYTHON) docs/test_check_prose.py
	$(PYTHON) docs/test_check_links.py
	$(PYTHON) docs/test_publish_docs.py
	$(PYTHON) docs/check_prose.py docs overrides

docs/clean: ## Remove the docs venv, the built site and Zensical's build cache
	@echo "Removing $(DOCS_VENV), site/ and .cache/..."
	rm -rf $(DOCS_VENV) site .cache

# Docs capture harness. Playwright lives in its own package on purpose: putting
# it in web-mobile/package.json would download a browser for every worktree that
# runs js/deps, and would pull it into audit-ci's scope. Both stamps sit inside
# node_modules/, which is already ignored.
#
# The captures are built stamped with DOCS_CAPTURE_VERSION rather than the
# working tree's own version. The app prints its build metadata on screen (a
# version badge in the web UI, a footer in the tournament app), and anything
# but a release version reads as a commit sha plus a build date, so every
# capture showing it would differ from the committed one after any commit and
# the "what changed" list would be noise. It also keeps a branch name out of
# the published images: captured from a worktree, the badge read the full
# branch, session id and all.
#
# It is the release these docs will ship WITH, set by hand, not derived from
# the latest tag: a derived value showed the previous release in a release's
# own docs, and moved every version-bearing capture the moment a tag landed.
# Checking it equals the version about to be tagged is a release step
# (.github/agents/release.agent.md). This leaves bin/bracket-creator stamped
# with it until the next plain `make go/build`.
DOCS_CAPTURE_VERSION := v2.8.0

SHOTS_DIR := scripts/screenshots
SHOTS_DEPS_STAMP := $(SHOTS_DIR)/node_modules/.package-lock.json
SHOTS_BROWSER_STAMP := $(SHOTS_DIR)/node_modules/.chromium-installed

$(SHOTS_DEPS_STAMP): $(SHOTS_DIR)/package.json $(SHOTS_DIR)/package-lock.json
	@echo "Installing the capture harness dependencies..."
	@npm --prefix $(SHOTS_DIR) ci --no-audit --no-fund
	@touch $@

$(SHOTS_BROWSER_STAMP): $(SHOTS_DEPS_STAMP)
	@echo "Downloading the harness browser..."
	@cd $(SHOTS_DIR) && npx playwright-core install chromium
	@touch $@

docs/screenshots: export VERSION := $(DOCS_CAPTURE_VERSION)
# The scoping arguments (NAME=, FAMILY=, SINCE=, and KIND= on docs/media) are
# documented in scripts/screenshots/README.md. Each is single-quoted so the
# recipe shell passes the value to run.mjs as one literal argument.
SHOTS_ARGS = $(if $(NAME),'NAME=$(NAME)',) $(if $(FAMILY),'FAMILY=$(FAMILY)',) $(if $(SINCE),'SINCE=$(SINCE)',)

docs/screenshots: go/build $(SHOTS_BROWSER_STAMP) ## Regenerate the application screenshots (NAME=, FAMILY= or SINCE=main to scope)
	@node $(SHOTS_DIR)/run.mjs KIND=still $(SHOTS_ARGS)

docs/videos: export VERSION := $(DOCS_CAPTURE_VERSION)
docs/videos: go/build $(SHOTS_BROWSER_STAMP) ## Regenerate the application videos (NAME=, FAMILY= or SINCE=main to scope)
	@node $(SHOTS_DIR)/run.mjs KIND=video $(SHOTS_ARGS)

docs/media: export VERSION := $(DOCS_CAPTURE_VERSION)
docs/media: go/build $(SHOTS_BROWSER_STAMP) ## Regenerate every captured screenshot and video (NAME=, FAMILY=, SINCE=main or KIND=still|video to scope)
	@# One run with no KIND, rather than depending on the two targets above:
	@# those would start node and a browser twice over two disjoint halves.
	@node $(SHOTS_DIR)/run.mjs $(if $(KIND),'KIND=$(KIND)',) $(SHOTS_ARGS)

# The sample printouts the docs show (docs/samples/), printed from the example
# workbooks. Only a PDF whose pages changed is copied into docs/, with its
# thumbnail; see scripts/samples/README.md. Needs LibreOffice, as print does.
docs/samples: go/build ## Reprint the docs' sample printouts from the example workbooks and copy in the ones whose pages changed
	@node scripts/samples/run.mjs

# The landing page serves lighter copies of its media beside the captured
# originals: a WebP of each picture and an MP4 (H.264) of the clip, for a
# browser without WebM. The list is read from overrides/landing.html itself, so
# naming a .webp or .mp4 there is what adds a copy here, and each copy is made
# from the committed PNG or WebM of the same name. Run it after copying new
# captures into docs/ (the captures land in scripts/screenshots/out/ first).
# Needs cwebp and ffmpeg (brew install webp ffmpeg); docs/build does not, since
# the copies are committed.
LANDING_WEBP := $(sort $(addprefix docs/,$(shell grep -o 'screenshots/[a-z0-9-]*\.webp' overrides/landing.html)))
LANDING_MP4  := $(sort $(addprefix docs/,$(shell grep -o 'videos/[a-z0-9-]*\.mp4' overrides/landing.html)))

docs/media-copies: $(LANDING_WEBP) $(LANDING_MP4) ## Make the landing page's WebP and MP4 copies from the committed PNG and WebM captures

# A `<name>-1440.webp` is a 1440-wide copy of the DPR 2 capture `<name>.png`,
# the smaller candidate in a srcset (the desktop hero shows at about 660 CSS
# pixels). Listed before the plain rule so make picks it for that name.
docs/screenshots/%-1440.webp: docs/screenshots/%.png
	cwebp -quiet -q 82 -m 6 -resize 1440 0 $< -o $@

docs/screenshots/%.webp: docs/screenshots/%.png
	cwebp -quiet -q 82 -m 6 $< -o $@

# H.264 in yuv420p plays in every browser that plays MP4; +faststart puts the
# index first so playback starts before the whole file has arrived. No audio.
docs/videos/%.mp4: docs/videos/%.webm
	ffmpeg -loglevel error -y -i $< -an -c:v libx264 -preset slow -crf 24 -pix_fmt yuv420p -movflags +faststart $@

# Local e2e journeys (scripts/e2e, see its README.md). Like the capture harness
# above, Playwright lives in its own package.json rather than web-mobile's. Both
# lockfiles currently resolve the same Playwright release (1.64.1; the capture
# harness's package.json only asks for ^1.64.1), so they share one downloaded
# Chromium under ~/.cache/ms-playwright. Deliberately NOT part of go/test and not run in
# CI: a journey drives the real app through a browser, setup wizard and all.
E2E_DIR := scripts/e2e
E2E_DEPS_STAMP := $(E2E_DIR)/node_modules/.package-lock.json
E2E_BROWSER_STAMP := $(E2E_DIR)/node_modules/.chromium-installed

$(E2E_DEPS_STAMP): $(E2E_DIR)/package.json $(E2E_DIR)/package-lock.json
	@echo "Installing the e2e harness dependencies..."
	@npm --prefix $(E2E_DIR) ci --no-audit --no-fund
	@touch $@

$(E2E_BROWSER_STAMP): $(E2E_DEPS_STAMP)
	@echo "Downloading the e2e browser..."
	@cd $(E2E_DIR) && npx playwright install chromium
	@touch $@

e2e/deps: $(E2E_BROWSER_STAMP) ## Install the e2e harness and its Chromium (once per worktree)

# E2E_ARGS is handed to `playwright test` as is: a spec path, --grep, --headed,
# --project, ... e.g. make e2e E2E_ARGS='journeys/smoke.spec.mjs --headed'
e2e: go/build $(E2E_BROWSER_STAMP) ## Run the local e2e journeys (E2E_ARGS= passes a spec, --grep or --headed to playwright)
	@cd $(E2E_DIR) && ESBUILD='$(ESBUILD)' npx playwright test $(E2E_ARGS)

run: go/build ## Run the application locally
	@echo "Running $(BIN_NAME)..."
	$(BIN_PATH)/$(BIN_NAME) serve

TOURNAMENT_DATA_DIR ?= ./tournament-data
run-mobile: go/build ## Run the mobile-app locally (use TOURNAMENT_DATA_DIR to override folder)
	@echo "Running $(BIN_NAME) mobile-app using folder $(TOURNAMENT_DATA_DIR)..."
	@mkdir -p $(TOURNAMENT_DATA_DIR)
	$(BIN_PATH)/$(BIN_NAME) mobile-app --folder $(TOURNAMENT_DATA_DIR)

# The seeding script runs in its own venv from the pinned scripts/requirements.txt,
# since the system python3 may lack `requests`.
SCRIPTS_VENV  := .venv-scripts
SCRIPTS_BIN   := $(SCRIPTS_VENV)/bin
SCRIPTS_REQS  := scripts/requirements.txt
SCRIPTS_STAMP := $(SCRIPTS_VENV)/.installed

$(SCRIPTS_STAMP): $(SCRIPTS_REQS)
	@echo "Installing the seeding script's pinned dependencies into $(SCRIPTS_VENV)..."
	@test -x $(SCRIPTS_BIN)/python || $(PYTHON) -m venv $(SCRIPTS_VENV)
	@$(SCRIPTS_BIN)/python -m pip install --quiet -r $(SCRIPTS_REQS)
	@touch $@

# The capture harness seeds its demo with the same script, from the same venv
# (scripts/screenshots/lib/seed.mjs runs $(SCRIPTS_BIN)/python).
docs/screenshots docs/videos docs/media: $(SCRIPTS_STAMP)

mobile-app-example: go/build $(SCRIPTS_STAMP) ## Setup and run a full tournament demo using mobile app API
	@echo "Starting temporary mobile app server for demo..."
	@rm -rf ./demo-data && mkdir -p ./demo-data
	@$(BIN_PATH)/$(BIN_NAME) mobile-app --folder ./demo-data & \
	PID=$$!; \
	$(SCRIPTS_BIN)/python scripts/setup_tournament.py; \
	EXIT_CODE=$$?; \
	echo "Terminating server (PID: $$PID)..."; \
	kill $$PID; \
	exit $$EXIT_CODE

goreleaser/test: ## Test the goreleaser configuration locally
	@echo "Testing goreleaser configuration..."
	goreleaser --snapshot --skip=publish --clean

# The macOS app is built on a Mac, not by goreleaser: its menu-bar icon needs
# cgo, which goreleaser cannot cross-compile. VERSION, GIT_COMMIT and
# BUILD_DATE reach the script only when set on the command line or in the
# environment (as on a release), so a plain run stamps the version the way
# go generate does for goreleaser. OUT_DIR moves the output from bin/macos.
package/macos: ## Build Bracket Creator.app and its DMG into bin/macos (macOS only, needs the Xcode command line tools)
	./packaging/macos/build-dmg.sh

# The Windows resource files beside main.go carry the program's manifest
# (winres/app.manifest: no command window on a double-click on Windows 11 24H2
# and later, cmd/console.go) and its icon. They are committed, so every build,
# goreleaser's included, picks them up with no step of its own; rerun this
# after changing the manifest or the logo; go/lint fails (windows/resources-check)
# when they have not been. The tool is run, never linked.
RSRC := github.com/akavel/rsrc@v0.10.2
RSRC_ARCHES := amd64 arm64

windows/resources: ## Rewrite rsrc_windows_amd64.syso and rsrc_windows_arm64.syso from winres/app.manifest and the app icon
	for arch in $(RSRC_ARCHES); do \
		go run $(RSRC) -arch $$arch -manifest winres/app.manifest -ico logo/icons/app.ico -o rsrc_windows_$$arch.syso || exit 1; \
	done

# The committed files are rebuilt into bin/ and compared byte for byte.
windows/resources-check: ## Fail when the committed rsrc_windows_*.syso differ from what winres/app.manifest and the app icon make
	@mkdir -p bin/rsrc-check
	@status=0; \
	for arch in $(RSRC_ARCHES); do \
		go run $(RSRC) -arch $$arch -manifest winres/app.manifest -ico logo/icons/app.ico -o bin/rsrc-check/rsrc_windows_$$arch.syso || { status=1; break; }; \
		cmp -s bin/rsrc-check/rsrc_windows_$$arch.syso rsrc_windows_$$arch.syso || { echo "rsrc_windows_$$arch.syso is out of date: run 'make windows/resources' and commit it"; status=1; }; \
	done; \
	exit $$status

release: ## Build for release (using goreleaser)
	@if [ -z "$(VERSION)" ]; then \
		echo "Error: VERSION is not set. Use 'make release VERSION=x.y.z'"; \
		exit 1; \
	fi
	@echo "Creating release $(VERSION)..."
	git tag -a $(VERSION) -m "Release $(VERSION)"
	git push origin $(VERSION)
	goreleaser release --clean

version: ## Show version information
	@echo "$(BIN_NAME) version $(VERSION)"
	@echo "Commit: $(COMMIT)"
	@echo "Build time: $(BUILD_TIME)"
	@echo "Go version: $(shell go version)"

## Print this help screen
help:
	@printf "\n\033[1m$(BIN_NAME) $(VERSION) - Makefile targets\033[0m\n\n"
	@awk 'BEGIN {FS = ":.*?## "; printf ""} \
		/^[a-zA-Z0-9_\-\/]+:.*?## / {printf "  \033[36m%-20s\033[0m %s\n", $$1, $$2} \
		' $(MAKEFILE_LIST) | sort
	@printf "\n"
