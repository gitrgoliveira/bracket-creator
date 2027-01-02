# E2E journeys

Playwright journeys that drive the tournament app (`mobile-app`) in a real
browser, the way an operator and a spectator use it. This is developer
documentation, for a contributor who runs, debugs and extends the journeys.

    make e2e                                               # every journey
    make e2e E2E_ARGS='journeys/smoke.spec.mjs'            # one spec
    make e2e E2E_ARGS='--grep "score on a shiaijo"'        # one test by title
    make e2e E2E_ARGS='journeys/smoke.spec.mjs --headed'   # watch it run
    make e2e/deps                                          # install only

`make e2e` builds `bin/bracket-creator` first, installs this directory's npm
dependencies and its Chromium on first use (stamped inside `node_modules/`, so
once per worktree), then runs `playwright test` here with `E2E_ARGS` passed
through unchanged. It is not part of `make go/test`. CI runs only the
boot-every-surface (operator and public) and stale-build-reload journeys, in the
release workflow's `boot-every-surface` job, before GoReleaser publishes. Run
it before opening a PR that changes `web-mobile/`: the PR template asks.

It needs Go (for the build), Node.js 20.15 or later in the 20 line, or 22.2 or
later (the backup fixture uses `zlib.crc32`), with npm, and a network connection on
every run: the first `make e2e/deps` (or `make e2e`) downloads the npm packages
and Chromium, and each `make e2e` rebuilds the binary, whose `frontend/build`
step downloads the vendored frontend libraries from unpkg only when the staged
files do not match their checksums and runs a pinned esbuild through `npx --yes`.
"Green" means no test
failed: the `test.fixme` steps of open beads (see
[When a journey finds a bug](#when-a-journey-finds-a-bug)) are reported as
skipped.

This directory pins `@playwright/test` at 1.64.1, and `scripts/screenshots`
resolves `playwright-core` 1.64.1 from its lockfile (its `package.json` only
asks for `^1.64.1`, so the match holds because both lockfiles are current, not
because anything enforces it). While the two agree they share one Chromium under
`~/.cache/ms-playwright`; if either lockfile moves to another release, each
downloads its own. If that cache is removed the stamp outlives it; run
`npx playwright install chromium` here.

To debug, pass Playwright's own flags through `E2E_ARGS`: `--headed` shows the
browser, `--debug` opens the inspector, and a failing test leaves a trace
(see [Output](#output)).

## Layout

    package.json            Playwright, pinned; package-lock.json is its
                            lockfile
    playwright.config.mjs   projects, timeouts, output
    fixtures/test.mjs       the `test` every journey imports (server, baseURL,
                            page) and the console policy (below)
    fixtures/devices.mjs    the operator iPad and the spectator phone, and
                            EXPECT_TIMEOUT_MS, the one expect timeout
    fixtures/setup.mjs      the new tournament form (waitForCreateForm,
                            createTournament, openSection), sign in, sign out,
                            and enterTournament (sign in, or create the
                            tournament when the file's server has none): the
                            one owner
    fixtures/pace.mjs       the dwell the app's tap-bounce guard needs (below),
                            and the two settle helpers, rendered and
                            untilStable (Waiting for the app)
    fixtures/wizard.mjs     the create-competition wizard
    fixtures/competition.mjs  roster paste box, Generate / Discard draw, Start
    fixtures/roster.mjs     the Registration desk: check-in, search,
                            Group by dojo; the seed boxes; the participant Edit
                            dialog; reads of pool membership and bracket slots.
    fixtures/pools.mjs      the pool standings tables, admin Pools tab and the
                            public viewer's Pools tab: rows, figures, rank
                            badge, advancing; the individual pool row
                            (playerRowFigures).
    fixtures/league.mjs     a LEAGUE: seedLeague (through the interface); the
                            one tie setting (Award two joint 3rd places) and
                            the count of retired controls (retiredControls:
                            Break ties for top, shared ranks); the league
                            table's rank cell and figures on admin Pools and
                            the public League tab; the numbered match rows and
                            matrix cell readers; the tie-break banner for a
                            place that cannot be shared (Run tie-breaker; the
                            Remove button is read, not tapped); a tie-breaker
                            played on the court console with its four named
                            shots (playTiebreakOnCourt); the drawn-bout
                            notice; the individual league's "A tie-breaker
                            round left a tie" notice (circleNotice); the
                            chusen panel and the lots entered in it
                            (recordLots); a league as an earlier release
                            saved it, through a backup rewritten and restored
                            as a copy (backUpCompetition, rewriteBackup,
                            withFrontMatterLine, restoreAsCopy); the phone
                            width checks (expectNoSidewaysScroll, which can
                            run the caller's own check at each width) and a
                            control's line count (labelLines)
    fixtures/shiaijo.mjs    /admin/shiaijo/:court (queue, inline editor, which
                            match an editor holds; the Called mark, the call
                            buttons and what a call sends, callRequests; the
                            highlight and the hint line of the keyboard
                            shortcuts, and the question R asks)
    fixtures/court-control.mjs  the court console's control bar (state, text,
                            Take control) and releaseCourtControl /
                            releaseOnClose. A closing tab gives its shiaijo
                            back on pagehide, which Playwright's
                            context.close() does not fire, so
                            releaseCourtControl leaves the page the way a
                            closing tab does. fixtures/test.mjs calls it for
                            every page before its context or page closes;
                            page.close({ pagehide: false }) closes a page as
                            a crash would, leaving its shiaijo held. A
                            shiaijo given back stays with its tablet for the
                            server's 10-second grace, so the next test's
                            console (another tablet) takes it with Take
                            control, as openShiaijo does by default
    fixtures/scores.mjs     the Scores tab and its overlay editor
    fixtures/scoring.mjs    scoring an individual bout on either editor, Start
                            match (startMatch), clearMarks, Mark draw
                            (markDraw), the Finish check every editor shares
                            (finishMatch, which the team sheet's finishTeam
                            is), and the wait for a match write's answer
                            (nextMatchWrite, writeLanded)
    fixtures/individual.mjs individual rosters, the decision panel, playing and
                            correcting a bout on the court console, and a bout
                            played from a script (playScriptedBout), such as a
                            pool bout
    fixtures/team.mjs       team members, the three lineup entry points (the
                            Lineups page, the lineup panel, the score sheet
                            row) and the team score sheet's bout rows (the
                            strike on a row, ipponOnRow, is shared with the
                            kachinuki sheet)
    fixtures/kachinuki.mjs  the kachinuki sheet: bouts, Record bout, Encho, End
                            match, the correction doors
    fixtures/engi.mjs       the engi (kata pairs) flag editor: flag counters,
                            entering flags, the two-tap Save result
    fixtures/held-write.mjs holding a match's scoring taps in flight (a
                            batch POSTed to score-events), to observe a
                            race with its echo (below)
    fixtures/shared-court.mjs  two competitions on one shiaijo and a moved
                            match: seeding, the competition picker, the Next
                            card's From line, the Also waiting here line
    fixtures/self-run.mjs   a self-run tournament as a competitor meets it:
                            the public page's four doors to a match, Report
                            result and the overlay editors
    fixtures/public.mjs     the public viewer, its Schedule page's tabs
                            (openMatchList) and the TV board; the readers of
                            the watch picker and the schedule filter's options
                            (pickerEntries); schedule rows; the watchlist hero;
                            the doors to a match card (homeNowRow, poolRow,
                            upNextRow); the card's marks (cardMarks)
    fixtures/calendar.mjs   the competition calendar: Publish calendar and the
                            public calendar's rows and blocks, pauses, the
                            organiser calendar's blocks and clock rows, the
                            Move dialog and Undo, line boxes and overlaps
    fixtures/organiser.mjs  the Excel downloads (results and blank template,
                            and the Pool Draw sheet's pools), folder import,
                            /reset, logo and sponsor uploads, the Backup and
                            restore page; runtime PNG and import-bundle makers
    fixtures/posters.mjs    the Posters page: the picker, the boxes of a
                            poster's pieces (posterBoxes), Print with the
                            browser's dialog stubbed (printWithoutDialog),
                            and a PDF reader for pages, page size and fill
                            colours (readPdf)
    fixtures/boot.mjs       the boot journeys' shared harness: BOOT_ROSTER,
                            watch (everything a page does wrong while it boots,
                            and which bundle it ran), and the one-load,
                            one-bundle rule each opened URL is held to
    fixtures/archive.mjs    zip reader and writer, CSV parser and formatter
    fixtures/text.mjs       escape: the one regexp escape for a pattern built
                            from the app's text
    fixtures/clumsy.mjs     the clumsy operator (below)
    fixtures/pointer.mjs    the coarse pointer: check, restore, ensureCoarse
                            (the one "if not coarse, restore"), tap-target size
    fixtures/shots.mjs      per-step screenshots, and each journey's folder
    fixtures/audit.mjs      audit rows (AUDIT lines and audit.json)
    journeys/*.spec.mjs     the journeys, one line each:
      smoke                       the harness end to end: seeding through the
                                  interface, scoring on both editors, every
                                  clumsy helper once, a spectator's phone
      calendar                    the competition calendar on a desk (mouse),
                                  a phone and a tablet (touch): Move then
                                  Undo, no sideways scroll and no Move
                                  buttons on the phone, a short block at its
                                  real length opened by a tap, press and hold
                                  to drag, a same-start pair at its real time
                                  with the second on top, a raised block's
                                  Move clear of its lines, the tablet's
                                  Move clear of the names, an empty
                                  calendar where pauses are added, changed
                                  and removed and a tap on an empty time
                                  opens the add form filled in, and a
                                  mouse drag scrolling at the window's
                                  edge to an empty afternoon then Undo
      knockout-mixed-individual   the court operator's review of individual
                                  competitions (pools and knockout), and the
                                  bead guards (bc-ltap and others)
      knockout-mixed-team         team lineups from the three entry points,
                                  scoring a team encounter, one result on every
                                  surface
      knockout-mixed-kachinuki    kachinuki (winner stays on) played eight bouts
                                  deep, every correction door, the final
      kachinuki-pools             kachinuki in pools: winner stays on, a
                                  hikiwake, a team exhausted, a level pool draw
                                  with no representative bout, the pool tables
                                  on admin and phone, the winners in the final
      pools-tiebreak              pools and knockout at a minimum pool size (7
                                  entrants make pools of 4 and 3); a pool tie
                                  level on every criterion adds a tie-break
                                  bout, played on the court console (named
                                  pool-tiebreak-* shots), whose winner is
                                  ranked and seated in the knockout on admin
                                  and phone; a tie split on
                                  points lost adds none; a second competition
                                  with Oversized send +1 where the tie is over
                                  the extra qualifier place, owed a bout too; a
                                  third with Fit the knockout where the tie is
                                  over the 2nd the draw drafted, owed a bout
                                  while the same tie in an undrafted pool is not;
                                  a fourth whose tie-break bout is saved as a
                                  draw, recording what the pool, the knockout
                                  and the court then show
      league-team                 team league: seeding through the wizard, Run
                                  tie-breaker with the daihyosen on the court
                                  console for a tie at 1st and (two joint 3rd
                                  places off) at 3rd, a drawn daihyosen, a
                                  daihyosen cycle settled by lots on the desk,
                                  a shared 3rd that corrections move to 1st,
                                  corrections on a finished league
      league-team-settings        the one tie setting on a team league: two
                                  joint 3rd places on (the default) and off,
                                  a tie at 4th shared either way and in a
                                  league saved with Top 4 (a backup restored
                                  as a copy, whose config.md the load rid of
                                  the old key), a tie at 3rd, a three-way tie;
                                  the settings copy
      league-individual           individual league: an ippon-shobu
                                  tie-breaker added by itself for a tie at
                                  1st-3rd, a cycle twice then lots (its
                                  notice at 320, 375 and 414 px: no
                                  sideways scroll, one-line buttons), a
                                  tie-breaker that needs a winner (encho,
                                  hantei), joint 3rd on and off, a tie at 4th
                                  shared, a league saved with Top 4, a tie at
                                  1st between two who both withdrew (recorded
                                  drawn on the console, lots on the desk)
      league.public               a spectator's phone (public project): a team
                                  league's League tab, Overview, Awards tab
                                  and the TV board while a tie waits, and once
                                  the daihyosen on the court console settle
                                  it; seeded and scored from a second
                                  operator context
      moved-match                 a waiting match moved to another shiaijo
                                  reaches that court's console without a reload
      shared-shiaijo              two competitions on one shiaijo: the picker,
                                  the court-wide Next and queue, the Also
                                  waiting here line, correcting across them
      engi                        an engi (kata pairs) knockout scored in flags,
                                  the bc-evts tap-back guard, and an engi
                                  league tie at 1st decided by flags on the
                                  court console
      organiser-roster            check-in decides who is drawn, and the desk
                                  finds a number; seeds keep two seeds out of
                                  one pool; an edited or replaced competitor
                                  reaches the bracket, court console and public
                                  viewer; a duplicate name and dojo is refused.
      organiser-admin             file-mode organiser jobs: the results
                                  workbook, folder import, including a row with
                                  no date, logo and sponsor, forgotten-password
                                  reset.
      backup-restore              a whole-tournament backup restored over a
                                  changed tournament (a renamed competition, a
                                  new one): the plan's rows, Cancel, a copy
                                  name already used, the password, and Undo.
      blank-template              the Export tab's blank template: the blank
                                  layout (empty places) before the draw, the
                                  stored draw after it; its Pool Draw sheet
                                  holds the app's pools, where check-in left
                                  two entrants out of the draw. Also the tab's
                                  pre-draw notice, the never-shuffled warning
                                  (cleared by Shuffle unseeded) and Download
                                  results appearing only once a bout is
                                  recorded
      posters                     the venue posters in a real browser: the
                                  court letter the largest element, the
                                  sponsors one row at one height for 1 to 6,
                                  taller for fewer sponsors and never under
                                  the floor, the address just under its code,
                                  the viewer code larger than a court code,
                                  the longest text still fitting a court
                                  poster; laid out for A4, a court code over
                                  8 cm; Print all as a PDF: one A4 portrait
                                  page per poster, the band in colour with
                                  background graphics off, against a control
                                  without print-color-adjust
      organiser-locked            locked mode: the new tournament form names the
                                  password behind the hash, sign-in with it, no
                                  Forgot password, and /reset shows it is
                                  disabled.
      spectator.public            a spectator's phone (public project): the
                                  home, competition tabs, schedule; competitor
                                  search by number, name and dojo; the watchlist
                                  hero and the match card following an operator
                                  live; the match card from each door
      self-run-public.public      a competitor's phone on a self-run
                                  tournament (public project): Report result
                                  from each door, then the result entered on
                                  the phone for an individual, naginata, engi,
                                  team, representative-bout and kachinuki
                                  match, with a second phone following; a
                                  result finished offline and refused because
                                  another phone finished first; a result kept
                                  offline and sent on return; who may register.
                                  Competitions are seeded from a second
                                  operator context; every result is entered on
                                  a phone
      public-calendar.public      the public Schedule page has no tabs until the
                                  organiser taps Publish calendar; an open page
                                  gains Calendar and Every match by itself; a
                                  spectator lands on Calendar, a list on a phone
                                  and the read-only grid on a desktop, with the
                                  competition and the pauses; Unpublish takes
                                  the tabs away again
      draw-visibility.public      a draft draw kept off a spectator's phone and
                                  the TV board until Publish draw; Unpublish
                                  takes it away again; starting a hidden draw
                                  asks first and makes it public.
      boot-every-surface          the operator bundle carries every screen: each
                                  operator page opened with a full page load
                                  loads once, fetches the operator bundle and
                                  never the viewer one, and logs no error. It
                                  starts on an empty server: the public page
                                  crosses to /admin for the new tournament form
                                  (two loads), where a Public URL, a venue
                                  name, a contact, the names choice, a colour,
                                  a logo and a sponsor are filled under
                                  Optional. Create tournament is pressed twice
                                  in quick succession, and after it the
                                  organiser finds each one once on Edit details, a
                                  new competition starts with the names
                                  choice, and a spectator's phone shows the
                                  venue, the contact and the colour
      boot-every-surface.public   the same for the viewer bundle on a
                                  spectator's phone: the home, schedule,
                                  results, glossary, both displays, the
                                  overlay, a competition's tabs, the watchlist
                                  and, on a self-run tournament, the public
                                  score sheet; never the operator bundle
      stale-build-reload          a tab loaded before an upgrade names a build
                                  directory the server no longer has: it
                                  reloads exactly once, on the public and the
                                  operator page, and a page that stays stale
                                  is left alone with no reload loop
      operator-stored-copy        the tablet's stored copy in the real
                                  IndexedDB: a reload with the reads refused
                                  opens the dashboard from the copy with its
                                  time, and when the link returns the event
                                  stream resumes from the copy's place
      operator-stored-copy-screens
                                  every operator screen opened with the reads
                                  refused: each opens from the copy and says
                                  "as of" its time (the calendar too, from
                                  the last one the tablet read, look only)
      draw-swap                   two competitors swapping places before the
                                  start: picked on Pools in swap mode, checked,
                                  swapped anyway into a shared pool while an
                                  open phone follows; the Draw review card's
                                  suggested swap undoing it; a hidden knockout
                                  draw swapped on the Bracket.
      clumsy-double-tap           the double-tap helper itself on a page of its
                                  own, no server: a first tap that makes no
                                  click fails at once with the helper's
                                  sentence
      concurrent-taps             two tablets on one running match: the court
                                  console scores it while the Scores page
                                  corrects its mistakes, and the result holds
                                  every tap of both
      public-names.public         names hidden on the public pages (a phone,
                                  no sign-in): numbers and dojos only, a
                                  competitor's reveal link showing that name
                                  alone, a competition link every name, and a
                                  self-run tournament showing every name
      two-tabs                    two tabs of one browser share one outbox and
                                  only the tab holding the lease sends: a
                                  court call is one announce POST and one
                                  called PUT; both tabs show the mark, and the
                                  start clears it. Each tab may withdraw the
                                  announcement, since any open console does
      called-match                a match called to court, on every screen: two
                                  tablets, the TV boards (a pool, and a team
                                  match that fills one), the lobby, and a
                                  phone's home and Schedule pages. A double tap
                                  calls once; the call outlives a reload and a
                                  server restart; another console undoes it; a
                                  call made offline; a start, and Finish + Start
                                  Next offline, end it. The file's server keeps
                                  its data in a folder the spec makes, so the
                                  spec can stop it and start the same program
                                  on the same port over the same folder
      console-shortcuts           the court console's N, P, C and R on a desktop
                                  context (a mouse and keys, not the project's
                                  iPad): the highlight walks the queue, C calls
                                  once, R starts, and asks first when a match
                                  runs; the score never changes. Quiet while a
                                  button is selected, a question is open or a
                                  reason is typed, and C and R do nothing on a
                                  tablet that only watches
      update-notice               the organiser's notice of a newer release, and
                                  the warning that the running one was withdrawn,
                                  on the tablet and on a phone: found by role and
                                  name, reached with Tab with the focus in full
                                  view, sized for a thumb, closed with Enter;
                                  after a reload only the warning is back. The
                                  journey answers /api/update itself, since a
                                  build without a release version never asks
    output/                 screenshots, audit.json and traces (below);
                            gitignored

Each fixture module owns the selectors for one surface, so a UI change
usually breaks one fixture file. Not only one: `fixtures/shared-court.mjs`
reads the create wizard page itself (`/admin/create-competition`, its "Add
competition" heading, `#create-start-time`) beside `fixtures/wizard.mjs`, and
a spec holds raw locators for what it checks once. The wizard is the surface
most likely to move; look in both files when it does.

## Projects and devices

Two projects, both Chromium:

- `operator`: an iPad Air in landscape (1180x820) with touch. Its page is
  checked to match `(pointer: coarse)`, so the tap-target rules apply as on
  the device. If it does not, `fixtures/pointer.mjs` turns on CDP touch
  emulation and the test carries a `coarse-pointer` annotation saying so.
  Every journey runs here unless its file is named `*.public.spec.mjs`.
- `public`: a phone in portrait (390x844), for journeys about a public surface
  alone (`*.public.spec.mjs`): `spectator.public`, `league.public`,
  `public-names.public`, `self-run-public.public`, `draw-visibility.public` and
  `public-calendar.public`.
  Each seeds from a second context opened with `OPERATOR_DEVICE`. Other public
  checks stay on the
  `operator` project, through a second context.

240 s is the default test timeout; some journeys raise it for a long test with
`test.setTimeout`. `expect` waits 15 s (`EXPECT_TIMEOUT_MS` in
`fixtures/devices.mjs`, which the fixtures use for their own waits), an action
such as a tap waits 15 s (`actionTimeout`) and a navigation 30 s
(`navigationTimeout`). `retries` is 1 and `forbidOnly` is on, so a stray
`test.only` fails the run. A journey that fails and then passes on its retry is
reported as flaky (the list reporter prints a `flaky` line after the run), not
as passed: read it, since a journey that is flaky every run has a real timing
fault. A journey that fails both tries fails the run. Chromium runs with `--no-sandbox` only when the
process is root, which it refuses to sandbox; anywhere else the sandbox stays
on (the same rule as `scripts/screenshots/run.mjs`).

An operator journey that needs a second device opens another context with one
of the two devices from `fixtures/devices.mjs`: `PUBLIC_DEVICE` for a public
surface on the side (the viewer showing a result the operator just entered),
`OPERATOR_DEVICE` for a second operator (the head table, or the console of
another court).

## One server per spec file

`fixtures/test.mjs` starts one `mobile-app` per spec file, on a free port and
a throwaway data folder, through `scripts/screenshots/lib/server.mjs`, and
stops it by PID. Spec files run in parallel across workers: a third of the
machine's available CPUs (`os.availableParallelism()`), and at least one, so 3
on a 10-core machine. At half the cores, Playwright's default, one or two
journeys a run missed a screen change inside their timeouts while every core
was busy. Each worker has
its own browser and its own server. Pass `E2E_ARGS='--workers=N'` to set the
count, or `--workers=1` on a slow or loaded machine. A worker
runs its files one after another (all of them with `--workers=1`), and each
file starts with a fresh server, never the previous file's tournament. A
worker stops a file's server when it starts the next file's server, or when
the worker ends. Tests in one file share its server, so a spec file that seeds
once and then walks several tests declares
`test.describe.configure({ mode: 'serial' })`. A `beforeAll` hook asks for it
with `serverForFile(testInfo.file)`. Journeys navigate by path
(`page.goto('/admin')`); the host is the file's server. A spec file that
needs its server started with extra arguments or environment declares them with
`serverOptionsFor(fileURLToPath(import.meta.url), () => ({ args, env }))` from
`fixtures/test.mjs`, as `organiser-locked.spec.mjs` does for `--lock-password`
and its hash in `TOURNAMENT_PASSWORD_HASH`.

When a test fails, Playwright discards its worker. In a serial file the rest of
that file is skipped, because the later tests depend on what the earlier ones
seeded. A file that is not serial (`knockout-mixed-team.spec.mjs`, and the bead
guards at the end of `knockout-mixed-individual.spec.mjs`) goes on in a fresh
worker, with a fresh server and an empty data folder, so each of its tests must
seed or sign in again itself (`enterTournament` creates the tournament when the
server has none).

`knockout-mixed-kachinuki.spec.mjs` is serial but cannot let a guard skip the
rest. Its four regression guards (bc-crpn, bc-emsl, bc-kheb, bc-sync) need the
final's live console, so they run as steps inside the final's tests, wrapped in
`guarded()`. A guard that fails is not thrown. It is recorded as a
`guard-failure` annotation on the test and as an audit row, the console is put
back, and the final's own checks still run; the played-out test then fails at
its end naming every guard that failed.

## Seeding goes through the interface

Every journey builds its tournament the way an operator does: the new
tournament form, the real sign-in form, the create wizard, the roster paste box, Generate
draw and Start. The HTTP API is not a seeding path here, and neither are
hand-written files in the data folder. This is a standing rule, and it couples
every journey to the wizard's copy: the setup steps are part of what
a journey exercises, and a shortcut would skip the part most likely to break.
`scripts/screenshots` seeds over the API for a different reason (a capture is
about one screen, not the path to it) and its `api.mjs`, `seed.mjs` and the
`authAdmin` sign-in shortcut are not used here.

The new tournament form is on the operator page. On a server with no
tournament the public page crosses to `/admin` with a full page load. A field
filled before that load is lost. So `waitForCreateForm` (which
`createTournament` and `enterTournament` call) waits for the address to read
`/admin` and for the name field to show before anything is typed. Its optional
sections start closed, and every section of Edit details starts open:
`openSection(page, id)` opens one only when its header says `aria-expanded` is
not `true`, so a tap never closes an open one.

Scoring goes through the score editors too. `scripts/screenshots/lib/editor.mjs`
owns the editor selectors, which `fixtures/scoring.mjs` re-exports beside the
ippon helpers. Start and Finish are `fixtures/scoring.mjs`'s own, not that
library's, which clicks and can return without having acted. `startMatch` taps
the overlay editor's Start match, fails when the button never appears, and
returns once the button has left. A journey taps Finish, on the inline editor as
well as the overlay, and `finishMatch` (the team sheet's `finishTeam` is the
same function, given the sheet as its root) returns only once the write
landed. It
fails at once when the server does not answer the completing write within the
expect timeout, answers it with an error status, or answers `applied: false`
(the refusal a disarmed Finish follows). It then waits for the editor to let
the match go, and fails if the editor shows its not-saved banner or a new
error alert.

## The clumsy operator

The review journeys play a distracted court operator: eyes on the shiaijo,
thumb on an iPad, often interrupted. `fixtures/clumsy.mjs` performs the
variants as real input:

| Helper | Variant |
|---|---|
| `tapNeighbour(locator, direction)` | taps the control next to the intended one, found by layout, and returns which it hit |
| `doubleTap(locator)` | two taps inside the app's bounce window less 100 ms; throws when the machine was too slow to land them that close, so a caller may assert on the outcome unconditionally |
| `retapWhileSaving(locator)` | a second tap while the button reads "Saving…" (writes are held briefly so the state is observable, and every write the taps caused is waited for before it returns, so a duplicate one is on the page when the caller reads it); throws when "Saving…" is never seen |
| `interrupt(page, kind, { awayMs, during })` | `reload`, `back` (then forward, only if Back moved), `hidden` (tab to background and back), `offline` (network down and back); `awayMs` (600 by default) is the time away and `during(page)` runs while the operator is away, for every kind but `reload`, which reloads at once and uses neither |
| `hastyConfirm(page)` | answers the open confirm dialog with its most prominent button and returns its label |
| `hastyShiaijoConfirm(page)` | the same for the shiaijo page's own confirms (Send back to queue, Move court) |
| `loudestButton(scope)` | the ranking both confirm helpers use, for any other panel |

Each returns what happened, and a journey records that as an audit row. Where
the docs or an operator ruling say what must happen (a double tap on an ippon
button lands one mark, an interruption leaves the operator on the same court),
the journey also asserts it, so a regression fails the suite; the rest is
judged by a person from the screenshots.

A helper asserts nothing about the app, but it throws when it could not perform
its variant: `tapNeighbour` finds no neighbour, `doubleTap` lands its taps too
far apart, `retapWhileSaving` never sees "Saving…", and the confirm helpers find
no dialog.

`hidden` needs a note: headless Chromium never changes page visibility on its
own, so the helper overrides `document.hidden` and `document.visibilityState`
and dispatches a real `visibilitychange` for each edge, which is what the app's
listeners read.

## Holding a save in flight

On localhost the answer to a write comes back within milliseconds of the write
going out, so a tap made "while the last one is out" never lands in that window
by itself. Every scoring tap on a running match is an event the app puts in its
outbox at once and sends to `POST .../matches/<id>/score-events`, the taps of
one tick as one batch (`{ session, events }`); there is no autosave window to
wait out. `fixtures/held-write.mjs` (`holdScoreWrites(page)`) intercepts those
batches: `holdNext()` holds the next one, its `sent` promise resolves once that
batch is out, and `release()` lets it through after the journey has made the
next tap, as a slow uplink would. The outbox sends a match's entries strictly in
order, so the next tap's batch goes only once the held one is answered.
`bodies` lists every batch the page sent, and `events` every event those
batches carried, in send order, flat (each with its `kind`, `side`, `letter`,
`target`, `pos` and the rest).

`answeredBeforeNextWrite(held)` waits for the held batch's response, then for
the batch that follows it (each up to `safetyMs`), and throws if no follow-up
batch was ever sent or if it was sent before the response reached the page, so
a journey cannot pass without exercising the race. A hold nobody releases is let
go after a safety timeout (`safetyMs`, 10 s by default); `stop()` only cleans up
(release, unroute, remove the listener) and is called in a `finally`, and
`assertNoSafetyRelease()` throws when the safety timeout had to fire, so a
journey calls it after its body succeeded, outside the `finally`, where a throw
would hide the body's own assertion error. Its errors name a "held tap batch".

The bc-ltap step of `knockout-mixed-individual.spec.mjs` (a mark taken off and
tapped back on the individual editor), the bc-evts step of `engi.spec.mjs` (a
flag taken back on the engi editor) and case c of `concurrent-taps.spec.mjs`
are written around this fixture.

A Start, a Finish, a correction and Record bout are not taps: they are the
match's score PUT (`/matches/<id>/score`). To wait for one of those writes, or
for a tap batch, without holding it, use `fixtures/scoring.mjs`:
`nextMatchWrite(page)` before the action that causes the PUT, and
`nextTapWrite(page)` (the same, for `{ method: 'POST', tail: 'score-events' }`)
before a tap; then `writeLanded(answered)`. `writtenMatchId(res)` reads the
match id an answer was for.

## The pace of a tap

The app ignores a pointer tap that lands within 400 ms of the layer it opened (a
confirm, the sign-in dialog) or of the tap that armed a two-tap commit (Finish,
End match), and a second ippon or foul tap on the same SIDE of a bout inside
that window, whichever button it lands on (`web-mobile/js/tap_guard.jsx`; a
tap on the other side counts at once). Playwright's second tap is always
inside it, so `fixtures/pace.mjs` holds the dwell (the screenshot harness's
`TAP_DWELL_MS`, 500 ms) and every helper that taps into a fresh layer, confirms an arm
or strikes for a side waits it out. Into a fresh layer: `login`,
`hastyConfirm`, `hastyShiaijoConfirm`, `lineupsNameSlot`. Onto an armed button,
through `armTwoTap` (tap, wait for the armed state, out the dwell): `armFinish`
(so `finishMatch` and `finishTeam`), `endMatch`, `saveEngiResult`. Per side of
a bout, through `tapOnSide`, which keeps the time of the last tap on each side:
`awardIppon` and `ipponOnRow` (the strike `boutIppon` makes on the team sheet
and `awardBoutIppon` on the kachinuki sheet, which both wait for the score on
screen and the `settled` helper, which polls until the outbox is empty:
`window.API.unsentWrites().total === 0`). In a fighter name list, through `tapNameOption`, which keeps the
time of the last option tap: a pick stamps the team sheet's bout list, which
ignores every click inside it for that window, so `pickFromNameBox` and any
option tapped by hand go through it. A journey that taps such a thing by hand
does the same. `doubleTap` is the one
helper that deliberately does not: it is the bounce, and the app is meant to
ignore the second tap. `pace.mjs` reads the
app's window from `web-mobile/js/tap_guard.jsx` (`TAP_BOUNCE_MS`) rather than
copying it, and fails to load if the dwell is not longer than it.

## Waiting for the app

A journey waits for what it is about to read, and never for a guessed time.
In order of preference: a state (`expect(...).toHave...`, `expect.poll`); the
server's answer to a write (`nextMatchWrite(page)` before the tap that causes
it, `writeLanded(answered)` after: the outbox count is process-wide (it is the
whole outbox, not one match), so it cannot say that one match's edit was saved); and, when the
outcome is the thing under audit and no single state names it, one of two
settle helpers in `fixtures/pace.mjs`:

- `rendered(page)` waits two animation frames, for the read after a tap whose
  effect varies by design and is local to the page (the control next to the
  intended one, a double tap).
- `untilStable(read)` polls `read()` until two reads 400 ms apart agree and
  returns that value, for a screen that refetches after the action (a reload,
  Back and Forward, a write's echo) and ends in a state the journey records
  rather than expects. A read taken after a tap can agree with itself on the
  state from BEFORE the tap, so a probe passes `from` (the settled read taken
  before the tap): the helper then waits up to 3 s for the read to leave it,
  and settles on it only if nothing ever changed. Where the end state IS known,
  wait for that instead (`expect.poll(...)`); where the tap causes one match
  write, wait for its answer (`nextMatchWrite` waits for the match's score PUT,
  which is Start match, Finish and a correction; `nextTapWrite` for a tap's
  batch).

Three fixture helpers in `fixtures/scoring.mjs` replace reading the old sync pill:

- `settled(page)` waits until this device's outbox is empty (polled until
  `window.API.unsentWrites().total === 0`), meaning all queued writes have landed.
- `held(page, { count } = {})` waits for the held-writes notice in the admin
  topbar (`topbar-held`) or the public page chrome (`public-held`) once visible.
- `running(page, root)` waits until the score editor is visible and holds a
  running bout (no PRE-MATCH or CORRECTION head pill).

`page.waitForTimeout` stays for four reasons, each marked `Deliberate:` or
named for what it is: the dwell of a tap's pace (above); the time away of an
`interrupt` (`awayMs`) and the operator's own delay a journey names ("3 s
later", "300 ms after Finish"); and a NEGATIVE, where the journey asserts that
nothing happens (no second bout appended by a bounced tap, no start after a
decision, a taken-back mark staying taken back after a late echo). An absence
has no state to wait for, so the time is the evidence, and a single read
straight after the action would pass whatever came later. A wait for something
expected to ARRIVE polls for it instead, with `expect.poll` or the league-individual
journey's `deskWhen`: both end as soon as it shows and use their whole window
only when nothing comes.

## The console policy

`fixtures/test.mjs` listens to every page of every browser context a test
opens: the default page, and every context a spec opens itself with
`browser.newContext` (in the test or in a `beforeAll` hook; the `browser`
fixture is wrapped so none is missed). When the test ends:

- a console **error** or an uncaught page error FAILS the test, unless it
  matches `CONSOLE_ALLOWLIST` in that file;
- a console **warning** never fails: it is added to the spec's audit as a row
  with `journey: "console"` when the spec keeps one, and printed as a
  `CONSOLE {json}` line otherwise, and is listed on the test as a
  `console-warning` annotation.

Everything a test's pages logged is attached to it as `console.json`, but only
when there is something to attach. A failing test keeps it in its trace. Each
entry carries the page it came from and whether the device was offline at the
time. For a failed request it also carries the status and body of the `/api`
answer.

What a `beforeAll` hook's pages log, or what the previous test's pages still had
open, is checked with the first test of the file and marked "before this test (a
beforeAll hook or the previous test's open pages)". What an `afterAll` hook's
pages log is reported under its own file when the next file's server starts or
the worker stops, and an error there fails the run.

The allowlist holds only noise a journey's scenario makes; each entry's
`reason` in `fixtures/test.mjs` says why, and many name the journeys. The widest
are:

- requests the browser could not send while a journey has the device offline;
- the app's own "Failed to fetch court matches" log from the court console while
  the device is offline;
- the 409s of a start (a `/score` write whose body carries `status: "running"`)
  or a reopen the app sends through the server's gate and shows refused (the
  court busy, a competitor fighting elsewhere or barred by a withdrawal, or the
  knockout match it feeds being fought). Any other write refused that way is an
  error;
- the 409 refusing an organiser's participant edit to the same name and dojo as
  another competitor (organiser-roster journey). The same name in another dojo
  is accepted;
- the 404 of a court call's withdrawal that finds the announcement already gone,
  since every console that showed the call withdraws it (called-match,
  two-tabs). The app reads it as done.

A browser "Failed to load resource" line is paired with the `/api` answer it is
about one to one, in arrival order per URL. Only when the page was closed while
the refusal's body was being read is the refusal code unreadable, and the entry
then stands on the answer's status, URL and request alone; the `CONSOLE` line
and a `console-allowed-unread` annotation say "allowed: page closed before the
refusal's code could be read". A body that is missing for any other reason (the
read timed out, or failed on a page still open, as a reload does) is not
allowed: the test fails.
Each entry matches as narrowly as it can (the message, the URL, the refusal
code, offline only) and says why in one line. An error that looks like the
app's own fault does not go on it: the test stays red until a person decides.

## Output

Each journey has a folder, `output/<journey>/`, named by the journey passed to
`journeyShots` (it may be a subfolder, `knockout-mixed-individual/J1`). Its
per-step screenshots land there, numbered in the order they were taken, beside its `audit.json` (the
audit rows, also printed to the run log as `AUDIT {json}` lines), and are
replaced on the next run. Playwright's own traces and failure screenshots land
in `output/test-results/`. All of it is gitignored. There are no pixel
comparisons: a screenshot is for a person to look at.

A tie-breaker flow names its evidence by the flow, so a reviewer finds the
same four court console moments in every journey: `<flow>-console-up-next`,
`<flow>-console-running`, `<flow>-console-before-finish` and
`<flow>-console-after` on the shiaijo route, then `<flow>-desk-banner` and
`<flow>-desk-table` on admin Pools and `<flow>-public-awards` on a spectator's
phone (`tie-at-1st`, `tie-at-3rd`, `cycle-dh-<n>`, `ippon-shobu`,
`both-barred`, `pool-tiebreak`, `engi-tie-at-1st` and others).
`playTiebreakOnCourt` (fixtures/league.mjs) takes the four console shots for a
tie-breaker scored with an ippon.

Traces are kept for a failing test only (`retain-on-failure`). Open one with

    npx playwright show-trace output/test-results/<test folder>/trace.zip

from this directory. The trace's Attachments tab holds the test's
`console.json` (see [The console policy](#the-console-policy)); the list reporter
does not write it to a file of its own, and a passing test keeps no trace, so
its console errors are only in the run log as `CONSOLE {json}` lines. A failing
test also carries the server's output as `server.log`, when a server is running
for its file.

Every run empties its whole results folder (`output/test-results/`, or
`E2E_RESULTS_DIR` when set) when it starts, so pointing `E2E_RESULTS_DIR` at a
folder that holds anything else deletes that content. A journey empties its own
folder when it calls `journeyShots`, which is once per spec file or once per
test (see below).

Two runs at the same time in one checkout would delete each other's traces
mid-test, and two runs without `E2E_RESULTS_DIR` share every `output/<journey>/`,
so give the second one its own folder:
`E2E_RESULTS_DIR=output/test-results-2 make e2e ...`. With `E2E_RESULTS_DIR` set,
the journey folders live inside it, as `<E2E_RESULTS_DIR>/journeys/<journey>/`,
so neither run empties the other's. A relative `E2E_RESULTS_DIR` is relative to
this directory.

## When a journey finds a bug

A functional defect found by a journey is filed as a bead, and that step
becomes

    test.fixme('<bead-id>: <one line>', ...)

so the suite stays green while the defect is open. The PR that fixes the bug
removes the `fixme`, and the step then guards the fix.

A step that records today's behaviour first and asserts the fixed behaviour
after it puts the fixme inside the test body, between the two:

    test.fixme(true, '<bead-id or finding id>: <one line>');

The test stops there, so the lines after it run only on the fixed app. The
league journeys name their defects by the finding ids of the league review
(F1, F2b, N1, ...) until a finding is filed as a bead.

## Adding a journey

1. Name the file `journeys/<name>.spec.mjs`. A journey about a public surface
   alone is `journeys/<name>.public.spec.mjs` and runs on the phone project.
2. Import `test` and `expect` from `../fixtures/test.mjs`, never from
   `@playwright/test`: only that `test` starts the file's server and applies
   the console policy and the coarse-pointer check.
3. Seed through the interface with the fixtures (`createTournament`, `login`,
   `createCompetition`, `pasteRoster`, `generateDraw`, `startCompetition`).
4. Take screenshots and keep an audit: `const shot = journeyShots('<journey>')`
   (it empties the folder) either in `beforeAll`, for a file whose tests share
   one folder, or inside a test, for a file that gives each test a folder of its
   own (`knockout-mixed-individual` and `knockout-mixed-team` do);
   `const audit = auditLog('<journey>')` at describe level with `audit.flush()`
   in `afterAll`, so a journey that fails part way still leaves its rows. `record` from the audit prints each row as an
   `AUDIT` line.
5. When tests share the seeded server, declare
   `test.describe.configure({ mode: 'serial' })`.
6. A defect the journey finds becomes a `test.fixme('<bead-id>: ...')` step
   (see below).

`smoke.spec.mjs` is the smallest complete example. `engi.spec.mjs` is the one
journey on an engi (kata pairs) competition: it seeds four pairs through the
wizard's "Engi (kata competition)" box (`engi: true` in `createCompetition`,
which also picks "Two competitors (pairs)" unless `engiSolo` is true) and the
roster paste box (`Name 1 - Name 2, Dojo`), scores a match in flags on the
court console and checks the result on a spectator's phone, guards the engi
editor's tap-back race, and plays an engi league whose tie at 1st the console
decides in flags.
