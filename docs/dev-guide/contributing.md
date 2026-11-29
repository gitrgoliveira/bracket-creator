# Contributing

By participating in this project, you agree to abide by our
[code of conduct](https://github.com/gitrgoliveira/bracket-creator/blob/main/.github/CODE_OF_CONDUCT.md).

## Set up your machine

`bracket-creator` is written in [Go](https://golang.org/).

Prerequisites:

- [Go 1.27.4+](https://golang.org/doc/install)

Other things you might need to run the tests:

- [Docker](https://www.docker.com/)

Clone `bracket-creator` anywhere:

```sh
git clone git@github.com:gitrgoliveira/bracket-creator.git
```

`cd` into the directory and install the dependencies:

```sh
make local/deps
```

## Test your change

You can create a branch for your changes and try to build from the source as you go:

```sh
make go/build
```

When you are satisfied with the changes, run:

```sh
make go/test
make go/test-race
```

Before you commit the changes, run:

```sh
make pre-commit
```

### Test the bracket generator web UI

```sh
make run          # starts on localhost:8080
PORT=8081 make run
```

Open the browser and walk through bracket generation manually. Type checking and unit tests do not exercise the UI rendering path.

### Test the mobile / tournament app

```sh
make run-mobile                                     # localhost:8080, data dir ./tournament-data
PORT=8082 make run-mobile                           # custom port
TOURNAMENT_DATA_DIR=/path/to/data make run-mobile  # custom data dir
```

The binary reads `PORT`, `BIND_ADDRESS`, and `TOURNAMENT_DATA_DIR` directly, so they also work without `make`:

```sh
TOURNAMENT_DATA_DIR=/path PORT=8082 ./bin/bracket-creator mobile-app
```

An explicit `--folder`, `--port`, or `--bind` flag still overrides the env var.

**Important:** `web-mobile/` is a Preact/JSX frontend compiled by esbuild into `web-mobile/dist/` and then embedded into the Go binary at build time. Any change to the `web-mobile/js/` sources (`.js` or `.jsx`) or `web-mobile/css/*.css` requires the following:

1. Rebuild the JS bundle: `cd web-mobile && npm run build` (or `npx esbuild ...`; refer to the project `Makefile`)
2. Rebuild the binary: `make go/build`
3. Restart the server: `make run-mobile`

Editing these frontend sources and refreshing the browser does **not** pick up changes. The browser still gets the embedded bundle from the last binary build.

### Run the end-to-end journeys

The end-to-end journeys drive the tournament app in a real browser, the way a court operator and a spectator use it. The operator gets an iPad-sized touch screen and the public pages get a phone. Run them before you open a pull request that changes `web-mobile/`. The pull request template asks for it.

```sh
make e2e                                              # every journey
make e2e E2E_ARGS='journeys/smoke.spec.mjs'           # one journey file
make e2e E2E_ARGS='--grep "score on a shiaijo"'       # one test by title
make e2e E2E_ARGS='journeys/smoke.spec.mjs --headed'  # watch it run
```

`make e2e` builds the binary, then runs each journey file against its own server on a free port with an empty data folder. You need Go, `node` with `npm`, and a network connection. The first run installs the harness's packages and its Chromium, and every build downloads the frontend libraries. The journeys are not part of `make go/test` and do not run in CI.

The harness's own guide, [`scripts/e2e/README.md`](https://github.com/gitrgoliveira/bracket-creator/blob/main/scripts/e2e/README.md), covers the rest:

- the devices;
- the console policy that fails a journey on a browser error;
- where screenshots and traces are written;
- how to add a journey;
- what to do when a journey finds a bug.

## Regenerate the documentation screenshots

Every screenshot and video under `docs/screenshots/` and `docs/videos/` is captured from the running application by a script. A picture therefore cannot quietly drift from the product it shows. If your change alters anything a user sees, recapture what it reaches with `make docs/media SINCE=main` before you open the pull request.

```sh
make docs/screenshots                        # the application screenshots
make docs/videos                             # the application videos
make docs/media                              # both

make docs/screenshots NAME=mobile-dashboard  # one capture
make docs/screenshots FAMILY=editors         # one group
make docs/screenshots SINCE=main             # only the groups your changes reach
```

You need `node` and `python3`, and the first run installs the rest. A run writes to `scripts/screenshots/out/`, never into `docs/` directly. It ends by listing only the screenshots that differ from the committed ones. Look at those and copy across the ones whose change you meant to make. Anything reported as unchanged needs no review. Videos are never compared, so copy a video only when your change alters what it shows.

The harness's own guide, [`scripts/screenshots/README.md`](https://github.com/gitrgoliveira/bracket-creator/blob/main/scripts/screenshots/README.md), covers the rest:

- how `SINCE=` decides what to capture;
- what a changed line tells you;
- what to do when a capture you did not touch appears in the list;
- how a capture must be seeded;
- how to add one.

## Write the documentation

Run `make docs/build` before you open a pull request that changes the documentation. That target runs the prose check, builds the site in strict mode, and checks every internal link. Run `make docs/prose` to run the prose check on its own.

The prose check enforces the site's house style:

- Write short sentences with one idea each. Keep every sentence at 40 words or fewer, and aim for about 25.
- Avoid em dashes. Split the thought into two sentences instead.
- Name the decision that ended a match (kiken, fusenpai, fusensho or hantei). Never describe a finished match as decided without a recorded result.
- Introduce links with "Refer to", not "See".

When a sentence genuinely must stay over 40 words, place `<!-- long-sentence: the reason -->` right after that sentence. Always give a reason after the colon. The check refuses an exception with a blank reason, and it refuses an exception whose sentence is no longer over the limit.

## How the documentation is published

The site keeps one version of the docs for each minor release, starting with 2.5. A version picker in the header switches between them. A patch release replaces its minor release's version, so 2.5.1 updates `2.5`. Readers land on `latest`, the newest release, so what they read matches what they downloaded. Every merge to `main` updates the `dev` version, which describes the next release while it is being built. A docs fix you merge therefore shows in `dev` at once and in `latest` with the next release. A link from before the docs had versions still works: it opens the same page under `latest`.

Publishing is automatic. A merge to `main` and a release tag each run `.github/workflows/doc.yaml`, which checks the docs with `make docs/build` and then publishes them with `docs/publish_docs.py`. That script's header lists which version each tag publishes.

## Create a commit

We use Conventional Commits, so write commit messages in that format.

Refer to [Conventional Commits](https://www.conventionalcommits.org) for the specification.

## Submit a pull request

Push your branch to your `bracket-creator` fork and open a pull request against the main branch.

## Credit

This CONTRIBUTING guide is adapted from [goreleaser's](https://github.com/goreleaser/goreleaser/blob/main/CONTRIBUTING.md). Thanks, goreleaser.
