# Contributing

By participating in this project, you agree to abide by our
[code of conduct](https://github.com/gitrgoliveira/bracket-creator/blob/main/.github/CODE_OF_CONDUCT.md).

## Set up your machine

`bracket-creator` is written in [Go](https://golang.org/).

Prerequisites:

- [Go 1.27.5+](https://golang.org/doc/install)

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

The local `make go/test` runs about one in four of the own-status permutation tests, the large set that checks a score editor's own status writes and its kept draft against changes from other devices. Every value of every field is still covered, and the run prints how many combinations it will run. CI always runs all of them, and so does a shell that has the `CI` environment variable set (to anything other than empty, 0 or false). Setting `CI` together with an `OWN_STATUS_SAMPLE` above 1 fails the gate on purpose, so leave `OWN_STATUS_SAMPLE` unset or 1 in that shell. Run them all on your machine after changing a score editor or how a result is written:

```sh
make go/test OWN_STATUS_SAMPLE=1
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

1. Rebuild the front end and the binary: `make go/build` (it runs `make frontend/build` first)
2. Restart the server: `make run-mobile`

Editing these frontend sources and refreshing the browser does **not** pick up changes. The browser still gets the embedded bundle from the last binary build.

#### Try the update notice

The app compares release numbers, so a build whose version names no release (a branch name, a commit id, `dev` or uncommitted changes) never shows the update notice. A build made some commits after a release, such as the `main` image or `make docker/build`, does check. Stamp the build with an older release to see it:

```sh
VERSION=v2.8.0 make go/build
./bin/bracket-creator mobile-app --folder ./tournament-data
```

Sign in as the organiser a few seconds after the server starts. This asks the real GitHub. Version 2.8.0 was withdrawn, so this build shows the warning. The binary keeps that version until the next plain `make go/build`.

To see an answer GitHub does not give, set `UPDATE_CHECK_URL` to a server of your own. It must answer `/releases/latest` and `/releases/tags/<tag>` with JSON in the shape of GitHub's releases API: `tag_name`, `body`, `draft` and `prerelease`. Only an `http` or `https` address on this computer is accepted (`localhost`, `127.0.0.1` or `[::1]`), and any other stops the app at startup.

### Check the release on real systems

Before a release is tagged, its packages are tried on the systems people install them on: Windows 11, Windows 10, Ubuntu, Fedora and macOS. A Mac with an Apple chip does all of it. The first four run as virtual machines on plain QEMU, and macOS is the Mac itself. The scripts in `scripts/vm/` build the machines and drive them with no one at the keyboard, and they run the same way when you want a check outside a release.

This is a step of the release, run on a developer's Mac before the tag. It is not part of `make go/test`, of a pull request's test plan, or of any GitHub workflow.

| Machine | Script | What it runs | First build, measured |
|---|---|---|---|
| Windows 11 | `windows.sh win11` | Windows 11 for Arm under Apple's hypervisor. Windows runs the x64 program through its own emulation. | about 11 minutes |
| Windows 10 | `windows.sh win10` | Windows 10 x64, emulated by QEMU, so everything is slow. | about an hour |
| Ubuntu | `linux.sh ubuntu` | Ubuntu desktop for Arm. GNOME with the AppIndicator extension, so the tray icon shows. | about 7 minutes |
| Fedora | `linux.sh fedora` | Fedora Workstation for Arm. Plain GNOME, which shows no tray icon. | about 6 minutes |

Going back to a clean machine takes under a minute: each run starts from a kept golden copy, and its changes are thrown away by the next reset. The [macOS checks](#macos-on-the-mac-itself) need no machine: they run on the Mac itself.

#### Where the machines live

Everything a machine writes goes into one folder outside the checkout: disks, firmware variables, the Windows 11 TPM state, sockets and screenshots. It is `~/Library/VMs/bracket-creator` unless `BC_VM_ROOT` names another, and the macOS checks keep their files there too. The scripts refuse a folder inside a git checkout, so none of it can be committed.

| Inside that folder | What it holds |
|---|---|
| `dl/` | The downloads below. |
| `<machine>/golden/` | The clean machine each run starts from. |
| `<machine>/run/` | The current run: its disk changes, sockets and screenshots. |
| `<machine>/share/` | Windows only: the folder the machine reads as `\\10.0.2.4\qemu`. |
| `ssh/` | The key the Linux machines accept, made by their first build. |
| `macos/` | The macOS checks: the test app, your own files while they are set aside, and each run's leftovers. |

The four QEMU machines took about 120 GB, downloads included.

#### Install the tools

```sh
brew install qemu swtpm wimlib samba jq ffmpeg
```

QEMU's file share for the Windows machines runs on Samba, and `burst.sh` needs ffmpeg. The macOS checks need nothing beyond the Xcode command line tools that `make package/macos` already needs.

#### Download the images

Put these in `~/Library/VMs/bracket-creator/dl/` (or `$BC_VM_ROOT/dl/`):

1. The Windows 11 for Arm disk image (ISO) from [Microsoft's download page](https://www.microsoft.com/en-us/software-download/windows11arm64). Use Chrome or Firefox, because Safari sometimes fails on that page.
2. The Windows 10 ISO, 64-bit, from [Microsoft's Windows 10 page](https://www.microsoft.com/en-us/software-download/windows10ISO).
3. UTM's guest tools ISO, which carries the drivers both Windows machines need, into `dl/utm/`: `curl -L -o dl/utm/utm-guest-tools-latest.iso https://getutm.app/downloads/utm-guest-tools-latest.iso`.
4. Ubuntu's Arm cloud image, a file ending in `-server-cloudimg-arm64.img`, from [Ubuntu's cloud images](https://cloud-images.ubuntu.com/), into `dl/ubuntu/`.
5. Fedora's Cloud Base Generic image for aarch64, a `.qcow2` file, from [Fedora Cloud](https://fedoraproject.org/cloud/download), into `dl/fedora/`.

No product key is needed: Windows installs for testing without activating.

#### Build each machine once

```sh
scripts/vm/windows.sh win11 install ~/Library/VMs/bracket-creator/dl/<windows-11-arm>.iso
scripts/vm/windows.sh win10 install ~/Library/VMs/bracket-creator/dl/<windows-10>.iso
scripts/vm/linux.sh ubuntu install
scripts/vm/linux.sh fedora install
```

Each build ends by shutting the machine down and keeping it as the golden copy.

- **Windows** gets an install disk made from the ISO, with an answer file, the drivers and a small job runner. Windows installs with no questions and signs in by itself as `bctest`, a local administrator with no password. The administrator prompt stays as Windows sets it, so an installer still shows it.
- **Linux** starts from the cloud image, and cloud-init installs the desktop. The user `bctest` signs in by itself, takes the SSH key and runs `sudo` without a password.

#### Run the machines

Every run starts from the golden copy:

```sh
scripts/vm/windows.sh win11 reset
scripts/vm/windows.sh win11 up
scripts/vm/windows.sh win11 wait-ready
scripts/vm/windows.sh win11 shot ~/Library/VMs/bracket-creator/win11/run/desktop.png
scripts/vm/windows.sh win11 down
```

`linux.sh ubuntu` and `linux.sh fedora` take the same commands. Run a script with no arguments to list all of them. The ones that drive a machine:

| Command | What it does |
|---|---|
| `job user` / `job admin` | Windows: runs the PowerShell script given on standard input, as the signed-in user or elevated, and prints what it printed. |
| `ssh <command>` | Linux: runs a command as the signed-in user. |
| `put <file>...` | Copies files in. Windows reads them at `\\10.0.2.4\qemu\in`, and Linux finds them in Downloads. |
| `shot <file.png>` | Saves a screenshot of the machine's screen. |
| `keys`, `click`, `type` | Presses keys, clicks a point on the screen, or types text (`type` on Windows). A point is a pixel of a `shot` screenshot, whatever resolution the system chose. |
| `bake` | After `down`: keeps this run's changes as the new golden copy, for example after Windows updates. |

`scripts/vm/burst.sh windows.sh win10 <folder>` takes a screenshot about every third of a second and joins them into one sheet. It catches what shows only for a moment, such as a command window that opens and closes.

For example, the Windows version, read as the signed-in user:

```sh
echo '[Environment]::OSVersion.VersionString' | scripts/vm/windows.sh win11 job user
```

#### Put the release in

Build the packages on the Mac, then copy them in:

```sh
make goreleaser/test   # the zip, .deb and .rpm packages, in dist/
scripts/vm/linux.sh ubuntu put dist/bracket-creator_*_arm64.deb
```

The Windows installer is built inside the Windows 11 machine with Inno Setup, as the release builds it on GitHub's Windows runner:

```sh
scripts/vm/windows.sh win11 stage-installer
scripts/vm/windows.sh win11 job admin 900 < scripts/vm/windows/jobs/build-installer.ps1
```

The installer lands in `~/Library/VMs/bracket-creator/win11/share/out/`.

Each QEMU machine's port 8080 is forwarded to the Mac, so a request from the Mac stands in for a phone on the hall network. The ports are 18081 for Windows 11, 18082 for Ubuntu, 18083 for Fedora and 18084 for Windows 10.

#### What to check

Check what the [download page](../user-guide/install/download.md) promises a person on each system, and keep a screenshot or the command's output for every check.

On Windows 11 and Windows 10:

- The installer: "Windows protected your PC" with **More info** and **Run anyway**, one administrator prompt, the Start menu entry with its icon, and **Launch** opening the folder page.
- The zip: "Windows protected your PC" may show, as for the installer, with **More info** and **Run anyway**. Then Windows asks whether the program may use the network. Windows 11 shows one **Allow** button, and Windows 10 shows Private and Public boxes.
- Whether a command window shows on a double-click in File Explorer and from the Start menu: none, or a brief one that closes by itself. Try it again with the default terminal set to Windows Console Host and to Windows Terminal. That is the `HKCU\Console\%%Startup` setting, which the Settings page also writes.
- A command typed in Command Prompt and in PowerShell keeps its window, and the prompt waits until the program ends. `mobile-app` stops on Ctrl+C.
- The tray icon and its menu. Reinstalling and uninstalling both ask to quit the running program first, and both keep the tournaments.

The program decides by the console it finds, never by the command it was given. On a Windows before 24H2 it restarts with no console, and on 24H2 and later its manifest has the same effect. Both apply to any start that gets a console window of its own.

On Ubuntu and Fedora: the `.deb` and `.rpm` install, the menu entry with its icon, and the folder page opening with no terminal. On Ubuntu, check the tray icon and its menu, and that the folder page shows no **Stop Bracket Creator** button. On Fedora, which shows no tray icon, check that the button is there and stops the program. Check that the firewall lets a phone in.

A fresh machine can show things that are not faults in the program. Edge's first-run screens can come in front of the folder page, and an installer can open behind File Explorer after the administrator prompt. Note them and carry on.

#### macOS, on the Mac itself

The macOS checks run on the developer's own Mac, with no virtual machine. `scripts/vm/macos.sh` keeps the test run apart from your own Bracket Creator:

| Command | What it does |
|---|---|
| `save` | Moves your own Bracket Creator files aside: the list of recent tournaments, the launch log and `~/Documents/Bracket Creator`. It refuses while any Bracket Creator runs, so quit yours first. |
| `install <dmg>` | Copies the app out of the disk image into a scratch Applications folder, `macos/Applications` in the machines' folder. The copy carries the mark a browser puts on a download, so Gatekeeper checks it as one. |
| `open` | Opens the test app, as a double-click in Finder does. |
| `stop` | Stops the test app, as Ctrl+C does. |
| `restore` | Stops the test app and moves everything the run made into `macos/runs/<time>`. Then it puts your own files back and resets the privacy answers given to the app. |

Nothing is deleted: each run's files stay under `macos/runs/` until you remove them. The privacy answers belong to the app's bundle identifier, so a Bracket Creator you have installed yourself asks for the Documents folder once more after a restore.

```sh
make package/macos     # the app and its disk image, in bin/macos/
scripts/vm/macos.sh save
scripts/vm/macos.sh install bin/macos/bracket-creator_<version>_darwin_universal.dmg
scripts/vm/macos.sh open
scripts/vm/macos.sh restore   # when the checks are done
```

The user guide offers the Mac app only through the Homebrew cask, which clears that mark as it installs, so the app opens with no Gatekeeper warning. Clear it the same way by command:

```sh
xattr -dr com.apple.quarantine ~/Library/VMs/bracket-creator/macos/Applications/"Bracket Creator.app"
```

Then check that the app opens with no warning. Check the Documents access question, the browser opening at the folder page with no Terminal window and no Dock icon, **Browse**, the menu-bar icon and its entries, the court address QR code, and **Quit Bracket Creator**. Take each screenshot of the window or dialog alone, never of the whole screen, which shows your own work.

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

## Withdraw a release

A release with a serious fault is withdrawn, not deleted. Its page stays up, and its notes open with a line that says why. The app reads that line and warns every organiser whose server runs the release. Refer to [When your version was withdrawn](../user-guide/install/update-check.md#when-your-version-was-withdrawn) for what they see.

Edit the release's notes on GitHub so that they begin with a blockquote in exactly this form:

```markdown
> **Withdrawn:** this release can leave pool winners out of the knockout. Use [2.8.1 or later](https://github.com/gitrgoliveira/bracket-creator/releases/latest).
```

- The marker `> **Withdrawn:**` must be the first text in the notes. Anything above it, a heading included, hides it from the app.
- The app shows the first sentence only, so put the reason there. Say what can go wrong in words an organiser understands.
- Keep that sentence within 160 characters. A longer one is cut.
- Links, bold, italics and code marks are removed, so the sentence must read well as plain text.
- The sentence may wrap over several lines, each starting with `>`. An empty `>` line ends it.
- The app adds which release to install, so that advice belongs in the second sentence, for people who read the page.

Withdrawing covers one release at a time. When a fault reaches several releases, mark each one. A running server learns of it at its next daily check, or when it restarts.

The app never offers a withdrawn release as the update. If the newest release is the faulty one, mark it at once, then publish the fix as a new release.

## Create a commit

We use Conventional Commits, so write commit messages in that format.

Refer to [Conventional Commits](https://www.conventionalcommits.org) for the specification.

## Submit a pull request

Push your branch to your `bracket-creator` fork and open a pull request against the main branch.

## Credit

This CONTRIBUTING guide is adapted from [goreleaser's](https://github.com/goreleaser/goreleaser/blob/main/CONTRIBUTING.md). Thanks, goreleaser.
