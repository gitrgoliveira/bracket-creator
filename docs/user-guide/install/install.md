# Install

bracket-creator installs with the Windows installer, the macOS disk image or the Linux packages (`.deb`, `.rpm`, `.apk`). Docker suits a server with no folder page, and Homebrew, a pre-compiled binary, Go and a source build are the other routes. [Download](download.md) walks through the recommended one for each computer, including the questions Windows and macOS ask the first time.

Every route installs the same single program. Opened with no command (a double-click, the Start menu, the Mac app, the Linux application menu), it shows the folder page in the browser; refer to [launch](../commands/launch.md). Typed with a command, such as `bracket-creator mobile-app`, it runs that command.

The following sections describe each method, with [Upgrading](#upgrading) notes at the end.

## Docker

Three multi-architecture (amd64 and arm64) images are published to the GitHub Container Registry:

* `ghcr.io/gitrgoliveira/bracket-creator-mobile`: the tournament app (`mobile-app` command)
* `ghcr.io/gitrgoliveira/bracket-creator-mobile-pdf`: the tournament app plus LibreOffice, needed for PDF export
* `ghcr.io/gitrgoliveira/bracket-creator`: the legacy Excel-generator web UI (`serve` command)

Run the tournament app; tournament state is stored in the mounted folder:

```bash
mkdir -p tournament-data
docker run -p 8080:8080 -v "$PWD/tournament-data:/tournament-data" \
  ghcr.io/gitrgoliveira/bracket-creator-mobile:latest
```

The app is available at `http://localhost:8080`.

The container runs as a non-root user (UID 65534). On Linux hosts, create the folder and make it writable by that UID before the first run: `mkdir -p tournament-data && sudo chown 65534 tournament-data`. Without the `chown`, the container cannot write to the folder, and the app does not start. At startup it checks the data folder and every competition folder inside it. Each of these stops it:

- A folder it cannot write to. The message names each such folder.
- A file where one of those folders should be.
- A link inside the data folder that points out of it. A link written as an absolute path counts, wherever it points.

The message says what to do: move the file away, or put the folder itself inside the data folder in place of the link. The data folder itself may be a link. The same check applies outside Docker, for example after copying a tournament folder from another machine or a read-only backup. To move a tournament to another machine, restoring a backup archive there is the supported route: refer to [Backup and restore](../organisers/backup-and-restore.md#using-the-command-line-when-the-server-is-stopped). If the folder does not exist, Docker creates it owned by root. If you created it with `mkdir`, it is owned by your login user, which is a different UID. Docker Desktop on macOS and Windows handles the permissions automatically.

Refer to the [hosting guide](hosting.md) for production deployments, and [operating modes](../organisers/operating-modes.md) for access control.

### Docker from source

If you prefer to build the image yourself:

=== "Docker Compose"

    ```bash
    git clone https://github.com/gitrgoliveira/bracket-creator.git
    cd bracket-creator
    docker compose up -d
    ```

    Compose starts both services: the tournament app at `http://localhost:8081` and the legacy Excel-generator web UI at `http://localhost:8080`.

=== "Make"

    ```bash
    git clone https://github.com/gitrgoliveira/bracket-creator.git
    cd bracket-creator
    make docker/build
    make docker/run
    ```

## Windows installer

Each release attaches `bracket-creator_windows_x86_64_setup.exe` to the [release page](https://github.com/gitrgoliveira/bracket-creator/releases). It installs for everyone on the computer, in `C:\Program Files\Bracket Creator`, after one administrator approval. It adds:

* a **Bracket Creator** entry in the Start menu, with the logo;
* a Windows Firewall rule that lets the courts, screens and phones connect, on private and public networks. Installing again leaves one rule, and uninstalling removes it.

The installer does not add the program to the command path. To type a command, give the full path, for example `& "C:\Program Files\Bracket Creator\bracket-creator.exe" --help` in PowerShell.

The installer and the uninstaller never touch a tournament folder or the list of recent tournaments. While Bracket Creator is running, they ask you to quit it from its icon and try again. The installer is for x64 Windows; it also runs on Windows on Arm, where the arm64 [pre-compiled binary](#pre-compiled-binaries) is the native alternative.

## macOS disk image

Each release attaches `bracket-creator_<version>_darwin_universal.dmg` to the [release page](https://github.com/gitrgoliveira/bracket-creator/releases). It holds **Bracket Creator.app**, one app for Apple chips and Intel. Drag it onto Applications. It needs macOS 13 (Ventura) or later. The app shows an icon in the menu bar and none in the Dock.

The app carries a signature made by the build, not by an Apple developer account, and is not notarised. macOS therefore asks you to allow it once in System Settings; [Download](download.md#macos-the-disk-image) shows how. After each upgrade it asks again for access to the Documents folder and for incoming connections.

Homebrew's cask installs the same app, with the same menu-bar icon and the same first-open question. Homebrew's formula builds the program without the icon. Stop that copy with Ctrl+C in the terminal it was started from, or select **Stop Bracket Creator** at the bottom of the folder page or the organiser page, in a browser on this Mac.

## Homebrew

```bash
brew tap gitrgoliveira/tap
brew trust gitrgoliveira/tap
brew install bracket-creator
```

`brew trust` marks the tap as trusted, which Homebrew requires before installing from a third-party tap. Update later with `brew upgrade bracket-creator`.

On macOS, `brew install --cask bracket-creator` installs the [disk image's](#macos-disk-image) app instead, with its menu-bar icon. macOS asks to allow it once with **Open Anyway**, as for the disk image. Before `brew upgrade --cask bracket-creator`, quit it from its menu-bar icon.

The formula (in the [gitrgoliveira/homebrew-tap](https://github.com/gitrgoliveira/homebrew-tap) repository) builds from source. Building it needs a C toolchain (the Xcode Command Line Tools on macOS or `build-essential` on Linux) and network access for Go module downloads.

The single binary bundles every subcommand, including `bracket-creator serve` (Legacy Web UI) and `bracket-creator mobile-app` (tournament app). Typed with no command, `bracket-creator` opens the folder page in the browser. On macOS, the formula's build has no menu-bar icon, so stop it with Ctrl+C in its terminal, or with **Stop Bracket Creator** at the bottom of the folder page, in a browser on this Mac. On Linux the icon shows when the desktop has a tray, and its **Quit Bracket Creator** stops the app.

## Linux packages (deb, rpm, apk)

Each release attaches `.deb`, `.rpm`, and `.apk` packages for amd64/x86_64 and arm64/aarch64 to the [release page](https://github.com/gitrgoliveira/bracket-creator/releases). Download the package for your distribution and architecture, then install it with the native tool (which resolves dependencies for local files):

=== "Debian/Ubuntu"

    ```bash
    sudo apt install ./bracket-creator_*_$(dpkg --print-architecture).deb
    ```

=== "Fedora/RHEL"

    ```bash
    sudo dnf install ./bracket-creator-*.$(uname -m).rpm
    ```

=== "Alpine"

    ```bash
    apk add --allow-untrusted ./bracket-creator_*_$(apk --print-arch).apk
    ```

    The package is not signed with an Alpine key, so it needs `--allow-untrusted`.

The packages install the binary to `/usr/bin`, plus the man page and bash/zsh/fish shell completions. They also add **Bracket Creator** to the desktop's application menu, with the logo, which opens the folder page with no terminal. The Debian and Fedora packages recommend `zenity`, which the folder page's **Browse** button uses to show the folder window.

There is no hosted `apt`/`dnf`/`apk` repository, so these installs do not receive automatic upgrades; refer to [Upgrading](#upgrading).

## Pre-compiled binaries

Download the pre-compiled binaries for Linux and Windows from the [release page](https://github.com/gitrgoliveira/bracket-creator/releases) and extract them to your desired location.

```bash
OS=linux
ARCH=x86_64
TAR_FILE=bracket-creator_${OS}_${ARCH}.tar.gz
wget https://github.com/gitrgoliveira/bracket-creator/releases/latest/download/${TAR_FILE}
sudo tar xzvf ${TAR_FILE} -C /usr/local/bin bracket-creator
rm -f ${TAR_FILE}
```

## Go install

```bash
go install github.com/gitrgoliveira/bracket-creator@latest
```

`go install` compiles from source rather than downloading a prebuilt binary. It builds the full binary, including the `serve` and `mobile-app` subcommands. Its parts do not all work:

- The `serve` web UI works, because its assets are committed to the module.
- The `mobile-app` web UI renders blank, because its compiled JavaScript bundle and vendored runtime are build artifacts that are not checked in. The server says so at startup. A log line containing `front-end bundle is missing` means the binary was built without the bundle or its vendored runtime, not that the network is at fault.
- The Excel-generating CLI commands work normally.

Use Docker, Homebrew, or a release binary if you need the tournament app.

## Build from source

If you prefer to compile from source, `bracket-creator` is written in [Go](https://golang.org/).

Prerequisites:
- [Go 1.27.4+](https://golang.org/doc/install)
- [Node.js](https://nodejs.org/) (`make go/build` runs `npx esbuild` to compile the web assets)
- `curl` (used to fetch the vendored frontend runtime)

```bash
git clone https://github.com/gitrgoliveira/bracket-creator.git
cd bracket-creator
make go/build
```

The binary is at `./bin/bracket-creator`.

## Upgrading

Take a backup of the whole tournament before you upgrade (refer to [Backup and restore](../organisers/backup-and-restore.md)). Version 2.3.0 and earlier have no backups: stop the server and copy the whole data folder instead. Then:

* **Windows installer**: quit Bracket Creator from its icon, then run the new release's installer. It replaces the program and keeps every tournament folder and the list of recent tournaments.
* **macOS disk image**: quit Bracket Creator from its menu-bar icon, then drag the new release's app onto Applications and choose **Replace**.
* **Docker**: `docker pull ghcr.io/gitrgoliveira/bracket-creator-mobile:latest` to fetch the newer image, then stop the running container and start it again with the same `docker run` command.
* **Homebrew**: `brew upgrade bracket-creator`. For the cask, quit Bracket Creator from its menu-bar icon, then run `brew upgrade --cask bracket-creator`.
* **Linux packages**: there is no hosted package repository, so upgrades are not automatic. Download the new release's package and install it the same way.
* **Pre-compiled binaries**: download and extract the new release's archive over the old binary.
* **Go / source builds**: re-run `go install github.com/gitrgoliveira/bracket-creator@latest`, or `git pull` and `make go/build`.

After upgrading, reload every open app tab and device. A page left open on the previous version cannot save check-ins, court calls, tournament settings or fighting-spirit awards.

A `tournament.md` with no `id` key gets one when its folder is opened, with nothing else changed. Results a device saved while offline, before it knew the tournament's id, belong to no known tournament. The device lists them among its results not sent yet, marked "Saved before the update", with a button to send them to the tournament that is open and one to discard them. [Open another tournament](../commands/launch.md#the-folder-page) explains how a device otherwise holds its results for their own tournament.

To go back to an earlier version, restore the backup you took before upgrading. An earlier version cannot read the check-in marks recorded since. Those competitors show as not checked in and lose their registration source. The mark can show as their dan grade, and the next save keeps that. Restoring discards everything recorded since the upgrade. Versions 2.3.0 and earlier cannot restore a backup. To go back to one of them, stop the server and put the data folder copy in place of the data folder instead.
