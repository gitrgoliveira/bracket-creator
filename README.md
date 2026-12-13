<!-- BEGIN __DO_NOT_INCLUDE__ -->
<p align="center"><img src="https://github.com/gitrgoliveira/bracket-creator/blob/main/logo/bracket-creator.v2.jpeg?raw=true" alt="bracket-creator logo" height="120" /></p>
<!-- END __DO_NOT_INCLUDE__ -->
<h1 align="center">bracket-creator</h1>

<p align="center"><b>Your tournament, live on every screen</b></p>

<p align="center">Score each bout at the court on a laptop or tablet. The court display and every phone in the hall show the score as it is entered. Made for kendo and naginata tournaments; <a href="https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/organisers/engi/">engi</a>, in pairs or solo, also suits kendo kata, jodo and iaido.</p>

<p align="center">
  <a href="https://gitrgoliveira.github.io/bracket-creator/">
    <img src="docs/screenshots/hero.png" alt="One live bout on three screens at once: scored on the court console, shown on the court display, and followed on a phone" width="100%">
  </a>
</p>

<p align="center"><b>Free and open source.</b> Read the <a href="https://gitrgoliveira.github.io/bracket-creator/">documentation</a> to run your first tournament.</p>

<p align="center">
  <a href="https://github.com/gitrgoliveira/bracket-creator/releases" rel="nofollow"><img alt="GitHub release (latest SemVer including pre-releases)" src="https://img.shields.io/github/v/release/gitrgoliveira/bracket-creator?include_prereleases"></a>
  <a href="https://github.com/gitrgoliveira/bracket-creator/blob/main/LICENSE" rel="nofollow"><img alt="License MPL 2.0" src="https://img.shields.io/badge/license-MPL%202.0-blue.svg"></a>
  <a href="https://codecov.io/gh/gitrgoliveira/bracket-creator" rel="nofollow"><img alt="codecov" src="https://codecov.io/gh/gitrgoliveira/bracket-creator/branch/main/graph/badge.svg?token=CLP6KW4QLK"></a>
  <a href="https://github.com/gitrgoliveira/bracket-creator/actions/workflows/codeql.yaml" rel="nofollow"><img alt="codeql" src="https://github.com/gitrgoliveira/bracket-creator/actions/workflows/codeql.yaml/badge.svg"></a>
</p>

## Install

**Install it and double-click it.** The Windows installer, the Homebrew cask on macOS and the Linux packages add Bracket Creator to the Start menu, Applications or the application menu. Opened that way, it shows a folder page in the browser where you pick or make the tournament's folder, and an icon in the tray or menu bar. The [Download page](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/install/download/) walks through each computer, including the questions Windows and macOS ask the first time.

Docker runs it on every platform with no folder page, which suits a server. Pre-compiled binaries, other methods, and upgrade notes are covered in the [install guide](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/install/install/).

<details>
  <summary><b>Windows, macOS and Linux</b> (recommended)</summary>

* **Windows:** download [`bracket-creator_windows_x86_64_setup.exe`](https://github.com/gitrgoliveira/bracket-creator/releases/latest/download/bracket-creator_windows_x86_64_setup.exe) and run it. It is not code-signed, so choose **More info**, then **Run anyway** if Windows asks. Then open **Bracket Creator** from the Start menu.
* **macOS:** with [Homebrew](https://brew.sh) installed, run `brew tap gitrgoliveira/tap`, `brew trust gitrgoliveira/tap` and `brew install --cask bracket-creator`, then open **Bracket Creator** from Applications. It opens with no warning. The app is offered only through Homebrew, because Apple has not checked it, so a copy downloaded in a browser would show a warning; the [Download page](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/install/download/#why-only-homebrew) explains why.
* **Linux:** install the `.deb`, `.rpm` or `.apk` from the [latest release](https://github.com/gitrgoliveira/bracket-creator/releases/latest), then open **Bracket Creator** from the application menu.

</details>

<details>
  <summary><b>Docker</b></summary>

Tournament state lives in the mounted `tournament-data` folder. On Linux, make that folder writable by the container's non-root user before the first run: `mkdir -p tournament-data && sudo chown 65534 tournament-data`. (Docker Desktop on macOS/Windows handles this automatically.)

Pull and run the tournament app image:

```bash
mkdir -p tournament-data
docker run -p 8080:8080 -v "$PWD/tournament-data:/tournament-data" \
  ghcr.io/gitrgoliveira/bracket-creator-mobile:latest
```

Then open [http://localhost:8080](http://localhost:8080).

Three image variants are published: `bracket-creator-mobile` (tournament app), `bracket-creator-mobile-pdf` (tournament app plus LibreOffice for PDF export), and `bracket-creator` (the legacy Excel-generator web UI). Refer to the [hosting guide](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/install/hosting/) for deployment details.

</details>

<details>
  <summary><b>Homebrew</b></summary>

```bash
brew tap gitrgoliveira/tap
brew trust gitrgoliveira/tap
brew install bracket-creator
```

`brew trust` marks the tap as trusted, which Homebrew requires before installing from a third-party tap. Update later with `brew upgrade bracket-creator`. The formula (in the [gitrgoliveira/homebrew-tap](https://github.com/gitrgoliveira/homebrew-tap) repository) builds from source, so it needs a C toolchain (the Xcode Command Line Tools on macOS or `build-essential` on Linux) and network access for Go module downloads.

On macOS, `brew install --cask bracket-creator` installs the Mac app instead, with its menu-bar icon, and it opens with no warning. Quit it from its menu-bar icon before `brew upgrade --cask bracket-creator`.

The single binary bundles every subcommand, including `bracket-creator serve` (Legacy Web UI) and `bracket-creator mobile-app` (tournament app). On macOS, the formula's build has no menu-bar icon: `bracket-creator` alone opens the folder page, and Ctrl+C stops it, as does **Stop Bracket Creator** at the bottom of the folder page. On Linux the icon shows when the desktop has a tray, and its **Quit Bracket Creator** stops the app.

</details>

## Run it

Open Bracket Creator on the laptop at the desk. The browser shows **Open a tournament**: choose **A new tournament**, or a recent one. Then select **Court address** on the organiser page, and scan its QR code with the court tablets, the court displays and the phones in the hall. The operating system may ask whether to allow incoming connections: allow them.

The Docker image starts the tournament app by itself, already open to the hall network. From a terminal, the same app runs on a folder you name:

```bash
bracket-creator mobile-app --folder ./tournament-data --bind 0.0.0.0
```

Open [http://localhost:8080](http://localhost:8080) on that laptop, and `http://<laptop address>:8080` on the other devices, for example `http://192.168.1.10:8080`. `--bind 0.0.0.0` is what lets those devices reach the app; without it only the laptop can. Refer to [Operating modes](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/organisers/operating-modes/) for what opening the app to the hall network means for the admin password.

What the tournament app does:

* **Admin console** (password-protected): competitions, participants, seeding, draws, scheduling, and scoring.
* **Court console**: one laptop or tablet per court scores that court's bouts (points, fouls, encho and decisions) and starts its next match.
* **Public viewer and court displays**: real-time schedule, standings, and brackets for spectators, plus big-screen court displays and a transparent overlay for streaming.
* **Formats**: Knockout, Pools + Knockout, and League, for individuals and teams (including kachinuki), plus naginata and [engi](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/organisers/engi/) kata competitions (pairs or solo) for any art.
* **Excel export**: download a blank template before the draw, and the results as a workbook once a result is recorded.
* **Backup and restore**: download a backup of the tournament or one competition, restore it with a preview first, and undo a restore. The server also keeps a daily copy in its data folder when the data changed.

Start with these guides on the documentation site:

* [Your first tournament](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/start-here/first-tournament/)
* [Choosing your setup](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/start-here/choosing-your-setup/)
* [Run a tournament on the day](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/organisers/run-tournament/)
* [Backup and restore](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/organisers/backup-and-restore/)
* [Host the tournament app](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/install/hosting/)
* [launch command reference](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/commands/launch/)
* [mobile-app command reference](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/commands/mobile-app/)

The kendo tournament guidelines this application is based on are in [running_a_kendo_tournament.md](running_a_kendo_tournament.md). Naginata specifics are covered in the [Naginata competitions guide](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/organisers/naginata/), and kata competitions in the [Engi guide](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/organisers/engi/).

## Other ways to work

The app also prepares a day run on paper or from a shared sheet, and the command line serves scripts.

**Paper only.** Set the tournament up in the app, print it with [Export PDFs and the Excel downloads](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/organisers/run-tournament/#export-and-print), and run the day with pens. The [sample printouts](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/organisers/sample-printouts/) show what is printed. Refer to [If you print your brackets instead](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/start-here/first-tournament/#if-you-print-your-brackets-instead).

**A shared Google Sheet.** Upload a competition's Excel workbook from the app to Google Drive and fill results in from any device, so every shiai-jo works from the same document. Refer to [Keep courts in sync](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/start-here/first-tournament/#keep-courts-in-sync).

**Automation.** For scripts and developers, the command line generates the same Excel workbooks from a CSV of participants, and renders them as PDFs. Refer to [create-pools](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/commands/create-pools/), [create-knockout](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/commands/create-knockout/) and [print](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/commands/print/).

`bracket-creator serve` starts the [Legacy Web UI](https://gitrgoliveira.github.io/bracket-creator/latest/user-guide/organisers/web-ui/), an older browser form for the same Excel generators, kept for compatibility.

## Contribute to this repository

This project adheres to the Contributor Covenant [code of conduct](https://github.com/gitrgoliveira/bracket-creator/blob/main/.github/CODE_OF_CONDUCT.md). By participating, you are expected to uphold this code. We appreciate your contribution. Please refer to our [contributing](https://github.com/gitrgoliveira/bracket-creator/blob/main/.github/CONTRIBUTING.md) guidelines for further information.

## License

Copyright © 2023–2026 Ricardo Oliveira &lt;oliveira.rg [at] gmail.com&gt;

This is an independent project created and maintained by Ricardo Oliveira in a
personal capacity: in his own time and on his own equipment. It is not
affiliated with, endorsed by, or owned by any employer, and Ricardo Oliveira is
the sole copyright holder.

This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain
one at <https://mozilla.org/MPL/2.0/>. The full license text is in
[LICENSE](LICENSE).
