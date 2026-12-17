# Agent Guide: Bracket Creator

High-signal instructions for AI agents working in this repository.

## Governance

Before implementing features or making architectural decisions, read the project constitution:
**`.specify/memory/constitution.md`**: defines the core principles (YAGNI, DRY, TDD, DDD, evidence-based decisions, bracket integrity, and live-tournament constraints) that all changes must comply with.

## Domain rules

Detailed domain rulings (match results and marks, match writes and the offline queue, teams and lineups, eligibility, the store, workbooks, the draw) live in `.claude/rules/`, one file per area; each file's `paths` header lists the code it governs. Read the matching file before changing code in that area: nothing loads it for you outside Claude Code. The structure is in `docs/architecture/`, which nothing loads either: read `software-architecture.md` before changing package boundaries, the write path or the front end's structure, `network-architecture.md` before changing live updates, the outbox or sign-in, and `infrastructure-architecture.md` before changing builds, packaging or deployment.

## Core Technical Context
- **Domain Logic:** Primarily in `internal/helper/`. A new `internal/domain/` package is being introduced to decouple logic from Excel formatting; use it for new pure-domain models but check `helper` for existing Excel-linked logic.
- **Excel Generation:** Uses `excelize/v2`. The workbook is constructed from scratch in `internal/excel/template.go`. Coordinates and formulas are hardcoded in `internal/helper/` (e.g., `tree.go`, `excel.go`). Layout/page-break constants live in `internal/helper/constants.go`.
- **Binary Trees:** Brackets are recursive binary trees (`Node` struct in `helper/tree.go`).
- **Paging:** `helper.MaxPlayersPerTree = 16`. Brackets larger than 16 are subdivided into multiple sheets (pages) unless `--single-tree` is used.
- **Embedding:** Both `web/*` and `web-mobile/*` are embedded via `//go:embed` in `main.go`. Rebuild with `make go/build` after modifying any web assets.
- **League tie rule** (of the podium places, only 3rd can be shared; lots only when the bouts cannot separate the tie): read `.claude/rules/draw-and-seeding.md` before changing it.
- **Court limit:** `--courts` is rejected if greater than 16 (`helper.MaxCourts`), the most any one competition can legally be allocated.
- **Docs publishing:** `.github/workflows/doc.yaml` publishes versioned docs with mike through `docs/publish_docs.py` (main as `dev`, each release from v2.5 as its `X.Y` folder, the newest as `latest`). Never run `docs/publish_docs.py --push` from a checkout whose origin is GitHub: it publishes the live site. Rehearse in a scratch clone whose origin is a local bare repository.
- **Excel Layout:** Standardized on an **8-column per court** structure. Column A (Red Name) and Column G (White Name/Rank) are set to 30 units wide. Columns B–F and H are 5 units wide.
- **Pool Spacing:** There is exactly one blank row of space between the end of one pool's ranking summary and the start of the next pool's header.
- **API Documentation:** The OpenAPI specification for the web API is located in `specs/openapi.yaml` and is fully synchronized with the backend implementation.
- **Mobile App (`mobile-app` command):** A real-time tournament management server serving a Preact/JSX UI from `web-mobile/`. State is file-backed: `tournament-data/tournament.md` (YAML) and `tournament-data/competitions/<id>/config.md` + `participants.csv`. Backend in `internal/mobileapp/` (Gin handlers) and `internal/state/` (store). Real-time updates via SSE. Admin actions require `X-Tournament-Password` header. Run with `make run-mobile`.
- **Real-Time Updates:** Real-time updates via SSE. Admin actions require `X-Tournament-Password` header. Run with `make run-mobile`.
- **Launch mode (no subcommand):** `bracket-creator` alone, what a double-click, the Start menu, the macOS app and the Linux application menu start (`cmd/launch.go`). It serves a folder page on the first free port of 8080-8099 on the hall network, opens the browser and shows a tray icon; the organiser picks or makes the tournament folder there, and `cmd/app_instance.go` opens it with the same pieces `mobile-app` uses. Every decision lives in `internal/launcher/` (tested, 85% floor); `internal/launcher/desktop/` is the thin, intentionally untested layer over the operating system (tray, folder window, open command). A server holds `.server.lock` in the folder it serves, so a second server or the CLI `backup`/`restore` on the same folder is refused. Each tournament carries an id (`tournament.md`); the page sends it as `X-Tournament-Id`, and a request naming another tournament gets 409 `other_tournament`. Packaging: `packaging/windows` (Inno Setup installer), `packaging/macos` (`make package/macos`, cgo on for the menu-bar icon), `packaging/linux` (the `.desktop` entry). goreleaser builds no macOS binaries (the DMG's app is the macOS release, and the Homebrew cask `packaging/homebrew/bracket-creator.rb` installs it), and the Homebrew formula sets `CGO_ENABLED=0` itself, so its build has no menu-bar icon.
- **Admin Auth Modes:** Two startup-selected modes (`internal/mobileapp/auth_source.go`). **File mode** (default) stores the password plaintext in `tournament.md`; `POST /api/tournament/reset` resets it without the old password, for loopback callers only (403 `reset_local_only` otherwise). **Locked mode** (`--lock-password` + `TOURNAMENT_PASSWORD_HASH` env var) compares the header against a bcrypt hash and disables the reset API (`POST /api/tournament/reset` returns 404; the SPA `/reset` page still loads but shows an operator-disabled message). The public `GET /api/auth-config` reports the active mode so the SPA can hide reset UI when locked. Generate hashes with `bracket-creator hash-password`.
- **Pool Scoring Rules:**
    - **Individual:** 1. Fights Won, 2. Fights Lost, 3. Hikiwake, 4. Points Scored, 5. Points Lost.
    - **Team:** 1. Team W, 2. Team L, 3. Team T, 4. Individual Winners (IV), 5. Individual Losses (IL), 6. Individual Ties (IT), 7. Points Won (PW), 8. Points Lost (PL).
- **Team Match Winning Criteria:**
    1. Highest number of individual winners.
    2. Highest number of points scored.
    3. If tied: draw in pools, play-off in elimination matches.
- **Team Elimination Labels:** In team elimination match summaries, "V" is labeled as **"IV"** (Individual Victories) and "P" as **"PW"** (Points Won).
- **Match Colors:** On tree/knockout brackets, the player on the top is Red (Aka) and the bottom is White (Shiro).
- **Tie-marking Rule:** A match is a tie (hikiwake) when **'X'** (or 'x') is entered in the "vs" column, or when both sides' totals are equal and at least one score cell is filled (`internal/helper/excel.go`). The "vs" column is unlocked on all sheets.
- **Automated Pool Ranking:** Pool standings are calculated using weighted composite formulas in Excel/Google Sheets. The "Rank" column in the Results table is the source of truth for the "Ranking" section, which uses reactive `INDEX/MATCH` lookups. Operators can manually override rankings by typing over the formula in the "Rank" column.

## Developer Workflow
- **Standard Verification:** `make go/test` (runs lint + security + tests).
- **Visual Verification:** `make examples` is **critical**. It generates `.xlsx` files from mock data. Inspect these to verify bracket layout, page breaks, and formula links.
- **Race Detection:** Use `make go/test-race` for concurrency-heavy changes (though most logic is currently sequential).
- **Run Web UI:** `make run` (starts on `localhost:8080`). Use `PORT=8081 make run` to override.
- **Launch mode:** `make go/build`, then `./bin/bracket-creator` with no command (folder page, tray, browser). Locked mode is not offered there; use `mobile-app --lock-password`.

## Common Pitfalls
- **Seed name matching:** Seed names are title-cased (`cases.Title`, `NoLower`) and then resolved by participant id, else by exact (name, dojo), via `domain.RosterIndex.LookupSeed`. Accents and non-initial capitals must still match.
- **Team Matches:** `team-matches=0` is the default for individual tournaments.
- **Shiaijo (Courts):** `--courts` defaults to 2. It controls both pool distribution and tree labeling.
- **The docs walk-through is pinned to the draw:** `docs/assets/javascripts/pool-draw-animation.js` replays the pool descent in JS and carries its example rosters' drawn pools as a fixture in the same file, which `TestPoolDrawDocWalkthroughMatchesTheDraw` re-runs through the real distributor. Change the draw and that test goes red pointing at a docs file; update the fixture and re-check the JS in a browser.
- **Dojo Conflicts:** The `Dojo` field drives the draw's separation everywhere: pool distribution descends the knockout tree by recorded per-branch dojo counts so dojo-mates meet as late as possible, and knockout-only draws separate dojo-mates too (first round guaranteed where avoidable, later rounds best-effort; acceptance is sum-driven by operator ruling — a swap may pull an already-deep dojo one round earlier to push the earliest meetings later, and no per-dojo never-earlier veto is to be added there).
- **Workbook construction:** All sheets/styles are emitted by `internal/excel/template.go` and `internal/helper/excel_styles.go`. To change global appearance, edit these: there is no template binary.
- **Duplicates:** Competitor identity is (name, dojo). Two competitors sharing a name from different dojos are different people and are allowed; only same-name AND same-dojo is a duplicate. Participant CSVs are checked for duplicate rows and both CLI and Web UI return an error before generating output. Team names must be unique even across dojos, because a team name is its identity in results. A blank dojo has two floors with two distinct sentinels: `state.ErrBlankDojo` refuses every roster save (loading stays tolerant so the roster can be repaired) and `helper.ErrBlankDojoInDraw` refuses the tree-aware draw over a loaded legacy roster; they are different errors in different packages, and neither refusal is a bug to relax.

## Useful Commands
- **Lint only:** `make go/lint`
- **Security only:** `make go/security`
- **Single test:** `go test -v -run <TestName> ./internal/helper/...`
- **Generate examples:** `make examples`
- **Mobile app (local):** `make run-mobile` (default data dir `./tournament-data`, port 8080)
- **Mobile app (custom port/dir):** `PORT=8082 TOURNAMENT_DATA_DIR=/path make run-mobile`: env vars (`PORT`, `BIND_ADDRESS`, `TOURNAMENT_DATA_DIR`) are also honored when invoking the binary directly without `make`. Explicit flags (`--port`, `--bind`, `--folder`) win over the env vars.

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:7510c1e2 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work if the PR is merged
```

### Rules

- Use `bd` for ALL task tracking: do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge: do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/architecture/dolt.md for how sync, remotes and backups work.

## Session Completion

**When ending a work session**, you MUST complete ALL steps below. Work is NOT complete until `git push` succeeds.

**MANDATORY WORKFLOW:**

1. **File issues for remaining work** - Create issues for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **PUSH TO REMOTE** - This is MANDATORY:
   ```bash
   git pull --rebase
   git push
   git status  # MUST show "up to date with origin"
   ```
5. **Clean up** - Clear stashes, prune remote branches
6. **Verify** - All changes committed AND pushed
7. **Hand off** - Provide context for next session

**CRITICAL RULES:**
- Work is NOT complete until `git push` succeeds
- NEVER stop before pushing - that leaves work stranded locally
- NEVER say "ready to push when you are" - YOU must push
- If push fails, resolve and retry until it succeeds
<!-- END BEADS INTEGRATION -->

<!-- Repo-specific, deliberately OUTSIDE the tool-managed BEADS INTEGRATION block above. -->

## Memory (overrides the beads block above)

Do NOT use `bd remember`: it is retired and the bd memory store is empty (2026-10-09). This repo's persistent memory lives in Hindsight (see CLAUDE.md, "One memory store: Hindsight"). Claude Code and Antigravity CLI reach it through the `hindsight-coding-agents` plugin: search with `hindsight_search_knowledge_pages`, save a lesson with `hindsight_ingest_document`. An agent without those tools has no Hindsight integration, so raise a lesson worth keeping with the user instead of storing it.
