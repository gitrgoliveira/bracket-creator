# Check for updates

Bracket Creator looks for a newer release by itself and tells the organiser when there is one. It only tells: it never downloads or installs anything. You install the new release when it suits you, as [Upgrading](install.md#upgrading) describes.

The tournament never depends on this check. In a hall with no internet the check fails quietly, nobody sees a message, and everything else works as usual.

## What you see

The notice appears at the top of the organiser's pages, once you are signed in. It names the newest release and the version this tournament's server runs.

![The notice on the Dashboard: a newer Bracket Creator is available, with What's new and Dismiss.](../../screenshots/update-notice.png)

* **What's new** opens the release's page on GitHub in a new tab.
* **Dismiss** hides the notice on this device until a later release comes out.

The notice stays out of the way of a running tournament. It never appears where matches are scored: the court console, the **Score editor** page, and a competition's **Scores**, **Pools** (or **League**), **Bracket** and **Swiss rounds** pages. The registration desk does not show it either. Competitors and spectators never see it, and neither do the court displays.

## When your version was withdrawn

A release found to have a serious fault is withdrawn: its page on GitHub says why, and which release to use instead. If the server runs a withdrawn release, the organiser's pages show a warning in place of the notice, with the reason when the release's page gives one.

![The warning on the Dashboard: this version was withdrawn, with the reason and the release to install.](../../screenshots/update-warning.png)

* **Open 2.8.1 release**, naming the release to install, opens that release's page. When no newer release is out yet, the button reads **Open releases** and opens the list of releases.
* **Hide for now** hides the warning until the page is loaded again. It cannot be dismissed for good, because a withdrawn release can harm a tournament.

Read the reason before the next draw or the next event. Installing a release means stopping the app, which disconnects every court, screen and phone, so do it while no match is running. Every result stays in the tournament folder. Take a backup first, then follow [Upgrading](install.md#upgrading).

## What is sent

The server asks GitHub, where the releases are published. Your browser, the court tablets and the spectators' phones ask nothing.

* **When:** a few seconds after the app starts, then once a day while it runs. A check that fails is tried again after 10 minutes. The wait then doubles with each failure, up to a day.
* **How much:** one check is up to two requests. The first reads the newest release. The second reads the notes of the release you run, to learn whether it was withdrawn. Only a build that is exactly a release sends it.
* **What they carry:** the app's name and its version, and nothing about your tournament: no names, no results, no folder. As with any website, GitHub sees the internet address the request comes from.

The answer is kept in memory only. It is not written to the tournament folder or to a backup.

A build whose version names no release has nothing to compare. That is a build made from a branch, from a commit id, or from changed files. It sends nothing and shows no notice. A build made a few commits after a release, such as the published `main` image, does check and can show the notice. It never shows the withdrawn warning, because it is not a release itself.

## Switch the check off

The check is on unless you switch it off. With it off, the app sends nothing to GitHub and shows no notice or warning.

### From the icon's menu

When you opened Bracket Creator with a double-click, its icon in the system tray or menu bar has an entry for the check. The entry reads **Check for updates: On** or **Check for updates: Off**, and selecting it changes one to the other.

* Switching it off works at once, with no restart. The notice is gone from the next organiser page you open.
* Switching it on looks for a newer release straight away, unless the app looked in the last 10 minutes. In that case it shows what it last found, and looks again at the next planned check.
* This computer remembers the choice for the next time you open Bracket Creator. It is not part of any tournament folder.

### With a start option

Use the start option on a server, or on a computer that shows no icon:

```bash
bracket-creator mobile-app --no-update-check -f ./tournament-data
```

The option works without a command too: `bracket-creator --no-update-check` opens the folder page with the check off.

In a container, or wherever it is easier to set a variable, set `NO_UPDATE_CHECK=true` instead:

```bash
docker run -p 8080:8080 -e NO_UPDATE_CHECK=true \
  -v "$PWD/tournament-data:/tournament-data" \
  ghcr.io/gitrgoliveira/bracket-creator-mobile:latest
```

The start option and the variable win over the icon's menu. The entry then reads **Check for updates: Off (start option)** and cannot be selected. `mobile-app` has no icon, so it does not read the choice made there.

Set `NO_UPDATE_CHECK` to `true` or `false`. Any other word, `yes` and `no` included, stops the app at startup with a message.

[Host the tournament app](hosting.md#update-check) covers the ready-made deployments.
