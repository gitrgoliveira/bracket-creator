# launch

Running `bracket-creator` with no command opens the tournament app the way a double-click does. It is what the Start-menu entry, the Mac app and the Linux application menu start.

```
bracket-creator [--no-update-check]
```

| Flag | Default | Description |
|------|---------|-------------|
| `--no-update-check` | unset (or `$NO_UPDATE_CHECK=true`) | Never ask GitHub whether a newer release exists. Refer to [Check for updates](../install/update-check.md). |

It takes no arguments: a word after it that is not a command is an error. `bracket-creator --help` lists the commands.

## What it does

1. It looks for Bracket Creator already opened this way on this computer, on ports 8080 to 8099. If it finds one, it opens the browser there and stops. A `bracket-creator mobile-app` started in a terminal does not count: the new copy passes over its port and starts on its own.
2. Otherwise it listens on the first free port from 8080 to 8099, on every network this computer is on, so the courts, screens and phones can connect.
3. It opens the browser at the folder page, **Open a tournament**, where you pick the folder that keeps the tournament or make a new one.
4. It shows the Bracket Creator icon in the system tray or menu bar, where the computer has one.

Over SSH, or on a Linux session with neither `DISPLAY` nor `WAYLAND_DISPLAY` set, there is no screen to show anything on. Steps 3 and 4 are skipped: no browser opens and no icon appears. The folder page answers only a browser on the computer running Bracket Creator, so the printed address has to be opened there. To run Bracket Creator on a server with no screen, use [mobile-app](#when-to-use-mobile-app-instead) instead.

It prints the address of the organiser page on this computer and the addresses the courts can open, then runs until you stop it.

![The folder page: recent tournaments, another folder, and a new tournament, with the button that opens the chosen one.](../../screenshots/launch-folder-page.png)

## The folder page

The folder page opens only on the computer running Bracket Creator. It offers three ways in:

* **Recent tournaments.** The last five folders opened on this computer, newest first. A folder that was moved or is on a drive that is not plugged in is marked **Not found**; **Remove from list** forgets it and deletes nothing.
* **Another folder.** A tournament folder copied from another computer or a backup drive. Paste its full path, or select **Browse** to pick it in the computer's own folder window.
* **A new tournament.** A new, empty folder, suggested inside `Documents/Bracket Creator` with today's date. You set the tournament's name, date and password on the next page. Start next year's event here too, not from a copy of an old folder. A copy is the same tournament as the folder it came from, so a tablet still holding unsent changes from the old event would send them to the copy.

Once a folder opens, the browser goes to the organiser page. **Open another tournament** on the organiser page brings the folder page back. Switching closes the open tournament on every court, screen and phone, which then follow the new one. While matches are running, the folder page warns how many before you confirm. It asks for the admin password only when this browser is not already signed in to the open tournament. The new folder is opened and checked before the old one closes, so a mistyped path never leaves you with nothing open.

Each tournament has an id of its own, written to `tournament.md`. A device keeps the results it saved while offline with the tournament they belong to. If the computer opens a different tournament before they are sent, the device holds them, and sends them when their own tournament is open again. The count of held results in the top bar of the organiser page opens the list **Held on this device**, which names each tournament and offers **Discard** for a group you no longer want sent. [Upgrading](../install/install.md#upgrading) covers results saved before a device knew the id.

A folder is served by one Bracket Creator at a time. While one has it open, a second copy, a `mobile-app` on the same folder, or the command-line `backup` and `restore` stop with "This folder is already open in another Bracket Creator on this computer". The lock ends when the app stops, even after a crash.

## Devices in the hall

A court tablet, screen or phone that opens the address before a tournament is open sees **The tournament is not open yet**. The page loads the tournament by itself once the organiser opens it.

![A phone waiting for the organiser: the tournament is not open yet.](../../screenshots/launch-not-open.png)

The **Court address** button on the organiser page shows the address the devices open, with a QR code to scan. The icon's **Show court address (QR)** opens the same window.

![The Court address window: the address for the courts and its QR code.](../../screenshots/court-address.png)

## The icon's menu

| Entry | What it does |
|---|---|
| The tournament's name and **is open** | Greyed: reads, for example, **Spring Open is open**. When the folder holds no tournament yet it shows the folder's name followed by **is open**, and **No tournament open yet** while no folder is open. |
| **Courts:** and an address | Greyed: the address the courts open. |
| **Open organiser page** | Opens the organiser page in the browser, or the folder page while no folder is open. |
| **Show court address (QR)** | Opens the organiser page with the Court address window showing. |
| **Open tournament folder** | Opens the open tournament's folder in the file manager. |
| **Check for updates: On** or **Off** | Selecting it switches the [check for a newer release](../install/update-check.md) on or off. Greyed, it reads **Check for updates: Off (start option)** when the flag or the variable switched the check off. |
| **Quit Bracket Creator** | Stops the app. While matches are running it reads, for example, **Quit (2 matches running: courts disconnect)**. |

## Stopping a copy with no icon

Some copies cannot show the icon: the Homebrew formula's build on macOS, a Linux desktop with no tray (plain GNOME, for one), or a session over SSH. Such a copy stops with Ctrl+C in the terminal that started it.

Whether it was started from a terminal or by a double-click, the folder page and the organiser page also show **Stop Bracket Creator** at the bottom. The button shows only in a browser on the computer running Bracket Creator. A court tablet, screen or phone never sees it, and the app refuses a stop sent from one.

![The folder page of a copy with no icon, with Stop Bracket Creator at the bottom.](../../screenshots/launch-stop-button.png)

Selecting it asks first, and nothing stops until you select **Stop now**; **Keep running** leaves it as it was. While matches are running, the question says how many, for example **2 matches running: courts disconnect**, as the icon's Quit does. If more matches started after the question appeared, the stop does not happen and the question shows the new count.

Stopping disconnects every court, screen and phone. Every result is already saved in the tournament folder, so opening Bracket Creator again and picking the same folder carries on where it stopped.

A copy that shows the icon has no Stop button: its **Quit Bracket Creator** does the same.

## Environment variables

| Variable | Description |
|----------|-------------|
| `PORT` | The first port tried, instead of 8080. From a port outside 8080 to 8099, the twenty ports from it are tried. |
| `TRUSTED_PROXIES` | As for [mobile-app](mobile-app.md#environment-variables). |
| `SSE_MAX_CLIENTS` | The most devices that can follow live updates at once, 5000 unless set. |
| `NO_UPDATE_CHECK` | As for [mobile-app](mobile-app.md#environment-variables). It wins over the icon's menu. |

`TOURNAMENT_DATA_DIR` and `BIND_ADDRESS` are not read: the folder is picked on the folder page, and the app always listens on the hall network. Locked mode is not offered. `LOCK_PASSWORD` counts as set unless it is empty or one of `0`, `f`, `F`, `false`, `FALSE` or `False`. If it is set, or `TOURNAMENT_PASSWORD_HASH` is set, Bracket Creator says so on the terminal, in the launch log and on the folder page, and ignores them. To run with a locked password, start it with `bracket-creator mobile-app --lock-password`.

## Files it keeps

Bracket Creator keeps two files of its own on each computer, outside every tournament folder. No backup carries them, and no installer removes them.

| File | Windows | macOS | Linux |
|---|---|---|---|
| Recent tournaments, and whether the check for updates is off | `%APPDATA%\bracket-creator\launcher.json` | `~/Library/Application Support/bracket-creator/launcher.json` | `~/.config/bracket-creator/launcher.json` |
| Launch log | `%LOCALAPPDATA%\bracket-creator\launch.log` | `~/Library/Caches/bracket-creator/launch.log` | `~/.cache/bracket-creator/launch.log` |

The launch log records what each start did. A double-click has no window to print to, so this file is where to look when Bracket Creator does not open.

## When to use mobile-app instead

`bracket-creator mobile-app` serves one folder you name on the command line, with every flag described on its [page](mobile-app.md): a chosen port and bind address, locked mode, and no folder page. Use it on a server, in a script, or in a container. The Docker images run it.
