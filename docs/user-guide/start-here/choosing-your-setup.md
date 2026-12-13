# Choosing your setup

Two questions shape every tournament you run with bracket-creator:

- How "digital" is your venue?
  - You might print and score on paper, use one device per shiai-jo for scoring, and/or run fully TV scoreboards with real-time mobile app update.
- Who runs and scores the matches: trained staff behind an admin password (officiated) or competitors scoring their own bouts with no password required (self-run).

You choose each one separately, with one constraint described under [Operating model](#operating-model).

## Digitisation level

How far you digitise determines which surfaces you use on the day. The same toolkit scales from a fully printed event to a fully online one. Pick the level that matches your venue and equipment.

- **Offline** - Runs with no internet - Prepare the draw in the tournament app on one laptop, print the brackets and score sheets from it, and run the whole day on paper. *Needs:* a laptop with LibreOffice for the PDF export (or, with Docker, the `bracket-creator-mobile-pdf` image), an A4 printer, and an A3 printer for the name sheets. Refer to [If you print your brackets instead](first-tournament.md#if-you-print-your-brackets-instead), and to the [sample printouts](../organisers/sample-printouts.md) for what is printed.

- **Partially connected** - Internet is available but no TV screens - Use one device per shiai-jo to keep every court in sync, through the tournament app or a shared Google Sheet (from the Excel export). Some printed material is still needed for scoreboards and competitors. When using the tournament web app, viewers can follow the competition and be notified. *Needs:* one device per shiai-jo to update the app or spreadsheet. Refer to [Run a tournament](../organisers/run-tournament.md).

- **Fully digital.** TV scoreboards and real-time mobile pages show scores and standings to everyone in the hall. Organisers still print competitor tags and numbers. *Needs:* a device and monitor per shiai-jo, plus network access for competitors. Refer to [Host the tournament app](../install/hosting.md).

## Operating model

The operating model controls who can record scores and advance matches:

- In **officiated** mode, staff authenticate with the admin password and run every match.
- In **self-run** mode, competitors report their own results with no password, which is useful when running internal dojo competitions.

Refer to [Operating modes](../organisers/operating-modes.md) for the full rules on both models, including guidance on when to choose each one. Self-run needs the tournament app, so it requires at least the partially connected level. An officiated event can run at any level, including fully offline.

## Choose by how you run the day

The following table maps common event configurations to the right starting point.

| Scenario | Digitisation | Who scores | Start here |
| --- | --- | --- | --- |
| Print and run on paper | Offline | Staff | [Print from the app](first-tournament.md#if-you-print-your-brackets-instead) |
| Officiated event | Partial or full | Staff | [Run a tournament](../organisers/run-tournament.md) |
| Self-run event | Partial or full | Competitors | [Run a tournament](../organisers/run-tournament.md) and [Operating modes](../organisers/operating-modes.md) |

## Choose according to your role

If you know your role at the event, the following table takes you directly to the guide written for you.

| Role | What you do | Start here |
| --- | --- | --- |
| Organiser | Set up and run the event | [Run a tournament](../organisers/run-tournament.md) |
| Court operator | Score matches at a shiai-jo | [Scoring a match](../court-operators/scoring-a-match.md) |
| Competitor | Register and report your own results in self-run | [Self-run](../competitors/self-run.md) |
| Spectator | Follow scores and standings | [Following a tournament](../spectators/following.md) |

## Devices and screens

The app runs on several screens at the same time, and each surface is designed for a different one. Nothing needs installing on any of them. Every surface is a web page served by the tournament app. Each device only needs a current browser and a way to reach the server.

| Surface | Who uses it | Device to plan for |
| --- | --- | --- |
| Operator console | Court operators and organisers | A tablet or a laptop. For a tablet, plan on an iPad Air or better, or an Android tablet of equivalent size and age. Use it in landscape. |
| Court display | The shiai-jo shimpan, competitors and audience | A screen or TV at the court, showing `/display?court=A`. Read-only, so it needs no password. |
| Lobby display | People waiting to compete or watch | A screen in the lobby or waiting room, showing `/display?court=all` for every court at once. |
| Viewer pages | Spectators and competitors | Their own mobile phone. These pages are designed mobile-first. |

A few consequences worth planning around:

- **The operator console is the one surface with a real minimum.** Scoring screens put a full team encounter, its bout rows, and the controls on one screen. A phone is not recommended for the operator device. Please use a laptop per shiai-jo, which helps if you are able to connect the display screen directly. If you do not have display screens, then a tablet also works well.

- **Display screens are optional.** Without them you are at the partially connected level of [Digitisation level](#digitisation-level). Results still reach phones, but you also print scoreboards for the courts. Competitor tags are printed at every level, so they are not a cost of skipping the screens.

- **The court display is usually driven from the operator's own machine** over an HDMI cable rather than from a separate device. The console and the board are then two tabs in one browser on one computer. Scores reach the board without a network hop, and it keeps updating through a Wi-Fi drop. This is a client-side arrangement at the court and holds whichever way you host the server. Refer to [Keep the court scoreboard alive on the same machine](../../architecture/infrastructure-architecture.md#keep-the-court-scoreboard-alive-on-the-same-machine-hdmi).

- **Spectator phones may use their own network** rather than venue Wi-Fi when the app is cloud-hosted, so they do not add to your local network load and interfere with the app operations.

Refer to [Following a tournament](../spectators/following.md) for the full list of display and viewer URLs, including the streaming overlay variant.

## Start with your first tournament

If this is your first time using the app, work through [Your first tournament](first-tournament.md). It is the fastest path from an empty server to real-time results on a screen.
