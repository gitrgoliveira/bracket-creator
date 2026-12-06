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

## Backups

The app keeps its daily backup copies in the `backups/` folder of the data directory, on the server's own disk. Download a backup from the admin console to keep a copy off the server, before the event and after each round. Refer to [Backup and restore](../organisers/backup-and-restore.md).

## What still needs printing

A fully digital setup still leaves one job on paper: organisers print competitor tags and numbers before the event. Everything else (pools, scoring, scoreboards, and result pages) runs on screen. Refer to [Digitisation level](../start-here/choosing-your-setup.md#digitisation-level) for how this mode compares to the offline and partially connected setups.

Set the tournament's **Public URL** on **Edit details** to the domain name the deployment serves, such as `https://kendo.example.org`, before you print tags or posters. Codes printed with a domain name keep working for as long as the name points at the server, even if the server's IP address changes. The print screens offer **Test with your phone**: scan its code from mobile data, the way attendees will reach the server. Refer to [Printed QR codes and the network](../organisers/run-tournament.md#printed-qr-codes-and-the-network).

--8<-- "qr-address-warning.md"
