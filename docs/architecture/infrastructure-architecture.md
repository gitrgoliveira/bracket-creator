# Infrastructure architecture

How bracket-creator is built, packaged, deployed, and persisted. The whole product is a
**single self-contained Go binary** (web assets embedded) that runs behind a TLS proxy, with tournament state on a plain disk. You can deploy it from a laptop to a free-tier cloud VM.

> Related: [Software architecture](software-architecture.md) · [Network architecture](network-architecture.md)

## 1. Build & packaging pipeline

### Building the binary

```mermaid
flowchart TB
    subgraph src["Source"]
        jsx["web-mobile/js/<br/>*.jsx"]
        web["web/<br/>Excel form"]
        go["cmd/ · internal/<br/>Go packages"]
    end
    subgraph build["make go/build"]
        vendor["vendor-frontend<br/>Preact from unpkg<br/>sha256-checked<br/>→ vendor/"]
        esbuild["esbuild<br/>two bundles, vendor.js,<br/>app.css, fonts<br/>→ dist/"]
        gen["go generate<br/>glossary +<br/>version info"]
        embed["go:embed<br/>served files of<br/>web/ · web-mobile/"]
        gobuild["go build"]
    end
    bin["bin/bracket-creator"]

    vendor --> embed
    vendor ~~~ gen
    jsx --> esbuild --> embed
    web --> embed
    embed --> gobuild
    gen --> gobuild
    go --> gobuild
    gobuild --> bin
```

- `make go/build` runs one front end target, `make frontend/build`, before `go build`. The target
  has three steps:
    - **vendor-frontend** downloads Preact and preact-router at pinned versions from unpkg and
      checks each file against a pinned sha256. It skips the download when the staged files
      already match. On a mismatch it deletes the downloads and fails the build, so a changed
      upstream file can never be embedded.
    - **go generate** writes the glossary data the frontend reads and the version, commit, and
      build-date files the `version` command reports.
    - **esbuild**, at a pinned version, bundles the public pages into `bundle_viewer.js` and the
      pages under `/admin` into `bundle_operator.js`. The same step writes `vendor.js` (the four
      Preact files in order), `app.css` (the stylesheets, minified), a copy of the fonts, and the
      page's icon and default logo (`favicon.jpeg`, `logo.jpeg`), all into `web-mobile/dist/`,
      which it empties first.
- `dist/` and `vendor/` are build outputs, gitignored except their `keep` placeholders and the
  self-hosted fonts under `vendor/fonts/`, which are tracked.
- `go:embed` then bakes only the served files into the binary (the JSX sources and dev tooling
  stay out). **One artifact, no runtime asset directory**: the binary serves everything from its
  embedded file system.

### Publishing images and releases

Container images are built on every push to `main` and on every release tag:

```mermaid
flowchart TB
    main["Push to main<br/>→ :main"] --> dimg["Docker build<br/>amd64 + arm64"]
    tag["Push tag vX.Y.Z<br/>→ :vX.Y.Z<br/>+ floating tags"] --> dimg
    dimg --> i1["bracket-creator<br/>scratch · serve"]
    dimg --> i2["bracket-creator-mobile<br/>scratch · mobile-app"]
    dimg --> i3["bracket-creator-mobile-pdf<br/>Debian slim<br/>+ LibreOffice"]
```

The same release tag also runs GoReleaser and the jobs that follow it:

```mermaid
flowchart TB
    tag["Push tag v*"] --> gr["GoReleaser"]
    subgraph rel["GitHub release"]
        arch["Archives<br/>tar.gz · zip on Windows"]
        pkg["Linux packages<br/>deb · rpm · apk"]
    end
    gr --> rel
    pkg --> smoke["Smoke test<br/>Linux packages"]
    gr --> brew["Bump Homebrew<br/>formula"]
    gr --> inst["Release packages<br/>Windows installer<br/>macOS disk image"]
    inst --> rel
    inst --> cask["Bump Homebrew<br/>cask"]
    brew --> tap["gitrgoliveira/<br/>homebrew-tap"]
    cask --> tap
    arch ~~~ pkg
```

CI publishes **three images** to GHCR, each built for amd64 and arm64:

| Image | Base | Runs | Size |
|---|---|---|---|
| `bracket-creator` | `scratch` | `serve` (the Excel form web server) | about 20 MB |
| `bracket-creator-mobile` | `scratch` | `mobile-app` (the lean default for the tournament app) | about 20 MB |
| `bracket-creator-mobile-pdf` | Debian slim + LibreOffice | `mobile-app`, with `print` PDF export | about 500 MB larger |

- Only the opt-in `-mobile-pdf` image can export PDFs; the lean images have no print support.
  Every image runs as a non-root user (uid 65534) and binds `0.0.0.0` inside the container.
- **Image tags.** A push to `main` publishes `:main`. A release tag `vX.Y.Z` publishes `:vX.Y.Z`,
  and moves the floating tags `:vX.Y`, `:vX` and `:latest` only when it is the newest stable
  release in that line (a prerelease moves none of them).
- **Releases.** The same tag runs GoReleaser, which builds the front end with
  `make frontend/build`, the same target a local build uses, and adds shell completions and
  man pages. It publishes archives for Linux and Windows (zip on Windows) and deb, rpm, and apk
  packages. macOS has no archive: its release is the app's disk image, built on a Mac, which
  Homebrew's cask downloads and installs. The cask is the only Mac install route the user guide
  offers, because the app is not notarised.
- Three jobs follow the release:
    - **Smoke test Linux packages** installs the amd64 deb, rpm, and apk and runs the binary.
    - **Release packages** builds the Windows installer and the macOS disk image, uploads both,
      and then points the Homebrew cask in the `gitrgoliveira/homebrew-tap` repository at the
      new disk image.
    - **Bump Homebrew formula** points the formula in the `gitrgoliveira/homebrew-tap`
      repository at the new tag's source archive (the formula builds from source).
- **Homebrew follows the newest stable release only.** A prerelease, or a patch to an older line,
  changes neither the formula nor the cask. Homebrew installs whatever version the tap names, so
  an older one would replace a newer app.

## 2. Runtime composition (container + proxy + disk)

```mermaid
flowchart TB
    subgraph hostbox["Host (VM or any Docker host)"]
        subgraph caddyc["caddy:2-alpine"]
            caddy["Caddy<br/>:80 / :443 · auto-HTTPS"]
        end
        subgraph appc["app container (uid 65534, non-root)"]
            app["bracket-creator-mobile-pdf:latest<br/>mobile-app :8080"]
        end
        vol[("./tournament-data → /tournament-data<br/>(host volume, owned by 65534)")]
        cvol[("caddy_data / caddy_config<br/>(certs)")]
    end
    inet["Internet :443/:80"] --> caddy
    caddy -->|reverse proxy| app
    app --> vol
    caddy --> cvol
```

- The Compose file (`deploy/docker/docker-compose.yaml`) runs `ghcr.io/gitrgoliveira/bracket-creator-mobile-pdf:latest` by default. Change its `image:` line to `bracket-creator-mobile` for the lean image without PDF export.
- App runs as **non-root (uid 65534)**. The data volume must be owned by that uid, or the app refuses to start. At startup it tries a write in the data folder, the transaction log (`.wal/`), every competition folder, its match history and its score event logs (`events/`). When present, it also tries the `branding/`, `sponsors/`, `backups/` and `.restore/` folders. It names every one it cannot write to. App port 8080 is `expose`d to the proxy only, never published to the host.
- `restart: unless-stopped` (compose) / auto-restart (cloud) brings the app back after reboots.

## 3. Deployment options

```mermaid
flowchart TB
    subgraph get["Get the binary"]
        brew["Homebrew tap"]
        pkgs["deb · rpm · apk"]
        arch["Release archives"]
        src["make go/build"]
    end
    get --> bare["Bare binary<br/>mobile-app<br/>+ your TLS proxy"]

    subgraph imgs["GHCR images"]
        lean["bracket-creator-<br/>mobile (lean)"]
        pdf["bracket-creator-<br/>mobile-pdf"]
    end
    pdf --> compose["Compose<br/>deploy/docker/"]
    lean --> gcp["GCP<br/>deploy/gcp/"]
    pdf --> oracle["Oracle<br/>deploy/oracle/"]
    brew ~~~ pkgs
    arch ~~~ src
    bare ~~~ imgs
```

| Target | What it is | Best for |
|---|---|---|
| **Bare binary** | run the binary, bring your own TLS proxy | local / dev / custom hosts |
| **Docker Compose** (`deploy/docker/`) | `app` + `caddy` services, host volume for data | self-managed VMs / on-prem |
| **GCP Always Free** (`deploy/gcp/`) | Terraform; `e2-micro` + firewall + persistent disk + Caddy auto-HTTPS | club / regional events (~≤50–300 viewers) |
| **Oracle Always Free** (`deploy/oracle/`) | Terraform; Ampere A1 (arm64, 12 GB RAM), 10 TB/month egress | large events (1000+ viewers) |

- **Getting the binary.** There are four ways to get it:
    - install it from the Homebrew tap (`gitrgoliveira/tap`): the formula builds from source, and
      the cask installs the macOS app;
    - install it from the deb, rpm, or apk package;
    - install it from a release archive;
    - build it with `make go/build`.
- **Bare binary binding.** `mobile-app` listens on `localhost:8080` by default, which suits a
  TLS proxy on the same host. A proxy on another host, or devices on the venue LAN reaching the
  app directly, need `--bind 0.0.0.0` (or `BIND_ADDRESS`).
- **Which image each target runs.** Compose and Oracle default to `bracket-creator-mobile-pdf:latest`
  (Oracle's 12 GB of RAM leaves room for LibreOffice). GCP defaults to the lean
  `bracket-creator-mobile:latest`, which matters on a 1 GB `e2-micro`. The Terraform modules take
  the image as `image_ref`, and the Compose file names it on its `image:` line. Oracle's Ampere
  instance is arm64, which the multi-arch images cover.

### Cloud topology (GCP Always-Free example)

```mermaid
flowchart TB
    dns["DNS A record<br/>→ instance IP"] --> fw
    subgraph gcpproj["GCP project (free regions: us-west1, us-central1, us-east1)"]
        fw["Firewall<br/>80, 443 open to all<br/>22: operator_cidrs, or all"]
        subgraph vm["e2-micro (shared vCPU, 1 GB RAM)"]
            caddy["Caddy :443 + :80<br/>Let's Encrypt, HTTP → HTTPS"]
            app["bracket-creator-mobile<br/>:8080"]
        end
        pd[("30 GB boot disk<br/>OS + Docker + image<br/>/opt/tournament-data")]
    end
    fw --> caddy --> app --> pd
```

The firewall opens 80 and 443 to everyone, because viewers come from anywhere and Let's Encrypt's
HTTP challenge needs port 80. SSH (22) is limited to `operator_cidrs` when you set it, and open to
all otherwise. Caddy answers on port 80 for the certificate challenge and redirects every other
request to HTTPS.

Terraform sets up the host in this order:

1. It provisions the instance, network, and firewall.
2. It installs Docker.
3. It prepares the data dir.
4. It writes the app + Caddy config.
5. It starts the app.

Reachable over HTTPS within minutes
of `terraform apply`. `terraform destroy` removes everything (run it after the event).

### Venue connectivity: a four-court event

The cloud and host setup is only half the picture. On the venue floor, every operator console,
display screen, and spectator phone is a **browser** reaching that one app over the network.
A typical four-court (shiai-jo A–D) layout:

```mermaid
flowchart TB
    subgraph floor["Venue floor (4 courts)"]
        cA["Court A<br/>operator console<br/>+ display"]
        cB["Court B<br/>operator console<br/>+ display"]
        cC["Court C<br/>operator console<br/>+ display"]
        cD["Court D<br/>operator console<br/>+ display"]
        spec["Spectator phones<br/>public viewer"]
    end

    net["Venue network<br/>router + Wi-Fi AP(s)<br/>wire operators<br/>where possible,<br/>dedicated AP<br/>for operators"]

    cA & cB & cC & cD --> net
    spec --> net
    cA ~~~ cC
    cB ~~~ cD

    net --> where{"Where does<br/>the app run?"}
    where -->|cloud| up["Internet uplink"] --> cloud["Caddy + app<br/>(cloud VM)"]
    where -->|on-prem| local["Local host on the LAN<br/>no internet needed<br/>runs mobile-app"]
```

| Device | What it runs | Notes |
|---|---|---|
| Operator console (1 per court) | admin scoring SPA | tablet/desktop surface; authenticates with the admin password; scores its own shiai-jo. One tablet runs each shiai-jo at a time (a console opened on another device watches only until its operator taps **Take control**), and its finishes and decisions have the last word on that shiai-jo's results (refer to [Order of writes](network-architecture.md#order-of-writes)) |
| Display screen (1 per court, optional) | public display / scoreboard view | a browser at a display URL; read-only, no auth. **Preferred: drive it from the operator console's own machine** via an HDMI cable to a TV or monitor, so the board survives a Wi-Fi outage (refer to [Keep the court scoreboard alive on the same machine](#keep-the-court-scoreboard-alive-on-the-same-machine-hdmi)). A standalone smart-TV browser or separate mini-PC also works but loses that offline path |
| Spectator phones | public viewer (mobile-first) | can be on cellular; they don't need venue Wi-Fi when the app is cloud-hosted |

**Per-client load.** Every console, display, and phone holds **one SSE stream** plus its REST
calls. A four-court event is roughly 4 operators + 4 displays + N spectators of concurrent SSE
clients, comfortably within `SSE_MAX_CLIENTS`. Every real-time update still fans out to all of them
(refer to [Capacity & scaling](#5-capacity-scaling)).

**Two venue patterns:**

- **Cloud-hosted** (the cloud-hosted topology): venue devices reach the cloud app over the venue's internet
  uplink; spectators can use cellular and skip venue Wi-Fi entirely. Needs a working uplink for
  the operators and displays.
- **On-prem / local**: run the single `mobile-app` binary on a laptop or mini-PC **on the venue
  LAN**. Operators and displays hit it locally, so **scoring keeps working with no internet at
  all**. Put a local TLS proxy in front for secure-context features, or serve plain HTTP on the LAN.

**The network is the real fix.** Client resilience (offline write queue, SSE resync, silence
watchdog) keeps the app usable across blips. For a smooth event:

- **Wire the operator consoles** where you can.
- Put operators on a **dedicated AP** separate from spectator guest Wi-Fi.
- Prefer the **on-prem** pattern when the venue's internet is unreliable.
- **Drive each court's display from the operator's own machine over HDMI** so the scoreboard keeps moving even when the network does not (next section).

### Keep the court scoreboard alive on the same machine (HDMI)

Each court's display screen can be rendered two ways, and the choice decides whether the
scoreboard freezes during a Wi-Fi outage:

- **Same machine as the operator console (recommended).** Connect a TV or monitor to the
  operator's laptop or mini-PC with an **HDMI cable** and extend the desktop. Then open the
  court's display URL in a second browser window on that same machine. The operator console and the display board are then two tabs in the same browser on the same computer. The display takes no control of the shiai-jo, so it never stops the console from scoring. They share a private same-origin channel, so every score the operator records reaches the board **directly, on the machine, with no network hop**. If the venue Wi-Fi drops mid-match, that court's
  scoreboard keeps updating from the operator's entries for as long as the
  [court console](../user-guide/court-operators/scoring-a-match.md) that runs the shiai-jo stays
  open on that machine, even between scores. The board shows a small amber dot while it is running on this local feed (refer to
  [the scoreboard status dot](../user-guide/spectators/following.md#scoreboards-and-court-displays)). The board turns red within about 25 seconds if that court console closes or stops running that shiai-jo.
- **Separate device (a smart-TV browser, or the display on its own mini-PC).** Simpler cabling. The board only ever updates over the network, so a Wi-Fi outage freezes it until the link returns (the board then shows a red dot).

```mermaid
flowchart TB
    subgraph machine["One court machine<br/>(operator's laptop / mini-PC)"]
        op["Operator console tab<br/>(admin scoring)"]
        disp["Display board tab<br/>(scoreboard / bracket)"]
        op -. "same-origin channel<br/>(no network)" .-> disp
    end
    disp == HDMI cable ==> tv["Court TV / monitor"]
    op -->|"writes, queued + synced<br/>when the link returns"| net["Venue network /<br/>app server"]
```

This local hub needs no internet, no secure context, and no extra software. It works in every topology (cloud-hosted, on-prem, or bare-IP HTTP). It **complements** the network fixes in [Venue connectivity](#venue-connectivity-a-four-court-event) rather than replacing them. The operator's scoring taps and writes are still held in the browser's outbox and synced to the server once the link returns. The authoritative record therefore stays correct. It is per machine
and per court. Reloading the **display** tab during an outage is fine. It cold-starts from the operator tab's snapshot over the same channel, as long as an operator tab is still open on that
machine to answer (it only stays blank if none is). Reloading the **operator** tab during an
outage behaves as any page load does: it loads the court's matches from the server, so it shows
them again once the link returns. The results it was holding stay saved on the device and are
sent then, unless the browser's storage was full and they were held in that page alone.

## 4. Persistence model

```mermaid
flowchart TB
    app["mobile-app"] -->|durable write| files
    subgraph files["tournament-data/"]
        direction TB
        t["tournament.md<br/>(YAML front matter)"]
        wal[".wal/<br/>committed, not yet applied<br/>transactions, replayed on startup"]
        media["branding/ · sponsors/<br/>(uploaded images)"]
        bk["backups/<br/>&lt;stamp&gt;-scheduled.zip"]
        subgraph comp["competitions/&lt;id&gt;/"]
            direction TB
            cfg["config.md<br/>participants.csv<br/>seeds.csv"]
            draw["pools.csv<br/>pool-matches.csv<br/>bracket.json"]
            more["competitor-status.yaml<br/>lineups.yaml<br/>team-members.yaml"]
            logs["events/ · history/<br/>one .jsonl per match"]
        end
    end
    t ~~~ media
    wal ~~~ bk
    media ~~~ comp
    bk ~~~ comp
    cfg ~~~ draw
    more ~~~ logs
```

The diagram shows the main files; [On disk layout](data-model.md#4-on-disk-layout) in the data
model lists every file and what its columns mean.

- **Files, not a database.** State is human-readable Markdown + CSV on disk. Each match keeps an
  append-only log of its scoring taps and its writes (JSON lines) beside its audit history. Every write made
  inside a transaction is made durable through a write-ahead log replayed on startup. The disk survives reboots and stop/start.
- **Backups.** The app takes a daily copy of the whole tournament into `tournament-data/backups/` when the data changed. It takes another at a normal shutdown if anything changed since the newest daily copy. The admin console also downloads a backup on demand. Those copies sit on the same disk, so keep a downloaded archive or a disk snapshot off the VM as well. A plain copy of `tournament-data/` taken while the server runs can catch a multi-file write half done, so stop the server first. Refer to [Backup and restore](../user-guide/organisers/backup-and-restore.md).
- **Who runs each shiai-jo is on disk too.** `court-control.json` at the root of `tournament-data/` records which tablet runs each shiai-jo. So a server restart changes nothing for the court consoles, with one exception. A shiai-jo given back in the 10 seconds before the restart is free after it. Those 10 seconds are the grace a reloading tablet has to claim it back, and they are kept in memory only. The file is not part of any backup, and replacing the whole tournament clears it (refer to [The court-control.json file](data-model.md#the-court-controljson-file)).
- **Disk sizing is not about data volume.** Tournament state is tiny (KB–MB). The cloud disks
  (30 GB on GCP, 50 GB on Oracle) are the free-tier **boot-disk** allowances (they hold the OS,
  Docker, and the app image, with `tournament-data/` alongside). The module uses the free
  cap rather than provisioning a separate data disk.

## 5. Capacity & scaling

Real-time updates fan out to every viewer, so **egress is the limit**, not CPU/RAM.

```mermaid
flowchart TB
    a["Up to ~50 viewers"] --> g1["GCP free tier<br/>comfortable"]
    b["~100–300 viewers"] --> g2["GCP free tier<br/>watch egress (1 GB/month)"]
    c["1000+ viewers"] --> o["Oracle free tier<br/>10 TB/month egress"]
```

Set a **billing budget alert** (for example, $1) on cloud deployments so you're warned if usage ever
exceeds the free allowance. `SSE_MAX_CLIENTS` bounds fan-out cost (default 5000; ~4–10 KB
resident per client).

Most of the egress is the answers each viewer fetches after a real-time event, not the event
itself. In a measured tournament of two 12-competitor round robins, one point is a 612-byte event.
The competition refetch it causes is 25.7 KB as sent and 2.1 KB gzipped, and the competitions-list
refetch is 50.9 KB and 3.5 KB. With 1,000 viewers fetching both after one point, that is 76.6 MB as
sent and 5.5 MB gzipped, against 0.6 MB for the events themselves. Answers are gzipped for any
browser that accepts it, which cuts a refetch to about 8% of its size. The embedded page files are
not compressed, so a first load is unchanged. Compressing a 317 KB list takes under 1 ms of CPU on an Apple M1 Pro,
once for all the viewers that ask for it at the same moment. A page also fetches once per burst of
events rather than once per event, and not at all for an event its last answer already holds. Five
points scored in quick succession cost each viewer one competition fetch instead of five, so 1,000
viewers download 2.1 MB gzipped instead of 10.3 MB (25.7 MB instead of 128.3 MB as sent). Refer to
[Scale limit](network-architecture.md#7-scale-limit-egress) for the tables.

## 6. Configuration (environment variables)

```mermaid
flowchart LR
    net["Network<br/>PORT · BIND_ADDRESS"] --> app["mobile-app<br/>startup"]
    data["Data<br/>TOURNAMENT_DATA_DIR"] --> app
    auth["Auth<br/>LOCK_PASSWORD<br/>TOURNAMENT_PASSWORD_HASH"] --> app
    lim["Limits and features<br/>SSE_MAX_CLIENTS<br/>TRUSTED_PROXIES<br/>NO_UPDATE_CHECK<br/>ENABLE_TOURNAMENT_SCHEDULE"] --> app
```

Each variable has a command-line flag where the table lists one; a flag given on the command
line wins over its variable. The update check is the exception: the flag or the variable alone
switches it off.

| Variable | Flag | Default | Purpose |
|---|---|---|---|
| `TOURNAMENT_DATA_DIR` | `-f/--folder` | `.` | where state is stored; `make run-mobile` passes `./tournament-data`, and the container images and Compose file use `/tournament-data` inside the container |
| `PORT` | `-p/--port` | 8080 | listen port |
| `BIND_ADDRESS` | `-b/--bind` | localhost | listen address |
| `LOCK_PASSWORD` | `--lock-password` | false | enable locked (bcrypt) auth; disables reset endpoint |
| `TOURNAMENT_PASSWORD_HASH` | (none) | (none) | bcrypt hash for locked mode (root-owned, never in the image) |
| `SSE_MAX_CLIENTS` | (none) | 5000 | SSE subscriber cap |
| `TRUSTED_PROXIES` | (none) | (none: no proxy trusted) | IP addresses and CIDR ranges of the proxies allowed to name a visitor's address (`X-Forwarded-For`, `X-Real-IP`) for the per-address rate limit; the Compose files set it to Caddy's fixed address on their network, `172.30.42.2` |
| `NO_UPDATE_CHECK` | `--no-update-check` | false | never ask GitHub whether a newer release exists (refer to [The one outside call](network-architecture.md#the-one-outside-call)) |
| `UPDATE_CHECK_URL` | (none) | GitHub's releases API | for development only: where the update check reads releases, accepted only on this computer (refer to [Try the update notice](../dev-guide/contributing.md#try-the-update-notice)) |
| `ENABLE_TOURNAMENT_SCHEDULE` | (none) | off | feature flag for the schedule UI |

Generate the bcrypt hash with `bracket-creator hash-password`. In cloud deployments the secrets
are written to a protected, root-owned file on the instance, never baked into the container image.

## 7. Operational properties

- **Stateless app, stateful disk**: the container can be recreated freely. Only the data volume
  matters. Auto-restart + a persistent disk = self-healing after reboots.
- **Zero-dependency runtime**: no DB, no cache, no message broker. Only the binary, a TLS proxy,
  and a disk. The daily update check needs the internet, and nothing depends on its answer.
- **Graceful shutdown** (30 s): lets in-flight writes finish and SSE streams close cleanly before
  a container restart. It then takes the closing backup copy if the data changed since the newest
  daily copy.
- **Teardown is one command** (`terraform destroy`), so no stray paid resources linger.
