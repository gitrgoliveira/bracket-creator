# Download

Pick the computer that will run the tournament: usually the laptop at the desk. Each section of this page gives the recommended way to get Bracket Creator onto it, and how to open it. [Install](install.md) has every other way, and how to upgrade.

On Windows, macOS and Linux you open Bracket Creator like any other program, with no command to type. Your browser then shows **Open a tournament**, where you pick the folder that keeps the tournament or make a new one. [Your first tournament](../start-here/first-tournament.md) carries on from there. The same program runs every command, so a terminal user can also type `bracket-creator mobile-app` ([launch](../commands/launch.md) compares the two).

## Windows: the installer

The installer is the easiest route on Windows. It puts Bracket Creator in the Start menu and lets the courts, screens and phones connect without a firewall question.

1. Download [`bracket-creator_windows_x86_64_setup.exe`](https://github.com/gitrgoliveira/bracket-creator/releases/latest/download/bracket-creator_windows_x86_64_setup.exe) from the latest release. It suits Intel and AMD computers, and runs on Windows on Arm too.
2. Open it. The installer is not code-signed, so Windows may say **Windows protected your PC**. Select **More info**, then **Run anyway**.
3. Windows asks once whether to allow the installer to make changes. Select **Yes**. It installs Bracket Creator for everyone on the computer, in Program Files.
4. Leave **Launch Bracket Creator** ticked and select **Finish**.

From then on, open **Bracket Creator** from the Start menu. The browser opens at the folder page, and the Bracket Creator icon appears beside the clock (it may be hidden under the **^** arrow). Its menu reopens the organiser page, shows the court address, opens the tournament folder, and quits the app.

On Windows 11 version 24H2 and later no command window appears. On older Windows a command window shows for a moment and closes by itself; the app keeps running.

The installer adds a Windows Firewall rule for Bracket Creator on private and public networks, so Windows does not ask. Uninstalling removes the rule again.

**Upgrading.** Quit Bracket Creator first, with **Quit Bracket Creator** in its icon's menu. Then run the new release's installer the same way. If the app is still running, the installer says so and waits until you have quit it. It never stops a running tournament by itself. Upgrading keeps every tournament folder and the list of recent tournaments.

**Uninstalling.** Open **Settings > Apps**, find Bracket Creator in the list of installed apps and choose **Uninstall**. Your tournament folders and the list of recent tournaments stay on the computer.

## Windows: the release zip

Use the zip when you cannot install programs on the computer, or for a Windows on Arm build:

1. Download the zip for your processor from the latest release:
    * Most Windows computers (Intel or AMD): [`bracket-creator_windows_x86_64.zip`](https://github.com/gitrgoliveira/bracket-creator/releases/latest/download/bracket-creator_windows_x86_64.zip)
    * Windows on Arm (for example a Snapdragon laptop): [`bracket-creator_windows_arm64.zip`](https://github.com/gitrgoliveira/bracket-creator/releases/latest/download/bracket-creator_windows_arm64.zip)

    Not sure? **Settings > System > About** shows the processor under **System type**.

2. Right-click the zip, choose **Extract All**, and extract it to a folder you will find again, for example `C:\bracket-creator`. It holds `bracket-creator.exe`.

3. Double-click `bracket-creator.exe`. It is not code-signed, so Windows may say **Windows protected your PC**. Select **More info**, then **Run anyway**.

4. Windows asks whether to allow Bracket Creator on networks. Windows 11 asks whether to allow public and private networks to access the app, with only an **Allow** button: select it. The rule it makes covers the network you are on now. Windows 10 shows two boxes: tick both **Private networks** and **Public networks**, then select **Allow access**. A venue's Wi-Fi is often treated as public, and the courts cannot connect if only private is allowed. If courts on the other kind of network cannot connect, open **Windows Security > Firewall & network protection > Allow an app through firewall**, select **Change settings**, and tick both **Private** and **Public** for Bracket Creator.

The browser opens at the folder page and the icon appears beside the clock, as with the installer. To open it on another day, double-click `bracket-creator.exe` again.

If Windows refuses to run `bracket-creator.exe` at all, unblock the zip:

1. Right-click the zip and choose **Properties**.
2. Tick **Unblock** and select **OK**.
3. Extract it again.

### Typing the command instead

The program file is the same one, so typed commands work too. Open the folder in File Explorer, click the address bar, type `powershell` and press Enter. Then start the tournament app on a folder of your choice:

```powershell
.\bracket-creator.exe mobile-app --folder .\tournament-data --bind 0.0.0.0
```

The window waits while the app runs, and Ctrl+C stops it. An installed copy is in `C:\Program Files\Bracket Creator\bracket-creator.exe`.

## macOS: the disk image

The disk image holds the Mac app, built for Apple chips and Intel alike. It needs macOS 13 (Ventura) or later. Homebrew's cask, below, installs the same app.

1. Open the [latest release](https://github.com/gitrgoliveira/bracket-creator/releases/latest) and download `bracket-creator_<version>_darwin_universal.dmg`.
2. Open the disk image and drag **Bracket Creator** onto **Applications**.
3. Open **Bracket Creator** from Applications. The app is not notarised by Apple, so the first time macOS refuses with "Apple could not verify". Select **Done**.
4. Open **System Settings > Privacy & Security** and scroll down to **Security**. Next to the line about Bracket Creator, select **Open Anyway**, enter your password, and select **Open**.

On macOS 14 and earlier you can instead Control-click the app in Applications and choose **Open**. macOS 15 removed that shortcut, so System Settings is the way there. Either way it is asked once.

The browser opens at the folder page, and the Bracket Creator icon appears in the menu bar at the top right. There is no Dock icon and no Terminal window. The icon's menu reopens the organiser page, shows the court address, opens the tournament folder, and quits the app.

macOS may ask two more questions:

* **Access to the Documents folder.** New tournaments are suggested in `Documents/Bracket Creator`, so macOS asks whether Bracket Creator may access files there. Select **Allow**.
* **Incoming network connections.** When the Mac's firewall is on, macOS asks whether Bracket Creator may accept incoming connections. Select **Allow**, or the courts cannot connect.

Both questions come back after an upgrade, because each release's app carries a new signature. Answer them the same way.

**Upgrading.** Quit Bracket Creator from its menu-bar icon. Then drag the new release's app onto Applications and choose **Replace**. Your tournament folders stay where they are.

## macOS: Homebrew

Homebrew's cask installs the disk image's app, menu-bar icon included:

```bash
brew tap gitrgoliveira/tap
brew trust gitrgoliveira/tap
brew install --cask bracket-creator
```

`brew trust` marks the tap as trusted, which Homebrew requires before installing from a third-party tap. Open **Bracket Creator** from Applications. The first time, macOS shows the same "Apple could not verify" alert as for the disk image. Allow it once with **Open Anyway**, as in [steps 3 and 4 above](#macos-the-disk-image).

**Upgrading.** Quit Bracket Creator from its menu-bar icon, then run `brew upgrade --cask bracket-creator`. macOS asks its questions again, as after a disk image upgrade.

### The formula, for Terminal and servers

The Homebrew formula builds the program on your Mac instead, with no menu-bar icon and no first-open alert. After the same `brew tap` and `brew trust` lines:

```bash
brew install bracket-creator
```

It needs Apple's command line developer tools. If you do not have them yet, `xcode-select --install` installs them.

Type `bracket-creator` in Terminal to open the folder page in the browser, as the Mac app does. Stop it with Ctrl+C in that Terminal window, by closing the window, or by selecting **Stop Bracket Creator** at the bottom of the folder page or the organiser page, in a browser on this Mac.

To run the tournament app on a folder you name:

```bash
bracket-creator mobile-app --folder ./tournament-data --bind 0.0.0.0
```

`--bind 0.0.0.0` lets the courts and phones reach it; without it, only this Mac can.

## Linux: the package for your distribution

Each release on the [release page](https://github.com/gitrgoliveira/bracket-creator/releases/latest) carries a package for each Linux family, for amd64 (x86_64) and arm64 (aarch64). Download the one for your distribution and processor, then install it from the folder you saved it in:

=== "Debian, Ubuntu (.deb)"

    ```bash
    sudo apt install ./bracket-creator_*_$(dpkg --print-architecture).deb
    ```

=== "Fedora, RHEL (.rpm)"

    ```bash
    sudo dnf install ./bracket-creator-*.$(uname -m).rpm
    ```

=== "Alpine (.apk)"

    ```bash
    apk add --allow-untrusted ./bracket-creator_*_$(apk --print-arch).apk
    ```

    The package is not signed with an Alpine key, so it needs `--allow-untrusted`.

Then open **Bracket Creator** from your desktop's application menu, or type `bracket-creator` in a terminal. The browser opens at the folder page.

Where the desktop has a tray, the Bracket Creator icon appears there, with the same menu as on Windows and macOS. Ubuntu, KDE Plasma, Xfce and Cinnamon show it. Plain GNOME, as on Fedora, shows no tray icons unless the AppIndicator extension is installed, and the app runs without the icon then. To stop a copy that has no icon, select **Stop Bracket Creator** at the bottom of the folder page or the organiser page, in a browser on that computer.

The folder page's **Browse** button opens the desktop's own folder window, through the `zenity` program (or `qarma` or `matedialog`). The Debian and Fedora packages ask for `zenity`, so it is usually installed with them. Without any of the three, for example on a plain KDE desktop, **Browse** is greyed out: paste the folder's path instead, or install `zenity`.

The packages do not update themselves: [Upgrading](install.md#upgrading) says how to install a newer one.

To run the tournament app on a folder you name:

```bash
bracket-creator mobile-app --folder ./tournament-data --bind 0.0.0.0
```

## Any computer with Docker

Docker runs the same app on macOS, Windows and Linux, with no folder page and no icon: the container serves one tournament folder from the moment it starts. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine on Linux). The tournament is stored in a `tournament-data` folder that you create once.

On Linux, make that folder writable by the container's user before the first run, or the app cannot save the tournament:

1. Create it with `mkdir -p tournament-data`.
2. Run `sudo chown 65534 tournament-data`.

Docker Desktop on macOS and Windows handles that for you. [Install](install.md#docker) explains why, and lists the other images.

Then run the tournament app image:

```bash
mkdir -p tournament-data
docker run -p 8080:8080 -v "$PWD/tournament-data:/tournament-data" \
  ghcr.io/gitrgoliveira/bracket-creator-mobile:latest
```

In Windows PowerShell, type the `docker run` command on one line, without the `\`.

The image already listens for the courts and phones on the hall network. Open `http://localhost:8080` on this computer.

## Firewall and Wi-Fi

Courts, screens and phones open the tournament by this computer's address, so they must be on the same Wi-Fi as this computer. A guest network that keeps devices apart will not work. The **Court address** button on the organiser page, and the icon's **Show court address (QR)**, show that address with a QR code to scan.

If a device cannot open the address, this computer's firewall is the usual cause:

* **Windows, installed:** the installer's firewall rule covers it. If a device still cannot connect, reinstall to put the rule back.
* **Windows, from the zip:** allow Bracket Creator when Windows asks (on Windows 10, on private and public networks). If you chose Cancel, or courts on the other kind of network cannot connect, open **Windows Security > Firewall & network protection > Allow an app through firewall**, select **Change settings**, and tick **Private** and **Public** for Bracket Creator.
* **macOS:** choose **Allow** when macOS asks whether Bracket Creator may accept incoming connections. To change it later, open **System Settings > Network > Firewall > Options**.
* **Fedora and RHEL:** Fedora Workstation's default firewall zone lets phones in with no command. Where the zone blocks the port (Fedora Server, RHEL, or a zone you changed), run `sudo firewall-cmd --add-port=8080/tcp`, then `sudo firewall-cmd --permanent --add-port=8080/tcp` to keep it after a restart.
* **Other Linux:** allow the port in your firewall, if one is on. Ubuntu's firewall is off unless you turned it on.

Bracket Creator uses port 8080 when it is free. When another program holds it, it takes the next free port up to 8099, and the address it shows names that port. The Windows rule and the macOS question cover the program on any port. Only a Linux firewall that opens a port by number needs the port in that address opened instead.

## If it does not open

Opening Bracket Creator a second time does not start a second copy: the browser opens at the one already running. If every port from 8080 to 8099 is taken, Bracket Creator shows a message saying so and does not start.

A program opened by double-click has no window to print to, so it writes what it did to a launch log:

| System | Launch log |
|---|---|
| Windows | `%LOCALAPPDATA%\bracket-creator\launch.log` |
| macOS | `~/Library/Caches/bracket-creator/launch.log` |
| Linux | `~/.cache/bracket-creator/launch.log` |

Paste the path into File Explorer's address bar, or Finder's **Go > Go to Folder**, to open it.
