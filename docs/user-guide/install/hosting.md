# Host the tournament app

The `mobile-app` command serves plain **HTTP**. To run a fully digital event (on-screen scoreboards and competitor result pages reachable over the internet) you put it behind a reverse proxy that terminates HTTPS. The ready-made deployments under [`deploy/`](https://github.com/gitrgoliveira/bracket-creator/tree/main/deploy) all use [Caddy](https://caddyserver.com/) for automatic Let's Encrypt certificates, so HTTPS works with no manual certificate steps.

You need:

- A **domain name** with an A record pointing at the host's public IP.
- Ports **80 and 443** open (port 80 is required for the ACME HTTP-01 challenge that issues the certificate).

## Choose a deployment

Each option links to its full guide on **GitHub**, where the Compose and Terraform files sit alongside the instructions.

| Option | Platform | Scale | Use when |
|---|---|---|---|
| [Docker baseline](https://github.com/gitrgoliveira/bracket-creator/tree/main/deploy/docker) | Any Linux host with Docker | Depends on the host | You already have a server or VM and want the provider-agnostic Compose + Caddy stack. |
| [GCP free tier](https://github.com/gitrgoliveira/bracket-creator/tree/main/deploy/gcp) | GCP Always-Free e2-micro (1 GB RAM, x86-64), Terraform-deployed | Club-sized events; 1 GB/month egress cap | You want a free cloud VM. Watch the egress cap: a busy day with a few hundred connected viewers can exceed it. |
| [Oracle free tier](https://github.com/gitrgoliveira/bracket-creator/tree/main/deploy/oracle) | Oracle Always-Free Ampere A1 (2 OCPU / 12 GB, Arm64), Terraform-deployed | Large events; 10 TB/month egress | You need the free-forever tier that matches the app's large-event SSE target. |

The Docker baseline is the reusable core. The GCP and Oracle Terraform modules render the same Compose file and Caddyfile onto a cloud VM using cloud-init. Each guide includes the full prerequisites and a one-command Terraform (or Compose) flow.

!!! note "PDF export needs the PDF-enabled image"
    The lean default image cannot generate PDFs (competitor tags, name sheets, trees). It ships without LibreOffice to stay small. If your operators export PDFs, run the `ghcr.io/gitrgoliveira/bracket-creator-mobile-pdf:latest` image variant instead. Excel export works on every image. The [sample printouts](../organisers/sample-printouts.md) show what the PDF export prints.

## Security

Any deployment reachable over the internet should run in locked mode rather than the default file mode. Locked mode reads a bcrypt hash from an environment variable and turns the password-reset endpoint off. In file mode, that endpoint answers only the machine running the server. Refer to [Admin authentication](../organisers/operating-modes.md#admin-authentication-mode) for the setup steps.

Behind a reverse proxy or load balancer, set `TRUSTED_PROXIES` to the address range it connects from, so the per-visitor request limit sees each visitor's own address. The ready-made deployments already set it to their Compose network's fixed subnet. If you put your own proxy or load balancer in front, refer to [Behind a proxy or load balancer](../commands/mobile-app.md#behind-a-proxy-or-load-balancer).

## Time zone

The public home page shows what is on each shiai-jo now and next. It judges "now", today's date and the 30-minute edge from the clock of the machine that runs the app, in that machine's time zone, and compares it with the planned start times you typed in the venue's time. Set the zone of the app's host to the venue's zone, or the home page keeps the wrong matches: a server on UTC at a venue in Tokyo thinks the morning matches are still hours away.

Set the `TZ` environment variable to the venue's zone, for example `TZ=Europe/London` in `app.env` or under `environment:` in the Compose file. Use the zone's name, not an offset such as `UTC+1`.

The app carries its own copy of the time zone database, so `TZ` works in both images with nothing to mount. A zone name the database does not know is not an error: the app quietly uses UTC, so check the spelling. A phone or tablet still shows times in its own zone, so set those devices to the venue's zone too. Refer to [Projected start times](../spectators/following.md#projected-start-times).

## Caching and compression

The app prepares its own pages for a slow venue link, and a reverse proxy only needs to pass them through:

- Every script, stylesheet, font and the page icon is served from a folder named after the build, `/dist/<build id>/`. These files never change within a build, so a phone keeps them for a year and a later visit asks the server for nothing but the page itself.
- The page is never cached, so a visitor always gets the file names of the build the server is running. After an upgrade, a tab that was open before it reloads itself once and picks up the new build.
- Scripts and stylesheets are compressed once when first asked for and kept in memory, so a first visit downloads a few compressed files rather than dozens.
- The public pages load only the public code. The operator's code downloads only on the admin pages.

Do not strip or rewrite the `Cache-Control`, `ETag`, `Content-Encoding` and `Vary` headers in your proxy, and do not add your own cache for `/dist/` that ignores them. The Caddy setup in the ready-made deployments needs nothing extra.

## Building from source

`make go/build` builds the front end first, with `make frontend/build`, and then the binary. The front end build needs Node.js, because it runs a pinned esbuild through `npx`. It also downloads the four Preact files once, and again only when the saved copies do not match their checksums. A packager without `npx` stages esbuild first and passes it in: `make frontend/build ESBUILD=/path/to/esbuild`. The binary holds the whole front end, so rebuild it after any change to the web files.

## Update check

The server asks GitHub once a day whether a newer release exists, and tells the organiser on the admin pages. It needs outgoing HTTPS to `api.github.com`. Where that is blocked, the check fails quietly and the app works as usual. The lean images carry their own certificate roots, so there is nothing to mount.

To stop the app contacting GitHub, set `NO_UPDATE_CHECK=true`:

- **Docker baseline:** set it in `app.env`, then run `docker compose up -d`.
- **GCP and Oracle:** set `no_update_check = true` in `terraform.tfvars` before the first `terraform apply`. Terraform writes it into `app.env` when it creates the instance, and Terraform does not change a running instance afterwards. On one that is already running, also set `NO_UPDATE_CHECK=true` in `/opt/app/app.env` (change the line if it is there, add it if not), then run `sudo docker compose up -d` in `/opt/app`.

Refer to [Check for updates](update-check.md) for what the request carries and what the organiser sees.

## Backups

The app keeps its daily backup copies in the `backups/` folder of the data directory, on the server's own disk. Download a backup from the admin console to keep a copy off the server, before the event and after each round. Refer to [Backup and restore](../organisers/backup-and-restore.md).

## What still needs printing

A fully digital setup still leaves one job on paper: organisers print competitor tags and numbers before the event. Everything else (pools, scoring, scoreboards, and result pages) runs on screen. Refer to [Digitisation level](../start-here/choosing-your-setup.md#digitisation-level) for how this mode compares to the offline and partially connected setups.

Prefer a domain name with no port number for the tournament's **Public URL**, such as `https://kendo.example.org`. You can type it while you create the tournament, or later on **Edit details**. The app treats an address with a port, such as `https://kendo.example.org:8443`, as one that only works on the local network and warns about it on **Edit details** and on the screens you print from. Codes printed with a domain name keep working for as long as the name points at the server, even if the server's IP address changes. Refer to [Printed QR codes and the network](../organisers/run-tournament.md#printed-qr-codes-and-the-network).

--8<-- "qr-address-warning.md"
