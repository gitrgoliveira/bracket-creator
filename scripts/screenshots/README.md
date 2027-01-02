# Docs capture harness

Regenerates every screenshot and video the documentation embeds, by driving the
real application in a browser.

    make docs/screenshots                        # every application screenshot
    make docs/videos                             # the 4 application videos
    make docs/media                              # both

    make docs/screenshots NAME=mobile-dashboard  # one capture
    make docs/screenshots FAMILY=editors         # one group
    make docs/screenshots FAMILY=heroLive        # the landing page's hero images
    make docs/videos NAME=kachinuki-demo         # one video
    make docs/screenshots SINCE=main             # only the groups your changes reach
    make docs/media KIND=video FAMILY=videoLive  # docs/media narrowed to stills or videos

Screenshots and videos are split because you rarely want both at once. Neither
is especially slow: measured on one machine, the four videos take about 85
seconds including the build (measured with the landing page's clip, 2026-11)
and the screenshots about 175 (measured when there were 30). A video is
recorded in real time and paced for a human to follow, so it is the more
expensive of the two per clip, but there are only four of them.

Output lands in `out/`, never straight into `docs/`. Each still is compared
pixel by pixel against the file it would replace, and a run ends by naming only
the surfaces that actually changed. Those are the ones to look at and copy
across. A capture reported `unchanged` is indistinguishable from the committed
file to a reader, so there is nothing to review and nothing to copy.

    28 unchanged, 2 changed, 0 video (not compared)

    changed - eyeball these, then copy them over docs/screenshots/:
      viewer-competition: CHANGED 815x1163 (height differs from committed 815x2088 by 44% - check the content by eye)
      mobile-pool-standings: CHANGED 2530x4914 (799 px differ, max 189 levels, within 1176,4734-1353,4750)

A changed line says how many pixels moved and by how many grey levels at most,
followed by the box they fall inside, as `within left,top-right,bottom` in the
capture's own pixels. A small box names one element; one spanning the capture
is a layout shift. A capture whose width, or fixed height, no longer matches its committed
twin is reported as a size mismatch instead, which usually means the recipe's
viewport or crop selector needs adjusting rather than that the surface changed.

That comparison is only meaningful because `docs/screenshots/` holds this
harness's own output. If you replace a committed image by any other means, the
next run reports it as changed until the harness has produced it once.

Videos are not compared: their encoding depends on how fast the machine drove
the interface, so a clip never reproduces its committed bytes.

## The landing page's lighter copies

The landing page serves a WebP copy of each of its pictures (the PNG stays as
the fallback, and as the social preview image) and an MP4 (H.264) copy of its
clip beside the WebM, for a browser that cannot play WebM. After copying new
captures into `docs/`, make the copies again:

    make docs/media-copies

The list comes from `overrides/landing.html` itself: every
`screenshots/<name>.webp` or `videos/<name>.mp4` it names is made from the
committed `<name>.png` or `<name>.webm`, and only when that file is newer than
its copy. A `<name>-1440.webp` is the one exception: it is a 1440-wide copy of
`<name>.png`, the smaller candidate in the hero's `srcset`. A new picture on
the landing page therefore needs only its `<source type="image/webp">` there.
`make docs/media-copies` needs `cwebp` and `ffmpeg` (`brew install webp
ffmpeg`); the copies are committed, so `make docs/build` needs neither.

Re-recording `kachinuki-demo` carries one manual step. The clip is chaptered by
a numbered list under the `<video>` in
`docs/user-guide/organisers/team-tournaments.md`, and its timings can move
between recordings (by under a second across the recordings made so far). The
runner prints the new marks as `CHAPTERS`; check them against that list, which
rounds each mark to the second, and update it when one no longer matches.

## Capturing only what your change reaches

`SINCE=<git ref>` runs only the groups whose inputs changed, and skips the
rest. "Changed" is git's answer: the branch against that ref, plus anything
uncommitted or untracked. It is never a file's modified date. Git stores no
dates, so a working copy's dates only record when that checkout last wrote
each file; a fresh clone stamps everything at once and a branch switch
restamps whatever differs.

    make docs/screenshots SINCE=main

Each group declares the source files it depends on as path prefixes
(`sources:` on the family in its recipe file), and the group's own recipe
file always counts. Three rules decide, and the run prints which one fired for
every changed path before any seeding starts:

1. A harness file (`run.mjs`, `lib/`, the registry, the `Makefile`) can alter
   any capture, so it selects every group.
2. A path a group claims selects that group.
3. Application source that no group claims selects every group. The shared
   modules (`styles.css`, `app.jsx`, the Go handlers, the scoreboard
   primitives) are claimed by nobody on purpose, because a change there can
   reach any surface. Unclaimed is the safe case, not the skip case.

A path matching none of those, such as docs prose, selects nothing. A run whose
scope is empty says so and exits 0.

    scoping to files changed since main, plus uncommitted changes: 2
      docs/user-guide/organisers/web-ui.md  -> no capture depends on it
      web-mobile/js/admin_lineup.jsx        -> scored
    selected 1 of 13 families (scored; 4 captures); skipping demo, setup, ...

The unit is the group, not the capture, because seeding is most of a run's
cost and every capture in a group rides the same seed. A change to Go source
runs everything, since the binary feeds every capture. The full run is the
default, and stays the right call when you are not sure what a change reaches.

## Prerequisites

`node` and `python3`. `make docs/screenshots` (or `docs/videos`)
builds the seeder's venv (`.venv-scripts`, from `scripts/requirements.txt`, the
one `make mobile-app-example` uses), installs this directory's npm dependencies
and downloads its own chromium on first use; both are stamped inside `node_modules/`, so the download happens
once per worktree. If the browser cache under `~/.cache/ms-playwright` is
removed later the stamp outlives it; run `npx playwright-core install
chromium` here. Run the targets on their own: `make go/build docs/screenshots`
in one invocation builds the binary before the capture version is applied.
That version is `DOCS_CAPTURE_VERSION` in the `Makefile`: the release these
docs will ship with, set by hand so the version on screen never moves between
releases. Under root the browser is launched without its sandbox, since Chromium
refuses to run it as root.

Playwright lives here rather than in `web-mobile/package.json` on purpose. Putting
it there would download a browser for every worktree that runs `make js/deps`, and
would pull it into `audit-ci`'s scope.

## Layout

    run.mjs          the runner: boots a server, seeds, drives, captures
    lib/server.mjs   starts `mobile-app`, `serve` or launch mode on a free port +
                     temp data dir
    lib/api.mjs      the scaffolding calls (tournament, competition, roster, draw,
                     and a lineup written by member id)
    lib/net.mjs      picks a free port for the server, and names the hall device
    lib/ui.mjs       operator auth for a context, the context's locale and time
                     zone, and the frame helpers (see its closing note on editors)
    lib/editor.mjs   the score editor's selector, its Start match and two-tap
                     Finish, and the individual board's ippon and commit buttons
    lib/fake_releases.mjs
                     stands in for GitHub's releases for the update notice
    lib/card.mjs     the landing page's card captures, each a region of a page
    lib/scope.mjs    which groups a set of changed files reaches (SINCE=)
    lib/seed.mjs     runs scripts/setup_tournament.py for the demo tournament
    lib/fixture.mjs  read-back checks that refuse to capture a bad fixture
    lib/png.mjs      PNG dimensions and the pixel compare behind `unchanged`
    recipes/         one file per group, registered in recipes/index.mjs
    recipes/hero-stage.html
                     the page the hero is photographed on (see below)

## The hero stage

The landing page's hero, `hero.png` and its narrow twin `hero-mobile.png`, shows
one bout on three screens at once. The `heroLive` group (`recipes/hero.mjs`)
seeds one tournament, plays two bouts on shiaijo A through the score editor and
leaves a third running, part scored. Both captures then photograph one page,
`recipes/hero-stage.html`, which holds a live frame for each screen:

1. the court console, `/admin/shiaijo/A`, at 1180x820 (a tablet), signed in;
2. the court display, `/display?court=A`, at 1280x720 (a TV);
3. a 390x844 phone that never signed in, following one competitor of the
   running bout on its watchlist.

Each frame lays out at its device's size and is scaled down on the stage, so
the three are views of the same server at the same moment, not three images
put together afterwards. `hero` is the stage at 1440 CSS pixels wide with all
three and their numbered labels; `hero-mobile` is 600 wide with the display
and the phone only. Both are taken at a device scale factor of 2, as the
element `#stage` rather than the viewport, so their size is the composition's.
The "Watch it update live" clip records the same stage, so the stills and the
clip cannot disagree about the layout. Its poster, `live-every-screen-poster`
(in `recipes/videos.mjs`, beside the clip), is a still of the stage after the
clip's scoring has played, so the landing page does not show the hero picture
twice. The clip's drive takes it as the clip ends (its recipe's `stills`), so it
comes out of a video run: `make docs/videos NAME=live-every-screen`.

Three things about the stage are not obvious from the code:

- **Two names for one server.** The console must be signed in and the phone
  must not, and the sign-in is two `localStorage` keys that a context's init
  script would set in every frame. So the console is opened on `localhost` and
  the display and phone on `127.0.0.1`, and the keys are set on the console's
  origin only. The captures check each frame's own storage before they are
  taken.
- **The stage is opened as a file.** A page the harness serves by intercepting
  a request has no address of its own, so Chromium's local network checks
  treat it as a public site and refuse its `127.0.0.1` frames. A `file:` page
  may frame both names.
- **Pointer clicks fail inside a scaled frame.** Playwright misplaces a click
  inside a frame the stage has scaled down: at the narrow stage's 0.85 every
  click on the phone's watchlist box was refused as landing on another
  element, and at the console's 0.36 a click reported success while the app
  never saw it. Text goes in with `fill` and a control is pressed with a click
  event dispatched on it (`pressInScaledFrame`, `lib/ui.mjs`). Drive a scaled
  frame the same way.

## Launch mode

The `launch` group (`recipes/launch.mjs`) captures what the bare
`bracket-creator` shows: the folder page, the page a device in the hall sees
before a tournament is open, and the Court address window. Its server is the
program with no command (`lib/server.mjs`, kind `launch`), run so that it
touches nothing of the person running the harness:

- **Headless.** `SSH_CONNECTION` is set, so the launch opens no browser, shows
  no tray icon and offers no folder window.
- **Its own home.** `HOME` is the throwaway data dir, so the remembered
  folders (`launcher.json`), the launch log and the suggested new folder all
  land there. The seed writes `launcher.json` itself, with three recent
  tournaments.
- **Another Bracket Creator wins.** A launch that finds one already answering
  on a port from 8080 to 8099 goes there and exits, so stop a development
  server on those ports before a run. The failure says so.
- **The hall network.** Launch mode always listens on every network, unlike
  the `mobile-app` captures, so a Mac with its firewall on may ask once per
  build whether `bracket-creator` may accept incoming connections. Deny is
  fine: the captures connect over loopback.

A device in the hall is a page opened by the name `hall.test`, which the
capture browser maps to this computer (`--host-resolver-rules` in `run.mjs`,
`HALL_HOST` in `lib/net.mjs`). It still connects over loopback, but its Host
is not a loopback name, so the server answers it as it answers another device.

Two answers are replaced before the page sees them, because they name the
capturing computer: the folder page's home folder and today's date (shown as
`/Users/organiser` and 20 Jun 2026), and the Court address window's network
addresses (shown as the docs' example, `192.168.1.10`). The recipe file says
which fields, and asserts the real home folder never reaches the picture.

## The update check

Every server the harness starts, and every one an e2e journey starts, runs with
`NO_UPDATE_CHECK=1` (`lib/server.mjs`). With the check on, each would ask GitHub
for the newest release, and an organiser capture would change as soon as one
shipped.

The `update` group (`recipes/update.mjs`) is the one exception, since the notice
is its subject:

    make docs/screenshots FAMILY=update

It starts two more servers with the check on, one for `update-notice` and one
for `update-warning`, and points each at a fake releases server on this computer
(`lib/fake_releases.mjs`) through `UPDATE_CHECK_URL`. The fake reads the running
version from the request and answers one patch above it, so raising
`DOCS_CAPTURE_VERSION` needs no change here. The app makes its first check 5
seconds after it starts, so this group's seed takes a little over 10 seconds.
Only a build stamped with a release asks at all, which `make docs/screenshots`
makes; the seed says so when no answer comes.

## The rule that shapes the seeding

Competitor numbers resolve by member id and points come from ippon arrays. A
lineup written by name alone, or a score written over the HTTP API, carries
neither, so the number chips render blank and PW/PL read zero. That has shipped a misleading screenshot before.

So the API creates the tournament, the competitions, the participants and the
draw, and everything that shows bout rows or points is entered by driving the
interface. A lineup is the one exception: `lib/api.mjs`'s `nameMembers` and
`lineup` name the draw's own numbered members and write the lineup by member
id, the same request the Lineups page sends. `lib/fixture.mjs` re-reads the
stored record afterwards (the pool files, and each lineup through the server)
and refuses to capture when the ids or the points are missing, because a
half-completed flow leaves a page that still looks right.

## Adding a capture

Add a recipe to the file for its group, or create a new group file and register it
in `recipes/index.mjs`. Recipes are declarative where they can be (route,
viewport, DPR, what to wait for, what to crop) and carry a `drive()` where the
subject of the capture is itself a procedure, such as a score editor mid-bout.
A recipe that shows the operator's view declares `auth: 'admin'`; a public one
declares nothing and runs in a context that has never signed in. The server a
group runs against is declared once, on the group.

Derive the viewport from the committed file: `file docs/screenshots/<name>.png`.
Most captures are at a device scale factor of 1, so the committed dimensions are
the viewport. Some are at 2, where a committed 2560x1800 means a 1280x900
viewport (`mobile-dashboard`, for one, and the launch captures); each of them
declares `dpr: 2` in its recipe, and a recipe that says nothing is at 1.
`grep -n "dpr: 2" recipes/` lists them. `hero` and `hero-mobile`
are at 2 too, but crop to an element, so their size is the element's (refer to
[The hero stage](#the-hero-stage)). A phone capture that must lay out as on a
touch screen (the calendar's phone layout, with no Move buttons) declares
`touch: true`. The runner compares width always, and height for every mode
except `fullPage`, whose height moves with content.

A new capture has nothing to compare against and reports `NEW`.

A landing page card is the region of a page its card shows, not the whole
page scaled down in the browser: `lib/card.mjs` repeats a capture's recipe as
`card-<name>` with `capture: { clip }`, a box in that page's CSS pixels. After
copying a card, make its WebP copy (`make docs/media-copies`).

A still that only exists partway through a procedure (the clip's poster) is
taken by the drive itself: the recipe lists its name in `stills` and the drive
calls `still(name, selector)`, and the runner compares it like any other.

A family that reads a file of `recipes/` at run time beyond its own recipe
files (the hero stage page) lists it in `assets`, so a change to that file
re-runs it on a scoped run.

A new group should declare `sources:` (the path prefixes of what its captures
render, plus anything its seed drives). A group that declares none is treated
as depending on all application source, so it runs on every scoped run that an
application change triggers, rather than silently sitting one out.

## When a page misbehaves

A capture is a real browser session, so the page can say it is broken while
being photographed. Two severities, treated differently on purpose:

- An **uncaught exception** fails the capture. The surface is broken and the
  screenshot would record that as though it were the product working.
- A **console error or a failed request** (HTTP status 400 and above) is
  reported after the run but does not fail it, named by method and route (a
  console error carries its source path too, whenever the browser reports
  one, rather than only when its text says so). No request on a capture
  surface is expected to fail: the team lineup reads that used to answer 404
  until a lineup was saved now answer an empty lineup instead, so a line here
  is a finding, not noise. A failed request is therefore expected to be named
  TWICE: once from the response, by method and route, and again as the
  browser's own console error for that same request, carrying its path too.
  That is one failure reported twice, not two failures, so do not report the
  pair as a duplicate.

A run with any failed capture exits non-zero, so the target can gate a script.

## Why the run is reproducible

A capture has to reproduce closely enough that an unchanged surface never
reaches the changed list, or that list is noise. Two things make that true and
both are load-bearing: Chromium's text rasterisation is pinned at launch
(`DETERMINISTIC_RENDERING` in `run.mjs`), and every screenshot is taken with
animations finished and the text caret hidden. They do different jobs:

- The rasteriser flags fix **which** rendering you get, not whether it repeats.
  Drop them and every capture changes, because the committed images are this
  configuration's output. Run-to-run drift without them is one capture at one
  grey level, so they are not what makes a run reproduce.
- The caret and animation settings are what makes a run reproduce. Turn them
  off and run twice: three of the thirty come back different between the two
  runs, by up to 31 grey levels over hundreds of pixels. A CSS transition
  caught mid-flight is the usual culprit.

What is left is small but not zero: re-run the suite and one or two of the
thirty come back a grey level or two from the committed file, on a handful of
pixels. That is why the comparison keeps a tolerance instead of comparing bytes.

Two groups do not reproduce at all: `late` and `late_question`
(`recipes/late.mjs`). When a match is expected depends on the time it is now,
and the server stamps each result with its own clock, so these captures follow
the real clock and the times in their pictures differ on every run. Expect them
on the changed list, and copy one into `docs/` only when the page it shows has
changed. The pause question is the exception: its times sit behind its dialog,
and the dialog shows only how many minutes the shiaijo has been empty. It
therefore reads `unchanged` when that count matches.

One caveat, because it is the operator who would hit it. A capture used to
come back changed on roughly one run in twenty with nothing touched. The box
found it: the admin topbar's logo, photographed while its fallback image was
still loading. The runner now waits for every image to load and decode before
a shot, but the changed list is still not guaranteed empty on an untouched
tree. If a capture you did not expect appears there, note its line (the box
says where it moved) and keep its image from `out/` before re-running, since
the re-run overwrites it. Then re-run: two runs disagreeing is itself the
finding.

## What a capture reads from the machine

The printed QR address captures (`recipes/qr_address.mjs`) show three things
that come from the computer the run happens on, not from the seeded
tournament, so the recipe pins them. Without that, a run on another machine or
network would change every one of those pictures.

- **The computer's network addresses.** The server reads its own interfaces,
  so the address status answer is rewritten as the page receives it:
  `addresses` becomes a fixed list, `held` is judged against that list, and a
  stored phone-test pass or confirmation carries the same list. The page still
  makes every judgement (moved, tested, confirmed, the reprint list) from those
  pinned facts.
- **The record times.** When a printout was made and when the phone test
  passed are the real clock's, so the answer pins them to 3 December, 18:42, in
  the current year. The reprint list then always reads "3 Dec" and no year.
- **The phone test's code.** The server makes 128 random bits on every open,
  so the check-codes answer is rewritten to one fixed code and the test QR is
  drawn from the same text each run. The real code is kept, and a capture that
  shows a passed test opens it as the phone would.

A new capture that shows an address, a time or a code from the machine should
pin it the same way, with `openPinned` from that recipe, rather than seeding
around it.
